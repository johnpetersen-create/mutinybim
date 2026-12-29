/**
 * @jest-environment node
 *
 * Showcase sheet G-472 (#2322): building.floorRoomCoverage with an area
 * budget on the saved Level 2 terrace slab, a 78 ft² target for the balcony
 * terrace (204) and a 4 ft² reserve. The sheet prints the read's figures.
 */
import { buildSheetSceneFor, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import {
  FLOOR_BUDGET_ROOM, FLOOR_BUDGET_SHEET, FLOOR_BUDGET_SLAB, budgetArea, budgetLines, showcaseFloorBudgetRead,
} from "../src/seed/showcase-floor-area-budget";

const M2_PER_FT2 = 0.09290304;
let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-floor-area-budget");
}, 300_000);

const words = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, FLOOR_BUDGET_SHEET, { projectName: "Showcase" }))
  .replace(/\u00a0/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").toUpperCase();

describe("Showcase G-472: a floor area budget on the terrace slab", () => {
  it("is one sheet over the Level 2 terrace slab", () => {
    expect(model.elements[FLOOR_BUDGET_SHEET]).toMatchObject({ kind: "sheet", number: "G-472" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-472")).toHaveLength(1);
    expect(model.elements[FLOOR_BUDGET_SLAB]).toMatchObject({ kind: "slab" });
  });

  it("reads the terrace within budget: the room is larger than its target, and the reserve still fits", () => {
    const read = showcaseFloorBudgetRead(model);
    if (read.status !== "checked") throw new Error(read.reason);
    const b = read.budget;
    if (!b) throw new Error("Expected a budget.");
    const ft2 = (m2: number) => m2 / M2_PER_FT2;
    expect(b).toMatchObject({ status: "within", roomsWithoutTarget: [], targetsWithoutRoom: [], reasons: [] });
    expect(read.checkedRoomIds).toEqual([FLOOR_BUDGET_ROOM]);
    expect(ft2(b.targetArea.value)).toBeCloseTo(78, 9);
    expect(ft2(b.reserve.value)).toBeCloseTo(4, 9);
    expect(b.floorArea.value).toBe(read.floorArea.value);
    expect(b.unprogrammedArea.value).toBeCloseTo(b.floorArea.value - b.targetArea.value - b.reserve.value, 9);
    expect(b.unprogrammedArea.value).toBeGreaterThan(0);
    const [room] = b.rooms;
    expect(b.rooms).toHaveLength(1);
    expect(room?.roomId).toBe(FLOOR_BUDGET_ROOM);
    // One room on the slab, so its modeled area is all the claimed area.
    expect(room?.modelled?.value).toBeCloseTo(read.coveredArea.value, 9);
    expect(ft2(room?.difference?.value ?? NaN)).toBeGreaterThan(0);
  });

  it("prints the read's own figures", () => {
    const read = showcaseFloorBudgetRead(model);
    if (read.status !== "checked" || !read.budget) throw new Error("Expected a budget.");
    const svg = words(model);
    const b = read.budget;
    for (const text of [
      "SHOWCASE: A FLOOR AREA BUDGET ON THE TERRACE SLAB",
      `NET FLOOR: ${budgetArea(b.floorArea.value)}`,
      `TARGETS: ${budgetArea(b.targetArea.value)}`,
      `UNPROGRAMMED: ${budgetArea(b.unprogrammedArea.value)}. WITHIN BUDGET.`,
      `${FLOOR_BUDGET_ROOM}: MODELED ${budgetArea(b.rooms[0]?.modelled?.value ?? NaN)}`,
      "78.00 SQ FT",
      "4.00 SQ FT",
    ]) expect(svg).toContain(text.toUpperCase());
    expect(budgetLines(read).every((line) => svg.includes(line.toUpperCase()))).toBe(true);
    expect(svg).not.toContain("NOT CHECKED:");
    expect(sheetProof(model, FLOOR_BUDGET_SHEET as never).findings).toEqual([]);
  });
});
