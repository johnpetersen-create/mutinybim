// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Coating volume is area × coats ÷ coverage, plus waste, rounded to containers once per product.
 */
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { coatingQuantities, type CoatingProduct, type CoatingQuantity } from "../src";

const m2 = (v: number) => measure("area", v, "m2");
const L = (v: number) => measure("volume", v, "L");
const pct = (v: number) => measure("ratio", v, "%");
const litres = (m: Measure | undefined) => (m ? measureIn(m, "L") : Number.NaN);
const PAINT: CoatingProduct = { product: "Eggshell", areas: [{ label: "101", area: m2(100) }], coats: 2, coverage: { area: m2(10), volume: L(1) }, waste: pct(10) };
const one = (more: Partial<CoatingProduct> = {}): CoatingQuantity => {
  const [q] = coatingQuantities([{ ...PAINT, ...more }]);
  if (!q) throw new Error("no result");
  return q;
};

describe("coating volume", () => {
  it("buys the same three litres for one area and a hundred pieces of it", () => {
    const order = { coats: 1, waste: pct(0), containerVolume: L(1) };
    const whole = one({ ...order, areas: [{ label: "wall", area: m2(30) }] });
    const areas = Array.from({ length: 100 }, (_, i) => ({ label: String(i), area: m2(0.3) }));
    expect(whole.containers?.count).toBe(3);
    expect(one({ ...order, areas }).containers).toEqual(whole.containers);
    expect(one({ ...order, areas: [...areas, { label: "extra", area: m2(0.001) }] }).containers?.count).toBe(4);
  });

  it("100 m², 2 coats at 10 m²/L and 10 % waste is 22 L: five 5 L containers, 25 L", () => {
    const q = one({ containerVolume: L(5) });
    expect([q.appliedVolume, q.wasteVolume, q.requiredVolume].map(litres)).toEqual([20, 2, 22].map((v) => expect.closeTo(v, 9)));
    expect(q.containers?.count).toBe(5);
    expect([q.containers?.purchaseVolume, q.containers?.leftoverVolume].map(litres)).toEqual([25, 3].map((v) => expect.closeTo(v, 9)));
    expect(q.input).toEqual({ ...PAINT, containerVolume: L(5) });
  });

  it("scales with coats, and counts no containers unless told their size", () => {
    expect(litres(one({ coats: 1 }).requiredVolume)).toBeCloseTo(11, 9);
    expect(litres(one({ coats: 3, waste: pct(0) }).requiredVolume)).toBeCloseTo(30, 9);
    expect(one()).not.toHaveProperty("containers");
  });

  it("takes a zero area as none needed", () => {
    const q = one({ areas: [{ label: "101", area: m2(0) }], containerVolume: L(5) });
    expect(q).toMatchObject({ requiredVolume: { value: 0 }, containers: { count: 0, purchaseVolume: { value: 0 } } });
  });

  it("gives the same answer in US units, with the US gallon of 231 in³", () => {
    // 400 sq ft a gallon: 1,000 sq ft in two coats is 5 gal, and 10 % waste makes 5.5.
    const us = one({ areas: [{ label: "101", area: measure("area", 1000, "ft2") }], coverage: { area: measure("area", 400, "ft2"), volume: measure("volume", 1, "gal") }, containerVolume: measure("volume", 5, "gal") });
    expect(measureIn(us.requiredVolume, "gal")).toBeCloseTo(5.5, 9);
    expect(measureIn(us.requiredVolume, "in3")).toBeCloseTo(5.5 * 231, 6);
    expect(us.containers?.count).toBe(2);
    const metric = one({ areas: [{ label: "101", area: m2(92.90304) }], coverage: { area: m2(37.161216), volume: L(3.785411784) }, containerVolume: L(18.92705892) });
    expect(metric.requiredVolume.value).toBeCloseTo(us.requiredVolume.value, 12);
    expect(metric.containers?.count).toBe(2);
  });
});

describe("whole containers", () => {
  it("rounds once for the product, not once a room", () => {
    // Each room needs 2.2 L. Rounded one by one that would be three 5 L containers.
    const q = one({ areas: ["101", "102", "103"].map((label) => ({ label, area: m2(10) })), containerVolume: L(5) });
    expect(q.areas.map((a) => [a.label, Math.round(litres(a.requiredVolume) * 1e9) / 1e9])).toEqual([["101", 2.2], ["102", 2.2], ["103", 2.2]]);
    expect(litres(q.requiredVolume)).toBeCloseTo(6.6, 9);
    expect(q.containers?.count).toBe(2);
  });

  it("buys no extra container for a rounding error, and one more for a real excess", () => {
    // 22 L into 2.2 L and 1.1 L containers, and into gallons that convert back to 22 L, all come out exact.
    expect(one({ containerVolume: L(2.2) }).containers?.count).toBe(10);
    expect(one({ containerVolume: L(1.1) }).containers?.count).toBe(20);
    expect(one({ containerVolume: measure("volume", 22 / 3.785411784, "gal") }).containers).toMatchObject({ count: 1, leftoverVolume: { value: expect.closeTo(0, 12) } });
    // A real 0.25-container excess on a large order must not round down.
    expect(one({ containerVolume: L(22 / 500000000.25) }).containers?.count).toBe(500000001);
    expect(one({ containerVolume: L(21.999) }).containers?.count).toBe(2);
    expect(one({ areas: [{ label: "spot", area: m2(1e-9) }], containerVolume: L(5) }).containers?.count).toBe(1);
  });

  it("keeps products apart, and refuses one listed twice whether or not its assumptions differ", () => {
    const both = coatingQuantities([{ ...PAINT, containerVolume: L(5) }, { ...PAINT, product: "Primer", coats: 1, waste: pct(5) }]);
    expect(both.map((q) => [q.input.product, Math.round(litres(q.requiredVolume) * 1e6) / 1e6, q.containers?.count])).toEqual([["Eggshell", 22, 5], ["Primer", 10.5, undefined]]);
    expect(() => coatingQuantities([PAINT, { ...PAINT, coats: 1 }])).toThrow(/"Eggshell" is listed twice.*coats, coverage or waste differ/);
    expect(() => coatingQuantities([PAINT, { ...PAINT, product: " eggshell " }])).toThrow(/listed twice/);
  });
});

describe("what it refuses", () => {
  const without = (key: keyof CoatingProduct): CoatingProduct => { const { [key]: _gone, ...rest } = PAINT; return rest as CoatingProduct; };
  it.each<[string, CoatingProduct, RegExp]>([
    ["no coverage", without("coverage"), /coverage\.area must be an area/],
    ["zero coverage", { ...PAINT, coverage: { area: m2(0), volume: L(1) } }, /coverage\.area must be more than 0/],
    ["a coverage volume that is an area", { ...PAINT, coverage: { area: m2(10), volume: m2(1) } }, /coverage\.volume must be a volume/],
    ["no waste stated", without("waste"), /waste must be a ratio.*0 for none/],
    ["waste as a plain number", { ...PAINT, waste: 0.1 as unknown as Measure }, /waste must be a ratio/],
    ["negative waste", { ...PAINT, waste: pct(-5) }, /waste must be 0 or more/],
    ["no coats", { ...PAINT, coats: 0 }, /coats must be a whole number/],
    ["half a coat", { ...PAINT, coats: 1.5 }, /coats must be a whole number/],
    ["a negative area", { ...PAINT, areas: [{ label: "101", area: m2(-1) }] }, /the area of 101 must be 0 or more/],
    ["an area that isn't finite", { ...PAINT, areas: [{ label: "101", area: { kind: "area", value: Number.NaN } }] }, /the area of 101 must be 0 or more/],
    ["an area in litres", { ...PAINT, areas: [{ label: "101", area: L(1) }] }, /the area of 101 must be an area/],
    ["no areas", { ...PAINT, areas: [] }, /at least one area/],
    ["an area with no label", { ...PAINT, areas: [{ label: " ", area: m2(1) }] }, /area 1 needs a label/],
    ["an empty container", { ...PAINT, containerVolume: L(0) }, /containerVolume must be more than 0/],
    ["no name", { ...PAINT, product: "" }, /needs a name/],
  ])("%s", (_, input, message) => {
    expect(() => coatingQuantities([input])).toThrow(message);
  });
});
