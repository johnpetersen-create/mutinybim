// SPDX-License-Identifier: Apache-2.0
import { checklistGrids, checklistLevels, checklistStages, checklistTemplateProblem, type ChecklistTemplate } from "../../checklists/checklist";
import { fieldProviderRegistry } from "../../fields/providers";
import { PLACEMENT_PLANNED } from "../../fields/providers/placement";
import type { Registry } from "../../registry/types";
import type { ConstructionStageElement } from "../../qto/types";
import type { BimElement, Level } from "../../types";
import type { ScheduleColumnDef, ScheduleDefinitionV2, ScheduleFilter } from "../definition";

/**
 * A checklist on paper (#2286): one row per element the template takes, its
 * tag, type, level, room and the sheet that locates it, then one box column
 * per check to tick and a column for initials and date. An ordinary v2
 * schedule through the existing engine, so it reads the model live, opens in
 * the grid, prints on a sheet and reads back with `documents.scheduleRows`.
 * The elements and their order are the ones `checklist` returns; a value
 * the model doesn't hold prints NO TAG, NO ROOM or NO SHEET, never a blank.
 * A template that names grid locations prints a GRID column too.
 */

export const CHECKLIST_SCHEDULE_TEMPLATE_ID = "checklists.checklist";
/** The box printed in each check column, ticked by hand on paper. */
export const CHECKLIST_BOX = "[   ]";
export const CHECKLIST_NO_TAG = "NO TAG";
export const CHECKLIST_NO_LEVEL = "NO LEVEL";
export const CHECKLIST_NO_ROOM = "NO ROOM";
export const CHECKLIST_NO_SHEET = "NO SHEET";
export const CHECKLIST_NO_GRID = "NO GRID";
/** The id of the schedule column for the template's n-th check (from 1). */
export const checklistItemColumnId = (n: number): string => `check_${n}`;

const or = (id: string, heading: string, path: string, missing: string, widthMm: number): ScheduleColumnDef =>
  ({ id, kind: "formula", heading, expression: `coalesce({${path}}, "${missing}")`, widthMm });

/** A filter no row passes (every element counts 1): an explicit empty list takes nothing. */
const NONE: ScheduleFilter = { path: "count", op: "absent" };

/** The template's schedule definition. Throws with the reason when the template is refused (an unknown class or level). */
export function checklistScheduleDefinition(
  elements: Readonly<Record<string, BimElement>>,
  template: ChecklistTemplate,
  registry: Registry = fieldProviderRegistry(),
): ScheduleDefinitionV2 {
  const refused = checklistTemplateProblem(template, elements, registry);
  if (refused) throw new Error(refused);
  const { filter } = template;
  const classes = filter.classes.map((c) => c.trim());
  const filters: ScheduleFilter[] = [];
  // A mixed source may include parts. Pure non-part schedules have no placement reader.
  if (classes.some((c) => registry.field(c, "placement"))) filters.push({ path: "placement", op: "not_equals", value: PLACEMENT_PLANNED });
  if (filter.families !== undefined) filters.push(filter.families.length ? { path: "family", op: "in", value: filter.families.map((f) => f.trim()) } : NONE);
  if (filter.levels !== undefined) {
    const ids = (checklistLevels(elements, filter.levels) as readonly Level[]).map((l) => l.id);
    filters.push(ids.length ? { path: "level_id", op: "in", value: ids } : NONE);
  }
  // By id, so a renamed stage keeps its checklist.
  if (filter.stages !== undefined) {
    const ids = (checklistStages(elements, filter.stages) as readonly ConstructionStageElement[]).map((st) => st.id);
    filters.push(ids.length ? { path: "construction_stage_id", op: "in", value: ids } : NONE);
  }
  if (filter.grids !== undefined) {
    const names = checklistGrids(elements, filter.grids) as readonly string[];
    filters.push(names.length ? { path: "grid_location", op: "in", value: [...names] } : NONE);
  }
  const items = template.items.map((i) => i.trim());
  return {
    name: template.name.trim(),
    source: { kind: "classes", classes, includeSubclasses: true },
    columns: [
      or("tag", "TAG", "mark", CHECKLIST_NO_TAG, 18),
      or("family", "ELEMENT", "family", "—", 30),
      or("type", "TYPE", "type_name", "—", 24),
      or("level", "LEVEL", "level", CHECKLIST_NO_LEVEL, 16),
      or("room", "ROOM", "room", CHECKLIST_NO_ROOM, 30),
      ...(filter.grids !== undefined ? [or("grid", "GRID", "grid_location", CHECKLIST_NO_GRID, 14)] : []),
      or("sheet", "SHEET", "sheet", CHECKLIST_NO_SHEET, 18),
      ...items.map((item, i): ScheduleColumnDef => ({ id: checklistItemColumnId(i + 1), kind: "formula", heading: item.toUpperCase(), expression: `"${CHECKLIST_BOX}"`, widthMm: 28 })),
      { id: "by", kind: "formula", heading: "INITIALS / DATE", expression: `""`, widthMm: 26 },
    ],
    filters,
    sort: [
      { path: "level", direction: "asc" },
      { path: "room", direction: "asc" },
      { path: "mark", direction: "asc" },
    ],
    groups: [],
    grandTotals: false,
    itemize: true,
    showAutoCount: false,
    presentation: { kind: "list" },
    display: { textSizeMm: 2, emptyText: "NOTHING TO CHECK: NO ELEMENT MATCHES THIS CHECKLIST" },
  };
}
