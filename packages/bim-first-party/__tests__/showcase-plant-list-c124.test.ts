// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { plantListSheetSpec } from "@permitzip/bim-pack-civil";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { PLANT_LIST_EXPECTED, PLANT_LIST_SHEET as SHEET } from "../src/seed/showcase-plant-list";
import { PLANTING_BED } from "../src/seed/showcase-planting-layout";

describe("Showcase C-124 plant list check", () => {
  const model = createShowcaseDemoModel();

  it("counts the island's plants as they stand", () => {
    const spec = plantListSheetSpec(model, { options: { beds: PLANTING_BED, expected: PLANT_LIST_EXPECTED } });
    if ("refused" in spec) throw new Error(spec.refused);
    const grasses = Object.values(model.elements).filter((el) => el.kind === "part" && el.id.startsWith(`${PLANTING_BED}-ornamental-grass-r`));
    expect(spec.sections?.[0]?.rows.find((r) => r[0] === "MC")?.at(-1)).toBe(String(grasses.length));
    expect(spec.sections?.at(-1)?.rows.map((r) => r[1])).toEqual([`The list has 9 of MC. ${grasses.length} are placed.`]);
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    expect(sceneToSvg(buildSheetSceneFor(switched, SHEET, { projectName: "Showcase" }))).toContain("WHERE THEY STAND");
    expect(sheetProof(switched, SHEET).findings).toEqual([]);
  });
});
