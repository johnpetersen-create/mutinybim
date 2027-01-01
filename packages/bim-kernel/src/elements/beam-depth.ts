import type { Beam } from "../types";

/** A beam's stated depth is measured square to the member, as its size is sold, or vertically. */
export const BEAM_DEPTH_MEASURES = ["square", "vertical"] as const;
export type BeamDepthMeasure = (typeof BEAM_DEPTH_MEASURES)[number];

/**
 * Peers that read `Beam.depthMeasured`. One without it would draw a sloped beam whose depth is square to the
 * member too shallow, so it is never sent one, and never asked to store one.
 */
export const BEAMS_DEPTH_SQUARE_FEATURE = "beams:depth_square";

/** At 45° a beam whose depth is square to it is √2 times as deep, measured vertically. No steeper one is kept (`beamTooSteepForSquareDepth`). */
const MAX_SCALE = Math.SQRT2;
/** Rounding a moved or turned beam's ends must not refuse a beam at exactly 45°, mm. */
const SLOPE_SLACK_MM = 1;

type SlopedBeam = Pick<Beam, "start" | "end" | "placement" | "depthMeasured">;

/** A straight beam's plan length and the height between its ends, mm. */
function runAndRise(beam: SlopedBeam): { readonly run: number; readonly rise: number } | null {
  const p = beam.placement;
  if (p?.kind !== "line") return null;
  const run = Math.hypot(beam.end.x - beam.start.x, beam.end.y - beam.start.y);
  const rise = Math.abs(p.endOffsetMm - p.startOffsetMm);
  return Number.isFinite(run) && Number.isFinite(rise) ? { run, rise } : null;
}

/** Section depth perpendicular to a straight member. Vertical sections are
 * projected onto its normal. A missing or vertical axis has no usable run. */
export function beamSquareDepthMm(beam: SlopedBeam, depthMm: number): number | null {
  const slope = runAndRise(beam);
  if (!slope || !slope.run || !Number.isFinite(depthMm) || depthMm <= 0) return null;
  if (beamDepthIsSquare(beam)) return beamTooSteepForSquareDepth(beam) ? null : depthMm;
  return depthMm * (slope.run / Math.hypot(slope.run, slope.rise));
}

/** Whether the beam's stated depth is square to the member. Absent, or a word this release doesn't know: vertical. */
export function beamDepthIsSquare(beam: Pick<Beam, "depthMeasured">): boolean {
  return beam.depthMeasured === "square";
}

/**
 * How many times deeper a beam is measured vertically than its stated depth: its length along the slope over its
 * plan length when that depth is square to the member (1.054 at 4:12, 1.414 at 12:12), else 1. This is the only
 * place the rule is written. Every body, underside, section, quantity and export takes the vertical depth from
 * here, so they can't disagree.
 *
 * The ratio has no limit as a beam nears plumb, so nothing past 45° is saved with a square depth. A record from
 * elsewhere that is steeper is read at the 45° ratio: never deeper without limit.
 */
export function beamDepthScale(beam: SlopedBeam): number {
  if (!beamDepthIsSquare(beam)) return 1;
  const slope = runAndRise(beam);
  if (!slope || slope.rise === 0) return 1;
  if (slope.rise >= slope.run) return MAX_SCALE;
  return Math.hypot(slope.run, slope.rise) / slope.run;
}

/** The vertical size of `depthMm`, a depth (or a height within the section) stated in the beam's own measure. */
export function beamVerticalDepthMm(beam: SlopedBeam, depthMm: number): number {
  return depthMm * beamDepthScale(beam);
}

/** A square depth describes a beam up to 45°. Past that its plumb ends stop describing the member, which is a brace or a column. */
export function beamTooSteepForSquareDepth(beam: SlopedBeam): boolean {
  if (!beamDepthIsSquare(beam)) return false;
  const slope = runAndRise(beam);
  return slope !== null && slope.rise > slope.run + SLOPE_SLACK_MM;
}
