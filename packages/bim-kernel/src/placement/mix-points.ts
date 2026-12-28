// SPDX-License-Identifier: Apache-2.0
import type { Vec2 } from "../types";

/**
 * Shares points out between kinds by weight, in groups of neighbours. The same input always gives the same answer.
 */
export interface MixKind {
  readonly key: string;
  /** Its part of the whole beside the other weights: 2 beside 1 and 1 is half. */
  readonly weight: number;
  /** The fewest it may get. Default 1. */
  readonly atLeast?: number;
}

export interface MixPoint {
  readonly at: Vec2;
  /** The kind already standing here. It stays, and counts towards that kind's share. */
  readonly keep?: string;
}

export type MixPointsResult =
  /** `keys` in the points' order, `counts` in the kinds' order. */
  | { readonly ok: true; readonly keys: readonly string[]; readonly counts: readonly number[] }
  | { readonly ok: false; readonly problem: string };

/** Whole counts nearest the weights (largest remainders), adding up to `total`. */
function shares(kinds: readonly MixKind[], total: number): number[] {
  // A common scale leaves the shares unchanged and prevents a finite weight
  // overflowing when multiplied by the count or added to another weight.
  const scale = kinds.reduce((m, k) => Math.max(m, k.weight), 0);
  const sum = kinds.reduce((t, k) => t + k.weight / scale, 0);
  const exact = kinds.map((k) => (total * (k.weight / scale)) / sum);
  // A product a rounding error under a whole number is that number.
  const counts = exact.map((e) => Math.floor(e + 1e-9));
  const order = exact.map((e, i) => ({ i, rest: e - (counts[i] ?? 0) })).sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (let left = total - counts.reduce((t, c) => t + c, 0), n = 0; left > 0; left--, n++) {
    const i = order[n % order.length]?.i ?? 0;
    counts[i] = (counts[i] ?? 0) + 1;
  }
  return counts;
}

/** `groupSize` 1 spreads the kinds as evenly as they go. More keeps that many of a kind together. */
export function mixPoints(points: readonly MixPoint[], kinds: readonly MixKind[], groupSize = 1): MixPointsResult {
  const bad = (problem: string): MixPointsResult => ({ ok: false, problem });
  if (kinds.length < 2) return bad("a mix needs at least two kinds");
  const existing = new Map(kinds.map((k) => [k.key, 0]));
  if (kinds.some((k) => typeof k.key !== "string" || !k.key.trim())) return bad("each kind needs a nonempty name");
  if (existing.size !== kinds.length) return bad("each kind needs its own name");
  for (const k of kinds) {
    if (!Number.isFinite(k.weight) || k.weight <= 0) return bad(`the weight of ${k.key} must be more than zero`);
    if (k.atLeast !== undefined && (!Number.isInteger(k.atLeast) || k.atLeast < 1)) return bad(`the fewest of ${k.key} is a whole number of at least 1`);
  }
  if (!Number.isInteger(groupSize) || groupSize < 1) return bad("the group size is a whole number of at least 1");
  for (const { at, keep } of points) {
    if (!Number.isFinite(at.x) || !Number.isFinite(at.y)) return bad("each point needs finite coordinates");
    if (keep === undefined) continue;
    const count = existing.get(keep);
    if (count === undefined) return bad(`unknown existing kind: ${keep}`);
    existing.set(keep, count + 1);
  }
  const counts = shares(kinds, points.length);
  const short = kinds.flatMap((k, i) => ((counts[i] ?? 0) < (k.atLeast ?? 1) ? [`${k.key} gets ${counts[i] ?? 0} of at least ${k.atLeast ?? 1}`] : []));
  if (short.length > 0) return bad(`${points.length} places are too few for this mix: ${short.join(", ")}`);

  const keys = points.map((p) => p.keep);
  const left = kinds.map((k, i) => {
    const kept = existing.get(k.key) ?? 0;
    const target = counts[i] ?? 0;
    return { key: k.key, target, open: target - kept, needed: Math.max(0, (k.atLeast ?? 1) - kept) };
  });
  // A kept surplus can only take a slot that another kind can spare.
  let over = 0;
  for (const k of left) if (k.open < 0) [over, k.open] = [over - k.open, 0];
  for (; over > 0; over--) {
    const spare = left.filter((k) => k.open > k.needed);
    if (!spare.length) return bad("existing points leave too few places for the requested minimum counts");
    spare.reduce((a, b) => (b.open > a.open ? b : a)).open--;
  }
  const free = new Set(points.flatMap((p, i) => (p.keep === undefined ? [i] : [])));
  let cursor = 0;
  while (free.size > 0) {
    // The kind furthest behind its share comes next, so groups of one kind are spread through the area.
    const next = left.filter((k) => k.open > 0).reduce((a, b) => (b.open / b.target > a.open / a.target ? b : a));
    while (!free.has(cursor)) cursor++;
    const from = points[cursor]?.at;
    if (!from) break;
    if (groupSize === 1 || next.open === 1) {
      keys[cursor] = next.key;
      free.delete(cursor);
      next.open--;
      continue;
    }
    const group = [...free].map((i) => ({ i, d: Math.hypot((points[i]?.at.x ?? 0) - from.x, (points[i]?.at.y ?? 0) - from.y) }))
      .sort((a, b) => a.d - b.d || a.i - b.i).slice(0, Math.min(groupSize, next.open));
    for (const { i } of group) {
      keys[i] = next.key;
      free.delete(i);
    }
    next.open -= group.length;
  }
  const named = keys.map((k) => k ?? "");
  return { ok: true, keys: named, counts: kinds.map((k) => named.filter((n) => n === k.key).length) };
}
