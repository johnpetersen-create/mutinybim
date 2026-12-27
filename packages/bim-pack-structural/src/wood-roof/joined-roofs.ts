// SPDX-License-Identifier: Apache-2.0
import { clipPolygonToConvex, type Vec2 } from "@permitzip/bim-kernel";
import { planeZ, type RoofFacetInput } from "./roof-framing-members";

/**
 * Roofs framed together: a main roof and the gables, hips or dormers that run into it, each drawn as its own roof.
 *
 * What shows from above is the highest plane at every point, so each plane is cut back to where nothing covers it. Two
 * planes that cross leave a shared sloped edge there: a valley where both fall to it. Pure geometry, world mm.
 *
 * Each plane starts convex, and so is each part another plane covers. What is left can have inside corners, or fall into
 * more than one piece.
 */

export interface JoinedRoof {
  readonly id: string;
  readonly facets: readonly RoofFacetInput[];
}

export interface VisibleFacet {
  readonly roofId: string;
  readonly facet: RoofFacetInput;
  /** What shows of it: counter-clockwise rings, none where it is all covered. */
  readonly visible: readonly (readonly Vec2[])[];
  /** The parts other roofs cover: convex. */
  readonly covered: readonly (readonly Vec2[])[];
}

/** Planes this close in height are one plane: the roof listed first keeps the overlap. */
const SAME_PLANE_MM = 1;
/** Points this close are one point. */
const SNAP_MM = 1;
/** How far off an edge its two sides are looked at. */
const SIDE_MM = 1.5;

const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const len = (a: Vec2) => Math.hypot(a.x, a.y);
const cross = (a: Vec2, b: Vec2) => a.x * b.y - a.y * b.x;
const signedArea = (poly: readonly Vec2[]) => poly.reduce((s, p, i) => { const q = poly[(i + 1) % poly.length] as Vec2; return s + p.x * q.y - q.x * p.y; }, 0) / 2;
const ccw = (poly: readonly Vec2[]): readonly Vec2[] => (signedArea(poly) < 0 ? [...poly].reverse() : poly);

/** The part of a convex polygon where `f` is not negative. `f` is linear in plan. */
function keepWhere(poly: readonly Vec2[], f: (p: Vec2) => number): Vec2[] {
  const out: Vec2[] = [];
  poly.forEach((p, i) => {
    const q = poly[(i + 1) % poly.length] as Vec2;
    const [a, b] = [f(p), f(q)];
    if (a >= 0) out.push(p);
    if ((a > 0 && b < 0) || (a < 0 && b > 0)) { const k = a / (a - b); out.push({ x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k }); }
  });
  return out;
}

function strictlyInside(poly: readonly Vec2[], p: Vec2): boolean {
  return poly.every((a, i) => { const b = poly[(i + 1) % poly.length] as Vec2; return len(sub(b, a)) <= SNAP_MM || cross(sub(b, a), sub(p, a)) / len(sub(b, a)) > 1e-3; });
}

/** Where `b` covers `a`: convex, or null. */
function coverOf(a: RoofFacetInput, b: RoofFacetInput, bFirst: boolean): readonly Vec2[] | null {
  const common = clipPolygonToConvex(ccw(a.outline), ccw(b.outline));
  if (common.length < 3 || Math.abs(signedArea(common)) < 100) return null;
  const higher = (p: Vec2) => planeZ(b.plane, p) - planeZ(a.plane, p);
  const over = common.map(higher);
  if (over.every((h) => Math.abs(h) <= SAME_PLANE_MM)) return bFirst ? ccw(common) : null;
  if (over.every((h) => h <= SAME_PLANE_MM)) return null;
  const part = keepWhere(common, higher);
  return part.length >= 3 && Math.abs(signedArea(part)) > 100 ? ccw(part) : null;
}

interface Edge { readonly p: Vec2; readonly q: Vec2 }

/** Cut an edge at every point of `at` that lies on it. */
function split(e: Edge, at: readonly Vec2[]): Edge[] {
  const d = sub(e.q, e.p);
  const l = len(d);
  if (l < SNAP_MM) return [];
  const on = at.map((v) => ({ v, s: (sub(v, e.p).x * d.x + sub(v, e.p).y * d.y) / l, off: Math.abs(cross(d, sub(v, e.p))) / l }))
    .filter((x) => x.off <= SNAP_MM && x.s > SNAP_MM && x.s < l - SNAP_MM).sort((x, y) => x.s - y.s);
  const pts = [e.p];
  for (const x of on) if (len(sub(x.v, pts[pts.length - 1] as Vec2)) > SNAP_MM) pts.push(x.v);
  if (len(sub(e.q, pts[pts.length - 1] as Vec2)) > SNAP_MM) pts.push(e.q); else pts[pts.length - 1] = e.q;
  return pts.slice(1).map((q, i) => ({ p: pts[i] as Vec2, q }));
}

function meet(a: Edge, b: Edge): Vec2 | null {
  const [r, s] = [sub(a.q, a.p), sub(b.q, b.p)];
  const c = cross(r, s);
  if (Math.abs(c) < 1e-6 * len(r) * len(s)) return null;
  const t = cross(sub(b.p, a.p), s) / c;
  const u = cross(sub(b.p, a.p), r) / c;
  const [ta, ua] = [SNAP_MM / len(r), SNAP_MM / len(s)];
  return t >= -ta && t <= 1 + ta && u >= -ua && u <= 1 + ua ? { x: a.p.x + r.x * t, y: a.p.y + r.y * t } : null;
}

const edgesOf = (poly: readonly Vec2[]): Edge[] => poly.map((p, i) => ({ p, q: poly[(i + 1) % poly.length] as Vec2 }));

/** A convex polygon less convex parts of it, as counter-clockwise rings, or null when its edges can't be followed. */
export function convexLess(outline: readonly Vec2[], cuts: readonly (readonly Vec2[])[]): Vec2[][] | null {
  const whole = ccw(outline);
  if (cuts.length === 0) return [[...whole]];
  const holes = cuts.map((c) => straightened(ccw(c))).filter((c) => c.length >= 3);
  const all = [whole, ...holes].flatMap(edgesOf);
  const corners = [whole, ...holes].flat();
  const crossings = all.flatMap((a, i) => all.slice(i + 1).flatMap((b) => meet(a, b) ?? []));
  const marks = [...corners, ...crossings];
  /** A point just to one side of an edge's middle: +1 its left, -1 its right. */
  const beside = (e: Edge, side: 1 | -1): Vec2 => {
    const d = sub(e.q, e.p);
    const l = len(d);
    return { x: (e.p.x + e.q.x) / 2 - (d.y / l) * SIDE_MM * side, y: (e.p.y + e.q.y) / 2 + (d.x / l) * SIDE_MM * side };
  };
  const inCut = (p: Vec2) => holes.some((h) => strictlyInside(h, p));
  const kept: Edge[] = [
    ...edgesOf(whole).flatMap((e) => split(e, marks)).filter((e) => !inCut(beside(e, 1))),
    // Walked backwards, a cut's edge has what is left of the plane on its left.
    ...holes.flatMap(edgesOf).flatMap((e) => split(e, marks)).filter((e) => { const p = beside(e, -1); return strictlyInside(whole, p) && !inCut(p); }).map((e) => ({ p: e.q, q: e.p })),
  ];
  const rings: Vec2[][] = [];
  const left = [...kept];
  for (let first = left.shift(); first; first = left.shift()) {
    const ring = [first.p];
    let at = first;
    while (len(sub(at.q, first.p)) > 2 * SNAP_MM) {
      ring.push(at.q);
      const d = sub(at.q, at.p);
      // Where rings touch at a point, the sharpest left turn stays on this one.
      const turn = (e: Edge) => { const n = sub(e.q, e.p); return Math.atan2(cross(d, n), d.x * n.x + d.y * n.y); };
      const next = left.filter((e) => len(sub(e.p, at.q)) <= 2 * SNAP_MM).sort((x, y) => turn(y) - turn(x))[0];
      if (!next) return null;
      left.splice(left.indexOf(next), 1);
      at = next;
    }
    const tidy = straightened(ring);
    if (tidy.length >= 3 && signedArea(tidy) > 100) rings.push(tidy);
  }
  return rings;
}

/** A ring without its straight-through and doubled points. */
function straightened(ring: readonly Vec2[]): Vec2[] {
  const out = [...ring];
  for (let i = 0; i < out.length && out.length > 3;) {
    const [a, b, c] = [out[(i + out.length - 1) % out.length], out[i], out[(i + 1) % out.length]] as [Vec2, Vec2, Vec2];
    if (len(sub(b, a)) <= SNAP_MM || Math.abs(cross(sub(c, a), sub(b, a))) / (len(sub(c, a)) || 1) <= SNAP_MM / 2) { out.splice(i, 1); i = Math.max(0, i - 1); } else i++;
  }
  return out;
}

/** What a millimetre's snapping along its edges can change of a ring's area. */
const slackOf = (ring: readonly Vec2[]) => 4 * SNAP_MM * edgesOf(ring).reduce((s, e) => s + len(sub(e.q, e.p)), 0);

/** Each roof's planes with what shows and what is covered, or null when the crossings can't be followed. */
export function visibleFacets(roofs: readonly JoinedRoof[]): VisibleFacet[] | null {
  const out: VisibleFacet[] = [];
  for (const [i, roof] of roofs.entries()) for (const facet of roof.facets) {
    const covered = roofs.flatMap((other, j) => (j === i ? [] : other.facets.flatMap((g) => { const c = coverOf(facet, g, j < i); return c ? [c] : []; })));
    const visible = convexLess(facet.outline, covered);
    if (!visible) return null;
    // Other roofs can cover the same spot, so what they cover together is at most the sum of their parts. Outside that, an edge was followed wrongly.
    const area = (rings: readonly (readonly Vec2[])[]) => rings.reduce((s, r) => s + Math.abs(signedArea(r)), 0);
    const [whole, shows, under, slack] = [area([facet.outline]), area(visible), covered.map((c) => area([c])), slackOf(facet.outline)];
    if (shows > whole + slack || shows + under.reduce((s, x) => s + x, 0) < whole - slack || shows > whole - Math.max(0, ...under) + slack) return null;
    out.push({ roofId: roof.id, facet, visible, covered });
  }
  return out;
}

/** Add a corner to each ring wherever another ring's corner lies on its edge, so that shared edges match end to end. */
export function matchCorners(rings: readonly (readonly Vec2[])[]): Vec2[][] {
  const corners = rings.flat();
  return rings.map((r) => edgesOf(r).flatMap((e) => split(e, corners)).map((e) => e.p));
}
