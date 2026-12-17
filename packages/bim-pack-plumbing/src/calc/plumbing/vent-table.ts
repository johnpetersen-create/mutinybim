import { ipcTables, nominalLabel, round } from "@permitzip/bim-calc";

const { TABLE_906_1, TABLE_906_1_VENT_IN } = ipcTables;

/** VPC 2021 Table 906.1. Select the stack and load row before looking up length.
 * A longer vent cannot silently borrow a different stack's capacity. */
export function ventByTable(stackIn: number, dfu: number, developedFt: number): { readonly inches: number; readonly row: { readonly stackIn: number; readonly dfu: number } } | { readonly reason: string } {
  const stackRow = TABLE_906_1.map((r) => r.stackIn).find((s) => s >= stackIn - 1e-9);
  if (stackRow === undefined) return { reason: `a ${nominalLabel(stackIn)}" stack is beyond Table 906.1` };
  const row = TABLE_906_1.find((r) => r.stackIn === stackRow && r.dfu >= dfu - 1e-9);
  if (!row) return { reason: `${round(dfu, 2)} DFU on a ${nominalLabel(stackRow)}" stack is beyond Table 906.1` };
  const i = row.maxFt.findIndex((ft) => ft !== null && ft >= developedFt - 1e-9);
  const inches = i >= 0 ? TABLE_906_1_VENT_IN[i] : undefined;
  if (inches === undefined) return { reason: `no vent in Table 906.1 reaches ${round(developedFt, 1)} ft for ${row.dfu} DFU on a ${nominalLabel(row.stackIn)}" stack` };
  return { inches, row };
}
