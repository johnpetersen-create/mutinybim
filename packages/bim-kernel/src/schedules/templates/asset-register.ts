// SPDX-License-Identifier: Apache-2.0
import { PLACEMENT_PLACED } from "../../fields/providers/placement";
import { PART_CATEGORIES, type PartCategory } from "../../parts";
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
}

const missingOr = (id: string, heading: string, path: string, widthMm: number): ScheduleColumnDef =>
  ({ id, kind: "formula", heading, expression: `coalesce({${path}}, "${ASSET_MISSING_TEXT}")`, widthMm });

/** The template's definition. Throws when a category isn't one. */
export function assetRegisterScheduleDefinition(options: AssetRegisterScheduleOptions = {}): ScheduleDefinitionV2 {
  const unknown = (options.categories ?? []).filter((c) => !(PART_CATEGORIES as readonly string[]).includes(c));
  if (unknown.length) throw new Error(`${unknown.map((c) => `"${c}"`).join(", ")} isn't a part category`);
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
      { id: "mark", kind: "field", path: "mark", heading: "MARK", widthMm: 16 },
      { id: "type", kind: "field", path: "family", heading: "EQUIPMENT", widthMm: 36 },
      missingOr("level", "LEVEL", "level", 16),
      missingOr("space", "SPACE (BY LOCATION)", "room", 26),
      // Reserve space for a mixed run and supply chain without widening the printed table.
      missingOr("system", "SYSTEM", "asset_system", 40),
      missingOr("manufacturer", "MAKE", "asset_manufacturer", 26),
      missingOr("model", "MODEL", "asset_model", 24),
      missingOr("warranty_end", "WARRANTY TO", "asset_warranty_end", 24),
      missingOr("life", "LIFE (YR)", "asset_expected_life", 17),
      missingOr("maintenance", "MAINTENANCE", "asset_maintenance", 38),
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
