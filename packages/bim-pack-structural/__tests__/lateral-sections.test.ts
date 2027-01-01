/**
 * @jest-environment node
 *
 * A diaphragm's shear at every section and not only at its lines, and its chord force with the lines across it, each
 * worked by hand from statics. In lb and ft, turned to mm for the engine.
 */
import { diaphragmMoment, diaphragmOpenings, diaphragmShear, diaphragmShearAt, solveStoryCase, type StoryCaseInput, type StoryLine } from "@permitzip/bim-pack-structural";

const FT = 304.8;
const rect = (x0: number, y0: number, x1: number, y1: number) => ([[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as const).map(([x, y]) => ({ x: x * FT, y: y * FT }));
const line = (dir: "x" | "y", id: string, ft: number, stiffness = 1): StoryLine => ({ id, dir, position: ft * FT, stiffness });
const at = (ft: number, force: number): StoryCaseInput["points"][number] => ({ dir: "x", position: ft * FT, force, from: "above" });
const story = (x: Partial<StoryCaseInput> & Pick<StoryCaseInput, "shape" | "lines">, lb = 0): StoryCaseInput => ({ diaphragmId: "D", distribution: "flexible", stated: lb ? { dir: "x", force: lb } : null, accidentalMoment: 0, points: [], ...x });
const plf = (v: number) => v * FT;
const inX = (input: StoryCaseInput) => {
  const r = solveStoryCase(input);
  return { r, cut: r.sections.find((s) => s.dir === "x")!, line: plf(Math.max(...input.lines.filter((l) => l.dir === "x").map((l) => r.unitShear.get(l.id)!))), M: diaphragmMoment(input, r.lineForces, "x"), V: diaphragmShearAt(input, r.lineForces, "x") };
};

describe("against struct.diaphragm_shear, where both apply: a rectangle on two lines", () => {
  it.each([[0, 0], [10, 5], [30, 0]])("gives its reactions, shear and chord force with %i and %i ft past the lines", (a, b) => {
    // 400 plf on a 60 ft span, 30 ft deep.
    const calc = diaphragmShear({ w_plf: 400, span_ft: 60, depth_ft: 30, left_overhang_ft: a, right_overhang_ft: b });
    const { r, cut } = inX(story({ shape: { outline: rect(0, 0, 30, 60 + a + b), holes: [] }, lines: [line("x", "A", a), line("x", "B", 60 + a)] }, 400 * (60 + a + b)));
    const ends = calc.supportActions ?? { left: calc.endReactionKip, right: calc.endReactionKip };
    expect([r.lineForces.get("A"), r.lineForces.get("B")]).toEqual([ends.left, ends.right].map((k) => expect.closeTo(k * 1000, 3)));
    expect(Math.abs(plf(cut.unitShear) / calc.unitShearPlf - 1)).toBeLessThan(1e-3);
    expect(Math.abs(Math.max(...r.spans.map((s) => s.chord)) / (calc.chordForceKip * 1000) - 1)).toBeLessThan(1e-3);
  });
});

describe("a diaphragm's shear between its lines", () => {
  it("a neck: 10,250 lb over 20 ft, where the lines show no more than 279 plf", () => {
    // 60 ft square, 20 ft deep from y 5 to 20 ft: 3,000 sq ft at 10 psf, centred at 33.5 ft. B = 30,000 x 33.5 / 60 = 16,750, A = 13,250.
    const outline = ([[0, 0], [60, 0], [60, 5], [20, 5], [20, 20], [60, 20], [60, 60], [0, 60]] as const).map(([x, y]) => ({ x: x * FT, y: y * FT }));
    const { cut, line: most } = inX(story({ shape: { outline, holes: [] }, lines: [line("x", "A", 0), line("x", "B", 60)] }, 30_000));
    expect(most).toBeCloseTo(16_750 / 60, 1);
    // Just past y = 5: 13,250 - 10 x 60 x 5 = 10,250 lb.
    expect([cut.shear, cut.depth / FT, cut.at / FT]).toEqual([expect.closeTo(10_250, -1), expect.closeTo(20, 6), expect.closeTo(5, 1)]);
    expect(plf(cut.unitShear)).toBeCloseTo(512.5, 0);
  });

  it("a load from above between the lines of a rigid floor: 10,000 lb over 30 ft, twice what any line takes", () => {
    const lines = [...[0, 10, 40, 50].map((y) => line("x", `X${y}`, y)), line("y", "1", 0), line("y", "2", 30)];
    const { cut, line: most } = inX(story({ shape: { outline: rect(0, 0, 30, 50), holes: [] }, distribution: "rigid", lines, points: [at(25, 20_000)] }));
    expect(most).toBeCloseTo(5_000 / 30, 6);
    expect(plf(cut.unitShear)).toBeCloseTo(10_000 / 30, 6);
  });

  it("two lines on one gridline: the edge takes both", () => {
    const { cut, line: most } = inX(story({ shape: { outline: rect(0, 0, 40, 30), holes: [] }, lines: [line("x", "A1", 0), line("x", "A2", 0), line("x", "B", 30)], points: [at(0.01, 6_000)] }));
    expect(plf(cut.unitShear)).toBeLessThanOrEqual(most * 2);
    // The load alone, spread: 12,000 lb gives 6,000 to the gridline, 3,000 to each line.
    const even = inX(story({ shape: { outline: rect(0, 0, 40, 30), holes: [] }, lines: [line("x", "A1", 0), line("x", "A2", 0), line("x", "B", 30)] }, 12_000));
    expect(plf(even.r.unitShear.get("A1")!)).toBeCloseTo(75, 6);
    expect(plf(even.cut.unitShear)).toBeCloseTo(150, 1);
  });

  it("a plain rectangle needs no more than at its lines, and a section through an opening is left to the opening", () => {
    const lines = [line("x", "A", 0), line("x", "B", 40)];
    const plain = inX(story({ shape: { outline: rect(0, 0, 30, 40), holes: [] }, lines }, 12_000));
    expect(plf(plain.cut.unitShear)).toBeLessThanOrEqual(plain.line);
    // 20 of the 30 ft open from y 2 to 6: the strip is worked harder than any whole section.
    const input = story({ shape: { outline: rect(0, 0, 30, 40), holes: [rect(5, 2, 25, 6)] }, lines }, 11_200);
    const cut = inX(input);
    expect(cut.cut.depth / FT).toBeCloseTo(30, 6);
    expect(diaphragmOpenings(input, cut.r.lineForces, "x")[0]!.shear).toBeGreaterThan(2 * cut.cut.unitShear);
  });
});

describe("a rigid diaphragm's chords with the lines across it", () => {
  it("lines of unlike stiffness: the moment still closes, at wL²/8 over the depth", () => {
    // 60 ft deep, 40 ft across, 500 plf: A and B share unequally, and the cross lines' couple makes up the rest.
    const lines = [line("x", "A", 0, 8), line("x", "B", 40, 12), line("y", "1", 0, 20), line("y", "2", 60, 20)];
    const { r, M } = inX(story({ shape: { outline: rect(0, 0, 60, 40), holes: [] }, distribution: "rigid", lines }, 20_000));
    expect(r.lineForces.get("A")).not.toBeCloseTo(10_000, -2);
    expect(Math.abs(M(40 * FT))).toBeLessThan(1);
    expect(r.spans.find((s) => s.dir === "x")!.chord).toBeCloseTo((500 * 40 * 40) / 8 / 60, 1);
  });

  it("an open front: 2,500 lb at mid-depth, not 10,000 lb at the free edge", () => {
    // 20 ft deep, 40 ft out from one line, 250 plf. The side walls' couple, 200,000 lb-ft, comes in evenly over the 40 ft:
    // M(s) = 125 s² - 10,000 s + 5,000 s, greatest at 20 ft: 50,000 lb-ft.
    const lines = [line("x", "A", 0), line("y", "1", 0), line("y", "2", 20)];
    const { r, M, cut } = inX(story({ shape: { outline: rect(0, 0, 20, 40), holes: [] }, distribution: "rigid", lines }, 10_000));
    const span = r.spans.find((s) => s.dir === "x")!;
    expect(span.chord).toBeCloseTo(2_500, 0);
    expect(span.at / FT).toBeCloseTo(20, 0);
    expect(Math.abs(M(40 * FT))).toBeLessThan(1);
    // The couple adds nothing to the shear: 10,000 lb over 20 ft beside the line.
    expect(plf(cut.unitShear)).toBeCloseTo(500, 0);
  });

  it.each([1, -1])("accidental torsion, either way (%i): the force moved off centre, and the moment and the shear both close", (way) => {
    const lines = [line("x", "A", 0, 8), line("x", "B", 40, 12), line("y", "1", 0, 20), line("y", "2", 60, 20)];
    const input = story({ shape: { outline: rect(0, 0, 60, 40), holes: [] }, distribution: "rigid", lines, accidentalMoment: way * 20_000 * 2 * FT }, 20_000);
    const { M, V } = inX(input);
    expect(Math.abs(M(40 * FT))).toBeLessThan(1);
    expect(Math.abs(V(40 * FT + 1))).toBeLessThan(1e-3);
    // Shear is the slope of what the x forces alone do; half way up, the couple's own slope is all that is between them.
    expect(Math.sign(M(20 * FT))).toBe(-1);
  });
});

describe("rigid floor forces across the other cut", () => {
  it.each(["x", "y"] as const)("closes the transverse diagram with the %s load and both signs of torsion", (dir) => {
    const lines = [line("x", "A", 0, 8), line("x", "B", 40, 12), line("y", "1", 0, 20), line("y", "2", 60, 20)];
    for (const way of [-1, 0, 1]) {
      const input = story({ shape: { outline: rect(0, 0, 60, 40), holes: [] }, distribution: "rigid", lines,
        stated: { dir, force: 20_000 }, accidentalMoment: way * 20_000 * 2 * FT });
      const result = solveStoryCase(input);
      const other = dir === "x" ? "y" : "x";
      const M = diaphragmMoment(input, result.lineForces, other);
      const end = (other === "x" ? 40 : 60) * FT;
      // Parallel wall reactions and the applied force grow in the same proportion.
      // The transverse reactions make up the remaining couple at every cut.
      for (const s of [end / 3, end / 2, end]) expect(Math.abs(M(s))).toBeLessThan(1);
      expect(result.spans.filter((span) => span.dir === other)).toEqual([]);
    }
  });

  it("does not create a net end couple across an off-centre opening", () => {
    const lines = [line("x", "A", 0), line("x", "B", 40), line("y", "1", 0), line("y", "2", 60)];
    const input = story({ shape: { outline: rect(0, 0, 60, 40), holes: [rect(15, 6, 32, 13)] },
      distribution: "rigid", lines, accidentalMoment: -40_000 * FT }, 20_000);
    const result = solveStoryCase(input);
    expect(Math.abs(diaphragmMoment(input, result.lineForces, "y")(60 * FT))).toBeLessThan(1);
  });
});
