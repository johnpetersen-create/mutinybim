// SPDX-License-Identifier: Apache-2.0
import {
  MATERIAL_EXTERIOR_SIDE_KEY, OutlineGrid, asElementId, elementLayerSet, elementTypeValue, elementsOfKind, hostVoidsOf, isLiveElement, partsHostedOnWalls, planAreaCoverage, planHostHoles, pointInPolygon, polygonBounds, roomFloorRegions, signedPolygonArea, slabTopElevationMm,
  wallFacePart, zoneBoundsOf, type BimElement, type Component, type Slab, type ElementId, type MaterialLayerSet, type ModelState, type RoomWallFace, type Vec2, type Wall,
} from "@permitzip/bim-kernel";
import { measureIn } from "@permitzip/bim-units";
import { indexRuns, slabBody, wallBody, wallDatumMm, type HostBody } from "./rated-crossings";

/**
 * Whether the walls and floor of a wet area someone names carry a membrane layer in the model, how much of them it
 * covers, and what a person still has to look at. Tile, a finish or a room's name is never taken as waterproofing.
 * It reads the model only: it doesn't say a product suits, was installed, or holds water.
 */

export interface WetAreaSpec {
  /** A zone with its own outline, a room or a space. */
  readonly id: string;
  /** How high the membrane must reach on the walls, above the area's floor, mm. */
  readonly heightMm: number;
  /** Where that height comes from. */
  readonly source: string;
  /** The assembly or detail the walls and floor are built to, if there is one: a document and its edition. */
  readonly assembly?: string;
}

/** `not_known` means the model doesn't say. It is never folded into the other two. */
export type WetAreaStatus = "covered" | "uncovered" | "not_known";
export type WetWallReason =
  /** The membrane layer is on this side and no opening or short wall leaves a gap. */
  | "membrane"
  /** The wall states its layers and none is a membrane. */
  | "no_membrane"
  /** An opening cuts the membrane, or the wall doesn't fill the height. `uncoveredM2` is measured. */
  | "gap"
  /** Nothing says what the wall is made of. */
  | "no_layers"
  /** The layers aren't the same both ways round and nothing says which side is the exterior. */
  | "side_not_stated"
  /** The membrane is behind the wall's structure, seen from the area. */
  | "behind_structure"
  /** An opening on it can't be placed. */
  | "opening_not_placed"
  /** Its height or body can't be read. */
  | "not_measured";

export interface WetWall {
  readonly wallId: ElementId;
  readonly from: Vec2;
  readonly to: Vec2;
  readonly lengthMm: number;
  readonly status: WetAreaStatus;
  readonly reason: WetWallReason;
  readonly membrane: string | null;
  readonly neededM2: number;
  /** Null when the status is `not_known`. */
  readonly uncoveredM2: number | null;
  readonly openingIds: readonly ElementId[];
}

export interface WetFloor {
  readonly status: WetAreaStatus;
  /** `no_floor`: no floor was found there. */
  readonly reason: "membrane" | "no_membrane" | "gap" | "no_layers" | "no_floor" | "not_measured";
  /** The floors with a membrane layer that were counted. */
  readonly floorIds: readonly ElementId[];
  readonly neededM2: number;
  readonly uncoveredM2: number | null;
}

export type WetReviewKind =
  /** Two walls meet, or a wall meets the floor. */
  | "joint"
  /** An edge with no wall: the way in, a curb or a screen. */
  | "open_edge"
  /** A wall stands close to an edge but not on it, or two do. */
  | "unclear_edge"
  /** A pipe, duct, conduit or fixture goes through, or is fixed to, a surface that needs the membrane. */
  | "penetration"
  /** No assembly document was named. */
  | "no_document";

/** Something the model can't settle, for a person to look at. */
export interface WetReviewItem { readonly kind: WetReviewKind; readonly at: Vec2 | null; readonly ids: readonly ElementId[]; readonly lengthMm: number | null; readonly note: string }

export interface WetArea {
  readonly id: ElementId;
  readonly name: string;
  readonly heightMm: number;
  readonly source: string;
  readonly assembly: string | null;
  /** `uncovered` when any surface has a measured gap, else `not_known` when any surface or edge couldn't be read. `covered` speaks of modeled layers only. */
  readonly status: WetAreaStatus;
  readonly walls: readonly WetWall[];
  readonly floor: WetFloor;
  readonly review: readonly WetReviewItem[];
}
export interface WetAreaReport { readonly areas: readonly WetArea[] }

/** An edge this close to a wall's face is on it, mm. */
const ON_FACE_MM = 25;
/** A face farther than that and within this might be meant, mm. */
const NEAR_FACE_MM = 300;
/** A floor's top this near the area's own level is its floor, mm. A recessed or raised shower base is within it. */
const FLOOR_BAND_MM = 300;
/** Less than this isn't a gap: rounding, or drafting slack at a corner. */
const GAP_M2 = 1e-4;
const MOST_AREAS = 50;

interface Region { readonly outline: readonly Vec2[]; readonly holes: readonly (readonly Vec2[])[]; readonly z: number }
interface Side { readonly wall: Wall; readonly lo: number; readonly hi: number; readonly offMm: number }

const m2 = (mm2: number): number => mm2 / 1e6;
const along = (a: Vec2, u: Vec2, s: number): Vec2 => ({ x: a.x + u.x * s, y: a.y + u.y * s });

function regionOf(model: ModelState, id: string): { readonly el: BimElement; readonly region: Region } | string {
  const el = model.elements[id];
  if (!el || !isLiveElement(el) || (el.kind !== "zone" && el.kind !== "room" && el.kind !== "space")) return `${id} isn't a zone, room or space in this model.`;
  if (el.kind === "zone") {
    const bounds = zoneBoundsOf(el);
    if (bounds.kind !== "outline") return `${id} is a zone with no outline of its own. Draw the wet area, or name its room.`;
    const level = model.elements[bounds.levelId];
    return level?.kind === "level" ? { el, region: { outline: bounds.outline, holes: [], z: level.elevationMm } } : `${id} has no level, so its height isn't known.`;
  }
  const regions = roomFloorRegions(model.elements, el);
  const [one] = regions ?? [];
  if (!one || one.floorMm === null) return `${id} has no closed outline on a known level.`;
  if (regions && regions.length > 1) return `${id} has more than one floor. Draw a zone for each wet area.`;
  return { el, region: { outline: one.outline, holes: one.holes, z: one.floorMm } };
}

const isMembrane = (l: MaterialLayerSet["layers"][number]): boolean => l.function === "membrane" && l.thicknessMm > 0;

/** The membrane on the side of a wall that faces the area, and whether the wall's structure stands in front of it. */
function wallMembrane(model: ModelState, wall: Wall, side: "left" | "right"): { readonly reason: Extract<WetWallReason, "membrane" | "no_membrane" | "no_layers" | "side_not_stated" | "behind_structure">; readonly membrane: string | null } {
  const read = elementLayerSet(model.elements, wall);
  if ("missing" in read) return { reason: "no_layers", membrane: null };
  const { layers } = read.set;
  // Layer sets run from the exterior in. The two faces can have different membranes.
  const readFace = (list: MaterialLayerSet["layers"]) => {
    const at = list.findIndex(isMembrane), core = list.findIndex((l) => l.function === "structure");
    return { membrane: list[at]?.materialId ?? null, inFront: core < 0 || at < core };
  };
  const outside = readFace(layers);
  if (outside.membrane === null) return { reason: "no_membrane", membrane: null };
  const inside = readFace([...layers].reverse());
  const stated = elementTypeValue(model.elements, wall, MATERIAL_EXTERIOR_SIDE_KEY);
  const face = stated === side ? outside : inside;
  if (stated === "left" || stated === "right") return { reason: face.inFront ? "membrane" : "behind_structure", membrane: face.membrane };
  const membrane = outside.membrane === inside.membrane ? outside.membrane : null;
  if (outside.inFront !== inside.inFront) return { reason: "side_not_stated", membrane };
  return { reason: outside.inFront ? "membrane" : "behind_structure", membrane };
}

/** Bound the broad phase once per read. Keep full wall thickness in the candidate box,
 * even when the centreline lies beyond the neighbouring cell. */
function wetHosts(model: ModelState) {
  const walls = new OutlineGrid<{ wall: Wall; outline: readonly Vec2[] }>(5000, (ring, p) => pointInPolygon(p, ring));
  const floors = new OutlineGrid<{ floor: Slab | Component; outline: readonly Vec2[] }>(5000, (ring, p) => pointInPolygon(p, ring));
  for (const wall of elementsOfKind(model.elements, "wall")) {
    if (!isLiveElement(wall)) continue;
    const { start, end } = wall, half = wall.thickness / 2;
    walls.add({ wall, outline: [
      { x: Math.min(start.x, end.x) - half, y: Math.min(start.y, end.y) - half },
      { x: Math.max(start.x, end.x) + half, y: Math.max(start.y, end.y) + half },
    ] });
  }
  for (const floor of [...elementsOfKind(model.elements, "slab"), ...elementsOfKind(model.elements, "component")]) {
    if (!isLiveElement(floor) || floor.placement?.kind !== "area" || (floor.kind === "component" && floor.category !== "floor_finish")) continue;
    floors.add({ floor, outline: floor.kind === "slab" ? floor.outline : floor.placement.outline });
  }
  return { walls, floors, runs: indexRuns(model.elements, false, []) };
}
type WetHosts = ReturnType<typeof wetHosts>;

/** The walls whose face stands along an edge, or near it. The area is on the edge's left. */
function wallsAlong(model: ModelState, hosts: WetHosts, a: Vec2, b: Vec2, z: number, heightMm: number): readonly Side[] {
  const length = Math.hypot(b.x - a.x, b.y - a.y), u = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
  return hosts.walls.candidates([a, b], NEAR_FACE_MM).flatMap(({ wall }): Side[] => {
    const p = [wall.start, wall.end].map((q) => ({ s: (q.x - a.x) * u.x + (q.y - a.y) * u.y, d: -(q.x - a.x) * u.y + (q.y - a.y) * u.x }));
    const [s0, s1] = p;
    if (!s0 || !s1 || Math.abs(s0.d - s1.d) > ON_FACE_MM * 0.4) return [];
    const lo = Math.max(0, Math.min(s0.s, s1.s)), hi = Math.min(length, Math.max(s0.s, s1.s));
    // Its near face, measured from the edge, away from the area.
    const offMm = -((s0.d + s1.d) / 2 + wall.thickness / 2);
    const base = wallDatumMm(model.elements, wall);
    if (hi - lo <= ON_FACE_MM || Math.abs(offMm) > NEAR_FACE_MM || base >= z + heightMm || base + wall.height <= z) return [];
    return [{ wall, lo, hi, offMm }];
  });
}

function wallRow(model: ModelState, side: Side, a: Vec2, u: Vec2, z: number, heightMm: number): WetWall {
  const { wall, lo, hi } = side, from = along(a, u, lo), to = along(a, u, hi), lengthMm = hi - lo;
  const run = { x: wall.end.x - wall.start.x, y: wall.end.y - wall.start.y }, wallLength = Math.hypot(run.x, run.y);
  const facing = run.x * u.x + run.y * u.y > 0 ? "left" : "right";
  const { reason: layers, membrane } = wallMembrane(model, wall, facing);
  const neededM2 = m2(lengthMm * heightMm), row = { wallId: wall.id, from, to, lengthMm, membrane, neededM2 };
  const base = wallDatumMm(model.elements, wall), low = z - base;
  // Measured from the wall's own level, so the area may be a zone with no room of its own.
  const face: Pick<RoomWallFace, "wallId" | "start" | "end" | "topMm"> = { wallId: wall.id, start: from, end: to, topMm: Number.MAX_SAFE_INTEGER };
  const part = wallFacePart(model, wall.id, face, low, low + heightMm);
  const station = (p: Vec2): number => ((p.x - wall.start.x) * run.x + (p.y - wall.start.y) * run.y) / wallLength;
  const [s0 = 0, s1 = 0] = [station(from), station(to)].sort((x, y) => x - y);
  const openingIds = hostVoidsOf(model.elements, wall.id).filter((v) => {
    const box = polygonBounds(v.profile);
    return box && box.max.x > s0 && box.min.x < s1 && box.min.y < low + heightMm && box.max.y > low;
  }).map((v) => v.elementId);
  if (layers === "no_membrane") return { ...row, status: "uncovered", reason: layers, uncoveredM2: neededM2, openingIds };
  if (layers !== "membrane") return { ...row, status: "not_known", reason: layers, uncoveredM2: null, openingIds };
  if (!part) return { ...row, status: "not_known", reason: "not_measured", uncoveredM2: null, openingIds };
  if (part.netM2 === null) return { ...row, status: "not_known", reason: "opening_not_placed", uncoveredM2: null, openingIds };
  const uncoveredM2 = Math.max(0, neededM2 - part.netM2);
  return uncoveredM2 > GAP_M2 ? { ...row, status: "uncovered", reason: "gap", uncoveredM2, openingIds } : { ...row, status: "covered", reason: "membrane", uncoveredM2: 0, openingIds };
}

interface FloorArea { readonly id: ElementId; readonly outline: readonly Vec2[]; readonly holes: readonly (readonly Vec2[])[]; readonly membrane: boolean | null }

/** Floors and floor finishes at the area's level, and whether their layers hold a membrane. Null: they state no layers. */
function floorsAt(model: ModelState, hosts: WetHosts, region: Region): FloorArea[] {
  const middle = region.outline[0] ?? { x: 0, y: 0 };
  return hosts.floors.candidates(region.outline).flatMap(({ floor: el, outline }): FloorArea[] => {
    if (el.placement?.kind !== "area") return [];
    const level = model.elements[el.placement.levelId];
    const top = el.kind === "slab" ? slabTopElevationMm(model, el, middle) : (level?.kind === "level" ? level.elevationMm : NaN) + el.placement.offsetMm;
    if (!(Math.abs(top - region.z) <= FLOOR_BAND_MM)) return [];
    const read = elementLayerSet(model.elements, el);
    return [{ id: el.id, outline, holes: planHostHoles(model.elements, el), membrane: "missing" in read ? null : read.set.layers.some(isMembrane) }];
  });
}

function floorRow(model: ModelState, hosts: WetHosts, region: Region): WetFloor {
  const needed = m2(Math.abs(signedPolygonArea(region.outline)) - region.holes.reduce((s, h) => s + Math.abs(signedPolygonArea(h)), 0));
  const none = { neededM2: needed, uncoveredM2: null, floorIds: [], status: "not_known" } as const;
  const over = floorsAt(model, hosts, region).filter((f) => {
    const cover = planAreaCoverage(region, [], [f]);
    return typeof cover === "string" || measureIn(cover.coveredArea, "m2") > GAP_M2;
  });
  if (over.length === 0) return { ...none, reason: "no_floor" };
  const membranes = over.filter((f) => f.membrane === true), floorIds = membranes.map((f) => f.id);
  if (membranes.length === 0) return over.some((f) => f.membrane === null) ? { ...none, reason: "no_layers" } : { ...none, status: "uncovered", reason: "no_membrane", uncoveredM2: needed };
  const cover = planAreaCoverage(region, [], membranes);
  if (typeof cover === "string") return { ...none, floorIds, reason: "not_measured" };
  const uncoveredM2 = measureIn(cover.uncoveredArea, "m2");
  // Unspecified layers only matter where they could fill a measured gap.
  const unknown = over.filter((f) => f.membrane === null);
  if (uncoveredM2 > GAP_M2 && unknown.length > 0) {
    const possible = planAreaCoverage(region, membranes, unknown);
    if (typeof possible === "string") return { ...none, floorIds, reason: "not_measured" };
    if (measureIn(possible.coveredArea, "m2") > GAP_M2) return { ...none, floorIds, reason: "no_layers" };
  }
  return { neededM2: needed, floorIds, uncoveredM2: uncoveredM2 > GAP_M2 ? uncoveredM2 : 0, ...(uncoveredM2 > GAP_M2 ? { status: "uncovered", reason: "gap" } as const : { status: "covered", reason: "membrane" } as const) };
}

function readArea(model: ModelState, spec: WetAreaSpec, el: BimElement, region: Region, hosts: WetHosts): WetArea {
  const ring = signedPolygonArea(region.outline) < 0 ? [...region.outline].reverse() : region.outline;
  const walls: WetWall[] = [], review: WetReviewItem[] = [];
  let unclear = false;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length] ?? a, length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length < 1) return;
    const u = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
    const all = wallsAlong(model, hosts, a, b, region.z, spec.heightMm), on = all.filter((w) => Math.abs(w.offMm) <= ON_FACE_MM);
    const cuts = [...new Set([0, length, ...on.flatMap((w) => [w.lo, w.hi]), ...all.flatMap((w) => [w.lo, w.hi])])].sort((x, y) => x - y);
    // Join what reads the same, so an edge gives one row a wall and one a gap.
    const spans: { key: string; lo: number; hi: number; on: readonly Side[]; close: readonly Side[] }[] = [];
    cuts.forEach((lo, k) => {
      const hi = cuts[k + 1];
      if (hi === undefined || hi - lo < 1e-6) return;
      const mid = (lo + hi) / 2, here = (w: Side) => w.lo < mid && w.hi > mid, onHere = on.filter(here), close = onHere.length > 0 ? [] : all.filter(here);
      const key = [...onHere, ...close].map((w) => w.wall.id).join() + String(onHere.length), last = spans.at(-1);
      if (last?.key === key) last.hi = hi; else spans.push({ key, lo, hi, on: onHere, close });
    });
    for (const s of spans) {
      const at = along(a, u, (s.lo + s.hi) / 2), [one] = s.on, long = s.hi - s.lo;
      if (one && s.on.length === 1) walls.push(wallRow(model, { ...one, lo: s.lo, hi: s.hi }, a, u, region.z, spec.heightMm));
      else if (long <= ON_FACE_MM) continue;
      else if (s.on.length > 1 || s.close.length > 0) {
        unclear = true;
        review.push({ kind: "unclear_edge", at, ids: [...s.on, ...s.close].map((w) => w.wall.id), lengthMm: long, note: s.on.length > 1 ? "Two walls stand along this edge, so which one is wet isn't clear." : "A wall stands near this edge but not on it. Draw the edge on the wall's face, or leave it open on purpose." });
      } else review.push({ kind: "open_edge", at, ids: [], lengthMm: long, note: "No wall here. Look at the threshold, curb or screen, and how the membrane ends." });
    }
  });
  const floor = floorRow(model, hosts, region);

  walls.forEach((w, i) => {
    review.push({ kind: "joint", at: along(w.from, { x: (w.to.x - w.from.x) / w.lengthMm, y: (w.to.y - w.from.y) / w.lengthMm }, w.lengthMm / 2), ids: [w.wallId, ...floor.floorIds], lengthMm: w.lengthMm, note: "Where this wall meets the floor. The model has no detail for the turn-up." });
    const next = walls[(i + 1) % walls.length];
    if (next && next.wallId !== w.wallId && Math.hypot(next.from.x - w.to.x, next.from.y - w.to.y) <= ON_FACE_MM * 2) review.push({ kind: "joint", at: w.to, ids: [w.wallId, next.wallId], lengthMm: spec.heightMm, note: "Where two walls meet." });
  });

  const through = (body: HostBody | null, hostId: ElementId, inside: (p: Vec2 & { readonly z: number }) => boolean): void => {
    for (const run of body ? hosts.runs(body.box) : []) {
      const met = body?.read(run, false) ?? body?.read(run, true);
      if (!met) continue;
      const at = { x: (met.from.x + met.to.x) / 2, y: (met.from.y + met.to.y) / 2, z: (met.from.z + met.to.z) / 2 };
      if (inside(at)) review.push({ kind: "penetration", at: { x: at.x, y: at.y }, ids: [run.seg.id, hostId], lengthMm: null, note: "A run goes into this surface. Look at its seal." });
    }
  };
  for (const w of walls) {
    const wall = model.elements[w.wallId];
    if (wall?.kind !== "wall") continue;
    const u = { x: (w.to.x - w.from.x) / w.lengthMm, y: (w.to.y - w.from.y) / w.lengthMm }, spot = (p: Vec2): number => (p.x - w.from.x) * u.x + (p.y - w.from.y) * u.y;
    through(wallBody(model.elements, wall), wall.id, (p) => spot(p) > 0 && spot(p) < w.lengthMm && p.z > region.z && p.z < region.z + spec.heightMm);
    for (const part of partsHostedOnWalls(model.elements, model.elements, new Set([wall.id]))) {
      if (!isLiveElement(part) || part.host?.kind !== "wall_face" || part.host.elementId !== wall.id) continue;
      const s = spot(part.position), level = part.levelId ? model.elements[part.levelId] : undefined;
      const z = (level?.kind === "level" ? level.elevationMm : NaN) + (part.offsetMm ?? 0), facing = (wall.end.x - wall.start.x) * u.x + (wall.end.y - wall.start.y) * u.y > 0 ? 1 : -1;
      if (part.host.side === facing && s > 0 && s < w.lengthMm && z >= region.z && z < region.z + spec.heightMm) review.push({ kind: "penetration", at: { x: part.position.x, y: part.position.y }, ids: [part.id, wall.id], lengthMm: null, note: "Something is fixed to this wall. Look at its fixings and any pipe or box behind it." });
    }
  }
  for (const id of floor.floorIds) {
    const slab = model.elements[id];
    if (slab?.kind !== "slab") continue;
    through(slabBody(model, slab), slab.id, (p) => pointInPolygon(p, region.outline) && !region.holes.some((hole) => pointInPolygon(p, hole)));
  }
  if (!spec.assembly?.trim()) review.push({ kind: "no_document", at: null, ids: [], lengthMm: null, note: "No assembly or detail was named, so nothing here is compared with one." });

  const all = [...walls.map((w) => w.status), floor.status];
  return {
    id: el.id, name: "name" in el && typeof el.name === "string" && el.name !== "" ? el.name : el.id, heightMm: spec.heightMm, source: spec.source, assembly: spec.assembly?.trim() || null,
    status: all.includes("uncovered") ? "uncovered" : unclear || walls.length === 0 || all.includes("not_known") ? "not_known" : "covered",
    walls, floor, review,
  };
}

export function wetAreas(model: ModelState, specs: readonly WetAreaSpec[]): WetAreaReport | { readonly refused: string } {
  if (specs.length === 0) return { refused: "Name at least one wet area. None is guessed from a room's name or its tile." };
  if (specs.length > MOST_AREAS) return { refused: `Give at most ${MOST_AREAS} wet areas at a time.` };
  const areas: WetArea[] = [];
  let hosts: WetHosts | undefined;
  for (const spec of specs) {
    if (areas.some((a) => a.id === asElementId(spec.id))) return { refused: `${spec.id} is named twice.` };
    if (!(Number.isFinite(spec.heightMm) && spec.heightMm > 0)) return { refused: `Say how high the membrane must reach in ${spec.id}.` };
    if (spec.source.trim() === "") return { refused: `Say where the height for ${spec.id} comes from.` };
    const found = regionOf(model, spec.id);
    if (typeof found === "string") return { refused: found };
    areas.push(readArea(model, spec, found.el, found.region, hosts ??= wetHosts(model)));
  }
  return { areas };
}
