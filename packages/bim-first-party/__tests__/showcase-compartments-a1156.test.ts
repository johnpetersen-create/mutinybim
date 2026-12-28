// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { compartmentReport } from "@permitzip/bim-pack-architecture";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { COMPARTMENT_LIMITS, COMPARTMENT_SHOWCASE_SHEET as SHEET, SHOWCASE_COMPARTMENTS } from "../src/seed/showcase-compartments";

describe("Showcase A-1156 fire compartments", () => {
  const model = createShowcaseDemoModel();

  it("reads the office's walls, and doesn't pass the rooms drawn as outlines", () => {
    const read = compartmentReport(model, { ids: SHOWCASE_COMPARTMENTS, ...COMPARTMENT_LIMITS });
    if ("refused" in read) throw new Error(read.refused);
    const [office, halls] = read.compartments;
    // The line between 219A and 219B is inside the compartment, so it isn't one of its sides.
    expect(office?.sides.map((s) => s.elementId)).not.toContain("sp-219-line");
    expect(office?.sides.filter((s) => s.beyond.some((b) => b.kind === "compartment")).map((s) => [s.elementId, s.hours]).sort()).toEqual(expect.arrayContaining([["w-dh-noc-s", 2], ["w-dh-ops-w", 2]]));
    expect(halls?.problems.map((p) => p.problem)).toEqual(["room_has_no_walls"]);
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    expect(sceneToSvg(buildSheetSceneFor(switched, SHEET, { projectName: "Showcase" }))).toContain("BOUNDARY WALLS");
    expect(sheetProof(switched, SHEET).findings).toEqual([]);
  });
});
