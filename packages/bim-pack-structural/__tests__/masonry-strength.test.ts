// SPDX-License-Identifier: Apache-2.0
import { checkMasonryDowels, checkMasonryLintel, checkMasonryShearWall, checkMasonryWall, checkPrecastLintel, masonryDevelopmentIn, masonryLintelSchema, masonryShearWallSchema, masonryWallSchema, type MasonryLintelInput, type MasonryResult, type MasonryShearWallInput, type MasonryWallInput } from "../src/masonry/masonry-strength";
import { masonrySection, masonryUnitSizes, rebarOf, type MasonryUnit } from "../src/masonry/masonry-units";

const unit: MasonryUnit = { nominalThicknessIn: 8, faceShellIn: 1.25, webIn: 1, source: "test", status: "unverified" };
const got = (r: MasonryResult | { readonly refused: string }): MasonryResult => { if ("refused" in r) throw new Error(r.refused); return r; };
const check = (r: MasonryResult, key: string) => { const c = r.checks.find((x) => x.key === key); if (!c) throw new Error(key); return c; };

describe("concrete masonry units", () => {
  it("takes one joint off the nominal size", () => {
    expect(masonryUnitSizes(8).find((u) => u.kind === "stretcher")?.actualIn).toEqual([7.625, 7.625, 15.625]);
    expect(masonryUnitSizes(12).find((u) => u.kind === "half")?.actualIn).toEqual([11.625, 7.625, 7.625]);
  });

  // NCMA TEK 14-1B, 8 in units with 1.25 in shells, per foot.
  it.each([
    [null, 30, 308.7, 2.84], [48, 40.7, 332, null], [32, 46, 343.7, 2.59], [24, 51.3, 355.3, null], [16, 62, 378.6, null], ["solid" as const, 91.5, 443.3, 2.2],
  ])("matches published section properties grouted at %s in", (every, an, inertia, r) => {
    const s = masonrySection(unit, every);
    expect(s.netAreaIn2).toBeCloseTo(an, 0);
    expect(Math.abs(s.netInertiaIn4 / inertia - 1)).toBeLessThan(0.002);
    if (r !== null) expect(Math.abs(s.radiusIn - r)).toBeLessThan(0.006);
  });
});

describe("a slender wall out of plane, TMS 402-16", () => {
  // A published worked example: 20 ft, No. 5 at 32 in, f'm 2,000, fr 88 psi, 1,491 lb/ft at mid-height, first-order moment 19,523 lb-in/ft.
  const w = 19_523 / (240 * 240) * 8 * 12;
  const base: MasonryWallInput = {
    unit, material: { fmPsi: 2000, fyPsi: 60_000, ruptureFrPsi: 88, source: "worked example" }, grout: "partial", bar: 5, spacingIn: 32, lapIn: 24, heightFt: 20,
    axialPlf: 1491, wallPsf: 0, transversePsf: w, ends: "pinned", combination: "worked example", loadSource: "worked example",
  };
  const run = (more: Partial<MasonryWallInput> = {}) => got(checkMasonryWall(masonryWallSchema.parse({ ...base, ...more })));

  it("matches the example's second-order moment and strength", () => {
    const r = run();
    expect(r.values["aIn"]).toBeCloseTo(0.441, 2);
    expect(Math.abs((r.values["icrIn4"] ?? 0) / 24.8 - 1)).toBeLessThan(0.02);
    expect(Math.abs((r.values["muInLb"] ?? 0) / 22_571 - 1)).toBeLessThan(0.01);
    expect(Math.abs((r.values["deltaUIn"] ?? 0) / 2.04 - 1)).toBeLessThan(0.02);
    expect(Math.abs((r.values["mnInLb"] ?? 0) / 30_410 - 1)).toBeLessThan(0.01);
    expect(check(r, "flexure").status).toBe("ok");
  });

  it("works the most steel by hand", () => {
    // c = 3.8125(.0025)/(.0025+.003103) = 1.7010, a = 1.3608: 1.25 in of shell and 0.1108 in of core.
    const c = check(run({ ductilityAxialPlf: 1000 }), "max_steel");
    const area = 12 * 1.25 + (12 * 8.3125) / 32 * (0.8 * 3.8125 * 0.0025 / (0.0025 + 1.5 * 60_000 / 29e6) - 1.25);
    expect(c.capacity).toBeCloseTo((1600 * area - 1000) / 60_000, 6);
  });

  it("takes the wall as cracked throughout when no modulus of rupture is stated", () => {
    const r = run({ material: { fmPsi: 2000, fyPsi: 60_000, source: "x y z" } });
    expect(r.values["muInLb"] ?? 0).toBeGreaterThan(run().values["muInLb"] ?? 0);
  });

  it("holds a wall over h/t 30 to 0.05f'm and finds instability", () => {
    const r = run({ heightFt: 24, axialPlf: 6000 });
    expect(check(r, "slender_axial")).toMatchObject({ capacity: 100, status: "over" });
    expect(check(run({ heightFt: 30, axialPlf: 6000 }), "flexure").status).toBe("over");
  });

  it("leaves unstated things unchecked, never passed", () => {
    const r = run({ lapIn: undefined });
    expect(["max_steel", "deflection", "lap"].map((k) => check(r, k).status)).toEqual(["not_checked", "not_checked", "not_checked"]);
    expect(r.passes).toBe(false);
  });

  it("refuses strengths outside the standard's range", () => {
    expect(masonryWallSchema.safeParse({ ...base, material: { ...base.material, fmPsi: 1000 } }).success).toBe(false);
    expect(masonryWallSchema.safeParse({ ...base, ends: "fixed" }).success).toBe(false);
  });
});

describe("laps", () => {
  it.each([[4, 12.2], [5, 19.5], [6, 37.1], [7, 51.4], [8, 79.0]])("No. %s in the centre of an 8 in wall, f'm 2,000: %s in as published", (size, lap) => {
    const bar = rebarOf(size)!;
    expect(Math.abs(masonryDevelopmentIn(bar, 60_000, 2000, 7.625 / 2 - bar.diameterIn / 2) - lap)).toBeLessThan(0.3);
  });
});

describe("a shear wall segment, TMS 402-16", () => {
  // One No. 5 at each end of a 64 in solidly grouted segment, no axial load: by hand.
  const base: MasonryShearWallInput = {
    unit, material: { fmPsi: 2000, fyPsi: 60_000, source: "hand" }, grout: "solid", lengthIn: 64, heightFt: 8, bars: [{ atIn: 4, size: 5 }, { atIn: 60, size: 5 }],
    horizontal: { size: 5, count: 1, spacingIn: 48 }, axialLb: 0, shearLb: 5000, momentLbFt: 40_000, ductilityAxialLb: 0, type: "ordinary", frictionMu: 0.7, combination: "hand", loadSource: "hand",
  };
  const run = (more: Partial<MasonryShearWallInput> = {}) => got(checkMasonryShearWall(masonryShearWallSchema.parse({ ...base, ...more })));

  it("balances every bar in tension", () => {
    const r = run();
    const c = r.values["cIn"]!;
    // Both bars pull unless the neutral axis passes them: 1600(7.625)(0.8c) = 0.31(60,000) + 0.31 fs1.
    const fs1 = Math.max(0, Math.min(60_000, 29e6 * 0.0025 * (4 - c) / c));
    expect(1600 * 7.625 * 0.8 * c).toBeCloseTo(0.31 * (60_000 + fs1), 0);
    const mn = (1600 * 7.625 * 0.8 * c * (32 - 0.4 * c) + 0.31 * 60_000 * 28 - 0.31 * fs1 * 28) / 12;
    expect(r.values["mnLbFt"]).toBeCloseTo(mn, 0);
  });

  it("works shear by hand: Mu/(Vu dv) 1.5 is taken as 1.0", () => {
    const r = run();
    expect(r.values["vnmLb"]).toBeCloseTo(2.25 * 7.625 * 64 * Math.sqrt(2000), 0);
    expect(r.values["vnsLb"]).toBeCloseTo(0.5 * 0.31 / 48 * 60_000 * 64, 0);
  });

  it("caps shear, and takes a quarter off a partly grouted wall", () => {
    const full = run({ momentLbFt: 1000, horizontal: { size: 6, count: 2, spacingIn: 8 } });
    expect(full.values["vnLb"]).toBeCloseTo(6 * 7.625 * 64 * Math.sqrt(2000), 0);
    const part = run({ grout: "partial" });
    const an = 2.5 * 64 + 5.125 * (8.15625 + 8.15625);
    expect(part.values["netAreaIn2"]).toBeCloseTo(an, 3);
    expect(part.values["vnLb"]).toBeCloseTo(0.75 * (part.values["vnmLb"]! + part.values["vnsLb"]!), 3);
  });

  it("uses the weaker end when the bars are not symmetrical", () => {
    const bars = [{ atIn: 4, size: 5 }, { atIn: 60, size: 8 }];
    const mirrored = [{ atIn: 4, size: 8 }, { atIn: 60, size: 5 }];
    expect(run({ bars }).values["mnLbFt"]).toBeCloseTo(run({ bars: mirrored }).values["mnLbFt"]!, 3);
  });

  it("holds a special wall to the shear that goes with 1.25 times its bending strength", () => {
    const special = { type: "special" as const, horizontal: { size: 5, count: 1, spacingIn: 48, fromTopIn: 4, hooked: true } };
    const r = run(special);
    expect(check(r, "vertical_spacing")).toMatchObject({ group: "detailing", status: "over" });
    // Worked apart from this code: Mn 93,420 lb-ft and Vn 61,504 lb. 2.5 Vu is the lesser demand at 40,000 lb-ft.
    expect(check(r, "capacity_shear")).toMatchObject({ status: "ok", demand: 12_500 });
    expect(check(r, "capacity_shear").capacity).toBeCloseTo(61_504, 0);
    // At 60,000 lb-ft it is 1.25 Mn: 1.25 (93,420) (5,000) / 60,000 = 9,731 against 0.8 Vn.
    const bent = check(run({ ...special, momentLbFt: 60_000 }), "capacity_shear");
    expect([bent.demand, bent.capacity].map((x) => Math.round(x!))).toEqual([9731, 49_203]);
    // 2.5 (40,000) is more than the wall's nominal strength at a ratio of 0.19.
    const hard = check(run({ ...special, shearLb: 40_000 }), "capacity_shear");
    expect(hard).toMatchObject({ status: "over", demand: 100_000 });
    expect(run({ ...special, momentLbFt: 0 }).complete).toBe(false);
  });

  it("counts no horizontal bar a 45 degree crack can miss", () => {
    const r = run({ horizontal: { size: 5, count: 1, spacingIn: 65, fromTopIn: 4 } });
    expect(r.values["vnsLb"]).toBe(0);
    expect(check(r, "shear").how).toMatch(/not counted/);
    expect(run({ horizontal: { size: 5, count: 1, spacingIn: 64, fromTopIn: 4 } }).values["vnsLb"]).toBeCloseTo(0.5 * 0.31 / 64 * 60_000 * 64, 0);
  });

  it("asks for hooks only where the bars are needed, and for a bar near the top", () => {
    // The masonry alone carries 5,000 lb.
    expect(run().checks.some((c) => c.key === "shear_hooks")).toBe(false);
    const heavy = { shearLb: 65_000, momentLbFt: 100_000 };
    expect(check(run(heavy), "shear_hooks").status).toBe("not_checked");
    expect(check(run({ ...heavy, horizontal: { size: 5, spacingIn: 48, hooked: false } }), "shear_hooks").status).toBe("over");
    expect(run({ ...heavy, horizontal: { size: 5, spacingIn: 48, hooked: true } }).checks.some((c) => c.key === "shear_hooks")).toBe(false);
    const inter = (fromTopIn?: number) => check(run({ type: "intermediate", horizontal: { size: 5, spacingIn: 48, ...(fromTopIn === undefined ? {} : { fromTopIn }) } }), "top_bar").status;
    expect([inter(), inter(16), inter(17)]).toEqual(["not_checked", "ok", "over"]);
  });
});

describe("dowels and precast lintels", () => {
  const material = { fmPsi: 2000, fyPsi: 60_000, source: "hand" };
  it("laps a dowel by Eq. 6-1 for the larger bar", () => {
    const r = got(checkMasonryDowels({ unit, material, bar: 5, dowel: 5, projectIn: 24 }));
    // 0.13 (0.625)^2 (60,000) (1.0) / (3.5 sqrt 2,000) = 19.5 in.
    expect(check(r, "dowel_lap").demand).toBeCloseTo(19.466, 2);
    expect(r.passes).toBe(true);
    expect(check(got(checkMasonryDowels({ unit, material, bar: 5, dowel: 4, projectIn: 24 })), "dowel_area").status).toBe("over");
    expect(check(got(checkMasonryDowels({ unit, material, bar: 5, dowel: 5, projectIn: 19 })), "dowel_lap").status).toBe("over");
  });

  it("never gives a precast lintel a strength its maker didn't state", () => {
    const base = { unit, material, clearSpanIn: 72, bearingIn: 7.625, uniformPlf: 900, source: "sheet" };
    expect(check(checkPrecastLintel(base), "maker").status).toBe("not_checked");
    const r = checkPrecastLintel({ ...base, capacityPlf: 1000 });
    expect(r.passes).toBe(true);
    // 75 lb an inch times 43.625 in, on 7.625 by 7.625 in.
    expect(check(r, "bearing").demand).toBeCloseTo((75 * 43.625) / 7.625 ** 2, 6);
    expect(check(checkPrecastLintel({ ...base, capacityPlf: 1000, groutedBearingIn: 0 }), "bearing").status).toBe("not_checked");
    expect(check(checkPrecastLintel({ ...base, capacityPlf: 899 }), "maker").status).toBe("over");
  });
});

describe("a lintel, TMS 402-16", () => {
  // The concrete masonry lintel manual's example 1 section: 11.625 in wide, one No. 5 at 4 in, f'm 2,000.
  const base: MasonryLintelInput = {
    unit: { ...unit, nominalThicknessIn: 12, faceShellIn: 1.25 }, material: { fmPsi: 2000, fyPsi: 60_000, ruptureFrPsi: 160, source: "manual" },
    clearSpanIn: 64, depthIn: 7.625, barDepthIn: 4, bar: 5, count: 1, bearingIn: 8, lapIn: 24, uniformPlf: 169, lateralSupportIn: 64, service: { uniformPlf: 120, spanOver: 600 }, combination: "1.4D", loadSource: "manual",
  };
  const run = (more: Partial<MasonryLintelInput> = {}) => got(checkMasonryLintel(masonryLintelSchema.parse({ ...base, ...more })));

  it("matches the manual's bending strength", () => {
    const r = run();
    expect(r.values["aIn"]).toBeCloseTo(1, 2);
    expect(Math.abs(r.values["mnInLb"]! / 65_100 - 1)).toBeLessThan(0.002);
    expect(check(r, "shear").capacity).toBeCloseTo(1.8 * Math.sqrt(2000) * 11.625 * 4, 0);
    expect(r.passes).toBe(true);
  });

  it("finds short bearing, and refuses a deep beam", () => {
    expect(check(run({ bearingIn: 3 }), "bearing_length").status).toBe("over");
    expect(checkMasonryLintel(masonryLintelSchema.parse({ ...base, depthIn: 72, barDepthIn: 68 }))).toHaveProperty("refused");
  });

  it("asks 1.3 times the cracking moment once bending is above three quarters", () => {
    const r = run({ uniformPlf: 1000 });
    const mcr = 160 * 11.625 * 7.625 ** 2 / 6;
    expect(check(r, "flexure").ratio).toBeGreaterThan(0.75);
    expect(check(r, "min_steel").demand).toBeCloseTo(1.3 * mcr / 12, 3);
  });
});
