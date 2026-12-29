// SPDX-License-Identifier: Apache-2.0
import { GENERIC_NOT_SELECTED } from "../../qto/product-values";
import type { ScheduleColumnDef, ScheduleDefinitionV2, ScheduleFilter } from "../definition";

/**
 * Bill of materials by length (#2285, third step): the run rows of
 * `billOfMaterials` with `runs`, as a live v2 schedule over the model's
 * systems. One row per system that has runs, with its sizes and the
 * centreline length of its segments, the product a person stored on the
 * system or "Generic, not selected", a linked cut sheet, the stored lead
 * time and its source, and LONG LEAD against the threshold the script gave.
 * Lengths and dates only: never prices or an order.
 */

export const RUN_BILL_OF_MATERIALS_SCHEDULE_TEMPLATE_ID = "qto.run_bill_of_materials";
export const RUN_BILL_OF_MATERIALS_SCHEDULE_NAME = "Bill of materials by length";

export interface RunBillOfMaterialsScheduleOptions {
  readonly name?: string;
  /** LONG LEAD marks a system whose stored lead time is over this many weeks. Absent: the column is left out. */
  readonly longLeadOverWeeks?: number;
  /** Only systems of these kinds. Absent: every run. */
  readonly systemKinds?: readonly string[];
}

const field = (path: string, heading: string, widthMm: number): ScheduleColumnDef => ({ id: path, kind: "field", path, heading, widthMm });

/** The template's definition. */
export function runBillOfMaterialsScheduleDefinition(options: RunBillOfMaterialsScheduleOptions = {}): ScheduleDefinitionV2 {
  const over = options.longLeadOverWeeks;
  if (over !== undefined && (!Number.isFinite(over) || over < 0)) throw new Error("longLeadOverWeeks must be a number of weeks, 0 or more");
  const kinds = options.systemKinds?.map((k) => k.trim()).filter((k) => k.length > 0) ?? [];
  // A system with no runs has no length: it isn't bought by length here.
  const filters: ScheduleFilter[] = [{ path: "system_run_length", op: "present" }];
  // Omitted = all, explicit empty selection = none. Empty "in" lists are invalid.
  if (options.systemKinds !== undefined) filters.push(kinds.length
    ? { path: "system_kind", op: "in", value: kinds }
    : { path: "system_run_length", op: "absent" });
  return {
    name: options.name ?? RUN_BILL_OF_MATERIALS_SCHEDULE_NAME,
    source: { kind: "classes", classes: ["mep.system"], includeSubclasses: true },
    columns: [
      field("name", "SYSTEM", 54),
      field("system_run_sizes", "SIZES", 26),
      { id: "product", kind: "formula", heading: "PRODUCT", expression: `coalesce({system_product_manufacturer}, "${GENERIC_NOT_SELECTED}")`, widthMm: 40 },
      field("system_product_model", "MODEL", 30),
      field("system_cut_sheet", "CUT SHEET", 22),
      { ...field("system_lead_weeks", "LEAD TIME (WK)", 24), precision: { kind: "decimals", digits: 0 } },
      field("system_lead_source", "LEAD TIME SOURCE", 44),
      ...(over === undefined ? [] : [{ id: "long_lead", kind: "formula" as const, heading: `LONG LEAD (OVER ${over} WK)`, expression: `if({system_lead_weeks} > ${over}, "LONG LEAD", "")`, widthMm: 34 }]),
      { ...field("system_run_length", "LENGTH", 22), precision: { kind: "decimals", digits: 1 } },
    ],
    filters,
    sort: [{ path: "name", direction: "asc" }],
    groups: [],
    grandTotals: false,
    itemize: true,
    presentation: { kind: "list" },
    display: { textSizeMm: 2.5, emptyText: "NO RUNS" },
  };
}
