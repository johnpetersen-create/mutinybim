// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { ratedCrossings } from "@permitzip/bim-pack-architecture";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { FIRESTOP_NOTE_KEY, RATED_CROSSING_SHOWCASE_SHEET as SHEET, SHOWCASE_RATED_HOSTS } from "../src/seed/showcase-rated-crossings";

describe("Showcase A-1147 rated crossings", () => {
  const model = createShowcaseDemoModel();

  it("lists the runs through both walls, with a note only where one is typed", () => {
    const read = ratedCrossings(model, { hostIds: SHOWCASE_RATED_HOSTS, evidenceKey: FIRESTOP_NOTE_KEY });
    if ("refused" in read) throw new Error(read.refused);
    const all = read.hosts.flatMap((h) => h.crossings);
    expect(read.hosts.map((h) => h.hours)).toEqual([2, 2]);
    expect(all.filter((c) => c.status === "documented").map((c) => [c.runId, c.evidenceOn]).sort()).toEqual([["dcw-main-s7", "dcw-main-s7"], ["gas-7in-hdr-s4", "gas-opening-w-l1-core"]]);
    // The busways cross the gallery wall with no hole modeled for them.
    const busways = all.filter((c) => c.runId.startsWith("show-hall-busway"));
    expect(busways.length).toBeGreaterThan(0);
    expect(busways.every((c) => c.way === "through" && c.opening === null && c.status === "missing")).toBe(true);
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    expect(sceneToSvg(buildSheetSceneFor(switched, SHEET, { projectName: "Showcase" }))).toContain("WHAT GOES THROUGH");
    expect(sheetProof(switched, SHEET).findings).toEqual([]);
  });
});
