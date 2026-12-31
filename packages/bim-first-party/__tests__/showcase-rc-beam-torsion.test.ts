/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { buildSheetSceneFor, renderFieldBlock, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { RC_BEAM_TORSION_SHOWCASE_BLOCK, RC_BEAM_TORSION_SHOWCASE_SHEET } from "../src/seed/showcase-rc-beam-torsion";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-rc-beam-torsion");
}, 300_000);

describe("S-705 concrete beam torsion", () => {
  it("checks the web alone and says the thin flange was left out", () => {
    const item = model.elements[RC_BEAM_TORSION_SHOWCASE_BLOCK];
    if (item?.kind !== "drawing_item" || item.shape !== "field_block" || !item.block) throw new Error("Missing the S-705 block.");
    const { text } = renderFieldBlock(model, item.block);
    expect(text).toContain("flange left out (9.2.4.4)");
    // Web alone: 0.75 x 4 x sqrt(4,000) x 288^2 / 72 / 12,000 = 18.21 kip-ft.
    expect(text).toContain("18.21");
  });

  it("fits the sheet", () => {
    expect(model.elements[RC_BEAM_TORSION_SHOWCASE_SHEET]).toMatchObject({ kind: "sheet", number: "S-705" });
    expect(sheetProof(model, RC_BEAM_TORSION_SHOWCASE_SHEET).findings).toEqual([]);
    expect(sceneToSvg(buildSheetSceneFor(model, RC_BEAM_TORSION_SHOWCASE_SHEET, { projectName: "Showcase" })).toUpperCase()).toContain("LEFT OUT");
  });
});
