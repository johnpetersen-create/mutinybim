// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "../types";
import { constructionStages } from "../construction/members";
import { datesOf, isPlannedDate } from "../construction/stage-dates";

/**
 * Calendar-month spreading over construction stages' planned dates.
 *
 * Pure integer arithmetic: an integer total is apportioned across spanned
 * calendar months so the monthly whole-unit parts always sum to the exact
 * total, with deterministic largest-remainder tie-breaking toward earlier
 * months. Stages with a non-zero total that lack both planned dates and a
 * caller-supplied override are reported as unscheduled rather than guessed.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** Planned inclusive start and finish dates in YYYY-MM-DD format. */
export interface StageDateWindow {
  readonly start: string;
  readonly finish: string;
}

/** One stage identifier and the exact integer total to spread across its planned dates. */
export interface StageSpreadItem {
  readonly stageId: string;
  readonly total: number;
}

/** One calendar month ("YYYY-MM") and the exact integer quantity assigned to it. */
export interface StageMonthValue {
  readonly month: string;
  readonly value: number;
}

/** Monthly distribution for one scheduled construction stage. */
export interface StageMonthSpread {
  readonly stageId: string;
  readonly stageName: string;
  readonly start: string;
  readonly finish: string;
  readonly dateSource: "model" | "override";
  readonly total: number;
  readonly months: readonly StageMonthValue[];
}

export type UnscheduledStageReason = "unstaged" | "missing_stage_record" | "missing_planned_dates";

/** A stage item with a non-zero total that has no valid planned dates or override. */
export interface UnscheduledStageSpread {
  readonly stageId: string;
  readonly stageName: string;
  readonly total: number;
  readonly reason: UnscheduledStageReason;
}

/** Result of spreading integer totals across construction stage planned dates. */
export interface StageSpreadResult {
  /** Contiguous calendar months ("YYYY-MM") from the earliest start month through the latest finish month. */
  readonly months: readonly string[];
  readonly byStage: readonly StageMonthSpread[];
  readonly totalsByMonth: readonly StageMonthValue[];
  /** Stage items with a non-zero total that had neither planned dates nor a caller override. */
  readonly unscheduled: readonly UnscheduledStageSpread[];
}

const MONTH_RE = /^(\d{4})-(\d{2})$/;

/** True for a valid calendar month written YYYY-MM (month 01..12). */
export function isCalendarMonth(value: string): boolean {
  const m = MONTH_RE.exec(value);
  if (!m) return false;
  const month = Number(m[2]);
  return month >= 1 && month <= 12;
}

/** Extracts YYYY-MM from a valid YYYY-MM-DD date. */
export function calendarMonthOf(date: string): string {
  if (!isPlannedDate(date)) {
    throw new Error(`"${date}" is not a valid calendar date. Write it as YYYY-MM-DD, for example 2027-03-15.`);
  }
  return date.slice(0, 7);
}

/** Monotonic integer index for a YYYY-MM calendar month (`year * 12 + (month - 1)`). */
export function calendarMonthIndex(month: string): number {
  const m = MONTH_RE.exec(month);
  if (!m) throw new Error(`"${month}" is not a valid calendar month. Write it as YYYY-MM, for example 2027-03.`);
  const year = Number(m[1]);
  const mon = Number(m[2]);
  if (mon < 1 || mon > 12) throw new Error(`"${month}" is not a valid calendar month. Write it as YYYY-MM, for example 2027-03.`);
  return year * 12 + (mon - 1);
}

/** Converts a monotonic calendar month index back to YYYY-MM. */
export function calendarMonthFromIndex(index: number): string {
  if (!Number.isSafeInteger(index) || index < 0) {
    throw new Error(`Calendar month index must be a non-negative integer; got ${String(index)}.`);
  }
  const year = Math.floor(index / 12);
  const mon = (index % 12) + 1;
  return `${String(year).padStart(4, "0")}-${String(mon).padStart(2, "0")}`;
}

/** Shifts a YYYY-MM calendar month by an integer number of months. */
export function addCalendarMonths(month: string, delta: number): string {
  if (!Number.isSafeInteger(delta)) {
    throw new Error(`Month offset must be an integer; got ${String(delta)}.`);
  }
  return calendarMonthFromIndex(calendarMonthIndex(month) + delta);
}

function toMonthEndpoint(value: string, label: string): string {
  if (isCalendarMonth(value)) return value;
  if (isPlannedDate(value)) return value.slice(0, 7);
  throw new Error(`${label} must be YYYY-MM-DD or YYYY-MM; got ${JSON.stringify(value)}.`);
}

/**
 * Every contiguous calendar month ("YYYY-MM") spanned from `start` through
 * `finish` inclusive. Both endpoints accept YYYY-MM-DD or YYYY-MM.
 */
export function calendarMonthsBetween(start: string, finish: string): readonly string[] {
  const startMonth = toMonthEndpoint(start, "start");
  const finishMonth = toMonthEndpoint(finish, "finish");
  const s = calendarMonthIndex(startMonth);
  const f = calendarMonthIndex(finishMonth);
  if (s > f) {
    throw new Error(`Start (${start}) cannot be after finish (${finish}).`);
  }
  if (isPlannedDate(start) && isPlannedDate(finish) && start > finish) {
    throw new Error(`Start date (${start}) cannot be after finish date (${finish}).`);
  }
  const out: string[] = [];
  for (let i = s; i <= f; i++) out.push(calendarMonthFromIndex(i));
  return out;
}

/**
 * Splits an exact integer `total` across `weights` using largest-remainder
 * apportionment (deterministic tie-break to earlier slots). The returned
 * whole integers always sum to `total`.
 */
export function apportionInteger(total: number, weights: readonly number[]): readonly number[] {
  if (!Number.isSafeInteger(total)) {
    throw new Error(`Total to apportion must be a safe integer; got ${String(total)}.`);
  }
  if (weights.length === 0) {
    throw new Error("At least one weight slot is required to apportion an integer total.");
  }
  for (let i = 0; i < weights.length; i++) {
    const w = weights[i];
    if (typeof w !== "number" || !Number.isFinite(w) || w < 0) {
      throw new Error(`Weight at index ${i} must be a non-negative finite number; got ${String(w)}.`);
    }
  }
  const weightSum = weights.reduce((a, b) => a + b, 0);
  const effective = weightSum > 0 ? weights : weights.map(() => 1);
  const effectiveSum = weightSum > 0 ? weightSum : weights.length;
  const sign = total < 0 ? -1 : 1;
  const abs = Math.abs(total);
  const raw = effective.map((w) => (abs * w) / effectiveSum);
  const floors = raw.map(Math.floor);
  let remainder = abs - floors.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (remainder <= 0) break;
    floors[i] = (floors[i] ?? 0) + 1;
    remainder--;
  }
  return floors.map((v) => (v === 0 ? 0 : sign * v));
}

/**
 * Splits an exact integer `total` evenly across `count` slots. Any remainder is
 * placed one unit at a time into the earliest slots so the parts always sum to
 * `total`.
 */
export function spreadIntegerEvenly(total: number, count: number): readonly number[] {
  if (!Number.isSafeInteger(total)) {
    throw new Error(`Total to spread must be a safe integer; got ${String(total)}.`);
  }
  if (!Number.isSafeInteger(count) || count <= 0) {
    throw new Error(`Slot count must be a positive integer; got ${String(count)}.`);
  }
  const sign = total < 0 ? -1 : 1;
  const abs = Math.abs(total);
  const base = Math.floor(abs / count);
  const remainder = abs - base * count;
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const mag = base + (i < remainder ? 1 : 0);
    out.push(mag === 0 ? 0 : sign * mag);
  }
  return out;
}

function checkDateWindow(stageId: string, window: StageDateWindow): StageDateWindow {
  if (!window || typeof window !== "object") {
    throw new Error(`Date override for stage "${stageId}" must be { start, finish } in YYYY-MM-DD format.`);
  }
  if (typeof window.start !== "string" || !isPlannedDate(window.start)) {
    throw new Error(`Date override for stage "${stageId}" has invalid start date ${JSON.stringify(window.start)}; expected YYYY-MM-DD.`);
  }
  if (typeof window.finish !== "string" || !isPlannedDate(window.finish)) {
    throw new Error(`Date override for stage "${stageId}" has invalid finish date ${JSON.stringify(window.finish)}; expected YYYY-MM-DD.`);
  }
  if (window.start > window.finish) {
    throw new Error(`Date override for stage "${stageId}" has start (${window.start}) after finish (${window.finish}).`);
  }
  return { start: window.start, finish: window.finish };
}

/**
 * Spreads exact integer totals across the calendar months covered by each
 * construction stage's planned start/finish dates (or caller-supplied date
 * overrides). Uses the revision-carried stage index without scanning the full
 * model. Stages with a non-zero total and no valid dates are returned in
 * `unscheduled` rather than guessed.
 */
export function spreadOverStageDates(
  elements: Elements,
  items: readonly StageSpreadItem[],
  overrides?: Readonly<Record<string, StageDateWindow>>,
): StageSpreadResult {
  const validOverrides = new Map<string, StageDateWindow>();
  if (overrides) {
    for (const [stageId, win] of Object.entries(overrides)) {
      validOverrides.set(stageId, checkDateWindow(stageId, win));
    }
  }

  const stageById = new Map(constructionStages(elements).map((s) => [String(s.id), s]));
  const seen = new Set<string>();
  const byStage: StageMonthSpread[] = [];
  const unscheduled: UnscheduledStageSpread[] = [];
  const monthSums = new Map<string, number>();
  let minMonthIdx: number | null = null;
  let maxMonthIdx: number | null = null;

  for (const item of items) {
    if (!Number.isSafeInteger(item.total)) {
      throw new Error(`Total for stage "${item.stageId}" must be a safe integer; got ${String(item.total)}.`);
    }
    if (seen.has(item.stageId)) {
      throw new Error(`Duplicate stage "${item.stageId}" in spread input.`);
    }
    seen.add(item.stageId);

    const record = stageById.get(item.stageId);
    const stageName = record ? record.stage.name : item.stageId === "unstaged" ? "Unstaged" : item.stageId;
    const override = validOverrides.get(item.stageId);
    const modelDates = record ? datesOf(record) : null;
    const resolved = override ?? modelDates;

    if (!resolved) {
      if (item.total !== 0) {
        const reason: UnscheduledStageReason =
          item.stageId === "unstaged"
            ? "unstaged"
            : record
              ? "missing_planned_dates"
              : "missing_stage_record";
        unscheduled.push({ stageId: item.stageId, stageName, total: item.total, reason });
      }
      continue;
    }

    const spanned = calendarMonthsBetween(resolved.start, resolved.finish);
    const parts = spreadIntegerEvenly(item.total, spanned.length);
    const stageMonths: StageMonthValue[] = spanned.map((month, i) => ({ month, value: parts[i] ?? 0 }));
    byStage.push({
      stageId: item.stageId,
      stageName,
      start: resolved.start,
      finish: resolved.finish,
      dateSource: override ? "override" : "model",
      total: item.total,
      months: stageMonths,
    });

    const firstMonth = spanned[0];
    const lastMonth = spanned[spanned.length - 1];
    if (firstMonth !== undefined && lastMonth !== undefined) {
      const firstIdx = calendarMonthIndex(firstMonth);
      const lastIdx = calendarMonthIndex(lastMonth);
      if (minMonthIdx === null || firstIdx < minMonthIdx) minMonthIdx = firstIdx;
      if (maxMonthIdx === null || lastIdx > maxMonthIdx) maxMonthIdx = lastIdx;
    }
    for (const entry of stageMonths) {
      monthSums.set(entry.month, (monthSums.get(entry.month) ?? 0) + entry.value);
    }
  }

  const months: string[] = [];
  if (minMonthIdx !== null && maxMonthIdx !== null) {
    for (let i = minMonthIdx; i <= maxMonthIdx; i++) months.push(calendarMonthFromIndex(i));
  }
  const totalsByMonth: StageMonthValue[] = months.map((month) => ({ month, value: monthSums.get(month) ?? 0 }));
  return { months, byStage, totalsByMonth, unscheduled };
}
