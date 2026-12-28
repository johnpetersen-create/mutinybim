// SPDX-License-Identifier: Apache-2.0
import { addCalendarDays, isoToDayIndex } from "../construction/gantt-cpm";
import { isConstructionStage } from "../construction/members";
import { isPlannedDate } from "../construction/stage-dates";
import type { BimElement } from "../types";
import { billOfMaterials, type BillLeadTime, type BillOfMaterialsProblem } from "./bill-of-materials";
import { constructionStageIdOf } from "./group";
import { productValues } from "./product-values";

/**
 * The long-lead timeline (#2285, second step): each long-lead product type
 * against the 4D construction stage that first needs it, with the date it
 * has to be ordered by. The need-by date is that stage's planned start; the
 * order-by date is the need-by date less the lead time a person stored on
 * the type, in calendar weeks. Nothing is guessed: a type whose parts sit in
 * no stage, or only in stages with no planned start, gets no dates and says
 * why. The clock is never read: "late" is only worked out against a status
 * date the caller gives.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** The stage a part is in, with its planned start when it has a real one. */
export interface PartStageNeed {
  readonly stageId: string;
  readonly stageName: string;
  /** The stage's planned start (YYYY-MM-DD), or null when it has none. */
  readonly plannedStart: string | null;
}

/** The stage a placed or planned part is assigned to, or null when it is in none (or the stage is gone). */
export function partStageNeed(elements: Elements, el: BimElement, trackRead?: (id: string) => void): PartStageNeed | null {
  const stageId = constructionStageIdOf(el);
  if (stageId === null) return null;
  trackRead?.(stageId);
  const stage = elements[stageId];
  if (!isConstructionStage(stage)) return null;
  const start = stage.stage.plannedStart?.slice(0, 10);
  return { stageId, stageName: stage.stage.name, plannedStart: start && isPlannedDate(start) ? start : null };
}

/** The date `weeks` calendar weeks before `needBy` (YYYY-MM-DD). */
export function orderByDate(needBy: string, weeks: number): string {
  // Orders are dated to the day. A partial day requires the preceding date
  // so the entire quoted lead time fits before the planned start.
  return addCalendarDays(needBy, -Math.ceil(weeks * 7));
}

/** A part's order-by date: its stage's planned start less its type's stored lead time. Null when either is missing. */
export function partOrderBy(elements: Elements, el: BimElement, trackRead?: (id: string) => void): string | null {
  if (el.kind !== "part") return null;
  const type = elements[el.typeId];
  if (type?.kind !== "part_type") return null;
  const { weeks, source } = productValues(type.definition.typeValues);
  if (weeks === null || source === null) return null;
  const need = partStageNeed(elements, el, trackRead);
  return need?.plannedStart ? orderByDate(need.plannedStart, weeks) : null;
}

/** Why a long-lead type has no dates. */
export type LongLeadUndated = "no_stage" | "stage_undated";

/** One long-lead type on the timeline. */
export interface LongLeadTimelineRow {
  readonly typeId: string;
  readonly label: string;
  /** `manufacturer model`, or "Generic, not selected". */
  readonly product: string;
  readonly leadTime: BillLeadTime;
  /** The type's placed parts, sorted. */
  readonly partIds: readonly string[];
  /** The dated stage with the earliest planned start that holds one of its parts. Null: see `undated`. */
  readonly stage: { readonly id: string; readonly name: string } | null;
  /** That stage's planned start (YYYY-MM-DD). Null when there is no dated stage. */
  readonly needBy: string | null;
  /** `needBy` less the lead time in weeks (YYYY-MM-DD). Null when there is no need-by date. */
  readonly orderBy: string | null;
  /** Why there are no dates: no part is in a stage, or no stage holding one has a planned start. Null when dated. */
  readonly undated: LongLeadUndated | null;
  /** Placed parts of the type in no stage, or in a stage with no planned start. They don't move the dates. */
  readonly partsWithoutDate: readonly string[];
  /** With a status date: days from it to the order-by date (negative once passed). Otherwise null. */
  readonly daysToOrder: number | null;
  /** With a status date: true when the order-by date is before it. False with no status date or no order-by date. */
  readonly late: boolean;
}

export interface LongLeadTimeline {
  /** Dated rows first, earliest order-by date first; then the undated ones by label. */
  readonly rows: readonly LongLeadTimelineRow[];
  /** The threshold used, weeks. */
  readonly longLeadOverWeeks: number;
  /** The status date given, or null. */
  readonly statusDate: string | null;
  /** Stored lead times the bill could not use (no source), as the bill reports them. */
  readonly problems: readonly BillOfMaterialsProblem[];
}

export interface LongLeadTimelineOptions {
  /** A type is long-lead when its stored, sourced lead time is over this many weeks. Required: no default threshold. */
  readonly longLeadOverWeeks: number;
  /** Only these families (case-insensitive). */
  readonly families?: readonly string[];
  /** Work out `daysToOrder` and `late` against this date (YYYY-MM-DD). Absent: neither is reported. */
  readonly statusDate?: string;
}

/** The long-lead timeline for the model's placed parts. */
export function longLeadTimeline(elements: Elements, options: LongLeadTimelineOptions): LongLeadTimeline {
  const over = options.longLeadOverWeeks;
  if (typeof over !== "number" || !Number.isFinite(over) || over < 0) throw new Error("longLeadOverWeeks must be a number of weeks, 0 or more");
  const status = options.statusDate;
  if (status !== undefined && (typeof status !== "string" || !isPlannedDate(status))) {
    throw new Error(`"${String(status)}" is not a date. Write the status date as YYYY-MM-DD, for example 2027-03-15.`);
  }
  const bill = billOfMaterials(elements, { longLeadOverWeeks: over, ...(options.families ? { families: options.families } : {}) });
  const rows: LongLeadTimelineRow[] = [];
  for (const row of bill.rows) {
    if (!row.longLead || row.leadTime === null) continue;
    let first: { readonly id: string; readonly name: string; readonly start: string } | null = null;
    let staged = false;
    const partsWithoutDate: string[] = [];
    for (const id of row.partIds) {
      const part = elements[id];
      const need = part ? partStageNeed(elements, part) : null;
      if (need) staged = true;
      if (!need?.plannedStart) {
        partsWithoutDate.push(id);
        continue;
      }
      if (first === null || need.plannedStart < first.start || (need.plannedStart === first.start && need.stageId < first.id)) {
        first = { id: need.stageId, name: need.stageName, start: need.plannedStart };
      }
    }
    const orderBy = first ? orderByDate(first.start, row.leadTime.weeks) : null;
    const daysToOrder = status !== undefined && orderBy !== null ? isoToDayIndex(orderBy) - isoToDayIndex(status) : null;
    rows.push({
      typeId: row.typeId,
      label: row.label,
      product: row.product,
      leadTime: row.leadTime,
      partIds: row.partIds,
      stage: first ? { id: first.id, name: first.name } : null,
      needBy: first?.start ?? null,
      orderBy,
      undated: first ? null : staged ? "stage_undated" : "no_stage",
      partsWithoutDate,
      daysToOrder,
      late: daysToOrder !== null && daysToOrder < 0,
    });
  }
  rows.sort((a, b) => {
    if (a.orderBy !== null && b.orderBy !== null) return a.orderBy.localeCompare(b.orderBy) || a.label.localeCompare(b.label) || a.typeId.localeCompare(b.typeId);
    if (a.orderBy !== null) return -1;
    if (b.orderBy !== null) return 1;
    return a.label.localeCompare(b.label) || a.typeId.localeCompare(b.typeId);
  });
  return { rows, longLeadOverWeeks: over, statusDate: status ?? null, problems: bill.problems };
}
