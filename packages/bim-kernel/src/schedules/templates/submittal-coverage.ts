// SPDX-License-Identifier: Apache-2.0
import { PLACEMENT_PLACED } from "../../fields/providers/placement";
import { PART_CATEGORIES, type PartCategory } from "../../parts";
import { PART_CATEGORY_CLASSES } from "../../registry/builtin";
import type { ScheduleColumnDef, ScheduleDefinitionV2, ScheduleFilter } from "../definition";

/**
 * Submittal coverage schedule (#2303): one live row per in-scope placed
 * product type, printing the same coverage status, current submittals and
 * review states that `submittalCoverage` reads. When `longLeadOverWeeks` is
 * given, adds stored lead time and flags long-lead types with no submittal
 * or an open submittal so procurement risks stand out on the sheet.
 *
 * An ordinary v2 schedule through the existing engine: it reads the model
 * live, opens in the grid, prints on a sheet and updates automatically when
 * submittals, reviews, substitutions, placements or lead times change.
 */

export const SUBMITTAL_COVERAGE_SCHEDULE_TEMPLATE_ID = "submittals.coverage";
export const SUBMITTAL_COVERAGE_SCHEDULE_NAME = "Submittal coverage";

export interface SubmittalCoverageScheduleOptions {
  readonly name?: string;
  /** Only these product type ids. Omitted: not filtered by type id. Empty list: no rows. */
  readonly typeIds?: readonly string[];
  /** Only these part categories. Omitted: every part category. Empty list: no rows. */
  readonly categories?: readonly PartCategory[];
  /** Only these object classes (and their subclasses). Omitted: derived from `categories` or all part classes. */
  readonly classes?: readonly string[];
  /** Only these family names. Omitted: every family. Empty list: no rows. */
  readonly families?: readonly string[];
  /**
   * Highlight long-lead types whose stored, sourced lead time is over this
   * many weeks (same threshold as the bill of materials). Absent: no lead-time
   * columns are shown.
   */
  readonly longLeadOverWeeks?: number;
}

const field = (path: string, heading: string, widthMm: number): ScheduleColumnDef => ({ id: path, kind: "field", path, heading, widthMm });
const NONE: ScheduleFilter = { path: "placement", op: "absent" };

/** Live v2 schedule definition for submittal coverage rows. */
export function submittalCoverageScheduleDefinition(options: SubmittalCoverageScheduleOptions = {}): ScheduleDefinitionV2 {
  const over = options.longLeadOverWeeks;
  if (over !== undefined && (typeof over !== "number" || !Number.isFinite(over) || over < 0)) {
    throw new Error("longLeadOverWeeks must be a number of weeks, 0 or more");
  }
  const unknownCategories = (options.categories ?? []).filter((c) => !(PART_CATEGORIES as readonly string[]).includes(c));
  if (unknownCategories.length > 0) {
    throw new Error(`${unknownCategories.map((c) => `"${c}"`).join(", ")} isn't a part category`);
  }

  let sourceClasses: string[];
  let excludeAll = false;
  if (options.classes !== undefined) {
    const kept = options.classes.map((c) => c.trim()).filter((c) => c.length > 0);
    if (kept.length === 0) {
      sourceClasses = [...new Set(Object.values(PART_CATEGORY_CLASSES))];
      excludeAll = true;
    } else {
      sourceClasses = [...new Set(kept)];
    }
  } else if (options.categories !== undefined) {
    if (options.categories.length === 0) {
      sourceClasses = [...new Set(Object.values(PART_CATEGORY_CLASSES))];
      excludeAll = true;
    } else {
      sourceClasses = [...new Set(options.categories.map((c) => PART_CATEGORY_CLASSES[c]))];
    }
  } else {
    sourceClasses = [...new Set(Object.values(PART_CATEGORY_CLASSES))];
  }

  const filters: ScheduleFilter[] = [
    { path: "placement", op: "equals", value: PLACEMENT_PLACED },
    { path: "part_type_id", op: "present" },
  ];
  if (excludeAll) filters.push(NONE);

  const listFilter = (values: readonly string[] | undefined, path: string) => {
    if (values === undefined) return;
    const kept = values.map((v) => v.trim()).filter((v) => v.length > 0);
    filters.push(kept.length > 0 ? { path, op: "in", value: kept } : NONE);
  };
  listFilter(options.typeIds, "part_type_id");
  listFilter(options.families, "family");

  return {
    name: options.name ?? SUBMITTAL_COVERAGE_SCHEDULE_NAME,
    source: { kind: "classes", classes: sourceClasses, includeSubclasses: true },
    columns: [
      field("family", "FAMILY", 52),
      field("type_name", "TYPE", 64),
      { id: "count", kind: "field", path: "count", heading: "COUNT", widthMm: 22 },
      field("submittal_status", "STATUS", 46),
      field("submittal_refs", "SUBMITTALS & REVIEW", 96),
      ...(over === undefined
        ? []
        : [
            { id: "sourced_lead_weeks", kind: "field" as const, path: "sourced_lead_weeks", heading: "LEAD TIME (WK)", widthMm: 28, precision: { kind: "decimals" as const, digits: 0 } },
            {
              id: "long_lead_status",
              kind: "formula" as const,
              heading: `LONG LEAD (OVER ${over} WK)`,
              expression: `if({sourced_lead_weeks} > ${over}, if({submittal_covered}, if({submittal_approved}, "LONG LEAD", "LONG LEAD — OPEN"), "LONG LEAD — NO SUBMITTAL"), "")`,
              widthMm: 62,
            },
          ]),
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
    display: { textSizeMm: 2.5, emptyText: "NO IN-SCOPE PRODUCT TYPES" },
  };
}
