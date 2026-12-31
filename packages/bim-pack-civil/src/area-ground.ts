// SPDX-License-Identifier: Apache-2.0
import { areaConvexPieces, clipPolygonToConvex, readableSlab, signedPolygonArea, slabTop, tiltedZ, viewFloorMm, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import type { PackReadDef } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { GRADING_SURFACE_KIND, decodeGradingRecord, gradingSurfaceQuery } from "./surfaces";
import { makePlanTri, splitValuedByTri, type ValuedPt } from "./tin-clip";

/**
 * How a flat area (ground cover, paving, mulch) sits on a terrain surface: how much of it has ground under it, that
 * ground's area in plan and on the slope, and how far the area's two faces are above or below it. The area is cut by
 * the surface's own triangles, so nothing is sampled. Where no triangle lies under it the ground is missing: that part
 * is measured and located, never filled in. Changes nothing, and the area stays flat (#256).
 */

const LENGTH_EPS_MM = 1e-7;
/** Nothing at all, mm². */
const EMPTY_MM2 = 1e-6;
/** A leftover this small is rounding where two triangles meet, not missing ground, mm². */
const SLIVER_MM2 = 1;
/** About this many triangles to a tile, so a large survey costs its triangles and not their square. */
const FACES_PER_TILE = 24;
/** Missing pieces listed with their outline. The area counts every one. */
export const MISSING_PIECES_LISTED = 200;

export interface AreaGroundOptions { readonly areaId: string; readonly surfaceId: string }

/** Heights above the ground, over the part that has ground. Below zero is under it. */
export interface AreaFaceHeights { readonly lowestMm: number; readonly highestMm: number }

export interface AreaGroundReview {
  readonly areaId: string;
  readonly surfaceId: string;
  /** `no_ground`: the surface has no triangle anywhere under the area. */
  readonly status: "covered" | "partly_covered" | "no_ground";
  /** The area in plan, less its openings, mm². */
  readonly planMm2: number;
  /** The ground found under it. `slopeMm2` is that ground's own area, measured on the slope. */
  readonly ground: { readonly planMm2: number; readonly slopeMm2: number };
  /** The part with no ground under it. `pieces` holds the first `MISSING_PIECES_LISTED` as they were cut, which may share edges. */
  readonly missing: { readonly planMm2: number; readonly pieceCount: number; readonly pieces: readonly (readonly Vec2[])[] };
  /** The area's top and underside against the ground. Null with no ground. */
  readonly top: AreaFaceHeights | null;
  readonly underside: AreaFaceHeights | null;
}

const areaOf = (poly: readonly Vec2[]): number => Math.abs(signedPolygonArea(poly));

const boxOf = (poly: readonly Vec2[]) => {
  const xs = poly.map((p) => p.x), ys = poly.map((p) => p.y);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
};
type Box = ReturnType<typeof boxOf>;
const apart = (a: Box, b: Box): boolean => a.maxX <= b.minX || a.minX >= b.maxX || a.maxY <= b.minY || a.minY >= b.maxY;

/** A convex piece cut into square tiles that hold about `FACES_PER_TILE` triangles each. */
function tiles(piece: readonly Vec2[], faceCount: number): readonly (readonly Vec2[])[] {
  const n = Math.max(1, Math.ceil(Math.sqrt(faceCount / FACES_PER_TILE)));
  if (n === 1) return [piece];
  const b = boxOf(piece), dx = (b.maxX - b.minX) / n, dy = (b.maxY - b.minY) / n;
  const out: Vec2[][] = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const x0 = b.minX + i * dx, x1 = i === n - 1 ? b.maxX : x0 + dx, y0 = b.minY + j * dy, y1 = j === n - 1 ? b.maxY : y0 + dy;
      const cut = clipPolygonToConvex(piece, [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]);
      if (cut.length >= 3) out.push(cut);
    }
  }
  return out;
}

const round = (v: number, places: number): number => Math.round(v * 10 ** places) / 10 ** places;

export function reviewAreaGround(model: ModelState, { areaId, surfaceId }: AreaGroundOptions): AreaGroundReview | { readonly refused: string } {
  const stored = model.elements[areaId];
  if (stored?.kind !== "slab") return { refused: `"${areaId}" isn't a floor or a site surface in this model. Give the id civil.groundcover returned, or a slab's.` };
  const slab = readableSlab(stored, "support");
  if (!slab) return { refused: `"${areaId}" has an outline that can't be read. Fix the outline first.` };
  const surface = model.elements[surfaceId];
  if (!surface || String(surface.kind) !== GRADING_SURFACE_KIND) return { refused: `"${surfaceId}" isn't a grading surface in this model.` };
  const decoded = decodeGradingRecord(surface);
  if (!decoded.ok) return { refused: decoded.reason };
  const terrain = gradingSurfaceQuery(surface);
  if (!terrain) return { refused: `"${surfaceId}" has no triangles.` };
  const holes = slab.placement?.kind === "area" ? (slab.placement.holes ?? []) : [];
  const pieces = areaConvexPieces(slab.outline, holes);
  if (pieces.length === 0) return { refused: `"${areaId}" encloses no area.` };
  // The top is one plane, so its height over a triangle is furthest from the ground at a corner of their overlap.
  // Resolve its plane once, including the slab level. A missing named level is not project zero.
  const levelId = slab.placement?.kind === "area" ? slab.placement.levelId : undefined;
  const level = levelId ? model.elements[levelId] : undefined;
  const elevation = levelId ? (level?.kind === "level" ? level.elevationMm : null) : viewFloorMm(model, slab.partition?.level);
  if (elevation === null || !Number.isFinite(elevation)) return { refused: `"${areaId}" has no readable level elevation. Restore the level before comparing heights.` };
  const plane = slabTop(slab);
  const topAt = (p: Vec2): number => tiltedZ(elevation + plane.topMm, plane.tilt, p);

  let planMm2 = 0, groundPlan = 0, groundSlope = 0, missingMm2 = 0, pieceCount = 0, lowest = Infinity, highest = -Infinity;
  const missing: Vec2[][] = [];
  for (const piece of pieces) {
    planMm2 += areaOf(piece);
    for (const tile of tiles(piece, terrain.facesIn(boxOf(piece)).length)) {
      let open: ValuedPt[][] = [tile.map((p) => ({ x: p.x, y: p.y, h: topAt(p) }))];
      for (const face of terrain.facesIn(boxOf(tile))) {
        const tri = makePlanTri({ x: face.ax, y: face.ay }, { x: face.bx, y: face.by }, { x: face.cx, y: face.cy });
        const ground = (p: Vec2): number => face.az + (p.x - face.ax) * face.riseX + (p.y - face.ay) * face.riseY;
        const left: ValuedPt[][] = [];
        for (const part of open) {
          const box = boxOf(part);
          if (apart(box, tri)) { left.push(part); continue; }
          const { inside, outside } = splitValuedByTri(part, tri, 0, LENGTH_EPS_MM);
          const plan = areaOf(inside);
          if (plan <= EMPTY_MM2) { left.push(part); continue; }
          groundPlan += plan;
          groundSlope += plan * Math.sqrt(1 + face.riseX ** 2 + face.riseY ** 2);
          for (const p of inside) {
            const above = p.h - ground(p);
            lowest = Math.min(lowest, above);
            highest = Math.max(highest, above);
          }
          left.push(...outside.filter((o) => areaOf(o) > EMPTY_MM2));
        }
        open = left;
      }
      for (const part of open) {
        const plan = areaOf(part);
        if (plan <= SLIVER_MM2) continue;
        missingMm2 += plan;
        pieceCount++;
        if (missing.length < MISSING_PIECES_LISTED) missing.push(part.map((p) => ({ x: round(p.x, 1), y: round(p.y, 1) })));
      }
    }
  }
  const found = groundPlan > 0;
  const heights = (dropMm: number): AreaFaceHeights | null => (found ? { lowestMm: round(lowest - dropMm, 1), highestMm: round(highest - dropMm, 1) } : null);
  return {
    areaId, surfaceId,
    status: !found ? "no_ground" : pieceCount === 0 ? "covered" : "partly_covered",
    planMm2: Math.round(planMm2),
    ground: { planMm2: Math.round(groundPlan), slopeMm2: Math.round(groundSlope) },
    missing: { planMm2: Math.round(missingMm2), pieceCount, pieces: missing },
    top: heights(0),
    // The thickness is plumb, on a sloped slab too.
    underside: heights(slab.thickness),
  };
}

const inputSchema = z.strictObject({ areaId: z.string().min(1), surfaceId: z.string().min(1) });

export const CIVIL_AREA_GROUND_READ: PackReadDef = {
  id: "civil.area_ground",
  label: "How a flat area such as ground cover sits on a terrain surface: ground under it, area on the slope, and height above or below",
  run(model, input, scope) {
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) return { refused: "Give areaId, the flat area, and surfaceId, the grading surface." };
    // A slab whose level wasn't read would sit at zero.
    const lacking = scope?.complete ? [] : ["slab", GRADING_SURFACE_KIND, "level"].filter((kind) => !scope?.holdsAll(kind));
    if (lacking.length > 0) return { refused: `To compare an area with the ground, include ${lacking.join(", ")} in the script's reads.` };
    return reviewAreaGround(model, parsed.data);
  },
};
