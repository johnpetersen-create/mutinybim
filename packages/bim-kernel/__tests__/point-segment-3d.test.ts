// SPDX-License-Identifier: Apache-2.0
import { pointSegmentDistanceSquared3 } from "../src";

describe("squared distance to a finite segment in space", () => {
  it("uses the perpendicular on a sloped edge and respects reversed endpoints", () => {
    expect(pointSegmentDistanceSquared3([5, 3, 5], [0, 0, 0], [10, 0, 10])).toBe(9);
    expect(pointSegmentDistanceSquared3([5, 0, 7], [10, 0, 10], [0, 0, 0])).toBeCloseTo(2);
  });
  it("counts height, clamps at the ends and accepts a collapsed edge", () => {
    expect(pointSegmentDistanceSquared3([5, 0, 20], [0, 0, 0], [10, 0, 0])).toBe(400);
    expect(pointSegmentDistanceSquared3([0, 0, 13], [0, 0, 0], [0, 0, 10])).toBe(9);
    expect(pointSegmentDistanceSquared3([3, 4, 0], [0, 0, 0], [0, 0, 0])).toBe(25);
  });
});
