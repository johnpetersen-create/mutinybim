// SPDX-License-Identifier: Apache-2.0

/** Maximum cells after wall refinement, including both ends of each axis. */
export const ROOM_EXCHANGE_CELL_LIMIT = 50_000;

/** The thermal worker and its preflight must size the same physical room. */
export function roomExchangeGrid(
  dimensionsM: readonly number[], coreCounts: readonly number[], wallLayers: number,
): { refused: string } | { counts: number[]; cells: number } {
  if (![0, 4, 6].includes(wallLayers)) return { refused: "Unsupported wall refinement." };
  if (dimensionsM.length !== 3 || ![0, 1, 2].every(i => {
    const span = dimensionsM[i];
    return span !== undefined && Number.isFinite(span) && span >= 0.001 && span <= 100;
  })) return { refused: "Each room dimension must be between 1 mm and 100 m." };
  if (coreCounts.length !== 3 || ![0, 1, 2].every(i => {
    const count = coreCounts[i];
    return count !== undefined && Number.isSafeInteger(count) && count >= 2;
  })) return { refused: "Check the room mesh counts." };
  const counts = coreCounts.map(n => n + 2 * wallLayers);
  const cells = counts.reduce((a, b) => a * b, 1);
  if (cells > ROOM_EXCHANGE_CELL_LIMIT) return { refused: "Refined mesh exceeds 50,000 cells. Review the proposed spacing." };
  return { counts, cells };
}

type RoomBox = { readonly originM: readonly number[]; readonly dimensionsM: readonly number[] };

/** Separate opaque zones require a gap over one micrometre on at least one model axis. */
export function roomBoxesSeparated(a: RoomBox, b: RoomBox): boolean {
  return a.originM.some((v, i) => v + (a.dimensionsM[i] ?? NaN) < (b.originM[i] ?? NaN) - 1e-6 ||
    (b.originM[i] ?? NaN) + (b.dimensionsM[i] ?? NaN) < v - 1e-6);
}
