// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, buildSheetSceneFor, findImpactedSheets, sceneToSvg, sheetProof, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { ratedOpeningsSheetSpec } from "@permitzip/bim-pack-architecture";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { RATED_OPENINGS_SHOWCASE_OPTIONS as OPTIONS, RATED_OPENINGS_SHOWCASE_SHEET as SHEET } from "../src/seed/showcase-rated-openings";

describe("Showcase A-1136 openings in rated walls", () => {
  const model = createShowcaseDemoModel();
  const rows = (m: ModelState = model) => {
    const spec = ratedOpeningsSheetSpec(m, { subjectId: asElementId("L1"), options: OPTIONS });
    if ("refused" in spec) throw new Error(spec.refused);
    return Object.fromEntries((spec.sections?.[0]?.rows ?? []).map((r) => [r[0], r.at(-1)]));
  };

  it("finds six doors in 2-hour walls with no rating", () => {
    expect(rows()).toMatchObject({ D102: "Short", D103: "Short", DC5: "Short", DC6: "Short", DC7: "Short", DC8: "Short" });
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    expect(sceneToSvg(buildSheetSceneFor(switched, SHEET, { projectName: "Showcase" }))).toContain("D103");
    expect(sheetProof(switched, SHEET).findings).toEqual([]);
  });

  it("redraws when a door gets its rating", () => {
    const door = model.elements["d-dh-105"] as BimElement & { values?: object };
    const rated = { ...model, elements: { ...model.elements, "d-dh-105": { ...door, version: door.version + 1, values: { ...door.values, "arch.fire_rating": "90 min" } } as BimElement } };
    expect(rows(rated)).toMatchObject({ DC5: "Enough", DC6: "Short" });
    expect(findImpactedSheets(model, rated, undefined, { sheetId: SHEET }).map((s) => s.sheetId)).toEqual([SHEET]);
  });
});
