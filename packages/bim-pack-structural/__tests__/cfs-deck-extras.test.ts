/**
 * @jest-environment node
 *
 * Fasteners between the halves of a pair, and how a joist moves under a step. The expected numbers are written out from
 * the section's dimensions and beam formulas, not taken from the functions under test. Every input is synthetic.
 */
import type { SteelFloorSpec } from "@permitzip/bim-script";
import { cfsGross, parseCfsDesignation } from "../src";
import { checkPairTies, checkStep } from "../src/cfs/cfs-deck-extras";
import { DESIGN, errorsOf, floor, FT, read, row } from "./fixtures/steel-deck";

const shapeOf = (d: string) => { const r = parseCfsDesignation(d); if (!r.ok) throw new Error(r.reason); return r.shape; };
const J = shapeOf("1000S162-54");
const TIES = { spacingIn: 12, gaugeIn: 6, tensionLb: 300, source: "Synthetic screw calculation" };
const design = (more: object) => ({ ...DESIGN, ...more }) as NonNullable<SteelFloorSpec["design"]>;
const checkOf = (r: ReturnType<typeof read>, target: string, key: string) => row(r, target).checks.find((c) => c.key === key);

describe("fasteners between a pair", () => {
  // Shear center of a lipped C from its middle lines: m = b t (6 c d^2 + 3 b d^2 - 8 c^3) / 12 Ix, lips turned in, square corners.
  const t = 0.0566;
  const [d, b, c] = [10 - t, 1.625 - t, 0.5 - t / 2];
  const ix = t * (d ** 3 / 12 + 2 * b * (d / 2) ** 2 + 2 * (c ** 3 / 12 + c * (d / 2 - c / 2) ** 2));
  const m = (b * t * (6 * c * d ** 2 + 3 * b * d ** 2 - 8 * c ** 3)) / (12 * ix);

  it("follows I1.1 for a line load and for a load at one place", () => {
    // The square-cornered figure is within 3% of the one with round corners.
    expect(cfsGross(J).mIn / m).toBeGreaterThan(0.97);
    expect(cfsGross(J).mIn / m).toBeLessThan(1.03);
    const [space, pull] = checkPairTies(J, TIES, { spanIn: 180, uniformPlf: 200, atOnePlaceLb: 1500 }, "ASD");
    // 2 x 6 x 300 / (m x 3 x 200 / 12), against 180 / 6 = 30 in.
    expect(space!.capacity! / Math.min(30, 3600 / (m * 50))).toBeCloseTo(1, 6);
    expect(checkPairTies(J, TIES, { spanIn: 180, uniformPlf: 900, atOnePlaceLb: 0 }, "ASD")[0]!.capacity! / (3600 / (m * 225))).toBeCloseTo(1, 1);
    expect(pull!.demand! / ((1500 * m) / 12)).toBeCloseTo(1, 1);
    expect([space!.status, pull!.status]).toEqual(["ok", "ok"]);
  });

  it("is over when they are too far apart or too weak, and refuses rows that miss the web", () => {
    expect(checkPairTies(J, { ...TIES, spacingIn: 31 }, { spanIn: 180, uniformPlf: 1, atOnePlaceLb: 1 }, "ASD")[0]!.status).toBe("over");
    expect(checkPairTies(J, { ...TIES, tensionLb: 20 }, { spanIn: 180, uniformPlf: 200, atOnePlaceLb: 1500 }, "ASD").map((x) => x.status)).toEqual(["over", "over"]);
    expect(checkPairTies(J, { ...TIES, gaugeIn: 10 }, { spanIn: 180, uniformPlf: 200, atOnePlaceLb: 1500 }, "ASD").map((x) => x.status)).toEqual(["unsupported"]);
  });

  it("reaches the floor's doubled members, and no single one", async () => {
    const r = read(await floor({ spec: { design: design({ pairTies: TIES }) } }), "SF");
    const h = r.rows.find((x) => x.target.startsWith("Headers"))!;
    expect(h.checks.map((x) => x.key)).toEqual(expect.arrayContaining(["pair_spacing", "pair_tension"]));
    expect(checkOf(r, "Joists", "pair_spacing")).toBeUndefined();
    expect(r.items.find((i) => i.item === "built_up")).toMatchObject({ status: "open", label: "Twist of single members loaded off their shear center" });
    // Weak fasteners fail the header, where stating nothing only leaves it open.
    const weak = read(await floor({ spec: { design: design({ pairTies: { ...TIES, tensionLb: 1 } }) } }), "SF");
    expect(weak.engineering).toBe("over");
    const box = read(await floor({ layout: { pairs: "box" }, spec: { design: design({ pairTies: TIES }) } }), "SF");
    expect(box.rows.flatMap((x) => x.checks).some((x) => x.key.startsWith("pair_"))).toBe(false);
    expect(box.items.find((i) => i.item === "built_up")?.label).toMatch(/ties between pairs/);
  });
});

describe("a joist under a step", () => {
  const E = 29500;
  const on = { spansFt: [15], leftFt: 0, rightFt: 0, count: 1, widthFt: 4 / 3, onBeams: false };
  const Ix = cfsGross(J).ixIn4;

  it("is a simple span with the load in its middle, and a mass spread along it", () => {
    const [step, hz] = checkStep(J, { deflection: { pointLb: 225, mostIn: 0.05, share: 1 }, frequency: { leastHz: 9, weightPsf: 20 }, source: "Synthetic limits" }, on, "ASD");
    expect(step!.demand).toBeCloseTo((0.225 * 180 ** 3) / (48 * E * Ix), 4);
    // The same frequency from the sag under its own weight: f = 0.18 sqrt(g / sag), 1/2 pi x sqrt(pi^4 x 5 / 384) = 0.1792.
    const w = (20 * (4 / 3)) / 12000;
    const sag = (5 * w * 180 ** 4) / (384 * E * Ix);
    expect(hz!.capacity).toBeCloseTo(0.17925 * Math.sqrt(386.09 / sag), 1);
    expect(hz!.status).toBe("ok");
    expect(checkStep(J, { deflection: { pointLb: 225, mostIn: 0.05, share: 0.5 }, source: "Synthetic limits" }, on, "ASD")[0]!.demand).toBeCloseTo(step!.demand! / 2, 6);
  });

  it("steps on a free end too, and leaves the frequency of anything else to the engineer", () => {
    const v = { deflection: { pointLb: 225, mostIn: 0.05, share: 1 }, frequency: { leastHz: 9, weightPsf: 20 }, source: "Synthetic limits" };
    const [step, hz] = checkStep(J, v, { ...on, rightFt: 4 }, "ASD");
    // P a^2 (L + a) / 3EI at the tip.
    const free = (0.225 * 48 ** 2 * (180 + 48)) / (3 * E * Ix);
    expect(step!.demand).toBeCloseTo(Math.max(free, (0.225 * 180 ** 3) / (48 * E * Ix)), 4);
    expect(hz).toMatchObject({ status: "not_checked", capacity: null });
    expect(checkStep(J, v, { ...on, onBeams: true }, "ASD")[1]!.how).toMatch(/moves with it/);
  });

  it("settles the floor's vibration only against stated limits", async () => {
    const limits = { deflection: { pointLb: 225, mostIn: 0.12 }, frequency: { leastHz: 8, weightPsf: 20 }, source: "Synthetic limits" };
    const none = read(await floor(), "SF");
    expect(none.items.find((i) => i.item === "vibration")?.status).toBe("open");
    const r = read(await floor({ spec: { design: design({ vibration: limits }) } }), "SF");
    expect(r.items.find((i) => i.item === "vibration")).toMatchObject({ status: "worked_out", why: expect.stringContaining("0.12 in under 225 lb") as string });
    expect(checkOf(r, "Joists", "step")?.status).toBe("ok");
    expect(checkOf(r, "Joists", "frequency")?.status).toBe("ok");
    const strict = read(await floor({ spec: { design: design({ vibration: { ...limits, deflection: { pointLb: 225, mostIn: 0.01 } } }) } }), "SF");
    expect(row(strict, "Joists").status).toBe("over");
    // Over a girder, the joists and what carries them move together.
    const G = { id: "G1", x: 8 * FT, y: 0, size: "1000S250-97", plies: 2 as const, postsMm: [0, 6 * FT, 12 * FT], post: "600S162-54", postPlies: 2 as const, postBaseMm: 0 };
    const girder = read(await floor({ holes: [], layout: { girders: [G] }, spec: { design: design({ vibration: limits }) } }), "SF");
    expect(errorsOf(girder).filter((e) => !e.startsWith("design"))).toEqual([]);
    expect(checkOf(girder, "Joists", "frequency")?.status).toBe("not_checked");
  });
});
