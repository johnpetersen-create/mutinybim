// SPDX-License-Identifier: Apache-2.0

/**
 * How far an outlet's jet carries, and how fast the air is where it arrives.
 *
 *  - One jet, room temperature: ASHRAE Handbook, Fundamentals (2025), ch. 20,
 *    Eqs. (4) and (5), with 30% off a throw to 50 fpm or less (zone 4).
 *  - Jets in a row: Jiang, Ma and Cheng (2023), Applied Sciences 13, 4143,
 *    Eqs. (3) to (5): momentum adds, so the square of the speed at a point is
 *    the sum of the squares of each jet's speed there. It gives the
 *    Handbook's own result for two merged jets, one outlet of twice the area.
 *  - One warm or cool jet blown straight up or down: Li, Zhang, Zhivov and
 *    Christianson (1993), ASHRAE Transactions 99(1), Eqs. (5) and (6).
 */

/** Spread of a round jet: speed falls as exp(-(r / (c x))² / 2) off its axis. */
const SPREAD = 0.082;
const G_FT_PER_MIN2 = 32.174 * 3600;
/** At this speed or slower the Handbook's zone 4 starts and throw drops by 30%. */
const ZONE_4_FPM = 50;
const ZONE_4_FACTOR = 0.7;

export interface Jet {
  readonly cfm: number;
  /** The area the centerline constant K is published with. */
  readonly areaFt2: number;
  readonly k: number;
}

export const dischargeFpm = (jet: Jet): number => jet.cfm / jet.areaFt2;

/** Centerline speed of one room-temperature jet, held to its discharge speed close to the outlet. */
export const jetVelocity = (jet: Jet, xFt: number): number => Math.min(dischargeFpm(jet), (jet.k * jet.cfm) / (xFt * Math.sqrt(jet.areaFt2)));

const zone4 = (throwFt: number, toFpm: number): number => (toFpm <= ZONE_4_FPM ? throwFt * ZONE_4_FACTOR : throwFt);

/** Throw of one jet to a terminal velocity. Zero when it leaves slower than that. */
export const jetThrow = (jet: Jet, toFpm: number): number => (dischargeFpm(jet) <= toFpm ? 0 : zone4((jet.k * jet.cfm) / (toFpm * Math.sqrt(jet.areaFt2)), toFpm));

/**
 * How much faster the air is `xFt` out from outlet `at` than its own jet alone,
 * for outlets at `positionsFt` along the row. `relative` is each jet's speed
 * over the speed of the jet at `at`.
 */
export function mergedFactor(xFt: number, positionsFt: readonly number[], at: number, relative: (index: number) => number): number {
  const here = positionsFt[at] ?? 0;
  let squares = 0;
  positionsFt.forEach((p, i) => {
    const off = (p - here) / (SPREAD * xFt);
    if (Math.abs(off) < 6) squares += relative(i) ** 2 * Math.exp(-(off * off));
  });
  return Math.sqrt(squares);
}

export interface RowJets {
  readonly positionsFt: readonly number[];
  readonly jets: readonly Jet[];
}

/** Outlets worth checking for the fastest air: both ends, the strongest, and a spread between. */
function sampled(row: RowJets): number[] {
  const n = row.jets.length;
  const strongest = row.jets.reduce((best, j, i) => (j.cfm > (row.jets[best]?.cfm ?? 0) ? i : best), 0);
  const spread = Array.from({ length: 25 }, (_, i) => Math.round((i * (n - 1)) / 24));
  return [...new Set([...spread, strongest])];
}

/** The fastest air `xFt` out from the row, with neighbouring jets merged, room temperature. */
export function rowVelocity(row: RowJets, xFt: number): number {
  const speeds = row.jets.map((j) => jetVelocity(j, xFt));
  let best = 0;
  for (const i of sampled(row)) {
    const jet = row.jets[i];
    const own = speeds[i];
    if (!jet || !own) continue;
    const merged = own * mergedFactor(xFt, row.positionsFt, i, (j) => (speeds[j] ?? 0) / own);
    best = Math.max(best, Math.min(merged, dischargeFpm(jet)));
  }
  return best;
}

/** Throw of the merged row to a terminal velocity. */
export function rowThrow(row: RowJets, toFpm: number): number {
  let low = 0.01;
  if (rowVelocity(row, low) <= toFpm) return 0;
  let high = 1;
  while (rowVelocity(row, high) > toFpm && high < 10_000) high *= 2;
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2;
    if (rowVelocity(row, mid) > toFpm) low = mid;
    else high = mid;
  }
  return zone4(high, toFpm);
}

export interface Buoyancy {
  /** The jet's temperature decay constant K2. */
  readonly k2: number;
  /** Positive when buoyancy pushes the way the jet blows (cool air down, warm air up), °F. */
  readonly deltaF: number;
  /** Mean of the supply and room temperatures, °R. */
  readonly meanR: number;
}

/** The buoyancy term of Eq. (6) at 1 ft: it grows with the square of distance. */
function buoyancyPerFt2(jet: Jet, b: Buoyancy): number {
  const archimedes = (G_FT_PER_MIN2 * Math.sqrt(jet.areaFt2) * b.deltaF) / (b.meanR * dischargeFpm(jet) ** 2);
  return ((2.5 * b.k2) / jet.k ** 2) * (archimedes / jet.areaFt2);
}

/** What buoyancy multiplies a vertical jet's speed by at `xFt`, or null where it has stopped the jet. */
export function buoyancyFactor(jet: Jet, xFt: number, b: Buoyancy): number | null {
  const cube = 1 + buoyancyPerFt2(jet, b) * xFt * xFt;
  return cube > 0 ? Math.cbrt(cube) : null;
}

/** Where buoyancy stops a jet blown against it, or null when it helps the jet along. */
export function jetStopsAt(jet: Jet, b: Buoyancy): number | null {
  const per = buoyancyPerFt2(jet, b);
  return per < 0 ? Math.sqrt(-1 / per) : null;
}

/** Angle of an outlet at `clock` o'clock away from straight down, degrees. */
export const offDownDeg = (clock: number): number => Math.abs(clock * 30 - 180);

/** Distance along the jet from the bottom of the duct to a height, for outlets that point below horizontal (Eq. (15)). */
export function throwNeeded(clock: number, bottomFt: number, heightFt: number): number | null {
  const angle = offDownDeg(clock);
  return angle < 89.9 && bottomFt > heightFt ? (bottomFt - heightFt) / Math.cos((angle * Math.PI) / 180) : null;
}
