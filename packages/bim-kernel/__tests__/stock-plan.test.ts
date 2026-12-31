/**
 * @jest-environment node
 *
 * Cutting pieces from bought lengths, against plans worked by hand and
 * against a plain search of every plan. Whole pieces only.
 */
import { planStock, splitStockLength, type StockPiece, type StockPlan } from "../src/stock/stock-plan";

const IN = 25.4;
const FT = 304.8;
const pcs = (...list: readonly (readonly [inches: number, count: number])[]): StockPiece[] => list.map(([l, count], i) => ({ key: `p${i}`, lengthMm: l * IN, count }));
const plan = (pieces: StockPiece[], stockFt: number[], kerfIn = 0.125, effort?: number) => planStock({ pieces, stockMm: stockFt.map((f) => f * FT), kerfMm: kerfIn * IN, ...(effort ? { effort } : {}) });
const feet = (p: StockPlan) => p.sticks.map((s) => Math.round(s.stockMm / FT)).sort((a, b) => a - b);
/** Every piece once and whole, nothing over its stick, and the lengths add up. */
function sound(p: StockPlan, pieces: readonly StockPiece[], kerfIn = 0.125) {
  const got = new Map<string, number>();
  for (const s of p.sticks) {
    for (const q of s.pieces) got.set(q.key, (got.get(q.key) ?? 0) + 1);
    const net = s.pieces.reduce((n, q) => n + q.lengthMm, 0);
    expect(net + (s.pieces.length - 1) * kerfIn * IN).toBeLessThanOrEqual(s.stockMm + 0.01);
    expect(net + s.kerfMm + s.offcutMm).toBeCloseTo(s.stockMm, 1);
    expect(s.offcutMm).toBeGreaterThanOrEqual(0);
  }
  for (const t of p.tooLong) got.set(t.key, (got.get(t.key) ?? 0) + t.count);
  expect(Object.fromEntries(got)).toEqual(Object.fromEntries(pieces.map((x) => [x.key, x.count])));
  expect(p.netMm + p.kerfMm + p.offcutMm).toBeCloseTo(p.boughtMm, 0);
  expect(p.boundMm).toBeLessThanOrEqual(p.boughtMm + 1e-6);
}

describe("plans worked by hand", () => {
  it("lets the saw cut decide: two 48 in pieces don't come out of 8 ft", () => {
    // 48 + 1/8 + 48 = 96.125 in. Without a saw cut they do.
    expect(feet(plan(pcs([48, 2]), [8]))).toEqual([8, 8]);
    expect(feet(plan(pcs([48, 2]), [8], 0))).toEqual([8]);
    // 47 15/16 + 1/8 + 47 15/16 = 96 exactly: no last cut and nothing left.
    const exact = plan(pcs([47.9375, 2]), [8]);
    expect(feet(exact)).toEqual([8]);
    expect(exact.sticks[0]).toMatchObject({ offcutMm: 0 });
    expect(exact.sticks[0]!.kerfMm).toBeCloseTo(3.175, 3);
  });
  it("takes a stick used whole with no cut", () => {
    expect(plan(pcs([96, 1]), [8])).toMatchObject({ kerfMm: 0, offcutMm: 0, least: true });
  });
  it("loses less than a whole saw cut when less is left", () => {
    // 95.95 in of 96: 0.05 in left is sawdust, not an offcut.
    const p = plan(pcs([95.95, 1]), [8]);
    expect(p.offcutMm).toBeCloseTo(0, 3);
    expect(p.kerfMm).toBeCloseTo(0.05 * IN, 2);
  });
  it("buys the mix of lengths that adds up to least", () => {
    // 70 + 70 = 140.125 in from 12 ft (144); 100 in from 10 ft. 22 ft in all; 8 + 8 + 10 would be 26.
    const p = plan(pcs([70, 2], [100, 1]), [8, 10, 12, 16]);
    expect(feet(p)).toEqual([10, 12]);
    expect(p.least).toBe(true);
  });
  it("can give a fast first-fit estimate without claiming the optimal purchase", () => {
    const pieces = pcs([40, 2], [30, 4], [105, 1]);
    const p = planStock({ pieces, stockMm: [100 * IN], kerfMm: 0, firstFitOnly: true });
    sound(p, pieces, 0);
    expect(p.sticks).toHaveLength(3);
    expect(p.tooLong.map(c => c.key)).toEqual(["p2"]);
    expect(p.least).toBe(false);
    const cut = pcs([48, 2]);
    const saw = planStock({ pieces: cut, stockMm: [8 * FT], kerfMm: IN / 8, firstFitOnly: true });
    sound(saw, cut);
    expect(feet(saw)).toEqual([8, 8]);
  });
  it("beats longest-first where that wastes a stick", () => {
    // 100 in sticks, no saw cut. Longest first gives 40 + 40, 30 + 30 + 30, 30: three. 40 + 30 + 30 twice is two, with nothing left.
    const p = planStock({ pieces: pcs([40, 2], [30, 4]), stockMm: [100 * IN], kerfMm: 0 });
    expect(p.sticks).toHaveLength(2);
    expect(p).toMatchObject({ offcutMm: 0, least: true });
  });
});

describe("limits", () => {
  it("hands back a piece longer than every length, and never splices it", () => {
    const pieces = pcs([200, 2], [90, 1]);
    const p = plan(pieces, [8, 16]);
    expect(p.tooLong).toEqual([pieces[0]]);
    expect(feet(p)).toEqual([8]);
    sound(p, pieces);
  });
  it("plans nothing from nothing", () => {
    expect(plan([], [8])).toMatchObject({ sticks: [], boughtMm: 0, least: true });
    expect(plan(pcs([10, 1]), []).tooLong).toHaveLength(1);
  });
  it("gives the same plan whatever order the list comes in", () => {
    const pieces = pcs([92.625, 9], [30.5, 7], [14.5, 12], [110, 3], [61.25, 4]);
    expect(plan([...pieces].reverse(), [8, 10, 12, 16])).toEqual(plan(pieces, [16, 12, 10, 8]));
  });
  it("knows a long list is the least when no two studs fit a stick", () => {
    // Two 103 1/2 in studs are longer than 16 ft, so each takes a 10 ft stick, and its offcut one 14 in block.
    const pieces = pcs([103.5, 60], [14, 60]);
    const p = plan(pieces, [8, 10, 12, 14, 16]);
    sound(p, pieces);
    expect(p).toMatchObject({ least: true });
    expect(feet(p)).toEqual(Array(60).fill(10));
  });
  it("says when it can't tell that a plan is the least", () => {
    const pieces = pcs([92.625, 40], [30.5, 17], [14.5, 33], [110, 13], [61.25, 21], [43.75, 19], [77, 8], [25.375, 27]);
    const p = plan(pieces, [8, 10, 12, 14, 16], 0.125, 500);
    sound(p, pieces);
    if (!p.least) expect(p.boundMm).toBeLessThan(p.boughtMm);
    // Close to a length nothing can go under.
    expect(p.boughtMm / p.boundMm).toBeLessThan(1.01);
  });
});

/** The least that can be bought, by trying every way to share the pieces out. */
function everyPlan(pieces: readonly number[], stock: readonly number[], kerf: number): number {
  let best = Infinity;
  const sticks: number[] = [];
  const go = (i: number) => {
    if (i === pieces.length) { best = Math.min(best, sticks.reduce((n, used) => n + (stock.find((s) => s + kerf >= used) ?? Infinity), 0)); return; }
    const s = (pieces[i] ?? 0) + kerf;
    for (let k = 0; k <= sticks.length; k++) {
      const was = sticks[k];
      if (was === undefined) sticks.push(s); else sticks[k] = was + s;
      if ((sticks[k] ?? 0) <= Math.max(...stock) + kerf) go(i + 1);
      if (was === undefined) sticks.pop(); else sticks[k] = was;
    }
  };
  go(0);
  return best;
}

it("matches a search of every plan on 60 small lists", () => {
  let seed = 7;
  const next = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let t = 0; t < 60; t++) {
    const lengths = Array.from({ length: 3 + next(5) }, () => 10 + next(90));
    const stock = [[96], [96, 120], [96, 120, 144], [100, 144, 192]][next(4)]!;
    const pieces = lengths.map((l, i) => ({ key: `p${i}`, lengthMm: l * IN, count: 1 }));
    const p = planStock({ pieces, stockMm: stock.map((s) => s * IN), kerfMm: 0.25 * IN });
    const fits = lengths.filter((l) => l <= Math.max(...stock));
    sound(p, pieces, 0.25);
    expect(p.least).toBe(true);
    expect(Math.round(p.boughtMm / IN)).toBe(everyPlan(fits, stock, 0.25));
    // Cut off after one step, it proves no more than is true.
    const rough = planStock({ pieces, stockMm: stock.map((s) => s * IN), kerfMm: 0.25 * IN, effort: 1 });
    sound(rough, pieces, 0.25);
    expect(rough.boundMm).toBeLessThanOrEqual(p.boughtMm + 1e-6);
    if (rough.least) expect(rough.boughtMm).toBeCloseTo(p.boughtMm, 6);
  }
});

it("packs a large pipe cutting list without a dense size matrix, preserves every cut and reports the bound", () => {
  const pieces = Array.from({ length: 4000 }, (_, i) => ({ key: `run-${i}`, lengthMm: 2500 + i / 10, count: 1 }));
  const input = { pieces, stockMm: [3000, 6000], kerfMm: 3 };
  const result = planStock(input);
  sound(result, pieces, 3 / IN);
  expect(result.sticks).toHaveLength(2000);
  expect(result.least).toBe(false);
  expect(result.boundMm).toBe(result.netMm);
  expect(planStock({ ...input, pieces: [...pieces].reverse() }).sticks.map((s) => s.pieces[0]?.key)).toEqual(result.sticks.map((s) => s.pieces[0]?.key));
});

it("refuses nonfinite or partial quantities before expanding a material list", () => {
  for (const count of [Infinity, 1.5, -1, NaN]) expect(() => plan(pcs([42, count]), [8])).toThrow(/whole/);
});

it("reserves the minimum even across several joined stock lengths", () => {
  const split = (length: number, max: number, min: number) => splitStockLength(length * IN, max * IN, min * IN).map((n) => Math.round(n / IN));
  expect(split(288, 192, 120)).toEqual([168, 120]);
  expect(split(288, 120, 96)).toEqual([96, 96, 96]);
  expect(split(288, 192, 145)).toEqual([]);
});
