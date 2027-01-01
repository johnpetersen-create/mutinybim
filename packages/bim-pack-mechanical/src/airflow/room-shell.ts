// SPDX-License-Identifier: Apache-2.0

import {
  areaConvexPieces,
  asElementId,
  asRevision,
  ceilingHeightAtPoint,
  ceilingPlanPieces,
  ceilingCoverageKind,
  ceilingsAlong,
  clipConvexHalfPlane,
  clipPolygonToConvex,
  DEFAULT_SETTINGS,
  elementsOfKind,
  extractSpaceAnalyticalBoundaries,
  isBuildingStoryLevel,
  isLiveElement,
  isUnfilledOpening,
  outlineAreaMm2,
  resolveSpaceVerticalBounds,
  signedPolygonArea,
  spaceOutlines,
  spaceRoleOf,
  spacesOnLevel,
  subtractPlanPrisms,
  unfilledExteriorOpenings,
  type AnalyticalBoundaryOptions,
  type AnalyticalSubSurface,
  type AnalyticalSurface,
  type AnalyticalSurfaceCategory,
  type BimElement,
  type BoundaryConditionOverride,
  type Ceiling,
  type ElementId,
  type GlazedWallReason,
  type ModelState,
  type PlanPoint,
  type RoofedOpeningReason,
  type Space,
  type SpaceAnalyticalBoundaries,
  type SpaceRole,
  type SurfaceAdjacency,
  type Vec2,
  type Vec3,
  type VerticalBoundsSource,
} from "@permitzip/bim-kernel";
import { convert, qty, type Quantity } from "@permitzip/bim-units";

/**
 * Room-shell geometry compiler and integrity checker for room CFD (#888 PR 1).
 *
 * Wraps `extractSpaceAnalyticalBoundaries` without duplicating extraction:
 * converts outward-wound model-mm polygons, sub-surfaces, and vertical bounds
 * into right-handed Z-up room-local meters relative to a stored model origin
 * (level elevation applied once), verifies geometric/winding consistency,
 * flux/volume closure, ceiling vs. plenum alignment, sub-surface fit/overlaps,
 * and roofed/unfilled openings, and returns structured issues carrying element IDs.
 *
 * Note on closure: `closureFluxM2` and divergence `volumeM3` verify flux and
 * volume agreement only; they do not prove topological edge closure (e.g., a
 * wall translated in its own plane leaves both unchanged).
 *
 * Terminal matching, discharge profiles, study records (#885), and solver
 * integration are intentionally outside this module.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** Explicit coordinate-frame identifier for compiled room shells. */
export const ROOM_SHELL_COORDINATE_SYSTEM = "right_handed_z_up_room_local_m" as const;

/** Closure flux tolerance (m²), matching `WATERTIGHT_FLUX_TOL_M2` in `analytical-boundaries.ts`. */
export const ROOM_SHELL_CLOSURE_FLUX_TOL_M2 = 1e-3;
/** Minimum enclosed room volume (m³), matching `analytical-boundaries.ts`. */
export const ROOM_SHELL_MIN_VOLUME_M3 = 1e-6;
/** Tolerance for comparing shell top elevations against a drawn ceiling (mm). */
const CEILING_ELEVATION_TOL_MM = 1;
/** Tolerance for room-ceiling vs. plenum-floor elevation alignment (mm), matching `return-plenum.ts`. */
const PLENUM_CEILING_GAP_TOL_MM = 50;
/** Minimum polygon overlap area (mm²) to treat two plan pieces as intersecting rather than touching. */
const MIN_OVERLAP_AREA_MM2 = 1;
/** Minimum hole overlap area (mm², 0.05 m²) before warning about a ceiling opening. */
const MIN_CEILING_HOLE_WARN_MM2 = 50_000;
/** Minimum fraction of room floor area covered by a flat ceiling before warning (allows centerline-to-face wall rims). */
const MIN_CEILING_COVERAGE_RATIO = 0.75;
/** Area tolerance (m²) for degenerate polygon detection. */
const MIN_SURFACE_AREA_M2 = 1e-9;
/** Tolerance for unit normal magnitude checks. */
const NORMAL_LEN_TOL = 1e-3;
/** Minimum dot product between right-hand-rule vertex normal and declared outward normal. */
const WINDING_DOT_MIN = 0.999;

const FALLBACK_HEIGHT_SOURCES: ReadonlySet<VerticalBoundsSource> = new Set([
  "slab_to_slab",
  "level_to_level",
  "wall_height",
]);

/** 3D point in coherent SI meters (`[x, y, z]`, right-handed Z-up). */
export type Point3M = readonly [Quantity<"length">, Quantity<"length">, Quantity<"length">];
/** 2D point in coherent SI meters (`[x, y]`). */
export type Point2M = readonly [Quantity<"length">, Quantity<"length">];
/** Dimensionless unit direction vector (`[nx, ny, nz]`, right-handed Z-up). */
export type UnitVector3 = readonly [number, number, number];

export type RoomShellIssueCode =
  | "space_not_found"
  | "space_deleted"
  | "not_a_space"
  | "space_boundary_open"
  | "no_space_geometry"
  | "non_finite_geometry"
  | "invalid_level"
  | "degenerate_surface"
  | "invalid_surface_normal"
  | "winding_mismatch"
  | "non_watertight"
  | "invalid_volume"
  | "ambiguous_default_height"
  | "ambiguous_multi_outline_height"
  | "fallback_height_source"
  | "plenum_space_selected"
  | "open_to_structure_ceiling"
  | "ceiling_plenum_included"
  | "ceiling_height_mismatch"
  | "partial_ceiling_coverage"
  | "plenum_elevation_mismatch"
  | "missing_ceiling_below_plenum"
  | "sub_surface_out_of_bounds"
  | "sub_surface_sibling_overlap"
  | "unfilled_exterior_opening"
  | "unfilled_interior_opening"
  | "roofed_opening";

export interface RoomShellIssue {
  readonly code: RoomShellIssueCode;
  readonly severity: "error" | "warning";
  readonly message: string;
  /** Element IDs involved so callers and the editor can highlight them. */
  readonly elementIds: readonly ElementId[];
  /** Analytical surface ID when the issue applies to a specific surface. */
  readonly surfaceId?: string;
}

export interface RoomShellReflexVertex {
  readonly index: number;
  readonly pointM: Point2M;
  readonly interiorAngleDeg: number;
}

export interface RoomShellVerticalBounds {
  /** Absolute model elevation of the room base (level elevation applied once), SI meters. */
  readonly baseElevationM: Quantity<"length">;
  /** Absolute model elevation of the room top, SI meters. */
  readonly topElevationM: Quantity<"length">;
  readonly heightM: Quantity<"length">;
  readonly source: VerticalBoundsSource;
  readonly hasRoofAbove: boolean;
  readonly roofElementId?: ElementId;
  readonly ceilingElementId?: ElementId;
  /** Local ceilings setting heights across multiple outlines, in first outline order. A soffit can set a height without sealing the shell. */
  readonly governingCeilingIds?: readonly ElementId[];
  /** Solid ceilings overlapping the room, including panels under an explicit height override. */
  readonly solidCeilingIds?: readonly ElementId[];
  readonly isAmbiguousDefault: boolean;
}

export interface RoomShellRoofedOpening {
  readonly hostElementId: ElementId;
  readonly elementId: ElementId;
  readonly reason: RoofedOpeningReason;
  readonly areaM2: Quantity<"area">;
}

export interface RoomShellSubSurface {
  readonly id: string;
  readonly elementId: ElementId;
  readonly hostSurfaceId: string;
  readonly inOpeningId?: ElementId;
  readonly part?: number;
  readonly openingType: string;
  readonly role: "fill" | "open";
  /** Outward-wound vertices in room-local right-handed Z-up meters. */
  readonly verticesM: readonly Point3M[];
  /** Outward unit normal in right-handed Z-up coordinates. */
  readonly normal: UnitVector3;
  readonly grossAreaM2: Quantity<"area">;
  readonly widthM: Quantity<"length">;
  readonly heightM: Quantity<"length">;
  /** Sill height relative to the host wall base, SI meters. */
  readonly sillM: Quantity<"length">;
  readonly alongStartM: Quantity<"length">;
  readonly alongEndM: Quantity<"length">;
  readonly openingWidthM?: Quantity<"length">;
  readonly withinHostBounds: boolean;
  readonly overlapsSiblingIds: readonly ElementId[];
  readonly glazedWall?: GlazedWallReason;
}

export interface RoomShellSurface {
  readonly id: string;
  readonly spaceId?: ElementId;
  readonly category: AnalyticalSurfaceCategory;
  readonly adjacency: SurfaceAdjacency;
  readonly boundaryOverride?: BoundaryConditionOverride;
  /** Outward-wound vertices in room-local right-handed Z-up meters. */
  readonly verticesM: readonly Point3M[];
  /** Outward unit normal in right-handed Z-up coordinates. */
  readonly normal: UnitVector3;
  readonly grossAreaM2: Quantity<"area">;
  readonly netAreaM2: Quantity<"area">;
  readonly tiltDeg: number;
  readonly azimuthDeg: number;
  readonly sourceElementId?: ElementId;
  readonly materialLayerSetId?: string;
  readonly glazedWall?: GlazedWallReason;
  readonly subSurfaces: readonly RoomShellSubSurface[];
  readonly roofedOpenings?: readonly RoomShellRoofedOpening[];
}

export interface RoomShell {
  readonly coordinateSystem: typeof ROOM_SHELL_COORDINATE_SYSTEM;
  readonly spaceId: ElementId;
  readonly spaceNumber: string;
  readonly spaceName: string;
  readonly spaceRole: SpaceRole;
  readonly levelId?: ElementId;
  /** Absolute model origin `[x, y, z]` in right-handed Z-up SI meters (level elevation included once in `z`). */
  readonly originM: Point3M;
  readonly verticalBounds: RoomShellVerticalBounds;
  readonly surfaces: readonly RoomShellSurface[];
  /** Closure flux residual `|∑(vecArea_i)|` computed on the converted room-local shell, m². */
  readonly closureFluxM2: Quantity<"area">;
  readonly watertight: boolean;
  readonly volumeM3: Quantity<"volume">;
  readonly floorAreaM2: Quantity<"area">;
  readonly excludedVoidAreaM2: Quantity<"area">;
  readonly isConvex: boolean;
  readonly reflexVertices: readonly RoomShellReflexVertex[];
}

export interface RoomShellResult {
  readonly spaceId: ElementId;
  /** True only when `shell` is present and `issues` contains no `"error"` entries. */
  readonly usable: boolean;
  readonly shell: RoomShell | null;
  readonly issues: readonly RoomShellIssue[];
}

function ownElement(elements: Elements, id: string | undefined): BimElement | undefined {
  return id !== undefined && Object.hasOwn(elements, id) ? elements[id] : undefined;
}

function cleanZero(value: number): number {
  return value === 0 ? 0 : value;
}

function mmToM(valueMm: number): Quantity<"length"> {
  return qty("length", cleanZero(valueMm), "mm");
}

function m2(value: number): Quantity<"area"> {
  return qty("area", cleanZero(value), "m2");
}

function m3(value: number): Quantity<"volume"> {
  return qty("volume", cleanZero(value), "m3");
}

function isFiniteNum(value: number): boolean {
  return typeof value === "number" && Number.isFinite(value);
}

function isFiniteVec2(p: Vec2): boolean {
  return isFiniteNum(p.x) && isFiniteNum(p.y);
}

function isFiniteVec3(v: Vec3): boolean {
  return isFiniteNum(v[0]) && isFiniteNum(v[1]) && isFiniteNum(v[2]);
}

interface Box2 {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

function boxOfPoints(pts: readonly PlanPoint[]): Box2 | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (!isFiniteNum(p.x) || !isFiniteNum(p.y)) return null;
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

function boxesOverlap(a: Box2, b: Box2): boolean {
  return a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;
}

function uncoveredAreaMm2(
  targetPieces: readonly (readonly PlanPoint[])[],
  coverPieces: readonly (readonly PlanPoint[])[],
): number {
  let remaining = 0;
  for (const tp of targetPieces) {
    const cutters = coverPieces
      .map((cp) => convexOverlap(tp, cp))
      .filter((ring) => ring.length >= 3)
      .map((outline) => ({ outline, fromMm: 0, toMm: 1 }));
    if (cutters.length === 0) {
      remaining += Math.abs(signedPolygonArea(tp));
      continue;
    }
    const left = subtractPlanPrisms({ outline: tp, fromMm: 0, toMm: 1 }, cutters);
    for (const piece of left) remaining += Math.abs(signedPolygonArea(piece.outline));
  }
  return remaining;
}

function isCeilingFinite(c: Ceiling): boolean {
  return (
    isFiniteNum(c.heightMm) &&
    c.outline.every(isFiniteVec2) &&
    (c.holes ?? []).every((h) => h.every(isFiniteVec2)) &&
    (c.reference === undefined || isFiniteVec2(c.reference)) &&
    (c.slope === undefined || (isFiniteNum(c.slope.directionDeg) && isFiniteNum(c.slope.pitch)))
  );
}

function uniqueElementIds(ids: readonly (ElementId | undefined)[]): readonly ElementId[] {
  const seen = new Set<ElementId>();
  const out: ElementId[] = [];
  for (const id of ids) {
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function fmt2(value: number): string {
  return (Math.round(value * 100) / 100).toString();
}

function fmt4(value: number): string {
  return Number(value.toFixed(4)).toString();
}

function sub3(a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross3(a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function len3(a: readonly [number, number, number]): number {
  return Math.hypot(a[0], a[1], a[2]);
}

/** Exact vector area (m²) of a planar 3D polygon via shifted fan cross-product sum. */
function polygonVectorAreaM2(verts: readonly Point3M[]): [number, number, number] {
  const v0 = verts[0];
  if (!v0 || verts.length < 3) return [0, 0, 0];
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let i = 1; i + 1 < verts.length; i++) {
    const vi = verts[i];
    const vj = verts[i + 1];
    if (!vi || !vj) continue;
    const c = cross3(sub3(vi, v0), sub3(vj, v0));
    sx += c[0];
    sy += c[1];
    sz += c[2];
  }
  return [sx / 2, sy / 2, sz / 2];
}

function convexOverlap(subject: readonly PlanPoint[], clip: readonly PlanPoint[]): readonly PlanPoint[] {
  if (subject.length < 3 || clip.length < 3) return [];
  const area = signedPolygonArea(clip);
  if (Math.abs(area) <= MIN_OVERLAP_AREA_MM2) return [];
  const out = clipPolygonToConvex(subject, area > 0 ? clip : [...clip].reverse());
  return Math.abs(signedPolygonArea(out)) > MIN_OVERLAP_AREA_MM2 ? out : [];
}

function topFacetZAt(surface: AnalyticalSurface, p: PlanPoint): number | null {
  const v0 = surface.verticesMm[0];
  if (!v0) return null;
  const nz = surface.normal[2];
  if (Math.abs(nz) <= 1e-6) return null;
  return v0[2] - (surface.normal[0] * (p.x - v0[0]) + surface.normal[1] * (p.y - v0[1])) / nz;
}

function normalizeUnit(normal: Vec3): UnitVector3 {
  return [cleanZero(normal[0]), cleanZero(normal[1]), cleanZero(normal[2])];
}

function translatePointMmToLocalM(pointMm: Vec3, originMm: Vec3): Point3M {
  return [
    mmToM(pointMm[0] - originMm[0]),
    mmToM(pointMm[1] - originMm[1]),
    mmToM(pointMm[2] - originMm[2]),
  ];
}

/** Convert an absolute model-mm point into room-local meters using a shell's stored `originM`. */
export function modelMmToRoomLocalM(originM: Point3M, pointMm: Vec3): Point3M {
  return [
    qty("length", cleanZero(convert(pointMm[0], "mm", "m") - originM[0]), "m"),
    qty("length", cleanZero(convert(pointMm[1], "mm", "m") - originM[1]), "m"),
    qty("length", cleanZero(convert(pointMm[2], "mm", "m") - originM[2]), "m"),
  ];
}

/** Convert a room-local meter point back into absolute model millimeters using a shell's stored `originM`. */
export function roomLocalMToModelMm(originM: Point3M, pointM: Point3M): Vec3 {
  return [
    cleanZero(convert(originM[0] + pointM[0], "m", "mm")),
    cleanZero(convert(originM[1] + pointM[1], "m", "mm")),
    cleanZero(convert(originM[2] + pointM[2], "m", "mm")),
  ];
}

function computeOriginMm(surfaces: readonly AnalyticalSurface[], baseElevationMm: number): Vec3 | null {
  let minX = Infinity;
  let minY = Infinity;
  for (const s of surfaces) {
    for (const v of s.verticesMm) {
      if (v[0] < minX) minX = v[0];
      if (v[1] < minY) minY = v[1];
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  return [cleanZero(minX), cleanZero(minY), cleanZero(baseElevationMm)];
}

function collectNonFiniteIssues(boundaries: SpaceAnalyticalBoundaries): RoomShellIssue[] {
  const spaceId = boundaries.spaceId;
  const issues: RoomShellIssue[] = [];
  const push = (message: string, elementIds: readonly ElementId[], surfaceId?: string): void => {
    issues.push({
      code: "non_finite_geometry",
      severity: "error",
      message,
      elementIds,
      ...(surfaceId !== undefined ? { surfaceId } : {}),
    });
  };

  const vb = boundaries.verticalBounds;
  if (!isFiniteNum(vb.baseElevationMm) || !isFiniteNum(vb.topElevationMm) || !isFiniteNum(vb.heightMm)) {
    push(
      `Space ${spaceId} has non-finite vertical bounds.`,
      uniqueElementIds([spaceId, vb.ceilingElementId, vb.roofElementId]),
    );
  }
  if (!isFiniteNum(boundaries.floorAreaM2) || !isFiniteNum(boundaries.excludedVoidAreaM2)) {
    push(`Space ${spaceId} has non-finite floor area metadata.`, [spaceId]);
  }
  for (const rv of boundaries.reflexVertices) {
    if (!isFiniteNum(rv.point.x) || !isFiniteNum(rv.point.y) || !isFiniteNum(rv.interiorAngleDeg)) {
      push(`Space ${spaceId} has a non-finite reflex vertex at index ${rv.index}.`, [spaceId]);
      break;
    }
  }

  for (const s of boundaries.surfaces) {
    const surfaceIds = uniqueElementIds([spaceId, s.sourceElementId]);
    if (
      !s.verticesMm.every(isFiniteVec3) ||
      !isFiniteVec3(s.normal) ||
      !isFiniteNum(s.grossAreaM2) ||
      !isFiniteNum(s.netAreaM2) ||
      !isFiniteNum(s.tiltDeg) ||
      !isFiniteNum(s.azimuthDeg)
    ) {
      push(`Surface ${s.id} in space ${spaceId} contains non-finite geometry.`, surfaceIds, s.id);
    }
    for (const sub of s.subSurfaces) {
      const subIds = uniqueElementIds([spaceId, s.sourceElementId, sub.elementId, sub.inOpeningId]);
      if (
        !sub.verticesMm.every(isFiniteVec3) ||
        !isFiniteVec3(sub.normal) ||
        !isFiniteNum(sub.grossAreaM2) ||
        !isFiniteNum(sub.widthMm) ||
        !isFiniteNum(sub.heightMm) ||
        !isFiniteNum(sub.sillMm) ||
        !isFiniteNum(sub.alongStartMm) ||
        !isFiniteNum(sub.alongEndMm) ||
        (sub.openingWidthMm !== undefined && !isFiniteNum(sub.openingWidthMm))
      ) {
        push(`Sub-surface ${sub.elementId} on surface ${s.id} in space ${spaceId} contains non-finite geometry.`, subIds, s.id);
      }
    }
    for (const r of s.roofedOpenings ?? []) {
      if (!isFiniteNum(r.areaM2)) {
        push(
          `Roof opening ${r.elementId} on surface ${s.id} in space ${spaceId} has a non-finite area.`,
          uniqueElementIds([spaceId, r.hostElementId, r.elementId]),
          s.id,
        );
      }
    }
  }

  return issues;
}

function checkPolygonWinding(
  vertsM: readonly Point3M[],
  declaredNormal: UnitVector3,
  label: string,
  elementIds: readonly ElementId[],
  surfaceId: string,
  issues: RoomShellIssue[],
  hostNormal?: UnitVector3,
): [number, number, number] {
  const vecArea = polygonVectorAreaM2(vertsM);
  const area = len3(vecArea);
  if (vertsM.length < 3 || !Number.isFinite(area) || area <= MIN_SURFACE_AREA_M2) {
    issues.push({
      code: "degenerate_surface",
      severity: "error",
      message: `${label} has fewer than 3 valid vertices or zero area.`,
      elementIds,
      surfaceId,
    });
    return vecArea;
  }
  const nLen = len3(declaredNormal);
  if (!Number.isFinite(nLen) || Math.abs(nLen - 1) > NORMAL_LEN_TOL) {
    issues.push({
      code: "invalid_surface_normal",
      severity: "error",
      message: `${label} has a non-unit outward normal (length ${fmt4(nLen)}).`,
      elementIds,
      surfaceId,
    });
    return vecArea;
  }
  const rhrNormal: [number, number, number] = [vecArea[0] / area, vecArea[1] / area, vecArea[2] / area];
  const declaredUnit: [number, number, number] = [declaredNormal[0] / nLen, declaredNormal[1] / nLen, declaredNormal[2] / nLen];
  const alignment = dot3(rhrNormal, declaredUnit);
  if (!Number.isFinite(alignment) || alignment < WINDING_DOT_MIN) {
    issues.push({
      code: "winding_mismatch",
      severity: "error",
      message: `${label} vertex winding disagrees with its declared outward normal (dot ${fmt4(alignment)}).`,
      elementIds,
      surfaceId,
    });
    return vecArea;
  }
  if (hostNormal) {
    const hLen = len3(hostNormal);
    if (Number.isFinite(hLen) && Math.abs(hLen - 1) <= NORMAL_LEN_TOL) {
      const hostUnit: [number, number, number] = [hostNormal[0] / hLen, hostNormal[1] / hLen, hostNormal[2] / hLen];
      const hostAlign = dot3(rhrNormal, hostUnit);
      if (!Number.isFinite(hostAlign) || hostAlign < WINDING_DOT_MIN) {
        issues.push({
          code: "winding_mismatch",
          severity: "error",
          message: `${label} winding disagrees with host surface outward normal (dot ${fmt4(hostAlign)}).`,
          elementIds,
          surfaceId,
        });
      }
    }
  }
  return vecArea;
}

function convertSubSurface(
  sub: AnalyticalSubSurface,
  hostSurface: AnalyticalSurface,
  hostNormal: UnitVector3,
  originMm: Vec3,
  spaceId: ElementId,
  issues: RoomShellIssue[],
): RoomShellSubSurface {
  const verticesM = sub.verticesMm.map((v) => translatePointMmToLocalM(v, originMm));
  const normal = normalizeUnit(sub.normal);
  const ids = uniqueElementIds([spaceId, hostSurface.sourceElementId, sub.elementId, sub.inOpeningId]);
  checkPolygonWinding(
    verticesM,
    normal,
    `Sub-surface ${sub.elementId} on ${hostSurface.id}`,
    ids,
    hostSurface.id,
    issues,
    hostNormal,
  );

  if (!sub.withinHostBounds) {
    const hostWord = hostSurface.sourceElementId ?? hostSurface.id;
    issues.push({
      code: "sub_surface_out_of_bounds",
      severity: "error",
      message: `Sub-surface ${sub.elementId} extends outside host surface ${hostWord} in space ${spaceId}. Resize or reposition the opening inside its host.`,
      elementIds: ids,
      surfaceId: hostSurface.id,
    });
  }

  return {
    id: sub.id,
    elementId: sub.elementId,
    hostSurfaceId: sub.hostSurfaceId,
    ...(sub.inOpeningId !== undefined ? { inOpeningId: sub.inOpeningId } : {}),
    ...(sub.part !== undefined ? { part: sub.part } : {}),
    openingType: sub.openingType,
    role: sub.role,
    verticesM,
    normal,
    grossAreaM2: m2(sub.grossAreaM2),
    widthM: mmToM(sub.widthMm),
    heightM: mmToM(sub.heightMm),
    sillM: mmToM(sub.sillMm),
    alongStartM: mmToM(sub.alongStartMm),
    alongEndM: mmToM(sub.alongEndMm),
    ...(sub.openingWidthMm !== undefined ? { openingWidthM: mmToM(sub.openingWidthMm) } : {}),
    withinHostBounds: sub.withinHostBounds,
    overlapsSiblingIds: [...sub.overlapsSiblingIds],
    ...(sub.glazedWall !== undefined ? { glazedWall: sub.glazedWall } : {}),
  };
}

function checkSiblingOverlaps(
  hostSurface: AnalyticalSurface,
  spaceId: ElementId,
  issues: RoomShellIssue[],
): void {
  const seenPairs = new Set<string>();
  const byElementId = new Map<ElementId, ElementId | undefined>();
  for (const sub of hostSurface.subSurfaces) {
    if (sub.inOpeningId !== undefined) byElementId.set(sub.elementId, sub.inOpeningId);
  }
  for (const sub of hostSurface.subSurfaces) {
    for (const sibId of sub.overlapsSiblingIds) {
      const pair = sub.elementId < sibId ? `${sub.elementId}\0${sibId}` : `${sibId}\0${sub.elementId}`;
      const key = `${hostSurface.id}\0${pair}`;
      if (seenPairs.has(key)) continue;
      seenPairs.add(key);
      issues.push({
        code: "sub_surface_sibling_overlap",
        severity: "error",
        message: `Sub-surfaces ${sub.elementId} and ${sibId} overlap on surface ${hostSurface.id} in space ${spaceId}. Separate or resize the openings so they do not intersect.`,
        elementIds: uniqueElementIds([
          spaceId,
          hostSurface.sourceElementId,
          sub.elementId,
          sub.inOpeningId,
          sibId,
          byElementId.get(sibId),
        ]),
        surfaceId: hostSurface.id,
      });
    }
  }
}

function floorOutlinesMm(surfaces: readonly AnalyticalSurface[]): readonly (readonly Vec2[])[] {
  return surfaces
    .filter((s) => s.category.startsWith("floor_"))
    .map((s) => s.verticesMm.map(([x, y]): Vec2 => ({ x, y })));
}

function surfacePlanPieces(surface: AnalyticalSurface): readonly (readonly PlanPoint[])[] {
  return areaConvexPieces(surface.verticesMm.map(([x, y]): PlanPoint => ({ x, y })));
}

function candidateCeilingsForRoom(
  elements: Elements,
  spaceId: ElementId,
  levelId: ElementId | undefined,
  floorPieces: readonly (readonly PlanPoint[])[],
  floorBox: Box2 | null,
  ceilingElementId: ElementId | undefined,
  issues: RoomShellIssue[],
): readonly Ceiling[] {
  const byId = new Map<ElementId, Ceiling>();
  if (levelId !== undefined && floorBox) {
    const midY = (floorBox.minY + floorBox.maxY) / 2;
    const halfH = (floorBox.maxY - floorBox.minY) / 2;
    for (const c of ceilingsAlong(elements, levelId, { x: floorBox.minX, y: midY }, { x: floorBox.maxX, y: midY }, halfH)) {
      if (isLiveElement(c)) byId.set(c.id, c);
    }
  }
  const bound = ownElement(elements, ceilingElementId);
  if (bound?.kind === "ceiling" && isLiveElement(bound)) byId.set(bound.id, bound);

  const overlapping: Ceiling[] = [];
  for (const c of [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const isBound = c.id === ceilingElementId;
    const outlineBox = boxOfPoints(c.outline);
    if (!outlineBox) {
      if (isBound) {
        issues.push({
          code: "non_finite_geometry",
          severity: "error",
          message: `Ceiling ${c.id} referenced by space ${spaceId} contains non-finite outline coordinates.`,
          elementIds: uniqueElementIds([spaceId, c.id]),
        });
      }
      continue;
    }
    if (!isBound && floorBox && !boxesOverlap(floorBox, outlineBox)) continue;

    if (!isCeilingFinite(c)) {
      const outlineHits = isBound || areaConvexPieces(c.outline).some((op) => floorPieces.some((fp) => convexOverlap(fp, op).length >= 3));
      if (outlineHits) {
        issues.push({
          code: "non_finite_geometry",
          severity: "error",
          message: `Ceiling ${c.id} overlapping space ${spaceId} contains non-finite geometry or height.`,
          elementIds: uniqueElementIds([spaceId, c.id]),
        });
      }
      continue;
    }

    if (isBound) {
      overlapping.push(c);
      continue;
    }
    const pieces = ceilingPlanPieces(c);
    const hits = floorPieces.some((fp) =>
      pieces.some((cp) => {
        const pieceBox: Box2 = { minX: cp.min.x, minY: cp.min.y, maxX: cp.max.x, maxY: cp.max.y };
        return (!floorBox || boxesOverlap(floorBox, pieceBox)) && convexOverlap(fp, cp.ring).length >= 3;
      }),
    );
    if (hits) overlapping.push(c);
  }
  return overlapping;
}

function checkCeilingAgainstBounds(
  ceiling: Ceiling,
  spaceId: ElementId,
  floorPieces: readonly (readonly PlanPoint[])[],
  topSurfaces: readonly AnalyticalSurface[],
  baseElevationMm: number,
  topElevationMm: number,
  source: VerticalBoundsSource,
  governsHeight: boolean,
  issues: RoomShellIssue[],
): boolean {
  const ids = uniqueElementIds([spaceId, ceiling.id]);
  const kind = ceilingCoverageKind(ceiling);
  if (kind === "open_to_structure") {
    if (governsHeight) {
      issues.push({
        code: "open_to_structure_ceiling",
        severity: "error",
        message: `Ceiling ${ceiling.id} is marked open to structure, yet space ${spaceId} used it as a solid top bound at ${fmt2(convert(topElevationMm - baseElevationMm, "mm", "m"))} m. Verify the overhead roof or slab bound.`,
        elementIds: ids,
      });
    }
    return false;
  }

  if (kind === "cloud") {
    issues.push({
      code: "partial_ceiling_coverage",
      severity: "warning",
      message: `Ceiling ${ceiling.id} is a cloud ceiling over space ${spaceId}, so it does not close off the full overhead plenum.`,
      elementIds: ids,
    });
    return false;
  }

  // Secondary soffits only cover part of a room; validate them only when they govern the room's bound.
  if (kind === "soffit" && !governsHeight) return false;

  const solidPieces = ceilingPlanPieces(ceiling);
  let maxAboveMm = 0;
  let maxBelowMm = 0;
  let comparedVertices = 0;

  for (const s of topSurfaces) {
    const topPieces = surfacePlanPieces(s);
    for (const tp of topPieces) {
      for (const cp of solidPieces) {
        const overlap = convexOverlap(tp, cp.ring);
        for (const p of overlap) {
          const zTop = topFacetZAt(s, p);
          if (zTop === null) continue;
          comparedVertices += 1;
          const diff = zTop - (baseElevationMm + ceilingHeightAtPoint(ceiling, p));
          if (diff > maxAboveMm) maxAboveMm = diff;
          if (-diff > maxBelowMm) maxBelowMm = -diff;
        }
      }
    }
  }

  // If the bound ceiling has no solid plan overlap (e.g. centroid-only degenerate case), compare directly at topElevationMm.
  if (comparedVertices === 0 && governsHeight) {
    const diff = topElevationMm - (baseElevationMm + ceiling.heightMm);
    if (diff > maxAboveMm) maxAboveMm = diff;
    if (-diff > maxBelowMm) maxBelowMm = -diff;
  }

  if (maxAboveMm > CEILING_ELEVATION_TOL_MM) {
    issues.push({
      code: "ceiling_plenum_included",
      severity: "error",
      message: `Space ${spaceId} extends ${fmt2(convert(maxAboveMm, "mm", "m"))} m above ceiling ${ceiling.id} (height source "${source}"), so the shell includes the plenum above the ceiling. Align the space height with the drawn ceiling.`,
      elementIds: ids,
    });
  } else if (maxBelowMm > CEILING_ELEVATION_TOL_MM) {
    issues.push({
      code: "ceiling_height_mismatch",
      severity: "warning",
      message: `Space ${spaceId} stops ${fmt2(convert(maxBelowMm, "mm", "m"))} m below ceiling ${ceiling.id} (height source "${source}"). Verify which elevation governs the room.`,
      elementIds: ids,
    });
  }

  const outlinePieces = areaConvexPieces(ceiling.outline);
  const solidCoveredMm2 = floorPieces.reduce(
    (sum, fp) => sum + solidPieces.reduce((s, cp) => s + Math.abs(signedPolygonArea(convexOverlap(fp, cp.ring))), 0),
    0,
  );
  const rawCoveredMm2 = floorPieces.reduce(
    (sum, fp) => sum + outlinePieces.reduce((s, op) => s + Math.abs(signedPolygonArea(convexOverlap(fp, op))), 0),
    0,
  );
  const holeMm2 = Math.max(0, rawCoveredMm2 - solidCoveredMm2);
  if (holeMm2 > MIN_CEILING_HOLE_WARN_MM2) {
    issues.push({
      code: "partial_ceiling_coverage",
      severity: "warning",
      message: `Ceiling ${ceiling.id} has ${fmt2(holeMm2 / 1e6)} m² of opening in space ${spaceId}; the room may remain open to the plenum above.`,
      elementIds: ids,
    });
  }
  // A soffit may set the height at the probe without sealing the room.
  if (kind === "soffit") {
    const floorMm2 = floorPieces.reduce((sum, piece) => sum + Math.abs(signedPolygonArea(piece)), 0);
    if (holeMm2 <= MIN_CEILING_HOLE_WARN_MM2 && solidCoveredMm2 < floorMm2 * MIN_CEILING_COVERAGE_RATIO) {
      issues.push({
        code: "partial_ceiling_coverage",
        severity: "warning",
        message: `Soffit ${ceiling.id} sets the height but covers only ${fmt2(100 * solidCoveredMm2 / floorMm2)}% of space ${spaceId}. Check the room height beyond the soffit.`,
        elementIds: ids,
      });
    }
    return false;
  }
  return true;
}

function checkMultiOutlineHeightAmbiguity(
  elements: Elements,
  spaceId: ElementId,
  floorLoops: readonly (readonly Vec2[])[],
  source: VerticalBoundsSource,
  solidCeilings: readonly Ceiling[],
  issues: RoomShellIssue[],
  outlineBounds: SpaceAnalyticalBoundaries["outlineBounds"],
  opts?: AnalyticalBoundaryOptions,
): void {
  if (floorLoops.length <= 1 || source === "ceiling_height" || source === "slab_to_slab") return;
  const space = ownElement(elements, spaceId);
  if (space?.kind !== "space" || space.bounds.kind !== "rooms") return;

  // A small hole can move the kernel probe to a different bound even if the
  // planes, their extrema and their coverage ratios otherwise match.
  const model: ModelState = { elements, modelId: "", revision: asRevision(0), settings: DEFAULT_SETTINGS, connections: [] };
  const bounds = outlineBounds ?? spaceOutlines(elements, space)
    .filter((outline) => outline.length >= 3)
    .map((outline) => resolveSpaceVerticalBounds(model, { ...space, bounds: { kind: "outline", outline } }, opts));
  const differentBounds = bounds.some((b) => b.source !== source) ||
    heightRangeDiffers(bounds.map((b) => b.heightMm));

  type LoopSig = { readonly covered: boolean; readonly minMm: number | null; readonly maxMm: number | null };
  const sigs: LoopSig[] = floorLoops.map((loop) => {
    const loopPieces = areaConvexPieces(loop);
    const loopArea = outlineAreaMm2(loop);
    const coverPieces: PlanPoint[][] = [];
    let minMm = Infinity;
    let maxMm = -Infinity;
    for (const c of solidCeilings) {
      for (const cp of ceilingPlanPieces(c)) {
        for (const lp of loopPieces) {
          const overlap = convexOverlap(lp, cp.ring);
          if (overlap.length < 3) continue;
          coverPieces.push([...overlap]);
          for (const p of overlap) {
            const h = ceilingHeightAtPoint(c, p);
            if (h < minMm) minMm = h;
            if (h > maxMm) maxMm = h;
          }
        }
      }
    }
    const uncovered = uncoveredAreaMm2(loopPieces, coverPieces);
    const covered = loopArea > 0 && (loopArea - uncovered) / loopArea >= MIN_CEILING_COVERAGE_RATIO;
    return {
      covered,
      minMm: Number.isFinite(minMm) ? minMm : null,
      maxMm: Number.isFinite(maxMm) ? maxMm : null,
    };
  });

  const heterogeneous = sigs.some((sig) => sig.covered !== sigs[0]?.covered) ||
    heightRangeDiffers(sigs.map((sig) => sig.minMm)) || heightRangeDiffers(sigs.map((sig) => sig.maxMm));

  if (differentBounds || heterogeneous) {
    issues.push({
      code: "ambiguous_multi_outline_height",
      severity: "error",
      message: `Space ${spaceId} spans ${floorLoops.length} outlines with different overhead bounds. Set an explicit ceilingHeightMm or split the space by room.`,
      elementIds: uniqueElementIds([spaceId, ...[...solidCeilings.map((c) => c.id), ...bounds.map((b) => b.ceilingElementId)].sort()]),
    });
  }
}

/** Compare extrema so the first outline cannot decide the tolerance. */
function heightRangeDiffers(values: readonly (number | null)[]): boolean {
  let min = Infinity;
  let max = -Infinity;
  for (const value of values) {
    if (value === null) continue;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  return max - min > CEILING_ELEVATION_TOL_MM || (min !== Infinity && values.includes(null));
}

function checkPlenumAbove(
  elements: Elements,
  spaceId: ElementId,
  baseElevationMm: number,
  surfaces: readonly AnalyticalSurface[],
  topSurfaces: readonly AnalyticalSurface[],
  topBox: Box2 | null,
  solidCeilings: readonly Ceiling[],
  issues: RoomShellIssue[],
): void {
  const adjacentSurfaceByPlenum = new Map<ElementId, string>();
  for (const s of surfaces) {
    if (s.category !== "ceiling" || s.adjacency.kind !== "surface") continue;
    const above = ownElement(elements, s.adjacency.adjacentSpaceId);
    if (above?.kind === "space" && isLiveElement(above) && spaceRoleOf(above) === "plenum") {
      if (!adjacentSurfaceByPlenum.has(above.id)) adjacentSurfaceByPlenum.set(above.id, s.id);
    }
  }

  let maxTopZMm = -Infinity;
  for (const top of topSurfaces) {
    for (const v of top.verticesMm) if (v[2] > maxTopZMm) maxTopZMm = v[2];
  }

  const levels = elementsOfKind(elements, "level").filter(isLiveElement);
  let firstStoryAboveMm = Infinity;
  for (const lvl of levels) {
    if (lvl.elevationMm > baseElevationMm && isBuildingStoryLevel(lvl)) {
      firstStoryAboveMm = Math.min(firstStoryAboveMm, lvl.elevationMm);
    }
  }

  const candidates = new Map<ElementId, { readonly plenum: Space; readonly floorZMm: number }>();
  for (const lvl of levels) {
    // An unknown elevation needs a plan overlap check. Direct adjacencies
    // outside the search range are added below without scanning their story.
    const z = lvl.elevationMm;
    if (isFiniteNum(z) && (z <= baseElevationMm || (z > firstStoryAboveMm && z >= maxTopZMm))) continue;
    for (const sp of spacesOnLevel(elements, lvl.id)) {
      if (!isLiveElement(sp) || sp.id === spaceId || spaceRoleOf(sp) !== "plenum") continue;
      candidates.set(sp.id, { plenum: sp, floorZMm: z });
    }
  }
  for (const [plenumId] of adjacentSurfaceByPlenum) {
    if (candidates.has(plenumId)) continue;
    const above = ownElement(elements, plenumId);
    if (above?.kind !== "space" || !isLiveElement(above)) continue;
    const aboveLvl = ownElement(elements, above.levelId);
    if (aboveLvl?.kind === "level" && isLiveElement(aboveLvl)) {
      candidates.set(plenumId, { plenum: above, floorZMm: aboveLvl.elevationMm });
    }
  }

  if (candidates.size === 0) return;
  const topPiecesBySurface = topSurfaces.map((top) => ({ top, pieces: surfacePlanPieces(top) }));
  for (const { plenum: above, floorZMm: plenumFloorZMm } of [...candidates.values()].sort((a, b) => (a.plenum.id < b.plenum.id ? -1 : a.plenum.id > b.plenum.id ? 1 : 0))) {
    const surfaceId = adjacentSurfaceByPlenum.get(above.id);
    let damagedOutline = false;
    const plenumPieces = spaceOutlines(elements, above).flatMap((ring) => {
      const box = boxOfPoints(ring);
      if (!box) {
        // Do not let damage in a distant outline invalidate unrelated rooms.
        const known = boxOfPoints(ring.filter(isFiniteVec2));
        damagedOutline ||= known && topBox ? boxesOverlap(known, topBox) : surfaceId !== undefined;
        return [];
      }
      return topBox && boxesOverlap(topBox, box) ? areaConvexPieces(ring) : [];
    });
    if (!surfaceId && !damagedOutline && plenumPieces.length === 0) continue;

    const overlaps: PlanPoint[][] = [];
    let maxOverlapMm = -Infinity;
    let maxGapMm = -Infinity;

    for (const { top, pieces: topPieces } of topPiecesBySurface) {
      for (const tp of topPieces) {
        for (const pp of plenumPieces) {
          const overlap = convexOverlap(tp, pp);
          if (overlap.length < 3) continue;
          overlaps.push([...overlap]);
          for (const p of overlap) {
            const zTop = topFacetZAt(top, p);
            if (zTop === null) continue;
            const diff = zTop - plenumFloorZMm;
            if (diff > maxOverlapMm) maxOverlapMm = diff;
            if (-diff > maxGapMm) maxGapMm = -diff;
          }
        }
      }
    }

    if (damagedOutline || (!isFiniteNum(plenumFloorZMm) && (surfaceId !== undefined || overlaps.length > 0))) {
      issues.push({
        code: "non_finite_geometry",
        severity: "error",
        message: `Plenum ${above.id} overlapping space ${spaceId} contains non-finite elevation or outline coordinates.`,
        elementIds: uniqueElementIds([spaceId, above.id]),
        ...(surfaceId !== undefined ? { surfaceId } : {}),
      });
      continue;
    }
    if (overlaps.length === 0) {
      if (!surfaceId) continue;
      const adjSurface = surfaces.find((s) => s.id === surfaceId);
      for (const v of adjSurface?.verticesMm ?? []) {
        const diff = v[2] - plenumFloorZMm;
        if (diff > maxOverlapMm) maxOverlapMm = diff;
        if (-diff > maxGapMm) maxGapMm = -diff;
      }
    }

    const overlapAreaMm2 = overlaps.reduce((sum, ring) => sum + Math.abs(signedPolygonArea(ring)), 0);
    const coveringIds: ElementId[] = [];
    const coveringPieces: PlanPoint[][] = [];
    for (const ceiling of solidCeilings) {
      const before = coveringPieces.length;
      for (const { ring } of ceilingPlanPieces(ceiling)) {
        // A sloped ceiling may rise into the plenum. Only its portion at
        // or below the plenum floor can separate the two spaces.
        const below = clipConvexHalfPlane(ring, (p) =>
          plenumFloorZMm + PLENUM_CEILING_GAP_TOL_MM - baseElevationMm - ceilingHeightAtPoint(ceiling, p));
        if (overlaps.some((ov) => convexOverlap(ov, below).length >= 3)) coveringPieces.push(below);
      }
      if (coveringPieces.length > before) coveringIds.push(ceiling.id);
    }

    const uncoveredPlenumMm2 = overlapAreaMm2 > 0 ? uncoveredAreaMm2(overlaps, coveringPieces) : 0;
    const plenumSeparated =
      overlapAreaMm2 > 0 && (overlapAreaMm2 - uncoveredPlenumMm2) / overlapAreaMm2 >= MIN_CEILING_COVERAGE_RATIO;
    if (!plenumSeparated) {
      issues.push({
        code: "missing_ceiling_below_plenum",
        severity: "warning",
        message: `Space ${spaceId} sits below plenum ${above.id} without a solid ceiling covering that plenum footprint.`,
        elementIds: uniqueElementIds([spaceId, above.id]),
        ...(surfaceId !== undefined ? { surfaceId } : {}),
      });
    }

    const ids = uniqueElementIds([spaceId, above.id, ...coveringIds]);
    if (maxOverlapMm > PLENUM_CEILING_GAP_TOL_MM) {
      issues.push({
        code: "plenum_elevation_mismatch",
        severity: "error",
        message: `Space ${spaceId} extends ${fmt2(convert(maxOverlapMm, "mm", "m"))} m into plenum ${above.id} above it. Lower the room top or raise the plenum level.`,
        elementIds: ids,
        ...(surfaceId !== undefined ? { surfaceId } : {}),
      });
    } else if (maxGapMm > PLENUM_CEILING_GAP_TOL_MM) {
      issues.push({
        code: "plenum_elevation_mismatch",
        severity: "warning",
        message: `The top of space ${spaceId} is ${fmt2(convert(maxGapMm, "mm", "m"))} m below the floor of plenum ${above.id}. Verify the ceiling height and return path.`,
        elementIds: ids,
        ...(surfaceId !== undefined ? { surfaceId } : {}),
      });
    }
  }
}

function checkVerticalBounds(
  elements: Elements,
  spaceId: ElementId,
  spaceRole: SpaceRole,
  surfaces: readonly AnalyticalSurface[],
  vb: {
    readonly baseElevationMm: number;
    readonly topElevationMm: number;
    readonly heightMm: number;
    readonly source: VerticalBoundsSource;
    readonly ceilingElementId?: ElementId;
    readonly isAmbiguousDefault: boolean;
  },
  levelId: ElementId | undefined,
  issues: RoomShellIssue[],
  outlineBounds: SpaceAnalyticalBoundaries["outlineBounds"],
  opts?: AnalyticalBoundaryOptions,
): readonly ElementId[] {
  if (spaceRole === "plenum") {
    issues.push({
      code: "plenum_space_selected",
      severity: "warning",
      message: `Space ${spaceId} has role "plenum" rather than an occupied room.`,
      elementIds: [spaceId],
    });
  }

  if (vb.isAmbiguousDefault || vb.source === "default") {
    issues.push({
      code: "ambiguous_default_height",
      severity: "error",
      message: `Space ${spaceId} fell back to the default height of ${fmt2(convert(vb.heightMm, "mm", "m"))} m. Model a ceiling, roof/slab, bounding walls, or explicit ceilingHeightMm.`,
      elementIds: [spaceId],
    });
  }

  const floorLoops = floorOutlinesMm(surfaces);
  const floorPieces = floorLoops.flatMap((loop) => areaConvexPieces(loop));
  const floorBox = boxOfPoints(floorLoops.flat());
  const topSurfaces = surfaces.filter((s) => s.category === "ceiling" || s.category === "roof");
  const topBox = boxOfPoints(topSurfaces.flatMap((s) => s.verticesMm.map(([x, y]): PlanPoint => ({ x, y }))));
  const candidateCeilings = candidateCeilingsForRoom(elements, spaceId, levelId, floorPieces, floorBox, vb.ceilingElementId, issues);

  const issueCountBeforeCeiling = issues.length;
  const solidCeilings: Ceiling[] = [];
  const governing = new Map((outlineBounds ?? [vb]).filter(b => b.source === "ceiling_surface" && b.ceilingElementId !== undefined)
    .map(b => [b.ceilingElementId, b] as const));
  for (const ceilingEl of candidateCeilings) {
    const bound = governing.get(ceilingEl.id);
    const isSolid = checkCeilingAgainstBounds(
      ceilingEl,
      spaceId,
      floorPieces,
      topSurfaces,
      vb.baseElevationMm,
      bound?.topElevationMm ?? vb.topElevationMm,
      bound?.source ?? vb.source,
      bound !== undefined,
      issues,
    );
    if (isSolid) solidCeilings.push(ceilingEl);
  }

  if (solidCeilings.length > 0) {
    const floorMm2 = floorLoops.reduce((sum, loop) => sum + outlineAreaMm2(loop), 0);
    const solidCoverPieces = solidCeilings.flatMap((c) => ceilingPlanPieces(c).map((cp) => cp.ring));
    const remainingMm2 = floorMm2 > 0 ? uncoveredAreaMm2(floorPieces, solidCoverPieces) : 0;
    if (floorMm2 > 0 && (floorMm2 - remainingMm2) / floorMm2 < MIN_CEILING_COVERAGE_RATIO) {
      issues.push({
        code: "partial_ceiling_coverage",
        severity: "warning",
        message: `Ceilings ${solidCeilings.map((c) => c.id).join(", ")} cover ${fmt2(((floorMm2 - remainingMm2) / floorMm2) * 100)}% of the floor in space ${spaceId}; the room may remain open to the plenum above.`,
        elementIds: uniqueElementIds([spaceId, ...solidCeilings.map((c) => c.id)]),
      });
    }
  }

  checkMultiOutlineHeightAmbiguity(elements, spaceId, floorLoops, vb.source, solidCeilings, issues, outlineBounds, opts);
  const hasCeilingError = issues.slice(issueCountBeforeCeiling).some((i) => i.severity === "error");

  checkPlenumAbove(elements, spaceId, vb.baseElevationMm, surfaces, topSurfaces, topBox, solidCeilings, issues);

  if (FALLBACK_HEIGHT_SOURCES.has(vb.source) && !hasCeilingError) {
    issues.push({
      code: "fallback_height_source",
      severity: "warning",
      message: `Space ${spaceId} height (${fmt2(convert(vb.heightMm, "mm", "m"))} m) came from "${vb.source}" rather than a ceiling or roof surface. Confirm whether an unmodeled ceiling plenum is excluded.`,
      elementIds: uniqueElementIds([spaceId, vb.ceilingElementId]),
    });
  }
  return solidCeilings.map(c => c.id);
}

function checkOpenings(
  spaceId: ElementId,
  surfaces: readonly AnalyticalSurface[],
  issues: RoomShellIssue[],
): void {
  const bySurfaceId = new Map(surfaces.map((s) => [s.id, s]));

  for (const hole of unfilledExteriorOpenings([{ spaceId, surfaces }])) {
    const surface = bySurfaceId.get(hole.hostSurfaceId);
    const kindWord = hole.in === "roof" ? "roof" : "exterior wall";
    issues.push({
      code: "unfilled_exterior_opening",
      severity: "warning",
      message: `Unfilled opening ${hole.elementId} in ${kindWord} surface ${hole.hostSurfaceId} (${fmt2(hole.areaM2)} m²) has nothing filling it and remains closed in the shell. Add its door, window, skylight, or explicit airflow boundary.`,
      elementIds: uniqueElementIds([spaceId, surface?.sourceElementId, hole.elementId]),
      surfaceId: hole.hostSurfaceId,
    });
  }

  for (const s of surfaces) {
    if (s.category !== "exterior_wall" && s.category !== "roof" && !(s.category === "ceiling" && s.adjacency.kind === "outside")) {
      for (const sub of s.subSurfaces) {
        if (!isUnfilledOpening(sub)) continue;
        issues.push({
          code: "unfilled_interior_opening",
          severity: "warning",
          message: `Unfilled opening ${sub.elementId} in ${s.category} surface ${s.id} (${fmt2(sub.grossAreaM2)} m²) has no fill element and remains closed in the shell.`,
          elementIds: uniqueElementIds([spaceId, s.sourceElementId, sub.elementId, sub.inOpeningId]),
          surfaceId: s.id,
        });
      }
    }

    for (const roofed of s.roofedOpenings ?? []) {
      // "empty" is already reported via `unfilledExteriorOpenings`; "ceiling" means a ceiling isolates the room from it.
      if (roofed.reason === "empty" || roofed.reason === "ceiling") continue;
      issues.push({
        code: "roofed_opening",
        severity: "warning",
        message: `Roof opening on ${roofed.hostElementId} (${fmt2(roofed.areaM2)} m², reason "${roofed.reason}") involving ${roofed.elementId} remains counted as roof in surface ${s.id}.`,
        elementIds: uniqueElementIds([spaceId, roofed.hostElementId, roofed.elementId]),
        surfaceId: s.id,
      });
    }
  }
}

function emptyResult(
  spaceId: ElementId,
  code: RoomShellIssueCode,
  message: string,
  elementIds: readonly ElementId[] = [spaceId],
): RoomShellResult {
  return {
    spaceId,
    usable: false,
    shell: null,
    issues: [{ code, severity: "error", message, elementIds }],
  };
}

function openBoundedSpaceResult(elements: Elements, spaceId: ElementId): RoomShellResult | null {
  const el = ownElement(elements, spaceId);
  if (el?.kind !== "space" || el.bounds.kind !== "bounded" || !el.bounds.open) return null;
  const open = el.bounds.open;
  const cause = open.elementId ? ` after a change to ${open.elementId}` : "";
  return emptyResult(
    spaceId,
    "space_boundary_open",
    `Space ${spaceId} is no longer enclosed${cause}; its stored outline is stale and cannot be used for room airflow.`,
    uniqueElementIds([spaceId, open.elementId]),
  );
}

/**
 * Convert and validate already-extracted `SpaceAnalyticalBoundaries` into a
 * right-handed Z-up room-local meter shell. Lets batch callers share a single
 * `extractModelAnalyticalBoundaries` pass across many rooms.
 * Supply the same options as extraction for multi-room height checks.
 */
export function compileRoomShellFromBoundaries(
  elements: Elements,
  input: SpaceAnalyticalBoundaries,
  opts?: AnalyticalBoundaryOptions,
): RoomShellResult {
  // Keep the cached thermal projection intact for other readers.
  const boundaries = input.surfaces.some(s => s.behindPartialCeilings) ? {
    ...input,
    surfaces: input.surfaces.map(s => s.behindPartialCeilings ? { ...s, ...s.behindPartialCeilings } : s),
  } : input;
  const spaceId = boundaries.spaceId;
  const openResult = openBoundedSpaceResult(elements, spaceId);
  if (openResult) return openResult;

  if (boundaries.surfaces.length === 0) {
    return emptyResult(spaceId, "no_space_geometry", `Space ${spaceId} has no extractable floor or boundary geometry.`);
  }

  const nonFiniteIssues = collectNonFiniteIssues(boundaries);
  if (nonFiniteIssues.length > 0) {
    return {
      spaceId,
      usable: false,
      shell: null,
      issues: nonFiniteIssues,
    };
  }

  const originMm = computeOriginMm(boundaries.surfaces, boundaries.verticalBounds.baseElevationMm);
  if (!originMm) {
    return emptyResult(spaceId, "no_space_geometry", `Space ${spaceId} has no valid surface coordinates.`);
  }

  const issues: RoomShellIssue[] = [];

  if (boundaries.levelId === undefined) {
    issues.push({
      code: "invalid_level",
      severity: "warning",
      message: `Space ${spaceId} has no level assigned; base elevation defaulted to 0 m.`,
      elementIds: [spaceId],
    });
  } else {
    const lvl = ownElement(elements, boundaries.levelId);
    if (lvl?.kind === "level" && !isLiveElement(lvl)) {
      issues.push({
        code: "invalid_level",
        severity: "error",
        message: `Level ${boundaries.levelId} referenced by space ${spaceId} is deleted; its stored elevation (${fmt2(convert(boundaries.verticalBounds.baseElevationMm, "mm", "m"))} m) was still used.`,
        elementIds: [spaceId, boundaries.levelId],
      });
    } else if (lvl?.kind !== "level") {
      issues.push({
        code: "invalid_level",
        severity: "error",
        message: `Level ${boundaries.levelId} referenced by space ${spaceId} is missing or not a level; base elevation defaulted to 0 m.`,
        elementIds: [spaceId, boundaries.levelId],
      });
    }
  }

  let fluxX = 0;
  let fluxY = 0;
  let fluxZ = 0;
  let signedVol3 = 0;

  const surfaces: RoomShellSurface[] = boundaries.surfaces.map((s) => {
    const verticesM = s.verticesMm.map((v) => translatePointMmToLocalM(v, originMm));
    const normal = normalizeUnit(s.normal);
    const surfaceIds = uniqueElementIds([spaceId, s.sourceElementId]);
    const vecArea = checkPolygonWinding(verticesM, normal, `Surface ${s.id}`, surfaceIds, s.id, issues);

    fluxX += vecArea[0];
    fluxY += vecArea[1];
    fluxZ += vecArea[2];
    if (verticesM[0]) signedVol3 += dot3(verticesM[0], vecArea);

    const subSurfaces = s.subSurfaces.map((sub) => convertSubSurface(sub, s, normal, originMm, spaceId, issues));
    checkSiblingOverlaps(s, spaceId, issues);

    const roofedOpenings = s.roofedOpenings?.map((r): RoomShellRoofedOpening => ({
      hostElementId: r.hostElementId,
      elementId: r.elementId,
      reason: r.reason,
      areaM2: m2(r.areaM2),
    }));

    return {
      id: s.id,
      ...(s.spaceId !== undefined ? { spaceId: s.spaceId } : {}),
      category: s.category,
      adjacency: s.adjacency,
      ...(s.boundaryOverride !== undefined ? { boundaryOverride: s.boundaryOverride } : {}),
      verticesM,
      normal,
      grossAreaM2: m2(s.grossAreaM2),
      netAreaM2: m2(s.netAreaM2),
      tiltDeg: s.tiltDeg,
      azimuthDeg: s.azimuthDeg,
      ...(s.sourceElementId !== undefined ? { sourceElementId: s.sourceElementId } : {}),
      ...(s.materialLayerSetId !== undefined ? { materialLayerSetId: s.materialLayerSetId } : {}),
      ...(s.glazedWall !== undefined ? { glazedWall: s.glazedWall } : {}),
      subSurfaces,
      ...(roofedOpenings && roofedOpenings.length > 0 ? { roofedOpenings } : {}),
    };
  });

  const localClosureFluxM2 = Math.hypot(fluxX, fluxY, fluxZ);
  const signedVolumeM3 = signedVol3 / 3;
  const localVolumeM3 = Math.abs(signedVolumeM3);
  const kernelVolumeM3 = boundaries.volumeM3;
  const kernelFluxM2 = boundaries.closureFluxM2;

  const volumeValid =
    isFiniteNum(kernelVolumeM3) &&
    kernelVolumeM3 > ROOM_SHELL_MIN_VOLUME_M3 &&
    isFiniteNum(signedVolumeM3) &&
    localVolumeM3 > ROOM_SHELL_MIN_VOLUME_M3;

  if (!volumeValid) {
    issues.push({
      code: "invalid_volume",
      severity: "error",
      message: `Space ${spaceId} encloses an invalid volume (${fmt4(localVolumeM3)} m³ local, ${fmt4(kernelVolumeM3)} m³ kernel).`,
      elementIds: [spaceId],
    });
  } else if (signedVolumeM3 < -ROOM_SHELL_MIN_VOLUME_M3 && localClosureFluxM2 < ROOM_SHELL_CLOSURE_FLUX_TOL_M2) {
    issues.push({
      code: "winding_mismatch",
      severity: "error",
      message: `Space ${spaceId} has a negative signed divergence volume (${fmt4(signedVolumeM3)} m³); surfaces appear wound inward instead of outward.`,
      elementIds: [spaceId],
    });
  }

  const volumeMismatchTol = Math.max(1e-4, kernelVolumeM3 * 1e-3);
  const volumeMismatch = volumeValid && Math.abs(localVolumeM3 - kernelVolumeM3) > volumeMismatchTol;
  const closureBad =
    !isFiniteNum(localClosureFluxM2) ||
    !isFiniteNum(kernelFluxM2) ||
    kernelFluxM2 < 0 ||
    localClosureFluxM2 >= ROOM_SHELL_CLOSURE_FLUX_TOL_M2 ||
    kernelFluxM2 >= ROOM_SHELL_CLOSURE_FLUX_TOL_M2 ||
    (!boundaries.watertight && volumeValid);

  if (closureBad || volumeMismatch) {
    const worstFlux = Math.max(
      isFiniteNum(localClosureFluxM2) ? localClosureFluxM2 : Infinity,
      isFiniteNum(kernelFluxM2) ? Math.abs(kernelFluxM2) : Infinity,
    );
    issues.push({
      code: "non_watertight",
      severity: "error",
      message: volumeMismatch
        ? `Space ${spaceId} converted shell volume (${fmt4(localVolumeM3)} m³) disagrees with kernel volume (${fmt4(kernelVolumeM3)} m³).`
        : kernelFluxM2 < 0
          ? `Space ${spaceId} reported a negative kernel closure flux (${fmt4(kernelFluxM2)} m²).`
          : `Space ${spaceId} is not watertight (closure flux ${isFiniteNum(worstFlux) ? fmt4(worstFlux) : String(worstFlux)} m², limit ${ROOM_SHELL_CLOSURE_FLUX_TOL_M2} m²).`,
      elementIds: [spaceId],
    });
  }

  const vb = boundaries.verticalBounds;
  const governingCeilingIds = uniqueElementIds((boundaries.outlineBounds ?? []).map(bound =>
    bound.source === "ceiling_surface" ? bound.ceilingElementId : undefined,
  ));
  const solidCeilingIds = checkVerticalBounds(elements, spaceId, boundaries.spaceRole, boundaries.surfaces, vb, boundaries.levelId, issues, boundaries.outlineBounds, opts);
  checkOpenings(spaceId, boundaries.surfaces, issues);

  const shell: RoomShell = {
    coordinateSystem: ROOM_SHELL_COORDINATE_SYSTEM,
    spaceId,
    spaceNumber: boundaries.spaceNumber,
    spaceName: boundaries.spaceName,
    spaceRole: boundaries.spaceRole,
    ...(boundaries.levelId !== undefined ? { levelId: boundaries.levelId } : {}),
    originM: [mmToM(originMm[0]), mmToM(originMm[1]), mmToM(originMm[2])],
    verticalBounds: {
      baseElevationM: mmToM(vb.baseElevationMm),
      topElevationM: mmToM(vb.topElevationMm),
      heightM: mmToM(vb.heightMm),
      source: vb.source,
      hasRoofAbove: vb.hasRoofAbove,
      ...(vb.roofElementId !== undefined ? { roofElementId: vb.roofElementId } : {}),
      ...(vb.ceilingElementId !== undefined ? { ceilingElementId: vb.ceilingElementId } : {}),
      ...(governingCeilingIds.length ? { governingCeilingIds } : {}),
      ...(solidCeilingIds.length ? { solidCeilingIds } : {}),
      isAmbiguousDefault: vb.isAmbiguousDefault,
    },
    surfaces,
    closureFluxM2: m2(isFiniteNum(localClosureFluxM2) ? localClosureFluxM2 : 0),
    watertight:
      boundaries.watertight &&
      volumeValid &&
      signedVolumeM3 > ROOM_SHELL_MIN_VOLUME_M3 &&
      !closureBad &&
      !volumeMismatch,
    volumeM3: m3(isFiniteNum(localVolumeM3) ? localVolumeM3 : 0),
    floorAreaM2: m2(boundaries.floorAreaM2),
    excludedVoidAreaM2: m2(boundaries.excludedVoidAreaM2),
    isConvex: boundaries.isConvex,
    reflexVertices: boundaries.reflexVertices.map((rv): RoomShellReflexVertex => ({
      index: rv.index,
      pointM: [mmToM(rv.point.x - originMm[0]), mmToM(rv.point.y - originMm[1])],
      interiorAngleDeg: rv.interiorAngleDeg,
    })),
  };

  return {
    spaceId,
    usable: issues.every((i) => i.severity !== "error"),
    shell,
    issues,
  };
}

/**
 * Extract a room's outward-wound 3D shell in right-handed Z-up room-local
 * meters (with level elevation applied once in `originM`) and validate its
 * closure, volume, vertical bounds (ceiling vs. plenum), sub-surfaces, and
 * roofed/unfilled openings.
 */
export function extractRoomShell(
  model: ModelState,
  spaceId: string,
  opts?: AnalyticalBoundaryOptions,
): RoomShellResult {
  const el = ownElement(model.elements, spaceId);
  const id = asElementId(spaceId);
  if (!el) return emptyResult(id, "space_not_found", `Space "${spaceId}" was not found.`);
  if (!isLiveElement(el)) return emptyResult(id, "space_deleted", `Space ${id} was deleted.`);
  if (el.kind !== "space") return emptyResult(el.id, "not_a_space", `Element ${el.id} is a "${el.kind}", not a space.`);

  const openResult = openBoundedSpaceResult(model.elements, el.id);
  if (openResult) return openResult;

  const boundaries = extractSpaceAnalyticalBoundaries(model, el.id, opts);
  if (!boundaries) {
    return emptyResult(el.id, "no_space_geometry", `Space ${el.id} has no extractable floor or boundary geometry.`);
  }
  return compileRoomShellFromBoundaries(model.elements, boundaries, opts);
}
