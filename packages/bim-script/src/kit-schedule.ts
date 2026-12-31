import {
  addCalendarDays,
  computeGanttSchedule,
  constructionStages,
  organizationOf,
  plannedProgressAt,
  plannedPhaseAt,
  plannedStageDates,
  plannedStageStatesAt,
  previewStageCascadeShift,
  stageMembersOf,
  type CascadeShiftPreview,
  type ConstructionStageBody,
  type GanttScheduleAnalysis as KernelGanttScheduleAnalysis,
  type PlannedStageState,
  type StageDependency,
  type StageSegment,
} from "@permitzip/bim-kernel";
import { compareStageAt, stageAtRowsInModel, type StageChangeCounts, type StageChangeRow, type StageChangeStatus } from "@permitzip/bim-kernel";
import { STAGE_MEMBERSHIP_SHEET_ID, stageMembershipIdsFromOptions, stageMembershipSheetOptions } from "@permitzip/bim-kernel/calc-sheets";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import type { ScriptStageAtRow } from "./slice";
import { billOfMaterialsRead, longLeadTimelineRead } from "./kit-bill-of-materials";
import { assetHandoverRead, assetRegisterRead } from "./kit-asset-register";
import { installStatusKit } from "./kit-install-status";
import { onWorking, sliceOf, workingSlice } from "./working";

export interface ScheduleStageSummary {
  readonly id: string;
  readonly name: string;
  readonly order: number;
  readonly kind: "task" | "milestone";
  readonly phaseId?: string;
  readonly plannedStart?: string;
  readonly plannedFinish?: string;
  readonly baselineStart?: string;
  readonly baselineFinish?: string;
  readonly percentComplete: number;
  readonly dependencies: readonly StageDependency[];
  readonly segments: readonly StageSegment[];
  readonly elementCount: number;
  /** With `stages(ctx, { on })`: what the schedule plans for this stage on that date. Absent for a stage without both planned dates. */
  readonly plannedState?: PlannedStageState;
}

export interface AddScheduleStageSpec {
  readonly id?: string;
  readonly name: string;
  readonly kind?: "task" | "milestone";
  readonly order?: number;
  readonly phaseId?: string;
  readonly plannedStart?: string;
  readonly plannedFinish?: string;
  readonly baselineStart?: string;
  readonly baselineFinish?: string;
  readonly percentComplete?: number;
  readonly dependencies?: readonly StageDependency[];
  readonly segments?: readonly StageSegment[];
  readonly zoneIds?: readonly string[];
  readonly classIds?: readonly string[];
  readonly elementIds?: readonly string[];
}

export interface EditScheduleStagePatch {
  readonly name?: string;
  readonly kind?: "task" | "milestone";
  readonly phaseId?: string | null;
  readonly plannedStart?: string | null;
  readonly plannedFinish?: string | null;
  readonly baselineStart?: string | null;
  readonly baselineFinish?: string | null;
  readonly percentComplete?: number | null;
  readonly dependencies?: readonly StageDependency[] | null;
  readonly segments?: readonly StageSegment[] | null;
  readonly zoneIds?: readonly string[];
  readonly classIds?: readonly string[];
}

export interface AnalyzeGanttOptions {
  /** The status date to report (ISO `YYYY-MM-DD`). Absent: 35% through the planned span, else null. */
  readonly dataDate?: string;
}

/** Where `analyzeGantt`'s data date came from: the option, the planned span, or nowhere (nothing is scheduled). */
export type GanttDataDateSource = "supplied" | "planned_span" | "none";

/**
 * The CPM analysis as a script reads it. `dataDate` is the `dataDate` option
 * when given, else 35% through the stages' planned span, else null when no
 * stage has dates. The kit never reads the system clock, so the same script,
 * values and slice give the same report on any day. The data date is only
 * reported back: it feeds nothing in the critical path, float or variance.
 */
export interface GanttScheduleAnalysis extends Omit<KernelGanttScheduleAnalysis, "dataDate"> {
  readonly dataDate: string | null;
  readonly dataDateSource: GanttDataDateSource;
}

/**
 * Stands in for the data date while the kernel analyses a schedule with no
 * date given, so the kernel never falls back to the clock. Never returned:
 * it is replaced by the planned-span date or by null before the result leaves
 * the kit.
 */
const PLACEHOLDER_DATA_DATE = "2000-01-01";

/** The kit is callable from untyped scripts. A hole also counts as a missing id. */
function isStageIdList(value: unknown): value is readonly string[] {
  if (!Array.isArray(value)) return false;
  const ids: readonly unknown[] = value;
  for (const id of ids) if (typeof id !== "string") return false;
  return true;
}

/**
 * 4D Construction Schedule & Gantt kit: stages, zero-day milestones, FS/SS/FF/SF dependencies with
 * lag/lead, baseline slippage, split work segments, WBS phase rollups, CPM critical path, and
 * cascading date-shift previews. Every edit writes clean kernel `construction_stage` commands.
 */
export const schedule = {
  /** Planned playback dates, element states and the optional phase link. Does not change the view. */
  playback(ctx: ScriptContext, on: string) {
    return onWorking(ctx, "schedule.playback", (model) => {
      const { date, elementIds, undatedStageIds } = plannedProgressAt(model.elements, on);
      return { date, completeRead: sliceOf(ctx)?.complete === true, dates: plannedStageDates(model.elements), linkedPhase: plannedPhaseAt(model, on), elementIds, undatedStageIds };
    });
  },

  /**
   * List all construction stages and milestones in sequence order with element counts and CPM metadata.
   * With `on` (YYYY-MM-DD), each dated stage also says what the schedule plans for it that day
   * (`plannedState`: not-started, in-progress or complete), as the editor's 4D playback shows it.
   * Planned dates only: it never reports what was built on site.
   */
  stages(ctx: ScriptContext, options: { readonly on?: string } = {}): readonly ScheduleStageSummary[] {
    return onWorking(ctx, "schedule.stages", (model) => {
      const list = constructionStages(model.elements);
      const members = stageMembersOf(model.elements);
      const planned = options.on === undefined ? null : plannedStageStatesAt(list, options.on);
      return list.map((s) => ({
        id: String(s.id),
        name: s.stage.name,
        order: s.stage.order,
        kind: s.stage.kind ?? "task",
        ...(s.stage.phaseId ? { phaseId: s.stage.phaseId } : {}),
        ...(s.stage.plannedStart ? { plannedStart: s.stage.plannedStart } : {}),
        ...(s.stage.plannedFinish ? { plannedFinish: s.stage.plannedFinish } : {}),
        ...(s.stage.baselineStart ? { baselineStart: s.stage.baselineStart } : {}),
        ...(s.stage.baselineFinish ? { baselineFinish: s.stage.baselineFinish } : {}),
        percentComplete: s.stage.percentComplete ?? 0,
        dependencies: s.stage.dependencies ?? [],
        segments: s.stage.segments ?? [],
        elementCount: members.byStage.get(s.id)?.size ?? 0,
        ...(planned?.has(String(s.id)) ? { plannedState: planned.get(String(s.id)) } : {}),
      }));
    });
  },

  /** Add a 4D construction stage or zero-duration milestone and optionally assign model elements to it. */
  addStage(ctx: ScriptContext, spec: AddScheduleStageSpec): string {
    const stageId = spec.id ?? ctx.id("stage");
    ctx.edit({
      type: "add_construction_stage",
      stageId,
      name: spec.name,
      ...(spec.kind ? { kind: spec.kind } : {}),
      ...(spec.order !== undefined ? { order: spec.order } : {}),
      ...(spec.phaseId ? { phaseId: spec.phaseId } : {}),
      ...(spec.zoneIds?.length ? { zoneIds: [...spec.zoneIds] } : {}),
      ...(spec.classIds?.length ? { classIds: [...spec.classIds] } : {}),
      ...(spec.plannedStart ? { plannedStart: spec.plannedStart } : {}),
      ...(spec.plannedFinish ? { plannedFinish: spec.plannedFinish } : {}),
      ...(spec.baselineStart ? { baselineStart: spec.baselineStart } : {}),
      ...(spec.baselineFinish ? { baselineFinish: spec.baselineFinish } : {}),
      ...(spec.percentComplete !== undefined ? { percentComplete: spec.percentComplete } : {}),
      ...(spec.dependencies?.length ? { dependencies: [...spec.dependencies] } : {}),
      ...(spec.segments?.length ? { segments: [...spec.segments] } : {}),
    });
    if (spec.elementIds?.length) {
      ctx.edit({ type: "set_construction_stage", elementIds: [...spec.elementIds], stageId });
    }
    return stageId;
  },

  /** Update a construction stage's dates, dependencies, baseline, `% complete`, split segments, or phase link. */
  editStage(ctx: ScriptContext, stageId: string, patch: EditScheduleStagePatch): void {
    ctx.edit({
      type: "edit_construction_stage",
      stageId,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
      ...(patch.phaseId !== undefined ? { phaseId: patch.phaseId } : {}),
      ...(patch.zoneIds !== undefined ? { zoneIds: [...patch.zoneIds] } : {}),
      ...(patch.classIds !== undefined ? { classIds: [...patch.classIds] } : {}),
      ...(patch.plannedStart !== undefined ? { plannedStart: patch.plannedStart } : {}),
      ...(patch.plannedFinish !== undefined ? { plannedFinish: patch.plannedFinish } : {}),
      ...(patch.baselineStart !== undefined ? { baselineStart: patch.baselineStart } : {}),
      ...(patch.baselineFinish !== undefined ? { baselineFinish: patch.baselineFinish } : {}),
      ...(patch.percentComplete !== undefined ? { percentComplete: patch.percentComplete } : {}),
      ...(patch.dependencies !== undefined ? { dependencies: patch.dependencies === null ? null : [...patch.dependencies] } : {}),
      ...(patch.segments !== undefined ? { segments: patch.segments === null ? null : [...patch.segments] } : {}),
    });
  },

  /** Reorder all construction stages in the model. */
  reorderStages(ctx: ScriptContext, stageIds: readonly string[]): void {
    ctx.edit({ type: "reorder_construction_stages", stageIds: [...stageIds] });
  },

  /** Assign (or unassign with `null`) 3D model elements to a construction stage. */
  assignElements(ctx: ScriptContext, stageId: string | null, elementIds: readonly string[]): void {
    ctx.edit({ type: "set_construction_stage", stageId, elementIds: [...elementIds] });
  },

  /** Shift a stage by `deltaDays` (and optionally cascade to downstream FS/SS/FF/SF dependents). */
  shiftStage(ctx: ScriptContext, stageId: string, deltaDays: number, options?: { readonly cascade?: boolean }): CascadeShiftPreview {
    const { list, preview } = onWorking(ctx, "schedule.shiftStage", (model) => {
      const stagesList = constructionStages(model.elements);
      return { list: stagesList, preview: previewStageCascadeShift(stagesList, stageId, deltaDays) };
    });
    const targets = options?.cascade ? preview.updates : preview.updates.filter((u) => u.stageId === stageId);
    for (const u of targets) {
      const prior = list.find((s) => String(s.id) === u.stageId);
      const shiftedSegments = prior?.stage.segments?.map((seg) => ({
        start: addCalendarDays(seg.start, u.deltaDays),
        finish: addCalendarDays(seg.finish, u.deltaDays),
        ...(seg.label ? { label: seg.label } : {}),
      }));
      ctx.edit({
        type: "edit_construction_stage",
        stageId: u.stageId,
        plannedStart: u.afterStart,
        plannedFinish: u.afterFinish,
        ...(shiftedSegments ? { segments: shiftedSegments } : {}),
      });
    }
    return preview;
  },

  /**
   * Run the kernel Critical Path Method (CPM), float, baseline variance, WBS phase rollup, and violation analysis.
   * `dataDate`: the option, else 35% through the planned span, else null with `dataDateSource: "none"`; never the clock.
   */
  analyzeGantt(ctx: ScriptContext, options: AnalyzeGanttOptions = {}): GanttScheduleAnalysis {
    return onWorking(ctx, "schedule.analyzeGantt", (model) => {
      const list = constructionStages(model.elements);
      const members = stageMembersOf(model.elements);
      const org = organizationOf(model);
      const elementCounts = new Map<string, number>();
      for (const [sid, set] of members.byStage.entries()) {
        elementCounts.set(String(sid), set.size);
      }
      const base = { elementCounts, phases: org.phases.map((p) => ({ id: String(p.id), name: p.entry.name })) };
      if (options.dataDate) return { ...computeGanttSchedule(list, { ...base, dataDate: options.dataDate }), dataDateSource: "supplied" as const };
      // Without a date the kernel would take today's: run it on a placeholder, then report the planned-span date, or null when nothing is scheduled.
      const probe = computeGanttSchedule(list, { ...base, dataDate: PLACEHOLDER_DATA_DATE });
      if (probe.projectStart === null) return { ...probe, dataDate: null, dataDateSource: "none" as const };
      return { ...computeGanttSchedule(list, base), dataDateSource: "planned_span" as const };
    });
  },

  /**
   * Bill of materials by product type: one row per part type with placed parts, with its count, product
   * (or "Generic, not selected"), cut sheet, selection basis, submittals and the lead time stored with
   * `parts.setLeadTime`. `longLeadOver: { weeks }` flags a type whose stored lead time, with its source, is over it.
   */
  billOfMaterials: billOfMaterialsRead,

  /**
   * Long-lead timeline: each long-lead type (stored lead time over `longLeadOver: { weeks }`) against the 4D
   * stage that first needs it. `needBy` is that stage's planned start; `orderBy` is `needBy` less the lead
   * time. A type in no stage, or only in stages with no planned start, gets no dates (`undated` says why).
   * With `on` (YYYY-MM-DD) each dated row also has `daysToOrder` and `late`; the clock is never read.
   */
  longLeadTimeline: longLeadTimelineRead,

  /**
   * Asset register for handover: one row per placed part the filter takes (`categories`, `families`,
   * `spaces`; omitted takes all, an empty list none) with its stable id, type, level, space found by
   * location, systems, manufacturer, model, warranty end, expected life and maintenance tasks. Each value
   * says where it came from (`type`, `instance`, `inferred`, `missing`); `missing` counts each field and
   * `summary` says what share of rows lacks it. With `includeProcurement` (`true` or
   * `{ longLeadOverWeeks, statusDate, atRiskWindowDays }`), each row and the register also include BOM
   * selection state, lead time, cut sheet, submittal count, earliest 4D need stage, order-by date, float
   * days and urgency rollup. Stored values it can't read are in `problems`.
   */
  assetRegister: assetRegisterRead,

  /**
   * The asset register as a handover workbook's sheets: Contents, then COBie-shaped Type, Component,
   * System and Job sheets, then Gaps (each value the model doesn't hold, each unreadable part, each part
   * not placed yet). Same options and reads as `assetRegister`. MISSING marks a value the model doesn't
   * hold; VARIES BY UNIT a type value the units differ on. Cells only; `mutiny export asset-register`
   * writes them as an .xlsx workbook.
   */
  assetHandover: assetHandoverRead,

  /**
   * Record elements installed or inspected on a day (#2291), or with `replace: true` back to not started. Each step
   * keeps its own day and recorder, so recording the inspection keeps the install. A step already recorded with
   * another day or name is refused unless `replace: true`; an inspection needs the install and can't predate it.
   */
  setInstallStatus: installStatusKit.setInstallStatus,

  /** Each element's recorded installed status (`not_started`, `installed`, `inspected`), as of `on` when given, with each step's day and recorder. */
  installStatus: installStatusKit.installStatus,

  /**
   * Progress against the 4D plan on a day: per stage what the plan has done by then against what site recorded,
   * by count and by measured quantity, the stage's recorded percent beside it (and whether they disagree), and the
   * late elements. Steps recorded after the day don't count. Needs `reads: { all: true }`.
   */
  progress: installStatusKit.progress,

  /**
   * The installed-status view filter on a day: the classes the editor colours the live model by (inspected,
   * installed, late, not installed yet, record can't be read), each with its element ids, in legend order. Only
   * staged or recorded elements are classed. Needs `reads: { all: true }`.
   */
  installStatusFilter: installStatusKit.installStatusFilter,

  /** A live key for the installed-status filter: pass `template` and `options` to `documents.placeCalcBlock`. Each class with its count on the day, named, never coloured. */
  installStatusKeyBlock: installStatusKit.installStatusKeyBlock,

  /** A live progress block: pass `template` and `options` to `documents.placeCalcBlock`. It stores only the day (and stages, threshold) and reads the model on every draw. */
  progressBlock: installStatusKit.progressBlock,

  /** Read-only preview of cascading date shifts across downstream dependents without editing the model. */
  previewCascadeShift(ctx: ScriptContext, stageId: string, deltaDays: number): CascadeShiftPreview {
    return onWorking(ctx, "schedule.previewCascadeShift", (model) => previewStageCascadeShift(constructionStages(model.elements), stageId, deltaDays));
  },

  /**
   * Which construction stage some elements were in at one saved revision of this model (#2350), read by the host
   * before the script runs: declare `reads: { stageAt: { ids, at } }` with the element ids and each revision as a
   * saved version's id or exact name from the Versions panel, or a revision number. Pass `at` (one of the declared
   * revisions) and, optionally, `ids` (some of the declared ids). Each row says `assigned` (with the stage id, and the
   * stage's name, order and planned dates from its record at that revision, or `stage: null` when that record can't
   * be read), `unassigned`, `absent` (the element didn't exist then) or `unread`. The first 40 ids are read; the rest
   * come back in `notAssessed`. Never restores a version or changes the model.
   */
  stageAt(ctx: ScriptContext, spec: StageAtSpec): StageAtResult {
    const helper = "schedule.stageAt";
    if (spec === null || typeof spec !== "object" || Array.isArray(spec)) throw new ScriptRunError(`${helper}(ctx, { at, ids? }) takes one saved revision your script declares in reads.stageAt.`);
    assertKnownOptions(spec, STAGE_AT_OPTIONS, helper);
    return readStageAtRevision(ctx, spec, helper);
  },

  /**
   * Compare which construction stage some elements were in between two saved revisions of this model (#2350),
   * without restoring either version. Declare both revisions in `reads: { stageAt: { ids, at: [from, to] } }`.
   * Classifies each assessed element as `changed` (different stage id, assigned <-> unassigned, or absent <-> present),
   * `unchanged`, or `unread` (history unreadable at either revision — never silently counted as unchanged).
   * Pass `onlyChanged: true` to return only changed rows while keeping full `counts` across all assessed elements.
   */
  stageChanges(ctx: ScriptContext, spec: StageChangesSpec): StageChangesResult {
    const helper = "schedule.stageChanges";
    if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
      throw new ScriptRunError(`${helper}(ctx, { from, to, ids?, onlyChanged? }) takes two saved revisions your script declares in reads.stageAt.`);
    }
    assertKnownOptions(spec, STAGE_CHANGES_OPTIONS, helper);
    const { from, to, ids, onlyChanged } = spec;
    if (from === undefined || (typeof from !== "string" && typeof from !== "number")) {
      throw new ScriptRunError(`${helper}: pass from, a saved version's id or exact name, or a revision number.`);
    }
    if (to === undefined || (typeof to !== "string" && typeof to !== "number")) {
      throw new ScriptRunError(`${helper}: pass to, a saved version's id or exact name, or a revision number.`);
    }
    if (onlyChanged !== undefined && typeof onlyChanged !== "boolean") {
      throw new ScriptRunError(`${helper}: onlyChanged must be true or false.`);
    }
    const fromResult = readStageAtRevision(ctx, { at: from, ...(ids !== undefined ? { ids } : {}) }, helper);
    const toResult = readStageAtRevision(ctx, { at: to, ...(ids !== undefined ? { ids } : {}) }, helper);
    const comparison = compareStageAt(fromResult, toResult, { onlyChanged: onlyChanged === true });
    return {
      from: {
        at: fromResult.at,
        revision: fromResult.revision,
        ...(fromResult.versionId ? { versionId: fromResult.versionId } : {}),
        ...(fromResult.name !== undefined ? { name: fromResult.name } : {}),
      },
      to: {
        at: toResult.at,
        revision: toResult.revision,
        ...(toResult.versionId ? { versionId: toResult.versionId } : {}),
        ...(toResult.name !== undefined ? { name: toResult.name } : {}),
      },
      onlyChanged: onlyChanged === true,
      rows: comparison.rows,
      counts: comparison.counts,
      notAssessed: comparison.notAssessed,
    };
  },

  /**
   * The same rows as `schedule.stageAt` for the model as it stands (#2350): the stage each named element stores now,
   * with the stage's name, order and planned dates from its record. The first 40 ids are read; the rest come back
   * in `notAssessed`. An id that isn't in the model reads `absent` only when the run read the whole model; otherwise
   * `unread`.
   */
  stageNow(ctx: ScriptContext, ids: readonly string[]): StageNowResult {
    const helper = "schedule.stageNow";
    if (!isStageIdList(ids)) throw new ScriptRunError(`${helper}(ctx, ids) takes a list of element ids.`);
    return onWorking(ctx, helper, (model) => {
      // A run that loaded part of the model can't tell a missing element from one it didn't load.
      const slice = sliceOf(ctx);
      const whole = slice?.complete === true && !slice.areaOnly;
      const read = stageAtRowsInModel(model.elements, ids);
      if (read.rows.length === 0) throw new ScriptRunError(`${helper}: name at least one element id.`);
      return { rows: whole ? read.rows : read.rows.map((r) => (r.state === "absent" ? { id: r.id, state: "unread" as const } : r)), notAssessed: read.notAssessed };
    });
  },

  /**
   * A live stage membership block for a sheet (#2350): pass `template` and `options` to `documents.placeCalcBlock`.
   * The block stores only the element ids (at most 40); each time the sheet draws or prints it reads their stage
   * again (`schedule.stageNow`), so moving an element to another stage, renaming or rescheduling the stage, or the
   * undo of either changes the print. It shows the model as it stands, not a saved revision, and says so.
   */
  stageBlock(ids: readonly string[]): { readonly template: string; readonly options: Readonly<Record<string, string>> } {
    const helper = "schedule.stageBlock";
    if (!isStageIdList(ids)) throw new ScriptRunError(`${helper}(ids) takes a list of element ids.`);
    if (ids.some((id) => id.includes(","))) throw new ScriptRunError(`${helper}: an element id can't contain a comma.`);
    const options = stageMembershipSheetOptions(ids);
    const checked = stageMembershipIdsFromOptions(options);
    if ("refused" in checked) throw new ScriptRunError(`${helper}: ${checked.refused}`);
    return { template: STAGE_MEMBERSHIP_SHEET_ID, options: stageMembershipSheetOptions(checked) };
  },
} as const;

/** What `schedule.stageAt` reads: one declared saved revision, and some or all of the declared ids. */
export interface StageAtSpec {
  /** A saved version's id or exact name, or a revision number: one of `reads.stageAt.at`. */
  readonly at: string | number;
  /** Some of `reads.stageAt.ids`. Default: all of them. */
  readonly ids?: readonly string[];
}

/** One saved revision's stage rows (`schedule.stageAt`). */
export interface StageAtResult {
  readonly at: string | number;
  readonly revision: number;
  /** The saved version, when asked by id or name or when exactly one saved version is at that revision. */
  readonly versionId?: string;
  readonly name?: string;
  /** One row per assessed element, in the order asked. */
  readonly rows: readonly ScriptStageAtRow[];
  /** Asked ids past the 40-element limit: not read. */
  readonly notAssessed: readonly string[];
}

/** Saved revision header carried on `schedule.stageChanges` results. */
export interface StageRevisionRef {
  readonly at: string | number;
  readonly revision: number;
  readonly versionId?: string;
  readonly name?: string;
}

/** What `schedule.stageChanges` compares: two declared saved revisions, optional subset of ids, and optional change filter. */
export interface StageChangesSpec {
  /** Earlier saved revision: a saved version's id or exact name, or a revision number declared in `reads.stageAt.at`. */
  readonly from: string | number;
  /** Later saved revision: a saved version's id or exact name, or a revision number declared in `reads.stageAt.at`. */
  readonly to: string | number;
  /** Some of `reads.stageAt.ids`. Default: all of them. */
  readonly ids?: readonly string[];
  /** When true, `rows` includes only elements whose stage changed between `from` and `to`. */
  readonly onlyChanged?: boolean;
}

/** Comparison of element stages between two saved revisions (`schedule.stageChanges`). */
export interface StageChangesResult {
  readonly from: StageRevisionRef;
  readonly to: StageRevisionRef;
  readonly onlyChanged: boolean;
  readonly rows: readonly StageChangeRow[];
  readonly counts: StageChangeCounts;
  readonly notAssessed: readonly string[];
}

/** The model-now stage rows (`schedule.stageNow`). */
export interface StageNowResult {
  readonly rows: readonly ScriptStageAtRow[];
  readonly notAssessed: readonly string[];
}

function readStageAtRevision(ctx: ScriptContext, spec: StageAtSpec, helper: string): StageAtResult {
  const slice = workingSlice(ctx, helper);
  const declared = slice?.reads.stageAt;
  const at = spec.at;
  if (at === undefined || (typeof at !== "string" && typeof at !== "number")) throw new ScriptRunError(`${helper}: pass at, a saved version's id or exact name, or a revision number.`);
  if (spec.ids !== undefined && !isStageIdList(spec.ids)) throw new ScriptRunError(`${helper}: ids must be a list of element ids.`);
  const declare = (ids: readonly string[], revisions: readonly (string | number)[]) =>
    `declare reads: { stageAt: { ids: ${JSON.stringify(ids)}, at: ${JSON.stringify(revisions)} } } so the host reads them from the model's history before the script runs.`;
  if (!declared) throw new ScriptRunError(`${helper}: ${declare(spec.ids ?? ["<element id>"], [at])}`);
  if (!declared.at.includes(at)) throw new ScriptRunError(`${helper}: this script reads ${JSON.stringify(declared.at)}, not ${JSON.stringify(at)}. To read it, ${declare(declared.ids, [...declared.at, at])}`);
  const asked = spec.ids === undefined ? declared.ids : spec.ids.map((id) => id.trim()).filter((id) => id !== "");
  if (spec.ids !== undefined && asked.length === 0) throw new ScriptRunError(`${helper}: ids is empty. Leave it out to read every declared element.`);
  const declaredIds = new Set(declared.ids.map((id) => id.trim()));
  const missing = asked.filter((id) => !declaredIds.has(id));
  if (missing.length > 0) throw new ScriptRunError(`${helper}: ${JSON.stringify(missing)} ${missing.length === 1 ? "isn't" : "aren't"} declared. To read ${missing.length === 1 ? "it" : "them"}, ${declare([...new Set([...declared.ids, ...missing])], declared.at)}`);
  const read = slice?.stageAt;
  if (!read) throw new ScriptRunError(`${helper}: this host didn't read saved revisions. Run the script through a model server that keeps saved versions (the Versions panel).`);
  if ("refused" in read) throw new ScriptRunError(`${helper}: ${read.refused}`);
  const index = declared.at.indexOf(at);
  const revision = read.revisions[index];
  if (!revision) throw new ScriptRunError(`${helper}: the host's answer has no revision for ${JSON.stringify(at)}. Run the script again.`);
  const byId = new Map(revision.rows.map((r) => [r.id, r] as const));
  const notAssessed = new Set(read.notAssessed);
  const wanted = [...new Set(asked)];
  return {
    at,
    revision: revision.revision,
    ...(revision.versionId ? { versionId: revision.versionId } : {}),
    ...(revision.name !== undefined ? { name: revision.name } : {}),
    // A declared id the host neither read nor set aside isn't assumed: it is unread.
    rows: wanted.filter((id) => !notAssessed.has(id)).map((id) => byId.get(id) ?? { id, state: "unread" as const }),
    notAssessed: wanted.filter((id) => notAssessed.has(id)),
  };
}

const STAGE_AT_OPTIONS = knownOptionKeys<StageAtSpec>({ at: true, ids: true });
const STAGE_CHANGES_OPTIONS = knownOptionKeys<StageChangesSpec>({ from: true, to: true, ids: true, onlyChanged: true });
export type { CascadeShiftPreview, ConstructionStageBody, PlannedStageState, StageChangeCounts, StageChangeRow, StageChangeStatus, StageDependency, StageSegment };
