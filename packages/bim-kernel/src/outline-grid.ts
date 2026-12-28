// SPDX-License-Identifier: Apache-2.0
import type { Vec2 } from "./types";

/** Very broad outlines (a whole roof, a paper background) stay in a separate list. */
const MAX_CELLS = 256;

function cellKey(i: number, j: number): number {
  return i * 1_000_003 + j;
}

/** An item with its place in insertion order. */
interface Entry<T> {
  readonly id: number;
  readonly item: T;
}

/** An outline index in model or paper coordinates. Items keep insertion order within each bucket. */
export class OutlineGrid<T extends { readonly outline: readonly Vec2[] }> {
  private readonly cells = new Map<number, Entry<T>[]>();
  private readonly wide: Entry<T>[] = [];
  private count = 0;

  constructor(
    private readonly cellSize: number,
    private readonly contains: (outline: readonly Vec2[], at: Vec2) => boolean,
    items?: Iterable<T>,
  ) {
    if (items) for (const item of items) this.add(item);
  }

  private cellsFor(outline: readonly Vec2[], pad: number) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of outline) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    if (!Number.isFinite(x0)) return;
    const i0 = Math.floor((x0 - pad) / this.cellSize), i1 = Math.floor((x1 + pad) / this.cellSize);
    const j0 = Math.floor((y0 - pad) / this.cellSize), j1 = Math.floor((y1 + pad) / this.cellSize);
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > MAX_CELLS || ![i0, i1, j0, j1].every(Number.isSafeInteger)) {
      return null;
    }
    return { i0, i1, j0, j1 };
  }

  add(item: T): void {
    const span = this.cellsFor(item.outline, 0);
    if (span === undefined) return;
    const entry: Entry<T> = { id: this.count++, item };
    if (span === null) {
      this.wide.push(entry);
      return;
    }
    const { i0, i1, j0, j1 } = span;
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const k = cellKey(i, j);
        const list = this.cells.get(k);
        if (list) list.push(entry);
        else this.cells.set(k, [entry]);
      }
    }
  }

  /** Candidates sharing cells with a padded outline, once per insertion and in
   * insertion order. The caller still checks exact geometry. A very broad query
   * scans the occupied cells instead of iterating an unbounded rectangle. */
  candidates(outline: readonly Vec2[], pad = 0): T[] {
    const span = this.cellsFor(outline, pad);
    if (span === undefined) return [];
    const hits = new Set(this.wide);
    if (span === null) {
      for (const list of this.cells.values()) for (const entry of list) hits.add(entry);
    } else {
      for (let i = span.i0; i <= span.i1; i++) {
        for (let j = span.j0; j <= span.j1; j++) {
          for (const entry of this.cells.get(cellKey(i, j)) ?? []) hits.add(entry);
        }
      }
    }
    return [...hits].sort((a, b) => a.id - b.id).map((entry) => entry.item);
  }

  private bucket(p: Vec2): readonly Entry<T>[] {
    return this.cells.get(cellKey(Math.floor(p.x / this.cellSize), Math.floor(p.y / this.cellSize))) ?? [];
  }

  /** Broad phase for a rectangle. Includes wide items and preserves insertion order.
   * Bound the cell walk even when an imported drawing has very distant endpoints. */
  nearBox(min: Vec2, max: Vec2): readonly T[] {
    const i0 = Math.floor(min.x / this.cellSize), i1 = Math.floor(max.x / this.cellSize);
    const j0 = Math.floor(min.y / this.cellSize), j1 = Math.floor(max.y / this.cellSize);
    const entries = new Set(this.wide);
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > MAX_CELLS || ![i0, i1, j0, j1].every(Number.isSafeInteger)) {
      // Scan occupied buckets only. The same entry can occur in several cells.
      for (const list of this.cells.values()) {
        for (const entry of list) entries.add(entry);
      }
    } else {
      for (let i = i0; i <= i1; i++) {
        for (let j = j0; j <= j1; j++) {
          for (const entry of this.cells.get(cellKey(i, j)) ?? []) entries.add(entry);
        }
      }
    }
    return [...entries].sort((a, b) => a.id - b.id).map(({ item }) => item);
  }

  /** Preserve surface lookup order: nearby surfaces first, then broad surfaces. */
  at(p: Vec2): T[] {
    const out: T[] = [];
    for (const list of [this.bucket(p), this.wide]) {
      for (const { item } of list) {
        if (this.contains(item.outline, p)) out.push(item);
      }
    }
    return out;
  }

  /** For geometric ties, preserve insertion order across local and broad outlines. */
  inOrderAt(p: Vec2): T[] {
    const local = this.bucket(p);
    const out: T[] = [];
    let i = 0, j = 0;
    while (i < local.length || j < this.wide.length) {
      const near = local[i], broad = this.wide[j];
      const next = near && (!broad || near.id < broad.id) ? near : broad;
      if (!next) break;
      if (next === near) i++;
      else j++;
      if (this.contains(next.item.outline, p)) out.push(next.item);
    }
    return out;
  }

  /** For opaque paint, merge the two lists newest first and stop at the first covering outline. */
  lastAt(p: Vec2): T | undefined {
    const local = this.bucket(p);
    let i = local.length - 1, j = this.wide.length - 1;
    for (;;) {
      const near = i >= 0 ? local[i] : undefined, broad = j >= 0 ? this.wide[j] : undefined;
      const newest = near && (!broad || near.id > broad.id) ? near : broad;
      if (!newest) return undefined;
      if (newest === near) i--;
      else j--;
      if (this.contains(newest.item.outline, p)) return newest.item;
    }
  }
}
