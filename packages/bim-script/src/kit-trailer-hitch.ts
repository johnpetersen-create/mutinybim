// SPDX-License-Identifier: Apache-2.0
import { copyPlainData } from "@permitzip/bim-kernel";
import type { TrailerHitchInput } from "@permitzip/bim-moves";
import { replayField } from "./replay-field";

export type TrailerHitchCheck =
  | { readonly status: "accepted"; readonly verdict: "within_declared_limit" | "outside_declared_limit" | "not_proven"; readonly endRad: readonly [number, number]; readonly rangeRad: readonly [number, number] }
  | { readonly status: "rejected"; readonly reason: string };

const HITCH_DATA = { depth: 8, entries: 30_000, characters: 16_384 };

/** Both arguments are copied before the first await, so a later edit can't change what is checked. A supplied receipt is only ever read. */
export async function trailerHitch(input: TrailerHitchInput, replay?: { witness: unknown }): Promise<{ witness: unknown; check: TrailerHitchCheck }> {
  const rejected = (reason: string) => ({ witness: null, check: { status: "rejected", reason } } as const);
  const invalid = (): never => { throw new TypeError("Invalid trailer hitch data"); };
  let receiving: TrailerHitchInput, stored: { readonly witness: unknown } | null;
  try {
    const field = replayField(replay, "witness");
    if (field === null) return rejected("shape");
    receiving = copyPlainData(input, invalid, HITCH_DATA);
    stored = field ? { witness: copyPlainData(field.value, invalid, HITCH_DATA) } : null;
  } catch { return rejected("shape"); }
  const { proveTrailerHitch, readTrailerHitchWitness } = await import("@permitzip/bim-moves");
  if (!stored) {
    const answer = proveTrailerHitch(receiving);
    if (answer.status !== "checked") return rejected(answer.reason);
    stored = answer;
  }
  const { witness } = stored, check = readTrailerHitchWitness(witness, receiving);
  return { witness: check.status === "accepted" ? witness : null, check };
}
