// SPDX-License-Identifier: Apache-2.0

/** The first retained triangle at or beyond a material boundary. Crop traversal keeps
 * source order, so each finish can be assigned without scanning the whole mesh again. */
export function retainedBoundary(slots: Uint32Array | null, boundary: number): number {
  if (slots === null) return boundary;
  let lo = 0;
  let hi = slots.length;
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    const slot = slots[mid];
    if (slot !== undefined && slot < boundary) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
