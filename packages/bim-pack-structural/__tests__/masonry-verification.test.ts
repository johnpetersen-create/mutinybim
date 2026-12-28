/**
 * @jest-environment node
 *
 * The verification cases of docs/MASONRY-VERIFICATION.md. Every expected
 * number was printed by docs/review/masonry-verification/cases.py, which
 * imports nothing from the application, and typed in here.
 */
import {
  checkMasonryAnchor, checkMasonryFootingDowels, checkMasonryLintel, checkMasonryPlainWall, checkMasonryShearWall, checkMasonryWall, checkMasonryWallAllowable, masonryAnchorSchema, masonryFootingDowelSchema, masonryLintelSchema, masonryPlainWallSchema, masonryShearWallSchema, masonryWallAllowableSchema, masonryWallSchema,
  type MasonryResult,
} from "@permitzip/bim-pack-structural";
import { checkMasonryStripFooting } from "../src/masonry/masonry-interfaces";
import { masonryDevelopmentIn } from "../src/masonry/masonry-strength";
import { rebarOf } from "../src/masonry/masonry-units";

const good = (r: MasonryResult | { readonly refused: string }): MasonryResult => { if ("refused" in r) throw new Error(r.refused); return r; };
const at = (r: MasonryResult, key: string) => { const c = r.checks.find((x) => x.key === key); if (!c) throw new Error(`no ${key}`); return c; };
/** Within a tenth of a percent. */
const close = (got: number | null | undefined, hand: number) => expect(Math.abs((got ?? NaN) / hand - 1)).toBeLessThan(0.001);
const unit = { nominalThicknessIn: 8 as const, faceShellIn: 1.25, webIn: 1, source: "SAMPLE", status: "verified" as const };
const material = { fmPsi: 2000, fyPsi: 60_000, ruptureFrPsi: 163, source: "SAMPLE" };
const words = { combination: "SAMPLE", loadSource: "SAMPLE" };

const m1 = (transversePsf: number, edition?: "2013" | "2016" | "2022") => good(checkMasonryWall(masonryWallSchema.parse({ unit, material, grout: "solid", bar: 5, spacingIn: 24, lapIn: 24, heightFt: 16, axialPlf: 1000, eccentricityIn: 1.5, wallPsf: 81, transversePsf, ends: "pinned", ...words, ...(edition ? { edition } : {}) })));
const m2 = (shearLb: number, momentLbFt: number) => good(checkMasonryShearWall(masonryShearWallSchema.parse({ unit, material, grout: "solid", lengthIn: 96, heightFt: 10, bars: [[4, 6], [32, 5], [64, 5], [92, 6]].map(([atIn, size]) => ({ atIn, size })), horizontal: { size: 5, spacingIn: 32, hooked: true, fromTopIn: 4 }, axialLb: 20_000, shearLb, momentLbFt, type: "ordinary", frictionMu: 0.7, ...words })));
const m3 = (uniformPlf: number) => good(checkMasonryLintel(masonryLintelSchema.parse({ unit, material, clearSpanIn: 96, depthIn: 23.625, barDepthIn: 20, bar: 5, count: 2, bearingIn: 8, uniformPlf, lateralSupportIn: 96, ...words })));
const m6 = (momentLbFt: number, tensionPsi = 60) => good(checkMasonryPlainWall(masonryPlainWallSchema.parse({ method: "allowable", loads: "service", unit, grout: "solid", fmPsi: 2000, tensionPsi, tensionSource: "SAMPLE", heightFt: 8, segment: { lengthIn: 72, axialLb: 6000, shearLb: 2000, momentLbFt }, ...words })));
const m7 = (tensionLb: number) => good(checkMasonryAnchor(masonryAnchorSchema.parse({ method: "strength", loads: "factored", fmPsi: 2000, type: "headed", diameterIn: 0.625, fyPsi: 36_000, embedIn: 6, thicknessIn: 7.625, groutWidthIn: 5.125, groutedDepthIn: 8, spacingLeftIn: 48, endLeftIn: 60, endRightIn: 60, tensionLb, alongLb: 0, acrossLb: 0, ...words })));
const m8 = (embedIn: number) => good(checkMasonryFootingDowels(masonryFootingDowelSchema.parse({ dowel: 5, hooked: true, fyPsi: 60_000, fcPsi: 3000, embedIn, thicknessIn: 14, coverIn: 3, spacingIn: 32, edgeIn: 14, hookRoomIn: 14, source: "SAMPLE" })));

describe("each case against its hand calculation", () => {
  it("M1, a slender wall out of plane", () => {
    const r = m1(60);
    close(r.values["aIn"], 0.570208); close(at(r, "flexure").demand, 2050.83); close(at(r, "flexure").capacity, 2896.34);
    // The most wind it takes: 83.29 psf.
    expect([at(m1(83.2), "flexure").status, at(m1(83.4), "flexure").status]).toEqual(["ok", "over"]);
  });
  it("M2, a shear wall segment", () => {
    const r = m2(18_000, 100_000);
    close(r.values["cIn"], 8.56557); close(at(r, "flexure").capacity, 366_598); close(r.values["vnmLb"], 96_160.8); close(r.values["vnsLb"], 27_900); close(at(r, "shear").capacity, 99_248.6);
    expect([at(m2(18_000, 366_500), "flexure").status, at(m2(18_000, 366_700), "flexure").status]).toEqual(["ok", "over"]);
  });
  it("M3, a lintel, which shear governs", () => {
    const r = m3(1500);
    close(at(r, "flexure").demand, 14_083.3); close(at(r, "flexure").capacity, 51_546.4); close(at(r, "shear").demand, 6000); close(at(r, "shear").capacity, 12_276); close(at(r, "bearing").demand, 114.754);
    expect([at(m3(3068), "shear").status, at(m3(3070), "shear").status, at(m3(3070), "flexure").status]).toEqual(["ok", "over", "ok"]);
  });
  it.each([[5, 19.4658], [6, 37.1025], [8, 78.9796]])("M4, development of a No. %s", (size, inches) => {
    const bar = rebarOf(size)!;
    close(masonryDevelopmentIn(bar, 60_000, 2000, (7.625 - bar.diameterIn) / 2), inches);
  });
  it("M5, allowable stresses in bending alone", () => {
    const { loads: _l, ...i } = masonryWallAllowableSchema.parse({ loads: "service", unit, material, grout: "solid", bar: 5, spacingIn: 16, heightFt: 10, axialPlf: 0, wallPsf: 0, transversePsf: 20, ends: "pinned", ...words });
    const r = good(checkMasonryWallAllowable(i));
    close(at(r, "steel_stress").demand, 3804.16); close(at(r, "masonry_stress").demand, 116.818);
  });
  it("M6, an unreinforced segment, up to the tension it is allowed", () => {
    const r = m6(8000);
    close(at(r, "tension").demand, 3.64299); close(at(r, "compression").demand, 0.0460651); close(at(r, "shear").demand, 5.46448); close(at(r, "shear").capacity, 64.918);
    // P/A is M/S at 6,000 lb-ft: 72,000/6,588 = 6,000/549. With no tension allowed that is the most it takes.
    expect([at(m6(6000, 0), "tension").status, at(m6(6010, 0), "tension").status]).toEqual(["ok", "over"]);
  });
  it("M7, a bolt in tension, which its steel governs", () => {
    const r = m7(1000);
    close(r.values["aptIn2"], 84.9022); close(at(r, "tension_breakout").capacity, 7593.88); close(at(r, "tension_steel").capacity, 7322.4);
    expect([at(m7(7320), "tension_steel").status, at(m7(7325), "tension_steel").status, at(m7(7325), "tension_breakout").status]).toEqual(["ok", "over", "ok"]);
  });
  it("M8, a hooked dowel", () => {
    close(at(m8(9), "footing_tension").demand, 7.87296);
    expect(at(m8(7.8), "footing_tension").status).toBe("over");
  });
  it("M9, the strip footing", () => {
    const r = checkMasonryStripFooting({ footingId: "F", widthIn: 60, thicknessIn: 14, wallThicknessIn: 7.625, fcPsi: 4000, fyPsi: 60_000, coverIn: 3, deadPlf: 1200, livePlf: 300, allowableBearingPsf: 2000, soilDepthFt: 0, transverse: { size: 5, spacingIn: 10 }, wallBasePlf: 1750, turned: false, source: "SAMPLE" });
    const x = good(r);
    close(at(x, "strip_bearing").demand, 475 / 2000); close(at(x, "strip_flexure").demand, 12_628.1 / 209_196); close(at(x, "strip_steel").demand, 0.812903);
  });
});

describe("what a case may not be used for", () => {
  it("checks the 2022 edition by its own rules and names it", () => { for (const c of m1(60, "2022").checks) if (c.clause.startsWith("TMS")) expect(c.clause).toMatch(/^TMS 402-22 /); });
  it("refuses factored loads in the allowable stress path, and a strength outside the standard's range", () => {
    expect(masonryWallAllowableSchema.safeParse({ loads: "factored", unit, material, grout: "solid", bar: 5, spacingIn: 16, heightFt: 10, axialPlf: 0, wallPsf: 0, transversePsf: 20, ends: "pinned", ...words }).success).toBe(false);
    expect(masonryWallSchema.safeParse({ unit, material: { ...material, fmPsi: 1000 }, grout: "solid", bar: 5, spacingIn: 24, heightFt: 16, axialPlf: 0, wallPsf: 0, transversePsf: 0, ends: "pinned", ...words }).success).toBe(false);
  });
});
