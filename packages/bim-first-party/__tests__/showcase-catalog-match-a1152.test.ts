// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { catalogMatchSheetSpec } from "@permitzip/bim-pack-architecture";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { CATALOG_MATCH_OPTIONS, CATALOG_MATCH_SHOWCASE_SHEET as SHEET } from "../src/seed/showcase-catalog-match";

describe("Showcase A-1152 products from a catalog", () => {
  const model = createShowcaseDemoModel();

  it("shows two picked materials, one to choose, and the rest missing", () => {
    const spec = catalogMatchSheetSpec(model, { options: CATALOG_MATCH_OPTIONS });
    if ("refused" in spec) throw new Error(spec.refused);
    const results = spec.sections?.[0]?.rows.map((r) => r[3]) ?? [];
    expect(results.filter((r) => r === "Chosen")).toHaveLength(2);
    expect(results.filter((r) => r === "To choose")).toHaveLength(1);
    expect(spec.sections?.[1]?.rows.map((r) => r[1])).toEqual(["CT-20", "CT-21"]);
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    expect(sceneToSvg(buildSheetSceneFor(switched, SHEET, { projectName: "Showcase" }))).toContain("CT-21");
    expect(sheetProof(switched, SHEET).findings).toEqual([]);
  });
});
