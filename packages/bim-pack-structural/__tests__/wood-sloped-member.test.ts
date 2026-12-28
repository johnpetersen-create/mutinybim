/**
 * @jest-environment node
 *
 * The frame solver against closed forms, and sloped members against hand statics.
 */
import { PlaneFrameError, runWoodSlopedMember, solvePlaneFrame, WOOD_SLOPED_MEMBER_EXAMPLE, type WoodSlopedMemberInput } from "../src";
import { rafterTieForces, rafterTiesSchema } from "../src/wood-roof/rafter-ties";

const run = (i: unknown) => {
  const out = runWoodSlopedMember(i);
  const value = (k: string) => out.values.find((v) => v.key === k)?.value;
  return { out, r: out.detail, value, status: value("status"), errors: out.issues.filter((x) => x.severity === "error").map((x) => x.message).join(" | "), words: out.issues.map((x) => x.message).join(" | ") };
};
const EX = WOOD_SLOPED_MEMBER_EXAMPLE;
const board = EX.peak as Extract<WoodSlopedMemberInput["peak"], { kind: "ridge_board" }>;
const pair = (o: Partial<WoodSlopedMemberInput>, tie: Partial<typeof board.tie> = {}): WoodSlopedMemberInput => ({ ...EX, peak: { ...board, tie: { ...board.tie, ...tie } }, ...o });

describe("the frame solver", () => {
  const span = [{ id: "a", x: 0, y: 0 }, { id: "b", x: 120, y: 0 }];
  const held = [{ node: "a", holdsX: true, holdsY: true }, { node: "b", holdsX: false, holdsY: true }];
  it("a triangular load on a simple span: reactions wL/6 and wL/3, moment wL²/(9√3)", () => {
    const [r] = solvePlaneFrame(span, [{ id: "m", from: "a", to: "b", ea: 1e7, ei: 1e8 }], held, [[{ kind: "plumb", bar: "m", per: "plan", fromPli: 0, toPli: 10 }]]);
    expect(r?.reactions.get("a")?.yLb).toBeCloseTo(200, 6);
    expect(r?.reactions.get("b")?.yLb).toBeCloseTo(400, 6);
    expect(r?.at("m", 120 / Math.sqrt(3)).m).toBeCloseTo((10 * 120 ** 2) / (9 * Math.sqrt(3)), 5);
  });
  it("a two-span beam: 5wL/4 on the middle support", () => {
    const r = solvePlaneFrame([...span, { id: "c", x: 240, y: 0 }], ["ab", "bc"].map((k) => ({ id: k, from: k.charAt(0), to: k.charAt(1), ea: 1e7, ei: 1e8, piece: "beam" })), [...held, { node: "c", holdsX: false, holdsY: true }], [["ab", "bc"].map((bar) => ({ kind: "plumb" as const, bar, per: "plan" as const, fromPli: 10, toPli: 10 }))])[0];
    expect(r?.reactions.get("b")?.yLb).toBeCloseTo(1500, 4);
    expect(r?.at("ab", 120).m).toBeCloseTo((-10 * 120 ** 2) / 8, 3);
  });
  it("a triangle with a load at its peak", () => {
    const nodes = [{ id: "a", x: 0, y: 0 }, { id: "p", x: 48, y: 36 }, { id: "b", x: 96, y: 0 }];
    const bars = [["a", "p"], ["p", "b"], ["a", "b"]].map(([f = "", t = ""]) => ({ id: f + t, from: f, to: t, ea: 1e7, ei: 1e6 }));
    const [r] = solvePlaneFrame(nodes, bars, held, [[{ kind: "node", node: "p", xLb: 0, yLb: -600 }]]);
    // 300 lb each side on a 3-4-5 slope: 500 along the rafter and 400 in the tie.
    expect(r?.at("ap", 10).n).toBeCloseTo(-500, 1);
    expect(r?.at("ab", 10).n).toBeCloseTo(400, 1);
  });
  it("a frame that can move is refused", () => {
    const nodes = [{ id: "a", x: 0, y: 0 }, { id: "c", x: 0, y: 50 }, { id: "d", x: 80, y: 50 }, { id: "b", x: 80, y: 0 }];
    const bars = [["a", "c"], ["c", "d"], ["d", "b"], ["a", "b"]].map(([f = "", t = ""]) => ({ id: f + t, from: f, to: t, ea: 1e7, ei: 1e6 }));
    expect(() => solvePlaneFrame(nodes, bars, held, [[]])).toThrow(PlaneFrameError);
  });
});

describe("a rafter pair at a ridge board", () => {
  const plain = { overhangs_ft: [0, 0], loads: [{ on: "plan", case: "D", psf: 40 }] } as const;
  it("the tie pulls w(2a)²/(8r)", () => {
    // 40 psf at 16 in. is 53.33 plf: 53.33 x 24²/(8 x 8) = 480 lb.
    const r = run(pair({ ...plain, overhangs_ft: [0, 0], loads: [...plain.loads] }));
    expect(r.r?.tie?.pullLb).toBeCloseTo(480, 3);
    // Along the rafter at the seat: 480 cos + 640 sin, slope 8:12.
    const l = Math.hypot(12, 8);
    expect(r.r?.members[0]?.compressionLb).toBeCloseTo((480 * 12 + 640 * 8) / l, 3);
    // And wa²/8 between the wall and the peak.
    expect((r.r?.members[0]?.momentLbIn ?? 0) / 12).toBeCloseTo((40 * (4 / 3) * 144) / 8, 1);
  });
  it("agrees with struct.rafter_ties on uneven runs, a raised tie and ties on every other pair", () => {
    const f = rafterTieForces(rafterTiesSchema.parse({ runs_ft: [10, 14], ridge_above_plate_in: 96, tie_above_plate_in: 24, rafter_spacing_in: 16, every: 2, down_psf: [40, 30], load_source: "test" }));
    const r = run(pair({ runs_ft: [10, 14], overhangs_ft: [0, 0], loads: [{ on: "plan", case: "D", psf: 40, side: "a" }, { on: "plan", case: "D", psf: 30, side: "b" }] }, { above_plate_in: 24, every: 2 }));
    expect(r.r?.tie?.pullLb).toBeCloseTo(f.tieLb, 3);
    expect(r.r?.walls.map((w) => w.downLb)).toEqual([expect.closeTo(f.reactionsLb[0], 3), expect.closeTo(f.reactionsLb[1], 3)]);
    expect(Math.max(...(r.r?.members.map((m) => m.momentLbIn / 12) ?? []))).toBeCloseTo(f.rafterMomentLbFt, 0);
  });
  it("an overhang eases the tie only when chosen", () => {
    const loads = [...plain.loads];
    const without = run(pair({ overhangs_ft: [2, 2], loads }));
    const counted = run(pair({ overhangs_ft: [2, 2], loads, overhang_relief: "counted" }));
    expect(without.r?.tie?.pullLb).toBeCloseTo(480, 3);
    // T r = w (a² - o²)/2: 53.33 x (144 - 4)/2/8 = 466.7.
    expect(counted.r?.tie?.pullLb).toBeCloseTo(466.67, 1);
    // The wall gets the overhang either way: 53.33 x 14.
    expect(without.r?.walls[0]?.downLb).toBeCloseTo(746.67, 1);
  });
  it("lifted, the rafters pull apart at the peak, and the collar tie takes it", () => {
    const loads = [{ on: "plan", case: "D", psf: -10 }] as WoodSlopedMemberInput["loads"];
    const r = run(pair({ overhangs_ft: [0, 0], loads }));
    // D alone at -10 psf: 13.33 x 144/2/8 = 120 lb at the peak. The collar is at 72 of 96 in. on every other pair.
    expect(r.r?.tie).toEqual({ pullLb: 0, pushLb: expect.closeTo(120, 3) });
    expect(r.r?.collarPullLb).toBeCloseTo((120 * 96 * 2) / 72, 3);
    const none = run({ ...EX, overhangs_ft: [0, 0], loads, peak: { kind: "ridge_board", tie: board.tie } });
    expect(none).toMatchObject({ status: "incomplete", errors: expect.stringMatching(/collar tie or ridge strap/) });
  });
  it("a collar tie never stands in for the rafter tie", () => {
    expect(run({ ...EX, peak: { kind: "ridge_board", collar: board.collar } }).status).toBe("incomplete");
  });
  it("nothing passes with the tie's connection missing, or its Ft", () => {
    expect(run(pair({}, { connection: undefined }))).toMatchObject({ status: "incomplete", errors: expect.stringMatching(/connection to the rafter/) });
    expect(run(pair({}, { ft_psi: undefined, ft_source: undefined })).errors).toMatch(/State ft_psi/);
    expect(run(EX).status).toBe("passes");
  });
});

describe("one sloped member", () => {
  const one = (o: Partial<WoodSlopedMemberInput>): WoodSlopedMemberInput => ({ ...EX, runs_ft: [12], overhangs_ft: [0], peak: { kind: "ridge_beam", sideways_held_at: "wall" }, ...o });
  it("held up at the peak by a ridge beam: no push on the wall, and V sin along the slope", () => {
    const r = run(one({ loads: [{ on: "plan", case: "D", psf: 40 }] }));
    expect(r.r?.walls[0]?.sidewaysLb).toBeCloseTo(0, 3);
    expect(r.r?.members[0]?.compressionLb).toBeCloseTo((320 * 8) / Math.hypot(12, 8), 3);
  });
  it("a hip's load from its jacks grows toward the peak", () => {
    const r = run(one({ loads: [{ on: "line", case: "D", wall_plf: 0, peak_plf: 200 }] }));
    // 200 x 12²/(9√3) = 1,847.5 lb-ft; a third of 1,200 lb at the wall.
    expect((r.r?.members[0]?.momentLbIn ?? 0) / 12).toBeCloseTo(1847.5, 0);
    expect(r.r?.walls[0]?.downLb).toBeCloseTo(400, 3);
  });
  it("a stated push goes into the member and the wall", () => {
    const r = run(one({ loads: [{ on: "plan", case: "D", psf: 40 }], peak: { kind: "stated_push", push: [{ case: "D", lb: 500 }], source: "test" } }));
    expect(r.r?.walls[0]?.sidewaysLb).toBeCloseTo(500, 3);
    expect(r.r?.members[0]?.compressionLb ?? 0).toBeGreaterThan(500 * (12 / Math.hypot(12, 8)));
  });
  it("cites the 2024 NDS when that is the project's", () => {
    const text = JSON.stringify(run({ ...EX, nds: { edition: "2024", source_reference: "test record" } }).out);
    expect(text).toContain("NDS 2024 3.9.2");
    expect(text).not.toContain("NDS 2018 ");
  });
});
