import { signedTriangleMeshVolumeM3 } from "@permitzip/bim-pack/runtime";
import { exteriorDistance, HOST_TOLERANCE_MM } from "./exterior";
import { geometryAt, triangulateProfileLoops, type RunPoint, type Vec2 } from "@permitzip/bim-kernel";

/**
 * Pure-TypeScript parametric cast-in-place reinforced concrete geometry engine.
 *
 * Models civil/structural concrete structures (headwalls, wingwalls, apron slabs, cutoff toes,
 * retaining walls, culverts, abutments, footings) as an assembly of watertight axis-aligned or
 * sloped-top concrete blocks (`ConcreteRegion`), with exact circular/rectangular penetration
 * subtraction (`RcPenetrationSpec`) and horizontal construction-joint / kicker planes
 * (`RcConstructionJointSpec`).
 *
 * Every mesh is watertight, outward-oriented (verified by signed tetrahedron volume matching
 * exact analytical volume), and supports fast 3D point-containment and signed cover distance queries.
 */

export const CONCRETE_REGION_ROLES = [
  "apron_slab",
  "cutoff_toe",
  "back_wall",
  "wingwall",
  "haunch",
  "footing",
  "pier",
  "abutment",
  "culvert_wall",
  "culvert_roof",
  "generic",
] as const;

export type ConcreteRegionRole = (typeof CONCRETE_REGION_ROLES)[number];

/**
 * One solid concrete block in world millimetres:
 * - Plan footprint `[minX, maxX] × [minY, maxY]`
 * - Vertical span from `baseZMm` up to a flat or linearly sloped top (`topZAtMinXMm`..`topZAtMaxXMm`
 *   or `topZAtMinYMm`..`topZAtMaxYMm`), supporting sloped headwall wingwalls directly!
 */
export interface ConcreteRegion {
  readonly id: string;
  readonly name: string;
  readonly role: ConcreteRegionRole;
  readonly minXMm: number;
  readonly maxXMm: number;
  readonly minYMm: number;
  readonly maxYMm: number;
  readonly baseZMm: number;
  /** Flat top elevation (mm) when no slope axis is specified. */
  readonly topZMm: number;
  /** Optional linear top slope along X or Y: top elevation at min and max of that axis. */
  readonly topSlope?: {
    readonly axis: "x" | "y";
    readonly startZMm: number;
    readonly endZMm: number;
  };
}

export interface ConcreteStructureSpec {
  readonly id: string;
  readonly levelId: string;
  readonly name: string;
  readonly concreteGrade: string;
  /** Default nominal concrete cover in millimetres (e.g. 55, 65, 70). */
  readonly nominalCoverMm: number;
  /** When true, renders semi-transparently in 3D so embedded rebar cages remain visible. */
  readonly translucent?: boolean;
  readonly regions: readonly ConcreteRegion[];
  readonly note?: string;
}

export interface RcConstructionJointSpec {
  readonly id: string;
  readonly levelId: string;
  /** Concrete structure element id this joint belongs to. */
  readonly hostId: string;
  /** Label shown on sections and elevations (e.g. "C.J."). */
  readonly label: string;
  /** World elevation of the horizontal construction joint plane (mm). */
  readonly elevationMm: number;
  /** Reference base slab top elevation (mm) from which kicker height is measured (`kickerHeightMm = elevationMm - baseSlabTopZMm`). */
  readonly baseSlabTopZMm: number;
  /** Optional region ids crossed by this joint (defaults to all vertical walls in host). */
  readonly regionIds?: readonly string[];
  /** Cached 2D plan bounds of the host structure so plan/section spatial queries always include this joint. */
  readonly bounds2d?: { readonly minXMm: number; readonly maxXMm: number; readonly minYMm: number; readonly maxYMm: number };
  readonly note?: string;
}

export const PENETRATION_SHAPES = ["circle", "rectangle"] as const;
export type PenetrationShape = (typeof PENETRATION_SHAPES)[number];

export interface RcPenetrationSpec {
  readonly id: string;
  readonly levelId: string;
  readonly hostId: string;
  /** Region id within the concrete structure through which this opening cuts (e.g. "back_wall"). */
  readonly regionId: string;
  readonly name: string;
  readonly shape: PenetrationShape;
  /** Axis through the wall thickness along which the tunnel runs ("x" or "y"). */
  readonly throughAxis: "x" | "y";
  /** Center of the opening in the wall face plane `(u, z)` in world millimetres (u = y if throughAxis="x", u = x if throughAxis="y"). */
  readonly centerUMm: number;
  readonly centerZMm: number;
  /** Diameter (mm) when `shape === "circle"`. */
  readonly diameterMm?: number;
  /** Width along u and height along z (mm) when `shape === "rectangle"`. */
  readonly widthMm?: number;
  readonly heightMm?: number;
  /** Cached 2D plan bounds of the penetrated region so plan/section spatial queries always include this penetration. */
  readonly bounds2d?: { readonly minXMm: number; readonly maxXMm: number; readonly minYMm: number; readonly maxYMm: number };
  readonly note?: string;
}

/** The same dimensions govern opening cuts, annotations and host intersection tests. */
export type SizedPenetration = RcPenetrationSpec & (
  | { readonly shape: "circle"; readonly diameterMm: number }
  | { readonly shape: "rectangle"; readonly widthMm: number; readonly heightMm: number }
);

export function hasOpeningSize(p: RcPenetrationSpec): p is SizedPenetration {
  const positive = (n: number | undefined) => n !== undefined && Number.isFinite(n) && n > 0;
  return p.shape === "circle" ? positive(p.diameterMm) : p.shape === "rectangle" && positive(p.widthMm) && positive(p.heightMm);
}

export interface ConcreteMesh {
  readonly positionsMm: Float64Array;
  readonly indices: Uint32Array;
  readonly boundsMm: { readonly min: RunPoint; readonly max: RunPoint } | null;
}

const EPS = 1e-6;

/** Top elevation of a concrete region at plan coordinates `(x, y)` in mm. */
export function regionTopZAt(r: ConcreteRegion, x: number, y: number): number {
  if (!r.topSlope) return r.topZMm;
  if (r.topSlope.axis === "x") {
    const span = r.maxXMm - r.minXMm;
    const t = span > EPS ? Math.max(0, Math.min(1, (x - r.minXMm) / span)) : 0;
    return r.topSlope.startZMm + (r.topSlope.endZMm - r.topSlope.startZMm) * t;
  }
  const span = r.maxYMm - r.minYMm;
  const t = span > EPS ? Math.max(0, Math.min(1, (y - r.minYMm) / span)) : 0;
  return r.topSlope.startZMm + (r.topSlope.endZMm - r.topSlope.startZMm) * t;
}

/** Exact analytical gross volume (m³) of one concrete region. */
export function regionVolumeM3(r: ConcreteRegion): number {
  const dx = Math.max(0, r.maxXMm - r.minXMm);
  const dy = Math.max(0, r.maxYMm - r.minYMm);
  const avgTop = r.topSlope ? (r.topSlope.startZMm + r.topSlope.endZMm) / 2 : r.topZMm;
  const h = Math.max(0, avgTop - r.baseZMm);
  return (dx * dy * h) / 1e9;
}

/** Exact analytical void volume (m³) removed by a penetration through its host region. */
export function penetrationVolumeM3(pen: RcPenetrationSpec, hostRegion: ConcreteRegion): number {
  const thickness = pen.throughAxis === "x" ? Math.max(0, hostRegion.maxXMm - hostRegion.minXMm) : Math.max(0, hostRegion.maxYMm - hostRegion.minYMm);
  if (!(thickness > EPS) || !hasOpeningSize(pen)) return 0;
  if (pen.shape === "circle") {
    const d = pen.diameterMm;
    return (Math.PI * (d / 2) * (d / 2) * thickness) / 1e9;
  }
  return (pen.widthMm * pen.heightMm * thickness) / 1e9;
}

/** Normalized area of a rectangle or circular segment below a horizontal cut. */
function openingFractionBelow(pen: RcPenetrationSpec, elevationMm: number): number {
  const size = pen.shape === "circle" ? pen.diameterMm : pen.heightMm;
  if (!size) return 0;
  const t = 2 * (elevationMm - pen.centerZMm) / size;
  if (t <= -1) return 0;
  if (t >= 1) return 1;
  if (pen.shape === "rectangle") return (1 + t) / 2;
  return (Math.acos(-t) + t * Math.sqrt(1 - t * t)) / Math.PI;
}

/** Exact net concrete volume (m³) and pour split below/above an optional construction joint. */
export function computeConcreteVolumeSummary(
  spec: ConcreteStructureSpec,
  penetrations: readonly RcPenetrationSpec[] = [],
  joint?: RcConstructionJointSpec,
): {
  readonly grossVolumeM3: number;
  readonly voidVolumeM3: number;
  readonly netVolumeM3: number;
  readonly lowerPourVolumeM3: number;
  readonly upperPourVolumeM3: number;
  readonly kickerHeightMm: number | null;
} {
  const byId = new Map(spec.regions.map((r) => [r.id, r]));
  let gross = 0;
  let lower = 0;
  let upper = 0;
  for (const r of spec.regions) {
    const v = regionVolumeM3(r);
    gross += v;
    if (!joint) {
      lower += v;
      continue;
    }
    const zSplit = joint.elevationMm;
    const minTop = r.topSlope ? Math.min(r.topSlope.startZMm, r.topSlope.endZMm) : r.topZMm;
    const maxTop = r.topSlope ? Math.max(r.topSlope.startZMm, r.topSlope.endZMm) : r.topZMm;
    if (zSplit >= maxTop) {
      lower += v;
    } else if (zSplit <= r.baseZMm) {
      upper += v;
    } else if (zSplit <= minTop) {
      const dx = Math.max(0, r.maxXMm - r.minXMm);
      const dy = Math.max(0, r.maxYMm - r.minYMm);
      const below = (dx * dy * (zSplit - r.baseZMm)) / 1e9;
      lower += below;
      upper += Math.max(0, v - below);
    } else {
      // The portion above the joint is a triangular wedge, independent
      // of which end of the wall is higher.
      const rise = maxTop - zSplit;
      const area = (r.maxXMm - r.minXMm) * (r.maxYMm - r.minYMm);
      const above = area * rise * (rise / (maxTop - minTop)) / 2e9;
      const below = v - above;
      lower += below;
      upper += Math.max(0, v - below);
    }
  }
  let voids = 0;
  for (const pen of penetrations) {
    if (pen.hostId !== spec.id) continue;
    const hostReg = byId.get(pen.regionId);
    if (!hostReg) continue;
    const pv = penetrationVolumeM3(pen, hostReg);
    voids += pv;
    const below = joint ? pv * openingFractionBelow(pen, joint.elevationMm) : pv;
    upper = Math.max(0, upper - (pv - below));
    lower = Math.max(0, lower - below);
  }
  const net = Math.max(0, gross - voids);
  return {
    grossVolumeM3: gross,
    voidVolumeM3: voids,
    netVolumeM3: net,
    lowerPourVolumeM3: lower,
    upperPourVolumeM3: upper,
    kickerHeightMm: joint ? joint.elevationMm - joint.baseSlabTopZMm : null,
  };
}

/**
 * Build a watertight, outward-oriented triangle mesh for one concrete region,
 * cleanly subtracting any hosted circular or rectangular through-wall penetration
 * (with interior tunnel barrel faces).
 */
function appendRegionMesh(
  region: ConcreteRegion,
  pens: readonly SizedPenetration[],
  pos: number[],
  idx: number[],
): boolean {
  const { minXMm: x0, maxXMm: x1, minYMm: y0, maxYMm: y1, baseZMm: zb } = region;
  if (!(x1 > x0 + EPS && y1 > y0 + EPS)) return false;

  // Standard 8-corner hexahedron (handles both flat-top boxes and sloped-top wingwalls cleanly!).
  const z00 = regionTopZAt(region, x0, y0);
  const z10 = regionTopZAt(region, x1, y0);
  const z11 = regionTopZAt(region, x1, y1);
  const z01 = regionTopZAt(region, x0, y1);
  if (Math.min(z00, z10, z11, z01) <= zb + EPS) return false;

  const base = pos.length / 3;
  // 0..3 bottom CCW from above: (x0,y0), (x1,y0), (x1,y1), (x0,y1)
  // 4..7 top CCW from above:    (x0,y0), (x1,y0), (x1,y1), (x0,y1)
  pos.push(
    x0, y0, zb,
    x1, y0, zb,
    x1, y1, zb,
    x0, y1, zb,
    x0, y0, z00,
    x1, y0, z10,
    x1, y1, z11,
    x0, y1, z01,
  );
  const quad = (a: number, b: number, c: number, d: number) => {
    idx.push(base + a, base + b, base + c, base + a, base + c, base + d);
  };
  // Bottom (-Z): CW from above -> (0, 3, 2, 1)
  quad(0, 3, 2, 1);
  // Top (+Z): CCW from above -> (4, 5, 6, 7)
  quad(4, 5, 6, 7);
  // Cut both ends of every tunnel into the actual wall faces, including
  // sloped tops. Share rim indices with the barrel for a closed mesh.
  for (const axis of ["x", "y"] as const) {
    const throughX = axis === "x";
    const low = throughX ? [3, 0, 4, 7] : [0, 1, 5, 4];
    const high = throughX ? [1, 2, 6, 5] : [2, 3, 7, 6];
    const holes = pens.filter(p => p.regionId === region.id && p.throughAxis === axis).map(openingLoop);
    const ends = [low, high].map((corners, end) => {
      const t = throughX ? (end ? x1 : x0) : (end ? y1 : y0);
      const outer = corners.map(i => {
        const id = base + i;
        return { id, x: geometryAt(pos, id * 3 + (throughX ? 1 : 0)), y: geometryAt(pos, id * 3 + 2) };
      });
      const rings = holes.map(loop => loop.map(({ x, y }) => {
        const id = pos.length / 3;
        if (throughX) pos.push(t, x, y);
        else pos.push(x, t, y);
        return { x, y, id };
      }));
      const face = triangulateProfileLoops(outer, rings);
      // A face can pass the area check even if a narrow rim collapsed into a
      // line. Every boundary vertex must participate in the perforated face.
      const vertices = outer.length + rings.reduce((n, ring) => n + ring.length, 0);
      if (!face || face.length !== 3 * (vertices + 2 * rings.length - 2) || new Set(face).size !== vertices) return null;
      for (const i of face) idx.push(i);
      return rings;
    });
    const [back, front] = ends;
    if (!back || !front) return false;
    for (const [k, ring] of back.entries()) {
      const opposite = front[k];
      if (!opposite || opposite.length !== ring.length) return false;
      for (let i = 0; i < ring.length; i++) {
        const j = (i + 1) % ring.length;
        const a = geometryAt(ring, i).id, b = geometryAt(ring, j).id, c = geometryAt(opposite, j).id, d = geometryAt(opposite, i).id;
        if (throughX) idx.push(a, d, c, a, c, b);
        else idx.push(a, b, c, a, c, d);
      }
    }
  }
  return true;
}

function openingLoop(p: SizedPenetration): Vec2[] {
  const x = p.centerUMm, y = p.centerZMm;
  if (p.shape === "rectangle") {
    const w = p.widthMm / 2, h = p.heightMm / 2;
    return [{ x: x - w, y: y - h }, { x: x + w, y: y - h }, { x: x + w, y: y + h }, { x: x - w, y: y + h }];
  }
  const r = p.diameterMm / 2;
  const count = 96;
  return Array.from({ length: count }, (_, i) => {
    const angle = 2 * Math.PI * i / count;
    return { x: x + r * Math.cos(angle), y: y + r * Math.sin(angle) };
  });
}

/** Build the complete watertight triangle mesh for a `ConcreteStructureSpec` and its penetrations. */
export function buildConcreteStructureMesh(
  spec: ConcreteStructureSpec,
  penetrations: readonly RcPenetrationSpec[] = [],
): ConcreteMesh {
  const pos: number[] = [];
  const idx: number[] = [];
  const hostedPens: SizedPenetration[] = [];
  for (const pen of penetrations) {
    if (pen.hostId !== spec.id) continue;
    if (!hasOpeningSize(pen)) return { positionsMm: new Float64Array(), indices: new Uint32Array(), boundsMm: null };
    hostedPens.push(pen);
  }
  for (const region of spec.regions) {
    if (hostedPens.some(p => p.regionId === region.id && !(penetrationVolumeM3(p, region) > 0)) ||
        !appendRegionMesh(region, hostedPens, pos, idx)) {
      return { positionsMm: new Float64Array(), indices: new Uint32Array(), boundsMm: null };
    }
  }
  const positionsMm = Float64Array.from(pos);
  const indices = Uint32Array.from(idx);
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i + 2 < positionsMm.length; i += 3) {
    const x = geometryAt(positionsMm, i);
    const y = geometryAt(positionsMm, i + 1);
    const z = geometryAt(positionsMm, i + 2);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  return {
    positionsMm,
    indices,
    boundsMm: Number.isFinite(minX) ? { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } } : null,
  };
}

/** Signed volume (m³) of a closed outward-oriented triangle mesh (for differential verification). */
export function signedMeshVolumeM3(mesh: ConcreteMesh): number {
  return signedTriangleMeshVolumeM3(mesh.positionsMm, mesh.indices);
}

/**
 * Signed distance (mm) from a 3D point to a concrete region's interior:
 * positive = distance inside to nearest concrete face, negative = distance outside!
 */
export function regionSignedDepthMm(r: ConcreteRegion, pt: RunPoint): number {
  const dx = Math.min(pt.x - r.minXMm, r.maxXMm - pt.x);
  const dy = Math.min(pt.y - r.minYMm, r.maxYMm - pt.y);
  const zBottom = pt.z - r.baseZMm;
  const topZ = regionTopZAt(r, pt.x, pt.y);
  // Perpendicular distance to sloped top plane: (topZ - pt.z) / sqrt(1 + slope^2)
  let slopeMag = 0;
  if (r.topSlope) {
    const span = r.topSlope.axis === "x" ? r.maxXMm - r.minXMm : r.maxYMm - r.minYMm;
    if (span > EPS) slopeMag = Math.abs(r.topSlope.endZMm - r.topSlope.startZMm) / span;
  }
  const zTop = (topZ - pt.z) / Math.hypot(1, slopeMag);
  return Math.min(dx, dy, zBottom, zTop);
}

/**
 * Signed distance (mm) from a 3D point to a penetration void's boundary:
 * negative = INSIDE the opening/spigot void (clash!), positive = clearance outside the opening!
 */
export function penetrationClearanceMm(pen: RcPenetrationSpec, hostRegion: ConcreteRegion, pt: RunPoint): number {
  const throughX = pen.throughAxis === "x";
  const tVal = throughX ? pt.x : pt.y;
  const tMin = throughX ? hostRegion.minXMm : hostRegion.minYMm;
  const tMax = throughX ? hostRegion.maxXMm : hostRegion.maxYMm;
  const uVal = throughX ? pt.y : pt.x;

  // Distance outside the tunnel's thickness extent along throughAxis.
  const outsideThrough = tVal < tMin ? tMin - tVal : tVal > tMax ? tVal - tMax : 0;

  let radialClearance: number;
  if (pen.shape === "circle") {
    const radius = (pen.diameterMm ?? 0) / 2;
    radialClearance = Math.hypot(uVal - pen.centerUMm, pt.z - pen.centerZMm) - radius;
  } else {
    const hw = (pen.widthMm ?? 0) / 2;
    const hh = (pen.heightMm ?? 0) / 2;
    const du = Math.abs(uVal - pen.centerUMm) - hw;
    const dz = Math.abs(pt.z - pen.centerZMm) - hh;
    if (du <= 0 && dz <= 0) radialClearance = Math.max(du, dz); // inside rectangle -> negative
    else radialClearance = Math.hypot(Math.max(0, du), Math.max(0, dz));
  }

  if (outsideThrough > 0) {
    return radialClearance < 0 ? outsideThrough : Math.hypot(outsideThrough, radialClearance);
  }
  return radialClearance;
}

/**
 * Compute concrete containment and exact cover depth (mm) for a 3D point inside a
 * multi-region concrete structure (accounting for internal shared interfaces between touching
 * regions AND subtracting penetration voids!).
 *
 * Returns `{ inside: boolean; coverToSurfaceMm: number; penetrationClearanceMm: number; clashingPenetrationId?: string }`.
 */
export function concretePointCover(
  spec: ConcreteStructureSpec,
  penetrations: readonly RcPenetrationSpec[],
  pt: RunPoint,
): {
  readonly inside: boolean;
  readonly coverToSurfaceMm: number;
  readonly penetrationClearanceMm: number;
  readonly clashingPenetrationId?: string;
} {
  const byId = new Map(spec.regions.map((r) => [r.id, r]));
  // Check penetrations first.
  let minPenClear = Infinity;
  let clashingPenId: string | undefined;
  for (const pen of penetrations) {
    if (pen.hostId !== spec.id) continue;
    const hostReg = byId.get(pen.regionId);
    if (!hostReg) continue;
    const c = penetrationClearanceMm(pen, hostReg, pt);
    if (c < minPenClear) {
      minPenClear = c;
      if (c < 0) clashingPenId = pen.id;
    }
  }

  // Containment: point is inside the union if inside ANY region and outside all penetrations.
  let bestDepth = -Infinity;
  for (const r of spec.regions) {
    const d = regionSignedDepthMm(r, pt);
    if (d > bestDepth) bestDepth = d;
  }

  if (bestDepth < -HOST_TOLERANCE_MM) {
    return {
      inside: false,
      coverToSurfaceMm: bestDepth,
      penetrationClearanceMm: minPenClear,
      ...(clashingPenId ? { clashingPenetrationId: clashingPenId } : {}),
    };
  }

  const minExtDist = spec.regions.length === 1 ? bestDepth : exteriorDistance(spec.regions, pt);
  const effectiveCover = Math.min(minExtDist, minPenClear);
  return {
    inside: minPenClear >= 0,
    coverToSurfaceMm: Number.isFinite(effectiveCover) ? effectiveCover : bestDepth,
    penetrationClearanceMm: minPenClear,
    ...(clashingPenId ? { clashingPenetrationId: clashingPenId } : {}),
  };
}

/** Plan outer bounding rectangle of a concrete structure (for picking and plan anchor). */
export function concreteStructurePlanOutline(spec: ConcreteStructureSpec): readonly Vec2[] | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of spec.regions) {
    if (r.minXMm < minX) minX = r.minXMm;
    if (r.minYMm < minY) minY = r.minYMm;
    if (r.maxXMm > maxX) maxX = r.maxXMm;
    if (r.maxYMm > maxY) maxY = r.maxYMm;
  }
  if (!Number.isFinite(minX)) return null;
  return [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ];
}
