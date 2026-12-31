import { MAX_EDIT_BATCH_STEPS, elementsOfKind, executeCommand, runLabel, sameSize, sizeLabel, systemKindsWithAdapter, type BimElement, type Command, type ElementId, type MepSystem, type ModelState, type RunSegment, type RunSize } from "@permitzip/bim-kernel";
import { sizingCriteriaFor, suggestDuctSize, type ResolvedSizingCriteria } from "./duct-sizing";
import { ductPerformance } from "./pressure";

/**
 * Mechanical › Analyze › Size ducts (round 15): every duct run of an air
 * system sized from the airflow it carries, by that system's own sizing rule
 * (its friction rate, velocity limit and aspect ratio from Systems, else its
 * kind's typical values; round 12's `sizingCriteriaFor`). A run is what
 * `resize_run` resizes as one: straight pieces of one size joined through
 * elbows, offsets and caps. A rectangular run keeps its depth (the ceiling
 * set it) and widens or narrows; when no width at that depth carries its
 * airflow, the plan says the depth changes. A round run takes the next
 * standard size.
 *
 * The plan changes nothing: it lists each change, each run kept and each run
 * it can't size with the reason, and one `batch_edits` that resizes them all
 * as one undo. A batch lands whole or not at all, so every resize is tried on
 * a working copy first: one the model refuses (a diffuser's neck is smaller
 * than its branch would be) is named, and the rest still go. It reads the
 * system's own duct pieces from the kind index, never a pass over the model.
 */

type Elements = Readonly<Record<string, BimElement>>;

const DUCT = "duct";
const PASS_THROUGH = new Set(["elbow", "cap", "offset"]);

export interface DuctRunSizeChange {
  readonly runId: ElementId;
  readonly systemId: ElementId;
  readonly label: string;
  readonly from: RunSize;
  readonly to: RunSize;
  readonly cfm: number;
  readonly velocityFpm: number;
  readonly frictionInPer100Ft: number;
  /** What set the size: the friction rate, the velocity limit, or the widest branch it carries (a trunk stays wider than its taps). */
  readonly limitedBy: "friction" | "velocity" | "branches";
  /** False when a rectangular run changes depth, because no width at its own depth carries the airflow. */
  readonly heightHeld: boolean;
}

export interface DuctRunSizeRefusal {
  readonly runId: ElementId;
  readonly systemId: ElementId;
  readonly label: string;
  readonly reason: string;
}

export interface AirSystemSizing {
  readonly systemId: ElementId;
  readonly name: string;
  readonly criteria: ResolvedSizingCriteria;
  /** Criteria that fell back to the kind's typical value (not set on the system). */
  readonly typical: readonly string[];
  readonly runs: number;
}

export interface AirSystemSizePlan {
  readonly systems: readonly AirSystemSizing[];
  readonly changes: readonly DuctRunSizeChange[];
  /** Runs already the size their airflow calls for. */
  readonly kept: number;
  readonly refused: readonly DuctRunSizeRefusal[];
  /** One `batch_edits` resizing every change; empty when nothing changes. */
  readonly commands: readonly Command[];
}

function airSystem(elements: Elements, id: ElementId | string): MepSystem | null {
  const s = elements[id];
  if (s?.kind !== "mep_system") return null;
  return new Set(systemKindsWithAdapter("mechanical")).has(s.systemKind) ? s : null;
}

/** The air systems the selection is on: a duct piece's own system, a part's through the duct its connectors join. */
export function airSystemsOfSelection(elements: Elements, selectedIds: readonly string[]): ElementId[] {
  const out = new Set<ElementId>();
  const add = (systemId: ElementId) => {
    if (airSystem(elements, systemId)) out.add(systemId);
  };
  for (const id of selectedIds) {
    const el = elements[id];
    if (!el) continue;
    if (el.kind === "mep_system") add(el.id);
    else if ((el.kind === "run_segment" || el.kind === "run_fitting") && el.domain === DUCT) add(el.systemId);
    else if (el.kind === "part") {
      for (const link of Object.values(el.links ?? {})) {
        const other = link ? elements[link.elementId] : undefined;
        if ((other?.kind === "run_segment" || other?.kind === "run_fitting") && other.domain === DUCT) add(other.systemId);
      }
    }
  }
  return [...out];
}

/** The system's duct pieces grouped into runs the way `resize_run` walks them, each with the elbows, offsets and caps it passes through. */
function runsOf(elements: Elements, segments: readonly RunSegment[]): { readonly segments: readonly RunSegment[]; readonly fittings: ReadonlySet<ElementId> }[] {
  const seen = new Set<ElementId>();
  const runs: { readonly segments: readonly RunSegment[]; readonly fittings: ReadonlySet<ElementId> }[] = [];
  for (const start of segments) {
    if (seen.has(start.id) || start.flex) continue;
    const run: RunSegment[] = [];
    const stack: ElementId[] = [start.id];
    const fittings = new Set<ElementId>();
    while (stack.length > 0) {
      const id = stack.pop();
      if (id === undefined) continue;
      const el = elements[id];
      if (el?.kind === "run_segment") {
        if (seen.has(el.id) || el.flex || !sameSize(el.size, start.size)) continue;
        seen.add(el.id);
        run.push(el);
        for (const link of [el.links.start, el.links.end]) if (link) stack.push(link.elementId);
      } else if (el?.kind === "run_fitting" && PASS_THROUGH.has(el.fittingType) && !fittings.has(el.id)) {
        fittings.add(el.id);
        for (const p of el.ports) if (p.link) stack.push(p.link.elementId);
      }
    }
    if (run.length > 0) runs.push({ segments: run, fittings });
  }
  return runs;
}

const r = (v: number, k = 1000) => Math.round(v * k) / k;
const IN = 25.4;
/** A trunk stays at least this much wider than the widest branch it carries, for the takeoff's collar. */
const BRANCH_MARGIN_MM = 2 * IN;

const planWidth = (size: RunSize): number => (size.shape === "round" ? size.diameter : size.shape === "rect" || size.shape === "oval" ? size.width : 0);

/** One branch opening on a duct piece: its size as drawn, and the piece that leaves through it. */
interface BranchOpening {
  readonly size: RunSize;
  readonly pieceId: ElementId | null;
}

/** The branches tapped into each duct piece, by the piece they are hosted on. */
function branchOpenings(elements: Elements, wanted: ReadonlySet<ElementId>): Map<ElementId, BranchOpening[]> {
  const out = new Map<ElementId, BranchOpening[]>();
  for (const f of elementsOfKind(elements, "run_fitting")) {
    if (f.domain !== DUCT || !wanted.has(f.systemId) || !f.host) continue;
    const list = out.get(f.host.segmentId) ?? [];
    for (const p of f.ports) list.push({ size: p.size, pieceId: p.link?.elementId ?? null });
    out.set(f.host.segmentId, list);
  }
  return out;
}

/** The size at least `minWidthMm` wide: the same depth for rectangular (next even inch), the next standard diameter for round. */
function atLeastWide(size: RunSize, minWidthMm: number): RunSize | null {
  // Millimetres back to inches can land a hair over a whole size (16.000000000000004), which would round up to the next one.
  const inches = r(minWidthMm / IN);
  if (size.shape === "rect") return { shape: "rect", width: Math.round(Math.ceil(inches / 2) * 2 * IN * 1000) / 1000, height: size.height };
  if (size.shape === "round") {
    const d = inches <= 20 ? Math.ceil(inches) : Math.ceil(inches / 2) * 2;
    return { shape: "round", diameter: Math.round(d * IN * 1000) / 1000 };
  }
  return null;
}

type SizePick = Pick<DuctRunSizeChange, "velocityFpm" | "frictionInPer100Ft" | "limitedBy" | "heightHeld"> & { readonly size: RunSize };

/** A run with a size its airflow calls for, before its branches have a say. */
interface SizableRun {
  readonly id: ElementId;
  readonly system: MepSystem;
  readonly label: string;
  readonly from: RunSize;
  readonly insulation: RunSegment["insulation"];
  readonly cfm: number;
  readonly pick: SizePick;
  readonly branches: readonly BranchOpening[];
}

type RunTarget = { readonly pick: SizePick } | { readonly reason: string };

const sizeKey = (size: RunSize): string => JSON.stringify(size);

/**
 * What each run should become, branches before the duct that carries them, so
 * a trunk is made wider than its branches will be, not than they were. A size
 * the model already refused isn't asked for again: that run keeps its own.
 */
function targetsOf(runs: readonly SizableRun[], ownerOf: ReadonlyMap<ElementId, number>, refusedSizes: ReadonlyMap<number, ReadonlyMap<string, string>>): Map<number, RunTarget> {
  const targets = new Map<number, RunTarget>();
  const visiting = new Set<number>();
  const branchesOf = (i: number) => (runs[i]?.branches ?? []).map((b) => ({ size: b.size, run: b.pieceId === null ? undefined : ownerOf.get(b.pieceId) }));
  const settle = (i: number, run: SizableRun): RunTarget => {
    const widest = Math.max(0, ...branchesOf(i).map((b) => {
      const target = b.run === undefined ? undefined : targets.get(b.run);
      return planWidth(target && "pick" in target ? target.pick.size : b.size);
    }));
    let pick = run.pick;
    const minWidth = widest > 0 ? widest + BRANCH_MARGIN_MM : 0;
    if (planWidth(pick.size) < minWidth) {
      const wider = atLeastWide(pick.size, minWidth);
      const perf = wider ? ductPerformance(run.cfm, wider, run.insulation, run.system.design) : null;
      if (!wider || !perf) return { reason: `${run.label}: no size carries its airflow and stays wider than its ${Math.round(widest / IN)}" branches` };
      pick = { size: wider, velocityFpm: perf.velocityFpm, frictionInPer100Ft: perf.frictionInPer100Ft, limitedBy: "branches", heightHeld: pick.heightHeld };
    }
    const refusal = refusedSizes.get(i)?.get(sizeKey(pick.size));
    return refusal === undefined ? { pick } : { reason: refusal };
  };
  for (let root = 0; root < runs.length; root++) {
    // Depth first without recursion: a run is settled once every branch off it is.
    const stack = [root];
    while (stack.length > 0) {
      const i = stack[stack.length - 1] as number;
      const run = runs[i];
      if (!run || targets.has(i)) {
        stack.pop();
        continue;
      }
      const waiting = visiting.has(i) ? [] : branchesOf(i).flatMap((b) => (b.run !== undefined && !targets.has(b.run) && !visiting.has(b.run) ? [b.run] : []));
      visiting.add(i);
      if (waiting.length > 0) stack.push(...waiting);
      else {
        targets.set(i, settle(i, run));
        stack.pop();
      }
    }
  }
  return targets;
}

/**
 * The resizes the model takes, in the order it takes them. Each is tried on
 * the model the ones before it leave, branches first; one that waits on its
 * trunk growing goes after it. When a run can't change, the rest are worked
 * out again around the size it keeps.
 */
function resizesThatLand(model: ModelState, runs: readonly SizableRun[], ownerOf: ReadonlyMap<ElementId, number>): { readonly landed: readonly { readonly index: number; readonly pick: SizePick }[]; readonly refused: ReadonlyMap<number, string>; readonly kept: number } {
  const refusedSizes = new Map<number, Map<string, string>>();
  for (;;) {
    const targets = targetsOf(runs, ownerOf, refusedSizes);
    const refused = new Map<number, string>();
    let todo: { readonly index: number; readonly run: SizableRun; readonly pick: SizePick }[] = [];
    let kept = 0;
    for (const [index, target] of targets) {
      const run = runs[index];
      if (!run) continue;
      if ("reason" in target) refused.set(index, target.reason);
      else if (sameSize(target.pick.size, run.from)) kept += 1;
      else todo.push({ index, run, pick: target.pick });
    }
    const landed: { readonly index: number; readonly pick: SizePick }[] = [];
    let at = model;
    let why = new Map<number, string>();
    for (let moved = true; moved && todo.length > 0; ) {
      moved = false;
      why = new Map();
      const waiting: typeof todo = [];
      for (const step of todo) {
        const tried = executeCommand(at, { type: "resize_run", segmentId: step.run.id, profile: step.pick.size });
        if (tried.ok) {
          at = tried.model;
          landed.push({ index: step.index, pick: step.pick });
          moved = true;
        } else {
          why.set(step.index, `${step.run.label} can't change to ${sizeLabel(step.pick.size)}: ${tried.error.message}`);
          waiting.push(step);
        }
      }
      todo = waiting;
    }
    if (todo.length === 0) return { landed, refused, kept };
    for (const step of todo) {
      const sizes = refusedSizes.get(step.index) ?? new Map<string, string>();
      sizes.set(sizeKey(step.pick.size), why.get(step.index) ?? "");
      refusedSizes.set(step.index, sizes);
    }
  }
}

/** The plan for sizing every duct run of these air systems. Nothing is changed. */
export function planSizeAirSystems(model: ModelState, systemIds: readonly string[]): AirSystemSizePlan {
  const elements = model.elements;
  const systems = systemIds.map((id) => airSystem(elements, id)).filter((s): s is MepSystem => s !== null);
  const wanted = new Set(systems.map((s) => s.id));
  const bySystem = new Map<ElementId, RunSegment[]>();
  for (const seg of elementsOfKind(elements, "run_segment")) {
    if (seg.domain !== DUCT || !wanted.has(seg.systemId)) continue;
    const list = bySystem.get(seg.systemId);
    if (list) list.push(seg);
    else bySystem.set(seg.systemId, [seg]);
  }
  const openings = branchOpenings(elements, wanted);
  const sized: AirSystemSizing[] = [];
  const sizable: SizableRun[] = [];
  const ownerOf = new Map<ElementId, number>();
  const refused: DuctRunSizeRefusal[] = [];
  for (const system of systems) {
    const { typical, ...criteria } = sizingCriteriaFor(system.systemKind, system.design);
    const runs = runsOf(elements, bySystem.get(system.id) ?? []);
    sized.push({ systemId: system.id, name: system.name, criteria, typical, runs: runs.length });
    for (const { segments: run, fittings } of runs) {
      const first = run[0];
      if (!first) continue;
      const label = runLabel(elements, first);
      const cfm = Math.max(...run.map((s) => s.flow));
      const shape = first.size.shape === "round" ? "round" : first.size.shape === "rect" ? "rect" : null;
      const no = (reason: string) => refused.push({ runId: first.id, systemId: system.id, label, reason });
      if (!shape) {
        no(`${label} isn't round or rectangular, so it isn't sized here; size it in its Properties`);
        continue;
      }
      if (!(cfm > 0)) {
        no(`${label} carries no airflow yet: connect the diffusers it serves, or give them their CFM`);
        continue;
      }
      const s = suggestDuctSize({ cfm, shape, criteria, ...(first.insulation ? { insulation: first.insulation } : {}), ...(system.design ? { design: system.design } : {}), ...(first.size.shape === "rect" ? { holdHeightMm: first.size.height } : {}) });
      if (!s.ok) {
        no(`${label}: ${s.reason}`);
        continue;
      }
      for (const piece of [...run.map((seg) => seg.id), ...fittings]) ownerOf.set(piece, sizable.length);
      sizable.push({ id: first.id, system, label, from: first.size, insulation: first.insulation, cfm, pick: { ...(s.atHeight ?? s.best), heightHeld: shape === "round" || s.atHeight !== null }, branches: run.flatMap((seg) => openings.get(seg.id) ?? []) });
    }
  }
  const result = resizesThatLand(model, sizable, ownerOf);
  // A batch takes so many steps. The first ones stand on their own: each was tried on what the ones before it leave.
  const taken = result.landed.slice(0, MAX_EDIT_BATCH_STEPS);
  const change = ({ index, pick }: (typeof taken)[number]): { readonly index: number; readonly change: DuctRunSizeChange } | null => {
    const run = sizable[index];
    return run ? { index, change: { runId: run.id, systemId: run.system.id, label: run.label, from: run.from, to: pick.size, cfm: r(run.cfm, 1), velocityFpm: r(pick.velocityFpm, 1), frictionInPer100Ft: r(pick.frictionInPer100Ft), limitedBy: pick.limitedBy, heightHeld: pick.heightHeld } } : null;
  };
  const steps = taken.map(change).filter((c) => c !== null);
  const reasons = new Map(result.refused);
  for (const { index } of result.landed.slice(MAX_EDIT_BATCH_STEPS)) reasons.set(index, `${sizable[index]?.label ?? ""}: more than ${MAX_EDIT_BATCH_STEPS} runs change at once; press Size ducts again for the rest`);
  for (const [index, run] of sizable.entries()) {
    const reason = reasons.get(index);
    if (reason !== undefined) refused.push({ runId: run.id, systemId: run.system.id, label: run.label, reason });
  }
  const commands: Command[] = steps.length === 0 ? [] : [{ type: "batch_edits", label: `Size ducts: ${systems.map((s) => s.name).join(", ")}`, commands: steps.map(({ change: c }) => ({ type: "resize_run" as const, segmentId: c.runId, profile: c.to })) }];
  // Listed in the model's order; the edit runs them in the order they fit.
  return { systems: sized, changes: steps.sort((a, b) => a.index - b.index).map((s) => s.change), kept: result.kept, refused, commands };
}

/** One line of the Size ducts preview: a change, or a run it can't size and why. */
export interface SizeDuctsLine {
  readonly key: string;
  readonly elementId: ElementId;
  readonly ok: boolean;
  readonly text: string;
}

const fmt = (n: number, digits = 0) => n.toLocaleString("en-US", { maximumFractionDigits: digits });

const depthLabel = (size: RunSize): string => (size.shape === "rect" ? `${fmt(size.height / IN, 1)}"` : sizeLabel(size));

const CRITERIA = { frictionInPer100Ft: "friction", maxVelocityFpm: "velocity", maxAspectRatio: "aspect ratio" } as const;
/** Which of the criteria nobody set on the system. */
function typicalWords({ typical }: AirSystemSizePlan["systems"][number]): string {
  if (typical.length === 0) return "";
  const names = Object.entries(CRITERIA).filter(([k]) => typical.includes(k)).map(([, name]) => name);
  return typical.length === Object.keys(CRITERIA).length ? " (typical values for its kind; the system sets none of its own)" : ` (typical ${names.join(" and ")} for its kind; the system sets the rest)`;
}

/** The preview of a plan: each system's rule, then one line per change, then one per run it can't size. */
export function sizeDuctsLines(plan: AirSystemSizePlan): { readonly rules: readonly string[]; readonly lines: readonly SizeDuctsLine[] } {
  const rules = plan.systems.map((s) => `${s.name}: ${s.criteria.frictionInPer100Ft}" per 100 ft, ${fmt(s.criteria.maxVelocityFpm)} fpm${typicalWords(s)}; ${s.runs} ${s.runs === 1 ? "run" : "runs"}`);
  const lines: SizeDuctsLine[] = [
    ...plan.changes.map((c) => ({ key: `c:${c.runId}`, elementId: c.runId, ok: true, text: `${c.label}: ${sizeLabel(c.from)} → ${sizeLabel(c.to)} (${fmt(c.cfm)} CFM, ${fmt(c.velocityFpm)} fpm, ${fmt(c.frictionInPer100Ft, 3)}" per 100 ft${c.limitedBy === "branches" ? "; kept wider than its taps" : ""}${c.heightHeld ? "" : `; the depth changes, because no width at ${depthLabel(c.from)} deep carries this airflow`})` })),
    ...plan.refused.map((r) => ({ key: `r:${r.runId}`, elementId: r.runId, ok: false, text: r.reason })),
  ];
  return { rules, lines };
}
