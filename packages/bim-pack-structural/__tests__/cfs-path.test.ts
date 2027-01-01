/**
 * @jest-environment node
 *
 * Steel floors and roofs on the gravity path. Each total is the plan's own area by hand at 10 psf, and the steel
 * carries that and no more, whatever the roof's shape.
 */
import type { ModelState } from "@permitzip/bim-kernel";
import { structural } from "@permitzip/bim-script";
import { gravityTransferOf, type GravityTransferRead } from "../src";
import { crossGable, edit, failure, floor, overbuilt, roof, shed, SKYLIGHT } from "./fixtures/steel-deck";

const LB = 4.4482216152605;
const load = (psf: number) => ({ psf, source: "Synthetic test" });
const path = async (m: ModelState, framing: string[]): Promise<GravityTransferRead> => {
  const n = await edit(m, (ctx) => { structural.gravityTransfer(ctx, { id: "GT", framing, floorLoads: { dead: load(10), live: load(40) }, roofLoads: { dead: load(10), snow: load(25) } }); });
  return gravityTransferOf(n.elements, n.elements.GT!)!;
};
const total = (r: GravityTransferRead, c: "dead" | "snow" | "floor_live") => r.result.equilibrium.applied[c] / LB;

describe("steel framing on the gravity path", () => {
  it("carries a floor's area less its hole, joist by joist", async () => {
    // 16 x 12 = 192 sq ft less 4 x 3 = 12.
    const r = await path(await floor(), ["SF"]);
    expect(total(r, "dead")).toBeCloseTo(1800, 0);
    expect(total(r, "floor_live")).toBeCloseTo(7200, 0);
    expect(r.nodes.some((n) => n.kind === "span" && n.role === "header")).toBe(true);
    const walls = r.result.walls.reduce((s, w) => s + w.received.dead, 0) / LB;
    expect(walls).toBeCloseTo(1800, 0);
  });
  it.each([
    // 32 x 26 = 832 sq ft.
    ["hip", () => roof({ form: "hip" }), 8320, 20800],
    // 30 x 26 = 780.
    ["gable on a ridge beam", () => roof(), 7800, 19500],
    ["gable on ties", () => roof({ layout: { ridge: { size: "800S162-54", plies: 1, postsMm: [] }, ties: { size: "600S162-54" } } }), 7800, 19500],
    // 16 x 13 = 208, less a 32 x 48 in skylight.
    ["shed with a skylight", () => shed({ holes: [SKYLIGHT] }), 1973.3, 4933.3],
    // 480 x 312 in and 312 x 108 in.
    ["two gables that cross", () => crossGable(), 12740, 31850],
    // 24 x 26 = 624 and the small gable over 10 x 6 = 60 less its corners: what it covers keeps its dead load and gets no second snow.
    ["a gable built over another", () => overbuilt(), 6490, 15600],
  ] as const)("carries the plan of a %s once", async (_name, make, dead, snow) => {
    const r = await path(await make(), ["SR"]);
    expect(total(r, "dead")).toBeCloseTo(dead, -1);
    expect(total(r, "snow")).toBeCloseTo(snow, -1);
    const { residual } = r.result.equilibrium;
    expect(Math.abs(residual.dead) + Math.abs(residual.snow)).toBeLessThan(1);
  });
  it("puts a tied gable wholly on its low walls, and a ridge beam's half on its posts", async () => {
    const tied = await path(await roof({ layout: { ridge: { size: "800S162-54", plies: 1, postsMm: [] }, ties: { size: "600S162-54" } } }), ["SR"]);
    for (const w of ["wS-1", "wN-1"]) expect((tied.result.walls.find((x) => x.id === w)?.received.dead ?? 0) / LB).toBeCloseTo(3900, 0);
    expect(tied.findings.map((f) => f.code)).toContain("ridge-board-ties");
    const beam = await path(await roof(), ["SR"]);
    const posts = beam.result.posts.reduce((s, p) => s + p.load.dead, 0) / LB;
    // Each rafter spans 141.25 in from the wall's middle to the ridge. Its 156 in of roof centers 63.25 in from the wall, so 63.25 / 141.25 goes up: 3,493 lb.
    expect(posts).toBeCloseTo((7800 * 63.25) / 141.25, -2);
  });
  it("says that a path without footings ends in the air", async () => {
    const r = await path(await floor(), ["SF"]);
    expect(r.result.missing.map((x) => x.from).sort()).toEqual(expect.arrayContaining(["wE-1", "wW-1"]));
    expect(r.complete).toBe(false);
  });
  it("counts one floor once, however many paths name it", async () => {
    const m = await edit(await floor(), (ctx) => { structural.gravityTransfer(ctx, { id: "GT", framing: ["SF"], floorLoads: { dead: load(10) } }); });
    expect(await failure(m, (ctx) => { structural.gravityTransfer(ctx, { id: "G2", framing: ["SF"], floorLoads: { dead: load(10) } }); })).toMatch(/SF/);
  });
  it("still refuses what is not framing", async () => {
    expect(await failure(await floor(), (ctx) => { structural.gravityTransfer(ctx, { id: "GT", framing: ["wW-1"], floorLoads: { dead: load(10) } }); })).toMatch(/wW-1/);
  });
});
