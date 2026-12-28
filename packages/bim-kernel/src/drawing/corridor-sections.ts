import { geometryAt } from "../math/geometry-index";
import { formatter, PROFILE_METRIC_MM } from "@permitzip/bim-units";
import { lengthText, type UnitSystem } from "../display-units";
import type { ProfileBandRow } from "../documents";
import { alignment3dLengthMm, stationAtDistanceMm, evaluateAlignmentFrame, evaluateHorizontal2d, type Alignment3dSpec } from "../math/alignment-3d";

/**
 * Deterministic corridor cross-section strips, developed (unrolled) longitudinal
 * elevation projection, alignment profile data bands (curvature / grade / cant),
 * and chainage cropping for bridges, viaducts, railways, and linear infrastructure.
 */

export interface CorridorMeshInput {
  readonly id: string;
  readonly kind?: string;
  readonly label?: string;
  /** Interleaved `[x0, y0, z0, ...]` in world mm (float64 or Float32Array). */
  readonly positionsMm: ArrayLike<number>;
  /** Triangle vertex index triples. */
  readonly indices: ArrayLike<number>;
}

export interface CorridorSectionSegment {
  readonly elementId: string;
  readonly kind?: string;
  /** Start point in cross-section frame: `u` lateral offset from centerline (mm, +left), `v` world elevation Z (mm). */
  readonly a: { readonly u: number; readonly v: number };
  readonly b: { readonly u: number; readonly v: number };
}

export interface CorridorCrossSectionStrip {
  /** Station distance along the alignment (mm from alignment start). */
  readonly distanceAlongMm: number;
  /** Chainage label value (`startStationMm + distanceAlongMm`, mm). */
  readonly chainageMm: number;
  /** Centerline world point at this station (mm). */
  readonly centerlineMm: { readonly x: number; readonly y: number; readonly z: number };
  /** Horizontal curvature `1 / R` (1/mm) and signed radius `R` (mm, null on tangent). */
  readonly horizontalRadiusMm: number | null;
  /** Longitudinal grade (`dz / ds`). */
  readonly grade: number;
  /** Applied cant / superelevation angle (rad) and cant height difference (mm). */
  readonly cantRad: number;
  readonly cantMm: number;
  /** 2D cross-section cut segments perpendicular to the alignment tangent. */
  readonly segments: readonly CorridorSectionSegment[];
  /** Bounding box of cut geometry in section `(u, v)` coordinates, or null if empty. */
  readonly boundsUv: {
    readonly minU: number;
    readonly maxU: number;
    readonly minV: number;
    readonly maxV: number;
  } | null;
}

export interface DevelopedElevationEnvelope {
  readonly elementId: string;
  readonly kind?: string;
  readonly label?: string;
  readonly minStationMm: number;
  readonly maxStationMm: number;
  readonly minElevationMm: number;
  readonly maxElevationMm: number;
  /** Sampled `[stationMm, minZMm, maxZMm]` bins along the corridor for deterministic longitudinal outlines. */
  readonly bins: ReadonlyArray<{ readonly stationMm: number; readonly minZMm: number; readonly maxZMm: number }>;
}

export interface ChainageFilterableElement {
  readonly id: string;
  readonly boundsMm?: {
    readonly minX: number;
    readonly minY: number;
    readonly maxX: number;
    readonly maxY: number;
  };
  readonly centerMm?: { readonly x: number; readonly y: number };
}

/**
 * Intersects a single 3D triangle `(p0, p1, p2)` with a plane passing through `origin`
 * with unit normal `normal`. Returns the 2 intersection points when the triangle crosses the plane.
 */
function intersectTriangleWithPlane(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  ox: number,
  oy: number,
  oz: number,
  nx: number,
  ny: number,
  nz: number,
): readonly [readonly [number, number, number], readonly [number, number, number]] | null {
  const da = (ax - ox) * nx + (ay - oy) * ny + (az - oz) * nz;
  const db = (bx - ox) * nx + (by - oy) * ny + (bz - oz) * nz;
  const dc = (cx - ox) * nx + (cy - oy) * ny + (cz - oz) * nz;

  const eps = 1e-6;
  const allPos = da > eps && db > eps && dc > eps;
  const allNeg = da < -eps && db < -eps && dc < -eps;
  if (allPos || allNeg) return null;

  const hits: Array<readonly [number, number, number]> = [];
  const checkEdge = (
    x1: number,
    y1: number,
    z1: number,
    d1: number,
    x2: number,
    y2: number,
    z2: number,
    d2: number,
  ) => {
    // Visit each on-plane vertex once. Interior crossings always have
    // opposite signs, so the interpolation denominator cannot vanish.
    if (Math.abs(d1) <= eps) hits.push([x1, y1, z1]);
    else if ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) {
      const t = d1 / (d1 - d2);
      hits.push([x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, z1 + (z2 - z1) * t]);
    }
  };

  checkEdge(ax, ay, az, da, bx, by, bz, db);
  checkEdge(bx, by, bz, db, cx, cy, cz, dc);
  checkEdge(cx, cy, cz, dc, ax, ay, az, da);

  const p0 = hits[0];
  let best = hits[1];
  if (!p0 || !best) return null;
  let bestDist2 = -1;
  for (let i = 1; i < hits.length; i++) {
    const h = geometryAt(hits, i);
    const d2 = (h[0] - p0[0]) ** 2 + (h[1] - p0[1]) ** 2 + (h[2] - p0[2]) ** 2;
    if (d2 > bestDist2) {
      bestDist2 = d2;
      best = h;
    }
  }
  if (bestDist2 < 1e-4) return null;
  return [p0, best];
}

/**
 * Slices a set of 3D corridor meshes with vertical cross-section planes perpendicular
 * to `alignment` at each requested `distanceAlongMm` station.
 */
export function sliceCorridorCrossSections(
  alignment: Alignment3dSpec,
  meshes: readonly CorridorMeshInput[],
  stationsMm: readonly number[],
  options?: { readonly maxHalfWidthMm?: number },
): readonly CorridorCrossSectionStrip[] {
  const maxHalfWidthMm = options?.maxHalfWidthMm ?? 100_000;
  const railGaugeMm = alignment.railHeadDistanceMm ?? 1500;
  const strips: CorridorCrossSectionStrip[] = [];

  // Precompute per-mesh 3D AABBs once so cut planes skip non-intersecting meshes in O(1).
  const meshBoxes = meshes.map((m) => {
    const p = m.positionsMm;
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i + 2 < p.length; i += 3) {
      const x = p[i], y = p[i + 1], z = p[i + 2];
      if (x === undefined || y === undefined || z === undefined ||
          !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return { m, minX, minY, minZ, maxX, maxY, maxZ, valid: false };
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    return { m, minX, minY, minZ, maxX, maxY, maxZ, valid: Number.isFinite(minX) };
  });

  for (const s of stationsMm) {
    const frame = evaluateAlignmentFrame(alignment, s);
    const horiz = evaluateHorizontal2d(alignment.horizontal, s);
    // Horizontal unit tangent & left-normal so vertical cross-section plane is strictly plumb.
    const nx = Math.cos(horiz.directionRad);
    const ny = Math.sin(horiz.directionRad);
    const nz = 0;
    // Lateral +U axis points left of tangent: (-ny, nx, 0).
    const ux = -ny;
    const uy = nx;
    const ox = frame.origin.x;
    const oy = frame.origin.y;
    const oz = frame.origin.z;

    const segments: CorridorSectionSegment[] = [];
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;

    for (const box of meshBoxes) {
      if (!box.valid) continue;
      // Fast plane-vs-AABB test: project AABB extremal corners onto plane normal (nx, ny, 0).
      const dMin = (nx >= 0 ? box.minX : box.maxX) * nx + (ny >= 0 ? box.minY : box.maxY) * ny - (ox * nx + oy * ny);
      const dMax = (nx >= 0 ? box.maxX : box.minX) * nx + (ny >= 0 ? box.maxY : box.minY) * ny - (ox * nx + oy * ny);
      if (dMin > 1 || dMax < -1) continue;
      const uMin = (ux >= 0 ? box.minX : box.maxX) * ux + (uy >= 0 ? box.minY : box.maxY) * uy - (ox * ux + oy * uy);
      const uMax = (ux >= 0 ? box.maxX : box.minX) * ux + (uy >= 0 ? box.maxY : box.minY) * uy - (ox * ux + oy * uy);
      if (uMin > maxHalfWidthMm || uMax < -maxHalfWidthMm) continue;
      const m = box.m;
      const p = m.positionsMm;
      const idx = m.indices;
      for (let i = 0; i + 2 < idx.length; i += 3) {
        const a = idx[i], b = idx[i + 1], c = idx[i + 2];
        if (a === undefined || b === undefined || c === undefined ||
            !Number.isInteger(a) || !Number.isInteger(b) || !Number.isInteger(c) ||
            a < 0 || b < 0 || c < 0 || Math.max(a, b, c) * 3 + 2 >= p.length) continue;
        const i0 = a * 3, i1 = b * 3, i2 = c * 3;
        const hit = intersectTriangleWithPlane(
          geometryAt(p, i0),
          geometryAt(p, i0 + 1),
          geometryAt(p, i0 + 2),
          geometryAt(p, i1),
          geometryAt(p, i1 + 1),
          geometryAt(p, i1 + 2),
          geometryAt(p, i2),
          geometryAt(p, i2 + 1),
          geometryAt(p, i2 + 2),
          ox,
          oy,
          oz,
          nx,
          ny,
          nz,
        );
        if (!hit) continue;
        const [h0, h1] = hit;
        let u0 = (h0[0] - ox) * ux + (h0[1] - oy) * uy;
        let v0 = h0[2];
        let u1 = (h1[0] - ox) * ux + (h1[1] - oy) * uy;
        let v1 = h1[2];
        // A wide deck can cross both crop edges without an endpoint in the view.
        if (Math.min(u0, u1) > maxHalfWidthMm || Math.max(u0, u1) < -maxHalfWidthMm) continue;
        if (Math.abs(u0) > maxHalfWidthMm || Math.abs(u1) > maxHalfWidthMm) {
          const slope = (v1 - v0) / (u1 - u0);
          const clip = (u: number) => Math.min(maxHalfWidthMm, Math.max(-maxHalfWidthMm, u));
          v0 += (clip(u0) - u0) * slope;
          v1 += (clip(u1) - u1) * slope;
          u0 = clip(u0);
          u1 = clip(u1);
        }
        segments.push({
          elementId: m.id,
          ...(m.kind ? { kind: m.kind } : {}),
          a: { u: u0, v: v0 },
          b: { u: u1, v: v1 },
        });
        if (u0 < minU) minU = u0;
        if (u0 > maxU) maxU = u0;
        if (u1 < minU) minU = u1;
        if (u1 > maxU) maxU = u1;
        if (v0 < minV) minV = v0;
        if (v0 > maxV) maxV = v0;
        if (v1 < minV) minV = v1;
        if (v1 > maxV) maxV = v1;
      }
    }

    const absK = Math.abs(horiz.curvaturePerMm);
    const horizontalRadiusMm = absK > 1e-11 ? Math.round((1 / horiz.curvaturePerMm) * 10) / 10 : null;
    const cantMm = Math.round(Math.sin(frame.cantRad) * railGaugeMm * 10) / 10;

    strips.push({
      distanceAlongMm: s,
      chainageMm: frame.stationMm,
      centerlineMm: { x: frame.origin.x, y: frame.origin.y, z: frame.origin.z },
      horizontalRadiusMm,
      grade: frame.gradient,
      cantRad: frame.cantRad,
      cantMm,
      segments,
      boundsUv: Number.isFinite(minU) ? { minU, maxU, minV, maxV } : null,
    });
  }

  return strips;
}

/**
 * Unrolls/projects 3D meshes along a curved alignment into developed longitudinal
 * `(stationMm, elevationMm)` envelopes suitable for bridge/rail elevation sheets.
 */
export function projectDevelopedElevation(
  alignment: Alignment3dSpec,
  meshes: readonly CorridorMeshInput[],
  options?: { readonly binSizeMm?: number; readonly sampleStepMm?: number },
): readonly DevelopedElevationEnvelope[] {
  const totalLen = Math.max(1, alignment3dLengthMm(alignment));
  const sampleStepMm = Math.max(500, options?.sampleStepMm ?? 2000);
  const binSizeMm = Math.max(500, options?.binSizeMm ?? 2000);

  // Pre-sample centerline polyline for fast nearest-station projection.
  const samples: Array<{ readonly s: number; readonly x: number; readonly y: number; readonly tx: number; readonly ty: number }> = [];
  const count = Math.max(2, Math.ceil(totalLen / sampleStepMm) + 1);
  for (let i = 0; i < count; i++) {
    const s = (i / (count - 1)) * totalLen;
    const f = evaluateAlignmentFrame(alignment, s);
    samples.push({ s, x: f.origin.x, y: f.origin.y, tx: Math.cos(f.directionRad), ty: Math.sin(f.directionRad) });
  }

  // Spatial grid index over centerline samples so projecting large meshes is O(vertices).
  const cellMm = Math.max(25_000, sampleStepMm * 4);
  const grid = new Map<string, number[]>();
  for (let i = 0; i < samples.length; i++) {
    const sp = geometryAt(samples, i);
    const gx = Math.floor(sp.x / cellMm);
    const gy = Math.floor(sp.y / cellMm);
    const key = `${gx},${gy}`;
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push(i);
  }

  const projectXYToStation = (x: number, y: number): number => {
    const gx = Math.floor(x / cellMm);
    const gy = Math.floor(y / cellMm);
    let bestIdx = -1;
    let bestD2 = Infinity;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = grid.get(`${gx + dx},${gy + dy}`);
        if (!bucket) continue;
        for (const i of bucket) {
          const sp = geometryAt(samples, i);
          const d2 = (x - sp.x) ** 2 + (y - sp.y) ** 2;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestIdx = i;
          }
        }
      }
    }
    if (bestIdx < 0) {
      for (let i = 0; i < samples.length; i++) {
        const sp = geometryAt(samples, i);
        const d2 = (x - sp.x) ** 2 + (y - sp.y) ** 2;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestIdx = i;
        }
      }
    }
    if (bestIdx < 0) return NaN;
    const sp = geometryAt(samples, bestIdx);
    const along = (x - sp.x) * sp.tx + (y - sp.y) * sp.ty;
    return Math.max(0, Math.min(totalLen, sp.s + along));
  };

  const results: DevelopedElevationEnvelope[] = [];
  for (const m of meshes) {
    const p = m.positionsMm;
    if (p.length < 3) continue;
    let minS = Infinity;
    let maxS = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    const binsMap = new Map<number, { minZ: number; maxZ: number }>();

    for (let i = 0; i + 2 < p.length; i += 3) {
      const x = p[i], y = p[i + 1], z = p[i + 2];
      const s = x === undefined || y === undefined ? NaN : projectXYToStation(x, y);
      if (!Number.isFinite(s) || z === undefined || !Number.isFinite(z)) {
        minS = NaN;
        break;
      }
      const station = stationAtDistanceMm(alignment, s);
      if (station < minS) minS = station;
      if (station > maxS) maxS = station;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
      const binIdx = Math.round(s / binSizeMm);
      const prev = binsMap.get(binIdx);
      if (prev) {
        if (z < prev.minZ) prev.minZ = z;
        if (z > prev.maxZ) prev.maxZ = z;
      } else {
        binsMap.set(binIdx, { minZ: z, maxZ: z });
      }
    }
    if (!Number.isFinite(minS)) continue;
    const bins = [...binsMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([binIdx, b]) => ({
        stationMm: stationAtDistanceMm(alignment, Math.min(totalLen, binIdx * binSizeMm)),
        minZMm: b.minZ,
        maxZMm: b.maxZ,
      }));
    results.push({
      elementId: m.id,
      ...(m.kind ? { kind: m.kind } : {}),
      ...(m.label ? { label: m.label } : {}),
      minStationMm: minS,
      maxStationMm: maxS,
      minElevationMm: minZ,
      maxElevationMm: maxZ,
      bins,
    });
  }
  return results;
}

// Radius is a corridor-scale measurement. Keep metric bands compact in metres.
const radiusMetres = formatter("length", PROFILE_METRIC_MM, { unit: "m", precision: { kind: "decimals", digits: 3 }, trimZeros: true });

/**
 * Generates horizontal curvature/radius, vertical grade, and applied cant `ProfileBandRow[]`
 * compatible with `renderProfileView` (`profile-view.ts`).
 */
export function buildAlignmentProfileBands(
  alignment: Alignment3dSpec,
  stationsMm: readonly number[],
  units: UnitSystem = "metric",
): readonly ProfileBandRow[] {
  const railGaugeMm = alignment.railHeadDistanceMm ?? 1500;
  const radiusEntries: Array<{ readonly stationMm: number; readonly text: string }> = [];
  const gradeEntries: Array<{ readonly stationMm: number; readonly text: string }> = [];
  const cantEntries: Array<{ readonly stationMm: number; readonly text: string }> = [];

  for (const s of stationsMm) {
    const f = evaluateAlignmentFrame(alignment, s);
    const h = evaluateHorizontal2d(alignment.horizontal, s);
    const st = f.stationMm;
    const absK = Math.abs(h.curvaturePerMm);
    const radiusMm = absK > 1e-11 ? 1 / h.curvaturePerMm : null;
    const radiusText = radiusMm === null ? "TAN" : `R=${units === "metric" ? radiusMetres(radiusMm / 1000) : lengthText(radiusMm, units)}`;
    const gradePct = (f.gradient * 100).toFixed(2);
    const cantMm = Math.sin(f.cantRad) * railGaugeMm;
    radiusEntries.push({ stationMm: st, text: radiusText });
    gradeEntries.push({ stationMm: st, text: `${gradePct}%` });
    cantEntries.push({ stationMm: st, text: lengthText(cantMm, units) });
  }

  return [
    { label: "Horiz Radius", values: radiusEntries },
    { label: "Vert Grade", values: gradeEntries },
    { label: "Applied Cant", values: cantEntries },
  ];
}

/**
 * Fast chainage-window cropping filter: returns element IDs whose 2D bounds or center
 * fall within `[minDistanceMm, maxDistanceMm]` (plus optional lateral corridor half-width)
 * along `alignment`.
 */
export function filterElementsByChainage<T extends ChainageFilterableElement>(
  alignment: Alignment3dSpec,
  elements: readonly T[],
  minDistanceMm: number,
  maxDistanceMm: number,
  options?: { readonly maxLateralMm?: number; readonly sampleStepMm?: number },
): readonly T[] {
  const totalLen = Math.max(1, alignment3dLengthMm(alignment));
  const lo = Math.max(0, Math.min(minDistanceMm, maxDistanceMm));
  const hi = Math.min(totalLen, Math.max(minDistanceMm, maxDistanceMm));
  if (hi < lo) return [];
  const maxLat = options?.maxLateralMm ?? 80_000;
  const step = Math.max(1000, options?.sampleStepMm ?? 5000);

  // Build bounding box around the requested chainage window for O(1) AABB culling first.
  let winMinX = Infinity;
  let winMinY = Infinity;
  let winMaxX = -Infinity;
  let winMaxY = -Infinity;
  const samples: Array<{ readonly s: number; readonly x: number; readonly y: number; readonly tx: number; readonly ty: number }> = [];
  const n = Math.max(2, Math.ceil((hi - lo) / step) + 1);
  for (let i = 0; i < n; i++) {
    const s = lo + ((hi - lo) * i) / (n - 1);
    const f = evaluateAlignmentFrame(alignment, s);
    samples.push({ s, x: f.origin.x, y: f.origin.y, tx: Math.cos(f.directionRad), ty: Math.sin(f.directionRad) });
    if (f.origin.x < winMinX) winMinX = f.origin.x;
    if (f.origin.x > winMaxX) winMaxX = f.origin.x;
    if (f.origin.y < winMinY) winMinY = f.origin.y;
    if (f.origin.y > winMaxY) winMaxY = f.origin.y;
  }
  winMinX -= maxLat;
  winMinY -= maxLat;
  winMaxX += maxLat;
  winMaxY += maxLat;

  const out: T[] = [];
  for (const el of elements) {
    let cx: number;
    let cy: number;
    let pad = 0;
    if (el.boundsMm) {
      const b = el.boundsMm;
      if (b.maxX < winMinX || b.minX > winMaxX || b.maxY < winMinY || b.minY > winMaxY) continue;
      cx = (b.minX + b.maxX) / 2;
      cy = (b.minY + b.maxY) / 2;
      pad = Math.hypot(b.maxX - b.minX, b.maxY - b.minY) / 2;
    } else if (el.centerMm) {
      cx = el.centerMm.x;
      cy = el.centerMm.y;
      if (cx < winMinX || cx > winMaxX || cy < winMinY || cy > winMaxY) continue;
    } else {
      continue;
    }
    let best = geometryAt(samples, 0);
    let bestD2 = Infinity;
    for (const sp of samples) {
      const d2 = (cx - sp.x) ** 2 + (cy - sp.y) ** 2;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = sp;
      }
    }
    const dx = cx - best.x;
    const dy = cy - best.y;
    const sProj = best.s + dx * best.tx + dy * best.ty;
    const lat = Math.abs(-dx * best.ty + dy * best.tx);
    if (sProj >= lo - pad && sProj <= hi + pad && lat <= maxLat + pad) {
      out.push(el);
    }
  }
  return out;
}
