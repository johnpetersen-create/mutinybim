// SPDX-License-Identifier: Apache-2.0

/**
 * How deep a foundation bears against the depth it was asked for, and where
 * anchor bolts go along a sill plate. Arithmetic only: every depth, spacing
 * and exception is stated, and a missing one is never read as zero or as met.
 */

export type DepthStatus = "met" | "short" | "excepted" | "not_applicable" | "not_checked";
export interface DepthCheck { readonly status: DepthStatus; readonly requiredMm: number | null; readonly why: string }

/** A reading of the ground right beside a footing. */
export type CoverRead = { readonly ok: true; readonly lowestGradeMm: number; readonly at: { readonly x: number; readonly y: number } } | { readonly ok: false; readonly why: string };

const TOL = 0.05;

export function depthCheck(coverMm: number | null, noCover: string, requiredMm: number | null, noRequired: string, basis: string): DepthCheck {
  if (requiredMm === null || !Number.isFinite(requiredMm) || requiredMm < 0) return { status: "not_checked", requiredMm: null, why: noRequired };
  if (coverMm === null || !Number.isFinite(coverMm)) return { status: "not_checked", requiredMm, why: noCover };
  return { status: coverMm + TOL >= requiredMm ? "met" : "short", requiredMm, why: basis };
}

/** Bolts through one length of sill plate. */
export interface AnchorCriteria {
  readonly diameterIn: number;
  readonly embedIn: number;
  readonly spacingIn: number;
  /** The end bolt sits this far from the end of the plate, center to end. */
  readonly endMinIn: number;
  readonly endMaxIn: number;
  readonly perPiece: number;
  readonly source: string;
}

/** A plate cut into pieces no longer than the lumber it comes in, evenly, end to end from `u0`. */
export function platePieces(u0: number, u1: number, stockMm: number | null): readonly (readonly [number, number])[] {
  const n = stockMm === null ? 1 : Math.max(1, Math.ceil((u1 - u0) / stockMm - 1e-9));
  return Array.from({ length: n }, (_, i) => [u0 + ((u1 - u0) * i) / n, u0 + ((u1 - u0) * (i + 1)) / n] as const);
}

/** IRC 2021 R403.1.6 exceptions, for a short wall joining offset braced panels: no bolt to 12 in, one in the middle third to 24 in. */
export function shortWallBolts(u0: number, u1: number, blocked: readonly Span[], wallLengthMm = u1 - u0): { readonly at: readonly number[] } | { readonly why: string } | null {
  // A short offcut next to an opening in a long wall is not a short wall.
  // A split plate also cannot claim its own exception at each piece.
  const l = u1 - u0;
  if (Math.abs(wallLengthMm - l) > EPS) return null;
  if (l <= 12 * 25.4 + EPS) return { at: [] };
  if (l > 24 * 25.4 + EPS) return null;
  const at = nearest(clearSpans(u0 + l / 3, u1 - l / 3, blocked), (u0 + u1) / 2);
  return at === null ? { why: "a stud covers the middle third, where its one bolt goes" } : { at: [at] };
}

type Span = readonly [number, number];
const EPS = 1e-6;

/** What is left of [lo, hi] outside every blocked span, in order. */
export function clearSpans(lo: number, hi: number, blocked: readonly Span[]): Span[] {
  const out: Span[] = [];
  let from = lo;
  for (const [a, b] of [...blocked].sort((p, q) => p[0] - q[0] || p[1] - q[1])) {
    if (a > hi) break;
    if (a >= from) out.push([from, a]);
    from = Math.max(from, b);
  }
  if (from <= hi + EPS) out.push([from, Math.max(from, hi)]);
  return out;
}
const nearest = (spans: readonly Span[], at: number): number | null => {
  let best: number | null = null;
  for (const [a, b] of spans) {
    const p = Math.min(b, Math.max(a, at));
    if (best === null || Math.abs(p - at) < Math.abs(best - at) - EPS) best = p;
  }
  return best;
};

/**
 * Bolt centers along a plate from `u0` to `u1`, mm, clear of `blocked` (the
 * studs on it). One bolt sits in each end zone and the rest space out evenly
 * between, moved to the nearest clear spot that keeps every gap within the
 * spacing. It uses the fewest bolts that can do that; if none can, the plate
 * gets none and says why.
 */
export function placeSillBolts(u0: number, u1: number, blocked: readonly Span[], c: AnchorCriteria): { readonly at: readonly number[] } | { readonly why: string } {
  const [min, max, most, dia] = [c.endMinIn * 25.4, c.endMaxIn * 25.4, c.spacingIn * 25.4, c.diameterIn * 25.4];
  if (!Number.isFinite(u1 - u0) || u1 <= u0) return { why: "the plate length must be finite and positive" };
  const spans = clearSpans(u0 + min, u1 - min, blocked);
  if (!spans.length || u1 - u0 < 2 * min) return { why: "it is too short to hold a bolt the stated distance from both ends" };
  const inZone = (lo: number, hi: number, clear: readonly Span[] = spans): Span[] =>
    clear.flatMap(([a, b]): Span[] => (Math.max(a, lo) <= Math.min(b, hi) + EPS ? [[Math.max(a, lo), Math.min(b, hi)]] : []));
  const left = inZone(u0 + min, u0 + max), right = inZone(u1 - max, u1 - min);
  if (!left.length || !right.length) return { why: "a stud covers the whole stretch where an end bolt may go" };
  const gap = 4 * dia, overlap = u1 - u0 <= 2 * max;
  const aimFirst = overlap ? u0 + min : u0 + max, aimLast = overlap ? u1 - min : u1 - max;
  if (c.perPiece === 1 && nearest(left, aimFirst) === nearest(right, aimLast)) {
    const one = nearest(inZone(u1 - max, u1 - min, left), (u0 + u1) / 2);
    if (one !== null) return { at: [one] };
  }
  if (u1 - u0 - 2 * min < gap - EPS) return { why: "its two end bolts would be closer than four bolt diameters" };
  if (most < gap - EPS || !Number.isFinite(most) || !(gap > EPS)) return { why: "the stated spacing cannot leave four bolt diameters between bolts" };

  // Each span at index i can reach an end bolt in exactly i gaps. Expand the
  // next spans backwards by both spacing limits before intersecting the clear
  // stretches. A fixed pair of end bolts can otherwise rule out a valid plate.
  const reachable = [right];
  const maxGaps = Math.floor((u1 - u0 - 2 * min + EPS) / gap);
  for (let n = 1; n <= maxGaps; n++) {
    const previous = reachable[n - 1];
    if (!previous?.length) break;
    const zones: Span[] = [];
    for (const [a, b] of previous) {
      const last = zones.at(-1);
      if (last && a - most <= last[1] + EPS) zones[zones.length - 1] = [last[0], b - gap];
      else zones.push([a - most, b - gap]);
    }
    const next: Span[] = [];
    let j = 0;
    for (const [lo, hi] of zones) {
      while (j < spans.length && (spans[j]?.[1] ?? Infinity) < lo - EPS) j++;
      for (let i = j; i < spans.length; i++) {
        const span = spans[i];
        if (!span || span[0] > hi + EPS) break;
        next.push([Math.max(span[0], lo), Math.min(span[1], hi)]);
      }
    }
    reachable.push(next);
    if (n + 1 < c.perPiece) continue;
    const first = nearest(inZone(u0 + min, u0 + max, next), aimFirst);
    if (first === null) continue;
    const at = [first];
    for (let i = 1; i <= n; i++) {
      const prior = at[i - 1] ?? first;
      const p = nearest(inZone(prior + gap, prior + most, reachable[n - i] ?? []), first + ((aimLast - first) * i) / n);
      if (p === null) break;
      at.push(p);
    }
    if (at.length === n + 1) return { at };
  }
  return { why: "the studs leave no bolt pattern within the stated spacing" };
}
