// SPDX-License-Identifier: Apache-2.0
/**
 * A model handed to a session in the same process, without writing it out as
 * text and reading it back. The reader gets what that round trip would have
 * given it:
 *
 * - Nothing it does can reach the server's copy. Elements and connections are
 *   frozen all the way down, and the record and the list holding them are new
 *   for every reader.
 * - It sees no more. A record that mentions private notes, or that JSON would
 *   change (an undefined field, NaN, a class), is never shared: it goes
 *   through `withoutInternalNotesOnWire`, the rule every other session's text
 *   goes through, and the reader gets that copy.
 *
 * What was worked out for a record is kept as long as the record. Committed
 * records are replaced, never edited, so an edit costs the records it changed.
 */
import { z } from "zod";
import { ownRecordOf } from "../store";
import type { BimElement, Connection, ModelState } from "../types";
import { mayCarryPrivateNotes, withoutInternalNotesOnWire } from "./audience-projection";

/** A record under its key, written just before it is read: the object itself, unchecked. */
const wrapped = z.custom<Record<string, object | undefined>>((value) => typeof value === "object" && value !== null);
/** Records checked and frozen (true), or that need a copy of their own (false). */
const shareable = new WeakMap<object, boolean>();
/** The copy of a record that can't be shared: for a reader of private notes, and for everyone else. */
const copies = { all: new WeakMap<object, object>(), withheld: new WeakMap<object, object>() };

/** True when JSON would give back exactly `value` and nothing in it mentions a private note. */
function plainData(value: unknown): boolean {
  switch (typeof value) {
    case "string": return !mayCarryPrivateNotes(value);
    case "boolean": return true;
    case "number": return Number.isFinite(value) && !Object.is(value, -0);
    case "object": break;
    default: return false;
  }
  if (value === null) return true;
  if (Array.isArray(value)) {
    // Its own keys are its places and "length". Any other key, or a gap (read as undefined), would not survive JSON.
    if (Object.getPrototypeOf(value) !== Array.prototype || Reflect.ownKeys(value).length !== value.length + 1) return false;
    for (let i = 0; i < value.length; i++) if (!plainData(value[i])) return false;
    return true;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype) return false;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || mayCarryPrivateNotes(key)) return false;
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field?.enumerable || !("value" in field) || !plainData(field.value)) return false;
  }
  return true;
}

function freezeAll(value: unknown): void {
  if (typeof value !== "object" || value === null) return;
  Object.freeze(value);
  if (Array.isArray(value)) for (const inner of value) freezeAll(inner);
  else for (const inner of Object.values(value)) freezeAll(inner);
}

/** `record`, held under `key`, as this reader may have it; undefined when the note rule drops it whole. */
function readerCopy<T extends object>(key: string, record: T, includePrivateNotes: boolean): T | undefined {
  // The rule goes by field name, so a record under such a key is dropped whatever it holds. Never kept: the key isn't the record's own.
  const named = mayCarryPrivateNotes(key);
  if (!named) {
    let shared = shareable.get(record);
    if (shared === undefined) {
      shared = plainData(record);
      if (shared) freezeAll(record);
      shareable.set(record, shared);
    }
    if (shared) return record;
  }
  const kept = includePrivateNotes ? copies.all : copies.withheld;
  const known = named ? undefined : kept.get(record);
  if (known) return known as T;
  const text = withoutInternalNotesOnWire(JSON.stringify(Object.fromEntries([[key, record]])), includePrivateNotes);
  const copy = wrapped.parse(JSON.parse(text))[key] as T | undefined;
  if (copy === undefined) return undefined;
  freezeAll(copy);
  if (!named) kept.set(record, copy);
  return copy;
}

/** `model`'s elements and connections for one reader in this process. Every other field stays the caller's to copy. */
export function inProcessModel(model: Pick<ModelState, "elements" | "connections">, includePrivateNotes: boolean): Pick<ModelState, "elements" | "connections"> {
  return {
    elements: ownRecordOf(model.elements, (id, el): BimElement | undefined => readerCopy(id, el, includePrivateNotes)),
    connections: model.connections.flatMap((connection): Connection[] => {
      const mine = readerCopy("connection", connection, includePrivateNotes);
      return mine ? [mine] : [];
    }),
  };
}
