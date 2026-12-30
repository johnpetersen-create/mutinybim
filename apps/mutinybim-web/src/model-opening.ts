import { isBranchId } from "@permitzip/bim-kernel";

// A migrated project may keep its active drawings on an unmerged branch.
// Accept only identifiers, never an arbitrary redirect destination.
export function openingSheet(id: string, entries = process.env.MUTINYBIM_WEB_OPENING_SHEET ?? "") {
  const entry = entries.split(",").find(row => row.startsWith(id + ":"));
  if (!entry) return null;
  const [model, branch, sheet, ...extra] = entry.split(":");
  if (model !== id || extra.length || !branch || !sheet || !isBranchId(branch) || !/^[a-zA-Z0-9._-]{1,64}$/.test(sheet)) return null;
  return { branch, sheet };
}

/** The destination after the host has admitted the reader to the configured copy. */
export function openHref(id: string, entries?: string) {
  const target = openingSheet(id, entries);
  const copy = target && target.branch !== "main" ? `branch=${target.branch}&` : "";
  const view = !target || target.sheet === "level" ? "plan" : target.sheet === "ifc" ? "3d&opening=1" : `sheet&sheet=${target.sheet}`;
  return `/m/${id}?${copy}view=${view}`;
}

/** The models list must neither open every model nor disclose a private copy's identifiers. */
export function cardHref(id: string) {
  const target = openingSheet(id);
  return target && target.branch !== "main" ? `/m/${id}?opening=1` : openHref(id);
}
