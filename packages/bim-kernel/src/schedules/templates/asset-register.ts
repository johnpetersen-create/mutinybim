// SPDX-License-Identifier: Apache-2.0
import { PLACEMENT_PLACED } from "../../fields/providers/placement";
import { PART_CATEGORIES, type PartCategory } from "../../parts";
import { assetRegisterOptionsProblem, type AssetRegisterProcurementOptions } from "../../qto/asset-register";
import { PART_CATEGORY_CLASSES } from "../../registry/builtin";
import type { ScheduleColumnDef, ScheduleDefinitionV2, ScheduleFilter } from "../definition";

/**
 * Asset register (#2263): one row per placed part the filter takes, the same
 * rows `assetRegister` returns. An ordinary v2 schedule through the existing
 * engine, so it reads the model live, opens in the grid, prints on a sheet
 * and reads back with `documents.scheduleRows`. A value the model doesn't
 * hold prints MISSING, never a blank; the last column lists what each row
 * lacks and the grand total counts the values not recorded.
 */

export const ASSET_REGISTER_SCHEDULE_TEMPLATE_ID = "qto.asset_register";
export const ASSET_REGISTER_SCHEDULE_NAME = "Asset register";
/** What a value the model doesn't hold prints as. */
export const ASSET_MISSING_TEXT = "MISSING";

export interface AssetRegisterScheduleOptions {
  readonly name?: string;
  /** Part categories. Omitted: every part category. Empty: none. */
  readonly categories?: readonly PartCategory[];
  /** Family names. Omitted: every family. Empty: none. */
  readonly families?: readonly string[];
  /** Space (or room) ids the part stands in. Omitted: anywhere. Empty: none. */
  readonly spaces?: readonly string[];
  /** Opt in to append live procurement columns (selection state, lead time, cut sheet, stage, need by, order by). */
  readonly includeProcurement?: boolean | AssetRegisterProcurementOptions;
}

const missingOr = (id: string, heading: string, path: string, widthMm: number): ScheduleColumnDef =>
  ({ id, kind: "formula", heading, expression: `coalesce({${path}}, "${ASSET_MISSING_TEXT}")`, widthMm });

/** The template's definition. Throws when options are refused. */
export function assetRegisterScheduleDefinition(options: AssetRegisterScheduleOptions = {}): ScheduleDefinitionV2 {
  const refused = assetRegisterOptionsProblem(options);
  if (refused) throw new Error(refused);
  const proc = options.includeProcurement;
  const includeProc = Boolean(proc);
  const longLeadOverWeeks = typeof proc === "object" && proc !== null ? proc.longLeadOverWeeks : undefined;
  // A schedule always needs a source class. The placement filter below
  // excludes all rows when the caller selected no categories.
  const categories = options.categories?.length ? options.categories : PART_CATEGORIES;
  const filters: ScheduleFilter[] = [{ path: "placement", op: "equals", value: PLACEMENT_PLACED }];
  const list = (values: readonly string[] | undefined, path: string) => {
    if (values === undefined) return;
    const kept = values.map((v) => v.trim()).filter((v) => v.length > 0);
    // Omitted = all, an explicit empty list = none. Empty "in" lists are invalid.
    filters.push(kept.length ? { path, op: "in", value: kept } : { path: "placement", op: "absent" });
  };
  if (options.categories !== undefined && options.categories.length === 0) filters.push({ path: "placement", op: "absent" });
  list(options.families, "family");
  list(options.spaces, "asset_space_id");
  return {
    name: options.name ?? ASSET_REGISTER_SCHEDULE_NAME,
    source: { kind: "classes", classes: [...new Set(categories.map((c) => PART_CATEGORY_CLASSES[c]))], includeSubclasses: true },
    columns: [
      { id: "mark", kind: "field", path: "mark", heading: "MARK", widthMm: 15 },
      { id: "type", kind: "field", path: "family", heading: "EQUIPMENT", widthMm: 34 },
      missingOr("level", "LEVEL", "level", 15),
      missingOr("space", "SPACE (BY LOCATION)", "room", 25),
      // Reserve space for a mixed run and supply chain without widening the printed table.
      missingOr("system", "SYSTEM", "asset_system", 38),
      missingOr("manufacturer", "MAKE", "asset_manufacturer", 24),
      missingOr("model", "MODEL", "asset_model", 22),
      missingOr("warranty_end", "WARRANTY TO", "asset_warranty_end", 23),
      missingOr("life", "LIFE (YR)", "asset_expected_life", 17),
      missingOr("maintenance", "MAINTENANCE", "asset_maintenance", 33),
      { id: "commissioning", kind: "field", path: "asset_commissioning_status", heading: "CX STATUS", widthMm: 20 },
      ...(includeProc
        ? [
            { id: "selection_state", kind: "field" as const, path: "product_selection_state", heading: "SELECTION", widthMm: 22 },
            { id: "lead_weeks", kind: "field" as const, path: "sourced_lead_weeks", heading: "LEAD (WK)", widthMm: 18, precision: { kind: "decimals" as const, digits: 0 } },
            ...(longLeadOverWeeks !== undefined
              ? [{ id: "long_lead", kind: "formula" as const, heading: `LONG LEAD (OVER ${longLeadOverWeeks} WK)`, expression: `if({sourced_lead_weeks} > ${longLeadOverWeeks}, "LONG LEAD", "")`, widthMm: 28 }]
              : []),
            { id: "own.cut_sheet", kind: "parameter" as const, path: "cut_sheet", heading: "CUT SHEET", widthMm: 22 },
            missingOr("need_stage", "STAGE", "construction_stage_name", 26),
            missingOr("need_by", "NEED BY", "stage_need_by", 22),
            missingOr("order_by", "ORDER BY", "lead_order_by", 22),
          ]
        : []),
      { id: "missing", kind: "field", path: "asset_missing", heading: "NOT RECORDED", widthMm: 38 },
      { id: "missing_count", kind: "field", path: "asset_missing_count", heading: "GAPS", widthMm: 12, total: true },
    ],
    filters,
    sort: [
      { path: "level", direction: "asc" },
      { path: "room", direction: "asc" },
      { path: "mark", direction: "asc" },
    ],
    groups: [],
    grandTotals: true,
    itemize: true,
    showAutoCount: false,
    presentation: { kind: "list" },
    display: { textSizeMm: 2, emptyText: "NO PLACED EQUIPMENT IN THE REGISTER" },
  };
}
