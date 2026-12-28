// SPDX-License-Identifier: Apache-2.0
import { pointInOutline } from "../geometry";
import { localBounds, partFootprint } from "../parts";
import { placedGeometry } from "../part-placed";
import { areaConvexPieces, convexIntersection, isConvexRing, signedPolygonArea } from "../placement/area-pieces";
import { polygonAreaAndCentroid } from "../placement/geometric-math";
import { inspectPlanRings } from "../placement/plan-rings";
import { levelElevationOf } from "../routing/levels-across";
import type { RunFitting, RunPoint, RunSegment } from "../routing/types";
import { MAX_CURB_MM, partBaseMm } from "../spatial";
import { elementsOfKind, recordsOfKinds } from "../store";
import type { BimElement, ElementId, ModelState, PartInstance, Vec2 } from "../types";
import { isRoofSlab, surfaceFaceKinds, surfaceFaceRow } from "./faces";
import { structureAboveAt } from "./surfaces-at";

type Ring = readonly Vec2[];

/** A part standing this close above what is under it stands on it, mm (as `surfacesAt` reads a seated part). */
const STAND_TOLERANCE_MM = 50;
/** A body reaches into the roof when more than this of it is above the roof's underside, mm. */
const REACH_MM = 1;
/** A part whose insertion point is farther than this from an opening is not looked at, mm. */
const NEAR_MM = 15_000;
/** A part is in an opening when at least this share of its own plan box, or of the opening, is shared. */
const HALF = 0.5;

/** What is in or over an opening in a roof. */
export interface RoofHoleFill {
  readonly elementId: ElementId;
  /** A run or its fitting passes through; a part passes through or stands over it. */
  readonly kind: "part" | "run";
  /** The parts of the opening under the part's plan box, as convex pieces. The whole opening for a run. */
  readonly pieces: readonly Ring[];
  readonly areaMm2: number;
}

/** One opening drawn in a roof or a roof slab. */
export interface RoofHole {
  readonly hostId: ElementId;
  readonly ring: Ring;
  /** The opening as convex pieces. */
  readonly pieces: readonly Ring[];
  readonly areaMm2: number;
  /** A point in the opening. */
  readonly middle: Vec2;
  /** The host's lowest underside and highest top round the opening, mm above project zero. */
  readonly undersideMm: number;
  readonly topMm: number;
}

const areaOf = (pieces: readonly Ring[]): number => pieces.reduce((sum, p) => sum + Math.abs(signedPolygonArea(p)), 0);

/** A ring as convex pieces: itself when it is one, so a round opening is not cut into bands. */
export function convexPiecesOf(ring: Ring): readonly Ring[] {
  return isConvexRing(ring) ? [ring] : areaConvexPieces(ring);
}

/** The pieces two sets of convex pieces share. */
export function sharedPieces(a: readonly Ring[], b: readonly Ring[]): Ring[] {
  return a.flatMap((p) => b.map((q) => convexIntersection(p, q))).filter((p) => p.length >= 3 && Math.abs(signedPolygonArea(p)) > 1);
}

function holesOf(model: Pick<ModelState, "elements">): RoofHole[] {
  const kinds = surfaceFaceKinds().filter((k) => k === "slab" || surfaceFaceRow(k)?.role === "roof");
  const out: RoofHole[] = [];
  for (const el of recordsOfKinds(model.elements, kinds)) {
    const rings = inspectPlanRings(el);
    const row = surfaceFaceRow(el.kind);
    if (!row || !rings || rings.holes.length === 0 || (el.kind === "slab" && !isRoofSlab(model.elements, el))) continue;
    rings.holes.forEach((ring) => {
      const pieces = convexPiecesOf(ring);
      const largest = [...pieces].sort((a, b) => Math.abs(signedPolygonArea(b)) - Math.abs(signedPolygonArea(a)))[0];
      const middle = largest && polygonAreaAndCentroid(largest).centroid;
      if (!middle) return;
      const faces = [...ring, middle].flatMap((p) => row.faceAt(el, model.elements, p) ?? []);
      if (faces.length === 0) return;
      out.push({
        hostId: el.id, ring, pieces, areaMm2: areaOf(pieces), middle,
        undersideMm: Math.min(...faces.map((f) => f.underside)), topMm: Math.max(...faces.map((f) => f.top)),
      });
    });
  }
  return out;
}

/** Whether a centreline is in the opening where it crosses from the host's underside to its top. */
function passesThrough(a: RunPoint, b: RunPoint, levelMm: number, hole: RoofHole): boolean {
  const za = a.z + levelMm, zb = b.z + levelMm;
  const lo = Math.max(Math.min(za, zb), hole.undersideMm), hi = Math.min(Math.max(za, zb), hole.topMm);
  if (hi - lo <= REACH_MM) return false;
  const t = ((lo + hi) / 2 - za) / (zb - za);
  return pointInOutline({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, hole.ring);
}

interface PartBody {
  readonly part: PartInstance;
  readonly bottomMm: number;
  readonly topMm: number;
  readonly pieces: readonly Ring[];
  readonly areaMm2: number;
}

/**
 * The openings in a model's roofs and roof slabs, and what is in each. Make
 * one per read of the model. A model with no such opening costs one pass over
 * its roofs and slabs, and an opening is looked into only when asked about.
 *
 * What fills an opening is read from plan boxes and heights, not from a clash
 * check:
 * - A run or fitting whose centreline passes through the opening between the
 *   host's underside and its top.
 * - A part that passes through the host, or stands on it or on another part
 *   found so, when half of the part's plan box is over the opening or half of
 *   the opening is under the part. So a narrow part in a wide opening counts
 *   whatever its size, a frame round the opening counts, and a neighbour whose
 *   corner reaches over the edge does not.
 */
export class RoofHoles {
  private holes: readonly RoofHole[] | null = null;
  private readonly fills = new Map<RoofHole, readonly RoofHoleFill[]>();

  constructor(private readonly model: ModelState) {}

  /** The openings straight over a plan outline, seen from `fromMm`: not one above another floor or another roof's opening. */
  over(outline: Ring, fromMm: number): readonly RoofHole[] {
    this.holes ??= holesOf(this.model);
    if (this.holes.length === 0) return [];
    const room = convexPiecesOf(outline);
    const above = this.holes.filter((h) => h.undersideMm > fromMm + STAND_TOLERANCE_MM && sharedPieces(h.pieces, room).length > 0)
      .sort((a, b) => a.undersideMm - b.undersideMm);
    const seen: RoofHole[] = [];
    for (const h of above) {
      if (seen.some((lower) => pointInOutline(h.middle, lower.ring))) continue;
      const between = structureAboveAt(this.model, h.middle, fromMm, (el) => el.id !== h.hostId);
      if (between === null || between.elevationMm >= h.undersideMm) seen.push(h);
    }
    return seen;
  }

  /** What is in or over an opening, the one that takes most of it first. Empty when nothing is. */
  fillsOf(hole: RoofHole): readonly RoofHoleFill[] {
    let found = this.fills.get(hole);
    if (!found) {
      found = [...this.parts(hole), ...this.runs(hole)].sort((a, b) => b.areaMm2 - a.areaMm2 || (a.elementId < b.elementId ? -1 : 1));
      this.fills.set(hole, found);
    }
    return found;
  }

  private runs(hole: RoofHole): RoofHoleFill[] {
    const { elements } = this.model;
    const through = (run: RunSegment | RunFitting): boolean => {
      const level = levelElevationOf(elements, run.levelId);
      return run.kind === "run_segment"
        ? passesThrough(run.start, run.end, level, hole)
        : run.ports.some((port) => passesThrough(port.position, run.position, level, hole));
    };
    return [...elementsOfKind(elements, "run_segment"), ...elementsOfKind(elements, "run_fitting")].filter(through)
      .map((run) => ({ elementId: run.id, kind: "run" as const, pieces: hole.pieces, areaMm2: hole.areaMm2 }));
  }

  private parts(hole: RoofHole): RoofHoleFill[] {
    const near = elementsOfKind(this.model.elements, "part")
      .filter((p) => p.planned === undefined && Math.hypot(p.position.x - hole.middle.x, p.position.y - hole.middle.y) <= NEAR_MM)
      .flatMap((p) => this.body(p, hole) ?? [])
      .sort((a, b) => a.bottomMm - b.bottomMm);
    // A part on another one over the opening (a unit on its curb) stands on that one's top.
    let standsOnMm = hole.topMm;
    const out: RoofHoleFill[] = [];
    for (const b of near) {
      const curbMm = Math.min(Math.max(b.part.curbMm ?? 0, 0), MAX_CURB_MM);
      if (b.bottomMm > standsOnMm + curbMm + STAND_TOLERANCE_MM) continue;
      standsOnMm = Math.max(standsOnMm, b.topMm);
      out.push({ elementId: b.part.id, kind: "part", pieces: b.pieces, areaMm2: b.areaMm2 });
    }
    return out;
  }

  /** A part's heights and the opening under its plan box; null when it is under the roof or beside the opening. */
  private body(part: PartInstance, hole: RoofHole): PartBody | null {
    const type: BimElement | undefined = this.model.elements[part.typeId];
    if (type?.kind !== "part_type") return null;
    const bounds = localBounds(placedGeometry(type, part));
    const base = partBaseMm(this.model, part);
    const topMm = base + bounds.max[2];
    if (topMm <= hole.undersideMm + REACH_MM) return null;
    const box = partFootprint(type, part);
    const own = Math.abs(signedPolygonArea(box));
    const pieces = sharedPieces(hole.pieces, [box]);
    const areaMm2 = areaOf(pieces);
    if (own <= 0 || areaMm2 < HALF * Math.min(own, hole.areaMm2)) return null;
    return { part, bottomMm: base + bounds.min[2], topMm, pieces, areaMm2 };
  }
}
