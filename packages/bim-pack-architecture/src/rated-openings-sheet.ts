// SPDX-License-Identifier: Apache-2.0
import { asElementId, elementLevel, elementsOfKind, hostedIds, lengthText, unitSystemOf, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { ratedOpenings, ratingWords, wallsOn, type RatedOpening, type RatedOpeningsRow } from "./rated-openings";

/**
 * `architecture.rated_openings` as a live block: the openings in one level's fire-rated walls against the ratings in
 * its options. Read from the model each time the sheet draws.
 */
export const RATED_OPENINGS_SHEET_ID = "architecture.rated_openings";

const OPTIONS = ["source", "rows", "maxWidthPercent", "phaseId", "phaseFilterId"];
const KIND: Record<RatedOpening["kind"], string> = { door: "Door", window: "Window", open: "Open" };
const STATUS: Record<RatedOpening["status"], string> = { enough: "Enough", short: "Short", not_allowed: "Not allowed", not_known: "Not known" };
const ROWS_REFUSED = "rows is text like 1 hr/45 min/45 min; 2 hr/90 min/not allowed. Each row is a wall's rating, then a door's and a window's.";

export function ratedOpeningsSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const o = request.options ?? {};
  const unknown = Object.keys(o).filter((k) => !OPTIONS.includes(k));
  if (unknown.length > 0) return { refused: `Rated openings takes ${OPTIONS.join(", ")}; ${unknown.join(", ")} is not an option.` };
  if (!request.subjectId) return { refused: "Place this block on a level." };
  if (typeof o.source !== "string" || typeof o.rows !== "string") return { refused: `Give source and rows. ${ROWS_REFUSED}` };
  if (o.maxWidthPercent !== undefined && typeof o.maxWidthPercent !== "number") return { refused: "maxWidthPercent must be a number." };
  if (o.phaseId !== undefined && typeof o.phaseId !== "string") return { refused: "phaseId must be text." };
  if (o.phaseFilterId !== undefined && typeof o.phaseFilterId !== "string") return { refused: "phaseFilterId must be text." };
  const rows: RatedOpeningsRow[] = [];
  for (const text of o.rows.split(";").map((t) => t.trim()).filter(Boolean)) {
    // "1-1/2 hr" has a slash of its own, so only a slash after a unit or a word ends a part.
    const [wall = "", door, window, more] = text.split(/(?<=[a-z])\s*\//i).map((t) => t.trim());
    if (wall === "" || door === undefined || more !== undefined) return { refused: ROWS_REFUSED };
    rows.push({ wall, door, ...(window === undefined ? {} : { window }) });
  }
  const r = ratedOpenings(model.elements, {
    levelId: String(request.subjectId), source: o.source, rows,
    ...(o.maxWidthPercent === undefined ? {} : { maxWidthPercent: o.maxWidthPercent }),
    ...(o.phaseId === undefined ? {} : { phaseId: o.phaseId }),
    ...(o.phaseFilterId === undefined ? {} : { phaseFilterId: o.phaseFilterId }),
  });
  if ("refused" in r) return r;

  const { elements } = model;
  const typeOf = (id: string): ElementId[] => {
    const el = elements[id];
    return el && "typeId" in el && typeof el.typeId === "string" ? [asElementId(el.typeId)] : [];
  };
  const level = elements[r.levelId];
  const names = new Map(r.walls.map((w) => [w.id, w.name]));
  const len = (mm: number): string => lengthText(mm, unitSystemOf(model));
  // Every wall on the level, rated or not: one that gains a rating belongs in the table.
  const walls = wallsOn(elements, r.levelId).map((w) => w.id);
  // A phase reordering or a filter edit can bring hidden work into this table.
  const phaseReads = r.phase ? elementsOfKind(elements, "organization")
    .filter((el) => el.entry.type === "phase" || el.id === r.phase?.filterId).map((el) => el.id) : [];
  const watched = [...walls, ...walls.flatMap((id) => [...hostedIds(elements, id)].map(asElementId))];
  return {
    template: RATED_OPENINGS_SHEET_ID,
    title: `${level?.kind === "level" ? level.name : r.levelId}: openings in rated walls`,
    inputs: [{ key: "problems", label: "To sort out", unit: "1", bind: { from: "typed", value: r.problems.length }, basis: r.problems.length === 0 ? "nothing found" : "see below" }],
    lookups: [], steps: [], checks: [],
    citations: [
      ...(r.phase ? [{ section: "Phase", note: `${r.phase.name} (${r.phase.filterName})` }] : []),
      { section: "Ratings", note: `${r.source}, as entered.` },
      { section: "Not checked", note: r.notChecked.join(" ") },
    ],
    sections: [
      {
        title: "Openings",
        headers: ["Mark", "Kind", "Wall", "Wall rating", "Needed", "Rated", "Result"],
        rows: r.openings.length > 0
          ? r.openings.map((x) => [x.mark, KIND[x.kind], names.get(x.wallId) ?? x.wallId, ratingWords(x.wallHours), x.neededHours === null ? "" : ratingWords(x.neededHours), x.hours === null ? "none" : ratingWords(x.hours), STATUS[x.status]])
          : [["none", "", "", "", "", "", ""]],
      },
      {
        title: "Rated walls",
        headers: ["Wall", "Rating", "Length", "Openings", "Share"],
        rows: r.walls.length > 0 ? r.walls.map((w) => [w.name, ratingWords(w.hours), len(w.lengthMm), len(w.openingsMm), w.lengthMm > 0 ? `${((w.openingsMm / w.lengthMm) * 100).toFixed(1)}%` : ""]) : [["none", "", "", "", ""]],
      },
      ...(r.problems.length > 0 ? [{ title: "To sort out", headers: ["No.", "What"], rows: r.problems.map((p, i) => [String(i + 1), p.message]) }] : []),
    ],
    result: { key: "problems", label: "To sort out" },
    reads: [...new Set<ElementId>([r.levelId, ...phaseReads, ...watched, ...watched.flatMap(typeOf)])],
  };
}

export const RATED_OPENINGS_SHEET: CalcSheetTemplateRow = {
  id: RATED_OPENINGS_SHEET_ID,
  label: "Openings in rated walls",
  discipline: "architecture",
  subjectKinds: ["level"],
  build: (model, request) => ratedOpeningsSheetSpec(model, request),
  // A wall or opening added to the level has no id to watch yet.
  additionalReads: (model, request) => (el) =>
    ((el.kind === "wall" || el.kind === "opening") && elementLevel(model.elements, el)?.id === request.subjectId)
    || (request.options?.phaseId !== undefined && el.kind === "organization" && (el.entry.type === "phase" || el.id === (request.options.phaseFilterId ?? "pf-complete"))),
};
