// SPDX-License-Identifier: Apache-2.0
/**
 * Round a nonnegative ratio up to whole packages after totaling all work.
 * Allow only unit conversion noise near a positive integer. A fixed relative
 * tolerance can hide a real part of a package on a large order.
 */
export function wholePackages(ratio: number): number {
  const nearest = Math.round(ratio);
  const tolerance = 4 * Number.EPSILON * Math.max(1, ratio);
  return nearest > 0 && Math.abs(ratio - nearest) <= tolerance ? nearest : Math.ceil(ratio);
}
