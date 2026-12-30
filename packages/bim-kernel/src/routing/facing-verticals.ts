// SPDX-License-Identifier: Apache-2.0
import type { Vec2 } from "../types";
import type { RunPoint } from "./types";

const FT = 304.8;
const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** A route between two upright ends: up (or down) to `elevationMm`, over through `points`, then on to the other end. */
export interface UprightPath {
  readonly elevationMm: number;
  readonly points: readonly Vec2[];
}

/**
 * Ways between an end that faces up and one that faces down above it (or the other way round): straight on when they line
 * up, otherwise a level leg between them, direct or with one square corner. Halfway is tried first, then a foot from
 * either end, so whichever end needs more room for its elbow gets it. Empty when the ends don't face each other.
 */
export function uprightPaths(a: { readonly position: RunPoint; readonly direction: RunPoint }, b: { readonly position: RunPoint; readonly direction: RunPoint }, corners: readonly Vec2[]): readonly UprightPath[] {
  const sign = Math.sign(a.direction.z);
  const gap = (b.position.z - a.position.z) * sign;
  if (sign === 0 || Math.sign(b.direction.z) !== -sign || gap <= 0) return [];
  const heights = [gap / 2, ...(gap > 2 * FT ? [FT, gap - FT] : [])].map((h) => r3(a.position.z + sign * h));
  if (Math.hypot(b.position.x - a.position.x, b.position.y - a.position.y) <= 1) return heights.slice(0, 1).map((elevationMm) => ({ elevationMm, points: [] }));
  return heights.flatMap((elevationMm) => [[], ...corners.map((c) => [c])].map((points) => ({ elevationMm, points })));
}
