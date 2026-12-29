// SPDX-License-Identifier: Apache-2.0
import { areaText, asElementId, lengthText, MATERIAL_ID_KEY, materialIn, projectMaterialRecordId, unitSystemOf, type BimElement, type ElementId, type ModelState, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { PackReadDef, PackReadScope } from "@permitzip/bim-pack/runtime";
import { qty, to } from "@permitzip/bim-units";
import { z } from "zod";
import { offsetPoint, roadStationAt, roadStations, type RoadPath } from "./road-geometry";
import { junctionReads, junctionsSolved, liveJunction, readRoadCorner, readRoadJunction, roadCorners, roadJunctions, ROAD_CORNER_KIND, ROAD_JUNCTION_KIND, type JunctionCorner } from "./road-junction-solve";
import { cornersMatch, junctionPartAreaOf } from "./road-junctions";
import { pathOfStrip, readRoadStrip, roadStrips, ROAD_STRIP_KIND, type RoadStrip, type RoadStripUse } from "./road-strips";
import { civilStationText } from "./stationing";

/** What a junction is made of, and how a model's roads join into a network. */

export interface RoadJunctionPart {
  readonly elementId: ElementId;
  readonly name: string;
  readonly corner: JunctionCorner | null;
  readonly use: RoadStripUse | "mouth";
  readonly materialId: string | null;
  readonly materialName: string | null;
  readonly areaM2: number | null;
  readonly depthMm: number | null;
  readonly volumeM3: number | null;
}
export interface RoadJunctionReport {
  readonly junctionId: string;
  readonly name: string;
  readonly throughRoadId: string;
  readonly sideRoadId: string;
  readonly sideEnd: "start" | "end";
  /** Where the centrelines meet. Null, like the figures below, when the junction can't be worked out. */
  readonly at: Vec2 | null;
  readonly throughStationMm: number | null;
  readonly mouthStationMm: number | null;
  readonly angleDeg: number | null;
  readonly mouthGradePct: number | null;
  readonly corners: readonly { readonly corner: JunctionCorner; readonly radiusMm: number; readonly throughStationMm: number; readonly sideStationMm: number }[];
  readonly parts: readonly RoadJunctionPart[];
  readonly problems: readonly string[];
  readonly notChecked: readonly string[];
}
export const JUNCTION_NOT_CHECKED: readonly string[] = [
  "Radii, sight distance and turning vehicles against a road standard. civil.swept_path tests a vehicle's path.",
  "Where water runs across the mouth, curb ramps, crossings, markings and signals.",
];

export function roadJunctionReport(model: ModelState, junctionId: string): RoadJunctionReport | { readonly refused: string } {
  const { elements } = model;
  const j = liveJunction(elements, junctionId);
  if (!j) return { refused: `There's no junction ${junctionId} in this model.` };
  const units = unitSystemOf(model);
  const solved = junctionsSolved(elements, units).get(j.id);
  if (!solved) return { refused: `There's no junction ${junctionId} in this model.` };
  const ok = "refused" in solved ? null : solved;
  const problems: string[] = [];
  if ("refused" in solved) problems.push(`It isn't drawn because ${solved.refused}.`);
  else if (!cornersMatch(elements, j.id, solved)) problems.push("Its corners aren't the curb and sidewalk its roads have now. Lay it out again with replace.");
  const parts = [{ id: j.id, name: `${j.name}, mouth`, corner: null, use: "mouth" as const, depthMm: j.depthMm, values: j.values }, ...roadCorners(elements, j.id)].map((p): RoadJunctionPart => {
    const elementId = asElementId(p.id), el = elements[elementId], area = el ? junctionPartAreaOf(elements, el) : null;
    const stated = p.values?.[MATERIAL_ID_KEY], materialId = typeof stated === "string" ? stated : null;
    return {
      elementId, name: p.name, corner: p.corner, use: p.use, materialId, materialName: materialId === null ? null : materialIn(elements, materialId)?.name ?? null,
      areaM2: area === null ? null : area / 1e6, depthMm: p.depthMm ?? null, volumeM3: area === null || p.depthMm === undefined ? null : (area * p.depthMm) / 1e9,
    };
  });
  const bare = parts.filter((p) => p.materialName === null), thin = parts.filter((p) => p.depthMm === null);
  if (bare.length > 0) problems.push(`No material is known for ${bare.map((p) => p.name).join(", ")}.`);
  if (thin.length > 0) problems.push(`No depth is given for ${thin.map((p) => p.name).join(", ")}, so there's no volume.`);
  return {
    junctionId: j.id, name: j.name, throughRoadId: j.throughRoadId, sideRoadId: j.sideRoadId, sideEnd: j.sideEnd,
    at: ok?.at ?? null, throughStationMm: ok?.throughStationMm ?? null, mouthStationMm: ok?.mouthStationMm ?? null, angleDeg: ok?.angleDeg ?? null, mouthGradePct: ok?.mouthGradePct ?? null,
    corners: ok ? (["left", "right"] as const).map((corner) => { const { radiusMm, throughStationMm, sideStationMm } = ok.corners[corner]; return { corner, radiusMm, throughStationMm, sideStationMm }; }) : [],
    parts, problems, notChecked: JUNCTION_NOT_CHECKED,
  };
}

export interface RoadNetwork {
  /** Junctions, and road ends that join nothing. */
  readonly nodes: readonly { readonly nodeId: string; readonly kind: "junction" | "end"; readonly name: string; readonly x: number; readonly y: number; readonly roadIds: readonly string[] }[];
  /** One stretch of one road between two nodes, by station. */
  readonly edges: readonly { readonly edgeId: string; readonly roadId: string; readonly name: string; readonly fromNode: string; readonly toNode: string; readonly fromStationMm: number; readonly toStationMm: number; readonly lengthM: number }[];
  /** Roads that touch or cross in plan with no junction between them, so their areas may count the same ground twice. */
  readonly unjoined: readonly { readonly roadIds: readonly [string, string]; readonly x: number; readonly y: number; readonly message: string }[];
  /** Roads and junctions left out, and why. */
  readonly notRead: readonly { readonly id: string; readonly message: string }[];
}

type Line = readonly Vec2[];
function crossing(a: Line, b: Line): Vec2 | null {
  const side = (o: Vec2, p: Vec2, q: Vec2): number => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
  for (let i = 1; i < a.length; i++) {
    const p = a[i - 1], q = a[i];
    if (!p || !q) continue;
    for (let k = 1; k < b.length; k++) {
      const r = b[k - 1], s = b[k];
      if (!r || !s || Math.max(p.x, q.x) < Math.min(r.x, s.x) || Math.max(r.x, s.x) < Math.min(p.x, q.x) || Math.max(p.y, q.y) < Math.min(r.y, s.y) || Math.max(r.y, s.y) < Math.min(p.y, q.y)) continue;
      const c = side(p, q, r), d = side(p, q, s);
      if (c * d <= 0 && side(r, s, p) * side(r, s, q) <= 0 && c !== d) return { x: r.x + ((s.x - r.x) * c) / (c - d), y: r.y + ((s.y - r.y) * c) / (c - d) };
    }
  }
  return null;
}

export function roadNetwork(model: ModelState): RoadNetwork {
  const { elements } = model, units: UnitSystem = unitSystemOf(model);
  const notRead: RoadNetwork["notRead"][number][] = [], nodes: RoadNetwork["nodes"][number][] = [], edges: RoadNetwork["edges"][number][] = [];
  const byRoad = new Map<string, RoadStrip[]>();
  for (const s of roadStrips(elements)) byRoad.set(s.roadId, [...(byRoad.get(s.roadId) ?? []), s]);
  const solved = junctionsSolved(elements, units);
  /** Where a side road's lanes stop, so two side roads facing each other across a third don't read as touching. */
  const mouths = roadJunctions(elements).flatMap((j) => { const s = solved.get(j.id); return s && !("refused" in s) ? [{ roadId: j.sideRoadId, end: j.sideEnd, stationMm: s.mouthStationMm }] : []; });
  const roads: { readonly id: string; readonly name: string; readonly path: RoadPath; readonly outline: Line; readonly box: readonly [number, number, number, number]; readonly levelMm: number }[] = [];
  for (const [id, strips] of byRoad) {
    const first = strips[0], path = first && pathOfStrip(elements, first), stations = path && !("problem" in path) ? roadStations(path) : null;
    const lo = mouths.find((m) => m.roadId === id && m.end === "start")?.stationMm, hi = mouths.find((m) => m.roadId === id && m.end === "end")?.stationMm;
    if (!first || !path || "problem" in path || !stations) {
      notRead.push({ id, message: `${first?.roadName ?? id} can't be drawn on its centreline.` });
      continue;
    }
    const reach = (side: "left" | "right"): number => Math.max(0, ...strips.filter((s) => s.side === side).map((s) => s.innerMm + s.widthMm));
    const cut = (at: number | undefined) => { const s = at === undefined ? null : roadStationAt(path, at); return s ? [s] : []; };
    const drawn = [...cut(lo), ...stations.filter((s) => s.stationMm > (lo ?? -Infinity) && s.stationMm < (hi ?? Infinity)), ...cut(hi)];
    const left = drawn.map((s) => offsetPoint(s, reach("left"))), right = drawn.map((s) => offsetPoint(s, -reach("right")));
    const outline = [...left, ...[...right].reverse(), ...left.slice(0, 1)], xs = outline.map((p) => p.x), ys = outline.map((p) => p.y);
    const range = (all: readonly number[]): [number, number] => all.reduce<[number, number]>(([lo, hi], v) => [Math.min(lo, v), Math.max(hi, v)], [Infinity, -Infinity]);
    const [x0, x1] = range(xs), [y0, y1] = range(ys);
    roads.push({ id, name: first.roadName, path, outline, box: [x0, y0, x1, y1], levelMm: path.levelMm });
  }
  const stops = new Map<string, { nodeId: string; stationMm: number }[]>();
  const stop = (road: string, nodeId: string, stationMm: number): void => { stops.set(road, [...(stops.get(road) ?? []), { nodeId, stationMm }]); };
  const joined = new Set<string>();
  const pair = (a: string, b: string): string => [a, b].sort().join("\n");
  for (const j of roadJunctions(elements)) {
    const s = solved.get(j.id), side = roads.find((r) => r.id === j.sideRoadId);
    if (!s || "refused" in s || !side) {
      notRead.push({ id: j.id, message: `${j.name} isn't drawn${s && "refused" in s ? ` because ${s.refused}` : ""}.` });
      continue;
    }
    nodes.push({ nodeId: j.id, kind: "junction", name: j.name, x: s.at.x, y: s.at.y, roadIds: [j.throughRoadId, j.sideRoadId] });
    stop(j.throughRoadId, j.id, s.throughStationMm);
    stop(j.sideRoadId, j.id, j.sideEnd === "end" ? side.path.toMm : side.path.fromMm);
    joined.add(pair(j.throughRoadId, j.sideRoadId));
  }
  for (const r of roads) {
    const at = [...(stops.get(r.id) ?? [])].sort((a, b) => a.stationMm - b.stationMm);
    for (const which of ["start", "end"] as const) {
      const stationMm = which === "start" ? r.path.fromMm : r.path.toMm, near = which === "start" ? at[0] : at.at(-1);
      if (near && Math.abs(near.stationMm - stationMm) < 1) continue;
      const stations = roadStations(r.path), p = which === "start" ? stations?.[0]?.point : stations?.at(-1)?.point;
      if (!p) continue;
      const nodeId = `${r.id}/${which}`;
      nodes.push({ nodeId, kind: "end", name: `${r.name}, ${which}`, x: p.x, y: p.y, roadIds: [r.id] });
      if (which === "start") at.unshift({ nodeId, stationMm });
      else at.push({ nodeId, stationMm });
    }
    for (const [i, b] of at.entries()) {
      const a = at[i - 1];
      if (a) edges.push({ edgeId: `${r.id}/${a.nodeId}>${b.nodeId}`, roadId: r.id, name: r.name, fromNode: a.nodeId, toNode: b.nodeId, fromStationMm: a.stationMm, toStationMm: b.stationMm, lengthM: (b.stationMm - a.stationMm) / 1000 });
    }
  }
  const unjoined: RoadNetwork["unjoined"][number][] = [];
  for (const [i, a] of roads.entries()) {
    for (const b of roads.slice(i + 1)) {
      if (joined.has(pair(a.id, b.id)) || a.box[2] < b.box[0] || b.box[2] < a.box[0] || a.box[3] < b.box[1] || b.box[3] < a.box[1]) continue;
      const at = crossing(a.outline, b.outline);
      if (at) unjoined.push({ roadIds: [a.id, b.id], x: at.x, y: at.y, message: `${[a.name, b.name].sort((p, q) => p.localeCompare(q)).join(" and ")} touch or cross in plan with no junction${a.levelMm === b.levelMm ? "" : ", on different levels"}.` });
    }
  }
  return { nodes, edges, unjoined, notRead };
}

const volumeWords = (m3: number, units: UnitSystem): string => (units === "metric" ? `${m3.toFixed(1)} m³` : `${to(qty("volume", m3, "m3"), "yd3").toFixed(1)} yd³`);
export const ROAD_JUNCTION_SHEET_ID = "civil.road_junction";

export function roadJunctionSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  if (Object.keys(request.options ?? {}).length > 0) return { refused: "A road junction block takes no options." };
  if (!request.subjectId) return { refused: "Place this block on a road junction." };
  const report = roadJunctionReport(model, request.subjectId);
  if ("refused" in report) return report;
  const units = unitSystemOf(model);
  const nameOf = (roadId: string): string => roadStrips(model.elements, roadId)[0]?.roadName ?? roadId;
  const station = (v: number | null): string => (v === null ? "not known" : civilStationText(v, units));
  const edges = roadNetwork(model).edges.filter((e) => e.fromNode === report.junctionId || e.toNode === report.junctionId);
  const materials = report.parts.flatMap((p) => (p.materialId && model.elements[projectMaterialRecordId(p.materialId)] ? [projectMaterialRecordId(p.materialId)] : []));
  return {
    template: ROAD_JUNCTION_SHEET_ID,
    title: `${report.name}: junction`,
    inputs: [{ key: "problems", label: "To sort out", unit: "1", bind: { from: "typed", value: report.problems.length }, basis: report.problems.length === 0 ? "nothing found" : "see below" }],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "Read from", note: "The two roads as they are now. Areas are in plan. The roads' own tables leave out what the junction takes, so adding them counts nothing twice." },
      { section: "Not checked", note: report.notChecked.join(" ") },
    ],
    sections: [
      {
        title: "Where the roads meet", headers: ["What", "Value"],
        rows: [
          ["Through road", nameOf(report.throughRoadId)], ["Station on it", station(report.throughStationMm)], ["Side road", nameOf(report.sideRoadId)], ["Its lanes stop at", station(report.mouthStationMm)],
          ["Angle", report.angleDeg === null ? "not known" : `${report.angleDeg.toFixed(1)}°`],
          ["Grade across the mouth", report.mouthGradePct === null ? "not known" : `${(Math.round(report.mouthGradePct * 10) / 10 + 0).toFixed(1)}% ${report.mouthGradePct < -0.05 ? "down" : report.mouthGradePct > 0.05 ? "up" : ""} into the side road`.replace("-", "").replace("  ", " ")],
          ...report.corners.map((c) => [`Radius, ${c.corner} corner`, lengthText(c.radiusMm, units)]),
        ],
      },
      { title: "Roads joined", headers: ["Road", "From", "To", "Length"], rows: edges.map((e) => [e.name, station(e.fromStationMm), station(e.toStationMm), lengthText(e.lengthM * 1000, units)]) },
      {
        title: "Quantities", headers: ["Part", "Material", "Area", "Volume"],
        rows: report.parts.map((p) => [p.use === "mouth" ? "Mouth paving" : p.name, p.materialName ?? "Not stated", p.areaM2 === null ? "not known" : areaText(p.areaM2 * 1e6, units), p.volumeM3 === null ? "" : volumeWords(p.volumeM3, units)]),
      },
      ...(report.problems.length > 0 ? [{ title: "To sort out", headers: ["No.", "What"], rows: report.problems.map((p, i) => [String(i + 1), p]) }] : []),
    ],
    result: { key: "problems", label: "To sort out" },
    reads: [...new Set<ElementId>([...report.parts.map((p) => p.elementId), ...junctionReads(model.elements, report), ...materials])],
  };
}

export const ROAD_JUNCTION_SHEET: CalcSheetTemplateRow = {
  id: ROAD_JUNCTION_SHEET_ID,
  label: "Road junction",
  discipline: "civil",
  subjectKinds: [ROAD_JUNCTION_KIND],
  build: (model, request) => roadJunctionSheetSpec(model, request),
  // A strip or another junction laid out later changes the stretches between them.
  additionalReads: () => (el: BimElement) => readRoadStrip(el) !== null || readRoadJunction(el) !== null || readRoadCorner(el) !== null,
};

const NEEDS = [ROAD_JUNCTION_KIND, ROAD_CORNER_KIND, ROAD_STRIP_KIND, "component", "level"];
const partial = (scope?: PackReadScope): string | null => {
  const missing = scope?.complete ? [] : NEEDS.filter((kind) => !scope?.holdsAll(kind));
  return missing.length > 0 ? `This needs every ${missing.join(", ")} in the script's reads. Add them to reads.kinds, or use reads: { all: true }.` : null;
};
const junctionInput = z.strictObject({ junctionId: z.string().trim().min(1).max(120) });

export const CIVIL_JUNCTION_REPORT_READ = {
  id: "civil.junction_report",
  label: "Read a road junction's corners, paving, quantities and what is wrong with it",
  run(model: ModelState, input: unknown, scope?: PackReadScope): RoadJunctionReport | { readonly refused: string } {
    const parsed = junctionInput.safeParse(input);
    if (!parsed.success) return { refused: "civil.junction_report takes a junction's id." };
    const missing = partial(scope);
    return missing ? { refused: missing } : roadJunctionReport(model, parsed.data.junctionId);
  },
} satisfies PackReadDef;

export const CIVIL_ROAD_NETWORK_READ = {
  id: "civil.road_network",
  label: "Read how roads join: junctions, the stretches between them, and roads that meet with no junction",
  run(model: ModelState, _input: unknown, scope?: PackReadScope): RoadNetwork | { readonly refused: string } {
    const missing = partial(scope);
    return missing ? { refused: missing } : roadNetwork(model);
  },
} satisfies PackReadDef;
