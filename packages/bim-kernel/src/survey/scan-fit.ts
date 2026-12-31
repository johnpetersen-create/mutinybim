/**
 * Scan to walls (issue #2272, first slice): cut a linked cloud's sample at a height, fit straight wall candidates to
 * the cut, and measure placed walls against the scan. Pure geometry on model millimetres: no trade, no model edits.
 * A fit proposes; a script places walls through the normal preview and approval.
 *
 * The fit finds wall faces first (straight runs of points within a thin band), then pairs parallel faces a wall's
 * thickness apart into one candidate on the line between them. A face with no partner is still offered, as a face
 * with no thickness: the scan saw one side only, and the thickness and which side the wall lies on are the person's.
 */

import type { PathPlacement } from "../placement/geometric";
import { pathLength, pointAtStation, stationOfPoint } from "../placement/geometric-math";
import { wallProfileAt } from "../placement/wall-span";
import type { WallBodyPoint } from "../types";

/** A horizontal cut through a cloud's sample: x y pairs in model mm. */
export interface ScanCut {
  readonly atMm: number;
  readonly thicknessMm: number;
  readonly xy: readonly number[];
}

/** One straight wall the fit proposes. */
export interface WallFit {
  /** On the line between the two faces (or on the one face seen), model mm, rounded to 1 mm. */
  readonly start: { readonly x: number; readonly y: number };
  readonly end: { readonly x: number; readonly y: number };
  readonly lengthMm: number;
  /** Distance between the two faces, mm; null when the scan saw one face only. */
  readonly thicknessMm: number | null;
  /** 2: both faces seen; 1: one face, and `start`/`end` lie on that face, not on the wall's centre line. */
  readonly faces: 1 | 2;
  /** Root mean square distance of the face points from their fitted lines, mm. */
  readonly residualMm: number;
  /** 0 to 1: two faces, a small residual and faces that overlap along their length each raise it. */
  readonly confidence: number;
  readonly pointCount: number;
}

export interface WallFitOptions {
  /** Shortest wall offered, mm (default 600). */
  readonly minLengthMm?: number;
  /** Thinnest and thickest wall two faces may make, mm (defaults 40 and 400). */
  readonly minThicknessMm?: number;
  readonly maxThicknessMm?: number;
  /** Half-width of the band a face's points lie in, mm (default 15). */
  readonly faceBandMm?: number;
  /** A gap along a face longer than this splits it (a door), mm (default 250). */
  readonly gapMm?: number;
}

/** Points of `points` (x y z, mm) within `thicknessMm / 2` of `atMm`, as x y pairs. */
export function scanCut(points: readonly number[], atMm: number, thicknessMm: number): ScanCut {
  const half = thicknessMm / 2;
  const xy: number[] = [];
  for (let i = 0; i + 2 < points.length; i += 3) {
    const z = (points[i + 2] ?? 0);
    if (z >= atMm - half && z <= atMm + half) xy.push((points[i] ?? 0), (points[i + 1] ?? 0));
  }
  return { atMm, thicknessMm, xy };
}

interface Face {
  /** Unit direction, pointing into [0°, 180°). */
  readonly dx: number;
  readonly dy: number;
  /** A point on the line. */
  readonly ox: number;
  readonly oy: number;
  /** Extent along the direction from (ox, oy). */
  readonly t0: number;
  readonly t1: number;
  readonly count: number;
  readonly rms: number;
}

/** A seeded generator, so a fit is the same every run. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The total-least-squares line through the points at `idx`: centroid and unit direction. */
function fitLine(xy: readonly number[], idx: readonly number[]): { ox: number; oy: number; dx: number; dy: number } {
  let mx = 0;
  let my = 0;
  for (const i of idx) { mx += (xy[2 * i] ?? 0); my += (xy[2 * i + 1] ?? 0); }
  mx /= idx.length; my /= idx.length;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const i of idx) {
    const x = (xy[2 * i] ?? 0) - mx;
    const y = (xy[2 * i + 1] ?? 0) - my;
    sxx += x * x; syy += y * y; sxy += x * y;
  }
  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  let dx = Math.cos(angle);
  let dy = Math.sin(angle);
  if (dy < -1e-12 || (Math.abs(dy) <= 1e-12 && dx < 0)) { dx = -dx; dy = -dy; }
  return { ox: mx, oy: my, dx, dy };
}

const round = (n: number, digits = 0) => { const f = 10 ** digits; return Math.round(n * f) / f; };

/**
 * Drops lone points off a run's ends: where a face line runs on past a corner it crosses the other wall's faces, and
 * those points sit a wall's thickness beyond the run with nothing between. An end point further from its neighbour
 * than three times the run's median spacing goes back to the pool for its own face.
 */
function trimEnds<T extends { readonly t: number }>(run: readonly T[]): { readonly run: T[]; readonly limit: number } {
  if (run.length < 4) return { run: [...run], limit: Infinity };
  const gaps = run.slice(1).map((p, k) => p.t - (run[k]?.t ?? 0)).sort((a, b) => a - b);
  const limit = 3 * Math.max((gaps[Math.floor(gaps.length / 2)] ?? 0), 1);
  let a = 0;
  let b = run.length - 1;
  while (b - a >= 2 && (run[a + 1]?.t ?? 0) - (run[a]?.t ?? 0) > limit) a++;
  while (b - a >= 2 && (run[b]?.t ?? 0) - (run[b - 1]?.t ?? 0) > limit) b--;
  return { run: run.slice(a, b + 1), limit };
}

/** Straight face runs in a cut, longest first. */
function findFaces(xy: readonly number[], o: Required<WallFitOptions>): Face[] {
  const n = xy.length / 2;
  const used = new Uint8Array(n);
  const faces: Face[] = [];
  const random = mulberry32(n * 2654435761 + 17);
  const minPoints = 8;
  for (let round_ = 0; round_ < 64; round_++) {
    const free: number[] = [];
    for (let i = 0; i < n; i++) if (!used[i]) free.push(i);
    if (free.length < minPoints) break;
    // Score lines on at most 2,000 of the free points; the band is then taken on all of them.
    const stride = Math.max(1, Math.ceil(free.length / 2000));
    const probe = stride === 1 ? free : free.filter((_, k) => k % stride === 0);
    let bestScore = 0;
    let best: number[] = [];
    for (let attempt = 0; attempt < 300; attempt++) {
      const a = (free[Math.floor(random() * free.length)] ?? 0);
      const b = (free[Math.floor(random() * free.length)] ?? 0);
      const ax = (xy[2 * a] ?? 0); const ay = (xy[2 * a + 1] ?? 0);
      const ex = (xy[2 * b] ?? 0) - ax; const ey = (xy[2 * b + 1] ?? 0) - ay;
      const len = Math.hypot(ex, ey);
      if (len < o.faceBandMm * 4) continue;
      const nx = -ey / len; const ny = ex / len;
      let score = 0;
      for (const i of probe) if (Math.abs(((xy[2 * i] ?? 0) - ax) * nx + ((xy[2 * i + 1] ?? 0) - ay) * ny) <= o.faceBandMm) score++;
      if (score > bestScore) {
        bestScore = score;
        best = free.filter((i) => Math.abs(((xy[2 * i] ?? 0) - ax) * nx + ((xy[2 * i + 1] ?? 0) - ay) * ny) <= o.faceBandMm);
      }
    }
    if (best.length < minPoints) break;
    // Refine: refit on the band's points, take the band again.
    let line = fitLine(xy, best);
    for (let pass = 0; pass < 2; pass++) {
      const nx = -line.dy; const ny = line.dx;
      const again = free.filter((i) => Math.abs(((xy[2 * i] ?? 0) - line.ox) * nx + ((xy[2 * i + 1] ?? 0) - line.oy) * ny) <= o.faceBandMm);
      if (again.length < minPoints) break;
      best = again;
      line = fitLine(xy, best);
    }
    // Split the band's points into runs along the line where a gap is longer than gapMm.
    const along = best.map((i) => ({ i, t: ((xy[2 * i] ?? 0) - line.ox) * line.dx + ((xy[2 * i + 1] ?? 0) - line.oy) * line.dy })).sort((p, q) => p.t - q.t);
    const runs: { i: number; t: number }[][] = [];
    let run: { i: number; t: number }[] = [];
    for (const p of along) {
      if (run.length && p.t - (run[run.length - 1]?.t ?? 0) > o.gapMm) { runs.push(run); run = []; }
      run.push(p);
    }
    if (run.length) runs.push(run);
    let keptAny = false;
    for (const { run: r, limit } of runs.map(trimEnds)) {
      const t0 = (r[0]?.t ?? 0); const t1 = (r[r.length - 1]?.t ?? 0);
      if (t1 - t0 < o.minLengthMm || r.length < minPoints) continue;
      const own = fitLine(xy, r.map((p) => p.i));
      const nx = -own.dy; const ny = own.dx;
      let sq = 0;
      let s0 = Infinity; let s1 = -Infinity;
      for (const { i } of r) {
        const px = (xy[2 * i] ?? 0) - own.ox; const py = (xy[2 * i + 1] ?? 0) - own.oy;
        const d = px * nx + py * ny;
        sq += d * d;
        const t = px * own.dx + py * own.dy;
        if (t < s0) s0 = t;
        if (t > s1) s1 = t;
        used[i] = 1;
      }
      // A corner point the other face took first still ends this one: reach along the band over every point, taken
      // or not, while the next is within the run's spacing limit.
      const band: number[] = [];
      for (let i = 0; i < n; i++) {
        const px = (xy[2 * i] ?? 0) - own.ox; const py = (xy[2 * i + 1] ?? 0) - own.oy;
        if (Math.abs(px * nx + py * ny) <= o.faceBandMm) band.push(px * own.dx + py * own.dy);
      }
      band.sort((a, b) => a - b);
      for (let k = band.length - 1; k >= 0; k--) if ((band[k] ?? 0) < s0) { if (s0 - (band[k] ?? 0) <= limit) s0 = (band[k] ?? 0); else break; }
      for (const t of band) if (t > s1) { if (t - s1 <= limit) s1 = t; else break; }
      faces.push({ ...own, t0: s0, t1: s1, count: r.length, rms: Math.sqrt(sq / r.length) });
      keptAny = true;
    }
    // A line with no run long enough is clutter: set its points aside so the search moves on.
    if (!keptAny) for (const i of best) used[i] = 1;
  }
  return faces.sort((a, b) => (b.t1 - b.t0) - (a.t1 - a.t0));
}

/**
 * Straight wall candidates in a cut. Deterministic: the same cut and options give the same candidates in the same
 * order (longest first). A cut with no straight runs gives none.
 */
export function fitWallCandidates(cut: ScanCut, options: WallFitOptions = {}): WallFit[] {
  const o: Required<WallFitOptions> = {
    minLengthMm: options.minLengthMm ?? 600,
    minThicknessMm: options.minThicknessMm ?? 40,
    maxThicknessMm: options.maxThicknessMm ?? 400,
    faceBandMm: options.faceBandMm ?? 15,
    gapMm: options.gapMm ?? 250,
  };
  const faces = findFaces(cut.xy, o);
  const angleTol = Math.sin((3 * Math.PI) / 180);
  type Pair = { a: number; b: number; overlap: number; gap: number };
  const pairs: Pair[] = [];
  for (let a = 0; a < faces.length; a++) {
    for (let b = a + 1; b < faces.length; b++) {
      const A = faces[a]; const B = faces[b];
      if (!A || !B) continue;
      if (Math.abs(A.dx * B.dy - A.dy * B.dx) > angleTol) continue;
      const nx = -A.dy; const ny = A.dx;
      const gap = Math.abs((B.ox - A.ox) * nx + (B.oy - A.oy) * ny);
      if (gap < o.minThicknessMm || gap > o.maxThicknessMm) continue;
      const shift = (B.ox - A.ox) * A.dx + (B.oy - A.oy) * A.dy;
      const sign = A.dx * B.dx + A.dy * B.dy >= 0 ? 1 : -1;
      const b0 = shift + sign * B.t0; const b1 = shift + sign * B.t1;
      const overlap = Math.min(A.t1, Math.max(b0, b1)) - Math.max(A.t0, Math.min(b0, b1));
      if (overlap < 0.5 * Math.min(A.t1 - A.t0, B.t1 - B.t0)) continue;
      pairs.push({ a, b, overlap, gap });
    }
  }
  pairs.sort((p, q) => q.overlap - p.overlap || p.gap - q.gap);
  const paired = new Set<number>();
  const fits: WallFit[] = [];
  for (const p of pairs) {
    if (paired.has(p.a) || paired.has(p.b)) continue;
    paired.add(p.a); paired.add(p.b);
    const A = faces[p.a]; const B = faces[p.b];
    if (!A || !B) continue;
    const nx = -A.dy; const ny = A.dx;
    const off = (B.ox - A.ox) * nx + (B.oy - A.oy) * ny;
    const shift = (B.ox - A.ox) * A.dx + (B.oy - A.oy) * A.dy;
    const sign = A.dx * B.dx + A.dy * B.dy >= 0 ? 1 : -1;
    const b0 = Math.min(shift + sign * B.t0, shift + sign * B.t1);
    const b1 = Math.max(shift + sign * B.t0, shift + sign * B.t1);
    const t0 = (A.t0 + b0) / 2; const t1 = (A.t1 + b1) / 2;
    const cx = A.ox + nx * off / 2; const cy = A.oy + ny * off / 2;
    const count = A.count + B.count;
    const residual = Math.sqrt((A.rms * A.rms * A.count + B.rms * B.rms * B.count) / count);
    const overlapRatio = Math.min(1, p.overlap / Math.max(A.t1 - A.t0, b1 - b0));
    fits.push(candidate(cx + A.dx * t0, cy + A.dy * t0, cx + A.dx * t1, cy + A.dy * t1, p.gap, 2, residual, count, overlapRatio, o.faceBandMm));
  }
  faces.forEach((F, i) => {
    if (paired.has(i)) return;
    fits.push(candidate(F.ox + F.dx * F.t0, F.oy + F.dy * F.t0, F.ox + F.dx * F.t1, F.oy + F.dy * F.t1, null, 1, F.rms, F.count, 1, o.faceBandMm));
  });
  return fits.sort((a, b) => b.lengthMm - a.lengthMm || a.start.x - b.start.x || a.start.y - b.start.y);
}

function candidate(x0: number, y0: number, x1: number, y1: number, thickness: number | null, faces: 1 | 2, residual: number, count: number, overlap: number, band: number): WallFit {
  const start = { x: round(x0), y: round(y0) };
  const end = { x: round(x1), y: round(y1) };
  const confidence = (faces === 2 ? 1 : 0.5) * Math.max(0, 1 - residual / band) * overlap;
  return {
    start, end, lengthMm: round(Math.hypot(end.x - start.x, end.y - start.y)),
    thicknessMm: thickness === null ? null : round(thickness), faces,
    residualMm: round(residual, 1), confidence: round(confidence, 2), pointCount: count,
  };
}

/** A placed wall as a deviation check reads it: its centre line, thickness and the heights it spans, model mm. */
export interface DeviationWall {
  readonly id: string;
  readonly start: { readonly x: number; readonly y: number };
  readonly end: { readonly x: number; readonly y: number };
  readonly thicknessMm: number;
  readonly baseMm: number;
  readonly topMm: number;
  /** Follow a placed path along its actual length. Omitting it means a straight line from start to end. */
  readonly path?: PathPlacement;
  /** World elevations at stations measured from the start. */
  readonly profile?: readonly WallBodyPoint[];
}

/** How far a placed wall's faces are from the scan points nearest them. */
export interface WallDeviation {
  readonly wallId: string;
  /** Scan points that sit nearer this wall's faces than any other checked wall's, within the search distance. */
  readonly pointCount: number;
  readonly meanMm: number | null;
  readonly maxMm: number | null;
  /** 95th percentile, mm: a few stray points don't decide it. */
  readonly p95Mm: number | null;
  /** Points further from the faces than the tolerance. */
  readonly beyondTolerance: number;
  /** within: the largest distance is within the tolerance; beyond: it isn't; no_points: no scan points near it. Says nothing of the unmeasured lengths. */
  readonly status: "within" | "beyond" | "no_points";
  /** The wall's length that points measured, mm: its length less every unmeasured part. */
  readonly measuredMm: number;
  /** Lengths along the wall, from its start, longer than `gapMm` with no counted point at any height on either face, mm. */
  readonly unmeasured: readonly { readonly fromMm: number; readonly toMm: number }[];
  /** Faces with a counted point: 1 where the scan saw one side only. */
  readonly facesSeen: 0 | 1 | 2;
}

/** The stretches of `lengthMm` further than `gapMm` between neighbouring stations, the wall's two ends included. */
function unmeasuredLengths(stations: readonly number[], lengthMm: number, gapMm: number): { fromMm: number; toMm: number }[] {
  const out: { fromMm: number; toMm: number }[] = [];
  let from = 0;
  for (const at of [...[...stations].sort((a, b) => a - b), lengthMm]) {
    if (at - from > gapMm) out.push({ fromMm: from, toMm: at });
    from = at;
  }
  return out;
}

/**
 * Distance from each wall's nearer face to the scan points round it. A point counts for the wall whose face it is
 * nearest, within `searchMm` of the face, between the wall's base and top less `edgeMm` (so floor and ceiling points
 * don't count). Distances are rounded to 0.1 mm.
 *
 * A length over `gapMm` with no counted point is given as unmeasured, never as agreeing. The points can't tell why:
 * something stood in front, the scanner didn't reach, an opening, or the wall isn't there.
 */
export function scanWallDeviation(points: readonly number[], walls: readonly DeviationWall[], toleranceMm: number, options: { readonly searchMm?: number; readonly edgeMm?: number; readonly gapMm?: number } = {}): WallDeviation[] {
  const search = options.searchMm ?? 150;
  const edge = options.edgeMm ?? 100;
  const gap = options.gapMm ?? 250;
  const frames = walls.map((w) => {
    const dx = w.end.x - w.start.x; const dy = w.end.y - w.start.y;
    const len = w.path ? pathLength(w.path) : Math.hypot(dx, dy);
    return { w, ux: dx / (len || 1), uy: dy / (len || 1), len };
  });
  const hits: number[][] = walls.map(() => []);
  const stations: number[][] = walls.map(() => []);
  const sides = walls.map(() => new Set<boolean>());
  for (let i = 0; i + 2 < points.length; i += 3) {
    const x = (points[i] ?? 0); const y = (points[i + 1] ?? 0); const z = (points[i + 2] ?? 0);
    let bestWall = -1;
    let bestD = Infinity;
    let bestT = 0;
    let bestLeft = false;
    frames.forEach((f, k) => {
      if (z < f.w.baseMm + edge || z > f.w.topMm - edge) return;
      const px = x - f.w.start.x; const py = y - f.w.start.y;
      const path = f.w.path;
      const projection = path ? stationOfPoint(path, { x, y }) : null;
      const t = projection ? projection.stationMm - (path?.startStationMm ?? 0) : px * f.ux + py * f.uy;
      if (t < 0 || t > f.len) return;
      // The nearest station clamps beyond either end. A point past a wall's end
      // is not on its face, even when it lies within the search radius.
      if (path && projection && (t === 0 || t === f.len)) {
        const end = pointAtStation(path, projection.stationMm);
        if (!end) return;
        const a = end.directionDeg * Math.PI / 180;
        const along = (x - end.point.x) * Math.cos(a) + (y - end.point.y) * Math.sin(a);
        if (Math.abs(along) > 1e-6) return;
      }
      if (f.w.profile?.length) {
        const span = wallProfileAt(f.w.profile, t);
        if (z < span.baseMm + edge || z > span.topMm - edge) return;
      }
      const across = projection?.offsetMm ?? (px * -f.uy + py * f.ux);
      const d = Math.abs(Math.abs(across) - f.w.thicknessMm / 2);
      if (d > search) return;
      if (d < bestD) { bestD = d; bestWall = k; bestT = t; bestLeft = across >= 0; }
    });
    if (bestWall >= 0) {
      hits[bestWall]?.push(bestD);
      stations[bestWall]?.push(bestT);
      sides[bestWall]?.add(bestLeft);
    }
  }
  return frames.map(({ w, len }, k) => {
    const d = (hits[k] ?? []).sort((a, b) => a - b);
    const unmeasured = unmeasuredLengths(stations[k] ?? [], len, gap);
    const seen = sides[k]?.size ?? 0;
    const covered = {
      measuredMm: d.length ? round(len - unmeasured.reduce((s, u) => s + u.toMm - u.fromMm, 0)) : 0,
      unmeasured: d.length ? unmeasured.map((u) => ({ fromMm: round(u.fromMm), toMm: round(u.toMm) })) : [{ fromMm: 0, toMm: round(len) }],
      facesSeen: seen === 2 ? 2 as const : seen === 1 ? 1 as const : 0 as const,
    };
    if (!d.length) return { wallId: w.id, pointCount: 0, meanMm: null, maxMm: null, p95Mm: null, beyondTolerance: 0, status: "no_points" as const, ...covered };
    const mean = d.reduce((s, v) => s + v, 0) / d.length;
    const max = (d[d.length - 1] ?? 0);
    const p95 = (d[Math.min(d.length - 1, Math.ceil(0.95 * d.length) - 1)] ?? 0);
    return {
      wallId: w.id, pointCount: d.length, meanMm: round(mean, 1), maxMm: round(max, 1), p95Mm: round(p95, 1),
      beyondTolerance: d.filter((v) => v > toleranceMm).length, status: max <= toleranceMm ? "within" as const : "beyond" as const, ...covered,
    };
  });
}

/** Suggested role of a fitted horizontal plane based on vertical point neighborhood, never silently assumed. */
export type HorizontalPlaneRole = "floor" | "ceiling" | "horizontal";

/** One horizontal plane candidate fitted from a point cloud sample, model mm. */
export interface HorizontalPlaneFit {
  /** Fitted elevation above model zero, mm (rounded to 1 mm). */
  readonly elevationMm: number;
  /** Root mean square vertical distance of inlier points from the plane, mm (rounded to 0.1 mm). */
  readonly residualMm: number;
  readonly pointCount: number;
  /** Axis-aligned 2D bounding box of the plane's footprint, model mm. */
  readonly boundsMm: {
    readonly min: { readonly x: number; readonly y: number };
    readonly max: { readonly x: number; readonly y: number };
  };
  /** Counter-clockwise 2D polygon corners of the plane's footprint, model mm. */
  readonly outlineMm: readonly { readonly x: number; readonly y: number }[];
  /** Plan area of `outlineMm`, mm². */
  readonly areaMm2: number;
  /** 0 to 1 geometric fit score. Not a placement decision: the person reviews every candidate. */
  readonly confidence: number;
  readonly role: HorizontalPlaneRole;
}

export interface HorizontalPlaneFitOptions {
  /** Only consider points with z >= minElevationMm, model mm. */
  readonly minElevationMm?: number;
  /** Only consider points with z <= maxElevationMm, model mm. */
  readonly maxElevationMm?: number;
  /** Vertical band height for clustering horizontal point bands, mm (default 40). */
  readonly binHeightMm?: number;
  /** Minimum scan points supporting a candidate plane (default 20). */
  readonly minPoints?: number;
  /** Minimum footprint area, mm² (default 1,000,000, i.e. 1 m²). */
  readonly minAreaMm2?: number;
  /** 2D horizontal grid cell size for density and surface coverage checks, mm (default 250). */
  readonly gridCellMm?: number;
}

interface Pt2 {
  readonly x: number;
  readonly y: number;
}

function cross2(o: Pt2, a: Pt2, b: Pt2): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

/** Counter-clockwise 2D convex hull (Andrew's monotone chain), deterministic. */
function convexHull2(pts: readonly Pt2[]): Pt2[] {
  if (pts.length <= 1) return [...pts];
  const sorted = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  const lower: Pt2[] = [];
  for (const p of sorted) {
    while (lower.length >= 2) {
      const o = lower[lower.length - 2];
      const a = lower[lower.length - 1];
      if (!o || !a || cross2(o, a, p) > 0) break;
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Pt2[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    if (!p) continue;
    while (upper.length >= 2) {
      const o = upper[upper.length - 2];
      const a = upper[upper.length - 1];
      if (!o || !a || cross2(o, a, p) > 0) break;
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/** Distance from point `p` to segment `a`–`b`. */
function pointToSegmentDist(p: Pt2, a: Pt2, b: Pt2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Removes near-collinear jitter vertices from a closed convex polygon while preserving convexity. */
function simplifyConvexLoop(hull: readonly Pt2[], tolMm: number): Pt2[] {
  const pts = [...hull];
  while (pts.length > 3) {
    let minIdx = -1;
    let minDist = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[(i - 1 + pts.length) % pts.length];
      const cur = pts[i];
      const next = pts[(i + 1) % pts.length];
      if (!prev || !cur || !next) continue;
      const d = pointToSegmentDist(cur, prev, next);
      if (d < minDist) { minDist = d; minIdx = i; }
    }
    if (minIdx < 0 || minDist > tolMm) break;
    pts.splice(minIdx, 1);
  }
  const rounded: Pt2[] = [];
  for (const p of pts) {
    const rp = { x: round(p.x), y: round(p.y) };
    const prev = rounded[rounded.length - 1];
    if (!prev || prev.x !== rp.x || prev.y !== rp.y) rounded.push(rp);
  }
  if (rounded.length > 1) {
    const first = rounded[0];
    const last = rounded[rounded.length - 1];
    if (first && last && first.x === last.x && first.y === last.y) rounded.pop();
  }
  return rounded;
}

function polygonArea2(poly: readonly Pt2[]): number {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (!a || !b) continue;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

function medianSorted(sorted: readonly number[]): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function cellKey(gx: number, gy: number): string {
  return `${gx},${gy}`;
}

/**
 * Candidate horizontal planes (floors, ceilings, horizontal slabs) fitted from a point cloud sample.
 * Deterministic, sorted by `elevationMm` ascending. Proposes only: nothing is placed.
 */
export function fitHorizontalPlaneCandidates(points: readonly number[], options: HorizontalPlaneFitOptions = {}): HorizontalPlaneFit[] {
  const totalPts = Math.floor(points.length / 3);
  if (totalPts === 0) return [];
  const binHeightMm = options.binHeightMm ?? 40;
  const minPoints = options.minPoints ?? 20;
  const minAreaMm2 = options.minAreaMm2 ?? 1_000_000;
  const gridCellMm = options.gridCellMm ?? 250;
  const minZ = options.minElevationMm ?? -Infinity;
  const maxZ = options.maxElevationMm ?? Infinity;
  if (!(binHeightMm > 0) || !(gridCellMm > 0) || minPoints < 3 || minAreaMm2 < 0 || minZ > maxZ) return [];

  const halfBand = binHeightMm / 2;
  const fineStep = Math.max(5, binHeightMm / 2);
  const stackRangeMm = Math.max(600, binHeightMm * 8);

  // Build per-2D-cell Z-bin map over the full cloud so vertical wall columns are distinguishable from horizontal surfaces.
  const cellZBins = new Map<string, Set<number>>();
  const eligible: number[] = [];
  for (let i = 0; i < totalPts; i++) {
    const x = points[3 * i] ?? 0;
    const y = points[3 * i + 1] ?? 0;
    const z = points[3 * i + 2] ?? 0;
    const gx = Math.floor(x / gridCellMm);
    const gy = Math.floor(y / gridCellMm);
    const key = cellKey(gx, gy);
    let bins = cellZBins.get(key);
    if (!bins) { bins = new Set<number>(); cellZBins.set(key, bins); }
    bins.add(Math.floor(z / binHeightMm));
    if (z >= minZ && z <= maxZ) eligible.push(i);
  }
  if (eligible.length < minPoints) return [];

  // Index eligible points into overlapping fine Z buckets so planes on a bin boundary are never split.
  const bucketPoints = new Map<number, number[]>();
  for (const i of eligible) {
    const b = Math.floor((points[3 * i + 2] ?? 0) / fineStep);
    let list = bucketPoints.get(b);
    if (!list) { list = []; bucketPoints.set(b, list); }
    list.push(i);
  }
  const occupiedBuckets = [...bucketPoints.keys()].sort((a, b) => a - b);
  const claimed = new Uint8Array(totalPts);
  const candidates: HorizontalPlaneFit[] = [];

  for (let iter = 0; iter < 64; iter++) {
    // Pick the 2-bucket window (width binHeightMm) with the most unclaimed points.
    let bestBucket = 0;
    let bestCount = 0;
    for (const b of occupiedBuckets) {
      let c = 0;
      const l0 = bucketPoints.get(b);
      if (l0) for (const idx of l0) if (!claimed[idx]) c++;
      const l1 = bucketPoints.get(b + 1);
      if (l1) for (const idx of l1) if (!claimed[idx]) c++;
      if (c > bestCount) { bestCount = c; bestBucket = b; }
    }
    if (bestCount < minPoints) break;

    const seedZ: number[] = [];
    for (const b of [bestBucket, bestBucket + 1]) {
      for (const idx of bucketPoints.get(b) ?? []) {
        if (!claimed[idx]) seedZ.push(points[3 * idx + 2] ?? 0);
      }
    }
    seedZ.sort((a, b) => a - b);
    let zEst = medianSorted(seedZ);

    // Refine band around zEst (2 passes) over eligible unclaimed points.
    let inliers: number[] = [];
    for (let pass = 0; pass < 2; pass++) {
      const bMin = Math.floor((zEst - halfBand) / fineStep) - 1;
      const bMax = Math.floor((zEst + halfBand) / fineStep) + 1;
      const next: number[] = [];
      for (let b = bMin; b <= bMax; b++) {
        for (const idx of bucketPoints.get(b) ?? []) {
          if (!claimed[idx] && Math.abs((points[3 * idx + 2] ?? 0) - zEst) <= halfBand) next.push(idx);
        }
      }
      inliers = next;
      if (inliers.length < minPoints) break;
      const zs = inliers.map((idx) => points[3 * idx + 2] ?? 0).sort((a, b) => a - b);
      zEst = medianSorted(zs);
    }

    // Mark inliers claimed so the search advances even if this band is rejected (e.g. a wall scanline).
    for (const idx of inliers) claimed[idx] = 1;
    if (inliers.length < minPoints) continue;

    // Classify occupied 2D cells in this band: surface cells vs vertical wall columns.
    const bandCells = new Map<string, { gx: number; gy: number; isWallColumn: boolean }>();
    for (const idx of inliers) {
      const gx = Math.floor((points[3 * idx] ?? 0) / gridCellMm);
      const gy = Math.floor((points[3 * idx + 1] ?? 0) / gridCellMm);
      const key = cellKey(gx, gy);
      if (bandCells.has(key)) continue;
      const zBins = cellZBins.get(key);
      let otherNearBins = 0;
      if (zBins) {
        for (const zb of zBins) {
          const zCenter = (zb + 0.5) * binHeightMm;
          const dz = Math.abs(zCenter - zEst);
          if (dz > halfBand + binHeightMm * 0.5 && dz <= stackRangeMm) otherNearBins++;
        }
      }
      bandCells.set(key, { gx, gy, isWallColumn: otherNearBins >= 2 });
    }

    const totalCells = bandCells.size;
    let surfaceCells = 0;
    const surfaceKeys = new Set<string>();
    for (const [key, cell] of bandCells) {
      if (!cell.isWallColumn) { surfaceCells++; surfaceKeys.add(key); }
    }
    if (totalCells === 0 || surfaceCells / totalCells < 0.35) continue;

    // Keep band points whose cell is a surface cell or immediately adjacent to one (excludes detached wall noise).
    const kept: number[] = [];
    for (const idx of inliers) {
      const gx = Math.floor((points[3 * idx] ?? 0) / gridCellMm);
      const gy = Math.floor((points[3 * idx + 1] ?? 0) / gridCellMm);
      let nearSurface = false;
      for (let dx = -1; dx <= 1 && !nearSurface; dx++) {
        for (let dy = -1; dy <= 1 && !nearSurface; dy++) {
          if (surfaceKeys.has(cellKey(gx + dx, gy + dy))) nearSurface = true;
        }
      }
      if (nearSurface) kept.push(idx);
    }
    if (kept.length < minPoints) continue;

    // Fit plane elevation (mean of kept inliers) and RMS vertical residual.
    let zSum = 0;
    let minX = Infinity; let maxX = -Infinity;
    let minY = Infinity; let maxY = -Infinity;
    const pts2: Pt2[] = [];
    for (const idx of kept) {
      const x = points[3 * idx] ?? 0;
      const y = points[3 * idx + 1] ?? 0;
      const z = points[3 * idx + 2] ?? 0;
      zSum += z;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      pts2.push({ x, y });
    }
    const zMean = zSum / kept.length;
    let sqErr = 0;
    for (const idx of kept) {
      const d = (points[3 * idx + 2] ?? 0) - zMean;
      sqErr += d * d;
    }
    const residual = Math.sqrt(sqErr / kept.length);

    const rawHull = convexHull2(pts2);
    const simplifyTol = Math.min(35, Math.max(15, binHeightMm * 0.5));
    let outline = simplifyConvexLoop(rawHull, simplifyTol);
    if (outline.length < 3) {
      const x0 = round(minX); const y0 = round(minY);
      const x1 = round(maxX); const y1 = round(maxY);
      outline = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
    }
    const areaMm2 = round(polygonArea2(outline));
    const cellAreaMm2 = gridCellMm * gridCellMm;
    const occupiedAreaMm2 = surfaceCells * cellAreaMm2;
    if (areaMm2 < minAreaMm2 || occupiedAreaMm2 < minAreaMm2 * 0.25) continue;

    // Role classification from vertical neighborhood within the footprint's expanded bounding box.
    const pad = gridCellMm;
    const roleRangeMm = 3500;
    let aboveCount = 0;
    let belowCount = 0;
    for (let i = 0; i < totalPts; i++) {
      const x = points[3 * i] ?? 0;
      const y = points[3 * i + 1] ?? 0;
      if (x < minX - pad || x > maxX + pad || y < minY - pad || y > maxY + pad) continue;
      const dz = (points[3 * i + 2] ?? 0) - zMean;
      if (dz > halfBand && dz <= roleRangeMm) aboveCount++;
      else if (dz < -halfBand && dz >= -roleRangeMm) belowCount++;
    }
    const neighborCount = aboveCount + belowCount;
    let role: HorizontalPlaneRole = "horizontal";
    if (neighborCount >= Math.max(10, Math.floor(minPoints / 2))) {
      const aboveRatio = aboveCount / neighborCount;
      if (aboveRatio >= 0.7) role = "floor";
      else if (aboveRatio <= 0.3) role = "ceiling";
    }

    const rFactor = Math.max(0, 1 - residual / halfBand);
    const fillFactor = Math.min(1, occupiedAreaMm2 / Math.max(areaMm2, 1));
    const supportFactor = Math.min(1, kept.length / Math.max(minPoints * 2, 40));
    const confidence = round(Math.max(0, Math.min(1, rFactor * (0.4 + 0.4 * fillFactor + 0.2 * supportFactor))), 2);

    candidates.push({
      elevationMm: round(zMean),
      residualMm: round(residual, 1),
      pointCount: kept.length,
      boundsMm: {
        min: { x: round(minX), y: round(minY) },
        max: { x: round(maxX), y: round(maxY) },
      },
      outlineMm: outline,
      areaMm2,
      confidence,
      role,
    });
  }

  return candidates.sort((a, b) => a.elevationMm - b.elevationMm || a.boundsMm.min.x - b.boundsMm.min.x || a.boundsMm.min.y - b.boundsMm.min.y);
}

/** Suggested opening kind from sill and surrounding wall points. */
export type WallOpeningKind = "door" | "window" | "opening";

/** Wall geometry passed to `fitWallOpeningCandidates`, model mm. */
export interface OpeningFitWall {
  readonly start: { readonly x: number; readonly y: number };
  readonly end: { readonly x: number; readonly y: number };
  readonly thicknessMm: number;
  readonly baseElevationMm: number;
  /** Wall height above `baseElevationMm`, mm. Omit to infer from projected points (or 2700 mm fallback). */
  readonly heightMm?: number;
  readonly path?: PathPlacement;
}

export interface WallOpeningFitOptions {
  /** Distance from each wall face within which scan points project onto the wall, mm (default 150). */
  readonly bandMm?: number;
  /** Narrowest opening offered, mm (default 500). */
  readonly minWidthMm?: number;
  /** Shortest opening offered, mm (default 500). */
  readonly minHeightMm?: number;
  /** 2D occupancy grid cell size along and up the wall, mm (default 100). */
  readonly gridStepMm?: number;
  /** Maximum ratio of a cell's point density to typical wall cell density to be treated as gap (default 0.15). */
  readonly maxDensityRatio?: number;
}

/** One candidate door, window, or opening found from a gap in a wall's scan points. */
export interface WallOpeningCandidate {
  /** Distance along the wall from its start to the opening's centre, mm. */
  readonly alongMm: number;
  readonly widthMm: number;
  readonly sillMm: number;
  readonly heightMm: number;
  readonly headMm: number;
  /** 0 to 1 geometric fit confidence. Not a placement decision: the person reviews every candidate. */
  readonly confidence: number;
  readonly kind: WallOpeningKind;
  /** Scan points in the wall border surrounding this opening. */
  readonly surroundingPoints: number;
  /** Scan points falling inside this opening's gap. */
  readonly gapPoints: number;
}

/** Result of fitting candidate openings to one wall against a point cloud sample. */
export interface WallOpeningsFit {
  readonly wallLengthMm: number;
  readonly wallHeightMm: number;
  readonly pointCount: number;
  /** Fraction of the wall's horizontal length covered by scan points (0 to 1). */
  readonly coverage: number;
  /** Horizontal spans along the wall (mm from start) with no scan coverage; never mistaken for openings. */
  readonly unmeasuredSpans: readonly { readonly fromMm: number; readonly toMm: number }[];
  readonly openings: readonly WallOpeningCandidate[];
}

/** Median positive gap between distinct coordinate levels (quantized to 10 mm), or 0 when < 2 levels exist. */
function medianLevelSpacing(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const quantized = [...new Set(values.map((v) => Math.round(v / 10) * 10))].sort((a, b) => a - b);
  if (quantized.length < 2) return 0;
  const diffs: number[] = [];
  for (let i = 1; i < quantized.length; i++) {
    const d = (quantized[i] ?? 0) - (quantized[i - 1] ?? 0);
    if (d > 0) diffs.push(d);
  }
  if (diffs.length === 0) return 0;
  diffs.sort((a, b) => a - b);
  return medianSorted(diffs);
}

/**
 * Candidate door/window openings found from contiguous low-density/empty rectangles in a wall's scan points.
 * Unmeasured ends outside the scan's horizontal extent are reported in `unmeasuredSpans` and never as openings.
 * Deterministic, read-only.
 */
export function fitWallOpeningCandidates(points: readonly number[], wall: OpeningFitWall, options: WallOpeningFitOptions = {}): WallOpeningsFit {
  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const len = wall.path ? pathLength(wall.path) : Math.hypot(dx, dy);
  const ux = len > 0 ? dx / len : 1;
  const uy = len > 0 ? dy / len : 0;
  const halfThickness = Math.max(0, wall.thicknessMm) / 2;
  const bandMm = options.bandMm ?? 150;
  const minWidthMm = options.minWidthMm ?? 500;
  const minHeightMm = options.minHeightMm ?? 500;
  const gridStepMm = options.gridStepMm ?? 100;
  const maxDensityRatio = options.maxDensityRatio ?? 0.15;

  const emptyResult = (h: number): WallOpeningsFit => ({
    wallLengthMm: round(len),
    wallHeightMm: round(h),
    pointCount: 0,
    coverage: 0,
    unmeasuredSpans: len > 0 ? [{ fromMm: 0, toMm: round(len) }] : [],
    openings: [],
  });

  if (!(len > 0) || !(bandMm > 0) || !(gridStepMm > 0)) return emptyResult(wall.heightMm ?? 2700);

  // Project scan points within `bandMm` of the wall's faces onto local (s, z).
  const raw: { s: number; z: number }[] = [];
  let maxObservedZ = 0;
  const maxAllowedZ = wall.heightMm ?? Infinity;
  for (let i = 0; i + 2 < points.length; i += 3) {
    const x = points[i] ?? 0;
    const y = points[i + 1] ?? 0;
    const z = (points[i + 2] ?? 0) - wall.baseElevationMm;
    if (z < 0 || z > maxAllowedZ) continue;
    const px = x - wall.start.x;
    const py = y - wall.start.y;
    const projection = wall.path ? stationOfPoint(wall.path, { x, y }) : null;
    const s = projection ? projection.stationMm - (wall.path?.startStationMm ?? 0) : px * ux + py * uy;
    if (s < 0 || s > len) continue;
    if (wall.path && projection && (s === 0 || s === len)) {
      const end = pointAtStation(wall.path, projection.stationMm);
      if (!end) continue;
      const a = end.directionDeg * Math.PI / 180;
      const along = (x - end.point.x) * Math.cos(a) + (y - end.point.y) * Math.sin(a);
      if (Math.abs(along) > 1e-6) continue;
    }
    const across = projection?.offsetMm ?? (px * -uy + py * ux);
    if (Math.abs(across) > halfThickness + bandMm) continue;
    raw.push({ s, z });
    if (z > maxObservedZ) maxObservedZ = z;
  }

  const wallHeightMm = wall.heightMm ?? (maxObservedZ > 200 ? maxObservedZ : 2700);
  if (raw.length === 0 || !(wallHeightMm > 0)) return emptyResult(wallHeightMm);

  // Exclude floor/ceiling grazing points within edgeMm of z=0 or z=wallHeightMm so floor points in a doorway aren't treated as a sill.
  const edgeMm = Math.min(40, wallHeightMm * 0.05);
  const projected = raw.filter((p) => p.z >= edgeMm && p.z <= wallHeightMm - edgeMm);
  if (projected.length === 0) return emptyResult(wallHeightMm);

  // Report horizontal coverage and unmeasured spans from all projected wall points.
  const unmeasuredGapMm = Math.max(250, gridStepMm * 2);
  const rawUnmeasured = unmeasuredLengths(projected.map((p) => p.s), len, unmeasuredGapMm);
  const unmeasuredSpans = rawUnmeasured.map((u) => ({ fromMm: round(u.fromMm), toMm: round(u.toMm) }));
  const unmeasuredTotal = rawUnmeasured.reduce((acc, u) => acc + (u.toMm - u.fromMm), 0);
  const coverage = round(Math.max(0, Math.min(1, (len - unmeasuredTotal) / len)), 3);

  // Build 2D occupancy grid (cols along s, rows along z).
  const cols = Math.max(1, Math.round(len / gridStepMm));
  const rows = Math.max(1, Math.round(wallHeightMm / gridStepMm));
  const ds = len / cols;
  const dz = wallHeightMm / rows;
  const grid = new Uint32Array(cols * rows);
  for (const p of projected) {
    const c = Math.min(cols - 1, Math.max(0, Math.floor(p.s / ds)));
    const r = Math.min(rows - 1, Math.max(0, Math.floor(p.z / dz)));
    grid[r * cols + c] = (grid[r * cols + c] ?? 0) + 1;
  }

  // Smooth occupancy over a window matching actual scanline spacing so sparse horizontal LiDAR rows don't create false gaps.
  const medianDz = medianLevelSpacing(projected.map((p) => p.z));
  const medianDs = medianLevelSpacing(projected.map((p) => p.s));
  const halfWindowZ = Math.max(dz / 2, Math.min(dz * 1.5, medianDz * 0.6));
  const halfWindowS = Math.max(ds / 2, Math.min(ds * 1.5, medianDs * 0.6));
  const winGrid = new Uint32Array(cols * rows);
  if (halfWindowZ <= dz / 2 + 1e-6 && halfWindowS <= ds / 2 + 1e-6) {
    winGrid.set(grid);
  } else {
    for (const p of projected) {
      const c0 = Math.max(0, Math.floor((p.s - halfWindowS) / ds));
      const c1 = Math.min(cols - 1, Math.floor((p.s + halfWindowS) / ds));
      const r0 = Math.max(0, Math.floor((p.z - halfWindowZ) / dz));
      const r1 = Math.min(rows - 1, Math.floor((p.z + halfWindowZ) / dz));
      for (let r = r0; r <= r1; r++) {
        const zMid = (r + 0.5) * dz;
        if (Math.abs(p.z - zMid) > halfWindowZ) continue;
        for (let c = c0; c <= c1; c++) {
          const sMid = (c + 0.5) * ds;
          if (Math.abs(p.s - sMid) > halfWindowS) continue;
          winGrid[r * cols + c] = (winGrid[r * cols + c] ?? 0) + 1;
        }
      }
    }
  }

  // Determine measured horizontal column range [cMin..cMax] and vertical active wall row range [rMinWall..rMaxWall].
  const colHasPoints = new Uint8Array(cols);
  let cMin = cols;
  let cMax = -1;
  for (let c = 0; c < cols; c++) {
    let sum = 0;
    for (let r = 0; r < rows; r++) sum += grid[r * cols + c] ?? 0;
    if (sum > 0) {
      colHasPoints[c] = 1;
      if (c < cMin) cMin = c;
      if (c > cMax) cMax = c;
    }
  }
  if (cMin > cMax) {
    return { wallLengthMm: round(len), wallHeightMm: round(wallHeightMm), pointCount: projected.length, coverage, unmeasuredSpans, openings: [] };
  }

  // Typical wall cell density from non-empty cells in winGrid.
  const nonZeroCounts: number[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = cMin; c <= cMax; c++) {
      const v = winGrid[r * cols + c] ?? 0;
      if (v > 0) nonZeroCounts.push(v);
    }
  }
  if (nonZeroCounts.length === 0) {
    return { wallLengthMm: round(len), wallHeightMm: round(wallHeightMm), pointCount: projected.length, coverage, unmeasuredSpans, openings: [] };
  }
  nonZeroCounts.sort((a, b) => a - b);
  const typicalDensity = Math.max(1, medianSorted(nonZeroCounts));
  const gapThreshold = maxDensityRatio * typicalDensity;

  // Active vertical rows of the wall: exclude completely unmeasured top/bottom strips (e.g. scan rows starting at z = 150 mm).
  const measuredColsCount = cMax - cMin + 1;
  let rMinWall = rows;
  let rMaxWall = -1;
  for (let r = 0; r < rows; r++) {
    let occ = 0;
    for (let c = cMin; c <= cMax; c++) if ((winGrid[r * cols + c] ?? 0) > gapThreshold) occ++;
    if (occ >= Math.max(2, Math.ceil(measuredColsCount * 0.25))) {
      if (r < rMinWall) rMinWall = r;
      if (r > rMaxWall) rMaxWall = r;
    }
  }
  if (rMinWall > rMaxWall) {
    return { wallLengthMm: round(len), wallHeightMm: round(wallHeightMm), pointCount: projected.length, coverage, unmeasuredSpans, openings: [] };
  }

  // Mark low-density / empty cells inside the active measured region [cMin..cMax] × [rMinWall..rMaxWall].
  const isGap = new Uint8Array(cols * rows);
  for (let r = rMinWall; r <= rMaxWall; r++) {
    for (let c = cMin; c <= cMax; c++) {
      if ((winGrid[r * cols + c] ?? 0) <= gapThreshold) isGap[r * cols + c] = 1;
    }
  }

  // Flood-fill 4-connected gap components.
  const visited = new Uint8Array(cols * rows);
  const openings: WallOpeningCandidate[] = [];
  const dir = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

  for (let r = rMinWall; r <= rMaxWall; r++) {
    for (let c = cMin; c <= cMax; c++) {
      const startIdx = r * cols + c;
      if (!isGap[startIdx] || visited[startIdx]) continue;
      const queue: [number, number][] = [[c, r]];
      visited[startIdx] = 1;
      let compC0 = c; let compC1 = c;
      let compR0 = r; let compR1 = r;
      let compCells = 0;
      for (let q = 0; q < queue.length; q++) {
        const cell = queue[q];
        if (!cell) continue;
        const [cc, rr] = cell;
        compCells++;
        if (cc < compC0) compC0 = cc;
        if (cc > compC1) compC1 = cc;
        if (rr < compR0) compR0 = rr;
        if (rr > compR1) compR1 = rr;
        for (const [dc, dr] of dir) {
          const nc = cc + dc;
          const nr = rr + dr;
          if (nc < cMin || nc > cMax || nr < rMinWall || nr > rMaxWall) continue;
          const nIdx = nr * cols + nc;
          if (isGap[nIdx] && !visited[nIdx]) {
            visited[nIdx] = 1;
            queue.push([nc, nr]);
          }
        }
      }

      // Reject components touching the unmeasured left or right scan boundary.
      if (compC0 <= cMin || compC1 >= cMax) continue;

      // Trim single-cell edge notches so a stray low-density cell on one row cannot distort the opening jambs/sill/head.
      const colCounts = new Map<number, number>();
      let maxColGap = 0;
      for (const [cc] of queue) {
        const next = (colCounts.get(cc) ?? 0) + 1;
        colCounts.set(cc, next);
        if (next > maxColGap) maxColGap = next;
      }
      let coreC0 = compC1;
      let coreC1 = compC0;
      for (let cc = compC0; cc <= compC1; cc++) {
        if ((colCounts.get(cc) ?? 0) >= maxColGap * 0.5) {
          if (cc < coreC0) coreC0 = cc;
          if (cc > coreC1) coreC1 = cc;
        }
      }
      if (coreC0 > coreC1 || coreC0 <= cMin || coreC1 >= cMax) continue;

      const rowCounts = new Map<number, number>();
      let maxRowGap = 0;
      for (const [cc, rr] of queue) {
        if (cc < coreC0 || cc > coreC1) continue;
        const next = (rowCounts.get(rr) ?? 0) + 1;
        rowCounts.set(rr, next);
        if (next > maxRowGap) maxRowGap = next;
      }
      let coreR0 = compR1;
      let coreR1 = compR0;
      for (let rr = compR0; rr <= compR1; rr++) {
        if ((rowCounts.get(rr) ?? 0) >= maxRowGap * 0.5) {
          if (rr < coreR0) coreR0 = rr;
          if (rr > coreR1) coreR1 = rr;
        }
      }
      if (coreR0 > coreR1) continue;

      compC0 = coreC0;
      compC1 = coreC1;
      compR0 = coreR0;
      compR1 = coreR1;
      let coreCells = 0;
      for (const [cc, rr] of queue) {
        if (cc >= compC0 && cc <= compC1 && rr >= compR0 && rr <= compR1) coreCells++;
      }
      compCells = coreCells;

      // Require real solid wall support along both left and right vertical jambs.
      const spanRows = compR1 - compR0 + 1;
      const spanCols = compC1 - compC0 + 1;
      let leftOcc = 0;
      let rightOcc = 0;
      for (let rr = compR0; rr <= compR1; rr++) {
        const leftHas = (winGrid[rr * cols + (compC0 - 1)] ?? 0) > gapThreshold
          || (compC0 - 2 >= cMin && (winGrid[rr * cols + (compC0 - 2)] ?? 0) > gapThreshold);
        const rightHas = (winGrid[rr * cols + (compC1 + 1)] ?? 0) > gapThreshold
          || (compC1 + 2 <= cMax && (winGrid[rr * cols + (compC1 + 2)] ?? 0) > gapThreshold);
        if (leftHas) leftOcc++;
        if (rightHas) rightOcc++;
      }
      const leftSupport = leftOcc / spanRows;
      const rightSupport = rightOcc / spanRows;
      if (leftSupport < 0.4 || rightSupport < 0.4) continue;

      // Check solid wall support below sill and above head.
      let bottomOcc = 0;
      if (compR0 > rMinWall) {
        for (let cc = compC0; cc <= compC1; cc++) {
          if ((winGrid[(compR0 - 1) * cols + cc] ?? 0) > gapThreshold) bottomOcc++;
        }
      }
      let topOcc = 0;
      if (compR1 < rMaxWall) {
        for (let cc = compC0; cc <= compC1; cc++) {
          if ((winGrid[(compR1 + 1) * cols + cc] ?? 0) > gapThreshold) topOcc++;
        }
      }
      const bottomSupport = compR0 > rMinWall ? bottomOcc / spanCols : 0;
      const topSupport = compR1 < rMaxWall ? topOcc / spanCols : 0;

      // Refine opening edges from per-row / per-column extremal raw points along each border strip.
      const sGrid0 = compC0 * ds;
      const sGrid1 = (compC1 + 1) * ds;
      const zGrid0 = compR0 * dz;
      const zGrid1 = (compR1 + 1) * dz;

      const zInnerMin = zGrid0 + dz * 0.25;
      const zInnerMax = zGrid1 - dz * 0.25;
      const sInnerMin = sGrid0 + ds * 0.25;
      const sInnerMax = sGrid1 - ds * 0.25;
      const borderSReach = Math.max(ds * 1.5, halfWindowS * 2);
      const borderZReach = Math.max(dz * 1.5, halfWindowZ * 2);

      const leftByRow = new Map<number, number>();
      const rightByRow = new Map<number, number>();
      const bottomByCol = new Map<number, number>();
      const topByCol = new Map<number, number>();

      for (const p of projected) {
        if (p.z >= zInnerMin && p.z <= zInnerMax) {
          const rBin = Math.floor(p.z / dz);
          if (p.s >= sGrid0 - borderSReach && p.s <= sGrid0 + ds * 0.5) {
            const prev = leftByRow.get(rBin);
            if (prev === undefined || p.s > prev) leftByRow.set(rBin, p.s);
          }
          if (p.s >= sGrid1 - ds * 0.5 && p.s <= sGrid1 + borderSReach) {
            const prev = rightByRow.get(rBin);
            if (prev === undefined || p.s < prev) rightByRow.set(rBin, p.s);
          }
        }
        if (p.s >= sInnerMin && p.s <= sInnerMax) {
          const cBin = Math.floor(p.s / ds);
          if (p.z <= zGrid0 + dz * 0.5 && p.z >= Math.max(0, zGrid0 - borderZReach)) {
            const prev = bottomByCol.get(cBin);
            if (prev === undefined || p.z > prev) bottomByCol.set(cBin, p.z);
          }
          if (p.z >= zGrid1 - dz * 0.5 && p.z <= Math.min(wallHeightMm, zGrid1 + borderZReach)) {
            const prev = topByCol.get(cBin);
            if (prev === undefined || p.z < prev) topByCol.set(cBin, p.z);
          }
        }
      }
      const leftEdges = [...leftByRow.values()].sort((a, b) => a - b);
      const rightEdges = [...rightByRow.values()].sort((a, b) => a - b);
      const bottomEdges = [...bottomByCol.values()].sort((a, b) => a - b);
      const topEdges = [...topByCol.values()].sort((a, b) => a - b);

      const sStart = leftEdges.length >= 2 ? medianSorted(leftEdges) : sGrid0;
      const sEnd = rightEdges.length >= 2 ? medianSorted(rightEdges) : sGrid1;
      const hasWallBelow = bottomSupport >= 0.5 && bottomEdges.length >= 2;
      const hasWallAbove = topSupport >= 0.5 && topEdges.length >= 2;

      let sill = hasWallBelow ? medianSorted(bottomEdges) : (compR0 === rMinWall ? 0 : zGrid0);
      if (!hasWallBelow && sill <= 100) sill = 0;
      let head = hasWallAbove ? medianSorted(topEdges) : (compR1 === rMaxWall ? wallHeightMm : zGrid1);
      if (sill < 0) sill = 0;
      if (head > wallHeightMm) head = wallHeightMm;

      const width = sEnd - sStart;
      const height = head - sill;
      if (width < minWidthMm || height < minHeightMm) continue;

      // Count points inside the opening gap vs in the surrounding wall border ring.
      const inset = Math.min(30, gridStepMm * 0.25);
      const borderWidth = Math.max(150, gridStepMm * 1.5);
      let gapPoints = 0;
      let surroundingPoints = 0;
      for (const p of projected) {
        if (p.s > sStart + inset && p.s < sEnd - inset && p.z > sill + inset && p.z < head - inset) {
          gapPoints++;
        } else if (p.s >= sStart - borderWidth && p.s <= sEnd + borderWidth && p.z >= sill - borderWidth && p.z <= head + borderWidth) {
          if (p.s < sStart || p.s > sEnd || p.z < sill || p.z > head) surroundingPoints++;
        }
      }
      if (surroundingPoints < 6) continue;

      let kind: WallOpeningKind = "opening";
      if (sill <= 100 && hasWallAbove) kind = "door";
      else if (sill > 100 && hasWallBelow && hasWallAbove) kind = "window";

      const rectangularity = compCells / (spanCols * spanRows);
      const gapArea = Math.max(1, width * height);
      const outerW = Math.min(len, sEnd + borderWidth) - Math.max(0, sStart - borderWidth);
      const outerH = Math.min(wallHeightMm, head + borderWidth) - Math.max(0, sill - borderWidth);
      const borderArea = Math.max(1, outerW * outerH - gapArea);
      const gapDensity = gapPoints / gapArea;
      const borderDensity = surroundingPoints / borderArea;
      const densityContrast = borderDensity > 0 ? Math.max(0, Math.min(1, 1 - gapDensity / borderDensity)) : 0;
      const expectedSupports = [leftSupport, rightSupport, ...(hasWallAbove ? [topSupport] : []), ...(hasWallBelow ? [bottomSupport] : [])];
      const supportMean = expectedSupports.reduce((a, b) => a + b, 0) / expectedSupports.length;
      const confidence = round(Math.max(0, Math.min(1, rectangularity * 0.35 + densityContrast * 0.4 + supportMean * 0.25)), 2);

      openings.push({
        alongMm: round((sStart + sEnd) / 2),
        widthMm: round(width),
        sillMm: round(sill),
        heightMm: round(height),
        headMm: round(head),
        confidence,
        kind,
        surroundingPoints,
        gapPoints,
      });
    }
  }

  openings.sort((a, b) => a.alongMm - b.alongMm || a.sillMm - b.sillMm);
  return {
    wallLengthMm: round(len),
    wallHeightMm: round(wallHeightMm),
    pointCount: projected.length,
    coverage,
    unmeasuredSpans,
    openings,
  };
}
