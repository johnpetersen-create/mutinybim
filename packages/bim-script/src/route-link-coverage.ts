// SPDX-License-Identifier: Apache-2.0
import type { ScriptContext } from "./context";
import { linkedGeometryWarning } from "./slice";
import { sliceOf } from "./working";

export function routeLinkLimits(ctx: ScriptContext, unreadPlacements: readonly string[]): string[] {
  const slice = sliceOf(ctx);
  const missing = new Set([...(slice?.linkedUnread ?? []), ...unreadPlacements]);
  const limits: string[] = [];
  if (missing.size) limits.push(`Linked models weren't read: ${[...missing].join(", ")}. Set reads.linked to true, and check that they are loaded.`);
  const incomplete = linkedGeometryWarning(slice);
  if (incomplete) limits.push(incomplete);
  return limits;
}
