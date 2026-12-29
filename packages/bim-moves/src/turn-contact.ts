import { closestVector, p3, type Convex, type P3 } from "@permitzip/bim-lint";

// Local bindings: under Jest's vm context every Math.x / Number.x is a global-interceptor lookup.
// Bounds fold with min and max, not <, so a NaN still poisons them and −0 stays −0.
const { abs, min, max, cos, sin, hypot, PI } = Math;
const { EPSILON, isFinite: isFin } = Number;
const INF = Number.POSITIVE_INFINITY;

const RAD = PI / 180;
const BRACKET_DEG = 0.001;
const GAP_WIDTH_MM = 0.01;
const MAX_POSES = 4096;
const length = (a: P3) => hypot(a.x, a.y, a.z);
const scale = (a: P3, k: number) => p3(a.x*k, a.y*k, a.z*k);

type TurnResult =
  | { state: "clear"; lowerMm: number; upperMm: number; atDeg: number }
  | { state: "blocked"; loDeg: number; hiDeg: number; atDeg: number; overlapMm: number }
  | { state: "not-proven"; reason: string; travelDeg: number };

/** One separating plane, fixed to B, for the ENTIRE interval. Relative to the midpoint,
 * the projection of a rotating vertex changes by A(cos t − 1) + B sin t.
 * For |t| ≤ h this is at least −max(A,0) h²/2 − |B| h. The bound holds
 * for every convex combination of vertices, even if the closest feature
 * changes. The GJK direction is only a hint for choosing the plane. */
function intervalGap(a: Convex, b: Convex, axis: P3, n: P3, h: number) {
  const ap = a.points, bp = b.points;
  const nx = n.x, ny = n.y, nz = n.z;
  let low = INF, high = -INF;
  const ax = axis.x, ay = axis.y, az = axis.z;
  const axial = ax * nx + ay * ny + az * nz;
  for (const p of ap) {
    const px = p.x, py = p.y, pz = p.z;
    const d = px * nx + py * ny + pz * nz;
    const radial = d - (ax * px + ay * py + az * pz) * axial;
    const cx = ay * pz - az * py, cy = az * px - ax * pz, cz = ax * py - ay * px;
    low = min(low, d - max(0, radial) * h * h / 2 - abs(cx * nx + cy * ny + cz * nz) * h);
  }
  for (const p of bp) {
    high = max(high, p.x * nx + p.y * ny + p.z * nz);
  }
  return low - high;
}

/** Near a graze GJK can round a small gap to zero. Test both sets of
 * faces and every nonparallel edge pair, including after a zero overlap.
 * A separating axis still supplies a useful interval direction. */
export function poseContact(a: Convex, b: Convex) {
  const ap = a.points, bp = b.points;
  let overlapMm = INF, separating: P3 | null = null;
  const test = (vx: number, vy: number, vz: number) => {
    const size = hypot(vx, vy, vz);
    if (!size) return;
    const inv = 1 / size;
    const nx = vx * inv, ny = vy * inv, nz = vz * inv;
    let a0 = INF, a1 = -INF, b0 = INF, b1 = -INF;
    for (const p of ap) {
      const d = p.x * nx + p.y * ny + p.z * nz;
      a0 = min(a0, d); a1 = max(a1, d);
    }
    for (const p of bp) {
      const d = p.x * nx + p.y * ny + p.z * nz;
      b0 = min(b0, d); b1 = max(b1, d);
    }
    const overlap = min(a1, b1) - max(a0, b0);
    if (overlap < overlapMm) {
      overlapMm = overlap;
      if (overlap < 0) separating = a0 > b1 ? p3(nx, ny, nz) : p3(-nx, -ny, -nz);
    }
  };
  const an = a.normals, bn = b.normals, ae = a.edges, be = b.edges;
  for (const n of an) test(n.x, n.y, n.z);
  for (const n of bn) test(n.x, n.y, n.z);
  for (const u of ae) {
    for (const v of be) {
      test(u.y * v.z - u.z * v.y, u.z * v.x - u.x * v.z, u.x * v.y - u.y * v.x);
    }
  }
  return { separating, overlapMm };
}

/** The same solid with each corner drawn inward by its own hair, 0.0005 mm at most. The GJK search
 * can report zero for two flat faces apart, and no faces of the result are flat. Every point of it
 * lies in the original, so a gap measured to it is never shorter than the true one. */
function tuckCorners(c: Convex): Convex {
  const n = c.points.length;
  let x = 0, y = 0, z = 0;
  for (const p of c.points) { x += p.x / n; y += p.y / n; z += p.z / n; }
  const points = c.points.map((p, i) => {
    const way = p3(x - p.x, y - p.y, z - p.z);
    const k = min(0.5, 0.0005 * ((i + 1) * 0.618034 % 1) / length(way));
    return p3(p.x + way.x * k, p.y + way.y * k, p.z + way.z * k);
  });
  return { ...c, points };
}

/** Whether A, which only touches B, stays out of it for the first `deg` of a turn. True only when a face of either one
 * separates them for all of it: turned by t, a corner has moved from the face by sin t (along − radial tan(t/2)). */
export function turnsAway(a: Convex, b: Convex, pivot: P3, axis: P3, deg: number): boolean {
  const h = abs(deg) * RAD, way = deg < 0 ? -1 : 1;
  const shift = (p: P3) => p3(p.x - pivot.x, p.y - pivot.y, p.z - pivot.z);
  const dot = (u: P3, v: P3) => u.x * v.x + u.y * v.y + u.z * v.z;
  const ap = a.points.map(shift), bp = b.points.map(shift);
  return [...a.normals, ...b.normals].flatMap(n => [n, scale(n, -1)]).some(n => {
    const top = max(...bp.map(p => dot(p, n))), axial = dot(axis, n);
    return ap.every(p => {
      const gap = dot(p, n) - top, radial = dot(p, n) - dot(axis, p) * axial;
      const along = way * dot(p3(axis.y * p.z - axis.z * p.y, axis.z * p.x - axis.x * p.z, axis.x * p.y - axis.y * p.x), n);
      return gap >= 0 && gap + min(0, along - max(0, radial) * Math.tan(h / 2)) * sin(h) >= 0;
    });
  });
}

/** One convex pair, with A turning about a fixed world-space hinge. Traverse
 * in path order. A later disjoint pose cannot rule out an earlier brief hit.
 * Each discarded interval has a strictly positive lower bound. On a clear
 * path, also refine until the best measured gap and global floor agree to
 * GAP_WIDTH_MM. Any proven gap will do once no point of A moves that far in the
 * interval, or once half the poses are spent.
 * This precision never acts as a contact tolerance.
 * `withinMm` is a gap already found elsewhere: a wider one here is proven, not measured.
 * `offMm` is how far the two may already stand from where they are given: no gap or overlap that small is proven. */
export function sweepTurn(a: Convex, b: Convex, pivot: P3, axis: P3, fromDeg: number, toDeg: number, withinMm = INF, offMm = 0): TurnResult {
  const unknown = (reason: string, travelDeg = 0): TurnResult => ({ state: "not-proven", reason, travelDeg });
  if (!(abs(length(axis)-1) < 1e-12) || !(max(abs(fromDeg), abs(toDeg)) <= 360_000))
    return unknown("invalid-turn-axis-or-angle");
  const px0 = pivot.x, py0 = pivot.y, pz0 = pivot.z;
  const shift = (p: P3) => p3(p.x - px0, p.y - py0, p.z - pz0);
  const points = a.points.map(shift);
  const fixed: Convex = { points: b.points.map(shift), normals: b.normals, edges: b.edges };
  const direction = toDeg < fromDeg ? -1 : 1;
  // A longer path repeats this same closed revolution.
  const end = abs(toDeg-fromDeg) > 360 ? fromDeg + direction*360 : toDeg;
  let magnitude = max(1, length(pivot)), reach = 0;
  for (const p of points) reach = max(reach, length(p));
  for (const p of a.points) magnitude = max(magnitude, length(p));
  for (const p of b.points) magnitude = max(magnitude, length(p));
  // Roundoff is uncertainty, not free space. Reduce angles before taking trig.
  const guard = 512 * EPSILON * magnitude + offMm;
  if (!isFin(guard)) return unknown("non-finite-turn-geometry");
  let poses = 0, upperMm = withinMm, atDeg = fromDeg, lowerMm = INF;
  let hit: { atDeg: number; overlapMm: number } | undefined;
  const ax = axis.x, ay = axis.y, az = axis.z;
  const an = a.normals, ae = a.edges;
  // Reusable rotated-body buffers: each sample pose is consumed before the next call.
  type MutP3 = { x: number; y: number; z: number };
  const rotPoints: MutP3[] = points.map(() => ({ x: 0, y: 0, z: 0 }));
  const rotNormals: MutP3[] = an.map(() => ({ x: 0, y: 0, z: 0 }));
  const rotEdges: MutP3[] = ae.map(() => ({ x: 0, y: 0, z: 0 }));
  const body: Convex = { points: rotPoints, normals: rotNormals, edges: rotEdges };
  const rotateList = (src: readonly P3[], dst: MutP3[], c: number, s: number, omc: number) => {
    for (const [i, p] of src.entries()) {
      const out = dst[i];
      if (!out) continue;
      const x = p.x, y = p.y, z = p.z;
      const vx = ay * z - az * y, vy = az * x - ax * z, vz = ax * y - ay * x;
      const k = (ax * x + ay * y + az * z) * omc;
      out.x = c * x + s * vx + k * ax;
      out.y = c * y + s * vy + k * ay;
      out.z = c * z + s * vz + k * az;
    }
  };
  function sample(deg: number) {
    poses++;
    const t = (deg % 360)*RAD;
    const c = deg % 180 === 0 ? (deg % 360 === 0 ? 1 : -1) : deg % 90 === 0 ? 0 : cos(t);
    const s = deg % 180 === 0 ? 0 : sin(t);
    const omc = 1 - c;
    rotateList(points, rotPoints, c, s, omc);
    rotateList(an, rotNormals, c, s, omc);
    rotateList(ae, rotEdges, c, s, omc);
    const measure = (v: P3) => {
      const d = length(v);
      if (!(d > 0)) return null;
      const n = scale(v, 1/d);
      if (!(intervalGap(body, fixed, axis, n, 0) > guard)) return null;
      if (d + guard < upperMm) { upperMm = d + guard; atDeg = deg; }
      return n;
    };
    let n = measure(closestVector(body, fixed));
    if (!n) {
      const { separating, overlapMm } = poseContact(body, fixed);
      n = separating && (measure(closestVector(tuckCorners(body), tuckCorners(fixed))) ?? separating);
      // At arbitrary angles a nominal zero can be a rounded near miss.
      // Keep it unresolved unless a neighbouring pose proves penetration.
      if (isFin(overlapMm) && (overlapMm > guard || (overlapMm === 0 && deg % 90 === 0)) &&
          (!hit || direction*(deg-hit.atDeg) < 0)) hit = { atDeg: deg, overlapMm };
    }
    return n;
  }
  function visit(start: number, stop: number, depth: number): TurnResult | undefined {
    const travel = abs(start-fromDeg);
    if (hit && abs(hit.atDeg-start) <= BRACKET_DEG)
      return { state: "blocked", ...hit, loDeg: min(start, hit.atDeg), hiDeg: max(start, hit.atDeg) };
    if (poses >= MAX_POSES) return unknown("turn-step-budget", travel);
    const mid = start + (stop-start)/2;
    const n = sample(mid);
    const h = max(abs(mid-start), abs(stop-mid))*RAD;
    // The gap beside a hinge turns with A, so also try a plane that does: seen from A, B turns the other way.
    const floor = n ? max(intervalGap(body, fixed, axis, n, h), intervalGap(fixed, body, axis, scale(n, -1), h)) - guard : -INF;
    if (floor > 0 && (hit || poses > MAX_POSES/2 || h*reach < GAP_WIDTH_MM || floor >= upperMm-GAP_WIDTH_MM)) {
      lowerMm = min(lowerMm, floor);
      return;
    }
    if (depth >= 44 || mid === start || mid === stop) return unknown("grazing-or-numerically-unresolved", travel);
    return visit(start, mid, depth+1) ?? visit(mid, stop, depth+1);
  }
  sample(fromDeg);
  if (end !== fromDeg) sample(end);
  const result = visit(fromDeg, end, 0);
  return result ?? { state: "clear", lowerMm, upperMm, atDeg };
}
