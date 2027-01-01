// SPDX-License-Identifier: Apache-2.0
import { PLACEMENT_PLACED, WORK_NEW } from "../../fields/providers/placement";
import { LEAD_TIME_SOURCE_PARAM, LEAD_TIME_WEEKS_PARAM } from "../../qto/product-values";
import { BUILTIN_CLASSES, PART_CATEGORY_CLASSES } from "../../registry/builtin";
import type { ScheduleColumnDef, ScheduleDefinitionV2, ScheduleFilter } from "../definition";

/**
 * Long-lead timeline (#2285): the long-lead product types — and, when `runs`
 * is asked for, the long-lead run systems (or `(system, size)` products) —
 * against the 4D stages that need them, the rows `longLeadTimeline` reads.
 * An ordinary v2 schedule through the existing engine, so it reads the model
 * live: one row per item and stage, earliest order-by date first. NEED BY is
 * the stage's planned start; ORDER BY is that date less the lead time a
 * person stored. Elements in no stage, or in a stage with no planned start,
 * print with those cells empty at the top, so they are not missed.
 * Dates and quantities only: never prices or an order. What was there before
 * the job isn't listed.
 */

export const LONG_LEAD_TIMELINE_SCHEDULE_TEMPLATE_ID = "qto.long_lead_timeline";
export const LONG_LEAD_TIMELINE_SCHEDULE_NAME = "Long-lead timeline";

const PART_CLASSES = [...new Set(Object.values(PART_CATEGORY_CLASSES))];
const RUN_CLASSES = BUILTIN_CLASSES.filter((c) => c.recognize?.elementKinds?.includes("run_segment")).map((c) => c.id);

export interface LongLeadTimelineScheduleOptions {
  readonly name?: string;
  /** An item is listed when its stored, sourced lead time is over this many weeks. Required: no default threshold. */
  readonly longLeadOverWeeks: number;
  /** Only these part families. Empty list excludes parts. Absent: every part. */
  readonly families?: readonly string[];
  /** Also list long-lead runs bought by length (`{}` for every run, or `{ systemKinds }` for only those kinds). Absent: parts only. */
  readonly runs?: { readonly systemKinds?: readonly string[] };
}

const field = (path: string, heading: string, widthMm: number): ScheduleColumnDef => ({ id: path, kind: "field", path, heading, widthMm });
const parameter = (path: string, heading: string, widthMm: number): ScheduleColumnDef => ({ id: `own.${path}`, kind: "parameter", path, heading, widthMm });

/** The template's definition. */
export function longLeadTimelineScheduleDefinition(options: LongLeadTimelineScheduleOptions): ScheduleDefinitionV2 {
  const over = options.longLeadOverWeeks;
  if (typeof over !== "number" || !Number.isFinite(over) || over < 0) throw new Error("longLeadOverWeeks must be a number of weeks, 0 or more");
  const families = options.families?.map((f) => f.trim()).filter((f) => f.length > 0) ?? [];

  if (options.runs !== undefined) {
    const kinds = options.runs.systemKinds?.map((k) => k.trim()).filter((k) => k.length > 0) ?? [];
    const includeParts = options.families === undefined || families.length > 0;
    const includeRuns = options.runs.systemKinds === undefined || kinds.length > 0;
    const classes = [...(includeParts ? PART_CLASSES : []), ...(includeRuns ? RUN_CLASSES : [])];
    const filters: ScheduleFilter[] = [
      { path: "timeline_item_key", op: "present" },
      { path: "new_or_existing", op: "equals", value: WORK_NEW },
      // Only a lead time with its source counts (timeline_lead_weeks is empty without one).
      { path: "timeline_lead_weeks", op: "greater_than", value: String(over) },
    ];
    if (!includeParts && !includeRuns) {
      filters.push({ path: "timeline_item_key", op: "absent" });
    } else {
      if (includeParts && options.families !== undefined) {
        filters.push({ path: "timeline_part_family", op: "in", value: includeRuns ? [...families, "__run__"] : families });
      }
      if (includeRuns && options.runs.systemKinds !== undefined) {
        filters.push({ path: "timeline_run_kind", op: "in", value: includeParts ? [...kinds, "__part__"] : kinds });
      }
    }
    return {
      name: options.name ?? LONG_LEAD_TIMELINE_SCHEDULE_NAME,
      source: { kind: "classes", classes: classes.length > 0 ? classes : PART_CLASSES, includeSubclasses: true },
      columns: [
        { id: "family", kind: "field", path: "timeline_family", heading: "FAMILY / SYSTEM", widthMm: 44 },
        { id: "type_name", kind: "field", path: "timeline_type", heading: "TYPE / SIZE", widthMm: 44 },
        { id: "product", kind: "field", path: "timeline_product_display", heading: "PRODUCT", widthMm: 34 },
        { id: "timeline_lead_weeks", kind: "field", path: "timeline_lead_weeks", heading: "LEAD TIME (WK)", widthMm: 26, precision: { kind: "decimals", digits: 2 } },
        { id: "timeline_lead_source", kind: "field", path: "timeline_lead_source", heading: "LEAD TIME SOURCE", widthMm: 40 },
        { id: "construction_stage_name", kind: "field", path: "timeline_stage_name", heading: "4D STAGE", widthMm: 52 },
        { id: "stage_need_by", kind: "field", path: "timeline_need_by", heading: "NEED BY (STAGE START)", widthMm: 34 },
        { id: "lead_order_by", kind: "field", path: "timeline_order_by", heading: "ORDER BY", widthMm: 24 },
        { id: "count", kind: "field", path: "count", heading: "COUNT", widthMm: 20 },
        { id: "run_length", kind: "field", path: "timeline_run_length", heading: "LENGTH", widthMm: 20, total: true, precision: { kind: "decimals", digits: 1 } },
      ],
      filters,
      sort: [
        { path: "timeline_order_by", direction: "asc" },
        { path: "timeline_family", direction: "asc" },
        { path: "timeline_type", direction: "asc" },
        { path: "timeline_item_key", direction: "asc" },
        { path: "timeline_stage_name", direction: "asc" },
      ],
      groups: [
        { path: "timeline_order_by", header: false, footer: false, totals: false },
        { path: "timeline_item_key", header: false, footer: false, totals: false },
        { path: "timeline_stage_name", header: false, footer: false, totals: false },
      ],
      grandTotals: false,
      itemize: false,
      presentation: { kind: "list" },
      display: { textSizeMm: 2.5, emptyText: "NO LONG-LEAD ITEMS" },
    };
  }

  const filters: ScheduleFilter[] = [
    { path: "placement", op: "equals", value: PLACEMENT_PLACED },
    { path: "part_type_id", op: "present" },
    { path: "new_or_existing", op: "equals", value: WORK_NEW },
    // Only a lead time with its source counts (sourced_lead_weeks is empty without one).
    { path: "sourced_lead_weeks", op: "greater_than", value: String(over) },
  ];
  if (options.families !== undefined) filters.push(families.length
    ? { path: "family", op: "in", value: families }
    : { path: "placement", op: "absent" });
  return {
    name: options.name ?? LONG_LEAD_TIMELINE_SCHEDULE_NAME,
    source: { kind: "classes", classes: PART_CLASSES, includeSubclasses: true },
    columns: [
      field("family", "FAMILY", 44),
      field("type_name", "TYPE", 50),
      { id: "product", kind: "field", path: "product_display", heading: "PRODUCT", widthMm: 34 },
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
