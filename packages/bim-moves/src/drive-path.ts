/**
 * How a steered vehicle sweeps past one obstacle, in plan. It drives straight, stops, turns its wheels, and drives
 * an arc. Every leg is then a rigid move: a slide, or a turn about a centre on the line of the axle that doesn't
 * steer. Two convex shapes that start apart first meet at a corner of one, so following each obstacle corner in the
 * vehicle's frame, and each corner of the vehicle in the world, gives the least gap of a leg in closed form.
 * Everything is in millimetres and outward-rounded intervals: a gap stated here is never more than the real one.
 */
import { DEG_TO_RAD, add, cosine, exactly, mul, neg, outward, reciprocal, root, sine, square, sub, type Interval } from "./interval";

export type Span = readonly [number, number];
/** `length` and `deg` are signed: negative is reversing. `side` is where the centre of the turn lies, seen from the seat. */
export type DriveSegment =
  | { readonly kind: "straight"; readonly lengthMm: number }
  | { readonly kind: "arc"; readonly radiusMm: number; readonly side: "left" | "right"; readonly deg: number };
/** x and y are a box's spans before it is turned `rotDeg` counterclockwise about its centre. */
export type PlanShape =
  | { readonly kind: "box"; readonly x: Span; readonly y: Span; readonly rotDeg: number }
  | { readonly kind: "post"; readonly at: Span; readonly radiusMm: number };
export interface Footprint { readonly x: Span; readonly y: Span }

interface Point { readonly x: Interval; readonly y: Interval }
/** The middle of the fixed axle, the heading, and its cosine and sine. */
export interface Pose extends Point { readonly heading: Interval; readonly c: Interval; readonly s: Interval }
export interface Leg { readonly start: Pose; readonly segment: DriveSegment; readonly fromMm: number; readonly lengthMm: number }
/** `gapMm` is a proven least gap while they stay apart, and 0 once they may touch. */
export interface Meeting { readonly gapMm: number; readonly clearBeforeMm: number | null; readonly touchesByMm: number | null }

/** The first contact is narrowed until the proven clear distance is this close to a possible touch. */
const NARROW_MM = 1e-3;
const ROUNDING_MM = 1e-6;

const point = (x: number, y: number): Point => ({ x: exactly(x), y: exactly(y) });
const plus = (a: Point, b: Point): Point => ({ x: add(a.x, b.x), y: add(a.y, b.y) });
const minus = (a: Point, b: Point): Point => ({ x: sub(a.x, b.x), y: sub(a.y, b.y) });
const cross = (a: Point, b: Point) => sub(mul(a.x, b.y), mul(a.y, b.x));
const dot = (a: Point, b: Point) => add(mul(a.x, b.x), mul(a.y, b.y));
const times = (k: Interval, a: Point): Point => ({ x: mul(k, a.x), y: mul(k, a.y) });
const turned = (a: Point, c: Interval, s: Interval): Point => ({ x: sub(mul(c, a.x), mul(s, a.y)), y: add(mul(s, a.x), mul(c, a.y)) });
const length = (a: Point) => root(add(square(a.x), square(a.y)));
const corners = ({ x, y }: Footprint) => [point(x[0], y[0]), point(x[1], y[0]), point(x[1], y[1]), point(x[0], y[1])] as const;
const posed = (x: Interval, y: Interval, heading: Interval): Pose => ({ x, y, heading, c: cosine(heading), s: sine(heading) });
const toWorld = (p: Pose, b: Point) => plus(p, turned(b, p.c, p.s));
const toBody = (p: Pose, w: Point) => turned(minus(w, p), p.c, neg(p.s));

/** From every place q may be to the rectangle; 0 inside. */
function distanceTo(q: Point, { x, y }: Footprint): Interval {
  const left = sub(exactly(x[0]), q.x), right = sub(q.x, exactly(x[1])), below = sub(exactly(y[0]), q.y), above = sub(q.y, exactly(y[1]));
  const d = root(add(square([Math.max(left[0], 0, right[0]), Math.max(left[1], 0, right[1])]),
    square([Math.max(below[0], 0, above[0]), Math.max(below[1], 0, above[1])])));
  return [Math.max(0, d[0]), d[1]];
}

/** The least distance from r of a point turning counterclockwise (or clockwise) about `centre` through `angle`. */
function arcDistance(centre: Point, from: Point, ccw: boolean, angle: Interval, r: Footprint): number {
  const start = minus(from, centre), radius = length(start), radius2 = add(square(start.x), square(start.y));
  const signed = (v: Interval) => (ccw ? v : neg(v));
  const after = (f: number) => { const a = mul(angle, outward(f, f)); return turned(start, cosine(a), signed(sine(a))); };
  let least = Infinity;
  const visit = (arm: Point) => { least = Math.min(least, distanceTo(plus(centre, arm), r)[0]); };
  // Between the ends, the least distance lies straight out along an axis, or in line with a corner.
  const arms = [point(1, 0), point(-1, 0), point(0, 1), point(0, -1)].map((axis) => times(radius, axis));
  for (const corner of corners(r)) {
    const away = minus(corner, centre), far = length(away);
    // A corner on the centre of the turn is the same distance from the whole arc.
    if (!(far[0] > 0)) { least = Math.min(least, sub(radius, far)[0]); continue; }
    const k = mul(radius, reciprocal(far));
    arms.push(times(k, away), times(neg(k), away));
  }
  // Each step is at most a quarter turn. Without the dot product, an arm straight behind passes when the step is tiny.
  const between = (a: Point, arm: Point, b: Point) => signed(cross(a, arm))[1] >= 0 && signed(cross(arm, b))[1] >= 0 && dot(a, arm)[1] >= 0;
  /** Whether the point may cross the rectangle's side x = at (or y = at) on the way from arm a to arm b. */
  const crosses = (at: number, [lo, hi]: Span, alongY: boolean, a: Point, b: Point) => {
    const offset = sub(exactly(at), alongY ? centre.x : centre.y), rest = sub(radius2, square(offset));
    if (rest[1] < 0) return false;
    const half = root(rest);
    return [half, neg(half)].some((h) => {
      const arm = alongY ? { x: offset, y: h } : { x: h, y: offset }, along = alongY ? add(centre.y, h) : add(centre.x, h);
      return along[1] >= lo && along[0] <= hi && between(a, arm, b);
    });
  };
  const quarters = Math.max(1, Math.ceil(angle[1] / (Math.PI / 2)));
  let a = start;
  visit(a);
  for (let k = 1; k <= quarters; k++) {
    const b = after(k / quarters);
    visit(b);
    for (const arm of arms) if (between(a, arm, b)) visit(arm);
    // A round post's centre can pass right through a thin body with every arm above outside it.
    if (crosses(r.x[0], r.y, true, a, b) || crosses(r.x[1], r.y, true, a, b) || crosses(r.y[0], r.x, false, a, b) || crosses(r.y[1], r.x, false, a, b)) return 0;
    a = b;
  }
  return least;
}

/** The least distance from r of a point sliding by `by`. */
function lineDistance(from: Point, by: Point, r: Footprint): number {
  const to = plus(from, by), xs: Interval = [Math.min(from.x[0], to.x[0]), Math.max(from.x[1], to.x[1])], ys: Interval = [Math.min(from.y[0], to.y[0]), Math.max(from.y[1], to.y[1])];
  let least = Math.min(distanceTo(from, r)[0], distanceTo(to, r)[0]);
  const by2 = dot(by, by), across: Point = { x: neg(by.y), y: by.x };
  if (!(by2[0] > 0)) return Math.min(least, distanceTo({ x: xs, y: ys }, r)[0]);
  const sides = corners(r).map((corner) => {
    const away = minus(corner, from), f = mul(dot(away, by), reciprocal(by2));
    if (f[1] >= 0 && f[0] <= 1) least = Math.min(least, distanceTo(plus(from, times([Math.max(0, f[0]), Math.min(1, f[1])], by)), r)[0]);
    return dot(away, across);
  });
  const apart = xs[1] < r.x[0] || xs[0] > r.x[1] || ys[1] < r.y[0] || ys[0] > r.y[1] || sides.every((s) => s[0] > 0) || sides.every((s) => s[1] < 0);
  return apart ? least : 0;
}

/** The centre of a turn in the vehicle's frame: on the line of the axle that doesn't steer. */
const centreOf = (arc: Extract<DriveSegment, { kind: "arc" }>) => point(0, arc.side === "left" ? arc.radiusMm : -arc.radiusMm);

function endOf(p: Pose, segment: DriveSegment): Pose {
  if (segment.kind === "straight") {
    const by = exactly(segment.lengthMm);
    return { ...p, x: add(p.x, mul(by, p.c)), y: add(p.y, mul(by, p.s)) };
  }
  const turn = mul(exactly(segment.side === "left" ? segment.deg : -segment.deg), DEG_TO_RAD), centre = centreOf(segment).y;
  const q = posed(p.x, p.y, add(p.heading, turn));
  return { ...q, x: add(p.x, mul(centre, sub(q.s, p.s))), y: add(p.y, mul(centre, sub(p.c, q.c))) };
}

/** The first part of a segment. Any length of it is a drive of its own, so its gap is proven the same way. */
const partOf = (segment: DriveSegment, f: number): DriveSegment =>
  segment.kind === "straight" ? { ...segment, lengthMm: segment.lengthMm * f } : { ...segment, deg: segment.deg * f };

/** The pose seen from a frame in which a turned box lies square. */
function inFrameOf(shape: PlanShape, p: Pose): Pose {
  if (shape.kind !== "box" || shape.rotDeg === 0) return p;
  const half = exactly(0.5), t = mul(exactly(shape.rotDeg), DEG_TO_RAD);
  const centre: Point = { x: mul(half, add(exactly(shape.x[0]), exactly(shape.x[1]))), y: mul(half, add(exactly(shape.y[0]), exactly(shape.y[1]))) };
  const at = plus(centre, turned(minus(p, centre), cosine(t), neg(sine(t))));
  return posed(at.x, at.y, sub(p.heading, t));
}

/** A proven least gap over one segment, when the two are apart at its start. */
function leastGap(p: Pose, segment: DriveSegment, piece: Footprint, shape: PlanShape): number {
  let seenFromVehicle: (q: Point) => number, seenFromWorld: (q: Point, r: Footprint) => number;
  if (segment.kind === "straight") {
    const by = exactly(segment.lengthMm), back = point(-segment.lengthMm, 0), along: Point = { x: mul(by, p.c), y: mul(by, p.s) };
    seenFromVehicle = (q) => lineDistance(q, back, piece);
    seenFromWorld = (q, r) => lineDistance(q, along, r);
  } else {
    const ccw = (segment.side === "left") === (segment.deg >= 0), angle = mul(exactly(Math.abs(segment.deg)), DEG_TO_RAD);
    const centre = centreOf(segment), centreInWorld = toWorld(p, centre);
    seenFromVehicle = (q) => arcDistance(centre, q, !ccw, angle, piece);
    seenFromWorld = (q, r) => arcDistance(centreInWorld, q, ccw, angle, r);
  }
  if (shape.kind === "post") return sub(exactly(seenFromVehicle(toBody(p, point(...shape.at)))), exactly(shape.radiusMm))[0];
  return Math.min(...corners(shape).map((q) => seenFromVehicle(toBody(p, q))), ...corners(piece).map((b) => seenFromWorld(toWorld(p, b), shape)));
}

/** Whether the two surely overlap, are surely apart, or are too close to say, at one pose. */
function overlapAt(p: Pose, piece: Footprint, shape: PlanShape): "overlap" | "apart" | "unsure" {
  if (shape.kind === "post") {
    const q = toBody(p, point(...shape.at)), d = distanceTo(q, piece);
    if (d[0] > shape.radiusMm) return "apart";
    const inside = q.x[0] > piece.x[0] && q.x[1] < piece.x[1] && q.y[0] > piece.y[0] && q.y[1] < piece.y[1];
    return inside || d[1] < shape.radiusMm ? "overlap" : "unsure";
  }
  // Two rectangles overlap unless one of their four side directions separates them.
  const pieceInWorld = corners(piece).map((b) => toWorld(p, b)), shapeInBody = corners(shape).map((q) => toBody(p, q));
  let overlap = true;
  for (const [values, [lo, hi]] of [[pieceInWorld.map((q) => q.x), shape.x], [pieceInWorld.map((q) => q.y), shape.y],
    [shapeInBody.map((q) => q.x), piece.x], [shapeInBody.map((q) => q.y), piece.y]] as const) {
    if (values.every((v) => v[1] < lo) || values.every((v) => v[0] > hi)) return "apart";
    if (!(values.some((v) => v[0] > lo) && values.some((v) => v[1] < hi))) overlap = false;
  }
  return overlap ? "overlap" : "unsure";
}

/** A gap (mm) one leg surely keeps, from circles about the leg and the vehicle: quick, and only good enough to skip what's far away. */
function roughGap({ start, segment, lengthMm }: Leg, reachMm: number, shape: PlanShape): number {
  let at: Point = start, radius = lengthMm;
  if (segment.kind === "straight") {
    const half = exactly(segment.lengthMm / 2);
    at = plus(start, { x: mul(start.c, half), y: mul(start.s, half) });
    radius /= 2;
  } else if (segment.radiusMm < lengthMm) {
    at = toWorld(start, centreOf(segment));
    radius = segment.radiusMm;
  }
  // The whole interval matters: after a shallow large-radius arc the pose
  // can be uncertain by more than the nominal one-millimetre rounding pad.
  const gap = shape.kind === "post"
    ? sub(length(minus(at, point(...shape.at))), exactly(shape.radiusMm))
    : distanceTo(inFrameOf(shape, { ...start, ...at }), shape);
  const spare = radius + reachMm + 1;
  return sub(gap, outward(spare, spare))[0];
}

export const drivenMm = (segment: DriveSegment) =>
  Math.abs(segment.kind === "straight" ? segment.lengthMm : segment.radiusMm * segment.deg * Math.PI / 180);

export function legsOf(start: { readonly x: number; readonly y: number; readonly headingDeg: number }, segments: readonly DriveSegment[]): Leg[] {
  let pose = posed(exactly(start.x), exactly(start.y), mul(exactly(start.headingDeg), DEG_TO_RAD)), fromMm = 0;
  return segments.map((segment) => {
    const lengthMm = drivenMm(segment);
    const leg = { start: pose, segment, fromMm, lengthMm };
    pose = endOf(pose, segment);
    fromMm += lengthMm;
    return leg;
  });
}

/** Where along the legs a piece first meets an obstacle: the distance proven clear, and a distance by which they surely overlap.
 * A leg that surely keeps more than `enoughMm` is not looked at closely, so the gap returned is only exact below that. */
export function meetingOf(legs: readonly Leg[], piece: Footprint, shape: PlanShape, enoughMm: number): Meeting {
  const reachMm = Math.hypot(Math.max(-piece.x[0], piece.x[1]), Math.max(-piece.y[0], piece.y[1]));
  let gapMm = Infinity, clearBeforeMm: number | null = null;
  for (const [i, leg] of legs.entries()) {
    if (roughGap(leg, reachMm, shape) > enoughMm) continue;
    const pose = inFrameOf(shape, leg.start);
    if (i === 0) {
      const parked = overlapAt(pose, piece, shape);
      if (parked === "overlap") return { gapMm: 0, clearBeforeMm: 0, touchesByMm: 0 };
      if (parked === "unsure") clearBeforeMm = 0;
    }
    const gap = leastGap(pose, leg.segment, piece, shape);
    gapMm = Math.min(gapMm, Math.max(0, gap));
    if (gap > 0) continue;
    let clear = 0;
    if (clearBeforeMm === null) {
      for (let touching = 1; (touching - clear) * leg.lengthMm > NARROW_MM;) {
        const f = (clear + touching) / 2;
        if (leastGap(pose, partOf(leg.segment, f), piece, shape) > 0) clear = f; else touching = f;
      }
      clearBeforeMm = Math.max(0, leg.fromMm + clear * leg.lengthMm - ROUNDING_MM);
    }
    const touchesByMm = overlapIn(leg, clear * leg.lengthMm, (f) => overlapAt(endOf(pose, partOf(leg.segment, f)), piece, shape) === "overlap");
    if (touchesByMm !== null) return { gapMm: 0, clearBeforeMm, touchesByMm };
  }
  return { gapMm: clearBeforeMm === null ? gapMm : 0, clearBeforeMm, touchesByMm: null };
}

/** The first pose found that surely overlaps, looking closely just past `fromMm` and then at even steps to the end of the leg. */
function overlapIn({ fromMm: before, lengthMm }: Leg, fromMm: number, overlaps: (f: number) => boolean): number | null {
  if (!(lengthMm > fromMm)) return null;
  const probes: number[] = [];
  for (let step = NARROW_MM; fromMm + step < lengthMm; step *= 2) probes.push(fromMm + step);
  for (let k = 1; k <= 32; k++) probes.push(fromMm + (lengthMm - fromMm) * k / 32);
  let apart = fromMm;
  for (const probe of probes.sort((a, b) => a - b)) {
    if (!overlaps(probe / lengthMm)) { apart = probe; continue; }
    let touching = probe;
    while (touching - apart > NARROW_MM) {
      const mm = (touching + apart) / 2;
      if (overlaps(mm / lengthMm)) touching = mm; else apart = mm;
    }
    return before + touching;
  }
  return null;
}
