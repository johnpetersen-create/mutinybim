/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** Showcase G-924: which stair a printed 3D view draws at each stage, and that the table fits its sheet. */
import { sheetProof } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel, LINKED_STAIRS_SHOWCASE, showcaseLinkedStairRows } from "../src/seed";

const model = createShowcaseDemoModel("showcase-g924");

it("prints the linked stair until it is brought in, then ours alone, also after the link is updated", () => {
  expect(showcaseLinkedStairRows(model).map((r) => r.printed)).toEqual(["The linked stair", "Our stair only", "Our stair only"]);
});

it("keeps the table and note clear of each other and of the title block", () => {
  expect(sheetProof(model, LINKED_STAIRS_SHOWCASE.sheet, { projectName: "Showcase" }).counts).toMatchObject({ collision: 0, unit_leak: 0, note_overhang: 0, viewport_overlap: 0, viewport_overhang: 0, title_block_overflow: 0 });
});
