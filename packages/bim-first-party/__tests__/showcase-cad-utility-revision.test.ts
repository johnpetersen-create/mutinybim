/**
 * @jest-environment node
 *
 * Showcase sheet C-303 (#2385): two hidden synthetic DXF survey revisions of the C-303 sewer, the second drawn from the
 * downstream end and 40 mm lower there. The note quotes civil.cad_utility_revision between them, read from the model.
 */
import { buildSheetSceneFor, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import {
  CAD_REVISION_AFTER, CAD_REVISION_BEFORE, CAD_REVISION_DROP_MM, CAD_REVISION_NOTE, cadRevisionRead,
} from "../src/seed/showcase-cad-utility-revision";
import { PIPE_GROUND_SHEET } from "../src/seed/showcase-pipe-ground";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-cad-revision");
}, 300_000);

describe("Showcase C-303: a revised survey of the sewer", () => {
  it("links both revisions hidden, in metres, on Level 1", () => {
    for (const id of [CAD_REVISION_BEFORE, CAD_REVISION_AFTER]) {
      const u = model.elements[id];
      if (u?.kind !== "drawing_underlay") throw new Error(`${id} missing`);
      expect(u.hidden).toBe(true);
      expect(u.calibration?.mmPerUnit).toBe(1000);
      expect(u.vectors?.segments3d?.length).toBeGreaterThan(0);
    }
  });

  it("reads the sewer in both: A on the saved pipe, B turned round and 40 mm lower downstream", () => {
    const { row, before, after, shift } = cadRevisionRead(model);
    expect(row.saved.invertBasis).toBe("pipe_geometry");
    expect(before.reversed).toBe(false);
    expect(after.reversed).toBe(true);
    for (const v of before.invertShiftMm) expect(Math.abs(v)).toBeLessThanOrEqual(0.5);
    expect(shift).toEqual([0, -CAD_REVISION_DROP_MM]);
    expect(after.planShiftMm).toEqual([0, 0]);
    expect(after.slope).toBeLessThan(row.saved.slope);
    expect(after.endCoverMm.every((c) => c !== null && c > 1000)).toBe(true);
  });

  it("prints the note on C-303 with the read's numbers, and the sheet stays clean", () => {
    const scene = buildSheetSceneFor(model, PIPE_GROUND_SHEET, { projectName: "Showcase" });
    const note = scene.textBlocks?.find((block) => block.itemId === CAD_REVISION_NOTE);
    if (!note) throw new Error("C-303 survey revision note not printed");
    const words = note.layout.lines.map((l) => l.pieces.map((piece) => piece.text).join("").trim()).join(" ").replace(/\u00a0/g, " ");
    expect(words).toContain("A REVISED SURVEY OF THIS SEWER");
    expect(words).toContain(`${-CAD_REVISION_DROP_MM} mm downstream`);
    expect(sheetProof(model, PIPE_GROUND_SHEET).findings).toEqual([]);
  });
});
