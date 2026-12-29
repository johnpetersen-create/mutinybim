// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { drawingCaps, asElementId, buildSheetSceneFor, sceneToSvg, sheetDependsOn, sheetProof, type BimElement } from "@permitzip/bim-kernel";
import { cutFillBetween, decodeGradingRecord, roadGroundReport } from "@permitzip/bim-pack-civil";
import { to } from "@permitzip/bim-units";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { ROAD_GRADING_SHOWCASE as IDS, ROAD_GRADING_SLOPES } from "../src/seed/showcase-road-grading";

describe("Showcase C-131 road cut and fill", () => {
  const model = createShowcaseDemoModel();

  it("agrees with the triangles of the two surfaces", () => {
    const read = roadGroundReport(model, { roadId: IDS.road, groundId: IDS.ground, everyMm: 50 * 304.8, slopes: ROAD_GRADING_SLOPES });
    if ("refused" in read) throw new Error(read.refused);
    expect(read).toMatchObject({ notCompared: [], surfaces: [{ surfaceId: IDS.graded, fits: true }] });
    const [ground, graded] = [IDS.ground, IDS.graded].map((id) => { const el = model.elements[asElementId(id)]; const d = el && decodeGradingRecord(el); if (!d?.ok) throw new Error(`${id} doesn't read`); return d.surface; });
    if (!ground || !graded) throw new Error("no surfaces");
    const { cut, fill } = cutFillBetween(ground, graded);
    // The surface is straight between sections 50 ft apart; the report works on close ones.
    expect(Math.abs((read.cutM3 ?? 0) / to(cut, "m3") - 1)).toBeLessThan(0.02);
    expect(Math.abs((read.fillM3 ?? 0) / to(fill, "m3") - 1)).toBeLessThan(0.02);
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    const svg = sceneToSvg(buildSheetSceneFor(switched, IDS.sheet, { projectName: "Showcase" }));
    expect(svg).toContain(drawingCaps("Hill Street subgrade"));
    expect(sheetProof(switched, IDS.sheet).findings).toEqual([]);
  });

  it("watches the ground", () => {
    const ground = model.elements[asElementId(IDS.ground)] as BimElement;
    expect(sheetDependsOn(model, IDS.sheet)(ground.id, ground)).toBe(true);
  });
});
