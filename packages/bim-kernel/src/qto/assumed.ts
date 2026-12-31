import type { AssumedQuantity } from "./types";

export type { AssumedQuantity };

/** Counting the elements whose quantity rests on a value nobody stated, as takeoff lines are added up, split and carried. */

/** `a` with `b` added, or taken off, in a stable order; undefined when nothing is left. */
export function sumAssumed(a: readonly AssumedQuantity[] | undefined, b: readonly AssumedQuantity[] | undefined, sign: 1 | -1 = 1): readonly AssumedQuantity[] | undefined {
  if (!b) return a;
  const counts = new Map((a ?? []).map((x) => [x.basis, x.elementCount]));
  for (const { basis, elementCount } of b) counts.set(basis, (counts.get(basis) ?? 0) + sign * elementCount);
  const left = [...counts].filter(([, n]) => n > 0).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
  return left.length > 0 ? left.map(([basis, elementCount]) => ({ basis, elementCount })) : undefined;
}

/** `line` with exactly this `assumed`, and no key for it when there is none. */
export function withAssumed<T extends { readonly assumed?: readonly AssumedQuantity[] }>(line: T, assumed: readonly AssumedQuantity[] | undefined): T {
  if (line.assumed === assumed) return line;
  const { assumed: _was, ...rest } = line;
  return (assumed ? { ...rest, assumed } : rest) as T;
}

/** Elements counted by what each one's quantity assumes; undefined when none assumes anything. */
export function countAssumed(bases: Iterable<string>): readonly AssumedQuantity[] | undefined {
  let out: readonly AssumedQuantity[] | undefined;
  for (const basis of bases) out = sumAssumed(out, [{ basis, elementCount: 1 }]);
  return out;
}
