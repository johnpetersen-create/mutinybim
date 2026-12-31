// SPDX-License-Identifier: Apache-2.0
import { planHostHoles, segmentSpansInOutline, type BimElement, type Vec2 } from "@permitzip/bim-kernel";
import { asRoof, roofEdgeTakeoff, roofFacets, type RoofEdge, type RoofEdgeKind, type RoofEdgeTakeoff, type RoofNotMeasuredReason } from "@permitzip/bim-pack-architecture";
import { ORDER_STANDING, subtractIntervals, type Elements } from "./geometry";

const NOT_MEASURED: Readonly<Record<RoofNotMeasuredReason, string>> = {
  not_found: "it isn't in the model",
  not_a_roof: "it isn't a roof",
  unreadable: "its faces can't be read",
  faces_miss_outline: "its slopes don't cover its outline exactly",
  no_slope: "it is set as a gable or hip with no slope",
};

const takeoffs = new WeakMap<Elements, RoofEdgeTakeoff>();

function edgeTakeoffOf(elements: Elements): RoofEdgeTakeoff {
  const known = takeoffs.get(elements) ?? roofEdgeTakeoff(elements);
  takeoffs.set(elements, known);
  return known;
}

/** The sloped lengths left of an edge between the openings that will remain, one per run, mm. */
function runsOf({ start, end, lengthMm, openingsMm }: RoofEdge, holes: readonly (readonly Vec2[])[]): readonly number[] {
  const planMm = Math.hypot(end.x - start.x, end.y - start.y);
  if (lengthMm === null || openingsMm === null || planMm <= 0) return [];
  const perPlan = (lengthMm + openingsMm) / planMm;
  const cuts = holes.flatMap((hole) => segmentSpansInOutline(hole, start, end).map(([from, to]) => ({ start: from, end: to })));
  return subtractIntervals([{ start: 0, end: planMm }], cuts).map((run) => (run.end - run.start) * perPlan);
}

/** A roof's faces and its edge runs by kind, as Architecture measures them, less only the openings that will remain. Words when it can't be measured. */
export function roofGeometry(roof: BimElement, elements: Elements) {
  const takeoff = edgeTakeoffOf(elements);
  const record = asRoof(roof);
  const measured = takeoff.roofs.find((r) => r.roofId === roof.id);
  if (!record || !measured) return NOT_MEASURED[takeoff.notMeasured.find((r) => r.roofId === roof.id)?.reason ?? "unreadable"];
  const holes = planHostHoles(elements, roof, ORDER_STANDING);
  const faces = roofFacets(record).map(({ outline, rise }) => ({ outline, rise, slopeFactor: Math.hypot(1, rise.x, rise.y) }));
  const runs = (kind: RoofEdgeKind): readonly number[] => measured.edges.filter((e) => e.kind === kind).flatMap((e) => runsOf(e, holes));
  return {
    faces,
    holes,
    eave: runs("eave"),
    high: runs("high_edge"),
    rake: runs("rake"),
    flat: runs("flat_edge"),
    skew: measured.edges.filter((e) => e.reason === "skew_edge").flatMap((e) => runsOf(e, holes)),
    ridge: runs("ridge"),
    hip: runs("hip"),
    valley: runs("valley"),
  };
}

export const totalMm = (...runs: readonly (readonly number[])[]): number => runs.flat().reduce((sum, mm) => sum + mm, 0);
