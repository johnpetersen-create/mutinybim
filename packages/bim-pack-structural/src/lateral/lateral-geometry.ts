// SPDX-License-Identifier: Apache-2.0
import type { Vec2 } from "@permitzip/bim-kernel";

/**
 * Plan geometry for the lateral system, with no engineering in it: a direction's
 * two coordinates, the part of a diaphragm between two lines, a diaphragm's
 * extent along a line, and the full-height segments of a wall between its
 * openings.
 *
 * A direction is the direction of the force: an "x" line is a line of walls
 * running along x that resists force in x. Its position is its y; along it is
 * its x. A diaphragm spans between the x lines in y, as a beam whose depth is
 * its extent in x.
 */

export type LateralDirection = "x" | "y";

/** Across the lines of a direction: where a line of that direction is. */
export const perpOf = (dir: LateralDirection, p: Vec2): number => (dir === "x" ? p.y : p.x);
/** Along the lines of a direction. */
export const alongOf = (dir: LateralDirection, p: Vec2): number => (dir === "x" ? p.x : p.y);
export const otherDirection = (dir: LateralDirection): LateralDirection => (dir === "x" ? "y" : "x");

/** A polygon clipped to `c0 <= perp <= c1` (Sutherland–Hodgman, twice). */
export function clipBand(poly: readonly Vec2[], dir: LateralDirection, c0: number, c1: number): Vec2[] {
  const half = (pts: readonly Vec2[], keep: (v: number) => boolean, at: number): Vec2[] => {
    const out: Vec2[] = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i] as Vec2;
      const q = pts[(i + 1) % pts.length] as Vec2;
      const vp = perpOf(dir, p);
      const vq = perpOf(dir, q);
      const ip = keep(vp);
      const iq = keep(vq);
      if (ip) out.push(p);
      if (ip !== iq) {
        const t = (at - vp) / (vq - vp);
        out.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
      }
    }
    return out;
  };
  return half(half(poly, (v) => v >= c0, c0), (v) => v <= c1, c1);
}

/** Area (positive) and centroid of a polygon of any winding; zero area for fewer than three points. */
export function areaCentroid(poly: readonly Vec2[]): { readonly area: number; readonly cx: number; readonly cy: number } {
  if (poly.length < 3) return { area: 0, cx: 0, cy: 0 };
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i] as Vec2;
    const q = poly[(i + 1) % poly.length] as Vec2;
    const c = p.x * q.y - q.x * p.y;
    a += c;
    cx += (p.x + q.x) * c;
    cy += (p.y + q.y) * c;
  }
  if (Math.abs(a) < 1e-9) return { area: 0, cx: 0, cy: 0 };
  return { area: Math.abs(a) / 2, cx: cx / (3 * a), cy: cy / (3 * a) };
}

/** A diaphragm's plan: its outline less its holes. */
export interface DiaphragmShape {
  readonly outline: readonly Vec2[];
  readonly holes: readonly (readonly Vec2[])[];
}

/** How far out of line or square a side of a rectangle may be: drafting, not a shape. */
const SQUARE_MM = 25.4;

/**
 * Why a diaphragm's plan is not one solid rectangle with its sides along x and y, or null where it is. Repeated
 * corners and corners along a straight side don't count.
 */
export function notRectangular(shape: DiaphragmShape): string | null {
  if (shape.holes.length) return "it has an opening through it";
  let pts = shape.outline.filter((p, i, all) => { const q = all[(i + 1) % all.length] as Vec2; return Math.hypot(q.x - p.x, q.y - p.y) > 1; });
  for (let i = 0; i < pts.length && pts.length > 3;) {
    const a = pts[(i + pts.length - 1) % pts.length] as Vec2;
    const p = pts[i] as Vec2;
    const b = pts[(i + 1) % pts.length] as Vec2;
    const off = Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / (Math.hypot(b.x - a.x, b.y - a.y) || 1);
    if (off <= 1) { pts = pts.filter((_, k) => k !== i); i = 0; } else i++;
  }
  if (pts.length !== 4) return `its outline has ${pts.length} corners, not four`;
  const sides = pts.map((p, i) => { const q = pts[(i + 1) % 4] as Vec2; return { x: q.x - p.x, y: q.y - p.y }; });
  if (sides.every((s, i) => Math.min(Math.abs(s.x), Math.abs(s.y)) <= SQUARE_MM && (Math.abs(s.x) > Math.abs(s.y)) === (Math.abs((sides[(i + 2) % 4] as Vec2).x) > Math.abs((sides[(i + 2) % 4] as Vec2).y)))) return null;
  const [a, b, c, d] = sides as [Vec2, Vec2, Vec2, Vec2];
  // How far the end of the shorter of two sides is from the line of the other's direction.
  const parallel = (u: Vec2, v: Vec2) => Math.abs(u.x * v.y - u.y * v.x) / Math.max(Math.hypot(u.x, u.y), Math.hypot(v.x, v.y)) <= SQUARE_MM;
  const both = [parallel(a, c), parallel(b, d)].filter(Boolean).length;
  if (both === 0) return "its four sides are not parallel in pairs, so its depth changes along the span";
  if (both === 1) return "it is a trapezoid: its depth changes along the span, and with it the load per foot and the stiffness";
  const square = Math.abs(a.x * b.x + a.y * b.y) / Math.max(Math.hypot(a.x, a.y), Math.hypot(b.x, b.y)) <= SQUARE_MM;
  return square ? "it is a rectangle turned from x and y, so the load is not square to its sides" : "it is skewed: its chords are not square to the load and its supports";
}

/** The net area of a diaphragm between two positions across a direction's lines, and its centroid’s position across the requested axis. */
export function bandArea(shape: DiaphragmShape, dir: LateralDirection, c0: number, c1: number, axis: LateralDirection = dir): { readonly area: number; readonly at: number } {
  let area = 0;
  let moment = 0;
  for (const [poly, sign] of [[shape.outline, 1], ...shape.holes.map((h) => [h, -1] as const)] as const) {
    const r = areaCentroid(clipBand(poly, dir, c0, c1));
    area += sign * r.area;
    moment += sign * r.area * perpOf(axis, { x: r.cx, y: r.cy });
  }
  return area > 1e-6 ? { area, at: moment / area } : { area: 0, at: (c0 + c1) / 2 };
}

/** The net area's second moment between two positions across a direction's lines, about a line at `about` parallel to `axis`, mm⁴. */
export function bandSecondMoment(shape: DiaphragmShape, dir: LateralDirection, c0: number, c1: number, about: number, axis: LateralDirection = dir): number {
  let out = 0;
  for (const [poly, sign] of [[shape.outline, 1], ...shape.holes.map((h) => [h, -1] as const)] as const) {
    const band = clipBand(poly, dir, c0, c1);
    let i2 = 0;
    band.forEach((p, i) => {
      const q = band[(i + 1) % band.length] as Vec2;
      const [u, v] = [perpOf(axis, p) - about, perpOf(axis, q) - about];
      i2 += (alongOf(axis, p) * v - alongOf(axis, q) * u) * (u * u + u * v + v * v);
    });
    out += (sign * Math.abs(i2)) / 12;
  }
  return out;
}

/** The net area and centroid of the whole diaphragm. */
export function shapeArea(shape: DiaphragmShape): { readonly area: number; readonly cx: number; readonly cy: number } {
  let area = 0;
  let mx = 0;
  let my = 0;
  for (const [poly, sign] of [[shape.outline, 1], ...shape.holes.map((h) => [h, -1] as const)] as const) {
    const r = areaCentroid(poly);
    area += sign * r.area;
    mx += sign * r.area * r.cx;
    my += sign * r.area * r.cy;
  }
  return area > 1e-6 ? { area, cx: mx / area, cy: my / area } : { area: 0, cx: 0, cy: 0 };
}

/** Where a closed polygon crosses the line `perp = c`, as along-coordinates, paired into inside intervals. */
function crossings(poly: readonly Vec2[], dir: LateralDirection, c: number): [number, number][] {
  const ts: number[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i] as Vec2;
    const q = poly[(i + 1) % poly.length] as Vec2;
    const vp = perpOf(dir, p);
    const vq = perpOf(dir, q);
    // Half-open, so a vertex on the line counts once.
    if ((vp <= c && vq > c) || (vq <= c && vp > c)) {
      const t = (c - vp) / (vq - vp);
      ts.push(alongOf(dir, p) + (alongOf(dir, q) - alongOf(dir, p)) * t);
    }
  }
  ts.sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < ts.length; i += 2) out.push([ts[i] as number, ts[i + 1] as number]);
  return out;
}

/** Subtract intervals from intervals. */
function subtract(a: readonly [number, number][], b: readonly [number, number][]): [number, number][] {
  let out = a.map((x) => [...x] as [number, number]);
  for (const [h0, h1] of b) {
    const next: [number, number][] = [];
    for (const [s0, s1] of out) {
      if (h1 <= s0 || h0 >= s1) next.push([s0, s1]);
      else {
        if (h0 > s0) next.push([s0, h0]);
        if (h1 < s1) next.push([h1, s1]);
      }
    }
    out = next;
  }
  return out.filter(([s0, s1]) => s1 - s0 > 1);
}

/**
 * The diaphragm along the line `perp = c` of a direction: the intervals of its outline less its holes, as
 * along-coordinates. A line just on the outline's edge is read a millimetre inside it.
 */
export function extentAlong(shape: DiaphragmShape, dir: LateralDirection, c: number): readonly [number, number][] {
  let ivs = crossings(shape.outline, dir, c);
  if (!ivs.length) ivs = [...crossings(shape.outline, dir, c + 1), ...crossings(shape.outline, dir, c - 1)].slice(0, 1);
  return subtract(ivs, shape.holes.flatMap((h) => crossings(h, dir, c)));
}

/** The diaphragm's span across a direction's lines: its least and greatest position. */
export function perpRange(shape: DiaphragmShape, dir: LateralDirection): readonly [number, number] {
  const vs = shape.outline.map((p) => perpOf(dir, p));
  return [Math.min(...vs), Math.max(...vs)];
}

/** One full-height piece of a wall between openings, as distances along the wall from its start. */
export interface WallPiece {
  readonly s0: number;
  readonly s1: number;
}

/**
 * The full-height pieces of a wall of `length` between its openings (`[u0, u1]` along it). Openings that overlap
 * merge; an opening past an end trims it. The pieces are what is left, in order.
 */
export function fullHeightPieces(length: number, openings: readonly { readonly u0: number; readonly u1: number }[]): readonly WallPiece[] {
  const cuts = openings.map((o) => [Math.max(0, Math.min(o.u0, o.u1)), Math.min(length, Math.max(o.u0, o.u1))] as [number, number]).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
  const out: WallPiece[] = [];
  let s = 0;
  for (const [a, b] of cuts) {
    if (a > s) out.push({ s0: s, s1: a });
    s = Math.max(s, b);
  }
  if (length > s) out.push({ s0: s, s1: length });
  return out.filter((p) => p.s1 - p.s0 > 1);
}
