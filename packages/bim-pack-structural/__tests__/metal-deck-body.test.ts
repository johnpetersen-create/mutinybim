import { fluteMesh } from "../src/metal-deck-body";

const FT = 304.8;
const square = [{ x: 0, y: 0 }, { x: 10 * FT, y: 0 }, { x: 10 * FT, y: 10 * FT }, { x: 0, y: 10 * FT }];
const zs = (m: { positionsMm: number[] }) => m.positionsMm.filter((_, i) => i % 3 === 2);

/** Volume of a closed mesh, by the divergence theorem: positive when every face points out. */
function volume(m: { positionsMm: number[]; indices: number[] }): number {
  const p = (i: number) => [m.positionsMm[3 * i]!, m.positionsMm[3 * i + 1]!, m.positionsMm[3 * i + 2]!] as const;
  let six = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [p(m.indices[t]!), p(m.indices[t + 1]!), p(m.indices[t + 2]!)];
    six += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return six / 6;
}

it("folds a sheet between the deck's top and its depth, facing outward", () => {
  const m = fluteMesh(square, 0, () => 1000, 38.1, 0.749)!;
  expect(Math.max(...zs(m))).toBeCloseTo(1000);
  expect(Math.min(...zs(m))).toBeCloseTo(1000 - 38.1);
  // A sheet over 100 sq ft, never the solid plate.
  expect(volume(m)).toBeCloseTo((10 * FT) ** 2 * 0.749, -5);
});

it("runs its ribs along the span, and leaves a concave deck flat", () => {
  const acrossY = fluteMesh(square, 0, () => 0, 38.1, 0.749)!;
  const acrossX = fluteMesh(square, 90, () => 0, 38.1, 0.749)!;
  const folds = (m: { positionsMm: number[] }, axis: 0 | 1) => new Set(m.positionsMm.filter((_, i) => i % 3 === axis).map((v) => Math.round(v))).size;
  expect(folds(acrossY, 1)).toBeGreaterThan(folds(acrossY, 0));
  expect(folds(acrossX, 0)).toBeGreaterThan(folds(acrossX, 1));
  const ell = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 20 }, { x: 0, y: 20 }];
  expect(fluteMesh(ell, 0, () => 0, 38.1, 0.749)).toBeNull();
});

it("clips a fold through a corner without a collapsed face and accepts either winding", () => {
  const taper = [{ x: 0, y: 0 }, { x: 500, y: 88.9 }, { x: 0, y: 152.4 }];
  for (const ring of [taper, [...taper].reverse()]) {
    const m = fluteMesh(ring, 0, ({ x }) => 0.02 * x, 38.1, 0.749)!;
    expect(volume(m)).toBeCloseTo(0.5 * 152.4 * 500 * 0.749, 4);
    for (let t = 0; t < m.indices.length; t += 3) {
      const corners = m.indices.slice(t, t + 3).map((i) => m.positionsMm.slice(i * 3, i * 3 + 3).join(","));
      expect(new Set(corners).size).toBe(3);
    }
  }
});

it("leaves degenerate and oversized decks to the flat body", () => {
  expect(fluteMesh(square.map((q) => ({ ...q, y: 0 })), 0, () => 0, 38.1, 0.749)).toBeNull();
  expect(fluteMesh(square.map((q) => ({ ...q, y: q.y * 1000 })), 0, () => 0, 38.1, 0.749)).toBeNull();
});
