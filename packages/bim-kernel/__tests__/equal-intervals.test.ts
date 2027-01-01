import { intervalsAtMost } from "../src/math/equal-intervals";

it("uses one interval for a short span and never rounds an over-limit gap down", () => {
  expect(intervalsAtMost(1, 2)).toBe(1);
  expect(intervalsAtMost(72, 36)).toBe(2);
  expect(intervalsAtMost(72.000001, 36)).toBe(3);
  expect(intervalsAtMost(72, 35.999999)).toBe(3);
  expect(intervalsAtMost(72, Number.MIN_VALUE)).toBeUndefined();
  expect(intervalsAtMost(Infinity, 36)).toBeUndefined();
  expect(intervalsAtMost(72, 0)).toBeUndefined();
});
