// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * M-407: a supply duct laid flat, with its cut list and what has no blank,
 * drawn live from the duct.
 */
import { buildSheetSceneFor, executeCommand, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../src";
import { createShowcaseDemoModel } from "../src/seed";
import { DUCT_BLANKS_SHEET } from "../src/seed/showcase-duct-blanks";

describe("Showcase M-407 duct cut list", () => {
  installFirstPartyAddOns();
  const model = createShowcaseDemoModel("m407");
  const textOf = (m: ModelState): string => sceneToSvg(buildSheetSceneFor(m, DUCT_BLANKS_SHEET, { projectName: "Showcase" })).replace(/<[^>]+>/g, " ").replace(/&apos;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/[\s\u00a0]+/g, " ");

  it("prints each blank, the shop's sizes and what isn't laid out, and fits the sheet", () => {
    const text = textOf(model);
    for (const words of ["DUCT CUT LIST / Supply SA-7", "24 ga G90", "Seam: Pittsburgh", "SA7-S1", "SA7-T1-A", "Transition, top and bottom", "NO BLANK", "isn't laid out yet. Cut it in the shop.", "no bend deduction", "not machine code"]) expect(text).toContain(words);
    expect(sheetProof(model, DUCT_BLANKS_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
  });

  it("keeps the supplied stock thickness in the model units", () => {
    expect(textOf(model)).toContain('0.0276" thick');
    expect(textOf({ ...model, settings: { ...model.settings, unitSystem: "metric" } })).toContain("0.70104 mm thick");
  });

  it("follows the duct when its size changes", () => {
    const r = executeCommand(model, { type: "resize_stretch", idPrefix: "m407-r", segmentIds: ["m407-b-s1"], size: { shape: "rect", width: 355.6, height: 304.8 } });
    if (!r.ok) throw new Error(r.error.message);
    expect(textOf(model)).toContain('24"x12" to 16"x12"');
    expect(textOf(r.model)).toContain('24"x12" to 14"x12"');
  });
});
