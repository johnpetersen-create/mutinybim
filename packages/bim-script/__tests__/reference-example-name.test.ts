/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { searchReference } from "../src/reference";

it.each([
  ["door-trim", "door-trim"],
  [" Door-Schedule-Handing ", "door-schedule-handing"],
  ["pocket-and-casing", "pocket-and-casing"],
  ["grouped-lengths", "grouped-lengths"],
])("finds the named example first for %s even with one result", (query, name) => {
  expect(searchReference(query, 1)).toMatchObject([{ kind: "example", name }]);
});

it("keeps the remaining matches in topic order and includes the named example only once", () => {
  const names = searchReference("door-trim", 8).map(hit => hit.name);
  expect(names).toHaveLength(8);
  expect(names.filter(name => name === "door-trim")).toHaveLength(1);
  expect(names.slice(0, 2)).toEqual(["door-trim", "cost.roomTrim"]);
});

it("keeps the usual topic ranking when a query only contains the example name", () => {
  expect(searchReference("door-trim cost", 1)[0]?.name).toBe("cost.roomTrim");
});

it("keeps a namespace action ahead of its same-named example without losing either", () => {
  expect(searchReference(" Branch-Close ", 2)).toMatchObject([
    { kind: "function", name: "branches.close" },
    { kind: "example", name: "branch-close" },
  ]);
  expect(searchReference("branch-close", 1).map(hit => hit.name)).toEqual(["branches.close"]);
});
