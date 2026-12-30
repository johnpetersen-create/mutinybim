/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { finishAssemblyTakeoff, type FinishAssignment } from "../src";
import { wall } from "./a13b-fixtures";

const line = { component: "primer", name: "Primer", driver: { kind: "face" as const }, wasteRatio: 0, coversPerPackage: 10, source: "Test" };

function price(separate: boolean, extraMm: number) {
  const walls = Array.from({ length: 150 }, (_, i) => wall("w" + i, { x: 0, y: 500 * i }, { x: 2400 + (i === 0 ? extraMm : 0), y: 500 * i }));
  const elements = Object.fromEntries(walls.map((w) => [w.id, w]));
  const assign = (id: string, elementIds: readonly string[]): FinishAssignment => ({
    recipe: { id, revision: "1", lines: [line] }, elementIds,
  });
  return finishAssemblyTakeoff(elements, separate ? walls.map((w) => assign(w.id, [w.id])) : [assign("all", Object.keys(elements))]);
}

it.each([false, true])("buys no extra package for repeated wall areas (separate recipes: %s)", (separate) => {
  // 150 walls at 2.4 x 3 m use exactly 108 packages. A real extra millimetre needs another.
  const exact = price(separate, 0);
  expect(exact.notMeasured).toEqual([]);
  expect(exact.purchases[0]?.packages).toBe(108);
  expect(exact.purchases[0]?.installed).toBeCloseTo(1080, 9);
  const above = price(separate, 1);
  expect(above.purchases[0]?.packages).toBe(109);
  expect(above.purchases[0]?.installed).toBeCloseTo(1080.003, 9);
});
