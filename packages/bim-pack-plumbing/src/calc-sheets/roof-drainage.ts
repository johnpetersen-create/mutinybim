// SPDX-License-Identifier: Apache-2.0
import { lengthText, pointInOutline, surfaceFaceRow, unitSystemOf, type BimElement, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { reviewRoofDrainage, roofDrainageReads, type RoofDrainRole } from "../drainage/roof-review";

/**
 * `plumbing.roof_drainage` as a live block: one roof's drains, the area each is entered for against the roof as drawn,
 * the overflow, and what doesn't add up. Read from the model each time the sheet draws.
 */
export const ROOF_DRAINAGE_SHEET_ID = "plumbing.roof_drainage";

const OPTIONS = ["scuppers", "drains", "excludeOpenings", "addedSqFt", "rainfallInPerHr", "parapetHeightIn"] as const;
const ROLE: Record<RoofDrainRole, string> = { primary: "Primary", overflow: "Overflow", not_stated: "Not stated" };
/** A block's option holds one value, so a list is written with commas. */
const listOf = (v: unknown): readonly string[] => (typeof v === "string" ? v.split(",").map((x) => x.trim()).filter((x) => x !== "") : []);

export function roofDrainageSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const o = request.options ?? {};
  const unknown = Object.keys(o).filter((k) => !(OPTIONS as readonly string[]).includes(k));
  if (unknown.length > 0) return { refused: `Roof drainage takes ${OPTIONS.join(", ")}; ${unknown.join(", ")} is not an option.` };
  if (!request.subjectId) return { refused: "Place this block on a roof." };
  for (const k of ["scuppers", "drains"] as const) if (o[k] !== undefined && typeof o[k] !== "string") return { refused: `${k} must be ids with commas between.` };
  for (const k of ["addedSqFt", "rainfallInPerHr", "parapetHeightIn"] as const) if (o[k] !== undefined && typeof o[k] !== "number") return { refused: `${k} must be a number.` };
  if (o.excludeOpenings !== undefined && typeof o.excludeOpenings !== "boolean") return { refused: "excludeOpenings must be true or false." };
  const r = reviewRoofDrainage(model, {
    roof: String(request.subjectId),
    ...(o.scuppers !== undefined ? { scuppers: listOf(o.scuppers) } : {}),
    ...(o.drains !== undefined ? { drains: listOf(o.drains) } : {}),
    ...(o.excludeOpenings === true ? { excludeOpenings: true } : {}),
    ...(typeof o.addedSqFt === "number" ? { addedArea: measure("area", o.addedSqFt, "ft2") } : {}),
    ...(typeof o.rainfallInPerHr === "number" ? { rainfallInPerHr: o.rainfallInPerHr } : {}),
    ...(typeof o.parapetHeightIn === "number" ? { parapetHeight: measure("length", o.parapetHeightIn, "in") } : {}),
  });
  if ("refused" in r) return r;

  const units = unitSystemOf(model);
  const metric = units === "metric";
  const area = (a: Measure): number => round(measureIn(a, metric ? "m2" : "ft2"), 1);
  const areaUnit = metric ? "m²" : "sq ft";
  const flow = (f: Measure): string => (metric ? `${round(measureIn(f, "L/s"), 2)} L/s` : `${round(measureIn(f, "gpm"), 1)} gpm`);
  const len = (m: Measure): string => lengthText(measureIn(m, "mm"), units);
  const depth = (m: Measure | null): string => (m === null ? "not known" : m.value > 0 ? len(m) : "none");
  const water = r.standingWater;
  const weight = (m: Measure): string => (metric ? `${round(measureIn(m, "kPa"), 2)} kPa` : `${round(measureIn(m, "psf"), 1)} psf`);
  const typed = (value: number) => ({ from: "typed" as const, value });
  const systemName = (id: string | null): string => { const s = id === null ? undefined : model.elements[id]; return s?.kind === "mep_system" ? s.name : "none"; };
  const roof = model.elements[r.roof];
  return {
    template: ROOF_DRAINAGE_SHEET_ID,
    title: `Roof drainage: ${roof && "mark" in roof && typeof roof.mark === "string" && roof.mark !== "" ? roof.mark : r.roof}`,
    inputs: [
      { key: "roof", label: "Roof, on plan", unit: areaUnit, bind: typed(area(r.roofArea)), basis: o.excludeOpenings === true ? "less its openings" : "openings included" },
      { key: "added", label: "Added for walls above", unit: areaUnit, bind: typed(area(r.addedArea)), basis: "as entered" },
      { key: "primary", label: "Primary drains", unit: areaUnit, bind: typed(area(r.primaryArea)), basis: "entered on the drains" },
      { key: "problems", label: "To sort out", unit: "1", bind: typed(r.problems.length), basis: r.problems.length === 0 ? "nothing found" : "see below" },
    ],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "Flow", note: "Area times the design rainfall: 0.0104 gpm a sq ft for each inch an hour." },
      ...(water.scuppers.length > 0 ? [{ section: "Depth at a scupper", note: "FM Data Sheet 1-54 (Oct 2024), Table 2.4.4.1-2: every drain blocked, scuppers clear. Whether the roof can carry it is a structural question." }] : []),
      { section: "Not checked", note: r.notChecked.join(" ") },
    ],
    sections: [
      ...(r.drains.length > 0 ? [{
        title: "Drains",
        headers: ["Drain", "Role", "Area", "Flow", "System", "Above low"],
        rows: r.drains.map((d) => [
          d.mark, ROLE[d.role], d.area === null ? "not entered" : `${area(d.area)} ${areaUnit}`, d.area === null ? "no area" : d.flow === null ? "no rainfall" : flow(d.flow),
          systemName(d.systemId), d.aboveLowPoint === null ? "not known" : len(d.aboveLowPoint),
        ]),
      }] : []),
      ...(r.overflows.length > 0 ? [{
        title: "Overflow: depth of water when it starts to run",
        headers: ["Mark", "What", "Water at the drain", "Water at the low point"],
        rows: r.overflows.map((x) => [x.mark, x.kind === "drain" ? "Overflow drain" : "Scupper", depth(x.standsAtDrain), depth(x.deepest)]),
      }] : []),
      {
        title: "Water standing with every drain blocked",
        headers: ["Flow", "Depth at the low point", "Weight", "Held by"],
        rows: [[
          water.flow === null ? "not known" : flow(water.flow), water.depth === null ? "not known" : len(water.depth), water.load === null ? "not known" : weight(water.load),
          water.unknown ?? (water.heldBy === "parapet" ? "The parapet" : "The scuppers"),
        ]],
      },
      ...(r.problems.length > 0 ? [{ title: "To sort out", headers: ["No.", "What"], rows: r.problems.map((p, i) => [String(i + 1), p.message]) }] : []),
    ],
    result: { key: "problems", label: "To sort out" },
    reads: roofDrainageReads(model, r),
  };
}

export const ROOF_DRAINAGE_TEMPLATE: CalcSheetTemplateRow = {
  id: ROOF_DRAINAGE_SHEET_ID,
  label: "Roof drainage",
  discipline: "plumbing",
  subjectKinds: ["architecture.roof", "slab"],
  build: (model, request) => roofDrainageSpec(model, request),
  additionalReads(model, { subjectId, options }) {
    // A scupper part put in, moved or resized on the scuppers' walls changes the depth, and it can stand outside the roof.
    const walls = new Set(listOf(options?.scuppers).flatMap((id) => { const el = model.elements[id]; return el?.kind === "opening" ? [el.hostId] : []; }));
    const lines = (el: BimElement): boolean => el.kind === "part" && el.host?.kind === "wall_face" && walls.has(el.host.elementId as ElementId);
    // Watch even a named drain that is missing when the block draws.
    if (typeof options?.drains === "string") {
      const ids = new Set(listOf(options.drains));
      return (el) => ids.has(el.id) || lines(el);
    }
    // Keep only the outline across revisions. A load point's position lives on its host.
    const roof = subjectId && model.elements[subjectId];
    const outline = roof ? surfaceFaceRow(roof.kind)?.footprint(roof, model.elements) : null;
    return (el) => el.kind === "load_point" || lines(el) || (el.kind === "part" && (!outline || pointInOutline(el.position, outline)));
  },
};
