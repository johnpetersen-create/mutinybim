/** @jest-environment node */
// A dimension that keeps its own units: millimetres in a feet-and-inches model, and the other way about.
import { DEFAULT_DIMENSION_STYLE, DIMENSION_FIXED_UNITS_FEATURE, dimensionLabels, formatLength, styleOf, type DimensionStyle, type UnitSystem } from "../src";
import { twoLevels } from "./a13a-fixtures";

function printed(style: Partial<DimensionStyle>, unitSystem: UnitSystem, length = 295.746): string | undefined {
  const m = twoLevels(`fixed-units-${unitSystem}`);
  m.ok({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 5 } });
  m.ok({ type: "add_drawing_item", itemId: "d", ownerId: "plan", shape: "dimension", points: [{ x: 0, y: 0 }, { x: length, y: 0 }], dim: { kind: "linear", direction: "horizontal", offsetMm: 6, style } });
  const { d, plan } = m.head.elements;
  if (d?.kind !== "drawing_item" || plan?.kind !== "view") throw new Error("not drawn");
  return dimensionLabels({ elements: m.head.elements, settings: { ...m.head.settings, unitSystem } }, plan, d)[0];
}

it("prints in the units it keeps on a model of either system", () => {
  for (const system of ["imperial", "metric"] as const) {
    expect(printed({ units: "mm", roundTo: 0.01, fixedUnits: true }, system)).toBe("295.75");
    expect(printed({ units: "in", roundTo: 0.125, fixedUnits: true }, system)).toBe('11 5/8"');
    // Whole millimetres unless it says otherwise, never eighths of one.
    expect(printed({ units: "mm", fixedUnits: true }, system)).toBe("296");
  }
});

it("leaves every other dimension in the model's units", () => {
  expect(printed({ units: "mm", roundTo: 0.01 }, "imperial")).toBe(`0'-11 5/8"`);
  expect(printed({ units: "mm", roundTo: 0.01, fixedUnits: false }, "imperial")).toBe(`0'-11 5/8"`);
  expect(printed({ units: "in" }, "metric")).toBe("296");
  // With no units named there are none to keep.
  expect(styleOf({ style: { fixedUnits: true } }, "metric").units).toBe("mm");
  expect(styleOf({ style: { fixedUnits: true } }, "imperial").units).toBe("ft_in");
});

it("prints a fine step without the noise of the sum", () => {
  const mm = (length: number, roundTo: number) => formatLength(length, { ...DEFAULT_DIMENSION_STYLE, units: "mm", roundTo });
  expect([mm(0.3, 0.1), mm(56.97, 0.01), mm(99.34, 0.01), mm(154, 0.01), mm(1234, 5)]).toEqual(["0.3", "56.97", "99.34", "154", "1235"]);
});

it("is refused in words by an older server, which would refuse the field", () => {
  const m = twoLevels("fixed-units-older"), OLDER = (f: string) => f !== DIMENSION_FIXED_UNITS_FEATURE;
  m.ok({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 5 } });
  const add = (itemId: string, style: Partial<DimensionStyle>) => ({ type: "add_drawing_item", itemId, ownerId: "plan", shape: "dimension", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], dim: { kind: "linear", direction: "horizontal", offsetMm: 6, style } });
  expect(m.refused(add("d1", { units: "mm", fixedUnits: true }), OLDER)).toContain("older version");
  m.ok(add("d2", { units: "mm" }), OLDER);
});
