// SPDX-License-Identifier: Apache-2.0
import {
  asBuiltDifferences,
  FEEDBACK_LOG_RECORD_KINDS,
  feedbackLogEntries,
  type AsBuiltChangeCategory,
  type AsBuiltDifferencesCounts,
  type AsBuiltDifferencesReport,
  type AsBuiltDimensionChange,
  type AsBuiltElementDifference,
  type AsBuiltMovement,
  type AsBuiltReason,
  type AsBuiltReasonKind,
  type AsBuiltResize,
  type AsBuiltRetype,
  type FeedbackLogEntry,
  type FeedbackLogRecordKind,
  type FeedbackLogReport,
  type ModelState,
} from "@permitzip/bim-kernel";
import {
  FEEDBACK_LOG_SHEET_ID,
  feedbackLogInputFromOptions,
  feedbackLogSheetOptions,
} from "@permitzip/bim-kernel/calc-sheets";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { resolveSheetElement } from "./sheet-reference";
import type { ScriptSavedVersion } from "./slice";
import { onBaselineAndWorking, onCompleteWorking, onWorking, sliceOf } from "./working";

/**
 * As-built element differences with recorded reasons and live status-filterable
 * feedback log schedules (#2261).
 */

export interface AsBuiltDifferencesSpec {
  /** Baseline saved version id, exact name, or frozen gate id (matches `reads.asBuiltDifferences.from`). */
  readonly from?: string;
  /** Later saved version id, exact name, or frozen gate id (matches `reads.asBuiltDifferences.to`; omit to compare against head). */
  readonly to?: string;
  /** Compare the model before this script's edits against the working model after edits (no saved versions needed). */
  readonly compareEdits?: boolean;
  /** Optional explicit baseline snapshot (`{ elements }`) to compare against `asBuilt` or the current working model. */
  readonly baseline?: Pick<ModelState, "elements">;
  /** Optional explicit as-built snapshot (`{ elements }`; defaults to the current working model when `baseline` is given). */
  readonly asBuilt?: Pick<ModelState, "elements">;
  readonly elementIds?: readonly string[];
  readonly kinds?: readonly string[];
  readonly levelIds?: readonly string[];
  readonly moveToleranceMm?: number;
  readonly sizeToleranceMm?: number;
}

export interface AsBuiltDifferencesResult extends AsBuiltDifferencesReport {
  /** Resolved baseline version metadata when read through `reads.asBuiltDifferences`. */
  readonly from?: ScriptSavedVersion;
  /** Resolved as-built version metadata when read through `reads.asBuiltDifferences`. */
  readonly to?: ScriptSavedVersion;
}

const AS_BUILT_OPTIONS = knownOptionKeys<AsBuiltDifferencesSpec>({
  from: true,
  to: true,
  compareEdits: true,
  baseline: true,
  asBuilt: true,
  elementIds: true,
  kinds: true,
  levelIds: true,
  moveToleranceMm: true,
  sizeToleranceMm: true,
});

function nonEmptyStringArray(value: unknown, field: string, helper: string): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    throw new ScriptRunError(`${helper}: ${field} must be a non-empty list of strings.`);
  }
  for (const item of value) {
    if (typeof item !== "string" || item.trim() === "") {
      throw new ScriptRunError(`${helper}: every entry in ${field} must be a non-empty string.`);
    }
  }
  return value as readonly string[];
}

function positiveTolerance(value: unknown, field: string, helper: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new ScriptRunError(`${helper}: ${field} must be a non-negative finite number in mm.`);
  }
  return value;
}

/**
 * `documents.asBuiltDifferences`: classify every changed element between a
 * baseline design snapshot and an as-built snapshot (`moved`, `resized`,
 * `retyped`, `added`, `removed`) and join all linked field-verify questions,
 * divergences, finding ledger decisions, and Storybook determinations.
 *
 * Elements with no linked recorded reason explicitly report
 * `hasRecordedReason: false` and `reasonSummary: "no recorded reason"`.
 */
export function asBuiltDifferencesRead(ctx: ScriptContext, spec: AsBuiltDifferencesSpec = {}): AsBuiltDifferencesResult {
  const helper = "documents.asBuiltDifferences";
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError(`${helper} takes an options object.`);
  }
  assertKnownOptions(spec, AS_BUILT_OPTIONS, helper);

  const elementIds = nonEmptyStringArray(spec.elementIds, "elementIds", helper);
  const kinds = nonEmptyStringArray(spec.kinds, "kinds", helper);
  const levelIds = nonEmptyStringArray(spec.levelIds, "levelIds", helper);
  const moveToleranceMm = positiveTolerance(spec.moveToleranceMm, "moveToleranceMm", helper);
  const sizeToleranceMm = positiveTolerance(spec.sizeToleranceMm, "sizeToleranceMm", helper);

  const filterOpts = {
    ...(elementIds ? { elementIds } : {}),
    ...(kinds ? { kinds } : {}),
    ...(levelIds ? { levelIds } : {}),
    ...(moveToleranceMm !== undefined ? { moveToleranceMm } : {}),
    ...(sizeToleranceMm !== undefined ? { sizeToleranceMm } : {}),
  };

  // Mode 1: Explicit snapshots supplied directly.
  if (spec.baseline !== undefined) {
    if (spec.from !== undefined || spec.to !== undefined || spec.compareEdits) {
      throw new ScriptRunError(`${helper}: pass baseline/asBuilt, compareEdits, or from/to saved versions — not a mix.`);
    }
    if (spec.baseline === null || typeof spec.baseline !== "object" || !("elements" in spec.baseline)) {
      throw new ScriptRunError(`${helper}: baseline must be a model snapshot with an elements map.`);
    }
    if (spec.asBuilt !== undefined && (spec.asBuilt === null || typeof spec.asBuilt !== "object" || !("elements" in spec.asBuilt))) {
      throw new ScriptRunError(`${helper}: asBuilt must be a model snapshot with an elements map.`);
    }
    const asBuiltSnap = spec.asBuilt ?? onWorking(ctx, helper, (model) => model);
    return asBuiltDifferences(spec.baseline, asBuiltSnap, filterOpts);
  }

  // Mode 2: Compare unedited input model before this script's edits against current working model.
  if (spec.compareEdits === true) {
    if (spec.from !== undefined || spec.to !== undefined) {
      throw new ScriptRunError(`${helper}: compareEdits compares before and after this script's edits; omit from and to.`);
    }
    onCompleteWorking(
      ctx,
      helper,
      () => undefined,
      `${helper}: compareEdits needs the complete model so every linked question, decision, and determination is visible. Set reads: { all: true }.`,
    );
    return onBaselineAndWorking(ctx, helper, (baselineSnap, workingSnap) => asBuiltDifferences(baselineSnap, workingSnap, filterOpts));
  }

  // Mode 3: Host-resolved saved versions / frozen gate revisions via `reads.asBuiltDifferences`.
  const slice = sliceOf(ctx);
  const declared = slice?.reads.asBuiltDifferences;
  if (!declared) {
    throw new ScriptRunError(
      `${helper}: declare reads: { asBuiltDifferences: { from: "<design version>", to: "<as-built version>" } } on the script, or pass { compareEdits: true } / { baseline } to compare in-script.`,
    );
  }
  if (spec.from !== undefined && spec.from !== declared.from) {
    throw new ScriptRunError(`${helper}: reads.asBuiltDifferences read from "${declared.from}", not "${spec.from}".`);
  }
  if (spec.to !== undefined && spec.to !== declared.to) {
    throw new ScriptRunError(`${helper}: reads.asBuiltDifferences read to "${declared.to ?? "Current model"}", not "${spec.to}".`);
  }
  const host = slice.asBuiltDifferences;
  if (!host) {
    throw new ScriptRunError(`${helper}: this host did not attach an as-built comparison for reads.asBuiltDifferences.`);
  }
  if ("refused" in host) {
    throw new ScriptRunError(`${helper}: ${host.refused}`);
  }
  if (slice.areaOnly) {
    throw new ScriptRunError(`${helper}: this run loaded only part of the model (a level or zone). Compare saved versions without a level or zone filter.`);
  }

  // Apply any additional script-side filtering cleanly (host already scoped if declared).
  let differences = host.report.differences;
  if (elementIds) {
    const idSet = new Set(elementIds);
    differences = differences.filter((d) => idSet.has(d.elementId));
  }
  if (kinds) {
    const kindSet = new Set(kinds);
    differences = differences.filter((d) => kindSet.has(d.kind));
  }
  if (levelIds) {
    const lvlSet = new Set(levelIds);
    differences = differences.filter((d) => d.levelId !== null && lvlSet.has(d.levelId));
  }

  if (differences === host.report.differences) {
    return { from: host.from, to: host.to, ...host.report };
  }

  let moved = 0;
  let resized = 0;
  let retyped = 0;
  let added = 0;
  let removed = 0;
  let withReason = 0;
  let withoutReason = 0;
  for (const d of differences) {
    for (const c of d.categories) {
      if (c === "moved") moved++;
      else if (c === "resized") resized++;
      else if (c === "retyped") retyped++;
      else if (c === "added") added++;
      else if (c === "removed") removed++;
    }
    if (d.hasRecordedReason) withReason++;
    else withoutReason++;
  }
  return {
    from: host.from,
    to: host.to,
    differences,
    counts: { total: differences.length, moved, resized, retyped, added, removed, withReason, withoutReason },
    checkedCount: host.report.checkedCount,
  };
}

export interface FeedbackLogScheduleBlock {
  readonly template: string;
  readonly options: Readonly<Record<string, string>>;
}

export interface FeedbackLogScheduleSpec {
  /** Filter by status (case-insensitive, e.g. `["open"]`, `["open", "answered"]`, `["accepted_known", "waived"]`, `["active"]`, `["superseded"]`). Absent: all statuses. */
  readonly statuses?: readonly string[];
  /** Filter by record kind (`"question"`, `"finding_decision"`, `"determination"`, `"divergence"`). Absent: all four kinds. */
  readonly kinds?: readonly FeedbackLogRecordKind[];
  /** Filter to records linked to at least one of these element IDs. Absent: whole model. */
  readonly elementIds?: readonly string[];
  /** Optional heading printed above the live schedule block. */
  readonly title?: string;
  /** Optional sheet id or sheet number to place the live feedback log schedule block onto immediately. */
  readonly sheet?: string;
  /** Insertion position on the sheet when `sheet` is given (default `{ x: 20 mm, y: 25 mm }`). */
  readonly at?: { readonly x: Measure; readonly y: Measure };
  /** Body text height on paper when placing on a sheet (default `1.9 mm`). */
  readonly textSize?: Measure;
  /** Optional maximum width on paper when placing on a sheet. */
  readonly maxWidth?: Measure;
  /** Optional deterministic drawing item id when placing on a sheet. */
  readonly id?: string;
}

export interface FeedbackLogScheduleResult extends FeedbackLogReport {
  /** Live calculation block definition (`kernel.feedback_log`) for `documents.placeCalcBlock`. */
  readonly block: FeedbackLogScheduleBlock;
  /** Placed drawing item id when `sheet` was supplied. */
  readonly itemId?: string;
}

const FEEDBACK_LOG_OPTIONS = knownOptionKeys<FeedbackLogScheduleSpec>({
  statuses: true,
  kinds: true,
  elementIds: true,
  title: true,
  sheet: true,
  at: true,
  textSize: true,
  maxWidth: true,
  id: true,
});

const VALID_FEEDBACK_KINDS = new Set<string>(FEEDBACK_LOG_RECORD_KINDS);

/**
 * `documents.feedbackLogSchedule`: query all feedback records (questions,
 * field-verify records, finding/clash decisions, Storybook determinations, and
 * divergences) filtered by `statuses`, `kinds`, and/or `elementIds`, and build
 * (or place onto `sheet`) a live `kernel.feedback_log` schedule block that
 * updates automatically whenever any underlying record changes.
 */
export function feedbackLogScheduleRead(ctx: ScriptContext, spec: FeedbackLogScheduleSpec = {}): FeedbackLogScheduleResult {
  const helper = "documents.feedbackLogSchedule";
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError(`${helper} takes an options object.`);
  }
  assertKnownOptions(spec, FEEDBACK_LOG_OPTIONS, helper);

  const statuses = nonEmptyStringArray(spec.statuses, "statuses", helper);
  const rawKinds = nonEmptyStringArray(spec.kinds, "kinds", helper);
  if (rawKinds) {
    for (const k of rawKinds) {
      if (!VALID_FEEDBACK_KINDS.has(k)) {
        throw new ScriptRunError(`${helper}: unknown kind "${k}"; use ${FEEDBACK_LOG_RECORD_KINDS.join(", ")}.`);
      }
    }
  }
  const kinds = rawKinds as readonly FeedbackLogRecordKind[] | undefined;
  const elementIds = nonEmptyStringArray(spec.elementIds, "elementIds", helper);

  if (spec.title !== undefined && (typeof spec.title !== "string" || spec.title.trim() === "")) {
    throw new ScriptRunError(`${helper}: title must be non-empty text.`);
  }
  if (spec.sheet !== undefined && (typeof spec.sheet !== "string" || spec.sheet.trim() === "")) {
    throw new ScriptRunError(`${helper}: sheet must be a non-empty sheet id or number.`);
  }
  if (spec.id !== undefined && (typeof spec.id !== "string" || spec.id.trim() === "")) {
    throw new ScriptRunError(`${helper}: id must be non-empty text.`);
  }

  let options: Readonly<Record<string, string>>;
  try {
    options = feedbackLogSheetOptions({
      ...(spec.title !== undefined ? { title: spec.title } : {}),
      ...(statuses ? { statuses } : {}),
      ...(kinds ? { kinds } : {}),
      ...(elementIds ? { elementIds } : {}),
    });
  } catch (err) {
    throw new ScriptRunError(`${helper}: ${err instanceof Error ? err.message : String(err)}.`);
  }
  const checked = feedbackLogInputFromOptions(options);
  if ("refused" in checked) throw new ScriptRunError(`${helper}: ${checked.refused}`);

  const report = onCompleteWorking(
    ctx,
    helper,
    (model) => feedbackLogEntries(model, {
      ...(statuses ? { statuses } : {}),
      ...(kinds ? { kinds } : {}),
      ...(elementIds ? { elementIds } : {}),
    }),
    `${helper} reads every question, finding decision, determination, and divergence in the model: set reads: { all: true } and run the script again.`,
  );

  const block: FeedbackLogScheduleBlock = { template: FEEDBACK_LOG_SHEET_ID, options };
  const sheetRef = spec.sheet;
  if (sheetRef === undefined) {
    return { ...report, block };
  }

  const sheetId = onWorking(ctx, helper, (model) => resolveSheetElement(ctx, model, sheetRef).id);
  const itemId = spec.id ?? ctx.id("feedback-log");
  const atX = spec.at ? measureIn(spec.at.x, "mm") : 20;
  const atY = spec.at ? measureIn(spec.at.y, "mm") : 25;
  const textSize = spec.textSize !== undefined ? measureIn(spec.textSize, "mm") : 1.9;
  const maxWidthMm = spec.maxWidth !== undefined ? measureIn(spec.maxWidth, "mm") : undefined;
  const blockTitle = spec.title?.trim() ?? (statuses ? `FEEDBACK LOG (${statuses.join(", ").toUpperCase()})` : "FEEDBACK LOG");

  ctx.edit({
    type: "add_field_block",
    itemId,
    sheetId,
    at: { x: atX, y: atY },
    textSize,
    block: {
      template: blockTitle,
      title: blockTitle,
      calc: {
        template: FEEDBACK_LOG_SHEET_ID,
        ...(Object.keys(options).length > 0 ? { options } : {}),
      },
      ...(maxWidthMm !== undefined ? { graphics: { maxWidthMm } } : {}),
    },
  });

  return { ...report, block, itemId };
}

export type {
  AsBuiltChangeCategory,
  AsBuiltDifferencesCounts,
  AsBuiltDifferencesReport,
  AsBuiltDimensionChange,
  AsBuiltElementDifference,
  AsBuiltMovement,
  AsBuiltReason,
  AsBuiltReasonKind,
  AsBuiltResize,
  AsBuiltRetype,
  FeedbackLogEntry,
  FeedbackLogRecordKind,
  FeedbackLogReport,
};
