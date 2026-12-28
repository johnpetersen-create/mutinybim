import type { BimElement, ModelState } from "../types";

type Elements = ModelState["elements"];

export interface ElementReads {
  /** Every record asked for by id, found or not. */
  readonly ids: ReadonlySet<string>;
  /** Kinds it went through every record of. */
  readonly kinds: ReadonlySet<string>;
  /** Hosts whose lists of attached records were requested, including empty lists. */
  readonly hosts?: ReadonlySet<string>;
  /** It listed the whole model, which counts as reading all of it, so `ids` and `kinds` are empty. */
  readonly all: boolean;
}

const NONE: ReadonlySet<string> = new Set();

/** A view gives its notes when asked for this. A model has nothing by it. */
const NOTES = Symbol("what was read");

/** Notes what is read through one view of a model. */
class Notes implements ProxyHandler<Elements> {
  /** Made when there is something to put in them: most answers read nothing. */
  ids: Set<string> | undefined;
  kinds: Set<string> | undefined;
  hosts: Set<string> | undefined;
  all = false;

  constructor(readonly source: Elements) {}

  snapshot(): ElementReads {
    return { ids: this.ids ?? NONE, kinds: this.kinds ?? NONE, all: this.all, ...(this.hosts ? { hosts: this.hosts } : {}) };
  }

  private note(key: string | symbol): void {
    if (typeof key === "string" && !this.all) (this.ids ??= new Set()).add(key);
  }

  get(target: Elements, key: string | symbol): unknown {
    if (key === NOTES) return this;
    this.note(key);
    return Reflect.get(target, key);
  }

  has(target: Elements, key: string | symbol): boolean {
    this.note(key);
    return Reflect.has(target, key);
  }

  /** `Object.hasOwn` asks this. Listing the values asks it for every record too, after `ownKeys`. */
  getOwnPropertyDescriptor(target: Elements, key: string | symbol): PropertyDescriptor | undefined {
    this.note(key);
    return Reflect.getOwnPropertyDescriptor(target, key);
  }

  ownKeys(target: Elements): (string | symbol)[] {
    this.all = true;
    this.ids = this.kinds = this.hosts = undefined;
    return Reflect.ownKeys(target);
  }
}

/**
 * The model itself, to look up an index that is kept for a model state. When
 * `elements` is a view that notes what is read, it notes that every record of
 * these kinds was. An index kept for a view is right but serves one answer,
 * and the next one builds it again.
 */
export function readingKinds(elements: Elements, kinds: readonly string[]): Elements {
  let at = elements;
  for (let notes: unknown = Reflect.get(at, NOTES); notes instanceof Notes; notes = Reflect.get(at, NOTES)) {
    if (!notes.all) for (const kind of kinds) (notes.kinds ??= new Set()).add(kind);
    at = notes.source;
  }
  return at;
}

/** A lookup through the shared host index observes this host, even before its first opening. */
export function readingHost(elements: Elements, hostId: string): Elements {
  let at = elements;
  for (let notes: unknown = Reflect.get(at, NOTES); notes instanceof Notes; notes = Reflect.get(at, NOTES)) {
    if (!notes.all) (notes.hosts ??= new Set()).add(hostId);
    at = notes.source;
  }
  return at;
}

/** What an index needs of a record before and after an edit. A guest copy can omit the record itself. */
export interface ReadSource {
  readonly kind: BimElement["kind"];
  readonly hostId?: unknown;
}

/** The host an element names, or null. */
export function hostIdOf(el: ReadSource | undefined): string | null {
  return typeof el?.hostId === "string" && el.hostId !== "" ? el.hostId : null;
}

/**
 * A view of a model that notes every record read through it, for several answers that are kept or dropped together.
 * `reads` is what they read so far. What a helper keeps by the model it was given is shared among them.
 */
export function notingReads(source: Elements): { readonly elements: Elements; readonly reads: () => ElementReads } {
  const notes = new Notes(source);
  return {
    elements: new Proxy(source, notes),
    reads: () => notes.snapshot(),
  };
}

/**
 * Read related answers in one pass. Helpers keyed by the view build their
 * kind indexes once. Each call gives only the ids and hosts it asked for,
 * plus the kinds scanned so far (a cache hit can depend on an earlier scan).
 * Use for matching direct references within one group, never as independent
 * invalidation records: for those, use withElementReads.
 */
export function directReadsInPass(source: Elements): (work: (elements: Elements) => void) => ElementReads {
  const notes = new Notes(source);
  const elements = new Proxy(source, notes);
  const kinds = new Set<string>();
  return work => {
    notes.ids = notes.hosts = notes.kinds = undefined;
    notes.all = false;
    work(elements);
    const read = notes.snapshot();
    if (read.all) return read;
    for (const kind of read.kinds) kinds.add(kind);
    return { ...read, kinds: new Set(kinds) };
  };
}

/**
 * Work something out from a model and note every record it read on the way.
 * The answer can be kept until one of those changes (`ReadIndex`). The notes
 * hold ids only, never the model they came from.
 *
 * Each answer gets a view of its own. What a helper keeps by the model it was
 * given, such as an index in a WeakMap, is then never found by the next
 * answer, which would use it without having read it.
 */
export function withElementReads<T>(source: Elements, work: (elements: Elements) => T): { readonly result: T; readonly reads: ElementReads } {
  const { elements, reads } = notingReads(source);
  const result = work(elements);
  return { result, reads: reads() };
}

/** Sets by key, each gone again once it is empty. */
export class Listed {
  private readonly of = new Map<string, Set<string>>();

  add(key: string, id: string): void {
    const at = this.of.get(key);
    if (at) at.add(id);
    else this.of.set(key, new Set([id]));
  }

  remove(key: string, id: string): void {
    const at = this.of.get(key);
    if (at?.delete(id) && at.size === 0) this.of.delete(key);
  }

  get(key: string): ReadonlySet<string> {
    return this.of.get(key) ?? NONE;
  }
}

/** What an answer read, as short as it can be kept: most read one record, or none. */
type Held = string | readonly string[];

/**
 * Which answers read what, turned round: what an edit changed gives the
 * answers to work out again, and no others are looked at. It is turned round
 * when the first edit asks, since a model that is only looked at never does.
 */
export class ReadIndex {
  private readonly ids = new Map<string, Held>();
  private readonly kinds = new Map<string, Held>();
  private readonly hosts = new Map<string, Held>();
  private readonly byHost = new Listed();
  private readonly byId = new Listed();
  private readonly byKind = new Listed();
  private readonly byAll = new Set<string>();
  private turned = false;

  /** What an answer read this time. Null: there is no such answer any more. */
  put(answer: string, reads: ElementReads | null): void {
    this.hold(this.ids, this.byId, answer, reads?.ids ?? NONE);
    this.hold(this.kinds, this.byKind, answer, reads?.kinds ?? NONE);
    this.hold(this.hosts, this.byHost, answer, reads?.hosts ?? NONE);
    if (reads?.all) this.byAll.add(answer);
    else this.byAll.delete(answer);
  }

  /**
   * What an answer read this time, besides what it read before. For an index
   * that serves several revisions of a model: an undo goes back to one where
   * the earlier reads count again.
   */
  add(answer: string, reads: ElementReads): void {
    this.hold(this.ids, this.byId, answer, both(this.ids.get(answer), reads.ids));
    this.hold(this.kinds, this.byKind, answer, both(this.kinds.get(answer), reads.kinds));
    this.hold(this.hosts, this.byHost, answer, both(this.hosts.get(answer), reads.hosts ?? NONE));
    if (reads.all) this.byAll.add(answer);
  }

  /** The answers that read any of what changed. */
  touchedBy(changes: readonly { id: string; was: ReadSource | undefined; is: ReadSource | undefined }[]): Set<string> {
    if (!this.turned) {
      this.turned = true;
      for (const [held, by] of [[this.ids, this.byId], [this.kinds, this.byKind], [this.hosts, this.byHost]] as const) for (const [answer, keys] of held) for (const key of listOf(keys)) by.add(key, answer);
    }
    const out = new Set(changes.length > 0 ? this.byAll : NONE);
    const kinds = new Set<BimElement["kind"]>();
    for (const { id, was, is } of changes) {
      for (const answer of this.byId.get(id)) out.add(answer);
      for (const record of [was, is]) {
        if (!record) continue;
        kinds.add(record.kind);
        const host = hostIdOf(record);
        if (host) for (const answer of this.byHost.get(host)) out.add(answer);
      }
    }
    for (const kind of kinds) for (const answer of this.byKind.get(kind)) out.add(answer);
    return out;
  }

  /** Hold what an answer read now in place of what it read before, both ways round. */
  private hold(held: Map<string, Held>, by: Listed, answer: string, now: ReadonlySet<string>): void {
    const before = held.get(answer);
    if (before === undefined && now.size === 0) return;
    if (this.turned) {
      for (const key of listOf(before)) if (!now.has(key)) by.remove(key, answer);
      for (const key of now) by.add(key, answer);
    }
    const [first] = now;
    if (first === undefined) held.delete(answer);
    else held.set(answer, now.size === 1 ? first : [...now]);
  }
}

const listOf = (held: Held | undefined): readonly string[] => (typeof held === "string" ? [held] : held ?? []);

const both = (held: Held | undefined, now: ReadonlySet<string>): ReadonlySet<string> => (held === undefined ? now : new Set([...listOf(held), ...now]));
