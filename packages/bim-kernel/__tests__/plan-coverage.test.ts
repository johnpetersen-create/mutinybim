/** @jest-environment node */
import { measure } from "@permitzip/bim-units";
import { planAreaCoverage, planUnionAreaMm2 } from "../src";

const area = (m2: number) => measure("area", m2, "m2");
const rectangle = (x: number, y: number, w: number, h: number) => ({
  outline: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] as const,
});
const square = rectangle(0, 0, 4000, 4000);

it.each([[0, 0, 4000], [123000, -52000, 2000]])("splits the gap at the crossing of two diagonals at origin (%i, %i), side %i mm", (x, y, side) => {
  const target = rectangle(x, y, side, side);
  const [a, b, c, d] = target.outline;
  // Each triangle covers half the square. They overlap on the bottom quarter.
  const result = planAreaCoverage(target, [], [{ outline: [a, b, c] }, { outline: [a, b, d] }]);
  const total = (side / 1000) ** 2;
  const point = (dx: number, dy: number) => ({ x: measure("length", x + dx, "mm"), y: measure("length", y + dy, "mm") });
  expect(result).toEqual({
    expectedArea: area(total), coveredArea: area(total * 3 / 4), uncoveredArea: area(total / 4),
    regions: [{ area: area(total / 4), outline: [point(side / 2, side / 2), point(side, side), point(0, side)] }],
  });
});

it("keeps the missing corner and the interior hole out of a concave target", () => {
  const target = {
    outline: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 2000 },
      { x: 2000, y: 2000 }, { x: 2000, y: 4000 }, { x: 0, y: 4000 }],
    holes: [rectangle(500, 500, 1000, 1000).outline],
  };
  expect(planAreaCoverage(target, [], [rectangle(0, 0, 4000, 3000)])).toMatchObject({
    expectedArea: area(11), coveredArea: area(9), uncoveredArea: area(2),
  });
});

it("subtracts overlapping exclusions along an edge once, even where a measured area covers them", () => {
  const exclusions = [rectangle(0, 0, 2000, 2000), rectangle(1000, 0, 2000, 2000)];
  expect(planAreaCoverage(square, exclusions, [rectangle(0, 0, 3000, 4000)])).toMatchObject({
    expectedArea: area(10), coveredArea: area(6), uncoveredArea: area(4),
  });
});

it("refuses self-crossings, invalid holes, nonfinite corners and a completely excluded target", () => {
  const crossed = { outline: [{ x: 0, y: 0 }, { x: 4000, y: 4000 }, { x: 0, y: 3000 }, { x: 3000, y: 0 }] };
  expect(planAreaCoverage(square, [], [square, crossed])).toMatch(/cross|touch/i);
  expect(planAreaCoverage({ ...square, holes: [rectangle(0, 500, 500, 500).outline] }, [], [square])).toMatch(/hole/i);
  expect(planAreaCoverage(square, [rectangle(NaN, 0, 200, 200)], [square])).toMatch(/finite/i);
  expect(planAreaCoverage(square, [square], [square])).toMatch(/positive area/i);
});

it("treats a split collinear edge as the same boundary, even at zero tolerance", () => {
  const a = { x: 16.036, y: 0 }, b = { x: 2016.036, y: 1200 }, c = { x: 16.036, y: 1200 };
  const triangle = { outline: [a, b, c] };
  const split = { outline: [a, { x: 1016.036, y: 600 }, b, c] };
  expect(planAreaCoverage(triangle, [split], [])).toMatch(/positive area/);
  expect(planAreaCoverage(triangle, [], [split])).toMatchObject({ uncoveredArea: area(0), regions: [] });
});

it.each([[1e12, 0], [-1e12, 1e12]])("preserves a narrow gap and its model coordinates near (%i, %i)", (x, y) => {
  // This stored width is exactly representable even at the shifted origin.
  const width = 1 / 1024;
  const target = rectangle(x, y, 5000, 4096);
  const finish = rectangle(x, y, 5000 - width, 4096);
  const gap = measure("area", 4, "mm2");
  const outline = rectangle(x + 5000 - width, y, width, 4096).outline.map(p => ({
    x: measure("length", p.x, "mm"), y: measure("length", p.y, "mm"),
  }));
  expect(planAreaCoverage(target, [], [finish])).toMatchObject({
    expectedArea: measure("area", 5000 * 4096, "mm2"), uncoveredArea: gap, regions: [{ area: gap, outline }],
  });
  expect(planAreaCoverage(target, [], [target])).toMatchObject({ uncoveredArea: area(0), regions: [] });
});

it.each([50000, -50000])("preserves a one mm² gap when shifting the sweep from x = %i", x => {
  const finish = rectangle(x, 0, 4000, 1000);
  const gap = (width: number) => planAreaCoverage(rectangle(x, 0, 4000 + width, 1000), [], [finish]);
  expect(gap(0.001)).toMatchObject({ uncoveredArea: measure("area", 1, "mm2") });
  // The target can be supplied at finer precision than the writer's grid.
  expect(gap(0.00125)).toMatchObject({ uncoveredArea: { value: expect.closeTo(1.25e-6, 12) } });
});

it("keeps an unevenly split micrometre strip at the exact inclusive area boundary", () => {
  const finish = rectangle(0, 0, 4000, 500);
  const gap = (right: number) => {
    const [a, b, c, d] = rectangle(0, 0, right, 500).outline;
    return planAreaCoverage({ outline: [a, b, { x: right, y: 377.946 }, c, d] }, [], [finish]);
  };
  expect(gap(4000.002)).toMatchObject({ uncoveredArea: measure("area", 1, "mm2") });
  expect(gap(4000.004)).toMatchObject({ uncoveredArea: measure("area", 2, "mm2") });
  expect(gap(4000.0021)).toMatchObject({ uncoveredArea: { value: expect.closeTo(1.05e-6, 12) } });
});

it("ignores unrelated sweep lines through a tapered gap but keeps a real interruption", () => {
  const target = { outline: [{ x: 0, y: 0 }, { x: 4000.001, y: 0 }, { x: 4000, y: 2000 }, { x: 0, y: 2000 }] };
  const finish = rectangle(0, 0, 4000, 2000);
  const gap = measure("area", 1, "mm2");
  const redundant = rectangle(1000, 1000, 1000, 1000);
  expect(planAreaCoverage(target, [], [finish, redundant])).toMatchObject({
    uncoveredArea: gap, regions: [{ area: gap }],
  });
  const bridge = rectangle(3995, 500, 10, 1000);
  expect(planAreaCoverage(target, [], [finish, bridge])).toMatchObject({
    uncoveredArea: { value: expect.closeTo(0.5e-6, 12) }, regions: [expect.anything(), expect.anything()],
  });
});

it("measures the same wedge across coincident edges and extra vertices on either side", () => {
  const finish = rectangle(0, 0, 4000, 2000);
  const [a, b, c, d] = finish.outline;
  const top = rectangle(1000, 1000, 3000, 1000);
  const split = { outline: [a, b, { x: 4000, y: 1000 }, c, d] };
  const tip = { x: 4000.001, y: 0 };
  const target = { outline: [a, tip, c, d] };
  const exact = { uncoveredArea: measure("area", 1, "mm2"), regions: [expect.anything()] };
  for (const pieces of [[finish, top], [top, finish], [split]]) {
    expect(planAreaCoverage(target, [], pieces)).toMatchObject(exact);
  }
  const atMidpoint = (x: number) => planAreaCoverage({ outline: [a, tip, { x, y: 1000 }, c, d] }, [], [finish]);
  expect(atMidpoint(4000.0005)).toMatchObject(exact);
  // A genuine bend just beyond the boundary must remain two trapezoids.
  expect(atMidpoint(4000.0005001)).toMatchObject({
    uncoveredArea: { value: expect.closeTo(1.0001e-6, 12) }, regions: [expect.anything(), expect.anything()],
  });
});

it("keeps a tapered gap whole when a sloping side has a collinear grid vertex", () => {
  const a = { x: 0, y: 0 }, b = { x: 4000, y: 0 }, c = { x: 1000, y: 2000 }, d = { x: 0, y: 2000 };
  const target = { outline: [a, { x: 4000.001, y: 0 }, c, d] };
  const gap = measure("area", 1, "mm2");
  // At y = 1350 the straight finish edge is exactly 4000 - 1.5 * 1350.
  const split = { outline: [a, b, { x: 1975, y: 1350 }, c, d] };
  const expected = planAreaCoverage(target, [], [{ outline: [a, b, c, d] }]);
  expect(expected).toMatchObject({ uncoveredArea: gap, regions: [{ area: gap }] });
  expect(planAreaCoverage(target, [], [split])).toMatchObject({ uncoveredArea: gap, regions: [{ area: gap }] });
});

it("measures the two ends of an interrupted taper independently of the sweep origin", () => {
  const finish = rectangle(0, 0, 5000, 2000);
  const [a, , c, d] = finish.outline;
  const target = { outline: [a, { x: 5000.002, y: 0 }, c, d] };
  const bridge = rectangle(4995, 500, 10, 1000);
  // Widths at the cuts are 0.0015 and 0.0005 mm. Each remaining band is 500 mm tall.
  const expected = { uncoveredArea: measure("area", 1, "mm2"), regions: [
    { area: measure("area", 0.875, "mm2") }, { area: measure("area", 0.125, "mm2") },
  ] };
  expect(planAreaCoverage(target, [bridge], [finish])).toMatchObject(expected);
  expect(planAreaCoverage(target, [], [finish, bridge])).toMatchObject(expected);
});

it("keeps one wedge when coincident sloping edges change owner at a grid vertex", () => {
  const a = { x: 0, y: 0 }, b = { x: 5000.333, y: 0 }, c = { x: 1000.333, y: 2000 }, d = { x: 0, y: 2000 };
  const whole = { outline: [a, b, c, d] };
  const split = { outline: [a, b, { x: 3684.333, y: 658 }, c, d] };
  const target = { outline: [a, { x: 5000.334, y: 0 }, c, d] };
  const gap = measure("area", 1, "mm2");
  for (const pieces of [[whole], [split], [whole, split], [split, whole]]) {
    expect(planAreaCoverage(target, [], pieces)).toMatchObject({ uncoveredArea: gap, regions: [{ area: gap }] });
  }
});

it.each([[1200, 5000.003, 380, 1020], [2182, 5000.001, 1000, 1182]])(
  "sums fractional widths before rounding a broken %i mm taper", (height, right, from, to) => {
    const finish = rectangle(0, 0, 5000, height);
    const [a, , c, d] = finish.outline;
    const target = { outline: [a, { x: right, y: 0 }, c, d] };
    const bridge = rectangle(4995, from, 10, to - from);
    const expected = { uncoveredArea: measure("area", 1, "mm2"), regions: [expect.anything(), expect.anything()] };
    expect(planAreaCoverage(target, [bridge], [finish])).toMatchObject(expected);
    expect(planAreaCoverage(target, [], [finish, bridge])).toMatchObject(expected);
    expect(planAreaCoverage(target, [], [bridge, finish])).toMatchObject(expected);
  },
);

it("preserves a fine cut opposite a grid cut on the same taper", () => {
  const finish = rectangle(0, 0, 5000, 1800.001);
  const [a, , c, d] = finish.outline;
  const target = { outline: [a, { x: 5000.512, y: 0 }, c, d] };
  // The remaining 7.8125 mm strip has a mean width of 0.128 mm.
  const exclusions = [rectangle(4995, 0, 10, 1346.0945), rectangle(4995, 1353.907, 10, 500)];
  expect(planAreaCoverage(target, exclusions, [finish])).toMatchObject({ uncoveredArea: measure("area", 1, "mm2") });
});

it("retains a fractional total across many separated cuts", () => {
  const finish = rectangle(0, 0, 5000, 1201);
  const [a, , c, d] = finish.outline;
  const target = { outline: [a, { x: 5000.003, y: 0 }, c, d] };
  const bridges = Array.from({ length: 60 }, (_, i) => rectangle(4995, 20 * i + 10, 10, i === 59 ? 11 : 10));
  const result = planAreaCoverage(target, bridges, [finish]);
  // Sixty 10 mm strips have their average centre at y = 595 mm.
  expect(result).toMatchObject({ uncoveredArea: { value: expect.closeTo(600 * 0.003 * (1 - 595 / 1201) * 1e-6, 16) } });
  if (typeof result !== "string") expect(result.regions).toHaveLength(60);
});

it("preserves a fine cut when the taper starts 1000 mm above the origin", () => {
  const finish = rectangle(0, 1000, 5000, 1800.001);
  const [a, , c, d] = finish.outline;
  const target = { outline: [a, { x: 5000.512, y: 1000 }, c, d] };
  const strip = (height: number) => planAreaCoverage(target, [
    rectangle(4995, 1000, 10, height), rectangle(4995, 2353.907, 10, 500),
  ], [finish]);
  // From y = 2346.0945 to 2353.907, 7.8125 mm at a mean width of 0.128 mm.
  const gap = measure("area", 1, "mm2");
  expect(strip(1346.0945)).toMatchObject({ uncoveredArea: gap, regions: [{ area: gap }] });
  const wider = strip(1346.09449);
  if (typeof wider === "string") throw new Error(wider);
  expect(wider.uncoveredArea.value).toBeGreaterThan(gap.value);
});

it("adds only new coverage, including across a hole or several previous footprints", () => {
  const ring = { ...square, holes: [rectangle(1000, 1000, 2000, 2000).outline] };
  const strip = rectangle(2000, 0, 3000, 4000);
  expect(planUnionAreaMm2([ring, strip, strip])).toBe(18_000_000);
  expect(planUnionAreaMm2([strip, ring, square])).toBe(20_000_000);
});

it("avoids the sweep corner limit for 500 adjacent footprints at a remote origin", () => {
  const row = Array.from({ length: 500 }, (_, i) => rectangle(1e9 + i * 4000, 1e9, 4000, 4000));
  expect(planUnionAreaMm2(row)).toBe(8_000_000_000);
});

it("measures repeated 200-corner floors once across orientations but keeps differences in holes", () => {
  const outline = Array.from({ length: 200 }, (_, i) => ({
    x: 5000 * Math.cos(i * Math.PI / 100), y: 5000 * Math.sin(i * Math.PI / 100),
  }));
  const rotated = [...outline.slice(73), ...outline.slice(0, 73)].reverse();
  const area = planUnionAreaMm2([{ outline }]);
  expect(typeof area).toBe("number");
  expect(planUnionAreaMm2([{ outline }, { outline: rotated }, { outline }])).toBe(area);
  const left = { ...square, holes: [rectangle(500, 500, 500, 500).outline] };
  const right = { ...square, holes: [rectangle(2500, 500, 500, 500).outline] };
  expect(planUnionAreaMm2([left, right])).toBe(16_000_000);
});
