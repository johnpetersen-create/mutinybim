import type { BimElement, ModelState } from "../types";

type Elements = ModelState["elements"];
type Records = Readonly<Record<string, BimElement | undefined>>;

/** Whether the same reads from `next` would find the same records. Records are never changed in place. */
export type UnchangedIn = (next: Elements) => boolean;

/** Kept with an answer for as long as the answer is, so it holds the records read and never the model they came from. */
function comparison(reads: readonly (readonly [string, BimElement | undefined])[], all: boolean): UnchangedIn {
  return (next) => !all && reads.every(([id, el]) => (next as Records)[id] === el);
}

/**
 * Work something out from a model and note every record it read on the way.
 * The answer can be kept until `unchangedIn` says one of them changed.
 * Listing the whole model counts as reading all of it.
 */
export function withElementReads<T>(source: Elements, work: (elements: Elements) => T): { readonly result: T; readonly unchangedIn: UnchangedIn } {
  const reads = new Map<string, BimElement | undefined>();
  let all = false;
  const records = source as Records;
  const tracked = new Proxy(source, {
    get(target, key, receiver) {
      if (typeof key === "string") reads.set(key, records[key]);
      const value: unknown = Reflect.get(target, key, receiver);
      return value;
    },
    has(target, key) {
      if (typeof key === "string") reads.set(key, records[key]);
      return Reflect.has(target, key);
    },
    ownKeys(target) {
      all = true;
      return Reflect.ownKeys(target);
    },
  });
  const result = work(tracked);
  return { result, unchangedIn: comparison([...reads], all) };
}
