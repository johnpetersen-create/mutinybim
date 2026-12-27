import type { ElementId, Sheet } from "../types";

/** A view can have only one live placement. Older sheets can still list it
 * after its viewport was deleted, so the viewport alone cannot identify every
 * affected sheet. Return only changed records for tracked reads and undo. */
export function sheetsWithoutViews(sheets: readonly Sheet[], ids: ReadonlySet<ElementId>, except?: ElementId): Sheet[] {
  const updates: Sheet[] = [];
  for (const sheet of sheets) {
    if (sheet.id === except || !sheet.viewIds.some((id) => ids.has(id))) continue;
    updates.push({ ...sheet, viewIds: sheet.viewIds.filter((id) => !ids.has(id)) });
  }
  return updates;
}
