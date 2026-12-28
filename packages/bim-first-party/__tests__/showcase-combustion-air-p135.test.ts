// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, buildSheetSceneFor, findImpactedSheets, sceneToSvg, sheetProof, type BimElement, type ModelState, type PartInstance } from "@permitzip/bim-kernel";
import { combustionAirSpec } from "@permitzip/bim-pack-plumbing";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { COMBUSTION_AIR_SHOWCASE_HEATER as HEATER, COMBUSTION_AIR_SHOWCASE_OPTIONS as OPTIONS, COMBUSTION_AIR_SHOWCASE_SHEET as SHEET, COMBUSTION_AIR_SHOWCASE_SPACE as SPACE } from "../src/seed/showcase-combustion-air";

describe("Showcase P-135 combustion air", () => {
  const model = createShowcaseDemoModel();
  const air = (m: ModelState = model) => {
    const spec = combustionAirSpec(m, { subjectId: asElementId(SPACE), options: OPTIONS });
    if ("refused" in spec) throw new Error(spec.refused);
    return spec.sections?.map((s) => s.rows.map((r) => r.at(-1)));
  };
  const redraws = (after: ModelState) => findImpactedSheets(model, after, undefined, { sheetId: SHEET }).map((s) => s.sheetId);

  it("finds the building's one gas appliance and the pipe that brings its air", () => {
    expect(air()).toEqual([["its own pipe"]]);
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    expect(sceneToSvg(buildSheetSceneFor(switched, SHEET, { projectName: "Showcase" }))).toContain("WH-2");
    expect(sheetProof(switched, SHEET).findings).toEqual([]);
  });

  it("counts the heater, and redraws, once its air pipe is off", () => {
    const heater = model.elements[HEATER] as PartInstance;
    const { intake: _intake, ...links } = heater.links ?? {};
    const off = { ...model, elements: { ...model.elements, [HEATER]: { ...heater, version: heater.version + 1, links } as BimElement } };
    expect(air(off)?.slice(0, 2)).toEqual([["the room"], ["Short", "Short"]]);
    expect(redraws(off)).toEqual([SHEET]);
  });
});
