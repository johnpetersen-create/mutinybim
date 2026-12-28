/**
 * @jest-environment node
 *
 * The gravity path's continuous members, stud packs and lifting wind, and a truss's stated reactions: small cases
 * worked by hand, apart from the engine.
 */
import { loadCombinations, NO_FORCE, solveTransfer, type BelowResolver, type CaseForces, type RoofTrussFit, type SpanNode, type Target, type TransferNode, type WallNode, type WallPack } from "../src";
import { trussNodeOf } from "../src/gravity-transfer/truss-reactions";
import type { WoodTrussData } from "../src/wood-truss";

const LB = 4.4482216152605;
const FT = 304.8;
const IN = 25.4;
const lb = (n: number) => n / LB;
const fmt = { force: (n: number) => `${Math.round(lb(n))} lb`, length: (mm: number) => `${Math.round(mm / IN)} in.` };
const node = (id: string): Target => ({ kind: "node", id });
const foundation = (id: string): Target => ({ kind: "foundation", id });
const pt = (x: number, y: number) => ({ x: x * FT, y: y * FT });
const dead = (n: number): CaseForces => ({ ...NO_FORCE, dead: n * LB });
const solve = (nodes: TransferNode[], below: BelowResolver = (n) => [{ target: foundation(n.id), share: 1, via: "bearing" }]) =>
  solveTransfer({ nodes, below, foundations: new Map(["F1", "F2", "F3", "W"].map((f) => [f, f])), handoffs: new Map() }, fmt);
/** A member along x over F1, F2 at `mid` and F3 at the end, feet, with uniform stretches of dead load in pounds. */
function continuous(length: number, mid: number, pieces: { from: number; to: number; lbs: number }[]): SpanNode {
  const total = pieces.reduce((s, p) => s + p.lbs, 0);
  const own = pieces.map((p) => ({ from: p.from * FT, to: p.to * FT, load: dead(p.lbs) }));
  return {
    kind: "span", id: "J", label: "J", setId: "s", role: "rafter", a: pt(0, 0), b: pt(length, 0), baseZ: 3000, topZ: 3200, supports: [foundation("F1"), foundation("F3")], vias: ["bearing", "bearing"],
    ownLoad: dead(total), ownAt: (pieces.reduce((s, p) => s + (p.lbs * (p.from + p.to)) / 2, 0) / total) * FT, ownPieces: own, loadIds: [],
    continuous: { between: [{ station: mid * FT, target: foundation("F2"), via: "bearing" }], pieces: own },
  };
}
const at = (r: ReturnType<typeof solve>, id: string) => lb(r.foundations.find((f) => f.id === id)?.load.dead ?? 0);

describe("a member over three supports", () => {
  it("two equal spans under uniform load: 3/8, 10/8 and 3/8 of wL", () => {
    // w = 100 plf, L = 10 ft: 375, 1250, 375 lb. As two simple spans it would be 500, 1000, 500.
    const r = solve([continuous(20, 10, [{ from: 0, to: 20, lbs: 2000 }])]);
    expect([at(r, "F1"), at(r, "F2"), at(r, "F3")].map((x) => Math.round(x * 10) / 10)).toEqual([375, 1250, 375]);
    expect(Math.abs(lb(r.equilibrium.residual.dead))).toBeLessThan(1e-6);
  });

  it("unequal spans: the middle moment by the three-moment equation", () => {
    // L1 = 8, L2 = 12, w = 100: 2 M (L1 + L2) = -w (L1³ + L2³) / 4, so M = -100 x 2240 / 160 = -1400 lb·ft.
    // R1 = 400 - 1400/8 = 225; R3 = 600 - 1400/12 = 483.33; R2 = 2000 - R1 - R3 = 1291.67.
    const r = solve([continuous(20, 8, [{ from: 0, to: 20, lbs: 2000 }])]);
    expect(at(r, "F1")).toBeCloseTo(225, 2);
    expect(at(r, "F2")).toBeCloseTo(1291.667, 2);
    expect(at(r, "F3")).toBeCloseTo(483.333, 2);
  });

  it("one span loaded lifts the far end: the reaction is negative and reported", () => {
    // w = 100 on the first of two 10 ft spans: M = -wL²/16 = -625; R3 = -62.5 lb.
    const r = solve([continuous(20, 10, [{ from: 0, to: 10, lbs: 1000 }])]);
    expect(at(r, "F3")).toBeCloseTo(-62.5, 3);
    expect(at(r, "F1")).toBeCloseTo(437.5, 3);
    expect(r.findings.map((f) => f.code)).toContain("end-lifts");
  });
});

describe("a stud pack under a concentrated load", () => {
  const PACK: WallPack = { id: "P1", label: "P1 (3-2x6)", u0: 5 * FT - 2.25 * IN, u1: 5 * FT + 2.25 * IN };
  const wall = (packs: readonly WallPack[]): WallNode => ({ kind: "wall", id: "W", label: "W", levelId: "L1", a: pt(0, 0), b: pt(10, 0), baseZ: 0, topZ: 2700, thicknessMm: 140, openings: [], packs });
  const girder = (offIn: number): SpanNode => ({ kind: "span", id: "G", label: "G", setId: "s", role: "girder", a: pt(5 + offIn / 12, 0), b: pt(5 + offIn / 12, 10), baseZ: 2700, topZ: 2950, supports: [node("W"), foundation("F2")], vias: ["bearing", "bearing"], ownLoad: dead(4000), ownAt: 5 * FT, loadIds: [], concentrated: true });

  it("takes the girder's reaction and settles the finding", () => {
    const r = solve([girder(0), wall([PACK])]);
    expect(r.walls[0]?.packs.map((p) => [p.packId, Math.round(lb(p.load.dead)), Math.round(p.offsetMm)])).toEqual([["P1", 2000, 0]]);
    expect(r.findings).toEqual([]);
    expect(r.proposals).toEqual([]);
    expect(solve([girder(0), wall([])]).findings.map((f) => f.code)).toEqual(["concentrated-on-wall"]);
  });

  it("reports a load off its middle third, and one past its edge", () => {
    // Half of a 4-1/2 in. pack is 2-1/4 in.; its middle third reaches 3/4 in. from the centre.
    const codes = (off: number) => solve([girder(off), wall([PACK])]).findings.map((f) => `${f.severity} ${f.code}`);
    expect(codes(0.7)).toEqual([]);
    expect(codes(1)).toEqual(["warning off-pack"]);
    expect(codes(3)).toEqual(["error off-pack"]);
    // Farther than any pack reaches: it isn't this pack's load.
    expect(codes(12)).toEqual(["warning concentrated-on-wall"]);
  });
});

describe("a supplier's truss reactions", () => {
  type Case = NonNullable<WoodTrussData["bearings"][number]["cases"]>[number];
  const c = (kind: Case["case"], lbs: number, horizontal?: number): Case => ({ case: kind, verticalN: lbs * LB, ...(horizontal === undefined ? {} : { horizontalN: horizontal * LB }) });
  const fit = (cases: Case[][], more: Partial<WoodTrussData> = {}, bearing: object = {}): RoofTrussFit => {
    const data = {
      schema: 1, mark: "T1", configuration: "fink", plies: 1, plyThicknessMm: 38.1, spanMm: 24 * FT, points: { A: [0, 0], B: [24 * FT, 0] }, chords: [], webs: [], plates: [], source: "drawing T1", supplier: { name: "S", revision: "A" },
      bearings: cases.map((x, i) => ({ id: `B${i + 1}`, fromMm: 0, widthMm: 140, elevationMm: 0, cases: x, ...bearing })), ...more,
    } as unknown as WoodTrussData;
    return { partId: "p1", mark: "T1", supplier: "S", spanMm: data.spanMm, plies: data.plies, widthMm: data.plies * data.plyThicknessMm, dir: { x: 0, y: 1 }, bearings: data.bearings.map((b, i) => ({ id: b.id, on: `w${i}`, at: pt(0, i * 24), zMm: 2700, upliftN: b.upliftN ?? null })), data };
  };
  const read = (f: RoofTrussFit) => trussNodeOf(f, "set", (w) => (w ? node(w) : { kind: "missing", why: "none" }), "imperial");
  const codes = (f: RoofTrussFit) => read(f).findings.map((x) => `${x.severity} ${x.code}`);
  const good = [c("dead", 400), c("snow", 600), c("wind_up", -500)];

  it("carries what the drawing states, sign and all", () => {
    const r = read(fit([good, good]));
    expect(r.findings).toEqual([]);
    expect(r.node?.bearings.map((b) => [Math.round(lb(b.load.dead)), Math.round(lb(b.load.snow)), Math.round(lb(b.load.wind_up)), b.load.wind_down])).toEqual([[400, 600, -500, 0], [400, 600, -500, 0]]);
  });

  it("carries nothing from reactions it can't use, and says why", () => {
    expect(codes(fit([[], []]))).toEqual(["error truss-reactions-missing"]);
    expect(read(fit([[], []], {}, { downN: 1500 * LB })).findings[0]?.message).toMatch(/only the largest of its combinations/);
    expect(codes(fit([good, [c("dead", 400), c("snow", 600)]]))).toEqual(["error truss-case-missing"]);
    expect(codes(fit([[...good, c("snow", 600)], good]))).toEqual(["error truss-case-twice"]);
    expect(codes(fit([[c("dead", 400), c("wind_up", 500)], [c("dead", 400), c("wind_up", -500)]]))).toEqual(["error truss-case-sign"]);
    expect(codes(fit([good, good], { source: undefined }))).toEqual(["error truss-source"]);
    for (const f of [fit([[], []]), fit([[...good, c("snow", 600)], good])]) expect(read(f).node).toBeNull();
  });

  it("holds the reactions against the drawing's own loads", () => {
    // 10 + 10 psf dead over 24 ft at 24 in.: 960 lb. Two reactions of 400 are 17 percent short.
    const psf = 47.88026;
    const own = { spacingMm: 24 * IN, designLoads: { topDeadPa: 10 * psf, bottomDeadPa: 10 * psf } };
    expect(codes(fit([good, good], own))).toEqual(["warning truss-not-in-equilibrium"]);
    expect(codes(fit([[c("dead", 480), c("snow", 600)], [c("dead", 480), c("snow", 600)]], own))).toEqual([]);
    // Gravity reactions that push the same way sideways don't balance; equal and opposite ones do, and are passed on in words.
    expect(codes(fit([[c("dead", 400, 100)], [c("dead", 400, 100)]]))).toContain("error truss-not-in-equilibrium");
    expect(codes(fit([[c("dead", 400, 100)], [c("dead", 400, -100)]]))).toEqual(["warning truss-horizontal"]);
    // The largest reaction also stated, less than dead plus snow: two revisions mixed.
    expect(codes(fit([good, good], {}, { downN: 900 * LB }))).toEqual(["warning truss-reactions-disagree", "warning truss-reactions-disagree"]);
    expect(codes(fit([good, good], { supplier: { name: "S" } }))).toEqual(["warning truss-revision"]);
  });
});

describe("the lifting wind", () => {
  const names = (present: Parameters<typeof loadCombinations>[0]["present"], method: "ASD" | "LRFD" = "ASD") => loadCombinations({ method, edition: "2022", present }).map((x) => x.name);
  it("takes the wind's place in every wind combination, and never stands beside it", () => {
    const both = loadCombinations({ method: "ASD", edition: "2022", present: ["D", "Lr", "W", "Wu"] });
    expect(both.some((x) => x.factors.W !== undefined && x.factors.Wu !== undefined)).toBe(false);
    expect(names(["D", "Wu"])).toContain("0.6D + 0.6Wu");
    expect(names(["D", "Wu"], "LRFD")).toContain("0.9D + Wu");
    expect(both.filter((x) => x.factors.Wu !== undefined)).toHaveLength(both.filter((x) => x.factors.W !== undefined).length);
    expect(both.filter((x) => x.factors.Wu !== undefined).every((x) => x.cd === 1.6)).toBe(true);
  });
});
