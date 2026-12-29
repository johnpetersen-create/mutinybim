// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { drawingCaps, buildSheetSceneFor, roomWallFinishes, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { measureIn } from "@permitzip/bim-units";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { showcaseWallPaint, WALL_PAINT_ROOMS, WALL_PAINT_SHEET } from "../src/seed/showcase-wall-paint";

describe("Showcase A-1116 wall paint", () => {
  const model = createShowcaseDemoModel();
  const t = showcaseWallPaint(model);

  it("paints the net area the wall finish takeoff measures, with each product's cans rounded once", () => {
    const rooms = roomWallFinishes(model, { spaceIds: WALL_PAINT_ROOMS }).rooms;
    const net = rooms.flatMap((r) => r.faces).reduce((sum, f) => sum + (f.netM2 ?? NaN), 0) / 0.09290304;
    expect(net).toBeGreaterThan(400);
    const [primer, paint] = t.products;
    expect(t.products).toHaveLength(2);
    expect(measureIn(primer!.requiredVolume!, "gal")).toBeCloseTo((net / 400) * 1.05, 9);
    expect(measureIn(paint!.requiredVolume!, "gal")).toBeCloseTo(((net * 2) / 350) * 1.1, 9);
    for (const p of [primer, paint]) expect(p?.containers?.count).toBe(Math.ceil(measureIn(p!.requiredVolume!, "gal")));
  });

  it.each(["imperial", "metric"] as const)("prints the note in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    const note = sceneToSvg(buildSheetSceneFor(switched, WALL_PAINT_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    const unit = units === "imperial" ? "gal" : "L";
    for (const p of t.products) expect(note).toContain(drawingCaps(`REQUIRED ${measureIn(p.requiredVolume!, unit).toFixed(2)} ${unit}`));
    expect(note).toContain("NOT PRODUCT DATA");
    expect(sheetProof(switched, WALL_PAINT_SHEET).findings).toEqual([]);
  });
});
