/**
 * @jest-environment node
 *
 * Sheet G-901 shows what a price does with work it could leave out: a change
 * to pipe the book rates by its system is priced at that rate, and a fitting
 * with a cost code, which nothing measures, is named as unpriced.
 */
import { buildSheetSceneFor, sceneToSvg } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed/showcase";

it("prices the cold-water main by its system's rate and names the coded fitting", () => {
  const model = createShowcaseDemoModel();
  const note = model.elements["note-g901-budget-review"];
  const text = note?.kind === "drawing_item" ? (note.block?.template ?? "") : "";
  // 4.313 m is 14.15 ft, at $34.00 a foot.
  expect(text).toMatch(/Remove cold-water main \(-14 ft of [^)]*\) · -\$481\.\d\d at the book's domestic cold water rate/);
  expect(text).toContain("Code one cold-water fitting 22 30 00 · UNPRICED: The takeoff has no quantity for this element, so no rate can price it");
  const page = sceneToSvg(buildSheetSceneFor(model, "sheet-g901-budget-review", { projectName: "Showcase" }));
  // Sheets print in capitals by default.
  expect(page).toMatch(/unmeasured item example/i);
});
