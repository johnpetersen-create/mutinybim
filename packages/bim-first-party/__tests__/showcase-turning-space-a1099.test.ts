// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { planObstaclesInBand, pointOutlineDistance, sheetProof } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { TURNING_SPACE_NOTE, TURNING_SPACE_PLAN, showcaseTurningSpaces } from "../src/seed/showcase-turning-space";

describe("Showcase A-1099 turning space", () => {
  const model = createShowcaseDemoModel();

  it("finds a circle that fits in 201 and proves none does in 202, clear of everything read", () => {
    const [conference, restroom] = showcaseTurningSpaces(model);
    expect(conference).toMatchObject({ spaceId: "sp-201", result: "fits", unread: [] });
    expect(restroom).toMatchObject({ spaceId: "sp-202", result: "too_small", unread: [] });
    const read = planObstaclesInBand(model, "L2", { bottomMm: 50, topMm: 2000 });
    for (const r of [conference, restroom]) {
      const centre = r?.centre;
      if (!r || !centre) throw new Error("no circle");
      expect(Math.min(...read.obstacles.map((o) => pointOutlineDistance(centre, o.outline)))).toBeGreaterThanOrEqual(r.diameterMm.found / 2 - 0.01);
    }
  });

  it("draws and notes the circles the finished model gives", () => {
    const note = JSON.stringify(model.elements[TURNING_SPACE_NOTE]);
    for (const r of showcaseTurningSpaces(model)) {
      expect(note).toContain(`Largest circle ${Math.floor(r.diameterMm.found)} mm`);
      expect(model.elements[`a1099-turning-${r.spaceId}`]).toMatchObject({ kind: "drawing_item", ownerId: TURNING_SPACE_PLAN });
    }
  });

  it.each(["imperial", "metric"] as const)("keeps A-1099 legible in %s units", (units) => {
    expect(sheetProof(showcaseInUnits(model, units), "sheet-a1099-path-of-travel", { projectName: "MutinyBIM Showcase" }).findings).toEqual([]);
  });
});
