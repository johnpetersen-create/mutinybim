import {
  spatialOcclusionOf,
  pointInPolygon2D,
  rayIntersectsAabb,
  registerRevisionCarry,
  type SpatialColumnOccluder,
  type SpatialOcclusionIndex,
  type SpatialSlabOccluder,
  type SpatialWallOccluder,
  type BimElement,
  type ModelState,
  type PartInstance,
} from "@permitzip/bim-kernel";
import { extractPartPhotometrics, type OrientedPartBox } from "./materials";
import { extractStairs3D, type ResolvedStairFlight, type ResolvedStairLanding } from "./stairs";

/**
 * Electrical photometrics 3D ray-casting & solid-containment adapter built on
 * top of `@permitzip/bim-kernel`'s revision-carried `spatialOcclusionOf`.
 *
 * Architectural geometry (walls with opening cutouts & glazing transmittance,
 * floor/roof slabs with holes, ceilings, structural columns, and exact convex
 * region occlusion culling) is owned and revision-carried by the kernel.
 * This adapter layers furniture/casework oriented boxes and 3D stair flights
 * on top, and hooks `registerRevisionCarry` so non-occluding edits (such as
 * dragging luminaires or editing spaces/schedules) reuse the index in O(1).
 */

export type WallOccluder = SpatialWallOccluder;
export type ColumnOccluder = SpatialColumnOccluder;
export type SlabOccluder = SpatialSlabOccluder;

interface StairFlightOccluder {
  readonly key: string;
  readonly flight: ResolvedStairFlight;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly zMin: number;
  readonly zMax: number;
}

interface StairLandingOccluder {
  readonly key: string;
  readonly landing: ResolvedStairLanding;
}

export interface RayQueryOptions {
  /** Include furniture, casework, kitchen counters & equipment in occlusion (default false for fast empty-space checks; true in detailed/surfaces modes). */
  readonly includeFurniture?: boolean;
  /** Include solid stair flights & mid-landings in occlusion (default true). */
  readonly includeStairs?: boolean;
  /** Include ceiling planes in occlusion (default false for electric ceiling fixtures; true for upward sky/daylight rays). */
  readonly includeCeilings?: boolean;
  /** Treat roof openings/holes as opaque during coarse sky-dome rays when integrated separately by analytic aperture sampling. */
  readonly opaqueRoofHoles?: boolean;
  /** Ignore self-occlusion by this specific partId (used when sampling top surface of a counter/desk). */
  readonly ignorePartId?: string;
}

export interface OcclusionIndex {
  readonly walls: readonly WallOccluder[];
  readonly columns: readonly ColumnOccluder[];
  readonly slabs: readonly SlabOccluder[];
  readonly furniture: readonly OrientedPartBox[];
  readonly stairFlights: readonly StairFlightOccluder[];
  readonly stairLandings: readonly StairLandingOccluder[];
  /**
   * Returns total visible light transmittance in `[0, 1]` along the 3D segment from A to B.
   * `0` = blocked by opaque wall/slab/column/stair/furniture; `(0, 1)` = attenuated through glazing;
   * `1` = clear unobstructed sightline.
   */
  rayTransmittance(ax: number, ay: number, az: number, bx: number, by: number, bz: number, options?: RayQueryOptions): number;
  /** Backward-compatible boolean helper (`true` when ray is fully blocked, transmittance <= 0.01). */
  isOccluded(ax: number, ay: number, az: number, bx: number, by: number, bz: number, options?: RayQueryOptions): boolean;
  /** True when the 3D point `(x, y, z)` lies strictly inside an opaque column, floor-standing furniture/casework box, or stair waist. */
  isPointInsideSolid(x: number, y: number, z: number, options?: RayQueryOptions): boolean;
  /**
   * Exact, lossless visibility cull delegated to the kernel: returns `true`
   * iff a single solid full-height opaque wall completely separates point
   * `(px, py, pz)` from every point in `[minX, maxX] x [minY, maxY] x [zLo, zHi]`.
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

const CELL_MM = 3000;
const EPS = 1e-4;
const WAIST_MM = 215;

type Elements = Readonly<Record<string, BimElement>>;

const INDEX_CACHE = new WeakMap<Elements, OcclusionIndex>();

const NON_OCCLUDING_PART_CATEGORIES = new Set([
  "lighting_fixture",
  "electrical_device",
  "fire_alarm",
  "air_terminal",
  "sprinkler",
  "plumbing_accessory",
  "sensor",
]);

function affectsElectricalOcclusion(elements: Elements, el: BimElement | undefined): boolean {
  if (!el) return false;
  const k = el.kind as string;
  if (
    k === "wall" ||
    k === "opening" ||
    k === "column" ||
    k === "slab" ||
    k === "ceiling" ||
    k === "level" ||
    k === "element_type" ||
    k === "architecture.roof" ||
    k === "stair" ||
    k === "architecture.stair" ||
    k === "part_type"
  ) {
    return true;
  }
  if (k === "part") {
    const part = el as PartInstance;
    const pt = elements[part.typeId];
    if (pt?.kind === "part_type" && NON_OCCLUDING_PART_CATEGORIES.has(pt.definition.category)) {
      return false;
    }
    return true;
  }
  return false;
}

registerRevisionCarry("electrical.photometrics-occlusion", (from, to, changedIds) => {
  const prev = INDEX_CACHE.get(from);
  if (!prev) return;
  for (const id of changedIds) {
    if (affectsElectricalOcclusion(from, from[id]) || affectsElectricalOcclusion(to, to[id])) {
      return;
    }
  }
  INDEX_CACHE.set(to, prev);
});

function missingObstacle(index: number): Error {
  return new RangeError(`Obstacle ${index + 1} on this level is missing its shape.`);
}

function cellCoord(mm: number): number {
  return Math.floor(mm / CELL_MM);
}

function cellKey(cx: number, cy: number): number {
  return (cx + 10_000) * 20_001 + (cy + 10_000);
}

function rayHitsOrientedPart(b: OrientedPartBox, ax: number, ay: number, az: number, rx: number, ry: number, rz: number): boolean {
  const dax = ax - b.originX;
  const day = ay - b.originY;
  const lax = dax * b.cosNeg - day * b.sinNeg;
  const lay = dax * b.sinNeg + day * b.cosNeg;
  const laz = az - b.originZ;
  const lrx = rx * b.cosNeg - ry * b.sinNeg;
  const lry = rx * b.sinNeg + ry * b.cosNeg;
  // Shrink top Z slightly (15 mm) so points sitting directly on top of a surface don't graze-hit neighboring primitives
  return rayIntersectsAabb(b.lMinX, b.lMaxX, b.lMinY, b.lMaxY, b.lMinZ, b.lMaxZ - 15, lax, lay, laz, lrx, lry, rz);
}

function rayHitsStairFlight(occ: StairFlightOccluder, ax: number, ay: number, az: number, rx: number, ry: number, rz: number): boolean {
  const fl = occ.flight;
  const slope = (fl.z1 - fl.z0) / Math.max(1, fl.runMm);
  const sA = (ax - fl.start.x) * fl.u.x + (ay - fl.start.y) * fl.u.y;
  const sR = rx * fl.u.x + ry * fl.u.y;
  const zPlaneA = fl.z0 + sA * slope - 50;
  const dzPlaneR = sR * slope;
  const denom = rz - dzPlaneR;
  if (Math.abs(denom) < 1e-6) return false;
  const t = (zPlaneA - az) / denom;
  if (t <= EPS || t >= 1 - EPS) return false;
  const hx = ax + t * rx;
  const hy = ay + t * ry;
  const sHit = (hx - fl.start.x) * fl.u.x + (hy - fl.start.y) * fl.u.y;
  if (sHit < 20 || sHit > fl.runMm - 20) return false;
  const wHit = (hx - fl.start.x) * fl.n.x + (hy - fl.start.y) * fl.n.y;
  return Math.abs(wHit) <= fl.widthMm * 0.5;
}

function buildOcclusionIndex(model: ModelState): OcclusionIndex {
  const arch: SpatialOcclusionIndex = spatialOcclusionOf(model);

  // Furniture, casework, kitchen counters & equipment oriented bounding boxes
  const { occluders: furniture } = extractPartPhotometrics(model);
  const furnGrid = new Map<number, { readonly idx: number; readonly box: OrientedPartBox }[]>();
  furniture.forEach((box, idx) => {
    const entry = { idx, box };
    for (let cx = cellCoord(box.wMinX); cx <= cellCoord(box.wMaxX); cx++) {
      for (let cy = cellCoord(box.wMinY); cy <= cellCoord(box.wMaxY); cy++) {
        const key = cellKey(cx, cy);
        const bucket = furnGrid.get(key);
        if (bucket) bucket.push(entry);
        else furnGrid.set(key, [entry]);
      }
    }
  });

  // Solid stair flights & mid-landings
  const stairs = extractStairs3D(model);
  const stairFlights: StairFlightOccluder[] = [];
  const stairLandings: StairLandingOccluder[] = [];
  for (const st of stairs) {
    for (const fl of st.flights) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const p of fl.outline) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      stairFlights.push({
        key: `${st.stairId}:f${fl.index}`,
        flight: fl,
        minX,
        maxX,
        minY,
        maxY,
        zMin: Math.min(fl.z0, fl.z1) - WAIST_MM,
        zMax: Math.max(fl.z0, fl.z1),
      });
    }
    for (const lnd of st.landings) {
      stairLandings.push({
        key: `${st.stairId}:l${lnd.index}`,
        landing: lnd,
      });
    }
  }

  const hasFurniture = furniture.length > 0;
  const hasStairs = stairFlights.length > 0 || stairLandings.length > 0;
  const furnStamp = new Uint32Array(furniture.length);
  let furnQueryStamp = 0;

  function evalFurnCell(
    cx: number,
    cy: number,
    stamp: number,
    ignorePartId: string | undefined,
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
    const fBucket = furnGrid.get(cellKey(cx, cy));
    if (!fBucket) return transmission;
    for (let i = 0; i < fBucket.length; i++) {
      const entry = fBucket[i];
      if (entry === undefined) throw missingObstacle(i);
      if (furnStamp[entry.idx] === stamp) continue;
      furnStamp[entry.idx] = stamp;
      const f = entry.box;
      if (ignorePartId && f.partId === ignorePartId) continue;
      if (f.wMaxX < minX || f.wMinX > maxX || f.wMaxY < minY || f.wMinY > maxY) continue;
      if (f.wMaxZ < zLo || f.wMinZ > zHi) continue;
      if (rayHitsOrientedPart(f, ax, ay, az, rx, ry, rz)) {
        if (f.transmittance <= 0.01) return 0;
        transmission *= f.transmittance;
        if (transmission <= 0.01) return 0;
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
    options?: RayQueryOptions,
  ): number {
    // 1. Kernel architectural occlusion (slabs, ceilings, roofs, walls with openings & glazing, columns)
    let transmission = arch.rayTransmittance(ax, ay, az, bx, by, bz, options);
    if (transmission <= 0.01) return 0;

    const checkStairs = hasStairs && (options?.includeStairs ?? true);
    const checkFurn = hasFurniture && (options?.includeFurniture ?? false);
    if (!checkStairs && !checkFurn) return transmission;

    const rx = bx - ax;
    const ry = by - ay;
    const rz = bz - az;
    const minX = ax < bx ? ax : bx;
    const maxX = ax > bx ? ax : bx;
    const minY = ay < by ? ay : by;
    const maxY = ay > by ? ay : by;
    const zLo = az < bz ? az : bz;
    const zHi = az > bz ? az : bz;

    // 2. Solid stair flights & mid-landings
    if (checkStairs) {
      for (let i = 0; i < stairLandings.length; i++) {
        const landing = stairLandings[i];
        if (landing === undefined) throw missingObstacle(i);
        const l = landing.landing;
        if (l.zTop <= zLo + 25 || l.zBot >= zHi - 25) continue;
        if (l.maxX < minX || l.minX > maxX || l.maxY < minY || l.minY > maxY) continue;
        if (Math.abs(rz) < 1) continue;
        const zMid = l.zTop - 60;
        const t = (zMid - az) / rz;
        if (t <= EPS || t >= 1 - EPS) continue;
        const hx = ax + t * rx;
        const hy = ay + t * ry;
        if (hx < l.minX || hx > l.maxX || hy < l.minY || hy > l.maxY) continue;
        if (pointInPolygon2D(hx, hy, l.outline)) return 0;
      }
      for (let i = 0; i < stairFlights.length; i++) {
        const fl = stairFlights[i];
        if (fl === undefined) throw missingObstacle(i);
        if (fl.maxX < minX || fl.minX > maxX || fl.maxY < minY || fl.minY > maxY) continue;
        if (fl.zMax < zLo + 25 || fl.zMin > zHi - 25) continue;
        if (rayHitsStairFlight(fl, ax, ay, az, rx, ry, rz)) return 0;
      }
    }

    // 3. Optional furniture / casework boxes
    if (checkFurn) {
      furnQueryStamp = (furnQueryStamp + 1) >>> 0;
      if (furnQueryStamp === 0) {
        furnStamp.fill(0);
        furnQueryStamp = 1;
      }
      const stamp = furnQueryStamp;
      const ignorePartId = options?.ignorePartId;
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
            transmission = evalFurnCell(cx, cy, stamp, ignorePartId, ax, ay, az, rx, ry, rz, minX, maxX, minY, maxY, zLo, zHi, transmission);
            if (transmission <= 0.01) return 0;
          }
        }
      } else {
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
          transmission = evalFurnCell(cx, cy, stamp, ignorePartId, ax, ay, az, rx, ry, rz, minX, maxX, minY, maxY, zLo, zHi, transmission);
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
    options?: RayQueryOptions,
  ): boolean {
    return rayTransmittance(ax, ay, az, bx, by, bz, options) <= 0.01;
  }

  function isPointInsideSolid(x: number, y: number, z: number, options?: RayQueryOptions): boolean {
    if (arch.isPointInsideColumn(x, y, z)) return true;
    if (hasFurniture && options?.includeFurniture) {
      const fBucket = furnGrid.get(cellKey(cellCoord(x), cellCoord(y)));
      if (fBucket) {
        for (const { box: f } of fBucket) {
          if (options.ignorePartId && f.partId === options.ignorePartId) continue;
          if (f.transmittance > 0.01) continue;
          if (x < f.wMinX || x > f.wMaxX || y < f.wMinY || y > f.wMaxY) continue;
          const dx = x - f.originX;
          const dy = y - f.originY;
          const lx = dx * f.cosNeg - dy * f.sinNeg;
          const ly = dx * f.sinNeg + dy * f.cosNeg;
          if (lx < f.lMinX || lx > f.lMaxX || ly < f.lMinY || ly > f.lMaxY) continue;
          const lz = z - f.originZ;
          const insideZ = lz >= f.lMinZ - 10 && lz <= f.lMaxZ - 15;
          const solidFloorCarcass = lz <= 100 && f.lMinZ <= 200 && f.lMaxZ >= 400;
          if (insideZ || solidFloorCarcass) return true;
        }
      }
    }
    if (hasStairs && options?.includeStairs !== false) {
      for (let i = 0; i < stairFlights.length; i++) {
        const fl = stairFlights[i];
        if (fl === undefined) throw missingObstacle(i);
        if (x < fl.minX || x > fl.maxX || y < fl.minY || y > fl.maxY) continue;
        const f = fl.flight;
        const s = (x - f.start.x) * f.u.x + (y - f.start.y) * f.u.y;
        if (s < -150 || s > f.runMm + 150) continue;
        const w = (x - f.start.x) * f.n.x + (y - f.start.y) * f.n.y;
        if (Math.abs(w) > f.widthMm * 0.5 + 100) continue;
        if (z <= Math.max(f.z0, f.z1) + 50 && z >= Math.min(f.z0, f.z1) - 1200) return true;
      }
      for (const { landing: l } of stairLandings) {
        if (x < l.minX - 100 || x > l.maxX + 100 || y < l.minY - 100 || y > l.maxY + 100) continue;
        if (!pointInPolygon2D(x, y, l.outline)) continue;
        if (z <= l.zTop + 50 && z >= l.zBot - 2000) return true;
      }
    }
    return false;
  }

  return {
    walls: arch.walls,
    columns: arch.columns,
    slabs: arch.slabs,
    furniture,
    stairFlights,
    stairLandings,
    rayTransmittance,
    isOccluded,
    isPointInsideSolid,
    isBoxOccludedFromPoint: arch.isBoxOccludedFromPoint,
  };
}

export function occlusionIndexOf(model: ModelState): OcclusionIndex {
  const cached = INDEX_CACHE.get(model.elements);
  if (cached) return cached;
  const built = buildOcclusionIndex(model);
  INDEX_CACHE.set(model.elements, built);
  return built;
}
