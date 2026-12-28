// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, layerPackageTakeoff, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { LAYER_PACKAGES_ELEMENTS, LAYER_PACKAGES_SHOWCASE_SHEET as SHEET } from "../src/seed/showcase-layer-packages";

describe("Showcase A-1135 boards by layer", () => {
  const model = createShowcaseDemoModel();

  it("counts the terrace tile from its own area", () => {
    const t = layerPackageTakeoff(model.elements, { elementIds: LAYER_PACKAGES_ELEMENTS, products: [{ materialId: "project.cement_tile", coversM2: 0.8, wasteRatio: 0.12 }] });
    // 72 m² + 12% = 80.64, in boxes of 0.8.
    expect(t.packages[0]).toMatchObject({ count: 101 });
    expect(t.notMeasured).toEqual([]);
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    const text = sceneToSvg(buildSheetSceneFor(switched, SHEET, { projectName: "Showcase" }));
    expect(text).toContain(">101<");
    expect(sheetProof(switched, SHEET).findings).toEqual([]);
  });
});
