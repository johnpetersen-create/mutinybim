import { analyseBeam, BeamAnalysisError, largestBetween, sumResponses, type BeamGeometry, type BeamLoad } from "../src/wood-member/beam-analysis";
import { combinationName, combine, floorLiveReduction, loadCombinations, roofLiveReduction } from "../src/wood-member/load-combinations";

/** Every expected number here is worked by hand from statics or a closed-form solution, never from the code. */
const EI = 1e8;
const uniform = (w: number, from: number, to: number): BeamLoad => ({ kind: "line", fromIn: from, toIn: to, startPli: w, endPli: w });
const at = (...xs: number[]) => xs.map((atIn) => ({ atIn }));
const one = (g: BeamGeometry, ...loads: BeamLoad[]) => {
  const r = analyseBeam(g, [loads])[0];
  if (!r) throw new Error("no response");
  return r;
};

describe("beam analysis against closed forms", () => {
  test("simple span, uniform load: wL/2, wL²/8, 5wL⁴/384EI", () => {
    const [w, L] = [10, 120];
    const r = one({ lengthIn: L, ei: EI, supports: at(0, L) }, uniform(w, 0, L));
    expect(r.reactions[0]).toBeCloseTo(600, 6);
    expect(r.at(60).m).toBeCloseTo((w * L ** 2) / 8, 5);
    expect(r.at(60).y).toBeCloseTo((5 * w * L ** 4) / (384 * EI), 9);
  });

  test("two equal spans, uniform load: 3wL/8, 10wL/8, -wL²/8, 9wL²/128 at 3L/8", () => {
    const [w, L] = [10, 120];
    const r = one({ lengthIn: 2 * L, ei: EI, supports: at(0, L, 2 * L) }, uniform(w, 0, 2 * L));
    expect(r.reactions[0]).toBeCloseTo((3 * w * L) / 8, 5);
    expect(r.reactions[1]).toBeCloseTo((10 * w * L) / 8, 5);
    expect(r.at(L).m).toBeCloseTo((-w * L ** 2) / 8, 4);
    const peak = largestBetween((x) => r.at(x).m, 0, L);
    expect(peak.value).toBeCloseTo((9 * w * L ** 2) / 128, 4);
    expect(peak.x).toBeCloseTo((3 * L) / 8, 2);
    expect(r.at(L, -1).v).toBeCloseTo((-5 * w * L) / 8, 5);
    expect(r.at(L, 1).v).toBeCloseTo((5 * w * L) / 8, 5);
  });

  test("three equal spans, uniform load: 0.4wL, 1.1wL, -0.1wL²", () => {
    const [w, L] = [10, 100];
    const r = one({ lengthIn: 3 * L, ei: EI, supports: at(0, L, 2 * L, 3 * L) }, uniform(w, 0, 3 * L));
    expect(r.reactions.map((v) => v / (w * L))).toEqual([expect.closeTo(0.4, 6), expect.closeTo(1.1, 6), expect.closeTo(1.1, 6), expect.closeTo(0.4, 6)]);
    expect(r.at(L).m).toBeCloseTo(-0.1 * w * L ** 2, 4);
  });

  test("overhang with a tip load: the back support lifts, and the tip drops Pa²(L+a)/3EI", () => {
    const [P, L, a] = [500, 120, 40];
    const r = one({ lengthIn: L + a, ei: EI, supports: at(0, L) }, { kind: "point", atIn: L + a, lb: P });
    expect(r.reactions[0]).toBeCloseTo((-P * a) / L, 6);
    expect(r.reactions[1]).toBeCloseTo((P * (L + a)) / L, 6);
    expect(r.at(L).m).toBeCloseTo(-P * a, 5);
    expect(r.at(L + a).y).toBeCloseTo((P * a ** 2 * (L + a)) / (3 * EI), 8);
    // The back span bows up: PaL²/(9√3 EI) at L/√3.
    const up = largestBetween((x) => -r.at(x).y, 0, L);
    expect(up.value).toBeCloseTo((P * a * L ** 2) / (9 * Math.sqrt(3) * EI), 8);
    expect(up.x).toBeCloseTo(L / Math.sqrt(3), 2);
  });

  test("built-in cantilever, triangular load wo at the root: moment woL²/6, tip woL⁴/30EI", () => {
    const [w, L] = [12, 60];
    const r = one({ lengthIn: L, ei: EI, supports: [{ atIn: 0, fixed: true }] }, { kind: "line", fromIn: 0, toIn: L, startPli: w, endPli: 0 });
    expect(r.reactions[0]).toBeCloseTo((w * L) / 2, 6);
    expect(r.fixedMoments[0]).toBeCloseTo((-w * L ** 2) / 6, 5);
    expect(r.at(L).y).toBeCloseTo((w * L ** 4) / (30 * EI), 9);
    expect(r.at(L).m).toBeCloseTo(0, 5);
  });

  test("a moment at mid-span: reactions M/L, a jump of M", () => {
    const r = one({ lengthIn: 100, ei: EI, supports: at(0, 100) }, { kind: "moment", atIn: 50, lbIn: 1000 });
    expect(r.reactions[0]).toBeCloseTo(-10, 6);
    expect(r.reactions[1]).toBeCloseTo(10, 6);
    expect(r.at(50, -1).m).toBeCloseTo(-500, 5);
    expect(r.at(50, 1).m).toBeCloseTo(500, 5);
  });

  test("shear deformation: adds wL²/8GA on a simple span and leaves its statics alone", () => {
    const [w, L, ga] = [10, 120, 2e5];
    const r = one({ lengthIn: L, ei: EI, ga, supports: at(0, L) }, uniform(w, 0, L));
    expect(r.at(60).y).toBeCloseTo((5 * w * L ** 4) / (384 * EI) + (w * L ** 2) / (8 * ga), 8);
    expect(r.reactions[0]).toBeCloseTo(600, 6);
    // A partial, sloping load makes unsymmetrical elements: simple-span statics must still hold exactly.
    const t = one({ lengthIn: L, ei: EI, ga, supports: at(0, L) }, { kind: "line", fromIn: 30, toIn: 90, startPli: 0, endPli: 20 });
    expect(t.reactions[1]).toBeCloseTo((600 * 70) / 120, 5);
  });

  test("a centre support on a spring takes R = (5wL⁴/384EI)/(L³/48EI + 1/k)", () => {
    const [w, L, k] = [10, 240, 4000];
    const r = one({ lengthIn: L, ei: EI, supports: [{ atIn: 0 }, { atIn: L / 2, stiffness: k }, { atIn: L }] }, uniform(w, 0, L));
    const expected = ((5 * w * L ** 4) / (384 * EI)) / (L ** 3 / (48 * EI) + 1 / k);
    expect(r.reactions[1]).toBeCloseTo(expected, 5);
    expect(r.at(L / 2).y).toBeCloseTo(expected / k, 8);
  });

  test("superposed responses equal one run, and vertical and moment equilibrium close", () => {
    const g: BeamGeometry = { lengthIn: 400, ei: EI, supports: at(30, 170, 340) };
    const loads: BeamLoad[] = [uniform(5, 0, 400), { kind: "point", atIn: 100, lb: 700 }, { kind: "line", fromIn: 200, toIn: 380, startPli: 3, endPli: 9 }];
    const parts = analyseBeam(g, loads.map((l) => [l]));
    const sum = sumResponses(parts.map((p) => [1, p] as const));
    const whole = one(g, ...loads);
    for (const x of [0, 50, 170, 260, 400]) for (const k of ["m", "v", "y"] as const) expect(sum.at(x)[k]).toBeCloseTo(whole.at(x)[k], 4);
    const total = 2000 + 700 + 180 * 6;
    expect(whole.reactions.reduce((a, b) => a + b, 0)).toBeCloseTo(total, 5);
    const lineMoment = 180 * 3 * 290 + ((180 * 6) / 2) * (200 + 120);
    const turning = whole.reactions.reduce((s, r, i) => s + r * (g.supports[i]?.atIn ?? 0), 0);
    expect(turning).toBeCloseTo(2000 * 200 + 700 * 100 + lineMoment, 3);
    expect(whole.at(400).m).toBeCloseTo(0, 3);
  });

  test("a beam that can move is refused", () => {
    expect(() => one({ lengthIn: 100, ei: EI, supports: at(50) }, uniform(1, 0, 100))).toThrow(BeamAnalysisError);
    expect(() => one({ lengthIn: 100, ei: EI, supports: at(0, 120) }, uniform(1, 0, 100))).toThrow(/off the beam/);
    expect(() => one({ lengthIn: 100, ei: EI, supports: at(0, 100) }, { kind: "point", atIn: 130, lb: 1 })).toThrow(/off the beam/);
  });
});

describe("load combinations", () => {
  const names = (o: Parameters<typeof loadCombinations>[0]) => loadCombinations(o).map((c) => c.name);

  test("ASD, 7-16: gravity only, with the duration of the shortest load", () => {
    const c = loadCombinations({ method: "ASD", edition: "2016", present: ["D", "L", "S"] });
    expect(c.map((x) => [x.name, x.cd])).toEqual([["D", 0.9], ["D + L", 1], ["D + S", 1.15], ["D + 0.75L + 0.75S", 1.15]]);
  });

  test("7-22 snow is at strength level, so its factors drop", () => {
    expect(names({ method: "ASD", edition: "2022", present: ["D", "L", "S"] })).toEqual(["D", "D + L", "D + 0.7S", "D + 0.75L + 0.525S"]);
    expect(names({ method: "LRFD", edition: "2022", present: ["D", "S"] })).toEqual(["1.4D", "1.2D + 0.3S", "1.2D + S"]);
    expect(names({ method: "LRFD", edition: "2016", present: ["D", "S"] })).toEqual(["1.4D", "1.2D + 0.5S", "1.2D + 1.6S"]);
  });

  test("roof live and snow never act together", () => {
    for (const method of ["ASD", "LRFD"] as const) {
      for (const c of loadCombinations({ method, edition: "2016", present: ["D", "L", "Lr", "S", "W"] })) expect(c.factors.Lr !== undefined && c.factors.S !== undefined).toBe(false);
    }
  });

  test("wind that lifts keeps its sign against 0.6D", () => {
    const c = loadCombinations({ method: "ASD", edition: "2016", present: ["D", "W"] });
    const up = c.find((x) => x.name === "0.6D + 0.6W");
    expect(up?.cd).toBe(1.6);
    expect(combine(up?.factors ?? {}, { D: 1000, W: -1500 })).toBeCloseTo(-300, 9);
  });

  test("the horizontal seismic effect is tried both ways, the vertical one adds and relieves", () => {
    expect(names({ method: "ASD", edition: "2016", present: ["D", "Ev", "Eh"] })).toEqual(["D", "D + 0.7Ev + 0.7Eh", "D + 0.7Ev - 0.7Eh", "D + 0.525Ev + 0.525Eh", "D + 0.525Ev - 0.525Eh", "0.6D - 0.7Ev + 0.7Eh", "0.6D - 0.7Ev - 0.7Eh"]);
  });

  test("LRFD time effect factors", () => {
    const by = Object.fromEntries(loadCombinations({ method: "LRFD", edition: "2016", present: ["D", "L", "W"], storageLive: true }).map((c) => [c.name, c.lambda]));
    expect(by).toMatchObject({ "1.4D": 0.6, "1.2D + 1.6L": 0.7, "1.2D + L": 0.8, "1.2D + L + W": 1, "0.9D + W": 1 });
  });

  test("no term is written twice, and a missing case leaves no trace", () => {
    expect(combinationName({ D: 0.6, W: -0.6 })).toBe("0.6D - 0.6W");
    const all = names({ method: "ASD", edition: "2016", present: ["D"] });
    expect(all).toEqual(["D"]);
  });

  test("live load reduction at and past its limits", () => {
    const f = (tributaryFt2: number, floors = 1, loPsf = 40) => floorLiveReduction({ loPsf, kll: 2, tributaryFt2, floors, allowed: true });
    expect(f(199).factor).toBe(1);
    expect(f(200).factor).toBeCloseTo(1, 9);
    expect(f(450).factor).toBeCloseTo(0.75, 9);
    expect(f(4000).factor).toBe(0.5);
    expect(f(20000, 2).factor).toBe(0.4);
    expect(f(900, 1, 125).factor).toBe(1);
    expect(roofLiveReduction({ loPsf: 20, tributaryFt2: 400, rise: 6 })).toEqual({ r1: expect.closeTo(0.8, 9), r2: expect.closeTo(0.9, 9), reducedPsf: expect.closeTo(14.4, 9) });
    expect(roofLiveReduction({ loPsf: 20, tributaryFt2: 900, rise: 12 }).reducedPsf).toBe(12);
  });
});
