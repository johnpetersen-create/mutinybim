// SPDX-License-Identifier: Apache-2.0
/**
 * Where to put something small on the floor beside a point, so that a person can
 * walk up to it from a given start, stand there and see the point: a sign, a
 * marker, a camera on a tripod, a stop on a tour.
 *
 * A spot is on a floor, clear of every body, of what doors and equipment need kept
 * clear, and never in the way: a body `widthMm` wide that could get past before
 * still can. That is settled at the spot itself. Around the thing placed there, the
 * points where such a body fits must form one unbroken arc: whoever used to pass
 * through can then go round along it. Spots already chosen count as bodies.
 *
 * A point can be seen when it is above the floor and under the ceiling, when at
 * least one of the bodies it is about isn't wholly inside another of them, and when
 * nothing else stands on the line to it from eye height at the spot. One that says
 * where it was seen `from` is taken at its word.
 *
 * It costs what is near each point, one index of the level's bodies, and one path
 * search for all the spots together.
 */
import { ceilingHeightAt } from "../ceilings/ceiling-index";
import { levelOf } from "../fields/providers/level-room";
import { pointInOutline } from "../geometry";
import { openingKeepOutZones } from "../opening-keep-out";
import { inspectPlanRings } from "../placement/plan-rings";
import { slabTopAt } from "../placement/slab-top";
import type { RunPoint } from "../routing/types";
import { partClearances } from "../spatial";
import { spaceOutlines } from "../spaces/space-geometry";
import { spaceAt } from "../spaces/space-index";
import { elementsOfKind } from "../store";
import type { ElementId, ModelState, Slab, Vec2 } from "../types";
import { Buckets, findPathsOfTravel, indexed, openingThroat, pointOutlineDistance, standingPoint, type Indexed } from "./path-of-travel";
import { convexHull2D, openingOutline, type HeightBand, type PlanObstacle, type PlanObstacleRead } from "./plan-obstacles";

/** The band `standingSpots` wants read: from what a foot steps over to the highest thing it looks for. */
export const STANDING_SPOTS_BAND: HeightBand = { bottomMm: 13, topMm: 6000 };

/** Something to look at. */
export interface LookPoint {
  readonly id: string;
  /** World millimetres. */
  readonly at: RunPoint;
  /** The bodies it is about. They never hide it. */
  readonly of: readonly string[];
  /** Where its spot was last time: kept while it still does. */
  readonly was?: Vec2;
  /** Where someone has seen it from, through a window say. Its spot goes as near there as it can, and nothing asks whether the point shows. */
  readonly from?: Vec2;
}

export interface StandingSpot {
  readonly id: string;
  readonly at: Vec2;
  /** From the spot toward the point, counterclockwise from east. */
  readonly turnDeg: number;
}

/**
 * Why a point got no spot: it isn't between floor and ceiling, or its bodies hide it (hidden); it is too near one that
 * has a spot (near_another); nowhere beside it is free and in sight (no_room); nobody gets there from the start (not_reached).
 */
export type StandingSpotRefusal = "hidden" | "near_another" | "no_room" | "not_reached";

export interface StandingSpotsInput {
  /** `planObstaclesInBand` over `STANDING_SPOTS_BAND`. */
  readonly read: PlanObstacleRead;
  /** Lists of points, the ones wanted most first, and how many spots to find for each list. An id is used once over them all. */
  readonly wanted: readonly { readonly points: readonly LookPoint[]; readonly count: number }[];
  /** Where people set out. Default: the most open place in the level's largest space. */
  readonly start?: Vec2;
  /** The thing's own size: across, and high. */
  readonly sizeMm: number;
  readonly heightMm: number;
  /** The body that must still get past. */
  readonly widthMm: number;
  /** The same through a doorway. Default: `widthMm`. */
  readonly doorWidthMm?: number;
  /** How far apart two points with a spot are. */
  readonly apartMm: number;
  /** Bodies that don't count: things put there earlier that are to be placed again. */
  readonly ignore?: ReadonlySet<string>;
}

export interface StandingSpots {
  readonly start: Vec2 | null;
  /** By list, in the order wanted. */
  readonly spots: readonly (readonly StandingSpot[])[];
  /** Points looked at that got none. One that wasn't needed, or wasn't looked at, isn't here. */
  readonly refused: ReadonlyMap<string, StandingSpotRefusal>;
}

const EYE_MM = 1600;
/** What a person walks under, and what they step over. */
const HEAD_MM = 2000;
const STEP_MM = 50;
/** Air left round the thing, more than any body-to-body clearance the checks ask for. */
const AIR_MM = 60;
/** How far below a level's floor a point may be and still be on it. */
const FLOOR_MM = 25;
/** What a door needs clear on each side of its wall, and past each jamb, at least. */
const DOOR_DEPTH_MM = 1120;
const DOOR_JAMB_MM = 80;
const RINGS_MM = [700, 1000, 1300, 1700, 2200];
const TURNS = 16;
const ARC = 72;
const CELL_MM = 1000;
/** The path search's step, and the most steps it takes: 100 m by 100 m, or as much ground in another shape. */
const GRID_MM = 100;
const GRID_CELLS = 1_000_000;

const bucketsOf = (list: readonly PlanObstacle[]) => new Buckets(list.filter((o) => o.outline.length >= 3).map(indexed), CELL_MM);
const around = (index: Buckets, p: Vec2, reach: number) => index.near(p.x, p.y, p.x, p.y, reach);
const clearOf = (near: readonly Indexed[], p: Vec2, gap: number) =>
  near.every((i) => p.x < i.x0 - gap || p.x > i.x1 + gap || p.y < i.y0 - gap || p.y > i.y1 + gap || pointOutlineDistance(p, i.o.outline) >= gap);

/** The part of a line inside a convex counterclockwise outline, as fractions of it. */
function inside(a: Vec2, b: Vec2, outline: readonly Vec2[]): readonly [number, number] | null {
  let from = 0, to = 1;
  for (let i = 0; i < outline.length; i++) {
    const p = outline[i], q = outline[(i + 1) % outline.length];
    if (!p || !q) return null;
    const side = (v: Vec2) => (q.x - p.x) * (v.y - p.y) - (q.y - p.y) * (v.x - p.x);
    const sa = side(a), sb = side(b);
    if (sa < 0 && sb < 0) return null;
    if (sa < 0) from = Math.max(from, sa / (sa - sb));
    else if (sb < 0) to = Math.min(to, sa / (sa - sb));
  }
  return from < to ? [from, to] : null;
}

/** Whether nothing but the point's own bodies stands on the line. */
function inSight(index: Buckets, eye: RunPoint, to: RunPoint, own: ReadonlySet<string>): boolean {
  const z = (t: number) => eye.z + (to.z - eye.z) * t;
  return index.near(Math.min(eye.x, to.x), Math.min(eye.y, to.y), Math.max(eye.x, to.x), Math.max(eye.y, to.y), 0).every(({ o }) => {
    if (own.has(o.id)) return true;
    const cut = inside(eye, to, o.outline);
    if (!cut || !o.zMm) return !cut;
    const ends = [z(cut[0]), z(cut[1])];
    return Math.max(...ends) <= o.zMm.bottom || Math.min(...ends) >= o.zMm.top;
  });
}

/** Whether one of the bodies shows: it isn't wholly inside another of them. */
function shows(pieces: ReadonlyMap<string, readonly PlanObstacle[]>, of: readonly string[]): boolean {
  const bodies = of.map((id) => pieces.get(id) ?? []);
  if (bodies.every((b) => b.length === 0)) return false;
  const within = (small: PlanObstacle, big: PlanObstacle) =>
    (!big.zMm || (small.zMm !== undefined && small.zMm.bottom >= big.zMm.bottom - 1 && small.zMm.top <= big.zMm.top + 1)) &&
    small.outline.every((p) => pointOutlineDistance(p, big.outline) <= 1);
  return !bodies.some((small, i) => small.length > 0 && bodies.some((big, j) => i !== j && big.length > 0 && small.every((s) => big.some((b) => within(s, b)))));
}

function keptClear(model: ModelState, read: PlanObstacleRead, floorMm: number, heightMm: number): PlanObstacle[] {
  const out: PlanObstacle[] = [];
  const zone = (id: string, corners: readonly Vec2[], bottomMm: number, topMm: number) => {
    if (bottomMm < floorMm + heightMm && topMm > floorMm) out.push({ id, outline: convexHull2D(corners), grade: "outer" });
  };
  for (const o of read.openings) {
    // A leaf sweeps no deeper than the opening is wide.
    out.push({ id: o.id, outline: openingOutline({ ...o, widthMm: o.widthMm + 2 * DOOR_JAMB_MM }, Math.max(DOOR_DEPTH_MM, o.widthMm)), grade: "outer" });
    const opening = model.elements[o.id];
    if (opening?.kind === "opening") for (const z of openingKeepOutZones(model, opening)) zone(o.id, z.corners, z.bottomMm, z.topMm);
  }
  for (const part of elementsOfKind(model.elements, "part")) {
    if (part.levelId !== read.levelId) continue;
    for (const z of partClearances(model, part)) zone(part.id, z.corners, z.bottomMm, z.topMm);
  }
  return out;
}

/** Whether there is a floor at a point: a space, or a slab whose top is the level's. A level with neither says nothing, so anywhere will do. */
function floorOf(model: ModelState, levelId: ElementId, all: readonly Slab[]): (p: Vec2) => boolean {
  const slabs = all.flatMap((slab) => {
    const rings = inspectPlanRings(slab);
    return rings ? [{ slab, rings }] : [];
  });
  const spaces = elementsOfKind(model.elements, "space").some((s) => s.levelId === levelId);
  if (slabs.length === 0 && !spaces) return () => true;
  return (p) => {
    const on = slabs.filter(({ slab, rings }) => Math.abs(slabTopAt(slab, p)) <= FLOOR_MM && pointInOutline(p, rings.outline));
    if (on.length > 0) return on.some(({ rings }) => !rings.holes.some((hole) => pointInOutline(p, hole)));
    return slabs.length === 0 && spaceAt(model.elements, levelId, p) !== null;
  };
}

interface Box { readonly min: Vec2; readonly max: Vec2 }
const holds = (box: Box, p: Vec2) => p.x >= box.min.x && p.x <= box.max.x && p.y >= box.min.y && p.y <= box.max.y;

/** The slabs on a level, however they say so. */
const slabsOf = (model: ModelState, levelId: string): Slab[] => elementsOfKind(model.elements, "slab").filter((slab) => levelOf(model.elements, slab)?.id === levelId);

/** Where people can walk to from the start: everything drawn on the level, or as much of it round the start as one search at `GRID_MM` can hold. */
function walkable(slabs: readonly Slab[], bodies: readonly PlanObstacle[], start: Vec2): Box {
  let [x0, y0, x1, y1] = [start.x, start.y, start.x, start.y];
  const grow = (p: Vec2) => { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); };
  for (const b of bodies) b.outline.forEach(grow);
  for (const slab of slabs) slab.outline.forEach(grow);
  const most = GRID_CELLS * GRID_MM * GRID_MM, [w, h] = [x1 - x0, y1 - y0];
  const wide = Math.min(w, Math.max(Math.sqrt(most), most / Math.max(h, 1)));
  const high = Math.min(h, most / Math.max(wide, 1));
  const from = (at: number, low: number, up: number, size: number) => Math.max(low, Math.min(at - size / 2, up - size));
  const min = { x: from(start.x, x0, x1, wide), y: from(start.y, y0, y1, high) };
  return { min, max: { x: min.x + Math.max(wide, 1), y: min.y + Math.max(high, 1) } };
}

function openStart(model: ModelState, levelId: string, slabs: readonly Slab[], bodies: readonly PlanObstacle[]): Vec2 | null {
  let best: { readonly outline: readonly Vec2[]; readonly area: number } | null = null;
  const area = (ring: readonly Vec2[]) => Math.abs(ring.reduce((sum, p, i) => { const q = ring[(i + 1) % ring.length] ?? p; return sum + p.x * q.y - q.x * p.y; }, 0)) / 2;
  const consider = (outline: readonly Vec2[]) => { const size = area(outline); if (!best || size > best.area) best = { outline, area: size }; };
  for (const space of elementsOfKind(model.elements, "space")) if (space.levelId === levelId) spaceOutlines(model.elements, space).forEach(consider);
  if (!best) for (const slab of slabs) consider(slab.outline);
  if (!best) consider(convexHull2D(bodies.flatMap((b) => b.outline)));
  const { outline } = best ?? { outline: [] };
  return standingPoint(outline, bodies)?.at ?? null;
}

/** A spot beside each of the points wanted most, up to `count`. */
export function standingSpots(model: ModelState, input: StandingSpotsInput): StandingSpots {
  const { read, sizeMm, heightMm, widthMm, wanted, apartMm, ignore } = input;
  const level = model.elements[read.levelId];
  if (level?.kind !== "level") throw new Error(`No level ${read.levelId} in the model.`);
  if (![sizeMm, heightMm, widthMm].every((n) => Number.isFinite(n) && n > 0)) throw new Error("A standing spot needs a size, a height and a width above zero.");
  const floorMm = level.elevationMm;
  const bodies = ignore ? read.obstacles.filter((o) => !ignore.has(o.id)) : read.obstacles;
  const reaches = (from: number, to: number) => bodies.filter((o) => !o.zMm || (o.zMm.top > floorMm + from && o.zMm.bottom < floorMm + to));
  const walked = reaches(STEP_MM, HEAD_MM);
  const refused = new Map<string, StandingSpotRefusal>();
  const slabs = slabsOf(model, read.levelId);
  const start = input.start ?? openStart(model, read.levelId, slabs, walked);
  if (!start) return { start, spots: wanted.map(() => []), refused };

  const solid = bucketsOf(bodies), low = bucketsOf(reaches(0, heightMm + AIR_MM)), walk = bucketsOf(walked);
  const kept = bucketsOf(keptClear(model, read, floorMm, heightMm));
  const onFloor = floorOf(model, level.id, slabs);
  const area = walkable(slabs, walked, start);
  const pieces = new Map<string, PlanObstacle[]>();
  for (const o of bodies) {
    const list = pieces.get(o.id);
    if (list) list.push(o); else pieces.set(o.id, [o]);
  }
  const half = sizeMm / 2, body = widthMm / 2, ring = half + body;
  const chosen: { readonly list: number; readonly point: LookPoint; readonly spot: StandingSpot }[] = [];
  const placeOf = (point: LookPoint): Vec2 => point.from ?? point.at;
  const clearOfChosen = (p: Vec2, gap: number) => chosen.every(({ spot }) => Math.hypot(p.x - spot.at.x, p.y - spot.at.y) >= gap);

  /** Everyone who could pass here still can: where the body fits around it is one unbroken arc. */
  const outOfTheWay = (p: Vec2): boolean => {
    const near = around(walk, p, ring + body);
    let ends = 0, open = 0, was: boolean | null = null, first = false;
    for (let i = 0; i < ARC; i++) {
      const turn = (i / ARC) * 2 * Math.PI;
      const q = { x: p.x + ring * Math.cos(turn), y: p.y + ring * Math.sin(turn) };
      const fits = clearOf(near, q, body) && clearOfChosen(q, half + body);
      if (was === null) first = fits;
      else if (fits !== was) ends++;
      was = fits;
      if (fits) open++;
    }
    if (was !== first) ends++;
    return open > 0 && ends <= 2;
  };
  const fits = (p: Vec2, point: LookPoint, own: ReadonlySet<string>): boolean =>
    holds(area, p) && onFloor(p) &&
    clearOf(around(low, p, half + AIR_MM), p, half + AIR_MM) && clearOf(around(kept, p, half + AIR_MM), p, half + AIR_MM) && clearOfChosen(p, sizeMm + AIR_MM) &&
    (point.from !== undefined || inSight(solid, { ...p, z: floorMm + EYE_MM }, { ...point.at, z: Math.max(point.at.z, floorMm + STEP_MM) }, own)) &&
    outOfTheWay(p);
  const beside = (point: LookPoint): Vec2 | null => {
    const own = new Set(point.of);
    if (point.was && !point.from && Math.hypot(point.was.x - point.at.x, point.was.y - point.at.y) <= (RINGS_MM.at(-1) ?? 0) + 1 && fits(point.was, point, own)) return point.was;
    const { from } = point;
    if (from && fits(from, point, own)) return from;
    const middle = from ?? point.at;
    for (const far of from ? [300, ...RINGS_MM] : RINGS_MM) for (let i = 0; i < TURNS; i++) {
      const turn = (i / TURNS) * 2 * Math.PI;
      const p = { x: Math.round(middle.x + far * Math.cos(turn)), y: Math.round(middle.y + far * Math.sin(turn)) };
      if (fits(p, point, own)) return p;
    }
    return null;
  };

  for (const [list, { points, count }] of wanted.entries()) {
    // Some turn out to be in a room nobody can get into, so look at a few more than are wanted.
    let left = count < 1 ? 0 : count + Math.min(count, 4);
    for (const point of points) {
      if (left === 0) break;
      const place = placeOf(point);
      if (!holds(area, place)) { refused.set(point.id, "not_reached"); continue; }
      const ceiling = ceilingHeightAt(model.elements, level.id, point.at);
      const up = point.at.z - floorMm;
      if (!point.from && (up < -FLOOR_MM || up >= STANDING_SPOTS_BAND.topMm || (ceiling && up >= ceiling.heightMm) || !shows(pieces, point.of))) { refused.set(point.id, "hidden"); continue; }
      if (chosen.some((c) => Math.hypot(placeOf(c.point).x - place.x, placeOf(c.point).y - place.y) < apartMm)) { refused.set(point.id, "near_another"); continue; }
      const at = beside(point);
      if (!at) { refused.set(point.id, "no_room"); continue; }
      chosen.push({ list, point, spot: { id: point.id, at, turnDeg: Math.round((Math.atan2(point.at.y - at.y, point.at.x - at.x) * 180) / Math.PI) } });
      left--;
    }
  }
  if (chosen.length === 0) return { start, spots: wanted.map(() => []), refused };

  const paths = findPathsOfTravel({
    obstacles: walked, origins: chosen.map(({ spot }) => ({ id: spot.id, at: spot.at, snapMm: ring + 200 })), targets: [{ id: "start", at: start }],
    // How narrow each way gets isn't asked, so read it as seldom as it goes.
    widthMm, sampleMm: Number.MAX_SAFE_INTEGER, throats: read.openings.map((o) => openingThroat(o, body, Math.min(input.doorWidthMm ?? widthMm, widthMm))), area, cellMm: GRID_MM, maxCells: 1.1 * GRID_CELLS,
  });
  const spots: StandingSpot[][] = wanted.map(() => []);
  for (const [i, { list, spot }] of chosen.entries()) {
    const into = spots[list];
    if (paths.routes[i]?.status !== "reached") refused.set(spot.id, "not_reached");
    else if (into && into.length < (wanted[list]?.count ?? 0)) into.push(spot);
  }
  return { start, spots, refused };
}
