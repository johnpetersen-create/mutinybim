import { hostIdOf, readingHost } from "../elements/reads";
import { registerRevisionCarry } from "../revision-carry";
import { elementValues } from "../store";
import type { BimElement } from "../types";
import { buildReverse, deriveReverse, lookupReverse, type ReverseIndex, type ReverseMove } from "./reverse-index";

/**
 * What each element hosts (a wall's doors and windows, a segment's taps):
 * every record that names a `hostId`. Built once per element record by one
 * pass, then carried to the next revision by moving only the changed
 * elements, so a measure that reads a host's openings never scans the model
 * on an edit.
 */

type Elements = Readonly<Record<string, BimElement>>;

const cache = new WeakMap<Elements, ReverseIndex>();

export { hostIdOf };

function build(elements: Elements): ReverseIndex {
  return buildReverse((add) => {
    for (const el of elementValues(elements)) {
      const host = hostIdOf(el);
      if (host !== null) add(host, el.id);
    }
  });
}

/** The index for `to`, a record that differs from `from` only at `changedIds`. */
function derive(base: ReverseIndex, from: Elements, to: Elements, changedIds: Iterable<string>): ReverseIndex {
  const moves: ReverseMove[] = [];
  for (const id of changedIds) {
    const was = hostIdOf(from[id]);
    const now = hostIdOf(to[id]);
    if (was !== now) moves.push({ id, was: was === null ? [] : [was], now: now === null ? [] : [now] });
  }
  return deriveReverse(base, moves);
}

/** The ids of the elements hosted on `hostId` in this record, in no particular order. */
export function hostedIds(source: Elements, hostId: string): readonly string[] {
  const elements = readingHost(source, hostId);
  let index = cache.get(elements);
  if (!index) {
    index = build(elements);
    cache.set(elements, index);
  }
  return lookupReverse(index, hostId);
}

/**
 * Make `to`'s index from `from`'s when `to` was made outside the command
 * core (a scenario overlay, a preview): `to` differs from `from` only at
 * `changedIds`. No-op when `to` already has one; builds `from`'s first if
 * needed (one pass, then cached).
 */
export function carryHostedIndex(from: Elements, to: Elements, changedIds: Iterable<string>): void {
  if (from === to || cache.has(to)) return;
  let base = cache.get(from);
  if (!base) {
    base = build(from);
    cache.set(from, base);
  }
  cache.set(to, derive(base, from, to, changedIds));
}

registerRevisionCarry("qto.hosted", (from, to, changedIds) => {
  const base = cache.get(from);
  if (!base || cache.has(to)) return;
  cache.set(to, derive(base, from, to, changedIds));
});
