// SPDX-License-Identifier: Apache-2.0
import { convexHull2 } from "../shapes";
import { aabbOfPoints, aabbOverlap, distance, growAabb, loftConvex, p3, type Aabb, type Convex, type P3 } from "./convex";

/**
 * Thin sheets that lie on one another: their flat panels, the edges that are
 * really free, which face is open, where one sheet laps another and by how
 * much, and whether what runs down one face gets behind the next. Membranes,
 * flashings, siding, shingles and deck side laps all read the same.
 *
 * World millimetres, z up. A bent sheet is several flat panels that touch.
 */

/** A body is a sheet when it is at least this many times wider than it is thick. A sealant bead isn't. */
const SHEET_RATIO = 3;
/** Panels of one sheet this close are one sheet: a fold, or two halves of a wall face round a window. */
const JOINED_MM = 1;
/** Where two panels of a sheet turn a corner, one may run past the other by its thickness. Up to this much that is still the corner. */
const MOST_LIP_MM = 3;
/** Panels within 10° of parallel can lap. */
const PARALLEL = Math.cos(Math.PI / 18);
/** Flatter than this (about 1/16 in. per foot) nothing runs, so no order sheds. */
export const LEVEL_SLOPE = 0.005;
/** An edge within 10° of the way things run is a side lap: they run along it. */
const ALONG_THE_FALL = Math.sin(Math.PI / 18);
/** How far a panel looks for the body it is on. */
const BACKING_REACH_MM = 50;
/** Lengths shorter than this are the rounding of two edges that meet. */
const LEAST_RUN_MM = 2;
/** Two edges that run side by side for less than this are where a sheet turns, not a lap. */
const LEAST_LAP_RUN_MM = 12;
/** Two panels that touch for less than this meet at a corner, and neither is the other's fold. */
const LEAST_FOLD_MM = 6;

const sub = (a: P3, b: P3): P3 => p3(a.x - b.x, a.y - b.y, a.z - b.z);
const add = (a: P3, b: P3): P3 => p3(a.x + b.x, a.y + b.y, a.z + b.z);
const scale = (a: P3, k: number): P3 => p3(a.x * k, a.y * k, a.z * k);
const dot = (a: P3, b: P3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: P3, b: P3): P3 => p3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const len = (a: P3): number => Math.hypot(a.x, a.y, a.z);
const unit = (a: P3): P3 => scale(a, 1 / (len(a) || 1));
const lerp = (a: P3, b: P3, t: number): P3 => add(a, scale(sub(b, a), t));

/** One flat piece of a sheet. */
export interface SheetPanel {
  /** Unit normal. Points to the open side once `openSide` has turned it. */
  readonly normal: P3;
  readonly thicknessMm: number;
  /** Its outline on the middle of its thickness, convex. */
  readonly ring: readonly P3[];
  readonly centre: P3;
  readonly areaMm2: number;
  readonly solid: Convex;
  readonly box: Aabb;
}

/** One side of a panel that no other panel of the same sheet carries on. */
export interface SheetEdge {
  readonly panel: SheetPanel;
  readonly from: P3;
  readonly to: P3;
  /** Unit, in the panel's plane, away from the panel. */
  readonly out: P3;
  readonly lengthMm: number;
}

/** A stretch of an edge, as shares of its length. */
export type Stretch = readonly [number, number];

/** A panel from the points of a body between two planes `thicknessMm` apart, seen along `normal`. Null when they make no area. */
export function sheetPanel(points: readonly P3[], normal: P3, thicknessMm: number): SheetPanel | null {
  const n = unit(normal);
  const [first] = points;
  if (!first) return null;
  let lo = Infinity, hi = -Infinity;
  for (const p of points) {
    const d = dot(p, n);
    lo = Math.min(lo, d);
    hi = Math.max(hi, d);
  }
  const u = unit(Math.abs(n.z) < 0.9 ? cross(p3(0, 0, 1), n) : cross(p3(0, 1, 0), n));
  const v = cross(n, u);
  const mid = scale(n, (lo + hi) / 2);
  const hull = convexHull2(points.map((p) => ({ x: dot(sub(p, first), u), y: dot(sub(p, first), v) })));
  if (hull.length < 3) return null;
  const base = sub(first, scale(n, dot(first, n)));
  const ring = hull.map((q) => add(add(base, mid), add(scale(u, q.x), scale(v, q.y))));
  let area = 0, cx = 0, cy = 0;
  hull.forEach((q, i) => {
    const r = hull[(i + 1) % hull.length] ?? q;
    const k = q.x * r.y - r.x * q.y;
    area += k / 2;
    cx += (q.x + r.x) * k / 6;
    cy += (q.y + r.y) * k / 6;
  });
  if (!(Math.abs(area) > 1)) return null;
  const centre = add(add(base, mid), add(scale(u, cx / area), scale(v, cy / area)));
  const half = scale(n, thicknessMm / 2);
  const solid = loftConvex(ring.map((p) => sub(p, half)), ring.map((p) => add(p, half)));
  return { normal: n, thicknessMm, ring, centre, areaMm2: Math.abs(area), solid, box: aabbOfPoints(solid.points) };
}

/** The panel a convex body is, or null when it is too thick for its width to be a sheet. */
export function panelOfBody(body: Convex): SheetPanel | null {
  let best: { normal: P3; thickness: number } | null = null;
  for (const normal of body.normals) {
    const depths = body.points.map((p) => dot(p, normal));
    const thickness = Math.max(...depths) - Math.min(...depths);
    if (!best || thickness < best.thickness) best = { normal, thickness };
  }
  if (!best || !(best.thickness > 0)) return null;
  const panel = sheetPanel(body.points, best.normal, best.thickness);
  if (!panel) return null;
  // Its least width in its own plane: the least spread of the outline square to any of its sides.
  let width = Infinity;
  panel.ring.forEach((p, i) => {
    const q = panel.ring[(i + 1) % panel.ring.length] ?? p;
    if (len(sub(q, p)) < 1e-6) return;
    const across = unit(cross(panel.normal, sub(q, p)));
    const depths = panel.ring.map((r) => dot(r, across));
    width = Math.min(width, Math.max(...depths) - Math.min(...depths));
  });
  return width >= SHEET_RATIO * best.thickness ? panel : null;
}

/** How far a body reaches along each of its own normals. Every edge near it asks, so it is worked out once. */
const reaches = new WeakMap<Convex, readonly (readonly [normal: P3, lo: number, hi: number])[]>();
function reachesOf(body: Convex): readonly (readonly [normal: P3, lo: number, hi: number])[] {
  let known = reaches.get(body);
  if (!known) {
    known = body.normals.map((n) => {
      let lo = Infinity, hi = -Infinity;
      for (const p of body.points) {
        const d = dot(p, n);
        lo = Math.min(lo, d);
        hi = Math.max(hi, d);
      }
      return [n, lo, hi] as const;
    });
    reaches.set(body, known);
  }
  return known;
}

/** The stretch of a straight line inside a convex body grown by `growMm`, or null. */
function insideBody(from: P3, to: P3, body: Convex, growMm: number): Stretch | null {
  let t0 = 0, t1 = 1;
  const along = sub(to, from);
  for (const [n, least, most] of reachesOf(body)) {
    const lo = least - growMm, hi = most + growMm;
    const a = dot(from, n), rate = dot(along, n);
    if (Math.abs(rate) < 1e-9) {
      if (a < lo || a > hi) return null;
      continue;
    }
    const [x, y] = [(lo - a) / rate, (hi - a) / rate];
    t0 = Math.max(t0, Math.min(x, y));
    t1 = Math.min(t1, Math.max(x, y));
    if (t0 >= t1) return null;
  }
  return [t0, t1];
}

/** Overlapping stretches as one, in order. */
export function joinStretches(stretches: readonly Stretch[]): Stretch[] {
  const out: [number, number][] = [];
  for (const [a, b] of [...stretches].sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** What is left of `of` outside `covered`, stretches shorter than `leastShare` left out. */
export function uncoveredStretches(of: readonly Stretch[], covered: readonly Stretch[], leastShare = 0): Stretch[] {
  const cuts = joinStretches(covered);
  return of.flatMap(([a, b]) => {
    const out: Stretch[] = [];
    let from = a;
    for (const [c, d] of cuts) {
      if (d <= from || c >= b) continue;
      if (c > from) out.push([from, c]);
      from = d;
    }
    if (b > from) out.push([from, b]);
    return out;
  }).filter(([a, b]) => b - a > leastShare);
}

/** Where an edge touches any of `bodies`, to `growMm`: tested on both faces and the middle of the sheet, so its thickness doesn't matter. */
export function edgeTouches(edge: SheetEdge, bodies: readonly Convex[], growMm: number): Stretch[] {
  const half = scale(edge.panel.normal, edge.panel.thicknessMm / 2);
  const lines = [[edge.from, edge.to], [add(edge.from, half), add(edge.to, half)], [sub(edge.from, half), sub(edge.to, half)]] as const;
  return joinStretches(bodies.flatMap((body) => lines.flatMap(([a, b]) => {
    const hit = insideBody(a, b, body, growMm);
    return hit ? [hit] : [];
  })));
}

const near = (a: Aabb, b: Aabb, mm: number): boolean => aabbOverlap(growAabb(a, mm), b);

function panelEdges(panel: SheetPanel): SheetEdge[] {
  return panel.ring.flatMap((from, i) => {
    const to = panel.ring[(i + 1) % panel.ring.length] ?? from;
    const lengthMm = len(sub(to, from));
    if (lengthMm < LEAST_RUN_MM) return [];
    const side = unit(cross(panel.normal, sub(to, from)));
    const out = dot(side, sub(panel.centre, from)) > 0 ? scale(side, -1) : side;
    return [{ panel, from, to, out, lengthMm }];
  });
}

/** The part of an edge between two shares of it. */
export function partOfEdge(edge: SheetEdge, [a, b]: Stretch): SheetEdge {
  return { ...edge, from: lerp(edge.from, edge.to, a), to: lerp(edge.from, edge.to, b), lengthMm: edge.lengthMm * (b - a) };
}

const turnsFrom = (a: SheetPanel, b: SheetPanel): boolean => Math.abs(dot(a.normal, b.normal)) < PARALLEL;

/** The other panels of the same sheet that `panel` touches, each with how far off its body an edge of `panel` may lie and still be joined to it. */
const joinedTo = (panel: SheetPanel, panels: readonly SheetPanel[]): { readonly other: SheetPanel; readonly mm: number }[] =>
  panels.filter((o) => o !== panel && near(panel.box, o.box, JOINED_MM)).map((other) => ({
    other, mm: JOINED_MM + (turnsFrom(panel, other) && distance(panel.solid, other.solid) <= JOINED_MM ? Math.min(MOST_LIP_MM, Math.max(panel.thicknessMm, other.thicknessMm)) : 0),
  }));

/** Every edge of a sheet that is really free: a fold, or a side another of its panels carries on, is not one. */
export function freeEdges(panels: readonly SheetPanel[]): SheetEdge[] {
  return panels.flatMap((panel) => {
    const joined = joinedTo(panel, panels);
    return panelEdges(panel).flatMap((edge) =>
      uncoveredStretches([[0, 1]], joined.flatMap(({ other, mm }) => edgeTouches(edge, [other.solid], mm)), LEAST_RUN_MM / edge.lengthMm).map((s) => partOfEdge(edge, s)));
  });
}

/** Every fold of a sheet, once for each panel that turns there: where that panel stops lying flat on whatever is behind it. */
function foldEdges(panels: readonly SheetPanel[]): SheetEdge[] {
  return panels.flatMap((panel) => {
    const turning = joinedTo(panel, panels).filter(({ other }) => turnsFrom(panel, other));
    if (turning.length === 0) return [];
    return panelEdges(panel).flatMap((edge) => joinStretches(turning.flatMap(({ other, mm }) => edgeTouches(edge, [other.solid], mm))).filter(([a, b]) => (b - a) * edge.lengthMm > LEAST_RUN_MM).map((s) => partOfEdge(edge, s)));
  });
}

/** Which side of a panel is backed by one of `bodies`: 1 when it lies on the side its normal points to, -1 behind it, 0 both or neither. */
export function backedSide(panel: SheetPanel, bodies: readonly Convex[]): 1 | 0 | -1 {
  const samples = [panel.centre, ...panel.ring.map((p) => lerp(panel.centre, p, 0.8))];
  const backed = (sign: number) => samples.some((p) => bodies.some((b) => insideBody(p, add(p, scale(panel.normal, sign * BACKING_REACH_MM)), b, 0) !== null));
  const [front, back] = [backed(1), backed(-1)];
  return front === back ? 0 : front ? 1 : -1;
}

const turned = (panel: SheetPanel, sign: 1 | -1): SheetPanel => (sign === 1 ? panel : { ...panel, normal: scale(panel.normal, -1) });

/**
 * The panels with every normal turned to the open side. Each pass of `sides` says which way some panels face (1 along
 * the normal, -1 against it, 0 not known), and what it says is carried round the folds before the next pass is asked,
 * so a flashing whose upright leg faces out sheds on top of the leg that runs out from it. Panels that only meet at a
 * corner point (two sides of a cap round a parapet) say nothing about each other. Null for a panel nothing says.
 */
export function openSide(panels: readonly SheetPanel[], sides: readonly ((panel: SheetPanel) => 1 | 0 | -1)[]): readonly (SheetPanel | null)[] {
  const out: (SheetPanel | null)[] = panels.map(() => null);
  const touching = (a: SheetPanel, b: SheetPanel): P3 | null => {
    if (!near(a.box, b.box, JOINED_MM)) return null;
    for (const [one, other] of [[a, b], [b, a]] as const) {
      for (const edge of panelEdges(one)) {
        const s = edgeTouches(edge, [other.solid], JOINED_MM).find(([from, to]) => (to - from) * edge.lengthMm > LEAST_FOLD_MM);
        if (s) return lerp(edge.from, edge.to, (s[0] + s[1]) / 2);
      }
    }
    return null;
  };
  const carry = (from: readonly number[]): void => {
    const queue = [...from];
    for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
      const known = out[i];
      if (!known) continue;
      panels.forEach((next, j) => {
        if (out[j]) return;
        const at = touching(known, next);
        if (!at) return;
        const straight = dot(known.normal, next.normal);
        if (Math.abs(straight) > PARALLEL) out[j] = turned(next, straight > 0 ? 1 : -1);
        else {
          // The next panel rises on the open side of this one, or falls away behind it. Either way this one lies on the same side of it.
          const rises = dot(sub(next.centre, at), known.normal);
          const faces = dot(sub(known.centre, at), next.normal);
          out[j] = turned(next, (rises > 0) === (faces > 0) ? 1 : -1);
        }
        queue.push(j);
      });
    }
  };
  for (const side of sides) {
    const said: number[] = [];
    panels.forEach((panel, i) => {
      const s = out[i] ? 0 : side(panel);
      if (s === 0) return;
      out[i] = turned(panel, s);
      said.push(i);
    });
    carry(said);
  }
  return out;
}

/** How a free edge lies to what runs down its sheet. */
export type EdgeFall = "downhill" | "uphill" | "side" | "level";

/** Which way an edge faces on its own slope, whatever the slope is: a wall, a sill that falls outward, a roof. */
export function edgeFall(edge: SheetEdge): { readonly fall: EdgeFall; readonly slope: number } {
  const n = edge.panel.normal;
  // Straight down, less what the sheet itself holds up.
  const run = sub(p3(0, 0, -1), scale(n, -n.z));
  const steep = len(run);
  const slope = Math.abs(n.z) < 1e-9 ? Infinity : steep / Math.abs(n.z);
  if (slope < LEVEL_SLOPE) return { fall: "level", slope };
  const share = dot(edge.out, run) / steep;
  return { fall: Math.abs(share) < ALONG_THE_FALL ? "side" : share > 0 ? "downhill" : "uphill", slope };
}

/**
 * True when what runs down the other sheet gets behind this one: its edge faces uphill and lies on the outside. Every
 * reversed lap has one. The lower edge of the sheet above says nothing by itself: a strip wholly behind a larger sheet
 * has one too, and nothing reaches it.
 */
export const leadsBehind = (fall: EdgeFall, outside: boolean): boolean => fall === "uphill" && outside;

/** A stretch of a free edge that lies on another sheet. */
export interface LappedEdge {
  readonly edge: SheetEdge;
  readonly on: SheetPanel;
  /** The edge's sheet is outside (1) or inside (-1) of the one it lies on; 0 when they are drawn in one plane. */
  readonly drawn: 1 | 0 | -1;
}

/** Every stretch of `edges` lying flat on a panel of another sheet, to `contactMm`. */
export function lappedEdges(edges: readonly SheetEdge[], on: readonly SheetPanel[], contactMm: number): LappedEdge[] {
  return edges.flatMap((edge) => on.flatMap((panel) => {
    if (Math.abs(dot(edge.panel.normal, panel.normal)) < PARALLEL || !near(edge.panel.box, panel.box, contactMm)) return [];
    const apart = dot(sub(edge.from, panel.centre), panel.normal) * Math.sign(dot(edge.panel.normal, panel.normal));
    const drawn = Math.abs(apart) < (edge.panel.thicknessMm + panel.thicknessMm) / 4 ? 0 : apart > 0 ? 1 : -1;
    return edgeTouches(edge, [panel.solid], contactMm).filter(([a, b]) => (b - a) * edge.lengthMm > LEAST_RUN_MM).map((s) => ({ edge: partOfEdge(edge, s), on: panel, drawn }) as const);
  }));
}

/** One lap: an edge of each sheet facing the other way, and how far the two sheets run past each other between them. */
export interface SheetLap {
  readonly lapMm: number;
  readonly runMm: number;
  /** The middle of the lap. */
  readonly at: P3;
  readonly edge: SheetEdge;
  /** The other sheet's edge or fold. */
  readonly other: SheetEdge;
}

/** A sheet's panels with its free edges. */
export interface Sheet {
  readonly panels: readonly SheetPanel[];
  readonly edges: readonly SheetEdge[];
}

/** Which side of `other` a panel that lies along it is on: 1 the side its normal points to, -1 behind it, 0 when they lie in one plane, side by side, or at an angle. */
export function sideOfPanel(panel: SheetPanel, other: SheetPanel): 1 | 0 | -1 {
  if (turnsFrom(panel, other)) return 0;
  const off = dot(sub(panel.centre, other.centre), other.normal);
  if (Math.abs(off) < (panel.thicknessMm + other.thicknessMm) / 4) return 0;
  const reachMm = Math.abs(off) + panel.thicknessMm + other.thicknessMm;
  if (!near(panel.box, other.box, reachMm)) return 0;
  const reach = scale(other.normal, reachMm);
  const over = (a: SheetPanel, b: SheetPanel) => [a.centre, ...a.ring.map((p) => lerp(a.centre, p, 0.8))].some((p) => insideBody(sub(p, reach), add(p, reach), b.solid, 0) !== null);
  return over(panel, other) || over(other, panel) ? (off > 0 ? 1 : -1) : 0;
}

/** How far past an edge a sheet has to go on for the edge to be a step, not two edges laid flush. */
const GOES_ON_MM = 10;

/**
 * Where two sheets lap and how far. A bent sheet stops lying on the other at its fold as well as at its edge.
 *
 * Two strips spliced end to end also lie side by side for their whole width, and that width is not their lap. So where
 * each sheet goes on past the other's edge, only those places count; else those where one of them does (a strip over
 * the edge of a sheet). Edges laid flush on both sides are never a lap.
 */
export function sheetLaps(a: Sheet, b: Sheet, contactMm: number): SheetLap[] {
  const goesOn = (edge: SheetEdge, other: Sheet, at: P3): boolean => {
    const past = add(at, scale(edge.out, GOES_ON_MM));
    return other.panels.some((p) => insideBody(past, add(past, scale(edge.out, 0.1)), p.solid, contactMm) !== null);
  };
  const [aOn, bOn] = [lappedEdges(a.edges, b.panels, contactMm), lappedEdges(b.edges, a.panels, contactMm)];
  const [aFolds, bFolds] = [lappedEdges(foldEdges(a.panels), b.panels, contactMm), lappedEdges(foldEdges(b.panels), a.panels, contactMm)];
  const found = [...measureLaps(aOn, [...bOn, ...bFolds], contactMm), ...measureLaps(aFolds, bOn, contactMm)].map((l) => {
    const aAt = add(l.at, scale(l.edge.out, l.lapMm / 2)), bAt = sub(l.at, scale(l.edge.out, l.lapMm / 2));
    return { lap: l, steps: Number(goesOn(l.edge, b, aAt)) + Number(goesOn(l.other, a, bAt)) };
  });
  const most = Math.max(...found.map((f) => f.steps));
  return most > 0 ? found.filter((f) => f.steps === most).map((f) => f.lap) : [];
}

/**
 * How far two sheets run past each other between each pair of edges that face opposite ways. Edges further apart than
 * `contactMm` don't bound a shared strip: the two sides of an opening face each other with nothing between them.
 */
function measureLaps(a: readonly LappedEdge[], b: readonly LappedEdge[], contactMm: number): SheetLap[] {
  return a.flatMap(({ edge }) => b.flatMap(({ edge: other }) => {
    if (dot(edge.out, other.out) > -PARALLEL) return [];
    const along = unit(sub(edge.to, edge.from));
    const ends = [dot(sub(other.from, edge.from), along), dot(sub(other.to, edge.from), along)] as const;
    const from = Math.max(0, Math.min(...ends)), to = Math.min(edge.lengthMm, Math.max(...ends));
    if (to - from < LEAST_LAP_RUN_MM) return [];
    const middle = add(edge.from, scale(along, (from + to) / 2));
    const lapMm = dot(sub(edge.from, other.from), edge.out);
    if (lapMm < -contactMm) return [];
    return [{ lapMm, runMm: to - from, at: sub(middle, scale(edge.out, lapMm / 2)), edge, other }];
  }));
}
