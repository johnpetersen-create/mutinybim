// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { tileLayout, type TilePattern } from "../src";

/** Every expected count is worked by hand from the sizes in the comment beside it. */
const rect = (w: number, h: number, x = 0, y = 0) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const tile = (over: Partial<TilePattern> = {}): TilePattern => ({ lengthMm: 300, widthMm: 300, jointMm: 0, start: { x: 0, y: 0 }, wasteRatio: 0, ...over });

describe("tileLayout", () => {
  it("lays whole tiles with nothing cut", () => {
    // 3 m x 2.4 m of 300 mm tile: 10 x 8.
    expect(tileLayout({ outline: rect(3000, 2400) }, tile())).toMatchObject({ full: 80, cut: 0, cuts: [], smallestCutMm: null, narrowCuts: null, needed: 80, order: 80, boxes: null });
  });

  it("counts cuts along two edges and the corner", () => {
    // 3.1 m x 2.5 m: 10 x 8 whole, 8 pieces 100 x 300, 10 pieces 300 x 100, 1 piece 100 x 100.
    const out = tileLayout({ outline: rect(3100, 2500) }, tile({ minCutMm: 100 }));
    expect(out).toMatchObject({ full: 80, cut: 19, needed: 99, smallestCutMm: 100, narrowCuts: 0 });
    expect(out.cuts).toEqual([
      { lengthMm: 300, widthMm: 100, rectangle: true, count: 10 }, { lengthMm: 100, widthMm: 300, rectangle: true, count: 8 }, { lengthMm: 100, widthMm: 100, rectangle: true, count: 1 },
    ]);
    expect(tileLayout({ outline: rect(3100, 2500) }, tile({ minCutMm: 101 })).narrowCuts).toBe(19);
  });

  it("counts joints between tiles", () => {
    // 597 + 3 mm joints: 3 m takes 5 tiles and 5 joints. 5 x 0.597 m x 5 x 0.597 m = 8.910225 m2 of tile in 9 m2.
    const out = tileLayout({ outline: rect(3000, 3000) }, tile({ lengthMm: 597, widthMm: 597, jointMm: 3 }));
    expect(out).toMatchObject({ full: 25, cut: 0 });
    expect(out.tileM2).toBeCloseTo(8.910225, 9);
    expect(out.surfaceM2).toBeCloseTo(9, 9);
  });

  it("leaves out holes, and marks a notched tile", () => {
    // A 600 x 600 hole on the tile lines takes 4 tiles. Moved 150 mm each way it takes 1 whole tile and notches 8 others.
    const on = tileLayout({ outline: rect(3000, 2400), holes: [rect(600, 600, 900, 900)] }, tile());
    expect(on).toMatchObject({ full: 76, cut: 0 });
    const off = tileLayout({ outline: rect(3000, 2400), holes: [rect(600, 600, 1050, 1050)] }, tile());
    expect(off).toMatchObject({ full: 71, cut: 8 });
    expect(off.cuts).toEqual([{ lengthMm: 300, widthMm: 300, rectangle: false, count: 4 }, { lengthMm: 150, widthMm: 300, rectangle: true, count: 2 }, { lengthMm: 300, widthMm: 150, rectangle: true, count: 2 }]);
    expect(off.surfaceM2).toBeCloseTo(7.2 - 0.36, 9);
  });

  it("orders each separate strip where an opening crosses a tile, keeping each end notch whole", () => {
    const face = { outline: rect(900, 300), holes: [rect(400, 100, 250, 100)] };
    const out = tileLayout(face, tile({ minCutMm: 125, perBox: 3 }));
    expect(out).toMatchObject({ full: 0, cut: 4, needed: 4, order: 4, boxes: 2, smallestCutMm: 100, narrowCuts: 2 });
    expect(out.cuts).toEqual([
      { lengthMm: 300, widthMm: 300, rectangle: false, count: 2 },
      { lengthMm: 300, widthMm: 100, rectangle: true, count: 2 },
    ]);
    expect(out.tileM2).toBeCloseTo(0.23, 9);
    // Turn the grid so both strips lie in the same horizontal band of the area decomposition.
    const turned = tileLayout(face, tile({ angleDeg: 90, minCutMm: 125, perBox: 3 }));
    expect(turned).toMatchObject({ cut: 4, boxes: 2, narrowCuts: 2 });
    expect(turned.cuts).toContainEqual({ lengthMm: 100, widthMm: 300, rectangle: true, count: 2 });
  });

  it("separates cuts touching only at points and joins both arms of a connected notch", () => {
    const diamond = [{ x: 300, y: 150 }, { x: 450, y: 50 }, { x: 600, y: 150 }, { x: 450, y: 250 }];
    const out = tileLayout({ outline: rect(900, 300), holes: [diamond] }, tile());
    expect(out).toMatchObject({ full: 2, cut: 2, cuts: [{ lengthMm: 300, widthMm: 150, rectangle: false, count: 2 }] });
    const inset = diamond.map((p) => ({ ...p, x: p.x === 300 ? 301 : p.x }));
    expect(tileLayout({ outline: rect(900, 300), holes: [inset] }, tile())).toMatchObject({ full: 2, cut: 1 });
  });

  it("counts a small interior opening and a one-millimetre edge trim as cuts", () => {
    const holed = tileLayout({ outline: rect(300, 300), holes: [rect(10, 10, 40, 40)] }, tile());
    expect(holed).toMatchObject({ full: 0, cut: 1, cuts: [{ lengthMm: 300, widthMm: 300, rectangle: false }] });
    expect(holed.tileM2).toBeCloseTo(0.0899, 9);
    expect(tileLayout({ outline: rect(299, 300) }, tile())).toMatchObject({
      full: 0, cut: 1, cuts: [{ lengthMm: 299, widthMm: 300, rectangle: true }],
    });
  });

  it("refuses misplaced openings and unsafe row or column indices", () => {
    const outline = rect(300, 300);
    expect(() => tileLayout({ outline, holes: [rect(10, 10, 400, 400)] }, tile())).toThrow(/inside/);
    for (const start of [{ x: 1e16, y: 0 }, { x: 0, y: -1e16 }]) {
      expect(() => tileLayout({ outline }, tile({ start, widthMm: 1, lengthMm: 1 }))).toThrow(/start closer/);
    }
  });

  it("steps each row by the offset", () => {
    // 600 x 300 tile, half offset, 3 m x 0.6 m. Row 1: 5 whole. Row 2: half, 4 whole, half.
    expect(tileLayout({ outline: rect(3000, 600) }, tile({ lengthMm: 600, rowOffset: 0.5 }))).toMatchObject({ full: 9, cut: 2, cuts: [{ lengthMm: 300, widthMm: 300, count: 2 }] });
  });

  it("starts where it is told, and turns", () => {
    // Started 150 mm in, a 3 m row is 9 whole and two halves.
    expect(tileLayout({ outline: rect(3000, 300) }, tile({ start: { x: 150, y: 0 } }))).toMatchObject({ full: 9, cut: 2 });
    // Turned a quarter turn, 600 x 300 tile lies the other way: 10 x 4 in 3 m x 2.4 m.
    expect(tileLayout({ outline: rect(3000, 2400) }, tile({ lengthMm: 600, angleDeg: 90 }))).toMatchObject({ full: 40, cut: 0 });
    // At 45 degrees the laid area still adds up.
    const turned = tileLayout({ outline: rect(3000, 2400) }, tile({ angleDeg: 45 }));
    expect(turned.tileM2).toBeCloseTo(7.2, 6);
    expect(turned.cuts.some((c) => !c.rectangle)).toBe(true);
  });

  it("lays tile on the slope, not on its plan", () => {
    // 3 in 4 is a 5 on the slope: 2.4 m of plan is 3 m of tile.
    const out = tileLayout({ outline: rect(2400, 3000), slope: { directionDeg: 0, rise: 0.75 } }, tile());
    expect(out).toMatchObject({ full: 100, cut: 0 });
    expect(out.planM2).toBeCloseTo(7.2, 9);
    expect(out.surfaceM2).toBeCloseTo(9, 9);
  });

  it("orders one new tile for each cut, then waste, then whole boxes", () => {
    // 99 tiles + 10% = 108.9, so 109. Boxes of 11: 9.9, so 10.
    expect(tileLayout({ outline: rect(3100, 2500) }, tile({ wasteRatio: 0.1, perBox: 11 }))).toMatchObject({ needed: 99, order: 109, boxes: 10 });
    // 80 + 10% is exactly 88, with no rounding noise adding one.
    expect(tileLayout({ outline: rect(3000, 2400) }, tile({ wasteRatio: 0.1, perBox: 11 }))).toMatchObject({ order: 88, boxes: 8 });
  });

  it.each([
    [{ lengthMm: 0 }, /length and width above 0/], [{ jointMm: 300 }, /narrower than the tile/], [{ wasteRatio: -1 }, /Waste/], [{ perBox: 2.5 }, /whole number/],
    [{ rowOffset: 1 }, /from 0 up to but not 1/], [{ lengthMm: 1, widthMm: 1 }, /more than 200,000 tiles/],
  ] as const)("refuses %j", (over, message) => {
    expect(() => tileLayout({ outline: rect(3000, 2400) }, tile(over))).toThrow(message);
  });
});
