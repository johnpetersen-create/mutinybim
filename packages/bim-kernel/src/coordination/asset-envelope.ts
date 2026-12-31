// SPDX-License-Identifier: Apache-2.0
import { clipSegmentToPolygon, pointInPolygon } from "../drawing/polygon-clip";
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

/** The element id of one placed plane of a multi-plane cover. */
export const assetPlaneElementId = (envelopeId: string, planeId: string) => `${envelopeId}-plane-${planeId}`;

/** The element id of one placed wall segment along edge `edgeIndex` of an envelope outline. */
export const assetEnvelopeWallElementId = (wallId: string, edgeIndex: number) => `${wallId}-edge-${edgeIndex}`;

export type AssetEnvelopeWallEdgeInput = number | { readonly from: Corner; readonly to: Corner };
export type AssetEnvelopeWallBaseInput = number | { readonly envelope: string; readonly offset?: number };
export type AssetEnvelopeWallTopInput = number | { readonly cover: string; readonly offset?: number };

export interface AssetEnvelopeWallInput {
  readonly id: string;
  readonly label: string;
  readonly envelope: string;
  readonly edges?: "all" | readonly AssetEnvelopeWallEdgeInput[];
  readonly thickness: number;
  readonly base?: AssetEnvelopeWallBaseInput;
  readonly height?: number;
  readonly top?: AssetEnvelopeWallTopInput;
  readonly typeId?: string;
  readonly material?: string;
  readonly reference: Reference;
}

/** Why an envelope wall stays reference only: provisional itself, or standing on / meeting a reference-only envelope. */
export type AssetEnvelopeWallReferenceReason = "provisional" | "reference_only_floor" | "reference_only_cover";

/** One station along an envelope wall segment, measured in mm from `startMm` toward `endMm`. */
export interface AssetEnvelopeWallStation {
  readonly alongMm: number;
  readonly baseMm: number;
  readonly topMm: number;
}

/** Native roof surface binding for an envelope wall segment whose top meets a declared cover envelope. */
export interface AssetEnvelopeWallCoverBinding {
  readonly coverEnvelopeId: string;
  /** The exact native roof element id when one plane covers the whole edge, or null when the edge spans multiple planes (e.g. a gable end). */
  readonly roofElementId: string | null;
  readonly offsetMm: number;
}

export interface AssetEnvelopeWallSegment {
  readonly elementId: string;
  readonly edgeIndex: number;
  readonly startMm: Vec2;
  readonly endMm: Vec2;
  readonly lengthMm: number;
  readonly baseMm: number;
  readonly minHeightMm: number;
  readonly maxHeightMm: number;
  readonly slopedTop: boolean;
  readonly profileMm: readonly AssetEnvelopeWallStation[];
  readonly coverBinding: AssetEnvelopeWallCoverBinding | null;
}

export interface AssetEnvelopeWallBody {
  readonly thicknessMm: number;
  readonly baseMm: number;
  readonly typeId: string | null;
  readonly material: string | null;
  readonly segments: readonly AssetEnvelopeWallSegment[];
}

export interface GeneratedAssetEnvelopeWall {
  readonly id: string;
  readonly label: string;
  readonly envelopeId: string;
  readonly reference: Reference;
  /** Null when the wall stays reference only; `referenceOnly` then says why. */
  readonly body: AssetEnvelopeWallBody | null;
  readonly referenceOnly: {
    readonly reason: AssetEnvelopeWallReferenceReason;
    readonly detail: string;
    readonly dimensions: AssetEnvelopeWallBody;
  } | null;
}

export type AssetEnvelopeWallCut = {
  readonly wallId: string;
  readonly elementId: string;
  readonly edgeIndex: number;
  readonly referenceOnly: AssetEnvelopeWallReferenceReason | null;
  readonly thicknessMm: number;
  readonly from: CutEnd;
  readonly to: CutEnd;
};

const samePoint = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y) <= 1e-3;
const COVER_GAP_TOL = 1e-4;

/** Normalized [t0, t1] intervals along `a -> b` that lie inside or on the boundary of `ring`. */
function segmentIntervalsInPolygon(a: Vec2, b: Vec2, ring: readonly Vec2[]): [number, number][] {
  const dx = b.x - a.x, dy = b.y - a.y, lenSq = dx * dx + dy * dy;
  if (lenSq <= EPS) return [];
  const tOf = (p: Vec2) => Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return clipSegmentToPolygon(a, b, ring)
    .map(([p0, p1]): [number, number] => [tOf(p0), tOf(p1)])
    .filter(([t0, t1]) => t1 - t0 > 1e-6)
    .sort((u, v) => u[0] - v[0]);
}

function coversWholeSegment(intervals: readonly [number, number][]): boolean {
  let cursor = 0;
  for (const [t0, t1] of intervals) {
    if (t0 > cursor + COVER_GAP_TOL) return false;
    if (t1 > cursor) cursor = t1;
  }
  return cursor >= 1 - COVER_GAP_TOL;
}

/** Drop redundant interior stations that lie on the straight line between their neighbours. */
function simplifyWallProfile(stations: readonly AssetEnvelopeWallStation[]): AssetEnvelopeWallStation[] {
  const dedup: AssetEnvelopeWallStation[] = [];
  for (const pt of stations) {
    const prev = dedup.at(-1);
    if (prev && Math.abs(pt.alongMm - prev.alongMm) <= 1e-3) {
      // At a join between planes within STEP_MM, keep the higher top so bounds and cuts stay conservative.
      if (pt.topMm > prev.topMm) dedup[dedup.length - 1] = { ...prev, topMm: pt.topMm };
      continue;
    }
    dedup.push(pt);
  }
  if (dedup.length <= 2) return dedup;
  const out: AssetEnvelopeWallStation[] = [];
  for (let i = 0; i < dedup.length; i++) {
    const q = dedup[i];
    if (!q) continue;
    const a = out.at(-1);
    const b = dedup[i + 1];
    if (a && b && b.alongMm > a.alongMm + 1e-3) {
      const t = (q.alongMm - a.alongMm) / (b.alongMm - a.alongMm);
      const baseInterp = a.baseMm + (b.baseMm - a.baseMm) * t;
      const topInterp = a.topMm + (b.topMm - a.topMm) * t;
      if (Math.abs(q.baseMm - baseInterp) <= 0.01 && Math.abs(q.topMm - topInterp) <= 0.01) continue;
    }
    out.push(q);
  }
  return out;
}

function interpolateWallProfile(profile: readonly AssetEnvelopeWallStation[], alongMm: number): { readonly bottomMm: number; readonly topMm: number } {
  const first = profile[0];
  if (!first) throw new Error("An envelope wall profile needs at least one station.");
  if (alongMm <= first.alongMm) return { bottomMm: first.baseMm, topMm: first.topMm };
  for (let i = 1; i < profile.length; i++) {
    const a = profile[i - 1], b = profile[i];
    if (!a || !b) continue;
    if (alongMm <= b.alongMm || i === profile.length - 1) {
      const span = b.alongMm - a.alongMm;
      const t = span <= EPS ? 0 : Math.max(0, Math.min(1, (alongMm - a.alongMm) / span));
      return {
        bottomMm: rounded(a.baseMm + (b.baseMm - a.baseMm) * t),
        topMm: rounded(a.topMm + (b.topMm - a.topMm) * t),
      };
    }
  }
  const last = profile.at(-1) ?? first;
  return { bottomMm: last.baseMm, topMm: last.topMm };
}

/** Resolve one wall specification along selected (or all) outline edges of a declared envelope. */
export function generateAssetEnvelopeWall(
  assetKey: string,
  input: AssetEnvelopeWallInput,
  envelopesByRawId: ReadonlyMap<string, GeneratedAssetEnvelope>,
  station: (axis: Axis, id: string) => number,
  toMm: (value: number) => number,
): GeneratedAssetEnvelopeWall {
  const host = envelopesByRawId.get(input.envelope);
  if (!host) throw new Error(`Envelope wall ${input.id} references unknown envelope ${input.envelope}.`);
  const thicknessMm = toMm(input.thickness);
  if (!(thicknessMm > 0)) throw new Error(`Envelope wall ${input.id} has a thickness too small to represent.`);

  // Base elevation: explicit number, referenced floor envelope, or derived from host when host is a floor.
  let baseMm: number;
  let baseEnvelope: GeneratedAssetEnvelope | null = null;
  if (input.base === undefined) {
    if (host.surface !== "floor") {
      throw new Error(`Envelope wall ${input.id} needs an explicit base elevation because envelope ${input.envelope} is not a floor.`);
    }
    const floorBody = host.body ?? host.referenceOnly?.dimensions;
    if (floorBody?.kind !== "floor") throw new Error(`Envelope wall ${input.id} cannot read a floor top from envelope ${input.envelope}.`);
    baseMm = floorBody.topMm;
    baseEnvelope = host;
  } else if (typeof input.base === "number") {
    baseMm = toMm(input.base);
  } else {
    const floorEnv = envelopesByRawId.get(input.base.envelope);
    if (!floorEnv) throw new Error(`Envelope wall ${input.id} base references unknown envelope ${input.base.envelope}.`);
    if (floorEnv.surface !== "floor") {
      throw new Error(`Envelope wall ${input.id} base must reference a floor envelope, not ${floorEnv.surface} ${input.base.envelope}.`);
    }
    const floorBody = floorEnv.body ?? floorEnv.referenceOnly?.dimensions;
    if (floorBody?.kind !== "floor") throw new Error(`Envelope wall ${input.id} cannot read a floor top from envelope ${input.base.envelope}.`);
    const offsetMm = input.base.offset !== undefined ? toMm(input.base.offset) : 0;
    baseMm = rounded(floorBody.topMm + offsetMm);
    baseEnvelope = floorEnv;
  }

  // Top / height: exactly one of `height` or `top` must be supplied.
  if ((input.height !== undefined) === (input.top !== undefined)) {
    throw new Error(`Envelope wall ${input.id} needs either height or top, not both and not neither.`);
  }
  let flatTopMm: number | null = null;
  let coverEnvelope: GeneratedAssetEnvelope | null = null;
  let coverOffsetMm = 0;
  if (input.height !== undefined) {
    const heightMm = toMm(input.height);
    if (!(heightMm > 0)) throw new Error(`Envelope wall ${input.id} has a height too small to represent.`);
    flatTopMm = rounded(baseMm + heightMm);
  } else if (typeof input.top === "number") {
    const topMm = toMm(input.top);
    if (!(topMm > baseMm)) throw new Error(`Envelope wall ${input.id} top must be above its base.`);
    flatTopMm = topMm;
  } else if (input.top) {
    const coverEnv = envelopesByRawId.get(input.top.cover);
    if (!coverEnv) throw new Error(`Envelope wall ${input.id} top references unknown cover envelope ${input.top.cover}.`);
    if (coverEnv.surface === "floor") {
      throw new Error(`Envelope wall ${input.id} top must reference a cover envelope, not floor ${input.top.cover}.`);
    }
    coverEnvelope = coverEnv;
    coverOffsetMm = input.top.offset !== undefined ? toMm(input.top.offset) : 0;
  }

  // Resolve requested edges on the host envelope's outline.
  const ring = host.outlineMm;
  const edgeCount = ring.length;
  const edgeAt = (index: number): { readonly startMm: Vec2; readonly endMm: Vec2 } => {
    const startMm = ring[index], endMm = ring[(index + 1) % edgeCount];
    if (!startMm || !endMm) throw new Error(`Envelope ${input.envelope} is missing edge ${index}.`);
    return { startMm, endMm };
  };
  const selected: { readonly edgeIndex: number; readonly startMm: Vec2; readonly endMm: Vec2 }[] = [];
  if (input.edges === undefined || input.edges === "all") {
    for (let i = 0; i < edgeCount; i++) {
      selected.push({ edgeIndex: i, ...edgeAt(i) });
    }
  } else {
    const seenEdges = new Set<number>();
    for (const selector of input.edges) {
      if (typeof selector === "number") {
        if (!Number.isInteger(selector) || selector < 0 || selector >= edgeCount) {
          throw new Error(`Envelope wall ${input.id} edge index ${selector} is out of range for envelope ${input.envelope} (${edgeCount} edges, 0 to ${edgeCount - 1}).`);
        }
        if (seenEdges.has(selector)) throw new Error(`Envelope wall ${input.id} repeats edge ${selector} of envelope ${input.envelope}.`);
        seenEdges.add(selector);
        selected.push({ edgeIndex: selector, ...edgeAt(selector) });
      } else {
        const startMm = { x: station("x", selector.from.x), y: station("y", selector.from.y) };
        const endMm = { x: station("x", selector.to.x), y: station("y", selector.to.y) };
        if (samePoint(startMm, endMm)) {
          throw new Error(`Envelope wall ${input.id} has a zero-length edge at ${selector.from.x}, ${selector.from.y}.`);
        }
        let matched = -1;
        for (let i = 0; i < edgeCount; i++) {
          const { startMm: a, endMm: b } = edgeAt(i);
          if ((samePoint(a, startMm) && samePoint(b, endMm)) || (samePoint(a, endMm) && samePoint(b, startMm))) {
            matched = i;
            break;
          }
        }
        if (matched < 0) {
          throw new Error(`Envelope wall ${input.id} edge (${selector.from.x}, ${selector.from.y}) to (${selector.to.x}, ${selector.to.y}) is not an edge of envelope ${input.envelope}.`);
        }
        if (seenEdges.has(matched)) throw new Error(`Envelope wall ${input.id} repeats edge ${matched} of envelope ${input.envelope}.`);
        seenEdges.add(matched);
        selected.push({ edgeIndex: matched, startMm, endMm });
      }
    }
  }

  const wallId = `${assetKey}-wall-${input.id}`;
  const coverDims = coverEnvelope ? (coverEnvelope.body ?? coverEnvelope.referenceOnly?.dimensions ?? null) : null;
  const segments: AssetEnvelopeWallSegment[] = selected.map(({ edgeIndex, startMm, endMm }) => {
    const lengthMm = rounded(Math.hypot(endMm.x - startMm.x, endMm.y - startMm.y));
    if (!(lengthMm > EPS)) throw new Error(`Envelope wall ${input.id} edge ${edgeIndex} has no length.`);
    const elementId = assetEnvelopeWallElementId(wallId, edgeIndex);
    let profileMm: AssetEnvelopeWallStation[];
    let coverBinding: AssetEnvelopeWallCoverBinding | null = null;
    if (flatTopMm !== null) {
      profileMm = [
        { alongMm: 0, baseMm, topMm: flatTopMm },
        { alongMm: lengthMm, baseMm, topMm: flatTopMm },
      ];
    } else if (coverEnvelope && coverDims && coverDims.kind === "cover") {
      const covered = segmentIntervalsInPolygon(startMm, endMm, coverEnvelope.outlineMm);
      if (!coversWholeSegment(covered)) {
        throw new Error(`Envelope wall ${input.id} edge ${edgeIndex} extends outside cover ${coverEnvelope.id}.`);
      }
      const topStart = rounded(assetEnvelopeHeight(coverDims, startMm).bottomMm + coverOffsetMm);
      const topEnd = rounded(assetEnvelopeHeight(coverDims, endMm).bottomMm + coverOffsetMm);
      if (!(topStart > baseMm && topEnd > baseMm)) {
        throw new Error(`Envelope wall ${input.id} edge ${edgeIndex} top from cover ${coverEnvelope.id} must be above its base.`);
      }
      profileMm = [
        { alongMm: 0, baseMm, topMm: topStart },
        { alongMm: lengthMm, baseMm, topMm: topEnd },
      ];
      coverBinding = { coverEnvelopeId: coverEnvelope.id, roofElementId: coverEnvelope.id, offsetMm: coverOffsetMm };
    } else if (coverEnvelope && coverDims && coverDims.kind === "planes") {
      const runs = coverDims.planes.flatMap((plane) =>
        segmentIntervalsInPolygon(startMm, endMm, plane.outlineMm).map(([t0, t1]) => ({ plane, t0, t1 }))
      ).sort((u, v) => u.t0 - v.t0 || u.t1 - v.t1);
      if (!coversWholeSegment(runs.map(({ t0, t1 }): [number, number] => [t0, t1]))) {
        throw new Error(`Envelope wall ${input.id} edge ${edgeIndex} extends outside cover ${coverEnvelope.id}.`);
      }
      const pointAt = (t: number): Vec2 => ({ x: startMm.x + (endMm.x - startMm.x) * t, y: startMm.y + (endMm.y - startMm.y) * t });
      const rawStations: AssetEnvelopeWallStation[] = [];
      const coveringPlanes = new Set<string>();
      for (const { plane, t0, t1 } of runs) {
        coveringPlanes.add(plane.id);
        const cover = planeCover(coverDims, plane);
        for (const t of [t0, t1]) {
          const topMm = rounded(assetEnvelopeHeight(cover, pointAt(t)).bottomMm + coverOffsetMm);
          rawStations.push({ alongMm: rounded(t * lengthMm), baseMm, topMm });
        }
      }
      rawStations.sort((u, v) => u.alongMm - v.alongMm);
      profileMm = simplifyWallProfile(rawStations);
      if (profileMm.some((st) => !(st.topMm > baseMm))) {
        throw new Error(`Envelope wall ${input.id} edge ${edgeIndex} top from cover ${coverEnvelope.id} must be above its base.`);
      }
      const singlePlaneId = coveringPlanes.size === 1 ? coveringPlanes.values().next().value ?? null : null;
      coverBinding = {
        coverEnvelopeId: coverEnvelope.id,
        roofElementId: singlePlaneId ? assetPlaneElementId(coverEnvelope.id, singlePlaneId) : null,
        offsetMm: coverOffsetMm,
      };
    } else {
      throw new Error(`Envelope wall ${input.id} could not resolve a top height.`);
    }
    const heights = profileMm.map((st) => rounded(st.topMm - st.baseMm));
    const minHeightMm = Math.min(...heights);
    const maxHeightMm = Math.max(...heights);
    const firstTopMm = profileMm[0]?.topMm ?? baseMm;
    const slopedTop = profileMm.some((st) => Math.abs(st.topMm - firstTopMm) > STEP_MM);
    return { elementId, edgeIndex, startMm, endMm, lengthMm, baseMm, minHeightMm, maxHeightMm, slopedTop, profileMm, coverBinding };
  });

  const dimensions: AssetEnvelopeWallBody = {
    thicknessMm,
    baseMm,
    typeId: input.typeId ?? null,
    material: input.material ?? null,
    segments,
  };
  const common = { id: wallId, label: input.label, envelopeId: host.id, reference: input.reference };
  if (input.reference.state === "provisional") {
    return { ...common, body: null, referenceOnly: { reason: "provisional", detail: input.reference.why, dimensions } };
  }
  if (baseEnvelope?.referenceOnly) {
    return {
      ...common, body: null,
      referenceOnly: { reason: "reference_only_floor", detail: `Floor envelope ${baseEnvelope.id} stays reference only: ${baseEnvelope.referenceOnly.detail}`, dimensions },
    };
  }
  if (coverEnvelope?.referenceOnly) {
    return {
      ...common, body: null,
      referenceOnly: { reason: "reference_only_cover", detail: `Cover envelope ${coverEnvelope.id} stays reference only: ${coverEnvelope.referenceOnly.detail}`, dimensions },
    };
  }
  return { ...common, body: dimensions, referenceOnly: null };
}

/** Where a grid-station section cut crosses or runs along an envelope wall's segments. */
export function assetEnvelopeWallSection(wall: GeneratedAssetEnvelopeWall, axis: Axis, stationMm: number): AssetEnvelopeWallCut[] {
  const along = axis === "x" ? "y" : "x";
  const dimensions = wall.body ?? wall.referenceOnly?.dimensions;
  if (!dimensions) return [];
  const cuts: AssetEnvelopeWallCut[] = [];
  const placed = wall.body !== null;
  const reason = wall.referenceOnly?.reason ?? null;
  for (const seg of dimensions.segments) {
    const x0 = seg.startMm[axis], x1 = seg.endMm[axis];
    const lo = Math.min(x0, x1), hi = Math.max(x0, x1);
    if (stationMm < lo - EPS || stationMm > hi + EPS) continue;
    const base = { wallId: wall.id, elementId: seg.elementId, edgeIndex: seg.edgeIndex, referenceOnly: reason, thicknessMm: dimensions.thicknessMm };
    if (Math.abs(x0 - stationMm) <= EPS && Math.abs(x1 - stationMm) <= EPS) {
      const alongAt = (s: number) => rounded(seg.startMm[along] + (s / seg.lengthMm) * (seg.endMm[along] - seg.startMm[along]));
      for (let i = 1; i < seg.profileMm.length; i++) {
        const p0 = seg.profileMm[i - 1], p1 = seg.profileMm[i];
        if (!p0 || !p1) continue;
        const end0: CutEnd = { alongMm: alongAt(p0.alongMm), height: placed ? { bottomMm: p0.baseMm, topMm: p0.topMm } : null };
        const end1: CutEnd = { alongMm: alongAt(p1.alongMm), height: placed ? { bottomMm: p1.baseMm, topMm: p1.topMm } : null };
        const [from, to] = end0.alongMm <= end1.alongMm ? [end0, end1] : [end1, end0];
        cuts.push({ ...base, from, to });
      }
      continue;
    }
    const t = Math.max(0, Math.min(1, (stationMm - x0) / (x1 - x0)));
    const alongMm = rounded(seg.startMm[along] + t * (seg.endMm[along] - seg.startMm[along]));
    const end: CutEnd = { alongMm, height: placed ? interpolateWallProfile(seg.profileMm, t * seg.lengthMm) : null };
    cuts.push({ ...base, from: end, to: end });
  }
  return cuts.sort((a, b) => a.from.alongMm - b.from.alongMm || a.to.alongMm - b.to.alongMm || a.edgeIndex - b.edgeIndex);
}
