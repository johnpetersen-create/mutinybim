// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { mixPoints, type MixPoint } from "../src";

const grid = (columns: number, rows: number): MixPoint[] => Array.from({ length: columns * rows }, (_, i) => ({ at: { x: (i % columns) * 1000, y: Math.floor(i / columns) * 1000 } }));
const ABC = [{ key: "a", weight: 50 }, { key: "b", weight: 30 }, { key: "c", weight: 20 }];
const got = (r: ReturnType<typeof mixPoints>) => { if (!r.ok) throw new Error(r.problem); return r; };

describe("mixPoints", () => {
  it("gives each kind the whole count nearest its weight", () => {
    // 20 x 50/30/20% is 10, 6, 4. Of 12 it is 6, 3.6, 2.4: the 0.6 takes the spare one.
    expect(got(mixPoints(grid(5, 4), ABC)).counts).toEqual([10, 6, 4]);
    expect(got(mixPoints(grid(4, 3), ABC)).counts).toEqual([6, 4, 2]);
    // Weights needn't add up to 100.
    expect(got(mixPoints(grid(4, 3), [{ key: "a", weight: 2 }, { key: "b", weight: 1 }])).counts).toEqual([8, 4]);
  });

  it("spreads kinds one by one, or keeps groups together", () => {
    const pair = [{ key: "a", weight: 1 }, { key: "b", weight: 1 }];
    expect(got(mixPoints(grid(6, 1), pair)).keys.join("")).toBe("ababab");
    expect(got(mixPoints(grid(6, 1), pair, 3)).keys.join("")).toBe("aaabbb");
    // The nearest three to a corner of a grid are the corner and its two neighbours.
    expect(got(mixPoints(grid(3, 2), pair, 3)).keys.join("")).toBe("aababb");
  });

  it("gives the same answer every time", () => {
    expect(mixPoints(grid(9, 7), ABC, 4)).toEqual(mixPoints(grid(9, 7), ABC, 4));
  });

  it("keeps what stands and fills the gaps to the same shares", () => {
    const first = got(mixPoints(grid(5, 4), ABC, 2));
    const gap = grid(5, 4).map((p, i) => (i === 7 || i === 8 ? p : { ...p, keep: first.keys[i] ?? "" }));
    const again = got(mixPoints(gap, ABC, 2));
    expect(again.counts).toEqual([10, 6, 4]);
    expect(again.keys.filter((_, i) => i !== 7 && i !== 8)).toEqual(first.keys.filter((_, i) => i !== 7 && i !== 8));
    // Five of six already stand as "a", over their half: they stay, and the last one is "b".
    const lopsided = grid(6, 1).map((p, i) => (i < 5 ? { ...p, keep: "a" } : p));
    expect(got(mixPoints(lopsided, [{ key: "a", weight: 1 }, { key: "b", weight: 1 }])).counts).toEqual([5, 1]);
  });

  it("reserves minimums before distributing slots lost to kept points", () => {
    const fixed = grid(6, 1).map((p, i) => i < 4 ? { ...p, keep: "a" } : p);
    const kinds = ["a", "b", "c"].map((key) => ({ key, weight: Number.MAX_VALUE }));
    expect(got(mixPoints(fixed, kinds)).counts).toEqual([4, 1, 1]);
    expect(mixPoints(fixed, kinds.map((k) => k.key === "c" ? { ...k, atLeast: 2 } : k))).toMatchObject({ ok: false });
    expect(mixPoints([{ at: { x: 1, y: 2 }, keep: "other" }, ...fixed], kinds)).toMatchObject({ ok: false });
    expect(mixPoints([{ at: { x: NaN, y: 2 } }, ...fixed], kinds)).toMatchObject({ ok: false });
    expect(got(mixPoints(grid(100, 100), ABC)).counts).toEqual([5000, 3000, 2000]);
  });

  it.each([
    [grid(2, 1), ABC, 1, "2 places are too few for this mix: c gets 0 of at least 1"],
    [grid(5, 1), [{ key: "a", weight: 1 }, { key: "b", weight: 1, atLeast: 4 }], 1, "5 places are too few for this mix: b gets 2 of at least 4"],
    [grid(5, 1), [{ key: "a", weight: 1 }], 1, "a mix needs at least two kinds"],
    [grid(5, 1), [{ key: "a", weight: 1 }, { key: "a", weight: 1 }], 1, "each kind needs its own name"],
    [grid(5, 1), [{ key: "a", weight: 0 }, { key: "b", weight: 1 }], 1, "the weight of a must be more than zero"],
    [grid(5, 1), ABC, 0, "the group size is a whole number of at least 1"],
  ])("refuses a mix that can't be planted: %#", (points, kinds, group, problem) => {
    expect(mixPoints(points, kinds, group)).toEqual({ ok: false, problem });
  });
});
