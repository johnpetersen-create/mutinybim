/**
 * Which elements name a record, by the record's id, carried from one revision
 * to the next by moving only what changed. Layered: a carried index is the
 * one before plus the lists the edit changed. Lookups walk at most
 * `MAX_DEPTH` layers; past that the layers fold into one map.
 */

const MAX_DEPTH = 32;
const NONE: readonly string[] = Object.freeze([]);

export interface ReverseIndex {
  readonly parent: ReverseIndex | null;
  readonly own: ReadonlyMap<string, readonly string[]>;
  readonly depth: number;
}

/** One element whose named records may differ: what it named before and what it names now. */
export interface ReverseMove {
  readonly id: string;
  readonly was: readonly string[];
  readonly now: readonly string[];
}

/** The ids of the elements that name `key`, in no particular order. */
export function lookupReverse(index: ReverseIndex, key: string): readonly string[] {
  for (let l: ReverseIndex | null = index; l; l = l.parent) {
    const hit = l.own.get(key);
    if (hit) return hit;
  }
  return NONE;
}

/** An index over every element's named records; `each` calls back once per element and record it names. */
export function buildReverse(each: (add: (key: string, id: string) => void) => void): ReverseIndex {
  const own = new Map<string, string[]>();
  each((key, id) => {
    const list = own.get(key);
    if (list) list.push(id);
    else own.set(key, [id]);
  });
  return { parent: null, own, depth: 0 };
}

function fold(index: ReverseIndex): ReverseIndex {
  const chain: ReverseIndex[] = [];
  for (let l: ReverseIndex | null = index; l; l = l.parent) chain.push(l);
  const own = new Map<string, readonly string[]>();
  for (let i = chain.length - 1; i >= 0; i--) for (const [k, v] of chain[i]?.own ?? []) own.set(k, v);
  return { parent: null, own, depth: 0 };
}

/** The index after `moves`; `base` itself when none of them changed what an element names. */
export function deriveReverse(base: ReverseIndex, moves: Iterable<ReverseMove>): ReverseIndex {
  const own = new Map<string, string[]>();
  const listFor = (key: string): string[] => {
    let list = own.get(key);
    if (!list) {
      list = [...lookupReverse(base, key)];
      own.set(key, list);
    }
    return list;
  };
  for (const { id, was, now } of moves) {
    for (const key of was) {
      if (now.includes(key)) continue;
      const list = listFor(key);
      const at = list.indexOf(id);
      if (at >= 0) list.splice(at, 1);
    }
    for (const key of now) {
      if (was.includes(key)) continue;
      const list = listFor(key);
      if (!list.includes(id)) list.push(id);
    }
  }
  if (own.size === 0) return base;
  const next: ReverseIndex = { parent: base, own, depth: base.depth + 1 };
  return next.depth > MAX_DEPTH ? fold(next) : next;
}
