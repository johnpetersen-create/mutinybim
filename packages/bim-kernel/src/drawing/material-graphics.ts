// SPDX-License-Identifier: Apache-2.0
/**
 * Material marks a graphics profile draws in place of an all-over hatch: an earth band along the faces an earth region
 * touches, and a concrete stipple. Sizes come from the profile. Everything is in paper mm, so marks keep their size at
 * every view scale, and each mark's place follows from the region alone, so a redraw puts it where it was.
 */
import type { Vec2 } from "../types";
import type { GraphicsConcreteStipple, GraphicsEarthBand } from "./graphics-profile";
import { pointInPolygon } from "./polygon-clip";

export type Segment = readonly [Vec2, Vec2];

/** What an earth region can touch: drawn lines, and the closed shapes drawn as something other than earth. */
export interface EarthContacts {
  readonly lines: readonly Segment[];
  readonly solids: readonly (readonly Vec2[])[];
}

const TOL = 0.15;
const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const at = (a: Vec2, u: Vec2, s: number): Vec2 => ({ x: a.x + u.x * s, y: a.y + u.y * s });
const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
const lengthOf = (v: Vec2): number => Math.hypot(v.x, v.y);
const edges = (poly: readonly Vec2[]): Segment[] => poly.map((p, i) => [p, poly[(i + 1) % poly.length] as Vec2] as const);

/** Where along `a`..`b` (0 to 1) it crosses any of `cuts`. */
function crossings(a: Vec2, b: Vec2, cuts: readonly Segment[]): number[] {
  const d = sub(b, a);
  return cuts.flatMap(([p, q]) => {
    const e = sub(q, p);
    const den = cross(d, e);
    if (Math.abs(den) < 1e-9) return [];
    const t = cross(sub(p, a), e) / den;
    const s = cross(sub(p, a), d) / den;
    return t > 1e-6 && t < 1 - 1e-6 && s >= -1e-6 && s <= 1 + 1e-6 ? [t] : [];
  });
}

/** The parts of `a`..`b` whose middle `keep` accepts, after splitting it where it crosses `cuts`. */
export function partsWhere(a: Vec2, b: Vec2, cuts: readonly Segment[], keep: (mid: Vec2) => boolean): Segment[] {
  const d = sub(b, a);
  const ts = [0, ...crossings(a, b, cuts).sort((x, y) => x - y), 1];
  const out: Segment[] = [];
  for (let i = 1; i < ts.length; i++) {
    const [t0, t1] = [ts[i - 1] as number, ts[i] as number];
    if (t1 - t0 > 1e-6 && keep(at(a, d, (t0 + t1) / 2))) out.push([at(a, d, t0), at(a, d, t1)]);
  }
  return out;
}

/** One face the band runs along: from `a` for `length` in direction `u`, into the earth along `n`. */
interface Face { readonly a: Vec2; readonly u: Vec2; readonly n: Vec2; readonly length: number }

/** The stretches of `seg` that have earth on one side: a footing under a grade line takes its own width out of the face. */
function facesOf(seg: Segment, cuts: readonly Segment[], earth: (p: Vec2) => boolean): Face[] {
  const [a, b] = seg;
  const d = sub(b, a);
  const length = lengthOf(d);
  if (length < 1) return [];
  const u = { x: d.x / length, y: d.y / length };
  for (const n of [{ x: -u.y, y: u.x }, { x: u.y, y: -u.x }]) {
    const parts = partsWhere(at(a, n, 0.3), at(b, n, 0.3), cuts, earth).flatMap(([p, q]) => (lengthOf(sub(q, p)) >= 1 ? [{ a: at(p, n, -0.3), u, n, length: lengthOf(sub(q, p)) }] : []));
    if (parts.length > 0) return parts;
  }
  return [];
}

/**
 * The faces of an earth region that touch drawn work: its own edges where a line runs along them, and the edges of
 * solids inside it. A region that touches nothing takes its upper edges, where ground would be.
 */
function earthFaces(poly: readonly Vec2[], contacts: EarthContacts): Face[] {
  const inside = (p: Vec2) => pointInPolygon(p, poly, 0);
  const clear = (p: Vec2) => !contacts.solids.some((s) => pointInPolygon(p, s, 0));
  const earth = (p: Vec2) => inside(p) && clear(p);
  const cuts = [...edges(poly), ...contacts.solids.flatMap(edges)];
  const faces: Face[] = [];
  for (const edge of edges(poly)) {
    const d = sub(edge[1], edge[0]);
    const length = lengthOf(d);
    if (length < 1) continue;
    const u = { x: d.x / length, y: d.y / length };
    const spans: Array<[number, number]> = [];
    for (const [p, q] of contacts.lines) {
      if (Math.abs(cross(u, sub(p, edge[0]))) > TOL || Math.abs(cross(u, sub(q, edge[0]))) > TOL) continue;
      const [s, t] = [(p.x - edge[0].x) * u.x + (p.y - edge[0].y) * u.y, (q.x - edge[0].x) * u.x + (q.y - edge[0].y) * u.y];
      const lo = Math.max(0, Math.min(s, t));
      const hi = Math.min(length, Math.max(s, t));
      if (hi - lo > 1) spans.push([lo, hi]);
    }
    spans.sort((x, y) => x[0] - y[0]);
    const merged: Array<[number, number]> = [];
    for (const [lo, hi] of spans) {
      const last = merged[merged.length - 1];
      if (last && lo <= last[1] + TOL) last[1] = Math.max(last[1], hi);
      else merged.push([lo, hi]);
    }
    for (const [lo, hi] of merged) {
      faces.push(...facesOf([at(edge[0], u, lo), at(edge[0], u, hi)], cuts, earth));
    }
  }
  for (const solid of contacts.solids) {
    for (const edge of edges(solid)) {
      for (const part of partsWhere(edge[0], edge[1], edges(poly), inside)) {
        // An edge lying on the earth's own edge was measured above, where a line or solid runs along it.
        for (const face of facesOf(part, cuts, earth)) {
          if (!edges(poly).some(([p, q]) => [face.a, at(face.a, face.u, face.length)].every((v) => onSegment(v, p, q)))) faces.push(face);
        }
      }
    }
  }
  if (faces.length > 0) return faces;
  return edges(poly).flatMap((edge) => facesOf(edge, cuts, earth).filter((face) => face.n.y > 0.5));
}

function onSegment(v: Vec2, p: Vec2, q: Vec2): boolean {
  const d = sub(q, p);
  const length = lengthOf(d);
  if (length < 1e-6) return false;
  const s = ((v.x - p.x) * d.x + (v.y - p.y) * d.y) / length;
  return Math.abs(cross(d, sub(v, p))) / length <= TOL && s >= -TOL && s <= length + TOL;
}

/** Groups of three strokes at 45 degrees to the face, each group turned 90 degrees from the last. */
export function earthBandStrokes(poly: readonly Vec2[], contacts: EarthContacts, band: GraphicsEarthBand): Segment[] {
  const cuts = [...edges(poly), ...contacts.solids.flatMap(edges)];
  const visible = (p: Vec2) => pointInPolygon(p, poly, 0) && !contacts.solids.some((s) => pointInPolygon(p, s, 0));
  // Strokes start just clear of the face so they don't thicken its line.
  const start = 0.3;
  const run = band.depthMm - start;
  const width = 2 * band.strokeGapMm + run;
  const out: Segment[] = [];
  for (const face of earthFaces(poly, contacts)) {
    let s = 0.4;
    for (let g = 0; s + width <= face.length; g++) {
      for (let k = 0; k < 3; k++) {
        const [near, far] = g % 2 === 0 ? [s, s + run] : [s + run, s];
        const a = at(at(face.a, face.u, near + k * band.strokeGapMm), face.n, start);
        const b = at(at(face.a, face.u, far + k * band.strokeGapMm), face.n, band.depthMm);
        out.push(...partsWhere(a, b, cuts, visible));
      }
      // Spacing a little irregular, as drawn by hand, and the same on every redraw.
      s += band.groupPitchMm * (1 + 0.14 * Math.sin(g * 2.3 + 1));
    }
  }
  return out;
}

/** A repeatable value from 0 to 1 for one grid cell. */
const noise = (i: number, j: number, k: number): number => {
  const v = Math.sin(i * 127.1 + j * 311.7 + k * 74.7) * 43758.5453;
  return v - Math.floor(v);
};

/** Dots, with an occasional open triangle, over the region. */
export function concreteStipple(poly: readonly Vec2[], stipple: GraphicsConcreteStipple): { readonly dots: Vec2[]; readonly triangles: Vec2[][] } {
  const dots: Vec2[] = [];
  const triangles: Vec2[][] = [];
  const xs = poly.map((p) => p.x);
  const ys = poly.map((p) => p.y);
  const min = { x: Math.min(...xs), y: Math.min(...ys) };
  const s = stipple.spacingMm;
  const cols = Math.ceil((Math.max(...xs) - min.x) / s);
  const rows = Math.ceil((Math.max(...ys) - min.y) / s);
  // A region big enough to need more marks than this reads as concrete long before the last one.
  if (!(cols > 0 && rows > 0) || cols * rows > 20000) return { dots, triangles };
  const inset = (p: Vec2, by: number) => [[by, 0], [-by, 0], [0, by], [0, -by]].every(([dx, dy]) => pointInPolygon({ x: p.x + (dx as number), y: p.y + (dy as number) }, poly, 0));
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows; j++) {
      const p = { x: min.x + (i + 0.15 + 0.7 * noise(i, j, 1)) * s, y: min.y + (j + 0.15 + 0.7 * noise(i, j, 2)) * s };
      const side = stipple.triangleMm ?? 0;
      if (side > 0 && noise(i, j, 3) < 1 / (stipple.triangleEvery ?? 1)) {
        if (!inset(p, side)) continue;
        const turn = noise(i, j, 4) * Math.PI * 2;
        triangles.push([0, 1, 2].map((k) => ({ x: p.x + (side / 2) * Math.cos(turn + (k * Math.PI * 2) / 3), y: p.y + (side / 2) * Math.sin(turn + (k * Math.PI * 2) / 3) })));
      } else if (inset(p, Math.min(0.4, s / 4))) dots.push(p);
    }
  }
  return { dots, triangles };
}
