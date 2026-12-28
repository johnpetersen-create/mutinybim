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
});
