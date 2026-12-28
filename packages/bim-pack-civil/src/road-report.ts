// SPDX-License-Identifier: Apache-2.0
import { areaText, asElementId, lengthText, MATERIAL_ID_KEY, materialIn, projectMaterialRecordId, unitSystemOf, type BimElement, type ElementId, type MeasureRuleDef, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { PackReadDef, PackReadScope, RuleDef } from "@permitzip/bim-pack/runtime";
import { qty, to } from "@permitzip/bim-units";
import { z } from "zod";
import { CIVIL_PACK_ID } from "./ids";
import { offsetLengthMm, offsetPoint, roadStationAt, selfCrossing } from "./road-geometry";
import { junctionReads, ROAD_JUNCTION_KIND, readRoadJunction, roadJunctions, stripPieces } from "./road-junction-solve";
import { alignmentPath, pathOfStrip, readRoadStrip, ROAD_STRIP_KIND, roadStrips, stripProblem, stripSection, type RoadStrip, type RoadStripUse } from "./road-strips";
import { stripAreaOf } from "./roads";
import { civilStationText } from "./stationing";

/** What one road is made of and how much of it there is, read from its strips and centreline as they are now. */

type Elements = Readonly<Record<string, BimElement>>;

export interface RoadStripQuantity {
  readonly elementId: ElementId;
  readonly name: string;
  readonly use: RoadStripUse;
  readonly side: "left" | "right";
  readonly widthMm: number;
  /** % down away from the centreline. */
  readonly fallPct: number;
  readonly materialId: string | null;
  readonly materialName: string | null;
  /** Along the strip's middle, in plan. Null when the strip can't be drawn. */
  readonly lengthM: number | null;
  readonly areaM2: number | null;
  readonly depthMm: number | null;
  /** Null when no depth is stated. */
  readonly volumeM3: number | null;
}

export type RoadProblemKind = "not_drawn" | "gap" | "overlap" | "uneven_ends" | "runs_over_itself" | "no_profile" | "profile_short" | "no_material" | "unknown_material" | "no_depth";
export interface RoadProblem {
  readonly problem: RoadProblemKind;
  readonly elementIds: readonly ElementId[];
  readonly message: string;
}

/** One point across the road at a station. Offsets are + left of travel. */
export interface RoadSectionPoint {
  readonly offsetMm: number;
  readonly elevationMm: number;
  readonly x: number;
  readonly y: number;
  readonly elementId: ElementId;
  readonly edge: "near" | "far";
}

export interface RoadReport {
  readonly roadId: string;
  readonly name: string;
  readonly alignmentId: string;
  /** Null when the centreline can't be read. */
  readonly fromStationMm: number | null;
  readonly toStationMm: number | null;
  readonly lengthM: number | null;
  readonly strips: readonly RoadStripQuantity[];
  readonly sections: readonly { readonly stationMm: number; readonly station: string; readonly points: readonly RoadSectionPoint[] }[];
  readonly problems: readonly RoadProblem[];
  readonly notChecked: readonly string[];
}

export const ROAD_NOT_CHECKED: readonly string[] = [
  "Widths, falls, curve radii, sight distance and grades against a road standard.",
  "The ground beside the road. civil.road_network finds roads that meet with no junction.",
  "Vertical curves: grades change at the profile's points.",
];

function joints(strips: readonly RoadStrip[], problems: RoadProblem[], units: "imperial" | "metric"): void {
  const across = strips.map((s) => ({ s, lo: s.side === "left" ? s.innerMm : -s.innerMm - s.widthMm, hi: s.side === "left" ? s.innerMm + s.widthMm : -s.innerMm })).sort((a, b) => a.lo - b.lo || a.hi - b.hi);
  for (const [i, b] of across.entries()) {
    const a = across[i - 1];
    if (!a || Math.abs(b.lo - a.hi) <= 1) continue;
    const gap = b.lo > a.hi;
    problems.push({ problem: gap ? "gap" : "overlap", elementIds: [asElementId(a.s.id), asElementId(b.s.id)], message: `${b.s.name} and ${a.s.name} ${gap ? "are" : "overlap by"} ${lengthText(Math.abs(b.lo - a.hi), units)}${gap ? " apart" : ""}.` });
  }
}

export function roadReport(model: ModelState, input: { readonly roadId: string; readonly stationsMm?: readonly number[] }): RoadReport | { readonly refused: string } {
  const { elements } = model;
  const units = unitSystemOf(model);
  const strips = roadStrips(elements, input.roadId);
  const first = strips[0];
  if (!first) return { refused: `There's no road ${input.roadId} in this model.` };
  const problems: RoadProblem[] = [];
  const quantities = strips.map((strip): RoadStripQuantity => {
    const elementId = asElementId(strip.id);
    const problem = stripProblem(elements, strip, units);
    if (problem) problems.push({ problem: "not_drawn", elementIds: [elementId], message: `${strip.name} isn't drawn: ${problem}.` });
    const el = elements[elementId];
    const area = problem || !el ? null : stripAreaOf(elements, el);
    const stated = strip.values?.[MATERIAL_ID_KEY];
    const materialId = typeof stated === "string" ? stated : null;
    return {
      elementId, name: strip.name, use: strip.use, side: strip.side, widthMm: strip.widthMm, fallPct: (-strip.riseMm / strip.widthMm) * 100,
      materialId, materialName: materialId === null ? null : materialIn(elements, materialId)?.name ?? null,
      lengthM: area === null ? null : area / strip.widthMm / 1000, areaM2: area === null ? null : area / 1e6,
      depthMm: strip.depthMm ?? null, volumeM3: area === null || strip.depthMm === undefined ? null : (area * strip.depthMm) / 1e9,
    };
  });
  joints(strips, problems, units);
  const mixed = strips.filter((s) => s.alignmentId !== first.alignmentId || s.fromStationMm !== first.fromStationMm || s.toStationMm !== first.toStationMm);
  if (mixed.length > 0) problems.push({ problem: "uneven_ends", elementIds: mixed.map((s) => asElementId(s.id)), message: `${mixed.map((s) => s.name).join(", ")} ${mixed.length === 1 ? "doesn't" : "don't"} follow the same stations as ${first.name}.` });

  const path = pathOfStrip(elements, first);
  const road = path && !("problem" in path) ? path : null;
  const profile = road?.path.profile;
  if (road && !profile?.length) problems.push({ problem: "no_profile", elementIds: [asElementId(first.alignmentId)], message: "The centreline has no profile, so the road is drawn flat." });
  const start = profile?.[0]?.stationMm, end = profile?.at(-1)?.stationMm;
  if (road && start !== undefined && end !== undefined && (road.fromMm < start - 1 || road.toMm > end + 1)) problems.push({ problem: "profile_short", elementIds: [asElementId(first.alignmentId)], message: `The profile runs from ${civilStationText(start, units)} to ${civilStationText(end, units)}. Past that the road is drawn flat.` });
  if (road) {
    const offsets = strips.flatMap((s) => { const at = stripSection(s); return [at.innerOffsetMm, at.outerOffsetMm]; });
    const over = selfCrossing(road, Math.min(...offsets), Math.max(...offsets));
    if (over !== null) problems.push({ problem: "runs_over_itself", elementIds: strips.map((s) => asElementId(s.id)), message: `The road runs over itself near ${civilStationText(over, units)}, so its areas count that ground twice.` });
  }
  const listed = (kind: RoadProblemKind, found: readonly RoadStripQuantity[], say: (names: string) => string): void => {
    if (found.length > 0) problems.push({ problem: kind, elementIds: found.map((s) => s.elementId), message: say(found.map((s) => s.name).join(", ")) });
  };
  listed("no_material", quantities.filter((s) => s.materialId === null), (names) => `No material is named for ${names}.`);
  listed("unknown_material", quantities.filter((s) => s.materialId !== null && s.materialName === null), (names) => `The material named for ${names} isn't in the model or its add-ons.`);
  listed("no_depth", quantities.filter((s) => s.depthMm === null), (names) => `No depth is given for ${names}, so there's no volume.`);

  // A cut can reach the end of a road. Sample the same remaining pieces
  // as the drawing and quantities so the strip cannot reappear at that end.
  const pieces = new Map(road && input.stationsMm?.length
    ? strips.map(strip => [strip.id, stripPieces(elements, strip, road)] as const) : []);
  const sections: { stationMm: number; station: string; points: RoadSectionPoint[] }[] = [];
  for (const stationMm of input.stationsMm ?? []) {
    if (!Number.isFinite(stationMm)) return { refused: "Give a finite station in mm." };
    if (mixed.length) return { refused: "Give all strips the same centreline and end stations before cutting a section." };
    if (quantities.some((s) => s.areaM2 === null)) return { refused: "Fix the undrawn strips before cutting a section." };
    const at = road && roadStationAt(road, stationMm);
    if (!at) return { refused: `${civilStationText(stationMm, units)} isn't on ${first.roadName}.` };
    sections.push({
      stationMm, station: civilStationText(stationMm, units),
      points: strips.filter((s) => pieces.get(s.id)?.some(piece => stationMm >= piece.fromMm - 1 && stationMm <= piece.toMm + 1)).flatMap((s) => {
        const c = stripSection(s);
        const edge = (offsetMm: number, rise: number, which: "near" | "far"): RoadSectionPoint => ({ offsetMm, elevationMm: at.z + rise, ...offsetPoint(at, offsetMm), elementId: asElementId(s.id), edge: which });
        const near = edge(c.innerOffsetMm, c.innerRiseMm, "near"), far = edge(c.outerOffsetMm, c.outerRiseMm, "far");
        return s.side === "left" ? [far, near] : [near, far];
      }),
    });
  }
  return {
    roadId: input.roadId, name: first.roadName, alignmentId: first.alignmentId,
    fromStationMm: road?.fromMm ?? null, toStationMm: road?.toMm ?? null, lengthM: road ? offsetLengthMm(road, 0) / 1000 : null,
    strips: quantities, sections, problems, notChecked: ROAD_NOT_CHECKED,
  };
}

export const ROAD_STRIP_MEASURE_RULE: MeasureRuleDef = {
  id: ROAD_STRIP_KIND,
  label: "Road strips",
  kinds: [ROAD_STRIP_KIND],
  measures: [
    { key: "qto.area", kind: "area", unit: "m2", from: "plan area along the centreline, without what a junction takes", label: "Area", primary: true },
    { key: "qto.length", kind: "length", unit: "m", from: "plan length along the strip's middle", label: "Length" },
    { key: "qto.volume", kind: "volume", unit: "m3", from: "plan area times the stated depth", label: "Volume" },
    { key: "qto.count", kind: "count", unit: "ea", from: "one per strip", label: "Count" },
  ],
  measure(el, elements): Readonly<Record<string, number>> {
    const strip = readRoadStrip(el);
    const area = strip && stripAreaOf(elements, el);
    if (!strip || area === null || stripProblem(elements, strip, "metric") !== null) return { "qto.count": 1 };
    return { "qto.area": area / 1e6, "qto.length": area / strip.widthMm / 1000, ...(strip.depthMm !== undefined ? { "qto.volume": (area * strip.depthMm) / 1e9 } : {}), "qto.count": 1 };
  },
  reads(el, elements): readonly string[] {
    const strip = readRoadStrip(el);
    const level = strip && alignmentPath(elements, strip.alignmentId)?.path.levelId;
    // A junction takes part of the strip, and moves with either of its roads.
    const joined = strip ? roadJunctions(elements).filter((j) => j.throughRoadId === strip.roadId || j.sideRoadId === strip.roadId) : [];
    return strip ? [...new Set([strip.alignmentId, ...(level ? [level] : []), ...joined.flatMap((j) => [j.id, ...junctionReads(elements, j)])])].filter((id) => id !== el.id) : [];
  },
};

export const ROAD_NOT_DRAWN_RULE = "civil.road_not_drawn";
/** A strip whose centreline went, moved or bent too tight has no body, so nothing else would show it is missing. */
export const ROAD_LINT_RULES: readonly RuleDef[] = [{
  id: ROAD_NOT_DRAWN_RULE,
  version: 1,
  pack: CIVIL_PACK_ID,
  severity: "error",
  title: "Road strip that can't be drawn on its centreline",
  scope: "element",
  kinds: [ROAD_STRIP_KIND],
  reads: [ROAD_STRIP_KIND, "component", "level"],
  run(ctx, el) {
    const strip = readRoadStrip(el);
    if (!strip) return;
    const elements = ctx.model.elements;
    const why = stripProblem(elements, strip, unitSystemOf(ctx.model));
    if (!why) return;
    const found = alignmentPath(elements, strip.alignmentId);
    const ft = (value: number): number => to(qty("length", value, "mm"), "ft");
    const at = found?.path.start ?? { x: 0, y: 0 };
    ctx.emit({
      rule: ROAD_NOT_DRAWN_RULE, severity: "error", elementIds: [el.id, ...(found ? [found.element.id] : [])],
      at: { level: ctx.levelNameOf(el), x_ft: ft(at.x), y_ft: ft(at.y), z_ft: ft(found?.levelMm ?? 0) },
      message: `${strip.name} of ${strip.roadName} isn't drawn: ${why}.`,
    });
  },
}];

const volumeWords = (m3: number, units: "imperial" | "metric"): string => (units === "metric" ? `${m3.toFixed(1)} m³` : `${to(qty("volume", m3, "m3"), "yd3").toFixed(1)} yd³`);

export const ROAD_QUANTITIES_SHEET_ID = "civil.road_quantities";

export function roadQuantitiesSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const o = request.options ?? {};
  const unknown = Object.keys(o).filter((k) => k !== "road" && k !== "station");
  if (unknown.length > 0) return { refused: `Road quantities takes road and station; ${unknown.join(", ")} is not an option.` };
  if (!request.subjectId) return { refused: "Place this block on a road's centreline." };
  if (o.road !== undefined && typeof o.road !== "string") return { refused: "road is a road's id." };
  if (o.station !== undefined && typeof o.station !== "number") return { refused: "station is a number in mm." };
  const on = [...new Set(roadStrips(model.elements).filter((s) => s.alignmentId === request.subjectId).map((s) => s.roadId))];
  const roadId = o.road ?? (on.length === 1 ? on[0] : undefined);
  if (roadId === undefined || !on.includes(roadId)) return { refused: on.length === 0 ? "No road follows this centreline." : `Name the road: ${on.join(", ")}.` };
  const report = roadReport(model, { roadId, ...(o.station !== undefined ? { stationsMm: [o.station] } : {}) });
  if ("refused" in report) return report;
  const units = unitSystemOf(model);
  const length = (m: number | null): string => (m === null ? "not known" : lengthText(m * 1000, units));
  const level = alignmentPath(model.elements, report.alignmentId)?.path.levelId;
  const materials = report.strips.flatMap((s) => (s.materialId && model.elements[projectMaterialRecordId(s.materialId)] ? [projectMaterialRecordId(s.materialId)] : []));
  const joined = roadJunctions(model.elements).filter((j) => j.throughRoadId === roadId || j.sideRoadId === roadId);
  const cut = report.sections[0];
  // Two strips that meet at one height share a row.
  const edges: { offsetMm: number; elevationMm: number; names: string[] }[] = [];
  const nameById = new Map(report.strips.map((s) => [s.elementId, s.name]));
  for (const { offsetMm, elevationMm, elementId } of cut?.points ?? []) {
    const last = edges.at(-1), name = nameById.get(elementId) ?? "";
    if (last && Math.abs(last.offsetMm - offsetMm) < 0.5 && Math.abs(last.elevationMm - elevationMm) < 0.5) last.names.push(name);
    else edges.push({ offsetMm, elevationMm, names: [name] });
  }
  return {
    template: ROAD_QUANTITIES_SHEET_ID,
    title: `${report.name}: road quantities`,
    inputs: [{ key: "problems", label: "To sort out", unit: "1", bind: { from: "typed", value: report.problems.length }, basis: report.problems.length === 0 ? "nothing found" : "see below" }],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "Read from", note: `The road's strips along its centreline${report.fromStationMm === null || report.toStationMm === null ? "" : `, ${civilStationText(report.fromStationMm, units)} to ${civilStationText(report.toStationMm, units)}`}. Lengths and areas are in plan, without what a junction takes. Volume is that area times the stated depth.` },
      { section: "Not checked", note: report.notChecked.join(" ") },
    ],
    sections: [
      {
        title: "Strips, left to right", headers: ["Strip", "Width", "Fall", "Material", "Length", "Area", "Volume"],
        rows: report.strips.map((s) => [
          s.name, lengthText(s.widthMm, units), `${(Math.round(s.fallPct * 100) / 100 + 0).toString()}%`, s.materialName ?? (s.materialId === null ? "Not stated" : "Not found"),
          length(s.lengthM), s.areaM2 === null ? "not known" : areaText(s.areaM2 * 1e6, units), s.volumeM3 === null ? "" : volumeWords(s.volumeM3, units),
        ]),
      },
      ...(cut ? [{
        title: `Section at ${cut.station}`, headers: ["Offset", "Side", "Elevation", "Edge of"],
        rows: edges.map((p) => [lengthText(Math.abs(p.offsetMm), units), p.offsetMm > 0 ? "left" : p.offsetMm < 0 ? "right" : "centreline", lengthText(p.elevationMm, units), p.names.join(", then ")]),
      }] : []),
      ...(report.problems.length > 0 ? [{ title: "To sort out", headers: ["No.", "What"], rows: report.problems.map((p, i) => [String(i + 1), p.message]) }] : []),
    ],
    result: { key: "problems", label: "To sort out" },
    reads: [...new Set<ElementId>([asElementId(report.alignmentId), ...(level ? [level] : []), ...report.strips.map((s) => s.elementId), ...joined.flatMap((j) => [asElementId(j.id), ...junctionReads(model.elements, j)]), ...materials])],
  };
}

export const ROAD_QUANTITIES_SHEET: CalcSheetTemplateRow = {
  id: ROAD_QUANTITIES_SHEET_ID,
  label: "Road quantities",
  discipline: "civil",
  subjectKinds: ["component"],
  build: (model, request) => roadQuantitiesSheetSpec(model, request),
  // A strip or junction laid out later has no id to watch yet.
  additionalReads: (_model, request) => (el: BimElement) => readRoadStrip(el)?.alignmentId === request.subjectId || readRoadJunction(el) !== null,
};

/** Every road in the model, by id, with the centreline each follows. */
export function roadsIn(elements: Elements): readonly { readonly roadId: string; readonly name: string; readonly alignmentId: string }[] {
  const roads = new Map<string, { roadId: string; name: string; alignmentId: string }>();
  for (const s of roadStrips(elements)) if (!roads.has(s.roadId)) roads.set(s.roadId, { roadId: s.roadId, name: s.roadName, alignmentId: s.alignmentId });
  return [...roads.values()];
}

const reportInput = z.strictObject({ roadId: z.string().trim().min(1).max(120), stationsMm: z.array(z.number().finite()).max(200).optional() });

export const CIVIL_ROAD_REPORT_READ = {
  id: "civil.road_report",
  label: "Read a road's strips, quantities, cross-sections and what is missing",
  run(model: ModelState, input: unknown, scope?: PackReadScope): RoadReport | { readonly refused: string } {
    const parsed = reportInput.safeParse(input);
    if (!parsed.success) return { refused: "civil.road_report takes a road's id and up to 200 stations." };
    const missing = scope?.complete ? [] : [ROAD_STRIP_KIND, ROAD_JUNCTION_KIND, "component", "level"].filter((kind) => !scope?.holdsAll(kind));
    if (missing.length > 0) return { refused: `A road report needs every ${missing.join(", ")} in the script's reads. Add them to reads.kinds, or use reads: { all: true }.` };
    const { roadId, stationsMm } = parsed.data;
    return roadReport(model, { roadId, ...(stationsMm ? { stationsMm } : {}) });
  },
} satisfies PackReadDef;
