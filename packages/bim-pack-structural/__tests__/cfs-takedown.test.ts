/**
 * @jest-environment node
 *
 * A two-story steel building's loads taken from its roof to its footings, wall by wall and stud by stud. Every total
 * is checked by hand. Half of the building is on each side: 9 x 12 = 108 sq ft of roof on plan at 12 psf dead and 25
 * snow, 8 x 12 = 96 sq ft of floor at 15 dead and 40 live, walls at 8 psf.
 *   Roof: 1,296 lb dead, 2,700 lb snow. Upper wall, 8 ft x 12 ft: 768 lb. Floor: 1,440 lb dead, 3,840 lb live.
 *   Lower wall, 109.25 in x 12 ft: 874 lb, less 160 lb for a 36 in x 80 in door: 714 lb.
 */
import type { ModelState } from "@permitzip/bim-kernel";
import { structural } from "@permitzip/bim-script";
import { cfsWallOf, gravityTransferOf, type CfsWallRead } from "../src";
import { cfsGuestValues } from "../src/cfs/cfs-wall-settings";
import { evenLoad, evenSag, type CfsWallDemand } from "../src/cfs/cfs-takedown";
import { FLOOR_LOADS, onPath, ROOF_LOADS, TAKEDOWN, twoStories } from "./fixtures/steel-building";
import { S } from "./fixtures/steel-choices";
import { edit } from "./fixtures/steel-deck";

const LB = 4.4482216152605;
const path = (m: ModelState) => gravityTransferOf(m.elements, m.elements.GT!)!;
const wall = (m: ModelState, id: string): CfsWallRead => cfsWallOf(m.elements, m.elements[id]!, "imperial")!;
const demand = (m: ModelState, id: string): CfsWallDemand => { const d = wall(m, id).demand; if (!d) throw new Error(`${id} has no demand`); return d; };
const row = (r: CfsWallRead, target: string) => { const x = r.design.find((d) => d.target.startsWith(target)); if (!x) throw new Error(`no ${target}: ${r.design.map((d) => d.target).join(", ")}`); return x; };
/** A combination of a wall's whole load at its base, which its studs and jacks have to add up to. */
const uprights = (d: CfsWallDemand) => Object.entries(d.members).filter(([k]) => !k.includes("-cripple-")).reduce((s, [, x]) => s + x.downLb, 0);

let m: ModelState;
beforeAll(async () => { m = await twoStories(); }, 60_000);

describe("a two-story steel building's load path", () => {
  it("adds up at every story and loses nothing", () => {
    const g = path(m);
    expect(demand(m, "S3").total).toEqual({ D: 2064, S: 2700 });
    expect(demand(m, "S1").total).toEqual({ D: 4218, L: 3840, S: 2700 });
    expect(demand(m, "S2").total).toEqual({ D: 4378, L: 3840, S: 2700 });
    const { applied, atFoundations, residual } = g.result.equilibrium;
    expect(applied.dead / LB).toBeCloseTo(8596, 1);
    expect(applied.floor_live / LB).toBeCloseTo(7680, 1);
    expect(applied.snow / LB).toBeCloseTo(5400, 1);
    expect(atFoundations.dead / LB).toBeCloseTo(8596, 1);
    expect(Math.abs(residual.dead) + Math.abs(residual.floor_live) + Math.abs(residual.snow)).toBeLessThan(1);
    expect(g.result.missing).toEqual([]);
  });
  it("says what each wall's load is from, and what carries it on", () => {
    const [up, low] = [demand(m, "S3"), demand(m, "S1")];
    expect(up.sources.map((s) => [s.kind, s.lb])).toEqual([["own_weight", { D: 768 }], ["framing", { D: 1296, S: 2700 }]]);
    expect(up.below).toEqual(["w1-1"]);
    expect(low.sources.map((s) => [s.kind, s.lb])).toEqual([["own_weight", { D: 714 }], ["framing", { D: 1440, L: 3840 }], ["wall_above", { D: 2064, S: 2700 }]]);
    expect(low.below).toEqual(["f1"]);
  });
  it("puts each rafter on the studs beside it and never along the wall", () => {
    // The rafter at 48.811 in is 0.811 in past the stud at 48, so 0.811 / 16 of it goes to the stud at 64.
    const d = demand(m, "S3");
    const rafter = 48; // sq ft: 2 ft x 9 ft x (12 D + 0.7 x 25 S) = 531 lb
    expect(d.track.points.find((p) => Math.abs(p.atIn - rafter - 0.811) < 0.01)?.lb).toBeCloseTo(18 * (12 + 0.7 * 25), 1);
    // Own weight: 16 in of an 8 ft wall at 8 psf, laid out in 14.4 in steps, is 85 lb a stud give or take its steps.
    const own = d.members["stud-3"]!.downLb - 531 * (1 - 0.811 / 16);
    expect(own).toBeGreaterThan(70);
    expect(own).toBeLessThan(100);
    // The stud between two rafters gets little: its own weight and the sliver of the one beside it.
    expect(d.members["stud-2"]!.downLb).toBeLessThan(0.7 * d.members["stud-3"]!.downLb);
  });
  it("takes the load over the door through its cripples and header to the jacks", () => {
    const d = demand(m, "S1");
    const at = (part: string) => Object.entries(d.members).filter(([k]) => k.includes(part)).reduce((s, [, x]) => s + x.downLb, 0);
    expect(at("-jack-")).toBeCloseTo(at("-cripple-t"), 0);
    const [h] = Object.values(d.headers);
    expect(h?.points).toBe(2);
    // An even load that reacts and bends at least as much as the two cripples do.
    expect(h!.plf * (39.0 / 12) / 2).toBeGreaterThan(at("-jack-") / 2 - 5);
  });
  it("takes each stud's worst combination, by ASD and by LRFD", async () => {
    const d = demand(m, "S1");
    // Never less than the wall's worst combination, and no more than every stud's own worst.
    expect(uprights(d)).toBeGreaterThan(4218 + 0.75 * 3840 + 0.525 * 2700 - 5);
    expect(d.members["stud-1"]?.by).toBe("D + L");
    expect(d.members["stud-3"]?.by).toBe("D + 0.75L + 0.525S");
    const lrfd = demand(await twoStories({ design: { method: "LRFD" } }), "S1");
    // ASCE 7-22 2.3.1: 1.2D + 1.6L + 0.3S, and 1.2D + 1.0S + L.
    expect(uprights(lrfd)).toBeGreaterThan(1.2 * 4218 + 1.6 * 3840 + 0.3 * 2700 - 5);
    expect(lrfd.members["stud-1"]?.by).toMatch(/^1\.2D \+ 1\.6L/);
  });
  it("finds what only shows with the loads where they land: rafters at 24 in between studs at 16 bend the track", async () => {
    expect(wall(m, "S3").engineering).toBe("over");
    expect(row(wall(m, "S3"), "Top track").status).toBe("over");
    // The same roof with a rafter at each stud.
    const lined = await twoStories({ rafterIn: 16 });
    expect(wall(lined, "S3").design.filter((r) => r.status !== "ok").map((r) => `${r.target}: ${r.why}`)).toEqual([]);
    expect(wall(lined, "S3").engineering).toBe("complete");
    // The lower wall still isn't: the header's web crushes at the jacks.
    const low = wall(lined, "S1");
    expect(low.design.filter((r) => r.status === "over").map((r) => r.target)).toEqual(["Header at D1"]);
    expect(row(low, "Header at D1").why).toMatch(/reaction on the web/);
    expect(row(low, "Loads from path GT").status).toBe("ok");
  });
});

describe("what the path can't settle", () => {
  it("leaves the wall open without its own weight, the floor between, or the framing over it", async () => {
    const bare = await twoStories({ design: { takedown: { path: "GT", asce7: "2022" } } });
    const low = row(wall(bare, "S1"), "Loads from path");
    expect(low.status).toBe("not_checked");
    expect(low.why).toMatch(/own weight is not stated/);
    expect(low.why).toMatch(/through the floor from the wall over it: \d+ lb/);
    expect(wall(bare, "S1").engineering).not.toBe("complete");
    const none = await edit(m, (ctx) => { structural.steelWall(ctx, onPath("w1-1", "S1", {}, { takedown: { ...TAKEDOWN, path: "SF" } })); });
    expect(row(wall(none, "S1"), "Loads from path SF").why).toMatch(/not a gravity transfer/);
    expect(wall(none, "S1").design.every((r) => r.status !== "ok" || r.target === "Bridging as bracing")).toBe(true);
  });
  it("fails the floor between when one stud's load is more than it can pass", async () => {
    const weak = await twoStories({ design: { takedown: { ...TAKEDOWN, throughFloor: { availableLb: 300, source: S } } } });
    expect(row(wall(weak, "S1"), "Loads from path GT").status).toBe("over");
    expect(row(wall(weak, "S3"), "Loads from path GT").status).toBe("ok");
  });
  it("refuses a load stated by hand as well as taken from the path", async () => {
    const twice = await edit(m, (ctx) => { structural.steelWall(ctx, onPath("w1-1", "S1", {}, { studAxialLb: 500, headerPlf: { "*": 200 } })); });
    expect(row(wall(twice, "S1"), "Loads from path GT").why).toMatch(/studAxialLb, headerPlf are stated as well/);
  });
  it("never moves an offset upper wall's load onto the wall below", async () => {
    const off = await twoStories({ offsetIn: 24 });
    const g = path(off);
    const low = demand(off, "S1");
    expect(low.sources.some((s) => s.kind === "wall_above")).toBe(false);
    // It stands on the joists instead, so the path says which members carry it and the lower walls get their share.
    const onJoists = g.findings.filter((f) => f.ids.includes("w2-1") || f.message.includes("w2-1")).map((f) => f.message).join(" ");
    expect(onJoists).not.toBe("");
    expect(Math.abs(g.result.equilibrium.residual.dead) / LB).toBeLessThan(0.1);
  });
  it("reports load that reaches no footing", async () => {
    const bare = await twoStories({ footings: false });
    expect(row(wall(bare, "S1"), "Loads from path GT").why).toMatch(/reach nothing/);
  });
});

describe("uplift", () => {
  it("keeps its sign: 30 psf up less 0.6 of the dead load is what pulls each stud", async () => {
    const up = await twoStories({ windUpPsf: 30, design: { takedown: { ...TAKEDOWN, leastDead: { fraction: 1, source: S } } } });
    const d = demand(up, "S3");
    expect(d.windUpStated).toBe(true);
    expect(d.total.Wu).toBeCloseTo(-3240, 0);
    // 0.6D + 0.6W over the roof's 108 sq ft: 0.6 x 30 - 0.6 x 12 = 10.8 psf, 1,166 lb on the wall. Its own weight is below the studs' tops.
    expect(Object.values(d.members).reduce((s, x) => s + x.upLb, 0)).toBeCloseTo(1166.4, 0);
    const r = row(wall(up, "S3"), "Uplift through the studs");
    expect(r.status).toBe("not_checked");
    expect(r.why).toMatch(/State its screws, ties and hold-downs/);
    // Below, the floor and the upper wall's weight hold it down.
    expect(demand(up, "S1").throughFloor?.upLb).toBeGreaterThan(0);
    expect(row(wall(up, "S1"), "Loads from path GT").why).toMatch(/State the tie/);
  });
  it("settles it where the dead load is always more", async () => {
    const light = await twoStories({ windUpPsf: 5, design: { takedown: { ...TAKEDOWN, leastDead: { fraction: 1, source: S } } } });
    expect(wall(light, "S3").items.find((x) => x.item === "uplift")).toMatchObject({ status: "worked_out" });
    expect(row(wall(light, "S3"), "Loads from path GT").why).toMatch(/own weight, once.*Against uplift, 100% of the dead load over it and none of its own, as stated by/);
  });
  // On the roof's 108 sq ft: 0.6 x 30 up less 0.6 of what counts of 12 psf.
  it.each([[null, 1944], [0, 1944], [0.75, 1360.8], [1, 1166.4]] as const)("counts only the dead load stated as surely there: %s leaves %s lb", async (fraction, lb) => {
    const up = await twoStories({ windUpPsf: 30, design: { takedown: { ...TAKEDOWN, ...(fraction === null ? {} : { leastDead: { fraction, source: S } }) } } });
    const d = demand(up, "S3");
    expect(Object.values(d.members).reduce((s, x) => s + x.upLb, 0)).toBeCloseTo(lb, 0);
    for (const set of ["S3", "S1"]) expect(row(wall(up, set), "Loads from path GT").why.includes("nothing says how much of the dead load over it is surely there")).toBe(fraction === null);
    // What presses down is all of it, whatever is counted against uplift, and the loads by case are as they were.
    const still = demand(await twoStories(), "S3");
    expect(Object.values(d.members).map((x) => x.downLb)).toEqual(Object.values(still.members).map((x) => x.downLb));
    expect(d.total.D).toBe(still.total.D);
  });
  it("asks for no least dead load where nothing lifts", async () => {
    expect(row(wall(await twoStories(), "S1"), "Loads from path GT").why).not.toMatch(/leastDead/);
  });
});

describe("a wall's own weight", () => {
  const brick = (more: object = {}) => edit(m, (ctx) => { structural.gravityTransfer(ctx, { id: "GT", framing: ["SF", "SR"], floorLoads: FLOOR_LOADS, roofLoads: ROOF_LOADS, addedLoads: [{ id: "BR", on: "w1-1", case: "dead", plf: 40, source: S, ...more }] }); });
  it("isn't taken with a dead line load along the same wall, unless that is said to be something else", async () => {
    const twice = await brick();
    expect(path(twice).findings.filter((f) => f.code === "wall-weight-twice")).toEqual([expect.objectContaining({ severity: "error", message: expect.stringMatching(/dead load BR runs along it too/) })]);
    expect(row(wall(twice, "S1"), "Loads from path GT")).toMatchObject({ status: "not_checked", why: expect.stringMatching(/its weight may be in twice/) });
    const said = await brick({ notOwnWeight: true });
    expect(path(said).findings.filter((f) => f.code === "wall-weight-twice")).toEqual([]);
    expect(row(wall(said, "S1"), "Loads from path GT").status).toBe("ok");
    // 12 ft of it.
    expect(demand(said, "S1").total.D! - demand(m, "S1").total.D!).toBeCloseTo(480, 0);
  });
});

describe("a change above", () => {
  it("makes the wall below stale, and leaves the other side alone", async () => {
    let now = await edit(m, (ctx) => { for (const id of ["S2", "S4"]) structural.acceptSteelWall(ctx, id, { despite: "Synthetic test" }); });
    expect(wall(now, "S2").choice).toBe("current");
    const [was, other] = [wall(now, "S2").digest, wall(now, "S1").digest];
    // The upper west wall alone gets heavier.
    now = await edit(now, (ctx) => { structural.steelWall(ctx, onPath("e2-1", "S4", {}, { takedown: { ...TAKEDOWN, ownWeight: { psf: 20, source: S } } })); });
    expect(demand(now, "S2").total.D).toBeCloseTo(4378 + 12 * 96, 0);
    expect(wall(now, "S2").choice).toBe("stale");
    expect(wall(now, "S2").digest).not.toBe(was);
    expect(wall(now, "S1").digest).toBe(other);
    // The roof's snow reaches every wall.
    now = await edit(now, (ctx) => { structural.gravityTransfer(ctx, { id: "GT", framing: ["SF", "SR"], floorLoads: FLOOR_LOADS, roofLoads: { ...ROOF_LOADS, snow: { psf: 50, source: S } } }); });
    expect(demand(now, "S1").total.S).toBeCloseTo(5400, 0);
    expect(wall(now, "S1").digest).not.toBe(other);
  });
  it("shares none of it with a guest", () => {
    expect(JSON.stringify(cfsGuestValues(m.elements.S1!, m.elements))).not.toMatch(/takedown|GT|Synthetic/);
  });
});

describe("a header's even load", () => {
  it("bends, reacts and sags at least as the real loads do", () => {
    // One 1,000 lb load at the middle of 10 ft: M = 2,500 lb-ft is 200 plf; its end reactions of 500 lb are 100 plf; PL^3/48 is 5wL^4/384 for w = 160 plf.
    expect(evenLoad([{ x: 5, lb: 1000 }], 10)).toBeCloseTo(200, 6);
    expect(evenSag([{ x: 5, lb: 1000 }], 10)).toBeCloseTo(160, 3);
    // At 1 ft from an end the reaction, 900 lb, governs: 180 plf.
    expect(evenLoad([{ x: 1, lb: 1000 }], 10)).toBeCloseTo(180, 6);
  });
});
