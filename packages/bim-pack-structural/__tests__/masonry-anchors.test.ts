/**
 * @jest-environment node
 *
 * Anchor bolts in grout. The numbers were worked out apart from the code, by
 * hand or in a script of their own, and typed in.
 */
import { checkMasonryAnchor, masonryAnchorSchema, type MasonryAnchorInput, type MasonryResult } from "@permitzip/bim-pack-structural";
import { boltAreaIn2, boltShares, cutCircle } from "../src/masonry/masonry-anchors";

// 1/2 in headed bolt in the 8 in deep bond beam of an 8 in wall, 10 in from the wall's end, the next bolt 48 in away.
const BOLT: MasonryAnchorInput = {
  method: "strength", loads: "factored", fmPsi: 2000, type: "headed", diameterIn: 0.5, fyPsi: 36_000, embedIn: 7, thicknessIn: 7.625, groutWidthIn: 5.125, groutedDepthIn: 8,
  spacingLeftIn: 48, endLeftIn: 58, endRightIn: 10, tensionLb: 1200, alongLb: 800, acrossLb: 400, combination: "SAMPLE", loadSource: "SAMPLE",
};
const run = (more: Partial<MasonryAnchorInput> = {}) => checkMasonryAnchor(masonryAnchorSchema.parse({ ...BOLT, ...more }));
const ok = (more?: Partial<MasonryAnchorInput>): MasonryResult => { const r = run(more); if ("refused" in r) throw new Error(r.refused); return r; };
const at = (r: MasonryResult, key: string) => r.checks.find((c) => c.key === key)!;
const why = (more: Partial<MasonryAnchorInput>) => { const r = run(more); return "refused" in r ? r.refused : ""; };

describe("projected areas", () => {
  it("is a whole circle with nothing near, and half of one at an edge", () => {
    expect(cutCircle(6, Infinity, Infinity, Infinity)).toBeCloseTo(Math.PI * 36, 9);
    expect(cutCircle(6, 0, Infinity, 100)).toBeCloseTo(Math.PI * 18, 9);
  });
  it("matches the published overlap of two bolts 6 in deep and 6 in apart", () => {
    // Half a circle 56.55, and out to the middle at 3 in: 3 x 5.196 + 36 x 30 degrees = 15.59 + 18.85. The published example gives 90.98.
    expect(cutCircle(6, Infinity, 3, Infinity)).toBeCloseTo(90.98, 1);
    // 1.25 x 90.98 x sqrt(2000) = 5,087 lb, as published for the allowable load.
    expect(1.25 * cutCircle(6, Infinity, 3, Infinity) * Math.sqrt(2000)).toBeCloseTo(5087, -1);
  });
  it("uses the threaded area", () => { expect(boltAreaIn2(0.5)).toBeCloseTo(0.1419, 4); expect(boltAreaIn2(0.625)).toBeCloseTo(0.226, 4); expect(boltAreaIn2(0.55)).toBeNull(); });
});

describe("strength design, 402-16", () => {
  const r = ok();
  it.each([
    ["tension_breakout", 1200, 9052.35], ["tension_steel", 1200, 4597.51], ["shear_breakout_across", 400, 2042.14], ["shear_breakout_along", 800, 5456],
    ["shear_crushing", 894.43, 3591.37], ["shear_steel", 894.43, 2758.51], ["shear_pryout", 894.43, 18_104.69], ["shear_breakout_both", 0.3425, 1], ["interaction", 0.27426, 1],
  ])("%s", (key, demand, capacity) => { expect(at(r, key).demand!).toBeCloseTo(demand, demand > 10 ? 1 : 3); expect(at(r, key).capacity! / capacity).toBeCloseTo(1, 4); });
  it("passes, and names each clause", () => { expect(r.passes).toBe(true); expect(at(r, "interaction").clause).toBe("TMS 402-16 9.1.6.3.3"); });
  it("pulls a bent bolt out of its grout", () => {
    // 1.5 x 2000 x 2 x 0.625 + 300 pi (6.375 + 2 + 0.625) 0.625 = 3,750 + 5,301 = 9,051; times 0.65. Allowable: 1,500 + 2,121.
    const bent = { type: "bent" as const, diameterIn: 0.625, legIn: 2 };
    expect(at(ok(bent), "tension_pullout").capacity!).toBeCloseTo(5883.43, 1);
    expect(at(ok({ ...bent, method: "allowable", loads: "service" }), "tension_pullout").capacity!).toBeCloseTo(3620.58, 1);
  });
  it("fails past its strength, and is met at it", () => {
    const only = { alongLb: 0, acrossLb: 0 };
    const cap = at(ok(only), "tension_steel").capacity!;
    expect(at(ok({ ...only, tensionLb: cap }), "interaction").status).toBe("ok");
    expect(at(ok({ ...only, tensionLb: cap * 1.01 }), "interaction").status).toBe("over");
    expect(at(ok({ embedIn: 1.9 }), "embedment").status).toBe("over");
    expect(at(ok({ endRightIn: 1, alongLb: 800 }), "shear_breakout_along").status).toBe("over");
    expect(at(ok({ diameterIn: 1, embedIn: 7, groutWidthIn: 1.75 }), "grout_cover").status).toBe("over");
  });
});

describe("allowable stress and the other editions", () => {
  const asd = { method: "allowable" as const, loads: "service" as const };
  it("matches the published loads for a 1/2 in bolt of 60 ksi steel", () => {
    const r = ok({ ...asd, fyPsi: 60_000 });
    expect(at(r, "tension_steel").capacity!).toBeCloseTo(5112, -1.5);
    expect(at(r, "shear_steel").capacity!).toBeCloseTo(3067, -1);
    // 350 (2000 x 0.1419)^(1/4) = 1,437 under the 2013 edition, and 580 of it from 2016.
    expect(at(ok({ ...asd, edition: "2013" }), "shear_crushing").capacity!).toBeCloseTo(1437, -1);
    expect(at(r, "shear_crushing").capacity!).toBeCloseTo((1437 * 580) / 350, -1);
  });
  it("adds the ratios in 2013 and raises them to 5/3 from 2016", () => {
    const [a, b] = [at(ok({ edition: "2013" }), "interaction"), at(ok(), "interaction")];
    // 1200/4597.51 + 894.43/ (1050/1750 of 3591.37 = 2154.82).
    expect(a.demand!).toBeCloseTo(1200 / 4597.51 + 894.43 / 2154.82, 4);
    expect(a.clause).toBe("TMS 402-13 9.1.6.3.3");
    expect(b.demand!).toBeLessThan(a.demand!);
  });
  it("works from the bolt's tensile strength in 2022, and asks for it", () => {
    const r = ok({ edition: "2022", fuPsi: 60_000 });
    expect(at(r, "tension_steel").capacity!).toBeCloseTo(6385.43, 0);
    expect(at(r, "shear_steel").capacity!).toBeCloseTo(3320.42, 0);
    expect(at(ok({ edition: "2022", fuPsi: 60_000, ...asd }), "tension_steel").capacity!).toBeCloseTo(4256.95, 0);
    const none = ok({ edition: "2022" });
    expect(none.passes).toBe(false);
    expect(at(none, "tension_steel")).toMatchObject({ status: "not_checked", capacity: null });
  });
});

it("refuses what the method doesn't cover", () => {
  expect(why({ groutedDepthIn: 0 })).toMatch(/not in grout/);
  expect(why({ embedIn: 9 })).toMatch(/open cell/);
  expect(why({ type: "bent" })).toMatch(/leg/);
  expect(why({ loads: "service" })).toMatch(/factored loads/);
  expect(why({ method: "allowable" })).toMatch(/service loads/);
  expect(ok({ diameterIn: 0.55 }).checks.find((c) => c.key === "tension_steel")!.how).toMatch(/threadsPerIn/);
});

it("gives each bolt the plate half way to the next, and the ends to the last", () => {
  const s = boltShares([0, 120], [10, 58, 106], [0, 121]);
  expect(s.map((x) => x.shareFt)).toEqual([34 / 12, 4, 38 / 12]);
  expect(s.reduce((n, x) => n + x.shareFt, 0)).toBeCloseTo(10, 9);
  expect(s[2]).toMatchObject({ spacingLeftIn: 48, endRightIn: 15 });
});
