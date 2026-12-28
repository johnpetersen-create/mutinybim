// SPDX-License-Identifier: Apache-2.0
import { rectangleLinework } from "../src/drawing/rectangle-linework";

const sizes = { toleranceMm: 2, minSideMm: 100, maxSideMm: 3000 };

it("keeps a closed outline against a long imported line without walking its full extent", () => {
  const { rectangles, lines } = rectangleLinework([
    { ax: -1e10, ay: 0, bx: 1e10, by: 0 },
    { ax: 0, ay: 0, bx: 0, by: 500 },
    { ax: 1200, ay: 500, bx: 1200, by: 0 },
    { ax: 0, ay: 500, bx: 500, by: 500 },
    { ax: 1200, ay: 500, bx: 499, by: 500 },
  ], sizes);
  expect(rectangles).toHaveLength(1);
  expect(rectangles[0]).toMatchObject({ cx: 600, cy: 250, long: 1200, short: 500 });
  expect(rectangles[0]?.sides.map(index => lines[index])).toContainEqual({ ax: 0, ay: 0, bx: 1200, by: 0 });
});

it("does not complete an unjoined pair of lines or merge stray points into an edge", () => {
  const result = rectangleLinework([
    { ax: 200, ay: 200, bx: 200, by: 200 },
    { ax: 0, ay: 0, bx: 300, by: 0 },
    { ax: 300, ay: 300, bx: 0, by: 300 },
  ], sizes);
  expect(result.rectangles).toEqual([]);
  expect(result.lines).toHaveLength(2);
});
