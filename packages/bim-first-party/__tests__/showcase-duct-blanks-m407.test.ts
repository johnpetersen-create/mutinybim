// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * M-407: a supply duct laid flat, with its cut list and what has no blank,
 * drawn live from the duct.
 */
import { drawingCaps, buildSheetSceneFor, executeCommand, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../src";
import { createShowcaseDemoModel } from "../src/seed";
import { DUCT_BLANKS_SHEET, ROUND_BLANKS_SHEET } from "../src/seed/showcase-duct-blanks";

describe("Showcase M-407 duct cut list", () => {
  installFirstPartyAddOns();
  const model = createShowcaseDemoModel("m407");
  const textOf = (m: ModelState): string => sceneToSvg(buildSheetSceneFor(m, DUCT_BLANKS_SHEET, { projectName: "Showcase" })).replace(/<[^>]+>/g, " ").replace(/&apos;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/[\s\u00a0]+/g, " ");

  it("prints each blank, the shop's sizes and what isn't laid out, and fits the sheet", () => {
    const text = textOf(model);
    for (const words of ["DUCT CUT LIST / Supply SA-7", "24 ga G90", "Seam: Pittsburgh", "SA7-S1", "SA7-T1-A", "Transition, top and bottom", "NO BLANK", "isn't laid out yet. Cut it in the shop.", "no bend deduction", "not machine code"]) expect(text).toContain(drawingCaps(words));
    expect(sheetProof(model, DUCT_BLANKS_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
  });

  it.each([
    ["imperial", '47.2441"', '11.8386"'],
    ["metric", "1 200 mm", "300.7 mm"],
  ] as const)("prints the rolled joint limits and neutral diameter in %s units", (unitSystem, width, diameter) => {
    const live = { ...model, settings: { ...model.settings, unitSystem } };
    const scene = buildSheetSceneFor(live, ROUND_BLANKS_SHEET, { projectName: "Showcase" });
    const words = sceneToSvg(scene).replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/[\s\u00a0]+/g, " ");
    for (const text of ["RS-R1", "RS-R2", "Round joint", "Separate sleeve", "inside diameter", width + " maximum blank width", "longitudinal seam", "Neutral diameter " + diameter])
      expect(words).toContain(drawingCaps(text));
    expect(sheetProof(live, ROUND_BLANKS_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
  });

  it("keeps the supplied stock thickness in the model units", () => {
    expect(textOf(model)).toContain('0.0276" THICK');
    expect(textOf({ ...model, settings: { ...model.settings, unitSystem: "metric" } })).toContain(drawingCaps("0.70104 mm THICK"));
  });

  it("follows the duct when its size changes", () => {
    const r = executeCommand(model, { type: "resize_stretch", idPrefix: "m407-r", segmentIds: ["m407-b-s1"], size: { shape: "rect", width: 355.6, height: 304.8 } });
    if (!r.ok) throw new Error(r.error.message);
    expect(textOf(model)).toContain('24"X12" TO 16"X12"');
    expect(textOf(r.model)).toContain('24"X12" TO 14"X12"');
  });
});
