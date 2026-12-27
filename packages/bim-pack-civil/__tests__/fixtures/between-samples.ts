/**
 * A narrow open interval in a 4 m station domain. The same coordinates can
 * describe a terrain notch, a gap in the TIN, or a slit in a screen. No rule
 * semantics or sampling algorithm belong in this fixture.
 */
export const BETWEEN_SAMPLE_SPAN_MM = 4_000;
export const BETWEEN_SAMPLE_OFFSETS_MM = [150, 2_250] as const;

export function betweenSampleInterval(startMm: number, widthMm = 600) {
  return { startMm, endMm: startMm + widthMm, middleMm: startMm + widthMm / 2 };
}
