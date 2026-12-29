import { determinationSlot, subjectKeyOf } from "../graph/auxiliary";
import { isDeterminationRecord } from "../graph/records";
import { activePackSet } from "../packs/scope";
import { packSetReadsRecorded, type PackSet } from "../packs/set";
import { registerRevisionCarry } from "../revision-carry";
import { elementsOfKind, elementValues } from "../store";
import type { BimElement } from "../types";
import { hostIdOf } from "./hosted";
import { measureReadIds } from "./measure";
import { buildReverse, deriveReverse, lookupReverse, type ReverseIndex, type ReverseMove } from "./reverse-index";

/**
 * Which elements' quantities read a record: a type's instances, the space
 * that takes its area from a room, the footing that stops at a pad. The
 * reverse of what each measure rule names in `reads`, built once per element
 * record and carried to the next revision by moving only the changed
 * elements and their readers. The takeoff and a change comparison both ask
 * `elementsToRemeasure`, so neither misses a quantity whose own record is
 * unchanged.
 */

type Elements = Readonly<Record<string, BimElement>>;

interface Cached {
  readonly set: PackSet;
  readonly index: ReverseIndex;
}

const cache = new WeakMap<Elements, Cached>();

/**
 * The records one element's quantities read, less two that are followed
 * without the index: what it hosts (each names its host) and, for a column,
 * the levels (its storey is the next level up, so it reads every one).
 */
function indexedReads(elements: Elements, el: BimElement | undefined, set: PackSet): readonly string[] {
  if (!el) return [];
  return measureReadIds(elements, el, set).filter((id) => {
    const read = elements[id];
    return hostIdOf(read) !== el.id && !(el.kind === "column" && read?.kind === "level");
  });
}

function build(elements: Elements, set: PackSet): ReverseIndex {
  return buildReverse((add) => {
    for (const el of elementValues(elements)) for (const id of new Set(indexedReads(elements, el, set))) add(id, el.id);
  });
}

function indexFor(elements: Elements, set: PackSet): ReverseIndex {
  const hit = cache.get(elements);
  if (hit?.set === set && !packSetReadsRecorded()) return hit.index;
  const index = build(elements, set);
  cache.set(elements, { set, index });
  return index;
}

function follow(index: ReverseIndex, from: Elements, to: Elements, changedIds: Iterable<string>): Set<string> {
  const out = new Set<string>();
  const addReaders = (id: string): void => {
    for (const reader of lookupReverse(index, id)) out.add(reader);
  };
  let levels = false;
  for (const id of changedIds) {
    out.add(id);
    addReaders(id);
    // A rule that used a default before a decision existed could only name
    // its graph slot. After the first record arrives it can read its actual id.
    const added = to[id];
    if (isDeterminationRecord(added)) addReaders(determinationSlot(subjectKeyOf(added), added.determination.key));
    for (const host of [hostIdOf(from[id]), hostIdOf(to[id])]) {
      if (host === null) continue;
      out.add(host);
      // What reads a host may read what it holds: a new door changes the space its wall bounds.
      addReaders(host);
    }
    if (from[id]?.kind === "level" || to[id]?.kind === "level") levels = true;
  }
  if (levels) for (const column of elementsOfKind(to, "column")) out.add(column.id);
  return out;
}

/** Build this record's index now, so the first edit after a cold read doesn't wait for it. */
export function warmReaders(elements: Elements, set: PackSet = activePackSet()): void {
  indexFor(elements, set);
}

/** Every element whose quantities an edit at `changedIds` may have changed: those ids, their hosts and every element whose measure reads one of them. `to` differs from `from` only at `changedIds`. */
export function elementsToRemeasure(from: Elements, to: Elements, changedIds: Iterable<string>, set: PackSet = activePackSet()): Set<string> {
  return follow(indexFor(from, set), from, to, changedIds);
}

/** Make `to`'s index from `from`'s, if `from` has one. Carry the hosted index first: the rules read it. */
export function carryReaders(from: Elements, to: Elements, changedIds: Iterable<string>): void {
  const base = cache.get(from);
  if (!base || from === to || cache.has(to)) return;
  const { set, index } = base;
  const moves: ReverseMove[] = [];
  for (const id of follow(index, from, to, changedIds)) moves.push({ id, was: indexedReads(from, from[id], set), now: indexedReads(to, to[id], set) });
  cache.set(to, { set, index: deriveReverse(index, moves) });
}

registerRevisionCarry("qto.readers", (from, to, changedIds) => carryReaders(from, to, changedIds));
