/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** A-1176 (#215) prints finish recipes on a wall and a terrace, as the read gives them. */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../src";
import { FINISH_ASSEMBLY_SHEET, readShowcaseFinishes } from "../src/seed/showcase-finish-assembly";
import { withShowcaseFixture } from "../testing/showcase";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();

it("A-1176 prints what the recipes give", () => {
  const model = showcase();
  const got = readShowcaseFinishes(model);
  expect(got.notMeasured).toEqual([]);
  expect(got.purchases.map((p) => p.component)).toEqual(["board", "bead", "primer", "tile", "mortar", "joint"]);
  for (const p of got.purchases) expect(p.installed).toBeGreaterThan(0);
  const svg = sceneToSvg(buildSheetSceneFor(model, FINISH_ASSEMBLY_SHEET, { projectName: "Showcase" }));
  const text = svg.replace(/\u00a0/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  for (const words of ["Terrace tile, revision B", `${got.purchases[0]?.packages} sheets with waste`, "Nobody has said what a package covers"]) expect(text.toLowerCase()).toContain(words.toLowerCase());
  expect(sheetProof(model, FINISH_ASSEMBLY_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
});
