// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, sceneToSvg, sheetProof, zoneBoundsOf } from "@permitzip/bim-kernel";
import { wetAreas } from "@permitzip/bim-pack-architecture";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { WET_AREAS } from "../src/seed/showcase-wet-areas";

it("A-1183 finds the wall with no membrane and the window that cuts one", () => {
  const model = createShowcaseDemoModel(), { sheetId, zones, heightMm, source } = WET_AREAS;
  // Each reviewed volume extends to the stated height so IFC has a body to export.
  for (const id of zones) {
    const zone = model.elements[id];
    if (zone?.kind !== "zone") throw new Error(`Missing shower zone ${id}`);
    expect(zoneBoundsOf(zone)).toMatchObject({ kind: "outline", levelId: "L1", top: heightMm });
  }
  const read = wetAreas(model, zones.map((id) => ({ id, heightMm, source })));
  if ("refused" in read) throw new Error(read.refused);
  expect(read.areas.map((a) => [a.status, a.floor.status, ...a.walls.map((w) => [w.wallId, w.status, w.reason])])).toEqual([
    ["covered", "covered", ["a1183-1-north", "covered", "membrane"], ["a1183-1-west", "covered", "membrane"]],
    ["uncovered", "covered", ["a1183-2-north", "uncovered", "no_membrane"], ["a1183-2-west", "uncovered", "gap"]],
  ]);
  const svg = sceneToSvg(buildSheetSceneFor(model, sheetId, { projectName: "Showcase" }));
  expect(svg).toContain("ITS LAYERS HOLD NO MEMBRANE.");
  const rows = svg.slice(svg.indexOf(">WHY</text>"), svg.indexOf(">FOR A PERSON TO LOOK AT</text>"));
  expect(rows.match(/>SHOWER 1<\/text>/g)).toHaveLength(3);
  expect(rows.match(/>SHOWER 2<\/text>/g)).toHaveLength(3);
  expect(rows.match(/>UNCOVERED<\/text>/g)).toHaveLength(2);
  expect(rows.match(/>COVERED<\/text>/g)).toHaveLength(4);
  expect(svg).toContain("RESULT: WITH A MEASURED GAP = 1");
  for (const units of ["imperial", "metric"] as const) expect(sheetProof(showcaseInUnits(model, units), sheetId).findings).toEqual([]);
});
