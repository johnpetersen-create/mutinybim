// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Two studs back to back as a column, against built_up_pairs.py: CUTWP, a mesh
 * of the steel, finite strips, and S100's E2, E3.1 and F2.1 written apart.
 * The ledger's CFS-SEC-05. Loads and fasteners are synthetic.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CFS_SYSTEM_CALCS, cfsBuiltUpColumnSchema, cfsHeaderSchema, cfsSectionProperties, cfsSectionSchema, checkBuiltUpColumn, checkCfsHeader, parseCfsDesignation, type CfsCheck, type CfsSectionInput,
} from "@permitzip/bim-pack-structural";
import { backToBack } from "../src/cfs/cfs-built-up";

type Props = { readonly area: number; readonly ix: number; readonly iy: number; readonly j: number; readonly cw: number };
interface Pair {
  readonly dimensions: { readonly webIn: number; readonly flangeIn: number; readonly lipIn: number; readonly thicknessIn: number; readonly radiusIn: number };
  readonly shearCenterBehindWebIn: { readonly round: number };
  readonly cutwp: { readonly round: Props; readonly square: Props }; readonly solid: Props; readonly toeToToe: Pick<Props, "area" | "ix" | "iy">;
  readonly twist: readonly { readonly lengthIn: number; readonly stripsKsi: number; readonly minusHalfKsi: number; readonly plusHalfKsi: number }[];
  readonly columns: readonly { readonly fyKsi: number; readonly heightIn: number; readonly lyIn: number; readonly ltIn: number; readonly spacingIn: number; readonly nominalKip: number; readonly governs: string; readonly bendingKsi: number; readonly withTheOldArm: { readonly nominalKip: number; readonly bendingKsi: number } }[];
}
// Our own file, written by built_up_pairs.py.
const PAIRS = Object.entries((JSON.parse(readFileSync(join(__dirname, "../../../docs/review/cfs-verification/built-up-pairs.json"), "utf8")) as { pairs: Record<string, Pair> }).pairs);
const S = "Synthetic";
const shape = (d: string) => { const p = parseCfsDesignation(d); if (!p.ok) throw new Error(p.reason); return p.shape; };
const share = (a: number, b: number) => Math.abs(a / b - 1);
const column = (designation: string, more: object = {}) => {
  const r = checkBuiltUpColumn(cfsBuiltUpColumnSchema.parse({
    designation, fyKsi: 50, fuKsi: 65, materialSource: S, method: "ASD", combination: S, loadSource: S, heightFt: 12, lyIn: 48, ltIn: 48, bracingSource: S, axialLb: 1000, uniformPlf: 20,
    fasteners: { spacingIn: 12, availableLb: 5000, source: S }, ends: { kind: "seated", gapIn: 0, source: S }, ...more,
  }));
  if ("refused" in r) throw new Error(r.refused);
  return r;
};
const at = (r: { readonly checks: readonly CfsCheck[] }, key: string): CfsCheck => { const c = r.checks.find((x) => x.key === key); if (!c) throw new Error(`no ${key}`); return c; };
const said = (c: CfsCheck, what: string) => Number(new RegExp(`${what} ([\\d.]+) ksi`).exec(c.how)?.[1]);
const named = (kind: "back_to_back" | "toe_to_toe", d: Pair["dimensions"]): CfsSectionInput => ({ kind: "pair", arrangement: kind, of: { kind: "c", ...d, source: S } });
const work = (input: CfsSectionInput, corners?: "square") => { const r = cfsSectionProperties(cfsSectionSchema.parse(input), corners); if ("refused" in r) throw new Error(r.refused); return r.properties; };

describe.each(PAIRS)("%s, back to back", (name, x) => {
  it("has the warping constant two outside programs give it", () => {
    // Lines and steel, both with round bends.
    expect(share(x.cutwp.round.cw, x.solid.cw)).toBeLessThan(0.001);
    expect(share(work(named("back_to_back", x.dimensions)).cwIn6!, x.cutwp.round.cw)).toBeLessThan(0.001);
    // The column check takes square corners for its warping and round ones for Ix, so it stands under the all-square answer by the bends' share of Ix.
    const ours = backToBack(shape(name));
    expect(ours.cwIn6 / x.cutwp.square.cw).toBeLessThan(1);
    expect(ours.cwIn6 / x.cutwp.square.cw).toBeGreaterThan(0.95);
    // What square corners still add over the steel itself, CFS-SEC-02.
    expect(ours.cwIn6 / x.solid.cw - 1).toBeGreaterThan(0);
    expect(ours.cwIn6 / x.solid.cw - 1).toBeLessThan(0.095);
    for (const [mine, theirs, most] of [[ours.areaIn2, x.solid.area, 0.001], [ours.ixIn4, x.solid.ix, 0.002], [ours.iyIn4, x.solid.iy, 0.005]] as const) expect(share(mine, theirs)).toBeLessThan(most);
  });
  it("twists at the stress finite strips give, with half a thickness off the arm and not with it added", () => {
    for (const t of x.twist) {
      expect(t.minusHalfKsi / t.stripsKsi).toBeGreaterThan(0.998);
      expect(t.minusHalfKsi / t.stripsKsi).toBeLessThan(1.03);
      expect(t.plusHalfKsi / t.stripsKsi).toBeGreaterThan(1.04);
    }
  });
  it.each([["ASD", 1 / 1.8], ["LRFD", 0.85]] as const)("carries by %s what the standard gives when worked out apart, however it is braced", (method, factor) => {
    const governs = new Set<string>();
    for (const c of x.columns) {
      const r = column(name, { method, fyKsi: c.fyKsi, heightFt: c.heightIn / 12, lyIn: c.lyIn, ltIn: c.ltIn });
      const [push, bend] = [at(r, "compression"), at(r, "bending")];
      expect(r.acts).toBe("together");
      if (!/distortional/.test(push.how)) { governs.add(c.governs); expect(share(push.capacity! / 1000 / factor, c.nominalKip)).toBeLessThan(0.002); }
      expect(share(said(bend, "Fn"), c.bendingKsi)).toBeLessThan(0.002);
      // The old arm read higher wherever twist governs, and nowhere else.
      expect(c.withTheOldArm.nominalKip / c.nominalKip > 1 + 1e-6).toBe(c.governs === "twist");
    }
    expect(governs).toContain("twist");
  });
});

describe("what the pair's warping reaches", () => {
  const twistFar = { lyIn: 48, ltIn: 96 }, twistNear = { lyIn: 96, ltIn: 48 };
  it("compression only where twist is braced farther apart, and bending either way", () => {
    // 1200S162-97: the arm was 0.521 in and is 0.419 in.
    const [far, near] = [column("1200S162-97", twistFar), column("1200S162-97", twistNear)];
    expect(at(far, "compression").how).toMatch(/torsional buckling/);
    expect(at(near, "compression").how).toMatch(/weak-axis|distortional/);
    expect(at(far, "bending").how).toMatch(/lateral-torsional/);
    // The same nominal moment by both methods, F2.1's 1.67 and 0.90.
    expect(at(column("1200S162-97", { ...twistFar, method: "LRFD" }), "bending").capacity! / at(far, "bending").capacity!).toBeCloseTo(0.9 * 1.67, 9);
  });
  it.each(["ASD", "LRFD"] as const)("nothing by %s where the pair counts as two studs", (method) => {
    const loose = column("1200S162-97", { method, ...twistFar, ends: { kind: "none" } });
    expect(loose.acts).toBe("apart");
    expect(at(loose, "compression").clause).toMatch(/B1\.3\.2/);
  });
  it("no pair standing lips to lips: the column takes none, and its section and a header boxed that way don't read it", () => {
    expect(() => column("600S162-54", { arrangement: "toe_to_toe" })).toThrow(/arrangement/);
    for (const [, x] of PAIRS) {
      const p = work(named("toe_to_toe", x.dimensions));
      expect(p.cwIn6).toBeNull();
      for (const [mine, theirs] of [[p.areaIn2, x.toeToToe.area], [p.ixIn4, x.toeToToe.ix], [p.iyIn4, x.toeToToe.iy]] as const) expect(share(mine, theirs)).toBeLessThan(0.002);
      // Its studs stand farther out than back to back, so the centroid's half thickness has the other sign too.
      expect(p.iyIn4).toBeGreaterThan(work(named("back_to_back", x.dimensions)).iyIn4);
    }
    const header = (assembly: "box" | "back_to_back") => checkCfsHeader(cfsHeaderSchema.parse({ designation: "1000S162-54", fyKsi: 50, fuKsi: 65, materialSource: S, method: "ASD", combination: S, loadSource: S, assembly, detail: S, spanFt: 6, uniformPlf: 400, bearingIn: 3 }));
    const [box, back] = [header("box"), header("back_to_back")];
    if ("refused" in box || "refused" in back) throw new Error("refused");
    expect(at(box, "bending").capacity).toBe(at(back, "bending").capacity);
  });
  it("has a new version, so a run saved before the correction can't pass for one after it", () => {
    expect(CFS_SYSTEM_CALCS.find((c) => c.info.id === "struct.cfs_built_up_column")?.info.version).toBe("1.2.0");
  });
});
