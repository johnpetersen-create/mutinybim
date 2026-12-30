// SPDX-License-Identifier: Apache-2.0
import type { ScriptContext } from "./context";
import { sliceOf } from "./working";

/** A route can see some obstacles even when the host couldn't supply the entire link. */
export function routeLinkLimits(ctx: ScriptContext, unreadPlacements: readonly string[]): string[] {
  const slice = sliceOf(ctx);
  const missing = new Set([...(slice?.linkedUnread ?? []), ...unreadPlacements]);
  const limits: string[] = [];
  if (missing.size) limits.push(`Linked models weren't read: ${[...missing].join(", ")}. Set reads.linked to true, and check that they are loaded.`);
  if (slice?.linkedIncomplete || slice?.linkedSources?.some((s) => s.partlyRead)) {
    limits.push("Only the linked geometry supplied by the host was checked. Its coverage is incomplete.");
  }
  return limits;
}
