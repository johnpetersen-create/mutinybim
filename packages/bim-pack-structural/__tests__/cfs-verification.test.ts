/**
 * @jest-environment node
 *
 * The steel engine against work done apart from it: AISI's own printed
 * examples, and docs/review/cfs-verification/independent.py, a finite strip
 * analysis that shares no code or closed form with it. What each comparison
 * shows, and what it doesn't, is in that folder's README.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cfsGross, cfsMemberSchema, cfsShearWallSchema, checkCfsMember, checkCfsShearWall, parseCfsDesignation, type CfsShape } from "@permitzip/bim-pack-structural";
import { axialCompression, distortionalStress, effectiveArea, effectiveBending, globalColumnStress, strongAxisBending, webShear } from "../src/cfs/cfs-strength";

interface Buckling { minima: { halfWaveIn: number; ksi: number }[]; at: Record<string, number>; global_: Record<string, number> }
interface Section {
  dimensions: { webIn: number; flangeIn: number; lipIn: number; thicknessIn: number; radiusIn: number }; fyKsi: number;
  gross: Record<"area" | "ix" | "iy" | "centroid" | "xo" | "j" | "cw", number>; squareCorners: Record<"xoFromWeb" | "cw", number>; compression: Buckling; bending: Buckling;
}
const REF = JSON.parse(readFileSync(join(__dirname, "../../../docs/review/cfs-verification/results.json"), "utf8")) as { sections: Record<string, Section>; drift: { published: { printed: number; worked: number }[]; case: number } };
const NAMES = Object.keys(REF.sections);
const shape = (d: string, dimensions = {}): CfsShape => { const p = parseCfsDesignation(d, dimensions); if (!p.ok) throw new Error(p.reason); return p.shape; };
const of = (name: string) => { const r = REF.sections[name]!; const s = shape("600S250-54", r.dimensions); return { r, s, g: cfsGross(s) }; };
/** Not over the independent value by more than `over`, nor under it by more than `under`. */
const near = (got: number, want: number, over: number, under: number) => { expect(got / want).toBeLessThan(1 + over); expect(got / want).toBeGreaterThan(1 - under); };

describe("AISI's printed example, 9CS2.5x059", () => {
  const { s, g } = of("9CS2.5x059");
  const steel = { fyKsi: 55, fuKsi: 70 };
  it("has its section properties (Table I-1)", () => {
    for (const [got, printed, digits] of [[g.areaIn2, 0.881, 3], [g.ixIn4, 10.3, 1], [g.iyIn4, 0.698, 3], [g.mIn, 1.048, 3], [g.xoIn, -1.66, 2], [g.cwIn6, 11.9, 1], [g.jIn4, 0.00102, 5]] as const) expect(got).toBeCloseTo(printed, digits);
  });
  it("has its effective section and strengths (Examples I-8 and III-1)", () => {
    expect(effectiveBending(s, 55).sCompressionIn3).toBeCloseTo(1.89, 2);
    expect(effectiveArea(s, 37.25)).toBeCloseTo(0.515, 3);
    const column = axialCompression(s, steel, { lxIn: 240, lyIn: 1, ltIn: 1 });
    expect(column.ok && column.nominal).toBeCloseTo(19.2, 1);
    // 104 kip-in is local buckling alone: the 2002 example is older than the distortional check, which governs now.
    const held = strongAxisBending(s, steel, { lyIn: 1, ltIn: 1 }, { braced: true, kPhi: 1e6 });
    expect(held.ok && held.nominal).toBeCloseTo(103.9, 1);
  });
  it("adds compression and bending as Example III-1 does, under the 2016 rule for growth", () => {
    const r = checkCfsMember(cfsMemberSchema.parse({
      designation: "600S250-54", dimensions: { ...REF.sections["9CS2.5x059"]!.dimensions, source: "AISI 2002 Manual" }, ...steel, materialSource: "AISI 2002 Manual", method: "ASD", lengthFt: 20, lyIn: 1, ltIn: 1, bracingSource: "fully braced",
      axialLb: 2500, uniformPlf: 0, momentLbFt: 3000, kPhi: { value: 1e6, source: "taken out: the example has no distortional check" }, combination: "D + L", loadSource: "Example III-1",
    }));
    if ("refused" in r) throw new Error(r.refused);
    const sum = r.checks.find((c) => c.key === "axial_bending")!.ratio!;
    // Printed: 0.234 + 1.67 x 36 / (104 x 0.914) = 0.867, where 0.914 = 1 - 1.80 x 2.5 / 52.1 (2001). S100-16 C1.2.1.1 grows by 1.6 instead of 1.80.
    const [axial, bending] = [(1.8 * 2.5) / 19.2, (1.67 * 36) / 104];
    expect(axial + bending / (1 - (1.8 * 2.5) / 52.1)).toBeCloseTo(0.867, 2);
    expect(sum).toBeCloseTo(axial + bending / (1 - (1.6 * 2.5) / 52.1), 2);
  });
});

it("punched sections match AISI's printed examples (II-6 and the 550S162-33 stud)", () => {
  const hole = { depthIn: 1.5, lengthIn: 4.5, spacingIn: 24, endClearIn: 10 };
  const joist = shape("400S162-68");
  const G50 = { fyKsi: 50, fuKsi: 65 };
  const e = effectiveBending(joist, 50, hole);
  expect([e.neutralIn, e.ixIn4, e.sCompressionIn3].map((x) => +x.toFixed(2))).toEqual([2.03, 1.32, 0.65]);
  const [solid, beside] = [webShear(joist, G50), webShear(joist, G50, hole)];
  expect(solid.ok && solid.nominal).toBeCloseTo(7.79, 2);
  expect(beside.ok && beside.nominal).toBeCloseTo(2.17, 2);
  expect(effectiveArea(shape("550S162-33"), 21.91, hole)).toBeCloseTo(0.194, 3);
});

describe("the finite strip analysis", () => {
  it("is itself right: it gives AISI's published curve for 9CS2.5x059", () => {
    const { compression: c, bending: b } = REF.sections["9CS2.5x059"]!;
    // DSM Design Guide (2006), Figure 5: local 0.12 and distortional 0.27 of yield in compression, 0.67 and 0.85 in bending.
    expect(c.minima[0]!.ksi / 55).toBeCloseTo(0.12, 2);
    near(c.at["26"]! / 55, 0.27, 0.03, 0.03);
    expect(b.minima.map((m) => +(m.ksi / 55).toFixed(2))).toEqual([0.67, expect.closeTo(0.85, 1)]);
  });

  it.each(NAMES)("%s: section properties agree", (name) => {
    const { r, g } = of(name);
    for (const [got, want] of [[g.areaIn2, r.gross.area], [g.ixIn4, r.gross.ix], [g.iyIn4, r.gross.iy], [g.centroidIn, r.gross.centroid], [g.jIn4, r.gross.j], [g.mIn, -r.squareCorners.xoFromWeb], [g.cwIn6, r.squareCorners.cw]] as const) near(got, want, 1e-5, 1e-5);
    // Square corners, as the published tables take them, against the true rounded ones.
    near(g.xoIn, r.gross.xo, 0.013, 0);
    near(g.cwIn6, r.gross.cw, 0.085, 0);
  });

  it.each(NAMES)("%s: buckling of the whole member agrees at 10 ft and over", (name) => {
    const { r, g } = of(name);
    for (const L of [120, 144, 192]) {
      const c = globalColumnStress(g, { lxIn: L, lyIn: L, ltIn: L });
      near(c.fcreKsi, r.compression.global_[L]!, 0.07, 0.01);
      near((g.roIn * g.areaIn2 * Math.sqrt(c.eyKsi * c.twistKsi)) / g.sxIn3, r.bending.global_[L]!, 0.045, 0.01);
    }
  });

  it.each(NAMES)("%s: distortional buckling in bending is on the safe side of it", (name) => {
    const { r, s } = of(name);
    const d = distortionalStress(s, "bending");
    const own = r.bending.minima.at(-1)!;
    near(d.fcrdKsi, own.ksi, 0.01, 0.15);
    near(d.halfWaveIn, own.halfWaveIn, 0.12, 0.05);
  });

  it.each(NAMES)("%s: distortional buckling in compression, and what the difference is worth", (name) => {
    const { r, s, g } = of(name);
    const d = distortionalStress(s, "compression");
    const strip = Object.entries(r.compression.at).reduce((a, b) => (Math.abs(+b[0] - d.halfWaveIn) < Math.abs(+a[0] - d.halfWaveIn) ? b : a))[1];
    // Where the strip curve has its own dip the two agree. Where the web's local waves run into it, the closed form is up to 19% over.
    const distinct = r.compression.minima.length > 1;
    near(d.fcrdKsi, strip, distinct ? 0.05 : 0.2, 0.01);
    const py = g.areaIn2 * r.fyKsi;
    const curve = (f: number) => { const x = Math.sqrt(r.fyKsi / f); return x <= 0.561 ? py : (py * (1 - 0.25 / x ** 1.2)) / x ** 1.2; };
    const local = effectiveArea(s, r.fyKsi) * r.fyKsi;
    // A column held against all other buckling, the worst case for it.
    near(Math.min(local, curve(d.fcrdKsi)), Math.min(local, curve(strip)), 0.1, 0.01);
  });
});

it("a sheathed wall moves as the CFS-NEES building's published calculations say", () => {
  for (const w of REF.drift.published) expect(w.worked).toBeCloseTo(w.printed, 2);
  const S = "Synthetic";
  const r = checkCfsShearWall(cfsShearWallSchema.parse({
    basis: "other", method: "ASD", heightFt: 9, lengthFt: 8, shearLb: 3200, combination: S, loadSource: S,
    sheathing: { material: "wood", nominalPlf: 1200, table: { document: S, table: S, row: S, maxAspect: 2, minMils: 54 }, blocked: true, edgeScrewIn: 4, stiffness: { thicknessIn: 0.4375, panel: "osb", gKsi: 200, source: S }, detail: S },
    framing: { stud: "600S162-54", track: "600T125-54", fyKsi: 50, spacingIn: 24 },
    chord: { designation: "600S162-54", count: 2, fyKsi: 50, fuKsi: 65, materialSource: S, gravityLb: 500, leastGravityLb: 0, lyIn: 48, ltIn: 48, bracingSource: S, end: { kind: "connector", source: S } },
    holdDown: { availableLb: 9000, stretchIn: 0.1, source: S }, shearAnchorage: { availableLb: 9000, source: S }, drift: { amplify: 1, limitIn: 1, source: S },
  }));
  if ("refused" in r) throw new Error(r.refused);
  expect(r.deflectionIn).toBeCloseTo(REF.drift.case, 4);
});
