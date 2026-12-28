// SPDX-License-Identifier: Apache-2.0
import { PLACEMENT_PLACED } from "../../fields/providers/placement";
import { GENERIC_NOT_SELECTED, LEAD_TIME_SOURCE_PARAM, LEAD_TIME_WEEKS_PARAM } from "../../qto/product-values";
import { PART_CATEGORY_CLASSES } from "../../registry/builtin";
import type { ScheduleColumnDef, ScheduleDefinitionV2, ScheduleFilter } from "../definition";

/**
 * Long-lead timeline (#2285, second step): the long-lead product types
 * against the 4D stages that need them, the rows `longLeadTimeline` reads.
 * An ordinary v2 schedule through the existing engine, so it reads the model
 * live: one row per type and stage, earliest order-by date first. NEED BY is
 * the stage's planned start; ORDER BY is that date less the lead time a
 * person stored on the type. Parts in no stage, or in a stage with no planned
 * start, print with those cells empty at the top, so they are not missed.
 * Dates and quantities only: never prices or an order.
 */

export const LONG_LEAD_TIMELINE_SCHEDULE_TEMPLATE_ID = "qto.long_lead_timeline";
export const LONG_LEAD_TIMELINE_SCHEDULE_NAME = "Long-lead timeline";

export interface LongLeadTimelineScheduleOptions {
  readonly name?: string;
  /** A type is listed when its stored lead time is over this many weeks. Required: no default threshold. */
  readonly longLeadOverWeeks: number;
  /** Only these families. Absent: every part. */
  readonly families?: readonly string[];
}

const field = (path: string, heading: string, widthMm: number): ScheduleColumnDef => ({ id: path, kind: "field", path, heading, widthMm });
const parameter = (path: string, heading: string, widthMm: number): ScheduleColumnDef => ({ id: `own.${path}`, kind: "parameter", path, heading, widthMm });

/** The template's definition. */
export function longLeadTimelineScheduleDefinition(options: LongLeadTimelineScheduleOptions): ScheduleDefinitionV2 {
  const over = options.longLeadOverWeeks;
  if (typeof over !== "number" || !Number.isFinite(over) || over < 0) throw new Error("longLeadOverWeeks must be a number of weeks, 0 or more");
  const families = options.families?.map((f) => f.trim()).filter((f) => f.length > 0) ?? [];
  const filters: ScheduleFilter[] = [
    { path: "placement", op: "equals", value: PLACEMENT_PLACED },
    { path: "part_type_id", op: "present" },
    // Only a lead time with its source counts (sourced_lead_weeks is empty without one).
    { path: "sourced_lead_weeks", op: "greater_than", value: String(over) },
  ];
  if (options.families !== undefined) filters.push(families.length
    ? { path: "family", op: "in", value: families }
    : { path: "placement", op: "absent" });
  return {
    name: options.name ?? LONG_LEAD_TIMELINE_SCHEDULE_NAME,
    source: { kind: "classes", classes: [...new Set(Object.values(PART_CATEGORY_CLASSES))], includeSubclasses: true },
    columns: [
      field("family", "FAMILY", 44),
      field("type_name", "TYPE", 50),
      { id: "product", kind: "formula", heading: "PRODUCT", expression: `coalesce({product_manufacturer}, "${GENERIC_NOT_SELECTED}")`, widthMm: 34 },
      { ...parameter(LEAD_TIME_WEEKS_PARAM, "LEAD TIME (WK)", 22), precision: { kind: "decimals", digits: 2 } },
      parameter(LEAD_TIME_SOURCE_PARAM, "LEAD TIME SOURCE", 40),
      field("construction_stage_name", "4D STAGE", 56),
      field("stage_need_by", "NEED BY (STAGE START)", 28),
      field("lead_order_by", "ORDER BY", 24),
      { id: "count", kind: "field", path: "count", heading: "COUNT", widthMm: 16 },
    ],
    filters,
    sort: [
      { path: "lead_order_by", direction: "asc" },
      { path: "family", direction: "asc" },
      { path: "type_name", direction: "asc" },
      { path: "part_type_id", direction: "asc" },
      { path: "construction_stage_name", direction: "asc" },
    ],
    // One row per type and stage (the type fixes family, name and lead time; the stage fixes the dates).
    groups: [
      { path: "lead_order_by", header: false, footer: false, totals: false },
      { path: "part_type_id", header: false, footer: false, totals: false },
      { path: "construction_stage_name", header: false, footer: false, totals: false },
    ],
    grandTotals: false,
    itemize: false,
    presentation: { kind: "list" },
    display: { textSizeMm: 2.5, emptyText: "NO LONG-LEAD TYPES" },
  };
}
