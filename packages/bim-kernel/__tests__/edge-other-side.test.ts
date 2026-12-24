// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * What is beyond an edge of a space (`sideBeyondEdge`), read by the boundary
 * facts, the boundary quantities and the 3D extractor behind the energy model.
 *
 * Before, one probe at the middle of the edge decided. A partition standing
 * there on the far side was probed up its own inside, no room was found, and
 * the wall between two rooms was outdoors in all of them.
 */
import { asElementId, ELEMENT_BOUNDARY_CONDITION_KEY, extractSpaceAnalyticalBoundaries, spaceBoundaryFacts, type BimElement, type BoundaryFact, type ModelState } from "../src";
import { isPackRefusal } from "../src/packs";
import { measuredValue } from "../src/qto/measure";
import { Log } from "./a13a-fixtures";
import { box, modelWith, wall } from "./a13b-fixtures";

const door = (id: string, hostId: string, offset: number, position: { x: number; y: number }): BimElement => {
  const record: unknown = { id: asElementId(id), kind: "opening", version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "A", discipline: "architecture" }, openingType: "door", mark: id, hostId, offset, width: 900, height: 2100, position };
  return record as BimElement;
};

/** A 12 x 4 m room S. North of its wall W-mid, 12 m long, `north` walls and rooms. */
function model(north: readonly BimElement[], seeds: Readonly<Record<string, { x: number; y: number }>>): Log {
  const m = new Log(modelWith([
    ...box("S", 0, 0, 12000, 4000).filter((w) => w.id !== "S-n"),
    wall("W-mid", { x: 0, y: 4000 }, { x: 12000, y: 4000 }),
    ...north,
    door("D-w", "W-mid", 2000, { x: 2000, y: 4000 }),
    door("D-e", "W-mid", 10000, { x: 10000, y: 4000 }),
  ], "edge-other-side"));
  for (const [id, seed] of Object.entries({ s: { x: 6000, y: 2000 }, ...seeds })) m.ok({ type: "place_space_in_walls", spaceId: id, levelId: "L1", seed, number: id, name: "Room" });
  return m;
}

function edge(m: ModelState, spaceId: string, wallId: string): BoundaryFact {
  const facts = spaceBoundaryFacts(m, asElementId(spaceId));
  if (isPackRefusal(facts)) throw new Error(facts.refused);
  const found = facts.filter((f) => f.elementId === wallId);
  expect(found).toHaveLength(1);
  return found[0]!;
}
const adjacency = (m: ModelState, spaceId: string, wallId: string) =>
  extractSpaceAnalyticalBoundaries(m, asElementId(spaceId))!.surfaces.filter((s) => s.sourceElementId === wallId && s.category.endsWith("_wall")).map((s) => s.adjacency);

const back = [wall("N-w", { x: 0, y: 4000 }, { x: 0, y: 8000 }), wall("N-n", { x: 0, y: 8000 }, { x: 12000, y: 8000 }), wall("N-e", { x: 12000, y: 8000 }, { x: 12000, y: 4000 })];
const WEST = { x: 3000, y: 6000 };
const EAST = { x: 9000, y: 6000 };

describe("what is beyond an edge", () => {
  it("is the room beside a partition that stands at the edge's middle", () => {
    const m = model([...back, wall("P", { x: 6000, y: 4000 }, { x: 6000, y: 8000 })], { west: WEST, east: EAST }).head;
    const fact = edge(m, "s", "W-mid");
    expect(fact.otherSide.kind).toBe("space");
    expect(["west", "east"]).toContain(fact.otherSide.kind === "space" ? fact.otherSide.spaceId : null);
    // Each door knows the room it opens to, whichever one the whole edge names.
    expect(fact.openings.map((o) => [o.elementId, o.otherSide])).toEqual([["D-e", { kind: "space", spaceId: "east" }], ["D-w", { kind: "space", spaceId: "west" }]]);
    // The energy model's surface and the quantities agree with the fact.
    expect(adjacency(m, "s", "W-mid")).toEqual([{ kind: "surface", adjacentSpaceId: fact.otherSide.kind === "space" ? fact.otherSide.spaceId : "" }]);
    expect(measuredValue(m.elements, "s", "qto.boundary.exterior_length")).toBeCloseTo(11.8 + 3.8 + 3.8, 6);
  });

  it("steps past two partitions standing side by side, and one that meets the wall at an angle", () => {
    const twin = model([...back, wall("P1", { x: 5900, y: 4000 }, { x: 5900, y: 8000 }), wall("P2", { x: 6100, y: 4000 }, { x: 6100, y: 8000 })], { west: WEST, east: EAST }).head;
    expect(edge(twin, "s", "W-mid").otherSide.kind).toBe("space");
    const skew = model([...back, wall("P", { x: 6000, y: 4000 }, { x: 6400, y: 8000 })], { west: WEST, east: EAST }).head;
    expect(edge(skew, "s", "W-mid").otherSide.kind).toBe("space");
  });

  it("stays outside with a room on one side of the partition only, but the door to that room is indoors", () => {
    // The west half is a room. The partition is its east wall, and the ground beyond it is open.
    const m = model([wall("N-w", { x: 0, y: 4000 }, { x: 0, y: 8000 }), wall("N-n", { x: 0, y: 8000 }, { x: 6000, y: 8000 }), wall("P", { x: 6000, y: 8000 }, { x: 6000, y: 4000 })], { west: WEST }).head;
    const fact = edge(m, "s", "W-mid");
    expect(fact.otherSide).toEqual({ kind: "outside" });
    expect(Object.fromEntries(fact.openings.map((o) => [o.elementId, o.otherSide.kind]))).toEqual({ "D-w": "space", "D-e": "outside" });
    expect(adjacency(m, "s", "W-mid")).toEqual([{ kind: "outside" }]);
  });

  it("stays outside where a garden wall meets the building", () => {
    const m = model([wall("G", { x: 6000, y: 4000 }, { x: 6000, y: 9000 })], {}).head;
    expect(edge(m, "s", "W-mid").otherSide).toEqual({ kind: "outside" });
    expect(edge(m, "s", "W-mid").openings.map((o) => o.otherSide.kind)).toEqual(["outside", "outside"]);
  });

  it("a door takes the side stated for its edge", () => {
    const m = model([...back, wall("P", { x: 6000, y: 4000 }, { x: 6000, y: 8000 })], { west: WEST, east: EAST });
    m.ok({ type: "set_element_values", elementIds: ["W-mid"], values: { [ELEMENT_BOUNDARY_CONDITION_KEY]: "adiabatic" } });
    const fact = edge(m.head, "s", "W-mid");
    expect(fact.otherSide).toEqual({ kind: "adiabatic" });
    expect(fact.openings.map((o) => o.otherSide)).toEqual([{ kind: "adiabatic" }, { kind: "adiabatic" }]);
  });
});
