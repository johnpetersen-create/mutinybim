// SPDX-License-Identifier: Apache-2.0
/**
 * The wall faces a room shows, each with its finish material and its area before and after openings.
 *
 * A face is one edge of a room found from its walls, so it runs along the finished face, corner to corner. It is as high
 * as the wall's own body, cut off at the room's floor and at a ceiling only where the model states one. It never uses
 * the next storey or a usual ceiling height. What the model can't say is listed, not assumed. Nothing is drawn or stored.
 */
import { ceilingsAlong, ceilingsAt, type CeilingHeightAt } from "../ceilings/ceiling-index";
import { signedPolygonArea } from "../drawing/polygon-clip";
import { elementTypeValue } from "../elements/types";
import { levelOf } from "../fields/providers/level-room";
import { hostVoidsOf } from "../hosting/voids";
import type { HostVoid } from "../hosting/contract";
import { MATERIAL_EXTERIOR_SIDE_KEY } from "../materials/contract";
import { traceWallFaceMaterials, type FaceMaterialSource, type TracedFaceMaterial } from "../materials/registry";
import { areaConvexPieces, convexIntersection } from "../placement/area-pieces";
import { sampleWallProfileMm, wallPointTopMm, wallProfileCoversBand, wallProfileStretch } from "../placement/wall-span";
import { boundaryFactsIn } from "../spaces/boundary-facts";
import type { BoundaryRef, Space } from "../spaces/types";
import type { BimElement, ElementId, ModelState, Vec2, Wall } from "../types";
import { hostedIds } from "./hosted";

type Elements = Readonly<Record<string, BimElement>>;

export interface RoomFaceMaterial {
  readonly materialId: string;
  readonly name: string;
  readonly source: FaceMaterialSource;
}

export type RoomFaceMaterialProblem =
  /** Neither the wall nor its type states one. */
  | "none_assigned"
  /** The wall's faces differ, and nothing says which side is its exterior (`material.exterior_side`). */
  | "side_not_stated"
  /** It names a material or layer set that isn't in the model or its add-ons. */
  | "unknown_material"
  /** The bare end of a wall whose faces differ: neither face's material covers it. */
  | "wall_end";

/** What set the top of the measured face. `wall`: its own top. */
export type RoomFaceHeightSource = "wall" | "ceiling_element" | "room_ceiling_height";

export interface RoomFaceOpening {
  readonly elementId: ElementId;
  /** What it cuts from this face, m². Overlapping openings each show their own, but come off the total once. */
  readonly areaM2: number;
}

export interface RoomWallFace {
  readonly wallId: ElementId;
  /** The wall's side the room is on, looking from its start to its end. `end`: a bare end of the wall. */
  readonly side: "left" | "right" | "end";
  readonly start: Vec2;
  readonly end: Vec2;
  readonly lengthMm: number;
  /** `grossM2` over `lengthMm`: the height, where the face is level. */
  readonly heightMm: number;
  /** Lowest and highest points of the face, mm above the room's level. */
  readonly bottomMm: number;
  readonly topMm: number;
  readonly heightSource: RoomFaceHeightSource;
  /** The ceiling that sets the top. */
  readonly ceilingId?: ElementId;
  /** Null when it can't be told. `materialProblem` then says why. */
  readonly material: RoomFaceMaterial | null;
  readonly materialProblem?: RoomFaceMaterialProblem;
  /** With `side_not_stated` or `wall_end`: the two it could be. With `unknown_material`: the reference that isn't registered. */
  readonly candidates?: readonly string[];
  readonly grossM2: number;
  readonly openings: readonly RoomFaceOpening[];
  /** `grossM2` less `netM2`. Null when an opening on this wall can't be placed. */
  readonly openingsM2: number | null;
  readonly netM2: number | null;
  /** Openings on this wall whose size or place isn't known. */
  readonly unplacedOpenings?: readonly ElementId[];
}

export type RoomFaceNotMeasured =
  | "missing_element"
  /** Something other than a wall bounds the room here. */
  | "not_a_wall"
  | "no_wall_height"
  /** The wall stops at or below the floor, or starts above the ceiling. */
  | "outside_room_height"
  | "sloped_ceiling"
  /** Ceilings of different heights, or a ceiling over only part of the edge. */
  | "ceiling_varies";

export interface RoomFinishTotal {
  /** Null: the faces whose material can't be told. */
  readonly materialId: string | null;
  readonly name: string | null;
  readonly grossM2: number;
  /** Null when any of its faces has no net area. */
  readonly netM2: number | null;
}

export interface RoomWallFinishes {
  readonly spaceId: ElementId;
  readonly number: string;
  readonly name: string;
  readonly faces: readonly RoomWallFace[];
  readonly byMaterial: readonly RoomFinishTotal[];
  /** Separation lines and air boundaries, which have no wall face, mm. */
  readonly virtualMm: number;
  readonly notMeasured: readonly { readonly elementId: ElementId; readonly lengthMm: number; readonly reason: RoomFaceNotMeasured }[];
}

export type RoomNotRead =
  | "not_found"
  /** Drawn or typed, not found from its walls, so it has no wall edges. */
  | "no_wall_edges"
  /** Its walls no longer close, so its stored edges are out of date. */
  | "walls_open";

export interface RoomWallFinishTakeoff {
  readonly rooms: readonly RoomWallFinishes[];
  readonly notRead: readonly { readonly spaceId: string; readonly reason: RoomNotRead }[];
}

/** Ceilings are looked for this far into the room, so one drawn to the wall's face still counts. */
const INTO_ROOM_MM = 25;
/** A change of ceiling over less of the edge than this is drafting slack at a corner. */
const CEILING_SLACK_MM = 50;
const SAME_HEIGHT_MM = 0.5;
const FAR_MM = 1e7;

const lengthOf = (e: BoundaryRef): number => Math.hypot(e.end.x - e.start.x, e.end.y - e.start.y);
const elevationOf = (elements: Elements, el: BimElement): number => levelOf(elements, el)?.elevationMm ?? 0;
const areaM2 = (pieces: readonly (readonly Vec2[])[]): number => pieces.reduce((sum, p) => sum + Math.abs(signedPolygonArea(p)), 0) / 1e6;

/** A cloud hangs clear of the walls and an open-to-structure area has no ceiling, so neither ends a wall's finish. */
const NOT_AT_WALLS: ReadonlySet<string> = new Set(["cloud", "open_to_structure"]);

type CeilingOver = { readonly topMm: number; readonly source: RoomFaceHeightSource; readonly ceilingId?: ElementId } | "none" | "sloped_ceiling" | "ceiling_varies";

/** The ceiling stated over one edge: ceilings drawn there, else the room's own height. */
function ceilingOver(elements: Elements, space: Space, levelId: ElementId, edge: BoundaryRef): CeilingOver {
  const length = lengthOf(edge);
  const u = { x: (edge.end.x - edge.start.x) / length, y: (edge.end.y - edge.start.y) / length };
  // The room is on an edge's left.
  const at = (s: number): Vec2 => ({ x: edge.start.x + u.x * s - u.y * INTO_ROOM_MM, y: edge.start.y + u.y * s + u.x * INTO_ROOM_MM });
  const [a, b] = [at(0), at(length)];
  const cuts = [0, length];
  for (const c of ceilingsAlong(elements, levelId, a, b, 0)) {
    for (const ring of [c.outline, ...(c.holes ?? [])]) ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length] ?? p;
      const [dp, dq] = [p, q].map((v) => (v.y - a.y) * u.x - (v.x - a.x) * u.y) as [number, number];
      if (dp > 0 === dq > 0) return;
      const t = dp / (dp - dq);
      const s = (p.x + (q.x - p.x) * t - a.x) * u.x + (p.y + (q.y - p.y) * t - a.y) * u.y;
      if (s > 0 && s < length) cuts.push(s);
    });
  }
  cuts.sort((x, y) => x - y);
  const spans: { readonly over: CeilingHeightAt | null; readonly mm: number }[] = [];
  const lowestAt = (q: Vec2) => ceilingsAt(elements, levelId, q).find((c) => !NOT_AT_WALLS.has(c.form) && !NOT_AT_WALLS.has(c.role)) ?? null;
  for (let i = 1; i < cuts.length; i++) {
    const [from = 0, to = 0] = [cuts[i - 1], cuts[i]];
    if (to - from > 1e-6) spans.push({ over: lowestAt(at((from + to) / 2)), mm: to - from });
  }
  const main = [...spans].sort((x, y) => y.mm - x.mm)[0]?.over ?? null;
  const same = (over: typeof main): boolean => (over === null || main === null ? over === main : Math.abs(over.heightMm - main.heightMm) <= SAME_HEIGHT_MM);
  if (spans.some((s) => s.over?.slope && s.mm > CEILING_SLACK_MM)) return "sloped_ceiling";
  if (spans.reduce((sum, s) => sum + (same(s.over) ? 0 : s.mm), 0) > CEILING_SLACK_MM) return "ceiling_varies";
  if (main) return { topMm: main.heightMm, source: "ceiling_element", ceilingId: main.ceilingId };
  const stated = space.ceilingHeightMm;
  return stated !== undefined && Number.isFinite(stated) && stated > 0 ? { topMm: stated, source: "room_ceiling_height" } : "none";
}

/**
 * An opening's outline in the wall's elevation: along the wall, and above the wall's level. Null when it can't be placed,
 * or goes only part way through: nothing says which face it is in.
 */
function cutOf(wall: Wall, v: HostVoid): Vec2[] | null {
  const xs = v.profile.map((p) => p.x);
  if (v.depthMm !== undefined && v.depthMm < wall.thickness) return null;
  if (v.profile.length < 3 || !v.profile.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) return null;
  const { baseMm } = sampleWallProfileMm(wall, (Math.min(...xs) + Math.max(...xs)) / 2, 0);
  return v.profile.map((p) => ({ x: p.x, y: baseMm + p.y }));
}

interface Measured {
  readonly grossM2: number;
  readonly bottomMm: number;
  readonly topMm: number;
  readonly netM2: number | null;
  readonly openings: readonly RoomFaceOpening[];
  readonly unplaced: readonly ElementId[];
  readonly cutByCeiling: boolean;
  readonly coversBand: boolean;
}

/** The wall's body between two stations, from `floorMm` (the room's floor) up to `ceilingMm`, with and without its openings. Heights above the room's level. */
function measureFace(elements: Elements, wall: Wall, side: RoomWallFace["side"], lo: number, hi: number, rise: number, ceilingMm: number | null, floorMm = 0): Measured | null {
  const heights = wallProfileStretch(wall, lo, hi, 0);
  const faceSide = side === "end" ? "center" : side;
  const ring = [...heights.map((h) => ({ x: h.atMm, y: h.baseMm })), ...[...heights].reverse().map((h) => ({ x: h.atMm, y: wallPointTopMm(h, faceSide) }))];
  const top = (ceilingMm ?? FAR_MM) - rise;
  const bottom = floorMm - rise;
  if (top <= bottom) return null;
  const window = [{ x: lo, y: bottom }, { x: hi, y: bottom }, { x: hi, y: top }, { x: lo, y: top }];
  const seen = (holes: readonly (readonly Vec2[])[]): (readonly Vec2[])[] =>
    areaConvexPieces(ring, holes).map((piece) => convexIntersection(piece, window)).filter((piece) => piece.length >= 3);
  const whole = seen([]);
  const grossM2 = areaM2(whole);
  if (!(grossM2 > 0)) return null;

  const voids = hostVoidsOf(elements, wall.id);
  const cuts = voids.map((v) => ({ id: v.elementId, ring: cutOf(wall, v) }));
  const placed = new Set<string>(cuts.flatMap((c) => (c.ring ? [c.id] : [])));
  const unplaced = [...hostedIds(elements, wall.id)].flatMap((id) => {
    const el = elements[id];
    if (el?.kind !== "opening" || placed.has(id)) return [];
    // One whose width and position are known, and off this stretch, can't cut it.
    const half = el.width / 2;
    return Number.isFinite(el.offset) && Number.isFinite(half) && (el.offset + half <= lo || el.offset - half >= hi) ? [] : [el.id];
  });
  const openings = cuts.flatMap((c): RoomFaceOpening[] => {
    const area = c.ring ? grossM2 - areaM2(seen([c.ring])) : 0;
    return area > 1e-9 ? [{ elementId: c.id, areaM2: area }] : [];
  });
  const ys = whole.flatMap((piece) => piece.map((p) => p.y + rise));
  return {
    grossM2, openings, unplaced,
    bottomMm: Math.min(...ys), topMm: Math.max(...ys),
    netM2: unplaced.length > 0 ? null : openings.length === 0 ? grossM2 : areaM2(seen(cuts.flatMap((c) => (c.ring ? [c.ring] : [])))),
    coversBand: ceilingMm !== null && wallProfileCoversBand(heights, bottom, top, side === "end" ? undefined : side),
    cutByCeiling: ceilingMm !== null && heights.some((h) => wallPointTopMm(h, faceSide) + rise > ceilingMm + SAME_HEIGHT_MM),
  };
}

type Finish = Pick<RoomWallFace, "material" | "materialProblem" | "candidates">;

/** The material on the side of the wall that faces the room. */
function finishOf(model: Pick<ModelState, "elements">, wall: Wall, side: RoomWallFace["side"]): Finish {
  const { exterior, interior } = traceWallFaceMaterials(model, wall);
  const said = (face: TracedFaceMaterial): Finish => {
    if (face.missingRef !== undefined) return { material: null, materialProblem: "unknown_material", candidates: [face.missingRef] };
    if (!face.material || !face.source) return { material: null, materialProblem: "none_assigned" };
    return { material: { materialId: face.material.id, name: face.material.name, source: face.source } };
  };
  const stated = elementTypeValue(model.elements, wall, MATERIAL_EXTERIOR_SIDE_KEY);
  if (side !== "end" && (stated === "left" || stated === "right")) return said(side === stated ? exterior : interior);
  // The same on both sides needs no side.
  if (exterior.material?.id === interior.material?.id && exterior.missingRef === interior.missingRef) return said(exterior);
  return {
    material: null, materialProblem: side === "end" ? "wall_end" : "side_not_stated",
    candidates: [exterior, interior].map((f) => f.missingRef ?? f.material?.id ?? "none"),
  };
}

function totalsOf(faces: readonly RoomWallFace[]): RoomFinishTotal[] {
  const totals = new Map<string | null, RoomFinishTotal>();
  for (const f of faces) {
    const materialId = f.material?.materialId ?? null;
    const was = totals.get(materialId) ?? { materialId, name: f.material?.name ?? null, grossM2: 0, netM2: 0 };
    totals.set(materialId, { ...was, grossM2: was.grossM2 + f.grossM2, netM2: was.netM2 === null || f.netM2 === null ? null : was.netM2 + f.netM2 });
  }
  return [...totals.values()].sort((a, b) => (a.materialId ?? "~").localeCompare(b.materialId ?? "~"));
}

/** The side of the wall a room's edge is on, and the stretch of the wall's body behind it. */
function stretchOf(wall: Wall, edge: Pick<RoomWallFace, "start" | "end">): { readonly side: RoomWallFace["side"]; readonly body: Wall; readonly lo: number; readonly hi: number } {
  const run = { x: wall.end.x - wall.start.x, y: wall.end.y - wall.start.y };
  const wallLength = Math.hypot(run.x, run.y);
  const lengthMm = Math.hypot(edge.end.x - edge.start.x, edge.end.y - edge.start.y);
  // The room is on the edge's left, so it is on the wall's left where the two run the same way.
  const along = ((edge.end.x - edge.start.x) * run.x + (edge.end.y - edge.start.y) * run.y) / (lengthMm * wallLength);
  const side = Math.abs(along) < Math.SQRT1_2 ? "end" : along > 0 ? "left" : "right";
  const station = (p: Vec2): number => ((p.x - wall.start.x) * run.x + (p.y - wall.start.y) * run.y) / wallLength;
  const [s, e] = [station(edge.start), station(edge.end)];
  const middle = (s + e) / 2;
  // A bare end is as wide as its edge and as high as the wall there. No opening reaches it.
  return side === "end" ? { side, body: flatAt(wall, middle), lo: middle - lengthMm / 2, hi: middle + lengthMm / 2 } : { side, body: wall, lo: Math.min(s, e), hi: Math.max(s, e) };
}

/** The part of a measured face between two heights above the room's level. */
export interface WallFacePart {
  /** A wall corner, floor or ceiling truncates this band, before any opening deductions. */
  readonly cutByFace: boolean;
  readonly bottomMm: number;
  readonly topMm: number;
  readonly grossM2: number;
  /** Null when an opening on this wall can't be placed. */
  readonly netM2: number | null;
}

/** One face `roomWallFinishes` measured in this model, cut to the heights given above the level `spaceId` is on. Null where the face has nothing there. */
export function wallFacePart(model: Pick<ModelState, "elements">, spaceId: string, face: Pick<RoomWallFace, "wallId" | "start" | "end" | "topMm">, fromMm: number, toMm: number): WallFacePart | null {
  const { elements } = model;
  const [space, wall] = [elements[spaceId], elements[face.wallId]];
  if (!space || wall?.kind !== "wall") return null;
  const { side, body, lo, hi } = stretchOf(wall, face);
  const rise = elevationOf(elements, wall) - elevationOf(elements, space);
  const m = measureFace(side === "end" ? {} : elements, body, side, lo, hi, rise, Math.min(toMm, face.topMm), Math.max(0, fromMm));
  return m && {
    bottomMm: m.bottomMm, topMm: m.topMm, grossM2: m.grossM2, netM2: m.netM2,
    cutByFace: !m.coversBand || toMm > face.topMm + SAME_HEIGHT_MM || fromMm < -SAME_HEIGHT_MM,
  };
}

function measureRoom(model: Pick<ModelState, "elements">, space: Space, levelId: ElementId, boundary: readonly BoundaryRef[]): RoomWallFinishes {
  const { elements } = model;
  const roomElevation = elevationOf(elements, space);
  const faces: RoomWallFace[] = [];
  const notMeasured: { elementId: ElementId; lengthMm: number; reason: RoomFaceNotMeasured }[] = [];
  const present = boundary.filter((ref) => elements[ref.elementId]);
  for (const ref of boundary) if (!elements[ref.elementId]) notMeasured.push({ elementId: ref.elementId, lengthMm: lengthOf(ref), reason: "missing_element" });
  // One fact per edge whose element is present, in the same order.
  const facts = boundaryFactsIn(elements, space);
  let virtualMm = 0;
  present.forEach((edge, i) => {
    const lengthMm = lengthOf(edge);
    if (lengthMm === 0) return;
    if (facts[i]?.virtual) {
      virtualMm += lengthMm;
      return;
    }
    const skip = (reason: RoomFaceNotMeasured): void => void notMeasured.push({ elementId: edge.elementId, lengthMm, reason });
    const wall = elements[edge.elementId];
    if (wall?.kind !== "wall") return skip("not_a_wall");
    const wallLength = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y);
    if (!(wallLength > 0) || !(Number.isFinite(wall.height) && wall.height > 0)) return skip("no_wall_height");
    const ceiling = ceilingOver(elements, space, levelId, edge);
    if (ceiling === "sloped_ceiling" || ceiling === "ceiling_varies") return skip(ceiling);

    const { side, body, lo, hi } = stretchOf(wall, edge);
    const m = measureFace(side === "end" ? {} : elements, body, side, lo, hi, elevationOf(elements, wall) - roomElevation, ceiling === "none" ? null : ceiling.topMm);
    if (!m) return skip("outside_room_height");
    const capped = m.cutByCeiling && ceiling !== "none";
    faces.push({
      wallId: wall.id, side, start: edge.start, end: edge.end, lengthMm,
      heightMm: (m.grossM2 * 1e6) / (hi - lo), bottomMm: m.bottomMm, topMm: m.topMm,
      heightSource: capped ? ceiling.source : "wall", ...(capped && ceiling.ceilingId ? { ceilingId: ceiling.ceilingId } : {}),
      ...finishOf(model, wall, side),
      grossM2: m.grossM2, openings: m.openings, openingsM2: m.netM2 === null ? null : m.grossM2 - m.netM2, netM2: m.netM2,
      ...(m.unplaced.length > 0 ? { unplacedOpenings: m.unplaced } : {}),
    });
  });
  return { spaceId: space.id, number: space.number, name: space.name, faces, byMaterial: totalsOf(faces), virtualMm, notMeasured };
}

/** The wall as if it kept, all along, the base and top it has at one station. */
function flatAt(wall: Wall, s: number): Wall {
  const { baseMm, topMm } = sampleWallProfileMm(wall, s, wall.height);
  return { ...wall, bodyProfile: [{ atMm: 0, baseMm, topMm }, { atMm: 1000, baseMm, topMm }] };
}

/** Wall faces by room, in id order. Absent `spaceIds`: every space and drawn room. */
export function roomWallFinishes(model: Pick<ModelState, "elements">, options: { readonly spaceIds?: readonly string[] } = {}): RoomWallFinishTakeoff {
  const { elements } = model;
  const ids = options.spaceIds ? [...new Set(options.spaceIds)] : Object.values(elements).filter((el) => el.kind === "space" || el.kind === "room").map((el) => el.id);
  const rooms: RoomWallFinishes[] = [];
  const notRead: { spaceId: string; reason: RoomNotRead }[] = [];
  for (const id of ids.sort()) {
    const space = elements[id];
    if (space?.kind !== "space" && space?.kind !== "room") notRead.push({ spaceId: id, reason: "not_found" });
    else if (space.kind === "room" || space.bounds.kind !== "bounded") notRead.push({ spaceId: id, reason: "no_wall_edges" });
    else if (space.bounds.open) notRead.push({ spaceId: id, reason: "walls_open" });
    else rooms.push(measureRoom(model, space, space.bounds.levelId, space.bounds.boundary));
  }
  return { rooms, notRead };
}
