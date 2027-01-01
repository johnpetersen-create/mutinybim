// SPDX-License-Identifier: Apache-2.0
import { WORK_NEW } from "../../fields/providers/placement";
import { BUILTIN_CLASSES } from "../../registry/builtin";
import type { ScheduleColumnDef, ScheduleDefinitionV2, ScheduleFilter } from "../definition";

/**
 * Bill of materials by length (#2285, third step): the run rows of
 * `billOfMaterials` with `runs`, as a live v2 schedule. By default, one row
 * per system that has runs, with its sizes and centreline length, the product
 * a person stored on the system (or "Allowance, not selected" / "Generic, not
 * selected"), a linked cut sheet, the stored lead time and its source, and
 * LONG LEAD against the threshold the script gave. With `bySize: true`, one
 * row per `(system, size)` so systems carrying different products per nominal
 * size print each size's own product and length cleanly.
 * Lengths and dates only: never prices or an order. Runs that were there
 * before the job aren't measured.
 */

export const RUN_BILL_OF_MATERIALS_SCHEDULE_TEMPLATE_ID = "qto.run_bill_of_materials";
export const RUN_BILL_OF_MATERIALS_SCHEDULE_NAME = "Bill of materials by length";

const RUN_CLASSES = BUILTIN_CLASSES.filter((c) => c.recognize?.elementKinds?.includes("run_segment")).map((c) => c.id);

export interface RunBillOfMaterialsScheduleOptions {
  readonly name?: string;
  /** LONG LEAD marks a system (or `(system, size)` when `bySize` is true) whose stored lead time, with its source, is over this many weeks. Absent: the column is left out. */
  readonly longLeadOverWeeks?: number;
  /** Only systems of these kinds. Absent: every run. */
  readonly systemKinds?: readonly string[];
  /** Group by `(system, size)` so systems with per-size product overrides show one row per nominal size. Absent/false: one row per system. */
  readonly bySize?: boolean;
}

const field = (path: string, heading: string, widthMm: number): ScheduleColumnDef => ({ id: path, kind: "field", path, heading, widthMm });

/** The template's definition. */
export function runBillOfMaterialsScheduleDefinition(options: RunBillOfMaterialsScheduleOptions = {}): ScheduleDefinitionV2 {
  const over = options.longLeadOverWeeks;
  if (over !== undefined && (!Number.isFinite(over) || over < 0)) throw new Error("longLeadOverWeeks must be a number of weeks, 0 or more");
  const kinds = options.systemKinds?.map((k) => k.trim()).filter((k) => k.length > 0) ?? [];
  if (options.bySize) {
    const filters: ScheduleFilter[] = [{ path: "run_system_id", op: "present" }, { path: "new_or_existing", op: "equals", value: WORK_NEW }];
    if (options.systemKinds !== undefined) {
      filters.push(kinds.length ? { path: "run_system_kind", op: "in", value: kinds } : { path: "run_system_id", op: "absent" });
    }
    return {
      name: options.name ?? RUN_BILL_OF_MATERIALS_SCHEDULE_NAME,
      source: { kind: "classes", classes: RUN_CLASSES, includeSubclasses: true },
      columns: [
        field("system", "SYSTEM", 54),
        field("size", "SIZE", 26),
        { id: "product", kind: "field", path: "run_product_display", heading: "PRODUCT", widthMm: 40 },
        field("run_product_model", "MODEL", 30),
        field("run_cut_sheet", "CUT SHEET", 22),
        { ...field("run_lead_weeks", "LEAD TIME (WK)", 24), precision: { kind: "decimals", digits: 0 } },
        field("run_lead_source", "LEAD TIME SOURCE", 44),
        ...(over === undefined ? [] : [{ id: "long_lead", kind: "formula" as const, heading: `LONG LEAD (OVER ${over} WK)`, expression: `if({run_lead_weeks} > ${over}, "LONG LEAD", "")`, widthMm: 34 }]),
        { ...field("run_length", "LENGTH", 22), total: true, precision: { kind: "decimals", digits: 1 } },
      ],
      filters,
      sort: [
        { path: "system", direction: "asc" },
        { path: "size", direction: "asc" },
      ],
      groups: [
        { path: "run_system_id", header: false, footer: false, totals: false },
        { path: "size", header: false, footer: false, totals: false },
      ],
      showAutoCount: false,
      grandTotals: false,
      itemize: false,
      presentation: { kind: "list" },
      display: { textSizeMm: 2.5, emptyText: "NO NEW RUNS" },
    };
  }
  // A system with no new runs has no length: it isn't bought by length here.
  const filters: ScheduleFilter[] = [{ path: "system_new_run_length", op: "present" }];
  // Omitted = all, explicit empty selection = none. Empty "in" lists are invalid.
  if (options.systemKinds !== undefined) filters.push(kinds.length
    ? { path: "system_kind", op: "in", value: kinds }
    : { path: "system_new_run_length", op: "absent" });
  return {
    name: options.name ?? RUN_BILL_OF_MATERIALS_SCHEDULE_NAME,
    source: { kind: "classes", classes: ["mep.system"], includeSubclasses: true },
    columns: [
      field("name", "SYSTEM", 54),
      { ...field("system_new_run_sizes", "SIZES", 26), id: "system_run_sizes" },
      { id: "product", kind: "field", path: "system_product_display", heading: "PRODUCT", widthMm: 40 },
      field("system_product_model", "MODEL", 30),
      field("system_cut_sheet", "CUT SHEET", 22),
      { ...field("system_lead_weeks", "LEAD TIME (WK)", 24), precision: { kind: "decimals", digits: 0 } },
      field("system_lead_source", "LEAD TIME SOURCE", 44),
      ...(over === undefined ? [] : [{ id: "long_lead", kind: "formula" as const, heading: `LONG LEAD (OVER ${over} WK)`, expression: `if({system_lead_weeks} > ${over}, "LONG LEAD", "")`, widthMm: 34 }]),
      { ...field("system_new_run_length", "LENGTH", 22), id: "system_run_length", precision: { kind: "decimals", digits: 1 } },
    ],
    filters,
    sort: [{ path: "name", direction: "asc" }],
    groups: [],
    grandTotals: false,
    itemize: true,
    presentation: { kind: "list" },
    display: { textSizeMm: 2.5, emptyText: "NO NEW RUNS" },
  };
}
