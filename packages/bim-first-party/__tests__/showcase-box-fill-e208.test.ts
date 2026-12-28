// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { sheetProof } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { BOX_FILL_CASES, BOX_FILL_NOTE, BOX_FILL_SHEET, showcaseBoxFill } from "../src/seed/showcase-box-fill";

describe("Showcase E-208 box fill", () => {
  const model = createShowcaseDemoModel();

  it("shows one box exactly at its limit and one over it", () => {
    expect(showcaseBoxFill().map((r) => [r.status, r.requiredIn3, r.availableIn3])).toEqual([["within_limit", 18, 18], ["over_limit", 22.5, 21]]);
  });

  it("names receptacles that are in the model, says the inputs are examples, and overlaps nothing", () => {
    const marks = Object.values(model.elements).flatMap((e) => (e.kind === "part" ? [e.mark] : []));
    for (const { box } of BOX_FILL_CASES) expect(marks).toContain(box);
    const note = JSON.stringify(model.elements[BOX_FILL_NOTE]);
    expect(note).toContain("EXAMPLE INPUTS, NOT READ FROM THE MODEL");
    expect(note).toContain("18 in³ NEEDED, 18 in³ GIVEN, 100.0 %. WITHIN THE LIMIT.");
    expect(note).toContain("22.5 in³ NEEDED, 21 in³ GIVEN, 107.1 %. OVER THE LIMIT.");
    expect(sheetProof(model, BOX_FILL_SHEET).findings).toEqual([]);
  });
});
