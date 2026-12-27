// SPDX-License-Identifier: Apache-2.0
/** Search proposes boxes, inverse matrices, separating directions and routes.
 * The only verdict comes from replaying those plain data in the standalone reader.
 *
 * Supported subset (probed 21 Dec 2026, one moving box against one ground box per kind):
 * - Joints: R, P, C, U, S, H (needs `lead`, metres per 360°), E (two slides then a
 *   spin), plumb (hangs a world-vertical length) and fixed. Each kind gave clear when far
 *   and blocked when overlapping, and each witness replayed. A wide two-driver sweep (C
 *   or E, 0–120 on both drivers) with a small overlap can end not_proven.
 * - Shapes (read from the reader; only boxes were probed): box, capsule, cylinder (no
 *   `height` means infinite in z) and convex hull (`throughZ` means infinite in z).
 *   Separation is tried only along world axes, the centre offset, the relative frame
 *   columns and their crosses with the world axes. A pair that none of these separates
 *   stays unresolved even if the bodies are apart. Hull interior is tested on the bounding
 *   box corners or on tetrahedra of its first 12 vertices.
 *   Contact points are searched for wherever two boxes, capsules or cylinders overlap by more
 *   than 0.1 micrometre. Hulls,
 *   and two cylinders that are both infinite, get only a fixed set of probe points, so an
 *   overlap away from their middles can still end not_proven.
 * - Motions: `box` (every setting in the driver box), `path` (Bernstein segments inside a
 *   tube) and `reach` (the straight segment, then at most `attempts` three-leg doglegs).
 * - Budgets: at most `maxLeaves` leaves per candidate and `maxDepth` splits on any branch.
 *
 * Outcomes: `solveGraph` throws on rejected input. "not_proven" means the evidence ran
 * out; "blocked" means a witnessed hit or a failed reading.
 *
 * "Blocked via pin search": for a seedless `box` question, if the whole root box neither
 * separates nor gives an interval contact, and no guard is undecided on it, the root leaf tries 48 fixed Halton settings.
 * The first setting where the pair strictly interpenetrates is stored as `contact.pin`, and the
 * reader re-evaluates the pair at that pin. It shows that the box contains one colliding
 * setting. It does not show the first contact, the extent of the overlap, or anything about
 * the other settings. For the first contact, or how far the motion is clear, ask a `path`.
 *
 * Failure detail: a leaf that threw during search is kept unresolved (fail closed) and
 * carries `reason`, the thrown message. The reader ignores that field. It is a diagnostic
 * and never evidence. */
import {
  evaluateGraph, graphDomain, graphForDisplay, graphGrammar, graphRoute, graphSplit, krawczyk3, midpoint3, replayGraph, snapshotGraphRequest,
  pairGeometry, type Shape3, type Triple, type Band, type GraphRequest, type GraphTree, type GraphWitness, type Inclusion3, type JointGraph, type Leaf3, type Segment3,
} from "./joint-graph-witness";
type Box = readonly Band[];
const middle = (a: Box) => a.map(midpoint3);
const pin = (a: readonly number[]) => a.map((v): Band => [v, v]);
function entry<T>(values: readonly T[], i: number): T {
  const value = values[i];
  if (value === undefined) throw Error("missing graph entry");
  return value;
}
function invert(matrix: number[][]) {
  const n = matrix.length;
  if (matrix.some(row => row.length !== n)) throw Error("non-square Jacobian");
  const a = matrix.map((row, i) => [...row, ...row.map((_, k) => Number(i === k))]);
  for (let i = 0; i < n; i++) {
    const current = entry(a, i);
    let pivot = i, v = entry(current, i);
    for (let j = i + 1; j < n; j++) {
      const next = entry(entry(a, j), i);
      if (Math.abs(next) > Math.abs(v)) { pivot = j; v = next; }
    }
    if (v === 0 || !Number.isFinite(v)) throw Error("singular pivot");
    const normalized = entry(a, pivot).map(z => z / v);
    a[pivot] = current;
    a[i] = normalized;
    for (let k = 0; k < n; k++) if (k !== i) {
      const row = entry(a, k), f = entry(row, i);
      a[k] = row.map((z, l) => z - f * entry(normalized, l));
    }
  }
  return a.map(row => row.slice(n));
}
function propose(g: JointGraph, d: Box, start: readonly number[]): Inclusion3 | null {
  if (!g.seed.length) return { box: [], inverse: [] };
  const point = pin(middle(d));
  let x = start.slice(), inverse: number[][] = [];
  for (let pass = 0; pass < 14; pass++) {
    const f = evaluateGraph(g, point, pin(x), true).residual;
    inverse = invert(f.map(r => x.map((_, i) => midpoint3(r.j[i] ?? [0, 0]))));
    const delta = inverse.map(row => row.reduce((s, v, k) => s + v * midpoint3(entry(f, k).v), 0));
    x = x.map((v, i) => v - entry(delta, i));
    if (delta.every((v, i) => Math.abs(v) < 1e-11 * (1 + Math.abs(entry(x, i))))) break;
  }
  let radii = x.map(v => 1e-10 * (Math.abs(v) + 1));
  for (let pass = 0; pass < 8; pass++) {
    const box = x.map((v, i): Band => {
      const radius = entry(radii, i);
      return [v - radius, v + radius];
    });
    const trial = krawczyk3(g, d, { box, inverse });
    if (trial.contracts) return { box, inverse };
    radii = trial.image.map(([l, h], i) => {
      const value = entry(x, i);
      return Math.max(entry(radii, i), 1.35 * Math.max(value - l, h - value));
    });
  }
  return null;
}
const axes: Triple[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const vec = (a: readonly number[]): Triple => [entry(a, 0), entry(a, 1), entry(a, 2)];
const coordinates = [0, 1, 2] as const;
function centre(s: Shape3): Triple {
  if (s.kind === "cylinder") return [s.center[0], s.center[1], s.height ? midpoint3(s.height) : 0];
  if (s.kind === "box") return s.center;
  const v = s.kind === "capsule" ? [s.a, s.b] : s.vertices;
  return vec(coordinates.map(i => v.reduce((sum, x) => sum + x[i] / v.length, 0)));
}
/** Bounded probe points inside a shape, in its own frame: centre, then
 * eleven stations along a capsule axis or a hull's vertex centroids,
 * or half-way to each box face. At most 13 points per body. */
const STATIONS = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
function probes(s: Shape3): Triple[] {
  if (s.kind === "capsule") return STATIONS.map(f => vec(coordinates.map(k => s.a[k] + f * (s.b[k] - s.a[k]))));
  if (s.kind === "box") return [s.center, ...coordinates.flatMap(k => [-0.5, 0.5].map(f =>
    vec(s.center.map((x, j) => j === k ? x + f * s.half[k] : x))))];
  if (s.kind === "hull") {
    const c = centre(s);
    return [c, ...s.vertices.slice(0, 12).map(v => vec(coordinates.map(k => (v[k] + c[k]) / 2)))];
  }
  return [centre(s)];
}
type Vec = readonly number[];
const dot = (a: Triple, b: Triple) => coordinates.reduce<number>((s, k) => s + a[k] * b[k], 0);
/** Not Math.hypot: its last digits differ between JavaScript engines, and these points are stored. */
const norm = (a: Vec) => Math.sqrt(a.reduce((s, x) => s + x * x, 0));
const plus = (a: Triple, b: Triple, f = 1): Triple => [a[0] + f * b[0], a[1] + f * b[1], a[2] + f * b[2]];
/** How far `v` is inside a shape (negative outside), and the direction in which that grows fastest. */
function depthIn(s: Exclude<Shape3, { kind: "hull" }>, v: Triple): { value: number; up: Triple } {
  let value = Infinity, up: Triple = [0, 0, 0];
  const wall = (gap: number, inward: Triple) => { if (gap < value) { value = gap; up = inward; } };
  const slab = (n: Triple, middle: number, half: number) => { const x = dot(n, v) - middle; wall(half - Math.abs(x), plus([0, 0, 0], n, x > 0 ? -1 : 1)); };
  const round = (core: Triple, radius: number) => { const o = plus(core, v, -1), n = norm(o); wall(radius - n, plus([0, 0, 0], o, 1 / (n || 1))); };
  if (s.kind === "box") for (const n of axes) slab(n, dot(n, s.center), dot(n, s.half));
  else if (s.kind === "cylinder") {
    round([s.center[0], s.center[1], v[2]], s.radius);
    if (s.height) slab([0, 0, 1], midpoint3(s.height), (s.height[1] - s.height[0]) / 2);
  } else {
    const u = plus(s.b, s.a, -1), t = dot(u, plus(v, s.a, -1)) / (dot(u, u) || 1);
    round(plus(s.a, u, Math.min(1, Math.max(0, t))), s.radius);
  }
  return { value, up };
}
/** Radius of a ball about `centre(s)` that holds the shape. */
function reach(s: Shape3): number {
  if (s.kind === "box") return norm(s.half);
  if (s.kind === "cylinder") return s.height ? norm([s.radius, (s.height[1] - s.height[0]) / 2]) : Infinity;
  return s.kind === "capsule" ? s.radius + norm(plus(s.b, s.a, -1)) / 2 : Infinity;
}
/** Close to the deepest point shared by two shapes, in body a's frame. Null if none was found, or
 * if either is a hull or both are endless cylinders: those keep their probe points. For overlaps the probe points miss: a wide thin panel clipping a small block, a corner just inside one.
 * `rows` and `cols` turn body b's frame into a's and back; `shift` is b's origin in a's frame.
 * Depth inside both is concave, so an ellipsoid that starts around the smaller and drops the half that
 * cannot be deeper closes in on the maximum (the ellipsoid method with deep cuts, three dimensions).
 * It stops within a quarter of the deepest, or once nothing deeper than 0.1 micrometre is left, which is where
 * bodies that only touch end up. 160 steps is a safety limit. A guess is never evidence. */
function deepest(a: Shape3, b: Shape3, rows: readonly Triple[], cols: readonly Triple[], shift: Triple): Triple | null {
  const size = Math.min(reach(a), reach(b));
  if (a.kind === "hull" || b.kind === "hull" || size === Infinity) return null;
  const turn = (by: readonly Triple[], v: Triple) => vec(by.map(row => dot(row, v)));
  let at = reach(a) === size ? centre(a) : plus(turn(rows, centre(b)), shift);
  let best: Triple | null = null, most = 0, ball = axes.map(n => plus([0, 0, 0], n, size * size));
  for (let step = 0; step < 160; step++) {
    const inA = depthIn(a, at), inB = depthIn(b, turn(cols, plus(at, shift, -1)));
    const value = Math.min(inA.value, inB.value), up = inA.value <= inB.value ? inA.up : turn(rows, inB.up);
    if (value > most) { most = value; best = at; }
    const pull = turn(ball, up), gain = Math.sqrt(Math.max(0, dot(pull, up))); // nothing left is deeper than value + gain
    const cut = (most - value) / gain;
    if (!(value + gain > Math.max(1.25 * most, 1e-7)) || !(cut < 1)) break;
    at = plus(at, pull, (1 + 3 * cut) / 4 / gain);
    const c = (1 + 3 * cut) / (2 * (1 + cut)) / (gain * gain), f = 9 / 8 * (1 - cut * cut);
    ball = ball.map((row, i) => plus([0, 0, 0], plus(row, pull, -c * entry(pull, i)), f));
  }
  return best;
}
function planes(g: JointGraph, state: ReturnType<typeof evaluateGraph>, cert: Inclusion3) {
  const normals: (Triple | null)[] = [];
  const leaf: Leaf3 = { inclusion: cert, planes: normals };
  let unresolved = false;
  for (let i = 0; i < g.pairs.length; i++) {
    const pair = pairGeometry(g, state, i);
    if (!pair) { normals.push(null); continue; }
    const r = pair.rotation.map(row => vec(middle(row))), shift = vec(pair.offset.map(midpoint3));
    const toA = (w: Triple) => vec(r.map((row, k) =>
      coordinates.reduce<number>((s, j) => s + row[j] * w[j], entry(shift, k))));
    const u = centre(pair.a), b = toA(centre(pair.b));
    const delta = vec(coordinates.map(j => b[j] - u[j]));
    const cols = coordinates.map(j => vec(r.map(row => row[j])));
    // Along a leaning cylinder the reader's length of a direction can round to just below zero, and it throws.
    // That direction proves nothing. It must not cost the leaf its other pairs.
    const separates = (n: Triple) => { try { return pair.separates(n); } catch { return false; } };
    const normal = [...axes, delta, ...cols].find(separates) ??
      cols.flatMap(c => axes.map((_, j) => vec(c.map((_, k) =>
        k === j ? 0 : (k === (j + 1) % 3 ? -1 : 1) * entry(c, 3 - k - j))))).find(separates);
    normals.push(normal ?? null);
    if (normal) continue;
    unresolved = true;
    if (leaf.contact) continue; // One witnessed contact settles the leaf.
    // Candidate contact points, all in body a's frame. The reader re-checks
    // any point strictly inside both bodies; a candidate is never evidence.
    // The centre line alone misses offset overlaps (a bent tail beside a
    // column), so also try each body's own probe points.
    const tries = [
      ...[0, 1, 0.5, 0.25, 0.75].map(f => vec(coordinates.map(k => u[k] + f * delta[k]))),
      ...probes(pair.a), ...probes(pair.b).map(toA),
    ];
    let point = tries.find(pair.penetrates);
    if (!point && !g.pairs[i]?.some(k => g.bodies[k]?.envelopeOnly)) { // the reader never takes a hit on an envelope
      const guess = deepest(pair.a, pair.b, r, cols, shift);
      if (guess && pair.penetrates(guess)) point = guess;
    }
    if (point) leaf.contact = { pair: i, point };
  }
  return { leaf, unresolved };
}
/** The reader takes no hit or failed row from a leaf where a guard is undecided. The quick search stops at such a leaf
 * anyway: splitting can't decide a guard that rests exactly at its limit, and would spend every leaf there. If the
 * answer is then not_proven, one patient search splits those leaves too. */
function candidate(q: GraphRequest, route: readonly Segment3[], knots: Map<number, Set<number>>, patient = false): GraphWitness {
  const g = q.graph, roots = graphRoute(q, route);
  let left = g.maxLeaves - roots.length, start = middle(g.seed), stoppedOnGuard = false;
  function walk(box: Box, seg: number, depth: number): GraphTree {
    const d = graphDomain(q, route, seg, box);
    let leaf: Leaf3 = { inclusion: null, planes: [] };
    let axis = -1, cut = 0, score = 0;
    if (q.motion.kind === "box") for (const [i, list] of knots) for (const t of list) {
      const [lo, hi] = entry(box, i);
      if (lo < t && t < hi) { axis = i; cut = t; score = Infinity; }
    }
    if (axis < 0) {
      try {
        const cert = propose(g, d, start);
        if (cert) {
          const image = krawczyk3(g, d, cert).image;
          const state = evaluateGraph(g, d, image);
          const pairs = planes(g, state, cert);
          leaf = pairs.leaf;
          let clear = true, fail = false, open = false, never = false;
          const guards = new Set(g.guards);
          for (const row of [...g.guards ?? [], ...g.rows, ...g.hooks?.require ?? []]) {
            const [l, h] = state.expr(row.value).v, t = row.limit;
            if (!Number.isFinite(l) || !Number.isFinite(h)) throw Error("reading overflow");
            const ok = row.relation === ">" ? l > t : row.relation === ">=" ? l >= t : h <= t;
            const bad = row.relation === ">" ? h <= t : row.relation === ">=" ? h < t : l > t;
            if (!ok) clear = false;
            if (bad) fail = true;
            if (guards.has(row)) { if (bad) never = true; else if (!ok) open = true; }
          }
          if (never) open = false; // A guard that fails on the whole leaf fails on every part of it.
          if (!open && !depth && !g.seed.length && q.motion.kind === "box" && pairs.unresolved && !leaf.contact) {
            // A single pin can settle a large explicit box. Search a fixed
            // low-discrepancy sequence, then recheck actual strict interior.
            for (let k = 1; k <= 48; k++) {
              const at = d.map(([a, b], i) => {
                const base = entry([2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37], i);
                let n = k, t = 0, step = 1 / base;
                while (n) { t += n % base * step; step /= base; n = Math.floor(n / base); }
                return Math.min(b, Math.max(a, a * (1 - t) + b * t));
              });
              const point = planes(g, evaluateGraph(g, pin(at), []), cert).leaf.contact;
              if (point) { leaf.contact = { ...point, pin: at }; break; }
            }
          }
          const done = (clear && !pairs.unresolved) || fail || leaf.contact;
          if (done && open) stoppedOnGuard = true;
          if (done && !(open && patient)) {
            start = middle(image);
            return leaf;
          }
        }
      } catch (e) {
        // Fail closed: an unresolved leaf. Keep the first line of the cause for the caller.
        const message = String(e instanceof Error ? e.message : e).slice(0, 200);
        const newline = message.indexOf("\n");
        const reason = newline < 0 ? message : message.slice(0, newline);
        const failed: Leaf3 & { reason: string } = { inclusion: null, planes: [], reason };
        leaf = failed;
      }
    }
    if (depth >= g.maxDepth || left === 0) return leaf;
    box.forEach(([lo, hi], i) => {
      const v = entry(entry(roots, seg), i), weight = (hi - lo) / (v[1] - v[0]), mid = midpoint3([lo, hi]);
      if (weight > score && lo < mid && mid < hi) { score = weight; axis = i; cut = mid; }
    });
    if (axis < 0) return leaf;
    left--;
    const [a, b] = graphSplit(box, axis, cut);
    return { split: axis, cut, left: walk(a, seg, depth + 1), right: walk(b, seg, depth + 1) };
  }
  const proof = roots.map((box, seg) => walk(box, seg, 0));
  const summary = replayGraph(q, route, proof);
  if (!patient && stoppedOnGuard && summary.verdict === "not_proven") {
    const again = candidate(q, route, knots, true);
    if (again.summary.verdict !== "not_proven") return again;
  }
  return { schema: "mutiny.spatial/3", kind: "joint-graph", request: q, route, proof, summary };
}

export function solveGraph(question: GraphRequest): GraphWitness {
  // Own a copy: the witness must keep the question it answered even if the
  // caller edits its request object afterwards.
  const request = snapshotGraphRequest(question);
  const knots = graphGrammar(request.graph), m = request.motion;
  if (m.kind !== "reach") return candidate(request, m.kind === "box" ? [] : m.segments, knots);
  const straight = candidate(request, [[m.from, m.to]], knots);
  if (straight.summary.verdict !== "not_proven" || request.graph.maxLeaves < 3) return straight;
  // Bounded, deterministic dogleg search. The search order uses inexpensive
  // point probes, never as evidence. Only a replayed corridor can succeed.
  const g = request.graph, n = g.drivers.length;
  const options: { route: Segment3[]; score: number }[] = [];
  for (let j = 0; j < m.attempts; j++) {
    const axis = Math.floor(j / 2) % n, level = Math.floor(j / (2 * n));
    const [lo, hi] = entry(g.drivers, axis).range;
    const r = entry(m.tube, axis), fraction = entry([0.15, 0.04, 0.30, 0.45, 0.01], level % 5);
    const shift = r + (hi - lo - 2 * r) * fraction, setting = j % 2 === 0 ? hi - shift : lo + shift;
    if (!(lo + r < setting && setting < hi - r)) continue;
    const bend = (v: readonly number[]) => v.map((x, i) => i === axis ? setting : x);
    const a = bend(m.from), b = bend(m.to);
    if (a.every((v, i) => v === b[i])) continue;
    const route: [readonly number[], readonly number[]][] = [[m.from, a], [a, b], [b, m.to]];
    let score = 0;
    for (const [l, h] of route) {
      const diff = h.map((v, i) => v - entry(l, i));
      score += Math.hypot(...diff);
      if (g.seed.length) continue;
      for (const t of [0.25, 0.5, 0.75]) {
        try {
          const probe = pin(diff.map((v, i) => entry(l, i) + v * t));
          const state = evaluateGraph(g, probe, []);
          if (planes(g, state, { box: [], inverse: [] }).unresolved) score += 1e6;
        } catch { score += 1e6; }
      }
    }
    options.push({ route, score });
    if (level >= 5) break;
  }
  for (const { route } of options.sort((a, b) => a.score - b.score)) {
    const proof = candidate(request, route, knots);
    if (proof.summary.verdict !== "not_proven") return proof;
  }
  return straight;
}

/** Animation only. Evaluate the route or a diagonal through a driver box,
 * then refine the stored assembly enclosure at the displayed setting.
 * A sample is never evidence for the verdict. */
export function sampleGraph(w: GraphWitness, t: number) {
  return graphSampler(w)(t);
}

/** Replay once per animation and keep the snapshot private between frames. */
export function graphSampler(input: GraphWitness) {
  const w = graphForDisplay(input);
  return (t: number) => samplePose(w, t);
}

function samplePose(w: GraphWitness, t: number) {
  const g = w.request.graph, path = w.route.length !== 0;
  if (typeof t !== "number" || !(0 <= t && t <= 1)) throw Error("sample time");
  const segment = path ? Math.min(w.route.length - 1, Math.floor(t * w.route.length)) : 0;
  const u = path ? t * w.route.length - segment : t;
  let values = g.drivers.map(({ range: [a, b] }) => (1 - u) * a + u * b);
  if (path) {
    let controls = entry(w.route, segment).map(v => v.slice());
    while (controls.length > 1) controls = controls.slice(1).map((v, i) => {
      const previous = entry(controls, i);
      return v.map((x, k) => (1 - u) * entry(previous, k) + u * x);
    });
    values = entry(controls, 0);
  }
  const count = (tree: GraphTree): number => "split" in tree ? count(tree.left) + count(tree.right) : 1;
  let ordinal = w.proof.slice(0, segment).reduce((n, tree) => n + count(tree), 0), leaf = entry(w.proof, segment);
  while ("split" in leaf) {
    if ((path ? u : entry(values, leaf.split)) <= leaf.cut) leaf = leaf.left;
    else { ordinal += count(leaf.left); leaf = leaf.right; }
  }
  const known = ordinal < w.summary.prefix;
  let origins: number[][] = [];
  try {
    let x = leaf.inclusion?.box ?? g.seed, cert = leaf.inclusion;
    const d = pin(values);
    if (!cert && x.length) return { drivers: values, origins, known: false };
    for (let i = 0; cert && x.length && i < 5; i++) {
      const k = krawczyk3(g, d, cert);
      if (!k.contracts) break;
      x = k.image;
      cert = { ...cert, box: x };
    }
    origins = evaluateGraph(g, d, x).frames.map(f => f.t.map(v => midpoint3(v.v)));
  } catch { return { drivers: values, origins, known: false }; }
  return { drivers: values, origins, known };
}
