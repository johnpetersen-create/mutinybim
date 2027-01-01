// SPDX-License-Identifier: Apache-2.0
import { diaphragmShearAt, type StoryCaseInput } from "./lateral-engine";
import { extentAlong, perpOf, type LateralDirection } from "./lateral-geometry";

/**
 * A diaphragm beside an opening through it, by statics.
 *
 * SDPWS 2021 has no rule of its own for an opening in a diaphragm. What is
 * worked out here is the common statics: at each section through the opening
 * the diaphragm's shear is carried by the sheathing left there, evenly along
 * it. Each strip beside the opening then bends over the opening's length with
 * no moment at its middle, so a strip carrying V over half the length L, d
 * deep, needs V x (L/2) / d along its edge at the opening's corner. V/d is the
 * unit shear v, the same in every strip, so that tie is v x L/2.
 *
 * The strip's share of the load landing on it, the stiffness of unequal
 * strips, and the way the tie runs on past the corner are not in it.
 */
export interface DiaphragmOpeningDemand {
  /** Which of the diaphragm's openings, from 1. */
  readonly opening: number;
  readonly dir: LateralDirection;
  /** The greatest unit shear in the sheathing beside it, N/mm. */
  readonly shear: number;
  /** The force along its edge at a corner, N. */
  readonly tie: number;
  /** Its length across the load, and the sheathing left beside it there, mm. */
  readonly lengthMm: number;
  readonly netMm: number;
}

export function diaphragmOpenings(input: StoryCaseInput, lineForces: ReadonlyMap<string, number>, dir: LateralDirection): DiaphragmOpeningDemand[] {
  const shear = diaphragmShearAt(input, lineForces, dir);
  const shearAt = (s: number) => Math.abs(shear(s));
  // The lines and loads, and every corner of the outline and of the other openings: the depth changes there.
  const kinks = [...[input.shape.outline, ...input.shape.holes].flatMap((poly) => poly.map((p) => perpOf(dir, p))), ...input.lines.filter((l) => l.dir === dir).map((l) => l.position), ...input.points.filter((p) => p.dir === dir).map((p) => p.position)];
  return input.shape.holes.flatMap((hole, k) => {
    const at = hole.map((p) => perpOf(dir, p));
    const [s0, s1] = [Math.min(...at), Math.max(...at)];
    if (s1 - s0 < 4) return [];
    const inside = [s0 + 1, (s0 + s1) / 2, s1 - 1, ...kinks.flatMap((x) => [x - 1, x + 1]).filter((x) => x > s0 && x < s1)];
    const worst = inside.map((s) => ({ v: shearAt(s), net: extentAlong(input.shape, dir, s).reduce((t, [a, b]) => t + b - a, 0) })).reduce((m, x) => (x.net > 0 && x.v / x.net > m.v / m.net ? x : m), { v: 0, net: 1 });
    if (worst.v === 0) return [];
    const unit = worst.v / worst.net;
    return [{ opening: k + 1, dir, shear: unit, tie: (unit * (s1 - s0)) / 2, lengthMm: s1 - s0, netMm: worst.net }];
  });
}
