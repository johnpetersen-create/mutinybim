// SPDX-License-Identifier: Apache-2.0
import { add3, dist3, dot3, flatOvalSection, len3, scale3, sub3, unit3 } from "../geometry";
import type { RunPoint, RunSegment } from "../types";
import { ringPoint, type Ring } from "./geometry";

/** Explicit relief on the display surface. No change to nominal bore, clearance or blank length. */
export interface SpiralSeam {
  pitch: number;
  width: number;
  rise: number;
  seat: number;
  phase: number;
}

export function spiralSeamValues(spec: SpiralSeam | null) {
  return {
    "kernel.spiral_pitch_mm": spec?.pitch ?? null, "kernel.spiral_width_mm": spec?.width ?? null,
    "kernel.spiral_rise_mm": spec?.rise ?? null, "kernel.spiral_seat_mm": spec?.seat ?? null,
    "kernel.spiral_phase_mm": spec?.phase ?? null,
  };
}

export function spiralSeamProblem(seg: RunSegment, spec: SpiralSeam): string | null {
  if (seg.size.shape !== "oval" || seg.flex || seg.insulation?.kind === "wrap" || seg.start.z !== seg.end.z) {
    return "Choose a straight, level flat oval run without exterior wrap.";
  }
  const { pitch, width, rise, seat, phase } = spec;
  if (![pitch, width, rise, seat, phase].every(Number.isFinite) || pitch <= 0 || width <= 0 || width >= pitch ||
    rise <= 0 || rise > width || seat < 0 || phase < 0 || phase >= pitch) {
    return "Give positive pitch, width below pitch, rise no greater than width, nonnegative seat clearance and a phase from zero up to (excluding) pitch.";
  }
  if (dist3(seg.start, seg.end) > 256 * pitch) return "A single segment may show up to 256 spiral turns. Split the run at its joints.";
  return null;
}

/** Incomplete metadata or a later change of profile must still draw the ordinary run. */
export function spiralSeamOf(seg: RunSegment): SpiralSeam | null {
  const v = seg.values;
  if (!v || v["kernel.spiral_pitch_mm"] === undefined) return null;
  const read = (key: string): number => {
    const value = v[key];
    return typeof value === "number" ? value : NaN;
  };
  const spec = {
    pitch: read("kernel.spiral_pitch_mm"), width: read("kernel.spiral_width_mm"),
    rise: read("kernel.spiral_rise_mm"), seat: read("kernel.spiral_seat_mm"), phase: read("kernel.spiral_phase_mm"),
  };
  return spiralSeamProblem(seg, spec) ? null : spec;
}

function sample<T>(series: readonly T[], i: number): T {
  const value = series[i];
  if (value === undefined) throw new RangeError(`Missing spiral sample ${i} of ${series.length}.`);
  return value;
}

/**
 * Replace a smooth strip with the same skin folded along a helix. Columns are
 * the existing rim samples. Phase advances by distance along that rim, so
 * the long flats and the rounded ends share one lead per revolution. Clip
 * the profile at both ends to rejoin the original rim without another shell.
 */
export function spiralStrip(profile: Ring, axis: RunPoint, seam: SpiralSeam, from: number, to: number,
  rim: readonly { phi: number; start: number; end: number }[], point: (p: RunPoint) => number, indices: number[]): void {
  const { pitch, rise, width, phase } = seam;
  const { wide, halfStraight } = flatOvalSection(len3(profile.a), len3(profile.b));
  const major = unit3(wide ? profile.a : profile.b);
  const samples = rim.map(({ phi }) => ringPoint(profile, phi));
  const lengths = samples.map((p, i) => dist3(p, sample(samples, (i + 1) % samples.length)));
  const perimeter = lengths.reduce((sum, l) => sum + l, 0);
  const offsets = [[-width / 2, 0], [-width / 4, rise], [width / 4, rise], [width / 2, 0]] as const;
  const lo = Math.floor((from - phase) / pitch) - 2;
  const hi = Math.ceil((to - phase) / pitch) + 1;
  let travel = 0;
  const columns = rim.map(({ start, end }, i) => {
    const p = sample(samples, i);
    const radial = sub3(p, profile.center);
    const along = dot3(radial, major);
    const normal = unit3(sub3(radial, scale3(major, Math.max(-halfStraight, Math.min(halfStraight, along)))));
    const shift = phase + pitch * travel / perimeter;
    travel += sample(lengths, i);
    const column: number[] = [];
    for (let turn = lo; turn <= hi; turn++) for (const [dx, h] of offsets) {
      const s = turn * pitch + shift + dx;
      column.push(s <= from + 1e-6 ? start : s >= to - 1e-6 ? end : point(add3(add3(p, scale3(axis, s)), scale3(normal, h))));
    }
    return column;
  });
  for (const [i, column] of columns.entries()) {
    // At 2π the first column is reused, one pitch further along.
    const wrap = i + 1 === columns.length;
    const adjacent = sample(columns, wrap ? 0 : i + 1);
    const delta = wrap ? offsets.length : 0;
    for (let j = 0; j + 1 + delta < column.length; j++) {
      const a = sample(column, j), b = sample(adjacent, j + delta), c = sample(column, j + 1), d = sample(adjacent, j + delta + 1);
      if (a !== c) indices.push(a, b, c);
      if (b !== d) indices.push(c, b, d);
    }
  }
}
