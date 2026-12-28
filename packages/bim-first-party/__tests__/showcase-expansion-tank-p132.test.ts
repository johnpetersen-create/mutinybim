// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, findImpactedSheets, sceneToSvg, sheetProof, type BimElement } from "@permitzip/bim-kernel";
import { reviewExpansionTank, type ExpansionTankReview } from "@permitzip/bim-pack-plumbing";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { EXPANSION_TANK_SHOWCASE_SHEET as SHEET, EXPANSION_TANK_SHOWCASE_TANK as TANK } from "../src/seed/showcase-expansion-tank";

describe("Showcase P-132 expansion tank", () => {
  const model = createShowcaseDemoModel();
  const review = (more: object = {}, m = model) => reviewExpansionTank(m, { tank: TANK, coldF: 50, hotF: 140, maxPressurePsi: 125, ...more }) as ExpansionTankReview;

  it("follows the building's own pipe from ET-1 to its 50 gal heater", () => {
    const r = review();
    expect(r).toMatchObject({ mark: "ET-1", tankGal: 5, prechargePsi: 40, fillPressurePsi: 65, heaters: [{ id: "wh-1", storageGal: 50 }] });
    expect(r.pipes.map((p) => p.systemId)).toEqual(expect.arrayContaining(["sys-dhw"]));
    expect(r.problems.map((p) => p.problem)).toEqual(["charge_not_fill"]);
    expect(review({ prechargePsi: 65 }).problems).toEqual([]);
    expect(review({ prechargePsi: 65 }).requiredAsChargedGal!).toBeLessThan(r.requiredAsChargedGal!);
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    expect(sceneToSvg(buildSheetSceneFor(switched, SHEET, { projectName: "Showcase" }))).toContain("ET-1");
    expect(sheetProof(switched, SHEET).findings).toEqual([]);
  });

  it("redraws when the tank, the hot pipe or the cold pressure changes", () => {
    const after = (id: string, change: Record<string, unknown>) => ({ ...model, elements: { ...model.elements, [id]: { ...(model.elements[id] as BimElement), ...change } as BimElement } });
    const redrawn = (m: typeof model) => findImpactedSheets(model, m, undefined, { sheetId: SHEET }).map((s) => s.sheetId);
    const tank = model.elements[TANK] as BimElement & { values: Record<string, unknown> };
    expect(redrawn(after(TANK, { version: tank.version + 1, values: { ...tank.values, volume_gal: 2 } }))).toEqual([SHEET]);
    const cold = model.elements["sys-dcw"] as BimElement & { design: { pipe: object } };
    const higher = after("sys-dcw", { version: cold.version + 1, design: { ...cold.design, pipe: { ...cold.design.pipe, supplyPressurePsi: 80 } } });
    expect(review({}, higher).fillPressurePsi).toBe(80);
    expect(redrawn(higher)).toEqual([SHEET]);
    // Hot pipe on another floor, far from the plan on this sheet.
    const far = Object.values(model.elements).find((e) => e.kind === "run_segment" && e.systemId === "sys-dhw" && e.start.z > 4000 && e.size.shape === "pipe") as BimElement & { size: object };
    const wider = after(far.id, { version: far.version + 1, size: { ...far.size, nominalMm: 101.6 } });
    expect(review({}, wider).heatedGal!).toBeGreaterThan(review().heatedGal!);
    expect(redrawn(wider)).toEqual([SHEET]);
  });
});
