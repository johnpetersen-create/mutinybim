import { occupancyApprovalLabel, occupancyBasisLabel, occupancyOf, occupancyRelationLabel, type SpaceOccupancy } from "./occupancy";
import type { BimElement } from "../types";

/**
 * A space's people as schedule columns and tag fields. One list, read by the
 * field registry (schedules, the Inspector) and by the field resolver (tags,
 * templates), so both print what `occupancyOf` says.
 */

interface OccupancyColumnBase {
  readonly path: `occupancy.${string}`;
  readonly label: string;
  readonly description: string;
  /** As a picker shows it. */
  readonly example: string;
}

export type OccupancyColumn =
  | (OccupancyColumnBase & { readonly kind: "text"; readonly read: (o: SpaceOccupancy) => string | null })
  | (OccupancyColumnBase & { readonly kind: "people"; readonly read: (o: SpaceOccupancy) => number | null });

export const OCCUPANCY_COLUMNS: readonly OccupancyColumn[] = [
  { path: "occupancy.category", kind: "text", label: "Occupancy category", example: "Office space", description: "The use whose table density sets the least number of people.", read: (o) => o.category?.name ?? null },
  { path: "occupancy.density", kind: "text", label: "Table density", example: "5 per 1,000 ft²", description: "People per 1,000 ft² from the use, as it was when the use was set.", read: (o) => (o.density ? `${o.density.per1000Ft2} per 1,000 ft²` : null) },
  { path: "occupancy.density_source", kind: "text", label: "Density source", example: "The code table's row", description: "The table row the density comes from, or why it can't be shown.", read: (o) => o.density?.cite?.text ?? o.density?.note ?? null },
  { path: "occupancy.table_people", kind: "people", label: "Table people", example: "35", description: "Table density × area, rounded up. Blank when the use has no density or the space isn't drawn.", read: (o) => o.tablePeople },
  { path: "occupancy.design_people", kind: "people", label: "Design people", example: "12", description: "The people calculations use: the entered count, else the table's.", read: (o) => o.designPeople },
  { path: "occupancy.comparison", kind: "text", label: "Design against table", example: "Below the table by 23", description: "Whether the design count is the table's, above it, below it, or can't be compared.", read: occupancyRelationLabel },
  { path: "occupancy.basis", kind: "text", label: "People from", example: "Owner's count", description: "Who gave the count, or the table.", read: occupancyBasisLabel },
  { path: "occupancy.justification", kind: "text", label: "Reason for count", example: "Classes are limited to 12", description: "The reason recorded for an entered count, with its reference.", read: (o) => (o.justification === null ? null : `${o.justification}${o.basis?.reference ? ` (${o.basis.reference})` : ""}`) },
  { path: "occupancy.approval", kind: "text", label: "Count approval", example: "Requested, not granted", description: "Where approval of a count below the table stands. It reports what is recorded; it approves nothing.", read: occupancyApprovalLabel },
  { path: "occupancy.note", kind: "text", label: "Occupancy note", example: "35 people by the table.", description: "Both counts, the reason and the approval in one line.", read: (o) => o.statement },
];

const BY_PATH: ReadonlyMap<string, OccupancyColumn> = new Map(OCCUPANCY_COLUMNS.map((c) => [c.path, c]));

/** One occupancy column of an element: undefined when the path isn't one or the element isn't a space; null when it has no value. */
export function occupancyColumnValue(elements: Readonly<Record<string, BimElement>>, elementId: string, path: string): string | number | null | undefined {
  const column = BY_PATH.get(path);
  if (!column) return undefined;
  const o = occupancyOf(elements, elementId);
  return o ? column.read(o) : undefined;
}
