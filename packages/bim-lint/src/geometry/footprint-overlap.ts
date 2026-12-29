import { areaConvexPieces, convexIntersectionArea, partToWorld, placedGeometry, signedPolygonArea, type PartInstance, type PartTypeElement, type PlanPoint } from "@permitzip/bim-kernel";

/**
 * How much two plan footprints share, for the duplicate-footprint check.
 *
 * A footprint is an outline with holes. Both are cut into convex pieces
 * (`areaConvexPieces`), each pair of pieces is clipped one against the
 * other, and the shared area is the sum. Cost: pieces of one times pieces of
 * the other, a handful for the rectangles and L shapes this sees.
 */

export interface Footprint {
  readonly outline: readonly PlanPoint[];
  readonly holes?: ReadonlyArray<readonly PlanPoint[]>;
}

/** A single upright extrusion has an exact plan. Its selection box fills any notch where another part can stand. */
export function extrusionFootprint(type: PartTypeElement, part: PartInstance): Footprint | undefined {
  const { geometry, model } = type.definition;
  if (model || geometry.length !== 1) return;
  const kind = geometry[0]?.kind;
  if (kind !== "extrusion" && kind !== "oriented_extrusion") return;
  const placed = placedGeometry(type, part);
  if (placed.length !== 1 || placed[0]?.kind !== "extrusion") return;
  return { outline: placed[0].profile.map(p => partToWorld(part, p)) };
}

/** Plan area of a footprint, mm². */
export function footprintArea(f: Footprint): number {
  return areaConvexPieces(f.outline, f.holes ?? []).reduce((sum, piece) => sum + Math.abs(signedPolygonArea(piece)), 0);
}

/** Plan area two footprints share, mm². */
export function sharedFootprintArea(a: Footprint, b: Footprint): number {
  const pa = areaConvexPieces(a.outline, a.holes ?? []);
  const pb = areaConvexPieces(b.outline, b.holes ?? []);
  let shared = 0;
  for (const x of pa) for (const y of pb) shared += convexIntersectionArea(x, y);
  return shared;
}
