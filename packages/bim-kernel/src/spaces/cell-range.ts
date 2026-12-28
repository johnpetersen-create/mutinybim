// SPDX-License-Identifier: Apache-2.0
import type { Box } from "./space-geometry";

export interface CellRange {
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
  /** How many cells it covers, or Infinity when they can't be gone through one by one. */
  readonly count: number;
}

/** The grid cells within `marginMm` of a box. Every read and write of the grid takes its cells from here. */
export function cellRange(box: Box, cellMm: number, marginMm = 0): CellRange {
  const x0 = Math.floor((box.minX - marginMm) / cellMm);
  const x1 = Math.floor((box.maxX + marginMm) / cellMm);
  const y0 = Math.floor((box.minY - marginMm) / cellMm);
  const y1 = Math.floor((box.maxY + marginMm) / cellMm);
  // Past the safe integers, adding 1 changes nothing: a loop over cells that far off never ends.
  const countable = [x0, x1, y0, y1].every(Number.isSafeInteger);
  return { x0, x1, y0, y1, count: countable ? (x1 - x0 + 1) * (y1 - y0 + 1) : Infinity };
}
