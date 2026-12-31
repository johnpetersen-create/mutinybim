// SPDX-License-Identifier: Apache-2.0
import { MAX_STAGE_NAME, MAX_SEGMENTS, MAX_DEPENDENCIES, MAX_LAG_DAYS } from "../construction/stage-limits";
import { takesStage } from "../construction/commands";
import { constructionStages } from "../construction/members";
import { isPlannedDate } from "../construction/stage-dates";
import { GLOBAL_PARTITION } from "../partition";
import type { ConstructionStageBody, ConstructionStageElement, StageDependency, StageSegment } from "../qto/types";
import { currentSchemaVersion } from "../schema-version/registry";
import type { BimElement, ElementId, ModelState } from "../types";
import { importElementId } from "./rules";
import type {
  ImportWorkSchedule,
  ImportWorkScheduleLeftOutLink,
  ImportWorkScheduleReport,
  ImportWorkScheduleUnmatchedProduct,
  ImportWorkTask,
} from "./types";

/**
 * Work schedules from an imported file (#2306, later step 3): reads primary
 * schedules (planned/actual) and optional baseline schedules into
 * `construction_stage` records, restores planned and baseline dates without
 * inventing missing ones, restores recorded completion, maps nested leaf work
 * windows to split segments (and nested WBS sub-tasks with own links/products
 * to stages), wires sequence links and assigns converted elements.
 */

export const IMPORT_WORK_SCHEDULE_DETAILS_NAMED = 20;

function ifcGlobalIdOf(r: BimElement): string | undefined {
  if (!("provenance" in r)) return undefined;
  const id: unknown = r.provenance?.ifcGlobalId;
  return typeof id === "string" ? id : undefined;
}

function counted(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function isBaselineSchedule(schedule: ImportWorkSchedule): boolean {
  if (schedule.predefinedType === "BASELINE") return true;
  if (
    (schedule.predefinedType === null || schedule.predefinedType === "USERDEFINED" || schedule.predefinedType === "NOTDEFINED") &&
    schedule.purpose?.trim().toLowerCase() === "baseline"
  ) {
    return true;
  }
  return false;
}

function validDate(d: string | null): string | null {
  if (typeof d !== "string") return null;
  const day = d.slice(0, 10);
  return isPlannedDate(day) ? day : null;
}

interface BaselineDates {
  readonly start: string;
  readonly finish: string;
}

function baselineDatesOf(task: ImportWorkTask): BaselineDates | null {
  const start = validDate(task.start);
  const finish = task.isMilestone ? start : validDate(task.finish);
  if (!start || !finish || start > finish) return null;
  return { start, finish };
}

/** Index identifiers and names without choosing between duplicate matches. A
 * segment cannot be referenced as a predecessor or controlled independently. */
function indexTasks(schedules: readonly ImportWorkSchedule[]) {
  const byIdent = new Map<string, ImportWorkTask | null>();
  const byName = new Map<string, ImportWorkTask | null>();
  const referenced = new Set<string>();
  const seen = new Set<ImportWorkTask>();
  const index = (task: ImportWorkTask) => {
    if (seen.has(task)) return;
    seen.add(task);
    for (const link of task.predecessors) referenced.add(link.predecessorId);
    const ident = task.identification?.trim();
    const key = task.name?.trim().toLowerCase();
    if (ident) byIdent.set(ident, byIdent.has(ident) ? null : task);
    if (key) byName.set(key, byName.has(key) ? null : task);
    for (const child of task.nestedTasks) index(child);
  };
  for (const schedule of schedules) for (const task of schedule.tasks) {
    referenced.add(task.sourceId);
    index(task);
  }
  return { byIdent, byName, referenced };
}

function isSplitSegmentChild(child: ImportWorkTask): boolean {
  if (child.completion !== null || child.invalidCompletion !== undefined) return false;
  if (child.isMilestone || child.nestedTasks.length > 0 || child.assignedProductIds.length > 0 || child.predecessors.length > 0) return false;
  const start = validDate(child.start);
  const finish = validDate(child.finish);
  return start !== null && finish !== null && start <= finish;
}

function trimLabel(raw: string | null): string | undefined {
  const t = raw?.trim() ?? "";
  return t === "" ? undefined : t.slice(0, MAX_STAGE_NAME);
}

function uniqueName(raw: string, used: Set<string>): string {
  const base = raw.trim().slice(0, MAX_STAGE_NAME) || "Imported stage";
  if (!used.has(base.toLowerCase())) {
    used.add(base.toLowerCase());
    return base;
  }
  for (let n = 2; ; n++) {
    const suffix = ` (${n})`;
    const candidate = `${base.slice(0, MAX_STAGE_NAME - suffix.length)}${suffix}`;
    if (!used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase());
      return candidate;
    }
  }
}

export interface ImportedWorkSchedule {
  readonly report: ImportWorkScheduleReport;
  readonly notes: readonly string[];
}

/**
 * Plan imported work schedules into `construction_stage` records appended to `records`,
 * and stamp `constructionStageId` on matched converted elements in place.
 * Returns null when the file holds no work schedules with tasks.
 */
export function storeImportedWorkSchedule(input: {
  readonly records: BimElement[];
  readonly workSchedules: readonly ImportWorkSchedule[];
  readonly converted: ReadonlyMap<string, ElementId>;
  readonly sharedIds: ReadonlySet<string>;
  readonly model: ModelState;
  readonly referenceId: string;
  readonly sourceId: string;
  readonly sourceKey: string;
  readonly blocked?: string;
}): ImportedWorkSchedule | null {
  const populated = input.workSchedules.filter((ws) => ws.tasks.length > 0);
  if (populated.length === 0) return null;

  const baselines = populated.filter(isBaselineSchedule);
  const primaries = populated.filter((ws) => !isBaselineSchedule(ws));
  // Prefer PLANNED before ACTUAL before untyped when multiple primary schedules appear.
  const rank = (ws: ImportWorkSchedule) => (ws.predefinedType === "PLANNED" ? 0 : ws.predefinedType === "ACTUAL" ? 1 : 2);
  primaries.sort((a, b) => rank(a) - rank(b));

  const emptyReport: ImportWorkScheduleReport = {
    schedules: primaries.length,
    baselineSchedules: baselines.length,
    stages: 0,
    milestones: 0,
    segments: 0,
    baselineDates: 0,
    completions: 0,
    sequences: 0,
    assignments: 0,
    unmatchedProducts: 0,
    unmatchedProductDetails: [],
    linksLeftOut: 0,
    linksLeftOutDetails: [],
  };

  if (input.blocked) {
    return {
      report: emptyReport,
      notes: [`Left the file's work schedule in the linked file: ${input.blocked}.`],
    };
  }

  if (primaries.length === 0) {
    return {
      report: emptyReport,
      notes: ["The file holds only a baseline work schedule with no planned schedule; no construction stages were created."],
    };
  }

  const primary = indexTasks(primaries);
  const baseline = indexTasks(baselines);
  // Match uniquely on both sides. Names may fill a missing identification,
  // but never override conflicting or ambiguous identifiers.
  const baselineFor = (task: ImportWorkTask): BaselineDates | null => {
    const ident = task.identification?.trim();
    if (ident && baseline.byIdent.has(ident)) {
      const candidate = baseline.byIdent.get(ident);
      return candidate && primary.byIdent.get(ident) === task ? baselineDatesOf(candidate) : null;
    }
    const key = task.name?.trim().toLowerCase();
    const candidate = key && primary.byName.get(key) === task ? baseline.byName.get(key) : null;
    return candidate && !(ident && candidate.identification?.trim()) ? baselineDatesOf(candidate) : null;
  };

  // Flatten tasks into stages: split-segment leaf children attach to their parent stage's `segments`;
  // nested WBS sub-tasks with own links, products, milestones, or deeper nesting become stages in WBS order.
  interface PlannedTask {
    readonly task: ImportWorkTask;
    readonly stageId: ElementId;
    readonly segments: readonly StageSegment[];
  }

  const usedIds = new Set<string>();
  for (const r of input.records) usedIds.add(r.id);

  const allocateStageId = (sourceTaskId: string): ElementId => {
    const taken = (id: string) => usedIds.has(id) || Object.hasOwn(input.model.elements, id);
    const base = importElementId(input.sourceKey, sourceTaskId, "construction_stage");
    if (!taken(base)) {
      usedIds.add(base);
      return base;
    }
    for (let n = 2; ; n++) {
      const candidate = importElementId(input.sourceKey, `${sourceTaskId}-${n}`, "construction_stage");
      if (!taken(candidate)) {
        usedIds.add(candidate);
        return candidate;
      }
    }
  };

  const planned: PlannedTask[] = [];
  const taskToStageId = new Map<string, ElementId>();
  const seenTaskSource = new Set<string>();
  const extraNotes: string[] = [];

  const collect = (task: ImportWorkTask) => {
    if (seenTaskSource.has(task.sourceId)) return;
    seenTaskSource.add(task.sourceId);
    const stageId = allocateStageId(task.sourceId);
    taskToStageId.set(task.sourceId, stageId);

    const canBeSplitSegments = !task.isMilestone && task.nestedTasks.length > 0 && task.nestedTasks.length <= MAX_SEGMENTS
      && task.nestedTasks.every((child) => isSplitSegmentChild(child) && !primary.referenced.has(child.sourceId) && !baselineFor(child));
    if (canBeSplitSegments) {
      const segs: StageSegment[] = [];
      for (const child of task.nestedTasks) {
        const start = validDate(child.start);
        const finish = validDate(child.finish);
        if (!start || !finish) continue;
        const label = trimLabel(child.name);
        segs.push({ start, finish, ...(label ? { label } : {}) });
      }
      planned.push({ task, stageId, segments: segs });
      return;
    }

    planned.push({ task, stageId, segments: [] });
    for (const child of task.nestedTasks) collect(child);
  };

  for (const schedule of primaries) for (const task of schedule.tasks) collect(task);
  if (planned.length === 0) return null;

  const existingStages = constructionStages(input.model.elements);
  const usedNames = new Set(existingStages.map((s) => s.stage.name.trim().toLowerCase()));
  let nextOrder = existingStages.length === 0 ? 1 : Math.max(...existingStages.map((s) => s.stage.order)) + 1;

  const recordIndex = new Map<string, number>();
  input.records.forEach((r, i) => recordIndex.set(r.id, i));
  const assignedElements = new Set<string>();

  const unmatchedProductDetails: ImportWorkScheduleUnmatchedProduct[] = [];
  let unmatchedProducts = 0;
  const noteUnmatched = (taskId: string, productId: string, reason: string) => {
    unmatchedProducts++;
    if (unmatchedProductDetails.length < IMPORT_WORK_SCHEDULE_DETAILS_NAMED) {
      unmatchedProductDetails.push({ taskId, productId, reason });
    }
  };

  const linksLeftOutDetails: ImportWorkScheduleLeftOutLink[] = [];
  let linksLeftOut = 0;
  const noteLeftOutLink = (taskId: string, predecessorId: string, reason: string) => {
    linksLeftOut++;
    if (linksLeftOutDetails.length < IMPORT_WORK_SCHEDULE_DETAILS_NAMED) {
      linksLeftOutDetails.push({ taskId, predecessorId, reason });
    }
  };

  let milestones = 0;
  let segmentsCount = 0;
  let baselineDates = 0;
  let completions = 0;
  let sequences = 0;
  let assignments = 0;
  const createdStages: ConstructionStageElement[] = [];

  for (const item of planned) {
    const { task, stageId, segments } = item;
    const order = nextOrder++;
    const rawName = task.name?.trim() || task.identification?.trim() || `Stage ${order}`;
    const name = uniqueName(rawName, usedNames);

    // Planned dates: never fabricate missing dates or repair inverted ones.
    const start = validDate(task.start);
    const finish = task.isMilestone ? start : validDate(task.finish);
    let plannedStart: string | undefined;
    let plannedFinish: string | undefined;
    if (start && finish) {
      if (start <= finish) {
        plannedStart = start;
        plannedFinish = finish;
      } else {
        extraNotes.push(`Task "${name}" has a finish date (${finish}) before its start date (${start}); left undated.`);
      }
    } else if (start) {
      plannedStart = start;
    } else if (finish) {
      plannedFinish = finish;
    }

    const matchedBaseline = baselineFor(task);
    let baselineStart: string | undefined;
    let baselineFinish: string | undefined;
    if (matchedBaseline) {
      baselineStart = matchedBaseline.start;
      baselineFinish = task.isMilestone ? matchedBaseline.start : matchedBaseline.finish;
      baselineDates++;
    }

    // Completion ratio [0, 1] -> percentComplete [0, 100], omitted when absent.
    let percentComplete: number | undefined;
    if (task.completion !== null && Number.isFinite(task.completion) && task.completion >= 0 && task.completion <= 1) {
      percentComplete = Math.round(task.completion * 1000) / 10;
      completions++;
    } else if (task.invalidCompletion !== undefined) {
      extraNotes.push(`Task "${name}" has completion ${task.invalidCompletion} outside 0..1; left unrecorded.`);
    }

    // Predecessor links mapped to imported stage ids.
    const deps: StageDependency[] = [];
    const seenDep = new Set<string>();
    for (const seq of task.predecessors) {
      if (!seq.type) {
        noteLeftOutLink(task.sourceId, seq.predecessorId, `its sequence type "${seq.rawType ?? ""}" is not FS, SS, FF or SF`);
        continue;
      }
      const predStageId = taskToStageId.get(seq.predecessorId);
      if (!predStageId) {
        noteLeftOutLink(task.sourceId, seq.predecessorId, "its predecessor task is not in the imported schedule");
        continue;
      }
      if (predStageId === stageId) {
        noteLeftOutLink(task.sourceId, seq.predecessorId, "it links the task to itself");
        continue;
      }
      if (seq.lagDays === null || !Number.isInteger(seq.lagDays) || Math.abs(seq.lagDays) > MAX_LAG_DAYS) {
        noteLeftOutLink(task.sourceId, seq.predecessorId, `its lag is not a whole number of calendar days from -${MAX_LAG_DAYS} to ${MAX_LAG_DAYS}`);
        continue;
      }
      const key = `${predStageId}|${seq.type}|${seq.lagDays}`;
      if (seenDep.has(key)) continue;
      if (deps.length >= MAX_DEPENDENCIES) {
        noteLeftOutLink(task.sourceId, seq.predecessorId, `the task already has ${MAX_DEPENDENCIES} links`);
        continue;
      }
      seenDep.add(key);
      deps.push({ predecessorId: predStageId, type: seq.type, ...(seq.lagDays !== 0 ? { lagDays: seq.lagDays } : {}) });
      sequences++;
    }

    // Product assignments stamped on converted elements.
    const seenProduct = new Set<string>();
    for (const productSourceId of task.assignedProductIds) {
      if (seenProduct.has(productSourceId)) continue;
      seenProduct.add(productSourceId);
      const elementId = input.converted.get(productSourceId);
      const idx = elementId === undefined || input.sharedIds.has(productSourceId) ? undefined : recordIndex.get(elementId);
      const record = idx === undefined ? undefined : input.records[idx];
      if (idx === undefined || !record) {
        noteUnmatched(task.sourceId, productSourceId, "it stays in the linked model");
        continue;
      }
      if (ifcGlobalIdOf(record) !== productSourceId) {
        noteUnmatched(task.sourceId, productSourceId, `it came in as part of ${record.id}`);
        continue;
      }
      if (!takesStage(record)) {
        noteUnmatched(task.sourceId, productSourceId, `a ${record.kind.replace(/_/g, " ")} doesn't take a construction stage`);
        continue;
      }
      if (assignedElements.has(record.id)) {
        noteUnmatched(task.sourceId, productSourceId, "it is already assigned to another construction stage");
        continue;
      }
      assignedElements.add(record.id);
      input.records[idx] = { ...record, constructionStageId: stageId } as BimElement;
      assignments++;
    }

    if (task.isMilestone) milestones++;
    segmentsCount += segments.length;

    const body: ConstructionStageBody = {
      name,
      order,
      ...(task.isMilestone ? { kind: "milestone" as const } : {}),
      ...(plannedStart ? { plannedStart } : {}),
      ...(plannedFinish ? { plannedFinish } : {}),
      ...(baselineStart ? { baselineStart } : {}),
      ...(baselineFinish ? { baselineFinish } : {}),
      ...(percentComplete !== undefined ? { percentComplete } : {}),
      ...(deps.length > 0 ? { dependencies: deps } : {}),
      ...(segments.length > 0 ? { segments } : {}),
    };

    createdStages.push({
      id: stageId,
      kind: "construction_stage",
      version: 0,
      authoredRev: {},
      partition: GLOBAL_PARTITION,
      schemaVersion: currentSchemaVersion("construction_stage"),
      provenance: { ifcReferenceId: input.referenceId, source: input.sourceId, ifcGlobalId: task.sourceId },
      stage: body,
    });
  }

  for (const stage of createdStages) input.records.push(stage);

  const report: ImportWorkScheduleReport = {
    schedules: primaries.length,
    baselineSchedules: baselines.length,
    stages: createdStages.length,
    milestones,
    segments: segmentsCount,
    baselineDates,
    completions,
    sequences,
    assignments,
    unmatchedProducts,
    unmatchedProductDetails,
    linksLeftOut,
    linksLeftOutDetails,
  };

  const notes: string[] = [];
  if (createdStages.length > 0) {
    const parts = [
      counted(createdStages.length, "construction stage", "construction stages"),
      ...(milestones > 0 ? [counted(milestones, "milestone", "milestones")] : []),
      ...(segmentsCount > 0 ? [counted(segmentsCount, "split segment", "split segments")] : []),
      ...(baselineDates > 0 ? [counted(baselineDates, "baseline date window", "baseline date windows")] : []),
      ...(sequences > 0 ? [counted(sequences, "dependency link", "dependency links")] : []),
      ...(assignments > 0 ? [counted(assignments, "assigned element", "assigned elements")] : []),
    ];
    notes.push(`Imported work schedule: ${parts.join(", ")}.`);
  }
  if (unmatchedProducts > 0) {
    const shown = unmatchedProductDetails.slice(0, 3).map((u) => `${u.productId} (${u.reason})`);
    const more = unmatchedProducts > shown.length ? `, and ${unmatchedProducts - shown.length} more` : "";
    notes.push(`Left ${counted(unmatchedProducts, "scheduled product assignment", "scheduled product assignments")} unmatched: ${shown.join("; ")}${more}.`);
  }
  if (linksLeftOut > 0) {
    const shown = linksLeftOutDetails.slice(0, 3).map((l) => `${l.predecessorId} -> ${l.taskId} (${l.reason})`);
    const more = linksLeftOut > shown.length ? `, and ${linksLeftOut - shown.length} more` : "";
    notes.push(`Left ${counted(linksLeftOut, "schedule link", "schedule links")} out: ${shown.join("; ")}${more}.`);
  }
  notes.push(...extraNotes);

  return { report, notes };
}
