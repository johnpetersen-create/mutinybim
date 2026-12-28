// SPDX-License-Identifier: Apache-2.0

/** One size of a cut-out's edge picture: how much of the surface each pixel covers, 0 to 255. */
export interface CutoutLevel {
  readonly width: number;
  readonly height: number;
  readonly cover: Uint8ClampedArray;
}

/** The most a smaller size is strengthened, so a few stray pixels don't grow into a patch. */
const MOST = 4;

/**
 * The smaller sizes of a cut-out's edge picture, down to one pixel, that the
 * graphics card draws from farther away. Each is the mean of the one before,
 * strengthened until the cut leaves as much of the surface as it does in the
 * picture itself. With the plain mean, thin strands fall under the cut and the
 * surface goes bald with distance.
 *
 * `cut`: the least cover that shows, 0 to 1.
 */
export function smallerCutouts(whole: CutoutLevel, cut: number): CutoutLevel[] {
  const least = Math.min(1, Math.max(0, cut)) * 255;
  let shown = 0;
  for (const v of whole.cover) if (v >= least) shown++;
  const share = shown / Math.max(1, whole.cover.length);
  const levels: CutoutLevel[] = [];
  let { width, height } = whole;
  let mean: ArrayLike<number> = whole.cover;
  while (width > 1 || height > 1) {
    const w = Math.max(1, width >> 1), h = Math.max(1, height >> 1);
    const next = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const y0 = Math.min(height - 1, y * 2) * width, y1 = Math.min(height - 1, y * 2 + 1) * width;
      for (let x = 0; x < w; x++) {
        const x0 = Math.min(width - 1, x * 2), x1 = Math.min(width - 1, x * 2 + 1);
        next[y * w + x] = ((mean[y0 + x0] ?? 0) + (mean[y0 + x1] ?? 0) + (mean[y1 + x0] ?? 0) + (mean[y1 + x1] ?? 0)) / 4;
      }
    }
    const more = strength(next, least, share);
    levels.push({ width: w, height: h, cover: Uint8ClampedArray.from(next, (v) => v * more) });
    mean = next;
    width = w;
    height = h;
  }
  return levels;
}

/** What to multiply by so that `share` of the pixels reach `least`: from a count of each value, so a picture is gone through once. */
function strength(cover: Float32Array, least: number, share: number): number {
  const want = Math.round(share * cover.length);
  if (want === 0 || least <= 0) return 1;
  const counts = new Uint32Array(256);
  for (const v of cover) counts[Math.floor(v)] = (counts[Math.floor(v)] ?? 0) + 1;
  let value = 255, reached = counts[255] ?? 0;
  while (value > 1 && reached < want) reached += counts[--value] ?? 0;
  return Math.min(MOST, Math.max(1, least / value));
}
