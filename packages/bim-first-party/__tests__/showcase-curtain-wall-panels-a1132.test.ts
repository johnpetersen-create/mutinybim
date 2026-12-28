// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, findImpactedSheets, sceneToSvg, sheetProof, type BimElement } from "@permitzip/bim-kernel";
import { curtainWallPanels } from "@permitzip/bim-pack-architecture";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { PANEL_SCHEDULE_SHEET, PANEL_SCHEDULE_WALL } from "../src/seed/showcase-curtain-wall-panels";

describe("Showcase A-1132 storefront panes", () => {
  const model = createShowcaseDemoModel();

  it.each(["imperial", "metric"] as const)("prints every size in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    const t = curtainWallPanels(switched.elements, switched.elements[PANEL_SCHEDULE_WALL] as BimElement);
    if ("problem" in t) throw new Error(t.problem);
    const text = sceneToSvg(buildSheetSceneFor(switched, PANEL_SCHEDULE_SHEET, { projectName: "Showcase" }));
    for (const s of t.sizes) expect(text).toContain(`>${s.mark}<`);
    expect(t.panels.reduce((sum, p) => sum + p.widthMm * p.heightMm, 0) / 1e6).toBeCloseTo(t.clearAreaM2, 9);
    expect(sheetProof(switched, PANEL_SCHEDULE_SHEET).findings).toEqual([]);
  });

  it("redraws when the wall's type moves a mullion", () => {
    const wall = model.elements[PANEL_SCHEDULE_WALL] as BimElement & { typeId: string };
    const type = model.elements[wall.typeId] as BimElement & { values: Record<string, unknown> };
    const moved = { ...model, elements: { ...model.elements, [type.id]: { ...type, version: type.version + 1, values: { ...type.values, "architecture.mullion_width": 60 } } as BimElement } };
    expect(findImpactedSheets(model, moved, undefined, { sheetId: PANEL_SCHEDULE_SHEET }).map((s) => s.sheetId)).toEqual([PANEL_SCHEDULE_SHEET]);
  });
});
