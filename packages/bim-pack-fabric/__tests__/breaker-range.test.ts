/** @jest-environment node */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { PackSet, installedFirstPartyPacks, runPackCalc } from "@permitzip/bim-pack";
import { FABRIC_CALC, FABRIC_FORCE_DENSITY_CALC, FABRIC_PACK, checkEquilibrium, checkPlanarity, solveCableNet, type CableNetInput, type CableNetResult, type Vec3 } from "../src";

/** Hard cases for the solver, run on both copies of it: the add-on's and the toy's. */
interface Sail {
  readonly solveCableNet: typeof solveCableNet;
  readonly checkEquilibrium: typeof checkEquilibrium;
  readonly checkPlanarity: typeof checkPlanarity;
  solveFourCornerSail(spec: object): { readonly ok: boolean; readonly code?: string; readonly net: { readonly loads_kN: Record<string, Vec3>; readonly centerNodeId: string } | null };
  buildFourCornerSailNet(spec: object): unknown;
  planeZForFourthCorner(anchors: Record<string, Vec3>, id: string): number | null;
}
function loadSail(): Sail {
  const box = { module: { exports: {} as unknown }, globalThis: {}, RangeError };
  vm.runInNewContext(readFileSync(join(__dirname, "../examples/sail-math.js"), "utf8"), box);
  return box.module.exports as Sail;
}
const sail = loadSail();
const copies = [["src/solver.ts", { solveCableNet, checkEquilibrium, checkPlanarity }], ["sail-math.js", sail]] as const;

const cable = (from: string, to: string, q = 1) => ({ from, to, q_kN_per_m: q });
const codeOf = (r: CableNetResult) => (r.ok ? "solved" : r.code);
const solved = (r: CableNetResult) => {
  if (!r.ok) throw new Error(r.reason);
  return r.solution;
};
const allNumbers = (v: unknown): number[] => (typeof v === "number" ? [v] : v !== null && typeof v === "object" ? Object.values(v).flatMap(allNumbers) : []);
const twoAnchors: Record<string, Vec3> = { A: [0, 0, 0], B: [2, 0, 0] };
/** An entry as JSON makes it: a plain key, even when it is `__proto__`. */
const keyed = <T>(id: string, value: T): Record<string, T> => Object.fromEntries([[id, value]]);

describe.each(copies)("the range of numbers and names, in %s", (_name, api) => {
  it.each<[string, CableNetInput]>([
    ["a tension that overflows", { anchors_m: twoAnchors, branches: [cable("A", "B", 1e308)] }],
    ["pulls that are finite apart and infinite together", { anchors_m: { A: [0, 0, 0], B: [1, 0, 0] }, branches: [cable("A", "B", 1e308), cable("A", "B", 1e308)] }],
    ["force densities that overflow when added", { anchors_m: twoAnchors, branches: [cable("A", "C", 1e308), cable("B", "C", 1e308)] }],
    ["anchors whose middle overflows", { anchors_m: { A: [1.7e308, 0, 0], B: [1.6e308, 0, 0] }, branches: [cable("A", "B")] }],
    ["a length that overflows", { anchors_m: { A: [1.7e308, 0, 0], B: [-1.7e308, 0, 0] }, branches: [cable("A", "B")] }],
    ["a tension lost to zero", { anchors_m: { A: [0, 0, 0], B: [1e-3, 0, 0] }, branches: [cable("A", "B", 5e-324)] }],
  ])("refuses %s", (_what, input) => {
    expect(codeOf(api.solveCableNet(input))).toBe("out_of_range");
  });

  it("never returns a number that isn't finite, over force densities and sizes of any magnitude", () => {
    for (let p = -320; p <= 308; p += 11) for (let l = -8; l <= 308; l += 13) {
      const at = 10 ** l;
      const r = api.solveCableNet({ anchors_m: { A: [at, at, at], B: [-at, at, -at], D: [-at, -at, at], E: [at, -at, -at] }, branches: ["A", "B", "D", "E"].map((id) => cable(id, "C", 10 ** p)) });
      if (r.ok) expect(allNumbers(r.solution).every(Number.isFinite)).toBe(true);
    }
  });

  it.each([1e-9, 1e-6, 1, 1e6, 1e155, 1e300])("sees that four points %p m apart aren't in one plane, and that three of them and their middle are", (at) => {
    const corners: Vec3[] = [[0, 0, 0], [at, 0, 0], [0, at, 0]];
    const bent = api.checkPlanarity([...corners, [0, 0, at]], 0.01 * at);
    expect(bent.planar).toBe(false);
    expect(bent.outOfPlaneMax_m / at).toBeCloseTo(Math.sqrt(3) / 4, 9);
    expect(api.checkPlanarity([...corners, [at / 3, at / 3, 0]], 1e-12 * at).planar).toBe(true);
  });
  it("sees the tall tetrahedron with small force densities as bent", () => {
    const s = solved(api.solveCableNet({ anchors_m: { A: [0, 0, 0], B: [1e155, 0, 0], C: [0, 1e155, 0], D: [0, 0, 1e155] }, branches: ["B", "C", "D"].map((id) => cable("A", id, 1e-150)) }));
    expect(s.planar).toBe(false);
  });
  it("won't judge points or a tolerance that aren't numbers", () => {
    expect(() => api.checkPlanarity([[0, 0, 0], [1, 0, 0], [0, 1, 0], [NaN, 0, 0]])).toThrow(/finite/);
    const net = { anchors_m: twoAnchors, branches: [cable("A", "C"), cable("B", "C")] };
    expect(() => api.checkEquilibrium(net, { C: [5, 0, 0] }, NaN)).toThrow(/tolerance/);
    expect(api.checkEquilibrium(net, { C: [NaN, 0, 0] })).toMatchObject({ balanced: false, unbalancedNodes: ["C"], maxResidual_kN: Infinity });
    expect(api.checkEquilibrium({ anchors_m: twoAnchors, branches: [cable("A", "B", 1e308)] }, {}).balanced).toBe(false);
  });

  it.each(["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"])("takes %p as a name like any other, for a free node and for an anchor", (id) => {
    const free = solved(api.solveCableNet({ anchors_m: twoAnchors, branches: [cable("A", id), cable("B", id)], loads_kN: keyed<Vec3>(id, [0, 0, -2]) }));
    expect(Object.entries(free.free_m)).toEqual([[id, [1, 0, expect.closeTo(-1, 12)]]]);
    expect(Object.keys(free.nodes_m)).toEqual(["A", "B", id]);
    const anchor = solved(api.solveCableNet({ anchors_m: { ...keyed<Vec3>(id, [2, 0, 0]), A: [0, 0, 0] }, branches: [cable("A", "C"), cable(id, "C")] }));
    expect(anchor.free_m["C"]).toEqual([1, 0, 0]);
    expect(Object.entries(anchor.pull_on_anchor_kN).find(([k]) => k === id)?.[1]).toEqual([-1, 0, 0]);
    const unloaded = solved(api.solveCableNet({ anchors_m: twoAnchors, branches: [cable("A", id), cable("B", id)] }));
    expect(Object.entries(unloaded.free_m)).toEqual([[id, [1, 0, 0]]]);
  });
  it("refuses an entry that was written as a prototype, which would vanish", () => {
    const lost = Object.setPrototypeOf({}, [0, 0, -2]) as Record<string, Vec3>;
    expect(codeOf(api.solveCableNet({ anchors_m: twoAnchors, branches: [cable("A", "C"), cable("B", "C")], loads_kN: lost }))).toBe("invalid_input");
    expect(codeOf(api.solveCableNet({ anchors_m: Object.setPrototypeOf({ ...twoAnchors }, [0, 0, 1]) as Record<string, Vec3>, branches: [cable("A", "B")] }))).toBe("invalid_input");
  });

  it("solves 300 random stars as worked out by hand, near zero and at survey coordinates, and each replays in its own frame", () => {
    let seed = 172642;
    const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32;
    const spread = (width: number) => (random() - 0.5) * width;
    for (let s = 0; s < 300; s++) {
      const load: Vec3 = [spread(3), spread(3), spread(3)];
      const corners = ["A", "B", "D", "E"].map((id) => ({ id, at: [spread(10), spread(10), spread(4)] as Vec3, q: 0.5 + 7 * random() }));
      const total = corners.reduce((sum, c) => sum + c.q, 0);
      const middle = [0, 1, 2].map((k) => (load[k]! + corners.reduce((sum, c) => sum + c.q * c.at[k]!, 0)) / total);
      for (const origin of [[0, 0, 0], [630000, 5526000, 100]]) {
        const input: CableNetInput = {
          anchors_m: Object.fromEntries(corners.map((c): [string, Vec3] => [c.id, [c.at[0] + origin[0]!, c.at[1] + origin[1]!, c.at[2] + origin[2]!]])),
          branches: corners.map((c) => cable(c.id, "C", c.q)),
          loads_kN: { C: load },
        };
        const sol = solved(api.solveCableNet(input));
        for (const k of [0, 1, 2]) expect(Math.abs(sol.free_m["C"]![k]! - origin[k]! - middle[k]!)).toBeLessThan(3e-9);
        const { anchors_m, free_m, origin_m } = sol.local;
        expect(api.checkEquilibrium({ ...input, anchors_m }, free_m).balanced).toBe(true);
        for (const k of [0, 1, 2]) expect(Math.abs(free_m["C"]![k]! + origin_m[k]! - sol.free_m["C"]![k]!)).toBeLessThan(2e-9);
        const nudged: Vec3 = [free_m["C"]![0] + 0.01, free_m["C"]![1], free_m["C"]![2]];
        expect(api.checkEquilibrium({ ...input, anchors_m }, { C: nudged }).unbalancedNodes).toEqual(["C"]);
      }
    }
  });
});

describe("the toy's four-corner helper", () => {
  const anchors_m: Record<string, Vec3> = { A1: [2, 2, 1], A2: [-2, 2, -1], A3: [-2, -2, 1], A4: [2, -2, -1] };
  it.each([0, 6])("keeps a small centre load and refuses one that isn't a number, with %p divisions", (divisions) => {
    for (const load of [1e-10, -1e-10, 3]) {
      const r = sail.solveFourCornerSail({ anchors_m, divisions, centerLoadZ_kN: load });
      expect(r.ok).toBe(true);
      expect(r.net?.loads_kN[r.net.centerNodeId]).toEqual([0, 0, load]);
    }
    expect(sail.solveFourCornerSail({ anchors_m, divisions, centerLoadZ_kN: 0 }).net?.loads_kN).toEqual({});
    for (const load of [NaN, Infinity, -Infinity, "3", null]) expect(sail.solveFourCornerSail({ anchors_m, divisions, centerLoadZ_kN: load })).toMatchObject({ ok: false, code: "invalid_input", net: null });
  });
  it("refuses a mesh it can't build before it starts on it", () => {
    for (const divisions of [NaN, Infinity, -1, 1, 2.5, 25, 1e9, "6"]) {
      expect(sail.solveFourCornerSail({ anchors_m, divisions })).toMatchObject({ ok: false, code: "invalid_input" });
      expect(() => sail.buildFourCornerSailNet({ anchors_m, divisions })).toThrow(/divisions/);
    }
    expect(sail.solveFourCornerSail({ anchors_m, divisions: 24 }).ok).toBe(true);
    expect(sail.solveFourCornerSail({ anchors_m: { A1: anchors_m["A1"] } })).toMatchObject({ ok: false, code: "invalid_input" });
  });
  it("gives no height for a plane it can't find", () => {
    expect(sail.planeZForFourthCorner({ ...anchors_m, A1: [NaN, 2, 1] }, "A4")).toBeNull();
    expect(sail.planeZForFourthCorner({ ...anchors_m, A4: [NaN, 2, 1] }, "A4")).toBeNull();
  });
});

describe("fabric.force_density keeps every name apart", () => {
  const packs = PackSet.create([...installedFirstPartyPacks(), FABRIC_PACK]);
  const run = (inputs: unknown) => runPackCalc(packs, { calc: FABRIC_CALC.forceDensity, inputs });
  const branches = [cable("A", "C"), cable("B", "C")];
  it("doesn't let one load or anchor replace another whose name differs by a space", () => {
    expect(run({ anchors_m: twoAnchors, branches, loads_kN: { C: [0, 0, -2] } }).ok).toBe(true);
    expect(run({ anchors_m: twoAnchors, branches, loads_kN: { C: [0, 0, -2], "C ": [0, 0, -50] } }).ok).toBe(false);
    expect(run({ anchors_m: { ...twoAnchors, " A": [9, 9, 9] }, branches }).ok).toBe(false);
    expect(run({ anchors_m: twoAnchors, branches: [cable("A", "C "), cable("B", "C")] }).ok).toBe(false);
  });
  it("refuses a node named __proto__, and takes one named constructor", () => {
    expect(run({ anchors_m: twoAnchors, branches: [cable("A", "__proto__"), cable("B", "__proto__")] }).ok).toBe(false);
    expect(run({ anchors_m: twoAnchors, branches, loads_kN: keyed("__proto__", [0, 0, -2]) }).ok).toBe(false);
    expect(run({ anchors_m: twoAnchors, branches: [cable("A", "constructor"), cable("B", "constructor")], loads_kN: { constructor: [0, 0, -2] } }).ok).toBe(true);
  });
  it("still publishes what an anchor and a load look like", () => {
    const published = JSON.stringify(FABRIC_FORCE_DENSITY_CALC.info.inputSchema);
    expect(published).toMatch(/"anchors_m":\{[^}]*"type":"object"/);
    expect(FABRIC_FORCE_DENSITY_CALC.info.inputSchema).toMatchObject({ required: ["anchors_m", "branches"], properties: { loads_kN: { type: "object" } } });
  });
  it("refuses a net out of range in words", () => {
    const r = run({ anchors_m: twoAnchors, branches: [cable("A", "B", 1e308)] });
    expect(r.ok ? "" : r.reason).toMatch(/beyond what a number can hold/);
  });
});
