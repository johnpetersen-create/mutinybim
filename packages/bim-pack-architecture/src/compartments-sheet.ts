// SPDX-License-Identifier: Apache-2.0
import { asElementId, isLiveElement, lengthText, slabCutKinds, unitSystemOf, type BimElement, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import { formatRating } from "@permitzip/bim-kernel/rated-routes";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { compartmentReport, type CompartmentBeyond, type CompartmentIssue, type CompartmentOptions, type CompartmentRating } from "./compartments";
import { FIRE_RESISTANCE_RATING } from "./ratings";

/** `architecture.compartments` as a live block: each compartment's rooms, walls, doors and windows, read each time the sheet draws. */
export const COMPARTMENT_SHEET_ID = "architecture.compartments";
const TEXT_KEYS = ["ids", "purpose", "evidenceKey"], HOUR_KEYS = ["wallHours", "openingHours"];

export function compartmentSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const o = request.options ?? {}, keys = [...TEXT_KEYS, ...HOUR_KEYS, "skipOutside"];
  const unknown = Object.keys(o).filter((k) => !keys.includes(k));
  if (unknown.length > 0) return { refused: `The compartment list takes ${keys.join(", ")}; ${unknown.join(", ")} is not an option.` };
  const notText = TEXT_KEYS.filter((k) => o[k] !== undefined && typeof o[k] !== "string");
  if (notText.length > 0) return { refused: `${notText.join(" and ")} must be text.` };
  const text = (k: string): string => { const v = o[k]; return typeof v === "string" ? v.trim() : ""; };
  const ids = [...new Set([...(request.subjectId ? [String(request.subjectId)] : []), ...text("ids").split(",").map((x) => x.trim()).filter((x) => x !== "")])];
  const notHours = HOUR_KEYS.filter((k) => o[k] !== undefined && typeof o[k] !== "number");
  if (notHours.length > 0) return { refused: `${notHours.join(" and ")} must be a number of hours.` };
  if (o.skipOutside !== undefined && typeof o.skipOutside !== "boolean") return { refused: "skipOutside must be true or false." };
  const options: CompartmentOptions = {
    ...(o.skipOutside === true ? { skipOutside: true } : {}),
    ...(ids.length > 0 ? { ids } : {}), ...(text("purpose") ? { purpose: text("purpose") } : {}), ...(text("evidenceKey") ? { evidenceKey: text("evidenceKey") } : {}),
    ...(typeof o.wallHours === "number" ? { wallHours: o.wallHours } : {}), ...(typeof o.openingHours === "number" ? { openingHours: o.openingHours } : {}),
  };
  const report = compartmentReport(model, options);
  if ("refused" in report) return report;
  if (report.compartments.length === 0) return { refused: "There is no compartment in this model. Name one and give it its rooms first." };
  const units = unitSystemOf(model);
  const long = (mm: number): string => lengthText(mm, units);
  const hours = (h: number): string => formatRating(FIRE_RESISTANCE_RATING, h);
  const rating = (r: CompartmentRating): string => (r.hours === null ? "None given" : hours(r.hours));
  const room = (id: string): string => { const s = model.elements[id]; return s?.kind === "space" ? s.number.trim() || s.name.trim() || id : id; };
  const beyond = (b: CompartmentBeyond): string => (b.kind === "nothing_modeled" ? "No room modeled" : b.kind === "room" ? `${b.name} (in none)` : b.name);
  const words = (issue: CompartmentIssue, needed: number | undefined, r: CompartmentRating, gap: number | null): string => {
    switch (issue) {
      case "not_built": return "No wall here";
      case "no_rating": return "No fire rating given";
      case "under_rated": return `${r.hours === null ? "Unrated" : hours(r.hours)}, less than the ${needed === undefined ? "hours" : hours(needed)} you gave`;
      case "stops_short": return gap === null ? "Stops below the floor above" : `Stops ${long(gap)} below the floor above`;
      case "height_unknown": return "Wall height could not be checked along the full length";
      case "no_evidence": return "Rated, but its source isn't given";
      case "open_hole": return "An open hole: nothing fills it";
    }
  };
  const evidence = options.evidenceKey !== undefined;
  const sort = report.compartments.flatMap((c) => [
    ...c.problems.map((p) => [c.name, "Rooms", p.message]),
    ...c.sides.flatMap((s) => [
      ...(s.issues.length > 0 ? [[c.name, s.name, s.issues.map((i) => words(i, options.wallHours, s, s.gapAboveMm)).join(". ")]] : []),
      ...s.openings.flatMap((h) => (h.issues.length > 0 ? [[c.name, `${h.name} in ${s.name}`, h.issues.map((i) => words(i, options.openingHours, h, null)).join(". ")]] : [])),
    ]),
  ]);
  const openings = report.compartments.flatMap((c) => c.sides.flatMap((s) => s.openings.map((h) => [c.name, h.name, s.name, h.issues.includes("open_hole") ? "Open hole" : rating(h), ...(evidence ? [h.evidence ?? "Not given"] : [])])));
  const used = report.compartments.flatMap((c) => c.sides.flatMap((s) => [...(s.elementId ? [s.elementId] : []), ...s.openings.map((h) => h.id), ...s.beyond.flatMap((b) => (b.kind === "nothing_modeled" ? [] : [b.id]))]));
  const typeOf = (id: ElementId): readonly ElementId[] => { const el = model.elements[id]; return el && "typeId" in el && typeof el.typeId === "string" ? [asElementId(el.typeId)] : []; };
  return {
    template: COMPARTMENT_SHEET_ID,
    title: "Compartments",
    inputs: [
      { key: "walls", label: "Walls to have", unit: "1", bind: { from: "typed", value: options.wallHours ?? 0 }, basis: options.wallHours === undefined ? "hours: not given, so not compared" : "hours, as you gave it" },
      { key: "openings", label: "Doors and windows to have", unit: "1", bind: { from: "typed", value: options.openingHours ?? 0 }, basis: options.openingHours === undefined ? "hours: not given, so not compared" : "hours, as you gave it" },
      { key: "problems", label: "To sort out", unit: "1", bind: { from: "typed", value: sort.length }, basis: sort.length === 0 ? "nothing found in what was read" : "see below" },
      ...(options.skipOutside ? [{ key: "outside", label: "Walls with no room beyond", unit: "1", bind: { from: "typed" as const, value: 0 }, basis: "listed, not compared, as you asked" }] : []),
    ],
    lookups: [], steps: [], checks: [],
    citations: [{ section: "Read from", note: "The modeled walls, doors and windows and the ratings typed on them. Not read: floors, ceilings, joints, pipes and ducts through a wall, and what is inside it. This is not a code check." }],
    sections: [
      { title: "Rooms", headers: ["Compartment", "Rooms", "Boundary"], rows: report.compartments.map((c) => [c.name, c.roomIds.map(room).join(", ") || "None", c.sides.length === 0 ? "Not read" : long(c.sides.reduce((sum, s) => sum + s.lengthMm, 0))]) },
      {
        title: "Boundary walls", headers: ["Compartment", "Wall", "Length", "Faces", "Rating", ...(evidence ? ["Source"] : [])],
        rows: report.compartments.flatMap((c) => c.sides.map((s) => [c.name, s.name, long(s.lengthMm), s.beyond.map(beyond).join(", "), s.built === "wall" ? rating(s) : s.built === "line_only" ? "Line, not built" : "Nothing there", ...(evidence ? [s.built === "wall" ? s.evidence ?? "Not given" : "-"] : [])])),
      },
      ...(openings.length > 0 ? [{ title: "Doors, windows and holes", headers: ["Compartment", "Opening", "In wall", "Rating", ...(evidence ? ["Source"] : [])], rows: openings }] : []),
      ...(sort.length > 0 ? [{ title: "To sort out", headers: ["Compartment", "Where", "What"], rows: sort }] : []),
      ...(report.unassignedRoomIds.length > 0 ? [{ title: "Rooms in no compartment", headers: ["Room"], rows: [[report.unassignedRoomIds.map(room).join(", ")]] }] : []),
    ],
    result: { key: "problems", label: "To sort out" },
    reads: [...new Set<ElementId>([...report.compartments.flatMap((c) => [c.id, ...c.roomIds, ...c.problems.flatMap((p) => p.ids)]), ...used, ...used.flatMap(typeOf), ...report.unassignedRoomIds])].filter((id) => model.elements[id] !== undefined),
  };
}

const READ_KINDS: ReadonlySet<string> = new Set(["zone", "space", "space_separator", "wall", "opening", "slab", "level"]);
export const COMPARTMENT_SHEET: CalcSheetTemplateRow = {
  id: COMPARTMENT_SHEET_ID,
  label: "Compartments",
  discipline: "architecture",
  build: (model, request) => compartmentSheetSpec(model, request),
  // A wall, door, room or floor added later has no id to watch yet.
  additionalReads: () => {
    const cuts = slabCutKinds();
    return (el: BimElement) => isLiveElement(el) && (READ_KINDS.has(el.kind) || cuts.includes(el.kind));
  },
};
