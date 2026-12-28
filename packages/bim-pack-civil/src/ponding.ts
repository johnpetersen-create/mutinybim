/** Piecewise-planar drafting check, millimetres and explicit mm²/mm³. No hydraulic certification. */
export interface PondingPoint {
  x: number;
  y: number;
  z: number;
}

export interface PondingXY {
  x: number;
  y: number;
}

export interface PondingFace {
  a: number;
  b: number;
  c: number;
}

export interface PondingInlet extends PondingXY {
  id: string;
  rimMm: number | null;
}

export interface PondingBasin {
  id: string;
  outline: readonly PondingXY[];
}

export interface PondingInput {
  points: readonly PondingPoint[];
  faces: readonly PondingFace[];
  inlets?: readonly PondingInlet[];
  basins?: readonly PondingBasin[];
  thresholdMm?: number;
}

export interface PondingOutlet extends PondingPoint {
  kind: 'edge' | 'inlet';
  id: string;
}

export interface PondingPocket {
  id: string;
  lowPoint: PondingPoint;
  /** One deterministic representative outlet, not a claim that the control is unique. */
  spill: PondingOutlet;
  /** Position of controlling terrain saddle, or inlet at rim if rim controls. */
  spillPoint: PondingPoint;
  spillMm: number;
  depthMm: number;
  areaMm2: number;
  volumeMm3: number;
  classification: 'ponding' | 'intended-basin' | 'below-threshold' | 'not-proven';
  /** Legacy representative: first supplied fully covering outline; not exclusive ownership. */
  basinId?: string;
  /** Sorted distinct IDs of all fully covering valid design basin outlines. Count the pocket once. */
  coveringBasinIds?: string[];
  unknownReasons?: string[];
  /** Convex, non-overlapping pieces of the footprint (not a dissolved outline). */
  footprint: PondingXY[][];
}

export interface PondingResult {
  status: 'ok' | 'not-proven';
  reason?: string;
  thresholdMm: number;
  pockets: PondingPocket[];
  outlets: PondingOutlet[];
  excludedChecks: string[];
}
type Tri = [number, number, number];
type Edge = {
  a: number;
  b: number;
  faces: number[];
};
type Seed = {
  i: number;
  h: number;
  outlet: PondingOutlet;
};
const DEFAULT_THRESHOLD = 25;
export const PONDING_EXCLUDED = ['Curbs, walls, buildings and other non-terrain geometry were not checked.',
  'Water leaving the modeled surface is not a verified downstream drainage route.',
  'Rainfall, hydraulic capacity and soil infiltration were not checked.'];

function at<T>(a: ArrayLike<T>, i: number): T {
  const v = a[i];
  if (v === undefined) throw new Error('Invalid terrain index.');
  return v;
}

function finite(p: PondingXY): boolean { return Number.isFinite(p.x) && Number.isFinite(p.y); }

function same(a: PondingXY, b: PondingXY): boolean { return a.x === b.x && a.y === b.y; }

function cross(a: PondingXY, b: PondingXY, c: PondingXY): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

// IEEE-754 exact dyadic fallback for determinant cancellation. Ordinary
// well-separated orientations and axis-aligned collinear edges stay cheap.
type Dyad = {
  n: bigint;
  e: number;
};
const bits = new DataView(new ArrayBuffer(8));

function dyad(x: number): Dyad {
  bits.setFloat64(0, x);
  const b = bits.getBigUint64(0), ex = Number((b >> 52n) & 2047n);
  const m = (b & ((1n << 52n) - 1n)) + (ex ? 1n << 52n : 0n);
  return { n: (b >> 63n) ? -m : m, e: ex ? ex - 1075 : -1074 };
}

function minus(a: Dyad, b: Dyad): Dyad {
  const e = Math.min(a.e, b.e);
  return { n: (a.n << BigInt(a.e - e)) - (b.n << BigInt(b.e - e)), e };
}

function times(a: Dyad, b: Dyad): Dyad { return { n: a.n * b.n, e: a.e + b.e }; }

function exactCross(a: PondingXY, b: PondingXY, c: PondingXY): Dyad {
  const ax = dyad(a.x), ay = dyad(a.y), bx = dyad(b.x), by = dyad(b.y), cx = dyad(c.x), cy = dyad(c.y);
  return minus(times(minus(bx, ax), minus(cy, ay)), times(minus(by, ay), minus(cx, ax)));
}

function plus(a: Dyad, b: Dyad): Dyad { return minus(a, { n: -b.n, e: b.e }); }

function quotient(a: Dyad, b: Dyad): number {
  if (!b.n) throw new Error('Unusable inlet interpolation.');
  if (!a.n) return 0;
  // Scale the integer significands before Number conversion, avoiding overflow for
  // binary fractions. Retain 60 leading bits; final arithmetic rounds to double.
  const scale = (d: Dyad) => {
    const n = d.n < 0n ? -d.n : d.n, shift = Math.max(0, n.toString(2).length - 60);
    return { m: Number(n >> BigInt(shift)) * (d.n < 0n ? -1 : 1), e: d.e + shift };
  };
  const x = scale(a), y = scale(b);
  return x.m / y.m * 2 ** (x.e - y.e);
}

function sign(a: PondingXY, b: PondingXY, c: PondingXY): number {
  if (same(a, b) || same(a, c) || same(b, c) || (a.x === b.x && b.x === c.x) || (a.y === b.y && b.y === c.y)) return 0;
  const l = (b.x - a.x) * (c.y - a.y), r = (b.y - a.y) * (c.x - a.x), d = l - r;
  if (!Number.isFinite(d)) throw new Error('Coordinate precision insufficient for terrain topology.');
  if (Math.abs(d) > 8 * Number.EPSILON * (Math.abs(l) + Math.abs(r))) return Math.sign(d);
  // Exact integer products make their sign unambiguous, even when equal.
  if ([a.x, a.y, b.x, b.y, c.x, c.y].every(Number.isSafeInteger) &&
    [b.x - a.x, b.y - a.y, c.x - a.x, c.y - a.y, l, r].every(Number.isSafeInteger))
    return Math.sign(d);
  const exact = exactCross(a, b, c).n;
  return exact > 0n ? 1 : exact < 0n ? -1 : 0;
}

function on(a: PondingXY, b: PondingXY, p: PondingXY): boolean {
  return sign(a, b, p) === 0 && Math.min(a.x, b.x) <= p.x && p.x <= Math.max(a.x, b.x) &&
    Math.min(a.y, b.y) <= p.y && p.y <= Math.max(a.y, b.y);
}

function segmentIntersects(a: PondingXY, b: PondingXY, c: PondingXY, d: PondingXY): boolean {
  const x = sign(a, b, c), y = sign(a, b, d), z = sign(c, d, a), w = sign(c, d, b);
  return (x * y < 0 && z * w < 0) || (x === 0 && on(a, b, c)) || (y === 0 && on(a, b, d)) ||
    (z === 0 && on(c, d, a)) || (w === 0 && on(c, d, b));
}

function insideTri(p: PondingXY, a: PondingXY, b: PondingXY, c: PondingXY, strict = false): boolean {
  const x = sign(a, b, p), y = sign(b, c, p), z = sign(c, a, p);
  return strict ? x > 0 && y > 0 && z > 0 : x >= 0 && y >= 0 && z >= 0;
}

function key(a: number, b: number): string { return a < b ? `${a}:${b}` : `${b}:${a}`; }

function pointKey(p: PondingXY): string { return `${p.x},${p.y}`; }

function bounds(pts: readonly PondingXY[]) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  return { minX, maxX, minY, maxY };
}

function triangleEdges(t: Tri): [number, number][] { return [[at(t, 0), at(t, 1)], [at(t, 1), at(t, 2)], [at(t, 2), at(t, 0)]]; }

function badIntersection(p: PondingPoint[], t: Tri, u: Tri): boolean {
  const shared = t.filter(i => u.includes(i));
  if (shared.length === 2) {
    const a = at(shared, 0), b = at(shared, 1), q = t.find(i => !shared.includes(i)), r = u.find(i => !shared.includes(i));
    if (q === undefined || r === undefined) throw new Error('Invalid shared edge.');
    return sign(at(p, a), at(p, b), at(p, q)) === sign(at(p, a), at(p, b), at(p, r));
  }
  for (const i of t)
    if (!u.includes(i) && insideTri(at(p, i), at(p, at(u, 0)), at(p, at(u, 1)), at(p, at(u, 2)), true)) return true;
  for (const i of u)
    if (!t.includes(i) && insideTri(at(p, i), at(p, at(t, 0)), at(p, at(t, 1)), at(p, at(t, 2)), true)) return true;
  for (const [a, b] of triangleEdges(t))
    for (const [c, d] of triangleEdges(u)) {
      if (!segmentIntersects(at(p, a), at(p, b), at(p, c), at(p, d))) continue;
      const common = [a, b].filter(i => i === c || i === d);
      if (common.length === 0) return true;
      const o = at(common, 0), v = a === o ? b : a, w = c === o ? d : c;
      // A shared endpoint is legitimate unless collinear edges overlap past it.
      if (on(at(p, o), at(p, v), at(p, w)) || on(at(p, o), at(p, w), at(p, v))) return true;
    }
  return false;
}

function verifyIntersections(p: PondingPoint[], ts: Tri[]): void {
  const box = bounds(p), n = Math.max(1, Math.ceil(Math.sqrt(ts.length / 2)));
  const sx = (box.maxX - box.minX) / n, sy = (box.maxY - box.minY) / n;
  if (!(sx > 0 && sy > 0 && Number.isFinite(sx) && Number.isFinite(sy))) throw new Error('Unusable surface bounds.');
  const bins = new Map<number, number[]>(), seen = new Int32Array(ts.length);
  const boxes = ts.map(t => bounds(t.map(j => at(p, j))));
  let memberships = 0, comparisons = 0;
  for (let i = 0; i < ts.length; i++) {
    const b = at(boxes, i);
    const x0 = Math.max(0, Math.min(n - 1, Math.floor((b.minX - box.minX) / sx))), x1 = Math.max(0, Math.min(n - 1, Math.floor((b.maxX - box.minX) / sx)));
    const y0 = Math.max(0, Math.min(n - 1, Math.floor((b.minY - box.minY) / sy))), y1 = Math.max(0, Math.min(n - 1, Math.floor((b.maxY - box.minY) / sy)));
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++) {
        if (++memberships > Math.max(1000000, ts.length * 100))
          throw new Error('Triangle intersection validation exceeded its coverage budget.');
        const k = y * n + x, bin = bins.get(k);
        if (bin) {
          for (const j of bin) {
            if (at(seen, j) === i + 1) continue;
            seen[j] = i + 1;
            if (++comparisons > Math.max(1000000, ts.length * 120))
              throw new Error('Triangle intersection validation exceeded its pair budget.');
            const q = at(boxes, j);
            if (b.maxX < q.minX || q.maxX < b.minX || b.maxY < q.minY || q.maxY < b.minY) continue;
            if (badIntersection(p, at(ts, i), at(ts, j))) throw new Error('Faces overlap, cross or meet at an unsplit edge.');
          }
          bin.push(i);
        }
        else
          bins.set(k, [i]);
      }
  }
}

function topology(p: PondingPoint[], ts: Tri[]) {
  const edges = new Map<string, Edge>(), used = new Uint8Array(p.length);
  for (let i = 0; i < ts.length; i++)
    for (const [a, b] of triangleEdges(at(ts, i))) {
      used[a] = 1;
      used[b] = 1;
      const k = key(a, b), old = edges.get(k);
      if (old) {
        old.faces.push(i);
        if (old.faces.length > 2) throw new Error('Non-manifold surface edge.');
      }
      else
        edges.set(k, { a, b, faces: [i] });
    }
  if (used.some(x => !x)) throw new Error('Unused terrain point.');
  const adj: number[][] = Array.from({ length: p.length }, () => []);
  const faceAdj: number[][] = Array.from({ length: ts.length }, () => []);
  const boundary = new Map<number, number[]>();
  for (const e of edges.values()) {
    at(adj, e.a).push(e.b);
    at(adj, e.b).push(e.a);
    if (e.faces.length === 2) {
      const a = at(e.faces, 0), b = at(e.faces, 1);
      at(faceAdj, a).push(b);
      at(faceAdj, b).push(a);
    }
    else {
      for (const [a, b] of [[e.a, e.b], [e.b, e.a]] as [number, number][]) {
        const row = boundary.get(a) || [];
        row.push(b);
        boundary.set(a, row);
      }
    }
  }
  const visit = new Uint8Array(ts.length), todo = [0];
  visit[0] = 1;
  for (let i = 0; i < todo.length; i++)
    for (const j of at(faceAdj, at(todo, i)))
      if (!at(visit, j)) {
        visit[j] = 1;
        todo.push(j);
      }
  if (todo.length !== ts.length) throw new Error('Surface has disconnected face components.');
  for (const v of boundary.values())
    if (v.length !== 2) throw new Error('Boundary is not a simple manifold loop.');
  const loops: number[][] = [], seen = new Set<number>();
  for (const start of boundary.keys()) {
    if (seen.has(start)) continue;
    let prev = -1, now = start;
    const loop: number[] = [];
    do {
      if (seen.has(now)) throw new Error('Self-touching surface boundary.');
      seen.add(now);
      loop.push(now);
      const ns = boundary.get(now);
      if (!ns) throw new Error('Incomplete boundary loop.');
      const next = at(ns, 0) === prev ? at(ns, 1) : at(ns, 0);
      prev = now;
      now = next;
    } while (now !== start);
    if (loop.length < 3) throw new Error('Degenerate surface boundary.');
    loops.push(loop);
  }
  if (!loops.length) throw new Error('No outer terrain boundary.');
  const loopArea = (loop: number[]) => {
    const a = at(p, at(loop, 0));
    let s = 0;
    for (let i = 1; i + 1 < loop.length; i++) s += cross(a, at(p, at(loop, i)), at(p, at(loop, i + 1)));
    return Math.abs(s);
  };
  loops.sort((a, b) => loopArea(b) - loopArea(a));
  return { adj, outer: at(loops, 0), holes: loops.slice(1) };
}

function splitInlet(p: PondingPoint[], ts: Tri[], inlet: PondingInlet): number | null {
  const old = p.findIndex(v => same(v, inlet));
  if (old >= 0) return old;
  let containing = -1, edge: [number, number] | null = null;
  for (let j = 0; j < ts.length; j++) {
    const t = at(ts, j), a = at(p, at(t, 0)), b = at(p, at(t, 1)), c = at(p, at(t, 2));
    if (!insideTri(inlet, a, b, c)) continue;
    containing = j;
    for (const [u, v] of triangleEdges(t))
      if (on(at(p, u), at(p, v), inlet)) {
        edge = [u, v];
        break;
      }
    break;
  }
  if (containing < 0) return null;
  const t = at(ts, containing), a = at(p, at(t, 0)), b = at(p, at(t, 1)), c = at(p, at(t, 2));
  // Exact binary-rational weighted sum before final floating quotient. This avoids
  // order-sensitive cancellation at a rim exactly on the controlling spill.
  const weighted = plus(plus(times(exactCross(inlet, b, c), dyad(a.z)), times(exactCross(a, inlet, c), dyad(b.z))), times(exactCross(a, b, inlet), dyad(c.z)));
  const ground = quotient(weighted, exactCross(a, b, c));
  if (!Number.isFinite(ground)) throw new Error('Unusable inlet interpolation.');
  const i = p.length;
  p.push({ x: inlet.x, y: inlet.y, z: ground });
  const orient = (a: number, b: number, c: number): Tri => sign(at(p, a), at(p, b), at(p, c)) > 0 ? [a, b, c] : [a, c, b];
  if (edge) {
    const [m, n] = edge;
    // Both incident faces must be split at precisely the same new point.
    for (let j = ts.length - 1; j >= 0; j--)
      if (at(ts, j).includes(m) && at(ts, j).includes(n)) {
        const o = at(ts, j).find(k => k !== m && k !== n);
        if (o === undefined) throw new Error('Invalid inlet edge split.');
        ts[j] = orient(m, i, o);
        ts.push(orient(i, n, o));
      }
  }
  else {
    ts[containing] = orient(at(t, 0), at(t, 1), i);
    ts.push(orient(at(t, 1), at(t, 2), i), orient(at(t, 2), at(t, 0), i));
  }
  return i;
}

// Coordinates, never input indices, decide traversal order at an exact tie.
function compareXY(a: PondingXY, b: PondingXY): number {
  return a.x - b.x || a.y - b.y;
}

class MinHeap {
  private readonly points: readonly PondingPoint[];
  constructor(points: readonly PondingPoint[]) { this.points = points; }
  private compare(a: { i: number; h: number }, b: { i: number; h: number }): number {
    return a.h - b.h || compareXY(at(this.points, a.i), at(this.points, b.i));
  }
  private a: {
    i: number;
    h: number;
  }[] = [];
  push(v: {
    i: number;
    h: number;
  }) {
    let k = this.a.length;
    this.a.push(v);
    while (k) {
      const q = (k - 1) >> 1;
      if (this.compare(at(this.a, q), v) <= 0) break;
      this.a[k] = at(this.a, q);
      k = q;
    }
    this.a[k] = v;
  }
  pop() {
    const v = at(this.a, 0);
    const last = this.a.pop();
    if (!last || this.a.length === 0) return v;
    let k = 0;
    while (k * 2 + 1 < this.a.length) {
      let q = k * 2 + 1;
      if (q + 1 < this.a.length && this.compare(at(this.a, q + 1), at(this.a, q)) < 0)
        q++;
      if (this.compare(at(this.a, q), last) >= 0) break;
      this.a[k] = at(this.a, q);
      k = q;
    }
    this.a[k] = last;
    return v;
  }
  get size() { return this.a.length; }
}

function flood(p: PondingPoint[], adj: number[][], seeds: Seed[]) {
  const height = new Float64Array(p.length).fill(Infinity), source = new Int32Array(p.length).fill(-1), saddle = new Int32Array(p.length).fill(-1);
  const heap = new MinHeap(p);
  for (let j = 0; j < seeds.length; j++) {
    const s = at(seeds, j);
    if (s.h < at(height, s.i)) {
      height[s.i] = s.h;
      source[s.i] = j;
      saddle[s.i] = s.i;
      heap.push({ i: s.i, h: s.h });
    } else if (s.h === at(height, s.i)) {
      // Multiple exact-level seeds on the same vertex: preserve edge-first
      // precedence, then use a stable outlet ID, not caller list order.
      const previous = at(seeds, at(source, s.i)).outlet;
      if (s.outlet.kind < previous.kind || (s.outlet.kind === previous.kind && s.outlet.id < previous.id))
        source[s.i] = j;
    }
  }
  while (heap.size) {
    const { i, h } = heap.pop();
    if (h !== at(height, i)) continue;
    for (const j of at(adj, i)) {
      const h2 = Math.max(h, at(p, j).z);
      if (h2 < at(height, j)) {
        height[j] = h2;
        source[j] = at(source, i);
        saddle[j] = at(p, j).z > h ? j : at(saddle, i);
        heap.push({ i: j, h: h2 });
      }
    }
  }
  return { height, source, saddle };
}

function clipTriangle(pts: PondingPoint[], level: number): PondingPoint[] {
  const poly: PondingPoint[] = [];
  for (let j = 0; j < pts.length; j++) {
    const a = at(pts, j), b = at(pts, (j + 1) % pts.length), ia = a.z <= level, ib = b.z <= level;
    if (ia)
      poly.push(a);
    if (ia !== ib) {
      const t = (level - a.z) / (b.z - a.z);
      const q = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y), z: level };
      if (!same(q, a) || !ia)
        poly.push(q);
    }
  }
  return poly.filter((v, i) => !same(v, at(poly, (i + poly.length - 1) % poly.length)));
}

function integrate(poly: PondingPoint[], level: number) {
  let area = 0, volume = 0;
  for (let i = 1; i + 1 < poly.length; i++) {
    const a = Math.abs(cross(at(poly, 0), at(poly, i), at(poly, i + 1))) / 2;
    area += a;
    volume += a * ((level - at(poly, 0).z) + (level - at(poly, i).z) + (level - at(poly, i + 1).z)) / 3;
  }
  return { area, volume };
}

// Winding test without computing a rounded ray intersection.
function inPoly(p: PondingXY, poly: readonly PondingXY[]): boolean {
  let inside = false;
  for (let i = 0; i < poly.length; i++) {
    const a = at(poly, i), b = at(poly, (i + 1) % poly.length);
    if (on(a, b, p)) return true;
    const s = sign(a, b, p);
    if ((a.y > p.y) !== (b.y > p.y) && ((b.y > a.y && s > 0) || (b.y < a.y && s < 0)))
      inside = !inside;
  }
  return inside;
}

function compareMid(a: number, b: number, c: number): number {
  const twice = plus(dyad(a), dyad(b)), d = minus(twice, times(dyad(c), { n: 2n, e: 0 })).n;
  return d > 0n ? 1 : d < 0n ? -1 : 0;
}

function inPolyMid(p: PondingXY, q: PondingXY, poly: readonly PondingXY[]): boolean {
  let inside = false;
  // Exact midpoint is represented by its endpoints, never rounded back onto a
  // 1-ULP sliver's boundary (or off a rotated coincident boundary).
  for (let i = 0; i < poly.length; i++) {
    const a = at(poly, i), b = at(poly, (i + 1) % poly.length);
    const y1 = compareMid(p.y, q.y, a.y), y2 = compareMid(p.y, q.y, b.y);
    const d = plus(exactCross(a, b, p), exactCross(a, b, q)).n, s = d > 0n ? 1 : d < 0n ? -1 : 0;
    if (s === 0 && compareMid(p.x, q.x, Math.min(a.x, b.x)) >= 0 && compareMid(p.x, q.x, Math.max(a.x, b.x)) <= 0 &&
      compareMid(p.y, q.y, Math.min(a.y, b.y)) >= 0 && compareMid(p.y, q.y, Math.max(a.y, b.y)) <= 0)
      return true;
    if ((y1 < 0) !== (y2 < 0) && ((b.y > a.y && s > 0) || (b.y < a.y && s < 0)))
      inside = !inside;
  }
  return inside;
}

function validBasin(poly: readonly PondingXY[]): boolean {
  if (poly.length < 3 || poly.length > 5000 || poly.some(v => !finite(v)) || new Set(poly.map(pointKey)).size !== poly.length) return false;
  let area = 0;
  for (let i = 1; i + 1 < poly.length; i++)
    area += cross(at(poly, 0), at(poly, i), at(poly, i + 1));
  if (!area) return false;
  for (let i = 0; i < poly.length; i++) {
    const a = at(poly, (i + poly.length - 1) % poly.length), b = at(poly, i), c = at(poly, (i + 1) % poly.length);
    if (on(a, b, c) || on(b, c, a)) return false;
  }
  for (let i = 0; i < poly.length; i++)
    for (let j = i + 2; j < poly.length; j++) {
      if (i === 0 && j === poly.length - 1) continue;
      if (segmentIntersects(at(poly, i), at(poly, (i + 1) % poly.length), at(poly, j), at(poly, (j + 1) % poly.length))) return false;
    }
  return true;
}

function covered(piece: readonly PondingXY[], poly: readonly PondingXY[]): boolean {
  // If a basin boundary enters a convex wet piece, some wet ground is outside.
  // This also catches a notch whose entrance is only one representable ULP wide.
  for (const v of poly)
    if (piece.every((a, i) => sign(a, at(piece, (i + 1) % piece.length), v) > 0)) return false;
  for (let i = 0; i < piece.length; i++) {
    const a = at(piece, i), b = at(piece, (i + 1) % piece.length);
    if (!inPoly(a, poly)) return false;
    const cuts = [a, b], dx = b.x - a.x, dy = b.y - a.y;
    for (let j = 0; j < poly.length; j++) {
      const c = at(poly, j), d = at(poly, (j + 1) % poly.length);
      if (sign(a, b, c) * sign(a, b, d) < 0 && sign(c, d, a) * sign(c, d, b) < 0) return false;
      if (on(a, b, c))
        cuts.push(c);
    }
    if (Math.abs(dx) > Math.abs(dy))
      cuts.sort((p, q) => p.x - q.x);
    else
      cuts.sort((p, q) => p.y - q.y);
    for (let j = 1; j < cuts.length; j++)
      if (!same(at(cuts, j), at(cuts, j - 1)) && !inPolyMid(at(cuts, j - 1), at(cuts, j), poly)) return false;
  }
  return true;
}

export function analyzePonding(input: PondingInput): PondingResult {
  const thresholdMm = input.thresholdMm ?? DEFAULT_THRESHOLD;
  const base = { thresholdMm, pockets: [] as PondingPocket[], outlets: [] as PondingOutlet[], excludedChecks: [...PONDING_EXCLUDED] };
  try {
    if (!Number.isFinite(thresholdMm) || thresholdMm < 0) throw new Error('Invalid reporting depth.');
    if (!input.points.length || !input.faces.length) throw new Error('Empty surface.');
    const p = input.points.map(v => ({ ...v })), pointIds = new Set<string>();
    for (const v of p) {
      if (!finite(v) || !Number.isFinite(v.z) || Math.max(Math.abs(v.x), Math.abs(v.y), Math.abs(v.z)) > 1e12)
        throw new Error('Non-finite or unsupported terrain coordinate.');
      const k = pointKey(v);
      if (pointIds.has(k)) throw new Error('Two terrain points share a plan position.');
      pointIds.add(k);
    }
    const faceIds = new Set<string>(), ts: Tri[] = [];
    for (const { a, b, c } of input.faces) {
      if ([a, b, c].some(i => !Number.isInteger(i) || i < 0 || i >= p.length) || a === b || b === c || a === c)
        throw new Error('Invalid face index.');
      const k = [a, b, c].sort((x, y) => x - y).join(':');
      if (faceIds.has(k)) throw new Error('Duplicate terrain face.');
      faceIds.add(k);
      const winding = sign(at(p, a), at(p, b), at(p, c));
      if (!winding || cross(at(p, a), at(p, b), at(p, c)) === 0) throw new Error('Degenerate or numerically unresolved terrain face.');
      ts.push(winding > 0 ? [a, b, c] : [a, c, b]);
    }
    verifyIntersections(p, ts);
    topology(p, ts);
    const inlets: {
      inlet: PondingInlet;
      i: number;
    }[] = [], ids = new Set<string>();
    for (const inlet of input.inlets ?? []) {
      if (!inlet.id || ids.has(inlet.id) || !finite(inlet) || (inlet.rimMm !== null && !Number.isFinite(inlet.rimMm)))
        throw new Error('Invalid or duplicate inlet.');
      ids.add(inlet.id);
      const i = splitInlet(p, ts, inlet);
      if (i !== null)
        inlets.push({ inlet, i });
    }
    const { adj, outer, holes } = topology(p, ts);
    const seeds: Seed[] = outer.map(i => ({ i, h: at(p, i).z, outlet: { kind: 'edge', id: `edge:${pointKey(at(p, i))}`, ...at(p, i) } }));
    const unknown: Seed[] = [];
    for (const { inlet, i } of inlets) {
      const ground = at(p, i);
      const seed: Seed = {
        i,
        h: inlet.rimMm === null ? ground.z : Math.max(inlet.rimMm, ground.z),
        outlet: { kind: 'inlet', id: inlet.id, x: ground.x, y: ground.y, z: inlet.rimMm ?? ground.z },
      };
      if (inlet.rimMm === null)
        unknown.push(seed);
      else
        seeds.push(seed);
    }
    for (let j = 0; j < holes.length; j++)
      for (const i of at(holes, j))
        unknown.push({ i, h: at(p, i).z, outlet: { kind: 'edge', id: `hole:${j + 1}`, ...at(p, i) } });
    const known = flood(p, adj, seeds), maybe = unknown.length ? flood(p, adj, unknown) : null;
    // Conservative numerical band only for uncertain outlets: equality within
    // representational rounding must never assert the pocket avoids a hole/rim.
    let zScale = 1;
    for (const v of p)
      zScale = Math.max(zScale, Math.abs(v.z));
    const uncertainBand = 32 * Number.EPSILON * zScale;
    const group = new Int32Array(p.length).fill(-1), components: number[][] = [];
    for (let i = 0; i < p.length; i++)
      if (at(group, i) < 0 && at(known.height, i) > at(p, i).z) {
        const g = components.length, a = [i];
        group[i] = g;
        for (let k = 0; k < a.length; k++)
          for (const j of at(adj, at(a, k)))
            if (at(group, j) < 0 && at(known.height, j) > at(p, j).z) {
              if (at(known.height, j) !== at(known.height, i)) throw new Error('Inconsistent wet component levels.');
              group[j] = g;
              a.push(j);
            }
        components.push(a);
      }
    const pockets: PondingPocket[] = components.map((vs, j) => {
      const low = vs.reduce((a, b) => {
        const u = at(p, a), v = at(p, b);
        return v.z < u.z || (v.z === u.z && compareXY(v, u) < 0) ? b : a;
      });
      const level = at(known.height, low), seed = at(seeds, at(known.source, low)), s = at(p, at(known.saddle, low));
      const unknownReasons: string[] = [];
      if (maybe && at(maybe.height, low) <= level + uncertainBand) {
        const u = at(unknown, at(maybe.source, low)).outlet;
        unknownReasons.push(u.kind === 'edge' ? 'Pocket reaches an inner surface hole.' : `Pocket reaches inlet ${u.id} with unknown rim.`);
      }
      const depthMm = level - at(p, low).z;
      return {
        id: `pocket:${j + 1}`,
        lowPoint: at(p, low),
        spill: seed.outlet,
        spillPoint: { ...s, z: level },
        spillMm: level,
        depthMm,
        areaMm2: 0,
        volumeMm3: 0,
        footprint: [],
        classification: unknownReasons.length ? 'not-proven' : depthMm > thresholdMm ? 'ponding' : 'below-threshold',
        ...(unknownReasons.length ? { unknownReasons } : {}),
      };
    });
    for (const t of ts) {
      const g = t.map(i => at(group, i)).find(j => j >= 0);
      if (g === undefined) continue;
      const pocket = at(pockets, g), poly = clipTriangle(t.map(i => at(p, i)), pocket.spillMm), m = integrate(poly, pocket.spillMm);
      if (m.area > 0) {
        pocket.areaMm2 += m.area;
        pocket.volumeMm3 += m.volume;
        pocket.footprint.push(poly.map(({ x, y }) => ({ x, y })));
      }
    }
    const basins = (input.basins ?? []).filter(b => b.id && validBasin(b.outline));
    for (const pocket of pockets) {
      if (!Number.isFinite(pocket.areaMm2) || !Number.isFinite(pocket.volumeMm3) || pocket.areaMm2 <= 0 || pocket.volumeMm3 <= 0)
        throw new Error('Numerically unresolved pocket integration.');
      if (pocket.classification === 'not-proven') continue;
      const covering = basins.filter(b => pocket.footprint.every(piece => covered(piece, b.outline)));
      if (covering.length) {
        pocket.classification = 'intended-basin';
        pocket.basinId = at(covering, 0).id;
        pocket.coveringBasinIds = [...new Set(covering.map(b => b.id))].sort();
      }
    }
    return { ...base, status: 'ok', pockets, outlets: seeds.map(s => s.outlet) };
  }
  catch (e) {
    return { ...base, status: 'not-proven', reason: e instanceof Error ? e.message : 'Invalid terrain.' };
  }
}

/** Positive plan-area overlap of two triangle inventories. A shared boundary alone
 * is not overlap. null is unresolved; never interpret it as disjoint. */

export function proposedSurfacesOverlap(a: PondingInput, b: PondingInput): boolean | null {
  try {
    const triangles = (input: PondingInput): PondingXY[][] => {
      if (!input.points.length || !input.faces.length || input.points.some(p => !finite(p))) throw new Error('Invalid inventory.');
      return input.faces.map(({ a, b, c }) => {
        const p = at(input.points, a), q = at(input.points, b), r = at(input.points, c);
        if (!p || !q || !r) throw new Error('Invalid face index.');
        const s = sign(p, q, r);
        if (!s) throw new Error('Degenerate face.');
        return s > 0 ? [p, q, r] : [p, r, q];
      });
    };
    const A = triangles(a), B = triangles(b), ba = bounds(a.points), bb = bounds(b.points);
    const disjoint = (a: ReturnType<typeof bounds>, b: ReturnType<typeof bounds>) => a.maxX <= b.minX || b.maxX <= a.minX || a.maxY <= b.minY || b.maxY <= a.minY;
    if (disjoint(ba, bb)) return false;
    const overlap = (a: PondingXY[], b: PondingXY[]) => {
      const separates = (a: PondingXY[], b: PondingXY[]) => a.some((p, i) => b.every(q => sign(p, at(a, (i + 1) % a.length), q) <= 0));
      return !separates(a, b) && !separates(b, a);
    };
    const n = Math.max(1, Math.ceil(Math.sqrt(A.length / 2))), sx = (ba.maxX - ba.minX) / n, sy = (ba.maxY - ba.minY) / n;
    if (!(sx > 0 && sy > 0 && Number.isFinite(sx) && Number.isFinite(sy))) return null;
    const ab = A.map(bounds), bins = new Map<number, number[]>(), seen = new Int32Array(A.length);
    const range = (v: number, lo: number, scale: number) => Math.max(0, Math.min(n - 1, Math.floor((v - lo) / scale)));
    const budget = Math.max(1000000, 120 * (A.length + B.length));
    let operations = 0;
    const eachBin = (box: ReturnType<typeof bounds>, fn: (k: number) => boolean) => {
      for (let y = range(box.minY, ba.minY, sy); y <= range(box.maxY, ba.minY, sy); y++)
        for (let x = range(box.minX, ba.minX, sx); x <= range(box.maxX, ba.minX, sx); x++) {
          if (++operations > budget) throw new Error('Overlap coverage budget exceeded.');
          if (fn(y * n + x)) return true;
        }
      return false;
    };
    for (let i = 0; i < A.length; i++)
      eachBin(at(ab, i), k => { const bin = bins.get(k); if (bin)
        bin.push(i);
      else
        bins.set(k, [i]); return false; });
    for (let i = 0; i < B.length; i++) {
      const box = bounds(at(B, i));
      if (disjoint(ba, box)) continue;
      if (eachBin(box, k => {
        for (const j of bins.get(k) ?? []) {
          if (at(seen, j) === i + 1) continue;
          seen[j] = i + 1;
          if (++operations > budget) throw new Error('Overlap pair budget exceeded.');
          if (!disjoint(at(ab, j), box) && overlap(at(A, j), at(B, i))) return true;
        }
        return false;
      }))
        return true;
    }
    return false;
  }
  catch {
    return null;
  }
}
