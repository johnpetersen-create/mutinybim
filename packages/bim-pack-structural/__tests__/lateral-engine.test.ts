// SPDX-License-Identifier: Apache-2.0
import { collectorAlong, extentAlong, fullHeightPieces, segmentOverturning, solveStoryCase, type StoryLine } from "../src/lateral";

/**
 * The lateral engine against independently worked examples. Coordinates in mm (1 ft = 304.8 mm); forces in lb (the
 * engine is statics: any one force unit gives the same answers in it).
 */

const FT = 304.8;
const rect = (w: number, d: number) => ({ outline: [{ x: 0, y: 0 }, { x: w * FT, y: 0 }, { x: w * FT, y: d * FT }, { x: 0, y: d * FT }], holes: [] });
const xLine = (id: string, yFt: number, kFt = 10): StoryLine => ({ id, dir: "x", position: yFt * FT, stiffness: kFt * FT });
const yLine = (id: string, xFt: number, kFt = 10): StoryLine => ({ id, dir: "y", position: xFt * FT, stiffness: kFt * FT });

describe("lateral engine", () => {
  it("shares a flexible diaphragm's force between its lines as simple spans, with the chord and unit shear", () => {
    // 40 ft x 30 ft, 6000 lb in x: q = 6000 / 1200 ft² = 5 psf. Lines A (y 0), C (y 10 ft), B (y 30 ft).
    // Span A-C: 400 ft² = 2000 lb, half each. Span C-B: 800 ft² = 4000 lb, half each. A 1000, C 3000, B 2000.
    const r = solveStoryCase({ diaphragmId: "R", shape: rect(40, 30), distribution: "flexible", lines: [xLine("A", 0), xLine("C", 10), xLine("B", 30)], stated: { dir: "x", force: 6000 }, accidentalMoment: 0, points: [] });
    expect(r.lineForces.get("A")).toBeCloseTo(1000, 6);
    expect(r.lineForces.get("C")).toBeCloseTo(3000, 6);
    expect(r.lineForces.get("B")).toBeCloseTo(2000, 6);
    expect(r.resisted.x).toBeCloseTo(6000, 6);
    expect(r.unresolved).toEqual([]);
    // Unit shear at C: 3000 lb over 40 ft = 75 plf.
    expect(r.unitShear.get("C")! * FT).toBeCloseTo(75, 6);
    // Span C-B: w = 5 psf x 40 ft = 200 plf, L = 20 ft, M = wL²/8 = 10,000 lb-ft; chord = M / 40 ft = 250 lb.
    const cb = r.spans.find((s) => s.from === "C" && s.to === "B")!;
    expect(cb.moment / FT).toBeCloseTo(10_000, 0);
    expect(cb.chord).toBeCloseTo(250, 1);
    expect(cb.at / FT).toBeCloseTo(20, 1);
  });

  it("gives a line above to the lines below by the lever rule, and refuses one past the outer line", () => {
    // Nothing stated at this floor; 1200 lb from a line above at y = 20 ft, between A (0) and B (30): A 400, B 800.
    const lines = [xLine("A", 0), xLine("B", 30)];
    const r = solveStoryCase({ diaphragmId: "F", shape: rect(40, 30), distribution: "flexible", lines, stated: null, accidentalMoment: 0, points: [{ dir: "x", position: 20 * FT, force: 1200, from: "line U above" }] });
    expect(r.lineForces.get("A")).toBeCloseTo(400, 6);
    expect(r.lineForces.get("B")).toBeCloseTo(800, 6);
    const past = solveStoryCase({ diaphragmId: "F", shape: rect(40, 36), distribution: "flexible", lines, stated: null, accidentalMoment: 0, points: [{ dir: "x", position: 34 * FT, force: 1200, from: "line U above" }] });
    expect(past.unresolved).toEqual([expect.objectContaining({ force: 1200, why: expect.stringContaining("cantilevered diaphragm") })]);
    expect(past.lineForces.get("B")).toBe(0);
    // Area past the outer line is an overhang of the end span, reported: 6 ft of 36 ft past B.
    const cant = solveStoryCase({ diaphragmId: "F", shape: rect(40, 36), distribution: "flexible", lines, stated: { dir: "x", force: 3600 }, accidentalMoment: 0, points: [] });
    // q = 3600 / 1440 = 2.5 psf. Span: 1200 ft² = 3000 lb at 15 ft; past B: 240 ft² = 600 lb at 33 ft. About A:
    // B = (3000·15 + 600·33) / 30 = 2160, A = 3600 − 2160 = 1440. (Giving the 600 lb to B alone, A 1500 and B 2100,
    // balances the force but leaves 600·3 = 1800 lb·ft unheld.)
    expect(cant.lineForces.get("A")).toBeCloseTo(1440, 6);
    expect(cant.lineForces.get("B")).toBeCloseTo(2160, 6);
    expect(cant.findings).toEqual([expect.objectContaining({ code: "diaphragm-cantilever" })]);
  });

  it("shares a rigid diaphragm's force by stiffness and adds the torsion from its offset from the centre of rigidity", () => {
    // 40 ft x 30 ft, 6000 lb in x at the centroid (y 15 ft). x lines A (y 0, k 20) and B (y 30, k 10); y lines 1 (x 0) and 2 (x 40), k 10.
    // Centre of rigidity y = (20·0 + 10·30)/30 = 10 ft; e = 5 ft; T = 30,000 lb-ft clockwise.
    // Direct: A 4000, B 2000. J = 20·10² + 10·20² + 10·20² + 10·20² = 14,000. Torsion: A -20·10·T/J = -428.57, B +428.57, 1 +428.57, 2 -428.57.
    const lines = [xLine("A", 0, 20), xLine("B", 30, 10), yLine("1", 0), yLine("2", 40)];
    const r = solveStoryCase({ diaphragmId: "R", shape: rect(40, 30), distribution: "rigid", lines, stated: { dir: "x", force: 6000 }, accidentalMoment: 0, points: [] });
    expect(r.rigidity?.y! / FT).toBeCloseTo(10, 6);
    expect(r.rigidity?.x! / FT).toBeCloseTo(20, 6);
    expect(r.lineForces.get("A")).toBeCloseTo(4000 - 3000 / 7, 4);
    expect(r.lineForces.get("B")).toBeCloseTo(2000 + 3000 / 7, 4);
    expect(r.lineForces.get("1")).toBeCloseTo(3000 / 7, 4);
    expect(r.lineForces.get("2")).toBeCloseTo(-3000 / 7, 4);
    // Equilibrium: the x lines take the force, the y lines' couple nets to nothing, and the moments balance.
    expect(r.resisted.x).toBeCloseTo(6000, 6);
    expect(r.resisted.y).toBeCloseTo(0, 6);
    expect(r.resisted.moment).toBeCloseTo(r.applied.moment, 3);
    // Accidental torsion: 5% of 30 ft = 1.5 ft more eccentricity, added as a moment of 6000 x 1.5 ft clockwise: e = 6.5 ft.
    // A: 4000 - 20·10·(6000·6.5)/14000 = 4000 - 557.14.
    const acc = solveStoryCase({ diaphragmId: "R", shape: rect(40, 30), distribution: "rigid", lines, stated: { dir: "x", force: 6000 }, accidentalMoment: -6000 * 1.5 * FT, points: [] });
    expect(acc.lineForces.get("A")).toBeCloseTo(4000 - (200 * 6000 * 6.5) / 14_000, 3);
    expect(acc.resisted.moment).toBeCloseTo(acc.applied.moment, 3);
  });

  it.each([5000, 50000])("keeps a rigid %i mm square in equilibrium at either scale", (width) => {
    const side = width / FT;
    const lines = [xLine("A", 0), xLine("B", side), yLine("1", 0), yLine("2", side)];
    // Centred load shares equally. The four equal springs each contribute
    // one quarter of the extra moment at an arm of half the side.
    const input = { diaphragmId: "R", shape: rect(side, side), distribution: "rigid", stated: { dir: "x", force: 6000 }, accidentalMoment: 600 * width, points: [] } as const;
    const r = solveStoryCase({ ...input, lines });
    expect(r.unresolved).toEqual([]);
    expect(r.lineForces.get("A")).toBeCloseTo(3300, 6);
    expect(r.lineForces.get("B")).toBeCloseTo(2700, 6);
    expect(r.lineForces.get("1")).toBeCloseTo(-300, 6);
    expect(r.lineForces.get("2")).toBeCloseTo(300, 6);
    expect(r.resisted.moment).toBeCloseTo(input.accidentalMoment, 3);
    const concurrent = [xLine("A", 0), xLine("B", 0), yLine("1", side), yLine("2", side)];
    expect(solveStoryCase({ ...input, lines: concurrent }).unresolved).toHaveLength(1);
  });

  it("refuses a rigid diaphragm its lines can't hold", () => {
    const r = solveStoryCase({ diaphragmId: "R", shape: rect(40, 30), distribution: "rigid", lines: [xLine("A", 0), xLine("B", 30)], stated: { dir: "x", force: 6000 }, accidentalMoment: 0, points: [] });
    expect(r.unresolved).toEqual([expect.objectContaining({ force: 6000, why: expect.stringContaining("can't hold it") })]);
    expect(r.lineForces.get("A")).toBe(0);
  });

  it("works a collector from the diaphragm's extent and the segments' lengths", () => {
    // 3000 lb into a 40 ft line, one 10 ft segment at its start: 75 plf in, all out over 0-10 ft. At 10 ft: 750 in, 3000 out: 2250 lb in the strut.
    expect(collectorAlong(3000, [[0, 40 * FT]], [{ t0: 0, t1: 10 * FT, share: 1 }])).toEqual({ force: expect.closeTo(2250, 6), at: 10 * FT });
    // Two 10 ft segments at the ends, half each: greatest at 10 ft in (750 - 1500 = -750) and at 30 ft (2250 - 1500 = 750).
    expect(collectorAlong(3000, [[0, 40 * FT]], [{ t0: 0, t1: 10 * FT, share: 0.5 }, { t0: 30 * FT, t1: 40 * FT, share: 0.5 }])?.force).toBeCloseTo(750, 6);
    expect(collectorAlong(3000, [[0, 10 * FT], [20 * FT, 40 * FT]], [{ t0: 0, t1: 10 * FT, share: 1 }])).toEqual({ force: 2000, at: 10 * FT });
    // Two pieces with a 10 ft gap: 1,000 comes in along the first, the wall takes 3,000, so the strut brings 2,000 across.
    expect(collectorAlong(3000, [], [{ t0: 0, t1: 10 * FT, share: 1 }])).toBeNull();
  });

  it("works a segment's overturning with the stated dead load factor", () => {
    // 2000 lb on an 8 ft x 8 ft segment, 100 plf dead at 0.6: M = 16,000; resisting = 0.6·100·8·4 = 1920; T = 14,080 / 8 = 1760; C = 2000 + 0.6·800/2 = 2240.
    const r = segmentOverturning({ shear: 2000, heightMm: 8 * FT, lengthMm: 8 * FT, offsetMm: 0, dead: { force: 800, moment: 800 * 4 * FT }, deadFactor: 0.6 });
    expect(r.ok && r.tension).toBeCloseTo(1760, 6);
    expect(r.ok && r.compression).toBeCloseTo(2240, 6);
    // Hold-downs 3 in. in from each end: arm 7.5 ft.
    const off = segmentOverturning({ shear: 2000, heightMm: 8 * FT, lengthMm: 8 * FT, offsetMm: 76.2, dead: { force: 0, moment: 0 }, deadFactor: 0 });
    expect(off.ok && off.tension).toBeCloseTo(16_000 / 7.5, 6);
    expect(segmentOverturning({ shear: 1, heightMm: 1, lengthMm: 100, offsetMm: 60, dead: { force: 0, moment: 0 }, deadFactor: 0 })).toEqual({ ok: false, why: expect.stringContaining("no arm") });
  });

  it("cuts a wall into full-height pieces between its openings, and reads a diaphragm's extent past a hole", () => {
    // 20 ft wall, a 3 ft door at 4-7 ft and a window at 12-16 ft.
    expect(fullHeightPieces(20 * FT, [{ u0: 4 * FT, u1: 7 * FT }, { u0: 12 * FT, u1: 16 * FT }])).toEqual([{ s0: 0, s1: 4 * FT }, { s0: 7 * FT, s1: 12 * FT }, { s0: 16 * FT, s1: 20 * FT }]);
    const holed = { ...rect(40, 30), holes: [[{ x: 10 * FT, y: 10 * FT }, { x: 20 * FT, y: 10 * FT }, { x: 20 * FT, y: 20 * FT }, { x: 10 * FT, y: 20 * FT }]] };
    expect(extentAlong(holed, "x", 15 * FT)).toEqual([[0, 10 * FT], [20 * FT, 40 * FT]]);
    expect(extentAlong(holed, "x", 0)).toEqual([[0, 40 * FT]]);
  });
});
