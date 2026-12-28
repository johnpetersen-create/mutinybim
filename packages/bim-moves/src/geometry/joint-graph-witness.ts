// SPDX-License-Identifier: Apache-2.0
/** Standalone, zero-import checker for mutiny.spatial/3. Metres and degrees.
 * Frames in topological order. -1 is ground. All references are zero-based.
 * An implicit coordinate is local to a declared assembly. Its seed box selects
 * the root at the first corner, not a global uniqueness claim. */
export type Band = readonly [number, number];
export type Triple = readonly [number, number, number];
export type Axis3 = 0 | 1 | 2;
export type Scalar = number | { d: number } | { x: number } | { lash: number }
  | { op: "+" | "-" | "*" | "/"; a: Scalar; b: Scalar }
  | { op: "sin" | "cos" | "sqrt" | "rad" | "square"; a: Scalar }
  | { op: "point"; frame: number; point: Triple; axis: Axis3 }
  | { op: "axis"; frame: number; local: Axis3; axis: Axis3 }
  | { op: "cam"; driver: number; knots: readonly (readonly [number, number, number])[]; law?: "hermite" | "cycloidal" | "harmonic"; at?: number }
  | { op: "sheaves"; span: Scalar; radius: number; secondRadius?: number; tension: Band };
export interface Joint3 {
  id: string; parent: number; at: Triple; kind: "R" | "P" | "C" | "U" | "S" | "H" | "E" | "plumb" | "fixed";
  axis: Axis3; q: readonly Scalar[]; lead?: number;
}
export type Constraint3 =
  | { kind: "zero"; value: Scalar }
  | { kind: "distance"; a: number; b: number; from: Triple; to: Triple; length: Scalar }
  | { kind: "SE3" | "SO3" | "planar-pack"; a: number; b: number; normal?: Axis3; otherNormal?: Axis3 }
  | { kind: "gear" | "bevel" | "roll" | "screw"; input: Scalar; output: Scalar; factor: number; lash?: number };
export interface Reading3 { id: string; value: Scalar; relation: ">=" | "<=" | ">"; limit: number }
export type Shape3 = { kind: "box"; center: Triple; half: Triple }
  | { kind: "capsule"; a: Triple; b: Triple; radius: number }
  | { kind: "cylinder"; center: readonly [number, number]; radius: number; height?: Band }
  | { kind: "hull"; vertices: readonly Triple[]; throughZ?: boolean };
export interface Body3 { id: string; frame: number; shape: Shape3; envelopeOnly?: boolean }
export interface JointGraph {
  drivers: readonly { id: string; range: Band }[];
  joints: readonly Joint3[];
  seed: readonly Band[]; constraints: readonly Constraint3[]; lash?: readonly Band[];
  rows: readonly Reading3[]; bodies: readonly Body3[];
  pairs: readonly (readonly [number, number])[]; excludeAdjacent: boolean;
  hooks?: { inflate: readonly { body: number; radius: Scalar }[]; require: readonly Reading3[] };
  guards?: readonly Reading3[];
  maxDepth: number; maxLeaves: number;
}
/** Each segment is an array of consecutive Bernstein control vectors. */
export type Segment3 = readonly (readonly number[])[];
export type Motion3 = { kind: "box" }
  | { kind: "path"; segments: readonly Segment3[]; tube: readonly number[] }
  | { kind: "reach"; from: readonly number[]; to: readonly number[]; tube: readonly number[]; attempts: number };
export interface GraphRequest { graph: JointGraph; motion: Motion3 }
export type GraphVerdict = "clear" | "blocked" | "not_proven";
export interface GraphSummary {
  verdict: GraphVerdict; stop: string | null; leaves: number; prefix: number;
  verified: readonly Band[] | null; failure: string | null;
}
export interface Inclusion3 { box: readonly Band[]; inverse: readonly (readonly number[])[] }
export interface Leaf3 {
  inclusion: Inclusion3 | null;
  planes: readonly (Triple | null)[];
  contact?: { pair: number; point: Triple; pin?: readonly number[] };
  /** Solver diagnostics for a leaf with no inclusion, at most 200 characters.
   * Unverified text, never evidence. Rejected on any other leaf. */
  reason?: string;
}
export type GraphTree = Leaf3 | { split: number; cut: number; left: GraphTree; right: GraphTree };
export interface GraphWitness {
  schema: "mutiny.spatial/3"; kind: "joint-graph"; request: GraphRequest;
  route: readonly Segment3[]; proof: readonly GraphTree[]; summary: GraphSummary;
}

// Round away from the nearest binary64 result, including subnormals.
type I = Band;
type Box = readonly I[];
const { min, max, abs, floor, ceil, round } = Math;
const finite = Number.isFinite;
const xyz = [0, 1, 2] as const;
const check = (ok: unknown, why = "invalid graph") => { if (!ok) throw Error(why); };
// Array and optional fields that survived shape checks still need checked access
// at the point of use. In particular, 0 and false are present values.
function present<T>(value: T | null | undefined, why = "missing graph value"): T {
  if (value === undefined || value === null) throw Error(why);
  return value;
}
function lookup<T>(values: readonly T[], at: number): T {
  const value = values[at];
  if (value === undefined) throw Error("missing graph index");
  return value;
}
// Keep the caller's element type when checking a wire array at runtime.
function hasEntries<T>(values: readonly T[] | undefined): values is readonly T[] {
  return Array.isArray(values) && values.length > 0;
}
const index = (n: number, length: number) => Number.isInteger(n) && n >= 0 && n < length;
function tuple(x: readonly number[], n: number): boolean {
  if (!Array.isArray(x) || x.length !== n) return false;
  // `every` skips holes. Direct reader helpers do not pass through plain().
  for (let i = 0; i < n; i++) if (!Object.hasOwn(x, i) || !finite(x[i])) return false;
  return true;
}
const band = (x: I) => tuple(x, 2) && x[0] <= x[1];
const inside = (v: I, x: I) => x[0] <= v[0] && v[1] <= x[1];
const p = (v: number): I => [v, v];
const Z = p(0), O = p(1);
const up = (v: number) => v + (abs(v) * Number.EPSILON + Number.MIN_VALUE);
const out = (l: number, h: number): I => [-up(-l), up(h)];
const zero = (a: I) => a[0] === 0 && a[1] === 0;
const add = (a: I, b: I): I => zero(a) ? b : zero(b) ? a : out(a[0] + b[0], a[1] + b[1]);
const neg = (a: I): I => [-a[1], -a[0]];
const sub = (a: I, b: I) => add(a, neg(b));
function mul(a: I, b: I): I {
  if (zero(a) || zero(b)) return Z;
  const i = a[0] * b[0], j = a[1] * b[0], k = a[0] * b[1], l = a[1] * b[1];
  return out(min(i, j, k, l), max(i, j, k, l));
}
function sq(a: I): I {
  const t = mul(a, a);
  return [max(0, t[0]), t[1]];
}
function inv(a: I): I {
  check(a[0] > 0 || a[1] < 0, "zero divisor");
  return out(1 / a[1], 1 / a[0]);
}
// Bisection with certified products. No reliance on a host math library.
function root(a: I): I {
  check(band(a) && a[0] >= 0, "square-root domain");
  function bound(x: number, upper: boolean) {
    if (x === 0) return 0;
    let lo = 0, hi = 1;
    while (hi < 1e154 && sq(p(hi))[0] < x) hi *= 2;
    check(sq(p(hi))[0] >= x, "root overflow");
    for (let i = 0; i < 72; i++) {
      const m = (lo + hi) / 2, v = sq(p(m));
      if (upper ? v[0] >= x : v[1] > x) hi = m; else lo = m;
    }
    return upper ? hi : lo;
  }
  return [bound(a[0], false), bound(a[1], true)];
}
const pi: I = [3.141592653589793, 3.1415926535897936], rad = mul(pi, inv(p(180)));
// Nearest quadrant, |r| < .8. Taylor remainder for degree 20 < 1e-20.
function trig(a: I): [I, I] {
  check(band(a) && a[0] >= -1e8 && a[1] <= 1e8, "angle domain");
  if (a[1] - a[0] >= 360) return [[-1, 1], [-1, 1]];
  function endpoint(t: number): [I, I] {
    const k = round(t / 90), r = mul(sub(p(t), p(90 * k)), rad), u = sq(r);
    let s = O, c = O;
    for (let i = 20; i >= 2; i -= 2) {
      s = sub(O, mul(mul(s, u), inv(p(i * (i + 1)))));
      c = sub(O, mul(mul(c, u), inv(p(i * (i - 1)))));
    }
    const err: I = zero(r) ? Z : [-1e-20, 1e-20];
    s = add(mul(r, s), err); c = add(c, err);
    switch ((k % 4 + 4) % 4) {
      case 0: return [s, c];
      case 1: return [c, neg(s)];
      case 2: return [neg(s), neg(c)];
      default: return [neg(c), s];
    }
  }
  const l = endpoint(a[0]), h = endpoint(a[1]);
  function range(i: 0 | 1): I {
    let lo = min(l[i][0], h[i][0]), hi = max(l[i][1], h[i][1]);
    for (let k = floor(a[0] / 90) - 1; k <= ceil(a[1] / 90) + 1; k++) {
      if (k * 90 < a[0] || k * 90 > a[1]) continue;
      const phase = ((k + i) % 4 + 4) % 4;
      if (phase === 1) hi = 1;
      if (phase === 3) lo = -1;
    }
    return [max(-1, lo), min(1, hi)];
  }
  return [range(0), range(1)];
}

interface D { v: I; j: I[] }
const C = (v: I): D => ({ v, j: [] });
const N = (a: number) => C(p(a));
const sum = (a: D, b: D): D => ({ v: add(a.v, b.v), j: a.j.length ? b.j.length ? a.j.map((v, i) => add(v, lookup(b.j, i))) : a.j : b.j });
const minus = (a: D, b: D) => sum(a, { v: neg(b.v), j: b.j.map(neg) });
function times(a: D, b: D): D {
  return { v: mul(a.v, b.v), j: a.j.length ? a.j.map((v, i) => add(mul(v, b.v), mul(a.v, b.j[i] ?? Z))) : b.j.map(v => mul(a.v, v)) };
}
const unary = (a: D, v: I, factor: I): D => ({ v, j: a.j.map(q => mul(q, factor)) });
const square = (a: D) => unary(a, sq(a.v), mul(p(2), a.v));
function turn(a: D) {
  const [s, c] = trig(a.v);
  return [unary(a, s, mul(c, rad)), unary(a, c, mul(neg(s), rad))] as const;
}
type Vec3<T> = [T, T, T];
type Mat3<T> = Vec3<Vec3<T>>;
const eachAxis = <T>(fn: (axis: Axis3) => T): Vec3<T> => [fn(0), fn(1), fn(2)];
const map3 = <T, U>(v: readonly [T, T, T], fn: (value: T, axis: Axis3) => U): Vec3<U> =>
  eachAxis(i => fn(v[i], i));
function nextAxis(axis: Axis3): Axis3 {
  switch (axis) {
    case 0: return 1;
    case 1: return 2;
    case 2: return 0;
    default: throw Error("invalid axis");
  }
}
const axisAt = (axis: Axis3, offset: number): Axis3 => {
  const next = (axis + offset) % 3;
  if (next === 0 || next === 1 || next === 2) return next;
  throw Error("invalid axis");
};
const dot = (a: Vec3<D>, b: Vec3<D>) => map3(a, (v, i) => times(v, b[i])).reduce(sum);
const transpose = <T>(a: Mat3<T>) => eachAxis(i => map3(a, row => row[i]));
interface Pose { r: Mat3<D>; t: Vec3<D> }
const id = eachAxis(i => eachAxis(k => N(i === k ? 1 : 0)));
const ground: Pose = { r: id, t: eachAxis(() => N(0)) };
const apply = (f: Pose, v: Vec3<D>) => map3(f.r, (row, i) => sum(f.t[i], dot(row, v)));
const rotate = (a: Mat3<D>, b: Mat3<D>) => {
  const cols = transpose(b);
  return map3(a, row => map3(cols, col => {
    const v = dot(row, col);
    // Products of proper rotations have unit columns. Intersect the
    // range only, never the derivative, with that algebraic invariant.
    v.v = [max(-1, v.v[0]), min(1, v.v[1])];
    return v;
  }));
};
const compose = (a: Pose, b: Pose): Pose => ({ r: rotate(a.r, b.r), t: apply(a, b.t) });
function inverse(a: Pose): Pose {
  const r = transpose(a.r);
  return { r, t: map3(r, row => minus(N(0), dot(row, a.t))) };
}
function local(j: Joint3, q: D[]): Pose {
  const f: Pose = { r: id, t: map3(j.at, N) };
  function slide(axis: Axis3, s: D) { f.t[axis] = sum(f.t[axis], s); }
  function spin(axis: Axis3, angle: D) {
    const [s, c] = turn(angle), i = nextAxis(axis), k = nextAxis(i);
    f.r = map3(f.r, row => {
      const next: Vec3<D> = [row[0], row[1], row[2]];
      next[i] = sum(times(row[i], c), times(row[k], s));
      next[k] = minus(times(row[k], c), times(row[i], s));
      return next;
    });
  }
  const a = j.axis;
  switch (j.kind) {
    case "R": spin(a, lookup(q, 0)); break;
    case "P": slide(a, lookup(q, 0)); break;
    case "H": spin(a, lookup(q, 0)); slide(a, times(lookup(q, 0), C(mul(p(present(j.lead)), inv(p(360)))))); break;
    case "C": spin(a, lookup(q, 0)); slide(a, lookup(q, 1)); break;
    case "U": case "S": q.forEach((v, i) => spin(axisAt(a, i), v)); break;
    case "E": slide(nextAxis(a), lookup(q, 0)); slide(nextAxis(nextAxis(a)), lookup(q, 1)); spin(a, lookup(q, 2)); break;
    case "fixed": case "plumb": break;
  }
  return f;
}
function chain(g: JointGraph, a: number) {
  const result: number[] = [];
  for (let i = a; i !== -1; i = lookup(g.joints, i).parent) result.unshift(i);
  return result;
}
function tails(g: JointGraph, a: number, b: number) {
  const l = chain(g, a), r = chain(g, b);
  let i = 0;
  while (i < l.length && l[i] === r[i]) i++;
  return [l.slice(i), r.slice(i)] as const;
}
function reduction(g: JointGraph, e: Extract<Constraint3, { a: number; normal?: number }> & { normal?: Axis3; otherNormal?: Axis3 }) {
  const [l, r] = tails(g, e.a, e.b);
  function pack(part: number[], axis: Axis3) {
    return part.every(i => {
      const j = lookup(g.joints, i);
      return j.at[axis] === 0 && (j.kind === "fixed" || (j.kind === "R" && j.axis === axis) || (j.kind === "P" && j.axis !== axis));
    });
  }
  if (e.kind === "SO3") {
    // All origins stay at the common centre, identically, for every angle.
    check([...l, ...r].every(i => {
      const j = lookup(g.joints, i);
      return ["R", "S", "U", "fixed"].includes(j.kind) && j.at.every(x => x === 0);
    }), "axes not concurrent");
  }
  if (e.kind === "planar-pack") {
    const n = e.normal, m = e.otherNormal ?? n;
    check(n !== undefined && m !== undefined && index(n, 3) && index(m, 3) &&
      pack(l, n) && pack(r, m), "pack invariant");
  }
}

const unique = (xs: readonly { id: string }[]) => xs.every(v => typeof v.id === "string" && v.id.length > 0) && new Set(xs.map(v => v.id)).size === xs.length;
const dims = { R: 1, P: 1, C: 2, U: 2, S: 3, H: 1, E: 3, fixed: 0, plumb: 1 };
export function graphGrammar(g: JointGraph) {
  const { drivers, joints, seed, rows, bodies, pairs, constraints, hooks, lash = [] } = g;
  check([drivers, joints, seed, rows, bodies, pairs, constraints, lash, g.guards ?? []].every(Array.isArray));
  if (hooks !== undefined) check(Array.isArray(hooks.inflate) && Array.isArray(hooks.require), "incomplete hooks");
  const readings = [...rows, ...hooks?.require ?? [], ...g.guards ?? []];
  check(drivers.length > 0 && drivers.length <= 12 && joints.length <= 128 && seed.length <= 32 &&
    bodies.length <= 128 && pairs.length <= 2048 && constraints.length <= 64 && readings.length <= 256);
  check(unique(drivers) && unique(joints) && unique(readings) && unique(bodies));
  check(drivers.every(d => band(d.range)) && lash.every(band) && seed.every(x => band(x) && x[0] < x[1]));
  check(index(g.maxDepth, 31) && typeof g.maxLeaves === "number" && index(g.maxLeaves - 1, 4096) && typeof g.excludeAdjacent === "boolean");
  const frame = (f: number, n = joints.length) => f === -1 || index(f, n);
  const vec = (v: Triple) => tuple(v, 3);
  let budget = 30000;
  const knots = new Map<number, Set<number>>();
  function scalar(s: Scalar, n = joints.length, depth = 0): void {
    check(--budget >= 0 && depth <= 64, "expression budget");
    if (typeof s === "number") { check(finite(s)); return; }
    check(["op", "x", "d", "lash"].filter(k => k in s).length === 1);
    if ("d" in s) return check(index(s.d, drivers.length));
    if ("x" in s) return check(index(s.x, seed.length));
    if ("lash" in s) return check(index(s.lash, lash.length));
    const arg = (v: Scalar) => scalar(v, n, depth + 1);
    switch (s.op) {
      case "point": return check(frame(s.frame, n) && index(s.axis, 3) && vec(s.point));
      case "axis": return check(frame(s.frame, n) && index(s.axis, 3) && index(s.local, 3));
      case "+": case "-": case "*": case "/": arg(s.a); arg(s.b); return;
      case "sin": case "cos": case "rad": case "sqrt": case "square": return arg(s.a);
      case "cam": {
        check(index(s.driver, drivers.length) && s.knots.length >= 2 && s.knots.length <= 128);
        check(s.law === undefined || ["hermite", "cycloidal", "harmonic"].includes(s.law), "cam law");
        check(s.at === undefined || (finite(s.at) && inside(p(s.at), lookup(drivers, s.driver).range)), "cam reading outside driver domain");
        const set = knots.get(s.driver) ?? new Set<number>();
        s.knots.forEach((k, i) => {
          check(vec(k) && (!i || k[0] > lookup(s.knots, i - 1)[0]), "analytic cam knots");
          if (s.at === undefined) set.add(k[0]);
        });
        if (s.law === "cycloidal" || s.law === "harmonic") check(s.knots.every(k => k[2] === 0), "analytic cam slopes");
        knots.set(s.driver, set); return;
      }
      case "sheaves": check(band(s.tension) && finite(s.radius) && s.radius > 0 &&
        (s.secondRadius === undefined || (finite(s.secondRadius) && s.secondRadius > 0))); return arg(s.span);
      default: throw Error("unsupported expression");
    }
  }
  joints.forEach((j, i) => {
    // Object.hasOwn coerces ["P"] to "P", but the frame switch would
    // silently evaluate that malformed slide as a fixed joint.
    check(typeof j.kind === "string" && Object.hasOwn(dims, j.kind), "invalid joint kind");
    check(frame(j.parent, i) && vec(j.at) && index(j.axis, 3) &&
      j.q.length === dims[j.kind] && (j.kind !== "H" || finite(j.lead)));
    j.q.forEach(v => scalar(v, i));
  });
  for (const e of constraints) {
    check(("input" in e) === ["gear", "bevel", "roll", "screw"].includes(e.kind), "ambiguous constraint");
    switch (e.kind) {
      case "zero": scalar(e.value); break;
      case "distance": check(frame(e.a) && frame(e.b) && vec(e.from) && vec(e.to)); scalar(e.length); break;
      case "SE3": case "SO3": case "planar-pack": check(frame(e.a) && frame(e.b)); reduction(g, e); break;
      case "gear": case "bevel": case "roll": case "screw":
        check(finite(e.factor) && e.factor !== 0 && (e.lash === undefined || index(e.lash, lash.length)));
        scalar(e.input); scalar(e.output); break;
      default: throw Error("unsupported constraint");
    }
  }
  for (const row of readings) {
    check(finite(row.limit) && [">", ">=", "<="].includes(row.relation)); scalar(row.value);
  }
  for (const b of bodies) {
    const s = b.shape; check(frame(b.frame) && (b.envelopeOnly === undefined || typeof b.envelopeOnly === "boolean"));
    if (s.kind === "box") check(vec(s.center) && vec(s.half) && s.half.every(v => v > 0));
    else if (s.kind === "capsule") check(vec(s.a) && vec(s.b) && finite(s.radius) && s.radius > 0);
    else if (s.kind === "cylinder") check(tuple(s.center, 2) && finite(s.radius) && s.radius > 0 && (s.height === undefined || band(s.height)));
    else check(s.kind === "hull" && s.vertices.length >= 4 && s.vertices.length <= 128 && s.vertices.every(vec) &&
      (s.throughZ === undefined || typeof s.throughZ === "boolean"));
  }
  for (const x of pairs) check(tuple(x, 2) && x[0] !== x[1] && x.every(i => index(i, bodies.length)));
  // A clearance question needs at least one pair, and every declared pair is checked.
  check(!bodies.length || pairs.length > 0, "no pairs declared");
  pairs.forEach(([a, b], i) => check(!excluded(g, i), "pair " + i + " excluded as adjacent: " + lookup(bodies, a).id + " / " + lookup(bodies, b).id));
  for (const h of hooks?.inflate ?? []) { check(index(h.body, bodies.length)); scalar(h.radius); }
  return knots;
}

function cam(s: Extract<Scalar, { op: "cam" }>, domain: I) {
  // A route or its tube can cross a knot even at maximum depth. Bound
  // each intersected span separately, including peaks between the ends.
  check(band(domain) && domain[0] >= lookup(s.knots, 0)[0] &&
    domain[1] <= lookup(s.knots, s.knots.length - 1)[0], "cam knot or domain");
  const ranges: I[] = [];
  for (let i = 1; i < s.knots.length; i++) {
    const [l, y, m] = lookup(s.knots, i - 1), [r, z, n] = lookup(s.knots, i);
    if (domain[0] >= r && i < s.knots.length - 1) continue;
    const d: I = [max(domain[0], l), min(domain[1], r)];
    // Hermite segment in Bezier form. Enclose the restricted control polygon.
    const w = sub(p(r), p(l)), third = mul(w, inv(p(3)));
    const cp = [p(y), add(p(y), mul(third, p(m))), sub(p(z), mul(third, p(n))), p(z)];
    const t = (v: number) => v === l ? Z : v === r ? O : mul(sub(p(v), p(l)), inv(w));
    if (s.law === "harmonic" || s.law === "cycloidal") {
      // Both normalized rise functions are monotone on [0,1]. Their
      // derivatives are π sin(πt)/2 and 1 − cos(2πt), respectively.
      const value = (v: number): I => {
        if (v === l || v === r) return p(v === l ? y : z);
        const u = t(v);
        const rise = s.law === "harmonic" ? mul(p(0.5), sub(O, trig(mul(p(180), u))[1])) :
          sub(u, mul(trig(mul(p(360), u))[0], inv(mul(p(2), pi))));
        return add(p(y), mul(sub(p(z), p(y)), rise));
      };
      ranges.push(hullOf([value(d[0]), value(d[1])]));
    } else ranges.push(bernstein(cp, t(d[0]), t(d[1])));
    if (domain[1] <= r) break;
  }
  return C(hullOf(ranges));
}
export function evaluateGraph(g: JointGraph, d: Box, x: Box, differentiate = false) {
  const variables = x.map((v, i) => ({ v, j: differentiate ? x.map((_, k) => i === k ? O : Z) : [] }));
  const frames: Pose[] = [], steps: Pose[] = [];
  const pose = (i: number) => i === -1 ? ground : lookup(frames, i);
  const point = (i: number, v: Triple) => apply(pose(i), map3(v, N));
  function expr(s: Scalar): D {
    if (typeof s === "number") return N(s);
    if ("d" in s) return C(lookup(d, s.d));
    if ("x" in s) return lookup(variables, s.x);
    if ("lash" in s) return C(lookup(present(g.lash), s.lash));
    switch (s.op) {
      case "point": return point(s.frame, s.point)[s.axis];
      case "axis": return pose(s.frame).r[s.axis][s.local];
      case "+": return sum(expr(s.a), expr(s.b));
      case "-": return minus(expr(s.a), expr(s.b));
      case "*": return times(expr(s.a), expr(s.b));
      case "/": {
        const b = expr(s.b), v = inv(b.v);
        return times(expr(s.a), unary(b, v, neg(sq(v))));
      }
      case "sin": case "cos": return turn(expr(s.a))[s.op === "sin" ? 0 : 1];
      case "square": return square(expr(s.a));
      case "rad": return times(expr(s.a), C(rad));
      case "sqrt": {
        const a = expr(s.a), v = root(a.v);
        return unary(a, v, a.j.length ? inv(mul(p(2), v)) : Z);
      }
      case "cam": return cam(s, s.at === undefined ? lookup(d, s.driver) : p(s.at));
      case "sheaves": {
        return beltLength(expr(s.span), s.radius, s.secondRadius ?? s.radius, s.tension);
      }
    }
  }
  for (const j of g.joints) {
    const q = j.q.map(expr), f = local(j, q), world = compose(pose(j.parent), f);
    if (j.kind === "plumb") {
      world.r = id; world.t[2] = minus(world.t[2], lookup(q, 0));
    }
    steps.push(f); frames.push(world);
  }
  // Cancel the common rigid prefix BEFORE applying interval transforms.
  // A world-aligned plumb reset below the fork needs world vertical.
  function branches(a: number, b: number) {
    const [l, r] = tails(g, a, b);
    const ancestor = l.length ? lookup(g.joints, lookup(l, 0)).parent : a;
    const side = (indices: number[]) => indices.reduce((f, i) => {
      const joint = lookup(g.joints, i), next = compose(f, lookup(steps, i));
      if (joint.kind === "plumb") {
        // World vertical in the fork frame. Never subtract world positions.
        next.r = transpose(pose(ancestor).r);
        const length = expr(lookup(joint.q, 0));
        next.t = map3(next.t, (v, k) => minus(v, times(next.r[k][2], length)));
      }
      return next;
    }, ground);
    return [side(l), side(r)] as const;
  }
  function relative(a: number, b: number): Pose {
    const [l, r] = branches(a, b);
    return compose(inverse(l), r);
  }
  const residual: D[] = [];
  for (const e of g.constraints) {
    if (e.kind === "zero") residual.push(expr(e.value));
    else if (e.kind === "distance") {
      const [l, r] = branches(e.a, e.b), b = apply(r, map3(e.to, N)), length = expr(e.length);
      check(length.v[0] >= 0, "negative length");
      residual.push(minus(map3(apply(l, map3(e.from, N)), (v, i) => square(minus(v, b[i]))).reduce(sum), square(length)));
    } else if ("input" in e) {
      const k = p(e.factor);
      const factor = e.kind === "roll" ? mul(rad, k) : e.kind === "screw" ? mul(k, inv(p(360))) : k;
      residual.push(minus(minus(expr(e.output), times(expr(e.input), C(factor))), C(e.lash === undefined ? Z : lookup(present(g.lash), e.lash))));
    } else if (e.kind === "planar-pack") {
      const [l, r] = branches(e.a, e.b), n = present(e.normal), m = e.otherNormal ?? n;
      function angle(f: Pose, a: Axis3) {
        const i = nextAxis(a);
        check(f.r[i][i].v[0] > 0, "pack chart");
        residual.push(f.r[nextAxis(i)][i]);
      }
      // SO(2) rotations about distinct coordinate axes can agree only
      // at identity. Common-normal packs have equal normal translation.
      if (n === m) angle(relative(e.a, e.b), n); else { angle(l, n); angle(r, m); }
      for (const i of xyz) if (n !== m || i !== n) residual.push(minus(l.t[i], r.t[i]));
    } else {
      const f = relative(e.a, e.b);
      if (e.kind === "SE3") residual.push(...f.t);
      // Local rotation chart of the closure error, not of either absolute
      // attitude. Skew zero and trace > -1 exclude exactly the pi aliases.
      check(xyz.map(i => f.r[i][i].v).reduce(add)[0] > -1, "rotation chart");
      for (const i of xyz) residual.push(minus(f.r[i][nextAxis(i)], f.r[nextAxis(i)][i]));
    }
  }
  check(residual.length === x.length, "non-square closure");
  check(residual.every(a => band(a.v) && a.j.every(band)), "nonfinite residual");
  return { frames, residual, expr, relative };
}

// Blossom evaluation. Each restricted coefficient has n-k copies of a
// and k copies of b. Their convex hull encloses every point of the curve.
function bernstein(cp: I[], a: I, b: I): I {
  const control = cp.map((_, k) => {
    let v = cp;
    for (let i = 1; i < cp.length; i++) {
      const t = i <= k ? b : a;
      v = v.slice(1).map((h, j) => add(mul(sub(O, t), lookup(v, j)), mul(t, h)));
    }
    return lookup(v, 0);
  });
  return [min(...control.map(x => x[0])), max(...control.map(x => x[1]))];
}

export const midpoint3 = (v: I) => v[0] / 2 + v[1] / 2;
const product = (a: I[], b: I[]) => a.map((v, i) => mul(v, lookup(b, i))).reduce(add, Z);
/** Rebuild F and its Jacobian. Only the proposed X and numerical Y travel. */
export function krawczyk3(g: JointGraph, d: Box, cert: Inclusion3) {
  const { box: x, inverse: y } = cert, n = g.seed.length;
  check(x.length === n && x.every(v => band(v) && v[0] < v[1]) && y.length === n && y.every(row => tuple(row, n)), "bad inclusion");
  if (!n) return { image: [] as I[], contracts: true };
  const centre = x.map(v => p(midpoint3(v)));
  check(centre.every((v, i) => inside(v, lookup(x, i))), "centre outside chart");
  const f = evaluateGraph(g, d, centre).residual.map(v => v.v);
  const j = evaluateGraph(g, d, x, true).residual;
  const delta = x.map((v, i) => sub(v, lookup(centre, i)));
  let contracts = true;
  const image = y.map((row, i) => {
    const yi = row.map(p);
    const rem = x.map((_, k) => sub(i === k ? O : Z, product(yi, j.map(v => v.j[k] ?? Z))));
    // Mixed units (metres and degrees) need a diagonally scaled norm.
    const widths = x.map(([l, h]) => sub(p(h), p(l)));
    const norm = product(rem.map(([a, b]) => p(max(abs(a), abs(b)))), widths);
    const k = add(sub(lookup(centre, i), product(yi, f)), product(rem, delta));
    check(band(k) && band(norm), "nonfinite contraction");
    const [lo, hi] = lookup(x, i);
    if (!(norm[1] < lookup(widths, i)[0] && k[0] > lo && k[1] < hi)) contracts = false;
    return k;
  });
  return { image, contracts };
}
export function graphRoute(q: GraphRequest, route: readonly Segment3[]) {
  const { motion: m, graph: g } = q;
  check(Array.isArray(route), "missing route");
  if (m.kind === "box") { check(!route.length, "unexpected route"); return [g.drivers.map(v => v.range)]; }
  const n = g.drivers.length;
  check(m.kind === "path" || m.kind === "reach");
  check(tuple(m.tube, n) && m.tube.every(v => v >= 0) && route.length >= 1 && route.length <= min(128, g.maxLeaves), "route size");
  if (m.kind === "path") check(same(m.segments, route), "changed path");
  else {
    const firstSegment = route[0], lastSegment = route.at(-1);
    const first = hasEntries(firstSegment) ? firstSegment[0] : undefined;
    const last = hasEntries(lastSegment) ? lastSegment.at(-1) : undefined;
    check(index(m.attempts, 129) && first !== undefined && last !== undefined &&
      same(first, m.from) && same(last, m.to), "wrong endpoints");
  }
  for (const [i, s] of route.entries()) {
    check(Array.isArray(s) && s.length >= 2 && s.length <= 9 &&
      (!i || same(s[0], lookup(route, i - 1).at(-1))), "disconnected path");
    for (const ctrl of s) check(tuple(ctrl, n) && ctrl.every((v, k) => {
      const radius = lookup(m.tube, k);
      return inside(add(p(v), [-radius, radius]), lookup(g.drivers, k).range);
    }), "outside driver limits");
  }
  return route.map((): I[] => [[0, 1]]);
}
export function graphDomain(q: GraphRequest, route: readonly Segment3[], segment: number, box: Box): Box {
  const m = q.motion;
  if (m.kind === "box") return box;
  const [a, b] = lookup(box, 0);
  return m.tube.map((r, i) => {
    const values = lookup(route, segment).map(v => lookup(v, i));
    const hull: I = [min(...values), max(...values)];
    const range = bernstein(values.map(p), p(a), p(b));
    return add([max(hull[0], range[0]), min(hull[1], range[1])], [-r, r]);
  });
}
export function graphSplit(box: Box, axis: number, cut: number) {
  check(index(axis, box.length) && finite(cut), "invalid split");
  const [a, b] = lookup(box, axis);
  check(a < cut && cut < b, "missing partition");
  const l = box.slice(), r = box.slice();
  l[axis] = [a, cut]; r[axis] = [cut, b];
  return [l, r] as const;
}
const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical) : v && typeof v === "object" ?
  Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, t]) => [k, canonical(t)])) : v;
const same = (x: unknown, y: unknown) => JSON.stringify(canonical(x)) === JSON.stringify(canonical(y));
function testRow(row: Reading3, value: I) {
  check(band(value), "invalid reading");
  const [l, h] = value, t = row.limit;
  return row.relation === ">" ? l > t ? 1 : h <= t ? -1 : 0 :
    row.relation === ">=" ? l >= t ? 1 : h < t ? -1 : 0 : h <= t ? 1 : l > t ? -1 : 0;
}
type State3 = ReturnType<typeof evaluateGraph>;
type Result3 = { stop: string | null; failure: string | null };
function criteria(g: JointGraph, state: State3): Result3 {
  let stop: string | null = null;
  for (const row of g.guards ?? []) if (testRow(row, state.expr(row.value).v) !== 1) return { stop: "guard: " + row.id, failure: null };
  for (const row of [...g.rows, ...g.hooks?.require ?? []]) {
    const r = testRow(row, state.expr(row.value).v);
    if (r < 0) return { stop: "limit", failure: row.id };
    if (r === 0) stop ??= "unresolved: " + row.id;
  }
  return { stop, failure: null };
}
function assess(g: JointGraph, state: State3, leaf: Leaf3, pinBox?: Box): Result3 {
  check(leaf.contact === undefined || (node(leaf.contact) && only(leaf.contact, ["pair", "point", "pin"])), "unknown proof field");
  const result = criteria(g, state);
  check(leaf.planes.length === g.pairs.length, "missing pair");
  let contact = false;
  for (const [i, normal] of leaf.planes.entries()) {
    const pair = pairGeometry(g, state, i);
    if (!pair) { check(normal === null && leaf.contact?.pair !== i, "excluded pair"); continue; }
    if (normal !== null) check(pair.separates(normal), "invalid separating plane");
    else if (leaf.contact?.pair === i) {
      const { point, pin } = leaf.contact;
      if (pin !== undefined) {
        check(pinBox && !g.seed.length && tuple(pin, pinBox.length) && pin.every((v, k) => inside(p(v), lookup(pinBox, k))), "invalid contact pin");
        check(pairGeometry(g, evaluateGraph(g, pin.map(p), []), i)?.penetrates(point), "point outside pinned body");
      } else check(pair.penetrates(point), "point outside body");
      contact = true;
    } else result.stop ??= "clearance unresolved";
  }
  check(!leaf.contact || contact, "invalid contact index");
  if (contact && !result.stop?.startsWith("guard:")) {
    const [a, b] = lookup(g.pairs, present(leaf.contact).pair);
    return { stop: "contact", failure: lookup(g.bodies, a).id + " / " + lookup(g.bodies, b).id };
  }
  return result;
}
interface Seen { box: Box; segment: number; cert: Inclusion3 }
function shared(a: Box, b: Box): I[] | null {
  let face = false;
  const common: I[] = [];
  for (let i = 0; i < a.length; i++) {
    const [al, ah] = lookup(a, i), [bl, bh] = lookup(b, i);
    const l = max(al, bl), h = min(ah, bh);
    if (l > h) return null;
    if (l === h && al < ah && bl < bh) {
      if (face) return null;
      face = true;
    }
    common.push([l, h]);
  }
  return face ? common : null;
}
/** One replayed leaf, in proof order (time order for paths and one-driver boxes).
 * `decides` marks the leaf whose witnessed failure set the summary. */
export interface GraphCell {
  segment: number; box: readonly Band[]; drivers: readonly Band[]; connected: boolean; decides: boolean;
  outcome: "clear" | "unresolved" | "contact" | "limit" | "guard" | "uncertified";
  stop: string | null; pair: number | null; pin: readonly number[] | null;
}
const only = (o: object, keys: readonly string[]) => Object.keys(o).every(k => keys.includes(k));
const node = (v: unknown): v is object => v !== null && typeof v === "object" && !Array.isArray(v);
export function replayGraph(q: GraphRequest, route: readonly Segment3[], proof: readonly GraphTree[]): GraphSummary {
  return replay(q, route, proof);
}
function replay(q: GraphRequest, route: readonly Segment3[], proof: readonly GraphTree[], cells?: GraphCell[]): GraphSummary {
  check(node(q) && node(q.graph) && node(q.motion), "invalid request");
  const g = q.graph, knots = graphGrammar(g), roots = graphRoute(q, route);
  check(Array.isArray(proof) && roots.length === proof.length, "missing segment");
  let stop: string | null = null, failure: string | null = null, leaves = 0, prefix = 0;
  let verified: Box | null = null, connected = true;
  const seen: Seen[] = [];
  function walk(t: GraphTree, box: Box, seg: number, depth: number): void {
    check(node(t), "invalid proof node");
    if ("split" in t) {
      check(only(t, ["split", "cut", "left", "right"]), "unknown proof field");
      check(depth < g.maxDepth, "depth cap");
      const [a, b] = graphSplit(box, t.split, t.cut);
      walk(t.left, a, seg, depth + 1); walk(t.right, b, seg, depth + 1); return;
    }
    check(only(t, ["inclusion", "planes", "contact", "reason"]) && Array.isArray(t.planes) &&
      (t.inclusion === null || (node(t.inclusion) && only(t.inclusion, ["box", "inverse"]))), "unknown proof field");
    check(t.reason === undefined || (t.inclusion === null && typeof t.reason === "string" && t.reason.length <= 200), "leaf reason");
    check(++leaves <= g.maxLeaves, "leaf cap");
    const cert = t.inclusion, d = graphDomain(q, route, seg, box);
    if (!cert) {
      check(t.planes.length === 0 && t.contact === undefined, "unproved leaf");
      connected = false;
      stop ??= depth === g.maxDepth ? "depth-limit: closure or domain" : "closure or leaf budget";
      cells?.push({ segment: seg, box, drivers: d, connected, decides: false, outcome: "uncertified", stop, pair: null, pin: null });
      return;
    }
    if (q.motion.kind === "box") for (const [axis, list] of knots) {
      const [lo, hi] = lookup(d, axis);
      for (const t of list) check(!(lo < t && t < hi), "unsplit cam knot");
    }
    const k = krawczyk3(g, d, cert);
    check(k.contracts, "Krawczyk inclusion failed");
    if (g.seed.length && connected) {
      let joined = false;
      if (!seen.length) {
        const start = q.motion.kind === "box" ? d.map(v => p(v[0])) : lookup(lookup(route, 0), 0).map(p);
        const seed = { box: g.seed, inverse: cert.inverse };
        // Prove uniqueness in the selected seed, and membership of this root.
        const anchor = krawczyk3(g, start, seed);
        const first = krawczyk3(g, start, cert);
        joined = anchor.contracts && (first.image.every((v, i) => inside(v, lookup(g.seed, i))) ||
          anchor.image.every((v, i) => inside(v, lookup(cert.box, i))));
      }
      for (const old of seen) {
        const face = old.segment === seg ? shared(old.box, box)
          : old.segment + 1 === seg && lookup(old.box, 0)[1] === 1 && lookup(box, 0)[0] === 0 ? [p(0)] : null;
        if (!face) continue;
        const f = graphDomain(q, route, seg, face);
        const into = (a: Inclusion3, b: Inclusion3) => krawczyk3(g, f, a).image.every((v, i) => inside(v, lookup(b.box, i)));
        if (!(into(old.cert, cert) || into(cert, old.cert))) { connected = false; break; }
        joined = true;
      }
      if (!joined) connected = false;
      if (!connected) stop ??= seen.length ? "branch face not certified" : "assembly seed not certified";
      seen.push({ box, segment: seg, cert });
    }
    const result = assess(g, evaluateGraph(g, d, k.image), t, q.motion.kind === "box" ? d : undefined);
    let decides = false;
    if (connected && result.failure && !failure) {
      const endpoint = q.motion.kind !== "reach" || (!seg && lookup(box, 0)[0] === 0) ||
        (seg === roots.length - 1 && lookup(box, 0)[1] === 1 && !g.seed.length);
      if (endpoint) { failure = result.failure; stop = result.stop; decides = true; }
      else stop ??= "corridor not certified";
    }
    // A locally clear root outside the chosen assembly is still unverified.
    const unbound = g.seed.length > 0 && !connected && result.stop === null;
    const r = unbound ? stop : result.stop;
    cells?.push({ segment: seg, box, drivers: d, connected, decides, pair: t.contact?.pair ?? null, pin: t.contact?.pin ?? null, stop: r,
      outcome: unbound ? "uncertified" : r === null ? "clear" : r === "contact" ? "contact" : r === "limit" ? "limit" : r.startsWith("guard:") ? "guard" : "unresolved" });
    stop ??= result.stop;
    if (stop === null && connected) {
      prefix++;
      verified = q.motion.kind !== "box" ? [[0, seg + lookup(box, 0)[1]]] :
        box.length === 1 ? [[lookup(lookup(roots, 0), 0)[0], lookup(box, 0)[1]]] : (verified ?? box);
    }
  }
  for (const [i, tree] of proof.entries()) {
    check(tree !== undefined, "invalid proof node");
    walk(tree, lookup(roots, i), i, 0);
  }
  if (stop === null && q.motion.kind === "box") verified = lookup(roots, 0);
  if (stop && !failure && leaves === g.maxLeaves) stop = "leaf-budget: " + stop;
  return { verdict: failure ? "blocked" : stop ? "not_proven" : "clear", stop, failure, leaves, prefix, verified };
}
/** `unpaired`: ids of moving bodies (frame >= 0) in no declared pair. Clear
 * means clear for the declared pairs only; a host should not unlock while it
 * is non-empty. It cannot see bodies the host left out of the request. */
export type GraphRead = { status: "ok"; summary: GraphSummary; unpaired: string[] } | { status: "rejected"; reason: string };
/** A structurally valid witness replayed against its own request. Never trusted. */
export type GraphUnbound = { status: "unbound"; summary: GraphSummary; unpaired: string[]; reason: string };
/** Copy the input into fresh plain data: own enumerable fields only, finite
 * numbers, no holes, no cycles, bounded nesting and size (shared nodes are
 * copied, so a shared-reference blow-up meets the size budget). Undefined
 * fields are dropped as JSON would. Later reads cannot see getters or proxies. */
function plain(root: unknown): unknown {
  const open = new Set<object>();
  let budget = 4_000_000;
  function copy(v: unknown, depth: number): unknown {
    check(depth <= 256 && --budget >= 0, "receipt too large");
    if (v === null || typeof v !== "object") {
      check(v === null || typeof v === "string" || typeof v === "boolean" || finite(v), "invalid receipt value");
      return v;
    }
    check(!open.has(v), "cyclic receipt");
    open.add(v);
    let out: unknown;
    if (Array.isArray(v)) {
      const list: unknown[] = [];
      for (let i = 0; i < v.length; i++) {
        check(Object.hasOwn(v, i) && v[i] !== undefined, "sparse receipt");
        list.push(copy(v[i], depth + 1));
      }
      out = list;
    } else {
      const proto: unknown = Object.getPrototypeOf(v);
      check(proto === Object.prototype || proto === null, "invalid receipt value");
      out = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, copy(x, depth + 1)]));
    }
    open.delete(v);
    return out;
  }
  return copy(root, 0);
}
/** The producer and reader share the same plain-data limits and snapshot semantics. */
export function snapshotGraphRequest(request: GraphRequest): GraphRequest {
  return plain(request) as GraphRequest;
}
function bind(input: unknown, expected: unknown, cells?: GraphCell[]) {
  const w = plain(input) as GraphWitness;
  check(node(w) && w.schema === "mutiny.spatial/3" && w.kind === "joint-graph", "unknown schema");
  check(only(w, ["schema", "kind", "request", "route", "proof", "summary"]), "unknown receipt field");
  if (expected !== undefined) check(same(plain(expected), w.request), "different question");
  const summary = replay(w.request, w.route, w.proof, cells);
  check(same(summary, w.summary), "verdict or coverage mismatch");
  const g = w.request.graph, paired = new Set(g.pairs.flat());
  const unpaired = g.bodies.flatMap((b, i) => b.frame >= 0 && !paired.has(i) ? [b.id] : []);
  return { summary, unpaired, witness: w };
}
/** Trusted use needs the receiving host's own retained request. Only status
 * "ok" may unlock anything. Without `expected` a valid witness reads as
 * "unbound": it answered some question, not necessarily the host's. */
export function readGraph(input: unknown, expected: GraphRequest): GraphRead;
export function readGraph(input: unknown): GraphUnbound | { status: "rejected"; reason: string };
export function readGraph(input: unknown, expected?: GraphRequest): GraphRead | GraphUnbound;
export function readGraph(input: unknown, expected?: GraphRequest): GraphRead | GraphUnbound {
  try {
    const { summary, unpaired } = bind(input, expected);
    if (expected === undefined) return { status: "unbound", summary, unpaired, reason: "no expected request" };
    return { status: "ok", summary, unpaired };
  } catch (e) { return { status: "rejected", reason: String(e) }; }
}
/** Bound replay plus the per-leaf record the summary compresses: the deciding
 * hit and every open (non-clear) cell before it stay separate. */
export function auditGraph(input: unknown, expected: GraphRequest) {
  try {
    check(expected !== undefined, "no expected request");
    const cells: GraphCell[] = [];
    const { summary, unpaired } = bind(input, expected, cells);
    const at = cells.findIndex(c => c.decides), hit = at < 0 ? null : at;
    const open = cells.flatMap((c, i) => c.outcome !== "clear" && (hit === null || i < hit) ? [i] : []);
    return { status: "ok" as const, summary, unpaired, cells, hit, open };
  } catch (e) { return { status: "rejected" as const, reason: String(e) }; }
}

// Support of a convex body in a possibly non-unit direction. A capsule
// is a line segment dilated by a ball. A convex hull needs only vertices.
const asI = (a: D[]) => a.map(x => x.v);
const hullOf = (a: I[]): I => [min(...a.map(x => x[0])), max(...a.map(x => x[1]))];
const norm2 = (v: I[]) => v.map(sq).reduce(add, Z);
function projection(s: Shape3, direction: I[]): I {
  const along = (v: Triple) => product(direction, v.map(p));
  if (s.kind === "hull") return s.throughZ && !zero(lookup(direction, 2)) ? [-Infinity, Infinity] : hullOf(s.vertices.map(along));
  if (s.kind === "cylinder") {
    if (!s.height && !zero(lookup(direction, 2))) return [-Infinity, Infinity];
    const xy = direction.slice(0, 2), r = mul(root(norm2(xy)), p(s.radius));
    return add(add(product(xy, s.center.map(p)), mul(lookup(direction, 2), s.height ?? Z)), [-r[1], r[1]]);
  }
  const centre = s.kind === "box" ? along(s.center) : hullOf([along(s.a), along(s.b)]);
  const r = s.kind === "box" ? product(direction.map(([l, h]) => p(max(abs(l), abs(h)))), s.half.map(p))
    : mul(root(norm2(direction)), p(s.radius));
  return add(centre, [-r[1], r[1]]);
}
const diff = (a: I[], b: I[]) => a.map((v, i) => sub(v, lookup(b, i)));
function signed(a: I[], b: I[], c: I[], d: I[]) {
  const u = diff(b, a), v = diff(c, a), w = diff(d, a);
  return product(u, xyz.map(i => {
    const j = nextAxis(i), k = nextAxis(j);
    return sub(mul(lookup(v, j), lookup(w, k)), mul(lookup(v, k), lookup(w, j)));
  }));
}
function interior(shape: Shape3, point: I[]) {
  if (shape.kind === "cylinder") {
    const z = lookup(point, 2);
    return (!shape.height || (shape.height[0] < z[0] && z[1] < shape.height[1])) &&
      norm2(diff(point.slice(0, 2), shape.center.map(p)))[1] < sq(p(shape.radius))[0];
  }
  if (shape.kind === "box") return point.every((v, i) => {
    const [l, h] = sub(v, p(lookup(shape.center, i)));
    return -lookup(shape.half, i) < l && h < lookup(shape.half, i);
  });
  if (shape.kind === "capsule") {
    // Any fixed segment parameter is a sound sufficient witness.
    const u = diff(shape.b.map(p), shape.a.map(p)), v = diff(point, shape.a.map(p));
    const t = max(0, min(1, midpoint3(product(u, v)) / (midpoint3(norm2(u)) || 1)));
    return norm2(diff(v, u.map(x => mul(x, p(t)))))[1] < sq(p(shape.radius))[0];
  }
  // Strict barycentric signs in any inscribed tetrahedron suffice. Bound
  // the search even for dense hulls. Misses leave the pair unresolved.
  const vertices = shape.vertices.slice(0, 12).map(v => v.map(p));
  const limits = xyz.map(i => hullOf(vertices.map(v => lookup(v, i))));
  if (point.some((v, i) => v[0] <= lookup(limits, i)[0] || v[1] >= lookup(limits, i)[1])) return false;
  if (Array.from({ length: 8 }, (_, mask) => shape.vertices.some(v =>
    xyz.every(i => v[i] === lookup(limits, i)[(mask >> i) & 1]))).every(Boolean)) return true;
  for (let i = 0; i < vertices.length; i++) for (let j = 0; j < i; j++)
    for (let k = 0; k < j; k++) for (let m = 0; m < k; m++) {
      const a = lookup(vertices, i), b = lookup(vertices, j), c = lookup(vertices, k), d = lookup(vertices, m);
      const v = [signed(point, b, c, d), signed(a, point, c, d), signed(a, b, point, d), signed(a, b, c, point)];
      if (v.every(x => x[0] > 0) || v.every(x => x[1] < 0)) return true;
    }
  return false;
}
function excluded(g: JointGraph, i: number) {
  const [ia, ib] = lookup(g.pairs, i), a = lookup(g.bodies, ia), b = lookup(g.bodies, ib);
  return g.excludeAdjacent && a.frame >= 0 && b.frame >= 0 &&
    (lookup(g.joints, a.frame).parent === b.frame || lookup(g.joints, b.frame).parent === a.frame);
}
export function pairGeometry(g: JointGraph, state: State3, i: number) {
  const [ia, ib] = lookup(g.pairs, i), a = lookup(g.bodies, ia), b = lookup(g.bodies, ib);
  if (excluded(g, i)) return null;
  const f = state.relative(a.frame, b.frame);
  let radius = Z;
  for (const h of g.hooks?.inflate ?? []) if (h.body === ia || h.body === ib) {
    const r = state.expr(h.radius).v;
    check(band(r) && r[0] >= 0, "invalid flex envelope");
    radius = add(radius, r);
  }
  function separates(normal: Triple) {
    if (!tuple(normal, 3) || normal.every(v => !v)) return false;
    const n = normal.map(p), m = transpose(f.r).map(col => product(n, asI(col)));
    const left = projection(a.shape, n), right = add(projection(b.shape, m), product(n, asI(f.t)));
    const gap = zero(radius) ? Z : mul(radius, root(norm2(n)));
    return band(left) && band(right) && band(gap) &&
      (add(left, gap)[1] < right[0] || add(right, gap)[1] < left[0]);
  }
  function penetrates(v: Triple) {
    if (a.envelopeOnly || b.envelopeOnly || !tuple(v, 3) || !interior(a.shape, v.map(p))) return false;
    const delta = diff(v.map(p), asI(f.t));
    // Never infer a collision from envelope inflation alone.
    return interior(b.shape, transpose(f.r).map(col => product(asI(col), delta)));
  }
  return { separates, penetrates, a: a.shape, b: b.shape, rotation: f.r.map(asI), offset: asI(f.t) };
}

// Taut open belt, parallel sheaves. External tangents have length u.
// With delta = R-r, the two wrap angles are π ± 2 asin(delta/d).
// The strict nonintersection guard implies both are positive. The
// derivative of total length w.r.t. centre distance simplifies to 2u/d.
function beltLength(distance: D, a: number, b: number, tension: I): D {
  const sum = add(p(a), p(b)), delta = sub(p(max(a, b)), p(min(a, b))), d = distance.v;
  check(tension[0] > 0 && d[0] > sum[1], "slack or overlapping sheaves");
  const u = root(sub(sq(d), sq(delta)));
  // asin(delta/d) = 2 atan(delta/(d+u)). Halve once more to keep
  // |z| <= .42. The alternating remainder is <= .42^51/51 < 2e-21.
  const h = mul(delta, inv(add(d, u)));
  const z = mul(h, inv(add(O, root(add(O, sq(h))))));
  check(z[0] >= -0.42 && z[1] <= 0.42, "wrap angle");
  let t = Z;
  for (let k = 49; k >= 1; k -= 2) t = sub(inv(p(k)), mul(sq(z), t));
  const angle = mul(p(4), add(mul(z, t), [-2e-21, 2e-21]));
  const length = add(mul(pi, sum), mul(p(2), add(u, mul(delta, angle))));
  return unary(distance, length, mul(p(2), mul(u, inv(d))));
}

/** One replayed snapshot for display. Without a retained request it cannot authorize anything. */
export function graphForDisplay(input: GraphWitness) {
  return bind(input, undefined).witness;
}

/** Evaluate the drawing at the declared first driver corner. A receiving
 * solid must match every vertex in both directions, including elevation.
 * The tolerance is a comparison of drawings, not a new clearance margin. */
export function graphDrawing(input: GraphWitness) {
  // A drawing is display only. Replay before trusting the prefix and use
  // the same snapshot for the geometry as for the verdict.
  const w = graphForDisplay(input);
  const g = w.request.graph;
  let first = lookup(w.proof, 0);
  while ("split" in first) first = first.left;
  const d = w.request.motion.kind === "box" ? g.drivers.map(v => p(v.range[0])) : lookup(lookup(w.route, 0), 0).map(p);
  let cert = present(first.inclusion, "no verified drawing pose");
  check(w.summary.prefix > 0, "no verified drawing pose");
  for (let i = 0; i < 4 && g.seed.length; i++) {
    const k = krawczyk3(g, d, cert);
    if (!k.contracts || k.image.some(([l, h]) => l >= h)) break;
    cert = { ...cert, box: k.image };
  }
  const state = evaluateGraph(g, d, cert.box);
  return g.bodies.map(b => {
    const f = b.frame < 0 ? ground : lookup(state.frames, b.frame), s = b.shape;
    check(s.kind === "box" || (s.kind === "hull" && !s.throughZ), "IFC needs a bounded polyhedron");
    const vertices = s.kind === "hull" ? s.vertices.map(v => map3(v, N)) :
      s.kind === "box" ? Array.from({ length: 8 }, (_, k) =>
        map3(s.center, (v, i) => C(add(p(v), p((k & (1 << i) ? 1 : -1) * s.half[i]))))) : [];
    return vertices.map(v => apply(f, v).map(c => mul(c.v, p(1000))));
  });
}
export function sameGraphSolid(verts: I[][], points: readonly { x: number; y: number; z: number }[], tolerance: number) {
  // diff follows the first vector's length. A truncated vector must not
  // turn a 3D solid check into a plan-only comparison.
  if (!hasEntries(verts) || !hasEntries(points)) return false;
  for (const v of verts) if (!Array.isArray(v) || v.length !== 3 || !xyz.every(i => v[i] !== undefined && band(v[i]))) return false;
  for (const q of points) if (!q || ![q.x, q.y, q.z].every(finite)) return false;
  const near = (v: I[], q: { x: number; y: number; z: number }) =>
    norm2(diff(v, [p(q.x), p(q.y), p(q.z)]))[1] <= sq(p(tolerance))[0];
  return finite(tolerance) && tolerance >= 0 && finite(tolerance * tolerance) &&
    points.every(q => verts.some(v => near(v, q))) &&
    verts.every(v => points.some(q => near(v, q)));
}

/** Reading ranges over the verified prefix only. Hierarchical boxes are
 * kept as individual cells, never promoted to a larger bounding box. */
export function inspectGraph(input: GraphWitness) {
  // Display only: an unbound read may draw ranges, never unlock.
  const w = graphForDisplay(input);
  const q = w.request, g = q.graph, roots = graphRoute(q, w.route);
  const rows = [...g.rows, ...g.hooks?.require ?? []].map(row => ({
    id: row.id, relation: row.relation, limit: row.limit, achieved: null as Band | null,
    status: w.summary.verdict === "clear" ? "met" : w.summary.stop === "limit" && w.summary.failure === row.id ? "short" : "unknown",
  }));
  const cells: { segment: number; domain: Box; drivers: Box }[] = [];
  function visit(t: GraphTree, box: Box, i: number) {
    if (cells.length >= w.summary.prefix) return;
    if ("split" in t) {
      const [l, r] = graphSplit(box, t.split, t.cut);
      visit(t.left, l, i); visit(t.right, r, i); return;
    }
    const drivers = graphDomain(q, w.route, i, box), k = krawczyk3(g, drivers, present(t.inclusion));
    const state = evaluateGraph(g, drivers, k.image);
    cells.push({ segment: i, domain: box, drivers });
    [...g.rows, ...g.hooks?.require ?? []].forEach((row, j) => {
      const v = state.expr(row.value).v, reading = lookup(rows, j);
      reading.achieved = reading.achieved ? hullOf([reading.achieved, v]) : v;
    });
  }
  w.proof.forEach((tree, i) => visit(tree, lookup(roots, i), i));
  return { rows, cells };
}
