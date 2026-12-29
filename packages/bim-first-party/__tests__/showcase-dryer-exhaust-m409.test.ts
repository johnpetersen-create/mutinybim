// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { drawingCaps, buildSheetSceneFor, layoutPointProblems, readLayoutPoints, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { DRYER_EXHAUST_NOTE, DRYER_EXHAUST_SHEET, showcaseDryerExhaustResults } from "../src/seed/showcase-dryer-exhaust";

describe("Showcase M-409 dryer exhaust", () => {
  const model = createShowcaseDemoModel();

  it("keeps the dryer sleeve distinct from the M-403 sleeves in the field point file", () => {
    const { points } = readLayoutPoints(model, { levelId: "L1", gridIntersections: true, sleeves: true });
    expect(points.find((p) => p.sourceIds.includes("m409-wo-1"))?.name).toBe("M409-WO-1");
    expect(points.some((p) => p.name === "WO-1")).toBe(true);
    expect(layoutPointProblems(points)).toEqual([]);
  });

  it("fits one example length and not the other, from the same duct", () => {
    // Hand: riser 5 - 0.5, over 10 - 1, to the cap's collar 4 - 5/12 - 0.5, sleeve 8/12 = 17.25 ft straight.
    const straightFt = expect.closeTo(17.25, 2);
    expect(showcaseDryerExhaustResults(model)).toMatchObject([
      { status: "within_limit", straightFt, developedFt: expect.closeTo(25.25, 2), allowableFt: 40 },
      { status: "over_limit", straightFt, developedFt: expect.closeTo(21.25, 2), allowableFt: 20 },
    ]);
  });

  it("says the rules are examples and overlaps nothing", () => {
    const note = JSON.stringify(model.elements[DRYER_EXHAUST_NOTE]);
    expect(note).toContain("ARE EXAMPLE INPUTS");
    expect(note).toContain("OVER THE LIMIT.");
    const options = { projectName: "Showcase" };
    const metric = showcaseInUnits(model, "metric");
    const page = sceneToSvg(buildSheetSceneFor(metric, DRYER_EXHAUST_SHEET, options)).replace(/\u00a0/g, " ");
    expect(page).toContain(drawingCaps("6 477 mm, 6 096 mm ALLOWED. OVER THE LIMIT."));
    const imperial = sceneToSvg(buildSheetSceneFor(model, DRYER_EXHAUST_SHEET, options)).replace(/\u00a0/g, " ");
    expect(imperial).toContain("21'-3&quot;, 20'-0&quot; ALLOWED. OVER THE LIMIT.");
    expect(sheetProof(metric, DRYER_EXHAUST_SHEET, options).findings).toEqual([]);
    expect(sheetProof(model, DRYER_EXHAUST_SHEET).findings).toEqual([]);
  });
});
