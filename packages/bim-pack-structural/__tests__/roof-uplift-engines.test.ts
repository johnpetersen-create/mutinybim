/**
 * @jest-environment node
 *
 * Wind pressure and members bent up, each against arithmetic worked out here.
 */
import { upActions, upBending, upContinuous, upJoist, upPlate, upPlies, upStability, upTension, windEdgeWidth, windKe, windKz, windUplift, type WindSite } from "../src/roof-uplift";

const site: WindSite = { speedMph: 115, exposure: "C", meanRoofHeightFt: 15, leastWidthFt: 24, enclosure: "enclosed", kzt: 1 };

describe("wind pressure", () => {
  it("gives the published exposure coefficients in both editions", () => {
    // Table 26.10-1 as published in ASCE 7-16 and in ICC's and SEAOG's ASCE 7-22 slides. The table is rounded: its own formula gives 1.266 where it prints 1.26.
    const table = { "2016": { 10: [0.57, 0.85, 1.03], 40: [0.76, 1.04, 1.22], 100: [0.99, 1.26, 1.43] }, "2022": { 10: [0.57, 0.85, 1.03], 40: [0.74, 1.04, 1.22], 100: [0.95, 1.26, 1.43] } } as const;
    for (const ed of ["2016", "2022"] as const) for (const h of [10, 40, 100] as const) (["B", "C", "D"] as const).forEach((x, i) => { expect(Math.abs(windKz(ed, x, h, "directional") - table[ed][h][i]!)).toBeLessThanOrEqual(0.011); });
    expect(windKz("2022", "B", 20, "envelope")).toBe(0.7);
    expect(windKz("2022", "B", 20, "components")).toBeLessThan(0.63);
  });
  it("matches a published worked velocity pressure", () => {
    // A published 7-16 example: 150 mph, Exposure C, 40 ft, sea level: Kh = 1.044, qh = 51.1 psf with Kd in it.
    const p = windUplift("2016", { ...site, speedMph: 150, meanRoofHeightFt: 40, leastWidthFt: 100 }, "components", -1, true);
    if ("refused" in p) throw new Error(p.refused);
    expect(p.kz).toBeCloseTo(1.044, 3);
    expect(p.qKd).toBeCloseTo(51.1, 1);
    expect(p.psf).toBeCloseTo(51.1 * 1.18, 0);
  });
  it("applies Kd once, and adds internal pressure to the suction", () => {
    const p = windUplift("2022", site, "directional", -0.9 * 0.85, true);
    if ("refused" in p) throw new Error(p.refused);
    // 0.00256 x 0.849 x 0.85 x 115^2 = 24.4; x (0.765 + 0.18).
    expect(p.psf).toBeCloseTo(0.00256 * p.kz * 0.85 * 115 * 115 * 0.945, 6);
    expect(p.psf).toBeCloseTo(23.1, 0);
    const open = windUplift("2022", { ...site, enclosure: "partially_enclosed" }, "directional", -0.765, true);
    expect("psf" in open && open.psf / p.psf).toBeCloseTo((0.765 + 0.55) / 0.945, 6);
    const hang = windUplift("2022", site, "directional", -0.765, false);
    expect("psf" in hang && hang.gcpi).toBe(0);
  });
  it("holds the 16 psf least for components only, and refuses what a method does not cover", () => {
    const low = { ...site, speedMph: 85 };
    expect(windUplift("2016", low, "components", -0.3, true)).toMatchObject({ psf: 16, least: true });
    expect(windUplift("2016", low, "directional", -0.3, true)).toMatchObject({ least: false });
    expect(windUplift("2016", { ...site, meanRoofHeightFt: 61 }, "components", -1, true)).toHaveProperty("refused");
    expect(windUplift("2016", { ...site, meanRoofHeightFt: 30 }, "envelope", -1, true)).toHaveProperty("refused");
    expect(windUplift("2016", site, "directional", 0.4, true)).toHaveProperty("refused");
  });
  it("reads the ground elevation factor and the edge zone", () => {
    expect(windKe(undefined)).toBe(1);
    expect(windKe(5000)).toBeCloseTo(0.83, 2);
    expect(windEdgeWidth(24, 15)).toBe(3);
    expect(windEdgeWidth(60, 12)).toBeCloseTo(4.8, 9);
    expect(windEdgeWidth(200, 10)).toBe(8);
  });
});

describe("bent up", () => {
  const sec = { thicknessIn: 1.5, depthIn: 7.25, plies: 1 };
  it("does the statics of a simple span", () => {
    const even = upActions({ lengthIn: 144, pli: 2, points: [] });
    expect(even.moment).toBeCloseTo((2 * 144 ** 2) / 8, 6);
    expect(even.shear).toBeCloseTo(144, 9);
    expect(even.deflectionEI / ((5 * 2 * 144 ** 4) / 384)).toBeCloseTo(1, 4);
    const point = upActions({ lengthIn: 100, pli: 0, points: [{ atIn: 50, lb: 300 }] });
    expect(point.moment).toBeCloseTo(7500, 6);
    expect(point.deflectionEI / ((300 * 100 ** 3) / 48)).toBeCloseTo(1, 3);
    // Two loads: R0 = (200 x 75 + 100 x 25)/100 = 175; M at 25 = 4375, at 75 = 175 x 75 - 200 x 50 = 3125.
    expect(upActions({ lengthIn: 100, pli: 0, points: [{ atIn: 25, lb: 200 }, { atIn: 75, lb: 100 }] }).moment).toBeCloseTo(4375, 6);
  });
  it("finds no reversal when the net load is down, and nets a mixed one", () => {
    expect(upActions({ lengthIn: 100, pli: -1, points: [] }).moment).toBe(0);
    // 400 up at the middle, 2 a inch down: M = 10000 - 2500.
    expect(upActions({ lengthIn: 100, pli: -2, points: [{ atIn: 50, lb: 400 }] }).moment).toBeCloseTo(7500, 6);
  });
  it("bends the overhang on its own", () => {
    expect(upActions({ lengthIn: 100, pli: 2, points: [], overhangIn: 24 }).overhangMoment).toBe(576);
  });
  it("does the statics of a member over three supports, and of one past its last", () => {
    // Two equal spans L under w: 9wL²/128 between, wL²/8 over the middle, 5wL/8 of shear, 0.00541 wL⁴/EI.
    const two = upContinuous({ supportsIn: [0, 100, 200], lines: [{ fromIn: 0, toIn: 200, pli: 2 }], points: [] })!;
    expect(two.moment).toBeCloseTo((9 * 2 * 100 ** 2) / 128, 3);
    expect(two.overhangMoment).toBeCloseTo((2 * 100 ** 2) / 8, 6);
    expect(two.shear).toBeCloseTo((5 * 2 * 100) / 8, 6);
    expect(two.deflectionEI / ((2 * 100 ** 4) / 184.6)).toBeCloseTo(1, 2);
    // A 24 in. tail before a 100 in. span: wa²/2 at the support, w(L² - a²)²/8L² between.
    const tail = upContinuous({ supportsIn: [0, 100], lines: [{ fromIn: -24, toIn: 100, pli: 2 }], points: [] })!;
    expect(tail.overhangMoment).toBeCloseTo(576, 6);
    expect(tail.moment).toBeCloseTo((2 * (100 ** 2 - 24 ** 2) ** 2) / (8 * 100 ** 2), 3);
    // Pushed down it bends the other way, and two supports in one place can't be solved.
    expect(upContinuous({ supportsIn: [0, 100], lines: [{ fromIn: 0, toIn: 100, pli: -2 }], points: [] })!.moment).toBeCloseTo(0, 6);
    expect(upContinuous({ supportsIn: [0, 100, 100], lines: [{ fromIn: 0, toIn: 100, pli: 2 }], points: [] })).toBeNull();
  });
  it("holds each bay of a continuous member to its own length, not the longest one's", () => {
    // Supports at 0, 100 and 300 in, 1,000 lb up in the short bay. By three moments 6,250 lb-in stands over the middle
    // support, and the short bay rises (1000 x 100^3/48 - 6250 x 100^2/16)/EI = 0.564 in at midspan, over 100/240.
    const ei = 30_000_000, sec2 = { thicknessIn: 1.5, depthIn: 6, plies: 1 }, v = { fb: 2000, fv: 200, e: ei / 27, emin: 580_000, cd: 1.6 };
    const rise = (supportsIn: number[], atIn: number, spanIn: number) => {
      const a = upContinuous({ supportsIn, lines: [], points: [{ atIn, lb: 1000 }] })!;
      const joist = upJoist(a, 0, spanIn, { momentLbFt: 9999, shearLb: 9999, reactionLb: 9999, unbracedFt: 99, webStiffeners: "fitted", eiLbIn2: ei, source: "t" }, 0, 240);
      return [upBending(a, spanIn, sec2, v, 0, 240), joist].map((cs) => cs.find((c) => c.what === "deflection_up")!);
    };
    const mid = (1000 * 100 ** 3 / 48 - 6250 * 100 ** 2 / 16) / ei;
    expect(mid).toBeCloseTo(0.564, 3);
    const [near, far] = [rise([0, 100, 300], 50, 200), rise([0, 200, 300], 250, 200)];
    for (const c of [...near, ...far]) {
      expect(c.capacity).toBeCloseTo(100 / 240, 9);
      // The peak is a little off midspan, so no less than the hand sum there.
      expect(c.demand).toBeGreaterThanOrEqual(mid - 1e-9);
      expect(c.demand).toBeLessThan(mid * 1.02);
      expect(c.ratio).toBeGreaterThan(1.35);
      expect(c.basis).toContain("in its 100.0 in. bay");
    }
    expect(far[0]!.ratio).toBeCloseTo(near[0]!.ratio!, 6);
    // Equal bays: the one length there is.
    const even = upContinuous({ supportsIn: [0, 100, 200], lines: [{ fromIn: 0, toIn: 200, pli: 2 }], points: [] })!;
    expect(even.bays!.map((b) => b.spanIn)).toEqual([100, 100]);
    const c = upBending(even, 100, sec2, v, 0, 240).find((x) => x.what === "deflection_up")!;
    expect(c.capacity).toBeCloseTo(100 / 240, 9);
    expect(c.demand).toBeCloseTo(even.deflectionEI / ei, 9);
    // A tail is measured by twice its length.
    const tail = upContinuous({ supportsIn: [0, 100], lines: [{ fromIn: -24, toIn: 0, pli: 10 }], points: [] })!;
    expect(tail.bays!.map((b) => [b.spanIn, b.tail ?? false])).toEqual([[48, true], [100, false]]);
    // wa^4/8 + (wa^2/2)La/3 at its end.
    expect(tail.bays![0]!.deflectionEI / ((10 * 24 ** 4) / 8 + ((10 * 24 ** 2) / 2) * 100 * 24 / 3)).toBeCloseTo(1, 6);
  });
  it("needs the bottom edge braced: sheathing on the top does not help", () => {
    const v = { fb: 900, fv: 180, e: 1_600_000, emin: 580_000, cd: 1.6, cf: 1.2, cr: 1.15 }, a = upActions({ lengthIn: 144, pli: 2, points: [] });
    expect(upBending(a, 144, sec, v, undefined, undefined)[0]).toMatchObject({ ratio: null, why: expect.stringMatching(/bottom edge/) });
    const star = 900 * 1.6 * 1.2 * 1.15, sx = (1.5 * 7.25 ** 2) / 6;
    const held = upBending(a, 144, sec, v, 0, 240);
    expect(held[0]!.ratio).toBeCloseTo(5184 / sx / star, 9);
    expect(held[2]!.demand).toBeCloseTo((5 * 2 * 144 ** 4) / (384 * 1_600_000 * ((1.5 * 7.25 ** 3) / 12)), 4);
    // Unbraced: le = 1.63 x 144 + 3 x 7.25 = 256.5 (lu/d = 19.9), RB = sqrt(256.5 x 7.25)/1.5 = 28.75, FbE = 1.2 x 580000/826.4 = 842.
    const f = 842.2 / star, h = (1 + f) / 1.9, cl = h - Math.sqrt(h * h - f / 0.95);
    expect(upStability(sec, 144, 144, 580_000, star)).toBeCloseTo(cl, 3);
    expect(upBending(a, 144, sec, v, 144, undefined)[0]!.ratio).toBeCloseTo(held[0]!.ratio! / cl, 2);
    expect(upBending(a, 600, sec, v, 600, undefined)[0]!.why).toMatch(/too slender/);
  });
  it("adds bending from wind on the wall to a stud's tension", () => {
    const v = { fb: 900, ft: 575, cd: 1.6, cf: 1.3, cft: 1.3 }, s = { thicknessIn: 1.5, depthIn: 5.5, plies: 1 };
    const [t, both] = upTension(1000, 96, s, v, 2, 1);
    expect(t!.demand).toBeCloseTo(1000 / (1.5 * 4.5), 6);
    const fb = (2 * 96 ** 2) / 8 / ((1.5 * 5.5 ** 2) / 6);
    expect(both!.ratio).toBeCloseTo(1000 / 6.75 / (575 * 1.6 * 1.3) + fb / (900 * 1.6 * 1.3), 6);
    expect(upTension(1000, 96, s, { cd: 1.6 }, 0)[0]!.why).toBe("state Ft");
  });
  it("bends a flat plate between studs and shares a pull between plies", () => {
    const [b] = upPlate(300, 16, { thicknessIn: 1.5, depthIn: 5.5, plies: 2 }, { fb: 900, fv: 180, cd: 1.6, cfu: 1.15 });
    expect(b!.demand).toBeCloseTo(1200 / ((2 * 5.5 * 2.25) / 6), 6);
    expect(upPlies(900, 3, 1000).demand).toBe(600);
    expect(upPlies(900, 2, undefined).ratio).toBeNull();
  });
});
