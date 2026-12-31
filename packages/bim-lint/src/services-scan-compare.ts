// SPDX-License-Identifier: Apache-2.0
import {
  ceilingHeightAtPoint,
  ceilingPlanPieces,
  ceilingThicknessMm,
  elementsOfKind,
  isLiveElement,
  pathLength,
  planHostHoles,
  pointInPolygon,
  readableSlab,
  SCAN_UNITS,
  slabTopElevationMm,
  stationOfPoint,
  type BimElement,
  type Ceiling,
  type ModelState,
  type ScanCloud,
  type Slab,
  type Vec2,
  type Wall,
} from "@permitzip/bim-kernel";
import {
  aabbOfPoints,
  aabbOverlap,
  distance,
  growAabb,
  p3,
  type Aabb,
  type Convex,
  type P3,
} from "./geometry/convex";
import {
  servicesInZone,
  type ServiceInZoneItem,
  type ServicesInZoneResult,
  type ServicesInZoneSpec,
} from "./services-in";
import { elementShape, wallHeightsAt } from "./shapes";

type Elements = ModelState["elements"];

export const SERVICES_SCAN_DEFAULT_TOLERANCE_MM = 25.4;
export const SERVICES_SCAN_DEFAULT_SEARCH_RADIUS_MM = 300;
export const SERVICES_SCAN_DEFAULT_MIN_POINTS = 5;

export const SERVICES_SCAN_COMPARE_NOTE =
  "Read from the model and linked point cloud only. Confirm de-energized and verify on site before cutting or coring. " +
  "A circuit listed here may be live; this read never says one is off. " +
  "Unverified services may be concealed behind finishes or outside scan coverage and must never be assumed absent. " +
  "Linked models are not read.";

export type ScannedServiceStatus = "confirmed" | "shifted" | "unverified";

export interface ScannedServiceOffsetMm {
  readonly dx: number;
  readonly dy: number;
  readonly dz: number;
}

export interface ScannedServiceComparison {
  readonly service: ServiceInZoneItem;
  readonly status: ScannedServiceStatus;
  /** Scan points associated with this service (confirmed within tolerance, shifted cluster within searchRadius, or stray points < minPoints when unverified). */
  readonly pointCount: number;
  /** Mean surface distance from matched scan points to the modeled service body (mm, 0.1 mm precision). Null when unverified. */
  readonly meanDeviationMm: number | null;
  /** Maximum surface distance from matched scan points to the modeled service body (mm, 0.1 mm precision). Null when unverified. */
  readonly maxDeviationMm: number | null;
  /** Euclidean displacement from the modeled service reference to the scanned cluster center (mm, 0.1 mm precision). Populated for shifted; null otherwise. */
  readonly shiftDistanceMm: number | null;
  /** Vector from the modeled service reference to the scanned cluster center (mm, 0.1 mm precision). Populated for confirmed and shifted; null when unverified. */
  readonly offsetMm: ScannedServiceOffsetMm | null;
  /** Centroid of the matched scan points in model mm (0.1 mm precision). Null when unverified. */
  readonly scannedCenterMm: P3 | null;
  /** Plain-language summary or field-safety warning. */
  readonly message: string;
}

export interface UnmodeledScanCluster {
  readonly id: string;
  readonly pointCount: number;
  /** Centroid of the unmodeled scan points inside the cut/core zone (model mm, 0.1 mm precision). */
  readonly centerMm: P3;
  /** Bounding box of the unmodeled scan cluster inside the cut/core zone (model mm, 0.1 mm precision). */
  readonly boundsMm: { readonly min: P3; readonly max: P3 };
  /** Plain-language warning that this cluster may be an unmodeled hidden service. */
  readonly warning: string;
}

export interface CompareScannedServicesInZoneSpec {
  readonly zone: ServicesInZoneSpec;
  /** Linked point cloud already read into model mm by `readScanCloud` (`@permitzip/bim-kernel`). */
  readonly scan: ScanCloud;
  /** Distance from modeled service body within which scan points confirm the modeled position (mm, default 25.4). */
  readonly toleranceMm?: number;
  /** Wider search envelope around each modeled service to detect a shifted/relocated run (mm, default 300). Must be >= toleranceMm. */
  readonly searchRadiusMm?: number;
  /** Minimum scan points required to call a service confirmed, shifted, or report an unmodeled cluster (integer >= 1, default 5). */
  readonly minPoints?: number;
}

export interface CompareScannedServicesInZoneOptions {
  /** Override the shape reader (used by tests to simulate unreadable element bodies). */
  readonly readShape?: typeof elementShape;
}

export interface CompareScannedServicesInZoneResult {
  readonly zone: ServicesInZoneResult["zone"];
  readonly marginMm: number;
  readonly toleranceMm: number;
  readonly searchRadiusMm: number;
  readonly minPoints: number;
  readonly scan: {
    readonly linkId: string;
    readonly label: string;
    readonly synthetic: boolean;
    readonly totalPoints: number;
    readonly samplePoints: number;
    readonly voxelMm: number;
    readonly pointsInZone: number;
  };
  readonly counts: {
    readonly confirmed: number;
    readonly shifted: number;
    readonly unverified: number;
    readonly unmodeled: number;
  };
  readonly services: readonly ScannedServiceComparison[];
  readonly unmodeled: readonly UnmodeledScanCluster[];
  readonly notChecked: ServicesInZoneResult["notChecked"];
  readonly note: string;
}

/** Raised when a scan-to-services comparison specification or linked point cloud is invalid or uncalibrated. */
export class ServicesScanCompareError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServicesScanCompareError";
  }
}

function fail(message: string): never {
  throw new ServicesScanCompareError(message);
}

const roundTenthMm = (v: number): number => Math.round(v * 10) / 10;
const xyz = (p: P3): P3 => ({ x: roundTenthMm(p.x), y: roundTenthMm(p.y), z: roundTenthMm(p.z) });

function validateScanCloud(scan: ScanCloud | undefined): ScanCloud {
  if (!scan || typeof scan !== "object") fail("pass a linked point cloud (ScanCloud) to compare against modeled services.");
  if (typeof scan.linkId !== "string" || !scan.linkId.trim()) fail("the linked point cloud has no linkId.");
  if (!SCAN_UNITS.includes(scan.units)) fail(`point cloud ${scan.linkId} has no stated unit (${SCAN_UNITS.join(", ")}).`);
  const b = scan.basis;
  if (!b || (b.kind !== "file_origin" && b.kind !== "stated")) {
    fail(`point cloud ${scan.linkId} is uncalibrated: its basis must be file_origin or a stated translation and rotation.`);
  }
  if (b.kind === "stated") {
    const t = b.translationMm;
    if (!t || ![t.x, t.y, t.z, b.rotationDeg].every((n) => typeof n === "number" && Number.isFinite(n))) {
      fail(`point cloud ${scan.linkId} is uncalibrated: its stated translation and rotation must be finite numbers.`);
    }
  }
  if (typeof scan.voxelMm !== "number" || !Number.isFinite(scan.voxelMm) || !(scan.voxelMm > 0)) {
    fail(`point cloud ${scan.linkId} has an invalid sample spacing.`);
  }
  if (!Array.isArray(scan.points) || scan.points.length < 3 || scan.points.length % 3 !== 0) {
    fail(`point cloud ${scan.linkId} has no readable points.`);
  }
  for (let i = 0; i < scan.points.length; i++) {
    const coord: unknown = scan.points[i];
    if (typeof coord !== "number" || !Number.isFinite(coord)) {
      fail(`point cloud ${scan.linkId} contains non-finite coordinates.`);
    }
  }
  return scan;
}

function saved(elements: Elements, id: unknown): BimElement | undefined {
  if (typeof id !== "string" || !Object.hasOwn(elements, id)) return undefined;
  const el = elements[id];
  return el && isLiveElement(el) ? el : undefined;
}

function levelLookup(elements: Elements): (name: string) => number | null {
  const byName = new Map<string, number>();
  for (const level of elementsOfKind(elements, "level")) {
    if (!byName.has(level.name)) byName.set(level.name, level.elevationMm);
  }
  return (name) => byName.get(name) ?? null;
}

function pointInAabb(pt: P3, box: Aabb): boolean {
  return (
    pt.x >= box.min.x && pt.x <= box.max.x &&
    pt.y >= box.min.y && pt.y <= box.max.y &&
    pt.z >= box.min.z && pt.z <= box.max.z
  );
}

function pointToAabbDistance(pt: P3, box: Aabb): number {
  const dx = pt.x < box.min.x ? box.min.x - pt.x : pt.x > box.max.x ? pt.x - box.max.x : 0;
  const dy = pt.y < box.min.y ? box.min.y - pt.y : pt.y > box.max.y ? pt.y - box.max.y : 0;
  const dz = pt.z < box.min.z ? box.min.z - pt.z : pt.z > box.max.z ? pt.z - box.max.z : 0;
  return Math.hypot(dx, dy, dz);
}

function pointToFiniteCylinderDistance(pt: P3, from: P3, to: P3, radiusMm: number): number {
  const abx = to.x - from.x;
  const aby = to.y - from.y;
  const abz = to.z - from.z;
  const lenSq = abx * abx + aby * aby + abz * abz;
  if (!(lenSq > 1e-12)) {
    return Math.max(0, Math.hypot(pt.x - from.x, pt.y - from.y, pt.z - from.z) - radiusMm);
  }
  const len = Math.sqrt(lenSq);
  const ux = abx / len;
  const uy = aby / len;
  const uz = abz / len;
  const apx = pt.x - from.x;
  const apy = pt.y - from.y;
  const apz = pt.z - from.z;
  const t = apx * ux + apy * uy + apz * uz;
  const da = t < 0 ? -t : t > len ? t - len : 0;
  const rx = apx - t * ux;
  const ry = apy - t * uy;
  const rz = apz - t * uz;
  const dr = Math.max(0, Math.hypot(rx, ry, rz) - radiusMm);
  return Math.hypot(da, dr);
}

function closestPointOnSegment(pt: P3, from: P3, to: P3): P3 {
  const abx = to.x - from.x;
  const aby = to.y - from.y;
  const abz = to.z - from.z;
  const lenSq = abx * abx + aby * aby + abz * abz;
  if (!(lenSq > 1e-12)) return from;
  const t = Math.max(0, Math.min(1, ((pt.x - from.x) * abx + (pt.y - from.y) * aby + (pt.z - from.z) * abz) / lenSq));
  return p3(from.x + abx * t, from.y + aby * t, from.z + abz * t);
}

interface HostWallSurface {
  readonly kind: "wall";
  readonly wall: Wall;
  readonly ux: number;
  readonly uy: number;
  readonly len: number;
  readonly baseMm: number;
  readonly topMm: number;
  readonly halfMm: number;
  readonly bandMm: number;
  readonly box: Aabb;
}

interface HostSlabSurface {
  readonly kind: "slab";
  readonly slab: Slab;
  readonly outline: readonly Vec2[];
  readonly holes: readonly (readonly Vec2[])[];
  readonly bandMm: number;
  readonly box: Aabb;
}

interface HostCeilingSurface {
  readonly kind: "ceiling";
  readonly ceiling: Ceiling;
  readonly levelElevationMm: number;
  readonly rings: readonly (readonly Vec2[])[];
  readonly thicknessMm: number;
  readonly bandMm: number;
  readonly box: Aabb;
}

type HostSurface = HostWallSurface | HostSlabSurface | HostCeilingSurface;

function collectHostSurfaces(
  model: ModelState,
  envelopeBox: Aabb,
  levels: (name: string) => number | null,
  shapeOf: typeof elementShape,
  toleranceMm: number,
): HostSurface[] {
  const { elements } = model;
  const surfaces: HostSurface[] = [];
  const baseBand = Math.min(15, Math.max(6, toleranceMm * 0.5));

  for (const wall of elementsOfKind(elements, "wall") as readonly Wall[]) {
    if (!isLiveElement(wall) || !(wall.thickness > 0)) continue;
    const shape = shapeOf(elements, wall, levels);
    if (!shape || !aabbOverlap(growAabb(shape.box, baseBand), envelopeBox)) continue;
    const dx = wall.end.x - wall.start.x;
    const dy = wall.end.y - wall.start.y;
    const path = wall.placement?.kind === "path" ? wall.placement : undefined;
    const len = path ? pathLength(path) : Math.hypot(dx, dy);
    if (!(len > 1)) continue;
    const hStart = wallHeightsAt(wall, shape, 0);
    const hEnd = wallHeightsAt(wall, shape, len);
    const baseMm = Math.min(hStart.baseMm, hEnd.baseMm, shape.box.min.z);
    const topMm = Math.max(hStart.topMm, hEnd.topMm, shape.box.max.z);
    const bandMm = Math.min(baseBand, wall.thickness * 0.25);
    surfaces.push({
      kind: "wall",
      wall,
      ux: dx / (Math.hypot(dx, dy) || 1),
      uy: dy / (Math.hypot(dx, dy) || 1),
      len,
      baseMm,
      topMm,
      halfMm: wall.thickness / 2,
      bandMm,
      box: growAabb(shape.box, bandMm),
    });
  }

  for (const stored of elementsOfKind(elements, "slab") as readonly Slab[]) {
    if (!isLiveElement(stored)) continue;
    const slab = readableSlab(stored, "drawing");
    if (!slab || slab.outline.length < 3 || !(slab.thickness > 0)) continue;
    const bandMm = Math.min(baseBand, slab.thickness * 0.25);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    for (const q of slab.outline) {
      if (q.x < minX) minX = q.x;
      if (q.y < minY) minY = q.y;
      if (q.x > maxX) maxX = q.x;
      if (q.y > maxY) maxY = q.y;
      const top = slabTopElevationMm(model, slab, q);
      if (top - slab.thickness < minZ) minZ = top - slab.thickness;
      if (top > maxZ) maxZ = top;
    }
    const box = growAabb({ min: p3(minX, minY, minZ), max: p3(maxX, maxY, maxZ) }, bandMm);
    if (!aabbOverlap(box, envelopeBox)) continue;
    surfaces.push({
      kind: "slab",
      slab,
      outline: slab.outline,
      holes: planHostHoles(elements, slab),
      bandMm,
      box,
    });
  }

  for (const ceiling of elementsOfKind(elements, "ceiling") as readonly Ceiling[]) {
    if (!isLiveElement(ceiling)) continue;
    const level = saved(elements, ceiling.levelId);
    if (level?.kind !== "level" || !Number.isFinite(level.elevationMm)) continue;
    const pieces = ceilingPlanPieces(ceiling);
    if (!pieces.length) continue;
    const thicknessMm = ceilingThicknessMm(ceiling);
    const bandMm = Math.min(baseBand, Math.max(6, thicknessMm * 0.35));
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    const rings: (readonly Vec2[])[] = [];
    for (const piece of pieces) {
      rings.push(piece.ring);
      for (const q of piece.ring) {
        if (q.x < minX) minX = q.x;
        if (q.y < minY) minY = q.y;
        if (q.x > maxX) maxX = q.x;
        if (q.y > maxY) maxY = q.y;
        const under = level.elevationMm + ceilingHeightAtPoint(ceiling, q);
        if (under < minZ) minZ = under;
        if (under + thicknessMm > maxZ) maxZ = under + thicknessMm;
      }
    }
    const box = growAabb({ min: p3(minX, minY, minZ), max: p3(maxX, maxY, maxZ) }, bandMm);
    if (!aabbOverlap(box, envelopeBox)) continue;
    surfaces.push({
      kind: "ceiling",
      ceiling,
      levelElevationMm: level.elevationMm,
      rings,
      thicknessMm,
      bandMm,
      box,
    });
  }

  return surfaces;
}

function isOnHostFace(model: ModelState, pt: P3, surfaces: readonly HostSurface[]): boolean {
  for (const s of surfaces) {
    if (!pointInAabb(pt, s.box)) continue;
    if (s.kind === "wall") {
      if (pt.z < s.baseMm - s.bandMm || pt.z > s.topMm + s.bandMm) continue;
      const path = s.wall.placement?.kind === "path" ? s.wall.placement : undefined;
      let along: number;
      let across: number;
      if (path) {
        const proj = stationOfPoint(path, { x: pt.x, y: pt.y });
        along = proj.stationMm - (path.startStationMm ?? 0);
        across = proj.offsetMm;
      } else {
        const px = pt.x - s.wall.start.x;
        const py = pt.y - s.wall.start.y;
        along = px * s.ux + py * s.uy;
        across = -px * s.uy + py * s.ux;
      }
      if (along < -s.bandMm || along > s.len + s.bandMm) continue;
      if (Math.abs(Math.abs(across) - s.halfMm) <= s.bandMm) return true;
    } else if (s.kind === "slab") {
      const q = { x: pt.x, y: pt.y };
      if (!pointInPolygon(q, s.outline)) continue;
      if (s.holes.some((h) => h.length >= 3 && pointInPolygon(q, h))) continue;
      const top = slabTopElevationMm(model, s.slab, q);
      const bottom = top - s.slab.thickness;
      if (Math.abs(pt.z - top) <= s.bandMm || Math.abs(pt.z - bottom) <= s.bandMm) return true;
    } else {
      const q = { x: pt.x, y: pt.y };
      if (!s.rings.some((ring) => ring.length >= 3 && pointInPolygon(q, ring))) continue;
      const under = s.levelElevationMm + ceilingHeightAtPoint(s.ceiling, q);
      const top = under + s.thicknessMm;
      if (Math.abs(pt.z - under) <= s.bandMm || Math.abs(pt.z - top) <= s.bandMm) return true;
    }
  }
  return false;
}

interface ModeledServiceGeometry {
  readonly item: ServiceInZoneItem;
  readonly pieces: readonly Convex[];
  readonly pieceBoxes: readonly Aabb[];
  readonly box: Aabb;
  /** Characteristic cross-section radius (mm), used to keep coarse scans of larger ducts together. */
  readonly sectionRadiusMm: number;
  /** Straight run centerline in world mm, when the element is a straight run_segment. */
  readonly segment: { readonly from: P3; readonly to: P3 } | null;
  /** Body bounding-box midpoint fallback for fittings and parts. */
  readonly center: P3;
}

function serviceReferencePoint(svc: ModeledServiceGeometry, target: P3): P3 {
  return svc.segment ? closestPointOnSegment(target, svc.segment.from, svc.segment.to) : svc.center;
}

function pointToServiceDistance(pt: P3, svc: ModeledServiceGeometry, maxDist: number): number {
  if (pointToAabbDistance(pt, svc.box) > maxDist) return Infinity;
  let best = Infinity;
  const ptConvex: Convex = { points: [pt], normals: [], edges: [] };
  for (let i = 0; i < svc.pieces.length; i++) {
    const pieceBox = svc.pieceBoxes[i] as Aabb;
    if (pointToAabbDistance(pt, pieceBox) > Math.min(maxDist, best)) continue;
    const piece = svc.pieces[i] as Convex;
    const d = piece.cylinder
      ? pointToFiniteCylinderDistance(pt, piece.cylinder.from, piece.cylinder.to, piece.cylinder.radiusMm)
      : distance(ptConvex, piece);
    if (d < best) best = d;
    if (best === 0) return 0;
  }
  return best;
}

interface CandidatePoint {
  readonly point: P3;
  readonly inCut: boolean;
}

function centroidOf(points: readonly P3[]): P3 {
  let sx = 0, sy = 0, sz = 0;
  for (const p of points) {
    sx += p.x;
    sy += p.y;
    sz += p.z;
  }
  const n = points.length || 1;
  return p3(sx / n, sy / n, sz / n);
}

/** O(N) connected-components spatial clustering via 3D voxel hashing. */
function clusterCandidates(candidates: readonly CandidatePoint[], radiusMm: number): {
  readonly clusterOf: Int32Array;
  readonly clusters: readonly (readonly number[])[];
} {
  const n = candidates.length;
  const clusterOf = new Int32Array(n).fill(-1);
  if (n === 0) return { clusterOf, clusters: [] };
  const cell = Math.max(1, radiusMm);
  const grid = new Map<string, number[]>();
  const keyOf = (ix: number, iy: number, iz: number) => `${ix},${iy},${iz}`;
  for (let i = 0; i < n; i++) {
    const pt = (candidates[i] as CandidatePoint).point;
    const k = keyOf(Math.floor(pt.x / cell), Math.floor(pt.y / cell), Math.floor(pt.z / cell));
    const list = grid.get(k);
    if (list) list.push(i);
    else grid.set(k, [i]);
  }
  const rSq = radiusMm * radiusMm;
  const clusters: number[][] = [];
  const queue: number[] = [];
  for (let i = 0; i < n; i++) {
    if (clusterOf[i] !== -1) continue;
    const cid = clusters.length;
    const members: number[] = [];
    clusterOf[i] = cid;
    queue.length = 0;
    queue.push(i);
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++] as number;
      members.push(cur);
      const a = (candidates[cur] as CandidatePoint).point;
      const gx = Math.floor(a.x / cell);
      const gy = Math.floor(a.y / cell);
      const gz = Math.floor(a.z / cell);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dz = -1; dz <= 1; dz++) {
            const bucket = grid.get(keyOf(gx + dx, gy + dy, gz + dz));
            if (!bucket) continue;
            for (const j of bucket) {
              if (clusterOf[j] !== -1) continue;
              const b = (candidates[j] as CandidatePoint).point;
              const ex = a.x - b.x;
              const ey = a.y - b.y;
              const ez = a.z - b.z;
              if (ex * ex + ey * ey + ez * ez <= rSq) {
                clusterOf[j] = cid;
                queue.push(j);
              }
            }
          }
        }
      }
    }
    clusters.push(members);
  }
  return { clusterOf, clusters };
}

/**
 * Compare a linked point-cloud scan (#2272) against modeled hidden services in a cut/core zone (#2281).
 *
 * Reuses `servicesInZone` for the modeled services and `@permitzip/bim-kernel`'s `ScanCloud` model-mm sample.
 * Classifies each modeled service honestly as `confirmed`, `shifted`, or `unverified` (never assuming a
 * concealed service with no scan points is absent), and reports remaining dense scan clusters inside the
 * cut/core zone (excluding host wall/floor/ceiling faces) as possible `unmodeled` services.
 */
export function compareScannedServicesInZone(
  model: ModelState,
  spec: CompareScannedServicesInZoneSpec,
  options?: CompareScannedServicesInZoneOptions,
): CompareScannedServicesInZoneResult {
  if (!spec || typeof spec !== "object") fail("give { zone, scan }.");
  const scan = validateScanCloud(spec.scan);
  const toleranceMm = spec.toleranceMm ?? SERVICES_SCAN_DEFAULT_TOLERANCE_MM;
  if (typeof toleranceMm !== "number" || !Number.isFinite(toleranceMm) || !(toleranceMm > 0)) {
    fail("tolerance must be a positive finite length.");
  }
  const searchRadiusMm = spec.searchRadiusMm ?? SERVICES_SCAN_DEFAULT_SEARCH_RADIUS_MM;
  if (typeof searchRadiusMm !== "number" || !Number.isFinite(searchRadiusMm) || searchRadiusMm < toleranceMm) {
    fail("searchRadius must be a finite length greater than or equal to tolerance.");
  }
  const minPoints = spec.minPoints ?? SERVICES_SCAN_DEFAULT_MIN_POINTS;
  if (typeof minPoints !== "number" || !Number.isSafeInteger(minPoints) || minPoints < 1) {
    fail("minPoints must be a whole number, 1 or more.");
  }

  const shapeOf = options?.readShape ?? elementShape;
  const base = servicesInZone(model, spec.zone, { readShape: shapeOf });
  const { elements } = model;
  const levels = levelLookup(elements);

  const modeled: ModeledServiceGeometry[] = [];
  for (const item of base.items) {
    const el = saved(elements, item.id);
    if (!el) continue;
    const shape = shapeOf(elements, el, levels);
    if (!shape) continue;
    const pieces = shape.pieces();
    if (!pieces.length) continue;
    const pieceBoxes = pieces.map((piece) => aabbOfPoints(piece.points));
    let segment: ModeledServiceGeometry["segment"] = null;
    if (el.kind === "run_segment") {
      const level = saved(elements, el.levelId);
      const z = level?.kind === "level" && Number.isFinite(level.elevationMm) ? level.elevationMm : 0;
      segment = {
        from: p3(el.start.x, el.start.y, el.start.z + z),
        to: p3(el.end.x, el.end.y, el.end.z + z),
      };
    }
    const center = p3(
      (shape.box.min.x + shape.box.max.x) / 2,
      (shape.box.min.y + shape.box.max.y) / 2,
      (shape.box.min.z + shape.box.max.z) / 2,
    );
    const cylRadius = pieces.reduce((r, piece) => Math.max(r, piece.cylinder?.radiusMm ?? 0), 0);
    const spanRadius = Math.min(
      shape.box.max.x - shape.box.min.x,
      shape.box.max.y - shape.box.min.y,
      shape.box.max.z - shape.box.min.z,
    ) / 2;
    const sectionRadiusMm = cylRadius > 0 ? cylRadius : spanRadius;
    modeled.push({ item, pieces, pieceBoxes, box: shape.box, sectionRadiusMm, segment, center });
  }

  const zoneBox: Aabb = { min: base.zone.min, max: base.zone.max };
  const cutBox = growAabb(zoneBox, base.marginMm);
  const envelopeBox = growAabb(cutBox, searchRadiusMm);
  const hostSurfaces = collectHostSurfaces(model, envelopeBox, levels, shapeOf, toleranceMm);

  let pointsInZone = 0;
  const candidates: CandidatePoint[] = [];
  for (let i = 0; i + 2 < scan.points.length; i += 3) {
    const pt = p3(scan.points[i] as number, scan.points[i + 1] as number, scan.points[i + 2] as number);
    const inCut = pointInAabb(pt, cutBox);
    if (inCut) pointsInZone++;
    if (!inCut && !pointInAabb(pt, envelopeBox)) continue;
    if (isOnHostFace(model, pt, hostSurfaces)) continue;
    candidates.push({ point: pt, inCut });
  }

  const clusterRadiusMm = Math.min(90, Math.max(60, scan.voxelMm * 3));
  const { clusterOf, clusters } = clusterCandidates(candidates, clusterRadiusMm);

  /** Collect all candidate point indices reachable from `seedIndices` within `stepMm`, restricted to `allowed`, in O(N) via 3D hashing. */
  const reachableFrom = (seedIndices: readonly number[], stepMm: number, allowed: (idx: number) => boolean): number[] => {
    const cell = Math.max(1, stepMm);
    const keyOf = (ix: number, iy: number, iz: number) => `${ix},${iy},${iz}`;
    const grid = new Map<string, number[]>();
    for (let i = 0; i < candidates.length; i++) {
      if (!allowed(i)) continue;
      const pt = (candidates[i] as CandidatePoint).point;
      const k = keyOf(Math.floor(pt.x / cell), Math.floor(pt.y / cell), Math.floor(pt.z / cell));
      const list = grid.get(k);
      if (list) list.push(i);
      else grid.set(k, [i]);
    }
    const visited = new Uint8Array(candidates.length);
    const queue: number[] = [];
    for (const s of seedIndices) {
      if (!visited[s] && allowed(s)) {
        visited[s] = 1;
        queue.push(s);
      }
    }
    const rSq = stepMm * stepMm;
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++] as number;
      const a = (candidates[cur] as CandidatePoint).point;
      const gx = Math.floor(a.x / cell);
      const gy = Math.floor(a.y / cell);
      const gz = Math.floor(a.z / cell);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dz = -1; dz <= 1; dz++) {
            const bucket = grid.get(keyOf(gx + dx, gy + dy, gz + dz));
            if (!bucket) continue;
            for (const j of bucket) {
              if (visited[j]) continue;
              const b = (candidates[j] as CandidatePoint).point;
              const ex = a.x - b.x;
              const ey = a.y - b.y;
              const ez = a.z - b.z;
              if (ex * ex + ey * ey + ez * ez <= rSq) {
                visited[j] = 1;
                queue.push(j);
              }
            }
          }
        }
      }
    }
    return queue;
  };

  // Nearest modeled service within tolerance for each candidate point.
  const nearestTolService = new Int32Array(candidates.length).fill(-1);
  const nearestTolDist = new Float64Array(candidates.length).fill(Infinity);
  for (let pi = 0; pi < candidates.length; pi++) {
    const pt = (candidates[pi] as CandidatePoint).point;
    let bestSvc = -1;
    let bestD = Infinity;
    for (let si = 0; si < modeled.length; si++) {
      const d = pointToServiceDistance(pt, modeled[si] as ModeledServiceGeometry, toleranceMm);
      if (d <= toleranceMm && d < bestD) {
        bestD = d;
        bestSvc = si;
      }
    }
    if (bestSvc >= 0) {
      nearestTolService[pi] = bestSvc;
      nearestTolDist[pi] = bestD;
    }
  }

  const consumed = new Uint8Array(candidates.length);
  const results = new Array<ScannedServiceComparison | undefined>(modeled.length);

  // Phase A: Confirmed services (points within tolerance, guarding against a larger shifted body that merely grazes the modeled body).
  for (let si = 0; si < modeled.length; si++) {
    const svc = modeled[si] as ModeledServiceGeometry;
    const tolPts: number[] = [];
    for (let pi = 0; pi < candidates.length; pi++) {
      if (nearestTolService[pi] === si) tolPts.push(pi);
    }
    if (tolPts.length < minPoints) continue;

    // Inspect the body owning these points (expanding step for larger ducts so sparse circumferential rings stay connected)
    // to distinguish a centered/confirmed body from a shifted body whose edge overlaps tolerance.
    const bodyStepMm = Math.max(clusterRadiusMm, Math.min(120, svc.sectionRadiusMm * 1.25));
    const bodyIndices = bodyStepMm > clusterRadiusMm
      ? reachableFrom(tolPts, bodyStepMm, (pj) => {
          const owner = nearestTolService[pj] as number;
          if (owner !== -1 && owner !== si) return false;
          return pointToServiceDistance((candidates[pj] as CandidatePoint).point, svc, searchRadiusMm) <= searchRadiusMm;
        })
      : (() => {
          const touchedClusters = new Set<number>();
          for (const pi of tolPts) touchedClusters.add(clusterOf[pi] as number);
          const out: number[] = [];
          for (const cid of touchedClusters) {
            for (const pj of clusters[cid] as readonly number[]) {
              const owner = nearestTolService[pj] as number;
              if (owner !== -1 && owner !== si) continue;
              out.push(pj);
            }
          }
          return out;
        })();
    let inCount = 0;
    let outCount = 0;
    let sumClusterD = 0;
    for (const pj of bodyIndices) {
      const owner = nearestTolService[pj] as number;
      const d = owner === si ? (nearestTolDist[pj] as number) : pointToServiceDistance((candidates[pj] as CandidatePoint).point, svc, searchRadiusMm);
      if (d > searchRadiusMm) continue;
      sumClusterD += d;
      if (d <= toleranceMm) inCount++;
      else outCount++;
    }
    const meanClusterD = sumClusterD / Math.max(1, inCount + outCount);
    if (outCount >= minPoints && meanClusterD > toleranceMm) {
      // Predominantly outside tolerance -> defer to Phase B so it classifies honestly as shifted.
      continue;
    }

    let sumD = 0;
    let maxD = 0;
    const pts: P3[] = [];
    for (const pi of tolPts) {
      consumed[pi] = 1;
      const d = nearestTolDist[pi] as number;
      sumD += d;
      if (d > maxD) maxD = d;
      pts.push((candidates[pi] as CandidatePoint).point);
    }
    const scannedCenter = centroidOf(pts);
    const ref = serviceReferencePoint(svc, scannedCenter);
    const meanDeviationMm = roundTenthMm(sumD / tolPts.length);
    const maxDeviationMm = roundTenthMm(maxD);
    results[si] = {
      service: svc.item,
      status: "confirmed",
      pointCount: tolPts.length,
      meanDeviationMm,
      maxDeviationMm,
      shiftDistanceMm: null,
      offsetMm: {
        dx: roundTenthMm(scannedCenter.x - ref.x),
        dy: roundTenthMm(scannedCenter.y - ref.y),
        dz: roundTenthMm(scannedCenter.z - ref.z),
      },
      scannedCenterMm: xyz(scannedCenter),
      message: `Confirmed by ${tolPts.length} scan points within ${roundTenthMm(toleranceMm)} mm tolerance (mean deviation ${meanDeviationMm} mm, max ${maxDeviationMm} mm).`,
    };
  }

  // Phase B: Shifted services (unconfirmed services matching an unconsumed cluster within searchRadius).
  interface ShiftedCandidate {
    readonly si: number;
    readonly groupKey: string;
    readonly clusterIds: readonly number[];
    readonly matchedIndices: readonly number[];
    readonly meanD: number;
    readonly maxD: number;
    readonly shiftDistance: number;
    readonly offset: ScannedServiceOffsetMm;
    readonly scannedCenter: P3;
  }
  const shiftedCandidates: ShiftedCandidate[] = [];
  for (let si = 0; si < modeled.length; si++) {
    if (results[si]) continue;
    const svc = modeled[si] as ModeledServiceGeometry;
    const bodyStepMm = Math.max(clusterRadiusMm, Math.min(120, svc.sectionRadiusMm * 1.25));
    // Group unconsumed points near this service into connected bodies at `bodyStepMm`.
    const nearIndices: number[] = [];
    const nearDist = new Map<number, number>();
    for (let pi = 0; pi < candidates.length; pi++) {
      if (consumed[pi]) continue;
      const d = pointToServiceDistance((candidates[pi] as CandidatePoint).point, svc, searchRadiusMm);
      if (d <= searchRadiusMm) {
        nearIndices.push(pi);
        nearDist.set(pi, d);
      }
    }
    if (nearIndices.length < minPoints) continue;
    const nearSet = new Set(nearIndices);
    const seen = new Uint8Array(candidates.length);
    for (const startIdx of nearIndices) {
      if (seen[startIdx]) continue;
      const component = bodyStepMm > clusterRadiusMm
        ? reachableFrom([startIdx], bodyStepMm, (pj) => nearSet.has(pj) && !seen[pj])
        : (clusters[clusterOf[startIdx] as number] as readonly number[]).filter((pj) => nearSet.has(pj));
      for (const pj of component) seen[pj] = 1;
      if (component.length < minPoints) continue;
      const matchedPts: P3[] = [];
      const cids = new Set<number>();
      let sumD = 0;
      let maxD = 0;
      for (const pi of component) {
        matchedPts.push((candidates[pi] as CandidatePoint).point);
        cids.add(clusterOf[pi] as number);
        const d = nearDist.get(pi) ?? 0;
        sumD += d;
        if (d > maxD) maxD = d;
      }
      const scannedCenter = centroidOf(matchedPts);
      const ref = serviceReferencePoint(svc, scannedCenter);
      const dx = scannedCenter.x - ref.x;
      const dy = scannedCenter.y - ref.y;
      const dz = scannedCenter.z - ref.z;
      const shiftDistance = Math.hypot(dx, dy, dz);
      const sortedCids = [...cids].sort((a, b) => a - b);
      shiftedCandidates.push({
        si,
        groupKey: sortedCids.join(","),
        clusterIds: sortedCids,
        matchedIndices: component,
        meanD: sumD / component.length,
        maxD,
        shiftDistance,
        offset: { dx: roundTenthMm(dx), dy: roundTenthMm(dy), dz: roundTenthMm(dz) },
        scannedCenter,
      });
    }
  }
  shiftedCandidates.sort(
    (a, b) =>
      a.meanD - b.meanD ||
      a.shiftDistance - b.shiftDistance ||
      ((modeled[a.si] as ModeledServiceGeometry).item.id < (modeled[b.si] as ModeledServiceGeometry).item.id ? -1 : 1) ||
      (a.groupKey < b.groupKey ? -1 : a.groupKey > b.groupKey ? 1 : 0),
  );
  const matchedClusters = new Set<number>();
  for (const cand of shiftedCandidates) {
    if (results[cand.si] || cand.clusterIds.some((cid) => matchedClusters.has(cid))) continue;
    for (const cid of cand.clusterIds) {
      matchedClusters.add(cid);
      for (const pi of clusters[cid] as readonly number[]) consumed[pi] = 1;
    }
    const svc = modeled[cand.si] as ModeledServiceGeometry;
    const shiftDistanceMm = roundTenthMm(cand.shiftDistance);
    const meanDeviationMm = roundTenthMm(cand.meanD);
    const maxDeviationMm = roundTenthMm(cand.maxD);
    results[cand.si] = {
      service: svc.item,
      status: "shifted",
      pointCount: cand.matchedIndices.length,
      meanDeviationMm,
      maxDeviationMm,
      shiftDistanceMm,
      offsetMm: cand.offset,
      scannedCenterMm: xyz(cand.scannedCenter),
      message:
        `Scanned service is NOT where the model says: ${cand.matchedIndices.length} scan points sit ` +
        `${shiftDistanceMm} mm from the modeled position (offset dx ${cand.offset.dx} mm, dy ${cand.offset.dy} mm, dz ${cand.offset.dz} mm). ` +
        `Verify on site before cutting or coring.`,
    };
  }

  // Phase C: Remaining modeled services -> unverified (never claim absent!).
  const services: ScannedServiceComparison[] = [];
  for (let si = 0; si < modeled.length; si++) {
    const existing = results[si];
    if (existing) {
      services.push(existing);
      continue;
    }
    const svc = modeled[si] as ModeledServiceGeometry;
    let nearCount = 0;
    for (let pi = 0; pi < candidates.length; pi++) {
      if (!consumed[pi] && nearestTolService[pi] === si) nearCount++;
    }
    services.push({
      service: svc.item,
      status: "unverified",
      pointCount: nearCount,
      meanDeviationMm: null,
      maxDeviationMm: null,
      shiftDistanceMm: null,
      offsetMm: null,
      scannedCenterMm: null,
      message:
        nearCount === 0
          ? "No scan points reached this service (it may be concealed behind finishes or outside scan coverage); never assume absent."
          : `Only ${nearCount} scan point${nearCount === 1 ? "" : "s"} reached this service (fewer than ${minPoints} required; it may be concealed behind finishes or outside scan coverage); never assume absent.`,
    });
  }

  // Phase D: Unmodeled scan clusters inside the cut/core zone.
  const rawUnmodeled: { readonly pointCount: number; readonly centerMm: P3; readonly boundsMm: { readonly min: P3; readonly max: P3 } }[] = [];
  for (const members of clusters) {
    const cutPts: P3[] = [];
    for (const pi of members) {
      if (consumed[pi]) continue;
      const cand = candidates[pi] as CandidatePoint;
      if (cand.inCut) cutPts.push(cand.point);
    }
    if (cutPts.length < minPoints) continue;
    const center = centroidOf(cutPts);
    const bounds = aabbOfPoints(cutPts);
    rawUnmodeled.push({
      pointCount: cutPts.length,
      centerMm: xyz(center),
      boundsMm: { min: xyz(bounds.min), max: xyz(bounds.max) },
    });
  }
  rawUnmodeled.sort(
    (a, b) =>
      b.pointCount - a.pointCount ||
      a.centerMm.x - b.centerMm.x ||
      a.centerMm.y - b.centerMm.y ||
      a.centerMm.z - b.centerMm.z,
  );
  const unmodeled: UnmodeledScanCluster[] = rawUnmodeled.map((cluster, idx) => ({
    id: `unmodeled-${idx + 1}`,
    pointCount: cluster.pointCount,
    centerMm: cluster.centerMm,
    boundsMm: cluster.boundsMm,
    warning: `Possible unmodeled service in the cut/core zone (${cluster.pointCount} scan points not matching any modeled service or host face). Verify on site before cutting or coring.`,
  }));

  let confirmed = 0;
  let shifted = 0;
  let unverified = 0;
  for (const s of services) {
    if (s.status === "confirmed") confirmed++;
    else if (s.status === "shifted") shifted++;
    else unverified++;
  }

  return {
    zone: base.zone,
    marginMm: base.marginMm,
    toleranceMm: roundTenthMm(toleranceMm),
    searchRadiusMm: roundTenthMm(searchRadiusMm),
    minPoints,
    scan: {
      linkId: scan.linkId,
      label: scan.label,
      synthetic: scan.synthetic,
      totalPoints: scan.pointCount,
      samplePoints: scan.points.length / 3,
      voxelMm: scan.voxelMm,
      pointsInZone,
    },
    counts: {
      confirmed,
      shifted,
      unverified,
      unmodeled: unmodeled.length,
    },
    services,
    unmodeled,
    notChecked: base.notChecked,
    note: SERVICES_SCAN_COMPARE_NOTE,
  };
}
