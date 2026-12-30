/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** E-943 (#228): the rooms and answers it prints. */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../src";
import { DETECTION_SHEET, showcaseDetectionReview } from "../src/seed/showcase-detection";
import { withShowcaseFixture } from "../testing/showcase";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();

it("E-943 prints each room's answer for smoke and CO", () => {
  const model = showcase();
  const answers = showcaseDetectionReview(model).requirements;
  expect(answers.map((a) => [a.spaceId, a.sense, a.status])).toEqual([["sp-104", "smoke", "as_stated"], ["sp-104", "co", "as_stated"], ["sp-103", "smoke", "unknown"], ["sp-103", "co", "not_as_stated"]]);
  const svg = sceneToSvg(buildSheetSceneFor(model, DETECTION_SHEET, { projectName: "Showcase" }));
  const text = svg.replace(/\u00a0/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  for (const words of ["NO LISTING STATED", "NO DEVICE FOR IT IN THE ROOM", "ISN'T A CODE RULE"]) expect(text).toContain(words);
  expect(sheetProof(model, DETECTION_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
});
