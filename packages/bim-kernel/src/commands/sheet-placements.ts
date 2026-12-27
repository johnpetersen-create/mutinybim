import type { ElementId, Sheet } from "../types";

/** Sheets with some views taken off their lists. `gone` says which views each
 * sheet loses. Older sheets can still list a view after its viewport was
 * deleted, so the viewport alone cannot identify every affected sheet. Return
 * only changed records for tracked reads and undo. */
export function sheetsWithoutViews(sheets: readonly Sheet[], gone: (sheetId: ElementId) => ReadonlySet<ElementId>): Sheet[] {
  const updates: Sheet[] = [];
  for (const sheet of sheets) {
    const ids = gone(sheet.id);
    if (!sheet.viewIds.some((id) => ids.has(id))) continue;
    updates.push({ ...sheet, viewIds: sheet.viewIds.filter((id) => !ids.has(id)) });
  }
  return updates;
}

/** For a sheet that loses none. */
export const NO_VIEWS: ReadonlySet<ElementId> = new Set();
