// SPDX-License-Identifier: Apache-2.0
import { add, dot, length, perp, scale, sub, vec } from "@permitzip/bim-kernel/geometry";
import type { Vec2 } from "@permitzip/bim-kernel/types";
import { convexHull2 } from "@permitzip/bim-lint";
import { evaluateGraph, type JointGraph } from "./geometry/joint-graph-witness";
import { add as sum, exactly, middle, mul, neg, reciprocal, root, square, sub as diff, type Interval } from "./interval";
import type { VehicleMove, VehiclePiece } from "./move-vehicle";

export interface PlanPoint { x: Interval; y: Interval }
const asPoint = ({ x, y }: Vec2): PlanPoint => ({ x: exactly(x), y: exactly(y) });
const centre = ({ x, y }: PlanPoint) => vec(middle(x), middle(y));
const across = ({ x, y }: PlanPoint): PlanPoint => ({ x: neg(y), y: x });
const product = (a: PlanPoint, b: PlanPoint) => sum(mul(a.x, b.x), mul(a.y, b.y));

/** Use the joint-path checker's interval relative pose once for the two
 * constant headings. The unchanged checker comes from MutinyBIM PR 1906,
 * 90c02f6c89848520d6cd060ab15779df61b047b2. Its units are metres and degrees. */
export function relativeDrive(a: VehicleMove["start"], b: VehicleMove["start"]) {
  // Cancel the site origin before converting to metres. A planar joint
  // about z takes x and y translations, then the heading.
  const mm = exactly(1000), metres = reciprocal(mm);
  const dx = mul(diff(exactly(b.x), exactly(a.x)), metres);
  const dy = mul(diff(exactly(b.y), exactly(a.y)), metres);
  const graph: JointGraph = {
    drivers: [{ id: "x", range: dx }, { id: "y", range: dy }],
    joints: [
      { id: "A", parent: -1, at: [0, 0, 0], kind: "R", axis: 2, q: [a.headingDeg % 360] },
      { id: "B", parent: -1, at: [0, 0, 0], kind: "E", axis: 2, q: [{ d: 0 }, { d: 1 }, b.headingDeg % 360] },
    ],
    seed: [], constraints: [], rows: [], bodies: [], pairs: [], excludeAdjacent: false, maxDepth: 0, maxLeaves: 1,
  };
  const pose = evaluateGraph(graph, [dx, dy], []).relative(0, 1);
  const x = mul(pose.t[0].v, mm), y = mul(pose.t[1].v, mm);
  const forward = { x: pose.r[0][0].v, y: pose.r[1][0].v };
  // In A's frame its own travel is along +x. B travels along the first
  // column of the relative rotation. Both distances are signed mm.
  const at = (da: Interval, db: Interval): PlanPoint => ({
    x: diff(sum(x, mul(forward.x, db)), da),
    y: sum(y, mul(forward.y, db)),
  });
  return { forward, at };
}

function corners(piece: VehiclePiece, u: PlanPoint): PlanPoint[] {
  const v = across(u);
  return piece.x.flatMap(x => piece.y.map(y => ({
    x: sum(mul(exactly(x), u.x), mul(exactly(y), v.x)),
    y: sum(mul(exactly(x), u.y), mul(exactly(y), v.y)),
  })));
}

function support(points: PlanPoint[], n: PlanPoint): Interval {
  let lo = -Infinity, hi = -Infinity;
  for (const p of points) {
    const d = product(p, n);
    lo = Math.max(lo, d[0]);
    hi = Math.max(hi, d[1]);
  }
  return [lo, hi];
}

// Touch counts. An unresolved last fraction of a micrometre on a face can
// count as touching only when the outward test still permits contact.
const FACE_ROUNDING_MM = 1e-7;

/** The gap that still counts as touching. One place given in two units, such as 3 in and 76.2 mm, can differ in its
 * last digits, and that is a touch. The allowance grows once a coordinate is so large that its last digit is coarser
 * than a ten-millionth of a millimetre. It can turn a clear into a contact, never a contact into a clear. */
export function touchWithin(...coordinates: number[]) {
  return Math.max(FACE_ROUNDING_MM, 4 * Number.EPSILON * Math.max(...coordinates.map(Math.abs)));
}

/** The relative origin B − A meets the fixed polygon A − B. Its face normals
 * are exactly the side directions of these two rectangles, with both signs.
 * Keep all 16 differences for proof, even if the floating point hull drops one.
 * A gap up to `touch` is a possible contact. */
export function differenceBody(a: VehiclePiece, b: VehiclePiece, v: PlanPoint, touch: number) {
  const u = asPoint(vec(1, 0));
  const other = corners(b, v);
  const points = corners(a, u).flatMap(p => other.map(q => ({ x: diff(p.x, q.x), y: diff(p.y, q.y) })));
  const hull = convexHull2(points.map(centre));
  const faces = [u, across(u), v, across(v)].flatMap(n => [n, { x: neg(n.x), y: neg(n.y) }])
    .map(n => ({ n, extent: support(points, n) }));
  const apart = Math.max(0, a.z[0] - b.z[1], b.z[0] - a.z[1]);
  return { points, hull, faces, touch, z: apart <= touchWithin(...a.z, ...b.z) ? 0 : apart };
}

type Body = ReturnType<typeof differenceBody>;
interface Window { lo: number; hi: number }

/** Clip [0,1] by (1−t)a + tb ≥ 0. Round inward for a known hit,
 * outward for all possible hits. This also handles equal velocities. */
function clip(w: Window, a: number, b: number, inward: boolean) {
  if (a >= 0 && b >= 0) return;
  if (a < 0 && b < 0) { w.lo = Infinity; return; }
  const t = mul(exactly(a), reciprocal(diff(exactly(a), exactly(b))));
  if (a < 0) w.lo = Math.max(w.lo, t[inward ? 1 : 0]);
  else w.hi = Math.min(w.hi, t[inward ? 0 : 1]);
}

function contact(body: Body, from: PlanPoint, to: PlanPoint) {
  const outer = { lo: 0, hi: 1 }, inner = { lo: 0, hi: 1 };
  let rounding = 0;
  for (const { n, extent } of body.faces) {
    const a = diff(extent, product(n, from)), b = diff(extent, product(n, to));
    // The allowance only widens what is possible, so the bracket still holds the exact contact.
    const c = a[1] + body.touch, d = b[1] + body.touch;
    clip(outer, c, d, false);
    if (outer.lo > outer.hi) return null;
    rounding = Math.max(rounding, a[1] - a[0], b[1] - b[0]);
    // Sliding along a face can leave this constraint at zero for the whole leg.
    if (a[0] <= 0 && b[0] <= 0 && c >= 0 && d >= 0 && rounding <= FACE_ROUNDING_MM) continue;
    clip(inner, a[0], b[0], true);
  }
  // At an isolated graze, the whole possible interval brackets the touch.
  const by = inner.lo <= inner.hi ? inner.lo : rounding <= FACE_ROUNDING_MM ? outer.hi : Infinity;
  return { earliest: outer.lo, by, fraction: (outer.lo + outer.hi) / 2 };
}

function projection(p: Vec2, a: Vec2, by: Vec2) {
  const d = dot(by, by);
  return d === 0 ? 0 : Math.min(1, Math.max(0, dot(sub(p, a), by) / d));
}

/** For disjoint segments at least one closest point is an endpoint.
 * Project both ways for every edge. Use the exact perpendicular direction
 * of an interior projection to avoid cancellation across long sweeps. */
function nearest(hull: Vec2[], start: Vec2, end: Vec2) {
  const motion = sub(end, start);
  let gap = Infinity, fraction = 0, normal = vec(0, 0);
  function visit(vector: Vec2, time: number, f: number, by: Vec2) {
    const distance = length(vector);
    if (distance > gap || (distance === gap && time >= fraction)) return;
    gap = distance;
    fraction = time;
    normal = f > 0 && f < 1 ? perp(by) : vector;
    if (dot(normal, vector) < 0) normal = scale(normal, -1);
  }
  let p = hull.at(-1);
  for (const q of hull) {
    if (!p) break;
    const edge = sub(q, p);
    const t = projection(p, start, motion);
    visit(sub(add(start, scale(motion, t)), p), t, t, motion);
    const f = projection(start, p, edge), g = projection(end, p, edge);
    visit(sub(start, add(p, scale(edge, f))), 0, f, edge);
    visit(sub(end, add(p, scale(edge, g))), 1, g, edge);
    p = q;
  }
  return { gap, fraction, normal };
}

/** The hull supplies a candidate plane only. Verify it over the entire
 * affine path against every corner, as in the relative joint-path proof.
 * Divide by its length, then combine with the independent vertical gap. */
function lowerBound(body: Body, from: PlanPoint, to: PlanPoint, normal: Vec2) {
  const n = asPoint(normal);
  const size = root(sum(square(n.x), square(n.y)));
  let plan = 0;
  if (size[0] > 0) {
    const least = Math.min(product(n, from)[0], product(n, to)[0]);
    plan = Math.max(0, mul(diff(exactly(least), support(body.points, n)), reciprocal(size))[0]);
  }
  const height = Math.max(0, diff(exactly(body.z), exactly(0))[0]);
  return root(sum(square(exactly(plan)), square(exactly(height))))[0];
}

export function relativeMeeting(body: Body, from: PlanPoint, to: PlanPoint) {
  const hit = contact(body, from, to);
  if (hit && !body.z) return { kind: "contact" as const, ...hit };
  const closest = hit ? { gap: 0, fraction: hit.fraction, normal: vec(0, 0) }
    : nearest(body.hull, centre(from), centre(to));
  return {
    kind: "apart" as const, fraction: closest.fraction, gap: Math.hypot(closest.gap, body.z),
    lower: lowerBound(body, from, to, closest.normal),
  };
}
