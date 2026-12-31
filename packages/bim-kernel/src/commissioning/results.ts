// SPDX-License-Identifier: Apache-2.0
import { convert, isUnitCode, UnitError } from "@permitzip/bim-units";
import { z } from "zod";
import { isPlannedDate } from "../construction/stage-dates";
import type {
  BimElement,
  CommissioningResultStatus,
  CommissioningResultsRecord,
  CommissioningStepResultRecord,
  CommissioningTolerance,
} from "../types";
import type { CommissioningTargetStatus, CommissioningTargetValue } from "./checklist";

/**
 * Commissioning test results stored on placed parts (#2287): field measurements,
 * tolerance checks against live design targets, and per-part completion rollups.
 *
 * Results are field observations, never design values: they never alter geometry,
 * parameters, or calculated loads. Design targets are always read live from the
 * model at evaluation time, so changing a part's design value immediately updates
 * deviation and tolerance status without rewriting stored field records.
 */

/** Peers read and store `commissioningResults` on placed parts. */
export const COMMISSIONING_RESULTS_FEATURE = "commissioning:results";

export const COMMISSIONING_RESULT_STATUSES = ["pass", "fail", "not_tested"] as const;
export const COMMISSIONING_RECORDED_BY_MAX = 80;
export const COMMISSIONING_NOTE_MAX = 400;
export const COMMISSIONING_RESULTS_TEMPLATES_MAX = 40;
export const COMMISSIONING_RESULTS_STEPS_MAX = 80;

export const COMMISSIONING_TEMPLATE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
export const COMMISSIONING_STEP_KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;

/** What a commissioning result write carries. */
export interface CommissioningResultWrite {
  readonly templateId: string;
  readonly stepKey: string;
  readonly status: CommissioningResultStatus;
  readonly measured?: number;
  readonly unit?: string;
  readonly tolerance?: CommissioningTolerance;
  readonly recordedBy?: string;
  readonly recordedOn?: string;
  readonly note?: string;
}

/** A recorded result evaluated against the row's live design target and tolerance. */
export interface CommissioningRowResult {
  readonly status: CommissioningResultStatus;
  readonly measured: number | null;
  readonly unit: string | null;
  readonly tolerance: CommissioningTolerance | null;
  readonly recordedBy: string | null;
  readonly recordedOn: string | null;
  readonly note: string | null;
  /** Measured minus target, in the target's unit (null when not comparable). */
  readonly deviation: number | null;
  /** Unit of `deviation` (target's unit, or null when unitless or not comparable). */
  readonly deviationUnit: string | null;
  /** Signed percent deviation `((measured - target) / |target|) * 100` when target is nonzero and comparable. */
  readonly deviationPercent: number | null;
  /** True when within tolerance, false when outside tolerance, null when not comparable or no tolerance is given. */
  readonly withinTolerance: boolean | null;
  /** True when recorded status is `"pass"` while `withinTolerance === false`. Never hidden. */
  readonly passConflictsWithTolerance: boolean;
  /** Plain-language explanation when comparison is withheld or when `"pass"` conflicts with tolerance. */
  readonly comparisonNote?: string;
}

/** Aggregated commissioning completion status for one placed part (used by the asset register). */
export type AssetCommissioningStatus = "passed" | "failed" | "in_progress" | "not_tested";

export interface AssetCommissioningSummary {
  readonly status: AssetCommissioningStatus;
  readonly passed: number;
  readonly failed: number;
  readonly notTested: number;
  readonly total: number;
  /** Latest recorded date (`YYYY-MM-DD`) across recorded steps on this part, or null. */
  readonly lastRecordedOn: string | null;
}

/** Stored records read back from an element: valid map plus any per-entry problems. */
export interface CommissioningResultsRead {
  readonly results: CommissioningResultsRecord | null;
  readonly problems: readonly string[];
}

const noControl = (s: string) => s.trim() !== "" && !/\p{Cc}/u.test(s);

/** Strict or loose tolerance schema (`{ percent }` or `{ absolute, unit? }`). */
export function buildToleranceSchema(stored: boolean): z.ZodType<CommissioningTolerance> {
  const unitField = z.string().refine(isUnitCode, {
    error: (issue) => `tolerance.unit "${String(issue.input)}" isn't a unit code (for example mm, ft or kg)`,
  });
  const pct = stored
    ? z.looseObject({ percent: z.number().finite().min(0).max(100) })
    : z.strictObject({ percent: z.number().finite().min(0, "tolerance.percent must be 0 to 100").max(100, "tolerance.percent must be 0 to 100") }, {
        error: (issue) => issue.code === "unrecognized_keys" ? `${issue.keys.join(", ")} isn't a tolerance key; use { percent } or { absolute, unit? }` : undefined,
      });
  const abs = stored
    ? z.looseObject({ absolute: z.number().finite().min(0), unit: unitField.optional() })
    : z.strictObject({
        absolute: z.number().finite().min(0, "tolerance.absolute must be 0 or more"),
        unit: unitField.optional(),
      }, {
        error: (issue) => issue.code === "unrecognized_keys" ? `${issue.keys.join(", ")} isn't a tolerance key; use { percent } or { absolute, unit? }` : undefined,
      });
  return z.union([pct, abs], { error: "tolerance must be { percent } (0 to 100) or { absolute, unit? } (>= 0)" });
}

export const commissioningToleranceSchema = buildToleranceSchema(false);
const storedToleranceSchema = buildToleranceSchema(true);

const storedStepResultSchema = z.looseObject({
  status: z.enum(COMMISSIONING_RESULT_STATUSES),
  measured: z.number().finite().optional(),
  unit: z.string().refine(isUnitCode).optional(),
  tolerance: storedToleranceSchema.optional(),
  recordedBy: z.string().max(COMMISSIONING_RECORDED_BY_MAX).refine(noControl).optional(),
  recordedOn: z.string().refine(isPlannedDate).optional(),
  note: z.string().max(COMMISSIONING_NOTE_MAX).refine(noControl).optional(),
});

const requestWriteSchema: z.ZodType<CommissioningResultWrite> = z.strictObject({
  templateId: z.string().regex(COMMISSIONING_TEMPLATE_ID_RE, "templateId is letters, digits, dots, dashes or underscores (at most 80)"),
  stepKey: z.string().regex(COMMISSIONING_STEP_KEY_RE, "stepKey is lower case, digits and underscores, starting with a letter (at most 40)"),
  status: z.enum(COMMISSIONING_RESULT_STATUSES, { error: `status must be one of ${COMMISSIONING_RESULT_STATUSES.join(", ")}` }),
  measured: z.number().finite("measured must be a finite number").optional(),
  unit: z.string().refine(isUnitCode, { error: (issue) => `unit "${String(issue.input)}" isn't a unit code (for example mm, ft or kg)` }).optional(),
  tolerance: commissioningToleranceSchema.optional(),
  recordedBy: z.string().max(COMMISSIONING_RECORDED_BY_MAX, `recordedBy must be at most ${COMMISSIONING_RECORDED_BY_MAX} characters`).refine(noControl, "recordedBy must be nonempty text without control characters").optional(),
  recordedOn: z.string().refine(isPlannedDate, "recordedOn must be a calendar date written YYYY-MM-DD").optional(),
  note: z.string().max(COMMISSIONING_NOTE_MAX, `note must be at most ${COMMISSIONING_NOTE_MAX} characters`).refine(noControl, "note must be nonempty text without control characters").optional(),
}, {
  error: (issue) => issue.code === "unrecognized_keys" ? `${issue.keys.join(", ")} isn't a commissioning result key; use templateId, stepKey, status, measured, unit, tolerance, recordedBy, recordedOn, note` : undefined,
}).superRefine((v, ctx) => {
  if (v.unit !== undefined && v.measured === undefined) {
    ctx.addIssue({ code: "custom", path: ["unit"], message: "unit goes with measured; provide measured or leave unit out" });
  }
});

/** Why a commissioning result write is refused, or null. */
export function commissioningResultWriteProblem(write: unknown): string | null {
  const parsed = requestWriteSchema.safeParse(write);
  if (parsed.success) return null;
  const issue = parsed.error.issues[0];
  if (!issue) return "give a commissioning result to record";
  return issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message;
}

/** Read and validate stored `commissioningResults` on an element. Corrupt entries are reported in `problems`, never dropped silently. */
export function readCommissioningResults(el: BimElement): CommissioningResultsRead {
  if (!("commissioningResults" in el) || el.commissioningResults === undefined) return { results: null, problems: [] };
  const raw = el.commissioningResults;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { results: null, problems: ["commissioning results are not a valid record"] };
  }
  const problems: string[] = [];
  const out: Record<string, Record<string, CommissioningStepResultRecord>> = {};
  for (const [templateId, stepsRaw] of Object.entries(raw)) {
    if (!COMMISSIONING_TEMPLATE_ID_RE.test(templateId)) {
      problems.push(`stored commissioning template id "${templateId}" is not valid`);
      continue;
    }
    if (stepsRaw === null || typeof stepsRaw !== "object" || Array.isArray(stepsRaw)) {
      problems.push(`commissioning results for template "${templateId}" are not a record`);
      continue;
    }
    const keptSteps: Record<string, CommissioningStepResultRecord> = {};
    for (const [stepKey, entryRaw] of Object.entries(stepsRaw as Record<string, unknown>)) {
      if (!COMMISSIONING_STEP_KEY_RE.test(stepKey)) {
        problems.push(`stored commissioning step key "${templateId}:${stepKey}" is not valid`);
        continue;
      }
      const parsed = storedStepResultSchema.safeParse(entryRaw);
      if (!parsed.success) {
        problems.push(`commissioning result for ${templateId}:${stepKey} is not readable`);
        continue;
      }
      if (parsed.data.unit !== undefined && parsed.data.measured === undefined) {
        problems.push(`commissioning result for ${templateId}:${stepKey} has a unit without a measured value`);
        continue;
      }
      keptSteps[stepKey] = parsed.data;
    }
    if (Object.keys(keptSteps).length > 0) out[templateId] = keptSteps;
  }
  return { results: Object.keys(out).length > 0 ? out : null, problems };
}

/** Return the element with only `commissioningResults` updated (null or empty removes the field). */
export function withCommissioningResults<T extends BimElement>(el: T, record: CommissioningResultsRecord | null): T {
  if (record !== null && Object.keys(record).length > 0) return { ...el, commissioningResults: record };
  if (!("commissioningResults" in el)) return el;
  const next = { ...el } as T & { commissioningResults?: CommissioningResultsRecord };
  delete next.commissioningResults;
  return next;
}

function sameTolerance(a: CommissioningTolerance | undefined, b: CommissioningTolerance | undefined): boolean {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  if ("percent" in a && "percent" in b) return a.percent === b.percent;
  if ("absolute" in a && "absolute" in b) return a.absolute === b.absolute && (a.unit ?? undefined) === (b.unit ?? undefined);
  return false;
}

function sameStepResult(a: CommissioningStepResultRecord | undefined, b: CommissioningStepResultRecord | undefined): boolean {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  return (
    a.status === b.status
    && a.measured === b.measured
    && a.unit === b.unit
    && sameTolerance(a.tolerance, b.tolerance)
    && a.recordedBy === b.recordedBy
    && a.recordedOn === b.recordedOn
    && a.note === b.note
  );
}

/** Normalize a validated write into a stored record, or null if clearing an empty `not_tested` entry. */
function normalizeEntry(write: CommissioningResultWrite): CommissioningStepResultRecord | null {
  const recordedBy = write.recordedBy?.trim();
  const recordedOn = write.recordedOn?.trim();
  const note = write.note?.trim();
  const hasDetail =
    write.measured !== undefined
    || write.unit !== undefined
    || write.tolerance !== undefined
    || (recordedBy !== undefined && recordedBy !== "")
    || (recordedOn !== undefined && recordedOn !== "")
    || (note !== undefined && note !== "");
  if (write.status === "not_tested" && !hasDetail) return null;
  return {
    status: write.status,
    ...(write.measured !== undefined ? { measured: write.measured } : {}),
    ...(write.unit !== undefined ? { unit: write.unit } : {}),
    ...(write.tolerance !== undefined ? { tolerance: write.tolerance } : {}),
    ...(recordedBy ? { recordedBy } : {}),
    ...(recordedOn ? { recordedOn } : {}),
    ...(note ? { note } : {}),
  };
}

/** Compute the updated `commissioningResults` map after a write, or return `{ refused }`. */
export function nextCommissioningResults(
  prior: CommissioningResultsRecord | null,
  write: CommissioningResultWrite,
): { readonly record: CommissioningResultsRecord | null; readonly changed: boolean } | { readonly refused: string } {
  const problem = commissioningResultWriteProblem(write);
  if (problem) return { refused: problem };
  const currentTemplate = prior?.[write.templateId];
  const currentEntry = currentTemplate?.[write.stepKey];
  const nextEntry = normalizeEntry(write);
  if (sameStepResult(currentEntry, nextEntry ?? undefined)) {
    return { record: prior, changed: false };
  }
  const nextMap: Record<string, Readonly<Record<string, CommissioningStepResultRecord>>> = { ...(prior ?? {}) };
  if (nextEntry === null) {
    if (currentTemplate) {
      const nextSteps = { ...currentTemplate };
      delete nextSteps[write.stepKey];
      if (Object.keys(nextSteps).length === 0) delete nextMap[write.templateId];
      else nextMap[write.templateId] = nextSteps;
    }
  } else {
    const nextSteps: Record<string, CommissioningStepResultRecord> = { ...(currentTemplate ?? {}), [write.stepKey]: nextEntry };
    if (Object.keys(nextSteps).length > COMMISSIONING_RESULTS_STEPS_MAX) {
      return { refused: `at most ${COMMISSIONING_RESULTS_STEPS_MAX} recorded steps per template on one part` };
    }
    nextMap[write.templateId] = nextSteps;
    if (Object.keys(nextMap).length > COMMISSIONING_RESULTS_TEMPLATES_MAX) {
      return { refused: `at most ${COMMISSIONING_RESULTS_TEMPLATES_MAX} commissioning templates recorded on one part` };
    }
  }
  return { record: Object.keys(nextMap).length > 0 ? nextMap : null, changed: true };
}

const ROUND = (n: number) => Math.round(n * 1e6) / 1e6;
const ROUND_PCT = (n: number) => Math.round(n * 100) / 100;

function formatSigned(n: number, unit: string | null): string {
  const sign = n > 0 ? "+" : "";
  return unit ? `${sign}${n} ${unit}` : `${sign}${n}`;
}

function formatTolerance(tol: CommissioningTolerance, targetUnit: string | null): string {
  if ("percent" in tol) return `+/-${tol.percent}%`;
  const u = tol.unit ?? targetUnit;
  return u ? `+/-${tol.absolute} ${u}` : `+/-${tol.absolute}`;
}

/**
 * Evaluate a stored step result against the live design target and effective tolerance.
 * Never hides an out-of-tolerance value or a recorded `"pass"` that conflicts with tolerance.
 */
export function evaluateCommissioningResult(
  targetStatus: CommissioningTargetStatus,
  target: CommissioningTargetValue | null,
  stepTolerance: CommissioningTolerance | undefined,
  record: CommissioningStepResultRecord | null | undefined,
): CommissioningRowResult | null {
  if (!record) return null;
  const tolerance = record.tolerance ?? stepTolerance ?? null;
  const base = {
    status: record.status,
    measured: record.measured ?? null,
    unit: record.unit ?? null,
    tolerance,
    recordedBy: record.recordedBy ?? null,
    recordedOn: record.recordedOn ?? null,
    note: record.note ?? null,
  };
  if (record.measured === undefined) {
    return {
      ...base,
      deviation: null,
      deviationUnit: null,
      deviationPercent: null,
      withinTolerance: null,
      passConflictsWithTolerance: false,
    };
  }

  // Cannot compare numerically unless target is a confirmed numeric value.
  if (targetStatus === "none") {
    return { ...base, deviation: null, deviationUnit: null, deviationPercent: null, withinTolerance: null, passConflictsWithTolerance: false, comparisonNote: "step has no design target to compare against" };
  }
  if (targetStatus === "missing" || target === null) {
    return { ...base, deviation: null, deviationUnit: null, deviationPercent: null, withinTolerance: null, passConflictsWithTolerance: false, comparisonNote: "design target is missing in the model" };
  }
  if (targetStatus === "no-unit") {
    return { ...base, deviation: null, deviationUnit: null, deviationPercent: null, withinTolerance: null, passConflictsWithTolerance: false, comparisonNote: "design target states no unit, so measured value can't be compared" };
  }
  if (targetStatus === "withheld") {
    return { ...base, deviation: null, deviationUnit: null, deviationPercent: null, withinTolerance: null, passConflictsWithTolerance: false, comparisonNote: "design target was withheld, so measured value can't be compared" };
  }
  if (typeof target.value !== "number") {
    return { ...base, deviation: null, deviationUnit: null, deviationPercent: null, withinTolerance: null, passConflictsWithTolerance: false, comparisonNote: "design target is not a number" };
  }

  const targetVal = target.value;
  const targetUnit = target.unit;
  const measuredUnit = record.unit ?? null;

  let measuredInTarget: number;
  if (targetUnit !== null && measuredUnit === null) {
    return { ...base, deviation: null, deviationUnit: null, deviationPercent: null, withinTolerance: null, passConflictsWithTolerance: false, comparisonNote: `measured value states no unit, so it can't be compared with target in ${targetUnit}` };
  }
  if (targetUnit === null && measuredUnit !== null) {
    return { ...base, deviation: null, deviationUnit: null, deviationPercent: null, withinTolerance: null, passConflictsWithTolerance: false, comparisonNote: `measured value is in ${measuredUnit}, but design target has no unit` };
  }
  if (targetUnit !== null && measuredUnit !== null && measuredUnit !== targetUnit) {
    if (!isUnitCode(measuredUnit) || !isUnitCode(targetUnit)) {
      return { ...base, deviation: null, deviationUnit: null, deviationPercent: null, withinTolerance: null, passConflictsWithTolerance: false, comparisonNote: `measured unit ${measuredUnit} can't be converted to target unit ${targetUnit}` };
    }
    try {
      const converted = convert(record.measured, measuredUnit, targetUnit);
      if (!Number.isFinite(converted)) {
        return { ...base, deviation: null, deviationUnit: null, deviationPercent: null, withinTolerance: null, passConflictsWithTolerance: false, comparisonNote: `measured value in ${measuredUnit} can't be converted to ${targetUnit}` };
      }
      measuredInTarget = converted;
    } catch (err) {
      if (!(err instanceof UnitError)) throw err;
      return { ...base, deviation: null, deviationUnit: null, deviationPercent: null, withinTolerance: null, passConflictsWithTolerance: false, comparisonNote: `measured unit ${measuredUnit} can't be converted to target unit ${targetUnit}` };
    }
  } else {
    measuredInTarget = record.measured;
  }

  const rawDiff = measuredInTarget - targetVal;
  const deviation = ROUND(rawDiff);
  const deviationUnit = targetUnit;
  const deviationPercent = targetVal !== 0 ? ROUND_PCT((rawDiff / Math.abs(targetVal)) * 100) : (deviation === 0 ? 0 : null);

  let withinTolerance: boolean | null = null;
  let comparisonNote: string | undefined;

  if (tolerance !== null) {
    if ("percent" in tolerance) {
      const allowed = Math.abs(targetVal) * (tolerance.percent / 100);
      withinTolerance = Math.abs(rawDiff) <= allowed + 1e-9;
    } else {
      const tolUnit = tolerance.unit ?? null;
      if (tolUnit !== null && targetUnit === null) {
        comparisonNote = `tolerance is in ${tolUnit}, but design target has no unit`;
      } else if (tolUnit !== null && targetUnit !== null && tolUnit !== targetUnit) {
        if (!isUnitCode(tolUnit) || !isUnitCode(targetUnit)) {
          comparisonNote = `tolerance unit ${tolUnit} can't be converted to target unit ${targetUnit}`;
        } else {
          try {
            const allowed = convert(tolerance.absolute, tolUnit, targetUnit);
            if (Number.isFinite(allowed)) withinTolerance = Math.abs(rawDiff) <= Math.abs(allowed) + 1e-9;
            else comparisonNote = `tolerance in ${tolUnit} can't be converted to ${targetUnit}`;
          } catch (err) {
            if (!(err instanceof UnitError)) throw err;
            comparisonNote = `tolerance unit ${tolUnit} can't be converted to target unit ${targetUnit}`;
          }
        }
      } else {
        withinTolerance = Math.abs(rawDiff) <= tolerance.absolute + 1e-9;
      }
    }
  }

  const passConflictsWithTolerance = record.status === "pass" && withinTolerance === false;
  if (passConflictsWithTolerance && tolerance !== null) {
    comparisonNote = `recorded pass conflicts with out-of-tolerance measurement (${formatSigned(deviation, deviationUnit)} exceeds ${formatTolerance(tolerance, targetUnit)})`;
  }

  return {
    ...base,
    deviation,
    deviationUnit,
    deviationPercent,
    withinTolerance,
    passConflictsWithTolerance,
    ...(comparisonNote !== undefined ? { comparisonNote } : {}),
  };
}

/** Compact printable text for a row's measured value (for live sheets). */
export function commissioningMeasuredText(result: CommissioningRowResult | null): string {
  if (!result || result.measured === null) return "-";
  return result.unit ? `${result.measured} ${result.unit}` : String(result.measured);
}

/** Compact printable text for a row's recorded result, measured value, deviation, and tolerance conflict (for live sheets). */
export function commissioningResultText(result: CommissioningRowResult | null): string {
  if (!result) return "-";
  if (result.status === "not_tested") return "NOT TESTED";
  const measured = result.measured !== null ? (result.unit ? `${result.measured} ${result.unit}` : String(result.measured)) : null;
  const label = result.passConflictsWithTolerance
    ? "PASS [CONFLICT: OUT OF TOL]"
    : result.status === "pass"
      ? (result.withinTolerance === true ? "PASS (IN TOL)" : "PASS")
      : (result.withinTolerance === false ? "FAIL (OUT OF TOL)" : "FAIL");
  const dev = result.deviationPercent !== null
    ? `${result.deviationPercent > 0 ? "+" : ""}${result.deviationPercent}%`
    : result.deviation !== null
      ? formatSigned(result.deviation, result.deviationUnit)
      : null;
  if (measured && dev) return `${label}: ${measured} (${dev})`;
  if (measured) return `${label}: ${measured}`;
  if (dev) return `${label} (${dev})`;
  return label;
}

/**
 * Summarize a part's commissioning completion status directly from its stored
 * `commissioningResults` (used by `assetValuesOf` and the live asset register schedule).
 */
export function summarizePartCommissioning(el: BimElement): AssetCommissioningSummary {
  const { results } = readCommissioningResults(el);
  if (!results) {
    return { status: "not_tested", passed: 0, failed: 0, notTested: 0, total: 0, lastRecordedOn: null };
  }
  let passed = 0;
  let failed = 0;
  let notTested = 0;
  let lastRecordedOn: string | null = null;
  for (const steps of Object.values(results)) {
    for (const entry of Object.values(steps)) {
      if (entry.status === "pass") passed++;
      else if (entry.status === "fail") failed++;
      else notTested++;
      if (entry.recordedOn && (lastRecordedOn === null || entry.recordedOn > lastRecordedOn)) {
        lastRecordedOn = entry.recordedOn;
      }
    }
  }
  const total = passed + failed + notTested;
  const status: AssetCommissioningStatus =
    total === 0 || (passed === 0 && failed === 0)
      ? "not_tested"
      : failed > 0
        ? "failed"
        : notTested > 0
          ? "in_progress"
          : "passed";
  return { status, passed, failed, notTested, total, lastRecordedOn };
}

/** Summarize commissioning status for a part over an explicit set of evaluated checklist rows. */
export function summarizePartChecklistRows(rows: readonly { readonly result: CommissioningRowResult | null }[]): AssetCommissioningSummary {
  let passed = 0;
  let failed = 0;
  let notTested = 0;
  let lastRecordedOn: string | null = null;
  for (const row of rows) {
    const r = row.result;
    if (!r || r.status === "not_tested") {
      notTested++;
    } else if (r.status === "fail" || r.passConflictsWithTolerance) {
      failed++;
    } else {
      passed++;
    }
    if (r?.recordedOn && (lastRecordedOn === null || r.recordedOn > lastRecordedOn)) {
      lastRecordedOn = r.recordedOn;
    }
  }
  const total = passed + failed + notTested;
  const status: AssetCommissioningStatus =
    total === 0 || (passed === 0 && failed === 0)
      ? "not_tested"
      : failed > 0
        ? "failed"
        : notTested > 0
          ? "in_progress"
          : "passed";
  return { status, passed, failed, notTested, total, lastRecordedOn };
}

/** Human-readable commissioning status for a schedule cell ("Passed (3/3)", "Failed (1/3)", "In progress (1/3)", "Not tested"). */
export function assetCommissioningStatusText(summary: AssetCommissioningSummary): string {
  if (summary.status === "not_tested") return "Not tested";
  const label = summary.status === "passed" ? "Passed" : summary.status === "failed" ? "Failed" : "In progress";
  return summary.total > 0 ? `${label} (${summary.passed}/${summary.total})` : label;
}
