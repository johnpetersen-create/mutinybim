/**
 * @jest-environment node
 *
 * Phase 6 closeout, worked by hand: overturning about the inset chord centroids with a stabilizing dead load, and the
 * diaphragm chord force where it governs (at a point load between samples, at a support with a cantilever beyond it,
 * and where the diaphragm's depth narrows away from the peak moment). Also the plan test that ties a line to the
 * diaphragm it holds up.
 */
import { lineUnder, segmentOverturning, solveStoryCase, type DiaphragmShape, type LateralSegment } from "@permitzip/bim-pack-structural";

const LB = 4.4482216152605;
const FT = 304.8;
const rect = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

describe("segment overturning about the inset chords", () => {
  // An 8 ft by 8 ft segment, 1000 lb at its top, 100 plf of dead load factored by 0.6, chords 3 in. in from each end.
  const base = { shear: 1000 * LB, heightMm: 8 * FT, lengthMm: 8 * FT, dead: { force: 800 * LB, moment: 800 * LB * 4 * FT }, deadFactor: 0.6 };

  it("takes the resisting moment about the compression chord: R = f·w·b·(b/2 − e)", () => {
    const r = segmentOverturning({ ...base, offsetMm: 3 * 25.4 });
    if (!r.ok) throw new Error(r.why);
    // In lb and ft: M = 1000·8 = 8000; R = 0.6·100·8·(4 − 0.25) = 1800; d = 8 − 0.5 = 7.5.
    expect(r.moment / LB / FT).toBeCloseTo(8000, 6);
    expect(r.resisting / LB / FT).toBeCloseTo(1800, 6);
    expect(r.arm / FT).toBeCloseTo(7.5, 9);
    // T = (8000 − 1800) / 7.5 = 826.67 lb. About the wall's end instead (R = 1920) it would be 810.67 lb: unconservative.
    expect(r.tension / LB).toBeCloseTo(6200 / 7.5, 6);
    // C = 8000 / 7.5 + half of 0.6·800: the vertical forces add up, C − T = 480 lb, the factored dead load.
    expect(r.compression / LB).toBeCloseTo(8000 / 7.5 + 240, 6);
    expect((r.compression - r.tension) / LB).toBeCloseTo(480, 6);
  });

  it("with no offset is the familiar (V·h − f·w·b²/2) / b", () => {
    const r = segmentOverturning({ ...base, offsetMm: 0 });
    if (!r.ok) throw new Error(r.why);
    expect(r.resisting / LB / FT).toBeCloseTo((0.6 * 100 * 64) / 2, 6);
    expect(r.tension / LB).toBeCloseTo((8000 - 1920) / 8, 6);
  });

  it("a dead load that outweighs the overturning leaves no tension, and both chords compressed", () => {
    const r = segmentOverturning({ ...base, offsetMm: 6 * 25.4, dead: { force: 8000 * LB, moment: 8000 * LB * 4 * FT } });
    if (!r.ok) throw new Error(r.why);
    // R = 0.6·1000·8·(4 − 0.5) = 16800 > 8000.
    expect(r.resisting / LB / FT).toBeCloseTo(16800, 6);
    expect(r.tension).toBe(0);
    // 0.6·8000/2 = 2400 lb on each chord, 8000/7 = 1142.86 more on one and less on the other.
    expect(r.compression / LB).toBeCloseTo(2400 + 8000 / 7, 6);
    expect((r.deadAt[0] - r.couple) / LB).toBeCloseTo(2400 - 8000 / 7, 6);
  });

  it("refuses an offset that leaves no arm", () => {
    const r = segmentOverturning({ ...base, lengthMm: 10 * 25.4, offsetMm: 5 * 25.4 });
    expect(r.ok).toBe(false);
  });
});

describe("diaphragm chord force where it governs", () => {
  const lines = (L: number) => [{ id: "A", dir: "x" as const, position: 0, stiffness: 1 }, { id: "B", dir: "x" as const, position: L, stiffness: 1 }];

  it("peaks at a point load between the sampling stations: M = P·a·(L − a)/L", () => {
    // 10 m between lines, a line from above lands 3.337 m from A (not on one of the 48 slices); 6 m deep.
    const L = 10_000, B = 6_000, a = 3_337, P = 10_000;
    const shape: DiaphragmShape = { outline: rect(0, 0, B, L), holes: [] };
    const r = solveStoryCase({ diaphragmId: "D", shape, distribution: "flexible", lines: lines(L), stated: null, accidentalMoment: 0, points: [{ dir: "x", position: a, force: P, from: "line above" }] });
    const [span] = r.spans;
    if (!span) throw new Error("no span");
    const M = (P * a * (L - a)) / L;
    expect(span.peakMoment / M).toBeCloseTo(1, 9);
    expect(span.peakAt).toBeCloseTo(a, 0);
    expect(span.chord / (M / B)).toBeCloseTo(1, 9);
  });

  it("peaks at the support of a cantilever: M = w·c²/2 there, not a slice past it", () => {
    // Lines at 0 and 8 m, the diaphragm 1 m past B; 20 kN over it.
    const L = 8_000, c = 1_000, B = 6_000, F = 20_000;
    const shape: DiaphragmShape = { outline: rect(0, 0, B, L + c), holes: [] };
    const r = solveStoryCase({ diaphragmId: "D", shape, distribution: "flexible", lines: lines(L), stated: { dir: "x", force: F }, accidentalMoment: 0, points: [] });
    const w = F / (L + c);
    const want = (w * c * c) / 2;
    const over = r.spans.find((s) => s.c0 === L);
    if (!over) throw new Error("no cantilever span");
    // The station half a millimetre inside the support: (999.5/1000)² of it. A slice in (1 − 1/48)² would be 4% low.
    expect(over.peakMoment / want).toBeGreaterThan(0.998);
    expect(over.peakMoment / want).toBeLessThanOrEqual(1 + 1e-9);
    expect(over.chord / (want / B)).toBeGreaterThan(0.998);
  });

  it("governs where the depth narrows, not at the peak moment", () => {
    // An L: 6 m deep for the first 4 m from A, 3 m deep for the last 4 m to B; 50 kN over its area.
    const L = 8_000, B = 6_000, F = 50_000;
    const shape: DiaphragmShape = { outline: [{ x: 0, y: 0 }, { x: B, y: 0 }, { x: B, y: L / 2 }, { x: B / 2, y: L / 2 }, { x: B / 2, y: L }, { x: 0, y: L }], holes: [] };
    const r = solveStoryCase({ diaphragmId: "D", shape, distribution: "flexible", lines: lines(L), stated: { dir: "x", force: F }, accidentalMoment: 0, points: [] });
    const q = F / ((3 * B * L) / 4);
    // By hand: R_A = 7/16·qBL, zero shear at 7L/16 where M = 49/512·qBL² (chord over 6 m: 49/512·qL²); at L/2,
    // M = 48/512·qBL² over only 3 m: chord 96/512·qL², nearly twice.
    expect(r.lineForces.get("A") ?? NaN).toBeCloseTo((7 / 16) * q * B * L, 3);
    const span = r.spans.find((s) => s.from === "A" && s.to === "B");
    if (!span) throw new Error("no span");
    expect(span.peakMoment / ((49 / 512) * q * B * L * L)).toBeCloseTo(1, 6);
    expect(span.peakAt / L).toBeCloseTo(7 / 16, 4);
    expect(span.chord / ((96 / 512) * q * L * L)).toBeCloseTo(1, 3);
    expect(span.at / L).toBeCloseTo(1 / 2, 3);
    expect(span.depth).toBeCloseTo(B / 2, 3);
  });
});

describe("a line holds up only a diaphragm it is under in plan", () => {
  const seg = (t0: number, t1: number): LateralSegment => ({
    id: "s", lineId: "L", wallId: "w", typeId: "T", a: { x: t0, y: 0 }, b: { x: t1, y: 0 }, t0, t1, lengthMm: t1 - t0, effectiveMm: t1 - t0, heightMm: 2400,
    baseZ: 0, topZ: 2400, aspect: 2400 / (t1 - t0), counted: true, share: 1, why: null, dead: { force: 0, moment: 0 }, base: [],
  });
  const line = (position: number) => ({ dir: "x" as const, position, segments: [seg(0, 6000)] });

  it("counts a wall at the slab's edge, and not one clear of it", () => {
    const slab = { shape: { outline: rect(0, 0, 6000, 8000), holes: [] } };
    expect(lineUnder(line(70), slab)).toBeCloseTo(6000, 3);
    // Its centreline 70 mm past the edge: still the edge's line.
    expect(lineUnder(line(-70), slab)).toBeGreaterThan(5000);
    // A floor two metres away holds none of it.
    expect(lineUnder(line(-2000), slab)).toBe(0);
  });

  it("not one under a slot cut through the floor along it", () => {
    const slab = { shape: { outline: rect(-500, -500, 6500, 8000), holes: [rect(-300, 1700, 6300, 2300)] } };
    expect(lineUnder(line(2000), slab)).toBe(0);
    // Under a hole over part of it: only the rest is under the floor.
    const part = { shape: { outline: rect(-500, -500, 6500, 8000), holes: [rect(2000, 1700, 6300, 2300)] } };
    expect(lineUnder(line(2000), part)).toBeCloseTo(2000 + 25, 3);
  });
});
