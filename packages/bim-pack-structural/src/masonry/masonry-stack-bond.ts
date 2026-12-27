// SPDX-License-Identifier: Apache-2.0
import { rebarOf } from "./masonry-units";
import type { MasonryLayout, MasonryWallResult } from "./masonry-wall-layout";

export interface HorizontalSteel {
  /** The widest gap between bond beams, middle to middle, or from one to the wall's base or top. Null with no whole bond beam. */
  readonly mostApartIn: number | null;
  /** Bond beam bars over the wall's height, sq in for each foot of it. Joint reinforcement is not in it. */
  readonly areaIn2PerFt: number;
}
/**
 * The steel along the wall that ties a stack bond's columns of units together.
 * Only bond beams that no opening breaks are taken. What a code asks of them is
 * the strength checks' to say.
 */
export function horizontalSteelOf(laid: MasonryWallResult, layout: MasonryLayout): HorizontalSteel {
  const highIn = laid.courseLinesIn[laid.courses] ?? 0;
  const whole = laid.bondBeams.filter((b) => !b.broken).map((b) => ({ at: ((laid.courseLinesIn[b.course - 1] ?? 0) + (laid.courseLinesIn[b.course] ?? 0)) / 2, area: b.bars.count * (rebarOf(b.bars.size)?.areaIn2 ?? 0) })).sort((a, b) => a.at - b.at);
  if (!whole.length || !highIn || !layout.bondBeams.length) return { mostApartIn: null, areaIn2PerFt: 0 };
  const marks = [0, ...whole.map((b) => b.at), highIn];
  return { mostApartIn: Math.max(...marks.slice(1).map((x, i) => x - (marks[i] ?? 0))), areaIn2PerFt: whole.reduce((n, b) => n + b.area, 0) / (highIn / 12) };
}
