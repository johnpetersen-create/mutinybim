// SPDX-License-Identifier: Apache-2.0
/** An ordered interval. Give both sets of stretches and the tolerance in the same units. */
export type Stretch = readonly [number, number];

/** Overlapping stretches as one, in order. */
export function joinStretches(stretches: readonly Stretch[]): Stretch[] {
  const out: [number, number][] = [];
  for (const [a, b] of [...stretches].sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** Length covered in the stretches' units. Overlaps and repeated spans count once. */
export function coveredStretchLength(stretches: readonly Stretch[]): number {
  return joinStretches(stretches).reduce((total, [from, to]) => total + (to - from), 0);
}

/** What is left of `of` outside `covered`, stretches shorter than `tolerance` left out. */
export function uncoveredStretches(of: readonly Stretch[], covered: readonly Stretch[], tolerance = 0): Stretch[] {
  const cuts = joinStretches(covered);
  return of.flatMap(([a, b]) => {
    const out: Stretch[] = [];
    let from = a;
    for (const [c, d] of cuts) {
      if (d <= from || c >= b) continue;
      if (c > from) out.push([from, c]);
      from = d;
    }
    if (b > from) out.push([from, b]);
    return out;
  }).filter(([a, b]) => b - a > tolerance);
}
