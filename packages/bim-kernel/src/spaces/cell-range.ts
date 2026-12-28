// SPDX-License-Identifier: Apache-2.0
import type { Box } from "./space-geometry";

export interface CellRange {
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
  /** How many cells it covers, or Infinity when they can't be gone through one by one. NaN when a side isn't a number. */
  readonly count: number;
}

/** From here up, adding 1 to a cell number can change nothing, and a loop over the cells never ends. */
const STUCK = 2 ** 53;

/** Whether `for (let i = from; i <= to; i++)` ends. */
const ends = (from: number, to: number): boolean => from + 1 > to || (from + 1 >= -STUCK && to < STUCK);

/** The grid cells within `marginMm` of a box, or none (0 to -1) when a side is inverted or isn't a number. Every read and write of the grid takes its cells from here. */
export function cellRange(box: Box, cellMm: number, marginMm = 0): CellRange {
  const x0 = Math.floor((box.minX - marginMm) / cellMm);
  const x1 = Math.floor((box.maxX + marginMm) / cellMm);
  const y0 = Math.floor((box.minY - marginMm) / cellMm);
  const y1 = Math.floor((box.maxY + marginMm) / cellMm);
  const count = (x1 - x0 + 1) * (y1 - y0 + 1);
  if (!(x0 <= x1 && y0 <= y1)) return { x0: 0, x1: -1, y0: 0, y1: -1, count };
  return { x0, x1, y0, y1, count: ends(x0, x1) && ends(y0, y1) ? count : Infinity };
}

/**
 * The first cell of a range that each box meets, each once, in the order a loop over the range (x, then y) comes to them.
 * Reading only these finds the same boxes in the same order as reading the whole range, however large it is.
 */
export function firstCells(range: CellRange, boxes: Iterable<Box>, cellMm: number): Array<readonly [x: number, y: number]> {
  const columns = new Map<number, Set<number>>();
  for (const box of boxes) {
    const own = cellRange(box, cellMm);
    const x = Math.max(own.x0, range.x0);
    const y = Math.max(own.y0, range.y0);
    if (!(x <= own.x1 && x <= range.x1 && y <= own.y1 && y <= range.y1)) continue;
    const column = columns.get(x);
    if (column) column.add(y);
    else columns.set(x, new Set([y]));
  }
  return [...columns].sort(([a], [b]) => a - b).flatMap(([x, ys]) => [...ys].sort((a, b) => a - b).map((y) => [x, y] as const));
}
