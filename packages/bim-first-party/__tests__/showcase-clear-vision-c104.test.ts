// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { drawingCaps, buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { reviewClearVision } from "@permitzip/bim-pack-civil";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { SHOWCASE_CLEAR_VISION } from "../src/seed/showcase-clear-vision";

describe("Showcase C-104 clear-vision triangle", () => {
  it("finds the oak at the south-west lot corner, reads every body, and prints it", () => {
    const model = createShowcaseDemoModel();
    const review = reviewClearVision(model, SHOWCASE_CLEAR_VISION);
    if ("refused" in review) throw new Error(review.refused);
    expect(review.findings.map((f) => [f.mark, f.status, f.from])).toEqual([["QR-6", "may_intrude", "plant_size"]]);
    expect(review).toMatchObject({ unassessed: [], unread: [] });
    const options = { projectName: "Showcase" };
    for (const units of ["imperial", "metric"] as const) {
      const current = showcaseInUnits(model, units);
      const page = sceneToSvg(buildSheetSceneFor(current, "sheet-c104", options))
        .replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/\u00a0/g, " ");
      expect(page).toContain("SAMPLE VALUES, NOT A RULE.");
      expect(page).toContain(drawingCaps(units === "imperial" ? `QR-6 may intrude, 2'-6" to 8'-0" above grade.` : "QR-6 may intrude, 762 mm to 2 438 mm above grade."));
      expect(page).toContain(drawingCaps(units === "imperial" ? `two 40'-0" legs` : "two 12 192 mm legs"));
      expect(sheetProof(current, "sheet-c104", options).findings).toEqual([]);
    }
  });
});
