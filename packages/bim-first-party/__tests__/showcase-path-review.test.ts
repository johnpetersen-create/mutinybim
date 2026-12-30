/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** C-149 (#219) prints two walks against the ground, as the read gives them. */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../src";
import { PATH_REVIEW_SHEET, readShowcasePaths } from "../src/seed/showcase-path-review";
import { showcaseInUnits } from "../src/seed/showcase";
import { withShowcaseFixture } from "../testing/showcase";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();

it.each(["imperial", "metric"] as const)("C-149 prints what the read gives in %s", (units) => {
  const model = showcaseInUnits(showcase(), units);
  const got = readShowcasePaths(model);
  // The ground is level, then rises 0.8 m in 10 m. The branch is 1.5 m wide and 2 m of it is bare.
  expect(got.legs.map((l) => [l.path, l.running?.pct, l.cross?.pct, l.status, l.notPavedMm2])).toEqual([
    ["Main walk", 0, 0, "within_limits", 0], ["Main walk", 8, 0, "over_a_limit", 0], ["Branch", 0, 0, "within_limits", 3e6]]);
  expect(got.groups).toEqual([["Main walk", "Branch"]]);
  const svg = sceneToSvg(buildSheetSceneFor(model, PATH_REVIEW_SHEET, { projectName: "Showcase" }));
  const text = svg.replace(/\u00a0/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  for (const words of ["8% ALONG", "OVER A LIMIT", "HAS NO PAVING", "ACCESSIBILITY FINDING"]) expect(text).toContain(words);
  expect(text).toContain(units === "imperial" ? "32.3 sq ft" : "3.0 m²");
  expect(sheetProof(model, PATH_REVIEW_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
});

it("will not use deleted ground or paving from the previous model", () => {
  const model = showcase();
  for (const id of ["gs-c149-ground", "slab-c149-main"]) {
    const el = model.elements[id];
    if (!el) throw new Error(`Missing ${id}`);
    const gone = { ...el, deleted: true };
    const edited = { ...model, elements: { ...model.elements, [id]: gone } };
    expect(() => readShowcasePaths(edited)).toThrow(/isn't a (grading surface|slab)/);
  }
});
