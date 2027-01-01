/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { buildSheetSceneFor, renderFieldBlock, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { RC_BEAM_SHOWCASE_BLOCK, RC_BEAM_SHOWCASE_SHEET } from "../src/seed/showcase-rc-beam";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-rc-beam");
}, 300_000);

describe("S-704 concrete beam stirrups", () => {
  it("prints not proven for the missing stirrups and never passes the beam", () => {
    const item = model.elements[RC_BEAM_SHOWCASE_BLOCK];
    if (item?.kind !== "drawing_item" || item.shape !== "field_block" || !item.block) throw new Error("Missing the S-704 block.");
    const lines = renderFieldBlock(model, item.block).text.split("\n").map((l) => l.split(" | "));
    // 0.75 x sqrt(4,000) x 14 x 21.5 / 1,000 = 14.28 kip, below Vu = 18.
    expect(lines.find((l) => l[0] === "Min stirrups (9.6.3.1)")).toEqual(["Min stirrups (9.6.3.1)", "Vu = 18.00 kip; no stirrups", "Needed above 14.28 kip", "n/a", "NOT PROVEN"]);
    expect(lines.find((l) => l[0] === "One-way shear strength")?.at(-1)).toBe("PASS");
    expect(lines.find((l) => l.includes("Minimum stirrups are missing (9.6.3.1)"))?.at(-1)).toBe("NOT PROVEN");
  });

  it("fits the sheet", () => {
    expect(model.elements[RC_BEAM_SHOWCASE_SHEET]).toMatchObject({ kind: "sheet", number: "S-704" });
    expect(sheetProof(model, RC_BEAM_SHOWCASE_SHEET).findings).toEqual([]);
    expect(sceneToSvg(buildSheetSceneFor(model, RC_BEAM_SHOWCASE_SHEET, { projectName: "Showcase" }))).toContain("NOT PROVEN");
  });
});
