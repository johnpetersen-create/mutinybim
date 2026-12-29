// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, buildSheetSceneFor, sceneToSvg, sheetDependsOn, sheetProof, type BimElement } from "@permitzip/bim-kernel";
import { poolReport } from "@permitzip/bim-pack-civil";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { POOL_SHOWCASE } from "../src/seed/showcase-pool";

describe("Showcase C-136 pool", () => {
  const model = createShowcaseDemoModel();

  it("lays out seven parts with nothing left to sort out", () => {
    const report = poolReport(model, POOL_SHOWCASE.pool);
    if ("refused" in report) throw new Error(report.refused);
    expect(report.parts).toHaveLength(7);
    expect(report.problems).toEqual([]);
    // 40 x 20 ft with two 5 ft corners: 789.3 sq ft.
    expect(report.waterAreaM2 / 0.09290304).toBeCloseTo(800 - 2 * (1 - Math.PI / 4) * 25, 0);
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    const svg = sceneToSvg(buildSheetSceneFor(switched, POOL_SHOWCASE.sheet, { projectName: "Showcase" }));
    // Title block, section cut on the plan, and return reference under the section.
    expect(svg.match(/>C-\d+</g)).toEqual([">C-136<", ">C-136<", ">C-136<"]);
    expect(svg).toContain("SUN LEDGE");
    expect(svg).toContain(units === "imperial" ? "31,243 US gal" : "m³");
    expect(sheetProof(switched, POOL_SHOWCASE.sheet).findings).toEqual([]);
  });

  it("watches the pool and parts added later", () => {
    const watches = sheetDependsOn(model, POOL_SHOWCASE.sheet);
    const pool = model.elements[asElementId(POOL_SHOWCASE.pool)] as BimElement, part = model.elements[asElementId(`${POOL_SHOWCASE.pool}-f1`)] as BimElement;
    expect(watches(pool.id, pool)).toBe(true);
    expect(watches("later", { ...part, id: asElementId("later") })).toBe(true);
  });
});
