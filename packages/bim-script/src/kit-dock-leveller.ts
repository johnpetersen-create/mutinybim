// SPDX-License-Identifier: Apache-2.0
import { copyPlainData } from "@permitzip/bim-kernel";
import type { DockLevellerFixture } from "@permitzip/bim-moves";
import { replayField } from "./replay-field";

/** Declared synthetic support transfer only; no equipment or site capacity claim. */
export async function dockLeveller(fixture: DockLevellerFixture, replay?: { receipt: unknown }) {
  const invalid = (): never => { throw new Error("invalid dock-leveller data"); };
  try {
    // Bind both inputs before the lazy import. Return the proof that was
    // actually replayed even if the caller later edits its copy.
    const declaration = copyPlainData(fixture, invalid, { depth: 12, entries: 4096, characters: 65536 });
    const field = replayField(replay === undefined ? undefined : copyPlainData(replay, invalid), "receipt");
    if (field === null) return { receipt: null, verdict: "rejected" as const, reason: "invalid dock-leveller receipt" };
    const { solveDockLeveller, readDockLeveller } = await import("@permitzip/bim-moves");
    const receipt = field ? field.value : solveDockLeveller(declaration);
    const result = readDockLeveller(receipt, declaration);
    return result.status === "ok"
      ? { receipt, verdict: result.answer.verdict, reason: result.answer.stop }
      : { receipt: null, verdict: "rejected" as const, reason: result.reason };
  } catch {
    return { receipt: null, verdict: "rejected" as const, reason: "invalid dock-leveller fixture or receipt" };
  }
}
