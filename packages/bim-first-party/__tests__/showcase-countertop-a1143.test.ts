// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { countertopReports } from "@permitzip/bim-pack-architecture";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { COUNTERTOPS, COUNTERTOP_LIMITS, COUNTERTOP_SHOWCASE_SHEET as SHEET } from "../src/seed/showcase-countertop";

describe("Showcase A-1143 countertops", () => {
  const model = createShowcaseDemoModel();

  it("finds the sink in its cutout, and what the island still needs", () => {
    const tops = countertopReports(model, { ids: COUNTERTOPS, ...COUNTERTOP_LIMITS });
    if ("refused" in tops) throw new Error(tops.refused);
    const [sinkTop, island] = tops;
    // 2.425 x 0.625 along the wall and 0.625 x 0.9 down the return, less 0.72 x 0.42.
    expect(sinkTop?.areaM2).toBeCloseTo(1.515625 + 0.5625 - 0.3024, 9);
    expect(sinkTop).toMatchObject({ mark: "CT-1", problems: [], cutouts: [{ itemIds: ["a1143-sink"] }] });
    expect(sinkTop?.onIds).toHaveLength(5);
    expect(island?.problems.map((p) => p.problem)).toEqual(["reaches_too_far", "empty_cutout"]);
    // 300 mm past the front and 25 mm past the end.
    expect(island?.furthestMm).toBe(Math.round(Math.hypot(300, 25)));
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    expect(sceneToSvg(buildSheetSceneFor(switched, SHEET, { projectName: "Showcase" }))).toContain("WHAT HOLDS IT");
    expect(sheetProof(switched, SHEET).findings).toEqual([]);
  });
});
