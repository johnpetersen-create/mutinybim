// SPDX-License-Identifier: Apache-2.0
/**
 * Independent reader for driven spatial trees. The solver
 * borrows only the wire format, input grammar and seals. Reconstruct every closed
 * box from its path, propagate the moving basis, and check every stored bound.
 * A binary node MUST have both halves. No volume sums, epsilon gaps or grids of poses.
 * Lengths in metres, angles in degrees. Body and obstacle boxes have solid interiors.
 */


import { isPlainData, canonicalJson, sha384Digest } from "@permitzip/bim-kernel";
import { z } from "zod";

// Checked internal array access. Missing proof data never becomes a number.
function present<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Missing tier proof value");
  return value;
}
function isArray(value: unknown): value is readonly unknown[] { return Array.isArray(value); }

type I = readonly [number, number];
type V = readonly [number, number, number];
type Axis = 0 | 1 | 2;
type Box = readonly I[];
export interface TierDriver { id: string; unit: "m" | "deg"; range: I }
export type TierDrive =
  | { kind: "direct"; driver: number; factor: number }
  | { kind: "gear"; driver: number; teethIn: number; teethOut: number; sign: 1 | -1 }
  | { kind: "screw"; driver: number; lead: number }
  | { kind: "roll"; driver: number; radius: number }
  | { kind: "rope"; driver: number; parts: number }
  | { kind: "linear-cam"; driver: number; degPerMetre: number };
/** An offset in the parent, then a right-hand rotation or slide in its local axes.
 * A plumb load starts at that attachment, translates down and stays world-aligned.
 * Each contribution is in the joint's output unit. An empty sum is a fixed frame. */
export interface TierJoint {
  id: string; parent: number; at: V; kind: "R" | "P" | "plumb"; axis: Axis;
  offset: number; terms: readonly TierDrive[];
}
export interface TierBody { id: string; frame: number; center: V; half: V }
export interface TierObstacle { id: string; min: V; max: V }
export type TierMeasure =
  | { kind: "position"; frame: number; point: V; axis: Axis }
  | { kind: "distance2"; frame: number; point: V; target: V }
  | { kind: "span2"; frame: number; point: V; other: number; end: V }
  | { kind: "joint"; frame: number };
export interface TierRequirement {
  id: string; measure: TierMeasure; relation: ">=" | "<=" | ">"; limit: number;
}
export interface TierTravel {
  drivers: readonly TierDriver[]; joints: readonly TierJoint[];
  maxDepth: number; maxLeaves: number;
}
export interface TierFixture extends TierTravel {
  bodies: readonly TierBody[]; obstacles: readonly TierObstacle[]; requirements: readonly TierRequirement[];
}
export type TierResult = "met" | "short" | "not_proven";
export type TierVerdict = "clear" | "blocked" | "not_proven";
export interface TierRow { id: string; status: TierResult; at: Box | null }
export type TierStop = "contact" | "limit" | "depth-limit" | "leaf-budget" | "precision" | null;
export interface TierSummary {
  verdict: TierVerdict; stop: TierStop; rows: readonly TierRow[];
  contact: { body: string; obstacle: string; at: Box } | null;
  /** Prefix of the left-to-right leaves that cleared every test. Never a scalar travel fraction. */
  prefix: number; leaves: number; unresolved: number;
}
type Bounds = readonly [I, I, I];
export interface TierLeaf {
  swept: readonly Bounds[]; centres: readonly Bounds[]; values: readonly I[];
  /** Signed, one-based separating world axis for each body × obstacle pair.
   * 0 means unresolved or penetrating, with penetration rechecked from the centres. */
  axes: readonly number[];
}
export type TierProof = TierLeaf | { split: number; left: TierProof; right: TierProof };
interface Claims {
  bodies: readonly TierBody[]; obstacles: readonly TierObstacle[]; requirements: readonly TierRequirement[];
  summary: TierSummary; proof: TierProof;
}
export interface TierWitness {
  schema: "mutiny.spatial/2"; kind: "tier-pave"; travel: TierTravel; obstacles: Claims;
  assumes: string; arithmetic: string; travelDigest: string; obstacleDigest: string; digest: string; storedDigest: string;
}
export type TierCheck = { status: "ok"; summary: TierSummary } | { status: "rejected"; reason: string };
export const TIER_ASSUMES = "Rigid driven frames, ideal transmissions, taut compensated reeving and no sway. Only listed solids against listed world obstacles. No force, flex, play or self-contact proof.";
export const TIER_ARITHMETIC = "Outward binary64 intervals, reduced Taylor series in degrees, closed midpoint partitions.";
// Validate the stored receipt once before replaying any kinematics.
const number = z.number();
const pairSchema = z.tuple([number, number]);
const vectorSchema = z.tuple([number, number, number]);
const boundsSchema = z.tuple([pairSchema, pairSchema, pairSchema]);
const boxSchema = z.array(pairSchema).max(12);
const axisSchema = z.literal([0, 1, 2]);
const driveSchema = z.discriminatedUnion("kind", [
  z.looseObject({ kind: z.literal("direct"), driver: number, factor: number }),
  z.looseObject({ kind: z.literal("gear"), driver: number, teethIn: number, teethOut: number, sign: z.literal([-1, 1]) }),
  z.looseObject({ kind: z.literal("screw"), driver: number, lead: number }),
  z.looseObject({ kind: z.literal("roll"), driver: number, radius: number }),
  z.looseObject({ kind: z.literal("rope"), driver: number, parts: number }),
  z.looseObject({ kind: z.literal("linear-cam"), driver: number, degPerMetre: number }),
]);
const measureSchema = z.discriminatedUnion("kind", [
  z.looseObject({ kind: z.literal("position"), frame: number, point: vectorSchema, axis: axisSchema }),
  z.looseObject({ kind: z.literal("distance2"), frame: number, point: vectorSchema, target: vectorSchema }),
  z.looseObject({ kind: z.literal("span2"), frame: number, point: vectorSchema, other: number, end: vectorSchema }),
  z.looseObject({ kind: z.literal("joint"), frame: number }),
]);
const proofSchema: z.ZodType<TierProof> = z.lazy(() => z.union([
  z.looseObject({ split: number, left: proofSchema, right: proofSchema }),
  z.looseObject({ swept: z.array(boundsSchema).max(64), centres: z.array(boundsSchema).max(64), values: z.array(pairSchema).max(64), axes: z.array(number).max(64 * 64) }),
]));
const tierWitnessSchema: z.ZodType<TierWitness> = z.looseObject({
  schema: z.literal("mutiny.spatial/2"), kind: z.literal("tier-pave"),
  travel: z.looseObject({
    drivers: z.array(z.looseObject({ id: z.string(), unit: z.enum(["m", "deg"]), range: pairSchema })).max(12),
    joints: z.array(z.looseObject({ id: z.string(), parent: number, at: vectorSchema, kind: z.enum(["R", "P", "plumb"]), axis: axisSchema, offset: number, terms: z.array(driveSchema).max(12) })).max(64),
    maxDepth: number, maxLeaves: number,
  }),
  obstacles: z.looseObject({
    bodies: z.array(z.looseObject({ id: z.string(), frame: number, center: vectorSchema, half: vectorSchema })).max(64),
    obstacles: z.array(z.looseObject({ id: z.string(), min: vectorSchema, max: vectorSchema })).max(64),
    requirements: z.array(z.looseObject({ id: z.string(), measure: measureSchema, relation: z.enum([">=", "<=", ">"]), limit: number })).max(64),
    summary: z.looseObject({
      verdict: z.enum(["clear", "blocked", "not_proven"]), stop: z.enum(["contact", "limit", "depth-limit", "leaf-budget", "precision"]).nullable(),
      rows: z.array(z.looseObject({ id: z.string(), status: z.enum(["met", "short", "not_proven"]), at: boxSchema.nullable() })).max(64),
      contact: z.looseObject({ body: z.string(), obstacle: z.string(), at: boxSchema }).nullable(),
      prefix: number, leaves: number, unresolved: number,
    }),
    proof: proofSchema,
  }),
  assumes: z.string(), arithmetic: z.string(), travelDigest: z.string(), obstacleDigest: z.string(), digest: z.string(), storedDigest: z.string(),
});

const canon = (value: unknown) => canonicalJson(value);
export const tierSha = (value: unknown) => sha384Digest(new TextEncoder().encode(canon(value)));

/** Proof layout, counts, contact and failure boxes are stored evidence only.
 * Re-sealing is public so a second implementation can write its own evidence. */
export function sealTier(travel: TierTravel, obstacles: Claims): TierWitness {
  const { bodies, obstacles: walls, requirements, summary } = obstacles;
  const { verdict, stop, rows, contact } = summary;
  const travelDigest = tierSha(travel);
  const obstacleDigest = tierSha({
    bodies, obstacles: walls, requirements, verdict, stop,
    rows: rows.map(({ id, status }) => ({ id, status })),
    contact: contact && { body: contact.body, obstacle: contact.obstacle },
  });
  const head = { schema: "mutiny.spatial/2", kind: "tier-pave", assumes: TIER_ASSUMES, arithmetic: TIER_ARITHMETIC, travelDigest, obstacleDigest } as const;
  const body = { ...head, travel, obstacles };
  return { ...body, digest: tierSha(head), storedDigest: tierSha(body) };
}

const index = (i: number, n: number) => Number.isInteger(i) && i >= 0 && i < n;
const scalar = (x: number) => Number.isFinite(x) && Math.abs(x) <= 1e9;
const xyz = [0, 1, 2] as const;
const vector = (p: V) => isArray(p) && p.length === 3 && xyz.every(k => scalar(p[k]));
const range = (q: I) => isArray(q) && q.length === 2 && scalar(q[0]) && scalar(q[1]) && q[0] <= q[1];
const natural = (n: number) => scalar(n) && Number.isInteger(n) && n > 0;
function named(items: readonly { id: string }[], cap: number) {
  return isArray(items) && items.length <= cap && Array.from(items).every(x => x !== null && x !== undefined
    && typeof x.id === "string" && x.id.length > 0) && new Set(items.map(x => x.id)).size === items.length;
}
function validTerm(t: TierDrive, unit: string, drivers: readonly TierDriver[]) {
  if (!index(t.driver, drivers.length)) return false;
  const input = present(drivers[t.driver]).unit;
  switch (t.kind) {
    case "gear": return unit === "deg" && input === "deg" && natural(t.teethIn) && natural(t.teethOut) && (t.sign === 1 || t.sign === -1);
    case "screw": return unit === "m" && input === "deg" && scalar(t.lead) && t.lead !== 0;
    case "roll": return unit === "m" && input === "deg" && scalar(t.radius) && t.radius > 0;
    case "rope": return unit === "m" && input === "m" && natural(t.parts);
    case "linear-cam": return unit === "deg" && input === "m" && scalar(t.degPerMetre) && t.degPerMetre !== 0;
    case "direct": return unit === input && scalar(t.factor) && t.factor !== 0;
    default: return false;
  }
}
/** Reject unknown joint laws, incompatible units and unconnected drivers before solving. */
export function tierProblem(f: TierFixture): string | null {
  try {
    const { drivers, joints, bodies, obstacles, requirements, maxDepth, maxLeaves } = f;
    if (!named(drivers, 12) || !drivers.length || drivers.some(d => !range(d.range) || !["deg", "m"].includes(d.unit))) return "drivers";
    if (!index(maxDepth, 41) || !natural(maxLeaves) || maxLeaves > 8192) return "budget";
    if (!named(joints, 64) || !joints.length) return "joints";
    const used = new Set<number>();
    for (const [i, j] of joints.entries()) {
      if (!index(j.parent + 1, i + 1) || !Number.isInteger(j.parent) || !vector(j.at) || !index(j.axis, 3)
          || !["R", "P", "plumb"].includes(j.kind) || !scalar(j.offset) || !isArray(j.terms) || j.terms.length > 12) return "frame";
      if (j.kind === "plumb" && (j.axis !== 2 || j.offset < 0 || j.terms.some(t => t.kind !== "rope" || present(drivers[t.driver]).range[0] < 0))) return "plumb";
      for (const t of j.terms) {
        if (!validTerm(t, j.kind === "R" ? "deg" : "m", drivers)) return "drive";
        used.add(t.driver);
      }
    }
    if (used.size !== drivers.length) return "unused-driver";
    if (!named(bodies, 64) || bodies.some(b => !index(b.frame, joints.length) || !vector(b.center) || !vector(b.half) || b.half.some(x => x <= 0))) return "body";
    if (!named(obstacles, 64) || obstacles.some(o => !vector(o.min) || !vector(o.max) || xyz.some(k => o.min[k] >= o.max[k]))) return "obstacle";
    if (!named(requirements, 64) || (!requirements.length && !(bodies.length && obstacles.length))) return "no-claim";
    for (const r of requirements) {
      const m = r.measure;
      if (!index(m.frame, joints.length) || ![">=", "<=", ">"].includes(r.relation) || !scalar(r.limit)) return "requirement";
      if (m.kind !== "joint" && !(m.kind === "position" && vector(m.point) && index(m.axis, 3))
          && !(m.kind === "span2" && index(m.other, joints.length) && vector(m.point) && vector(m.end))
          && !(m.kind === "distance2" && vector(m.point) && vector(m.target))) return "measure";
    }
    return null;
  } catch { return "shape"; }
}

// Exact successor rounding. Re-derive extrema at multiples of 90° (exact integers
// in this domain). Beyond it, return the full codomain without attempting reduction.
const floats = new Float64Array(1), bits = new BigUint64Array(floats.buffer);
function next(x: number) {
  if (x === 0) return Number.MIN_VALUE;
  if (!Number.isFinite(x)) throw new Error("nonfinite");
  floats[0] = x;
  bits[0] = present(bits[0]) + (x < 0 ? -1n : 1n);
  return present(floats[0]);
}
const widen = (a: number, b: number): I => [-next(-a), next(b)];
const fixed = (x: number): I => [x, x];
const plus = (a: I, b: I) => widen(a[0] + b[0], a[1] + b[1]);
const minus = (a: I, b: I) => widen(a[0] - b[1], a[1] - b[0]);
const times = (a: I, b: I) => {
  const ends = [a[0] * b[0], a[0] * b[1], a[1] * b[0], a[1] * b[1]];
  return widen(Math.min(...ends), Math.max(...ends));
};
const divide = (a: I, n: number) => widen(a[0] / n, a[1] / n);
const square = (a: I): I => {
  const [l, h] = times(a, a);
  return [Math.max(l, 0), h];
};
const radians = divide([3.141592653589793, 3.1415926535897936], 180);
function endpoint(x: number, cosine: boolean): I {
  const k = Math.round(x / 90);
  const r = times(minus(fixed(x), fixed(90 * k)), radians);
  const q = ((k + Number(cosine)) % 4 + 4) % 4;
  const odd = q % 2 === 0, r2 = square(r);
  // Taylor through degree 19 or 20. The alternating remainder is
  // bounded by 0.8^21/21! < 1e-21 for either series here.
  let t = fixed(1);
  for (let i = odd ? 19 : 20; i > 1; i -= 2) t = minus(fixed(1), divide(times(r2, t), i * (i - 1)));
  t = plus(odd ? times(t, r) : t, [-1e-21, 1e-21]);
  return q >= 2 ? [-t[1], -t[0]] : t;
}
function wave([a, b]: I, cosine: boolean): I {
  if (a < -1e9 || b > 1e9 || b - a >= 360) return [-1, 1];
  const u = endpoint(a, cosine), v = endpoint(b, cosine);
  let lo = Math.min(u[0], v[0]), hi = Math.max(u[1], v[1]);
  for (let i = Math.floor(a / 90) - 1; i <= Math.floor(b / 90) + 1; i++) {
    if (90 * i < a || 90 * i > b) continue;
    const q = ((i + Number(cosine)) % 4 + 4) % 4;
    if (q === 1) hi = 1;
    if (q === 3) lo = -1;
  }
  return [Math.max(-1, lo), Math.min(1, hi)];
}
function motion(t: TierDrive, x: I) {
  switch (t.kind) {
    case "gear": return divide(times(x, fixed(t.sign * t.teethIn)), t.teethOut);
    case "roll": return times(times(x, radians), fixed(t.radius));
    case "rope": return divide(x, t.parts);
    case "linear-cam": return times(x, fixed(t.degPerMetre));
    case "screw": return divide(times(x, fixed(t.lead)), 360);
    case "direct": return times(x, fixed(t.factor));
  }
}
type Frame = { origin: I[]; basis: I[][]; joint: I };
function transform(f: Frame, p: V): I[] {
  return xyz.map(k => f.basis.reduce((sum, col, j) => plus(sum, times(present(col[k]), fixed(present(p[j])))), present(f.origin[k])));
}
function basisOver(model: TierTravel, input: Box) {
  const root: Frame = { origin: xyz.map(() => fixed(0)), basis: xyz.map(j => xyz.map(i => fixed(+(i === j)))), joint: fixed(0) };
  const frames: Frame[] = [];
  for (const j of model.joints) {
    const parent = frames[j.parent] ?? root, basis = parent.basis.slice();
    const joint = j.terms.reduce((value, t) => plus(value, motion(t, present(input[t.driver]))), fixed(j.offset));
    const origin = transform(parent, j.at);
    if (j.kind === "R") {
      const a = (j.axis + 1) % 3, b = (a + 1) % 3, u = present(basis[a]), v = present(basis[b]);
      const sin = wave(joint, false), cos = wave(joint, true);
      basis[a] = xyz.map(k => plus(times(cos, present(u[k])), times(sin, present(v[k]))));
      basis[b] = xyz.map(k => minus(times(cos, present(v[k])), times(sin, present(u[k]))));
    } else if (j.kind === "plumb") {
      origin[2] = minus(present(origin[2]), joint);
    } else {
      for (const k of xyz) origin[k] = plus(present(origin[k]), times(joint, present(present(basis[j.axis])[k])));
    }
    frames.push({ origin, basis: j.kind === "plumb" ? root.basis : basis, joint });
  }
  return frames;
}
function holds(outer: I, inner: I) {
  return isArray(outer) && outer.length === 2 && Number.isFinite(outer[0]) && Number.isFinite(outer[1])
    && outer[0] <= inner[0] && inner[1] <= outer[1];
}
function assertProof(ok: boolean, why: string): asserts ok {
  if (!ok) throw new Error(why);
}
function readLeaf(f: TierFixture, box: Box, leaf: TierLeaf) {
  const frames = basisOver(f, box);
  const count = f.bodies.length, pairs = count * f.obstacles.length;
  assertProof(isArray(leaf.centres) && isArray(leaf.swept) && isArray(leaf.axes) && isArray(leaf.values)
    && leaf.centres.length === count && leaf.swept.length === count && leaf.axes.length === pairs && leaf.values.length === f.requirements.length, "layout");
  let contact: TierSummary["contact"] = null, possible = false;
  for (const [b, body] of f.bodies.entries()) {
    const frame = present(frames[body.frame]), p = transform(frame, body.center);
    const c = present(leaf.centres[b]), bounds = present(leaf.swept[b]);
    assertProof(isArray(c) && c.length === 3 && isArray(bounds) && bounds.length === 3, "body");
    for (const k of xyz) {
      // Support of the local box along world axis k, using its three moving basis vectors.
      const radius = frame.basis.reduce((sum, axis, i) => plus(sum, times(present(axis[k]), [-present(body.half[i]), present(body.half[i])])), fixed(0));
      assertProof(holds(c[k], present(p[k])) && holds(bounds[k], plus(present(p[k]), radius)), "enclosure");
    }
    for (const [o, wall] of f.obstacles.entries()) {
      const code = present(leaf.axes[b * f.obstacles.length + o]);
      assertProof(Number.isInteger(code), "axis-code");
      if (code) {
        const k = Math.abs(code) - 1;
        assertProof(index(k, 3) && (code > 0 ? present(bounds[k])[1] < present(wall.min[k]) : present(bounds[k])[0] > present(wall.max[k])), "separator");
      } else {
        assertProof(code === 0 && !xyz.some(k => bounds[k][1] < wall.min[k] || bounds[k][0] > wall.max[k]), "missing-axis");
        if (xyz.every(k => c[k][0] > wall.min[k] && c[k][1] < wall.max[k])) contact ??= { body: body.id, obstacle: wall.id, at: box };
        else possible = true;
      }
    }
  }
  const results = f.requirements.map(({ measure: m, relation, limit }, i): TierResult => {
    const frame = present(frames[m.frame]), bound = present(leaf.values[i]);
    let value: I;
    if (m.kind === "joint") value = frame.joint;
    else {
      const p = transform(frame, m.point);
      if (m.kind === "position") value = present(p[m.axis]);
      else {
        const end = m.kind === "span2" ? transform(present(frames[m.other]), m.end) : m.target.map(fixed);
        value = xyz.reduce<I>((s, k) => plus(s, square(minus(present(p[k]), present(end[k])))), fixed(0));
      }
    }
    assertProof(holds(bound, value), "reading");
    const [lo, hi] = bound;
    if (relation === "<=") return hi <= limit ? "met" : lo > limit ? "short" : "not_proven";
    if (relation === ">") return lo > limit ? "met" : hi <= limit ? "short" : "not_proven";
    return lo >= limit ? "met" : hi < limit ? "short" : "not_proven";
  });
  return { results, contact, possible: possible && !contact };
}

function readProof(f: TierFixture, proof: TierProof): TierSummary {
  const rows = f.requirements.map<TierRow>(r => ({ id: r.id, status: "met", at: null }));
  let contact: TierSummary["contact"] = null;
  let leaves = 0, prefix = 0, unresolved = 0, splits = 0;
  let halt: TierStop = null, needsBudget = false;
  const visit = (node: TierProof, box: Box, depth: number) => {
    if ("split" in node) {
      const i = node.split;
      assertProof(index(i, box.length) && depth < f.maxDepth && ++splits < f.maxLeaves, "partition");
      const [a, b] = present(box[i]), mid = (a + b) / 2;
      assertProof(a < mid && mid < b && Object.keys(node).length === 3, "partition");
      const left = box.slice(), right = box.slice();
      left[i] = [a, mid]; right[i] = [mid, b];
      visit(node.left, left, depth + 1);
      visit(node.right, right, depth + 1);
      return;
    }
    assertProof(Object.keys(node).length === 4, "leaf");
    const read = readLeaf(f, box, node);
    contact ??= read.contact;
    const open = read.possible || read.results.includes("not_proven");
    if (open) {
      unresolved++;
      if (depth === f.maxDepth) halt ??= "depth-limit";
      else if (box.every(([a, b]) => (a + b) / 2 <= a || (a + b) / 2 >= b)) halt ??= "precision";
      else { halt ??= "leaf-budget"; needsBudget = true; }
    }
    if (prefix === leaves++ && !open && !read.contact && !read.results.includes("short")) prefix++;
    read.results.forEach((s, i) => {
      const row = present(rows[i]);
      if (row.status === "short") return;
      if (s === "short") { row.status = "short"; row.at = box; }
      else if (s === "not_proven") row.status = "not_proven";
    });
  };
  visit(proof, f.drivers.map(d => d.range), 0);
  assertProof(!needsBudget || leaves === f.maxLeaves, "unrefined");
  return { rows, leaves, prefix, unresolved, contact,
    verdict: contact || rows.some(r => r.status === "short") ? "blocked" : unresolved ? "not_proven" : "clear",
    stop: contact ? "contact" : rows.some(r => r.status === "short") ? "limit" : halt };
}

/** Pass the receiving fixture to distinguish a valid proof of an old question. */
export function checkTierWitness(input: unknown, receiving?: TierFixture): TierCheck {
  try {
    assertProof(isPlainData(input), "non-json");
    const parsed = tierWitnessSchema.safeParse(input);
    if (!parsed.success) return { status: "rejected", reason: "schema" };
    const w = parsed.data;
    const { travel: t, obstacles: o } = w;
    const f: TierFixture = { drivers: t.drivers, joints: t.joints, maxDepth: t.maxDepth, maxLeaves: t.maxLeaves,
      bodies: o.bodies, obstacles: o.obstacles, requirements: o.requirements };
    const problem = tierProblem(f);
    assertProof(!problem, problem ?? "inputs");
    if (receiving) {
      // The writer seals only the declared motion fields. A caller may also name or annotate its fixture.
      const { drivers, joints, bodies, obstacles, requirements, maxDepth, maxLeaves } = receiving;
      assertProof(canon({ drivers, joints, bodies, obstacles, requirements, maxDepth, maxLeaves }) === canon(f), "stale");
    }
    assertProof(canon(w) === canon(sealTier(t, o)), "seal");
    const summary = readProof(f, o.proof);
    assertProof(canon(o.summary) === canon(summary), "answer");
    return { status: "ok", summary };
  } catch (e) { return { status: "rejected", reason: e instanceof Error ? e.message : "malformed" }; }
}
