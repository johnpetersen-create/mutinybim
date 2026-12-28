// SPDX-License-Identifier: Apache-2.0
import { copyPlainData } from "@permitzip/bim-kernel";
import { replayField } from "./replay-field";
import type { RoutedTensionFixture } from "@permitzip/bim-moves";

/** Independently replay supplied evidence. A malformed replay never requests a new solve. */
export async function routedTension(fixture: RoutedTensionFixture, replay?: { receipt: unknown }) {
  const rejected = { receipt: null, verdict: "rejected" as const, reason: "invalid route receipt" };
  const field = replayField(replay, "receipt");
  if (field === null) return rejected;
  // Both copies come before the first await, so a later change to either object can't reach the answer.
  const unreadable = Symbol("unreadable");
  const copy = <T>(value: T): T | typeof unreadable => {
    try { return copyPlainData(value, () => { throw new RangeError("Not plain data."); }); }
    catch { return unreadable; }
  };
  const declaration = copy(fixture), stored = field ? copy(field.value) : undefined;
  if (declaration === unreadable || stored === unreadable) return rejected;
  const { solveRoutedTension, readRoutedTension } = await import("@permitzip/bim-moves");
  const receipt = field ? stored : solveRoutedTension(declaration);
  const result = readRoutedTension(receipt, declaration);
  return result.status === "ok"
    ? { receipt, verdict: result.summary.verdict, reason: result.summary.failure ?? result.summary.stop }
    : { receipt: null, verdict: "rejected" as const, reason: result.reason };
}
