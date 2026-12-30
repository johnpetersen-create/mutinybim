// SPDX-License-Identifier: Apache-2.0
import { finishFace, finishU, finishV } from "@permitzip/bim-kernel/geometry";

/** A tile can serve many materials. All coordinates are in the model's Z-up frame. */
export interface FinishTile {
  readonly side: number;
  /** Relative linear RGB with a mean of one in each channel. */
  readonly rgb: Float32Array;
}

export interface FinishSample {
  readonly tile: FinishTile;
  /** Model millimetres to repeated tile coordinates, one affine row per axis. */
  readonly matrix: readonly [number, number, number, number, number, number];
  readonly average: readonly [number, number, number];
}

/** Bilinear repeat across the last and first texel, including negative world coordinates.
 * The same unflipped face is sampled from either side. No allocation per ray. */
export function sampleFinish(out: Float32Array, sample: FinishSample, x: number, y: number, z: number, nx: number, ny: number, nz: number): void {
  const face = finishFace(nx, ny, nz);
  const u = finishU(face, x, y), v = finishV(face, x, z);
  const m = sample.matrix;
  const side = sample.tile.side;
  const s = (u * m[0] + v * m[1] + m[2]) * side - 0.5;
  const t = (1 - (u * m[3] + v * m[4] + m[5])) * side - 0.5;
  const i = Math.floor(s), j = Math.floor(t);
  const a = s - i, b = t - j;
  // The atlas side is a power of two.
  const mask = side - 1;
  const x0 = (i & mask) * 3, x1 = ((i + 1) & mask) * 3;
  const y0 = (j & mask) * 3 * side, y1 = ((j + 1) & mask) * 3 * side;
  const pixels = sample.tile.rgb;
  for (let c = 0; c < 3; c++) {
    const top = (pixels[y0 + x0 + c] ?? 1) * (1 - a) + (pixels[y0 + x1 + c] ?? 1) * a;
    const bottom = (pixels[y1 + x0 + c] ?? 1) * (1 - a) + (pixels[y1 + x1 + c] ?? 1) * a;
    out[c] = Math.min(1, (sample.average[c] ?? 0) * (top * (1 - b) + bottom * b));
  }
}
