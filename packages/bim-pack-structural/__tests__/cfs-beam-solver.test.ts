/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { placeLoads } from "../src/cfs/cfs-spans";
import { addBeams, solveBeam, solveBeams, solveFrame, type BeamPoint } from "../src/cfs/plane-frame";

/** The same beam by the plane frame, which shares no arithmetic with the beam solver: movement, turn and reaction at every node. */
function byFrame(breaks: number[], supports: number[], w: number[], points: BeamPoint[], ei: number) {
  const xs = [...new Set([...breaks, ...supports, ...points.map((p) => p.at)])].sort((a, b) => a - b);
  const r = solveFrame(
    xs.map((x) => ({ x, y: 0, fixed: [x === supports[0], supports.includes(x), false] as const })),
    xs.slice(1).map((x, i) => ({ from: i, to: i + 1, ea: ei, ei, w: -(w[breaks.findIndex((b, n) => (x + xs[i]!) / 2 > b && (x + xs[i]!) / 2 < breaks[n + 1]!)] ?? 0) })),
    points.map((p) => ({ node: xs.indexOf(p.at), fy: -p.load })),
  );
  return r && { xs, r };
}

const beams = [
  { name: "one span", breaks: [0, 144], supports: [0, 144], w: [0.03], points: [{ at: 50, load: 1.2 }] },
  { name: "three unequal spans", breaks: [0, 120, 300, 390], supports: [0, 120, 300, 390], w: [0.02, 0, 0.05], points: [{ at: 200, load: 0.8 }, { at: 390, load: 2 }] },
  { name: "overhangs at both ends", breaks: [0, 36, 180, 240], supports: [36, 180], w: [0.04, 0.01, -0.02], points: [{ at: 0, load: 0.5 }] },
];

describe("a beam on supports", () => {
  it.each(beams)("moves, bends and bears as the plane frame says: $name", ({ breaks, supports, w, points }) => {
    const ei = 31_000;
    const beam = solveBeam(breaks, supports, w, points, ei)!;
    const { xs, r } = byFrame(breaks, supports, w, points, ei)!;
    beam.reactions.forEach((v, i) => expect(v).toBeCloseTo(r.reactions[xs.indexOf(supports[i]!)]![1], 9));
    xs.slice(0, -1).forEach((_, i) => {
      const [a, b] = [beam.stations[i * 41]!, beam.stations[i * 41 + 40]!];
      expect([a.moment, a.shear, -a.sag, b.moment, b.shear, -b.sag]).toEqual([-r.ends[i]!.m1, r.ends[i]!.v1, r.moves[i]![1], r.ends[i]!.m2, -r.ends[i]!.v2, r.moves[i + 1]![1]].map((v) => expect.closeTo(v, 8)));
    });
  });

  it("gives the textbook answers: wL^2/8 and 5wL^4/384EI on one span, and a middle reaction of 1.25wL on two", () => {
    const [w, L, ei] = [0.02, 160, 29_500 * 6];
    const one = solveBeam([0, L], [0, L], [w], [], ei)!;
    expect(Math.max(...one.stations.map((s) => s.moment))).toBeCloseTo((w * L * L) / 8, 9);
    expect(Math.max(...one.stations.map((s) => s.sag))).toBeCloseTo((5 * w * L ** 4) / (384 * ei), 9);
    expect(solveBeam([0, L, 2 * L], [0, L, 2 * L], [w, w], [], ei)!.reactions[1]).toBeCloseTo(1.25 * w * L, 9);
  });

  it("is refused when nothing stops it turning over", () => {
    expect(solveBeam([0, 100], [50], [0.01], [], 1000)).toBeNull();
    expect(solveBeam([0, 100], [], [0.01], [], 1000)).toBeNull();
  });
});

describe("live load on any spans", () => {
  it("adds the spans' own answers up to what each placing gives when it is solved by itself", () => {
    const [breaks, ei] = [[0, 120, 300, 390, 480], 5000];
    const placed = placeLoads(breaks, breaks, { steadyPlf: 40, patternPlf: 90, points: [{ atFt: 5, loadLb: 300 }], patternPoints: [{ atFt: 12, loadLb: 700 }, { atFt: 30, loadLb: 200 }] }, ei, 1);
    expect(placed).toHaveLength(16);
    placed.forEach((r, bits) => {
      const on = (n: number) => (bits >> n) & 1;
      const alone = byFrame(breaks, breaks, [0, 1, 2, 3].map((n) => (40 + 90 * on(n)) / 12000), [{ at: 60, load: 0.3 }, { at: 144, load: 0.7 * on(1) }, { at: 360, load: 0.2 * on(2) }], ei)!;
      r.reactions.forEach((v, i) => expect(v).toBeCloseTo(alone.r.reactions[alone.xs.indexOf(breaks[i]!)]![1], 9));
    });
  });

  it("solves a span with no live load once", () => {
    expect(placeLoads([0, 100, 200], [0, 100, 200], { steadyPlf: 10, patternPlf: 0, points: [], patternPoints: [{ atFt: 4, loadLb: 50 }] }, 1, 1)).toHaveLength(2);
  });

  it("adds cases only place by place", () => {
    const both = solveBeams([0, 100], [0, 100], [{ w: [0.1], points: [] }, { w: [0], points: [{ at: 40, load: 3 }] }], 900)!;
    const sum = addBeams(both, [0, 100]);
    const whole = solveBeam([0, 100], [0, 100], [0.1], [{ at: 40, load: 3 }], 900)!;
    sum.stations.forEach((s, i) => { expect(s.moment).toBeCloseTo(whole.stations[i]!.moment, 9); expect(s.sag).toBeCloseTo(whole.stations[i]!.sag, 9); });
  });
});
