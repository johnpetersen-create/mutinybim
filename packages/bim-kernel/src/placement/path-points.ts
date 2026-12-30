// SPDX-License-Identifier: Apache-2.0
/** Places at a set spacing beside a path (#218). Pure geometry: what stands on them is the caller's. */
import { distance, pointSegmentDistanceMm } from "../geometry";
import type { Vec2 } from "../types";

export type PathSide = "left" | "right";
export interface PathPointsSpec {
  /** The path's line, two or more corners, in the order it is walked. */
  readonly path: readonly Vec2[];
  readonly sides: readonly PathSide[];
  /** From the line to each place, mm. */
  readonly offsetMm: number;
  /** Along the line, mm. */
  readonly spacingMm: number;
  /** Kept clear at both ends, mm. */
  readonly endSetbackMm: number;
  /** More places than this is refused. */
  readonly maxPoints: number;
}
export interface PathPoint {
  readonly side: PathSide;
  /** Counted from the path's start. */
  readonly number: number;
  readonly stationMm: number;
  /** To the whole millimetre, as the model keeps a placed part. */
  readonly at: Vec2;
  /** A bend brings another part of the path closer than the offset. */
  readonly nearPath: boolean;
}
export type PathPointsResult =
  | { readonly ok: true; readonly pathLengthMm: number; readonly points: readonly PathPoint[] }
  | { readonly ok: false; readonly reason: "bad_input" | "too_short" | "too_many"; readonly problem: string };

/** Rounding a place to the millimetre moves it by less than this. */
export const PATH_POINT_SLACK_MM = 1;

/** One unit to the left of a leg. */
function normalOf(leg: { readonly a: Vec2; readonly b: Vec2 }): Vec2 {
  const length = distance(leg.a, leg.b);
  return { x: -(leg.b.y - leg.a.y) / length, y: (leg.b.x - leg.a.x) / length };
}

/**
 * The length left over after the last whole spacing is shared between the ends. So the path walked the other way, with
 * its sides swapped, gives the same places.
 */
export function pathPoints(spec: PathPointsSpec): PathPointsResult {
  const { path, offsetMm, spacingMm, endSetbackMm } = spec;
  const bad = (problem: string): PathPointsResult => ({ ok: false, reason: "bad_input", problem });
  if (path.length < 2) return bad("the path needs two or more points");
  if (path.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return bad("a path point is not a number");
  if (!Number.isFinite(offsetMm) || offsetMm <= 0) return bad("offset must be more than 0");
  if (!Number.isFinite(spacingMm) || spacingMm < PATH_POINT_SLACK_MM) return bad("spacing must be more than 0");
  if (!Number.isFinite(endSetbackMm) || endSetbackMm < 0) return bad("the end setback can't be negative");
  const legs = path.slice(1).map((b, i) => ({ a: path[i] ?? b, b }));
  const lengths = legs.map((l) => distance(l.a, l.b));
  const same = lengths.findIndex((l) => l < PATH_POINT_SLACK_MM);
  if (same >= 0) return bad(`path points ${same + 1} and ${same + 2} are at the same place`);
  const pathLengthMm = lengths.reduce((a, b) => a + b, 0);
  const room = pathLengthMm - 2 * endSetbackMm;
  if (room < 0) return { ok: false, reason: "too_short", problem: "the path is shorter than its two end setbacks" };
  const gaps = Math.floor(room / spacingMm + 1e-9);
  const count = (gaps + 1) * spec.sides.length;
  if (count > spec.maxPoints) return { ok: false, reason: "too_many", problem: `${count} places fit along the path, more than ${spec.maxPoints}` };
  const first = endSetbackMm + (room - gaps * spacingMm) / 2;

  const beside = (station: number, off: number): Vec2 => {
    let from = 0;
    let i = 0;
    while (i < legs.length - 1 && station > from + (lengths[i] ?? 0)) from += lengths[i++] ?? 0;
    const leg = legs[i], length = lengths[i];
    if (!leg || !length) throw new Error("a path leg is missing");
    const along = Math.min(length, station - from);
    let normal = normalOf(leg);
    const next = legs[i + 1];
    // At a corner, square to both legs at once, so the answer doesn't depend on which way the path is walked.
    if (next && length - along < PATH_POINT_SLACK_MM) {
      const other = normalOf(next), sum = { x: normal.x + other.x, y: normal.y + other.y }, size = Math.hypot(sum.x, sum.y);
      if (size > 1e-6) normal = { x: sum.x / size, y: sum.y / size };
    }
    const t = along / length;
    return { x: Math.round(leg.a.x + (leg.b.x - leg.a.x) * t + normal.x * off), y: Math.round(leg.a.y + (leg.b.y - leg.a.y) * t + normal.y * off) };
  };
  const points = spec.sides.flatMap((side) => Array.from({ length: gaps + 1 }, (_, i): PathPoint => {
    const station = first + i * spacingMm;
    const at = beside(station, side === "left" ? offsetMm : -offsetMm);
    return { side, number: i + 1, stationMm: Math.round(station), at, nearPath: legs.some((l) => pointSegmentDistanceMm(at, l.a, l.b) < offsetMm - PATH_POINT_SLACK_MM) };
  }));
  return { ok: true, pathLengthMm, points };
}
