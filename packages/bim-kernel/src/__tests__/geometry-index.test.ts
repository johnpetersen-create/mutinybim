import { geometryAt } from "../math/geometry-index";

test("geometry reads preserve zero, typed indices and station identity", () => {
  const station = Object.freeze({ x: 0, y: 1, z: 2 });
  expect(geometryAt(Object.freeze([station]), 0)).toBe(station);
  expect(geometryAt(new Uint32Array([0, 42]), 0)).toBe(0);
  expect(geometryAt(new Float64Array([0, -2.5]), 1)).toBe(-2.5);
});

test.each([-1, 0.5, NaN, Infinity, 2])("rejects invalid geometry index %s", (index) => {
  expect(() => geometryAt([2, 3], index)).toThrow(RangeError);
});

test("missing stations never become an origin, including holes with inherited values", () => {
  expect(() => geometryAt([undefined], 0)).toThrow(RangeError);
  expect(() => geometryAt([null], 0)).toThrow(RangeError);
  const sparse = new Array<number>(2);
  sparse[1] = 2;
  expect(() => geometryAt(sparse, 0)).toThrow(RangeError);
  Object.setPrototypeOf(sparse, [1]);
  expect(() => geometryAt(sparse, 0)).toThrow(RangeError);
});
