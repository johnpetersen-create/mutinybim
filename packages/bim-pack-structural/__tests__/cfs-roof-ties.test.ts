/**
 * @jest-environment node
 *
 * Steel rafters that lean on each other, their feet held by a tie on the walls. The expected forces are three-hinged
 * arch statics taken about the whole roof, not the member-by-member sums the program makes. Loads are synthetic.
 */
import { structural } from "@permitzip/bim-script";
import { cfsMemberClassOf } from "../src/cfs/cfs-member-classes";
import { edit, errorsOf, IN, read, roof, ROOF_DESIGN, row, SKYLIGHT, shed } from "./fixtures/steel-deck";

const TIES = { ties: { size: "600S162-54", netAreaIn2: 0.45 }, ridge: { size: "1000S162-54", plies: 1 as const } };
const tied = (o: NonNullable<Parameters<typeof roof>[0]> = {}) => roof({ ...o, layout: { ...TIES, ...o.layout } });
const check = (r: ReturnType<typeof read>, target: string, key: string) => { const c = row(r, target).checks.find((x) => x.key === key); if (!c) throw new Error(`${target} has no ${key}: ${row(r, target).checks.map((x) => x.key).join(", ")}`); return c; };

/** Feet, from the drawn members: where a rafter bears, the ridge line, the eave edge, and the slope. */
function shape(r: ReturnType<typeof read>) {
  const m = r.members.find((x) => x.key.startsWith("R3-f0"))!;
  const foot = m.supports[0]!.atMm / 304.8;
  return { a: foot, L: m.supports[1]!.atMm / 304.8 - foot };
}
/** Statics of the whole roof: w plf of plan on each side, from the eave edge to the ridge. */
function arch(a: number, L: number, w1: number, w2: number, tan = 0.5) {
  const run = a + L;
  const [W1, W2] = [w1 * run, w2 * run];
  // Each side's load is centred half its run from the eave, so (run / 2 - a) inside its own foot. Moments about the left foot, then the ridge.
  const inside = run / 2 - a;
  const V2 = (W1 * inside + W2 * (2 * L - inside)) / (2 * L);
  const V1 = W1 + W2 - V2;
  const H = (V1 * L - W1 * (L - inside)) / (L * tan);
  return { V1, V2, H, ridge: Math.hypot(H, V1 - W1) };
}

describe("tied rafters", () => {
  it("frames a tie at every pair, and a ridge that stands on nothing", async () => {
    const r = read(await tied(), "SR");
    expect(errorsOf(r).filter((e) => !e.startsWith("design-over"))).toEqual([]);
    const count = (role: string) => r.members.filter((m) => m.role === role).length;
    expect(count("rafter_tie")).toBe(count("rafter") / 2);
    expect([count("ridge_board"), count("ridge_beam"), count("post")]).toEqual([1, 0, 0]);
    const t = r.members.find((m) => m.role === "rafter_tie")!;
    // On the walls, against the side of the rafters, from one eave to the other.
    expect(t.zMin / IN).toBeCloseTo(96, 0);
    expect(t.lengthMm / IN).toBeGreaterThan(270);
    expect(t.lengthMm / IN).toBeLessThan(289);
    expect(cfsMemberClassOf(t.role)).toBe("struct.cfs_tie");
  });

  it("pulls each tie by what the statics of the whole roof give", async () => {
    const r = read(await tied(), "SR");
    const { a, L } = shape(r);
    // 24 in of deck on each: 12 psf always and 25 psf that may be there.
    const full = arch(a, L, 74, 74);
    const t = r.members.find((m) => m.key.startsWith("RT3"))!;
    const arm = t.ties!.riseMm / (t.ties!.riseMm - t.ties!.offMm);
    expect(t.ties!.riseMm / 304.8).toBeCloseTo(L / 2, 1);
    expect(check(r, "Rafter ties", "tension").demand! / (full.H * arm)).toBeCloseTo(1, 1);
    expect(check(r, "Connection: Tie to rafter", "down").demand).toBeCloseTo(check(r, "Rafter ties", "tension").demand!, 0);
    // The most between two rafters at the ridge is with snow on both or on one.
    const between = Math.max(full.ridge, arch(a, L, 74, 24).ridge);
    expect(check(r, "Connection: Rafter to ridge", "down").demand! / between).toBeCloseTo(1, 1);
    // Every pound still reaches the two walls, whichever way it leans.
    const down = r.supportLoads.reduce((s, x) => s + (x.steadyLb ?? 0), 0);
    expect(down / (12 * 30 * 26)).toBeGreaterThan(0.99);
    expect(down / (12 * 30 * 26)).toBeLessThan(1.06);
    expect(r.supportLoads.map((x) => x.id)).toEqual(["wN-1", "wS-1"]);
  });

  it("follows snow on one side only", async () => {
    const cases = [{ id: "UNB", label: "one side", planes: { f0: { steadyPsf: 60, patternPsf: 0 }, f1: { steadyPsf: 5, patternPsf: 0 } }, source: "Synthetic" }];
    const bare = { ...ROOF_DESIGN, uplift: undefined, steadyPsf: 0, patternPsf: 0, service: undefined };
    const r = read(await tied({ spec: { design: { ...bare, cases } } }), "SR");
    const { a, L } = shape(r);
    const side = arch(a, L, 120, 10);
    const t = r.members.find((m) => m.key.startsWith("RT3"))!;
    const arm = t.ties!.riseMm / (t.ties!.riseMm - t.ties!.offMm);
    expect(check(r, "Rafter ties", "tension").demand! / (side.H * arm)).toBeCloseTo(1, 1);
    const [n, s] = ["wN-1", "wS-1"].map((id) => r.supportLoads.find((x) => x.id === id)!.mostLb);
    expect(Math.max(n!, s!) / Math.max(side.V1, side.V2)).toBeCloseTo(1, 1);
    expect(Math.min(n!, s!) / Math.min(side.V1, side.V2)).toBeCloseTo(1, 1);
  });

  it("puts the ties in compression under net uplift, over their whole length", async () => {
    const r = read(await tied(), "SR");
    const { a, L } = shape(r);
    // 10 psf square to each slope, 24 in of it: 20 plf up on plan and half that outward. The left half, about the ridge:
    // the lift at the middle of its run, the outward push half a run's rise down, the wall's pull at L, the tie at L / 2 down.
    const run = a + L;
    const [up, out] = [20 * run, 10 * run];
    const T = ((up * run) / 2 + (out * run) / 4 - up * L) / (L / 2);
    expect(T).toBeLessThan(0);
    const t = r.members.find((m) => m.key.startsWith("RT3"))!;
    const arm = t.ties!.riseMm / (t.ties!.riseMm - t.ties!.offMm);
    expect(check(r, "Rafter ties", "uplift_compression").demand! / (-T * arm)).toBeCloseTo(1, 1);
    expect(row(r, "Connection: Rafter to wall").checks.find((c) => c.key === "up")!.demand! / up).toBeCloseTo(1, 1);
  });

  it("refuses what has no rafter across from it to lean on", async () => {
    const no = async (m: Promise<Awaited<ReturnType<typeof roof>>>, why: RegExp) => { const r = read(await m, "SR"); expect(r.complete).toBe(false); expect(errorsOf(r).join(" ")).toMatch(why); };
    await no(tied({ form: "hip" }), /plain gable/);
    await no(shed({ layout: { ties: TIES.ties } }), /plain gable/);
    await no(tied({ holes: [SKYLIGHT] }), /roof with an opening/);
    await no(tied({ layout: { ridge: { size: "1200S250-97", plies: 2, postsMm: [100], post: "600S250-97", postBaseMm: 0 } } }), /not both/);
  });

  it("asks for the net area, and says what it leaves to others", async () => {
    const r = read(await tied({ layout: { ties: { size: "600S162-54" } } }), "SR");
    expect(row(r, "Rafter ties").status).toBe("not_checked");
    expect(row(r, "Rafter ties").why).toMatch(/net area/);
    expect(r.items.find((i) => i.item === "ties")).toMatchObject({ status: "open" });
    const m = await edit(await tied(), (ctx) => { structural.saveSteelRoof(ctx, "SR"); });
    expect(read(m, "SR").settings.saved).not.toBeNull();
  });
});
