// SPDX-License-Identifier: Apache-2.0

/**
 * What the ground does out from the face of a footing: the slopes beside it
 * against the setbacks of IRC 2021 R403.1.7, and how near the ground comes to
 * its bottom from the side. Arithmetic on a cut line, no model.
 */

export interface GroundPoint { readonly s: number; readonly z: number }
export interface SlopeRead {
  readonly kind: "descending" | "ascending";
  /** Top of the slope over its toe, mm. */
  readonly heightMm: number;
  readonly requiredMm: number;
  /** Horizontal, from the footing's face to the slope face or its toe. */
  readonly distanceMm: number;
  /** The slope runs off the end of the ground given, so it may be higher than this. */
  readonly open: boolean;
}

const FT = 304.8;
/** R403.1.7: steeper than 1 in 3 counts. */
const STEEP = 1 / 3;
/** Shorter than this is a curb or a swale's edge, not a slope. Stated wherever it is used. */
export const SLOPE_MIN_HEIGHT_MM = 0.5 * FT;
/** Out from the face: past the greatest setback the code asks for. */
export const SLOPE_REACH_MM = 200 * FT;
export const SLOPE_SEEN_MM = 40 * FT;

/**
 * Slopes along a line out from a footing's face (`s` = 0), whose bottom is at `bottomMm` and top at `topMm`. The line
 * may start behind the face, at less than 0: a falling slope the footing stands on is then counted at its whole
 * height. A rising one counts from the face on, since only the part above can come down on the building.
 */
export function slopesAlong(line: readonly GroundPoint[], bottomMm: number, topMm: number): readonly SlopeRead[] {
  const out: SlopeRead[] = [];
  const last = line.length - 1;
  let i = 0;
  const grade = (k: number) => { const a = line[k], b = line[k + 1]; return a && b && b.s > a.s ? (b.z - a.z) / (b.s - a.s) : 0; };
  while (i < last) {
    const g = grade(i);
    if (Math.abs(g) <= STEEP + 1e-9) { i++; continue; }
    let j = i + 1;
    while (j < last && Math.sign(grade(j)) === Math.sign(g) && Math.abs(grade(j)) > STEEP + 1e-9) j++;
    const b = line[j], first = line[i], a = g > 0 && first && first.s < 0 ? { s: 0, z: heightAt(line.slice(i, j + 1), 0) ?? first.z } : first;
    if (a && b && b.s > 1e-6 && Math.abs(b.z - a.z) >= SLOPE_MIN_HEIGHT_MM) {
      const steep = Math.abs(b.z - a.z) > b.s - a.s + 1e-6, open = j === last || (i === 0 && a.s < -1e-6);
      if (g < 0) {
        const heightMm = a.z - b.z;
        // A bottom under the toe never meets this slope's face.
        if (bottomMm > b.z + 1e-6 || open) {
          const at = steep ? b.s - (bottomMm - b.z) : bottomMm >= a.z ? a.s : meets(line.slice(i, j + 1), bottomMm) ?? b.s;
          out.push({ kind: "descending", heightMm, requiredMm: Math.min(heightMm / 3, 40 * FT), distanceMm: Math.max(0, at), open });
        }
      } else {
        const heightMm = b.z - a.z;
        const at = steep ? Math.max(0, b.s - Math.max(0, b.z - topMm)) : a.s;
        out.push({ kind: "ascending", heightMm, requiredMm: Math.min(heightMm / 2, 15 * FT), distanceMm: Math.max(0, at), open });
      }
    }
    i = j;
  }
  return out;
}
function heightAt(line: readonly GroundPoint[], s: number): number | null {
  for (let k = 0; k + 1 < line.length; k++) {
    const a = line[k], b = line[k + 1];
    if (a && b && a.s <= s && b.s >= s && b.s > a.s) return a.z + ((b.z - a.z) * (s - a.s)) / (b.s - a.s);
  }
  return null;
}
function meets(line: readonly GroundPoint[], z: number): number | null {
  for (let k = 0; k + 1 < line.length; k++) {
    const a = line[k], b = line[k + 1];
    if (a && b && (a.z - z) * (b.z - z) <= 0 && a.z !== b.z) return a.s + ((b.s - a.s) * (a.z - z)) / (a.z - b.z);
  }
  return null;
}

/** The shortest way from a footing's bottom edge (`s` = 0) out to the ground, in any direction. */
export function nearestGroundMm(line: readonly GroundPoint[], bottomMm: number): number {
  let near = Infinity;
  for (let k = 0; k + 1 < line.length; k++) {
    const a = line[k], b = line[k + 1];
    if (!a || !b) continue;
    const [dx, dz] = [b.s - a.s, b.z - a.z], l2 = dx * dx + dz * dz;
    const t = l2 === 0 ? 0 : Math.min(1, Math.max(0, (-a.s * dx + (bottomMm - a.z) * dz) / l2));
    near = Math.min(near, Math.hypot(a.s + dx * t, a.z + dz * t - bottomMm));
  }
  return near;
}
