// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { checkRoomLayout } from "@permitzip/bim-pack-architecture";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { ROOM_LAYOUT_OPTIONS, ROOM_LAYOUT_SHOWCASE_SHEET as SHEET } from "../src/seed/showcase-room-layout";

describe("Showcase A-1154 room layout", () => {
  const model = createShowcaseDemoModel();

  it("finds the worktable in the door's path, and nothing against the other three", () => {
    const read = checkRoomLayout(model, { spaceId: ROOM_LAYOUT_OPTIONS.spaceId, also: ROOM_LAYOUT_OPTIONS.also.split(", ") });
    if ("refused" in read) throw new Error(read.refused);
    const tables = read.pieces.filter((p) => p.id.startsWith("tbl-studio-"));
    expect(tables.map((p) => [p.id, p.clashes.map((c) => c.label)])).toEqual([["tbl-studio-1", []], ["tbl-studio-2", []], ["tbl-studio-3", []], ["tbl-studio-4", ["D106 clear path"]]]);
    expect(read.pieces).toHaveLength(8);
    expect(read.unread).toEqual([]);
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    expect(sceneToSvg(buildSheetSceneFor(switched, SHEET, { projectName: "Showcase" }))).toContain("D106 CLEAR PATH");
    expect(sheetProof(switched, SHEET).findings).toEqual([]);
  });
});
