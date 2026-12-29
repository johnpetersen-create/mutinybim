// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { tiltedZ } from "@permitzip/bim-kernel";
import { offsetRing, signedAreaMm2, solvePool, type PoolBlock, type PoolShape, type PoolShapeInput } from "../src/pool-shape";

const M = 1000;
const rect = (w: number, d: number, x = 0, y = 0) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + d }, { x, y: y + d }];
const LEVEL: PoolShapeInput = { outline: rect(10 * M, 5 * M), depths: [{ alongMm: 0, depthMm: 1500 }], waterBelowMm: 150, features: [] };
const SLOPED: PoolShapeInput = {
  ...LEVEL, depthLine: { from: { x: 0, y: 0 }, to: { x: M, y: 0 } },
  depths: [{ alongMm: 0, depthMm: 1000 }, { alongMm: 3 * M, depthMm: 1000 }, { alongMm: 8 * M, depthMm: 2000 }, { alongMm: 10 * M, depthMm: 2000 }],
};
const STEPS = { kind: "steps", name: "Entry steps", side: 3, fromMm: 1500, lengthMm: 2000, treads: [{ runMm: 300, depthMm: 250 }, { runMm: 300, depthMm: 500 }, { runMm: 300, depthMm: 750 }] } as const;
const ok = (input: PoolShapeInput): PoolShape => { const s = solvePool(input); if ("refused" in s) throw new Error(s.refused); return s; };
const refused = (input: PoolShapeInput): string => { const s = solvePool(input); return "refused" in s ? s.refused : "drawn"; };
const m2 = (v: number | null) => (v ?? NaN) / 1e6, m3 = (v: number) => v / 1e9;

/** What the drawn blocks hold, from their corners alone. */
function blockVolumeMm3(blocks: readonly PoolBlock[]): number {
  let total = 0;
  for (const b of blocks) {
    const [o, ...rest] = b.outline;
    for (let i = 0; o && i < rest.length - 1; i++) {
      const t = [o, rest[i]!, rest[i + 1]!];
      total += Math.abs(signedAreaMm2(t)) * t.reduce((s, p) => s + tiltedZ(b.topMm, b.topTilt, p) - tiltedZ(b.bottomMm, b.bottomTilt, p), 0) / 3;
    }
  }
  return total;
}

describe("a floor that changes depth at a corner", () => {
  const DIAMOND = [{ x: 0, y: 2 * M }, { x: 5 * M, y: 0 }, { x: 10 * M, y: 2 * M }, { x: 5 * M, y: 4 * M }];
  const along = (...depths: readonly (readonly [number, number])[]): PoolShapeInput => ({ ...LEVEL, outline: DIAMOND, depthLine: { from: { x: 0, y: 0 }, to: { x: M, y: 0 } }, depths: depths.map(([a, d]) => ({ alongMm: a * M, depthMm: d * M })) });

  it("splits the break across a concave pool without drawing through the notch", () => {
    const outline = [[0, 0], [10, 0], [10, 2], [2, 2], [2, 4], [10, 4], [10, 6], [0, 6]]
      .map(([x, y]) => ({ x: x! * M, y: y! * M }));
    const shape = ok({ ...SLOPED, outline });
    expect(shape.breaks.map(({ a, b }) => [a.x, a.y, b.x, b.y])).toEqual([
      [3000, 0, 3000, 2000], [3000, 4000, 3000, 6000],
      [8000, 0, 8000, 2000], [8000, 4000, 8000, 6000],
    ]);
  });

  it("counts a break that runs through two vertices once", () => {
    // 1 m deep at 0 and 5 m, 2 m deep at 10 m: the 4 m break at x = 5 m goes from one corner to the other.
    const s = ok(along([0, 1], [5, 1], [10, 2]));
    expect(s.breaks).toHaveLength(1);
    expect(s.breaks[0]?.depthMm).toBe(1000);
    expect([s.breaks[0]?.a, s.breaks[0]?.b].map((p) => p?.x)).toEqual([5 * M, 5 * M]);
    expect(Math.abs((s.breaks[0]?.a.y ?? 0) - (s.breaks[0]?.b.y ?? 0))).toBeCloseTo(4 * M, 6);
    expect(m3(s.quantities.waterVolumeMm3)).toBeGreaterThan(0);
  });

  it("does not count a corner that only touches the break", () => {
    // The corner at (10, 2) m lies on x = 10 m, but the pool stays on one side of it.
    expect(ok(along([0, 1], [10, 1], [12, 2])).breaks).toEqual([]);
  });
});

describe("a deck", () => {
  it("refuses an outline that leaves no deck round a pool with no coping, and keeps an outline that does", () => {
    expect(refused({ ...LEVEL, deck: { outline: LEVEL.outline, thicknessMm: 100 } })).toMatch(/deck has no area/);
    expect(m2(ok({ ...LEVEL, deck: { outline: rect(12 * M, 7 * M, -M, -M), thicknessMm: 100 } }).quantities.deckAreaMm2)).toBeCloseTo(12 * 7 - 50, 9);
  });
});

describe("a level pool", () => {
  it("is length times width times depth", () => {
    const { quantities: q } = ok(LEVEL);
    expect(m2(q.waterAreaMm2)).toBeCloseTo(50, 9);
    expect(m3(q.waterVolumeMm3)).toBeCloseTo(75, 9);
    expect(m2(q.floorFinishMm2)).toBeCloseTo(50, 9);
    // 30 m round, 1.5 m deep and 0.15 m above the water.
    expect(m2(q.wallFinishMm2)).toBeCloseTo(30 * 1.65, 9);
    expect(q.copingLengthMm).toBeNull();
  });

  it("measures a coping and a deck round it", () => {
    const { quantities: q, blocks } = ok({ ...LEVEL, coping: { widthMm: 300, thicknessMm: 50, overhangMm: 25 }, deck: { widthMm: 1200, thicknessMm: 100 } });
    expect(q.copingLengthMm).toBeCloseTo(30 * M, 6);
    expect(m2(q.copingAreaMm2)).toBeCloseTo(10.55 * 5.55 - 9.95 * 4.95, 9);
    expect(m2(q.deckAreaMm2)).toBeCloseTo(12.95 * 7.95 - 10.55 * 5.55, 9);
    // The finish stops at the coping's underside.
    expect(m2(q.wallFinishMm2)).toBeCloseTo(30 * 1.6, 9);
    expect(blockVolumeMm3(blocks.coping)).toBeCloseTo((q.copingAreaMm2 ?? 0) * 50, 0);
    expect(blockVolumeMm3(blocks.deck)).toBeCloseTo((q.deckAreaMm2 ?? 0) * 100, 0);
  });
});

describe("a pool with a sloping floor", () => {
  it("adds up the shallow end, the slope and the deep end", () => {
    const s = ok(SLOPED), q = s.quantities;
    // 5 × (3 × 1 + 5 × 1.5 + 2 × 2)
    expect(m3(q.waterVolumeMm3)).toBeCloseTo(72.5, 9);
    expect(m2(q.floorFinishMm2)).toBeCloseTo(5 * (3 + Math.hypot(5, 1) + 2), 9);
    // Long walls 14.5 m² each, ends 5 × 1 and 5 × 2, and 0.15 m above the water all round.
    expect(m2(q.wallFinishMm2)).toBeCloseTo(29 + 15 + 4.5, 9);
    expect([s.minDepthMm, s.maxDepthMm]).toEqual([1000, 2000]);
    expect(s.breaks.map((b) => [b.depthMm, b.a.x, Math.abs(b.a.y - b.b.y)])).toEqual([[1000, 3000, 5000], [2000, 8000, 5000]]);
    expect(blockVolumeMm3(s.blocks.water) / 1e9).toBeCloseTo(72.5, 6);
  });

  it("gives the same answer turned, moved far away and listed the other way round", () => {
    const c = Math.cos(0.7), k = Math.sin(0.7);
    const to = ({ x, y }: { x: number; y: number }) => ({ x: 2.5e6 + x * c - y * k, y: -9e5 + x * k + y * c });
    const line = { from: to({ x: 0, y: 0 }), to: to({ x: M, y: 0 }) };
    const moved: PoolShapeInput = { ...SLOPED, depthLine: line, outline: SLOPED.outline.map(to), features: [STEPS], coping: { widthMm: 300, thicknessMm: 50, overhangMm: 25 } };
    const here = ok({ ...SLOPED, features: [STEPS], coping: { widthMm: 300, thicknessMm: 50, overhangMm: 25 } }).quantities;
    const there = ok(moved).quantities;
    // Reversed, side 3 (from point 4 to point 1) is side 3 again, from its other end.
    const back = ok({ ...moved, outline: [...moved.outline].reverse(), features: [{ ...STEPS, fromMm: 5000 - 1500 - 2000 }] }).quantities;
    for (const q of [there, back]) for (const key of ["waterVolumeMm3", "floorFinishMm2", "wallFinishMm2", "featureTopsMm2", "featureFacesMm2", "copingAreaMm2"] as const) expect((q[key] ?? 0) / (here[key] ?? 1)).toBeCloseTo(1, 7);
  });
});

describe("steps, benches and ledges", () => {
  it("takes the water they push out, and counts every face once", () => {
    const s = ok({ ...SLOPED, features: [STEPS] }), q = s.quantities;
    // Side 3 is the shallow end, 1 m deep. Each tread is 0.3 × 2 m and stands 750, 500 and 250 mm off the floor.
    const solid = 0.6 * (0.75 + 0.5 + 0.25);
    expect(m3(q.featureVolumesMm3[0] ?? 0)).toBeCloseTo(solid, 9);
    expect(m3(q.waterVolumeMm3)).toBeCloseTo(72.5 - solid, 9);
    expect(m2(q.featureTopsMm2)).toBeCloseTo(1.8, 9);
    // Fronts: three risers of 250 mm, 2 m long. Ends: 0.3 × 1.5 m² each.
    expect(m2(q.featureFacesMm2)).toBeCloseTo(3 * 0.25 * 2 + 2 * 0.3 * 1.5, 9);
    // The wall behind the first tread is covered for 2 m, 750 mm up from the floor.
    expect(m2(q.wallFinishMm2)).toBeCloseTo(48.5 - 2 * 0.75, 9);
    expect(m2(q.floorFinishMm2)).toBeCloseTo(5 * (3 + Math.hypot(5, 1) + 2) - 1.8, 9);
    expect(s.risers[0]?.heightsMm).toEqual([{ from: "coping", minMm: 400, maxMm: 400 }, { from: "tread 1", minMm: 250, maxMm: 250 }, { from: "tread 2", minMm: 250, maxMm: 250 }, { from: "tread 3", minMm: 250, maxMm: 250 }]);
    expect(blockVolumeMm3(s.blocks.water)).toBeCloseTo(q.waterVolumeMm3, -2);
    expect(blockVolumeMm3(s.blocks.features[0] ?? [])).toBeCloseTo(q.featureVolumesMm3[0] ?? 0, -2);
  });

  it("covers both walls when a bench fills a corner over the slope", () => {
    // Along the south side from the west corner, 5 m long, 0.5 m out, 450 mm deep. The floor under it slopes from 3 m on.
    const q = ok({ ...SLOPED, features: [{ kind: "bench", name: "Bench", side: 0, fromMm: 0, lengthMm: 5000, treads: [{ runMm: 500, depthMm: 450 }] }] }).quantities;
    // Its height: 0.55 m for 3 m, then 0.55 to 0.95 m over 2 m.
    const face = 3 * 0.55 + 2 * 0.75;
    expect(m3(q.featureVolumesMm3[0] ?? 0)).toBeCloseTo(0.5 * face, 9);
    // One long face and the east end. The west end is against the wall.
    expect(m2(q.featureFacesMm2)).toBeCloseTo(face + 0.5 * 0.95, 9);
    expect(m2(q.wallFinishMm2)).toBeCloseTo(48.5 - face - 0.5 * 0.55, 9);
  });

  it("shares a face where two meet", () => {
    const q = ok({ ...LEVEL, features: [
      { kind: "bench", name: "Bench", side: 0, fromMm: 0, lengthMm: 2000, treads: [{ runMm: 500, depthMm: 450 }] },
      { kind: "ledge", name: "Ledge", side: 0, fromMm: 2000, lengthMm: 3000, treads: [{ runMm: 500, depthMm: 250 }] },
    ] }).quantities;
    // Fronts 2 × 1.05 and 3 × 1.25, 0.2 m of the ledge's end above the bench, and its other end.
    expect(m2(q.featureFacesMm2)).toBeCloseTo(2.1 + 3.75 + 0.5 * 0.2 + 0.5 * 1.25, 9);
  });
});

describe("a freeform pool", () => {
  it("follows curves to within a chord", () => {
    // A 10 × 5 m pool with 2 m corners loses (4 − π) r² of area.
    const round = ok({ ...LEVEL, outline: rect(10 * M, 5 * M).map((p) => ({ ...p, radiusMm: 2000 })) }).quantities;
    expect(m2(round.waterAreaMm2)).toBeCloseTo(50 - (4 - Math.PI) * 4, 1);
    expect(round.perimeterMm / M).toBeCloseTo(30 - 16 + 4 * Math.PI, 2);
  });

  it("handles an L with a corner that turns inward", () => {
    const L = [{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 3000 }, { x: 3000, y: 3000, radiusMm: 1000 }, { x: 3000, y: 7000 }, { x: 0, y: 7000 }];
    const s = ok({ ...LEVEL, outline: L, coping: { widthMm: 300, thicknessMm: 50, overhangMm: 0 }, deck: { outline: rect(12_000, 11_000, -2000, -2000), thicknessMm: 100 }, finishMm: 20 }), q = s.quantities;
    expect(m2(q.waterAreaMm2)).toBeCloseTo(24 + 12 + (1 - Math.PI / 4), 2);
    expect(m2(q.deckAreaMm2) + m2(q.copingAreaMm2) + m2(q.waterAreaMm2)).toBeCloseTo(132, 6);
    expect(blockVolumeMm3(s.blocks.water) / 1e9).toBeCloseTo(m2(q.waterAreaMm2) * 1.5, 6);
    expect(blockVolumeMm3(s.blocks.floorFinish) / 1e9).toBeCloseTo(m2(q.waterAreaMm2) * 0.02, 6);
  });

  it("keeps a ring's corners when it moves out", () => {
    expect(offsetRing(rect(100, 100), 10)).toEqual([{ x: -10, y: -10 }, { x: 110, y: -10 }, { x: 110, y: 110 }, { x: -10, y: 110 }]);
    expect(offsetRing(rect(100, 100), -60)).toBeNull();
  });
});

it.each<[string, Partial<PoolShapeInput>, RegExp]>([
  ["a crossing outline", { outline: [{ x: 0, y: 0 }, { x: 5000, y: 5000 }, { x: 5000, y: 0 }, { x: 0, y: 5000 }] }, /crosses itself/],
  ["corners too round to fit", { outline: rect(3000, 3000).map((p) => ({ ...p, radiusMm: 1600 })) }, /don't fit on the side between them/],
  ["depths that stop short", { ...SLOPED, depths: SLOPED.depths.slice(0, 3) }, /reaches from 0 mm to 10 000 mm/],
  ["a sheer drop", { ...SLOPED, depths: [{ alongMm: 0, depthMm: 1000 }, { alongMm: 5000, depthMm: 1000 }, { alongMm: 5000, depthMm: 2000 }, { alongMm: 10_000, depthMm: 2000 }] }, /drops straight down can't be drawn/],
  ["depths with no line", { depths: SLOPED.depths }, /line its depths run along/],
  ["water over the coping's underside", { coping: { widthMm: 300, thicknessMm: 200, overhangMm: 0 } }, /above the underside of its coping/],
  ["steps past their side", { features: [{ ...STEPS, fromMm: 4000 }] }, /past the straight part of side 3, which is 5 000 mm/],
  ["steps on no side", { features: [{ ...STEPS, side: 4 }] }, /sides are 0 to 3/],
  ["steps through the far wall", { features: [{ ...STEPS, side: 0, treads: [{ runMm: 6000, depthMm: 300 }] }] }, /doesn't fit inside/],
  ["a step under the floor", { features: [{ ...STEPS, treads: [{ runMm: 300, depthMm: 1600 }] }] }, /at or below the pool's floor/],
  ["steps that climb", { features: [{ ...STEPS, treads: [{ runMm: 300, depthMm: 500 }, { runMm: 300, depthMm: 400 }] }] }, /tread 2 of Entry steps isn't deeper/],
  ["two in one place", { features: [STEPS, { ...STEPS, name: "Bench" }] }, /same place/],
  ["a deck that misses the pool", { deck: { outline: rect(4000, 4000), thicknessMm: 100 } }, /all the way round/],
])("refuses %s", (_, change, words) => {
  expect(refused({ ...LEVEL, ...change })).toMatch(words);
});
