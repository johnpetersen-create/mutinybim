// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, buildSheetSceneFor, sceneToSvg, sheetDependsOn, sheetProof, type BimElement } from "@permitzip/bim-kernel";
import { roadJunctionReport, roadNetwork, roadReport } from "@permitzip/bim-pack-civil";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { ROAD_JUNCTION_SHOWCASE, orchardTreeSpots } from "../src/seed/showcase-road-junction";

describe("Showcase C-135 road junction", () => {
  const model = createShowcaseDemoModel();

  it("joins the two streets with nothing left to sort out", () => {
    const report = roadJunctionReport(model, ROAD_JUNCTION_SHOWCASE.junction);
    if ("refused" in report) throw new Error(report.refused);
    expect(report.problems).toEqual([]);
    // Drawn at 75 degrees, with its far end rounded to whole millimetres: 130 ft away, x = 54864 - 10255 and y 38274 below the street.
    expect(report.angleDeg).toBeCloseTo((Math.atan2(38274, 10255) * 180) / Math.PI, 3);
    expect(report.angleDeg).toBeCloseTo(75, 2);
    expect(report.throughStationMm).toBeCloseTo(120 * 304.8, 0);
    // The mouth, and a curb, verge and sidewalk round each corner.
    expect(report.parts).toHaveLength(7);
    for (const roadId of [ROAD_JUNCTION_SHOWCASE.through, ROAD_JUNCTION_SHOWCASE.side]) expect(roadReport(model, { roadId })).toMatchObject({ problems: [] });
    expect(roadNetwork(model).unjoined).toEqual([]);
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    const svg = sceneToSvg(buildSheetSceneFor(switched, ROAD_JUNCTION_SHOWCASE.sheet, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    expect(svg).toContain("MOUTH PAVING");
    expect(svg).toContain(units === "imperial" ? "STA 1+20" : "STA 0+036.576");
    expect(sheetProof(switched, ROAD_JUNCTION_SHOWCASE.sheet).findings).toEqual([]);
  });

  it("plants the verge by station, and leaves the junction's opening bare", () => {
    const spots = orchardTreeSpots(model);
    expect(spots.map((p) => p.stationMm / 304.8)).toEqual([30, 60, 90, 120, 150, 180, 210].map((s) => expect.closeTo(s, 6)));
    const open = spots.filter((p) => p.status === "in_junction");
    expect(open.length).toBeGreaterThan(0);
    const trees = Object.values(model.elements).filter((el) => el.id.startsWith("c135-tree-"));
    expect(trees).toHaveLength(spots.length - open.length);
  });

  it("watches both streets", () => {
    const watches = sheetDependsOn(model, ROAD_JUNCTION_SHOWCASE.sheet);
    const line = model.elements[asElementId("c135-mill-line")] as BimElement;
    expect(watches(line.id, line)).toBe(true);
  });
});
