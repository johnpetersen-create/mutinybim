import { isPartModel3, lengthText, type ModelState, type UnitSystem } from "@permitzip/bim-kernel";
import { leastGapMm, measurePair, straightRunOverlap, type PairMeasure } from "./geometry/convex";
import { measureSlabPair } from "./geometry/slab-overlap";
import type { BodyRecord } from "./index-state";
import { usesMeshHulls } from "./shapes";

/** Past 2 in. a clash is rerouted or accepted whatever the exact depth is (mm). */
const DEEP_MM = 50.8;

/** How deep the checks measure a cut part exactly: well past the tolerance that decides hard or soft. */
export const enoughDepthMm = (toleranceIn: number): number => Math.max(DEEP_MM, 2 * toleranceIn * 25.4);

type Overlap = Extract<PairMeasure, { kind: "overlap" }>;

/** An overlap's depth in a message: "at least" where only a bound was proved, rounded down so it stays true. */
export function depthText(m: Overlap, units: UnitSystem, exact: (mm: number, units: UnitSystem) => string = lengthText): string {
  return m.atLeast ? `at least ${lengthText(m.depthMm, units, { round: "down" })}` : exact(m.depthMm, units);
}

/** How far to move something out of an overlap, and `extraMm` further. */
export function moveOutText(m: Overlap, extraMm: number, units: UnitSystem): string {
  const mm = m.depthMm + extraMm;
  return m.atLeast ? `more than ${lengthText(mm, units, { round: "down" })}` : `at least ${lengthText(mm, units, { round: "up" })}`;
}

export function boxGap(a: BodyRecord["box"], b: BodyRecord["box"]): number {
  const dx = Math.max(0, a.min.x - b.max.x, b.min.x - a.max.x);
  const dy = Math.max(0, a.min.y - b.max.y, b.min.y - a.max.y);
  const dz = Math.max(0, a.min.z - b.max.z, b.min.z - a.max.z);
  return Math.hypot(dx, dy, dz);
}

/** Native primitives and fixed extrusion assemblies include the placed
 * intake accessories in their bounds, so those bounds can prove separation.
 * A cut can take material away but cannot add to those bounds. */
function hasExtrusionBounds(model: Pick<ModelState, "elements">, body: Pick<BodyRecord, "elementId">): boolean {
  const part = body.elementId && model.elements[body.elementId];
  if (!part || part.kind !== "part") return false;
  const type = model.elements[part.typeId];
  if (type?.kind !== "part_type") return false;
  const shape = type.definition.model;
  return !shape || (!isPartModel3(shape) &&
    shape.features.every(f => f.kind === "extrude" || f.kind === "mirror" || f.kind === "pattern"));
}

/** What `measureBodyPair` reads of a body. */
export type MeasuredBody = Pick<BodyRecord, "elementId" | "box" | "pieces">;

type BodyModel = Pick<ModelState, "elements">;

function splitSlab(model: BodyModel, body: MeasuredBody) {
  const el = body.elementId ? model.elements[body.elementId] : undefined;
  return el?.kind === "slab" && body.pieces().length > 1 ? el : undefined;
}

/** The clash rules, schedule and pair inspection read a cut slab as one body. */
export function measureNeighborPair(model: BodyModel, body: MeasuredBody, other: MeasuredBody, far: number, enoughMm = Infinity): PairMeasure {
  const slab = splitSlab(model, other);
  return slab ? measureSlabPair(body.pieces(), other.pieces(), slab, other.box, far, enoughMm)
    : measureBodyPair(model, body, other, far, enoughMm);
}

export function leastNeighborGapMm(model: BodyModel, body: MeasuredBody, other: MeasuredBody, gapMm: number, clearanceMm: number, slack: number): number {
  const slab = splitSlab(model, other);
  return leastGapMm(body.pieces(), other.pieces(), gapMm, clearanceMm, slack,
    slab ? (a, b, far) => measureSlabPair(a, b, slab, other.box, far, 0) : undefined);
}

/** The clash rules and direct inspection must use the same separation proof. */
export function measureBodyPair(model: BodyModel, body: MeasuredBody, other: MeasuredBody, far: number, enoughMm = Infinity): PairMeasure {
  const a = body.pieces();
  const b = other.pieces();
  const hit = straightRunOverlap(a, b);
  if (hit) return hit;
  // A thin face on a placed part can project deeply into a wall. Judge
  // the wall tolerance by the move needed to clear it. Preserve material
  // intersection thickness for other pairs, including pipes through plugs.
  const first = body.elementId && model.elements[body.elementId]?.kind;
  const second = other.elementId && model.elements[other.elementId]?.kind;
  const partWall = (first === "part" && second === "wall") || (first === "wall" && second === "part");
  const result = measurePair(a, b, far, partWall ? "separation" : "intersection", enoughMm);
  // Hull vertices are Float32. Rounding out past a flat bearing face can
  // turn contact into a hard clash. A separating plane in the original
  // double-precision bounds proves there's no penetration. Keep the gap
  // conservative so the clearance rule still reviews close pairs.
  if (result.kind === "overlap" && (usesMeshHulls(a) || usesMeshHulls(b))) {
    const x = body.box, y = other.box;
    if ((x.max.x <= y.min.x || y.max.x <= x.min.x || x.max.y <= y.min.y || y.max.y <= x.min.y ||
         x.max.z <= y.min.z || y.max.z <= x.min.z) && hasExtrusionBounds(model, body) && hasExtrusionBounds(model, other)) {
      return { kind: "gap", gapMm: boxGap(x, y) };
    }
  }
  return result;
}
