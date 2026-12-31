/** @jest-environment node */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { checkEquilibrium, checkPlanarity, forceDensityInputSchema, solveCableNet, type CableNetInput, type Vec3 } from "../src";

/** The exported helpers called directly. Run on both copies of the solver. */
interface Api { readonly solveCableNet: typeof solveCableNet; readonly checkEquilibrium: typeof checkEquilibrium; readonly checkPlanarity: typeof checkPlanarity }
const box = { module: { exports: {} as unknown }, globalThis: {}, RangeError };
vm.runInNewContext(readFileSync(join(__dirname, "../examples/sail-math.js"), "utf8"), box);
const copies: readonly (readonly [string, Api])[] = [["src/solver.ts", { solveCableNet, checkEquilibrium, checkPlanarity }], ["sail-math.js", box.module.exports as Api]];

const tetra = (s: number): Vec3[] => [[0, 0, 0], [s, 0, 0], [0, s, 0], [0, 0, s]];
const net = (loads_kN?: Readonly<Record<string, Vec3>>): CableNetInput => ({
  anchors_m: { A: [0, 0, 0], B: [2, 0, 0] },
  branches: [{ from: "A", to: "C", q_kN_per_m: 1 }, { from: "B", to: "C", q_kN_per_m: 1 }],
  ...(loads_kN ? { loads_kN } : {}),
});
const down: Vec3 = [0, 0, -2];
let read = 0;
/** Records that hide an entry, or would run code to give it. */
const odd: readonly (readonly [string, () => Record<string, Vec3>])[] = [
  ["a hidden entry", () => Object.defineProperty({}, "C", { value: down }) as Record<string, Vec3>],
  ["an entry with a getter", () => Object.defineProperty({}, "C", { enumerable: true, get: () => { read++; return down; } }) as Record<string, Vec3>],
  ["an entry with only a setter", () => Object.defineProperty({}, "C", { enumerable: true, set: () => undefined }) as Record<string, Vec3>],
  ["an entry under a symbol", () => ({ C: down, [Symbol("C")]: down })],
  ["an inherited entry", () => Object.create({ C: down }) as Record<string, Vec3>],
  ["an entry inherited from a bare object", () => Object.create(Object.assign(Object.create(null) as object, { C: down })) as Record<string, Vec3>],
  ["an entry inherited from a spoofed bare prototype carrying isPrototypeOf", () => Object.create(Object.assign(Object.create(null) as object, { isPrototypeOf: Object.prototype.isPrototypeOf, C: down })) as Record<string, Vec3>],
  ["a class instance", () => new (class { C = down })() as unknown as Record<string, Vec3>],
  ["a Map", () => new Map([["C", down]]) as unknown as Record<string, Vec3>],
];
const plain: readonly (readonly [string, () => Record<string, Vec3>])[] = [
  ["an ordinary object", () => ({ C: down })],
  ["one with no prototype", () => Object.assign(Object.create(null) as Record<string, Vec3>, { C: down })],
  ["one from another realm", () => vm.runInNewContext("({ C: [0, 0, -2] })") as Record<string, Vec3>],
];

describe.each(copies)("the exported helpers, in %s", (_name, api) => {
  it.each([Infinity, NaN, -1])("refuses a flatness tolerance of %p, even with no points", (tolerance) => {
    expect(() => api.checkPlanarity(tetra(1), tolerance)).toThrow(RangeError);
    expect(() => api.checkPlanarity([], tolerance)).toThrow(RangeError);
  });

  it.each([1e-308, 1e-100, 1e-12, 1e-9, 1, 1e300, Number.MAX_VALUE])("measures four points %p m apart", (s) => {
    const { planar, outOfPlaneMax_m, span_m } = api.checkPlanarity(tetra(s), s / 10);
    expect(planar).toBe(false);
    expect(outOfPlaneMax_m / s).toBeCloseTo(Math.sqrt(3) / 4, 9);
    expect(span_m / s).toBeCloseTo(Math.sqrt(11) / 4, 9);
  });

  it("refuses a distance too small or too large to write down", () => {
    expect(() => api.checkPlanarity(tetra(Number.MIN_VALUE), 0)).toThrow(RangeError);
    const M = Number.MAX_VALUE;
    expect(() => api.checkPlanarity([[M, M, M], [-M, -M, M], [-M, M, -M], [M, -M, -M]], 1)).toThrow(RangeError);
  });

  it("still finds flat what is flat, at any size", () => {
    for (const s of [1e-308, 1e-12, 1, 1e300]) {
      const flat = api.checkPlanarity([[0, 0, 0], [s, 0, 0], [0, s, 0], [s, s, 0]], s * 1e-9);
      expect(flat.planar).toBe(true);
    }
    const same: Vec3 = [500_000.1, 5_500_000.3, 0.7];
    expect(api.checkPlanarity([same, same, same, same, same], 0)).toMatchObject({ planar: true, outOfPlaneMax_m: 0, span_m: 0, normal: null });
  });

  it.each(odd)("refuses loads given as %s, in the solver and the checker", (_what, make) => {
    read = 0;
    const r = api.solveCableNet(net(make()));
    expect(r.ok ? "solved" : r.code).toBe("invalid_input");
    expect(() => api.checkEquilibrium(net(make()), { C: [1, 0, 0] })).toThrow(RangeError);
    expect(read).toBe(0);
  });

  it.each(odd)("refuses anchors and positions given as %s", (_what, make) => {
    const r = api.solveCableNet({ ...net(), anchors_m: make() });
    expect(r.ok ? "solved" : r.code).toBe("invalid_input");
    expect(() => api.checkEquilibrium({ ...net(), anchors_m: make() }, { A: [0, 0, 0], B: [2, 0, 0] })).toThrow(RangeError);
    expect(() => api.checkEquilibrium(net(), make())).toThrow(RangeError);
  });

  it.each(plain)("carries the load in %s", (_what, make) => {
    const r = api.solveCableNet(net(make()));
    if (!r.ok) throw new Error(r.reason);
    expect(r.solution.free_m.C?.[2]).toBeCloseTo(-1, 12);
    expect(api.checkEquilibrium(net(make()), r.solution.free_m).balanced).toBe(true);
  });

  it("refuses candidates not belonging to a branch-derived free node", () => {
    const valid = { C: [1, 0, 0] as Vec3 };
    const extra = { ...valid, Z: [99, 1, 2] as Vec3 };
    for (const value of [0, 1e-10, -2]) {
      expect(() => api.checkEquilibrium(net({ Z: [0, 0, value] }), extra)).toThrow(RangeError);
    }
    expect(() => api.checkEquilibrium(net(), { ...valid, A: [999, 999, 999] })).toThrow(RangeError);
    expect(() => api.checkEquilibrium(net(), extra)).toThrow(RangeError);
    expect(() => api.checkEquilibrium(net(), {})).toThrow(/Missing position/);
    expect(api.checkEquilibrium(net(), valid).balanced).toBe(true);
    expect(api.checkEquilibrium(net({ C: down }), { C: [1, 0, -1] }).balanced).toBe(true);
    expect(api.checkEquilibrium(net({ C: down }), { C: [1.01, 0, -1] }).balanced).toBe(false);
    expect(api.checkEquilibrium({ ...net(), branches: [{ from: "A", to: "B", q_kN_per_m: 1 }] }, {}).balanced).toBe(true);
  });

  it("the checker won't pass over a load on an anchor or on a node no cable reaches", () => {
    for (const id of ["A", "Z"]) expect(() => api.checkEquilibrium(net({ [id]: down }), { C: [1, 0, 0] })).toThrow(RangeError);
  });
});

it.each(odd)("fabric.force_density refuses loads given as %s, and runs none of it", (_what, make) => {
  read = 0;
  expect(forceDensityInputSchema.safeParse(net(make())).success).toBe(false);
  expect(read).toBe(0);
});
it.each(plain)("fabric.force_density takes loads in %s", (_what, make) => {
  expect(forceDensityInputSchema.safeParse(net(make())).success).toBe(true);
});
