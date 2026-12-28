/**
 * @jest-environment node
 *
 * The Showcase's view titles print in one text type, so editing it restyles the title under every view.
 */
import { buildSheetSceneFor, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { SHOWCASE_SHEET_SCRIPTING_SHEET_ID } from "../src/seed/showcase-sheet-scripting";

it("editing the Showcase's View title text type restyles the titles on its sheets", () => {
  const model = createShowcaseDemoModel("showcase-view-title-style");
  const title = (m: ModelState) => buildSheetSceneFor(m, SHOWCASE_SHEET_SCRIPTING_SHEET_ID, { projectName: "P" }).primitives
    .flatMap((p) => (p.kind === "text" && /^1 {2}/.test(p.text) ? [{ size: p.size, bold: p.bold, text: p.text }] : []));
  const [before] = title(model);
  expect(before).toMatchObject({ size: 3.5, bold: true });
  expect(before!.text).toBe(before!.text.toUpperCase());
  const edited = withUpgradePolicy(() => true, () => executeCommand(model, { type: "update_text_style", styleId: "txt-view-title", textSizeMm: 5, bold: false }));
  if (!edited.ok) throw new Error(edited.error.message);
  expect(title(edited.model)).toEqual([{ size: 5, bold: undefined, text: before!.text }]);
});
