// SPDX-License-Identifier: Apache-2.0
import { asElementId, isLiveElement, lengthText, unitSystemOf, type BimElement, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import { formatRating } from "@permitzip/bim-kernel/rated-routes";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { ratedCrossings, type RatedCrossing, type RatedCrossingOptions } from "./rated-crossings";
import { FIRE_RESISTANCE_RATING } from "./ratings";

/** `architecture.rated_crossings` as a live block: what goes through each fire-rated wall and floor, and the firestop note given for it. */
export const RATED_CROSSING_SHEET_ID = "architecture.rated_crossings";
const KEYS = ["hostIds", "evidenceKey"];

export function ratedCrossingSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const o = request.options ?? {};
  const unknown = Object.keys(o).filter((k) => !KEYS.includes(k));
  if (unknown.length > 0) return { refused: `The list of rated crossings takes ${KEYS.join(" and ")}; ${unknown.join(", ")} is not an option.` };
  const notText = KEYS.filter((k) => o[k] !== undefined && typeof o[k] !== "string");
  if (notText.length > 0) return { refused: `${notText.join(" and ")} must be text.` };
  const text = (k: string): string => { const v = o[k]; return typeof v === "string" ? v.trim() : ""; };
  const hostIds = [...new Set([...(request.subjectId ? [String(request.subjectId)] : []), ...text("hostIds").split(",").map((x) => x.trim()).filter((x) => x !== "")])];
  const options: RatedCrossingOptions = { ...(hostIds.length > 0 ? { hostIds } : {}), ...(text("evidenceKey") ? { evidenceKey: text("evidenceKey") } : {}) };
  const report = ratedCrossings(model, options);
  if ("refused" in report) return report;
  if (report.ratedCount === 0) return { refused: "No wall or floor in this model has a fire rating." };
  const units = unitSystemOf(model), asked = options.evidenceKey !== undefined;
  const long = (mm: number): string => lengthText(mm, units);
  const DOMAIN: Readonly<Record<string, string>> = { pipe: "Pipe", duct: "Duct", conduit: "Conduit", profile: "Tray or busway" };
  const what = (c: RatedCrossing): string => `${DOMAIN[c.domain] ?? c.domain} ${c.size}${c.insulated ? ", insulated" : ""}${c.system ? `, ${c.system}` : ""}`;
  const hole = (c: RatedCrossing): string => {
    if (!c.opening) return "No hole modeled";
    if (c.opening.spaceMm === null) return c.opening.filled ? "Filled opening, clearance not checked" : "Hole, clearance not checked";
    const space = c.opening.spaceMm < 0 ? `too small by ${long(-c.opening.spaceMm)}` : `${long(c.opening.spaceMm)} around it`;
    return c.opening.filled ? `Through a door, window or part, ${space}` : c.opening.spaceMm < 0 ? `Hole ${space}` : `Hole with ${space}`;
  };
  const way = (c: RatedCrossing): string => (c.way === "through" ? "" : c.way === "inside" ? "Ends or runs inside. " : "Cuts into its edge. ");
  const all = report.hosts.flatMap((h) => h.crossings);
  const missing = all.filter((c) => c.status === "missing").length;
  const nameOf = (id: ElementId): string => report.hosts.find((h) => h.id === id)?.name ?? id;
  const used = report.hosts.flatMap((h) => [h.id, ...h.crossings.flatMap((c) => [c.runId, ...(c.opening?.id ? [c.opening.id] : [])])]);
  const typeOf = (id: ElementId): readonly ElementId[] => { const el = model.elements[id]; return el && "typeId" in el && typeof el.typeId === "string" ? [asElementId(el.typeId)] : []; };
  const sort = [
    ...report.sharedNotes.map((s) => [s.hostIds.map(nameOf).join(", "), `One note on ${s.runId} stands for ${s.hostIds.length} walls or floors. Check it covers each.`]),
    ...report.hosts.flatMap((h) => { const n = h.crossings.filter((c) => c.opening && c.opening.spaceMm !== null && c.opening.spaceMm < 0).length; return n > 0 ? [[h.name, `${n} ${n === 1 ? "hole is" : "holes are"} too small for what goes through.`]] : []; }),
    ...(report.notRead.length > 0 ? [["Not read", `${report.notRead.length}: ${report.notRead.slice(0, 3).map((n) => n.id).join(", ")}${report.notRead.length > 3 ? " and more" : ""}. ${[...new Set(report.notRead.map((n) => n.reason))].join(" ")}`]] : []),
  ];
  return {
    template: RATED_CROSSING_SHEET_ID,
    title: "Rated crossings",
    inputs: [
      { key: "rated", label: "Rated walls and floors read", unit: "1", bind: { from: "typed", value: report.ratedCount }, basis: `${report.hosts.length} with something through them` },
      { key: "all", label: "Crossings", unit: "1", bind: { from: "typed", value: report.count }, basis: "pipes, ducts, conduit and tray" },
      { key: "missing", label: "With no firestop note", unit: "1", bind: { from: "typed", value: asked ? missing : report.count }, basis: asked ? "nothing is typed for them" : "not looked for: no parameter was named" },
    ],
    lookups: [], steps: [], checks: [],
    citations: [{ section: "Read from", note: "The modeled runs, and the ratings and notes typed in the model. A note isn't checked against any listing. Not read: fittings, electrical boxes, joints, linked models, and walls or floors with no rating typed." }],
    sections: [
      ...(all.length > 0 ? [{
        title: "What goes through", headers: ["Wall or floor", "Rating", "What", "Modeled hole", "Firestop note"],
        rows: report.hosts.flatMap((h) => h.crossings.map((c) => [h.name, formatRating(FIRE_RESISTANCE_RATING, h.hours), what(c), `${way(c)}${hole(c)}`, c.status === "documented" ? c.evidence ?? "" : c.status === "missing" ? "None given" : "Not looked for"])),
      }] : []),
      ...(sort.length > 0 ? [{ title: "To sort out", headers: ["Where", "What"], rows: sort }] : []),
    ],
    result: { key: "missing", label: "With no firestop note" },
    reads: [...new Set<ElementId>([...used, ...used.flatMap(typeOf), ...(hostIds.map(asElementId))])].filter((id) => model.elements[id] !== undefined),
  };
}

const READ_KINDS: ReadonlySet<string> = new Set(["wall", "slab", "opening", "run_segment", "level"]);
export const RATED_CROSSING_SHEET: CalcSheetTemplateRow = {
  id: RATED_CROSSING_SHEET_ID,
  label: "Rated crossings",
  discipline: "architecture",
  build: (model, request) => ratedCrossingSheetSpec(model, request),
  // A run, hole or rated wall added later has no id to watch yet.
  additionalReads: () => (el: BimElement) => isLiveElement(el) && READ_KINDS.has(el.kind),
};
