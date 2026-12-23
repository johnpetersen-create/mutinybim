import type { BimElement } from "../types";
import { coreElementName, isCoreElement } from "./feature";
import { lockOf } from "./read";

/**
 * A lock in words, apart from `lock.ts` because loading that file registers
 * the lock check. Edit hooks run in the order they register, and the check has
 * to come after those that move what follows an edit (an anchored footing).
 */

const STATE_WORDS: Readonly<Record<string, string>> = { existing: "existing conditions", issued: "issued work" };

/** A lock state in words: "existing conditions", "issued work", or a newer state quoted as stored. */
export function lockStateWords(state: string): string {
  return STATE_WORDS[state] ?? `"${state}"`;
}

/** Why `el` can't change, or null when it isn't locked. */
export function lockedRefusal(el: BimElement | undefined): string | null {
  const read = lockOf(el);
  if (!read || !isCoreElement(el)) return null;
  const reason = read.lock.reason.trim();
  return `${coreElementName(el)} is locked as ${lockStateWords(read.lock.state)}${reason ? ` (${reason})` : ""}, so it can't be changed. Unlock it first`;
}
