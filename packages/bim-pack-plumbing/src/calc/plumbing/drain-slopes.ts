import { ipcTables } from "@permitzip/bim-calc";
import { LAST_NOMINAL_BELOW_DN200_IN } from "@permitzip/bim-kernel";

/** Table 704.1 lists 3–6 in. then 8 in. and up. Between listed sizes
 * retain the steeper minimum until DN 200. Leave source rows untouched. */
export const IPC_DRAIN_SLOPES = ipcTables.TABLE_704_1.map((row) => ({
  ...row,
  maxNominalIn: row.maxNominalIn === 6 ? LAST_NOMINAL_BELOW_DN200_IN : row.maxNominalIn,
}));

export function ipcMinDrainSlope(nominalIn: number): number {
  return IPC_DRAIN_SLOPES.find((b) => nominalIn <= b.maxNominalIn + 1e-6)?.inPerFt ?? 0.0625;
}
