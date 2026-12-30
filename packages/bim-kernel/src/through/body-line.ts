import { asCeiling } from "../ceilings/read";
import { ceilingBody } from "../drawing/layer-bodies";
import { elementSolid, type Piece } from "../drawing/solids";
import { levelOf } from "../fields/providers/level-room";
import { convexHullCcw, distanceToOutline, pointInOutline, segmentSpansInOutline } from "../geometry";
import { kindRowOf } from "../kinds/rows";
import { viewFloorMm } from "../levels";
import { phaseStandingOf } from "../organization/standing";
import { activePackSet } from "../packs/scope";
import type { PackSet } from "../packs/set";
import { areaConvexPieces, isConvexRing } from "../placement/area-pieces";
import { slabTop } from "../placement/slab-top";
import type { RunPoint } from "../routing/types";
import { rayIntersectsAabb } from "../spatial-occlusion";
import { readonlyElementValues } from "../store";
import type { BimElement, ModelState, Vec2 } from "../types";
import { elementsAabb, type Point3 } from "../view3d";

/**
 * Elements as straight lines meet them: upright prisms with flat tops and
 * bottoms where a body is made of those, triangles where it isn't. The bodies
 * are the drawing kernel's own, so what a line meets is what a section or a 3D
 * view draws. World millimetres.
 */

const COMPLETE = "pf-complete";

/** z = c + ax * x + ay * y. */
export interface BodyPlane {
  readonly c: number;
  readonly ax: number;
  readonly ay: number;
}

/** An upright prism (plan outline and holes; planar bottom and top). */
interface Prism {
  readonly outline: readonly Vec2[];
  readonly holes: readonly (readonly Vec2[])[];
  readonly bottom: BodyPlane;
  readonly top: BodyPlane;
}

/** One upward-facing triangle of an open height surface, indexed in plan. */
interface SurfaceTri {
  readonly ax: number;
  readonly ay: number;
  readonly az: number;
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  readonly det: number;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/** Plan spatial grid over an open height surface's triangles (solid everywhere at or below the surface). */
interface SurfaceGrid {
  readonly tris: readonly SurfaceTri[];
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly gridN: number;
  readonly cellW: number;
  readonly cellH: number;
  readonly cells: ReadonlyMap<number, readonly number[]>;
  readonly stamp: Uint32Array;
  queryStamp: number;
}

/** One element as straight lines meet it. */
export interface LineBody {
  readonly id: string;
  readonly prisms: readonly Prism[];
  /** Triangles, nine numbers each (three corners). */
  readonly tris: Float64Array;
  /** Present when `tris` comes from an open height surface (`WorldMesh.surface`). */
  readonly surface?: SurfaceGrid;
  readonly min: Point3;
  readonly max: Point3;
}

interface PlanBox {
  readonly id: string;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

type Elements = ModelState["elements"];

const BODY_CACHE = new WeakMap<Elements, WeakMap<PackSet, Map<string, LineBody | null>>>();
const PLAN_CACHE = new WeakMap<Elements, WeakMap<PackSet, readonly PlanBox[]>>();
const EPS_T = 1e-6;
/** Records that are never a body in the building, whatever else they say. */
export const NO_BODY_KINDS: readonly string[] = ["load_point", "view", "view_template", "sheet", "sheet_set", "viewport", "drawing_item", "level", "tag", "dimension", "grid"];
const NO_BODY: ReadonlySet<string> = new Set(NO_BODY_KINDS);

const plane = (c: number, ax = 0, ay = 0): BodyPlane => ({ c, ax, ay });
export const planeZ = (pl: BodyPlane, x: number, y: number) => pl.c + pl.ax * x + pl.ay * y;

function floorOf(model: ModelState, el: BimElement): number {
  return levelOf(model.elements, el)?.elevationMm ?? viewFloorMm(model, el.partition?.level) ?? 0;
}

/** The plane through a ring of points (null when they don't span one, seen from above). */
function planeThrough(ring: readonly RunPoint[]): BodyPlane | null {
  const a = ring[0];
  if (!a || ring.length < 3) return null;
  let best: { b: RunPoint; c: RunPoint; area: number } | null = null;
  for (let i = 1; i + 1 < ring.length; i++) {
    const b = ring[i] as RunPoint;
    const c = ring[i + 1] as RunPoint;
    const area = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
    if (!best || area > best.area) best = { b, c, area };
  }
  if (!best || best.area < 1) return null;
  const { b, c } = best;
  const det = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const ax = ((b.z - a.z) * (c.y - a.y) - (b.y - a.y) * (c.z - a.z)) / det;
  const ay = ((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x)) / det;
  return plane(a.z - ax * a.x - ay * a.y, ax, ay);
}

/** A piece standing straight up (each top corner over its bottom corner) as a prism; null for any other loft. */
function pieceAsPrism(piece: Piece): Prism | null {
  const { r0, r1 } = piece;
  if (r0.length < 3 || r0.length !== r1.length) return null;
  for (let i = 0; i < r0.length; i++) {
    const a = r0[i] as RunPoint;
    const b = r1[i] as RunPoint;
    if (Math.abs(a.x - b.x) > 0.5 || Math.abs(a.y - b.y) > 0.5) return null;
  }
  const p0 = planeThrough(r0);
  const p1 = planeThrough(r1);
  if (!p0 || !p1) return null;
  const zr0 = r0.reduce((s, q) => s + q.z, 0);
  const zr1 = r1.reduce((s, q) => s + q.z, 0);
  return { outline: r0.map((q) => ({ x: q.x, y: q.y })), holes: [], bottom: zr0 <= zr1 ? p0 : p1, top: zr0 <= zr1 ? p1 : p0 };
}

/** Any loft as triangles: its sides and both (convex) ends. */
function pieceTris(piece: Piece, out: number[]): void {
  const { r0, r1 } = piece;
  const n = Math.min(r0.length, r1.length);
  const push = (a: RunPoint, b: RunPoint, c: RunPoint) => out.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  for (let i = 0; i < n; i++) {
    const a = r0[i] as RunPoint;
    const b = r0[(i + 1) % n] as RunPoint;
    const c = r1[(i + 1) % n] as RunPoint;
    const d = r1[i] as RunPoint;
    push(a, b, c);
    push(a, c, d);
  }
  for (let i = 1; i + 1 < n; i++) {
    push(r0[0] as RunPoint, r0[i] as RunPoint, r0[i + 1] as RunPoint);
    push(r1[0] as RunPoint, r1[i] as RunPoint, r1[i + 1] as RunPoint);
  }
}

function boundsOf(prisms: readonly Prism[], tris: ArrayLike<number>): { min: Point3; max: Point3 } | null {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  const take = (x: number, y: number, z: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  };
  for (const pr of prisms) for (const q of pr.outline) {
    take(q.x, q.y, planeZ(pr.bottom, q.x, q.y));
    take(q.x, q.y, planeZ(pr.top, q.x, q.y));
  }
  for (let i = 0; i + 2 < tris.length; i += 3) take(tris[i] as number, tris[i + 1] as number, tris[i + 2] as number);
  return Number.isFinite(minX) ? { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } } : null;
}

/** A slab as the sections draw it: its outline and holes, its top plane (flat or sloped), its underside plumb below. */
function slabPrism(model: ModelState, el: Extract<BimElement, { kind: "slab" }>): Prism | null {
  if (el.outline.length < 3) return null;
  const t = slabTop(el);
  const floor = floorOf(model, el);
  const rise = t.tilt?.rise ?? { x: 0, y: 0 };
  const top = plane(floor + t.topMm - rise.x * t.at.x - rise.y * t.at.y, rise.x, rise.y);
  const holes = el.placement?.kind === "area" ? el.placement.holes ?? [] : [];
  return { outline: el.outline, holes, bottom: plane(top.c - Math.max(1, el.thickness), top.ax, top.ay), top };
}

/** Turn the triangles from `from` on so they face out of the closed body they make: a loft's rings run either way round. */
function faceOut(tris: number[], from: number): void {
  const at = (i: number) => tris[i] ?? 0;
  const [ox, oy, oz] = [at(from), at(from + 1), at(from + 2)];
  let volume = 0;
  for (let i = from; i + 8 < tris.length; i += 9) {
    const [ax, ay, az] = [at(i) - ox, at(i + 1) - oy, at(i + 2) - oz];
    const [bx, by, bz] = [at(i + 3) - ox, at(i + 4) - oy, at(i + 5) - oz];
    const [cx, cy, cz] = [at(i + 6) - ox, at(i + 7) - oy, at(i + 8) - oz];
    volume += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  if (volume >= 0) return;
  for (let i = from; i + 8 < tris.length; i += 9) {
    for (let k = 3; k < 6; k++) {
      const was = at(i + k);
      tris[i + k] = at(i + k + 3);
      tris[i + k + 3] = was;
    }
  }
}

function buildSurfaceGrid(tris: Float64Array, from: number): SurfaceGrid | undefined {
  const list: SurfaceTri[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = from; i + 8 < tris.length; i += 9) {
    const ax = tris[i] ?? 0;
    const ay = tris[i + 1] ?? 0;
    const az = tris[i + 2] ?? 0;
    const bx = tris[i + 3] ?? 0;
    const by = tris[i + 4] ?? 0;
    const bz = tris[i + 5] ?? 0;
    const cx = tris[i + 6] ?? 0;
    const cy = tris[i + 7] ?? 0;
    const cz = tris[i + 8] ?? 0;
    const det = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(det) <= 1e-6) continue;
    const tMinX = Math.min(ax, bx, cx);
    const tMinY = Math.min(ay, by, cy);
    const tMaxX = Math.max(ax, bx, cx);
    const tMaxY = Math.max(ay, by, cy);
    if (tMinX < minX) minX = tMinX;
    if (tMinY < minY) minY = tMinY;
    if (tMaxX > maxX) maxX = tMaxX;
    if (tMaxY > maxY) maxY = tMaxY;
    list.push({ ax, ay, az, bx, by, bz, cx, cy, cz, det, minX: tMinX, minY: tMinY, maxX: tMaxX, maxY: tMaxY });
  }
  if (list.length === 0 || !Number.isFinite(minX)) return undefined;
  const gridN = Math.max(1, Math.min(64, Math.ceil(Math.sqrt(list.length))));
  const cellW = Math.max(1, maxX - minX) / gridN;
  const cellH = Math.max(1, maxY - minY) / gridN;
  const clamp = (v: number) => Math.max(0, Math.min(gridN - 1, v));
  const cells = new Map<number, number[]>();
  for (let k = 0; k < list.length; k++) {
    const t = list[k] as SurfaceTri;
    const ix0 = clamp(Math.floor((t.minX - minX) / cellW));
    const ix1 = clamp(Math.floor((t.maxX - minX) / cellW));
    const iy0 = clamp(Math.floor((t.minY - minY) / cellH));
    const iy1 = clamp(Math.floor((t.maxY - minY) / cellH));
    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iy = iy0; iy <= iy1; iy++) {
        const key = iy * gridN + ix;
        const bucket = cells.get(key);
        if (bucket) bucket.push(k);
        else cells.set(key, [k]);
      }
    }
  }
  return { tris: list, minX, minY, maxX, maxY, gridN, cellW, cellH, cells, stamp: new Uint32Array(list.length), queryStamp: 0 };
}

function buildBody(model: ModelState, el: BimElement): LineBody | null {
  const prisms: Prism[] = [];
  const tris: number[] = [];
  let surfaceStart: number | null = null;
  const ceiling = asCeiling(el);
  if (el.kind === "slab") {
    const pr = slabPrism(model, el);
    if (pr) prisms.push(pr);
  } else if (ceiling) {
    const body = ceilingBody(ceiling, floorOf(model, el));
    if (body) {
      const { tilt } = body;
      const face = (z: number) => plane(z - (tilt ? tilt.rise.x * tilt.at.x + tilt.rise.y * tilt.at.y : 0), tilt?.rise.x, tilt?.rise.y);
      prisms.push({ outline: body.outline, holes: body.holes, bottom: face(body.z0), top: face(body.z1) });
    }
  } else {
    // As the completed active phase draws it: no door that is not built yet to see through.
    const solid = elementSolid(model, el, floorOf(model, el), "display", phaseStandingOf(model, { phaseFilterId: COMPLETE }));
    if (!solid) return null;
    for (const piece of solid.pieces) {
      const pr = pieceAsPrism(piece);
      if (pr) prisms.push(pr);
      else {
        const from = tris.length;
        pieceTris(piece, tris);
        faceOut(tris, from);
      }
    }
    if (solid.mesh) {
      const { positions, indices } = solid.mesh;
      const from = tris.length;
      const isSurface = solid.mesh.surface === true;
      for (let i = 0; i + 2 < indices.length; i += 3) {
        const v0 = (indices[i] as number) * 3;
        const v1 = (indices[i + 1] as number) * 3;
        const v2 = (indices[i + 2] as number) * 3;
        const ax = positions[v0] as number;
        const ay = positions[v0 + 1] as number;
        const az = positions[v0 + 2] as number;
        let bx = positions[v1] as number;
        let by = positions[v1 + 1] as number;
        let bz = positions[v1 + 2] as number;
        let cx = positions[v2] as number;
        let cy = positions[v2 + 1] as number;
        let cz = positions[v2 + 2] as number;
        // Open height surfaces have no enclosed volume; keep every triangle facing upward (+Z) instead of running closed-volume faceOut.
        if (isSurface && (bx - ax) * (cy - ay) - (by - ay) * (cx - ax) < 0) {
          const tx = bx;
          const ty = by;
          const tz = bz;
          bx = cx;
          by = cy;
          bz = cz;
          cx = tx;
          cy = ty;
          cz = tz;
        }
        tris.push(ax, ay, az, bx, by, bz, cx, cy, cz);
      }
      if (isSurface) surfaceStart = from;
      else faceOut(tris, from);
    }
  }
  const flat = Float64Array.from(tris);
  const b = boundsOf(prisms, flat);
  if (!b) return null;
  const surface = surfaceStart !== null ? buildSurfaceGrid(flat, surfaceStart) : undefined;
  return { id: el.id, prisms, tris: flat, ...(surface ? { surface } : {}), min: b.min, max: b.max };
}

/** The element as lines meet it, built once per revision and active pack set. Null when it has no body. */
export function lineBodyOf(model: ModelState, id: string): LineBody | null {
  const packs = activePackSet();
  let byPack = BODY_CACHE.get(model.elements);
  if (!byPack) {
    byPack = new WeakMap();
    BODY_CACHE.set(model.elements, byPack);
  }
  let cache = byPack.get(packs);
  if (!cache) {
    cache = new Map();
    byPack.set(packs, cache);
  }
  if (cache.has(id)) return cache.get(id) ?? null;
  const el = model.elements[id];
  const built = el && !isDeleted(el) ? buildBody(model, el) : null;
  cache.set(id, built);
  return built;
}

function isDeleted(el: BimElement): boolean {
  return "deleted" in el && el.deleted === true;
}

/** Plan bounds of every element that may have a body, once per model revision and active pack set. */
export function bodyPlanBoxes(model: ModelState): readonly PlanBox[] {
  const packs = activePackSet();
  let byPack = PLAN_CACHE.get(model.elements);
  const cached = byPack?.get(packs);
  if (cached) return cached;
  const standing = phaseStandingOf(model, { phaseFilterId: COMPLETE });
  const out: PlanBox[] = [];
  for (const el of readonlyElementValues(model.elements)) {
    if (NO_BODY.has(el.kind) || isDeleted(el)) continue;
    const surfaceBounds = kindRowOf(el.kind)?.surfaceQuery?.(el, model.elements)?.boundsMm();
    if (surfaceBounds) {
      out.push({ id: el.id, minX: surfaceBounds.minX, minY: surfaceBounds.minY, maxX: surfaceBounds.maxX, maxY: surfaceBounds.maxY });
      continue;
    }
    // Insertion points and path endpoints cannot bound wide parts or curved
    // routes. Keep just the extents here and build ray geometry on demand.
    const box = el.kind === "slab" || el.kind === "ceiling" ? lineBodyOf(model, el.id) : elementsAabb(model, [el.id], { solidOnly: true, standing });
    if (box) out.push({ id: el.id, minX: box.min.x, minY: box.min.y, maxX: box.max.x, maxY: box.max.y });
  }
  if (!byPack) {
    byPack = new WeakMap();
    PLAN_CACHE.set(model.elements, byPack);
  }
  byPack.set(packs, out);
  return out;
}

// ── Segment tests ────────────────────────────────────────────────────────────

/** Where on [lo, hi] the line h0 + h1 t is above zero. */
function positiveOn(h0: number, h1: number, lo: number, hi: number): [number, number] | null {
  if (Math.abs(h1) < 1e-12) return h0 > 0 ? [lo, hi] : null;
  const r = -h0 / h1;
  const span: [number, number] = h1 > 0 ? [Math.max(lo, r), hi] : [lo, Math.min(hi, r)];
  return span[1] - span[0] > 1e-9 ? span : null;
}

/** First parameter on (0, 1) where segment a→b is inside the prism (with the grazing tolerance), or null. */
function prismHit(pr: Prism, a: Point3, b: Point3, tolMm: number): number | null {
  const a2 = { x: a.x, y: a.y };
  const b2 = { x: b.x, y: b.y };
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  let spans: Array<[number, number]>;
  if (len < 1) {
    const inside = segmentSpansInOutline(pr.outline, { x: a.x - 0.5, y: a.y }, { x: a.x + 0.5, y: a.y }, pr.holes).length > 0;
    spans = inside ? [[0, 1]] : [];
  } else {
    spans = segmentSpansInOutline(pr.outline, a2, b2, pr.holes).map(([s0, s1]) => [s0 / len, s1 / len]);
  }
  const rz = b.z - a.z;
  let best: number | null = null;
  for (const [t0, t1] of spans) {
    const lo = Math.max(t0, EPS_T);
    const hi = Math.min(t1, 1 - EPS_T);
    if (hi <= lo) continue;
    // Above the bottom: z(t) - bottom(t) - tol > 0; below the top: top(t) - z(t) - tol > 0.
    const bot0 = planeZ(pr.bottom, a.x, a.y);
    const bot1 = pr.bottom.ax * (b.x - a.x) + pr.bottom.ay * (b.y - a.y);
    const top0 = planeZ(pr.top, a.x, a.y);
    const top1 = pr.top.ax * (b.x - a.x) + pr.top.ay * (b.y - a.y);
    const above = positiveOn(a.z - bot0 - tolMm, rz - bot1, lo, hi);
    if (!above) continue;
    const below = positiveOn(top0 - a.z - tolMm, top1 - rz, above[0], above[1]);
    if (!below) continue;
    if (best === null || below[0] < best) best = below[0];
  }
  return best;
}

/** Segment a→b against one triangle (Möller–Trumbore): the parameter on (0, 1), or null. */
function triHit(t: Float64Array, i: number, a: Point3, b: Point3): number | null {
  const v0x = t[i] as number;
  const v0y = t[i + 1] as number;
  const v0z = t[i + 2] as number;
  const e1x = (t[i + 3] as number) - v0x;
  const e1y = (t[i + 4] as number) - v0y;
  const e1z = (t[i + 5] as number) - v0z;
  const e2x = (t[i + 6] as number) - v0x;
  const e2y = (t[i + 7] as number) - v0y;
  const e2z = (t[i + 8] as number) - v0z;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const px = dy * e2z - dz * e2y;
  const py = dz * e2x - dx * e2z;
  const pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-9) return null;
  const inv = 1 / det;
  const sx = a.x - v0x;
  const sy = a.y - v0y;
  const sz = a.z - v0z;
  const u = (sx * px + sy * py + sz * pz) * inv;
  if (u < 0 || u > 1) return null;
  const qx = sy * e1z - sz * e1y;
  const qy = sz * e1x - sx * e1z;
  const qz = sx * e1y - sy * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < 0 || u + v > 1) return null;
  const tt = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return tt > EPS_T && tt < 1 - EPS_T ? tt : null;
}

/** Where a line is inside a body, as parameters along segment a→b. `to` null: it goes in and nothing says where it comes out (a surface that isn't closed). */
export interface BodySpan {
  readonly from: number;
  readonly to: number | null;
}

/** Every stretch of a→b inside one prism. */
function prismSpans(pr: Prism, a: Point3, b: Point3): BodySpan[] {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  // A plumb line has no length in plan to measure along.
  const plan: Array<[number, number]> = len < 1e-3
    ? segmentSpansInOutline(pr.outline, { x: a.x - 0.5, y: a.y }, { x: a.x + 0.5, y: a.y }, pr.holes).some(([s0, s1]) => s0 <= 0.5 && s1 >= 0.5) ? [[0, 1]] : []
    : segmentSpansInOutline(pr.outline, a, b, pr.holes).map(([s0, s1]) => [s0 / len, s1 / len]);
  const rise = (at: BodyPlane) => b.z - a.z - at.ax * (b.x - a.x) - at.ay * (b.y - a.y);
  return plan.flatMap(([t0, t1]) => {
    const above = positiveOn(a.z - planeZ(pr.bottom, a.x, a.y), rise(pr.bottom), t0, t1);
    const both = above && positiveOn(planeZ(pr.top, a.x, a.y) - a.z, -rise(pr.top), above[0], above[1]);
    return both ? [{ from: both[0], to: both[1] }] : [];
  });
}

/** Whether triangle `i` faces the way `a` looks from: a line from a to b goes in through it. */
function facesBack(t: Float64Array, i: number, a: Point3, b: Point3): boolean {
  const n = triNormal(t, i);
  return n.x * (b.x - a.x) + n.y * (b.y - a.y) + n.z * (b.z - a.z) < 0;
}

function triNormal(t: Float64Array, i: number): Point3 {
  const at = (k: number) => t[i + k] ?? 0;
  const ux = at(3) - at(0), uy = at(4) - at(1), uz = at(5) - at(2), vx = at(6) - at(0), vy = at(7) - at(1), vz = at(8) - at(2);
  return { x: uy * vz - uz * vy, y: uz * vx - ux * vz, z: ux * vy - uy * vx };
}

/** Two crossings this close along the segment, facing the same way, are one: the line runs through an edge two triangles share. */
const SAME_CROSSING = 1e-7;

function meshSpans(tris: Float64Array, a: Point3, b: Point3): BodySpan[] {
  const hits: { readonly t: number; readonly goesIn: boolean }[] = [];
  for (let i = 0; i + 8 < tris.length; i += 9) {
    const t = triHit(tris, i, a, b);
    if (t !== null) hits.push({ t, goesIn: facesBack(tris, i, a, b) });
  }
  hits.sort((p, q) => p.t - q.t);
  const out: BodySpan[] = [];
  let inside = 0;
  let from = 0;
  for (const [i, hit] of hits.entries()) {
    if (hits.slice(0, i).some((was) => was.goesIn === hit.goesIn && hit.t - was.t < SAME_CROSSING)) continue;
    if (hit.goesIn) {
      if (inside++ === 0) from = hit.t;
    } else if (inside === 0) {
      // Out without going in: the segment starts inside it.
      if (out.length === 0) out.push({ from: 0, to: hit.t });
    } else if (--inside === 0) out.push({ from, to: hit.t });
  }
  if (inside > 0) out.push({ from, to: null });
  return out;
}

const crossesBox = ({ min, max }: LineBody, a: Point3, b: Point3): boolean =>
  rayIntersectsAabb(min.x - 1, max.x + 1, min.y - 1, max.y + 1, min.z - 1, max.z + 1, a.x, a.y, a.z, b.x - a.x, b.y - a.y, b.z - a.z);

/** Every stretch of a→b inside the body, in order. Stretches that touch or overlap are one, so an element made of several pieces reads as itself. */
export function bodySpans(body: LineBody, a: Point3, b: Point3): BodySpan[] {
  if (!crossesBox(body, a, b)) return [];
  const all = [...body.prisms.flatMap((pr) => prismSpans(pr, a, b)), ...meshSpans(body.tris, a, b)].sort((p, q) => p.from - q.from);
  const out: BodySpan[] = [];
  for (const span of all) {
    const last = out[out.length - 1];
    if (!last || (last.to ?? last.from) < span.from - SAME_CROSSING) out.push(span);
    else if (span.to !== null && (last.to === null || span.to > last.to)) out[out.length - 1] = { from: last.from, to: span.to };
  }
  return out;
}

/** The way the body's surface faces where a→b first goes in, a unit vector toward `a`. Null when it never does. */
export function entryNormal(body: LineBody, a: Point3, b: Point3): Point3 | null {
  if (!crossesBox(body, a, b)) return null;
  const way = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
  let first = Infinity;
  let normal: Point3 | null = null;
  const take = (n: Point3) => {
    const long = Math.hypot(n.x, n.y, n.z) * (n.x * way.x + n.y * way.y + n.z * way.z > 0 ? -1 : 1);
    if (long !== 0) normal = { x: n.x / long, y: n.y / long, z: n.z / long };
  };
  for (const pr of body.prisms) {
    const t = prismSpans(pr, a, b)[0]?.from;
    if (t === undefined || t >= first) continue;
    first = t;
    const at = { x: a.x + way.x * t, y: a.y + way.y * t, z: a.z + way.z * t };
    let near = Infinity;
    const side = (away: number, n: Point3) => {
      if (away >= near || Math.abs(n.x * way.x + n.y * way.y + n.z * way.z) < 1e-9) return;
      near = away;
      take(n);
    };
    for (const face of [pr.bottom, pr.top]) side(Math.abs(at.z - planeZ(face, at.x, at.y)), { x: -face.ax, y: -face.ay, z: 1 });
    for (const ring of [pr.outline, ...pr.holes]) {
      for (const [i, p] of ring.entries()) {
        const q = ring[(i + 1) % ring.length] ?? p;
        const long = Math.hypot(q.x - p.x, q.y - p.y);
        if (long < 1e-6) continue;
        const along = ((at.x - p.x) * (q.x - p.x) + (at.y - p.y) * (q.y - p.y)) / long;
        const past = Math.max(0, -along, along - long);
        side(Math.hypot(((at.x - p.x) * (q.y - p.y) - (at.y - p.y) * (q.x - p.x)) / long, past), { x: q.y - p.y, y: p.x - q.x, z: 0 });
      }
    }
  }
  for (let i = 0; i + 8 < body.tris.length; i += 9) {
    const t = triHit(body.tris, i, a, b);
    if (t === null || t >= first) continue;
    first = t;
    take(triNormal(body.tris, i));
  }
  return normal;
}

/** A piece this many times as long as it is wide has a size across that says more than its length. */
const LONG = 3;

/** The two sizes across the long straight piece at a point in the body, smaller first, mm. Null when no such piece is there. */
export function longPieceAcross(body: LineBody, p: Point3): readonly [number, number] | null {
  for (const pr of body.prisms) {
    const [a, b, c, d] = pr.outline;
    if (!a || !b || !c || !d || pr.outline.length !== 4) continue;
    if (p.z < planeZ(pr.bottom, p.x, p.y) - 0.01 || p.z > planeZ(pr.top, p.x, p.y) + 0.01) continue;
    if (segmentSpansInOutline(pr.outline, { x: p.x - 0.01, y: p.y }, { x: p.x + 0.01, y: p.y }).length === 0) continue;
    const sizes = [Math.hypot(b.x - a.x, b.y - a.y), Math.hypot(c.x - b.x, c.y - b.y), planeZ(pr.top, p.x, p.y) - planeZ(pr.bottom, p.x, p.y)].sort((q, r) => q - r);
    const [thin = 0, wide = 0, long = 0] = sizes;
    if (long >= LONG * wide) return [thin, wide];
  }
  return null;
}

/** Convex pieces only. Prism corners come in bottom/top pairs around the rim. */
function* bodyPieces(body: LineBody): Generator<readonly Point3[], void> {
  for (const pr of body.prisms) {
    const parts = !pr.holes.length && isConvexRing(pr.outline) ? [pr.outline] : areaConvexPieces(pr.outline, pr.holes);
    for (const ring of parts) yield ring.flatMap((q) => [pr.bottom, pr.top].map((face) => ({ x: q.x, y: q.y, z: planeZ(face, q.x, q.y) })));
  }
  const t = body.tris;
  for (let i = 0; i + 8 < t.length; i += 9) yield [0, 3, 6].map((k) => ({ x: t[i + k] ?? 0, y: t[i + k + 1] ?? 0, z: t[i + k + 2] ?? 0 }));
}

/** A finite cylinder in world coordinates. The bounds can meet the disc and
 * the depth range at different points, so they only reject candidates. */
export function bodyMeetsCylinder(body: LineBody, at: Point3, axis: Point3, frame: { readonly u: Point3; readonly v: Point3 }, radiusMm: number, fromMm: number, toMm: number): boolean {
  const { u, v } = frame;
  const ways = [u, v, axis] as const;
  const low = [0, 0, 0], high = [0, 0, 0];
  const meets = (corners: readonly Point3[]): boolean => {
    low.fill(Infinity);
    high.fill(-Infinity);
    for (const p of corners) {
      for (let k = 0; k < 3; k++) {
        const d = ways[k as 0 | 1 | 2];
        const along = (p.x - at.x) * d.x + (p.y - at.y) * d.y + (p.z - at.z) * d.z;
        if (along < (low[k] ?? 0)) low[k] = along;
        if (along > (high[k] ?? 0)) high[k] = along;
      }
    }
    const [lu = 0, lv = 0, ld = 0] = low, [hu = 0, hv = 0, hd = 0] = high;
    return hd > fromMm + 1 && ld < toMm - 1 && Math.hypot(Math.max(lu, -hu, 0), Math.max(lv, -hv, 0)) < radiusMm;
  };
  // Its box first: most of what stands near doesn't reach the window, and an elbow has hundreds of pieces.
  const { min, max } = body;
  if (!meets([min.x, max.x].flatMap((x) => [min.y, max.y].flatMap((y) => [min.z, max.z].map((z) => ({ x, y, z })))))) return false;
  const center = { x: 0, y: 0 };
  const along = (p: Point3, d: Point3) => (p.x - at.x) * d.x + (p.y - at.y) * d.y + (p.z - at.z) * d.z;
  for (const corners of bodyPieces(body)) {
    if (!meets(corners)) continue;
    // Clip to the two end planes before projecting. For a convex solid every
    // new vertex is where an original edge crosses one of these parallel planes.
    const local = corners.map((p) => ({ x: along(p, u), y: along(p, v), z: along(p, axis) }));
    const points: Vec2[] = local.filter((p) => p.z >= fromMm && p.z <= toMm);
    const edge = (a: Point3, b: Point3) => {
      for (const z of [fromMm, toMm]) {
        if ((a.z < z) === (b.z < z)) continue;
        const t = (z - a.z) / (b.z - a.z);
        points.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
      }
    };
    const triangle = local.length === 3;
    for (const [i, a] of local.entries()) {
      const next = local[(i + (triangle ? 1 : 2)) % local.length];
      if (next) edge(a, next);
      const top = local[i + 1];
      if (!triangle && i % 2 === 0 && top) edge(a, top);
    }
    const outline = convexHullCcw(points);
    if (pointInOutline(center, outline) || distanceToOutline(center, outline) < radiusMm) return true;
  }
  return false;
}

function nextSurfaceStamp(grid: SurfaceGrid): number {
  grid.queryStamp = (grid.queryStamp + 1) >>> 0;
  if (grid.queryStamp === 0) {
    grid.stamp.fill(0);
    grid.queryStamp = 1;
  }
  return grid.queryStamp;
}

/**
 * First parameter on (0, 1) where segment a→b dips `tolMm` below an open height
 * surface over any of its triangles (solid everywhere at or below the surface).
 */
function surfaceFirstMeeting(grid: SurfaceGrid, a: Point3, b: Point3, tolMm: number): number | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const pad = 1e-3;
  const segMinX = Math.min(a.x, b.x) - pad;
  const segMaxX = Math.max(a.x, b.x) + pad;
  const segMinY = Math.min(a.y, b.y) - pad;
  const segMaxY = Math.max(a.y, b.y) + pad;
  if (segMaxX < grid.minX || segMinX > grid.maxX || segMaxY < grid.minY || segMinY > grid.maxY) return null;

  const clamp = (v: number) => Math.max(0, Math.min(grid.gridN - 1, v));
  const col = (x: number) => clamp(Math.floor((x - grid.minX) / grid.cellW));
  const row = (y: number) => clamp(Math.floor((y - grid.minY) / grid.cellH));
  const stamp = nextSurfaceStamp(grid);
  let best: number | null = null;
  const planLen = Math.hypot(dx, dy);

  const testTri = (t: SurfaceTri): void => {
    if (segMaxX < t.minX || segMinX > t.maxX || segMaxY < t.minY || segMinY > t.maxY) return;
    const inv = 1 / t.det;
    const uA = ((a.x - t.ax) * (t.cy - t.ay) - (a.y - t.ay) * (t.cx - t.ax)) * inv;
    const vA = ((t.bx - t.ax) * (a.y - t.ay) - (t.by - t.ay) * (a.x - t.ax)) * inv;
    if (planLen < 1e-3) {
      if (uA < -1e-6 || vA < -1e-6 || uA + vA > 1 + 1e-6) return;
      const zTri = t.az + uA * (t.bz - t.az) + vA * (t.cz - t.az);
      const hit = positiveOn(zTri - a.z - tolMm, -dz, EPS_T, 1 - EPS_T);
      if (hit && (best === null || hit[0] < best)) best = hit[0];
      return;
    }
    const wA = 1 - uA - vA;
    const uB = ((b.x - t.ax) * (t.cy - t.ay) - (b.y - t.ay) * (t.cx - t.ax)) * inv;
    const vB = ((t.bx - t.ax) * (b.y - t.ay) - (t.by - t.ay) * (b.x - t.ax)) * inv;
    const wB = 1 - uB - vB;
    const edge = -1e-7;
    let t0 = EPS_T;
    let t1 = 1 - EPS_T;
    for (const [p, q] of [[uA, uB], [vA, vB], [wA, wB]] as const) {
      if (p < edge && q < edge) return;
      if (p < edge) t0 = Math.max(t0, (edge - p) / (q - p));
      else if (q < edge) t1 = Math.min(t1, (edge - p) / (q - p));
      if (t0 >= t1) return;
    }
    const zTri0 = t.az + uA * (t.bz - t.az) + vA * (t.cz - t.az);
    const zTri1 = t.az + uB * (t.bz - t.az) + vB * (t.cz - t.az);
    const hit = positiveOn(zTri0 - a.z - tolMm, (zTri1 - zTri0) - dz, t0, t1);
    if (hit && (best === null || hit[0] < best)) best = hit[0];
  };

  if (planLen < 1e-3) {
    const bucket = grid.cells.get(row(a.y) * grid.gridN + col(a.x));
    if (bucket) for (const k of bucket) testTri(grid.tris[k] as SurfaceTri);
    return best;
  }

  const [west, east] = a.x <= b.x ? [a, b] : [b, a];
  const wx = east.x - west.x;
  const wy = east.y - west.y;
  const ix0 = col(Math.max(grid.minX, west.x - pad));
  const ix1 = col(Math.min(grid.maxX, east.x + pad));
  for (let ix = ix0; ix <= ix1; ix++) {
    const yAt = (x: number) => west.y + Math.max(0, Math.min(1, (x - west.x) / wx)) * wy;
    const y0 = wx > pad ? yAt(grid.minX + ix * grid.cellW - pad) : west.y;
    const y1 = wx > pad ? yAt(grid.minX + (ix + 1) * grid.cellW + pad) : east.y;
    const iy0 = row(Math.min(y0, y1) - pad);
    const iy1 = row(Math.max(y0, y1) + pad);
    for (let iy = iy0; iy <= iy1; iy++) {
      const bucket = grid.cells.get(iy * grid.gridN + ix);
      if (!bucket) continue;
      for (const k of bucket) {
        if (grid.stamp[k] === stamp) continue;
        grid.stamp[k] = stamp;
        testTri(grid.tris[k] as SurfaceTri);
      }
    }
  }
  return best;
}

/**
 * Elevation of an open height surface at `p` (within `nearMm` horizontally and
 * vertically of a triangle's top face), or null when `body` is not a surface or
 * no face lies that close.
 */
export function surfaceTopAt(body: LineBody | undefined, p: Point3, nearMm: number): number | null {
  const grid = body?.surface;
  if (!grid) return null;
  if (p.x < grid.minX - nearMm || p.x > grid.maxX + nearMm || p.y < grid.minY - nearMm || p.y > grid.maxY + nearMm) return null;
  const clamp = (v: number) => Math.max(0, Math.min(grid.gridN - 1, v));
  const ix0 = clamp(Math.floor((p.x - nearMm - grid.minX) / grid.cellW));
  const ix1 = clamp(Math.floor((p.x + nearMm - grid.minX) / grid.cellW));
  const iy0 = clamp(Math.floor((p.y - nearMm - grid.minY) / grid.cellH));
  const iy1 = clamp(Math.floor((p.y + nearMm - grid.minY) / grid.cellH));
  const stamp = nextSurfaceStamp(grid);
  let best: number | null = null;
  for (let ix = ix0; ix <= ix1; ix++) {
    for (let iy = iy0; iy <= iy1; iy++) {
      const bucket = grid.cells.get(iy * grid.gridN + ix);
      if (!bucket) continue;
      for (const k of bucket) {
        if (grid.stamp[k] === stamp) continue;
        grid.stamp[k] = stamp;
        const t = grid.tris[k] as SurfaceTri;
        if (p.x < t.minX - nearMm || p.x > t.maxX + nearMm || p.y < t.minY - nearMm || p.y > t.maxY + nearMm) continue;
        const inv = 1 / t.det;
        const u = ((p.x - t.ax) * (t.cy - t.ay) - (p.y - t.ay) * (t.cx - t.ax)) * inv;
        const v = ((t.bx - t.ax) * (p.y - t.ay) - (t.by - t.ay) * (p.x - t.ax)) * inv;
        const w = 1 - u - v;
        if (u < -1e-6 || v < -1e-6 || w < -1e-6) {
          const outline = [{ x: t.ax, y: t.ay }, { x: t.bx, y: t.by }, { x: t.cx, y: t.cy }];
          if (distanceToOutline({ x: p.x, y: p.y }, outline) > nearMm) continue;
        }
        const lo = Math.min(t.az, t.bz, t.cz);
        const hi = Math.max(t.az, t.bz, t.cz);
        const z = Math.max(lo, Math.min(hi, t.az + u * (t.bz - t.az) + v * (t.cz - t.az)));
        if (Math.abs(z - p.z) <= nearMm && (best === null || Math.abs(z - p.z) < Math.abs(best - p.z))) best = z;
      }
    }
  }
  return best;
}

/** First parameter on (0, 1) where segment a→b meets the body, `tolMm` inside its flat faces, or null. */
export function firstMeeting(body: LineBody, a: Point3, b: Point3, tolMm: number): number | null {
  const zMin = body.surface ? Math.min(body.min.z, a.z, b.z) - tolMm - 1 : body.min.z - tolMm;
  if (!rayIntersectsAabb(body.min.x - tolMm, body.max.x + tolMm, body.min.y - tolMm, body.max.y + tolMm, zMin, body.max.z + tolMm, a.x, a.y, a.z, b.x - a.x, b.y - a.y, b.z - a.z)) return null;
  let best: number | null = null;
  for (const pr of body.prisms) {
    const t = prismHit(pr, a, b, tolMm);
    if (t !== null && (best === null || t < best)) best = t;
  }
  if (body.surface) {
    const t = surfaceFirstMeeting(body.surface, a, b, tolMm);
    if (t !== null && (best === null || t < best)) best = t;
  } else {
    for (let i = 0; i + 8 < body.tris.length; i += 9) {
      const t = triHit(body.tris, i, a, b);
      if (t !== null && (best === null || t < best)) best = t;
    }
  }
  return best;
}
