/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** A-1179 (#231): a note inside its typed limits, and one whose listing has too few hours for the wall. */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../src";
import { showcaseInUnits } from "../src/seed/showcase";
import { FIRESTOP_LISTING_SHEET, readShowcaseListings } from "../src/seed/showcase-firestop-listings";
import { withShowcaseFixture } from "../testing/showcase";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();

it("A-1179 prints both answers", () => {
  const model = showcase();
  const found = readShowcaseListings(model).hosts.flatMap((h) => h.crossings.flatMap((c) => (c.listing ? [[c.evidence, c.listing.match, c.listing.outside]] : [])));
  expect(found).toEqual(expect.arrayContaining([["Example note 1", "within", []], ["Example note 2", "outside", ["hours"]]]));
  const svg = sceneToSvg(buildSheetSceneFor(model, FIRESTOP_LISTING_SHEET, { projectName: "Showcase" }));
  const text = svg.replace(/\u00a0/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  for (const words of ["INSIDE THE LIMITS TYPED", "OUTSIDE: TOO FEW HOURS"]) expect(text).toContain(words);
  for (const units of ["imperial", "metric"] as const) expect(sheetProof(showcaseInUnits(model, units), FIRESTOP_LISTING_SHEET).findings).toEqual([]);
});
