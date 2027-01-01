import { hasSurfaceArea } from "./placement/area-pieces";
import { isBuildingSlab, isBuildingSurfaceSlab } from "./placement/building-floor";
import { isReadonlyArray } from "./is-readonly-array";
import { relativeLuminance } from "./materials/luminance";
import { isOpenToStructure } from "./ceilings/read";
import type { Ceiling } from "./ceilings/types";
import { elementTypeOf } from "./elements/types";
import { readSuffixedValue } from "./elements/suffix-value";
import { findLevelByName } from "./levels";
import { glazingMaterialOf, isProjectAssetRecord, materialIn, parseHexColor, resolveElementMaterial, type MaterialDef } from "./materials";
import { registerRevisionCarry } from "./revision-carry";
import { elementsOfKind } from "./store";
import { openingSillMm, PLAIN_OPENING_TYPES } from "./hosting/rows";
import { inspectPlanRings } from "./placement/plan-rings";
import { isRoofSlab, surfaceFaceRow, type FacePair } from "./surfaces/faces";
import { RoofHoles } from "./surfaces/roof-holes";
import type { BimElement, Column, Level, ModelState, Opening, PartInstance, Slab, Vec2, Wall } from "./types";

/**
 * Shared, revision-carried 3D spatial occlusion, visibility-culling, and
 * surface-material primitives for cross-domain analysis (photometrics,
 * daylighting, solar shading, egress sightlines, obstruction, site shadows).
 *
 * Key properties:
 * - Discipline-agnostic: operates strictly on building-envelope elements
 *   (walls, openings, columns, slabs, ceilings, roofs, levels) and
 *   `kernel.material` optical fields.
 * - Revision-carried via `registerRevisionCarry`: editing non-envelope
 *   elements (e.g. moving parts, tags, schedules, or spaces) reuses the
 *   cached index in O(1) without rebuilding.
 * - Zero per-ray allocations: flat dense 2D spatial grid (for bounded buildings)
 *   + integer generation stamps + inlined cell traversal.
 * - Exact convex region occlusion culling (`isBoxOccludedFromPoint`): eliminates
 *   sources completely separated by a single solid full-height opaque wall
 *   before firing per-point or per-patch rays, with zero approximation.
 */

const CELL_MM = 2000; // 2 m spatial grid cell (~6.5 ft)
const MAX_DENSE_CELLS = 262_144; // 512 x 512 cells (~1 km x 1 km) before falling back to sparse Map
const EPS = 1e-4;

export interface SpatialWallOpeningCutout {
  readonly openingId?: string;
  readonly openingType?: string;
  readonly s0: number;
  readonly s1: number;
  readonly z0: number;
  readonly z1: number;
  /** Visible light transmittance across the opening (`1.0` = open doorway / cased opening, `~0.78` = window glass). */
  readonly transmittance: number;
}

export interface SpatialWallOccluder {
  readonly idx: number;
  readonly id: string;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly dx: number;
  readonly dy: number;
  readonly lengthMm: number;
  readonly zMin: number;
  readonly zMax: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  /** Visible light transmittance (`0` = opaque partition/exterior wall, `>0` = glazed curtain wall). */
  readonly transmittance: number;
  readonly openings: readonly SpatialWallOpeningCutout[];
  /** Precomputed fast-path flag: `true` iff completely opaque (`transmittance <= 0.01`) with zero openings. */
  readonly isSolidOpaque: boolean;
}

export interface SpatialColumnOccluder {
  readonly idx: number;
  readonly id: string;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly zMin: number;
  readonly zMax: number;
}

export interface SpatialSlabPlane {
  /** Mid-plane height equation: `z(x, y) = c + gx * x + gy * y` (mm). */
  readonly c: number;
  readonly gx: number;
  readonly gy: number;
  /** Unit upward surface normal `(-gx, -gy, 1) / hypot(gx, gy, 1)`. */
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
}

export interface SpatialSlabOccluder {
  readonly id: string;
  readonly zBottom: number;
  readonly zTop: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly outline: readonly Vec2[];
  readonly holes: readonly (readonly Vec2[])[];
  /** Optional per-hole visible light transmittance matching `holes[i]` (defaults to 1.0 when absent). */
  readonly holeTransmittances?: readonly number[];
  /** Visible light transmittance of the surface itself (`0` = opaque, `(0, 1]` = glazed roof/surface). */
  readonly transmittance?: number;
  /** Exact 3D sloped plane equation and unit upward normal when pitched/sloped. */
  readonly plane?: SpatialSlabPlane;
  /** True for ceiling assemblies (checked when `includeCeilings` is true, e.g. sky/daylight rays). */
  readonly isCeiling?: boolean;
  /** True for roof elements and roof slabs. */
  readonly isRoof?: boolean;
  /** True for overhead pitched/sloped cover surfaces above a deck (checked when `includeCeilings` is true so upward sky rays hit them without slicing through interior point-to-point rays). */
  readonly isRoofSurface?: boolean;
}

export interface SpatialRayOptions {
  /** Include ceiling planes as occluders (default `false` for interior point rays; `true` for sky/daylight rays). */
  readonly includeCeilings?: boolean;
  /** Treat roof openings/holes as opaque during coarse sky-dome rays when integrated separately by analytic aperture sampling. */
  readonly opaqueRoofHoles?: boolean;
}

export interface SpatialOcclusionIndex {
  readonly walls: readonly SpatialWallOccluder[];
  readonly columns: readonly SpatialColumnOccluder[];
  readonly slabs: readonly SpatialSlabOccluder[];
  /** Roofs without a readable face. */
  readonly unreadRoofs: readonly string[];
  /** Some faces were skipped, but the readable faces are still occluders. */
  readonly partiallyReadRoofs: readonly string[];
  /**
   * Compute cumulative visible transmittance in `[0, 1]` along segment `A -> B`
   * across slabs/ceilings/roofs, walls (respecting opening cutouts and glazing
   * transmittance), and columns.
   */
  rayTransmittance(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    options?: SpatialRayOptions,
  ): number;
  /** Convenience boolean check: `rayTransmittance(...) <= 0.01`. */
  isOccluded(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    options?: SpatialRayOptions,
  ): boolean;
  /** True when point `(x, y, z)` lies strictly inside a column AABB. */
  isPointInsideColumn(x: number, y: number, z: number): boolean;
  /**
   * Exact, lossless visibility cull: returns `true` only when a single solid
   * opaque full-height wall (zero openings, `transmittance <= 0.01`, vertical
   * span covering `[min(zLo, pz), max(zHi, pz)]`) strictly intersects all 4
   * 2D rays from `(px, py)` to the corners of `[minX, maxX] x [minY, maxY]`.
   *
   * By projective convexity, when this returns `true`, EVERY point inside the
   * 3D box `[minX, maxX] x [minY, maxY] x [zLo, zHi]` is mathematically
   * guaranteed to have `rayTransmittance === 0` to `(px, py, pz)`.
   */
  isBoxOccludedFromPoint(
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    zLo: number,
    zHi: number,
    px: number,
    py: number,
    pz: number,
  ): boolean;
}

// ---------------------------------------------------------------------------
// Shared optical material & 2D/3D geometry primitives
// ---------------------------------------------------------------------------

/**
 * Convert a `#rrggbb` sRGB hex color to physical Light Reflectance Value (LRV)
 * in linear luminance space (`0.2126 R + 0.7152 G + 0.0722 B`), clamped to
 * physical surface reflectance bounds `[0.04, 0.92]`.
 */
export function hexColorToLrv(hex: string | undefined | null, fallback = 0.5): number {
  if (!hex || typeof hex !== "string") return fallback;
  const rgb = parseHexColor(hex);
  if (rgb === null) return fallback;
  const lrv = relativeLuminance(rgb);
  return Math.max(0.04, Math.min(0.92, Number(lrv.toFixed(4))));
}

/** True when a `MaterialDef` represents transparent or translucent glazing. */
export function isGlazingMaterial(mat: MaterialDef | null | undefined): boolean {
  if (!mat) return false;
  if (mat.category === "glazing" || mat.pattern === "glass") return true;
  if (typeof mat.opacity === "number" && mat.opacity < 0.88) return true;
  // A display colour's name says nothing of what the surface is ("Glass wool board").
  return !mat.displayColorOnly && /\b(glass|glazing|storefront|curtain)\b/i.test(`${mat.id} ${mat.name}`);
}

/** Whether a material says how its surface reflects light: not when its colour is for display only and no `reflectance` is stated. */
export function materialStatesSurface(mat: MaterialDef | null | undefined): mat is MaterialDef {
  return !!mat && (mat.displayColorOnly !== true || mat.reflectance !== undefined);
}

/**
 * Visible light transmittance `T_vis` in `[0, 1]` for a material.
 * Prefers explicit `kernel.material` `visibleTransmittance`, falling back to
 * glazing category/opacity heuristics (`0` for opaque materials).
 */
export function materialVisibleTransmittance(mat: MaterialDef | null | undefined): number {
  if (!mat) return 0;
  if (typeof mat.visibleTransmittance === "number" && Number.isFinite(mat.visibleTransmittance)) {
    return Math.max(0, Math.min(1, Number(mat.visibleTransmittance.toFixed(3))));
  }
  if (!isGlazingMaterial(mat)) return 0;
  if (mat.displayColorOnly && typeof mat.opacity === "number") return Math.max(0, Math.min(1, Number((1 - mat.opacity).toFixed(3))));
  const idLower = `${mat.id} ${mat.name}`.toLowerCase();
  if (/low[-_\s]?e|curtain/.test(idLower)) return 0.68;
  if (/frost|translucent|etched|spandrel/.test(idLower)) return 0.42;
  if (/clear/.test(idLower)) return 0.82;
  if (typeof mat.opacity === "number" && Number.isFinite(mat.opacity)) {
    return Math.max(0.25, Math.min(0.85, Number((1 - mat.opacity * 0.72).toFixed(3))));
  }
  return 0.72;
}

/**
 * Diffuse interior surface reflectance (`0.04 .. 0.92`) derived from a material's
 * explicit `kernel.material` `reflectance` (LRV) when authored, otherwise from its
 * library color, metalness, and glazing transmittance.
 */
export function materialDiffuseReflectance(mat: MaterialDef | null | undefined, fallback: number): number {
  if (!mat) return fallback;
  if (typeof mat.reflectance === "number" && Number.isFinite(mat.reflectance)) {
    return Math.max(0.04, Math.min(0.92, Number(mat.reflectance.toFixed(3))));
  }
  if (isGlazingMaterial(mat)) return 0.1;
  if (!materialStatesSurface(mat)) return fallback;
  const base = hexColorToLrv(mat.color, fallback);
  const metalFactor = typeof mat.metalness === "number" ? 1 - 0.25 * Math.max(0, Math.min(1, mat.metalness)) : 1;
  return Math.max(0.04, Math.min(0.92, Number((base * metalFactor).toFixed(3))));
}

/** For an entry a loop's own bounds put in the list. Ray loops use this with `??`, which costs less than an iterator. */
function missing(what: string): never {
  throw new Error(`The occlusion index is missing ${what}.`);
}

/** Zero-allocation 2D ray-casting point-in-polygon test. */
export function pointInPolygon2D(px: number, py: number, poly: readonly Vec2[]): boolean {
  const n = poly.length;
  if (n < 3) return false;
  let before = poly[n - 1] ?? missing("an outline corner");
  let inside = false;
  for (let i = 0; i < n; i++) {
    const p = poly[i] ?? missing("an outline corner");
    const xi = p.x;
    const yi = p.y;
    const xj = before.x;
    const yj = before.y;
    before = p;
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Exact 3D ray-segment `A -> A + R` vs AABB slab intersection test on `(EPS, 1 - EPS)`. */
export function rayIntersectsAabb(
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  minZ: number,
  maxZ: number,
  ax: number,
  ay: number,
  az: number,
  rx: number,
  ry: number,
  rz: number,
): boolean {
  let tMin = EPS;
  let tMax = 1 - EPS;

  if (Math.abs(rx) < 1e-9) {
    if (ax < minX || ax > maxX) return false;
  } else {
    let tx1 = (minX - ax) / rx;
    let tx2 = (maxX - ax) / rx;
    if (tx1 > tx2) {
      const tmp = tx1;
      tx1 = tx2;
      tx2 = tmp;
    }
    if (tx1 > tMin) tMin = tx1;
    if (tx2 < tMax) tMax = tx2;
    if (tMin > tMax) return false;
  }

  if (Math.abs(ry) < 1e-9) {
    if (ay < minY || ay > maxY) return false;
  } else {
    let ty1 = (minY - ay) / ry;
    let ty2 = (maxY - ay) / ry;
    if (ty1 > ty2) {
      const tmp = ty1;
      ty1 = ty2;
      ty2 = tmp;
    }
    if (ty1 > tMin) tMin = ty1;
    if (ty2 < tMax) tMax = ty2;
    if (tMin > tMax) return false;
  }

  if (Math.abs(rz) < 1e-9) {
    if (az < minZ || az > maxZ) return false;
  } else {
    let tz1 = (minZ - az) / rz;
    let tz2 = (maxZ - az) / rz;
    if (tz1 > tz2) {
      const tmp = tz1;
      tz1 = tz2;
      tz2 = tmp;
    }
    if (tz1 > tMin) tMin = tz1;
    if (tz2 < tMax) tMax = tz2;
    if (tMin > tMax) return false;
  }

  return tMax >= tMin;
}

// ---------------------------------------------------------------------------
// Internal helpers & dense/sparse 2D spatial grid
// ---------------------------------------------------------------------------

function cellCoord(mm: number): number {
  return Math.floor(mm / CELL_MM);
}

function sparseCellKey(cx: number, cy: number): number {
  return (cx + 10_000) * 20_001 + (cy + 10_000);
}

interface Grid2D<T> {
  readonly empty: boolean;
  readonly dense: (T[] | undefined)[] | null;
  readonly sparse: Map<number, T[]> | null;
  readonly minCx: number;
  readonly maxCx: number;
  readonly minCy: number;
  readonly maxCy: number;
  readonly height: number;
}

function buildGrid2D<T>(
  items: readonly T[],
  minXOf: (item: T) => number,
  maxXOf: (item: T) => number,
  minYOf: (item: T) => number,
  maxYOf: (item: T) => number,
): Grid2D<T> {
  if (items.length === 0) {
    return { empty: true, dense: null, sparse: null, minCx: 0, maxCx: -1, minCy: 0, maxCy: -1, height: 0 };
  }
  let minCx = Infinity;
  let maxCx = -Infinity;
  let minCy = Infinity;
  let maxCy = -Infinity;
  for (const it of items) {
    const cx0 = cellCoord(minXOf(it));
    const cx1 = cellCoord(maxXOf(it));
    const cy0 = cellCoord(minYOf(it));
    const cy1 = cellCoord(maxYOf(it));
    if (cx0 < minCx) minCx = cx0;
    if (cx1 > maxCx) maxCx = cx1;
    if (cy0 < minCy) minCy = cy0;
    if (cy1 > maxCy) maxCy = cy1;
  }
  const width = maxCx - minCx + 1;
  const height = maxCy - minCy + 1;
  if (width > 0 && height > 0 && width * height <= MAX_DENSE_CELLS) {
    const dense = new Array<T[] | undefined>(width * height);
    for (const it of items) {
      const cx0 = cellCoord(minXOf(it));
      const cx1 = cellCoord(maxXOf(it));
      const cy0 = cellCoord(minYOf(it));
      const cy1 = cellCoord(maxYOf(it));
      for (let cx = cx0; cx <= cx1; cx++) {
        const rowOff = (cx - minCx) * height;
        for (let cy = cy0; cy <= cy1; cy++) {
          const idx = rowOff + (cy - minCy);
          let bucket = dense[idx];
          if (!bucket) {
            bucket = [];
            dense[idx] = bucket;
          }
          bucket.push(it);
        }
      }
    }
    return { empty: false, dense, sparse: null, minCx, maxCx, minCy, maxCy, height };
  }

  const sparse = new Map<number, T[]>();
  for (const it of items) {
    const cx0 = cellCoord(minXOf(it));
    const cx1 = cellCoord(maxXOf(it));
    const cy0 = cellCoord(minYOf(it));
    const cy1 = cellCoord(maxYOf(it));
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const key = sparseCellKey(cx, cy);
        let bucket = sparse.get(key);
        if (!bucket) {
          bucket = [];
          sparse.set(key, bucket);
        }
        bucket.push(it);
      }
    }
  }
  return { empty: false, dense: null, sparse, minCx, maxCx, minCy, maxCy, height };
}

function gridBucket<T>(grid: Grid2D<T>, cx: number, cy: number): T[] | undefined {
  if (grid.empty) return undefined;
  if (grid.dense !== null) {
    if (cx < grid.minCx || cx > grid.maxCx || cy < grid.minCy || cy > grid.maxCy) return undefined;
    return grid.dense[(cx - grid.minCx) * grid.height + (cy - grid.minCy)];
  }
  return grid.sparse?.get(sparseCellKey(cx, cy));
}

function levelElevationMap(elements: Readonly<Record<string, BimElement>>): {
  readonly byId: ReadonlyMap<string, number>;
  readonly sorted: readonly Level[];
} {
  const byId = new Map<string, number>();
  const sorted: Level[] = [];
  for (const level of elementsOfKind(elements, "level")) {
    byId.set(level.id, level.elevationMm);
    sorted.push(level);
  }
  sorted.sort((a, b) => a.elevationMm - b.elevationMm);
  return { byId, sorted };
}

function resolveElementBaseZ(
  el: BimElement,
  levels: ReadonlyMap<string, number>,
  sortedLevels: readonly Level[],
): number {
  if ("placement" in el && el.placement && "levelId" in el.placement) {
    const base = levels.get(el.placement.levelId) ?? 0;
    const offset =
      "startOffsetMm" in el.placement
        ? el.placement.startOffsetMm
        : "offsetMm" in el.placement
          ? el.placement.offsetMm
          : 0;
    return base + offset;
  }
  const levelName = el.partition?.level;
  if (levelName) {
    const lvl = findLevelByName(sortedLevels, levelName);
    if (lvl) return lvl.elevationMm;
  }
  return 0;
}

export { readSuffixedValue };

function wallVisibleTransmittance(model: Pick<ModelState, "elements">, wall: Wall): number {
  const mat = resolveElementMaterial(model, wall);
  if (mat) {
    const t = materialVisibleTransmittance(mat);
    if (t > 0) return t;
    if (isGlazingMaterial(mat)) return 0.68;
  }
  const wt = wall.wallType.toLowerCase();
  if (/\b(curtain|storefront)\b/.test(wt)) return 0.68;
  if (/\b(glass|glazed|window\s*wall)\b/.test(wt)) return 0.78;
  const wallFn =
    readSuffixedValue(wall.values, "wall_function") ??
    readSuffixedValue(elementTypeOf(model.elements, wall)?.values, "wall_function");
  if (typeof wallFn === "string" && wallFn.toUpperCase() === "CURTAIN") return 0.68;
  return 0;
}

/** Explicit visible light transmittance read from an element, its element type, or a part type's values. */
export type ExplicitTransmittanceResult =
  | { readonly status: "valid"; readonly value: number }
  | { readonly status: "invalid"; readonly raw: unknown }
  | { readonly status: "absent" };

const VLT_SUFFIXES = ["glazing_visible_transmittance", "visible_transmittance", "visibleTransmittance", "vlt"] as const;

function readExplicitVltFromRecord(values: Readonly<Record<string, unknown>> | undefined): unknown {
  if (!values) return undefined;
  for (const suffix of VLT_SUFFIXES) {
    const v = readSuffixedValue(values, suffix);
    if (v !== undefined && v !== null) return v;
  }
  return undefined;
}

/**
 * Read an authored visible light transmittance fraction `[0, 1]` from an element's
 * values, its element type, or (for parts) its part type `typeValues`.
 * Returns `"invalid"` when a value is authored but outside `[0, 1]` or non-numeric.
 */
export function explicitVisibleTransmittance(
  elements: Readonly<Record<string, BimElement>>,
  el: BimElement,
): ExplicitTransmittanceResult {
  const directValues = (el as { readonly values?: Readonly<Record<string, unknown>> }).values;
  let raw = readExplicitVltFromRecord(directValues);
  if (raw === undefined) {
    const elType = elementTypeOf(elements, el);
    raw = readExplicitVltFromRecord(elType?.values);
  }
  if (raw === undefined && el.kind === "part") {
    const pt = elements[el.typeId];
    if (pt?.kind === "part_type") {
      raw = readExplicitVltFromRecord(pt.definition.typeValues);
    }
  }
  if (raw === undefined) return { status: "absent" };
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0 && raw <= 1) {
    return { status: "valid", value: Math.round(raw * 1000) / 1000 };
  }
  return { status: "invalid", raw };
}

/** Resolve visible light transmittance for a placed part (explicit VLT, glazing material, or glazed solid). Returns `null` when an explicit VLT is invalid. */
export function resolvePartVisibleTransmittance(
  model: Pick<ModelState, "elements">,
  part: PartInstance,
): number | null {
  const explicit = explicitVisibleTransmittance(model.elements, part);
  if (explicit.status === "valid") return explicit.value;
  if (explicit.status === "invalid") return null;
  const gMat = glazingMaterialOf(model.elements, part);
  if (gMat) {
    const t = materialVisibleTransmittance(gMat);
    if (t > 0) return t;
  }
  const mat = resolveElementMaterial(model, part);
  if (mat && isGlazingMaterial(mat)) {
    const t = materialVisibleTransmittance(mat);
    if (t > 0) return t;
  }
  const pt = model.elements[part.typeId];
  if (pt?.kind === "part_type") {
    for (const solid of pt.definition.geometry) {
      if (!solid.material) continue;
      const sm = materialIn(model.elements, solid.material);
      if (sm && isGlazingMaterial(sm)) {
        const t = materialVisibleTransmittance(sm);
        if (t > 0) return t;
      }
    }
  }
  return 0;
}

/** True when an opening is a plain pass-through or a door explicitly marked open. */
export function isOpenDoorwayOpening(elements: Readonly<Record<string, BimElement>>, opening: Opening): boolean {
  const t = String(opening.openingType).toLowerCase();
  if (PLAIN_OPENING_TYPES.includes(t)) return true;
  if (t !== "door") return false;
  const vals = opening.values;
  const typeVals = elementTypeOf(elements, opening)?.values;
  for (const key of ["opening.open", "door.open", "door_open", "is_open"] as const) {
    const direct = readSuffixedValue(vals, key);
    if (direct === true) return true;
    if (direct === false) return false;
    const inherited = readSuffixedValue(typeVals, key);
    if (inherited === true) return true;
    if (inherited === false) return false;
  }
  return false;
}

/** Fit an affine 3D mid-plane `z(x, y) = c + gx * x + gy * y` and unit upward normal for a planar facet polygon. Returns `null` when unreadable, `undefined` when flat. */
export function fitSurfacePlane(
  outline: readonly Vec2[],
  faceAt: (p: Vec2) => FacePair | null,
): { readonly plane?: SpatialSlabPlane; readonly zBottom: number; readonly zTop: number } | null {
  if (!hasSurfaceArea(outline)) return null;
  const faces: { readonly p: Vec2; readonly f: FacePair }[] = [];
  let zBottom = Infinity;
  let zTop = -Infinity;
  for (const p of outline) {
    const f = faceAt(p);
    if (!f || !Number.isFinite(f.top) || !Number.isFinite(f.underside)) return null;
    faces.push({ p, f });
    if (f.underside < zBottom) zBottom = f.underside;
    if (f.top > zTop) zTop = f.top;
  }
  if (!Number.isFinite(zBottom) || !Number.isFinite(zTop)) return null;

  // Pick 3 points with largest triangle area for numerically stable plane fit.
  const [a, bInit, cInit] = faces;
  if (!a || !bInit || !cInit) return null;
  let b = bInit;
  let maxDistSq = -1;
  for (let i = 1; i < faces.length; i++) {
    const cand = faces[i];
    if (!cand) continue;
    const d2 = (cand.p.x - a.p.x) ** 2 + (cand.p.y - a.p.y) ** 2;
    if (d2 > maxDistSq) {
      maxDistSq = d2;
      b = cand;
    }
  }
  let cPt = cInit;
  let maxCross = -1;
  const abx = b.p.x - a.p.x;
  const aby = b.p.y - a.p.y;
  for (let i = 1; i < faces.length; i++) {
    const cand = faces[i];
    if (!cand) continue;
    const cross = Math.abs(abx * (cand.p.y - a.p.y) - aby * (cand.p.x - a.p.x));
    if (cross > maxCross) {
      maxCross = cross;
      cPt = cand;
    }
  }
  if (maxCross < 1e-3) return { zBottom, zTop };

  const x1 = b.p.x - a.p.x;
  const y1 = b.p.y - a.p.y;
  const z1 = (b.f.top + b.f.underside) * 0.5 - (a.f.top + a.f.underside) * 0.5;
  const x2 = cPt.p.x - a.p.x;
  const y2 = cPt.p.y - a.p.y;
  const z2 = (cPt.f.top + cPt.f.underside) * 0.5 - (a.f.top + a.f.underside) * 0.5;
  const det = x1 * y2 - x2 * y1;
  if (Math.abs(det) < 1e-6) return { zBottom, zTop };

  const gx = (z1 * y2 - z2 * y1) / det;
  const gy = (x1 * z2 - x2 * z1) / det;
  if (!Number.isFinite(gx) || !Number.isFinite(gy)) return null;
  if (Math.hypot(gx, gy) <= 1e-6) return { zBottom, zTop };

  const za = (a.f.top + a.f.underside) * 0.5;
  const c = za - gx * a.p.x - gy * a.p.y;
  const invLen = 1 / Math.hypot(gx, gy, 1);
  return {
    plane: { c, gx, gy, nx: -gx * invLen, ny: -gy * invLen, nz: invLen },
    zBottom,
    zTop,
  };
}

/** Schlick Fresnel angular glazing factor in `[0, 1]` for normal-incidence glazing transmittance. */
export function glazingAngularFactor(cosInc: number): number {
  const c = Math.max(0, Math.min(1, cosInc));
  const m = 1 - c;
  return 1 - m * m * m * m * m;
}

function openingVisibleTransmittance(model: Pick<ModelState, "elements">, opening: Opening): number {
  if (isOpenDoorwayOpening(model.elements, opening)) return 1.0;
  const t = String(opening.openingType).toLowerCase();
  const explicit = explicitVisibleTransmittance(model.elements, opening);
  if (t === "window" || t === "skylight") {
    if (explicit.status === "valid") return explicit.value;
    const mat = glazingMaterialOf(model.elements, opening) ?? resolveElementMaterial(model, opening);
    const mt = materialVisibleTransmittance(mat);
    return mt > 0 ? mt : 0.78;
  }
  if (t === "door") {
    const glazedLeafDirect = readSuffixedValue(opening.values, "glazed_leaf");
    const glazedLeaf =
      glazedLeafDirect !== undefined ? glazedLeafDirect : readSuffixedValue(elementTypeOf(model.elements, opening)?.values, "glazed_leaf");
    if (glazedLeaf === false) return 0;
    const gMat = glazingMaterialOf(model.elements, opening);
    const rMat = resolveElementMaterial(model, opening);
    const isGlazed = glazedLeaf === true || gMat !== null || (rMat !== null && isGlazingMaterial(rMat));
    if (!isGlazed && explicit.status === "valid" && explicit.value > 0) return explicit.value;
    if (!isGlazed) return 0;
    if (explicit.status === "valid") return explicit.value;
    const mat = gMat ?? rMat;
    return (mat && isGlazingMaterial(mat) ? materialVisibleTransmittance(mat) : 0) || 0.72;
  }
  if (explicit.status === "valid" && explicit.value > 0) return explicit.value;
  const mat = glazingMaterialOf(model.elements, opening) ?? resolveElementMaterial(model, opening);
  if (mat && isGlazingMaterial(mat)) return materialVisibleTransmittance(mat) || 0.72;
  return 0;
}

function wallRayTransmission(
  w: SpatialWallOccluder,
  ax: number,
  ay: number,
  az: number,
  rx: number,
  ry: number,
  rz: number,
): number {
  const denom = rx * w.dy - ry * w.dx;
  if (Math.abs(denom) < 1e-9) return 1;
  const qx = w.x0 - ax;
  const qy = w.y0 - ay;
  const t = (qx * w.dy - qy * w.dx) / denom;
  if (t <= EPS || t >= 1 - EPS) return 1;
  const u = (qx * ry - qy * rx) / denom;
  if (u < -EPS || u > 1 + EPS) return 1;

  const hitZ = az + t * rz;
  if (hitZ < w.zMin || hitZ > w.zMax) return 1;

  if (w.openings.length > 0) {
    const s = u * w.lengthMm;
    for (let i = 0; i < w.openings.length; i++) {
      const op = w.openings[i] ?? missing("an opening");
      if (s >= op.s0 && s <= op.s1 && hitZ >= op.z0 && hitZ <= op.z1) {
        return op.transmittance;
      }
    }
  }
  return w.transmittance;
}

/** True iff 2D segment `(px, py) -> (qx, qy)` strictly intersects wall segment `w` (between endpoints). */
function segmentStrictlyHitsWall2D(
  w: SpatialWallOccluder,
  px: number,
  py: number,
  qx: number,
  qy: number,
): boolean {
  const rx = qx - px;
  const ry = qy - py;
  const denom = rx * w.dy - ry * w.dx;
  if (Math.abs(denom) < 1e-9) return false;
  const ox = w.x0 - px;
  const oy = w.y0 - py;
  const t = (ox * w.dy - oy * w.dx) / denom;
  if (t <= EPS || t >= 1 - EPS) return false;
  const u = (ox * ry - oy * rx) / denom;
  return u >= 0 && u <= 1;
}

// ---------------------------------------------------------------------------
// Spatial Occlusion Index (revision-carried)
// ---------------------------------------------------------------------------

type Elements = ModelState["elements"];

const SPATIAL_OCCLUSION_CACHE = new WeakMap<Elements, SpatialOcclusionIndex>();

export function affectsSpatialOcclusion(el: BimElement | undefined): boolean {
  if (!el) return false;
  return affectsSpatialSurfaces(el) || el.kind === "opening" || el.kind === "column" || el.kind.endsWith(".roof");
}

registerRevisionCarry("spatial.occlusion", (from, to, changedIds) => {
  const prev = SPATIAL_OCCLUSION_CACHE.get(from);
  if (!prev) return;
  const hasRoofHoles = prev.slabs.some((s) => s.isRoof && s.holes.length > 0);
  for (const id of changedIds) {
    const a = from[id];
    const b = to[id];
    if (affectsSpatialOcclusion(a) || affectsSpatialOcclusion(b)) {
      return;
    }
    if (hasRoofHoles && (a?.kind === "part" || b?.kind === "part" || a?.kind === "run_segment" || b?.kind === "run_segment")) {
      return;
    }
  }
  SPATIAL_OCCLUSION_CACHE.set(to, prev);
});

function buildSpatialOcclusionIndex(model: Pick<ModelState, "elements">): SpatialOcclusionIndex {
  const elements = model.elements;
  const { byId: levels, sorted: sortedLevels } = levelElevationMap(elements);

  // 1. Transparent/glazed openings grouped by host wall
  const openingsByWall = new Map<string, SpatialWallOpeningCutout[]>();
  for (const op of elementsOfKind(elements, "opening")) {
    const transmittance = openingVisibleTransmittance(model, op);
    if (transmittance <= 0) continue;
    const host = elements[op.hostId];
    if (!host || host.kind !== "wall") continue;
    const baseZ = resolveElementBaseZ(host, levels, sortedLevels);
    // The one sill every reader shares (instance, else type, else the default): the hole, 3D and energy read it too.
    const sillMm = openingSillMm(op, elements);
    const halfW = op.width * 0.5;
    const cutout: SpatialWallOpeningCutout = {
      openingId: op.id,
      openingType: String(op.openingType).toLowerCase(),
      s0: op.offset - halfW,
      s1: op.offset + halfW,
      z0: baseZ + sillMm,
      z1: baseZ + sillMm + op.height,
      transmittance,
    };
    const list = openingsByWall.get(host.id);
    if (list) list.push(cutout);
    else openingsByWall.set(host.id, [cutout]);
  }

  // 2. Walls
  const walls: SpatialWallOccluder[] = [];
  for (const wall of elementsOfKind(elements, "wall")) {
    const dx = wall.end.x - wall.start.x;
    const dy = wall.end.y - wall.start.y;
    const lengthMm = Math.hypot(dx, dy);
    if (lengthMm < 1) continue;
    const zMin = resolveElementBaseZ(wall, levels, sortedLevels);
    const zMax = zMin + Math.max(100, wall.height);
    const transmittance = wallVisibleTransmittance(model, wall);
    const openings = openingsByWall.get(wall.id) ?? [];
    walls.push({
      idx: walls.length,
      id: wall.id,
      x0: wall.start.x,
      y0: wall.start.y,
      x1: wall.end.x,
      y1: wall.end.y,
      dx,
      dy,
      lengthMm,
      zMin,
      zMax,
      minX: Math.min(wall.start.x, wall.end.x),
      maxX: Math.max(wall.start.x, wall.end.x),
      minY: Math.min(wall.start.y, wall.end.y),
      maxY: Math.max(wall.start.y, wall.end.y),
      transmittance,
      openings,
      isSolidOpaque: transmittance <= 0.01 && openings.length === 0,
    });
  }
  const wallGrid = buildGrid2D(
    walls,
    (w) => w.minX,
    (w) => w.maxX,
    (w) => w.minY,
    (w) => w.maxY,
  );

  // 3. Structural columns
  const columns: SpatialColumnOccluder[] = [];
  for (const col of elementsOfKind(elements, "column") as Iterable<Column>) {
    const zMin = resolveElementBaseZ(col, levels, sortedLevels);
    let zMax = zMin + 4000;
    if (col.placement && col.placement.kind === "line" && col.placement.topLevelId) {
      const topBase = levels.get(col.placement.topLevelId);
      if (topBase !== undefined) zMax = topBase + (col.placement.topOffsetMm ?? 0);
    } else {
      const nextLvl = sortedLevels.find((l) => l.elevationMm > zMin + 500);
      if (nextLvl) zMax = nextLvl.elevationMm;
    }
    const hw = Math.max(50, col.size.x * 0.5);
    const hd = Math.max(50, col.size.y * 0.5);
    columns.push({
      idx: columns.length,
      id: col.id,
      minX: col.position.x - hw,
      maxX: col.position.x + hw,
      minY: col.position.y - hd,
      maxY: col.position.y + hd,
      zMin,
      zMax,
    });
  }
  const colGrid = buildGrid2D(
    columns,
    (c) => c.minX,
    (c) => c.maxX,
    (c) => c.minY,
    (c) => c.maxY,
  );

  // 4. Floor slabs, ceilings, and roofs (flat and sloped, with openings & glazing transmittance)
  const slabs: SpatialSlabOccluder[] = [];
  const unreadRoofs: string[] = [];
  const partiallyReadRoofs: string[] = [];
  const roofHolesReader = new RoofHoles(model as ModelState);

  function elementSurfaceTransmittance(el: BimElement): number {
    const explicit = explicitVisibleTransmittance(elements, el);
    if (explicit.status === "valid") return explicit.value;
    const gMat = glazingMaterialOf(elements, el);
    if (gMat) {
      const t = materialVisibleTransmittance(gMat);
      if (t > 0) return t;
    }
    const mat = resolveElementMaterial(model, el);
    if (mat && isGlazingMaterial(mat)) {
      const t = materialVisibleTransmittance(mat);
      if (t > 0) return t;
    }
    return 0;
  }

  function resolveHoleTransmittance(hostId: string, holeRing: readonly Vec2[]): number {
    const hostHoles = roofHolesReader.over(holeRing, -1e9).filter((h) => h.hostId === hostId);
    const matched = hostHoles.find((h) => h.ring === holeRing) ?? hostHoles[0];
    if (!matched) return 1.0;
    const fills = roofHolesReader.fillsOf(matched);
    if (fills.length === 0) return 1.0;
    let bestT = 0;
    for (const fill of fills) {
      if (fill.kind === "run") return 0;
      const part = elements[fill.elementId];
      if (!part || part.kind !== "part") continue;
      const t = resolvePartVisibleTransmittance(model, part);
      if (t === null) return 0;
      if (t > bestT) bestT = t;
    }
    return bestT;
  }

  for (const slab of elementsOfKind(elements, "slab") as Iterable<Slab>) {
    if (!isBuildingSlab(slab)) continue;
    const slabIsRoof = isRoofSlab(elements, slab);
    if (!hasSurfaceArea(slab.outline)) {
      if (slabIsRoof) unreadRoofs.push(slab.id);
      continue;
    }
    const slabRow = surfaceFaceRow("slab");
    const fitted =
      slabRow && slab.placement?.kind === "area" && slab.placement.slope
        ? fitSurfacePlane(slab.outline, (p) => slabRow.faceAt(slab, elements, p))
        : null;
    const zTop = fitted ? fitted.zTop : resolveElementBaseZ(slab, levels, sortedLevels);
    const zBottom = fitted ? fitted.zBottom : zTop - Math.max(50, slab.thickness);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of slab.outline) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const holes: readonly (readonly Vec2[])[] =
      slab.placement && slab.placement.kind === "area" && slab.placement.holes ? slab.placement.holes : [];
    const holeTransmittances =
      slabIsRoof && holes.length > 0 ? holes.map((h) => resolveHoleTransmittance(slab.id, h)) : undefined;
    const surfT = slabIsRoof ? elementSurfaceTransmittance(slab) : 0;
    slabs.push({
      id: slab.id,
      zBottom,
      zTop,
      minX,
      maxX,
      minY,
      maxY,
      outline: slab.outline,
      holes,
      ...(holeTransmittances ? { holeTransmittances } : {}),
      ...(surfT > 0.01 ? { transmittance: surfT } : {}),
      ...(fitted?.plane ? { plane: fitted.plane } : {}),
      ...(slabIsRoof ? { isRoof: true } : {}),
    });
  }
  for (const ceil of elementsOfKind(elements, "ceiling") as Iterable<Ceiling>) {
    if (isOpenToStructure(ceil) || !hasSurfaceArea(ceil.outline)) continue;
    const baseZ = levels.get(ceil.levelId) ?? 0;
    const zBottom = baseZ + ceil.heightMm;
    const zTop = zBottom + 40;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of ceil.outline) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    slabs.push({
      id: ceil.id,
      zBottom,
      zTop,
      minX,
      maxX,
      minY,
      maxY,
      outline: ceil.outline,
      holes: ceil.holes ?? [],
      isCeiling: true,
    });
  }
  for (const el of Object.values(elements)) {
    const faceRow = surfaceFaceRow(el.kind);
    const isRegisteredRoof = faceRow?.role === "roof";
    const isFallbackRoof = !isRegisteredRoof && typeof el.kind === "string" && el.kind.endsWith(".roof");
    if (!isRegisteredRoof && !isFallbackRoof) continue;

    const surfT = elementSurfaceTransmittance(el);
    const allHoles = inspectPlanRings(el)?.holes ?? [];
    const allHoleT = allHoles.length > 0 ? allHoles.map((h) => resolveHoleTransmittance(el.id, h)) : [];

    if (isRegisteredRoof && faceRow) {
      const footprint = faceRow.footprint(el, elements);
      if (!footprint || !hasSurfaceArea(footprint)) {
        unreadRoofs.push(el.id);
        continue;
      }
      const facets = faceRow.planarFacets?.(el, elements, true) ?? [footprint];
      const firstFace = slabs.length;
      for (const facet of facets) {
        const fitted = fitSurfacePlane(facet, (p) => faceRow.faceAt(el, elements, p));
        if (!fitted) continue;
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const p of facet) {
          if (p.x < minX) minX = p.x;
          if (p.x > maxX) maxX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.y > maxY) maxY = p.y;
        }
        const facetHoles: (readonly Vec2[])[] = [];
        const facetHoleT: number[] = [];
        for (let hi = 0; hi < allHoles.length; hi++) {
          const h = allHoles[hi];
          if (!h) continue;
          let hMinX = Infinity, hMaxX = -Infinity, hMinY = Infinity, hMaxY = -Infinity;
          for (const p of h) {
            if (p.x < hMinX) hMinX = p.x;
            if (p.x > hMaxX) hMaxX = p.x;
            if (p.y < hMinY) hMinY = p.y;
            if (p.y > hMaxY) hMaxY = p.y;
          }
          if (hMaxX < minX || hMinX > maxX || hMaxY < minY || hMinY > maxY) continue;
          facetHoles.push(h);
          facetHoleT.push(allHoleT[hi] ?? 1.0);
        }
        slabs.push({
          id: el.id,
          zBottom: fitted.zBottom,
          zTop: fitted.zTop,
          minX,
          maxX,
          minY,
          maxY,
          outline: facet,
          holes: facetHoles,
          ...(facetHoleT.length > 0 ? { holeTransmittances: facetHoleT } : {}),
          ...(surfT > 0.01 ? { transmittance: surfT } : {}),
          ...(fitted.plane ? { plane: fitted.plane } : {}),
          isRoof: true,
          isRoofSurface: true,
        });
      }
      const counted = slabs.length - firstFace;
      if (!counted) unreadRoofs.push(el.id);
      else if (counted < facets.length) partiallyReadRoofs.push(el.id);
      continue;
    }

    const raw = el as {
      kind?: string;
      id?: string;
      levelId?: string;
      outline?: readonly Vec2[];
      thicknessMm?: number;
      baseOffsetMm?: number;
      slope?: { directionDeg: number; rise: number };
    };
    if (!isReadonlyArray(raw.outline) || !hasSurfaceArea(raw.outline)) {
      unreadRoofs.push(el.id);
      continue;
    }
    const baseZ = (raw.levelId ? levels.get(raw.levelId) : undefined) ?? resolveElementBaseZ(el, levels, sortedLevels);
    const zBase = baseZ + (typeof raw.baseOffsetMm === "number" ? raw.baseOffsetMm : 0);
    const thick = typeof raw.thicknessMm === "number" && raw.thicknessMm > 10 ? raw.thicknessMm : 200;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of raw.outline) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    let plane: SpatialSlabPlane | undefined;
    let zBottom = zBase;
    let zTop = zBase + thick;
    if (raw.slope && Number.isFinite(raw.slope.rise) && Math.abs(raw.slope.rise) > 1e-6 && Number.isFinite(raw.slope.directionDeg)) {
      const rad = (raw.slope.directionDeg * Math.PI) / 180;
      const ux = Math.cos(rad);
      const uy = Math.sin(rad);
      let lowDot = Infinity;
      let highDot = -Infinity;
      for (const p of raw.outline) {
        const d = p.x * ux + p.y * uy;
        if (d < lowDot) lowDot = d;
        if (d > highDot) highDot = d;
      }
      const gx = ux * raw.slope.rise;
      const gy = uy * raw.slope.rise;
      const c = zBase + thick * 0.5 - lowDot * raw.slope.rise;
      const invLen = 1 / Math.hypot(gx, gy, 1);
      plane = { c, gx, gy, nx: -gx * invLen, ny: -gy * invLen, nz: invLen };
      zBottom = zBase + Math.min(0, (highDot - lowDot) * raw.slope.rise);
      zTop = zBase + thick + Math.max(0, (highDot - lowDot) * raw.slope.rise);
    }
    slabs.push({
      id: raw.id ?? el.id,
      zBottom,
      zTop,
      minX,
      maxX,
      minY,
      maxY,
      outline: raw.outline,
      holes: allHoles,
      ...(allHoleT.length > 0 ? { holeTransmittances: allHoleT } : {}),
      ...(surfT > 0.01 ? { transmittance: surfT } : {}),
      ...(plane ? { plane } : {}),
      isRoof: true,
    });
  }

  const wallStamp = new Uint32Array(walls.length);
  const colStamp = new Uint32Array(columns.length);
  let queryStamp = 0;

  function nextStamp(): number {
    queryStamp = (queryStamp + 1) >>> 0;
    if (queryStamp === 0) {
      wallStamp.fill(0);
      colStamp.fill(0);
      queryStamp = 1;
    }
    return queryStamp;
  }

  // Zero-allocation hoisted cell evaluator (avoids creating a closure per ray call)
  function evalCell(
    cx: number,
    cy: number,
    stamp: number,
    ax: number,
    ay: number,
    az: number,
    rx: number,
    ry: number,
    rz: number,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    zLo: number,
    zHi: number,
    transmission: number,
  ): number {
    if (!wallGrid.empty) {
      const wBucket = gridBucket(wallGrid, cx, cy);
      if (wBucket) {
        for (let i = 0; i < wBucket.length; i++) {
          const w = wBucket[i] ?? missing("a wall");
          if (wallStamp[w.idx] === stamp) continue;
          wallStamp[w.idx] = stamp;
          if (w.maxX < minX || w.minX > maxX || w.maxY < minY || w.minY > maxY) continue;
          if (w.zMax < zLo || w.zMin > zHi) continue;
          const wt = wallRayTransmission(w, ax, ay, az, rx, ry, rz);
          if (wt <= 0.01) return 0;
          if (wt < 1) {
            transmission *= wt;
            if (transmission <= 0.01) return 0;
          }
        }
      }
    }
    if (!colGrid.empty) {
      const cBucket = gridBucket(colGrid, cx, cy);
      if (cBucket) {
        for (let i = 0; i < cBucket.length; i++) {
          const c = cBucket[i] ?? missing("a column");
          if (colStamp[c.idx] === stamp) continue;
          colStamp[c.idx] = stamp;
          if (c.maxX < minX || c.minX > maxX || c.maxY < minY || c.minY > maxY) continue;
          if (c.zMax < zLo || c.zMin > zHi) continue;
          if (rayIntersectsAabb(c.minX, c.maxX, c.minY, c.maxY, c.zMin, c.zMax, ax, ay, az, rx, ry, rz)) {
            return 0;
          }
        }
      }
    }
    return transmission;
  }

  function rayTransmittance(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    options?: SpatialRayOptions,
  ): number {
    const rx = bx - ax;
    const ry = by - ay;
    const rz = bz - az;
    const minX = ax < bx ? ax : bx;
    const maxX = ax > bx ? ax : bx;
    const minY = ay < by ? ay : by;
    const maxY = ay > by ? ay : by;
    const zLo = az < bz ? az : bz;
    const zHi = az > bz ? az : bz;

    let transmission = 1;

    // 1. Intervening floor/roof slabs (flat and sloped, with openings & glazing transmittance)
    if (slabs.length > 0) {
      const includeCeilings = options?.includeCeilings ?? false;
      const opaqueRoofHoles = options?.opaqueRoofHoles ?? false;
      let rayLen = -1;
      for (let si = 0; si < slabs.length; si++) {
        const s = slabs[si] ?? missing("a slab");
        if ((s.isCeiling || s.isRoofSurface) && !includeCeilings) continue;
        if (s.maxX < minX || s.minX > maxX || s.maxY < minY || s.minY > maxY) continue;
        if (s.zTop <= zLo + 20 || s.zBottom >= zHi - 20) continue;

        let t: number;
        const pl = s.plane;
        if (pl) {
          const denom = rz - pl.gx * rx - pl.gy * ry;
          if (Math.abs(denom) < 1e-6) continue;
          t = (pl.c - (az - pl.gx * ax - pl.gy * ay)) / denom;
        } else {
          if (Math.abs(rz) <= 1) continue;
          const zMid = (s.zBottom + s.zTop) * 0.5;
          t = (zMid - az) / rz;
        }
        if (t <= EPS || t >= 1 - EPS) continue;
        const hx = ax + t * rx;
        const hy = ay + t * ry;
        if (hx < s.minX || hx > s.maxX || hy < s.minY || hy > s.maxY) continue;
        if (!pointInPolygon2D(hx, hy, s.outline)) continue;

        let holeIndex = -1;
        for (let hi = 0; hi < s.holes.length; hi++) {
          if (pointInPolygon2D(hx, hy, s.holes[hi] ?? missing("a slab opening"))) {
            holeIndex = hi;
            break;
          }
        }
        if (holeIndex >= 0) {
          if (opaqueRoofHoles && s.isRoof) return 0;
          const ht = s.holeTransmittances ? (s.holeTransmittances[holeIndex] ?? 1) : 1;
          if (ht <= 0.01) return 0;
          if (ht < 0.999) {
            if (rayLen < 0) rayLen = Math.hypot(rx, ry, rz);
            const nx = pl ? pl.nx : 0;
            const ny = pl ? pl.ny : 0;
            const nz = pl ? pl.nz : 1;
            const cosInc = rayLen > 1e-6 ? Math.abs((rx * nx + ry * ny + rz * nz) / rayLen) : 1;
            const eff = ht * glazingAngularFactor(cosInc);
            if (eff <= 0.01) return 0;
            transmission *= eff;
            if (transmission <= 0.01) return 0;
          }
          continue;
        }

        const st = s.transmittance ?? 0;
        if (st <= 0.01) return 0;
        if (st < 0.999) {
          if (rayLen < 0) rayLen = Math.hypot(rx, ry, rz);
          const nx = pl ? pl.nx : 0;
          const ny = pl ? pl.ny : 0;
          const nz = pl ? pl.nz : 1;
          const cosInc = rayLen > 1e-6 ? Math.abs((rx * nx + ry * ny + rz * nz) / rayLen) : 1;
          const eff = st * glazingAngularFactor(cosInc);
          if (eff <= 0.01) return 0;
          transmission *= eff;
          if (transmission <= 0.01) return 0;
        }
      }
    }

    if (wallGrid.empty && colGrid.empty) return transmission;

    const stamp = nextStamp();
    const startCx = cellCoord(ax);
    const startCy = cellCoord(ay);
    const endCx = cellCoord(bx);
    const endCy = cellCoord(by);
    const spanX = Math.abs(endCx - startCx);
    const spanY = Math.abs(endCy - startCy);

    if (spanX <= 1 && spanY <= 1) {
      const cx0 = startCx < endCx ? startCx : endCx;
      const cx1 = startCx > endCx ? startCx : endCx;
      const cy0 = startCy < endCy ? startCy : endCy;
      const cy1 = startCy > endCy ? startCy : endCy;
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cy = cy0; cy <= cy1; cy++) {
          transmission = evalCell(cx, cy, stamp, ax, ay, az, rx, ry, rz, minX, maxX, minY, maxY, zLo, zHi, transmission);
          if (transmission <= 0.01) return 0;
        }
      }
      return transmission;
    }

    // 2D Amanatides-Woo DDA grid traversal (O(L) cells)
    let cx = startCx;
    let cy = startCy;
    const stepX = rx >= 0 ? 1 : -1;
    const stepY = ry >= 0 ? 1 : -1;
    const absRx = Math.abs(rx);
    const absRy = Math.abs(ry);
    const tDeltaX = absRx > 1e-6 ? CELL_MM / absRx : Infinity;
    const tDeltaY = absRy > 1e-6 ? CELL_MM / absRy : Infinity;
    let tMaxX = absRx > 1e-6 ? ((rx > 0 ? (cx + 1) * CELL_MM : cx * CELL_MM) - ax) / rx : Infinity;
    let tMaxY = absRy > 1e-6 ? ((ry > 0 ? (cy + 1) * CELL_MM : cy * CELL_MM) - ay) / ry : Infinity;
    const maxSteps = spanX + spanY + 3;
    for (let step = 0; step < maxSteps; step++) {
      transmission = evalCell(cx, cy, stamp, ax, ay, az, rx, ry, rz, minX, maxX, minY, maxY, zLo, zHi, transmission);
      if (transmission <= 0.01) return 0;
      if (cx === endCx && cy === endCy) break;
      if (tMaxX < tMaxY) {
        if (tMaxX > 1 + EPS) break;
        tMaxX += tDeltaX;
        cx += stepX;
      } else {
        if (tMaxY > 1 + EPS) break;
        tMaxY += tDeltaY;
        cy += stepY;
      }
    }
    return transmission;
  }

  function isOccluded(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    options?: SpatialRayOptions,
  ): boolean {
    return rayTransmittance(ax, ay, az, bx, by, bz, options) <= 0.01;
  }

  function isPointInsideColumn(x: number, y: number, z: number): boolean {
    if (colGrid.empty) return false;
    const cBucket = gridBucket(colGrid, cellCoord(x), cellCoord(y));
    if (!cBucket) return false;
    for (let i = 0; i < cBucket.length; i++) {
      const c = cBucket[i] ?? missing("a column");
      if (x >= c.minX && x <= c.maxX && y >= c.minY && y <= c.maxY && z >= c.zMin && z <= c.zMax) return true;
    }
    return false;
  }

  function checkBoxBlockedInCell(
    cx: number,
    cy: number,
    stamp: number,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    fullZLo: number,
    fullZHi: number,
    px: number,
    py: number,
    midX: number,
    midY: number,
  ): boolean {
    const wBucket = gridBucket(wallGrid, cx, cy);
    if (!wBucket) return false;
    for (let i = 0; i < wBucket.length; i++) {
      const w = wBucket[i] ?? missing("a wall");
      if (wallStamp[w.idx] === stamp) continue;
      wallStamp[w.idx] = stamp;
      if (!w.isSolidOpaque) continue;
      // Wall must span the entire vertical envelope from source to region so every interpolated hitZ is inside [zMin, zMax].
      if (w.zMin > fullZLo || w.zMax < fullZHi) continue;
      if (!segmentStrictlyHitsWall2D(w, px, py, midX, midY)) continue;
      // Convexity theorem: if all 4 corners of the region AABB are strictly blocked by this same solid wall segment,
      // then every point inside the AABB is mathematically guaranteed 100% occluded from (px, py, pz).
      if (
        segmentStrictlyHitsWall2D(w, px, py, minX, minY) &&
        segmentStrictlyHitsWall2D(w, px, py, maxX, minY) &&
        segmentStrictlyHitsWall2D(w, px, py, maxX, maxY) &&
        segmentStrictlyHitsWall2D(w, px, py, minX, maxY)
      ) {
        return true;
      }
    }
    return false;
  }

  function isBoxOccludedFromPoint(
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    zLo: number,
    zHi: number,
    px: number,
    py: number,
    pz: number,
  ): boolean {
    if (wallGrid.empty) return false;
    // Source inside the 2D box cannot be separated by a wall outside the box
    if (px >= minX && px <= maxX && py >= minY && py <= maxY) return false;

    const fullZLo = Math.min(zLo, pz);
    const fullZHi = Math.max(zHi, pz);
    const midX = (minX + maxX) * 0.5;
    const midY = (minY + maxY) * 0.5;
    const rx = midX - px;
    const ry = midY - py;

    const stamp = nextStamp();
    const startCx = cellCoord(px);
    const startCy = cellCoord(py);
    const endCx = cellCoord(midX);
    const endCy = cellCoord(midY);
    const spanX = Math.abs(endCx - startCx);
    const spanY = Math.abs(endCy - startCy);

    if (spanX <= 1 && spanY <= 1) {
      const cx0 = startCx < endCx ? startCx : endCx;
      const cx1 = startCx > endCx ? startCx : endCx;
      const cy0 = startCy < endCy ? startCy : endCy;
      const cy1 = startCy > endCy ? startCy : endCy;
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cy = cy0; cy <= cy1; cy++) {
          if (checkBoxBlockedInCell(cx, cy, stamp, minX, maxX, minY, maxY, fullZLo, fullZHi, px, py, midX, midY)) {
            return true;
          }
        }
      }
      return false;
    }

    let cx = startCx;
    let cy = startCy;
    const stepX = rx >= 0 ? 1 : -1;
    const stepY = ry >= 0 ? 1 : -1;
    const absRx = Math.abs(rx);
    const absRy = Math.abs(ry);
    const tDeltaX = absRx > 1e-6 ? CELL_MM / absRx : Infinity;
    const tDeltaY = absRy > 1e-6 ? CELL_MM / absRy : Infinity;
    let tMaxX = absRx > 1e-6 ? ((rx > 0 ? (cx + 1) * CELL_MM : cx * CELL_MM) - px) / rx : Infinity;
    let tMaxY = absRy > 1e-6 ? ((ry > 0 ? (cy + 1) * CELL_MM : cy * CELL_MM) - py) / ry : Infinity;
    const maxSteps = spanX + spanY + 3;
    for (let step = 0; step < maxSteps; step++) {
      if (checkBoxBlockedInCell(cx, cy, stamp, minX, maxX, minY, maxY, fullZLo, fullZHi, px, py, midX, midY)) {
        return true;
      }
      if (cx === endCx && cy === endCy) break;
      if (tMaxX < tMaxY) {
        if (tMaxX > 1 + EPS) break;
        tMaxX += tDeltaX;
        cx += stepX;
      } else {
        if (tMaxY > 1 + EPS) break;
        tMaxY += tDeltaY;
        cy += stepY;
      }
    }
    return false;
  }

  return {
    walls,
    columns,
    slabs,
    unreadRoofs: unreadRoofs.sort(),
    partiallyReadRoofs: partiallyReadRoofs.sort(),
    rayTransmittance,
    isOccluded,
    isPointInsideColumn,
    isBoxOccludedFromPoint,
  };
}

/**
 * Retrieve (or build once and revision-carry) the 3D spatial occlusion
 * and visibility-culling index for `model`.
 */
export function spatialOcclusionOf(model: Pick<ModelState, "elements">): SpatialOcclusionIndex {
  const cached = SPATIAL_OCCLUSION_CACHE.get(model.elements);
  if (cached) return cached;
  const built = buildSpatialOcclusionIndex(model);
  SPATIAL_OCCLUSION_CACHE.set(model.elements, built);
  return built;
}

// ---------------------------------------------------------------------------
// Revision-carried Spatial Surface Index (for O(local) room material lookup)
// ---------------------------------------------------------------------------

export interface IndexedSurfaceSlab {
  readonly id: string;
  readonly zTop: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly outline: readonly Vec2[];
  readonly material: MaterialDef | null;
}

export interface IndexedSurfaceCeiling {
  readonly id: string;
  readonly levelId: string;
  readonly z: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly outline: readonly Vec2[];
  readonly material: MaterialDef | null;
}

export interface IndexedSurfaceWall {
  readonly idx: number;
  readonly id: string;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly lengthMm: number;
  readonly zMin: number;
  readonly zMax: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly material: MaterialDef | null;
  readonly isGlazed: boolean;
}

export interface SpatialSurfaceIndex {
  readonly slabs: readonly IndexedSurfaceSlab[];
  readonly ceilings: readonly IndexedSurfaceCeiling[];
  readonly walls: readonly IndexedSurfaceWall[];
  /** Query walls whose bounding box overlaps `[minX, maxX] x [minY, maxY]` in O(local cells). */
  queryWallsInBox(minX: number, maxX: number, minY: number, maxY: number): readonly IndexedSurfaceWall[];
}

const SPATIAL_SURFACE_CACHE = new WeakMap<Elements, SpatialSurfaceIndex>();

function affectsSpatialSurfaces(el: BimElement | undefined): boolean {
  if (!el) return false;
  const k = el.kind;
  // Both indexes resolve the optical properties of materials referenced by id.
  return (
    k === "wall" ||
    k === "slab" ||
    k === "ceiling" ||
    k === "level" ||
    k === "element_type" ||
    k === "part_type" ||
    isProjectAssetRecord(el)
  );
}

registerRevisionCarry("spatial.surfaces", (from, to, changedIds) => {
  const prev = SPATIAL_SURFACE_CACHE.get(from);
  if (!prev) return;
  for (const id of changedIds) {
    if (affectsSpatialSurfaces(from[id]) || affectsSpatialSurfaces(to[id])) {
      return;
    }
  }
  SPATIAL_SURFACE_CACHE.set(to, prev);
});

function buildSpatialSurfaceIndex(model: Pick<ModelState, "elements">): SpatialSurfaceIndex {
  const elements = model.elements;
  const { byId: levels, sorted: sortedLevels } = levelElevationMap(elements);

  const slabs: IndexedSurfaceSlab[] = [];
  for (const slab of elementsOfKind(elements, "slab") as Iterable<Slab>) {
    if (!isBuildingSurfaceSlab(slab)) continue;
    const zTop = resolveElementBaseZ(slab, levels, sortedLevels);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of slab.outline) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    slabs.push({
      id: slab.id,
      zTop,
      minX,
      maxX,
      minY,
      maxY,
      outline: slab.outline,
      material: resolveElementMaterial(model, slab),
    });
  }

  const ceilings: IndexedSurfaceCeiling[] = [];
  for (const clg of elementsOfKind(elements, "ceiling") as Iterable<Ceiling>) {
    if (!hasSurfaceArea(clg.outline)) continue;
    const z = resolveElementBaseZ(clg, levels, sortedLevels);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of clg.outline) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    ceilings.push({
      id: clg.id,
      levelId: clg.placement?.levelId ?? clg.levelId ?? "",
      z,
      minX,
      maxX,
      minY,
      maxY,
      outline: clg.outline,
      material: resolveElementMaterial(model, clg),
    });
  }

  const walls: IndexedSurfaceWall[] = [];
  for (const wall of elementsOfKind(elements, "wall")) {
    const zMin = resolveElementBaseZ(wall, levels, sortedLevels);
    const zMax = zMin + Math.max(100, wall.height);
    const lengthMm = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y);
    const mat = resolveElementMaterial(model, wall);
    const isGlazed =
      isGlazingMaterial(mat) ||
      wallVisibleTransmittance(model, wall) > 0 ||
      /\b(glass|glazed|curtain|storefront|window\s*wall)\b/i.test(wall.wallType);
    walls.push({
      idx: walls.length,
      id: wall.id,
      x0: wall.start.x,
      y0: wall.start.y,
      x1: wall.end.x,
      y1: wall.end.y,
      lengthMm,
      zMin,
      zMax,
      minX: Math.min(wall.start.x, wall.end.x),
      maxX: Math.max(wall.start.x, wall.end.x),
      minY: Math.min(wall.start.y, wall.end.y),
      maxY: Math.max(wall.start.y, wall.end.y),
      material: mat,
      isGlazed,
    });
  }

  const wallGrid = buildGrid2D(
    walls,
    (w) => w.minX,
    (w) => w.maxX,
    (w) => w.minY,
    (w) => w.maxY,
  );
  const stampArr = new Uint32Array(walls.length);
  let stampSeq = 0;

  function queryWallsInBox(minX: number, maxX: number, minY: number, maxY: number): readonly IndexedSurfaceWall[] {
    if (wallGrid.empty) return [];
    stampSeq = (stampSeq + 1) >>> 0;
    if (stampSeq === 0) {
      stampArr.fill(0);
      stampSeq = 1;
    }
    const stamp = stampSeq;
    const cx0 = cellCoord(minX);
    const cx1 = cellCoord(maxX);
    const cy0 = cellCoord(minY);
    const cy1 = cellCoord(maxY);
    const out: IndexedSurfaceWall[] = [];
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const bucket = gridBucket(wallGrid, cx, cy);
        if (!bucket) continue;
        for (const w of bucket) {
          if (stampArr[w.idx] === stamp) continue;
          stampArr[w.idx] = stamp;
          if (w.maxX < minX || w.minX > maxX || w.maxY < minY || w.minY > maxY) continue;
          out.push(w);
        }
      }
    }
    return out;
  }

  return { slabs, ceilings, walls, queryWallsInBox };
}

/**
 * Retrieve (or build once and revision-carry) the spatial surface index
 * (slabs, ceilings, walls with resolved `kernel.material` optical properties)
 * for O(local) space envelope queries.
 */
export function spatialSurfaceIndexOf(model: Pick<ModelState, "elements">): SpatialSurfaceIndex {
  const cached = SPATIAL_SURFACE_CACHE.get(model.elements);
  if (cached) return cached;
  const built = buildSpatialSurfaceIndex(model);
  SPATIAL_SURFACE_CACHE.set(model.elements, built);
  return built;
}
