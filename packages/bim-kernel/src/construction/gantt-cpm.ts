import type { ConstructionStageElement, StageDependency, StageDependencyType, StageSegment } from "../qto/types";

const DAY_MS = 86_400_000;

export function isoToDayIndex(iso: string): number {
  return Math.floor(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / DAY_MS);
}

export function dayIndexToIso(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

export function addCalendarDays(iso: string, deltaDays: number): string {
  return dayIndexToIso(isoToDayIndex(iso) + Math.round(deltaDays));
}

export interface GanttDependencyEdge {
  readonly predecessorId: string;
  readonly successorId: string;
  readonly type: StageDependencyType;
  readonly lagDays: number;
  /** True when the successor's current planned dates violate this predecessor constraint. */
  readonly violated: boolean;
  /** Days of violation (> 0 when violated). */
  readonly violationDays: number;
  /** True when both ends are critical and this edge drives the critical path. */
  readonly critical: boolean;
}

export interface GanttStageAnalysis {
  readonly id: string;
  readonly name: string;
  readonly order: number;
  readonly kind: "task" | "milestone";
  readonly phaseId?: string;
  readonly scheduled: boolean;
  readonly plannedStart?: string;
  readonly plannedFinish?: string;
  /** Inclusive-friendly calendar duration in days (`0` for milestones, `null` when unscheduled). */
  readonly durationDays: number | null;
  readonly baselineStart?: string;
  readonly baselineFinish?: string;
  readonly startVarianceDays: number | null;
  readonly finishVarianceDays: number | null;
  readonly slipStatus: "ahead" | "on_track" | "slipped" | "no_baseline";
  readonly percentComplete: number;
  readonly segments: readonly StageSegment[];
  readonly dependencies: readonly StageDependency[];
  /** CPM Early Start / Early Finish / Late Start / Late Finish as YYYY-MM-DD (when scheduled). */
  readonly earlyStart?: string;
  readonly earlyFinish?: string;
  readonly lateStart?: string;
  readonly lateFinish?: string;
  /** Total float in calendar days (`<= 0` drives the critical path). */
  readonly totalFloatDays: number | null;
  readonly freeFloatDays: number | null;
  readonly isCritical: boolean;
  readonly elementCount: number;
}

export interface GanttPhaseRollup {
  readonly phaseId: string;
  readonly phaseName: string;
  readonly stageIds: readonly string[];
  readonly plannedStart?: string;
  readonly plannedFinish?: string;
  readonly durationDays: number | null;
  readonly elementCount: number;
  readonly percentComplete: number;
  readonly hasCritical: boolean;
}

export interface GanttScheduleAnalysis {
  readonly dataDate: string;
  readonly projectStart: string | null;
  readonly projectFinish: string | null;
  readonly totalDurationDays: number;
  readonly stages: readonly GanttStageAnalysis[];
  readonly phaseRollups: readonly GanttPhaseRollup[];
  readonly edges: readonly GanttDependencyEdge[];
  readonly criticalStageIds: readonly string[];
  readonly unscheduledStageIds: readonly string[];
  readonly dependencyViolations: readonly GanttDependencyEdge[];
  readonly cycles: readonly (readonly string[])[];
}

export interface CascadeShiftItem {
  readonly stageId: string;
  readonly name: string;
  readonly beforeStart: string;
  readonly beforeFinish: string;
  readonly afterStart: string;
  readonly afterFinish: string;
  readonly deltaDays: number;
  readonly reason: string;
}

export interface CascadeShiftPreview {
  readonly rootStageId: string;
  readonly requestedDeltaDays: number;
  readonly updates: readonly CascadeShiftItem[];
  /** True when the shift reaches a dependency cycle, so no downstream updates are offered. */
  readonly blockedByCycle?: boolean;
}

export interface GanttComputeOptions {
  readonly dataDate?: string;
  readonly elementCounts?: ReadonlyMap<string, number>;
  readonly phases?: readonly { readonly id: string; readonly name: string }[];
}

function durationOf(stage: ConstructionStageElement): number | null {
  if (!stage.stage.plannedStart) return null;
  if (stage.stage.kind === "milestone") return 0;
  const finish = stage.stage.plannedFinish ?? stage.stage.plannedStart;
  return Math.max(0, isoToDayIndex(finish) - isoToDayIndex(stage.stage.plannedStart));
}

function requiredSuccessorStart(
  predStart: number,
  predFinish: number,
  succDuration: number,
  type: StageDependencyType,
  lagDays: number,
): number {
  switch (type) {
    case "FS":
      return predFinish + lagDays;
    case "SS":
      return predStart + lagDays;
    case "FF":
      return predFinish + lagDays - succDuration;
    case "SF":
      return predStart + lagDays - succDuration;
  }
}

function maxPredecessorFinish(
  succLateStart: number,
  succLateFinish: number,
  predDuration: number,
  type: StageDependencyType,
  lagDays: number,
): number {
  switch (type) {
    case "FS":
      return succLateStart - lagDays;
    case "SS":
      return succLateStart - lagDays + predDuration;
    case "FF":
      return succLateFinish - lagDays;
    case "SF":
      return succLateFinish - lagDays + predDuration;
  }
}

/** Detect cycles in the stage dependency graph using DFS coloring. */
function findCycles(stageIds: readonly string[], predsByStage: ReadonlyMap<string, readonly StageDependency[]>): string[][] {
  const color = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const seenKey = new Set<string>();

  const dfs = (u: string) => {
    color.set(u, 1);
    stack.push(u);
    for (const dep of predsByStage.get(u) ?? []) {
      const v = dep.predecessorId;
      if (!predsByStage.has(v)) continue;
      const c = color.get(v) ?? 0;
      if (c === 1) {
        const idx = stack.indexOf(v);
        if (idx >= 0) {
          const cycle = [...stack.slice(idx), v];
          const key = [...cycle].sort().join("|");
          if (!seenKey.has(key)) {
            seenKey.add(key);
            cycles.push(cycle);
          }
        }
      } else if (c === 0) {
        dfs(v);
      }
    }
    stack.pop();
    color.set(u, 2);
  };

  for (const id of stageIds) {
    if ((color.get(id) ?? 0) === 0) dfs(id);
  }
  return cycles;
}

/**
 * Pure deterministic Critical Path Method (CPM) + WBS Phase Rollup + Baseline Variance engine.
 * Handles every industry Gantt edge case: FS/SS/FF/SF links with positive lag or negative lead,
 * zero-day milestones, split work segments, baseline slippage, parallel tracks with float,
 * unscheduled stages, dependency violations, and circular dependency detection.
 */
export function computeGanttSchedule(
  stages: readonly ConstructionStageElement[],
  options: GanttComputeOptions = {},
): GanttScheduleAnalysis {
  const ordered = [...stages].sort((a, b) => a.stage.order - b.stage.order || a.stage.name.localeCompare(b.stage.name) || a.id.localeCompare(b.id));
  const byId = new Map(ordered.map((s) => [String(s.id), s]));
  const ids = ordered.map((s) => String(s.id));

  const predsByStage = new Map<string, readonly StageDependency[]>();
  const succsByStage = new Map<string, { readonly successorId: string; readonly dep: StageDependency }[]>();
  for (const id of ids) {
    predsByStage.set(id, (byId.get(id)?.stage.dependencies ?? []).filter((d) => byId.has(d.predecessorId)));
    succsByStage.set(id, []);
  }
  for (const id of ids) {
    for (const dep of predsByStage.get(id) ?? []) {
      succsByStage.get(dep.predecessorId)?.push({ successorId: id, dep });
    }
  }

  const cycles = findCycles(ids, predsByStage);

  /** A stage with planned dates: those dates as day numbers, and the dates the two passes work out from its links. */
  interface ScheduledStage {
    readonly id: string;
    readonly start: number;
    readonly finish: number;
    readonly duration: number;
    earlyStart: number;
    earlyFinish: number;
    lateStart: number;
    lateFinish: number;
  }
  const scheduledById = new Map<string, ScheduledStage>();
  const unscheduledStageIds: string[] = [];

  for (const s of ordered) {
    const sid = String(s.id);
    const d = durationOf(s);
    if (s.stage.plannedStart && d !== null) {
      const sd = isoToDayIndex(s.stage.plannedStart);
      const fd = s.stage.kind === "milestone" ? sd : sd + d;
      scheduledById.set(sid, { id: sid, start: sd, finish: fd, duration: d, earlyStart: sd, earlyFinish: fd, lateStart: 0, lateFinish: 0 });
    } else {
      unscheduledStageIds.push(sid);
    }
  }

  const scheduledStages = [...scheduledById.values()];
  const projectStartDay = scheduledStages.length > 0 ? Math.min(...scheduledStages.map((s) => s.start)) : null;
  const projectFinishDay = scheduledStages.length > 0 ? Math.max(...scheduledStages.map((s) => s.finish)) : null;

  // Forward pass (CPM early start / early finish) — relax up to N passes (safe even if cycles exist)
  if (cycles.length === 0) {
    for (let pass = 0; pass < scheduledStages.length; pass++) {
      let changed = false;
      for (const s of scheduledStages) {
        let nextEs = s.earlyStart;
        for (const dep of predsByStage.get(s.id) ?? []) {
          const pred = scheduledById.get(dep.predecessorId);
          if (!pred) continue;
          const req = requiredSuccessorStart(pred.earlyStart, pred.earlyFinish, s.duration, dep.type, dep.lagDays ?? 0);
          if (req > nextEs) nextEs = req;
        }
        if (nextEs !== s.earlyStart) {
          s.earlyStart = nextEs;
          s.earlyFinish = nextEs + s.duration;
          changed = true;
        }
      }
      if (!changed) break;
    }
  }

  const cpmHorizon = scheduledStages.length > 0 ? Math.max(...scheduledStages.map((s) => s.earlyFinish)) : 0;

  // Backward pass (CPM late start / late finish)
  for (const s of scheduledStages) {
    s.lateFinish = cpmHorizon;
    s.lateStart = cpmHorizon - s.duration;
  }
  if (cycles.length === 0) {
    const lastFirst = [...scheduledStages].reverse();
    for (let pass = 0; pass < lastFirst.length; pass++) {
      let changed = false;
      for (const s of lastFirst) {
        let nextLf = s.lateFinish;
        for (const { successorId, dep } of succsByStage.get(s.id) ?? []) {
          const succ = scheduledById.get(successorId);
          if (!succ) continue;
          const reqLf = maxPredecessorFinish(succ.lateStart, succ.lateFinish, s.duration, dep.type, dep.lagDays ?? 0);
          if (reqLf < nextLf) nextLf = reqLf;
        }
        if (nextLf !== s.lateFinish) {
          s.lateFinish = nextLf;
          s.lateStart = nextLf - s.duration;
          changed = true;
        }
      }
      if (!changed) break;
    }
  }

  const criticalSet = new Set<string>();
  const stageAnalyses: GanttStageAnalysis[] = ordered.map((s) => {
    const sid = String(s.id);
    const kind = s.stage.kind ?? "task";
    const known = scheduledById.get(sid);
    // The stage's own start decides: a stage without one stays undated even when another stage shares its id.
    const dates = s.stage.plannedStart ? known : undefined;
    const scheduled = dates !== undefined;
    const plannedStart = s.stage.plannedStart?.slice(0, 10);
    const plannedFinish = kind === "milestone" ? plannedStart : (s.stage.plannedFinish ?? s.stage.plannedStart)?.slice(0, 10);
    const baselineStart = s.stage.baselineStart?.slice(0, 10);
    const baselineFinish = kind === "milestone" ? baselineStart : (s.stage.baselineFinish ?? s.stage.baselineStart)?.slice(0, 10);

    const startVarianceDays = plannedStart && baselineStart ? isoToDayIndex(plannedStart) - isoToDayIndex(baselineStart) : null;
    const finishVarianceDays = plannedFinish && baselineFinish ? isoToDayIndex(plannedFinish) - isoToDayIndex(baselineFinish) : null;
    const slipStatus: GanttStageAnalysis["slipStatus"] =
      finishVarianceDays === null
        ? "no_baseline"
        : finishVarianceDays > 0
          ? "slipped"
          : finishVarianceDays < 0
            ? "ahead"
            : "on_track";

    let totalFloatDays: number | null = null;
    let freeFloatDays: number | null = null;
    if (dates && cycles.length === 0) {
      totalFloatDays = dates.lateStart - dates.earlyStart;
      const succs = (succsByStage.get(sid) ?? []).flatMap(({ successorId, dep }) => {
        const succ = scheduledById.get(successorId);
        return succ ? [{ succ, dep }] : [];
      });
      if (succs.length === 0) {
        freeFloatDays = cpmHorizon - dates.earlyFinish;
      } else {
        let minGap = Infinity;
        for (const { succ, dep } of succs) {
          const maxF = maxPredecessorFinish(succ.earlyStart, succ.earlyFinish, dates.duration, dep.type, dep.lagDays ?? 0);
          const gap = maxF - dates.earlyFinish;
          if (gap < minGap) minGap = gap;
        }
        freeFloatDays = Number.isFinite(minGap) ? Math.max(0, minGap) : 0;
      }
    }
    const isCritical = scheduled && totalFloatDays !== null && totalFloatDays <= 0;
    if (isCritical) criticalSet.add(sid);

    return {
      id: sid,
      name: s.stage.name,
      order: s.stage.order,
      kind,
      ...(s.stage.phaseId ? { phaseId: s.stage.phaseId } : {}),
      scheduled,
      ...(plannedStart ? { plannedStart } : {}),
      ...(plannedFinish ? { plannedFinish } : {}),
      durationDays: known?.duration ?? null,
      ...(baselineStart ? { baselineStart } : {}),
      ...(baselineFinish ? { baselineFinish } : {}),
      startVarianceDays,
      finishVarianceDays,
      slipStatus,
      percentComplete: s.stage.percentComplete ?? 0,
      segments: s.stage.segments ?? [],
      dependencies: predsByStage.get(sid) ?? [],
      ...(dates
        ? {
            earlyStart: dayIndexToIso(dates.earlyStart),
            earlyFinish: dayIndexToIso(dates.earlyFinish),
            lateStart: dayIndexToIso(dates.lateStart),
            lateFinish: dayIndexToIso(dates.lateFinish),
          }
        : {}),
      totalFloatDays,
      freeFloatDays,
      isCritical,
      elementCount: options.elementCounts?.get(sid) ?? 0,
    };
  });

  // Dependency edges + violation checks against actual planned dates
  const edges: GanttDependencyEdge[] = [];
  for (const s of stageAnalyses) {
    for (const dep of s.dependencies) {
      const pred = scheduledById.get(dep.predecessorId);
      const succ = scheduledById.get(s.id);
      const lag = dep.lagDays ?? 0;
      let violated = false;
      let violationDays = 0;
      if (pred && succ) {
        const reqStart = requiredSuccessorStart(pred.start, pred.finish, succ.duration, dep.type, lag);
        if (succ.start < reqStart) {
          violated = true;
          violationDays = reqStart - succ.start;
        }
      }
      edges.push({
        predecessorId: dep.predecessorId,
        successorId: s.id,
        type: dep.type,
        lagDays: lag,
        violated,
        violationDays,
        critical: criticalSet.has(dep.predecessorId) && criticalSet.has(s.id),
      });
    }
  }

  // WBS Parent Design Phase summary rollups
  const phaseNameMap = new Map((options.phases ?? []).map((p) => [p.id, p.name]));
  const phaseOrder: string[] = [];
  const byPhase = new Map<string, GanttStageAnalysis[]>();
  for (const p of options.phases ?? []) {
    phaseOrder.push(p.id);
    byPhase.set(p.id, []);
  }
  for (const s of stageAnalyses) {
    if (!s.phaseId) continue;
    const inPhase = byPhase.get(s.phaseId);
    if (inPhase) {
      inPhase.push(s);
      continue;
    }
    phaseOrder.push(s.phaseId);
    byPhase.set(s.phaseId, [s]);
  }
  const phaseRollups: GanttPhaseRollup[] = [];
  for (const phaseId of phaseOrder) {
    const kids = byPhase.get(phaseId) ?? [];
    if (kids.length === 0) continue;
    const dated = kids.flatMap(({ plannedStart, plannedFinish }) =>
      plannedStart && plannedFinish ? [{ start: isoToDayIndex(plannedStart), finish: isoToDayIndex(plannedFinish) }] : []);
    const minS = dated.length > 0 ? Math.min(...dated.map((k) => k.start)) : null;
    const maxF = dated.length > 0 ? Math.max(...dated.map((k) => k.finish)) : null;
    const totalWeight = kids.reduce((acc, k) => acc + Math.max(1, k.durationDays ?? 1), 0);
    const weightedPct = kids.reduce((acc, k) => acc + k.percentComplete * Math.max(1, k.durationDays ?? 1), 0);
    phaseRollups.push({
      phaseId,
      phaseName: phaseNameMap.get(phaseId) ?? phaseId,
      stageIds: kids.map((k) => k.id),
      ...(minS !== null ? { plannedStart: dayIndexToIso(minS) } : {}),
      ...(maxF !== null ? { plannedFinish: dayIndexToIso(maxF) } : {}),
      durationDays: minS !== null && maxF !== null ? Math.max(0, maxF - minS) : null,
      elementCount: kids.reduce((acc, k) => acc + k.elementCount, 0),
      percentComplete: totalWeight > 0 ? Math.round((weightedPct / totalWeight) * 10) / 10 : 0,
      hasCritical: kids.some((k) => k.isCritical),
    });
  }

  const defaultDataDate =
    projectStartDay !== null
      ? dayIndexToIso(projectStartDay + Math.round(((projectFinishDay ?? projectStartDay) - projectStartDay) * 0.35))
      : new Date().toISOString().slice(0, 10);

  return {
    dataDate: options.dataDate ? options.dataDate.slice(0, 10) : defaultDataDate,
    projectStart: projectStartDay !== null ? dayIndexToIso(projectStartDay) : null,
    projectFinish: projectFinishDay !== null ? dayIndexToIso(projectFinishDay) : null,
    totalDurationDays: projectStartDay !== null && projectFinishDay !== null ? Math.max(0, projectFinishDay - projectStartDay) : 0,
    stages: stageAnalyses,
    phaseRollups,
    edges,
    criticalStageIds: [...criticalSet],
    unscheduledStageIds,
    dependencyViolations: edges.filter((e) => e.violated),
    cycles,
  };
}

/**
 * Preview cascading date shifts across downstream FS/SS/FF/SF dependents when a stage is shifted by `deltaDays`.
 * Pure read-only preview — callers decide whether to commit the suggested edits.
 */
export function previewStageCascadeShift(
  stages: readonly ConstructionStageElement[],
  rootStageId: string,
  deltaDays: number,
): CascadeShiftPreview {
  const delta = Math.round(deltaDays);
  const byId = new Map(stages.map((s) => [String(s.id), s]));
  const root = byId.get(rootStageId);
  if (!root || !root.stage.plannedStart || delta === 0) {
    return { rootStageId, requestedDeltaDays: delta, updates: [] };
  }

  const succs = new Map<string, { readonly successorId: string; readonly dep: StageDependency }[]>();
  for (const s of stages) {
    const sid = String(s.id);
    for (const dep of s.stage.dependencies ?? []) {
      const list = succs.get(dep.predecessorId) ?? [];
      list.push({ successorId: sid, dep });
      succs.set(dep.predecessorId, list);
    }
  }

  // A cycle reachable from the root has no stable downstream dates: block the cascade.
  const onPath = new Set<string>();
  const settled = new Set<string>();
  const reachesCycle = (id: string): boolean => {
    if (onPath.has(id)) return true;
    if (settled.has(id)) return false;
    onPath.add(id);
    for (const { successorId } of succs.get(id) ?? []) {
      if (reachesCycle(successorId)) return true;
    }
    onPath.delete(id);
    settled.add(id);
    return false;
  };
  if (reachesCycle(rootStageId)) {
    return { rootStageId, requestedDeltaDays: delta, updates: [], blockedByCycle: true };
  }

  const nextStart = new Map<string, number>();
  const nextFinish = new Map<string, number>();
  const origStart = new Map<string, number>();
  const origFinish = new Map<string, number>();
  const durs = new Map<string, number>();
  const reasons = new Map<string, string>();

  for (const s of stages) {
    const sid = String(s.id);
    const d = durationOf(s);
    if (!s.stage.plannedStart || d === null) continue;
    const sd = isoToDayIndex(s.stage.plannedStart);
    const fd = s.stage.kind === "milestone" ? sd : sd + d;
    origStart.set(sid, sd);
    origFinish.set(sid, fd);
    nextStart.set(sid, sd);
    nextFinish.set(sid, fd);
    durs.set(sid, d);
  }

  const rStart = origStart.get(rootStageId);
  const rDur = durs.get(rootStageId);
  if (rStart === undefined || rDur === undefined) return { rootStageId, requestedDeltaDays: delta, updates: [] };
  nextStart.set(rootStageId, rStart + delta);
  nextFinish.set(rootStageId, rStart + delta + rDur);
  reasons.set(rootStageId, `Shifted ${delta > 0 ? `+${delta}` : delta}d directly`);

  const queue: string[] = [rootStageId];
  let guardCount = 0;
  while (queue.length > 0 && guardCount < stages.length * stages.length + 10) {
    guardCount++;
    const predId = queue.shift();
    if (predId === undefined) break;
    const ps = nextStart.get(predId);
    const pf = nextFinish.get(predId);
    if (ps === undefined || pf === undefined) continue;
    for (const { successorId, dep } of succs.get(predId) ?? []) {
      const curStart = nextStart.get(successorId);
      const dur = durs.get(successorId);
      if (curStart === undefined || dur === undefined) continue;
      const reqStart = requiredSuccessorStart(ps, pf, dur, dep.type, dep.lagDays ?? 0);
      if (reqStart > curStart) {
        nextStart.set(successorId, reqStart);
        nextFinish.set(successorId, reqStart + dur);
        const predName = byId.get(predId)?.stage.name ?? predId;
        const lagTxt = dep.lagDays ? ` (${dep.lagDays > 0 ? `+${dep.lagDays}` : dep.lagDays}d)` : "";
        reasons.set(successorId, `Driven by ${predName} [${dep.type}${lagTxt}]`);
        queue.push(successorId);
      }
    }
  }

  const updates: CascadeShiftItem[] = [];
  for (const s of stages) {
    const sid = String(s.id);
    const os = origStart.get(sid);
    const of = origFinish.get(sid);
    const ns = nextStart.get(sid);
    const nf = nextFinish.get(sid);
    if (os === undefined || of === undefined || ns === undefined || nf === undefined || ns === os) continue;
    updates.push({
      stageId: sid,
      name: s.stage.name,
      beforeStart: dayIndexToIso(os),
      beforeFinish: dayIndexToIso(of),
      afterStart: dayIndexToIso(ns),
      afterFinish: dayIndexToIso(nf),
      deltaDays: ns - os,
      reason: reasons.get(sid) ?? "Cascaded from predecessor",
    });
  }

  return { rootStageId, requestedDeltaDays: delta, updates };
}
