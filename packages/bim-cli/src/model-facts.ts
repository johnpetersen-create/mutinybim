import { compareSheetNumbers, elementValues, type ModelState } from "@permitzip/bim-kernel";

/** What a model holds, as `new`, `info`, `run` and `render` say it. */

export function kindCounts(model: ModelState): Record<string, number> {
  const kinds: Record<string, number> = {};
  for (const el of elementValues(model.elements)) if (!("deleted" in el && el.deleted)) kinds[el.kind] = (kinds[el.kind] ?? 0) + 1;
  return kinds;
}

export const countsText = (kinds: Readonly<Record<string, number>>) =>
  Object.entries(kinds)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k, n]) => `${n} ${k}`)
    .join(", ") || "nothing yet";

export function levelsOf(model: ModelState) {
  return elementValues(model.elements)
    .flatMap((el) => (el.kind === "level" ? [{ id: el.id, name: el.name, elevationMm: el.elevationMm }] : []))
    .sort((a, b) => a.elevationMm - b.elevationMm);
}

export function sheetsOf(model: ModelState) {
  return elementValues(model.elements)
    .flatMap((el) => (el.kind === "sheet" && !el.deleted ? [el] : []))
    .sort(compareSheetNumbers)
    .map(({ id, number, title }) => ({ id, number, title }));
}
