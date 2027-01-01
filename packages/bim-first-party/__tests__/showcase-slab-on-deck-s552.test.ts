/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { buildSheetSceneFor, sceneToSvg } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { copyOfShowcase } from "../src/seed/showcase-copy";
import { SLAB_ON_DECK_SHEET } from "../src/seed/showcase-slab-on-deck";

installFirstPartyAddOns();

it("prints a slab note, a slab-on-deck note and a bare deck note on S-552", () => {
  const model = copyOfShowcase();
  const printed = withModelStatePacks(model, () => sceneToSvg(buildSheetSceneFor(model, SLAB_ON_DECK_SHEET, { projectName: "Showcase" })).replace(/<[^>]+>/g, " ").replace(/&quot;/g, `"`).replace(/\s+/g, " "));
  expect(model.elements["s552-slab-B"]!).not.toHaveProperty("classId", "struct.floor_deck");
  expect(printed).toMatch(/5" CONC SLAB REINF WITH #4 AT 12" OC EW TOP/);
  expect(printed).toMatch(/ON 1\.5VL 20 GA MTL DECK REF GENERAL NOTES ON SHT S0\.02 \(TOTAL SLAB THICKNESS = 5"\)/);
  expect(printed).toMatch(/1\.5B 22 GA MTL DECK/);
});
