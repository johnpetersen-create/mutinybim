// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "../types";
import { installProgress, installProgressOptionsProblem, type InstallProgress } from "./install-progress";
import { installStatusOn, readInstallRecord, type InstallStatus } from "./install-status";
import { constructionStages } from "./members";
import {
  STAGE_AT_LIMIT,
  compareStageAt,
  stageAtRowsInModel,
  type StageAtRow,
  type StageAtSnapshot,
  type StageAtStage,
  type StageChangeCounts,
} from "./stage-at";
import { isPlannedDate } from "./stage-dates";

/**
 * Joins installed-status progress (#2291) with saved stage assignment history
 * (#2350) so schedule reassignment drift is visible beside planned-vs-installed
 * counts. Reuses `installProgress` for current progress, `stageAtRowsInModel`
 * and `compareStageAt` as the single owner of stage-change detection, and
 * `readInstallRecord` / `installStatusOn` for per-element status as of `on`.
 *
 * Strictly read-only, deterministic, and fail-closed: unreadable stage history
 * stays `unread`, elements past `STAGE_AT_LIMIT` stay `notAssessed`, and no
 * arbitrary drift score is invented.
 */

type Elements = Readonly<Record<string, BimElement>>;

const MS_PER_DAY = 86_400_000;
const VALID_STAGE_AT_STATES = new Set<string>(["assigned", "unassigned", "absent", "unread"]);

export interface StageReassignedInItem {
  readonly elementId: string;
  readonly fromStageId: string;
  readonly fromStageName: string | null;
  readonly fromStageOrder: number | null;
  readonly fromPlannedFinish: string | null;
  readonly toStageId: string;
  readonly installStatus: InstallStatus;
  readonly installRecordProblem?: string;
}

export interface StageReassignedOutItem {
  readonly elementId: string;
  readonly fromStageId: string;
  readonly toStageId: string;
  readonly toStageName: string | null;
  readonly toStageOrder: number | null;
  readonly toPlannedFinish: string | null;
  readonly installStatus: InstallStatus;
  /** True when the element was in this stage at baseline, is not installed/inspected by `on`, and was moved to another stage. */
  readonly deferredIncomplete: boolean;
  /** True when the target stage finishes later (or has a higher sequence order when undated); null when order/dates are unreadable. */
  readonly movedLater: boolean | null;
  /** True when the baseline stage's planned finish was on or before `on` and the element is not installed by `on`; null when undated/unreadable. */
  readonly wasLateUnderBaselineStage: boolean | null;
  readonly installRecordProblem?: string;
}

export interface StageNewlyStagedItem {
  readonly elementId: string;
  readonly fromState: "unassigned" | "absent";
  readonly installStatus: InstallStatus;
  readonly installRecordProblem?: string;
}

export interface StageUnstagedItem {
  readonly elementId: string;
  readonly toState: "unassigned" | "absent";
  readonly installStatus: InstallStatus;
  readonly wasLateUnderBaselineStage: boolean | null;
  readonly installRecordProblem?: string;
}

export interface StagePlannedDatesShift {
  readonly baselineStart: string | null;
  readonly baselineFinish: string | null;
  readonly currentStart: string | null;
  readonly currentFinish: string | null;
  readonly changed: boolean;
  readonly startDeltaDays: number | null;
  readonly finishDeltaDays: number | null;
}

export interface StageProgressHistory {
  readonly stageId: string;
  readonly name: string;
  /** Assessed elements assigned to this stage in the baseline snapshot (excluding unread comparisons). */
  readonly baselineCount: number;
  /** Assessed elements assigned to this stage in the current snapshot (excluding unread comparisons). */
  readonly currentCount: number;
  /** Assessed elements moved into this stage from a different baseline stage. */
  readonly reassignedIn: readonly StageReassignedInItem[];
  /** Assessed elements moved out of this stage to a different current stage. */
  readonly reassignedOut: readonly StageReassignedOutItem[];
  /** Assessed elements added into this stage that were unassigned or absent at baseline. */
  readonly newlyStaged: readonly StageNewlyStagedItem[];
  /** Assessed elements removed from this stage into unassigned or absent state. */
  readonly unstaged: readonly StageUnstagedItem[];
  /** Assessed elements in this stage at baseline that are not installed/inspected by `on` and were moved to another stage. */
  readonly deferredIncompleteCount: number;
  /** Shift between the baseline stage record's planned dates and current planned dates; null when no baseline stage record was readable. */
  readonly plannedDatesShift: StagePlannedDatesShift | null;
}

export interface RemovedBaselineStageHistory {
  readonly stageId: string;
  readonly baselineName: string | null;
  readonly baselineCount: number;
  readonly reassignedOut: readonly StageReassignedOutItem[];
  readonly unstaged: readonly StageUnstagedItem[];
  readonly deferredIncompleteCount: number;
}

export interface StageHistoryTotals {
  readonly assessed: number;
  readonly notAssessed: number;
  readonly changed: number;
  readonly unchanged: number;
  readonly unread: number;
  readonly reassignedIn: number;
  readonly reassignedOut: number;
  readonly newlyStaged: number;
  readonly unstaged: number;
  readonly deferredIncomplete: number;
  readonly stagesWithDateShift: number;
}

export interface InstallProgressStageHistory {
  readonly limit: number;
  readonly assessed: readonly string[];
  readonly notAssessed: readonly string[];
  readonly unread: readonly string[];
  readonly counts: StageChangeCounts;
  readonly stages: readonly StageProgressHistory[];
  readonly removedBaselineStages: readonly RemovedBaselineStageHistory[];
  readonly totals: StageHistoryTotals;
  readonly warnings: readonly string[];
}

export interface InstallProgressWithStageHistory {
  readonly on: string;
  readonly progress: InstallProgress;
  readonly stageHistory: InstallProgressStageHistory;
}

export interface CompareProgressToStageBaselineOptions {
  /** Optional subset of element ids to compare. */
  readonly ids?: readonly string[];
  /** Maximum elements to assess (1..STAGE_AT_LIMIT; default STAGE_AT_LIMIT). */
  readonly limit?: number;
  /** True when `progress` was narrowed by an explicit `stageIds` filter. */
  readonly filteredStages?: boolean;
  /** Optional baseline revision number, used only to warn when equal to `currentRevision`. */
  readonly baselineRevision?: number;
  /** Optional current revision number, used only to warn when equal to `baselineRevision`. */
  readonly currentRevision?: number;
}

export interface InstallProgressWithStageHistoryOptions {
  /** Stage ids to read. Omitted: every stage; empty: none. */
  readonly stageIds?: readonly string[];
  /** Percentage points: recorded and counted percents disagree when further apart than this. Default 10. */
  readonly disagreeOver?: number;
  /** Optional subset of element ids to compare against the baseline snapshot. */
  readonly ids?: readonly string[];
  /** Maximum elements to assess (1..STAGE_AT_LIMIT; default STAGE_AT_LIMIT). */
  readonly limit?: number;
  /** Optional baseline revision number, used only to warn when equal to `currentRevision`. */
  readonly baselineRevision?: number;
  /** Optional current revision number, used only to warn when equal to `baselineRevision`. */
  readonly currentRevision?: number;
}

function dayDiff(fromDay: string | null, toDay: string | null): number | null {
  if (!fromDay || !toDay || !isPlannedDate(fromDay) || !isPlannedDate(toDay)) return null;
  return Math.round((Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / MS_PER_DAY);
}

function normalizeDay(value: string | undefined): string | null {
  if (typeof value !== "string") return null;
  const day = value.slice(0, 10);
  return isPlannedDate(day) ? day : null;
}

/** Validate a StageAtSnapshot input; returns a plain-language problem or null when valid. */
export function stageAtSnapshotProblem(snapshot: unknown, label = "baseline"): string | null {
  if (snapshot === null || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    return `${label} must be a stage snapshot object with a rows array`;
  }
  const candidate = snapshot as { readonly rows?: unknown; readonly notAssessed?: unknown };
  if (!Array.isArray(candidate.rows)) return `${label}.rows must be a list of stage rows`;
  for (let i = 0; i < candidate.rows.length; i += 1) {
    const row = candidate.rows[i] as Record<string, unknown> | null | undefined;
    if (row === null || typeof row !== "object" || Array.isArray(row)) {
      return `${label}.rows[${i}] must be a stage row object`;
    }
    if (typeof row["id"] !== "string" || row["id"].trim() === "") {
      return `${label}.rows[${i}].id must be a non-empty element id`;
    }
    if (typeof row["state"] !== "string" || !VALID_STAGE_AT_STATES.has(row["state"])) {
      return `${label}.rows[${i}].state must be assigned, unassigned, absent, or unread`;
    }
    if (row["state"] === "assigned" && (typeof row["stageId"] !== "string" || row["stageId"].trim() === "")) {
      return `${label}.rows[${i}].stageId must be a non-empty stage id when state is assigned`;
    }
  }
  if (candidate.notAssessed !== undefined) {
    if (!Array.isArray(candidate.notAssessed) || candidate.notAssessed.some((id) => typeof id !== "string")) {
      return `${label}.notAssessed must be a list of element ids`;
    }
  }
  return null;
}

function validateLimit(limit: unknown): string | null {
  if (limit === undefined) return null;
  if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > STAGE_AT_LIMIT) {
    return `limit must be a whole number from 1 to ${STAGE_AT_LIMIT}`;
  }
  return null;
}

function validateIds(ids: unknown): string | null {
  if (ids === undefined) return null;
  if (!Array.isArray(ids)) return "ids must be a list of element ids";
  for (const id of ids) {
    if (typeof id !== "string" || id.trim() === "") return "ids must be a list of non-empty element ids";
  }
  return null;
}

function validateRevision(value: unknown, name: string): string | null {
  if (value === undefined) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    return `${name} must be a non-negative integer`;
  }
  return null;
}

function readElementInstallStatus(elements: Elements, id: string, on: string): { readonly status: InstallStatus; readonly problem?: string } {
  const el = Object.hasOwn(elements, id) ? elements[id] : undefined;
  if (!el) return { status: "not_started" };
  const read = readInstallRecord(el);
  if ("problem" in read) return { status: "not_started", problem: read.problem };
  return { status: installStatusOn(read.record, on) };
}

interface MutableStageBucket {
  baselineCount: number;
  currentCount: number;
  baselineStage: StageAtStage | null;
  reassignedIn: StageReassignedInItem[];
  reassignedOut: StageReassignedOutItem[];
  newlyStaged: StageNewlyStagedItem[];
  unstaged: StageUnstagedItem[];
  deferredIncompleteCount: number;
}

function emptyBucket(): MutableStageBucket {
  return {
    baselineCount: 0,
    currentCount: 0,
    baselineStage: null,
    reassignedIn: [],
    reassignedOut: [],
    newlyStaged: [],
    unstaged: [],
    deferredIncompleteCount: 0,
  };
}

/**
 * Pure join of an already-computed `InstallProgress` with a baseline and current
 * `StageAtSnapshot`. Reuses `compareStageAt` as the single owner of stage-change
 * classification and reads each assessed element's installed status as of `progress.on`.
 */
export function compareProgressToStageBaseline(
  progress: InstallProgress,
  baseline: StageAtSnapshot,
  current: StageAtSnapshot,
  elements: Elements,
  options: CompareProgressToStageBaselineOptions = {},
): InstallProgressWithStageHistory {
  if (typeof progress.on !== "string" || !isPlannedDate(progress.on)) {
    throw new Error(`"${String(progress.on)}" is not a date. Write it as YYYY-MM-DD, for example 2026-12-20`);
  }
  const baselineErr = stageAtSnapshotProblem(baseline, "baseline");
  if (baselineErr) throw new Error(baselineErr);
  const currentErr = stageAtSnapshotProblem(current, "current");
  if (currentErr) throw new Error(currentErr);
  const limitErr = validateLimit(options.limit);
  if (limitErr) throw new Error(limitErr);
  const idsErr = validateIds(options.ids);
  if (idsErr) throw new Error(idsErr);
  const baseRevErr = validateRevision(options.baselineRevision, "baselineRevision");
  if (baseRevErr) throw new Error(baseRevErr);
  const currRevErr = validateRevision(options.currentRevision, "currentRevision");
  if (currRevErr) throw new Error(currRevErr);

  const limit = options.limit ?? STAGE_AT_LIMIT;
  const comparison = compareStageAt(baseline, current, {
    ...(options.ids !== undefined ? { ids: options.ids } : {}),
    limit,
  });

  const buckets = new Map<string, MutableStageBucket>();
  const getBucket = (stageId: string): MutableStageBucket => {
    let bucket = buckets.get(stageId);
    if (!bucket) {
      bucket = emptyBucket();
      buckets.set(stageId, bucket);
    }
    return bucket;
  };

  // Record readable baseline stage metadata even if a row is later unread on `to`.
  for (const row of baseline.rows) {
    if (row.state === "assigned" && row.stage !== null) {
      const bucket = getBucket(row.stageId);
      if (bucket.baselineStage === null) bucket.baselineStage = row.stage;
    }
  }

  const assessedIds: string[] = [];
  const unreadIds: string[] = [];

  for (const row of comparison.rows) {
    assessedIds.push(row.id);
    if (row.status === "unread") {
      unreadIds.push(row.id);
      continue;
    }
    const { status: installStatus, problem: installRecordProblem } = readElementInstallStatus(elements, row.id, progress.on);
    const fromStageId = row.from.state === "assigned" ? row.from.stageId : null;
    const toStageId = row.to.state === "assigned" ? row.to.stageId : null;
    const fromStage = row.from.state === "assigned" ? row.from.stage : null;
    const toStage = row.to.state === "assigned" ? row.to.stage : null;

    if (fromStageId !== null) {
      const fromBucket = getBucket(fromStageId);
      fromBucket.baselineCount += 1;
      if (fromBucket.baselineStage === null && fromStage !== null) fromBucket.baselineStage = fromStage;
    }
    if (toStageId !== null) {
      getBucket(toStageId).currentCount += 1;
    }

    if (fromStageId !== null && toStageId !== null && fromStageId !== toStageId) {
      const fromFinish = normalizeDay(fromStage?.finish);
      const toFinish = normalizeDay(toStage?.finish);
      const wasLateUnderBaselineStage = fromFinish !== null ? installStatus === "not_started" && fromFinish <= progress.on : null;
      const movedLater =
        fromFinish !== null && toFinish !== null
          ? toFinish > fromFinish
          : fromStage !== null && toStage !== null
            ? toStage.order > fromStage.order
            : null;
      const deferredIncomplete = installStatus === "not_started";

      const fromBucket = getBucket(fromStageId);
      fromBucket.reassignedOut.push({
        elementId: row.id,
        fromStageId,
        toStageId,
        toStageName: toStage?.name ?? null,
        toStageOrder: toStage?.order ?? null,
        toPlannedFinish: toFinish,
        installStatus,
        deferredIncomplete,
        movedLater,
        wasLateUnderBaselineStage,
        ...(installRecordProblem ? { installRecordProblem } : {}),
      });
      if (deferredIncomplete) fromBucket.deferredIncompleteCount += 1;

      getBucket(toStageId).reassignedIn.push({
        elementId: row.id,
        fromStageId,
        fromStageName: fromStage?.name ?? null,
        fromStageOrder: fromStage?.order ?? null,
        fromPlannedFinish: fromFinish,
        toStageId,
        installStatus,
        ...(installRecordProblem ? { installRecordProblem } : {}),
      });
    } else if (fromStageId === null && toStageId !== null) {
      const fromState = row.from.state === "absent" ? "absent" : "unassigned";
      getBucket(toStageId).newlyStaged.push({
        elementId: row.id,
        fromState,
        installStatus,
        ...(installRecordProblem ? { installRecordProblem } : {}),
      });
    } else if (fromStageId !== null && toStageId === null) {
      const toState = row.to.state === "absent" ? "absent" : "unassigned";
      const fromFinish = normalizeDay(fromStage?.finish);
      const wasLateUnderBaselineStage = fromFinish !== null ? installStatus === "not_started" && fromFinish <= progress.on : null;
      getBucket(fromStageId).unstaged.push({
        elementId: row.id,
        toState,
        installStatus,
        wasLateUnderBaselineStage,
        ...(installRecordProblem ? { installRecordProblem } : {}),
      });
    }
  }

  const byElementId = (a: { readonly elementId: string }, b: { readonly elementId: string }) => a.elementId.localeCompare(b.elementId);

  const stages: StageProgressHistory[] = progress.stages.map((stage) => {
    const bucket = buckets.get(stage.stageId);
    const baselineStage = bucket?.baselineStage ?? null;
    let plannedDatesShift: StagePlannedDatesShift | null = null;
    if (baselineStage !== null) {
      const baselineStart = normalizeDay(baselineStage.start);
      const baselineFinish = normalizeDay(baselineStage.finish);
      const currentStart = stage.plannedStart;
      const currentFinish = stage.plannedFinish;
      plannedDatesShift = {
        baselineStart,
        baselineFinish,
        currentStart,
        currentFinish,
        changed: baselineStart !== currentStart || baselineFinish !== currentFinish,
        startDeltaDays: dayDiff(baselineStart, currentStart),
        finishDeltaDays: dayDiff(baselineFinish, currentFinish),
      };
    }
    return {
      stageId: stage.stageId,
      name: stage.name,
      baselineCount: bucket?.baselineCount ?? 0,
      currentCount: bucket?.currentCount ?? 0,
      reassignedIn: bucket ? [...bucket.reassignedIn].sort(byElementId) : [],
      reassignedOut: bucket ? [...bucket.reassignedOut].sort(byElementId) : [],
      newlyStaged: bucket ? [...bucket.newlyStaged].sort(byElementId) : [],
      unstaged: bucket ? [...bucket.unstaged].sort(byElementId) : [],
      deferredIncompleteCount: bucket?.deferredIncompleteCount ?? 0,
      plannedDatesShift,
    };
  });

  const removedBaselineStages: RemovedBaselineStageHistory[] = [];
  if (!options.filteredStages) {
    const currentStageIds = new Set(constructionStages(elements).map((s) => String(s.id)));
    for (const [stageId, bucket] of [...buckets.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      if (bucket.baselineCount === 0 || currentStageIds.has(stageId)) continue;
      removedBaselineStages.push({
        stageId,
        baselineName: bucket.baselineStage?.name ?? null,
        baselineCount: bucket.baselineCount,
        reassignedOut: [...bucket.reassignedOut].sort(byElementId),
        unstaged: [...bucket.unstaged].sort(byElementId),
        deferredIncompleteCount: bucket.deferredIncompleteCount,
      });
    }
  }

  const warnings: string[] = [];
  if (
    options.baselineRevision !== undefined &&
    options.currentRevision !== undefined &&
    options.baselineRevision === options.currentRevision
  ) {
    warnings.push(
      `Baseline revision (${options.baselineRevision}) matches the current revision (${options.currentRevision}); no stage changes can appear between identical revisions.`,
    );
  }
  if (assessedIds.length === 0) {
    warnings.push("0 elements were assessed from the baseline snapshot; stage reassignment drift could not be evaluated.");
  }
  if (comparison.notAssessed.length > 0) {
    warnings.push(
      `${comparison.notAssessed.length} element(s) exceeded the assessment limit (${limit}) or were not assessed in the baseline snapshot (see notAssessed); stage history is partial.`,
    );
  }
  if (comparison.counts.unread > 0) {
    warnings.push(
      `${comparison.counts.unread} assessed element(s) had unreadable stage history at the baseline or current read (see unread); they are not counted as changed or unchanged.`,
    );
  }
  const assessedCurrentStageElements = stages.reduce((sum, s) => sum + s.currentCount, 0);
  if (assessedIds.length > 0 && progress.totals.elements > assessedCurrentStageElements) {
    warnings.push(
      `Stage history covers ${assessedIds.length} assessed element(s) (${assessedCurrentStageElements} in reported stages); ${progress.totals.elements} staged element(s) are counted in progress. Unassessed elements are not checked for stage reassignment.`,
    );
  }

  const totals: StageHistoryTotals = {
    assessed: assessedIds.length,
    notAssessed: comparison.notAssessed.length,
    changed: comparison.counts.changed,
    unchanged: comparison.counts.unchanged,
    unread: comparison.counts.unread,
    reassignedIn: stages.reduce((n, s) => n + s.reassignedIn.length, 0),
    reassignedOut: stages.reduce((n, s) => n + s.reassignedOut.length, 0),
    newlyStaged: stages.reduce((n, s) => n + s.newlyStaged.length, 0),
    unstaged: stages.reduce((n, s) => n + s.unstaged.length, 0),
    deferredIncomplete: stages.reduce((n, s) => n + s.deferredIncompleteCount, 0),
    stagesWithDateShift: stages.filter((s) => s.plannedDatesShift?.changed === true).length,
  };

  return {
    on: progress.on,
    progress,
    stageHistory: {
      limit,
      assessed: assessedIds,
      notAssessed: comparison.notAssessed,
      unread: unreadIds,
      counts: comparison.counts,
      stages,
      removedBaselineStages,
      totals,
      warnings,
    },
  };
}

/**
 * Evaluate installed-status progress on `on` (YYYY-MM-DD) alongside stage reassignment
 * and planned-date drift since `baseline` (a `StageAtSnapshot` from an earlier saved
 * revision or baseline model). Throws on invalid options or snapshot shapes.
 */
export function installProgressWithStageHistory(
  elements: Elements,
  on: string,
  baseline: StageAtSnapshot,
  options: InstallProgressWithStageHistoryOptions = {},
): InstallProgressWithStageHistory {
  const unknown = Object.keys(options).filter(
    (k) =>
      k !== "stageIds" &&
      k !== "disagreeOver" &&
      k !== "ids" &&
      k !== "limit" &&
      k !== "baselineRevision" &&
      k !== "currentRevision",
  );
  if (unknown.length > 0) {
    throw new Error(`${unknown.join(", ")} isn't an option; use stageIds, disagreeOver, ids, limit, baselineRevision, or currentRevision`);
  }
  const baselineErr = stageAtSnapshotProblem(baseline, "baseline");
  if (baselineErr) throw new Error(baselineErr);
  const limitErr = validateLimit(options.limit);
  if (limitErr) throw new Error(limitErr);
  const idsErr = validateIds(options.ids);
  if (idsErr) throw new Error(idsErr);

  const progressOptions = {
    ...(options.stageIds !== undefined ? { stageIds: options.stageIds } : {}),
    ...(options.disagreeOver !== undefined ? { disagreeOver: options.disagreeOver } : {}),
  };
  const progressErr = installProgressOptionsProblem(elements, on, progressOptions);
  if (progressErr) throw new Error(progressErr);

  const limit = options.limit ?? STAGE_AT_LIMIT;
  const progress = installProgress(elements, on, progressOptions);
  const currentIds = options.ids !== undefined ? options.ids : baseline.rows.map((r: StageAtRow) => r.id);
  const current = stageAtRowsInModel(elements, currentIds, limit);

  return compareProgressToStageBaseline(progress, baseline, current, elements, {
    ...(options.ids !== undefined ? { ids: options.ids } : {}),
    limit,
    filteredStages: options.stageIds !== undefined,
    ...(options.baselineRevision !== undefined ? { baselineRevision: options.baselineRevision } : {}),
    ...(options.currentRevision !== undefined ? { currentRevision: options.currentRevision } : {}),
  });
}
