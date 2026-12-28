// SPDX-License-Identifier: Apache-2.0
import { smallerCutouts, type CutoutLevel } from "../src/cutout-levels";

const shown = ({ cover }: CutoutLevel, cut: number) => cover.filter((v) => v >= cut * 255).length / cover.length;
const picture = (size: number, at: (x: number, y: number) => number): CutoutLevel => ({ width: size, height: size, cover: Uint8ClampedArray.from({ length: size * size }, (_, i) => at(i % size, Math.floor(i / size))) });

describe("the smaller sizes of a cut-out's edge", () => {
  it("keep thin strands that a plain mean loses", () => {
    // One pixel in six, slanting: a mean of four falls under half at once, and of sixteen under a quarter.
    const strands = picture(128, (x, y) => ((x + Math.floor(y / 5)) % 6 === 0 ? 255 : 0));
    const levels = smallerCutouts(strands, 0.5);
    expect(levels.map((l) => l.width)).toEqual([64, 32, 16, 8, 4, 2, 1]);
    for (const level of levels.slice(0, 3)) expect(shown(level, 0.5)).toBeGreaterThan(shown(strands, 0.5) * 0.9);
  });

  it("leave a solid shape its size, and nothing where there is nothing", () => {
    const disc = picture(64, (x, y) => (Math.hypot(x - 31.5, y - 31.5) < 20 ? 255 : 0));
    for (const level of smallerCutouts(disc, 0.35).slice(0, 2)) expect(Math.abs(shown(level, 0.35) - shown(disc, 0.35))).toBeLessThan(0.06);
    for (const { cover } of smallerCutouts(picture(16, () => 0), 0.35)) expect(Math.max(...cover)).toBe(0);
  });

  it("follow a picture that isn't square or even", () => {
    expect(smallerCutouts({ width: 7, height: 2, cover: new Uint8ClampedArray(14).fill(255) }, 0.5)).toEqual([
      { width: 3, height: 1, cover: Uint8ClampedArray.of(255, 255, 255) },
      { width: 1, height: 1, cover: Uint8ClampedArray.of(255) },
    ]);
  });
});
