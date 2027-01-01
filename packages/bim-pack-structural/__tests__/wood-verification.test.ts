/**
 * @jest-environment node
 *
 * Wood calculations against answers worked out another way: trusses in Pynite, dowels by limit analysis, and rows of
 * bolts as springs. The answers are saved in docs/review/wood-verification/outside-checks.json, so this needs no
 * Python. That folder's README says what each one can and can't show.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { groupActionFactor, reductionTerm, yieldValues, type YieldInput, type YieldMode } from "../src/wood-connection/dowel";
import { solvePlaneFrame, type FrameLoad } from "../src/wood-engineering/plane-frame";

interface Frame {
  nodes: Record<string, [number, number]>; bars: [string, string, string, number, number, string | null][]; supports: Record<string, [boolean, boolean]>;
  loads: (["node", string, number, number] | ["plan", string, number, number])[];
  reactions: Record<string, [number, number]>; forces: Record<string, { at: number; n: number; m: number }[]>; moves: Record<string, [number, number]>;
}
const OUT = JSON.parse(readFileSync(join(__dirname, "../../../docs/review/wood-verification/outside-checks.json"), "utf8")) as {
  pynite: { version: string; fink: Frame; raisedTie: Frame };
  yields: (Pick<YieldInput, "diameterIn" | "fybPsi" | "mainBearingIn" | "sideBearingIn" | "femPsi" | "fesPsi" | "shear"> & { limitLb: number })[];
  rows: (Parameters<typeof groupActionFactor>[0] & { factor: number })[];
};
/** Within `part` of the outside value, or within `least` where that value is about nothing. */
const near = (got: number, want: number, part: number, least = 0) => expect(Math.abs(got - want)).toBeLessThanOrEqual(Math.max(part * Math.abs(want), least));

it.each(["fink", "raisedTie"] as const)("Pynite, %s: reactions, axial force and moment along every bar, and how far each joint moves", (name) => {
  const f = OUT.pynite[name];
  const [r] = solvePlaneFrame(
    Object.entries(f.nodes).map(([id, [x, y]]) => ({ id, x, y })),
    f.bars.map(([id, from, to, ea, ei, piece]) => ({ id, from, to, ea, ei, ...(piece ? { piece } : {}) })),
    Object.entries(f.supports).map(([node, [holdsX, holdsY]]) => ({ node, holdsX, holdsY })),
    [f.loads.map((w): FrameLoad => (w[0] === "node" ? { kind: "node", node: w[1], xLb: w[2], yLb: w[3] } : { kind: "plumb", bar: w[1], per: "plan", fromPli: w[2], toPli: w[3] }))],
  );
  for (const [n, [x, y]] of Object.entries(f.reactions)) { near(r!.reactions.get(n)!.xLb, x, 1e-6, 1e-3); near(r!.reactions.get(n)!.yLb, y, 1e-6, 1e-3); }
  for (const [bar, along] of Object.entries(f.forces)) for (const p of along) {
    const at = r!.at(bar, p.at * r!.lengths.get(bar)!);
    near(at.n, p.n, 1e-5, 0.01);
    near(Math.abs(at.m), p.m, 1e-5, 0.1);
  }
  for (const [n, [x, y]] of Object.entries(f.moves)) { near(r!.sway.get(n)!.xIn, x, 1e-5, 1e-6); near(r!.sway.get(n)!.yIn, y, 1e-5, 1e-6); }
});

describe("the yield limit equations against limit analysis, which knows no modes", () => {
  /** The least mode with its reduction term taken back off: what limit analysis works out. */
  const unreduced = (y: (typeof OUT.yields)[number]) => {
    const i = { ...y, nominalIn: y.diameterIn, thetaMaxDeg: 0 };
    return Object.entries(yieldValues(i).all).map(([mode, z]) => ({ mode, lb: z * reductionTerm(mode as YieldMode, i.diameterIn, i.nominalIn, 0) })).sort((a, b) => a.lb - b.lb)[0]!;
  };
  it.each(OUT.yields.map((y) => [`${y.shear}, ${y.diameterIn} in through ${y.mainBearingIn} and ${y.sideBearingIn} in`, y] as const))("%s", (_, y) => near(unreduced(y).lb, y.limitLb, 0.005));
  it("between them the cases meet every mode", () => { expect([...new Set(OUT.yields.map((y) => unreduced(y).mode))].sort()).toEqual(["II", "IIIm", "IIIs", "IV", "Im", "Is"]); });
});

it.each(OUT.rows.map((r) => [`${r.n} at ${r.spacingIn} in`, r] as const))("the group action factor against a row of springs: %s", (_, r) => near(groupActionFactor(r), r.factor, 1e-6));
