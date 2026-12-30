import { ipcTables } from "@permitzip/bim-calc";
import { gravityDrainCapacity } from "../../drainage/gravity";
import { IPC_BUILDING_DRAIN_CAPACITY } from "./drainage-checks";
export { branchIntervalLoads, branchIntervals } from "./branch-intervals";

/** What a drawn drain is: the building drain, a floor's horizontal branch, or a stack of so many branch intervals. */
export type DrainRole = { readonly kind: "building_drain" } | { readonly kind: "branch" } | { readonly kind: "stack"; readonly intervals: number };

/** IPC Table 710.1(2) stack total. Sizing and the drawing must select the same column. */
export function stackCapacityDfu(row: (typeof ipcTables.TABLE_710_1_2)[number], intervals: number): number | null {
  return intervals > 3 ? row.stackOver3 : row.stackUpTo3;
}

/** The smallest stack in IPC Table 710.1(2) for its total and, when given, the most fixture units entering one branch interval. */
export function stackRowFor(dfu: number, intervals: number, maxIntervalDfu?: number): (typeof ipcTables.TABLE_710_1_2)[number] | undefined {
  return ipcTables.TABLE_710_1_2.find((r) => {
    const total = stackCapacityDfu(r, intervals);
    return total !== null && total >= dfu && (maxIntervalDfu === undefined || (r.oneInterval !== null && r.oneInterval >= maxIntervalDfu));
  });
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
