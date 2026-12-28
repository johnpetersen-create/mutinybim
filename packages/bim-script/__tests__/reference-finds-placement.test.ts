/** @jest-environment node */
import { searchReference } from "../src";

it.each(["move a railing", "move a stair", "railing path", "add-on placement", "stair run"])(
  "finds the same-level placement example for %s",
  (query) => {
    expect(searchReference(query, 3).map((hit) => hit.name)).toContain("stair-move");
  },
);

it("finds the stair helper by the common name staircase", () => {
  expect(searchReference("staircase", 3).map((hit) => hit.name)).toContain("building.stair");
});

it.each(["existing stair", "unequal flights", "measured stair", "stair tread depth"])("finds the stair drawn at its given sizes for %s", (query) => {
  const names = searchReference(query, 3).map((hit) => hit.name);
  expect(names.some((name) => name === "stair-given-sizes" || name === "building.stair")).toBe(true);
});
