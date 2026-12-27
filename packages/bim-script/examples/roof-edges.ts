// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- roof-edges
 * With --showcase and showcase set to true, measures the gable on Showcase A-1109 instead.
 * Lengths run along the slope, less the roof's own openings.
 */
import { building, cost, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { showcase: { type: "boolean", default: false, label: "Measure the A-1109 gable in the Showcase" } },
  run(ctx, params) {
    let roofIds = ["a1109-roof"];
    if (!params.showcase) {
      ctx.note({ publicNote: "Build a gable, a hip and a shed roof to measure their edges." });
      const level = building.level(ctx, { name: "Roof edge level", elevation: units.m(100) });
      const rect = (x: number, y: number, width: number, depth: number) =>
        [[x, y], [x + width, y], [x + width, y + depth], [x, y + depth]].map(([px = 0, py = 0]) => ({ x: units.m(px), y: units.m(py) }));
      const roof = (form: "gable" | "hip" | "shed", x: number, holes: ReturnType<typeof rect>[] = []) =>
        building.roof(ctx, { level, points: rect(x, 0, 10, 6), thickness: units.mm(250), form, slopeRise: 0.5, slopeDirectionDeg: 90, holes });
      // The gable has a 1 m opening across its ridge.
      roofIds = [roof("gable", 0, [rect(4, 2.5, 1, 1)]), roof("hip", 20), roof("shed", 40)];
    }
    const { roofs, notMeasured } = cost.roofEdges(ctx, { roofIds });
    for (const r of roofs) ctx.report(`Roof ${r.roofId}, mm`, { ...r.totalsMm, unclassified: r.unclassifiedMm, stepsInPlan: r.stepPlanMm, takenOutByOpenings: r.edges.reduce((sum, e) => sum + (e.openingsMm ?? 0), 0), roofsNearby: r.roofsNearby });
    ctx.report("Not measured", notMeasured);
  },
});
