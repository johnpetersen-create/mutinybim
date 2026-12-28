// SPDX-License-Identifier: Apache-2.0
import { bar, developmentLength, type BarSize } from "../aci-concrete";

/** Hooks, laps and bends of uncoated bars in normal weight concrete, ACI 318-19 Chapter 25. Inches. */

/** 25.4.3.1: a standard hook's development. `spacingIn` between hooks; under six bar diameters without ties the bars crowd each other. Side cover off the hook's plane is taken as six diameters or more, so not for the last bar at a free end. */
export function hookLength(size: BarSize, fy: number, fc: number, spacingIn: number): number {
  const { db } = bar(size), crowded = spacingIn < 6 * db || size === "#14" || size === "#18" ? 1.6 : 1, strength = fc < 6000 ? fc / 15_000 + 0.6 : 1;
  return Math.max(((fy * crowded * strength) / (55 * Math.min(Math.sqrt(fc), 100))) * db ** 1.5, 8 * db, 6);
}
/** Inside radius of a standard bend (25.3.1). */
export const bendRadius = (size: BarSize): number => { const { db } = bar(size); return (db <= 1 ? 3 : db <= 1.41 ? 4 : 5) * db; };
/** What a 90 degree hook reaches past the bar's line: its bend and 12 diameters straight (25.3.1). */
export const hookDrop = (size: BarSize): number => bendRadius(size) + 13 * bar(size).db;
/** 25.4.2.4 in tension; `high` with more than 12 in of fresh concrete under a level bar (25.4.2.5). */
export const straightLength = (size: BarSize, fy: number, fc: number, coverIn: number, spacingIn: number, high = false): number => Math.max(12, developmentLength(size, fy, fc, 1, coverIn + bar(size).db / 2, spacingIn).ld * (high ? 1.3 : 1));
/** A Class B tension lap (25.5.2.1); two sizes by 25.5.2.2. */
export function lapLength(a: BarSize, b: BarSize, fy: number, fc: number, coverIn: number, spacingIn: number): number {
  const [small, large] = bar(a).db <= bar(b).db ? [a, b] : [b, a], of = (s: BarSize) => straightLength(s, fy, fc, coverIn, spacingIn);
  return Math.max(12, 1.3 * of(small), of(large));
}
/** Steel at 490 lb/ft3, by the foot. */
export const barWeight = (size: BarSize): number => (bar(size).area * 490) / 144;
