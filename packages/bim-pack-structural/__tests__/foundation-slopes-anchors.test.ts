/**
 * @jest-environment node
 *
 * Slope setbacks, frost from the side, plate joints and one sill bolt's
 * strength, each against arithmetic worked by hand in the comments.
 */
import { checkSillAnchor, nearestGroundMm, platePieces, shearBreakoutLb, shortWallBolts, sillAnchorDesignSchema, sillBoltLateralLb, sillLoads, slopesAlong, tensionBreakoutLb, type AnchorPlace, type SillAnchorDesignInput } from "../src/foundation-depth";

const FT = 304.8, IN = 25.4;
const line = (...p: (readonly [number, number])[]) => p.map(([s, z]) => ({ s: s * FT, z: z * FT }));
const one = (r: ReturnType<typeof slopesAlong>) => r.map((x) => ({ kind: x.kind, h: +(x.heightMm / FT).toFixed(3), need: +(x.requiredMm / FT).toFixed(3), at: +(x.distanceMm / FT).toFixed(3), open: x.open }));

describe("slopes beside a footing, IRC 2021 R403.1.7", () => {
  it("descending: a third of its height, from the footing's face out to the slope at the bottom's level", () => {
    // Flat to 10 ft, then 12 ft down over 24 ft (1 in 2). The bottom is 2 ft down, so it is level with the slope 4 ft past the crest.
    expect(one(slopesAlong(line([0, 0], [10, 0], [34, -12], [60, -12]), -2 * FT, -FT))).toEqual([{ kind: "descending", h: 12, need: 4, at: 14, open: false }]);
  });
  it("descending: never more than 40 ft", () => {
    expect(one(slopesAlong(line([0, 0], [10, 0], [280, -135], [300, -135]), -2 * FT, -FT))[0]?.need).toBe(40);
  });
  it("steeper than 1 in 1: measured to a 45 degree line up from the toe", () => {
    // 20 ft down over 10 ft, toe at 20 ft. The line from the toe is level with a bottom 2 ft down at 20 - 18 = 2 ft.
    expect(one(slopesAlong(line([0, 0], [10, 0], [20, -20], [50, -20]), -2 * FT, -FT))[0]).toMatchObject({ at: 2, need: 6.667 });
  });
  it("ascending: half its height up to 15 ft, to its toe", () => {
    expect(one(slopesAlong(line([0, 0], [6, 0], [26, 10], [60, 10]), -2 * FT, 0))).toEqual([{ kind: "ascending", h: 10, need: 5, at: 6, open: false }]);
    expect(one(slopesAlong(line([0, 0], [6, 0], [86, 40], [99, 40]), -2 * FT, 0))[0]?.need).toBe(15);
  });
  it("leaves out 1 in 3 and flatter, and a slope whose toe is above the bottom", () => {
    expect(slopesAlong(line([0, 0], [10, 0], [40, -10], [50, -10]), -2 * FT, -FT)).toEqual([]);
    expect(slopesAlong(line([0, 0], [10, 0], [12, -1.5], [50, -1.5]), -2 * FT, -FT)).toEqual([]);
  });
  it("says when the slope runs off the ground given", () => {
    expect(one(slopesAlong(line([0, 0], [10, 0], [30, -10]), -2 * FT, -FT))[0]).toMatchObject({ open: true, h: 10 });
  });
  it("finds the nearest ground from the side", () => {
    // Level ground 3 ft over the bottom, then a cut face 1 ft away.
    expect(nearestGroundMm(line([0, 3], [1, 3], [1.001, -5], [9, -5]), 0) / FT).toBeCloseTo(1, 2);
    expect(nearestGroundMm(line([0, 3], [50, 3]), 0) / FT).toBeCloseTo(3, 6);
  });
});

describe("plates", () => {
  it("cuts a long plate into even pieces", () => {
    expect(platePieces(0, 36, 16)).toEqual([[0, 12], [12, 24], [24, 36]]);
    expect(platePieces(0, 16, 16)).toEqual([[0, 16]]);
    expect(platePieces(5, 9, null)).toEqual([[5, 9]]);
  });
  it("lets a short wall off with one bolt or none", () => {
    expect(shortWallBolts(0, 12 * IN, [])).toEqual({ at: [] });
    expect(shortWallBolts(0, 24 * IN, [])).toEqual({ at: [12 * IN] });
    expect(shortWallBolts(0, 24 * IN, [[7 * IN, 17 * IN]])).toHaveProperty("why");
    expect(shortWallBolts(0, 25 * IN, [])).toBeNull();
    expect(shortWallBolts(0, 8 * IN, [], 50 * IN)).toBeNull();
    expect(shortWallBolts(0, 18 * IN, [], 50 * IN)).toBeNull();
  });
});

// 1/2 in bolt, 7 in deep, middle of an 8 in stem wall, far from its ends, next bolts 6 ft off.
const PLACE: AnchorPlace = { diameterIn: 0.5, embedIn: 7, faceNearIn: 4, faceFarIn: 4, endLeftIn: Infinity, endRightIn: Infinity, spacingLeftIn: 72, spacingRightIn: 72, depthIn: 24, shareFt: 6, plateThicknessIn: 1.5, plateWidthIn: 5.5, plateEndIn: 36, plateSideIn: 2.75 };
const BASE: SillAnchorDesignInput = { fcPsi: 3000, kind: "headed", fyPsi: 36_000, fuPsi: 58_000, ductile: true, headAreaIn2: 0.291, plate: { specificGravity: 0.5, fcPerpPsi: 625, source: "synthetic", cd: 1.6 } };
const load = (upliftPlf: number, alongPlf: number, acrossPlf: number) => sillLoads.parse({ upliftPlf, alongPlf, acrossPlf, combination: "synthetic", source: "synthetic" });
const WASHER = { widthIn: 3, lengthIn: 3, holeIn: 0.5625 };
const check = (d: Partial<SillAnchorDesignInput>, p: Partial<AnchorPlace>, s: readonly [number, number, number], w: typeof WASHER | null = WASHER) => new Map(checkSillAnchor(sillAnchorDesignSchema.parse({ ...BASE, ...d }), { ...PLACE, ...p }, { strength: load(...s), service: load(s[0] * 0.6, s[1] * 0.6, s[2] * 0.6) }, w ?? undefined).map((i) => [i.key, i]));

describe("one sill bolt", () => {
  it("wood on concrete, NDS 12.3.1", () => {
    // Fes = 11,200 x 0.5 = 5,600 psi, Re = 7,500 / 5,600 = 1.3393, Fyb 45,000. Mode IIIs:
    // k3 = -1 + sqrt(2(2.3393)/1.3393 + 2(45,000)(3.3393)(0.25) / (3 x 7,500 x 2.25)) = -1 + sqrt(3.4933 + 1.4841) = 1.2310
    // Z = 1.2310 x 0.5 x 1.5 x 7,500 / (3.3393 x 3.2) = 648 lb. The NDS's own table prints 650.
    const along = sillBoltLateralLb({ diameterIn: 0.5, plateThicknessIn: 1.5, embedIn: 7, specificGravity: 0.5, fybPsi: 45_000 }, false);
    expect(along.mode).toBe("IIIs");
    expect(along.z).toBeCloseTo(648, 0);
    expect(sillBoltLateralLb({ diameterIn: 0.5, plateThicknessIn: 1.5, embedIn: 7, specificGravity: 0.5, fybPsi: 45_000 }, true).z).toBeLessThan(along.z);
  });
  it("breakout in tension, ACI 17.6.2", () => {
    // 21 in long x 8 in wide = 168 in2 of 9 x 49 = 441. Edge factor 0.7 + 0.3 x 4 / 10.5 = 0.8143.
    // Nb = 24 sqrt(3000) 7^1.5 = 24,346 lb. Ncb = 0.38095 x 0.8143 x 24,346 = 7,552 lb.
    const b = tensionBreakoutLb(sillAnchorDesignSchema.parse(BASE), PLACE);
    expect(b.areaIn2).toBeCloseTo(168, 6);
    expect(b.lb).toBeCloseTo(7552, -1);
    // Four near edges: hef falls to the farthest of them over 1.5.
    expect(tensionBreakoutLb(sillAnchorDesignSchema.parse(BASE), { ...PLACE, endLeftIn: 6, endRightIn: 6, spacingLeftIn: Infinity, spacingRightIn: Infinity }).hef).toBeCloseTo(4, 6);
  });
  it("breakout in shear toward the face, ACI 17.7.2", () => {
    // le = 8 x 0.5 = 4. Vb = 7 (4 / 0.5)^0.2 sqrt(0.5) x sqrt(3000) x 4^1.5 = 7.503 x 54.77 x 8 = 3,288 lb.
    // The block is whole: 12 x 6 = 72 = 4.5 x 16. Along the wall it is twice that.
    const d = sillAnchorDesignSchema.parse(BASE);
    expect(shearBreakoutLb(d, PLACE, 4, [36, 36], [Infinity, Infinity], false)).toBeCloseTo(3288, -1);
    expect(shearBreakoutLb(d, PLACE, 4, [36, 36], [Infinity, Infinity], true)).toBeCloseTo(6576, -1);
  });
  it("steel, pullout and the two together", () => {
    // Ase = 0.7854 (0.5 - 0.9743 / 13)^2 = 0.1419 in2. Tension 0.75 x 0.1419 x 58,000 = 6,172 lb. Shear 0.65 x 0.6 x 0.1419 x 58,000 = 3,210 lb.
    // Pullout 0.7 x 8 x 0.291 x 3,000 = 4,889 lb. Side face isn't asked for: 7 is under 2.5 x 4.
    const r = check({}, {}, [400, 300, 0]);
    expect(r.get("tension_steel")?.capacity).toBeCloseTo(6172, -1);
    expect(r.get("tension_pullout")?.capacity).toBeCloseTo(4889, 0);
    expect(r.get("shear_steel")?.capacity).toBeCloseTo(3210, -1);
    expect(r.has("tension_side_face")).toBe(false);
    // Pullout governs the tension: 2,400 / 4,889 = 0.491. Shear 1,800 / 3,210 = 0.561. Together 1.052 of 1.2.
    expect(r.get("interaction")).toMatchObject({ status: "met", capacity: 1.2 });
    expect(r.get("interaction")?.demand).toBeCloseTo(1.052, 2);
    // 3 x 3 less the hole = 8.7515 in2 at 625 psi = 5,470 lb, times (3 + 0.375) / 3 = 1.125 for a bearing under 6 in (NDS 3.10.4) = 6,153 lb.
    expect(r.get("washer_bearing")?.capacity).toBeCloseTo(6153, 0);
    // Under 3 in from the plate's end that factor is lost: 4 - 1.5 = 2.5 in.
    expect(check({}, { plateEndIn: 4 }, [400, 0, 0]).get("washer_bearing")?.capacity).toBeCloseTo(5470, 0);
  });
  it("passes and fails on each side of a strength", () => {
    const at = 3210.3 / 6;
    expect(check({}, {}, [0, at * 0.999, 0]).get("shear_steel")?.status).toBe("met");
    expect(check({}, {}, [0, at * 1.002, 0]).get("shear_steel")?.status).toBe("over");
  });
  it("never passes a plate in uplift for bending across its grain", () => {
    expect(check({}, {}, [100, 0, 0]).get("plate_bending")?.status).toBe("not_checked");
    expect(check({}, {}, [0, 100, 0]).has("plate_bending")).toBe(false);
  });
  it("leaves out what it isn't told", () => {
    expect(check({ headAreaIn2: undefined }, {}, [100, 100, 0]).get("tension_pullout")?.status).toBe("not_checked");
    expect(check({ headAreaIn2: undefined }, {}, [100, 100, 0]).get("interaction")?.status).toBe("not_checked");
    expect(check({}, { diameterIn: 0.5625 }, [100, 100, 0]).get("shear_steel")?.status).toBe("not_checked");
    expect(check({}, {}, [100, 0, 0], null).get("washer_bearing")?.status).toBe("not_checked");
    const post = check({ kind: "expansion", headAreaIn2: undefined }, {}, [100, 0, 0]);
    expect(post.get("report")?.status).toBe("not_checked");
    expect(post.get("tension_breakout")?.status).toBe("not_checked");
    const rated = check({ kind: "expansion", headAreaIn2: undefined, report: { name: "synthetic report", category: "1", pulloutLb: 3000, seismic: false } }, {}, [100, 0, 0]);
    expect(rated.get("tension_pullout")?.capacity).toBeCloseTo(1950, 6);
    expect(check({ kind: "adhesive", headAreaIn2: undefined, report: { name: "synthetic report", category: "1", seismic: false } }, {}, [100, 0, 0]).get("tension_bond")?.status).toBe("not_checked");
  });
  it("takes a quarter off the concrete in earthquake tension, and asks how it is limited", () => {
    const wind = check({}, {}, [100, 0, 0]), quake = check({ seismic: { category: "D", tension: true, shear: true } }, {}, [100, 100, 0]);
    for (const k of ["tension_breakout", "tension_pullout"]) expect(quake.get(k)?.capacity).toBeCloseTo((wind.get(k)?.capacity ?? 0) * 0.75, 6);
    expect(quake.get("tension_steel")?.capacity).toBe(wind.get("tension_steel")?.capacity);
    expect(quake.get("seismic_tension")?.status).toBe("not_checked");
    expect(quake.get("seismic_shear")?.status).toBe("not_checked");
  });
  it("uses the wood sill exception only where all of it holds", () => {
    const seismic = { category: "D" as const, tension: false, shear: true, woodSill: "synthetic record" };
    expect(check({ seismic }, {}, [0, 100, 0]).get("shear_breakout_along")).toMatchObject({ status: "met", capacity: null });
    const near = check({ seismic }, { endLeftIn: 7 }, [0, 100, 0]);
    expect(near.get("wood_sill_exception")?.status).toBe("over");
    expect(near.get("shear_breakout_along")?.capacity).not.toBeNull();
  });
  it("cuts the plate's strength near its end", () => {
    // 7 diameters is 3.5 in. At 2.5 in: 2.5 / 3.5.
    const full = check({}, {}, [0, 100, 0]).get("plate_shear_along")?.capacity ?? 0;
    expect(check({}, { plateEndIn: 2.5 }, [0, 100, 0]).get("plate_shear_along")?.capacity).toBeCloseTo((full * 2.5) / 3.5, 6);
    expect(check({}, { plateEndIn: 1.5 }, [0, 100, 0]).get("plate_shear_along")?.status).toBe("not_checked");
  });
});

describe("a footing standing on the slope itself", () => {
  it("counts the slope's whole height, up behind it as well", () => {
    // 1 in 2 from 10 ft behind the face to 14 ft past it: 12 ft high, 4 ft asked for. Level with a bottom 7 ft under the crest at 14 - 10 = 4 ft out.
    const whole = slopesAlong(line([-30, 0], [-10, 0], [14, -12], [60, -12]), -7 * FT, -6 * FT);
    expect(one(whole)).toEqual([{ kind: "descending", h: 12, need: 4, at: 4, open: false }]);
    // Seen from the face alone it is 7 ft high.
    expect(one(slopesAlong(line([0, -5], [14, -12], [60, -12]), -7 * FT, -6 * FT))[0]).toMatchObject({ h: 7 });
    // One wholly behind it is another side's.
    expect(slopesAlong(line([-30, 0], [-26, -4], [60, -4]), -7 * FT, -6 * FT)).toEqual([]);
    expect(one(slopesAlong(line([-10, 0], [14, -12], [60, -12]), -7 * FT, -6 * FT))[0]).toMatchObject({ open: true });
    // Rising ground counts from the face: 10 ft of it above, at no distance.
    expect(one(slopesAlong(line([-40, -10], [-20, -10], [20, 10], [60, 10]), -2 * FT, -1 * FT))[0]).toMatchObject({ kind: "ascending", h: 10, need: 5, at: 0, open: false });
  });
});
