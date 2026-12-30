import { fineLengthText, lengthText, type UnitSystem } from "../display-units";
import { roundVec } from "../geometry";
import type { PathPlacement, PathSegment } from "../placement/geometric";
import { pathEnd, pathPieces } from "../placement/geometric-math";
import type { ElementId, GridLine, Vec2 } from "../types";

/**
 * What curve a grid line is, answered once. A grid line is one straight line
 * or one circular arc, up to a full circle (the ring lines of a round
 * building). An arc is the arc segments of the grid's stored `path`
 * placement; the flat `start` / `end` are its two ends, never its shape, so
 * everything that draws, picks, measures or exports a grid line asks here
 * instead of joining the ends.
 */

export interface GridStraight {
  readonly kind: "line";
  readonly start: Vec2;
  readonly end: Vec2;
}

export interface GridArc {
  readonly kind: "arc";
  readonly start: Vec2;
  readonly end: Vec2;
  readonly center: Vec2;
  readonly radiusMm: number;
  /** Direction from the centre to the start, radians counter-clockwise from east. */
  readonly startAngle: number;
  /** Radians, + counter-clockwise; ±2π for a full circle. */
  readonly sweep: number;
  /** A closed ring: it starts and ends at the same point. */
  readonly full: boolean;
}

export type GridCurve = GridStraight | GridArc;

/** An arc grid line as a person draws it: degrees counter-clockwise from east, a negative sweep running clockwise. */
export interface GridArcSpec {
  readonly center: Vec2;
  readonly radiusMm: number;
  readonly startAngleDeg: number;
  readonly sweepDeg: number;
}

type GridShape = Pick<GridLine, "start" | "end" | "placement">;

const TURN = 2 * Math.PI;
const RAD = Math.PI / 180;
/** Smallest arc a grid line takes: below it the rounded ends no longer fix the centre, and it reads as a straight line. */
export const GRID_ARC_MIN_SWEEP_DEG = 1;
export const GRID_ARC_MIN_RADIUS_MM = 10;
export const GRID_ARC_MAX_RADIUS_MM = 10_000_000;
/** Pieces of one stored path within this of the same centre and radius are one arc (points are stored to 0.001 mm). */
const SAME_ARC_MM = 1;
/** Independent grids can have very close centres. Allow only half a stored coordinate step for rounding. */
const CENTRE_EPS_MM = 0.0005;
/** A crossing this close past an arc's end is on it. */
const ON_ARC_MM = 0.5;
const SAME_POINT_MM = 0.01;

const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
const turned = (a: number): number => ((a % TURN) + TURN) % TURN;

/** Why an arc can't be a grid line, in words, or null. */
export function gridArcProblem(spec: GridArcSpec, units?: UnitSystem): string | null {
  if (![spec.center.x, spec.center.y, spec.radiusMm, spec.startAngleDeg, spec.sweepDeg].every(Number.isFinite)) return "Give the arc's centre, radius and angles as finite numbers";
  if (spec.radiusMm < GRID_ARC_MIN_RADIUS_MM) return `An arc grid line needs a radius of at least ${fineLengthText(GRID_ARC_MIN_RADIUS_MM, units)}`;
  if (spec.radiusMm > GRID_ARC_MAX_RADIUS_MM) return `An arc grid line's radius is at most ${GRID_ARC_MAX_RADIUS_MM / 1_000_000} km; draw a line that flat as a straight grid line`;
  if (Math.abs(spec.sweepDeg) < GRID_ARC_MIN_SWEEP_DEG) return `An arc grid line sweeps at least ${GRID_ARC_MIN_SWEEP_DEG}°; draw one that short as a straight grid line`;
  if (Math.abs(spec.sweepDeg) > 360) return "An arc grid line sweeps at most 360°, one full circle";
  return null;
}

/**
 * The stored placement of an arc grid line. More than half a turn is kept as
 * two equal arcs: one segment's chord vanishes as the arc closes, and a full
 * circle has none.
 */
export function gridArcPlacement(levelId: ElementId, spec: GridArcSpec): PathPlacement {
  const at = (deg: number): Vec2 => roundVec({ x: spec.center.x + spec.radiusMm * Math.cos(deg * RAD), y: spec.center.y + spec.radiusMm * Math.sin(deg * RAD) });
  const n = Math.abs(spec.sweepDeg) > 180 ? 2 : 1;
  const bulge = Math.tan((spec.sweepDeg * RAD) / n / 4);
  const start = at(spec.startAngleDeg);
  const last = Math.abs(spec.sweepDeg) === 360 ? start : at(spec.startAngleDeg + spec.sweepDeg);
  const segments: PathSegment[] = n === 1 ? [{ kind: "arc", to: last, bulge }] : [{ kind: "arc", to: at(spec.startAngleDeg + spec.sweepDeg / 2), bulge }, { kind: "arc", to: last, bulge }];
  return { kind: "path", levelId, start, segments, offsetMm: 0, lateral: "center" };
}

/** The one circular arc a path describes, or null when it has a straight piece, bends or comes round past itself. */
export function gridArcOfPath(path: Pick<PathPlacement, "start" | "segments">): GridArc | null {
  const pieces = pathPieces(path);
  const first = pieces[0];
  if (first?.kind !== "arc") return null;
  // The longest piece fixes the centre best; every other must lie on its circle, end to end.
  let main = first;
  let sweep = 0;
  for (const p of pieces) {
    if (p.kind !== "arc" || Math.sign(p.sweep) !== Math.sign(first.sweep)) return null;
    if (Math.abs(p.sweep) > Math.abs(main.sweep)) main = p;
    sweep += p.sweep;
  }
  if (pieces.some((p) => p.kind !== "arc" || dist(p.center, main.center) > SAME_ARC_MM || Math.abs(p.radiusMm - main.radiusMm) > SAME_ARC_MM)) return null;
  const end = pathEnd(path);
  const closed = pieces.length > 1 && dist(path.start, end) < SAME_POINT_MM && Math.abs(sweep) > Math.PI;
  if (Math.abs(sweep) > TURN + 1e-10) return null;
  return {
    kind: "arc",
    start: path.start,
    end,
    center: main.center,
    radiusMm: main.radiusMm,
    startAngle: Math.atan2(path.start.y - main.center.y, path.start.x - main.center.x),
    sweep: closed ? Math.sign(sweep) * TURN : sweep,
    full: closed,
  };
}

/**
 * A grid's stored path carried onto its flat ends. Those are what an older
 * writer moves; the arc follows them, shifted and turned and scaled with its
 * two ends, rather than falling back to the straight line between them.
 */
export function carriedGridPath(grid: GridShape): PathPlacement | null {
  const p = grid.placement;
  if (p?.kind !== "path") return null;
  const end = pathEnd(p);
  if (dist(p.start, grid.start) < SAME_POINT_MM && dist(end, grid.end) < SAME_POINT_MM) return p;
  const was = { x: end.x - p.start.x, y: end.y - p.start.y };
  const now = { x: grid.end.x - grid.start.x, y: grid.end.y - grid.start.y };
  const l2 = was.x * was.x + was.y * was.y;
  // A closed ring has no direction between its ends: it moves with its start.
  const cos = l2 < 1e-6 ? 1 : (now.x * was.x + now.y * was.y) / l2;
  const sin = l2 < 1e-6 ? 0 : (now.y * was.x - now.x * was.y) / l2;
  const to = (q: Vec2): Vec2 => {
    const dx = q.x - p.start.x;
    const dy = q.y - p.start.y;
    return { x: grid.start.x + dx * cos - dy * sin, y: grid.start.y + dx * sin + dy * cos };
  };
  return { ...p, start: grid.start, segments: p.segments.map((s) => ({ ...s, to: to(s.to) })) };
}

/** The curve a grid line is. A straight grid answers its two ends without any arithmetic. */
export function gridCurveOf(grid: GridShape): GridCurve {
  return gridArcOf(grid) ?? { kind: "line", start: grid.start, end: grid.end };
}

/** The grid line's arc, or null when it is straight. */
export function gridArcOf(grid: GridShape): GridArc | null {
  const path = carriedGridPath(grid);
  return path ? gridArcOfPath(path) : null;
}

/** Length along the grid line, mm. */
export function gridCurveLength(c: GridCurve): number {
  return c.kind === "line" ? dist(c.start, c.end) : c.radiusMm * Math.abs(c.sweep);
}

/** The point a fraction `t` (0 start, 1 end) along the grid line. */
export function gridCurvePoint(c: GridCurve, t: number): Vec2 {
  if (c.kind === "line") return { x: c.start.x + (c.end.x - c.start.x) * t, y: c.start.y + (c.end.y - c.start.y) * t };
  if (t === 0) return c.start;
  if (t === 1) return c.end;
  const a = c.startAngle + c.sweep * t;
  return { x: c.center.x + c.radiusMm * Math.cos(a), y: c.center.y + c.radiusMm * Math.sin(a) };
}

/** Halfway along the grid line: on the arc, not on its chord. */
export function gridCurveMiddle(c: GridCurve): Vec2 {
  return c.kind === "line" ? { x: (c.start.x + c.end.x) / 2, y: (c.start.y + c.end.y) / 2 } : gridCurvePoint(c, 0.5);
}

/** How far along the arc (0 to 1) the direction `angle` from its centre falls, or null when the arc doesn't sweep over it. */
function arcFraction(c: GridArc, angle: number): number | null {
  const span = Math.abs(c.sweep);
  const d = turned((angle - c.startAngle) * Math.sign(c.sweep));
  if (d <= span) return d / span;
  const slack = ON_ARC_MM / c.radiusMm;
  return d - span <= slack ? 1 : TURN - d <= slack ? 0 : null;
}

/** Where a point squares onto an arc's sweep (0 start, 1 end, within 0.5 mm of an end counts), or null past its drawn ends. */
export function gridArcFractionAt(c: GridArc, q: Vec2): number | null {
  return arcFraction(c, Math.atan2(q.y - c.center.y, q.x - c.center.x));
}

/** The points of a grid line that bound it: its ends, and where an arc reaches furthest east, north, west and south. */
export function gridCurveExtremes(c: GridCurve): Vec2[] {
  if (c.kind === "line") return [c.start, c.end];
  const out = [c.start, c.end];
  for (const [i, u] of [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }].entries()) {
    if (arcFraction(c, (i * Math.PI) / 2) !== null) out.push({ x: c.center.x + c.radiusMm * u.x, y: c.center.y + c.radiusMm * u.y });
  }
  return out;
}

/** Points along the grid line whose joining lines stay within `sagMm` of it. A straight grid is its two ends. */
export function gridCurvePoints(c: GridCurve, sagMm: number, from = 0, to = 1): Vec2[] {
  if (c.kind === "line") return [gridCurvePoint(c, from), gridCurvePoint(c, to)];
  const step = 2 * Math.acos(Math.max(0.5, 1 - Math.max(sagMm, 1e-6) / c.radiusMm));
  const n = Math.max(1, Math.min(4000, Math.ceil((Math.abs(c.sweep) * Math.abs(to - from)) / step)));
  return Array.from({ length: n + 1 }, (_, i) => gridCurvePoint(c, i === n ? to : from + ((to - from) * i) / n));
}

/** `gridCurvePoints` as the short straight pieces joining them. */
export function gridCurveSegments(c: GridCurve, sagMm: number, from = 0, to = 1): (readonly [Vec2, Vec2])[] {
  const pts = gridCurvePoints(c, sagMm, from, to);
  return pts.flatMap((b, i) => {
    const a = pts[i - 1];
    return a ? [[a, b] as const] : [];
  });
}

/** The point of the grid line nearest `q`, and how far along it is (0 to 1). */
export function gridCurveNearest(c: GridCurve, q: Vec2): { readonly point: Vec2; readonly t: number; readonly distanceMm: number } {
  let t: number;
  if (c.kind === "line") {
    const dx = c.end.x - c.start.x;
    const dy = c.end.y - c.start.y;
    const l2 = dx * dx + dy * dy;
    t = l2 === 0 ? 0 : Math.min(1, Math.max(0, ((q.x - c.start.x) * dx + (q.y - c.start.y) * dy) / l2));
  } else {
    t = arcFraction(c, Math.atan2(q.y - c.center.y, q.x - c.center.x)) ?? (dist(q, c.start) <= dist(q, c.end) ? 0 : 1);
  }
  const point = gridCurvePoint(c, t);
  return { point, t, distanceMm: dist(point, q) };
}

/** Where the infinite line through `a` and `b` meets an arc: `s` runs 0 at `a` to 1 at `b`, `t` along the arc. */
export function gridArcLineCrossings(arc: GridArc, a: Vec2, b: Vec2): { readonly point: Vec2; readonly s: number; readonly t: number }[] {
  return circleLine(arc, a, b).flatMap(({ point, s }) => {
    const t = arcFraction(arc, Math.atan2(point.y - arc.center.y, point.x - arc.center.x));
    return t === null ? [] : [{ point, s, t }];
  });
}

/** Where an infinite line meets an arc's whole circle, in order along the line; a line within 0.001 mm of touching it touches once. */
function circleLine(arc: GridArc, a: Vec2, b: Vec2): { readonly point: Vec2; readonly s: number }[] {
  const len = dist(a, b);
  if (len < 1e-6) return [];
  const u = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
  const along = (arc.center.x - a.x) * u.x + (arc.center.y - a.y) * u.y;
  const off = Math.abs((arc.center.x - a.x) * u.y - (arc.center.y - a.y) * u.x);
  if (off > arc.radiusMm + 0.001) return [];
  const half = Math.sqrt(Math.max(0, arc.radiusMm * arc.radiusMm - off * off));
  const at = off > arc.radiusMm - 0.001 ? [along] : [along - half, along + half];
  return at.map((d) => ({ point: { x: a.x + u.x * d, y: a.y + u.y * d }, s: d / len }));
}

export type GridCrossing = { readonly ok: true; readonly point: Vec2 } | { readonly ok: false; readonly reason: string };

export interface GridCrossingOptions {
  /** Where they cross more than once, take the crossing nearest this point. */
  readonly near?: Vec2;
  /** Units to say where the crossings are when a refusal lists them; absent, it only counts them. */
  readonly units?: UnitSystem;
}

/**
 * Where an arc grid line crosses another grid line. The arc counts only over
 * the sweep it is drawn; a straight line runs on past its ends, as straight
 * grids do. A crossing on both lines as drawn comes first. Failing that, a
 * line drawn on one side of the arc's centre (a radial line) crosses on that
 * side, never on the far side of the ring. `near` chooses among every
 * crossing with the drawn arc. `null` when both are straight: that is the
 * infinite-line crossing the caller already has.
 */
export function gridArcCrossing(a: GridCurve, b: GridCurve, names: readonly [string, string], options: GridCrossingOptions = {}): GridCrossing | null {
  if (a.kind === "line" && b.kind === "line") return null;
  if (a.kind === "arc" && b.kind === "arc") return arcArcCrossing(a, b, names, options);
  const [arc, line, arcName, lineName] = a.kind === "arc" ? [a, b as GridStraight, names[0], names[1]] : [b as GridArc, a as GridStraight, names[1], names[0]];
  if (circleLine(arc, line.start, line.end).length === 0) return { ok: false, reason: `Grid line ${lineName} passes outside arc grid line ${arcName}, so they don't cross` };
  const hits = gridArcLineCrossings(arc, line.start, line.end);
  if (options.near && hits.length > 0) return chosen(hits, names, options);
  const len = dist(line.start, line.end);
  const slack = ON_ARC_MM / len;
  const drawn = hits.filter((h) => h.s >= -slack && h.s <= 1 + slack);
  if (drawn.length > 0) return chosen(drawn, names, options);
  // Where the line passes the centre: a line wholly to one side of that is drawn out from the centre.
  const foot = ((arc.center.x - line.start.x) * (line.end.x - line.start.x) + (arc.center.y - line.start.y) * (line.end.y - line.start.y)) / (len * len);
  const outward = foot <= slack ? hits.filter((h) => h.s > foot) : foot >= 1 - slack ? hits.filter((h) => h.s < foot) : hits;
  if (outward.length === 0) return { ok: false, reason: `Grid line ${lineName} meets the circle of arc grid line ${arcName} only where the arc isn't drawn; draw the arc further round to meet it` };
  return chosen(outward, names, options);
}

/** Where two arcs meet, on both as drawn; circles within 0.001 mm of touching touch once. */
function arcArcHits(a: GridArc, b: GridArc): { readonly point: Vec2 }[] {
  const d = dist(a.center, b.center);
  if (d < CENTRE_EPS_MM) return [];
  // Factor the difference of squares so a small centre offset survives even for large equal radii.
  const along = (d + ((a.radiusMm - b.radiusMm) * (a.radiusMm + b.radiusMm)) / d) / 2;
  const h2 = a.radiusMm * a.radiusMm - along * along;
  // Near-coincident circles can have a long common chord. Its midpoint must be on the rims for a tangent.
  const touch = Math.abs(d - (a.radiusMm + b.radiusMm)) < 0.001 ||
    (Math.abs(d - Math.abs(a.radiusMm - b.radiusMm)) < 0.001 && Math.abs(Math.abs(along) - a.radiusMm) < 0.001);
  if (h2 < 0 && !touch) return [];
  const u = { x: (b.center.x - a.center.x) / d, y: (b.center.y - a.center.y) / d };
  const h = touch ? 0 : Math.sqrt(h2);
  return (h === 0 ? [0] : [h, -h])
    .map((k) => ({ point: { x: a.center.x + u.x * along - u.y * k, y: a.center.y + u.y * along + u.x * k } }))
    .filter(({ point }) => [a, b].every((c) => arcFraction(c, Math.atan2(point.y - c.center.y, point.x - c.center.x)) !== null));
}

/** Every point an arc grid line shares with another grid line, on both as drawn: what a pointer snaps to. Two straight lines answer none; they cross as infinite lines, which the caller already has. */
export function gridArcMeetings(a: GridCurve, b: GridCurve): Vec2[] {
  if (a.kind === "arc" && b.kind === "arc") return arcArcHits(a, b).map((h) => h.point);
  if (a.kind === "line" && b.kind === "line") return [];
  const [arc, line] = a.kind === "arc" ? [a, b as GridStraight] : [b as GridArc, a as GridStraight];
  const slack = ON_ARC_MM / dist(line.start, line.end);
  return gridArcLineCrossings(arc, line.start, line.end).flatMap((h) => (h.s >= -slack && h.s <= 1 + slack ? [h.point] : []));
}

/** All drawn crossings that involve an arc. Visit each pair once, and skip the straight-only pairs. */
export function gridArcSnapPoints(curves: readonly GridCurve[]): Vec2[] {
  const points: Vec2[] = [];
  for (const [i, arc] of curves.entries()) {
    if (arc.kind !== "arc") continue;
    for (const [j, other] of curves.entries()) {
      if (other.kind === "arc" && j <= i) continue;
      points.push(...gridArcMeetings(arc, other));
    }
  }
  return points;
}

function arcArcCrossing(a: GridArc, b: GridArc, names: readonly [string, string], options: GridCrossingOptions): GridCrossing {
  const d = dist(a.center, b.center);
  const which = `Arc grid lines ${names[0]} and ${names[1]}`;
  if (d < CENTRE_EPS_MM) return { ok: false, reason: `${which} share a centre, so they never cross` };
  if (d > a.radiusMm + b.radiusMm + 0.001 || d < Math.abs(a.radiusMm - b.radiusMm) - 0.001) return { ok: false, reason: `${which} don't reach each other, so they don't cross` };
  const hits = arcArcHits(a, b);
  if (hits.length === 0) return { ok: false, reason: `${which} cross only where one of them isn't drawn` };
  return chosen(hits, names, options);
}

function chosen(hits: readonly { readonly point: Vec2 }[], names: readonly [string, string], options: GridCrossingOptions): GridCrossing {
  const [only, second] = hits;
  if (only && !second) return { ok: true, point: only.point };
  const { near, units } = options;
  if (!near) {
    const at = units ? `, at ${hits.map((h) => `(${lengthText(h.point.x, units)}, ${lengthText(h.point.y, units)})`).join(" and ")}` : "";
    return { ok: false, reason: `Grid lines ${names[0]} and ${names[1]} cross ${hits.length === 2 ? "twice" : `${hits.length} times`}${at}; draw the straight one out from the centre so it meets the arc once, or give a point near the crossing you mean` };
  }
  return { ok: true, point: hits.reduce((best, h) => (dist(h.point, near) < dist(best.point, near) ? h : best)).point };
}

/** `alongMm` along the grid line from its start and `offsetMm` to its left. An arc carries on round its circle past its ends. */
export function gridCurveOffsetPoint(c: GridCurve, alongMm: number, offsetMm: number): Vec2 {
  if (c.kind === "line") {
    const len = dist(c.start, c.end);
    const u = { x: (c.end.x - c.start.x) / len, y: (c.end.y - c.start.y) / len };
    return { x: c.start.x + u.x * alongMm - u.y * offsetMm, y: c.start.y + u.y * alongMm + u.x * offsetMm };
  }
  const dir = Math.sign(c.sweep);
  const a = c.startAngle + (dir * alongMm) / c.radiusMm;
  // Left of a counter-clockwise arc is toward its centre.
  const r = c.radiusMm - dir * offsetMm;
  return { x: c.center.x + r * Math.cos(a), y: c.center.y + r * Math.sin(a) };
}
