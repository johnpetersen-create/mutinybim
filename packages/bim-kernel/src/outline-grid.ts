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

  add(item: T): void {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of item.outline) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    if (!Number.isFinite(x0)) return;
    const i0 = Math.floor(x0 / this.cellSize), i1 = Math.floor(x1 / this.cellSize);
    const j0 = Math.floor(y0 / this.cellSize), j1 = Math.floor(y1 / this.cellSize);
    const entry: Entry<T> = { id: this.count++, item };
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > MAX_CELLS || ![i0, i1, j0, j1].every(Number.isSafeInteger)) {
      this.wide.push(entry);
      return;
    }
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const k = cellKey(i, j);
        const list = this.cells.get(k);
        if (list) list.push(entry);
        else this.cells.set(k, [entry]);
      }
    }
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
