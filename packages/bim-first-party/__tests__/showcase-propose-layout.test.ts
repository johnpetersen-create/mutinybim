/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** A-1177 (#262): the pieces drawn are the ones proposed, and a second look keeps them all. */
import { buildSheetSceneFor, executeCommand, sceneToSvg, sheetProof, type Command, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../src";
import { showcaseInUnits } from "../src/seed/showcase";
import { PROPOSE_LAYOUT, readShowcaseLayout } from "../src/seed/showcase-propose-layout";
import { withShowcaseFixture } from "../testing/showcase";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();
const run = (model: ModelState, commands: readonly Command[]): ModelState => commands.reduce((m, command) => {
  const done = executeCommand(m, command);
  if (!done.ok) throw new Error(done.error.message);
  return done.model;
}, model);

it("A-1177 shows the pieces where they were proposed", () => {
  const model = showcase();
  const again = readShowcaseLayout(model, run);
  expect(again.problems).toEqual([]);
  expect(again.pieces.map((p) => p.state)).toEqual(["kept", "kept", "kept", "kept", "kept"]);
  expect(model.elements[PROPOSE_LAYOUT.spaceId]).toBeUndefined();
  const svg = sceneToSvg(buildSheetSceneFor(model, PROPOSE_LAYOUT.sheetId, { projectName: "Showcase" }));
  const text = svg.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  for (const words of ["PLACES TRIED", "FILE CABINET"]) expect(text).toContain(words);
  for (const units of ["imperial", "metric"] as const) expect(sheetProof(showcaseInUnits(model, units), PROPOSE_LAYOUT.sheetId).findings).toEqual([]);
});
