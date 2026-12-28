// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { slopeTieIn } from "@permitzip/bim-pack-civil";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { SLOPE_TIE_IN_ASK, SLOPE_TIE_IN_IDS, SLOPE_TIE_IN_SHEET_KEY as SHEET } from "../src/seed/showcase-slope-tie-in";

describe("Showcase C-126 slope tie-in", () => {
  const model = createShowcaseDemoModel();

  it("fills the west side and cuts the east", () => {
    const t = slopeTieIn(model, { lineId: SLOPE_TIE_IN_IDS.pad, surfaceId: SLOPE_TIE_IN_IDS.ground, ...SLOPE_TIE_IN_ASK });
    if ("refused" in t) throw new Error(t.refused);
    expect(t).toMatchObject({ complete: true, drawnIds: [SLOPE_TIE_IN_IDS.daylight], problems: [] });
    // West: 0.5 m up on ground falling away 1 in 20, so 0.5 / (1/3 - 1/20). East: 0.5 m down on ground still climbing, 0.5 / (1/2 - 1/20).
    expect(t.furthestFillMm).toBeCloseTo(500 / (1 / 3 - 1 / 20), 1);
    expect(t.furthestCutMm).toBeCloseTo(500 / (1 / 2 - 1 / 20), 1);
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    expect(sceneToSvg(buildSheetSceneFor(switched, SHEET, { projectName: "Showcase" }))).toContain("WHERE EACH SLOPE LANDS");
    expect(sheetProof(switched, SHEET).findings).toEqual([]);
  });
});
