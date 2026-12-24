// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A wall between one long room and two rooms split by a partition that meets
 * it at its middle. The energy model and the design-day loads read what is
 * beyond the wall from the space boundaries. Before, the partition's own body
 * was read as outdoors, so the long room lost heat through an indoor wall.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { extractModelAnalyticalBoundaries, type ModelState } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { compileModelToEpJson } from "../src";
import { evaluateAnalyticalDesignDaySpaces } from "../src/solver/analytical-design-day";

beforeAll(() => {
  installFirstPartyAddOns();
});

/** 12 x 8 m, the shared wall at y = 4 m, the partition behind it at `x` mm. */
function building(x: number): ModelState {
  const m = twoLevels(`partition-${x}`);
  const wall = (id: string, x0: number, y0: number, x1: number, y1: number) =>
    m.ok({ type: "create_element", kind: "wall", elementId: id, levelId: "L1", placement: { kind: "line", start: { x: x0, y: y0 }, end: { x: x1, y: y1 } }, size: { thicknessMm: 200, heightMm: 3000 } });
  wall("s", 0, 0, 12000, 0); wall("se", 12000, 0, 12000, 4000); wall("shared", 12000, 4000, 0, 4000); wall("sw", 0, 4000, 0, 0);
  wall("ne", 12000, 4000, 12000, 8000); wall("n", 12000, 8000, 0, 8000); wall("nw", 0, 8000, 0, 4000); wall("part", x, 4000, x, 8000);
  for (const [id, sx, sy] of [["long", 6000, 2000], ["west", 1000, 6000], ["east", 11000, 6000]] as const) m.ok({ type: "place_space_in_walls", spaceId: id, levelId: "L1", seed: { x: sx, y: sy }, number: id, name: "Office" });
  return m.head;
}
const facing = (model: ModelState) => {
  const surfaces = compileModelToEpJson(model).epJson["BuildingSurface:Detailed"] as Record<string, { surface_type: string; outside_boundary_condition: string }>;
  return Object.entries(surfaces).filter(([name, s]) => name.includes("_long") && s.surface_type === "Wall").map(([, s]) => s.outside_boundary_condition).sort();
};
const heating = (model: ModelState) => evaluateAnalyticalDesignDaySpaces({ model }).spaces.find((s) => s.spaceId === "long")!.heatingTotalW;

describe("a partition that meets the far side of a wall at its middle", () => {
  const middle = building(6000);
  // The same rooms with the partition off the middle, which always read right.
  const beside = building(5000);

  it("leaves the wall indoors in the energy model", () => {
    expect(facing(middle).filter((c) => c === "Outdoors")).toHaveLength(3);
    expect(facing(middle)).toEqual(facing(beside));
    expect(extractModelAnalyticalBoundaries(middle).totals.exteriorWallGrossAreaM2).toBeCloseTo(extractModelAnalyticalBoundaries(beside).totals.exteriorWallGrossAreaM2, 6);
  });

  it("gives the long room the same heating load wherever the partition stands", () => {
    expect(heating(middle)).toBeGreaterThan(0);
    expect(heating(middle)).toBeCloseTo(heating(beside), 6);
  });
});
