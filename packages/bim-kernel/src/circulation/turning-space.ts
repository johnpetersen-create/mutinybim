// SPDX-License-Identifier: Apache-2.0
/**
 * The largest circle that fits in a room clear of everything standing in a height band, and whether a diameter the
 * caller asks for fits. The room is its own outline; what stands in it is `planObstaclesInBand`, the bodies the
 * drawings and the 3D view use. The search halves cells and drops one only when nothing in it can beat the best
 * circle found, so it ends with two proven bounds. It knows no code and no standard diameter.
 */
import { polygonBounds } from "../drawing/polygon-clip";
import { areaRingsProblem } from "../placement/area-holes";
import { pointInOutline, pointSegmentDistanceMm } from "../geometry";
import { spaceOutlines } from "../spaces/space-geometry";
import type { ElementId, ModelState, Vec2 } from "../types";
import { pointOutlineDistance } from "./path-of-travel";
import { planObstaclesInBand, type HeightBand, type PlanObstacle } from "./plan-obstacles";

/** Cells looked at before the search stops and gives the bounds it has. */
const MAX_CELLS = 200_000;
/** A room edge this close to a body is that body's face, mm. */
const SAME_FACE_MM = 5;

export interface ClearCircle {
  readonly at: Vec2;
  /** The radius of a circle that fits there. 0 when no clear point was found, which doesn't prove there is none: see `atMostMm`. */
  readonly radiusMm: number;
  /** No circle in the outline has a radius above this. */
  readonly atMostMm: number;
}

const sidesOf = (ring: readonly Vec2[]): (readonly [Vec2, Vec2])[] => ring.map((a, i) => [a, ring[(i + 1) % ring.length] ?? a] as const);
function boxOf(ring: readonly Vec2[]): { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number } {
  const box = polygonBounds(ring);
  return box ? { x0: box.min.x, y0: box.min.y, x1: box.max.x, y1: box.max.y } : { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
}

/** The largest circle inside a simple outline and clear of convex obstacles, to `toleranceMm` of radius. Null when the outline has no width. */
export function largestClearCircle(outline: readonly Vec2[], obstacles: readonly PlanObstacle[], toleranceMm: number): ClearCircle | null {
  const room = boxOf(outline);
  const edges = sidesOf(outline);
  const near = obstacles.map((o) => ({ outline: o.outline, box: boxOf(o.outline) }))
    .filter(({ box }) => box.x0 <= room.x1 && box.x1 >= room.x0 && box.y0 <= room.y1 && box.y1 >= room.y0);
  /** Clear radius at a point: 0 outside the room or in a body. It never changes by more than the distance moved. */
  const clearAt = (p: Vec2): number => {
    if (!pointInOutline(p, outline)) return 0;
    let d = Infinity;
    for (const [a, b] of edges) d = Math.min(d, pointSegmentDistanceMm(p, a, b));
    for (const n of near) {
      const dx = Math.max(n.box.x0 - p.x, 0, p.x - n.box.x1);
      const dy = Math.max(n.box.y0 - p.y, 0, p.y - n.box.y1);
      if (dx * dx + dy * dy < d * d) d = Math.min(d, pointOutlineDistance(p, n.outline));
      if (d <= 0) return 0;
    }
    return d;
  };
  interface Cell { readonly p: Vec2; readonly half: number; readonly most: number }
  let best = { at: { x: (room.x0 + room.x1) / 2, y: (room.y0 + room.y1) / 2 }, radiusMm: 0 };
  let seen = 0;
  const cellAt = (p: Vec2, half: number): Cell => {
    const d = clearAt(p);
    seen++;
    if (d > best.radiusMm) best = { at: p, radiusMm: d };
    return { p, half, most: d + half * Math.SQRT2 };
  };
  const width = room.x1 - room.x0;
  const depth = room.y1 - room.y0;
  const upper = Math.min(width, depth) / 2;
  if (!(upper > 0) || !Number.isFinite(width) || !Number.isFinite(depth)) return null;
  // A sliver must not allocate millions of starting cells before the budget
  // check. Larger initial squares cover the same room, including its ends.
  const half = Math.max(upper, Math.max(width, depth) / (MAX_CELLS - 1));
  // Try the room's middle first, so a plain rectangle is found exactly.
  cellAt(best.at, 0);
  if (best.radiusMm >= upper) return { ...best, atMostMm: best.radiusMm };
  let cells: Cell[] = [];
  const nx = Math.ceil(width / (2 * half));
  const ny = Math.ceil(depth / (2 * half));
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
    cells.push(cellAt({ x: (room.x0 + room.x1) / 2 + (i - (nx - 1) / 2) * 2 * half, y: (room.y0 + room.y1) / 2 + (j - (ny - 1) / 2) * 2 * half }, half));
  }
  let dropped = 0;
  while (cells.length > 0) {
    const open: Cell[] = [];
    for (const c of cells) {
      if (c.most > best.radiusMm + toleranceMm) open.push(c);
      else dropped = Math.max(dropped, c.most);
    }
    if (seen + 4 * open.length > MAX_CELLS) return { ...best, atMostMm: Math.min(upper, open.reduce((m, c) => Math.max(m, c.most), Math.max(dropped, best.radiusMm))) };
    cells = open.flatMap((c) => {
      const h = c.half / 2;
      return [[-h, -h], [h, -h], [-h, h], [h, h]].map(([dx = 0, dy = 0]) => cellAt({ x: c.p.x + dx, y: c.p.y + dy }, h));
    });
  }
  return { ...best, atMostMm: Math.max(best.radiusMm, dropped) };
}

export interface TurningSpaceQuery {
  /** A space's id. */
  readonly spaceId: string;
  readonly diameterMm: number;
  /** Heights above the level's floor that must be clear. */
  readonly band: HeightBand;
  /** How close the bounds on the diameter should be, mm. Default 2. */
  readonly toleranceMm?: number;
}

/** What the circle stops at. */
export interface TurningSpaceLimit {
  /** The element, or null at a room edge with no body on it, such as a room separation line. */
  readonly elementId: string | null;
  /** The room's side, counted from 1 at its outline's first corner, for a room edge. */
  readonly side: number | null;
  /** Space left between the circle and it, mm. */
  readonly leftMm: number;
}

export interface TurningSpace {
  readonly spaceId: ElementId;
  readonly levelId: ElementId;
  readonly requiredMm: number;
  readonly bandMm: { readonly bottom: number; readonly top: number };
  readonly toleranceMm: number;
  /**
   * `fits`: a circle of the diameter asked for is clear at `centre`. `too_small`: proven that none is.
   * `uncertain`: the two bounds fall either side of it, or something wasn't read. `no_outline`: the room has no usable outline.
   */
  readonly result: "fits" | "too_small" | "uncertain" | "no_outline";
  /** Null when the search met no clear point. With a wide tolerance that doesn't prove there is none. */
  readonly centre: Vec2 | null;
  /** The largest circle found, and the most any circle could be. The real largest is between the two. `atMost` is null for a space made of several rooms: a circle across two of them isn't looked for. */
  readonly diameterMm: { readonly found: number; readonly atMost: number | null };
  readonly limitedBy: readonly TurningSpaceLimit[];
  /** Bodies known only by an outer hull, when that hull is what keeps the two bounds apart. */
  readonly outerOnly: readonly string[];
  /** Elements on the level whose body couldn't be read. While any is listed, nothing is said to fit. */
  readonly unread: readonly string[];
}

const down = (mm: number): number => Math.floor(mm * 10 + 1e-6) / 10;
const up = (mm: number): number => (Math.ceil(mm * 10 - 1e-6) + 0) / 10;

export function turningSpace(model: ModelState, query: TurningSpaceQuery): TurningSpace {
  const space = model.elements[query.spaceId];
  if (space?.kind !== "space") throw new Error(`"${query.spaceId}" isn't a room in this model.`);
  const levelId = space.levelId;
  if (!levelId) throw new Error(`"${query.spaceId}" isn't on a level.`);
  const tolerance = query.toleranceMm ?? 2;
  if (!(Number.isFinite(query.diameterMm) && query.diameterMm > 0)) throw new Error("The diameter must be above zero.");
  if (!(Number.isFinite(tolerance) && tolerance >= 0.1)) throw new Error("The tolerance must be at least 0.1 mm.");
  const read = planObstaclesInBand(model, levelId, query.band);
  const about = {
    spaceId: space.id, levelId, requiredMm: query.diameterMm,
    bandMm: { bottom: query.band.bottomMm, top: query.band.topMm }, toleranceMm: tolerance, unread: read.unread,
  };
  // An open bounded space retains its last closed outline for display.
  const outlines = space.bounds.kind === "bounded" && space.bounds.open ? [] : spaceOutlines(model.elements, space);
  if (outlines.length === 0 || outlines.some((o) => o.length < 3 || areaRingsProblem(o, []) !== null)) {
    return { ...about, result: "no_outline", centre: null, diameterMm: { found: 0, atMost: 0 }, limitedBy: [], outerOnly: [] };
  }

  let found: (ClearCircle & { readonly outline: readonly Vec2[] }) | null = null;
  let atMost = 0;
  const exact = read.obstacles.filter((o) => o.grade === "exact");
  const outerOnly = new Set<string>();
  for (const outline of outlines) {
    const box = boxOf(outline);
    const outer = read.obstacles.filter((o) => o.grade === "outer").filter((o) => {
      const b = boxOf(o.outline);
      return b.x0 <= box.x1 && b.x1 >= box.x0 && b.y0 <= box.y1 && b.y1 >= box.y0;
    });
    const circle = largestClearCircle(outline, read.obstacles, tolerance / 2);
    if (circle && circle.radiusMm > 0 && (!found || circle.radiusMm > found.radiusMm)) found = { ...circle, outline };
    // A hull can be larger than its body, so the most there could be is found without the hulls.
    for (const o of outer) outerOnly.add(o.id);
    const most = outer.length > 0 ? largestClearCircle(outline, exact, tolerance / 2) : circle;
    atMost = Math.max(atMost, most?.atMostMm ?? 0);
  }
  const diameterMm = { found: down(2 * (found?.radiusMm ?? 0)), atMost: outlines.length > 1 ? null : up(2 * atMost) };
  return {
    ...about,
    result: diameterMm.atMost !== null && diameterMm.atMost < query.diameterMm ? "too_small" : diameterMm.found >= query.diameterMm && read.unread.length === 0 ? "fits" : "uncertain",
    centre: found ? { x: Math.round(found.at.x * 1000) / 1000, y: Math.round(found.at.y * 1000) / 1000 } : null,
    diameterMm,
    limitedBy: found ? limitsOf(found, found.outline, read.obstacles, tolerance) : [],
    outerOnly: 2 * (atMost - (found?.radiusMm ?? 0)) > tolerance ? [...outerOnly].sort() : [],
  };
}

function limitsOf(circle: ClearCircle, outline: readonly Vec2[], obstacles: readonly PlanObstacle[], tolerance: number): TurningSpaceLimit[] {
  const reach = circle.radiusMm + tolerance;
  const left = new Map<string, number>();
  for (const o of obstacles) {
    const d = pointOutlineDistance(circle.at, o.outline);
    if (d <= reach) left.set(o.id, Math.min(left.get(o.id) ?? Infinity, d - circle.radiusMm));
  }
  const limits: TurningSpaceLimit[] = [...left].map(([elementId, d]) => ({ elementId, side: null, leftMm: up(Math.max(0, d)) }));
  sidesOf(outline).forEach(([a, b], i) => {
    const d = pointSegmentDistanceMm(circle.at, a, b);
    if (d > reach) return;
    const dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((circle.at.x - a.x) * dx + (circle.at.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    const touch = { x: a.x + dx * t, y: a.y + dy * t };
    if (obstacles.some((o) => pointOutlineDistance(touch, o.outline) <= SAME_FACE_MM)) return;
    limits.push({ elementId: null, side: i + 1, leftMm: up(Math.max(0, d - circle.radiusMm)) });
  });
  return limits.sort((a, b) => a.leftMm - b.leftMm || (a.elementId ?? "~").localeCompare(b.elementId ?? "~") || (a.side ?? 0) - (b.side ?? 0));
}
