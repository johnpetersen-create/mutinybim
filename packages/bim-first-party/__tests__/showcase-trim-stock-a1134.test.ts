// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, buildSheetSceneFor, findImpactedSheets, roomTrimTakeoff, sceneToSvg, sheetProof, type BimElement } from "@permitzip/bim-kernel";
import { trimStockSheetSpec, TRIM_STOCK_SHEET_ID } from "@permitzip/bim-pack-architecture";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { ROOM_TRIM_SIZES } from "../src/seed/showcase-room-trim";
import { showcaseTrimStock, TRIM_STOCK_BLOCK, TRIM_STOCK_ROOM, TRIM_STOCK_SHOWCASE_SHEET as SHEET } from "../src/seed/showcase-trim-stock";

describe("Showcase A-1134 trim to buy and cut", () => {
  const model = createShowcaseDemoModel();
  const options = (() => {
    const block = showcaseTrimStock().find((c) => c.type === "add_field_block" && c.itemId === TRIM_STOCK_BLOCK);
    if (block?.type !== "add_field_block" || !("calc" in block.block)) throw new Error("no block");
    return (block.block as { calc: { options: Record<string, unknown> } }).calc.options;
  })();
  const spec = trimStockSheetSpec(model, { subjectId: asElementId(TRIM_STOCK_ROOM), options });

  it("lists the same lengths A-103 measures, with every edge in it", () => {
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.template).toBe(TRIM_STOCK_SHEET_ID);
    expect(spec.inputs.find((i) => i.key === "left")).toMatchObject({ bind: { value: 0 } });
    const [room] = roomTrimTakeoff(model.elements, { spaceIds: [TRIM_STOCK_ROOM], ...ROOM_TRIM_SIZES }).rooms;
    for (const run of [room?.baseboard, room?.crown]) expect(run?.pieces.reduce((sum, p) => sum + p.lengthMm, 0)).toBeCloseTo(run?.netMm ?? NaN, 1);
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    expect(sceneToSvg(buildSheetSceneFor(switched, SHEET, { projectName: "Showcase" }))).toContain("219 C1");
    expect(sheetProof(switched, SHEET).findings).toEqual([]);
  });

  it("redraws when a door in one of its walls gets wider", () => {
    if ("refused" in spec) throw new Error(spec.refused);
    const door = (spec.reads ?? []).map((id) => model.elements[id]).find((el) => el?.kind === "opening" && el.openingType === "door") as BimElement & { width: number };
    const wider = { ...model, elements: { ...model.elements, [door.id]: { ...door, version: door.version + 1, width: door.width + 300 } as BimElement } };
    expect(findImpactedSheets(model, wider, undefined, { sheetId: SHEET }).map((s) => s.sheetId)).toEqual([SHEET]);
  });
});
