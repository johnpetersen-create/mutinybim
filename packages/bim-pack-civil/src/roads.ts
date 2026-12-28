// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  asElementId, draftElements, finish, guard, instanceMaterialId, isLiveElement, MATERIAL_ID_KEY, materialIn, packElementRecord, pathPieces, recordsOfKinds, refuse, TrackedReader, unitSystemOf,
  type BimElement, type Component, type ElementId, type ElementKindItem, type ExecuteResult, type ModelState, type PackCommand, type PathPlacement, type PlanGraphic, type UnitSystem, type Vec2,
} from "@permitzip/bim-kernel";
import type { ClassPlanGraphicsRow, PackClass, PackCommandDef } from "@permitzip/bim-pack/runtime";
import { CIVIL_CLASS } from "./ids";
import { CIVIL_MATERIAL } from "./materials";
import { foldStation, offsetPoint, roadPath, roadStationAt, roadStations, ROAD_JOINT_MAX_DEG, selfCrossing, stripAreaMm2, stripBody, stripOutline, type RoadPath, type RoadPathProblem, type StripSection } from "./road-geometry";
import { civilStationText } from "./stationing";

/**
 * Roads. A road is strips (lanes, curbs, sidewalks) laid side by side along one stationed centreline (`civil.alignment`).
 * Each strip is an element of its own, so it has its own material and quantity. It stores where it lies across the road and
 * names its centreline; its body is worked out from the centreline each time, so moving that moves the road.
 */

export const ROAD_STRIP_KIND = "civil.road_strip";
export const CREATE_ALIGNMENT = "civil.create_alignment";
export const LAYOUT_ROAD = "civil.layout_road";

export const ROAD_STRIP_USES = ["lane", "shoulder", "parking", "cycle_lane", "median", "gutter", "curb", "sidewalk", "verge"] as const;
export type RoadStripUse = (typeof ROAD_STRIP_USES)[number];

const USE_LABEL: Readonly<Record<RoadStripUse, string>> = {
  lane: "Lane", shoulder: "Shoulder", parking: "Parking lane", cycle_lane: "Cycle lane", median: "Median", gutter: "Gutter", curb: "Curb", sidewalk: "Sidewalk", verge: "Verge",
};
/** How a strip looks until someone names a material. Its appearance only: a report says the material wasn't named. */
const USE_LOOK: Readonly<Record<RoadStripUse, string>> = {
  lane: CIVIL_MATERIAL.asphaltPaving, shoulder: CIVIL_MATERIAL.asphaltPaving, parking: CIVIL_MATERIAL.asphaltPaving, cycle_lane: CIVIL_MATERIAL.asphaltPaving,
  median: CIVIL_MATERIAL.turfLawn, gutter: CIVIL_MATERIAL.concreteSidewalk, curb: CIVIL_MATERIAL.concreteSidewalk, sidewalk: CIVIL_MATERIAL.concreteSidewalk, verge: CIVIL_MATERIAL.turfLawn,
};
const ROAD_CLASS = { pavement: "civil.road_pavement", curb: "civil.road_curb", verge: "civil.road_verge" } as const;
const classOf = (use: RoadStripUse): string => (use === "curb" ? ROAD_CLASS.curb : use === "verge" || use === "median" ? ROAD_CLASS.verge : ROAD_CLASS.pavement);

const byClass = (id: string) => ({ elementKinds: [ROAD_STRIP_KIND], where: [{ path: "classId", op: "equals" as const, value: id }] });
export const ROAD_CLASSES: readonly PackClass[] = [
  { id: ROAD_CLASS.pavement, label: "Road pavement", discipline: "civil", ifc: { entity: "IfcPavement" }, recognize: byClass(ROAD_CLASS.pavement), description: "A lane, shoulder, parking lane, cycle lane, gutter or sidewalk along a centreline" },
  { id: ROAD_CLASS.curb, label: "Road curb", discipline: "civil", ifc: { entity: "IfcKerb" }, recognize: byClass(ROAD_CLASS.curb), description: "A curb along a centreline" },
  { id: ROAD_CLASS.verge, label: "Road verge or median", discipline: "civil", ifc: { entity: "IfcGeographicElement", predefinedType: "USERDEFINED", objectType: "ROAD_VERGE", exportOnly: true }, recognize: byClass(ROAD_CLASS.verge), description: "A planted verge or median along a centreline" },
];

const id = z.string().trim().min(1).max(120);
const mm = z.number().finite();
/** What one strip stores. Loose, so a field a newer version adds is kept. */
const stripShape = {
  name: id,
  levelId: id,
  roadId: id,
  roadName: id,
  alignmentId: id,
  use: z.enum(ROAD_STRIP_USES),
  side: z.enum(["left", "right"]),
  /** Distance from the centreline to the strip's near edge. */
  innerMm: mm.min(0).max(200_000),
  widthMm: mm.min(10).max(50_000),
  /** Height of the near edge above the centreline, then of the far edge above the near one. */
  innerRiseMm: mm.min(-20_000).max(20_000),
  riseMm: mm.min(-20_000).max(20_000),
  /** Measured straight down. Absent: not stated, drawn as a thin skin and given no volume. */
  depthMm: mm.min(1).max(10_000).optional(),
  fromStationMm: mm.optional(),
  toStationMm: mm.optional(),
};
const storedStrip = z.looseObject({ kind: z.literal(ROAD_STRIP_KIND), id: z.string(), ...stripShape, values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional() });
export type RoadStrip = z.output<typeof storedStrip>;

/** A strip with no depth is drawn this thick. It counts toward no volume. */
const SKIN_MM = 20;

export function readRoadStrip(record: object | undefined): RoadStrip | null {
  const read = storedStrip.safeParse(record);
  return read.success ? read.data : null;
}

export function stripSection(strip: Pick<RoadStrip, "side" | "innerMm" | "widthMm" | "innerRiseMm" | "riseMm">): StripSection {
  const sign = strip.side === "left" ? 1 : -1;
  return { innerOffsetMm: strip.innerMm === 0 ? 0 : sign * strip.innerMm, outerOffsetMm: sign * (strip.innerMm + strip.widthMm), innerRiseMm: strip.innerRiseMm, outerRiseMm: strip.innerRiseMm + strip.riseMm };
}

type Elements = Readonly<Record<string, BimElement>>;

/** The stationed centreline an element is, or null. */
export function alignmentPath(elements: Elements, alignmentId: string): { readonly element: Component; readonly path: PathPlacement; readonly levelMm: number } | null {
  const el = elements[alignmentId];
  if (el?.kind !== "component" || !isLiveElement(el) || el.classId !== CIVIL_CLASS.alignment || el.placement?.kind !== "path") return null;
  const level = elements[el.placement.levelId];
  return level?.kind === "level" ? { element: el, path: el.placement, levelMm: level.elevationMm } : null;
}

/** The centreline a strip follows, cut to its stations, or why it can't be read. */
export function pathOfStrip(elements: Elements, strip: Pick<RoadStrip, "alignmentId" | "fromStationMm" | "toStationMm">): RoadPath | RoadPathProblem | null {
  const found = alignmentPath(elements, strip.alignmentId);
  if (!found) return null;
  return roadPath(found.path, found.levelMm, { ...(strip.fromStationMm !== undefined ? { fromMm: strip.fromStationMm } : {}), ...(strip.toStationMm !== undefined ? { toMm: strip.toStationMm } : {}) });
}

/** What stops a road being drawn on its centreline, in words, or null. */
export function roadPathWords(path: RoadPathProblem | null, alignmentId: string, units: UnitSystem): string {
  if (!path) return `its centreline ${alignmentId} isn't in the model, or isn't a stationed path on a level`;
  const at = civilStationText(path.stationMm, units);
  if (path.problem === "sharp_corner") return `its centreline turns ${Math.abs(path.turnDeg).toFixed(1)} degrees at ${at} with no curve. Give that corner a radius (up to ${ROAD_JOINT_MAX_DEG} degrees needs none)`;
  return path.problem === "off_alignment" ? `${at} is past the end of its centreline` : "it has no length along its centreline";
}

/** What stops one strip being drawn, in words, or null when it is drawn. */
export function stripProblem(elements: Elements, strip: RoadStrip, units: UnitSystem): string | null {
  const path = pathOfStrip(elements, strip);
  if (!path || "problem" in path) return roadPathWords(path, strip.alignmentId, units);
  const { innerOffsetMm, outerOffsetMm } = stripSection(strip);
  const fold = foldStation(path, outerOffsetMm) ?? foldStation(path, innerOffsetMm);
  if (fold !== null) return `the curve at ${civilStationText(fold, units)} is too tight for it, so it would fold over itself`;
  return roadStations(path) ? null : "it needs more sections than one strip can hold. Split the road by station";
}

function drawablePath(el: BimElement, elements: Elements): { readonly strip: RoadStrip; readonly path: RoadPath } | null {
  const strip = readRoadStrip(el);
  if (!strip) return null;
  const path = pathOfStrip(elements, strip);
  if (!path || "problem" in path) return null;
  const { innerOffsetMm, outerOffsetMm } = stripSection(strip);
  return foldStation(path, innerOffsetMm) === null && foldStation(path, outerOffsetMm) === null ? { strip, path } : null;
}

export const ROAD_STRIP_KIND_ROW: ElementKindItem = {
  kind: ROAD_STRIP_KIND,
  label: "Road strip",
  nature: "physical",
  viewCategory: "structure",
  scheduleListing: "stored_order",
  upgrade: { newForOlderPeers: true },
  play: {
    // The strip mesh depends on its path and cross section. Road names and
    // user-supplied identifiers used only for schedules stay in the project.
    fields: [],
    shape(el, ctx) {
      const strip = readRoadStrip(el);
      if (!strip) return null;
      const axis = alignmentPath(ctx.elements, strip.alignmentId);
      if (!axis || axis.element.id !== strip.alignmentId || axis.path.levelId !== strip.levelId) return null;
      // Rebuild the section from validated dimensions and closed choices.
      // Never carry an unrecognized label or an arbitrary reference into a walk.
      const { levelId, alignmentId, use, side, innerMm, widthMm, innerRiseMm, riseMm, depthMm, fromStationMm, toStationMm } = strip;
      return { levelId, alignmentId, use, side, innerMm, widthMm, innerRiseMm, riseMm, depthMm, fromStationMm, toStationMm };
    },
    blank: { name: "Strip", roadName: "Road", roadId: "road" },
  },
  shape: {
    fields: [
      { name: "levelId", form: "text" }, { name: "name", form: "text", authored: true }, { name: "roadId", form: "text" }, { name: "roadName", form: "text", authored: true },
      { name: "alignmentId", form: "id", authored: true }, { name: "use", form: "text", authored: true }, { name: "side", form: "text", authored: true },
      { name: "innerMm", form: "number", authored: true }, { name: "widthMm", form: "number", authored: true }, { name: "innerRiseMm", form: "number", authored: true }, { name: "riseMm", form: "number", authored: true },
      { name: "depthMm", form: "number", optional: true, authored: true },
      { name: "fromStationMm", form: "number", optional: true, authored: true }, { name: "toStationMm", form: "number", optional: true, authored: true },
    ],
    accepts: (record) => readRoadStrip(record) !== null,
  },
  read: (record) => {
    const read = storedStrip.safeParse(record);
    return read.success ? { ok: true } : { ok: false, reason: `This road strip can't be read: ${read.error.issues[0]?.path.join(".") ?? "record"} isn't valid.` };
  },
  tagText: (el) => readRoadStrip(el)?.name ?? null,
  solid: (el, ctx) => {
    const found = drawablePath(el, ctx.elements);
    const body = found && stripBody(found.path, stripSection(found.strip), found.strip.depthMm ?? SKIN_MM);
    if (!found || !body) return null;
    return { form: "mesh", ...body, materialId: instanceMaterialId(el) ?? USE_LOOK[found.strip.use], category: "structure", role: "architecture" };
  },
  planGraphics: (el, ctx) => {
    if (ctx.lookingUp) return [];
    const found = drawablePath(el, ctx.elements);
    const stations = found && roadStations(found.path);
    if (!found || !stations) return null;
    const outline = stripOutline(stations, stripSection(found.strip));
    // The edge on the centreline is left to the centreline's own dashed line.
    const open = found.strip.innerMm === 0;
    return [{ form: "polyline", points: open ? [...outline.slice(stations.length - 1), ...outline.slice(0, 1)] : outline, closed: !open, pen: found.strip.use === "curb" ? "medium" : "thin" }];
  },
};

/** Station ticks are this far apart, in the units plans are stationed in. */
const TICK_MM = { imperial: 100 * 304.8, metric: 20_000 } as const;

const TICK_TEXT_MM = 1.8;

/** A centreline draws itself, dashed, with a tick and its station at each whole station and at both ends. */
export const ALIGNMENT_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: CIVIL_CLASS.alignment,
  label: "Stationed centreline",
  planGraphics: (el, ctx) => {
    if (ctx.lookingUp) return [];
    const found = alignmentPath(ctx.elements, el.id);
    // The drawn line keeps its corners; only a road needs them curved.
    if (!found) return null;
    const pieces = pathPieces(found.path);
    if (pieces.length === 0) return null;
    const metric = ctx.unitSystem === "metric";
    const out: PlanGraphic[] = [];
    for (const p of pieces) {
      if (p.kind === "line") out.push({ form: "line", a: p.from, b: p.to, pen: "thin", dash: "center" });
      else out.push({ form: "arc", center: p.center, radiusMm: p.radiusMm, startDeg: (p.startAngle * 180) / Math.PI, sweepDeg: (p.sweep * 180) / Math.PI, pen: "thin", dash: "center" });
    }
    const road = roadPath(found.path, found.levelMm);
    if ("problem" in road) return out;
    const every = metric ? TICK_MM.metric : TICK_MM.imperial;
    const whole = Array.from({ length: Math.max(0, Math.floor(road.toMm / every + 1e-9) - Math.ceil(road.fromMm / every - 1e-9) + 1) }, (_, i) => (Math.ceil(road.fromMm / every - 1e-9) + i) * every);
    // Text is sized on paper; this is how far it reaches on the ground.
    const text = TICK_TEXT_MM * ctx.scale;
    // A whole station too close to an end would print over it.
    // Labels stand clear of the road's left edge.
    const leftMm = Math.max(0, ...roadStrips(ctx.elements).filter((s) => s.alignmentId === el.id && s.side === "left").map((s) => s.innerMm + s.widthMm));
    const at = [road.fromMm, ...whole.filter((s) => s - road.fromMm > text * 4 && road.toMm - s > text * 4), road.toMm];
    if (at.length > 500) return out;
    for (const stationMm of at) {
      const s = roadStationAt(road, stationMm);
      if (!s) continue;
      const tick = 1.2 * ctx.scale;
      const angle = (Math.atan2(s.left.y, s.left.x) * 180) / Math.PI;
      const readable = angle > 90.01 || angle <= -89.99;
      out.push({ form: "line", a: offsetPoint(s, tick), b: offsetPoint(s, -tick), pen: "thin" });
      out.push({ form: "text", at: offsetPoint(s, leftMm + tick * 1.6), text: civilStationText(stationMm, metric ? "metric" : "imperial").replace(/^STA /, "").replace(/ (m|ft)$/, "").replace(/\.0+$/, ""), heightMm: TICK_TEXT_MM, rotationDeg: readable ? angle + 180 : angle, anchor: readable ? "end" : "start" });
    }
    return out;
  },
};

const point = z.strictObject({ x: mm, y: mm, radiusMm: mm.positive().optional() });
export const createAlignmentSchema = z.strictObject({
  type: z.literal(CREATE_ALIGNMENT),
  id,
  name: id,
  levelId: id,
  points: z.array(point).min(2).max(2000),
  startStationMm: mm.optional(),
  /** Heights above the level, by station. */
  profile: z.array(z.strictObject({ stationMm: mm, elevationMm: mm })).min(1).max(5000).optional(),
});

/** Corner points and their radii as a path of lines and tangent arcs, or the reason they don't make one. */
export function filletedPath(points: readonly { readonly x: number; readonly y: number; readonly radiusMm?: number | undefined }[]): { readonly start: Vec2; readonly segments: PathPlacement["segments"] } | { readonly refused: string } {
  const segments: PathPlacement["segments"][number][] = [];
  const first = points[0], last = points.at(-1);
  if (!first || !last || points.length < 2) return { refused: "A centreline needs two points." };
  if (first.radiusMm !== undefined || last.radiusMm !== undefined) return { refused: "The first and last points can't have a radius. Only a corner between two others can." };
  let at: Vec2 = { x: first.x, y: first.y };
  // What the previous corner's curve already took of the leg into this one.
  let taken = 0;
  for (let i = 1; i < points.length; i++) {
    const p = points[i], prev = points[i - 1], next = points[i + 1];
    if (!p || !prev) continue;
    const leg = Math.hypot(p.x - prev.x, p.y - prev.y);
    if (leg < 1) return { refused: `Points ${i} and ${i + 1} are the same place.` };
    if (!next || p.radiusMm === undefined) {
      if (leg - taken < -0.5) return { refused: `The curve at point ${i} doesn't fit before point ${i + 1}. Use a smaller radius.` };
      if (leg - taken > 0.5) segments.push({ kind: "line", to: { x: p.x, y: p.y } });
      at = { x: p.x, y: p.y };
      taken = 0;
      continue;
    }
    const u = { x: (p.x - prev.x) / leg, y: (p.y - prev.y) / leg };
    const out = Math.hypot(next.x - p.x, next.y - p.y);
    if (out < 1) return { refused: `Points ${i + 1} and ${i + 2} are the same place.` };
    const v = { x: (next.x - p.x) / out, y: (next.y - p.y) / out };
    const turn = Math.atan2(u.x * v.y - u.y * v.x, u.x * v.x + u.y * v.y);
    if (Math.abs(turn) < 1e-6) return { refused: `Point ${i + 1} doesn't turn, so it can't have a radius.` };
    if (Math.abs(turn) > Math.PI - 0.02) return { refused: `Point ${i + 1} turns straight back on itself.` };
    const tangent = p.radiusMm * Math.tan(Math.abs(turn) / 2);
    if (tangent > leg - taken + 0.5 || tangent > out + 0.5) return { refused: `The curve at point ${i + 1} doesn't fit between its neighbours. Use a smaller radius.` };
    const from = { x: p.x - u.x * tangent, y: p.y - u.y * tangent };
    if (Math.hypot(from.x - at.x, from.y - at.y) > 0.5) segments.push({ kind: "line", to: from });
    segments.push({ kind: "arc", to: { x: p.x + v.x * tangent, y: p.y + v.y * tangent }, bulge: Math.tan(turn / 4) });
    at = { x: p.x + v.x * tangent, y: p.y + v.y * tangent };
    taken = tangent;
  }
  return { start: { x: first.x, y: first.y }, segments };
}

const partitionOf = (levelName: string) => ({ level: levelName, zone: "Z1", discipline: "civil" });

function createAlignment(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = createAlignmentSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `This centreline isn't valid: ${parsed.error.issues[0]?.path.join(".") ?? ""} ${parsed.error.issues[0]?.message ?? ""}`.trim());
  const data = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const elementId = asElementId(data.id);
  if (working[elementId]) refuse("invalid_value", `${data.id} is already in the model. Use another id.`, [elementId]);
  const level = reader.get(asElementId(data.levelId));
  if (level.kind !== "level") refuse("invalid_value", `${data.levelId} isn't a level.`, [level.id]);
  const drawn = filletedPath(data.points);
  if ("refused" in drawn) refuse("invalid_value", drawn.refused);
  const profile = data.profile;
  if (profile?.some((p, i) => i > 0 && p.stationMm - (profile[i - 1]?.stationMm ?? 0) < 1)) refuse("invalid_value", "Give the profile's points in order, each at a later station than the one before.");
  const record: Component = {
    id: elementId, kind: "component", version: 0, authoredRev: {}, partition: partitionOf(level.name),
    category: "alignment", typeName: data.name, position: drawn.start, size: { x: 1000, y: 1000 }, rotationDeg: 0, classId: CIVIL_CLASS.alignment,
    placement: { kind: "path", levelId: level.id, start: drawn.start, segments: drawn.segments, ...(data.startStationMm ? { startStationMm: data.startStationMm } : {}), ...(profile ? { profile } : {}), offsetMm: 0, lateral: "center" },
  };
  working[elementId] = record;
  return finish(reader, working, [elementId], [], () => [], { summary: [`Drew centreline ${data.name}.`] });
}

const stripInput = z.strictObject({
  use: stripShape.use,
  name: id.optional(),
  widthMm: stripShape.widthMm,
  /** Fall away from the centreline, %. Negative rises. */
  fallPct: z.number().finite().min(-25).max(25).optional(),
  /** Step up at the near edge (a curb face). Negative steps down. */
  stepMm: mm.min(-1000).max(1000).optional(),
  depthMm: stripShape.depthMm,
  materialId: id.optional(),
});
export const layoutRoadSchema = z.strictObject({
  type: z.literal(LAYOUT_ROAD),
  roadId: id,
  name: id,
  alignmentId: id,
  fromStationMm: mm.optional(),
  toStationMm: mm.optional(),
  /** Outward from the centreline. */
  left: z.array(stripInput).max(20),
  right: z.array(stripInput).max(20),
  replace: z.boolean().optional(),
});
export type LayoutRoadCommand = z.output<typeof layoutRoadSchema>;

const round = (n: number): number => Math.round(n * 1000) / 1000;

/** The strips of one road, live, in the order they lie from the far left to the far right. */
export function roadStrips(elements: Elements, roadId?: string): RoadStrip[] {
  const out: RoadStrip[] = [];
  for (const el of recordsOfKinds(elements, [ROAD_STRIP_KIND])) {
    const strip = isLiveElement(el) ? readRoadStrip(el) : null;
    if (strip && (roadId === undefined || strip.roadId === roadId)) out.push(strip);
  }
  const at = (s: RoadStrip): number => (s.side === "left" ? s.innerMm : -s.innerMm - 0.001);
  return out.sort((a, b) => a.roadId.localeCompare(b.roadId) || at(b) - at(a));
}

function layoutRoad(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = layoutRoadSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `This road isn't valid: ${parsed.error.issues[0]?.path.join(".") ?? ""} ${parsed.error.issues[0]?.message ?? ""}`.trim());
  const data = parsed.data;
  if (data.left.length + data.right.length === 0) refuse("invalid_value", "Give the road at least one strip.");
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const alignmentId = asElementId(data.alignmentId);
  reader.get(alignmentId);
  const found = alignmentPath(model.elements, alignmentId);
  if (!found) refuse("invalid_value", `${data.alignmentId} isn't a stationed centreline. Draw one with civil.alignment, or import one from LandXML.`, [alignmentId]);
  reader.get(found.path.levelId);
  const units = unitSystemOf(model);
  const range = { ...(data.fromStationMm !== undefined ? { fromMm: data.fromStationMm } : {}), ...(data.toStationMm !== undefined ? { toMm: data.toStationMm } : {}) };
  const path = roadPath(found.path, found.levelMm, range);
  if ("problem" in path) refuse("invalid_value", `${data.name} can't be laid out: ${roadPathWords(path, data.alignmentId, units)}.`, [alignmentId]);

  const old = new Map(roadStrips(model.elements, data.roadId).map((s) => [String(s.id), s]));
  if (old.size > 0 && !data.replace) refuse("invalid_value", `${data.name} is already in the model. Pass replace: true to change its strips.`, [...old.keys()].map(asElementId));
  const touched: ElementId[] = [];
  const edges = { left: 0, right: 0 };
  for (const side of ["left", "right"] as const) {
    let rise = 0;
    for (const [i, s] of data[side].entries()) {
      const stripId = asElementId(`${data.roadId}-${side === "left" ? "l" : "r"}${i + 1}`);
      const before = working[stripId];
      if (before && !old.has(stripId)) refuse("invalid_value", `${stripId} is already used by something else. Give the road another id.`, [stripId]);
      if (s.materialId !== undefined && !materialIn(working, s.materialId)) refuse("invalid_value", `There's no material ${s.materialId} in this model or its add-ons.`);
      const innerRiseMm = round(rise + (s.stepMm ?? 0));
      const riseMm = round((-(s.fallPct ?? 0) / 100) * s.widthMm);
      const name = s.name ?? `${USE_LABEL[s.use]}, ${side}`;
      const fields = {
        name, levelId: found.path.levelId, roadId: data.roadId, roadName: data.name, alignmentId, use: s.use, side,
        innerMm: round(edges[side]), widthMm: s.widthMm, innerRiseMm, riseMm,
        ...(s.depthMm !== undefined ? { depthMm: s.depthMm } : {}), ...(data.fromStationMm !== undefined ? { fromStationMm: data.fromStationMm } : {}), ...(data.toStationMm !== undefined ? { toStationMm: data.toStationMm } : {}),
        classId: classOf(s.use),
      };
      const problem = stripProblem(model.elements, { ...fields, kind: ROAD_STRIP_KIND, id: stripId }, units);
      if (problem) refuse("invalid_value", `${data.name} can't be laid out: on ${name}, ${problem}.`, [alignmentId]);
      // What this layout doesn't state goes; anything else on the strip stays.
      const { depthMm: _depth, fromStationMm: _from, toStationMm: _to, values: stated, ...kept } = old.get(stripId) ?? {};
      const { [MATERIAL_ID_KEY]: _material, ...otherValues } = stated ?? {};
      const values = { ...otherValues, ...(s.materialId !== undefined ? { [MATERIAL_ID_KEY]: s.materialId } : {}) };
      working[stripId] = packElementRecord([ROAD_STRIP_KIND_ROW], {
        ...kept, id: stripId, kind: ROAD_STRIP_KIND, version: before?.version ?? 0, authoredRev: before?.authoredRev ?? {}, partition: before?.partition ?? found.element.partition,
        ...fields, ...(Object.keys(values).length > 0 ? { values } : {}),
      });
      touched.push(stripId);
      old.delete(stripId);
      edges[side] += s.widthMm;
      rise = innerRiseMm + riseMm;
    }
  }
  const over = selfCrossing(path, -edges.right, edges.left);
  if (over !== null) refuse("invalid_value", `${data.name} runs over itself near ${civilStationText(over, units)}. Split it by station, or move the centreline.`, [alignmentId]);
  const removedIds = [...old.keys()].map(asElementId);
  for (const gone of removedIds) {
    reader.get(gone);
    delete working[gone];
  }
  return finish(reader, working, touched, [], () => [], { ...(removedIds.length > 0 ? { removedIds } : {}), summary: [`Laid out ${data.name}: ${touched.length} ${touched.length === 1 ? "strip" : "strips"}.`] });
}

export const CREATE_ALIGNMENT_COMMAND: PackCommandDef = { type: CREATE_ALIGNMENT, schema: createAlignmentSchema, execute: (model, command) => guard(() => createAlignment(model, command)) };
export const LAYOUT_ROAD_COMMAND: PackCommandDef = { type: LAYOUT_ROAD, schema: layoutRoadSchema, execute: (model, command) => guard(() => layoutRoad(model, command)) };

/** A strip's plan area in mm², or null when it isn't drawn. */
export function stripAreaOf(elements: Elements, el: BimElement): number | null {
  const found = drawablePath(el, elements);
  return found && stripAreaMm2(found.path, stripSection(found.strip));
}
