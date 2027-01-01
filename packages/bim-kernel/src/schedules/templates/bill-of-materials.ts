import { PLACEMENT_PLACED, WORK_NEW } from "../../fields/providers/placement";
import { LEAD_TIME_SOURCE_PARAM, LEAD_TIME_WEEKS_PARAM } from "../../qto/bill-of-materials";
import { PART_CATEGORY_CLASSES } from "../../registry/builtin";
import type { ScheduleColumnDef, ScheduleDefinitionV2, ScheduleFilter } from "../definition";

/**
 * Bill of materials (#2285): one row per part type with placed parts, the
 * same rows `billOfMaterials` returns. An ordinary v2 schedule through the
 * existing engine, so it reads the model live, opens in the grid and prints
 * on a sheet: rows combine by family and type with a count, the cut sheet
 * column links (`cell-links.ts`), a type with no manufacturer reads
 * "Generic, not selected", and LONG LEAD reads the lead time a person stored
 * on the type against the threshold the script gave. Quantities and dates
 * only: never prices or an order. What was there before the job isn't listed.
 */

export const BILL_OF_MATERIALS_SCHEDULE_TEMPLATE_ID = "qto.bill_of_materials";
export const BILL_OF_MATERIALS_SCHEDULE_NAME = "Bill of materials by product type";

export interface BillOfMaterialsScheduleOptions {
  readonly name?: string;
  /** LONG LEAD marks a type whose stored lead time is over this many weeks. Absent: the column is left out. */
  readonly longLeadOverWeeks?: number;
  /** Only these families. Absent: every part. */
  readonly families?: readonly string[];
}

const field = (path: string, heading: string, widthMm: number): ScheduleColumnDef => ({ id: path, kind: "field", path, heading, widthMm });
const parameter = (path: string, heading: string, widthMm: number): ScheduleColumnDef => ({ id: `own.${path}`, kind: "parameter", path, heading, widthMm });

/** The template's definition. */
export function billOfMaterialsScheduleDefinition(options: BillOfMaterialsScheduleOptions = {}): ScheduleDefinitionV2 {
  const over = options.longLeadOverWeeks;
  if (over !== undefined && (!Number.isFinite(over) || over < 0)) throw new Error("longLeadOverWeeks must be a number of weeks, 0 or more");
  const families = options.families?.map((f) => f.trim()).filter((f) => f.length > 0) ?? [];
  const filters: ScheduleFilter[] = [
    { path: "placement", op: "equals", value: PLACEMENT_PLACED },
    { path: "part_type_id", op: "present" },
    { path: "new_or_existing", op: "equals", value: WORK_NEW },
  ];
  // Omitted = all, explicit empty selection = none. Empty "in" lists are invalid.
  if (options.families !== undefined) filters.push(families.length
    ? { path: "family", op: "in", value: families }
    : { path: "placement", op: "absent" });
  return {
    name: options.name ?? BILL_OF_MATERIALS_SCHEDULE_NAME,
    source: { kind: "classes", classes: [...new Set(Object.values(PART_CATEGORY_CLASSES))], includeSubclasses: true },
    columns: [
      field("family", "FAMILY", 46),
      field("type_name", "TYPE", 58),
      { id: "product", kind: "field", path: "product_display", heading: "PRODUCT", widthMm: 40 },
      { id: "model", kind: "field", heading: "MODEL", path: "product_model", widthMm: 34 },
      parameter("cut_sheet", "CUT SHEET", 22),
      { ...parameter(LEAD_TIME_WEEKS_PARAM, "LEAD TIME (WK)", 24), precision: { kind: "decimals", digits: 0 } },
      parameter(LEAD_TIME_SOURCE_PARAM, "LEAD TIME SOURCE", 44),
      ...(over === undefined ? [] : [{ id: "long_lead", kind: "formula" as const, heading: `LONG LEAD (OVER ${over} WK)`, expression: `if({sourced_lead_weeks} > ${over}, "LONG LEAD", "")`, widthMm: 34 }]),
      { id: "count", kind: "field", path: "count", heading: "COUNT", widthMm: 20 },
    ],
    filters,
    sort: [
      { path: "family", direction: "asc" },
      { path: "type_name", direction: "asc" },
      { path: "part_type_id", direction: "asc" },
    ],
    groups: [
      { path: "family", header: false, footer: false, totals: false },
      { path: "type_name", header: false, footer: false, totals: false },
      { path: "part_type_id", header: false, footer: false, totals: false },
    ],
    grandTotals: false,
    itemize: false,
    presentation: { kind: "list" },
    display: { textSizeMm: 2.5, emptyText: "NO NEW PARTS" },
  };
}
