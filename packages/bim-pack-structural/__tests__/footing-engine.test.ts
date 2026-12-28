// SPDX-License-Identifier: Apache-2.0
import {
  bearingStrength, lineOfColumns, plainDepth, plainMoment, plainPunching, plainShear, punchingStrength, punchingStress,
  rigidPressure, rigidPressureLifted, rigidPressureTwoWay, settlement, stripOnSprings,
} from "../src/foundation-layout/footing-engine";
import { combinations, type FootingCase } from "../src/foundation-layout/load-cases";

/** Every expected number here is worked by hand from the method, not copied from the code's answer. */

describe("load combinations", () => {
  const all = new Set<FootingCase>(["dead", "live", "roofLive", "snow", "wind", "seismic", "seismicVertical"]);
  const names = (e: "2016" | "2022", l: "allowable" | "strength") => combinations(e, l, all).map((c) => c.name);

  it("takes each edition's own snow factors", () => {
    expect(names("2016", "strength")).toEqual(expect.arrayContaining(["1.4D", "1.2D + 1.6L + 0.5S", "1.2D + L + 1.6S", "1.2D + L + 0.5S + W", "0.9D - W", "1.2D + L + 0.2S + Eh + Ev", "0.9D - Eh - Ev"]));
    expect(names("2022", "strength")).toEqual(expect.arrayContaining(["1.2D + 1.6L + 0.3S", "1.2D + L + S", "1.2D + L + 0.15S + Eh + Ev"]));
    expect(names("2016", "allowable")).toEqual(expect.arrayContaining(["D + S", "D + 0.75L + 0.75S + 0.45W", "0.6D - 0.6W", "D + 0.75L + 0.75S + 0.525Eh + 0.525Ev"]));
    expect(names("2022", "allowable")).toEqual(expect.arrayContaining(["D + 0.7S", "D + 0.75L + 0.525S", "D + 0.75L + 0.1S + 0.525Eh + 0.525Ev"]));
  });
  it("never puts wind and seismic, or two winds, in one combination", () => {
    for (const c of combinations("2022", "strength", new Set([...all, "windAcross" as const]))) {
      expect(Number(!!c.factors.wind) + Number(!!c.factors.windAcross) + Number(!!(c.factors.seismic ?? c.factors.seismicVertical))).toBeLessThanOrEqual(1);
    }
  });
  it("is dead and live only when nothing else is there", () => {
    expect(combinations("2016", "strength", new Set<FootingCase>(["dead", "live"])).map((c) => c.name)).toEqual(["1.4D", "1.2D + 1.6L", "1.2D + L", "1.2D", "0.9D"].filter((n) => ["1.4D", "1.2D + 1.6L", "1.2D + L"].includes(n)));
  });
});

describe("soil pressure under a rigid footing", () => {
  it("is P/A(1 +- 6e/L) inside the middle third", () => {
    // 40 kip, 20 kip-ft on 5 ft square: e = 0.5 ft, 1600(1 +- 0.6).
    const p = rigidPressure(40_000, 20_000, 5, 5);
    expect([p.max, p.min, p.contact]).toEqual([expect.closeTo(2560, 6), expect.closeTo(640, 6), 1]);
  });
  it("is a triangle past it, and nothing once the load is off the edge", () => {
    // e = 1.5 ft on 6 ft: bears on 3(3 - 1.5) = 4.5 ft; max = 2P/(4.5 B).
    const p = rigidPressure(30_000, 45_000, 6, 4);
    expect(p.max).toBeCloseTo((2 * 30_000) / (4.5 * 4), 6);
    expect(p.contact).toBeCloseTo(0.75, 9);
    expect(rigidPressure(30_000, 90_000, 6, 4).stands).toBe(false);
    expect(rigidPressure(-1, 0, 6, 4).stands).toBe(false);
  });
  it("adds both ways in full contact, and balances a lifted corner", () => {
    expect(rigidPressureTwoWay(36_000, 9000, 9000, 6, 6)!.max).toBeCloseTo(1000 * (1 + 0.25 + 0.25), 6);
    // Off the kern both ways: more than the straight formula's 2,667 psf, with part of it lifted.
    const lifted = rigidPressureTwoWay(36_000, 30_000, 30_000, 6, 6)!;
    expect(lifted.max).toBeGreaterThan(1000 * (1 + 10 / 6));
    expect(lifted.contact).toBeLessThan(1);
    expect(rigidPressureTwoWay(30_000, 45_000, 0, 6, 4)!.contact).toBeCloseTo(0.75, 9);
  });
  it("finds the pressure under a footing lifted at a corner", () => {
    // The load 1 ft from two sides of a 6 ft square: it presses a 4 ft by 4 ft triangle, a pyramid of pressure.
    const p = rigidPressureLifted(16_000, 32_000, 32_000, 6, 6)!;
    expect(p.max).toBeCloseTo((6 * 16_000) / 16, 0);
    expect(p.contact).toBeCloseTo(8 / 36, 4);
    expect(rigidPressureLifted(16_000, 48_100, 1000, 6, 6)!.stands).toBe(false);
    // One way only, it agrees with the simple form.
    expect(rigidPressureLifted(30_000, 45_000, 1e-3, 6, 4)!.max).toBeCloseTo(rigidPressureLifted(30_000, 45_000, 0, 6, 4)!.max, 0);
  });
});

describe("plain concrete", () => {
  it("matches a published 9 in footing's arithmetic, at today's factor", () => {
    // 12 in strip, 9 in thick, 2,500 psi: S = 12 x 7^2 / 6 = 98 in3; 5 x 50 x 98 = 24,500 lb-in; 4/3 x 50 x 84 = 5,600 lb.
    expect(plainDepth(9)).toBe(7);
    expect(plainMoment(12, 7, 2500)).toBeCloseTo(0.6 * 24_500, 6);
    expect(plainShear(12, 7, 2500)).toBeCloseTo(0.6 * 5600, 6);
    expect(plainPunching(1, 2500)).toBeCloseTo(0.6 * 2 * (4 / 3) * 50, 6);
    expect(plainPunching(4, 2500)).toBeCloseTo(0.6 * 1.5 * (4 / 3) * 50, 6);
  });
});

describe("punching and bearing", () => {
  it("is V/bo d with no moment, and adds the moment's share", () => {
    expect(punchingStress(100_000, 0, 12, 12, 12)).toBeCloseTo(100_000 / (96 * 12), 9);
    // Square column: gamma v = 0.4; Jc = 12*24^3/6 + 24*12^3/6 + 12*24*24^2/2 = 117,504 in4.
    expect(punchingStress(0, 100_000, 12, 12, 12)).toBeCloseTo((0.4 * 100_000 * 12) / 117_504, 6);
  });
  it("takes the least of the three strengths", () => {
    expect(punchingStrength(1, 96, 12, 4000)).toBeCloseTo(4 * Math.sqrt(4000), 9);
    expect(punchingStrength(4, 96, 12, 4000)).toBeCloseTo(3 * Math.sqrt(4000), 9);
    expect(punchingStrength(1, 480, 6, 4000)).toBeCloseTo(2.5 * Math.sqrt(4000), 9);
    expect(bearingStrength(144, 3000, 5, 0.65)).toBeCloseTo(0.65 * 0.85 * 3000 * 144 * 2, 6);
  });
});

describe("a strip on soil springs", () => {
  const b = 24, h = 12, ei = 3.6e6 * ((b * h ** 3) / 12), ks = 150;
  const lambda = ((ks * b) / (4 * ei)) ** 0.25;
  it("matches the closed form for a long beam under one load", () => {
    const L = 8 * Math.PI / lambda, r = stripOnSprings(L, b, ei, ks, 0, [{ at: L / 2, load: 20_000 }]);
    expect(r.sag.moment).toBeCloseTo(20_000 / (4 * lambda), -2);
    expect(Math.abs(r.sag.moment / (20_000 / (4 * lambda)) - 1)).toBeLessThan(0.002);
    expect(Math.abs(r.maxPressure / ((20_000 * lambda) / (2 * b)) - 1)).toBeLessThan(0.002);
    expect(r.maxShear).toBeCloseTo(10_000, -1);
    // The least moment is -0.2079 P/(4 lambda), at a quarter turn past the load.
    expect(Math.abs(r.hog.moment / (-0.20788 * (20_000 / (4 * lambda))) - 1)).toBeLessThan(0.01);
  });
  it("matches the closed form for a load at a free end", () => {
    const L = 8 * Math.PI / lambda, r = stripOnSprings(L, b, ei, ks, 0, [{ at: 0, load: 10_000 }]);
    expect(Math.abs(r.maxPressure / ((2 * 10_000 * lambda) / b) - 1)).toBeLessThan(0.002);
    expect(Math.abs(r.hog.moment / (-0.3224 * 10_000 / lambda) - 1)).toBeLessThan(0.005);
  });
  it("is a rigid block when short and stiff, and doesn't bend under an even load", () => {
    const r = stripOnSprings(36, b, ei * 1e4, ks, 0, [{ at: 18, load: 9000 }]);
    expect(r.maxPressure).toBeCloseTo(9000 / (36 * b), 2);
    expect(r.sag.moment).toBeCloseTo((9000 * 36) / 8, -1);
    const even = stripOnSprings(400, b, ei, ks, 100, []);
    expect(even.maxPressure).toBeCloseTo(100 / b, 6);
    expect(Math.abs(even.sag.moment)).toBeLessThan(1);
  });
});

describe("a pad under a line of columns", () => {
  it("is a beam under even pressure when the loads center on it", () => {
    // 240 in pad, two 60 kip columns 48 in from each end: 500 lb/in. At a column +500*48^2/2; midspan 500*120^2/2 - 60000*72.
    const r = lineOfColumns(240, 60, [{ at: 48, load: 60_000 }, { at: 192, load: 60_000 }]);
    expect(r.pressure.max * 60).toBeCloseTo(500, 6);
    expect(r.at(48).moment).toBeCloseTo(576_000, 0);
    expect(r.at(120).moment).toBeCloseTo(-720_000, 0);
    expect(r.at(120).shear).toBeCloseTo(0, 3);
    expect(r.hog.moment).toBeCloseTo(-720_000, 0);
    expect(r.at(240).moment).toBeCloseTo(0, 0);
  });
  it("closes to zero at the far end with unequal loads, moments and a lifted end", () => {
    for (const cols of [[{ at: 30, load: 80_000 }, { at: 200, load: 30_000 }], [{ at: 20, load: 90_000 }, { at: 150, load: 5000 }], [{ at: 60, load: 50_000, moment: 200_000 }, { at: 180, load: 50_000 }], [{ at: 30, load: 10_000 }, { at: 225, load: 90_000 }]]) {
      const r = lineOfColumns(240, 60, cols), end = r.at(240);
      expect(Math.abs(end.shear)).toBeLessThan(1);
      expect(Math.abs(end.moment)).toBeLessThan(100);
    }
  });
});

describe("settlement of stated layers", () => {
  it("is added stress over modulus, spread two to one", () => {
    // 2000 psf on 4 x 4, a layer 0-4 ft down: 2000*16/36 = 888.9 psf at 2 ft; over 400 ksf x 48 in.
    expect(settlement(2000, 4, 4, [{ fromFt: 0, toFt: 4, how: { kind: "modulus", ksf: 400 } }]).totalIn).toBeCloseTo((888.889 / 400_000) * 48, 5);
  });
  it("is Cc H/(1+e0) log(p1/p0), and less where the soil has carried more before", () => {
    const layer = { fromFt: 4, toFt: 8, how: { kind: "consolidation" as const, cc: 0.3, e0: 0.9, initialPsf: 1000 } };
    const added = (2000 * 16) / 100;
    expect(settlement(2000, 4, 4, [layer]).totalIn).toBeCloseTo((0.3 / 1.9) * 48 * Math.log10((1000 + added) / 1000), 9);
    const before = settlement(2000, 4, 4, [{ ...layer, how: { ...layer.how, cr: 0.03, pastPsf: 1100 } }]).totalIn;
    expect(before).toBeCloseTo((48 / 1.9) * (0.03 * Math.log10(1.1) + 0.3 * Math.log10((1000 + added) / 1100)), 9);
  });
});
