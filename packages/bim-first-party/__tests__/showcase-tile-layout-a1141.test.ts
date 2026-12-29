// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { drawingCaps, buildSheetSceneFor, sceneToSvg, sheetProof, tileFaceOf, tileLayout } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { TILE, TILE_LAYOUT_FLOOR, TILE_LAYOUT_SHOWCASE_SHEET as SHEET } from "../src/seed/showcase-tile-layout";

describe("Showcase A-1141 tile layout", () => {
  const model = createShowcaseDemoModel();

  it("lays tile over the floor less its corner and opening", () => {
    const face = tileFaceOf(model.elements, TILE_LAYOUT_FLOOR);
    if ("refused" in face) throw new Error(face.refused);
    const { startXMm: x, startYMm: y, wastePct, ...pattern } = TILE;
    const t = tileLayout(face, { ...pattern, start: { x, y }, wasteRatio: wastePct / 100 });
    // 6.1 x 4.2 m, less a 2 x 1.2 m corner and a 0.6 m square opening.
    expect(t.surfaceM2).toBeCloseTo(25.62 - 2.4 - 0.36, 9);
    // 397 mm tile on a 400 mm grid is 98.5% tile. The rest is joints.
    expect(t.tileM2 / t.surfaceM2).toBeCloseTo((397 / 400) ** 2, 2);
    expect(t.needed).toBe(t.full + t.cut);
    // One row meets the opening with its whole depth 50 mm past a joint: 4000 - (350 + 9 x 400).
    expect(t).toMatchObject({ narrowCuts: 1, smallestCutMm: 50 });
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    const text = sceneToSvg(buildSheetSceneFor(switched, SHEET, { projectName: "Showcase" }));
    expect(text).toContain(drawingCaps("Whole tiles"));
    expect(sheetProof(switched, SHEET).findings).toEqual([]);
  });
});
