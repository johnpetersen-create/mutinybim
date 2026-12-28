// SPDX-License-Identifier: Apache-2.0
import { copyPlainData } from "@permitzip/bim-kernel";
import type { SteerSlewInput } from "@permitzip/bim-moves";
import { replayField } from "./replay-field";

export type SteerSlewCheck =
  | { readonly ok: true; readonly verdict: "clear" | "blocked" | "not proven"; readonly checkedRange: { readonly leg: number; readonly toRad: number } | null }
  | { readonly ok: false; readonly reason: "shape" | "seal" | "physics" | "receiving" };

const SLEW_DATA = { depth: 16, entries: 100_000, characters: 65_536 };

/** Both arguments are copied before the first await, so a later edit can't change what is checked. A supplied receipt is only ever read. */
export async function steerSlew(input: SteerSlewInput, replay?: { witness: unknown }): Promise<{ witness: unknown; check: SteerSlewCheck }> {
  const rejected = { witness: null, check: { ok: false, reason: "shape" } } as const;
  const invalid = (): never => { throw new TypeError("Invalid steering slew data"); };
  let receiving: SteerSlewInput, stored: { readonly witness: unknown } | null;
  try {
    const field = replayField(replay, "witness");
    if (field === null) return rejected;
    receiving = copyPlainData(input, invalid, SLEW_DATA);
    stored = field ? { witness: copyPlainData(field.value, invalid, SLEW_DATA) } : null;
  } catch { return rejected; }
  const { proveSteerSlew, checkSteerSlewWitness } = await import("@permitzip/bim-moves");
  let witness: unknown;
  // The solver throws on a field it doesn't know.
  try { witness = stored ? stored.witness : proveSteerSlew(receiving); } catch { return rejected; }
  const check = checkSteerSlewWitness(witness, { receiving });
  return { witness: check.ok ? witness : null, check };
}
