/**
 * @jest-environment node
 *
 * The steel engine against other people's programs: sectionproperties and
 * Pynite (MIT, Python) and AISIS100.cs (MIT, C#). Their answers are saved in
 * docs/review/cfs-verification/outside-programs.json, so this test needs none
 * of them. That folder's README says what was left out, and why.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cfsGross, parseCfsDesignation, type CfsShape } from "@permitzip/bim-pack-structural";
import { axialCompression, globalColumnStress, screwShear, webCrippling, type CfsStrength } from "../src/cfs/cfs-strength";
import { solveBeam, solveFrame } from "../src/cfs/plane-frame";

type Factored = { asd: number; lrfd: number } | { refused: string };
interface Beam { breaks: number[]; supports: number[]; w: number[]; points: [number, number][]; reactions: number[]; supportMoments: number[]; sagAt: Record<string, number> }
interface Outside {
  sectionproperties: { sections: Record<string, Record<"area" | "ix" | "iy" | "j" | "cw" | "centroid" | "xo", number>> };
  pynite: { beams: Beam[]; frame: { nodes: [number, number][]; ea: number[]; ei: number[]; push: number; along: number; reactions: [number, number][]; moves: [number, number][] } };
  aisis100: { steel: Record<string, { global: Record<string, Record<"columnFcre" | "columnFn" | "beamFcre" | "beamFn", number>>; crippling: Record<string, Factored> }>; screws: { t1: number; f1: number; t2: number; f2: number; dia: number; shear: number }[] };
}
const read = (file: string): unknown => JSON.parse(readFileSync(join(__dirname, "../../../docs/review/cfs-verification", file), "utf8"));
const OUT = read("outside-programs.json") as Outside;
const REF = read("results.json") as { sections: Record<string, { dimensions: Record<string, number>; fyKsi: number }> };
const NAMES = Object.keys(REF.sections);
const of = (name: string): { s: CfsShape; fy: number } => { const r = REF.sections[name]!; const p = parseCfsDesignation("600S250-54", r.dimensions); if (!p.ok) throw new Error(p.reason); return { s: p.shape, fy: r.fyKsi }; };
/** The same within `off`, a part of the outside value. */
const same = (got: number, want: number, off: number) => expect(Math.abs(got - want)).toBeLessThanOrEqual(off * Math.abs(want) + 1e-9);
const asd = (x: CfsStrength) => (x.ok ? x.nominal / x.safety : NaN);

describe("sectionproperties, a finite element analysis of the solid section with rounded corners", () => {
  it.each(NAMES)("%s", (name) => {
    const { s } = of(name);
    const [g, o] = [cfsGross(s), OUT.sectionproperties.sections[name]!];
    // The program puts the steel on its middle line: a thin wall's difference, not an error.
    for (const [got, want] of [[g.areaIn2, o.area], [g.ixIn4, o.ix], [g.iyIn4, o.iy], [g.centroidIn, o.centroid - s.thicknessIn / 2]] as const) same(got, want, 0.004);
    same(g.jIn4, o.j, 0.02);
    // Square corners, as the published tables take them, are over the true shape. Never under it.
    expect(g.cwIn6 / o.cw).toBeGreaterThan(1);
    expect(g.cwIn6 / o.cw).toBeLessThan(1.09);
    same(g.xoIn, o.xo, 0.015);
  });
});

describe("AISIS100.cs, S100's equations written by someone else", () => {
  it.each(NAMES)("%s: whole-member buckling and what it leaves of yield (E2, F2, Appendix 2)", (name) => {
    const { s, fy } = of(name);
    const g = cfsGross(s);
    for (const [length, want] of Object.entries(OUT.aisis100.steel[name]!.global)) {
      const L = { lxIn: +length, lyIn: +length, ltIn: +length };
      const c = globalColumnStress(g, L);
      same(c.fcreKsi, want.columnFcre, 1e-5);
      same((g.roIn * g.areaIn2 * Math.sqrt(c.eyKsi * c.twistKsi)) / g.sxIn3, want.beamFcre, 1e-5);
      // The strength at that stress can't be over the whole section at it.
      const p = axialCompression(s, { fyKsi: fy, fuKsi: 70 }, L);
      expect(p.ok && p.nominal).toBeLessThanOrEqual(want.columnFn * g.areaIn2 * (1 + 1e-6));
    }
  });

  it.each(NAMES)("%s: web crippling at every bearing the program covers (G5)", (name) => {
    const { s, fy } = of(name);
    for (const [key, want] of Object.entries(OUT.aisis100.steel[name]!.crippling)) {
      const [kind, bearing] = key.split("@") as [string, string];
      const at = kind.replace(/^(built-up|loose) /, "") as Parameters<typeof webCrippling>[3];
      const got = webCrippling(s, { fyKsi: fy, fuKsi: 70 }, +bearing, at, { builtUp: kind.startsWith("built-up"), loose: kind.startsWith("loose") });
      if ("refused" in want) { expect(got.ok).toBe(false); continue; }
      // The table's row was tested on webs 4-1/2 in deep and more, which the program does not look at.
      if (at === "interior-two-flange" && !kind.startsWith("built-up") && s.depthIn < 4.5) { expect(got).toMatchObject({ ok: false, clause: "G5" }); continue; }
      same(asd(got), want.asd, 1e-9);
      same(got.ok ? got.nominal * got.phi : NaN, want.lrfd, 1e-9);
    }
  });

  it("a screw in shear, sheets tilting and bearing (J4.3.1)", () => {
    for (const c of OUT.aisis100.screws) {
      const got = screwShear({ thicknessIn: c.t1, fuKsi: c.f1 }, { thicknessIn: c.t2, fuKsi: c.f2 }, { diameterIn: c.dia, nominalShearKip: 100 });
      same(got.ok ? got.nominal : NaN, c.shear, 1e-9);
    }
  });
});

describe("Pynite, a frame program", () => {
  it("beams over several supports", () => {
    for (const b of OUT.pynite.beams) {
      const got = solveBeam(b.breaks, b.supports, b.w, b.points.map(([at, load]) => ({ at, load })), 1)!;
      b.reactions.forEach((want, i) => same(got.reactions[i]!, want, 1e-6));
      b.supportMoments.forEach((want, i) => same(Math.abs(got.atSupports[i]!.moment), want, 1e-6));
      for (const [x, want] of Object.entries(b.sagAt)) same(got.stations.find((p) => Math.abs(p.x - +x) < 1e-6)!.sag, want, 1e-6);
    }
  });
  it("a frame on pins with rigid corners", () => {
    const f = OUT.pynite.frame;
    const got = solveFrame(
      f.nodes.map(([x, y]) => (y === 0 ? { x, y, fixed: [true, true, false] as const } : { x, y })),
      f.ea.map((ea, i) => ({ from: i, to: i + 1, ea, ei: f.ei[i]!, ...(i === 1 ? { w: -f.along } : {}) })),
      [{ node: 1, fx: f.push }],
    )!;
    [0, 3].forEach((n, i) => { for (const k of [0, 1] as const) same(got.reactions[n]![k], f.reactions[i]![k], 1e-6); });
    [1, 2].forEach((n, i) => { for (const k of [0, 1] as const) same(got.moves[n]![k], f.moves[i]![k], 1e-6); });
  });
});
