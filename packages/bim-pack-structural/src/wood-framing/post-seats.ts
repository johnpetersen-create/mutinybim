// SPDX-License-Identifier: Apache-2.0

/**
 * A post near the end moves in until its face is flush. Only distinct seats
 * can carry or split a member. The floor and roof settings allow at most
 * twelve posts each, so keep the input order and the original post keys.
 */
export function postSeats(lengthMm: number, faceMm: number): (stationMm: number) => number | null {
  const centres: number[] = [];
  const half = faceMm / 2;
  return (stationMm) => {
    if (!(faceMm > 0 && faceMm <= lengthMm)) return null;
    const centre = Math.min(lengthMm - half, Math.max(half, stationMm));
    // Faces may touch. Allow for floating point conversion of imperial stock.
    if (centres.some((other) => Math.abs(centre - other) < faceMm - 1e-6)) return null;
    centres.push(centre);
    return centre;
  };
}
