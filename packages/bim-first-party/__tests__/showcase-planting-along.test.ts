/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** C-142 (#218): plants beside a walk. */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../src";
import { PLANTING_ALONG_SHEET } from "../src/seed/showcase-planting-along";
import { withShowcaseFixture } from "../testing/showcase";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();

it("C-142 draws both rows and states what it left empty", () => {
  const model = showcase();
  const rows = Object.values(model.elements).filter((el) => el.kind === "part" && /^c142-(left|right)-\d+$/.test(el.id));
  const svg = sceneToSvg(buildSheetSceneFor(model, PLANTING_ALONG_SHEET, { projectName: "Showcase" }));
  const text = svg.replace(/\u00a0/g, " ").replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/\s+/g, " ");
  expect(rows.length).toBeGreaterThan(12);
  for (const words of [`${rows.length} PLACES, 8'-0" APART`, "LEFT EMPTY WHERE THE BEND", "1.33 cu yd"]) expect(text).toContain(words);
  expect(sheetProof(model, PLANTING_ALONG_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
});
