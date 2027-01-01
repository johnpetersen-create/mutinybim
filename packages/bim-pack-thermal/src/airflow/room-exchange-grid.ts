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

/** Count only frames from the final, timestep-refined run. */
export function roomPlaybackBudget(cells: number, intervals: number, substeps: number, perInterval: number): { refused: string } | { frames: number; samples: number } {
  const frames = intervals * perInterval;
  if (!Number.isSafeInteger(perInterval) || perInterval < 1 || perInterval > 32 ||
      (2 * substeps) % perInterval !== 0 || frames < 2 || frames > 256 || cells * frames > 500_000) {
    return { refused: "Choose 1–32 frames per interval dividing twice the air steps. Keep 2–256 frames and at most 500,000 cell samples." };
  }
  return { frames, samples: cells * frames };
}

/** Fit each room, solid and terminal edge before applying the wall refinement.
 * A geometric break replaces one grid plane, never a room or port coordinate. */
export function domainSpans(cutsM: readonly (readonly number[])[], maxCellM: number,
  extraEdges: readonly (readonly number[])[] = []) {
  if (cutsM.length !== 3 || !Number.isFinite(maxCellM) || maxCellM <= 0) throw Error("Check the domain spacing.");
  return cutsM.map((axis, d) => {
    const sorted = [...axis, ...(extraEdges[d] ?? [])].sort((a,b) => a-b);
    const spans: { length: number; cells: number }[] = [];
    const end = axis[axis.length-1];
    let last = 0;
    if (axis[0] !== 0 || end === undefined) throw Error("Check the domain extents.");
    for (const edge of sorted) {
      if (!Number.isFinite(edge) || edge < -1e-8 || edge > end+1e-8) throw Error("A grid edge lies outside the room.");
      const length = edge-last;
      if (length <= 1e-8) continue;
      spans.push({ length, cells: Math.ceil((length-1e-9)/maxCellM) });
      last = edge;
    }
    if (spans.length === 0) throw Error("Check the domain extents.");
    if (spans.length === 1 && spans[0]) spans[0].cells = Math.max(2,spans[0].cells);
    return spans;
  });
}

/** Dense budget including voids and solids, before the worker removes inactive cells. */
export function domainCounts(cutsM: readonly (readonly number[])[], maxCellM: number,
  extraEdges: readonly (readonly number[])[] = []): number[] {
  return domainSpans(cutsM,maxCellM,extraEdges).map(axis => axis.reduce((n,span) => n+span.cells,0));
}
