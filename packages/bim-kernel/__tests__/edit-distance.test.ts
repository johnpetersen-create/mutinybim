/** @jest-environment node */
import { editDistance } from "../src/edit-distance";

it.each([
  ["", "", 0, 0],
  ["", "abc", 3, 3],
  ["abc", "abc", 0, 0],
  ["kitten", "sitting", 3, 3],
  ["abcd", "badc", 3, 2],
  ["eletrcical", "electrical", 2, 2],
  ["electircal", "electrical", 2, 1],
  ["ab", "ba", 2, 1],
  ["CA", "ABC", 3, 3],
] as const)("compares %j and %j in either order, preserving the chosen swap policy", (a, b, standard, swapped) => {
  expect(editDistance(a, b)).toBe(standard);
  expect(editDistance(b, a)).toBe(standard);
  expect(editDistance(a, b, { adjacentSwaps: true })).toBe(swapped);
  expect(editDistance(b, a, { adjacentSwaps: true })).toBe(swapped);
});
