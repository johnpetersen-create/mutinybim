// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { drawingCaps, asElementId, buildSheetSceneFor, sceneToSvg, sheetDependsOn, sheetProof, type BimElement } from "@permitzip/bim-kernel";
import { roadReport } from "@permitzip/bim-pack-civil";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { ROAD_SHOWCASE } from "../src/seed/showcase-road";

describe("Showcase C-123 road", () => {
  const model = createShowcaseDemoModel();

  it("lays ten strips with nothing left to sort out", () => {
    const report = roadReport(model, { roadId: ROAD_SHOWCASE.road, stationsMm: [ROAD_SHOWCASE.station] });
    if ("refused" in report) throw new Error(report.refused);
    expect(report.strips).toHaveLength(10);
    expect(report.problems).toEqual([]);
    // 200 ft + a quarter of a 120 ft circle + 80 ft.
    expect(report.lengthM).toBeCloseTo((280 + 60 * Math.PI) * 0.3048, 3);
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    const svg = sceneToSvg(buildSheetSceneFor(switched, ROAD_SHOWCASE.sheet, { projectName: "Showcase" }));
    expect(svg).toContain(drawingCaps("Sidewalk, left"));
    expect(svg.toUpperCase()).toContain(units === "imperial" ? "SECTION AT STA 1+50" : "SECTION AT STA 0+045.720");
    expect(sheetProof(switched, ROAD_SHOWCASE.sheet).findings).toEqual([]);
  });

  it("watches the centreline and strips laid later", () => {
    const watches = sheetDependsOn(model, ROAD_SHOWCASE.sheet);
    const line = model.elements[asElementId(ROAD_SHOWCASE.alignment)] as BimElement;
    const strip = model.elements[asElementId(`${ROAD_SHOWCASE.road}-l1`)] as BimElement;
    expect(watches(line.id, line)).toBe(true);
    expect(watches("later", { ...strip, id: asElementId("later") })).toBe(true);
  });
});
