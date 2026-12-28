import { ipcTables } from "@permitzip/bim-calc";
import { gravityDrainCapacity } from "../../drainage/gravity";
import { IPC_BUILDING_DRAIN_CAPACITY } from "./drainage-checks";

/** What a drawn drain is: the building drain, a floor's horizontal branch, or a stack of so many branch intervals. */
export type DrainRole = { readonly kind: "building_drain" } | { readonly kind: "branch" } | { readonly kind: "stack"; readonly intervals: number };

/** IPC 202: a branch interval is 8 ft (2438 mm) or more of stack between horizontal branch connections, measured down from the highest. */
const BRANCH_INTERVAL_MM = 8 * 304.8;

export function branchIntervals(branchHeightsMm: readonly number[]): number {
  let intervals = 0;
  let from: number | null = null;
  for (const z of [...branchHeightsMm].sort((a, b) => b - a)) {
    if (from !== null && from - z < BRANCH_INTERVAL_MM - 1e-6) continue;
    if (from !== null) intervals += 1;
    from = z;
  }
  return intervals;
}

/** IPC Table 710.1(2) stack total. Sizing and the drawing must select the same column. */
export function stackCapacityDfu(row: (typeof ipcTables.TABLE_710_1_2)[number], intervals: number): number | null {
  return intervals > 3 ? row.stackOver3 : row.stackUpTo3;
}

/**
 * The most fixture units a drain of this size may carry (IPC 2021 Tables 710.1(1) and 710.1(2)).
 * `too_flat`: the table allows this size only at a steeper slope. Null: the size isn't in the
 * table or the slope isn't known, so there is nothing to print.
 */
export function drainCapacityDfu(nominalIn: number, slopeInPerFt: number | null, role: DrainRole): number | "too_flat" | null {
  if (!(nominalIn > 0)) return null;
  if (role.kind === "building_drain") {
    const row = ipcTables.TABLE_710_1_1.find((r) => Math.abs(r.nominalIn - nominalIn) < 1e-6);
    if (!row || slopeInPerFt === null || !Number.isFinite(slopeInPerFt)) return null;
    return gravityDrainCapacity(IPC_BUILDING_DRAIN_CAPACITY, row.nominalIn, slopeInPerFt).maxDfu ?? "too_flat";
  }
  const row = ipcTables.TABLE_710_1_2.find((r) => Math.abs(r.nominalIn - nominalIn) < 1e-6);
  if (!row) return null;
  if (role.kind === "branch") return row.branch;
  return stackCapacityDfu(row, role.intervals);
}
