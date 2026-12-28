/**
 * @jest-environment node
 *
 * Showcase sheet G-468 (#2322): building.floorRoomCoverage on the saved
 * Level 2 floor slab, which has a stair opening, two round pipe bores and
 * two rooftop unit openings. The read takes the openings out of the floor
 * area, finds the three Level 2 spaces claim all of it, and reports the
 * terrace space as outside the slab. The sheet prints the read's figures.
 */
import { buildSheetSceneFor, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import {
  FLOOR_COVERAGE_SHEET, FLOOR_COVERAGE_SLAB, FLOOR_COVERAGE_SPACES, areaText, showcaseFloorCoverageRead,
} from "../src/seed/showcase-floor-coverage";

const FT = 304.8;
let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-floor-coverage");
}, 300_000);

const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, FLOOR_COVERAGE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");

describe("Showcase G-468: room coverage on a slab with openings", () => {
  it("is one sheet over the Level 2 slab, which has openings", () => {
    expect(model.elements[FLOOR_COVERAGE_SHEET]).toMatchObject({ kind: "sheet", number: "G-468" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-468")).toHaveLength(1);
    const slab = model.elements[FLOOR_COVERAGE_SLAB];
    expect(slab?.kind === "slab" && slab.placement?.kind === "area" ? slab.placement.holes?.length : 0).toBeGreaterThanOrEqual(5);
  });

  it("reads the slab less its openings, fully claimed by the three spaces, with the terrace space outside", () => {
    const read = showcaseFloorCoverageRead(model);
    if (read.status !== "checked") throw new Error(read.reason);
    const grossM2 = (34 * FT * 28 * FT) / 1e6;
    // The stair opening alone is 6.8 x 12.2 ft; the bores and RTU openings add a little more.
    expect(grossM2 - read.floorArea.value).toBeGreaterThan((6.8 * FT * 12.2 * FT) / 1e6);
    expect(read.floorArea.value).toBeCloseTo(80.42, 2);
    expect(read.checkedRoomIds).toEqual(FLOOR_COVERAGE_SPACES.slice(0, 3));
    expect(read.coveredArea.value).toBeCloseTo(read.floorArea.value, 9);
    expect(read).toMatchObject({ unclaimed: { regionCount: 0 }, overlap: { regionCount: 0 } });
    expect(read.excluded).toEqual([expect.objectContaining({ roomId: "sp-204", code: "outside" })]);
  });

  it("prints the read's own figures", () => {
    const read = showcaseFloorCoverageRead(model);
    if (read.status !== "checked") throw new Error(read.reason);
    const svg = print(model);
    for (const words of [
      "SHOWCASE: ROOM COVERAGE ON A SLAB WITH OPENINGS",
      `Net floor: ${areaText(read.floorArea.value)}`,
      `Claimed by sp-201, sp-202, sp-203: ${areaText(read.coveredArea.value)}`,
      "Outside this slab: sp-204",
      "80.42 m²",
    ]) expect(svg).toContain(words);
    expect(svg).not.toContain("Not checked");
    expect(sheetProof(model, FLOOR_COVERAGE_SHEET as never).findings).toEqual([]);
  });
});
