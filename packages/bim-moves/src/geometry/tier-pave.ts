// SPDX-License-Identifier: Apache-2.0
/**
 * W, M, K and S3 as a single driven frame tree. Compose in parent coordinates,
 * never in a fixed world Euler order. This covers ideal transmissions reducible
 * to explicit coordinates, not a generic implicit loop, arbitrary cam or cable route.
 * See Lynch & Park, Modern Robotics (2017), §§3.3, 4.1 (rigid motions and open chains).
 *
 * A cell is settled if every pair separates on a world axis or a centre penetrates,
 * and all readings decide. Otherwise halve one normalized driver, subject to both
 * caps. At most 2*maxLeaves-1 evaluations. Per node O(frames + bodies*walls + rows)
 * for bounded drive terms. No BIM element traversal. A row is a separate claim
 * from clearance. Either a witnessed collision or a short row blocks the request.
 */
import {
  checkTierWitness as readTierWitness, sealTier, tierProblem, type TierCheck, type TierDrive, type TierFixture, type TierLeaf, type TierProof,
  type TierResult, type TierRow, type TierStop, type TierSummary, type TierWitness,
} from "./tier-pave-witness";

// Checked internal array access. Missing proof data never becomes a number.
function present<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Missing tier proof value");
  return value;
}


type I = readonly [number, number];
type Box = readonly I[];
type V = readonly [number, number, number];
type Bounds = readonly [I, I, I];
const xyz = [0, 1, 2] as const;
const up = (x: number) => x + (Math.abs(x) * Number.EPSILON + Number.MIN_VALUE);
const outward = (a: number, b: number): I => [-up(-a), up(b)];
const p = (x: number): I => [x, x];
const add = (x: I, y: I) => outward(x[0] + y[0], x[1] + y[1]);
const sub = (x: I, y: I) => outward(x[0] - y[1], x[1] - y[0]);
const neg = (x: I): I => [-x[1], -x[0]];
function mul(x: I, y: I) {
  const a = x[0] * y[0], b = x[0] * y[1], c = x[1] * y[0], d = x[1] * y[1];
  return outward(Math.min(a, b, c, d), Math.max(a, b, c, d));
}
const div = (x: I, n: number) => outward(x[0] / n, x[1] / n);
const sq = (x: I): I => {
  const [lo, hi] = mul(x, x);
  return [Math.max(0, lo), hi];
};
const rad = div([3.141592653589793, 3.1415926535897936], 180);
const stored = (x: I): I => outward(x[0] - 2 ** -42 * Math.max(1, Math.abs(x[0])), x[1] + 2 ** -42 * Math.max(1, Math.abs(x[1])));

// Reduce in degrees, then Horner on |r| < 0.8. First omitted terms
// 0.8^21/21! (sin) and 0.8^22/22! (cos) are both smaller than 1e-21.
function at(deg: number): [I, I] {
  const n = Math.round(deg / 90), r = mul(sub(p(deg), p(90 * n)), rad), z = sq(r);
  let sin = p(1), cos = p(1);
  for (let k = 10; k > 0; k--) {
    if (k < 10) sin = sub(p(1), div(mul(z, sin), 2 * k * (2 * k + 1)));
    cos = sub(p(1), div(mul(z, cos), 2 * k * (2 * k - 1)));
  }
  const s = add(mul(sin, r), [-1e-21, 1e-21]), c = add(cos, [-1e-21, 1e-21]);
  switch ((n % 4 + 4) % 4) {
    case 0: return [s, c];
    case 1: return [c, neg(s)];
    case 2: return [neg(s), neg(c)];
    default: return [neg(c), s];
  }
}
function rotation([lo, hi]: I): [I, I] {
  if (lo < -1e9 || hi > 1e9 || hi - lo >= 360) return [[-1, 1], [-1, 1]];
  const a = at(lo), b = at(hi);
  const cover = (i: 0 | 1): I => {
    let l = Math.min(a[i][0], b[i][0]), h = Math.max(a[i][1], b[i][1]);
    for (let k = Math.floor(lo / 90) - 1; k <= Math.ceil(hi / 90) + 1; k++) {
      if (k * 90 < lo || k * 90 > hi) continue;
      const phase = ((k % 4) + 4 + i) % 4;
      if (phase === 1) h = 1;
      if (phase === 3) l = -1;
    }
    return [Math.max(-1, l), Math.min(1, h)];
  };
  return [cover(0), cover(1)];
}
function drive(t: TierDrive, box: Box): I {
  const x = present(box[t.driver]);
  switch (t.kind) {
    case "direct": return mul(x, p(t.factor));
    case "gear": return div(mul(x, p(t.teethIn * t.sign)), t.teethOut);
    case "linear-cam": return mul(x, p(t.degPerMetre));
    case "roll": return mul(mul(x, rad), p(t.radius));
    case "rope": return div(x, t.parts);
    case "screw": return div(mul(x, p(t.lead)), 360);
  }
}

interface Pose { rows: I[][]; offset: I[]; q: I }
const identity = xyz.map(k => xyz.map(i => p(k === i ? 1 : 0)));
const ground: Pose = { rows: identity, offset: [p(0), p(0), p(0)], q: p(0) };
function point(f: Pose, v: V): Bounds {
  const along = (k: number) => xyz.reduce<I>((x, i) => add(x, mul(present(present(f.rows[k])[i]), p(v[i]))), present(f.offset[k]));
  return [along(0), along(1), along(2)];
}
function poses(f: TierFixture, box: Box): Pose[] {
  const frames: Pose[] = [];
  for (const j of f.joints) {
    const parent = frames[j.parent] ?? ground;
    let rows = parent.rows, q = p(j.offset);
    const offset = [...point(parent, j.at)];
    for (const term of j.terms) q = add(q, drive(term, box));
    if (j.kind === "plumb") {
      offset[2] = sub(present(offset[2]), q);
      rows = identity;
    } else if (j.kind === "P") {
      for (const k of xyz) offset[k] = add(present(offset[k]), mul(present(present(rows[k])[j.axis]), q));
    } else {
      const [s, c] = rotation(q), i = (j.axis + 1) % 3, k = (j.axis + 2) % 3;
      rows = rows.map(row => {
        const next = row.slice();
        next[i] = add(mul(present(row[i]), c), mul(present(row[k]), s));
        next[k] = sub(mul(present(row[k]), c), mul(present(row[i]), s));
        return next;
      });
    }
    frames.push({ rows, offset, q });
  }
  return frames;
}

/** Float preview only. Returns the origins and transformed body centres in frame order. */
export function tierPoseAt(f: TierFixture, drivers: readonly number[]) {
  if (tierProblem(f) || drivers.length !== f.drivers.length || f.drivers.some(({ range: [a, b] }, i) => { const v = drivers[i]; return v === undefined || !(a <= v && v <= b); })) return null;
  const frames = poses(f, drivers.map(p));
  if (frames.some(({ q }, i) => present(f.joints[i]).kind === "R" && (q[0] < -1e9 || q[1] > 1e9 || q[1] - q[0] > 0.001))) return null;
  const mid = ([a, b]: I) => (a + b) / 2;
  return { origins: frames.map(x => x.offset.map(mid)), centres: f.bodies.map(b => point(present(frames[b.frame]), b.center).map(mid)) };
}

function evaluate(f: TierFixture, box: Box) {
  const frames = poses(f, box), centres: Bounds[] = [], swept: Bounds[] = [], axes: number[] = [];
  let contact: TierSummary["contact"] = null, open = false;
  for (const b of f.bodies) {
    const pose = present(frames[b.frame]), centre = point(pose, b.center);
    const c: Bounds = [stored(centre[0]), stored(centre[1]), stored(centre[2])];
    const extent = (k: 0 | 1 | 2) => {
      const r = xyz.reduce<I>((sum, i) => add(sum, mul(present(present(pose.rows[k])[i]), [-b.half[i], b.half[i]])), p(0));
      return stored(add(centre[k], r));
    };
    const all: Bounds = [extent(0), extent(1), extent(2)];
    centres.push(c); swept.push(all);
    for (const o of f.obstacles) {
      let axis = 0;
      for (const k of xyz) {
        if (all[k][1] < o.min[k]) { axis = k + 1; break; }
        if (all[k][0] > o.max[k]) { axis = -k - 1; break; }
      }
      axes.push(axis);
      if (!axis) {
        if (xyz.every(k => o.min[k] < c[k][0] && c[k][1] < o.max[k])) contact ??= { body: b.id, obstacle: o.id, at: box };
        else open = true;
      }
    }
  }
  const values = f.requirements.map(({ measure: m }) => {
    const frame = present(frames[m.frame]);
    if (m.kind === "joint") return stored(frame.q);
    const pos = point(frame, m.point);
    if (m.kind === "position") return stored(pos[m.axis]);
    const end = m.kind === "span2" ? point(present(frames[m.other]), m.end) : m.target.map(p);
    return stored(xyz.reduce<I>((sum, k) => add(sum, sq(sub(pos[k], present(end[k])))), p(0)));
  });
  const results = f.requirements.map<TierResult>((r, i) => {
    const [lo, hi] = present(values[i]);
    const pass = r.relation === ">" ? lo > r.limit : r.relation === ">=" ? lo >= r.limit : hi <= r.limit;
    const fail = r.relation === ">" ? hi <= r.limit : r.relation === ">=" ? hi < r.limit : lo > r.limit;
    return pass ? "met" : fail ? "short" : "not_proven";
  });
  const leaf: TierLeaf = { swept, centres, axes, values };
  return { leaf, results, contact, open: (open && !contact) || results.includes("not_proven") };
}

export interface TierAnswer extends TierSummary { requested: Box; witness: TierWitness }
/** Malformed declarations are input errors. Unresolved valid boxes carry a named stop. */
export function paveTier(f: TierFixture): TierAnswer {
  const problem = tierProblem(f);
  if (problem) throw new Error("Invalid spatial fixture: " + problem);
  const { drivers, joints, bodies, obstacles, requirements, maxDepth, maxLeaves } = f;
  const requested = drivers.map(d => d.range);
  let splits = 0, leaves = 0, unresolved = 0, prefix = 0;
  let firstStop: TierStop = null, contact: TierSummary["contact"] = null;
  const rows = requirements.map<TierRow>(({ id }) => ({ id, status: "met", at: null }));
  function visit(box: Box, depth: number): TierProof {
    const cell = evaluate(f, box);
    if (cell.open) {
      let split = -1, best = -1;
      box.forEach(([a, b], i) => {
        const [u, v] = present(requested[i]), m = (a + b) / 2, score = (b - a) / (v - u);
        if (a < m && m < b && score > best) { split = i; best = score; }
      });
      if (depth < maxDepth && split >= 0 && splits < maxLeaves - 1) {
        splits++;
        const l = box.slice(), r = box.slice(), [a, b] = present(box[split]), m = (a + b) / 2;
        l[split] = [a, m]; r[split] = [m, b];
        return { split, left: visit(l, depth + 1), right: visit(r, depth + 1) };
      }
      unresolved++;
      firstStop ??= depth >= maxDepth ? "depth-limit" : split < 0 ? "precision" : "leaf-budget";
    }
    for (const [i, status] of cell.results.entries()) {
      const row = present(rows[i]);
      if (row.status !== "short" && status !== "met") {
        row.status = status;
        if (status === "short") row.at = box;
      }
    }
    if (prefix === leaves && !cell.open && !cell.contact && !cell.results.includes("short")) prefix++;
    leaves++;
    contact ??= cell.contact;
    return cell.leaf;
  }
  const proof = visit(requested, 0);
  const summary: TierSummary = { verdict: contact || rows.some(r => r.status === "short") ? "blocked" : unresolved ? "not_proven" : "clear",
    stop: contact ? "contact" : rows.some(r => r.status === "short") ? "limit" : firstStop,
    contact, rows, unresolved, leaves, prefix };
  const witness = sealTier({ drivers, joints, maxDepth, maxLeaves }, { bodies, obstacles, requirements, summary, proof });
  return { ...summary, requested, witness };
}

/** Recheck a declared-frame receipt against its receiving fixture. An unbound
 * internally consistent receipt must never be presented as current evidence. */
export function checkDeclaredTierWitness(input: unknown, receiving: TierFixture): TierCheck {
  if (!receiving) return { status: "rejected", reason: "receiving fixture required" };
  return readTierWitness(input, receiving);
}
