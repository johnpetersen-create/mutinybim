/**
 * @jest-environment node
 *
 * A flexible diaphragm that runs past its outer line, worked by hand: the end span and its overhang are one beam with
 * an overhang, so the outer line takes the overhang's force and its moment and the next line in is relieved. Checked
 * against the reactions, the moment at the supports, zero moment at each free edge, force and moment equilibrium, a
 * tapered plan where the chord governs away from the peak moment, and the plain and rigid cases, which must not move.
 */
import { diaphragmMoment, solveStoryCase, type DiaphragmShape, type StoryCaseInput, type StoryLine } from "@permitzip/bim-pack-structural";

const KN = 1000; // N
const KNM = 1e6; // N·mm
const B = 10_000; // the diaphragm's depth along the lines, mm
const rect = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const xLine = (id: string, y: number, stiffness = 1): StoryLine => ({ id, dir: "x", position: y, stiffness });
const yLine = (id: string, x: number, stiffness = 1): StoryLine => ({ id, dir: "y", position: x, stiffness });

/** Force in x spread over the plan, lines across y: the span runs along y. 1 kN per metre of span over a 10 m depth. */
function flexible(y0: number, y1: number, lines: readonly StoryLine[], extra: Partial<StoryCaseInput> = {}) {
  const shape: DiaphragmShape = { outline: rect(0, y0, B, y1), holes: [] };
  const input: StoryCaseInput = { diaphragmId: "D", shape, distribution: "flexible", lines, stated: { dir: "x", force: (1 * KN * (y1 - y0)) / 1000 }, accidentalMoment: 0, points: [], ...extra };
  const r = solveStoryCase(input);
  return { input, r, M: diaphragmMoment(input, r.lineForces, "x") };
}

/** Σ of the loads' moments about y = 0 less the lines', N·mm: zero when the line forces are in moment equilibrium. */
function momentResidual(input: StoryCaseInput, forces: ReadonlyMap<string, number>, y0: number, y1: number) {
  const total = input.stated?.force ?? 0;
  const loads = total * ((y0 + y1) / 2) + input.points.reduce((s, p) => s + p.force * p.position, 0);
  const lines = input.lines.filter((l) => l.dir === "x").reduce((s, l) => s + (forces.get(l.id) ?? 0) * l.position, 0);
  return loads - lines;
}

describe("a flexible diaphragm with an overhang", () => {
  it("right overhang: 8 m span, 1 m past B, 1 kN/m: reactions 3.9375 and 5.0625 kN, not 4 and 5", () => {
    const { r, M } = flexible(0, 9_000, [xLine("A", 0), xLine("B", 8_000)]);
    // R_B = 9 kN · 4.5 m / 8 m = 5.0625 kN; R_A = 9 − 5.0625 = 3.9375 kN.
    expect((r.lineForces.get("A") ?? 0) / KN).toBeCloseTo(3.9375, 9);
    expect((r.lineForces.get("B") ?? 0) / KN).toBeCloseTo(5.0625, 9);
    // At B: w·a²/2 = 1 · 1² / 2 = 0.5 kN·m hogging, the other sign from the span's sagging.
    expect(M(8_000) / KNM).toBeCloseTo(0.5, 6);
    expect(Math.sign(M(8_000))).toBe(-Math.sign(M(4_000)));
    // The free edge and the far support carry none.
    expect(Math.abs(M(9_000)) / KNM).toBeLessThan(1e-9);
    expect(Math.abs(M(0)) / KNM).toBeLessThan(1e-9);
  });

  it("right overhang: the span's peak is where its shear is zero, 3.9375 m from A, and the overhang's at B", () => {
    const { r } = flexible(0, 9_000, [xLine("A", 0), xLine("B", 8_000)]);
    const span = r.spans.find((s) => s.from === "A" && s.to === "B");
    const over = r.spans.find((s) => s.from === "B" && s.to === null);
    if (!span || !over) throw new Error("spans missing");
    // M = R_A²/(2w) = 3.9375² / 2 = 7.751953 kN·m at x = R_A / w = 3.9375 m.
    expect(span.peakMoment / KNM).toBeCloseTo(3.9375 ** 2 / 2, 4);
    expect(Math.abs(span.peakAt - 3_937.5)).toBeLessThan(1);
    expect(span.chord / KN).toBeCloseTo(3.9375 ** 2 / 2 / (B / 1000), 4);
    // The overhang's greatest moment is at its support (within half a millimetre of it), not at the free edge.
    expect(over.peakMoment / KNM).toBeGreaterThanOrEqual(0.5 * (999.5 / 1000) ** 2);
    expect(over.peakMoment / KNM).toBeLessThanOrEqual(0.5 + 1e-12);
    expect(over.peakAt - 8_000).toBeLessThan(1);
  });

  it("mirrored left overhang: the same numbers the other way round", () => {
    const { r, M } = flexible(-1_000, 8_000, [xLine("A", 0), xLine("B", 8_000)]);
    expect((r.lineForces.get("A") ?? 0) / KN).toBeCloseTo(5.0625, 9);
    expect((r.lineForces.get("B") ?? 0) / KN).toBeCloseTo(3.9375, 9);
    expect(M(0) / KNM).toBeCloseTo(0.5, 6);
    expect(Math.abs(M(-1_000)) / KNM).toBeLessThan(1e-9);
    // The old reactions left 0.5 kN·m at the far support, where nothing is past it to hold it.
    expect(Math.abs(M(8_000)) / KNM).toBeLessThan(1e-9);
    const span = r.spans.find((s) => s.from === "A" && s.to === "B");
    if (!span) throw new Error("span missing");
    expect(Math.abs(span.peakAt - (8_000 - 3_937.5))).toBeLessThan(1);
    expect(span.peakMoment / KNM).toBeCloseTo(3.9375 ** 2 / 2, 4);
  });

  it("an overhang each side: zero moment at both free edges, w·a²/2 at both lines, wL²/8 − wa²/2 at mid-span", () => {
    const { r, M } = flexible(-1_000, 9_000, [xLine("A", 0), xLine("B", 8_000)]);
    expect((r.lineForces.get("A") ?? 0) / KN).toBeCloseTo(5, 9);
    expect((r.lineForces.get("B") ?? 0) / KN).toBeCloseTo(5, 9);
    for (const edge of [-1_000, 9_000]) expect(Math.abs(M(edge)) / KNM).toBeLessThan(1e-9);
    for (const line of [0, 8_000]) expect(M(line) / KNM).toBeCloseTo(0.5, 6);
    expect(Math.abs(M(4_000)) / KNM).toBeCloseTo(8 - 0.5, 6);
  });

  it("is in force and moment equilibrium, with an interior line and a point load just past the outer line", () => {
    const P = 3 * KN;
    const points = [{ dir: "x" as const, position: 12_100, force: P, from: "line Q, storey above" }];
    const lines = [xLine("A", 0), xLine("B", 6_000), xLine("C", 12_000)];
    const { input, r, M } = flexible(0, 14_000, lines, { points });
    const sum = [...r.lineForces.values()].reduce((s, f) => s + f, 0);
    expect(sum / KN).toBeCloseTo((14 * KN + P) / KN, 9);
    expect(Math.abs(momentResidual(input, r.lineForces, 0, 14_000)) / KNM).toBeLessThan(1e-6);
    expect(r.resisted.x / KN).toBeCloseTo(r.applied.x / KN, 9);
    expect(r.resisted.moment / KNM).toBeCloseTo(r.applied.moment / KNM, 6);
    // Hand: the end span B–C carries the 2 m overhang (2 kN at 13 m) and P at 12.1 m. About B (6 m):
    // R_C = (6 kN · 3 m + 2 kN · 7 m + 3 kN · 6.1 m) / 6 m = 8.3833 kN; R_B gets the rest of that span's 11 kN, plus 3 kN from A–B.
    expect((r.lineForces.get("C") ?? 0) / KN).toBeCloseTo((6 * 3 + 2 * 7 + 3 * 6.1) / 6, 9);
    expect((r.lineForces.get("B") ?? 0) / KN).toBeCloseTo(3 + (11 - (6 * 3 + 2 * 7 + 3 * 6.1) / 6), 9);
    expect((r.lineForces.get("A") ?? 0) / KN).toBeCloseTo(3, 9);
    expect(Math.abs(M(14_000)) / KNM).toBeLessThan(1e-9);
  });

  it("refuses one line that the load is not centred on, and says why", () => {
    const { r } = flexible(0, 9_000, [xLine("A", 0)]);
    expect(r.lineForces.get("A")).toBe(0);
    expect(r.spans.filter((s) => s.dir === "x")).toHaveLength(0);
    const u = r.unresolved.find((x) => x.dir === "x");
    expect(u?.force).toBeCloseTo(9 * KN, 6);
    expect(u?.why).toMatch(/only line A holds it in x/);
  });

  it("takes one line the load is centred on: nothing is left to turn it", () => {
    const { r, M } = flexible(0, 9_000, [xLine("A", 4_500)]);
    expect((r.lineForces.get("A") ?? 0) / KN).toBeCloseTo(9, 9);
    expect(r.unresolved).toHaveLength(0);
    expect(Math.abs(M(9_000)) / KNM).toBeLessThan(1e-9);
    expect(M(4_500) / KNM).toBeCloseTo(4.5 ** 2 / 2, 6);
  });
});

describe("a tapered flexible diaphragm", () => {
  // In plan the depth along the lines narrows from 12 m at A (y = 0) to 4 m at B (y = 10 m); the force is spread over
  // the area, so the load per metre of span follows the depth. Worked independently of the engine: w(y) = q·d(y).
  const L = 10_000, D0 = 12_000, D1 = 4_000, F = 40 * KN;
  const depth = (y: number) => D0 + ((D1 - D0) * y) / L;
  const q = F / (((D0 + D1) / 2) * L);
  // ∫0^y w = q(D0·y + k·y²/2), ∫0^y w·t = q(D0·y²/2 + k·y³/3), k = (D1 − D0)/L.
  const k = (D1 - D0) / L;
  const W = (y: number) => q * (D0 * y + (k * y * y) / 2);
  const Wt = (y: number) => q * ((D0 * y * y) / 2 + (k * y ** 3) / 3);
  const RB = Wt(L) / L, RA = W(L) - RB;
  const hand = (y: number) => RA * y - (y * W(y) - Wt(y)); // the sagging moment, positive
  let best = { chord: 0, at: 0 }, peak = { m: 0, at: 0 };
  for (let i = 1; i < 200_000; i++) {
    const y = (L * i) / 200_000;
    const m = hand(y);
    if (m > peak.m) peak = { m, at: y };
    if (m / depth(y) > best.chord) best = { chord: m / depth(y), at: y };
  }
  const outline = [{ x: 0, y: 0 }, { x: D0, y: 0 }, { x: D1, y: L }, { x: 0, y: L }];
  const input: StoryCaseInput = { diaphragmId: "T", shape: { outline, holes: [] }, distribution: "flexible", lines: [xLine("A", 0), xLine("B", L)], stated: { dir: "x", force: F }, accidentalMoment: 0, points: [] };
  const r = solveStoryCase(input);

  it("gives the lines the lever-rule reactions of the tapered load", () => {
    expect((r.lineForces.get("A") ?? 0) / RA).toBeCloseTo(1, 9);
    expect((r.lineForces.get("B") ?? 0) / RB).toBeCloseTo(1, 9);
  });

  it("finds the governing chord, M/d, where the depth narrows, away from the peak moment", () => {
    const span = r.spans.find((s) => s.from === "A" && s.to === "B");
    if (!span) throw new Error("span missing");
    expect(span.peakMoment / peak.m).toBeCloseTo(1, 5);
    expect(Math.abs(span.peakAt - peak.at)).toBeLessThan(5);
    // The chord governs well past the peak moment; at the peak it would be under-read.
    expect(best.at - peak.at).toBeGreaterThan(1_000);
    expect(span.chord / best.chord).toBeGreaterThan(0.9995);
    expect(span.chord / best.chord).toBeLessThanOrEqual(1 + 1e-9);
    // By hand the governing M/d is 6.6% above M/d at the peak moment.
    expect(best.chord / (peak.m / depth(peak.at))).toBeGreaterThan(1.06);
    expect(span.chord).toBeGreaterThan((peak.m / depth(peak.at)) * 1.06);
  });

  it("with an overhang past the narrow end: zero moment at the free edge, and in equilibrium", () => {
    const c = 2_000;
    const longer = [{ x: 0, y: 0 }, { x: D0, y: 0 }, { x: D0 + (k * (L + c)), y: L + c }, { x: 0, y: L + c }];
    const over: StoryCaseInput = { ...input, shape: { outline: longer, holes: [] } };
    const ro = solveStoryCase(over);
    const M = diaphragmMoment(over, ro.lineForces, "x");
    expect(Math.abs(M(L + c)) / KNM).toBeLessThan(1e-6);
    expect(ro.resisted.moment / KNM).toBeCloseTo(ro.applied.moment / KNM, 4);
    expect(ro.resisted.x / KN).toBeCloseTo(F / KN, 9);
    const hog = M(L);
    // At B: the overhang's own load about B, by hand on its trapezoid (depths 4 m and 2.4 m over 2 m).
    const dB = D1, dE = D0 + k * (L + c), qo = F / (((D0 + dE) / 2) * (L + c));
    const area = ((dB + dE) / 2) * c, arm = (c * (dB + 2 * dE)) / (3 * (dB + dE));
    expect(Math.abs(hog) / (qo * area * arm)).toBeCloseTo(1, 6);
  });
});

describe("cases without an overhang do not move", () => {
  it("a simple span: F/2 each and FL/8 at mid-span", () => {
    const { r, M } = flexible(0, 8_000, [xLine("A", 0), xLine("B", 8_000)]);
    expect((r.lineForces.get("A") ?? 0) / KN).toBeCloseTo(4, 9);
    expect((r.lineForces.get("B") ?? 0) / KN).toBeCloseTo(4, 9);
    expect(Math.abs(M(4_000)) / KNM).toBeCloseTo((8 * 8) / 8, 6);
    expect(r.findings.filter((f) => f.code === "diaphragm-cantilever")).toHaveLength(0);
  });

  it("an edge within the slack of its line is the line's edge: no cantilever is reported", () => {
    const { r } = flexible(-35, 8_035, [xLine("A", 0), xLine("B", 8_000)]);
    expect((r.lineForces.get("A") ?? 0) / KN).toBeCloseTo(8.07 / 2, 9);
    expect(r.findings.filter((f) => f.code === "diaphragm-cantilever")).toHaveLength(0);
  });

  it("includes a point outside the outer lines only in the rigid moment", () => {
    const lines = [xLine("A", 1000), xLine("B", 9000), yLine("C", 1000), yLine("D", 9000)];
    const load: Partial<StoryCaseInput> = { stated: null, points: [{ dir: "x", position: 0, force: KN, from: "beam" }] };
    const rigid = flexible(0, 10_000, lines, { ...load, distribution: "rigid" });
    // A cut 0.5 m from the edge sees the applied 1 kN, 0.5 kN·m, and no x line: the first is at 1 m. C and D run past it:
    // the load is 5 m off centre, so each takes 5·4/(4·4²) = 0.3125 kN, a couple of 2.5 kN·m over 10 m, 0.125 of it here.
    expect(rigid.M(500) / KNM).toBeCloseTo(0.5 - 0.125, 9);
    expect(flexible(0, 10_000, lines, load).M(500)).toBe(0);
  });

  it("rigid: a centred load splits by stiffness, and accidental torsion by k·r/J", () => {
    const Lr = 8_000, Br = 6_000, F = 10 * KN, Mt = 4 * KNM;
    const lines = [xLine("S", 0), xLine("N", Lr), yLine("W", 0), yLine("E", Br)];
    const input: StoryCaseInput = { diaphragmId: "R", shape: { outline: rect(0, 0, Br, Lr), holes: [] }, distribution: "rigid", lines, stated: { dir: "x", force: F }, accidentalMoment: Mt, points: [] };
    const r = solveStoryCase(input);
    // J = Σ k r² = 2·(4 m)² + 2·(3 m)² = 50 m² (k = 1); each x line takes Mt·4/50 about the centre, each y line Mt·3/50.
    const J = 2 * (Lr / 2) ** 2 + 2 * (Br / 2) ** 2;
    const tx = (Mt * (Lr / 2)) / J, ty = (Mt * (Br / 2)) / J;
    expect((r.lineForces.get("S") ?? 0) / KN).toBeCloseTo((F / 2 + tx) / KN, 9);
    expect((r.lineForces.get("N") ?? 0) / KN).toBeCloseTo((F / 2 - tx) / KN, 9);
    expect(Math.abs(r.lineForces.get("W") ?? 0) / KN).toBeCloseTo(ty / KN, 9);
    expect(Math.abs(r.lineForces.get("E") ?? 0) / KN).toBeCloseTo(ty / KN, 9);
    expect(r.resisted.moment / KNM).toBeCloseTo(r.applied.moment / KNM, 6);
  });
});
