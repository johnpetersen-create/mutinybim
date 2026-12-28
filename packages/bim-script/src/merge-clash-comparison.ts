// SPDX-License-Identifier: Apache-2.0
import { clashComparisonKey as key, type Finding } from "@permitzip/bim-lint";

export interface ClashDelta {
  readonly introduced: readonly Finding[];
  readonly inherited: readonly Finding[];
  readonly resolved: readonly Finding[];
}

/** Preserve multiplicity, including the same IFC GlobalId in different linked files. */
export function clashDelta(before: readonly Finding[], after: readonly Finding[]): ClashDelta {
  const counts = new Map<string, number>();
  for (const f of before) counts.set(key(f), (counts.get(key(f)) ?? 0) + 1);
  const introduced: Finding[] = [];
  const inherited: Finding[] = [];
  for (const f of after) {
    const id = key(f);
    const count = counts.get(id) ?? 0;
    if (count) {
      inherited.push(f);
      counts.set(id, count - 1);
    } else introduced.push(f);
  }
  const resolved = before.filter(f => {
    const id = key(f);
    const count = counts.get(id) ?? 0;
    if (!count) return false;
    counts.set(id, count - 1);
    return true;
  });
  return { introduced, inherited, resolved };
}
