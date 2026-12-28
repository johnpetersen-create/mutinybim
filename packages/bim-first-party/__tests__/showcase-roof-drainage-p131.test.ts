// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, findImpactedSheets, OPENING_SILL_KEY, sceneToSvg, sheetDependsOn, sheetProof, type BimElement } from "@permitzip/bim-kernel";
import { reviewRoofDrainage, type RoofDrainageReview } from "@permitzip/bim-pack-plumbing";
import { measureIn } from "@permitzip/bim-units";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { ROOF_DRAINAGE_ROOF, ROOF_DRAINAGE_SHOWCASE_SHEET as SHEET } from "../src/seed/showcase-roof-drainage";

describe("Showcase P-131 roof drainage", () => {
  const model = createShowcaseDemoModel();
  const review = (m = model) => reviewRoofDrainage(m, { roof: ROOF_DRAINAGE_ROOF, scuppers: ["scup-1"], rainfallInPerHr: 3 }) as RoofDrainageReview;

  it("finds RD-1 on the 28 × 22 ft roof and reads its scupper", () => {
    const r = review();
    expect(r.drains).toMatchObject([{ id: "rd-1", role: "primary", systemId: "sys-plumb-storm", flow: { kind: "flow_liquid" } }]);
    expect(measureIn(r.area, "ft2")).toBeCloseTo(616, 0);
    // The 3 ft square opening.
    expect(measureIn(r.openingArea, "ft2")).toBeCloseTo(9, 1);
    // The sill is known, but the recessed part does not establish the inlet.
    expect(r.overflows[0]!.standsAtDrain).toBeNull();
    expect(measureIn(r.overflows[0]!.deepest!, "in")).toBeCloseTo(2, 1);
    expect(r.problems.map((p) => p.problem)).toEqual(["inlet_unknown", "above_low_point"]);
  });

  it("clears when the drain moves to the low point", () => {
    const rd = model.elements["rd-1"] as BimElement & { position: { x: number; y: number } };
    // The middle of the low square round RTU-1 (44.5 to 48.5 ft, 11.5 to 17.5 ft).
    const x = rd.position.x + (46.5 - 35.25) * 304.8, y = rd.position.y + (14.5 - 25.2) * 304.8;
    const moved = { ...model, elements: { ...model.elements, "rd-1": { ...rd, offsetMm: 8 * 25.4, position: { ...rd.position, x, y } } as BimElement } };
    expect(review(moved).problems.map((p) => p.problem)).toEqual([]);
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    expect(sceneToSvg(buildSheetSceneFor(switched, SHEET, { projectName: "Showcase" }))).toContain("OFS-1");
    expect(sheetProof(switched, SHEET).findings).toEqual([]);
  });

  it("redraws when the drain's area, the scupper or the drains on the roof change", () => {
    const after = (id: string, change: Record<string, unknown>) => ({ ...model, elements: { ...model.elements, [id]: { ...(model.elements[id] as BimElement), ...change } as BimElement } });
    const rd = model.elements["rd-1"] as BimElement & { values: Record<string, unknown>; position: { x: number; y: number } };
    const redrawn = (m: typeof model) => findImpactedSheets(model, m, undefined, { sheetId: SHEET }).map((s) => s.sheetId);
    const typed = after("rd-1", { version: rd.version + 1, values: { ...rd.values, roof_area_sqft: 300 } });
    expect(review(typed).problems.map((p) => p.problem)).toContain("area_short");
    expect(redrawn(typed)).toEqual([SHEET]);
    const scupper = model.elements["scup-1"] as BimElement & { values: Record<string, unknown> };
    const raised = after("scup-1", { version: scupper.version + 1, values: { ...scupper.values, [OPENING_SILL_KEY]: 400 } });
    expect(measureIn(review(raised).overflows[0]!.deepest!, "in")).toBeGreaterThan(4);
    expect(redrawn(raised)).toEqual([SHEET]);
    // A drain the block has never read, on a sheet with no plan to show it.
    const { "vp-p131-plan": _plan, ...elements } = model.elements;
    Object.assign(elements, { [SHEET]: { ...model.elements[SHEET], viewIds: [] } });
    const alone = { ...model, elements };
    const watches = sheetDependsOn(alone, SHEET);
    const second = { ...rd, id: "rd-2", mark: "RD-2" } as BimElement;
    expect(watches("rd-2", second)).toBe(true);
    expect(watches("rd-2", { ...second, position: { ...rd.position, x: rd.position.x + 100 * 304.8 } } as BimElement)).toBe(false);
  });
});
