/**
 * @jest-environment node
 *
 * Dowels in a footing, walls that meet, stack bond and lintel stirrups. The
 * expected numbers come from published examples or from arithmetic written here.
 */
import { checkMasonryFootingDowels, checkMasonryJunction, checkMasonryLintel, checkStackBond, masonryFootingDowelSchema, masonryJunctionSchema, masonryLintelSchema, type MasonryFootingDowelInput, type MasonryJunctionInput, type MasonryLintelInput, type MasonryResult } from "@permitzip/bim-pack-structural";
import { compressionDevelopmentIn, hookDevelopmentIn, rodGap, toEdge } from "../src/masonry/masonry-foundation";

const good = (r: MasonryResult | { readonly refused: string }): MasonryResult => { if ("refused" in r) throw new Error(r.refused); return r; };
const at = (r: MasonryResult, key: string) => r.checks.find((c) => c.key === key)!;

describe("dowels in a footing, ACI 318-19", () => {
  it("matches published development lengths", () => {
    // No. 6, 4,000 psi, close spacing and little side cover: 19.4 in. No. 8 with both factors 1.0: 14.9 in.
    expect(hookDevelopmentIn(6, 60_000, 4000, 1, 3, 2).ldh).toBeCloseTo(19.4, 1);
    expect(hookDevelopmentIn(8, 60_000, 4000, 1, 12, 12).ldh).toBeCloseTo(14.9, 0);
    expect(hookDevelopmentIn(5, 60_000, 6000, 1, 12, 12).ldh).toBeCloseTo(7, 0);
    expect(compressionDevelopmentIn(6, 60_000, 4000, 1)).toBeCloseTo(14.2, 1);
    expect(compressionDevelopmentIn(8, 60_000, 4000, 1)).toBeCloseTo(18.97, 2);
  });
  const DOWEL: MasonryFootingDowelInput = {
    dowel: 5, hooked: true, fyPsi: 60_000, fcPsi: 4000, embedIn: 9, thicknessIn: 14, coverIn: 3, spacingIn: 32, edgeIn: 12, hookRoomIn: 24, bearing: { axialPlf: 1450, areaIn2: 40 },
    shear: { shearPlf: 125, dowelIn2PerFt: 0.116, areaIn2: 40, fmPsi: 2000 }, bars: { modeled: 6, clashes: [] }, source: "SAMPLE",
  };
  const run = (more: Partial<MasonryFootingDowelInput> = {}) => good(checkMasonryFootingDowels(masonryFootingDowelSchema.parse({ ...DOWEL, ...more })));
  it("checks depth, development, bearing, shear and clashes", () => {
    const r = run();
    expect(at(r, "footing_depth")).toMatchObject({ demand: 9, capacity: 11 });
    // 60,000 x 0.8667 x 0.625^1.5 / (55 x 63.25) = 7.39 in.
    expect(at(r, "footing_tension").demand!).toBeCloseTo(7.386, 3);
    expect(at(r, "hook_room").demand).toBe(13);
    expect(at(r, "footing_bearing").capacity!).toBeCloseTo(0.65 * 0.85 * 4000 * 40, 6);
    // 0.75 x 0.6 x 0.116 x 60,000 = 3,132, under the cap of 0.75 x 400 x 40.
    expect(at(r, "footing_shear").capacity!).toBeCloseTo(3132, 6);
    expect(r.passes).toBe(true);
    expect(at(r, "footing_tension").clause).toBe("ACI 318-19 25.4.3.1");
  });
  it("reports a footing too thin, a dowel too short and a clash as failures", () => {
    expect(at(run({ thicknessIn: 11 }), "footing_depth").status).toBe("over");
    expect(at(run({ thicknessIn: 12 }), "footing_depth").status).toBe("ok");
    expect(at(run({ embedIn: 7 }), "footing_tension").status).toBe("over");
    // Straight, the same bar needs far more than a hook.
    expect(at(run({ hooked: false, hookRoomIn: undefined }), "footing_tension").status).toBe("over");
    const clash = run({ bars: { modeled: 6, clashes: ["dowel 4.0 in along with bar-1"] } });
    expect(at(clash, "footing_clash")).toMatchObject({ status: "over" });
    expect(at(clash, "footing_clash").how).toContain("bar-1");
  });
  it("leaves open what is not there to read, and counts no hook in compression", () => {
    const r = run({ bars: undefined, bearing: undefined, shear: undefined, hookRoomIn: undefined });
    for (const key of ["footing_clash", "footing_bearing", "footing_shear", "hook_room"]) expect(at(r, key).status).toBe("not_checked");
    expect(r.passes).toBe(false);
    // 9 in less the bend's 2.5 in is less than the 11.86 in a No. 5 needs.
    expect(at(run({ compression: true }), "footing_compression")).toMatchObject({ status: "over", capacity: 6.5 });
  });
  it("measures between bars and to a footing's edge", () => {
    const rod = (a: [number, number, number], b: [number, number, number]) => ({ id: "x", a, b, r: 1 });
    expect(rodGap(rod([0, 0, 0], [0, 0, -10]), rod([-50, 3, -5], [50, 3, -5]))).toBeCloseTo(3, 9);
    expect(rodGap(rod([0, 0, 0], [0, 0, -10]), rod([-50, 0, -14], [50, 0, -14]))).toBeCloseTo(4, 9);
    const square = [[0, 0], [100, 0], [100, 40], [0, 40]] as const;
    expect(toEdge(square, [30, 15])).toBeCloseTo(15, 9);
    expect(toEdge(square, [30, 15], true)).toBeCloseTo(70, 9);
  });
});

const unit = { nominalThicknessIn: 8 as const, faceShellIn: 1.25, webIn: 1, source: "Synthetic unit", status: "unverified" as const };
const material = { fmPsi: 2000, fyPsi: 60_000, ruptureFrPsi: 84, source: "SAMPLE" };
const words = { combination: "SAMPLE", loadSource: "SAMPLE" };

describe("walls that work together", () => {
  const J: MasonryJunctionInput = { unit, material, grout: "solid", heightIn: 120, beamsAtIn: [36, 76, 116], bar: 5, count: 2, legIn: 30, shearLb: 20_000, ...words };
  const run = (more: Partial<MasonryJunctionInput> = {}) => good(checkMasonryJunction(masonryJunctionSchema.parse({ ...J, ...more })));
  it("checks spacing, bars, development and shear", () => {
    const r = run();
    expect(at(r, "junction_spacing").demand).toBe(40);
    expect(at(r, "junction_area").demand!).toBeCloseTo(0.3333, 4);
    // 0.13 x 0.3906 x 60,000 / (3.5 x 44.72) = 19.47 in.
    expect(at(r, "junction_development").demand!).toBeCloseTo(19.466, 3);
    // 2.25 x 915 x 44.72 = 92,070 lb, and three beams 0.5 x 3 x 0.62 x 60,000 = 55,800 lb.
    expect(at(r, "junction_shear").capacity!).toBeCloseTo(0.8 * (92_070.1 + 55_800), 0);
    expect(r.passes).toBe(true);
  });
  it("fails on wide beams, few bars and short legs, and refuses stack bond and none at all", () => {
    expect(at(run({ beamsAtIn: [60, 116] }), "junction_spacing").status).toBe("over");
    expect(at(run({ bar: 4, count: 1 }), "junction_area").status).toBe("over");
    expect(at(run({ legIn: 12 }), "junction_development").status).toBe("over");
    expect(at(run({ shearLb: 120_000 }), "junction_shear").status).toBe("over");
    expect(checkMasonryJunction(masonryJunctionSchema.parse({ ...J, bond: "stack" }))).toHaveProperty("refused");
    expect(checkMasonryJunction(masonryJunctionSchema.parse({ ...J, beamsAtIn: [] }))).toHaveProperty("refused");
  });
});

describe("stack bond", () => {
  const S = { horizontalRatio: 0.0004, spacingIn: 48, beamSpacingIn: 48, unitLengthIn: 16, thicknessIn: 8, openEnds: false, grouted: true };
  it("asks for horizontal steel, and more of a special wall", () => {
    expect(checkStackBond(S)).toMatchObject({ passes: true, widthPerBarIn: 48, plainShear: { nominalPsi: 23, axialPart: 0 } });
    expect(checkStackBond({ ...S, horizontalRatio: 0.0002 }).passes).toBe(false);
    expect(checkStackBond({ ...S, horizontalRatio: 0.00028 }).passes).toBe(true);
    expect(checkStackBond({ ...S, spacingIn: 56 }).passes).toBe(false);
    const special = checkStackBond({ ...S, type: "special" });
    expect(special.checks.map((c) => c.status)).toEqual(["over", "over", "over"]);
    expect(checkStackBond({ ...S, type: "special", horizontalRatio: 0.0015, spacingIn: 24, openEnds: true }).passes).toBe(true);
  });
  it("counts one unit's length to a bar without close bond beams", () => {
    expect(checkStackBond({ ...S, beamSpacingIn: 56 }).widthPerBarIn).toBe(16);
    expect(checkStackBond({ ...S, beamSpacingIn: null }).widthPerBarIn).toBe(16);
    expect(checkStackBond({ ...S, edition: "2022" }).checks[0]!.clause).toBe("TMS 402-22 4.6");
  });
});

describe("lintel stirrups", () => {
  const L: MasonryLintelInput = {
    unit, material, clearSpanIn: 96, depthIn: 23.625, barDepthIn: 20.5, bar: 6, count: 1, bearingIn: 15.625, uniformPlf: 4000, lateralSupportIn: 96, service: { uniformPlf: 2800, spanOver: 360 },
    stirrups: { size: 4, spacingIn: 8, firstIn: 4, topBar: 4, topBarDepthIn: 2.5 }, ...words,
  };
  const run = (more: Partial<MasonryLintelInput> = {}) => good(checkMasonryLintel(masonryLintelSchema.parse({ ...L, ...more })));
  it("adds their strength where the masonry is not enough", () => {
    // 4,000 plf x 4 ft = 16,000 lb over 0.8 x 15,729 = 12,583 lb. No. 4 at 8 in: 0.5 x 0.2/8 x 60,000 x 20.5 = 15,375 lb.
    // Their sum, 31,104 lb, is over the cap of 4 x 7.625 x 20.5 x 44.72 = 27,962 lb.
    const r = run();
    expect(at(r, "shear")).toMatchObject({ demand: 16_000, status: "ok" });
    expect(at(r, "shear").capacity!).toBeCloseTo(0.8 * 27_962, 0);
    expect(at(run({ stirrups: undefined }), "shear").status).toBe("over");
    expect(at(r, "stirrup_area").demand!).toBeCloseTo(0.0427, 4);
    // Mid-depth 10.25: 10.25 + 0.375 - 1.5 = 9.125 below it, 10.25 - 2.25 - 1.5 = 6.5 above; half of 12.24 in is wanted.
    expect(at(r, "stirrup_anchorage").demand!).toBeCloseTo(6.12, 2);
    expect(at(r, "stirrup_anchorage").capacity!).toBeCloseTo(6.5, 6);
  });
  it("leaves them out while the masonry is enough", () => {
    const r = run({ uniformPlf: 3000 });
    expect(at(r, "shear").capacity!).toBeCloseTo(12_582.9, 1);
    expect(r.checks.some((c) => c.key.startsWith("stirrup"))).toBe(false);
  });
  it("fails on spacing, a late first one, and a lintel too shallow to hold their hooks", () => {
    const st = (more: object) => run({ stirrups: { ...L.stirrups!, ...more } });
    expect(at(st({ spacingIn: 12 }), "stirrup_spacing").status).toBe("over");
    expect(at(st({ firstIn: 6 }), "stirrup_first").status).toBe("over");
    expect(at(st({ size: 5 }), "stirrup_anchorage").status).toBe("over");
    expect(at(run({ depthIn: 15.625, barDepthIn: 12.5 }), "stirrup_anchorage").status).toBe("over");
  });
});
