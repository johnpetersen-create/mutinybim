import type { ScheduleColumnDef, ScheduleGroup } from "./contracts";
import type { CatalogField } from "./ports";

/**
 * Group on this field: a heading over each group, and a total row under it
 * where something in the schedule can add up. A list of sheets has nothing to
 * total, so its groups get headings only, not an empty TOTAL row each.
 */
export function groupOn(path: string, fields: readonly CatalogField[], columns: readonly ScheduleColumnDef[], totals = true): ScheduleGroup {
  const adds = fields.some((f) => f.valueType === "quantity" && f.aggregation !== "none") || columns.some((c) => c.total === true || c.kind === "formula");
  return { path, header: true, footer: adds, totals: adds && totals };
}
