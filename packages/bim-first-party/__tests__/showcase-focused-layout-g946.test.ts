/** @jest-environment node */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { installFirstPartyAddOns } from "../src";
import { FOCUSED_LAYOUT_SHEET, showcaseFocusedLayout } from "../src/seed/showcase-focused-layout";

it("prints the Focused layout guide and a snapshot of the model's real trade counts", () => {
  installFirstPartyAddOns();
  const model = twoLevels();
  model.ok({ type: "create_element", kind: "wall", elementId: "sample", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } } });
  for (const command of showcaseFocusedLayout(model.head)) model.ok({ ...command });
  const options = { projectName: "Showcase" };
  const svg = sceneToSvg(buildSheetSceneFor(model.head, FOCUSED_LAYOUT_SHEET, options)).replace(/\u00a0/g, " ");
  expect(svg).toContain("Architecture");
  expect(svg).toContain("More tabs");
  expect(svg).toContain("Try Dark");
  expect(svg).toContain("Connect it to your models");
  expect(svg).toContain("checks.disciplinesInUse(ctx)");
  expect(sheetProof(model.head, FOCUSED_LAYOUT_SHEET, options).counts).toMatchObject({ collision: 0, unit_leak: 0, viewport_overhang: 0 });
});
