// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- floor-finish-coverage --showcase
 * Showcase A-101 has a saved limestone paver apron on Level 1. Its southern
 * edge is at -1676 mm. Check a 3 m by 1 m strip specified independently.
 * On an empty model the finish is missing, so the result is not_verified.
 */
import { checks, defineScript, units } from "@permitzip/bim-script";

const point = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
const strip = (south: number, north: number) => [
  point(6000, south), point(9000, south), point(9000, north), point(6000, north),
];

export default defineScript({
  kind: "layout",
  reads: { levels: true, ids: ["slab-l1-apron"] },
  parameters: {},
  run(ctx) {
    const check = (south: number, exclusions: ReturnType<typeof strip>[] = []) =>
      checks.floorFinishCoverage(ctx, {
        target: { zone: { levelId: "L1", outline: strip(south, south + 1000) } },
        finishIds: ["slab-l1-apron"],
        exclusions,
        tolerance: units.of("area", 1, "mm2"),
      });
    ctx.report("Inside the pavers", check(-1676)); // pass
    ctx.report("100 mm past the south edge", check(-1776)); // fail, 0.30 m² uncovered
    ctx.report("With a planned border", check(-1776, [strip(-1776, -1676)])); // pass
  },
});
