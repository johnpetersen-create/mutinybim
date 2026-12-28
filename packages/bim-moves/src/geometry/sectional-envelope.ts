// SPDX-License-Identifier: Apache-2.0
import type { SectionalSpec } from "./sectional-motion";

/**
 * Certificate for the ideal track only, independent of the numerical phase charts.
 *
 * Parameterize the vertical, quarter circle and horizontal by distance s. Both
 * coordinates are nondecreasing, the joins agree exactly, and distinct points
 * differ in at least one coordinate. For fixed lead s, moving a trailing t < s
 * backwards strictly increases the chord length: neither coordinate difference
 * shrinks and at least one grows. The same argument holds forwards for the lead.
 *
 * Initially all n chords of length H/n fit on the vertical, starting at 0.
 * For any later lead, distance to 0 cannot decrease. The intermediate value
 * theorem therefore gives exactly one trailing point, which advances with the
 * lead. It varies continuously: on this compact track every subsequential limit
 * must solve the same chord equation, whose solution is unique. Induct down
 * the chain. At the open end the return holds all n chords. A nonzero chord
 * determines a continuous panel frame (fixed hinge axis). No chart switch,
 * tolerance, sampled join, or claim of global uniqueness for Graph is needed.
 *
 * Every point along the trimmed chord is below or at the track crown. The
 * furthest face is at most roller offset + thickness away along a unit normal.
 * Thus a strict vertical gap separates every panel throughout the closed
 * travel interval, even at the joins. This sufficient bound is one-sided.
 */
export function sectionalEnvelope(spec: SectionalSpec, ductCenterMm: number, ductHeightMm: number,
  wallBaseMm: number, sillMm: number, riseMm = 0) {
  const { openingHeightMm: h, sections: n, highLiftMm: lift, trackRadiusMm: radius, horizontalRunMm: run,
    rollerToPanelFaceMm: offset, panelThicknessMm: thickness, panelGapMm: gap } = spec;
  const limit = 100_000_000;
  if (![h, lift, radius, run, offset, thickness, gap, spec.openingWidthMm, spec.trackLineYMm,
    ductCenterMm, ductHeightMm, wallBaseMm, sillMm, riseMm]
    .every(x => Number.isFinite(x) && Math.abs(x) <= limit)
    || !Number.isInteger(n) || n < 1 || n > 6 || spec.openingWidthMm <= 0
    || lift < 0 || radius <= 0 || run < h || offset < 0 || thickness <= 0 || gap < 0 || h <= n * gap
    || ductHeightMm <= 0 || riseMm < 0 || ductCenterMm + riseMm > limit) return null;
  // Round each source independently before adding, including a proposed rise.
  // Inch dimensions and offsets need fractional millimetres. All ten terms of
  // the final gap fit in 53 bits at 2^-20 mm resolution within the domain above.
  // Scaling by a power of two is exact, including for negative host offsets.
  const scale = 2 ** 20;
  const upper = (mm: number) => Math.ceil(mm * scale) / scale;
  const lower = (mm: number) => Math.floor(mm * scale) / scale;
  const panelTopBoundMm = upper(h) + upper(lift) + upper(radius) + upper(offset) + upper(thickness);
  const halfHeight = Math.ceil(ductHeightMm * (scale / 2)) / scale;
  const ductBottomMm = lower(ductCenterMm) + lower(riseMm) - halfHeight - upper(wallBaseMm) - upper(sillMm);
  return { continuous: true as const, panelTopBoundMm, ductBottomMm,
    verticalGapLowerBoundMm: ductBottomMm - panelTopBoundMm };
}
