// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { drawingCaps, buildSheetSceneFor, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { evaluateStreetReferences } from "@permitzip/bim-pack-civil";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { STREET_REFERENCE } from "../src/seed/showcase-street-reference";

describe("Showcase C-114 streets around the site", () => {
  let model: ModelState;
  beforeAll(() => { model = createShowcaseDemoModel(); });

  it("holds the streets inside the circle, and counts the rest", () => {
    const ref = evaluateStreetReferences(model).find((r) => r.id === STREET_REFERENCE);
    expect(ref?.streets.map((s) => s.sourceId)).toEqual(["way/9001", "way/9002", "way/9003", "way/9004"]);
    expect(ref).toMatchObject({ status: "current", surveyed: false, leftOut: { outside: 1, notBuilt: 1, otherClass: 0, noId: 0, unreadable: 0 } });
  });

  it("prints the street names, the credit and the table with nothing overlapping", () => {
    const svg = sceneToSvg(buildSheetSceneFor(model, "sheet-c114", { projectName: "Showcase" }));
    for (const text of ["SHOWCASE AVENUE", "way/9003", "Sample streets, made up for the Showcase, Apache-2.0, 2026-12-01. Reference only, not surveyed."]) expect(svg).toContain(drawingCaps(`>${text}<`));
    expect(sheetProof(model, "sheet-c114").findings).toEqual([]);
  });
});
