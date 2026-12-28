import * as THREE from "three";

/** A stretch of triangles, or of line pieces. */
export interface Stretch {
  first: number;
  count: number;
}

/** The stretches that belong to one owner, in order. */
export function ownedStretches(owners: ArrayLike<number>, owner: number): Stretch[] {
  const out: Stretch[] = [];
  let last: Stretch | undefined;
  for (let i = 0; i < owners.length; i++) {
    if (owners[i] !== owner) last = undefined;
    else if (last) last.count++;
    else out.push(last = { first: i, count: 1 });
  }
  return out;
}

/** What is out of a buffer now: the way to put it back, and its numbers by where they go. */
type Taken = Map<() => void, readonly { readonly from: number; readonly was: ArrayLike<number> }[]>;
const taken = new WeakMap<THREE.BufferAttribute, Taken>();

/**
 * Take some of what a buffer draws out of the picture: its corners go on one
 * point, which draws nothing. `size` is how many numbers one triangle or line
 * has in it. Only these stretches go to the graphics card again. Returns the
 * way to put the same numbers back, or null when nothing was drawn there. It
 * does nothing once they are back (`showStretches`).
 */
export function hideStretches(held: THREE.BufferAttribute, stretches: readonly Stretch[], size: number): (() => void) | null {
  const kept = stretches.map(({ first, count }) => ({ from: first * size, was: held.array.slice(first * size, (first + count) * size) })).filter(({ was }) => was.some((n) => n !== 0));
  if (kept.length === 0) return null;
  const changed = () => {
    for (const { from, was } of kept) held.addUpdateRange(from, was.length);
    held.needsUpdate = true;
  };
  for (const { from, was } of kept) held.array.fill(0, from, from + was.length);
  changed();
  const out: Taken = taken.get(held) ?? new Map<() => void, typeof kept>();
  taken.set(held, out);
  const show = () => {
    if (!out.delete(show)) return;
    for (const { from, was } of kept) held.array.set(was, from);
    changed();
  };
  out.set(show, kept);
  return show;
}

/** Put back whatever is out of a buffer. */
export function showStretches(held: THREE.BufferAttribute): void {
  for (const show of taken.get(held)?.keys() ?? []) show();
}

/** Read a buffer as it is with nothing out of it. The picture stays as it is. */
export function readWhole<T>(held: THREE.BufferAttribute | null, read: () => T): T {
  const out = held ? [...(taken.get(held)?.values() ?? [])].flat() : [];
  if (!held || out.length === 0) return read();
  // The last one out goes back first, so what was whole before any of them comes out on top.
  for (const { from, was } of out.slice().reverse()) held.array.set(was, from);
  try {
    return read();
  } finally {
    for (const { from, was } of out) held.array.fill(0, from, from + was.length);
  }
}
