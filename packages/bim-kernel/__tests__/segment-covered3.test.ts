// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { segmentCovered3 } from "../src/geometry";

const at = (x: number, z = 0) => [x, 0, z] as const;
const leg = (x: number, y: number) => [at(x), at(y)] as const;
it("detects interior gaps, including a gap well away from the midpoint", () => {
  expect(segmentCovered3(at(0), at(40000), [leg(0, 10000), leg(30000, 40000)], 10)).toBe(false);
  expect(segmentCovered3(at(0), at(40000), [leg(0, 70), leg(91, 40000)], 10)).toBe(false);
  expect(segmentCovered3(at(0), at(40000), [leg(90, 40000), leg(70, 0)], 10)).toBe(true);
});
it("accepts adjacent, reversed, overlapping and degenerate segments", () => {
  expect(segmentCovered3(at(0), at(100), [leg(100, 10), leg(10, 0), leg(9, 11)], 0)).toBe(true);
  expect(segmentCovered3(at(0), at(0), [leg(0, 0)], 0)).toBe(true);
  expect(segmentCovered3(at(0), at(10), [leg(5, 5)], 5)).toBe(true);
  expect(segmentCovered3(at(0), at(10), [], 5)).toBe(false);
  expect(segmentCovered3(at(0), at(10), [leg(0, 10)], -1)).toBe(false);
});
it("accounts for height, transverse crossings, and disjoint elevated legs", () => {
  expect(segmentCovered3(at(0), at(10), [[at(0, 3), at(10, 3)]], 2)).toBe(false);
  expect(segmentCovered3(at(0), at(10), [[at(0, 3), at(10, 3)]], 3)).toBe(true);
  expect(segmentCovered3(at(0), at(10), [[[5, -10, 0], [5, 10, 0]]], 4)).toBe(false);
  expect(segmentCovered3(at(0), at(10), [[at(0), at(5, 4)], [at(5, 4), at(10)]], 1)).toBe(false);
  expect(segmentCovered3(at(0), at(10, 10), [[at(5, 5), at(10, 10)], [at(5, 5), at(0)]], 0)).toBe(true);
});
it("keeps exact collinear joins and offset lines on the tolerance boundary", () => {
  expect(segmentCovered3(at(0), at(15), [leg(0, 2), leg(2, 15)], 0)).toBe(true);
  expect(segmentCovered3(at(0), [0, 27, 36], [[at(0), [0, 6, 8]], [[0, 6, 8], [0, 27, 36]]], 0)).toBe(true);
  expect(segmentCovered3(at(0), at(27, 36), [[[0, 3, 0], [21, 3, 28]], [[21, 3, 28], [27, 3, 36]]], 3)).toBe(true);
});
