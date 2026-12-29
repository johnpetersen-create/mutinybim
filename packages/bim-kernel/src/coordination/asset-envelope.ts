// SPDX-License-Identifier: Apache-2.0
import { pointInPolygon } from "../drawing/polygon-clip";
import { areaRingsProblem, simpleRingSignedAreaMm2 } from "../placement/area-holes";
import { convexIntersectionArea, isConvexRing } from "../placement/area-pieces";
import type { Vec2 } from "../types";

type Axis = "x" | "y";
type Reference = { readonly state: "specified"; readonly basis: string } | { readonly state: "provisional"; readonly why: string };
/** A shed cover rises `rise` per unit run toward the positive or negative end of `axis`. */
export type AssetEnvelopeGrade = { readonly axis: Axis; readonly toward: "positive" | "negative"; readonly rise: number };
type Corner = { readonly x: string; readonly y: string };
type Common = { readonly id: string; readonly label: string; readonly outline: readonly Corner[]; readonly reference: Reference };
/** One declared roof plane of a multi-plane cover: a convex outline, flat or graded from its own low edge. */
export type AssetEnvelopePlaneInput = { readonly id: string; readonly outline: readonly Corner[]; readonly grade?: AssetEnvelopeGrade };
export type AssetEnvelopeInput = Common & (
  | { readonly surface: "floor"; readonly top: number; readonly thickness: number }
  | { readonly surface: "flat_cover"; readonly underside: number; readonly thickness: number }
  | { readonly surface: "shed_cover"; readonly underside: number; readonly thickness: number; readonly grade: AssetEnvelopeGrade }
  | { readonly surface: "multi_plane_cover"; readonly underside: number; readonly thickness: number; readonly planes: readonly AssetEnvelopePlaneInput[] }
);

type PlacedGrade = AssetEnvelopeGrade & { readonly lowMm: number };
/** One plane of a multi-plane cover, with its underside at `undersideMm` along its own low edge. */
export type AssetEnvelopePlane = { readonly id: string; readonly outlineMm: readonly Vec2[]; readonly grade: PlacedGrade | null };

/**
 * What would be placed: a slab with its top, a roof with its underside along its low edge, or
 * several roof planes that each start at the same underside along their own low edge. Heights are from model zero.
 */
export type AssetEnvelopeBody =
  | { readonly kind: "floor"; readonly topMm: number; readonly thicknessMm: number }
  | { readonly kind: "cover"; readonly undersideMm: number; readonly thicknessMm: number; readonly grade: PlacedGrade | null }
  | { readonly kind: "planes"; readonly undersideMm: number; readonly thicknessMm: number; readonly planes: readonly AssetEnvelopePlane[] };

/** Why an envelope stays reference only: provisional, a concave single-plane cover, a notched plane, or planes that meet at a step. */
export type AssetEnvelopeReferenceReason = "provisional" | "concave_cover" | "concave_plane" | "plane_step";

export interface GeneratedAssetEnvelope {
  readonly id: string;
  readonly label: string;
  readonly surface: AssetEnvelopeInput["surface"];
  readonly outlineMm: readonly Vec2[];
  readonly planAreaMm2: number;
  readonly reference: Reference;
  /** Null when the envelope stays reference only; `referenceOnly` then says why. */
  readonly body: AssetEnvelopeBody | null;
  readonly referenceOnly: { readonly reason: AssetEnvelopeReferenceReason; readonly detail: string; readonly dimensions: AssetEnvelopeBody } | null;
}

const EPS = 1e-7;
/** Two planes meeting more than this apart in height leave a step, not a ridge, hip or valley. */
const STEP_MM = 0.5;
const rounded = (n: number) => Number(n.toFixed(7));
const lowOf = (grade: AssetEnvelopeGrade, ring: readonly Vec2[]): PlacedGrade => {
  const along = ring.map((p) => p[grade.axis]);
  return { ...grade, lowMm: grade.toward === "positive" ? Math.min(...along) : Math.max(...along) };
};
const riseAt = (grade: PlacedGrade | null, p: Vec2) => grade ? Math.abs(p[grade.axis] - grade.lowMm) * grade.rise : 0;

/** The first plane whose outline holds the point (edges included). Planes meet without a step, so any of them gives the height there. */
const planeAt = (planes: readonly AssetEnvelopePlane[], p: Vec2) => planes.find((plane) => pointInPolygon(p, plane.outlineMm, 1e-3));

function corners(owner: string, outline: readonly Corner[], station: (axis: Axis, id: string) => number) {
  const seen = new Set<string>();
  for (const corner of outline) {
    const key = `${corner.x}/${corner.y}`;
    if (seen.has(key)) throw new Error(`${owner} repeats the grid corner ${corner.x}, ${corner.y}. List each corner once, without closing the outline.`);
    seen.add(key);
  }
  const ring = outline.map((corner) => ({ x: station("x", corner.x), y: station("y", corner.y) }));
  const problem = areaRingsProblem(ring);
  const signedAreaMm2 = simpleRingSignedAreaMm2(ring);
  if (problem || signedAreaMm2 === null) throw new Error(`${owner}: ${problem ?? "the outline is not one simple area"}.`);
  return { ring, areaMm2: Math.abs(signedAreaMm2) };
}

/**
 * Declared planes must tile the cover's outline exactly: each one inside it, none overlapping, no gap left.
 * The kit never fills a gap or trims an overlap. A notched plane, or two planes that meet at different
 * heights, keeps the whole cover as reference only.
 */
function planeBody(envelopeId: string, footprint: { ring: readonly Vec2[]; areaMm2: number }, planes: readonly AssetEnvelopePlaneInput[],
  station: (axis: Axis, id: string) => number, undersideMm: number) {
  const seen = new Set<string>();
  const rows = planes.map((plane) => {
    if (seen.has(plane.id)) throw new Error(`Envelope ${envelopeId} repeats plane ${plane.id}.`);
    seen.add(plane.id);
    const { ring, areaMm2 } = corners(`Envelope ${envelopeId} plane ${plane.id}`, plane.outline, station);
    return { id: plane.id, corners: plane.outline, outlineMm: ring, areaMm2, grade: plane.grade ? lowOf(plane.grade, ring) : null };
  });
  const tolMm2 = Math.max(1, footprint.areaMm2 * 1e-9);
  for (const [i, row] of rows.entries()) {
    if (!isConvexRing(row.outlineMm)) {
      return { reason: "concave_plane" as const, detail: `Plane ${row.id} is notched. Split it into convex planes.`, rows };
    }
    if (Math.abs(convexIntersectionArea(footprint.ring, row.outlineMm) - row.areaMm2) > tolMm2) {
      throw new Error(`Envelope ${envelopeId} plane ${row.id} reaches outside the cover outline.`);
    }
    for (const other of rows.slice(0, i)) {
      if (isConvexRing(other.outlineMm) && convexIntersectionArea(other.outlineMm, row.outlineMm) > tolMm2) {
        throw new Error(`Envelope ${envelopeId} planes ${other.id} and ${row.id} overlap. Each part of the outline belongs to one plane.`);
      }
    }
  }
  const covered = rows.reduce((sum, row) => sum + row.areaMm2, 0);
  if (Math.abs(covered - footprint.areaMm2) > tolMm2) {
    throw new Error(`Envelope ${envelopeId} planes cover ${rounded(covered / 1e6)} m² of its ${rounded(footprint.areaMm2 / 1e6)} m² outline. Declare a plane for every part of it.`);
  }
  // Planes are straight, so planes that agree at every shared corner agree along every shared edge.
  for (const row of rows) {
    for (const [k, p] of row.outlineMm.entries()) {
      for (const other of rows) {
        if (other === row || !pointInPolygon(p, other.outlineMm, 1e-3)) continue;
        const a = undersideMm + riseAt(row.grade, p), b = undersideMm + riseAt(other.grade, p);
        if (Math.abs(a - b) > STEP_MM) {
          return { reason: "plane_step" as const, rows,
            detail: `Planes ${row.id} and ${other.id} meet at different heights at grid corner ${row.corners[k]?.x}, ${row.corners[k]?.y}. Change a grade so they meet at a ridge, hip or valley.` };
        }
      }
    }
  }
  return { reason: null, detail: "", rows };
}

/**
 * One floor or cover outline from grid-station corners. A floor keeps a concave outline as drawn.
 * A cover must be convex: a notched cover stays reference only, never filled by a hull.
 */
export function generateAssetEnvelope(assetKey: string, input: AssetEnvelopeInput, station: (axis: Axis, id: string) => number,
  toMm: (value: number) => number): GeneratedAssetEnvelope {
  const footprint = corners(`Envelope ${input.id}`, input.outline, station);
  const outlineMm = footprint.ring;
  const common = { id: `${assetKey}-envelope-${input.id}`, label: input.label, surface: input.surface, outlineMm,
    planAreaMm2: rounded(footprint.areaMm2), reference: input.reference };
  const thicknessMm = toMm(input.thickness);
  if (!(thicknessMm > 0)) throw new Error(`Envelope ${input.id} has a thickness too small to represent.`);
  // Even when placement is provisional or unsupported, a changed declaration
  // must count as a revision to this envelope (including when it is locked).
  const planes = input.surface === "multi_plane_cover"
    ? planeBody(input.id, footprint, input.planes, station, toMm(input.underside)) : null;
  const dimensions: AssetEnvelopeBody = input.surface === "floor"
    ? { kind: "floor", topMm: toMm(input.top), thicknessMm }
    : planes ? { kind: "planes", undersideMm: toMm(input.underside), thicknessMm,
      planes: planes.rows.map(({ id, outlineMm: ring, grade }) => ({ id, outlineMm: ring, grade })) }
    : { kind: "cover", undersideMm: toMm(input.underside), thicknessMm,
      grade: input.surface === "shed_cover" ? lowOf(input.grade, outlineMm) : null };
  if (input.reference.state === "provisional") {
    return { ...common, body: null, referenceOnly: { reason: "provisional", detail: input.reference.why, dimensions } };
  }
  if (dimensions.kind === "cover" && !isConvexRing(outlineMm)) {
    return { ...common, body: null, referenceOnly: { reason: "concave_cover", dimensions,
      detail: "One roof plane would cover the notch. Declare the cover as convex pieces instead." } };
  }
  if (planes?.reason) return { ...common, body: null, referenceOnly: { reason: planes.reason, detail: planes.detail, dimensions } };
  return { ...common, referenceOnly: null, body: dimensions };
}

/** The same placed plane for its native body, section cuts and extrema. */
export function planeCover(body: Extract<AssetEnvelopeBody, { kind: "planes" }>, plane: AssetEnvelopePlane) {
  return { kind: "cover" as const, undersideMm: body.undersideMm, thicknessMm: body.thicknessMm, grade: plane.grade };
}

/** The underside and top of an envelope body above one plan point, from model zero. */
export function assetEnvelopeHeight(body: AssetEnvelopeBody, p: Vec2): { readonly bottomMm: number; readonly topMm: number } {
  if (body.kind === "floor") return { bottomMm: rounded(body.topMm - body.thicknessMm), topMm: body.topMm };
  const riseMm = riseAt(body.kind === "cover" ? body.grade : planeAt(body.planes, p)?.grade ?? null, p);
  return { bottomMm: rounded(body.undersideMm + riseMm), topMm: rounded(body.undersideMm + riseMm + body.thicknessMm) };
}

/** The stretches of a grid-station cut inside one ring, as [from, to] distances along the cut. */
function ringRuns(ring: readonly Vec2[], axis: Axis, stationMm: number): [number, number][] {
  const along = axis === "x" ? "y" : "x";
  const point = (at: number): Vec2 => axis === "x" ? { x: stationMm, y: at } : { x: at, y: stationMm };
  const stops: number[] = [];
  for (const [i, a] of ring.entries()) {
    const b = ring[(i + 1) % ring.length];
    if (!b) continue;
    if (a[axis] === stationMm) stops.push(a[along]);
    if ((a[axis] < stationMm && stationMm < b[axis]) || (b[axis] < stationMm && stationMm < a[axis])) {
      stops.push(a[along] + (b[along] - a[along]) * (stationMm - a[axis]) / (b[axis] - a[axis]));
    }
  }
  const sorted = [...new Set(stops.map(rounded))].sort((a, b) => a - b);
  const runs: [number, number][] = [];
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1], b = sorted[i];
    if (a === undefined || b === undefined || b - a <= EPS || !pointInPolygon(point(a + (b - a) / 2), ring, EPS)) continue;
    const previous = runs.at(-1);
    if (previous && previous[1] === a) previous[1] = b;
    else runs.push([a, b]);
  }
  return runs;
}

/**
 * Where a grid-station cut crosses one envelope: one run per stretch inside the outline, with its heights at each end.
 * A placeable multi-plane cover gives one run per plane instead, named by `planeId`, so a ridge or hip is a run end.
 */
type CutEnd = { readonly alongMm: number; readonly height: { readonly bottomMm: number; readonly topMm: number } | null };
export type AssetEnvelopeCut = {
  readonly envelopeId: string; readonly planeId?: string; readonly referenceOnly: AssetEnvelopeReferenceReason | null;
  readonly from: CutEnd; readonly to: CutEnd;
};
export function assetEnvelopeSection(envelope: GeneratedAssetEnvelope, axis: Axis, stationMm: number): AssetEnvelopeCut[] {
  const point = (at: number): Vec2 => axis === "x" ? { x: stationMm, y: at } : { x: at, y: stationMm };
  const { body } = envelope;
  const end = (at: number) => ({ alongMm: at, height: body ? assetEnvelopeHeight(body, point(at)) : null });
  const base = { envelopeId: envelope.id, referenceOnly: envelope.referenceOnly?.reason ?? null };
  if (body?.kind === "planes") {
    return body.planes.flatMap((plane) => ringRuns(plane.outlineMm, axis, stationMm).map(([a, b]) => {
      const height = (at: number) => ({ alongMm: at, height: assetEnvelopeHeight(planeCover(body, plane), point(at)) });
      return { ...base, planeId: plane.id, from: height(a), to: height(b) };
    })).sort((r, q) => r.from.alongMm - q.from.alongMm);
  }
  return ringRuns(envelope.outlineMm, axis, stationMm).map(([a, b]) => ({ ...base, from: end(a), to: end(b) }));
}
