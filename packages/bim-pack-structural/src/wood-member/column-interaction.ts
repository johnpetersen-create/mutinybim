// SPDX-License-Identifier: Apache-2.0
/** NDS 3.7.1.5, Euler stress parallel to the grain (psi). */
export const columnEulerPsi = (emin: number, ratio: number): number => (0.822 * emin) / ratio ** 2;

/** NDS 4.3.6.2: timber depth adjustment is for bending only. */
export const timberBendingFactor = (depthIn: number): number => depthIn > 12 ? (12 / depthIn) ** (1 / 9) : 1;

/**
 * NDS 3.9.2 and 15.4.1. Shared by the direct-load sheet and the load-combination
 * solver. Applied bending stress excludes the eccentric part, which has its own
 * magnifier. The second stability limit applies even without weak-axis bending.
 */
export function compressionInteraction(s: {
  readonly axialRatio: number;
  readonly eulerX: number;
  readonly eulerY: number;
  readonly fbE: number;
  readonly bendingX: number;
  readonly bendingY: number;
  readonly eccentricX: number;
  readonly eccentricY: number;
  readonly allowableX: number;
  readonly allowableY: number;
}) {
  const twist = ((s.bendingX + s.eccentricX) / s.fbE) ** 2;
  const stability = s.eulerY + twist;
  const denominatorX = 1 - s.eulerX;
  const denominatorY = 1 - stability;
  const bending = (applied: number, eccentric: number, ratio: number, allowable: number, denominator: number) =>
    applied === 0 && eccentric === 0 ? 0 : (applied + eccentric * (1 + 0.234 * ratio)) / (allowable * denominator);
  const interaction = denominatorX <= 0 || denominatorY <= 0 ? null
    : s.axialRatio ** 2
      + bending(s.bendingX, s.eccentricX, s.eulerX, s.allowableX, denominatorX)
      + bending(s.bendingY, s.eccentricY, stability, s.allowableY, denominatorY);
  return { interaction, stability, denominatorX, denominatorY };
}
