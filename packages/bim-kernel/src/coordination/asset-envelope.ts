// SPDX-License-Identifier: Apache-2.0
import { pointInPolygon } from "../drawing/polygon-clip";
import { areaRingsProblem, simpleRingSignedAreaMm2 } from "../placement/area-holes";
import { isConvexRing } from "../placement/area-pieces";
import type { Vec2 } from "../types";

type Axis = "x" | "y";
type Reference = { readonly state: "specified"; readonly basis: string } | { readonly state: "provisional"; readonly why: string };
/** A shed cover rises `rise` per unit run toward the positive or negative end of `axis`. */
export type AssetEnvelopeGrade = { readonly axis: Axis; readonly toward: "positive" | "negative"; readonly rise: number };
type Corner = { readonly x: string; readonly y: string };
type Common = { readonly id: string; readonly label: string; readonly outline: readonly Corner[]; readonly reference: Reference };
export type AssetEnvelopeInput = Common & (
  | { readonly surface: "floor"; readonly top: number; readonly thickness: number }
  | { readonly surface: "flat_cover"; readonly underside: number; readonly thickness: number }
  | { readonly surface: "shed_cover"; readonly underside: number; readonly thickness: number; readonly grade: AssetEnvelopeGrade }
);

/** What would be placed: a slab with its top, or a roof with its underside along its low edge. Heights are from model zero. */
export type AssetEnvelopeBody =
  | { readonly kind: "floor"; readonly topMm: number; readonly thicknessMm: number }
  | { readonly kind: "cover"; readonly undersideMm: number; readonly thicknessMm: number; readonly grade: (AssetEnvelopeGrade & { readonly lowMm: number }) | null };

export interface GeneratedAssetEnvelope {
  readonly id: string;
  readonly label: string;
  readonly surface: AssetEnvelopeInput["surface"];
  readonly outlineMm: readonly Vec2[];
  readonly planAreaMm2: number;
  readonly reference: Reference;
  /** Null when the envelope stays reference only; `referenceOnly` then says why. */
  readonly body: AssetEnvelopeBody | null;
  readonly referenceOnly: { readonly reason: "provisional" | "concave_cover"; readonly detail: string; readonly dimensions: AssetEnvelopeBody } | null;
}

const EPS = 1e-7;
const rounded = (n: number) => Number(n.toFixed(7));

/**
 * One floor or cover outline from grid-station corners. A floor keeps a concave outline as drawn.
 * A cover must be convex: a notched cover stays reference only, never filled by a hull.
 */
export function generateAssetEnvelope(assetKey: string, input: AssetEnvelopeInput, station: (axis: Axis, id: string) => number,
  toMm: (value: number) => number): GeneratedAssetEnvelope {
  const outlineMm = input.outline.map((corner) => ({ x: station("x", corner.x), y: station("y", corner.y) }));
  const seen = new Set<string>();
  for (const corner of input.outline) {
    const key = `${corner.x}/${corner.y}`;
    if (seen.has(key)) throw new Error(`Envelope ${input.id} repeats the grid corner ${corner.x}, ${corner.y}. List each corner once, without closing the outline.`);
    seen.add(key);
  }
  const problem = areaRingsProblem(outlineMm);
  const signedAreaMm2 = simpleRingSignedAreaMm2(outlineMm);
  if (problem || signedAreaMm2 === null) throw new Error(`Envelope ${input.id}: ${problem ?? "the outline is not one simple area"}.`);
  const common = { id: `${assetKey}-envelope-${input.id}`, label: input.label, surface: input.surface, outlineMm,
    planAreaMm2: rounded(Math.abs(signedAreaMm2)), reference: input.reference };
  const thicknessMm = toMm(input.thickness);
  if (!(thicknessMm > 0)) throw new Error(`Envelope ${input.id} has a thickness too small to represent.`);
  // Even when placement is provisional or unsupported, a changed declaration
  // must count as a revision to this envelope (including when it is locked).
  const grade = input.surface === "shed_cover" ? input.grade : null;
  const along = grade ? outlineMm.map((p) => p[grade.axis]) : [];
  const dimensions: AssetEnvelopeBody = input.surface === "floor"
    ? { kind: "floor", topMm: toMm(input.top), thicknessMm }
    : { kind: "cover", undersideMm: toMm(input.underside), thicknessMm,
      grade: grade ? { ...grade, lowMm: grade.toward === "positive" ? Math.min(...along) : Math.max(...along) } : null };
  if (input.reference.state === "provisional") {
    return { ...common, body: null, referenceOnly: { reason: "provisional", detail: input.reference.why, dimensions } };
  }
  if (dimensions.kind === "cover" && !isConvexRing(outlineMm)) {
    return { ...common, body: null, referenceOnly: { reason: "concave_cover", dimensions,
      detail: "One roof plane would cover the notch. Declare the cover as convex pieces instead." } };
  }
  return { ...common, referenceOnly: null, body: dimensions };
}

/** The underside and top of an envelope body above one plan point, from model zero. */
export function assetEnvelopeHeight(body: AssetEnvelopeBody, p: Vec2): { readonly bottomMm: number; readonly topMm: number } {
  if (body.kind === "floor") return { bottomMm: rounded(body.topMm - body.thicknessMm), topMm: body.topMm };
  const { grade } = body;
  const riseMm = grade ? Math.abs(p[grade.axis] - grade.lowMm) * grade.rise : 0;
  return { bottomMm: rounded(body.undersideMm + riseMm), topMm: rounded(body.undersideMm + riseMm + body.thicknessMm) };
}

/** Where a grid-station cut crosses one envelope: one run per stretch inside the outline, with its heights at each end. */
export function assetEnvelopeSection(envelope: GeneratedAssetEnvelope, axis: Axis, stationMm: number) {
  const along = axis === "x" ? "y" : "x";
  const point = (at: number): Vec2 => axis === "x" ? { x: stationMm, y: at } : { x: at, y: stationMm };
  const stops: number[] = [];
  const ring = envelope.outlineMm;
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
  const end = (at: number) => ({ alongMm: at, height: envelope.body ? assetEnvelopeHeight(envelope.body, point(at)) : null });
  return runs.map(([a, b]) => ({ envelopeId: envelope.id, referenceOnly: envelope.referenceOnly?.reason ?? null, from: end(a), to: end(b) }));
}
