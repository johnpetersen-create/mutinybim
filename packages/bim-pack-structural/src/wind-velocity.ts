// SPDX-License-Identifier: Apache-2.0

/**
 * ASCE 7-22 Eq. 26.10-1, in psf. The caller applies Kd once to the
 * design pressure. The product q Kd also gives the 7-16 velocity pressure.
 */
export function windVelocityPressurePsf(speedMph: number, kz: number, kzt: number, ke: number): number {
  return 0.00256 * kz * kzt * ke * speedMph ** 2;
}
