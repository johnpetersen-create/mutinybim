// SPDX-License-Identifier: Apache-2.0
import { asElementId, finishAssemblyTakeoff } from "../src";

it("counts only live model records and groups purchases before rounding", () => {
  const level = { id: asElementId("a"), kind: "level" as const, version: 0, authoredRev: {}, name: "Lobby", elevationMm: 0 };
  const elements = { a: level, b: { ...level, id: asElementId("b") }, gone: { ...level, id: asElementId("gone"), deleted: true } };
  const line = { component: "sign", name: "Sign", driver: { kind: "each" as const }, coversPerPackage: 2, wasteRatio: 0, source: "Test" };
  const recipe = { id: "labels", revision: "1", lines: [line] };
  const result = finishAssemblyTakeoff(elements, [
    { recipe, elementIds: ["a", "gone", "constructor"] },
    { recipe, elementIds: ["b"] },
  ]);
  expect(result.purchases).toMatchObject([{ component: "sign", installed: 2, packages: 1 }]);
  expect(result.notMeasured.map((m) => [m.elementId, m.reason])).toEqual([["gone", "not_found"], ["constructor", "not_found"]]);
});
