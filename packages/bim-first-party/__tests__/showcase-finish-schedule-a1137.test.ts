// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { drawingCaps, asElementId, buildSheetSceneFor, sceneToSvg, sheetDependsOn, sheetProof, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { roomFinishesSheetSpec } from "@permitzip/bim-pack-architecture";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { FINISH_SCHEDULE_SHOWCASE_OPTIONS as OPTIONS, FINISH_SCHEDULE_SHOWCASE_SHEET as SHEET } from "../src/seed/showcase-finish-schedule";

describe("Showcase A-1137 room finish schedule", () => {
  const model = createShowcaseDemoModel();
  const rows = (m: ModelState = model) => {
    const spec = roomFinishesSheetSpec(m, { subjectId: asElementId("L1"), options: OPTIONS });
    if ("refused" in spec) throw new Error(spec.refused);
    return Object.fromEntries((spec.sections?.[0]?.rows ?? []).map((r) => [r[0], r]));
  };

  it("reads the building's own rooms", () => {
    const found = rows();
    expect(Object.keys(found)).toEqual(["101", "102", "103", "104", "219A", "219B"]);
    expect(found["103"]?.[2]).toMatch(/^Honed Terrazzo Floor/);
    expect(found["219B"]?.[3]).toMatch(/^Concrete Masonry \(CMU\) .*; Charcoal Matte Metal Cladding/);
    expect(found["101"]?.[4]).toBe("Not drawn");
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    expect(sceneToSvg(buildSheetSceneFor(switched, SHEET, { projectName: "Showcase" }))).toContain(drawingCaps("Terrazzo"));
    expect(sheetProof(switched, SHEET).findings).toEqual([]);
  });

  it("follows a new finish and watches for one drawn later", () => {
    const slab = model.elements["slab-l1-main"] as BimElement & { values?: object };
    const oak = { ...model, elements: { ...model.elements, "slab-l1-main": { ...slab, version: slab.version + 1, values: { ...slab.values, "material.id": "architecture.wood_oak" } } as BimElement } };
    expect(rows(oak)["103"]?.[2]).toMatch(/^Oak Wood/);
    const watches = sheetDependsOn(model, SHEET);
    expect(watches("slab-l1-main", slab)).toBe(true);
    const sample = model.elements["studio-finish-sample"] as BimElement;
    expect(watches("later", { ...sample, id: asElementId("later") })).toBe(true);
  });
});
