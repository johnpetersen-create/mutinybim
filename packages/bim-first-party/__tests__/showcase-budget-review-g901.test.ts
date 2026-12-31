/**
 * @jest-environment node
 *
 * Sheet G-901 prices a pad footing with no thickness at an assumed one, and
 * says so. It shows what a price does with work it could leave out: a change
 * to pipe the book rates by its system is priced at that rate, with the tees
 * on it at a rate per fitting. A conduit bend with a cost code, which nothing
 * measures, is named as unpriced. So is a wall without the height its rate's
 * volume needs, beside one that is priced.
 */
import { buildSheetSceneFor, sceneToSvg } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed/showcase";

it("prices the cold-water main by its system's rate and its tees by count, and names the coded bend", () => {
  const model = createShowcaseDemoModel();
  const note = model.elements["note-g901-budget-review"];
  const text = note?.kind === "drawing_item" ? (note.block?.template ?? "") : "";
  // 5 ft x 5 ft x 18 in. is 1.389 yd3, at $685.00 a yard.
  expect(text).toContain("Price a 5 ft pad footing with no thickness 03 30 00 · $951.39, ASSUMED: no thickness stated, so 18 in. (457 mm) is assumed");
  // 4.313 m is 14.15 ft, at $34.00 a foot.
  expect(text).toMatch(/Remove cold-water main \(-14 ft of [^)]*\) · -\$481\.\d\d at the book's domestic cold water rate/);
  expect(text).toMatch(/The tees on that main go with it \([^)]*tee[^)]*\) · -\$\d+\.00 at \$45\.00 a fitting/);
  expect(text).toContain("Code one conduit bend 26 24 00 · UNPRICED: The takeoff has no quantity for this element, so no rate can price it");
  expect(text).toContain("Code two like walls 03 30 00, one with no height · ONE PRICED, ONE UNPRICED: The book's 03 30 00 rate is by volume; this element has no volume");
  const page = sceneToSvg(buildSheetSceneFor(model, "sheet-g901-budget-review", { projectName: "Showcase" }));
  // Sheets print in capitals by default.
  expect(page).toMatch(/assumed quantity example/i);
  expect(page).toMatch(/fitting example/i);
  expect(page).toMatch(/unmeasured item example/i);
  expect(page).toMatch(/missing measurement example/i);
});
