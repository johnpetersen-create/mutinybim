// SPDX-License-Identifier: Apache-2.0
import { lengthText, unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
import type { BlockDependencyDef } from "@permitzip/bim-pack/runtime";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { printableCalcText } from "../calc-words";
import { roofFramingOf } from "./roof-framing-from-model";
import { roofCutList, roofSchedule } from "./roof-framing-members";
import { isRoofFraming } from "./roof-framing-settings";

/**
 * `struct.roof_framing_schedule` as a live block about a roof framing set:
 * its member schedule by role and size, its cut list with each piece's pitch,
 * the rafters' seats and heels, its openings, the trusses checked for fit and
 * what the framing reports. Worked out from the framing on every read, so the
 * sheet follows the roof. It sizes nothing.
 */

export const ROOF_FRAMING_SHEET_ID = "struct.roof_framing_schedule";

const pitch = (slope: number) => (slope > 0 ? `${Math.round(slope * 12 * 100) / 100}/12` : "level");
const words = (role: string) => role.replace(/_/g, " ");

export function roofFramingSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  if (!el || !isRoofFraming(el)) return { refused: "Pick a roof framing set for this block." };
  const read = roofFramingOf(model.elements, el, unitSystemOf(model));
  if (!read) return { refused: "Pick a roof framing set for this block." };
  if (read.duplicateOf) return { refused: `${el.id} duplicates roof framing set ${read.duplicateOf} on the same roof and frames nothing.` };
  const schedule = roofSchedule(read.members);
  const cuts = roofCutList(read.members);
  const trusses = read.system === "trusses";
  const state = read.complete ? (read.stale ? "SAVED AND STALE: save it again" : read.saved ? "saved as parts" : trusses ? "trusses checked for fit" : "derived from the roof") : trusses ? "INCOMPLETE: a truss does not fit" : "INCOMPLETE: not every rafter is framed";
  // One row per distinct seat: the rafters' birdsmouths.
  const seats = new Map<string, number>();
  for (const m of read.members) {
    if (!m.bearingMm || m.heelMm === undefined || !m.bearsOn) continue;
    const k = [m.bearsOn[0], words(m.role), m.size, lengthText(m.bearingMm[0], unitSystemOf(model)), lengthText(m.heelMm, unitSystemOf(model)), lengthText(m.overhangMm ?? 0, unitSystemOf(model))].join("|");
    seats.set(k, (seats.get(k) ?? 0) + 1);
  }
  return {
    template: ROOF_FRAMING_SHEET_ID,
    title: `Roof framing ${el.id}${read.roofId ? ` of ${read.roofId}` : ""}: ${state}`,
    inputs: [
      { key: "members", label: "Members", unit: "1", bind: { from: "typed", value: read.members.length }, basis: trusses ? "trusses: none framed here" : "worked out from the roof's planes, its holes and the stated supports" },
      { key: "pieces", label: "Pieces to cut", unit: "1", bind: { from: "typed", value: cuts.reduce((a, c) => a + c.count, 0) }, basis: "one per ply" },
      { key: "trusses", label: "Trusses checked", unit: "1", bind: { from: "typed", value: read.trusses.length }, basis: "placed truss parts listed on the framing" },
    ],
    lookups: [], steps: [], checks: [],
    citations: [{ section: "Framing layout only", note: "Nothing on this schedule is sized or checked for strength, and no truss is designed here. Member designs are separate blocks; trusses are designed by their supplier." }],
    sections: [
      { title: "Roof planes", headers: ["Plane", "Pitch", "Uphill (deg)"], rows: read.facets.map((f) => [f.id, pitch(f.slope), String(f.uphillDeg)]) },
      { title: "Member schedule", headers: ["Role", "Size", "Count", "Total length"], rows: schedule.map((r) => [words(r.role), r.size, String(r.count), lengthText(r.totalLengthMm, unitSystemOf(model))]) },
      { title: unitSystemOf(model) === "metric" ? "Cut list (to the nearest millimetre)" : "Cut list (to the nearest 1/8 in.)", headers: ["Size", "Role", "Length", "Pitch", "Count"], rows: cuts.map((c) => [c.size, words(c.role), lengthText(c.lengthMm, unitSystemOf(model)), pitch(c.slope), String(c.count)]) },
      { title: "Seats (birdsmouth at the low bearing)", headers: ["On", "Role", "Size", "Seat", "Heel", "Overhang", "Count"], rows: [...seats].map(([k, n]) => [...k.split("|"), String(n)]) },
      { title: "Openings", headers: ["Hole", "Header plies", "Trimmer plies"], rows: read.openings.map((o) => [o.id, String(o.headerPlies), String(o.trimmerPlies)]) },
      ...(trusses ? [{ title: "Trusses (designed by their supplier)", headers: ["Part", "Mark", "Span", "Plies", "Bearings", "Supplier"], rows: read.trusses.map((t) => [t.partId, t.mark, lengthText(t.spanMm, unitSystemOf(model)), String(t.plies), t.bearings.map((b) => `${b.id}: ${b.on ?? "none"}`).join(", "), t.supplier ?? "not stated"]) }] : []),
      ...(read.findings.length ? [{ title: "Reported by the framing", headers: ["Severity", "Finding"], rows: read.findings.slice(0, 30).map((f) => [f.severity, printableCalcText(f.message)]) }] : []),
    ],
    result: { key: "members", label: "Framing members (layout only; not designed)" },
  };
}

export const ROOF_FRAMING_SHEET: CalcSheetTemplateRow = {
  id: ROOF_FRAMING_SHEET_ID,
  label: "Wood roof framing schedule and cut list (layout, not a design)",
  discipline: "structure",
  subjectKinds: ["component"],
  build: (model, request) => roofFramingSheetSpec(model, request),
};

/** The schedule follows the roof, its walls, the listed trusses and the framing's settings. */
export const ROOF_FRAMING_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: ROOF_FRAMING_SHEET_ID,
  collect(elements, id, out) {
    const el = elements[id];
    if (!el || !isRoofFraming(el)) return false;
    out.add(el.id);
    for (const dep of roofFramingOf(elements, el)?.dependsOn ?? []) if (elements[dep]) out.add(elements[dep].id);
    return true;
  },
};
