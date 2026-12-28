// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { measureIn } from "@permitzip/bim-units";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { showcaseWallBands, WALL_BANDS_SHEET } from "../src/seed/showcase-wall-finish-bands";

describe("Showcase A-1131 partial-height wall finish", () => {
  const model = createShowcaseDemoModel();
  const t = showcaseWallBands(model);

  it("tiles two walls with no openings to 4 ft and leaves the 6 ft above", () => {
    for (const [i, r] of t.rows.entries()) {
      const length = measureIn(r.length, "ft");
      expect(measureIn(r.netArea!, "ft2")).toBeCloseTo(length * 4, 6);
      expect(measureIn(t.remainders[i]!.netArea!, "ft2")).toBeCloseTo(length * 6, 6);
    }
    expect(t.cover.map((c) => c.status)).toEqual(["covered", "covered"]);
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    const note = sceneToSvg(buildSheetSceneFor(switched, WALL_BANDS_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    expect(note).toContain("NOT A CODE HEIGHT. 2 OF 2 WALLS COVERED");
    expect(sheetProof(switched, WALL_BANDS_SHEET).findings).toEqual([]);
  });
});
