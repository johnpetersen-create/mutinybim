import { clipPolygonToConvex, inspectPlanRings, type Slab } from "@permitzip/bim-kernel";
import { convexHull2 } from "../shapes";
import { areaConvexPieces, type PlanPoint } from "./area-pieces";
import { aabbOfPoints, aabbOverlap, measurePair, penetration, prismConvex, type Aabb, type Convex, type PairMeasure } from "./convex";

/** Polygon area relative to its first point, so remote project coordinates do not swamp small intersections. */
function area(ring: readonly PlanPoint[]): number {
  const first = ring[0];
  if (!first) return 0;
  let twice = 0;
  for (let i = 1; i + 1 < ring.length; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    if (!a || !b) throw new Error("A slab outline has a missing corner.");
    twice += (a.x - first.x) * (b.y - first.y) - (b.x - first.x) * (a.y - first.y);
  }
  return Math.abs(twice) / 2;
}

const AREA_EPS_MM2 = 1e-6;
const swapped = ({ x, y }: PlanPoint): PlanPoint => ({ x: y, y: x });
const acrossCache = new WeakMap<readonly Convex[], readonly Convex[]>();

/**
 * Measure against the solid in plan around the colliding body. Each clipped
 * slab piece occupies a disjoint portion of that footprint. Their convex hull
 * represents real solid only if it preserves their total area.
 */
function localDepth(pieces: readonly Convex[], subject: Convex, span: Aabb): number | null {
  const box = aabbOfPoints(subject.points);
  const footprint = convexHull2(subject.points);
  if (area(footprint) <= AREA_EPS_MM2) return 0;

  const vertices: PlanPoint[] = [];
  let contacts = 0;
  let total = 0;
  for (const piece of pieces) {
    if (!aabbOverlap(box, aabbOfPoints(piece.points))) continue;
    const ring = piece.points.slice(0, piece.points.length / 2);
    const clip = clipPolygonToConvex(ring, footprint);
    const size = area(clip);
    if (size <= AREA_EPS_MM2) continue;
    total += size;
    contacts++;
    for (const point of clip) vertices.push(point);
  }
  if (contacts < 2) return 0;
  const hull = convexHull2(vertices);
  const hullArea = area(hull);
  if (Math.abs(hullArea - total) > Math.max(AREA_EPS_MM2, hullArea * 1e-12)) return null;
  return penetration(subject, prismConvex(hull, span.min.z, span.max.z));
}

/** Preserve slab overlap across internal cuts, using only convex regions of real slab material. */
export function measureSlabPair(subject: readonly Convex[], pieces: readonly Convex[], slab: Slab, span: Aabb, farMm: number, enoughMm = Infinity): PairMeasure {
  const base = measurePair(subject, pieces, farMm, "intersection", enoughMm);
  if (pieces.length < 2 || base.kind !== "overlap") return base;

  let depth = base.depthMm;
  for (const shape of subject) {
    const local = localDepth(pieces, shape, span);
    if (local !== null) {
      depth = Math.max(depth, local);
      continue;
    }

    // At a physical corner or hole the contact can be nonconvex. A second
    // set of cuts in the other direction can cover the first set's seams
    // without replacing the real boundary with a hull.
    let across = acrossCache.get(pieces);
    if (!across) {
      const rings = inspectPlanRings(slab);
      if (!rings) continue;
      across = areaConvexPieces(rings.outline.map(swapped), rings.holes.map((ring) => ring.map(swapped))).map((ring) => prismConvex(ring.map(swapped), span.min.z, span.max.z));
      acrossCache.set(pieces, across);
    }
    const alternate = measurePair([shape], across, 0);
    if (alternate.kind === "overlap") depth = Math.max(depth, alternate.depthMm);
  }
  return { ...base, depthMm: depth };
}

/** A flat slab's openings as solids through its thickness. */
export function slabOpeningPieces(slab: Slab, span: Aabb): readonly Convex[] {
  if (slab.placement?.kind !== "area" || !slab.placement.holes?.length) return [];
  return (inspectPlanRings(slab)?.holes ?? []).flatMap((hole) => areaConvexPieces(hole).map((ring) => prismConvex(ring, span.min.z, span.max.z)));
}

// Cache by the indexed solid pieces, whose lifetime already tracks edits to the
// host, its hosted cuts and its level. Only a body near a cut host needs this test.
const openingSolids = new WeakMap<readonly Convex[], readonly Convex[]>();

/**
 * Whether a body stands in an opening of the slab or roof whose solid is `pieces`. It tells clipping the rim of a
 * cut from passing through uncut material. `openings` builds the host's openings, once per version of its solid.
 */
export function standsInOpening(subject: readonly Convex[], pieces: readonly Convex[], openings: () => readonly Convex[]): boolean {
  let voids = openingSolids.get(pieces);
  if (!voids) openingSolids.set(pieces, (voids = openings()));
  return voids.length > 0 && subject.some((shape) => {
    const box = aabbOfPoints(shape.points);
    return voids.some((voidPiece) => aabbOverlap(box, aabbOfPoints(voidPiece.points)) && penetration(shape, voidPiece) > 0);
  });
}
