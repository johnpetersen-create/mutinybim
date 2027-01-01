// SPDX-License-Identifier: Apache-2.0
import { coveredStretchLength, uncoveredStretches } from "../src/math/stretches";

it("counts nested, repeated and touching stretches once without moving the inputs", () => {
  const cuts = [[2, 6], [-1, 3], [1, 2], [-1, 3], [6, 8], [9, 10]] as const;
  expect(coveredStretchLength(cuts)).toBe(10);
  expect(uncoveredStretches([[-1, 10]], cuts)).toEqual([[8, 9]]);
  expect(cuts[0]).toEqual([2, 6]);
  expect(coveredStretchLength([])).toBe(0);
});
