// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { drawingCaps, buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { measureIn } from "@permitzip/bim-units";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { COATING_NOTE, COATING_SHEET, showcaseCoating } from "../src/seed/showcase-coating-quantities";

describe("Showcase A-1115 coating quantities", () => {
  const model = createShowcaseDemoModel();
  const q = showcaseCoating(model);

  it("coats the two measured rooms from one container, where rounding each room would buy two", () => {
    const sqft = measureIn(q.area, "ft2");
    expect(sqft).toBeGreaterThan(400);
    expect(measureIn(q.requiredVolume, "gal")).toBeCloseTo((sqft * 2 * 1.1) / 250, 9);
    expect(q.areas).toHaveLength(2);
    expect(q.containers?.count).toBe(1);
  });

  it.each(["imperial", "metric"] as const)("prints the full note in %s without overlaps or unit leaks", (units) => {
    const switched = showcaseInUnits(model, units);
    const scene = buildSheetSceneFor(switched, COATING_SHEET, { projectName: "Showcase" });
    const note = sceneToSvg(scene).replace(/\u00a0/g, " ");
    const volume = units === "imperial" ? "gal" : "L";
    const area = units === "imperial" ? "ft2" : "m2";
    expect(JSON.stringify(switched.elements[COATING_NOTE])).toContain("EXAMPLE INPUTS, NOT PRODUCT DATA");
    expect(note).toContain(drawingCaps(`REQUIRED ${measureIn(q.requiredVolume, volume).toFixed(2)} ${volume}, NOT ROUNDED`));
    expect(note).toContain(drawingCaps(`${measureIn(q.area, area).toFixed(1)} ${units === "imperial" ? "sq ft" : "m²"}`));
    expect(note).toContain("BUY 1 CONTAINER");
    expect(note).toContain("EXAMPLE INPUTS, NOT PRODUCT DATA");
    expect(sheetProof(switched, COATING_SHEET).findings).toEqual([]);
  });
});
