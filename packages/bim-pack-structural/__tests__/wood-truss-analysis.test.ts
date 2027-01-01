import { runWoodTrussAnalysis, WOOD_TRUSS_ANALYSIS_EXAMPLE, type WoodTrussAnalysisInput, type WoodTrussAnalysisResult } from "../src/wood-engineering";

const base = WOOD_TRUSS_ANALYSIS_EXAMPLE;
const run = (o: Partial<WoodTrussAnalysisInput> = {}) => {
  const out = runWoodTrussAnalysis({ ...base, ...o });
  return { out, r: out.detail as WoodTrussAnalysisResult, status: out.values.find((v) => v.key === "status")?.value, errors: out.issues.filter((i) => i.severity === "error").map((i) => i.message).join("\n") };
};
const plates = (capacity_lb: number) => base.members.flatMap((m) => m.joints.map((joint) => ({ joint, member: m.id, capacity_lb, source: "SAMPLE plate maker" })));

describe("struct.wood_truss_analysis", () => {
  it("joint loads: the forces of a pinned truss by statics", () => {
    // 1,000 lb at D, E and F: 1,500 at each end. A: 1,500/sin = 3,354 in the chord and 3,000 in the tie.
    // D: N + W = 3,354 and (N - W) sin = 500, so N = 2,236 and W = 1,118. E: the post pulls 1,000.
    const { r } = run({ load_sets: [{ name: "Joints", loads: ["D", "E", "F"].map((joint) => ({ case: "D" as const, joint, down_lb: 1000 })) }] });
    const force = (id: string) => r.members.find((m) => m.id === id);
    expect(r.supports.map((s) => Math.round(s.downLb))).toEqual([1500, 1500]);
    // The chords run on through D and F and carry a little of the load by bending, up to 5%.
    const near = (got: number | undefined, want: number) => expect(Math.abs((got ?? 0) / want - 1)).toBeLessThan(0.05);
    near(force("TC1")?.compressionLb, 3354); near(force("BC")?.tensionLb, 3000);
    near(force("W1")?.compressionLb, 1118); near(force("W2")?.tensionLb, 1000);
  });
  it("reactions by case, the lift, and the sideways push of wind", () => {
    const { r } = run();
    const at = (set: string, joint: string, c: string) => r.reactions.find((x) => x.set === set && x.joint === joint && x.case === c);
    // Dead: (20 + 10) x 24 / 2 = 360. Snow 40 x 24 / 2 = 480. Wind square to both slopes: 45 x 24 / 2 = 540 up.
    expect(at("Balanced snow", "A", "D")?.downLb).toBeCloseTo(360, 4);
    expect(at("Balanced snow", "C", "S")?.downLb).toBeCloseTo(480, 4);
    expect(at("Wind lifting", "A", "W")?.downLb).toBeCloseTo(-540, 4);
    // 0.6D + 0.6W.
    expect(r.supports[0]?.upLb).toBeCloseTo(0.6 * 540 - 0.6 * 360, 4);
    // Wind on one slope only: its push is 45 x 72/12 = 270 sideways, all at the pin.
    const one = run({ load_sets: [{ name: "One side", loads: [{ case: "W", on: "TC1", per: "square", plf: 45 }] }] }).r;
    expect(Math.abs(one.reactions.find((x) => x.joint === "A")?.rightLb ?? 0)).toBeCloseTo(270, 3);
    expect(one.reactions.find((x) => x.joint === "C")?.rightLb).toBeCloseTo(0, 6);
  });
  it("never puts chord loads on a web or drops them from an empty group", () => {
    for (const role of ["top_chord", "bottom_chord"] as const) {
      const id = role + "s";
      const renamed = run({ members: base.members.map((m) => m.id === "W1" ? { ...m, id } : m) });
      expect(renamed.errors).toContain(id + " is reserved");
      expect(renamed.r).toBeNull();
      const empty = run({ members: base.members.filter((m) => m.role !== role) });
      expect(empty.errors).toContain(id + " isn't in the truss");
      expect(empty.r).toBeNull();
    }
    const { r } = run();
    const total = (c: string) => r.reactions.filter((x) => x.set === "Balanced snow" && x.case === c).reduce((sum, x) => sum + x.downLb, 0);
    expect(total("S")).toBeCloseTo(960, 4);
    expect(total("D")).toBeCloseTo(720, 4);
  });
  it("never passes without the plate maker's values", () => {
    const { status, errors, r } = run();
    expect(status).toBe("incomplete");
    expect(errors).toMatch(/Plates not checked at any joint/);
    expect(r.platesChecked).toBe(false);
    expect(run({ plates: plates(3000) }).status).toBe("passes");
    expect(run({ plates: plates(3000).slice(1) }).errors).toMatch(/Plates not checked at A\./);
    expect(run({ plates: plates(1000) }).status).toBe("fails");
  });
  it("bends the chords between joints", () => {
    const bent = run().r.members.find((m) => m.id === "TC1");
    // Two spans of 6 ft under D + S = 60 plf of plan: at most wL²/8 = 270 lb-ft.
    expect((bent?.momentLbIn ?? 0) / 12).toBeGreaterThan(150);
    expect((bent?.momentLbIn ?? 0) / 12).toBeLessThan(271);
  });
  it("refuses a truss that can move, or lumber with no tension value", () => {
    expect(run({ supports: [{ joint: "A", kind: "roller" }, { joint: "C", kind: "roller" }] }).errors).toMatch(/make one support a pin/);
    const { ft_psi: _f, ...chord } = base.lumber.chord as NonNullable<(typeof base.lumber)[string]>;
    expect(run({ plates: plates(3000), lumber: { ...base.lumber, chord } }).status).toBe("incomplete");
    expect(run({ members: base.members.map((m) => (m.id === "W1" ? { ...m, joints: ["D", "Z"] } : m)) }).errors).toMatch(/isn't a joint/);
  });
  it("a chord that runs through a joint: its plate takes what the webs bring across it, not only the change along it", () => {
    // 1,000 lb at D and F only: by statics W2 pulls and W1 and W3 push so that the three balance at B but for BC's own shear.
    const { r } = run();
    const at = (joint: string, member: string) => r.ends.find((e) => e.joint === joint && e.member === member)?.plateLb ?? 0;
    // A web's plate at D and the chord's there hold each other: the web is all that meets TC1.
    expect(at("D", "TC1")).toBeCloseTo(at("D", "W1"), 6);
    // At B the webs' sideways parts cancel. What is left stands across BC and was read as nothing.
    expect(at("B", "BC")).toBeGreaterThan(100);
    const bare = run({ plates: plates(3000).filter((p) => !(p.joint === "B" && p.member === "BC")) });
    expect(bare.errors).toMatch(/Plates not checked at B\./);
    // 100 plf under BC: a beam on three supports hands its middle one 5/4 wL if that doesn't move, 1,500 lb. The plate is near that.
    const heavy = run({ load_sets: [{ name: "Attic", loads: [{ case: "D", on: "BC", per: "plan", plf: 100 }] }] }).r.ends.find((e) => e.joint === "B" && e.member === "BC");
    expect(heavy?.plateLb).toBeGreaterThan(1300);
    expect(heavy?.plateLb).toBeLessThan(1510);
    expect(Math.max(heavy?.pullLb ?? 0, heavy?.pushLb ?? 0)).toBeLessThan(5);
  });
  it("at a heel the plate takes the top chord's whole force into the bottom chord", () => {
    const { r } = run({ load_sets: [{ name: "Joints", loads: ["D", "E", "F"].map((joint) => ({ case: "D" as const, joint, down_lb: 1000 })) }] });
    const heel = r.ends.filter((e) => e.joint === "A");
    // The reaction enters under the bottom chord: 3,354 lb crosses, where the chord itself pulls 3,000.
    for (const e of heel) expect(Math.abs(e.plateLb / 3354 - 1)).toBeLessThan(0.02);
  });
  it("adds cases that push opposite ways with their signs", () => {
    // Pins at both ends: dead load spreads them and wind lifting draws them in.
    const loads = [{ case: "D" as const, on: "top_chords", per: "plan" as const, plf: 30 }, { case: "W" as const, on: "top_chords", per: "plan" as const, plf: -60 }];
    const { r } = run({ supports: [{ joint: "A", kind: "pin" }, { joint: "C", kind: "pin" }], load_sets: [{ name: "Wind", loads }] });
    const push = (c: string) => r.reactions.find((x) => x.joint === "A" && x.case === c)?.rightLb ?? 0;
    expect(push("D") * push("W")).toBeLessThan(0);
    const [d, w] = [Math.abs(push("D")), Math.abs(push("W"))];
    // D alone, D + 0.6W and 0.6D + 0.6W: never D + 0.6W with both taken as adding.
    expect(r.supports[0]?.sidewaysLb).toBeCloseTo(Math.max(d, Math.abs(d - 0.6 * w), Math.abs(0.6 * d - 0.6 * w)), 6);
    expect(run({ supports: [...base.supports, { joint: "A", kind: "roller" }] }).errors).toMatch(/A is a support twice/);
  });
  it("lists the bracing the lumber's check counts on, with its force only where a share is stated", () => {
    // W1 is 80.5 in. long and held every 41 in.: one row.
    const row = run().r.restraints.find((x) => x.member === "W1");
    expect(row).toMatchObject({ rows: 1, unbracedIn: 41, forceLb: null, lengthIn: expect.closeTo(Math.hypot(72, 36), 6) });
    expect(run().out.issues.map((x) => x.message).join()).toMatch(/W1 is counted on as held sideways every 41 in.: 1 row of bracing/);
    const stated = run({ lateral_brace: { percent: 2, source: "SAMPLE" } }).r.restraints.find((x) => x.member === "W1");
    expect(stated?.forceLb).toBeCloseTo(0.02 * (row?.compressionLb ?? 0), 9);
    const short = run({ lumber: { ...base.lumber, web: { ...(base.lumber.web as NonNullable<(typeof base.lumber)[string]>), weak_axis: { unbraced_length_in: 81, ke: 1 } } } }).r;
    expect(short.restraints).toEqual([]);
  });
  it("counts bracing between every pair of joints on a continuous chord", () => {
    const members = base.members.map((m) => m.id === "TC1" ? { ...m, weak_axis: { unbraced_length_in: 41, ke: 1 } } : m);
    const row = run({ members }).r.restraints.find((x) => x.member === "TC1");
    // A-D and D-E each span 80.5 in. With support at D both panels need one more brace.
    expect(row).toMatchObject({ rows: 2, lengthIn: expect.closeTo(2 * Math.hypot(72, 36), 6) });
  });
  it("requires concurrent deflection cases and a single rating for each plate", () => {
    const deflection = [{ cases: ["S", "W"] as ("S" | "W")[], limit_over: 360, source: "SAMPLE" }];
    const split = run({ deflection, plates: plates(3000) });
    expect(split.status).toBe("incomplete");
    expect(split.errors).toMatch(/no load set has all those cases together/);
    expect(split.out.values.some((v) => v.key === "utilisation_deflection_1")).toBe(false);
    expect(run({ deflection: [{ cases: ["S", "S"], limit_over: 360, source: "SAMPLE" }] }).errors).toMatch(/each deflection load case once/);
    expect(run({ plates: [...plates(3000), ...plates(1).slice(0, 1)] }).errors).toMatch(/one plate capacity/);
  });
  it("compares the joints' sag with a stated limit, and never claims one that isn't", () => {
    const limit = (cases: ("D" | "S" | "L")[], limit_over = 360) => run({ plates: plates(3000), deflection: [{ cases, limit_over, source: "SAMPLE" }] });
    const u = (o: ReturnType<typeof run>) => o.out.values.find((v) => v.key === "utilisation_deflection_1")?.value as number;
    expect(limit(["S"]).status).toBe("passes");
    expect(u(limit(["D", "S"]))).toBeGreaterThan(u(limit(["S"])));
    expect(u(limit(["S"], 720)) / u(limit(["S"], 360))).toBeCloseTo(2, 1);
    expect(limit(["L"])).toMatchObject({ status: "incomplete", errors: expect.stringMatching(/no load set has L/) });
    expect(run({ plates: plates(3000) }).out.values.some((v) => v.key.startsWith("utilisation_deflection"))).toBe(false);
  });
});
