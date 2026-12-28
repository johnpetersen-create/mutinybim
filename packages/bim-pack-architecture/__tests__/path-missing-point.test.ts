/** @jest-environment node */
import { railingPlacementEnd } from "../src";

test("a railing path with no last point stops and says which entry is missing", () => {
  expect(railingPlacementEnd([{ x: 0, y: 0 }, { x: 1000, y: 0 }])).toEqual({ x: 1000, y: 0 });
  const path = [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 2000, y: 0 }];
  delete path[2];
  expect(() => railingPlacementEnd(path)).toThrow("Missing geometry entry at index 2.");
});
