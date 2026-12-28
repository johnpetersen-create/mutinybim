// SPDX-License-Identifier: Apache-2.0
import { replayField } from "./replay-field";
import type { RoutedTensionFixture } from "@permitzip/bim-moves";

/** Independently replay supplied evidence. A malformed replay never requests a new solve. */
export async function routedTension(fixture: RoutedTensionFixture, replay?: { receipt: unknown }) {
  const { solveRoutedTension, readRoutedTension } = await import("@permitzip/bim-moves");
  const field = replayField(replay, "receipt");
  if (field === null) return { receipt: null, verdict: "rejected" as const, reason: "invalid route receipt" };
  const receipt = field ? field.value : solveRoutedTension(fixture);
  const result = readRoutedTension(receipt, fixture);
  return result.status === "ok"
    ? { receipt, verdict: result.summary.verdict, reason: result.summary.failure ?? result.summary.stop }
    : { receipt: null, verdict: "rejected" as const, reason: result.reason };
}
