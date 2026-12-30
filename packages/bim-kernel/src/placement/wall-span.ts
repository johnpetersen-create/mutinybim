import type { BimElement, Vec2, Wall, WallBodyPoint } from "../types";

/** Whether any station in `profile` has differing left and right top heights across the thickness. */
export function wallProfileHasCrossSlope(profile: readonly WallBodyPoint[] | null | undefined): boolean {
  if (!profile || profile.length === 0) return false;
  return profile.some((p) => {
    if (p.leftTopMm === undefined && p.rightTopMm === undefined) return false;
    return Math.abs((p.leftTopMm ?? p.topMm) - (p.rightTopMm ?? p.topMm)) > 1e-6;
  });
}

/** A station's top height on one face, its centreline, or the lower/higher of both faces, mm. */
export function wallPointTopMm(
  p: Pick<WallBodyPoint, "topMm" | "leftTopMm" | "rightTopMm">,
  side: "center" | "left" | "right" | "min" | "max" = "center",
): number {
  const left = p.leftTopMm ?? p.topMm;
  const right = p.rightTopMm ?? p.topMm;
  switch (side) {
    case "left": return left;
    case "right": return right;
    case "min": return Math.min(p.topMm, left, right);
    case "max": return Math.max(p.topMm, left, right);
    case "center": return p.topMm;
  }
}

/** A station's top height at lateral offset `offsetMm` (`-thickness/2` right face, `+thickness/2` left face). */
export function wallPointTopAtOffsetMm(
  p: Pick<WallBodyPoint, "topMm" | "leftTopMm" | "rightTopMm">,
  offsetMm: number,
  thicknessMm: number,
): number {
  const left = p.leftTopMm ?? p.topMm;
  const right = p.rightTopMm ?? p.topMm;
  if (Math.abs(left - right) <= 1e-6 || !(thicknessMm > 1e-6)) return p.topMm;
  return right + (left - right) * (offsetMm / thicknessMm + 0.5);
}

/**
 * A wall's body profile for drawing: the derived one, else a flat body
 * raised by its base offset (start to end), else null (it stands on its
 * level, `height` tall: drawn as it always was).
 */
export function wallBodyProfile(el: BimElement): readonly WallBodyPoint[] | null {
  if (el.kind !== "wall") return null;
  if (el.bodyProfile && el.bodyProfile.length >= 2) return el.bodyProfile;
  const p = el.placement?.kind === "line" ? el.placement : null;
  const a = p?.startOffsetMm ?? 0;
  const b = p?.endOffsetMm ?? a;
  if (a === 0 && b === 0) return null;
  const length = Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y);
  return [
    { atMm: 0, baseMm: a, topMm: a + el.height },
    { atMm: Math.round(length), baseMm: b, topMm: b + el.height },
  ];
}

export interface WallProfileSample {
  readonly baseMm: number;
  readonly topMm: number;
  readonly leftTopMm?: number;
  readonly rightTopMm?: number;
}

/**
 * Joins and head gaps stop at the wall ends. Openings and analytical boundaries
 * extend the first or last sloping segment to the requested station.
 */
export function wallProfileAt(profile: readonly WallBodyPoint[], s: number, ends: "clamp" | "extend" = "clamp"): WallProfileSample {
  let segment = -1;
  for (let i = 1; i < profile.length; i++) {
    const a = profile[i - 1] as WallBodyPoint;
    const b = profile[i] as WallBodyPoint;
    const run = b.atMm - a.atMm;
    if (ends === "clamp" ? run <= 1e-6 : run < 1e-6) continue;
    if (s <= b.atMm) {
      segment = i;
      break;
    }
    if (ends === "extend") segment = i;
  }
  if (segment === -1) {
    const end = profile[ends === "clamp" ? profile.length - 1 : 0] as WallBodyPoint;
    const left = end.leftTopMm ?? end.topMm;
    const right = end.rightTopMm ?? end.topMm;
    return Math.abs(left - right) > 1e-6
      ? { baseMm: end.baseMm, topMm: end.topMm, leftTopMm: left, rightTopMm: right }
      : { baseMm: end.baseMm, topMm: end.topMm };
  }
  const a = profile[segment - 1] as WallBodyPoint;
  const b = profile[segment] as WallBodyPoint;
  const u = (s - a.atMm) / (b.atMm - a.atMm);
  const t = ends === "clamp" ? Math.min(1, Math.max(0, u)) : u;
  const baseMm = a.baseMm + (b.baseMm - a.baseMm) * t;
  const topMm = a.topMm + (b.topMm - a.topMm) * t;
  const hasCross =
    a.leftTopMm !== undefined || a.rightTopMm !== undefined ||
    b.leftTopMm !== undefined || b.rightTopMm !== undefined;
  if (!hasCross) return { baseMm, topMm };
  const leftTopMm = (a.leftTopMm ?? a.topMm) + ((b.leftTopMm ?? b.topMm) - (a.leftTopMm ?? a.topMm)) * t;
  const rightTopMm = (a.rightTopMm ?? a.topMm) + ((b.rightTopMm ?? b.topMm) - (a.rightTopMm ?? a.topMm)) * t;
  return Math.abs(leftTopMm - rightTopMm) > 1e-6
    ? { baseMm, topMm, leftTopMm, rightTopMm }
    : { baseMm, topMm };
}

/** Sample a wall's `bodyProfile` (or flat height) at distance `sMm` from wall start, returning mm above wall's level. */
export function sampleWallProfileMm(el: BimElement, sMm: number, defaultHeightMm: number): WallProfileSample {
  const profile = wallBodyProfile(el);
  if (!profile || profile.length < 2) {
    const h = el.kind === "wall" && Number.isFinite(el.height) && el.height > 0 ? el.height : defaultHeightMm;
    return { baseMm: 0, topMm: h };
  }
  return wallProfileAt(profile, sMm, "extend");
}

/**
 * A wall's base and top from station `lo` to `hi`: its corners in order, with straight lines between them. Where its height
 * steps, two corners share the station, one for each side. A step at `lo` or `hi` gives only the side within the stretch.
 */
export function wallProfileStretch(el: BimElement, lo: number, hi: number, defaultHeightMm: number): readonly WallBodyPoint[] {
  const profile = wallBodyProfile(el) ?? [];
  const at = (corners: readonly WallBodyPoint[], s: number): WallBodyPoint => {
    const sample = corners[0] ?? sampleWallProfileMm(el, s, defaultHeightMm);
    return {
      atMm: s,
      baseMm: sample.baseMm,
      topMm: sample.topMm,
      ...(sample.leftTopMm !== undefined ? { leftTopMm: sample.leftTopMm } : {}),
      ...(sample.rightTopMm !== undefined ? { rightTopMm: sample.rightTopMm } : {}),
    };
  };
  const near = (s: number) => profile.filter((p) => Math.abs(p.atMm - s) <= SAME_STATION_MM);
  const inside = profile.filter((p) => p.atMm > lo + SAME_STATION_MM && p.atMm < hi - SAME_STATION_MM);
  return [at(near(lo).slice(-1), lo), ...inside, at(near(hi), hi)];
}

/** A straight segment reaches a height throughout if both ends do. Test both sides of every step before cutting openings. */
export function wallProfileCoversBand(stretch: readonly WallBodyPoint[], bottomMm: number, topMm: number, side?: "left" | "right"): boolean {
  return stretch.length >= 2 && stretch.every((p) => p.baseMm <= bottomMm + 0.5 && wallPointTopMm(p, side ?? "min") >= topMm - 0.5);
}

/** Wall stations this close (mm) are one: a traced room's corners aren't on whole millimetres. */
const SAME_STATION_MM = 0.01;

/**
 * The base elevation (mm above the wall's own level) at distance `sMm` along
 * the wall from its start. Matches the base surface `hostSolidBlocks` cuts
 * voids against (`bodyProfile`, `startOffsetMm`, and `endOffsetMm`), or `0`
 * when the wall stands flat on its level.
 */
export function wallBaseAtMm(el: BimElement, sMm: number): number {
  return sampleWallProfileMm(el, sMm, 0).baseMm;
}

/**
 * Vertical envelope relative to the wall's own level. A room trace can ignore a wall
 * wholly below its level. A join needs the local height at the meeting point.
 */
export function wallSpan(wall: Wall, at?: Vec2): { readonly base: number; readonly top: number } {
  const points = wallBodyProfile(wall);
  if (!points) return { base: 0, top: wall.height };
  if (at) {
    const dx = wall.end.x - wall.start.x;
    const dy = wall.end.y - wall.start.y;
    const length = Math.hypot(dx, dy);
    const station = length ? ((at.x - wall.start.x) * dx + (at.y - wall.start.y) * dy) / length : 0;
    const sample = wallProfileAt(points, station);
    return { base: sample.baseMm, top: wallPointTopMm(sample, "max") };
  }
  let base = Infinity;
  let top = -Infinity;
  for (const p of points) {
    base = Math.min(base, p.baseMm);
    top = Math.max(top, wallPointTopMm(p, "max"));
  }
  return { base, top };
}
