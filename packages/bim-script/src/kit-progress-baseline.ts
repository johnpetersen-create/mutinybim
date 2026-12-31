// SPDX-License-Identifier: Apache-2.0
import {
  STAGE_AT_LIMIT,
  installProgressOptionsProblem,
  installProgressWithStageHistory,
  isPlannedDate,
  stageAtSnapshotProblem,
  type InstallProgress,
  type InstallProgressStageHistory,
  type RemovedBaselineStageHistory,
  type StageAtSnapshot,
  type StageHistoryTotals,
  type StageNewlyStagedItem,
  type StagePlannedDatesShift,
  type StageProgressHistory,
  type StageReassignedInItem,
  type StageReassignedOutItem,
  type StageUnstagedItem,
} from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import type { StageAtResult } from "./kit-schedule";
import { onCompleteWorking, sliceOf } from "./working";

/**
 * Feeds saved stage assignment history (`schedule.stageAt` / `compareStageAt`, #2350)
 * into installed-status progress (`schedule.progress`, #2291) so re-staged,
 * newly staged, unstaged, deferred-incomplete, and date-shifted elements stay
 * visible alongside planned-vs-installed progress.
 */

export interface StageBaselineRef {
  readonly at?: string | number;
  readonly revision?: number;
  readonly versionId?: string;
  readonly name?: string;
}

export interface ProgressVsBaselineSpec {
  /** The day to read (YYYY-MM-DD). The kit never reads the clock. */
  readonly on: string;
  /** Baseline stage snapshot from `schedule.stageAt` (or a `StageAtSnapshot` / `schedule.stageNow` read). */
  readonly baseline: StageAtResult | StageAtSnapshot;
  /** Optional subset of element ids to compare against the baseline snapshot. */
  readonly ids?: readonly string[];
  /** Stage ids to include in progress. Omitted: every stage; empty list: none. */
  readonly stages?: readonly string[];
  /** Percentage points: recorded and counted percents disagree when further apart than this. Default 10. */
  readonly disagreeOver?: number;
  /** Maximum elements to assess in stage history (1..40, default 40). */
  readonly limit?: number;
}

export interface ProgressVsBaselineResult {
  readonly on: string;
  readonly baseline: StageBaselineRef | null;
  readonly currentRevision: number;
  readonly progress: InstallProgress;
  readonly stageHistory: InstallProgressStageHistory;
}

const PROGRESS_VS_BASELINE_OPTIONS = knownOptionKeys<ProgressVsBaselineSpec>({
  on: true,
  baseline: true,
  ids: true,
  stages: true,
  disagreeOver: true,
  limit: true,
});

function extractBaselineRef(baseline: StageAtResult | StageAtSnapshot, helper: string): StageBaselineRef | null {
  const rec = baseline as Partial<StageAtResult>;
  if (rec.revision !== undefined && (typeof rec.revision !== "number" || !Number.isSafeInteger(rec.revision) || rec.revision < 0)) {
    throw new ScriptRunError(`${helper}: baseline.revision must be a non-negative integer.`);
  }
  if (rec.at !== undefined && typeof rec.at !== "string" && typeof rec.at !== "number") {
    throw new ScriptRunError(`${helper}: baseline.at must be a version name, id, or revision number.`);
  }
  if (rec.versionId !== undefined && typeof rec.versionId !== "string") {
    throw new ScriptRunError(`${helper}: baseline.versionId must be a string.`);
  }
  if (rec.name !== undefined && typeof rec.name !== "string") {
    throw new ScriptRunError(`${helper}: baseline.name must be a string.`);
  }
  if (rec.at === undefined && rec.revision === undefined && rec.versionId === undefined && rec.name === undefined) {
    return null;
  }
  return {
    ...(rec.at !== undefined ? { at: rec.at } : {}),
    ...(rec.revision !== undefined ? { revision: rec.revision } : {}),
    ...(rec.versionId !== undefined ? { versionId: rec.versionId } : {}),
    ...(rec.name !== undefined ? { name: rec.name } : {}),
  };
}

/**
 * Progress against the 4D plan on `on` alongside stage-assignment drift since a
 * baseline stage snapshot (`schedule.stageAt` or `StageAtSnapshot`). Strictly
 * read-only; requires the whole model (`reads: { all: true }`).
 */
export function progressVsBaselineRead(ctx: ScriptContext, spec: ProgressVsBaselineSpec): ProgressVsBaselineResult {
  const helper = "schedule.progressVsBaseline";
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError(`${helper}(ctx, { on, baseline }) takes the day (YYYY-MM-DD) and a baseline stage snapshot.`);
  }
  assertKnownOptions(spec, PROGRESS_VS_BASELINE_OPTIONS, helper);
  if (typeof spec.on !== "string" || !isPlannedDate(spec.on)) {
    throw new ScriptRunError(`${helper}: on is the day to read, written YYYY-MM-DD (for example 2026-12-20). The kit never reads the clock.`);
  }
  const snapshotProblem = stageAtSnapshotProblem(spec.baseline, "baseline");
  if (snapshotProblem) throw new ScriptRunError(`${helper}: ${snapshotProblem}.`);
  const baselineRef = extractBaselineRef(spec.baseline, helper);
  if (spec.ids !== undefined) {
    if (!Array.isArray(spec.ids) || spec.ids.some((id) => typeof id !== "string" || id.trim() === "")) {
      throw new ScriptRunError(`${helper}: ids must be a list of non-empty element ids.`);
    }
  }
  if (spec.stages !== undefined && (!Array.isArray(spec.stages) || spec.stages.some((s) => typeof s !== "string"))) {
    throw new ScriptRunError(`${helper}: stages is a list of stage ids (omit it for every stage).`);
  }
  if (spec.disagreeOver !== undefined && (typeof spec.disagreeOver !== "number" || !Number.isFinite(spec.disagreeOver) || spec.disagreeOver < 0 || spec.disagreeOver > 100)) {
    throw new ScriptRunError(`${helper}: disagreeOver is percentage points from 0 to 100.`);
  }
  if (spec.limit !== undefined && (typeof spec.limit !== "number" || !Number.isSafeInteger(spec.limit) || spec.limit < 1 || spec.limit > STAGE_AT_LIMIT)) {
    throw new ScriptRunError(`${helper}: limit must be a whole number from 1 to ${STAGE_AT_LIMIT}.`);
  }

  return onCompleteWorking(
    ctx,
    helper,
    (model) => {
      const progressProblem = installProgressOptionsProblem(model.elements, spec.on, {
        ...(spec.stages !== undefined ? { stageIds: spec.stages } : {}),
        ...(spec.disagreeOver !== undefined ? { disagreeOver: spec.disagreeOver } : {}),
      });
      if (progressProblem) throw new ScriptRunError(`${helper}: ${progressProblem}.`);
      const currentRevision = sliceOf(ctx)?.revision ?? Number(model.revision);
      const result = installProgressWithStageHistory(model.elements, spec.on, spec.baseline, {
        ...(spec.stages !== undefined ? { stageIds: spec.stages } : {}),
        ...(spec.disagreeOver !== undefined ? { disagreeOver: spec.disagreeOver } : {}),
        ...(spec.ids !== undefined ? { ids: spec.ids } : {}),
        ...(spec.limit !== undefined ? { limit: spec.limit } : {}),
        ...(baselineRef?.revision !== undefined ? { baselineRevision: baselineRef.revision } : {}),
        currentRevision,
      });
      return {
        on: result.on,
        baseline: baselineRef,
        currentRevision,
        progress: result.progress,
        stageHistory: result.stageHistory,
      };
    },
    `${helper} counts every element of every stage: set reads: { all: true } and run the script again.`,
  );
}

export type {
  InstallProgressStageHistory,
  RemovedBaselineStageHistory,
  StageAtSnapshot,
  StageHistoryTotals,
  StageNewlyStagedItem,
  StagePlannedDatesShift,
  StageProgressHistory,
  StageReassignedInItem,
  StageReassignedOutItem,
  StageUnstagedItem,
};
