/** @jest-environment node */
import { createDemandProfileRegistry, curveValue, DEMAND_PROFILE_LAYERS } from "../src";

const curve = { kind: "curve", by: "total", between: "linear", beyond: "hold" } as const;
const at = (x: number, value: number) => ({ at: x, value });

test("a curve with no points, or a gap in them, says so instead of giving a demand", () => {
  expect(curveValue({ ...curve, points: [at(0, 10), at(10, 30)] }, 5)).toBe(20);
  expect(() => curveValue({ ...curve, points: [] }, 5)).toThrow("The curve has no points.");
  // Assign past the types: a stored profile read without its check could leave the same gap.
  const points = [at(0, 10), at(10, 30), at(20, 40)];
  delete points[1];
  expect(() => curveValue({ ...curve, points }, 5)).toThrow("The curve is missing point 2.");
});

test("a layer the registry doesn't have is refused by name", () => {
  const registry = createDemandProfileRegistry();
  const unknown: (typeof DEMAND_PROFILE_LAYERS)[number] = JSON.parse('"office"');
  expect(() => registry.remove(unknown, "nec-2023")).toThrow('There is no demand profile layer "office". The layers are builtin, firm, project.');
});

test("extending a demand curve needs the two points that define its slope", () => {
  const points = [at(0, 10), at(10, 30), at(20, 40)];
  const extend = { ...curve, beyond: "extend", points } as const;
  expect(curveValue(extend, 30)).toBe(50);
  expect(curveValue({ ...extend, points: [at(20, 40)] }, 30)).toBe(40);
  delete points[1];
  expect(() => curveValue(extend, 30)).toThrow("The curve is missing point 2.");
});
