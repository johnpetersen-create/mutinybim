/**
 * @jest-environment node
 *
 * Allowable stress design, unreinforced masonry, and what changes between
 * editions. The cracked-section numbers come from a separate program that cuts
 * the section into strips; the rest is arithmetic written here.
 */
import { checkMasonryLintelAllowable, checkMasonryPlainWall, checkMasonryShearWall, checkMasonryShearWallAllowable, checkMasonryWall, checkMasonryWallAllowable, MASONRY_CALCS, masonryLintelAllowableSchema, masonryPlainWallSchema, masonryShearWallAllowableSchema, masonryShearWallSchema, masonryWallAllowableSchema, masonryWallSchema, type MasonryPlainWallInput, type MasonryResult, type MasonryShearWallAllowableInput, type MasonryWallAllowableInput } from "@permitzip/bim-pack-structural";
import { elasticStress } from "../src/masonry/masonry-allowable";

const good = (r: MasonryResult | { readonly refused: string }): MasonryResult => { if ("refused" in r) throw new Error(r.refused); return r; };
const at = (r: MasonryResult, key: string) => r.checks.find((c) => c.key === key)!;
const unit = { nominalThicknessIn: 8 as const, faceShellIn: 1.25, webIn: 1, source: "Synthetic unit", status: "unverified" as const };
const material = { fmPsi: 2000, fyPsi: 60_000, ruptureFrPsi: 84, source: "SAMPLE" };
const words = { combination: "SAMPLE: D + 0.6W", loadSource: "SAMPLE" };
const WALL: MasonryWallAllowableInput = { loads: "service", unit, material, grout: "partial", bar: 5, spacingIn: 32, lapIn: 24, heightFt: 16, axialPlf: 700, eccentricityIn: 1, wallPsf: 45, transversePsf: 15, ends: "pinned", ...words };
const wall = (more: Partial<MasonryWallAllowableInput> = {}) => { const { loads: _l, ...i } = masonryWallAllowableSchema.parse({ ...WALL, ...more }); return good(checkMasonryWallAllowable(i)); };
const SHEAR: MasonryShearWallAllowableInput = {
  loads: "service", unit, material, grout: "partial", lengthIn: 120, heightFt: 10, bars: [4, 28, 60, 92, 116].map((atIn) => ({ atIn, size: 5 })), horizontal: { size: 5, count: 2, spacingIn: 48 },
  axialLb: 9000, shearLb: 5500, momentLbFt: 45_000, type: "ordinary", frictionMu: 0.7, ...words,
};
const shear = (more: Partial<MasonryShearWallAllowableInput> = {}) => { const { loads: _l, ...i } = masonryShearWallAllowableSchema.parse({ ...SHEAR, ...more }); return good(checkMasonryShearWallAllowable(i)); };

describe("the cracked elastic section", () => {
  it("agrees with the closed form for bending alone", () => {
    // b 12, d 10, 0.60 in2, n 16.11: np 0.08056, k 0.32885, j 0.89038. M 60,000 lb-in: fs = M/(As j d) = 11,231 psi, fm = 2M/(j k b d2) = 341.5 psi.
    const s = elasticStress(12, [{ from: 0, to: 12, width: 12 }], [{ at: 10, area: 0.6 }], 29 / 1.8, 0, 60_000)!;
    expect(s.c).toBeCloseTo(3.2885, 3);
    expect(s.fs).toBeCloseTo(11_231, -1);
    expect(s.fm).toBeCloseTo(341.5, 0);
  });
  it("is P/A + M/S while the whole section is in compression", () => {
    expect(elasticStress(12, [{ from: 0, to: 12, width: 12 }], [{ at: 10, area: 0.6 }], 16, 14_400, 14_400)).toMatchObject({ fm: 150, fs: 0 });
  });
});

describe("reinforced walls, 8.3", () => {
  it("matches a strip-by-strip count out of plane", () => {
    const r = wall();
    expect(at(r, "masonry_stress").demand!).toBeCloseTo(223.8, 0);
    expect(at(r, "masonry_stress").capacity).toBe(900);
    expect(at(r, "steel_stress").demand!).toBeCloseTo(6508.5, -1);
    expect(at(r, "steel_stress").capacity).toBe(32_000);
    expect(at(r, "axial")).toMatchObject({ demand: 1420 });
    // 0.25 x 2000 x 45.976 x (1 - (74.08/140)^2).
    expect(at(r, "axial").capacity!).toBeCloseTo(16_551.9, 0);
    expect(at(r, "shear").demand!).toBeCloseTo(2.689, 2);
    expect(at(r, "shear").capacity!).toBeCloseTo(40.588, 2);
    expect(r.passes).toBe(true);
  });
  it("matches it in plane, with shear and sliding by hand", () => {
    const r = shear();
    expect(at(r, "masonry_stress").demand!).toBeCloseTo(92.95, 1);
    expect(at(r, "steel_stress").demand!).toBeCloseTo(2323.4, 0);
    // 5,500 / 511.4 = 10.75 psi; 0.75 (61.83 + 48.49) = 82.7 is over the cap, 0.75 x 2.2424 x 44.72 = 75.21 psi.
    expect(at(r, "shear").demand!).toBeCloseTo(10.755, 2);
    expect(at(r, "shear").capacity!).toBeCloseTo(75.21, 1);
    // M/(V d) 0.818: low 0.7 (49,600 + 9,000) / 511.4 = 80.21, high 0.65 (0.6 x 49,600 + 9,000) / 511.4 = 49.27, 63.6% of the way: 60.52.
    expect(at(r, "sliding").capacity!).toBeCloseTo(60.52, 1);
  });
  it("matches the society's worked shear wall: 16 ft long, partly grouted, M/(V d) 0.625", () => {
    // fv 48.2 psi against a cap of 83.8 psi and a masonry share of 51.9 psi, on 726 in2; reproduced here on this section's own area.
    const m = 0.625, v = (4 - 1.75 * m) / 2 * Math.sqrt(2000) + (0.25 * 12_300) / 726;
    expect(0.75 * v).toBeCloseTo(51.9, 0);
    const r = shear({ lengthIn: 192, bars: [4, 48, 96, 144, 188].map((atIn) => ({ atIn, size: 5 })), axialLb: 12_300, shearLb: 35_000, momentLbFt: 350_000, horizontal: undefined });
    expect(r.values["fvmPsi"]!).toBeCloseTo((4 - 1.75 * m) / 2 * Math.sqrt(2000) + (0.25 * 12_300) / r.values["netAreaIn2"]!, 6);
    // Too much for the masonry alone.
    const far = shear({ lengthIn: 192, bars: [4, 48, 96, 144, 188].map((atIn) => ({ atIn, size: 5 })), axialLb: 12_300, shearLb: 45_000, momentLbFt: 450_000, horizontal: undefined });
    expect(at(far, "shear").status).toBe("over");
  });
  it("grows a special wall's shear and cuts its masonry's share", () => {
    const [plain, special] = [shear(), shear({ type: "special" })];
    expect(at(special, "shear").demand!).toBeCloseTo(1.5 * at(plain, "shear").demand!, 6);
    expect(special.values["fvmPsi"]!).toBeCloseTo((plain.values["fvmPsi"]! - (0.25 * 9000) / 511.40625) / 2 + (0.25 * 9000) / 511.40625, 6);
    expect(at(shear({ type: "special", edition: "2022" }), "shear").demand!).toBeCloseTo(2 * at(plain, "shear").demand!, 6);
  });
  it("fails past a limit, and counts no shear bars too far apart", () => {
    expect(at(wall({ transversePsf: 90 }), "steel_stress").status).toBe("over");
    expect(at(shear({ horizontal: { size: 5, count: 2, spacingIn: 56 } }), "shear").how).toMatch(/not counted/);
    expect(at(wall({ lapIn: undefined }), "lap").status).toBe("not_checked");
    expect(at(shear({ frictionMu: undefined }), "sliding").status).toBe("not_checked");
  });
  it("takes service loads only, and nothing of the strength method's", () => {
    expect(masonryWallAllowableSchema.safeParse({ ...WALL, loads: "factored" }).success).toBe(false);
    expect(masonryWallAllowableSchema.safeParse({ ...WALL, ductilityAxialPlf: 900 }).success).toBe(false);
    const { loads: _l, ...rest } = WALL;
    expect(masonryWallAllowableSchema.safeParse(rest).success).toBe(false);
    expect(masonryWallSchema.safeParse(WALL).success).toBe(false);
  });
  it("checks a lintel by the working-stress k and j", () => {
    const { loads: _l, ...i } = masonryLintelAllowableSchema.parse({ loads: "service", unit, material, clearSpanIn: 72, depthIn: 15.625, barDepthIn: 12.5, bar: 5, count: 1, bearingIn: 7.625, uniformPlf: 620, lateralSupportIn: 72, service: { uniformPlf: 620, spanOver: 600 }, ...words });
    const r = good(checkMasonryLintelAllowable(i));
    // Span 79.625 in, M 40,947 lb-in, k 0.2755, j 0.9082.
    expect(at(r, "steel_stress").demand!).toBeCloseTo(11_635.6, 0);
    expect(at(r, "masonry_stress").demand!).toBeCloseTo(274.69, 1);
    expect(at(r, "shear").demand!).toBeCloseTo(19.515, 2);
    expect(at(r, "bearing").demand!).toBeCloseTo(38.767, 2);
    expect(at(r, "bearing").capacity).toBe(660);
  });
});

describe("unreinforced walls", () => {
  const PLAIN: MasonryPlainWallInput = { method: "allowable", loads: "service", unit, grout: "solid", fmPsi: 2000, tensionPsi: 60, tensionSource: "SAMPLE table row", heightFt: 10, wall: { axialPlf: 900, eccentricityIn: 0.5, wallPsf: 78, transversePsf: 15 }, ...words };
  const run = (more: Partial<MasonryPlainWallInput> = {}) => checkMasonryPlainWall(masonryPlainWallSchema.parse({ ...PLAIN, ...more }));
  it("checks allowable stresses, 8.2", () => {
    const r = good(run());
    // A 91.5, S 116.28, h/r 54.52, Fa 424.2: 14.10/424.2 + 21.28/666.7 at mid-height.
    expect(at(r, "compression").demand!).toBeCloseTo(0.06517, 4);
    expect(at(r, "tension").demand!).toBeCloseTo(7.186, 2);
    expect(at(r, "buckling").capacity! / 89_707).toBeCloseTo(1, 3);
    expect(at(r, "shear").demand!).toBeCloseTo(1.291, 2);
    expect(at(r, "shear").capacity!).toBeCloseTo(64.43, 1);
    expect(r.passes).toBe(true);
  });
  const SD = { method: "strength" as const, loads: "factored" as const, wall: { ...PLAIN.wall!, transversePsf: 25 } };
  it("checks strength, 9.2, with the moment grown past an h/r of 45", () => {
    const r = good(run(SD));
    expect(at(r, "axial").capacity! / 59_616).toBeCloseTo(1, 3);
    // 3,975 lb-in becomes 3,992.
    expect(at(r, "compression").demand!).toBeCloseTo(48.43, 1);
    expect(at(r, "tension")).toMatchObject({ capacity: 36, status: "ok" });
    expect(at(r, "tension").demand!).toBeCloseTo(20.23, 1);
    expect(at(r, "shear").demand!).toBeCloseTo(128.75, 2);
    expect(at(r, "shear").capacity!).toBeCloseTo(6912, 0);
  });
  it("takes stack bond's own shear when grouted solid, and none when it isn't", () => {
    const [run2, stack] = [good(run({ ...SD, grout: "solid" })), good(run({ ...SD, grout: "solid", bond: "stack" }))];
    // 7.625 x 12 = 91.5 in2, 0.8 x 23 x 91.5 with nothing for the load down.
    expect(at(stack, "shear").capacity!).toBeCloseTo(1683.6, 1);
    expect(at(good(run({ grout: "solid", bond: "stack" })), "shear").capacity).toBe(15);
    // Bending across the bed joints doesn't change with the bond.
    for (const key of ["axial", "compression", "tension"]) expect(at(stack, key)).toEqual(at(run2, key));
    for (const more of [{}, SD]) expect(at(good(run({ ...more, grout: "none", bond: "stack" })), "shear")).toMatchObject({ status: "not_checked", capacity: null });
  });
  it("fails in tension, more so with none allowed", () => {
    expect(at(good(run({ ...SD, wall: { ...SD.wall, transversePsf: 60 } })), "tension").status).toBe("over");
    expect(at(good(run({ tensionPsi: 0 })), "tension").status).toBe("over");
    expect(at(good(run({ tensionPsi: 0, wall: { axialPlf: 900, eccentricityIn: 0, wallPsf: 78, transversePsf: 0 } })), "tension").status).toBe("ok");
  });
  it("checks a segment along the wall", () => {
    // 120 in long: A 915, S 7.625 x 120^2 / 6 = 18,300. 240,000/18,300 - 9,000/915 = 3.28 psi.
    const r = good(run({ wall: undefined, segment: { lengthIn: 120, axialLb: 9000, shearLb: 3000, momentLbFt: 20_000 } }));
    expect(at(r, "tension").demand!).toBeCloseTo(3.279, 3);
    expect(at(r, "shear").demand!).toBeCloseTo((1.5 * 3000) / 915, 6);
  });
  it("refuses loads of the other level, and neither or both parts", () => {
    expect(run({ loads: "factored" })).toHaveProperty("refused");
    expect(run({ wall: undefined })).toHaveProperty("refused");
    expect(run({ segment: { lengthIn: 120, axialLb: 0, shearLb: 0, momentLbFt: 0 } })).toHaveProperty("refused");
  });
});

describe("editions", () => {
  const strength = (edition?: "2013" | "2016" | "2022") => good(checkMasonryWall(masonryWallSchema.parse({ ...(edition ? { edition } : {}), unit, material, grout: "partial", bar: 5, spacingIn: 32, lapIn: 24, heightFt: 16, axialPlf: 700, eccentricityIn: 1, wallPsf: 45, transversePsf: 25, ductilityAxialPlf: 1100, ends: "pinned", ...words })));
  const segment = (edition: "2013" | "2016" | "2022", more: object = {}) => good(checkMasonryShearWall(masonryShearWallSchema.parse({ edition, unit, material, grout: "partial", lengthIn: 120, heightFt: 10, bars: SHEAR.bars, horizontal: SHEAR.horizontal, axialLb: 9000, shearLb: 9000, momentLbFt: 90_000, ductilityAxialLb: 10_000, type: "ordinary", frictionMu: 0.7, ...words, ...more })));
  it("is 2016 when left out, and cites the edition it used", () => {
    expect(strength()).toEqual(strength("2016"));
    for (const e of ["2013", "2016", "2022"] as const) for (const c of [...strength(e).checks, ...segment(e).checks]) expect(c.clause).toContain(`TMS 402-${e.slice(2)} `);
  });
  it("keeps 0.75 of a partly grouted wall's shear to 2016 and 0.70 of it in 2022", () => {
    const cap = (e: "2013" | "2016" | "2022") => at(segment(e), "shear").capacity!;
    expect(cap("2013")).toBeCloseTo(cap("2016"), 6);
    expect(cap("2022") / cap("2016")).toBeCloseTo(0.7 / 0.75, 6);
  });
  it("never lends 2013 a sliding rule it doesn't have, in either method", () => {
    expect(at(segment("2013"), "sliding")).toMatchObject({ status: "not_checked", capacity: null });
    expect(at(shear({ edition: "2013" }), "sliding")).toMatchObject({ status: "not_checked", capacity: null });
    expect(at(segment("2016"), "sliding").capacity).not.toBeNull();
  });
  it("changes the allowable axial load, its share in shear and friction in 2022", () => {
    expect(at(wall({ edition: "2022" }), "axial").capacity! / at(wall(), "axial").capacity!).toBeCloseTo(0.3 / 0.25, 6);
    // 61.83 less 0.05 x 9,000 / 511.4.
    expect(shear({ edition: "2022" }).values["fvmPsi"]!).toBeCloseTo(61.826 - 0.88, 2);
    // High end 0.65 (0.75 x 49,600 + 9,000) / 511.4 = 58.72, low 80.21: 63.6% of the way.
    expect(at(shear({ edition: "2022" }), "sliding").capacity!).toBeCloseTo(80.21 - 0.6364 * (80.21 - 58.72), 1);
  });
  it("leaves the rules it could not compare open", () => {
    expect(at(segment("2022", { type: "special", horizontal: { size: 5, count: 2, spacingIn: 40, hooked: true } }), "capacity_shear")?.status).toBe("not_checked");
  });
});

it("runs every calculation's own example", () => {
  for (const c of MASONRY_CALCS) {
    const ran = c.execute(c.info.example, {} as never);
    if (!ran.ok) throw new Error(`${c.info.id}: ${ran.reason}`);
    // The shear walls' own examples leave their hooks unstated.
    expect([c.info.id, ran.output.values[0]!.value]).toEqual([c.info.id, c.info.id.startsWith("struct.masonry_shear_wall") ? "incomplete" : "passes"]);
  }
});
