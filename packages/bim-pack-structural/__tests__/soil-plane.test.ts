/**
 * @jest-environment node
 *
 * Soil pressure under any plain outline bent both ways, stress down in the
 * soil, a pad on springs with column moments, and when a footing is rigid.
 * Each number is worked by hand, or against a second method written here.
 */
import { crackedEi, lambdaL, lineOfColumns, RIGID_LAMBDA_L, rigidPressure, stiffestRigid, stripOnSprings } from "../src/foundation-layout/footing-engine";
import { combinations, type FootingCase } from "../src/foundation-layout/load-cases";
import { areaMoments, beyond, planePressure, rectangle, stressAt, tipFactor, type PlanePoint } from "../src/foundation-layout/soil-plane";

const within = (p: readonly PlanePoint[], x: number, y: number) => p.reduce((odd, a, i) => { const b = p[(i + 1) % p.length]!; return a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x ? !odd : odd; }, false);
/** Adds the plane up over a fine grid: a second way to the three sums the soil must balance. */
const addUp = (p: readonly PlanePoint[], s: { a: number; b: number; c: number }, n = 600) => {
  const xs = p.map((q) => q.x), ys = p.map((q) => q.y), [x0, y0] = [Math.min(...xs), Math.min(...ys)], [dx, dy] = [(Math.max(...xs) - x0) / n, (Math.max(...ys) - y0) / n];
  let [f, mx, my] = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const [x, y] = [x0 + (i + 0.5) * dx, y0 + (j + 0.5) * dy], q = Math.max(0, s.a + s.b * x + s.c * y); if (q > 0 && within(p, x, y)) { f += q * dx * dy; mx += q * x * dx * dy; my += q * y * dx * dy; } }
  return [f, mx, my];
};
const L_SHAPE = [{ x: -2, y: -2 }, { x: 5, y: -2 }, { x: 5, y: 1 }, { x: 1, y: 1 }, { x: 1, y: 5 }, { x: -2, y: 5 }];

describe("pressure under a rigid footing bent both ways", () => {
  it("is a corner pyramid when the load is near a corner", () => {
    // A right triangle of contact with legs u, pressure q at the corner: P = q u^2/6, centered u/4 from each side.
    // 9,000 lb at 0.75 ft from both sides of a 6 ft square: u = 3 ft, q = 6 x 9,000/9 = 6,000 psf, 4.5 of 36 sq ft.
    const p = planePressure(rectangle(6, 6), 9000, 9000 * 2.25, 9000 * 2.25)!;
    expect(p.max).toBeCloseTo(6000, 3);
    expect(p.contact).toBeCloseTo(4.5 / 36, 6);
  });
  it("matches a published retaining wall footing: 6,100 lb/ft on 6 ft, turned back 20,500 against 4,662.6 lb-ft", () => {
    // PDHonline C155's wall: it gives 1,423.4 psf at the toe and 610 at the heel, with its lengths rounded.
    const p = planePressure(rectangle(6, 1), 6100, 6100 * 3 - (20_500 - 4662.6), 0)!;
    expect(p.max / 1423.4).toBeCloseTo(1, 2);
    expect(p.min / 610).toBeCloseTo(1, 1);
    expect(tipFactor(rectangle(6, 1), { x: 3 - 20_500 / 6100, y: 0 }, { x: 4662.6 / 6100, y: 0 })).toBeCloseTo(4.4, 1);
  });
  it("is the one-way answer when it is bent one way", () => {
    for (const m of [10_000, 45_000, 70_000]) { const a = planePressure(rectangle(6, 4), 30_000, m, 0)!, b = rigidPressure(30_000, m, 6, 4); expect([a.max / b.max, a.contact]).toEqual([expect.closeTo(1, 8), expect.closeTo(b.contact, 8)]); }
  });
  it.each([
    ["a square", rectangle(6, 6), 36_000, 36_000, 24_000], ["an L", L_SHAPE, 40_000, 90_000, -20_000], ["an L, load near its inside corner", L_SHAPE, 40_000, 60_000, 60_000],
    ["a trimmed corner", [{ x: -3, y: -3 }, { x: 3, y: -3 }, { x: 3, y: 1 }, { x: 1, y: 3 }, { x: -3, y: 3 }], 25_000, 40_000, 25_000], ["a triangle", [{ x: 0, y: 0 }, { x: 6, y: 0 }, { x: 0, y: 6 }], 10_000, 35_000, 10_000],
  ] as [string, PlanePoint[], number, number, number][])("balances the load under %s, added up over a grid", (_n, outline, load, mx, my) => {
    const p = planePressure(outline, load, mx, my)!;
    expect(p.stands).toBe(true);
    const [f, x, y] = addUp(outline, p);
    expect(f! / load).toBeCloseTo(1, 2);
    expect((x! - mx) / load).toBeCloseTo(0, 1);
    expect((y! - my) / load).toBeCloseTo(0, 1);
    expect(p.min).toBeGreaterThanOrEqual(0);
  });
  it("falls when the load is off the footing, and when nothing presses down", () => {
    expect(planePressure(rectangle(6, 6), 1000, 3001, 0)!.stands).toBe(false);
    expect(planePressure(rectangle(6, 6), 1000, 2100, -4000)!.stands).toBe(false);
    expect(planePressure(rectangle(6, 6), 0, 0, 0)!.stands).toBe(false);
    expect(planePressure(rectangle(6, 6), Number.NaN, 0, 0)!.stands).toBe(false);
    // In the notch of an L, off the concrete but between its legs: it stands on both.
    expect(planePressure(L_SHAPE, 1000, 1400, 1400)!.stands).toBe(true);
  });
  it("tips when the moments have grown to carry the load to an edge", () => {
    expect(tipFactor(rectangle(6, 4), { x: 0, y: 0 }, { x: 1, y: 0 })).toBeCloseTo(3, 9);
    expect(tipFactor(rectangle(6, 4), { x: -1, y: 0 }, { x: 1, y: 0 })).toBeCloseTo(4, 9);
    expect(tipFactor(rectangle(6, 4), { x: 4, y: 0 }, { x: 1, y: 0 })).toBe(0);
  });
  it("measures an outline and what lies past a section", () => {
    // The L: 7 x 3 and 3 x 4.
    expect(areaMoments(L_SHAPE).a).toBeCloseTo(33, 9);
    const past = beyond(L_SHAPE, { x: 1, y: 0 }, { x: 1, y: 0 });
    expect([past.area, past.turn, past.length]).toEqual([expect.closeTo(12, 9), expect.closeTo(24, 9), expect.closeTo(3, 9)]);
  });
});

/** Newmark's stress under the corner of an evenly pressed rectangle, over the pressure. */
const newmark = (b: number, l: number, z: number) => { const [m, n] = [b / z, l / z], v = m * m + n * n + 1, w = m * m * n * n, u = (2 * m * n * Math.sqrt(v)) / (v + w); return ((u * (v + 1)) / v + Math.atan2(2 * m * n * Math.sqrt(v), v - w)) / (4 * Math.PI); };
describe("stress down in the soil", () => {
  const even = (outline: readonly PlanePoint[], q: number, bottomFt = 0) => ({ outline, plane: { a: q, b: 0, c: 0 }, bottomFt });
  it.each([[4, 4, 4], [4, 4, 1], [3, 20, 5], [3, 20, 0.5]])("matches Newmark under the middle of %d x %d ft, %d ft down", (b, l, z) => {
    expect(stressAt([even(rectangle(b, l), 1000)], { x: 0, y: 0 }, -z) / (4000 * newmark(b / 2, l / 2, z))).toBeCloseTo(1, 1);
    expect(Math.abs(stressAt([even(rectangle(b, l), 1000)], { x: 0, y: 0 }, -z) / (4000 * newmark(b / 2, l / 2, z)) - 1)).toBeLessThan(0.02);
  });
  it("adds a neighbor's, and is one point load from far off", () => {
    const far = stressAt([even(rectangle(2, 2), 2500)], { x: 30, y: 0 }, -10);
    expect(far / ((3 * 10_000 * 1000) / (2 * Math.PI * Math.hypot(30, 10) ** 5))).toBeCloseTo(1, 2);
    const both = stressAt([even(rectangle(4, 4), 1000), even(rectangle(4, 4).map((p) => ({ x: p.x + 6, y: p.y })), 1000)], { x: 0, y: 0 }, -5);
    expect(both).toBeGreaterThan(stressAt([even(rectangle(4, 4), 1000)], { x: 0, y: 0 }, -5) * 1.05);
  });
  it("carries the whole of a partly lifted footing's load", () => {
    // Added up over a wide plane 3 ft down, the stress is the load.
    const p = planePressure(rectangle(6, 4), 30_000, 45_000, 20_000)!, area = { outline: rectangle(6, 4), plane: p, bottomFt: 0 };
    let sum = 0;
    for (let x = -30; x < 30; x++) for (let y = -30; y < 30; y++) sum += stressAt([area], { x: x + 0.5, y: y + 0.5 }, -3);
    expect(sum / 30_000).toBeCloseTo(1, 1);
    expect(sum / 30_000).toBeGreaterThan(0.97);
  });
});

describe("when a footing is rigid", () => {
  const [b, h] = [48, 14], ei = crackedEi(b, h, 3000);
  it("is Hetenyi's quarter of pi, and the stiffest soil turns it round", () => {
    const ks = stiffestRigid(120, b, ei);
    expect(lambdaL(120, b, ei, ks)).toBeCloseTo(RIGID_LAMBDA_L, 9);
    expect(ks).toBeCloseTo(((4 * 0.25 * 57_000 * Math.sqrt(3000) * h ** 3) / 12) * (Math.PI / 480) ** 4, 6);
  });
  it("presses under a middle load as Hetenyi's closed form for a short beam says", () => {
    // Greatest over average: (lambda L/2)(cosh + cos + 2)/(sinh + sin), at lambda L.
    for (const l of [40, 120, 300]) {
      const ks = 100, x = lambdaL(l, b, ei, ks), r = stripOnSprings(l, b, ei, ks, 0, [{ at: l / 2, load: 10_000 }]);
      expect((r.maxPressure * l * b) / 10_000 / (((x / 2) * (Math.cosh(x) + Math.cos(x) + 2)) / (Math.sinh(x) + Math.sin(x)))).toBeCloseTo(1, 3);
    }
  });
  it("on very soft soil is the rigid pad, column moments and all", () => {
    const cols = [{ at: 30, load: 40_000, moment: 200_000 }, { at: 100, load: 40_000 }], soft = stripOnSprings(144, b, ei * 1000, 1, 0, cols), stiff = lineOfColumns(144, b, cols);
    expect(soft.maxPressure / stiff.pressure.max).toBeCloseTo(1, 3);
    expect(Math.abs(soft.sag.moment / stiff.sag.moment - 1)).toBeLessThan(0.015);
    for (const x of [20, 60, 85, 120]) { expect(soft.at(x).shear).toBeCloseTo(stiff.at(x).shear, -2); expect(Math.abs(soft.at(x).moment - stiff.at(x).moment)).toBeLessThan(5000); }
  });
});

describe("earth pressure in the combinations", () => {
  const names = (level: "allowable" | "strength", ...cases: FootingCase[]) => combinations("2016", level, new Set<FootingCase>(["dead", ...cases])).map((c) => c.name);
  it("adds whole and holds back in part, never both levels at once", () => {
    expect(names("allowable", "earth")).toEqual(["D + H", "D + 0.6H"]);
    expect(names("strength", "earth")).toEqual(["1.4D + 1.6H", "1.4D + 0.9H", "0.9D + 1.6H", "0.9D + 0.9H", "1.2D + 1.6H", "1.2D + 0.9H"]);
    expect(names("strength")).toEqual(["1.4D", "1.2D"]);
  });
  it("never lets water, or load on the fill, hold anything back", () => {
    for (const level of ["allowable", "strength"] as const) for (const c of combinations("2016", level, new Set<FootingCase>(["dead", "wind", "earth", "water", "surcharge", "uplift"]))) {
      const f = c.factors, less = level === "allowable" ? 0.6 : 0.9;
      if (f.earth === less) expect([f.water, f.surcharge, f.uplift]).toEqual([undefined, undefined, undefined]);
      else expect(f.water).toBe(f.earth);
      // The weight on the fill and the lift under the footing are never counted together.
      expect(!!f.surcharge && !!f.uplift).toBe(false);
    }
  });
});
