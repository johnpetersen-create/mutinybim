/** Positive applied cant raises the outside rail. Adverse cant is negative.
 * Use unrounded values for checks and round only in the displayed calculation. */
export function cantBalance(speedKmh: number, radiusM: number, appliedCantMm: number, railHeadDistanceMm = 1500) {
  const equilibriumMm = (railHeadDistanceMm / 1500) * (11.8 * speedKmh ** 2) / radiusM;
  return { equilibriumMm, deficiencyMm: equilibriumMm - appliedCantMm };
}
