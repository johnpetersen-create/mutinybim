// SPDX-License-Identifier: Apache-2.0
import {
  INSTALL_STATUSES,
  installProgress,
  installProgressOptionsProblem,
  installStatusFilter,
  installStatusOn,
  isPlannedDate,
  readInstallRecord,
  type InstallProgress,
  type InstallStatus,
  type InstallStatusFilter,
  type InstallStatusRecord,
} from "@permitzip/bim-kernel";
import { INSTALL_PROGRESS_SHEET_ID, INSTALL_STATUS_KEY_SHEET_ID, installProgressInputFromOptions, installProgressSheetOptions } from "@permitzip/bim-kernel/calc-sheets";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking, onWorking, withWorkingEdits } from "./working";

/**
 * Installed status per element and progress against the 4D plan (#2291).
 * `schedule.setInstallStatus` records what site says through the normal edit
 * spine (one undo step, synced, merged, in history); `schedule.progress` reads
 * the plan against it on a day; `schedule.progressBlock` puts the same table
 * on a sheet as a live block. Status from photos or scans is not part of it.
 */

export interface SetInstallStatusSpec {
  /** `installed`, `inspected`, or `not_started` (a correction: needs `replace`). */
  readonly status: InstallStatus;
  /** The day it happened (YYYY-MM-DD). Required for installed and inspected; leave it out for not_started. */
  readonly on?: string;
  /** Who recorded it: a person, crew or role. */
  readonly by?: string;
  /** Change a step already recorded with another day or name, or go back to not started. */
  readonly replace?: boolean;
}

const SET_OPTIONS = knownOptionKeys<SetInstallStatusSpec>({ status: true, on: true, by: true, replace: true });

export interface InstallStatusRow {
  readonly id: string;
  /** The status on `on` when given, else with every step recorded. */
  readonly status: InstallStatus;
  readonly installed: { readonly on: string; readonly by?: string } | null;
  readonly inspected: { readonly on: string; readonly by?: string } | null;
  /** Why the stored record can't be read (it then reads not started); absent when it reads. */
  readonly problem?: string;
}

export interface InstallStatusRead {
  readonly rows: readonly InstallStatusRow[];
  /** Ids asked for that aren't in the model (deleted, or never there). */
  readonly missing: readonly string[];
}

export interface ScheduleProgressOptions {
  /** The day to read (YYYY-MM-DD). The kit never reads the clock. */
  readonly on: string;
  /** Stage ids. Omitted: every stage; empty list: none. */
  readonly stages?: readonly string[];
  /** Percentage points: recorded and counted percents further apart than this disagree. Default 10. */
  readonly disagreeOver?: number;
}

const PROGRESS_OPTIONS = knownOptionKeys<ScheduleProgressOptions>({ on: true, stages: true, disagreeOver: true });

export interface ProgressBlock {
  readonly template: string;
  readonly options: Readonly<Record<string, string | number>>;
}

function ids(helper: string, elementIds: unknown): string[] {
  if (!Array.isArray(elementIds) || elementIds.some((id) => typeof id !== "string" || id.trim() === "")) throw new ScriptRunError(`${helper}: give the element ids as a list of strings.`);
  if (elementIds.length === 0) throw new ScriptRunError(`${helper}: the list of elements is empty, so there is nothing to record.`);
  return [...new Set(elementIds.map((id: string) => id.trim()))];
}

function progressInput(helper: string, options: ScheduleProgressOptions) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) throw new ScriptRunError(`${helper}({ on }) takes the day to read, written YYYY-MM-DD.`);
  assertKnownOptions(options, PROGRESS_OPTIONS, helper);
  if (typeof options.on !== "string" || !isPlannedDate(options.on)) throw new ScriptRunError(`${helper}: on is the day to read, written YYYY-MM-DD (for example 2026-12-20). The kit never reads the clock.`);
  if (options.stages !== undefined && (!Array.isArray(options.stages) || options.stages.some((s) => typeof s !== "string"))) throw new ScriptRunError(`${helper}: stages is a list of stage ids (omit it for every stage).`);
  return { on: options.on, ...(options.stages !== undefined ? { stageIds: options.stages } : {}), ...(options.disagreeOver !== undefined ? { disagreeOver: options.disagreeOver } : {}) };
}

/** Elements per `set_install_status` command (the command's own limit). */
const BATCH = 500;

export const installStatusKit = {
  /**
   * Record elements installed or inspected on a day, or (with `replace`) back to not started. Each step keeps its
   * own day and recorder, so the inspection never erases the install. A step already recorded with another day or
   * name is refused unless `replace: true`; an inspection needs the install first and can't predate it. One undo step
   * per 500 elements.
   */
  setInstallStatus(ctx: ScriptContext, elementIds: readonly string[], spec: SetInstallStatusSpec): void {
    const helper = "schedule.setInstallStatus";
    if (spec === null || typeof spec !== "object" || Array.isArray(spec)) throw new ScriptRunError(`${helper}(ctx, ids, { status, on }) takes the status and the day.`);
    assertKnownOptions(spec, SET_OPTIONS, helper);
    if (!INSTALL_STATUSES.includes(spec.status)) throw new ScriptRunError(`${helper}: status is ${INSTALL_STATUSES.join(", ")}.`);
    if (spec.replace !== undefined && typeof spec.replace !== "boolean") throw new ScriptRunError(`${helper}: replace is true or false.`);
    const list = ids(helper, elementIds);
    withWorkingEdits(ctx, helper, () => {
      for (let i = 0; i < list.length; i += BATCH) {
        ctx.edit({
          type: "set_install_status",
          elementIds: list.slice(i, i + BATCH),
          status: spec.status,
          ...(spec.on !== undefined ? { on: spec.on } : {}),
          ...(spec.by !== undefined ? { by: spec.by } : {}),
          ...(spec.replace !== undefined ? { replace: spec.replace } : {}),
        });
      }
    });
  },

  /** Each element's recorded installed status, as of `on` when given. Ids not in the model are listed in `missing`. */
  installStatus(ctx: ScriptContext, elementIds: readonly string[], options: { readonly on?: string } = {}): InstallStatusRead {
    const helper = "schedule.installStatus";
    assertKnownOptions(options, knownOptionKeys<{ on?: string }>({ on: true }), helper);
    if (options.on !== undefined && (typeof options.on !== "string" || !isPlannedDate(options.on))) throw new ScriptRunError(`${helper}: on is a day written YYYY-MM-DD.`);
    const list = ids(helper, elementIds);
    return onWorking(ctx, helper, (model) => {
      const rows: InstallStatusRow[] = [];
      const missing: string[] = [];
      for (const id of list) {
        const el = model.elements[id];
        if (!el) {
          missing.push(id);
          continue;
        }
        const read = readInstallRecord(el);
        const record: InstallStatusRecord | null = "record" in read ? read.record : null;
        rows.push({
          id,
          status: installStatusOn(record, options.on),
          installed: record?.installed ?? null,
          inspected: record?.inspected ?? null,
          ...("problem" in read ? { problem: read.problem } : {}),
        });
      }
      return { rows, missing };
    });
  },

  /**
   * Progress against the 4D plan on a day: per stage the plan's state and share of its span, elements installed and
   * inspected by then, % by count and by the stage's measured quantity, the stage's recorded percent and whether
   * they disagree, and the late elements. Needs the whole model (`reads: { all: true }`).
   */
  progress(ctx: ScriptContext, options: ScheduleProgressOptions): InstallProgress {
    const helper = "schedule.progress";
    const input = progressInput(helper, options);
    return onCompleteWorking(ctx, helper, (model) => {
      const problem = installProgressOptionsProblem(model.elements, input.on, { ...(input.stageIds ? { stageIds: input.stageIds } : {}), ...(input.disagreeOver !== undefined ? { disagreeOver: input.disagreeOver } : {}) });
      if (problem) throw new ScriptRunError(`${helper}: ${problem}.`);
      return installProgress(model.elements, input.on, { ...(input.stageIds ? { stageIds: input.stageIds } : {}), ...(input.disagreeOver !== undefined ? { disagreeOver: input.disagreeOver } : {}) });
    }, `${helper} counts every element of every stage: set reads: { all: true } and run the script again.`);
  },

  /**
   * The installed-status view filter on a day: the classes the editor colours the live model by (inspected,
   * installed, late, not installed yet, record can't be read), each with its element ids, in legend order. Only
   * elements in a construction stage or with a record are classed; late means the stage's planned finish has passed
   * with no install counted. Needs the whole model (`reads: { all: true }`).
   */
  installStatusFilter(ctx: ScriptContext, options: { readonly on: string }): InstallStatusFilter {
    const helper = "schedule.installStatusFilter";
    if (options === null || typeof options !== "object" || Array.isArray(options)) throw new ScriptRunError(`${helper}({ on }) takes the day to read, written YYYY-MM-DD.`);
    assertKnownOptions(options, knownOptionKeys<{ on: string }>({ on: true }), helper);
    if (typeof options.on !== "string" || !isPlannedDate(options.on)) throw new ScriptRunError(`${helper}: on is the day to read, written YYYY-MM-DD (for example 2026-12-20). The kit never reads the clock.`);
    const on = options.on;
    return onCompleteWorking(ctx, helper, (model) => installStatusFilter(model.elements, on), `${helper} classes every staged element: set reads: { all: true } and run the script again.`);
  },

  /**
   * A live key for the installed-status filter: pass `template` and `options` to `documents.placeCalcBlock`. It
   * prints each class with its element count on the day (the late and unreadable ones by id), named, never coloured.
   * It stores only the day and reads the model on every draw.
   */
  installStatusKeyBlock(options: { readonly on: string }): ProgressBlock {
    const helper = "schedule.installStatusKeyBlock";
    if (options === null || typeof options !== "object" || Array.isArray(options)) throw new ScriptRunError(`${helper}({ on }) takes the day to read, written YYYY-MM-DD.`);
    assertKnownOptions(options, knownOptionKeys<{ on: string }>({ on: true }), helper);
    if (typeof options.on !== "string" || !isPlannedDate(options.on)) throw new ScriptRunError(`${helper}: on is the day to read, written YYYY-MM-DD (for example 2026-12-20). The kit never reads the clock.`);
    return { template: INSTALL_STATUS_KEY_SHEET_ID, options: { on: options.on } };
  },

  /**
   * A live progress block for a sheet: pass `template` and `options` to `documents.placeCalcBlock`. The block stores
   * only the day (and the stages and threshold when given); each draw reads the stages and records again, so a status
   * edit, or its undo, changes the printed table.
   */
  progressBlock(options: ScheduleProgressOptions): ProgressBlock {
    const helper = "schedule.progressBlock";
    const input = progressInput(helper, options);
    const flat = installProgressSheetOptions(input);
    const checked = installProgressInputFromOptions(flat);
    if ("refused" in checked) throw new ScriptRunError(`${helper}: ${checked.refused}`);
    if (input.disagreeOver !== undefined && (!Number.isFinite(input.disagreeOver) || input.disagreeOver < 0 || input.disagreeOver > 100)) throw new ScriptRunError(`${helper}: disagreeOver is percentage points from 0 to 100.`);
    return { template: INSTALL_PROGRESS_SHEET_ID, options: flat };
  },
} as const;

export { INSTALL_STATUS_HATCHES } from "@permitzip/bim-kernel";
export type { InstallFilterClass, InstallFilterGroup, InstallProgress, InstallProgressProblem, InstallStatusFilter, InstallStatusHatchSpec, InstallStatusViewMode, InstallQuantity, InstallStatus, StageInstallProgress, ViewInstallStatusFilter } from "@permitzip/bim-kernel";
