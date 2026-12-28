// SPDX-License-Identifier: Apache-2.0
/**
 * The floor a body stands over between two heights: the plan shadow of the part of
 * it inside that band, as convex pieces.
 *
 * A mesh keeps its inside corners and its holes. A trim along three walls covers the
 * strip it stands on, not the room, and a ring leaves its middle open. The shadow is
 * found from the triangles: going straight up from a point inside the body, you leave
 * it through a face within the band or you reach the top of the band. So the shadow
 * is the plan of every face in the band, together with the body's section just under
 * the band's top. Both are swept into convex pieces that cover it once.
 *
 * That needs a closed mesh, one with an inside. Where a mesh has an open edge, the
 * open part is taken as the hull of what it has in the band, graded "outer".
 */
import type { ElementSolid, Piece } from "../drawing/solids";
import { convexHullCcw } from "../geometry";
import { areaConvexPieces, signedPolygonArea, xAt, type Edge } from "../placement/area-pieces";
import { clipPolygon3, planeCrossing } from "../polygon-clip3";
import type { RunPoint } from "../routing/types";
import type { Vec2 } from "../types";

export interface FootprintPiece {
  /** Convex, counter-clockwise, world millimetres. */
  readonly outline: readonly Vec2[];
  /** exact: the body's own shape, its corners to the micrometre. outer: larger than the body, never smaller. */
  readonly grade: "exact" | "outer";
}

export interface BodyFootprint {
  readonly pieces: readonly FootprintPiece[];
  /** True when a mesh is in the band but covers no floor (a standing sheet with no thickness). It is in the way, and no piece says so. */
  readonly flat: boolean;
}

/** Heights and crossings closer than this are the same, mm. */
const EPS = 1e-6;
/** Plan corners are taken to the micrometre, so faces that meet share a corner exactly. */
const PER_MM = 1000;
/** A piece no wider than this is rounding, mm. */
const SLIVER_MM = 0.002;
/** Edge visits one mesh may cost before its hull is taken instead. */
const MAX_WORK = 4_000_000;

/** A closed boundary in plan. A point is inside when the boundary winds round it. */
interface Ring {
  winding: number;
  /** Edges by their two corners, with how many more times the boundary runs from the lower number to the higher than back. */
  readonly net: Map<string, { readonly from: PlanCorner; readonly to: PlanCorner; turn: number }>;
}
interface PlanCorner extends Vec2 { readonly n: number }
interface Corner extends RunPoint { readonly n: number; joined: Corner }
interface RingEdge extends Edge { readonly bounds: Ring; readonly turn: number }
interface Shell { readonly ring: Ring; volume: number }

const newRing = (): Ring => ({ winding: 0, net: new Map() });

/** Each corner of a ring with the one after it. */
function sidesOf<T>(ring: readonly T[]): (readonly [T, T])[] {
  return ring.flatMap((a, i) => { const b = ring[(i + 1) % ring.length]; return b === undefined ? [] : [[a, b] as const]; });
}

function addEdge(ring: Ring, a: PlanCorner, b: PlanCorner): void {
  if (a === b) return;
  const [from, to] = a.n < b.n ? [a, b] : [b, a];
  const key = `${from.n},${to.n}`, turn = from === a ? 1 : -1, known = ring.net.get(key);
  if (known) known.turn += turn;
  else ring.net.set(key, { from, to, turn });
}

/** What the rings cover together, once, as convex pieces. Null when that costs more than `MAX_WORK`, or when a ring does not close. */
function coverOnce(rings: readonly Ring[]): Vec2[][] | null {
  const edges: RingEdge[] = [];
  for (const bounds of rings) for (const { from, to, turn } of bounds.net.values()) {
    if (turn === 0 || from.y === to.y) continue;
    const up = from.y < to.y, [low, high] = up ? [from, to] : [to, from];
    edges.push({ x0: low.x, y0: low.y, x1: high.x, y1: high.y, ring: 0, mid: 0, bounds, turn: up ? turn : -turn });
  }
  const lines = [...new Set(edges.flatMap((e) => [e.y0, e.y1]))].sort((a, b) => a - b);
  const waiting = edges.sort((a, b) => b.y0 - a.y0);
  const out: Vec2[][] = [];
  interface Open { readonly left: Edge; readonly right: Edge; readonly from: number }
  const close = (o: Open, y: number) => {
    const l0 = xAt(o.left, o.from), r0 = xAt(o.right, o.from), l1 = xAt(o.left, y), r1 = xAt(o.right, y);
    if (Math.max(r0 - l0, r1 - l1) <= SLIVER_MM) return;
    const piece: Vec2[] = [{ x: l0, y: o.from }];
    if (r0 - l0 > EPS) piece.push({ x: r0, y: o.from });
    piece.push({ x: r1, y });
    if (r1 - l1 > EPS) piece.push({ x: l1, y });
    out.push(piece);
  };
  let active: RingEdge[] = [], open = new Map<Edge, Open>(), work = 0, y = lines[0] ?? 0;
  for (const line of lines.slice(1)) while (y < line) {
    active = active.filter((e) => e.y1 > y);
    for (let e = waiting.at(-1); e && e.y0 <= y; e = waiting.at(-1)) { active.push(e); waiting.pop(); }
    // Bring the band's top down to the first place two edges cross, so their order is fixed inside it.
    let top = line;
    for (let end = top; ; top = end) {
      work += active.length;
      if (work > MAX_WORK) return null;
      const mid = (y + top) / 2;
      for (const e of active) e.mid = xAt(e, mid);
      active.sort((a, b) => a.mid - b.mid);
      let a: Edge | null = null;
      for (const b of active) {
        if (a) {
          const low = xAt(b, y) - xAt(a, y), gap = b.mid - a.mid, high = xAt(b, top) - xAt(a, top);
          const at = low < -EPS ? y + (mid - y) * (low / (low - gap)) : high < -EPS ? mid + (top - mid) * (gap / (gap - high)) : top;
          if (at > y + EPS) end = Math.min(end, at);
        }
        a = b;
      }
      if (end > top - EPS) break;
    }
    const still = new Map<Edge, Open>();
    let covered = 0, left: Edge | null = null;
    for (const e of active) {
      const was = e.bounds.winding !== 0;
      e.bounds.winding += e.turn;
      covered += Number(e.bounds.winding !== 0) - Number(was);
      if (covered > 0 && !left) left = e;
      else if (covered === 0 && left) {
        const below = open.get(left);
        still.set(left, below?.right === e ? below : { left, right: e, from: y });
        left = null;
      }
    }
    if (covered !== 0) return null;
    for (const o of open.values()) if (still.get(o.left) !== o) close(o, y);
    open = still;
    y = top;
  }
  for (const o of open.values()) close(o, y);
  return out;
}

/** The hull itself when the pieces fill it (a box, a cylinder): one outline to measure against in place of many. */
function asOneIfConvex(pieces: Vec2[][]): readonly Vec2[][] {
  if (pieces.length < 2) return pieces;
  const hull = convexHullCcw(pieces.flat());
  const covered = pieces.reduce((sum, p) => sum + signedPolygonArea(p), 0);
  const round = sidesOf(hull).reduce((sum, [p, q]) => sum + Math.hypot(q.x - p.x, q.y - p.y), 0);
  return signedPolygonArea(hull) - covered <= round / PER_MM ? [hull] : pieces;
}

/** The plan hull of the part of a convex body, given by its corners, between two heights. */
function convexPart(corners: readonly RunPoint[], bottom: number, top: number): Vec2[] {
  const out: Vec2[] = corners.filter((p) => p.z >= bottom && p.z <= top);
  for (const z of [bottom, top]) for (const a of corners) if (a.z < z) for (const b of corners) if (b.z > z) out.push(planeCrossing(a, b, a.z - z, b.z - z));
  return convexHullCcw(out);
}

function pieceFootprint(piece: Piece, bottom: number, top: number): FootprintPiece[] {
  const corners = [...piece.r0, ...piece.r1];
  let lo = Infinity, hi = -Infinity;
  for (const p of corners) { lo = Math.min(lo, p.z); hi = Math.max(hi, p.z); }
  if (!(hi > bottom + EPS && lo < top - EPS)) return [];
  if (piece.notched) return areaConvexPieces(piece.notched).map((outline) => ({ outline, grade: "exact" }));
  const upright = piece.r0.length === piece.r1.length && piece.r0.every((p, i) => {
    const q = piece.r1[i];
    return q !== undefined && Math.abs(p.x - q.x) < 1e-3 && Math.abs(p.y - q.y) < 1e-3;
  });
  // Upright between two level ends, or wholly in the band: nothing to cut.
  const whole = (lo >= bottom && hi <= top) || (upright && corners.every((p) => p.z === lo || p.z === hi));
  const outline = whole ? convexHullCcw(corners) : convexPart(corners, bottom, top);
  // A body with no plan area (a line) cannot narrow a passage below its own nothing.
  return outline.length >= 3 ? [{ outline, grade: upright ? "exact" : "outer" }] : [];
}

const root = (c: Corner): Corner => {
  while (c.joined !== c) { c.joined = c.joined.joined; c = c.joined; }
  return c;
};

function meshFootprint(mesh: NonNullable<ElementSolid["mesh"]>, bottom: number, top: number): BodyFootprint {
  const { positions, indices } = mesh;
  let lo = Infinity, hi = -Infinity;
  for (let i = 2; i < positions.length; i += 3) { const z = positions[i] ?? NaN; lo = Math.min(lo, z); hi = Math.max(hi, z); }
  if (hi <= bottom + EPS || lo >= top - EPS) return { pieces: [], flat: false };

  // Faces keep their own copy of a shared corner, so corners are matched by where they are.
  const byPlace = new Map<string, Corner>(), corners: Corner[] = [];
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i] ?? NaN, y = positions[i + 1] ?? NaN, z = positions[i + 2] ?? NaN;
    const key = `${Math.round(x * PER_MM)},${Math.round(y * PER_MM)},${Math.round(z * PER_MM)}`;
    let corner = byPlace.get(key);
    if (!corner) {
      const made = { x, y, z, n: byPlace.size } as Corner;
      made.joined = made;
      byPlace.set(key, corner = made);
    }
    corners.push(corner);
  }

  // A shell is the faces joined by their corners. It is closed when each of its edges is run as often one way as the other.
  const faces: (readonly [Corner, Corner, Corner])[] = [];
  const runs = new Map<number, { readonly at: Corner; turn: number }>();
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = corners[indices[t] ?? -1], b = corners[indices[t + 1] ?? -1], c = corners[indices[t + 2] ?? -1];
    if (!a || !b || !c || a === b || b === c || a === c) continue;
    const face = [a, b, c] as const;
    faces.push(face);
    root(b).joined = root(a);
    root(c).joined = root(a);
    for (const [p, q] of sidesOf(face)) {
      const key = Math.min(p.n, q.n) * byPlace.size + Math.max(p.n, q.n), turn = p.n < q.n ? 1 : -1, known = runs.get(key);
      if (known) known.turn += turn;
      else runs.set(key, { at: p, turn });
    }
  }
  const open = new Set<Corner>();
  for (const { at, turn } of runs.values()) if (turn !== 0) open.add(root(at));

  const planAt = new Map<string, PlanCorner>();
  const inPlan = (p: Vec2): PlanCorner => {
    const x = Math.round(p.x * PER_MM), y = Math.round(p.y * PER_MM), key = `${x},${y}`;
    const known = planAt.get(key);
    if (known) return known;
    const made = { x: x / PER_MM, y: y / PER_MM, n: planAt.size };
    planAt.set(key, made);
    return made;
  };
  const band = [{ normal: { x: 0, y: 0, z: 1 }, constant: -bottom }, { normal: { x: 0, y: 0, z: -1 }, constant: top }];
  const shadow = newRing(), shells = new Map<Corner, Shell>();
  const hulled = new Set<PlanCorner>(), all = new Set<PlanCorner>();
  const o = corners[0] ?? { x: 0, y: 0, z: 0 };
  for (const face of faces) {
    const [a, b, c] = face, own = root(a);
    const outside = Math.max(a.z, b.z, c.z) <= bottom + EPS || Math.min(a.z, b.z, c.z) >= top - EPS;
    const plan = outside ? [] : clipPolygon3(face, band, 0).map(inPlan);
    for (const p of plan) all.add(p);
    if (open.has(own)) {
      for (const p of plan) hulled.add(p);
      continue;
    }
    let shell = shells.get(own);
    if (!shell) shells.set(own, shell = { ring: newRing(), volume: 0 });
    shell.volume += (a.x - o.x) * ((b.y - o.y) * (c.z - o.z) - (b.z - o.z) * (c.y - o.y))
      - (a.y - o.y) * ((b.x - o.x) * (c.z - o.z) - (b.z - o.z) * (c.x - o.x))
      + (a.z - o.z) * ((b.x - o.x) * (c.y - o.y) - (b.y - o.y) * (c.x - o.x));
    // A face that looks down is turned over, so no two faces cancel each other's cover. An upright one has no plan.
    const area = signedPolygonArea(plan);
    if (area !== 0) for (const [p, q] of sidesOf(plan)) { if (area > 0) addEdge(shadow, p, q); else addEdge(shadow, q, p); }
    // The section just under the band's top: a corner on it counts as above.
    let up: PlanCorner | null = null, down: PlanCorner | null = null;
    for (const [p, q] of sidesOf(face)) {
      if ((p.z >= top) === (q.z >= top)) continue;
      const cut = inPlan(planeCrossing(p, q, p.z - top, q.z - top));
      if (p.z >= top) down = cut; else up = cut;
    }
    if (up && down) addEdge(shell.ring, down, up);
  }

  const pieces: FootprintPiece[] = [];
  const closed = [...shells.values()];
  const cover = coverOnce([shadow, ...closed.map((s) => s.ring)]);
  if (cover) {
    // A shell turned inside out beside the rest is a sealed hollow. It is filled here, which is more than the body.
    const main = closed.reduce((m, s) => (Math.abs(s.volume) > Math.abs(m) ? s.volume : m), 0);
    const grade = closed.some((s) => s.volume * main < 0) ? "outer" : "exact";
    for (const outline of asOneIfConvex(cover)) pieces.push({ outline, grade });
  }
  const hull = convexHullCcw(Array.from(cover ? hulled : all, ({ x, y }) => ({ x, y })));
  if (hull.length >= 3) pieces.push({ outline: hull, grade: "outer" });
  // An open sheet can project to a line even when a separate closed shell has area.
  const unrepresented = hull.length > 0 && hull.length < 3;
  return { pieces, flat: pieces.length === 0 || unrepresented };
}

/** The plan footprint of the part of `solid` between two heights, world millimetres. */
export function bodyFootprintInBand(solid: Pick<ElementSolid, "pieces" | "mesh">, bottomMm: number, topMm: number): BodyFootprint {
  const pieces = solid.pieces.flatMap((p) => pieceFootprint(p, bottomMm, topMm));
  if (!solid.mesh || solid.mesh.indices.length < 3) return { pieces, flat: false };
  const mesh = meshFootprint(solid.mesh, bottomMm, topMm);
  return { pieces: [...pieces, ...mesh.pieces], flat: mesh.flat };
}
