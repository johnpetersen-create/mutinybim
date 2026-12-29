// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { drawingCaps, buildSheetSceneFor, executeCommand, sceneToSvg, sheetProof, withUpgradePolicy, type Command } from "@permitzip/bim-kernel";
import { FURNITURE_LIST_SHEET_ID, furnitureList, parseFurnitureLines } from "@permitzip/bim-pack-architecture";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { FURNITURE_LIST_OPTIONS, FURNITURE_LIST_SHOWCASE_SHEET as SHEET } from "../src/seed/showcase-furniture-list";

describe("Showcase A-1158 furniture list", () => {
  const model = createShowcaseDemoModel();

  it("finds the missing chair and the cabinet with no mark", () => {
    const read = furnitureList(model, { ids: FURNITURE_LIST_OPTIONS.ids.split(", "), expected: parseFurnitureLines(FURNITURE_LIST_OPTIONS.expected) ?? [] });
    if ("refused" in read) throw new Error(read.refused);
    expect(read.quantity).toBe(6);
    expect(read.problems.map((p) => p.problem).filter((p) => p !== "in_no_room")).toEqual(["no_mark", "counts_differ", "counts_differ"]);
  });

  it("counts the fourth C-1 only after adding its ID to the block and ignores a different chair", () => {
    let current = model;
    const edit = (command: Command) => {
      const result = withUpgradePolicy(() => true, () => executeCommand(current, command));
      if (!result.ok) throw new Error(result.error.message);
      current = result.model;
    };
    for (const [elementId, x] of [["sample-fourth", 433600], ["unrelated", 449000]] as const) {
      edit({
        type: "create_element", elementId, kind: "component", category: "furniture", label: "Meeting chair", levelId: "L1", typeId: "a1158-type-chair",
        placement: { kind: "point", position: { x, y: 562900 } }, size: { widthMm: 500, depthMm: 500, heightMm: 820 }, values: { mark: "C-1" },
      } as Command);
    }
    const sheet = () => sceneToSvg(buildSheetSceneFor(current, SHEET, { projectName: "Showcase" }));
    expect(sheet()).toContain(drawingCaps("The list has 4 of C-1"));
    edit({ type: "edit_field_block", itemId: "calc-a1158", calc: { template: FURNITURE_LIST_SHEET_ID,
      options: { ...FURNITURE_LIST_OPTIONS, ids: FURNITURE_LIST_OPTIONS.ids + ", sample-fourth" } } });
    const changed = sheet();
    expect(changed).not.toContain("The list has 4 of C-1");
    expect(changed).toContain(drawingCaps("The list has 2 of S-1"));
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    const scene = buildSheetSceneFor(switched, SHEET, { projectName: "MutinyBIM Showcase" });
    expect(scene.titleBlockFits?.some(fit => fit.field === "sheet_title")).not.toBe(true);
    expect(sceneToSvg(scene)).toContain(drawingCaps("The list has 4 of C-1"));
    expect(sheetProof(switched, SHEET).findings).toEqual([]);
  });
});
