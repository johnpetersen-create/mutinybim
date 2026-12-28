import type { Vec3Tuple } from "@permitzip/bim-geometry";

/**
 * Closed-form solvers for the two loops a part closure can solve (part model
 * schema 3). Both are plane problems, worked square to the joint's axis:
 *
 * - `solveTurnToLine` (revolute-slider): one turning joint carries a point
 *   round a circle; where does the circle meet a line? A pin in a track.
 * - `solveTwoLinks` (revolute-revolute): two turning joints in a row reach a
 *   point; where is the elbow? Two circles meeting.
 *
 * Each has two answers, and the caller says which with `branch`. The answer
 * is a formula of the inputs, never a search from the last position, so the
 * same inputs give the same angle everywhere and a part can't flip from one
 * answer to the other part-way through its travel. (The elbow's side is
 * measured from the line from the shoulder to the target. An arm of two
 * equal links can bring its target onto the shoulder's axis; there the line
 * has no direction, the loop is refused, and beyond it the same branch is
 * the mirrored arm.)
 *
 * Where the two answers meet (the links in one line, the line just touching
 * the circle) there is one answer and both branches give it. A loop that is
 * short of closing by no more than `toleranceMm` is held at that one answer;
 * the closure's own check then reads the gap. Beyond that the solver refuses.
 *
 * Everything is in one frame: that of the body the first joint rides on.
 * Lengths in millimetres, angles in degrees, right-handed about the axis.
 */

/** Which of a loop's two answers to take. */
export type SolveBranch = 1 | -1;

/**
 * Why a loop has no answer. `unreachable`: the links can't get there, and
 * `shortMm` says by how much. `degenerate`: the loop doesn't pin the joint
 * down (a link with no length, a line the turn can't cross).
 */
export type SolveRefusal =
  | { readonly refused: "unreachable"; readonly reason: "too_far" | "too_near"; readonly shortMm: number; readonly reachMm: number; readonly distanceMm: number }
  | { readonly refused: "degenerate"; readonly reason: "point_on_axis" | "line_along_axis" | "line_not_square" | "first_link_no_length" | "second_link_no_length" | "target_on_axis" | "not_finite" };

/** Lengths under this are no length at all (millimetres). */
export const NO_LENGTH_MM = 1e-9;
/** A line this far off square to the axis (the sine of the angle: a millimetre in a kilometre) was meant to slant, and a turn can't follow it. Nearer square than this, its part square to the axis is the line. */
const NOT_SQUARE = 1e-6;
/** A line this near the axis's own direction has no part square to it. */
const ALONG_AXIS = 1e-6;

const finite = (v: number): boolean => Number.isFinite(v);

const sub = (a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3Tuple, k: number): Vec3Tuple => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec3Tuple, b: Vec3Tuple): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3Tuple): number => Math.hypot(a[0], a[1], a[2]);

/** The part of `v` square to unit axis `k`. */
const square = (v: Vec3Tuple, k: Vec3Tuple): Vec3Tuple => sub(v, scale(k, dot(v, k)));

/** The turn about unit axis `k` that takes direction `from` to direction `to` (both square to `k`), in (-180, 180]. */
function turnBetween(from: Vec3Tuple, to: Vec3Tuple, k: Vec3Tuple): number {
  const deg = (Math.atan2(dot(k, cross(from, to)), dot(from, to)) * 180) / Math.PI;
  return deg === -180 ? 180 : deg;
}

/** `v` (square to unit axis `k`) turned by `rad` about `k`. */
function turned(v: Vec3Tuple, k: Vec3Tuple, rad: number): Vec3Tuple {
  return add(scale(v, Math.cos(rad)), scale(cross(k, v), Math.sin(rad)));
}

export interface TurnToLineInput {
  /** The joint's axis: a point on it and its unit direction. */
  readonly axisAt: Vec3Tuple;
  readonly axis: Vec3Tuple;
  /** The point the joint carries, where it was drawn (the joint at 0). */
  readonly point: Vec3Tuple;
  /** The line it must stay on: a point on it and its unit direction, where the line is now. */
  readonly lineAt: Vec3Tuple;
  readonly lineAlong: Vec3Tuple;
  /** 1: of the two places the point can meet the line, the one further along the line's direction. -1: the other. */
  readonly branch: SolveBranch;
  readonly toleranceMm: number;
}

/**
 * Two in-line links of length L on a fixed track through the first pivot. For
 * a first-link angle θ in [-90°, 90°], the outward branch puts the trolley at
 * 2L cos θ. The second link's world angle is -θ, hence its relative turn is
 * -2θ. Using that turn also avoids the poorly conditioned circle intersection
 * at 90°. Sign comes from the drawn link and the direction of the track.
 */
export function fixedTrackFoldAngle(input: TurnToLineInput, shoulder: Vec3Tuple, angle: number): number | null {
  if (!(Math.abs(angle) <= 90) || dot(input.axis, input.lineAlong) !== 0) return null;
  const along = input.lineAlong.findIndex((v) => Math.abs(v) === 1);
  const lineSign = input.lineAlong[along];
  if (lineSign === undefined || input.lineAlong.some((v, i) => i !== along && v !== 0)) return null;
  const axial = input.axis.findIndex((v) => v === 1);
  if (axial === -1) return null;
  const across = 3 - axial - along;
  if (shoulder[across] !== input.axisAt[across] || shoulder[across] !== input.point[across] || shoulder[across] !== input.lineAt[across] || input.point[axial] !== input.lineAt[axial]) return null;
  const first = (input.axisAt[along] ?? 0) - (shoulder[along] ?? 0);
  const second = (input.point[along] ?? 0) - (input.axisAt[along] ?? 0);
  if (Math.abs(first) < NO_LENGTH_MM || Math.sign(first) !== input.branch * lineSign || Math.sign(first) !== Math.sign(second)) return null;
  const scaleMm = Math.max(1, ...[shoulder, input.axisAt, input.point, input.lineAt].flatMap((p) => p.map(Math.abs)));
  const unequal = Math.abs(first - second);
  // Resolve mirrored coordinates such as W-L and W-2L independently. Their
  // subtraction can differ by rounding even for the same specified length.
  // With -2θ the residual across the track is (first-second) sin θ.
  if (unequal > Math.min(4 * Number.EPSILON * scaleMm, 1e-10 * Math.abs(first)) || unequal + 64 * Number.EPSILON * scaleMm >= input.toleranceMm) return null;
  return -2 * angle;
}

/**
 * The turn that puts a point on a line (revolute-slider). The point goes
 * round a circle about the axis; the line crosses that circle twice, touches
 * it once, or misses. Touching, or missing by no more than the tolerance,
 * gives the one turn that brings the point nearest the line.
 */
export function solveTurnToLine(input: TurnToLineInput): { readonly deg: number } | SolveRefusal {
  const k = input.axis;
  const along = dot(input.lineAlong, k);
  const inPlane = square(input.lineAlong, k);
  const inPlaneLength = len(inPlane);
  if (inPlaneLength < ALONG_AXIS) return { refused: "degenerate", reason: "line_along_axis" };
  if (Math.abs(along) > NOT_SQUARE) return { refused: "degenerate", reason: "line_not_square" };
  const arm = square(sub(input.point, input.axisAt), k);
  const radius = len(arm);
  if (radius < NO_LENGTH_MM) return { refused: "degenerate", reason: "point_on_axis" };
  const d = scale(inPlane, 1 / inPlaneLength);
  // From the axis square across to the line: the nearest the line comes.
  const toLine = square(sub(input.lineAt, input.axisAt), k);
  const foot = sub(toLine, scale(d, dot(toLine, d)));
  const away = len(foot);
  if (away > radius + input.toleranceMm) return { refused: "unreachable", reason: "too_far", shortMm: away - radius, reachMm: radius, distanceMm: away };
  // Half the chord the circle cuts from the line; none where they touch. (r - h)(r + h) keeps its digits where r² - h² loses them.
  const half = Math.sqrt(Math.max(0, (radius - away) * (radius + away)));
  const target = add(foot, scale(d, input.branch * half));
  const deg = turnBetween(arm, target, k);
  // Lengths too large to multiply overflow on the way here; no turn came out.
  return finite(deg) ? { deg } : { refused: "degenerate", reason: "not_finite" };
}

export interface TwoLinksInput {
  /** The unit direction both joints turn about. */
  readonly axis: Vec3Tuple;
  /** A point on the first joint's axis (the shoulder). */
  readonly shoulderAt: Vec3Tuple;
  /** A point on the second joint's axis, where it was drawn (both joints at 0). */
  readonly elbowAt: Vec3Tuple;
  /** The end of the second link, where it was drawn. */
  readonly tip: Vec3Tuple;
  /** Where the tip must be now. */
  readonly target: Vec3Tuple;
  /** 1: the elbow is to the left of the line from the shoulder to the target, seen with the axis pointing at the eye. -1: to the right. */
  readonly branch: SolveBranch;
  readonly toleranceMm: number;
}

/**
 * The two turns that put the end of a two-link arm on a point
 * (revolute-revolute). The elbow is where a circle about the shoulder (the
 * first link) meets a circle about the target (the second link). With the
 * arm stretched straight or folded back on itself, or short of either by no
 * more than the tolerance, there is one elbow.
 */
export function solveTwoLinks(input: TwoLinksInput): { readonly shoulderDeg: number; readonly elbowDeg: number } | SolveRefusal {
  const k = input.axis;
  const first = square(sub(input.elbowAt, input.shoulderAt), k);
  const second = square(sub(input.tip, input.elbowAt), k);
  const reach = square(sub(input.target, input.shoulderAt), k);
  const l1 = len(first);
  const l2 = len(second);
  const distance = len(reach);
  if (l1 < NO_LENGTH_MM) return { refused: "degenerate", reason: "first_link_no_length" };
  if (l2 < NO_LENGTH_MM) return { refused: "degenerate", reason: "second_link_no_length" };
  const most = l1 + l2;
  const least = Math.abs(l1 - l2);
  if (distance > most + input.toleranceMm) return { refused: "unreachable", reason: "too_far", shortMm: distance - most, reachMm: most, distanceMm: distance };
  if (distance < least - input.toleranceMm) return { refused: "unreachable", reason: "too_near", shortMm: least - distance, reachMm: least, distanceMm: distance };
  // The target on the shoulder's axis: every turn of the shoulder reaches it as well as any other, and the line the elbow's
  // side is measured from has no direction. Only a length too small to point (not the closure's tolerance) is that: a target
  // a tolerance's width off the axis still has a direction, and an arm folded back onto it has one elbow.
  if (distance <= NO_LENGTH_MM) return { refused: "degenerate", reason: "target_on_axis" };
  const d = Math.min(most, Math.max(least, distance));
  // The angle at the shoulder between the line to the target and the first link, by the half-angle form: exact where the arm is straight or folded.
  const inside = 2 * Math.atan2(Math.sqrt(Math.max(0, (l2 - l1 + d) * (l2 + l1 - d))), Math.sqrt(Math.max(0, (l1 + d - l2) * (l1 + d + l2))));
  const toTarget = scale(reach, 1 / distance);
  const firstNow = scale(turned(toTarget, k, input.branch * inside), l1);
  const secondNow = sub(scale(toTarget, d), firstNow);
  const shoulderDeg = turnBetween(first, firstNow, k);
  // The second link as the shoulder alone leaves it, then the elbow's own turn.
  const elbowDeg = turnBetween(turned(second, k, (shoulderDeg * Math.PI) / 180), secondNow, k);
  return finite(shoulderDeg) && finite(elbowDeg) ? { shoulderDeg, elbowDeg } : { refused: "degenerate", reason: "not_finite" };
}
