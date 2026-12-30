// SPDX-License-Identifier: Apache-2.0

/**
 * Vertical forces in a shear wall segment's chords, kept apart from any capacity.
 *
 * Free body: one full-height segment of length `b` and height `h`, taken as rigid, on two vertical supports, its
 * chords (hold-downs and end posts), each `e` in from its end, so `d = b - 2e` apart. On it: the shear `V` at its top,
 * whose couple with the base shear is the overturning `M = V·h`; and its dead load `D` factored by the `f` the
 * engineer states, `x` from the start. Compression positive. Moments about each chord give the other:
 *
 *   dead share     Ds = f·D·(b - e - x)/d at the start,  De = f·D·(x - e)/d at the end;  Ds + De = f·D
 *   overturning    M/d, down on the chord the wall rocks onto, up on the other
 *   chord force    D's share there, plus or minus M/d
 *
 * Nothing is clamped: when the dead load outweighs the overturning both chords compress, and the lifting side's
 * surplus goes down with it, so the two always add up to f·D. The shear reverses; the dead load does not.
 *
 *   tension      T = max(0, M/d - Ds, M/d - De)
 *   compression  C = max(0, M/d + Ds, M/d + De)
 *
 * A supplied factored uniform uplift U acts at midspan, subtracting U/2 from each
 * chord reaction. The two signed reactions then sum to f·D − U, including when
 * both ends lift. Report the resulting maximum tension and compression separately.
 *
 * These are gravity-plus-lateral forces in the one condition the resisting dead load factor describes: the one that
 * governs uplift. C is not the greatest chord compression with full gravity and live load. With no dead load factor
 * they are the lateral forces alone.
 */

/** A segment's dead load, unfactored: its size, N, and its moment about the segment's start, N·mm (size times `x`). */
export interface SegmentDead {
  readonly force: number;
  readonly moment: number;
}

/** Dead loads along a segment added up: each a force, N, at a distance from its start, mm. */
export const segmentDead = (loads: readonly { readonly force: number; readonly atMm: number }[]): SegmentDead =>
  loads.reduce((t, l) => ({ force: t.force + l.force, moment: t.moment + l.force * l.atMm }), { force: 0, moment: 0 });

export interface OverturningInput {
  /** N. */
  readonly shear: number;
  /** mm. */
  readonly heightMm: number;
  readonly lengthMm: number;
  /** mm from each end to the chord's centroid. */
  readonly offsetMm: number;
  readonly dead: SegmentDead;
  readonly deadFactor: number;
  /** Upward resultant of the factored uniform vertical action, N, before the dead-load credit. */
  readonly uniformUpliftN?: number;
  /** What the overturning is divided by where it is not the arm between the chords: a perforated wall's Co·Σb (SDPWS Eq. 4.3-8). */
  readonly coupleArmMm?: number;
}

export type Overturning =
  | {
    readonly ok: true; readonly moment: number; readonly arm: number;
    /** The factored dead load's moment about the chord the wall rocks onto: the less of the two ways, N·mm. */
    readonly resisting: number;
    /** Factored uniform uplift moment about either chord, N·mm. */
    readonly upliftMoment: number;
    /** M/d, N. */
    readonly couple: number;
    /** The factored dead load's share at each chord, N, compression positive. They add up to it. */
    readonly deadAt: readonly [start: number, end: number];
    readonly tension: number; readonly compression: number;
  }
  | { readonly ok: false; readonly why: string };

export function segmentOverturning(i: OverturningInput): Overturning {
  const arm = i.lengthMm - 2 * i.offsetMm;
  // A length in feet minus two equal offsets in inches can leave a positive
  // floating-point remainder (e.g. 8 ft minus 2 x 48 in). No couple exists.
  if (!(arm > 4 * Number.EPSILON * i.lengthMm)) return { ok: false, why: "the stated hold-down offset, taken in from each end, leaves no arm on this segment" };
  const moment = Math.abs(i.shear) * i.heightMm;
  const couple = moment / (i.coupleArmMm ?? arm);
  const end = (i.deadFactor * (i.dead.moment - i.dead.force * i.offsetMm)) / arm;
  const start = i.deadFactor * i.dead.force - end;
  const least = Math.min(start, end);
  const lift = (i.uniformUpliftN ?? 0) / 2;
  return { ok: true, moment, arm, resisting: least * arm, upliftMoment: lift * arm, couple, deadAt: [start, end], tension: Math.max(0, couple + lift - least), compression: Math.max(0, couple + Math.max(start, end) - lift) };
}

/** lb in N. */
export const LB_N = 4.4482216152605;
/** plf in N/mm. */
export const PLF_N_PER_MM = LB_N / 304.8;
/** psf in N/mm². */
export const PSF_N_PER_MM2 = LB_N / (304.8 * 304.8);
