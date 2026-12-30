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
