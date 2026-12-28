import { ReadIndex, withElementReads } from "../elements/reads";
import { recordsOfKinds, type ElementChange } from "../store";
import { asElementId, type ModelState } from "../types";
import type { EffectHandle, EffectNode, EffectRead, EffectSourceRow, EffectUse } from "./graph";

type Elements = ModelState["elements"];

export const same = <T>(a: readonly T[], b: readonly T[], equal: (x: T, y: T | undefined) => boolean = (x, y) => x === y) => a.length === b.length && a.every((x, i) => equal(x, b[i]));
const sameNode = (a: EffectNode, b: EffectNode | undefined) => a.id === b?.id && a.name === b.name && a.rule === b.rule && a.startsOff === b.startsOff && same(a.from ?? [], b.from ?? []);
const sameUse = (a: EffectUse, b: EffectUse | undefined) => a.elementId === b?.elementId && a.node === b.node && a.as === b.as && a.without === b.without;
export const sameHandle = (a: EffectHandle, b: EffectHandle | undefined) => a.elementId === b?.elementId && a.node === b.node && a.name === b.name && a.note === b.note && a.use === b.use && same(a.positions ?? [], b.positions ?? []);
export const sameRead = (a: EffectRead, b: EffectRead) => same(a.nodes ?? [], b.nodes ?? [], sameNode) && same(a.uses ?? [], b.uses ?? [], sameUse)
  && same(a.handles ?? [], b.handles ?? [], sameHandle) && same(a.off ?? [], b.off ?? []) && same(a.unstated ?? [], b.unstated ?? []) && same(a.groups ?? [], b.groups ?? []);

const isEmpty = ({ nodes, uses, handles, off, unstated, groups }: EffectRead) => ![nodes, uses, handles, off, unstated, groups].some((list) => list?.length);

const NO_GROUPS: readonly string[] = [];

/** The record that joins a supply to what is on it. */
export const LINK = "service_link";

/** An answer of a row: about a record, or about a group of them. */
export const ofRecord = (id: string): string => `|${id}`;
export const ofGroup = (group: string): string => `=${group}`;

/**
 * What one add-on row states, a record or a group at a time, kept across
 * edits: each answer is asked for again only after something it read changed.
 */
export class SourceReads {
  readonly stated = new Map<string, EffectRead>();
  /** Answers to ask for again: records, then the groups they are in. */
  private readonly records = new Set<string>();
  private readonly grouped = new Set<string>();
  /** While the model is still being read: the groups and links that were asked for. Null: all of them. */
  private known: Set<string> | null = new Set();
  private readonly read = new ReadIndex();
  private readonly members = new Map<string, Set<string>>();

  constructor(readonly row: EffectSourceRow) {}

  /** Whether a group or a link was asked for. */
  knows(answer: string): boolean {
    return this.known?.has(answer) ?? true;
  }

  /** Every answer has been asked for. */
  complete(): void {
    this.known = null;
  }

  private again(answer: string): void {
    (answer.startsWith("|") ? this.records : this.grouped).add(answer);
  }

  /** After an edit: note what to ask again. */
  follow(changes: readonly ElementChange[]): void {
    for (const answer of this.read.touchedBy(changes)) this.again(answer);
    for (const { id, was, is } of changes) if ([was, is].some((record) => record && this.row.kinds.includes(record.kind))) this.again(ofRecord(id));
  }

  /** Ask for all of them, as for an add-on that has just been switched on. */
  askAll(elements: Elements): void {
    this.complete();
    for (const { id } of recordsOfKinds(elements, this.row.kinds)) this.again(ofRecord(id));
  }

  /** The next answer to ask again. */
  next(): string | undefined {
    for (const list of [this.records, this.grouped]) for (const answer of list) return answer;
    return undefined;
  }

  /** How many answers there are to ask again. */
  get waiting(): number {
    return this.records.size + this.grouped.size;
  }

  groups(): Iterable<string> {
    return this.members.keys();
  }

  groupsOf(id: string): readonly string[] {
    return this.stated.get(this.pieceOf(ofRecord(id)))?.groups ?? NO_GROUPS;
  }

  private pieceOf(answer: string): string {
    return `${this.row.id}${answer}`;
  }

  /** Ask for one answer. The piece it is, if it states something else now. */
  ask(answer: string, elements: Elements): string | null {
    const id = answer.slice(1);
    if (!answer.startsWith("|")) {
      this.known?.add(answer);
      this.grouped.delete(answer);
      const ids = this.members.get(id);
      return this.keep(answer, elements, ids ? (view) => this.row.readGroup?.(id, [...ids].sort().flatMap((of) => view[asElementId(of)] ?? []), view) ?? null : null);
    }
    this.records.delete(answer);
    const el = elements[asElementId(id)];
    if (el?.kind === LINK) this.known?.add(answer);
    const before = this.groupsOf(id);
    const piece = this.keep(answer, elements, el && this.row.kinds.includes(el.kind) ? (view) => this.row.read(el, view) : null);
    const after = piece ? this.groupsOf(id) : before;
    if (before === after || same(before, after)) return piece;
    for (const group of before) {
      const of = this.members.get(group);
      if (of?.delete(id) && of.size === 0) this.members.delete(group);
    }
    for (const group of after) {
      const of = this.members.get(group);
      if (of) of.add(id);
      else this.members.set(group, new Set([id]));
    }
    // One that was never asked for is asked with everyone in it, when its turn comes.
    for (const group of [...before, ...after]) if (this.knows(ofGroup(group))) this.grouped.add(ofGroup(group));
    return piece;
  }

  /** Work out one answer and keep it with what it read. */
  private keep(answer: string, elements: Elements, work: ((view: Elements) => EffectRead | null) | null): string | null {
    const piece = this.pieceOf(answer);
    const held = this.stated.get(piece);
    const found = work && withElementReads(elements, (view) => {
      try {
        return work(view);
      } catch {
        // An add-on that fails links nothing here. It never stops a walk or a script, and it says so.
        return { unstated: [`${this.row.label} couldn't be read from part of this model, so nothing linked there turns on or off.`] };
      }
    });
    this.read.put(answer, found?.reads ?? null);
    const read = found?.result && !isEmpty(found.result) ? found.result : null;
    if (held && read && sameRead(held, read)) return null;
    if (read) this.stated.set(piece, read);
    else this.stated.delete(piece);
    return held || read ? piece : null;
  }
}

/** What an effect source states of a model, all at once: for an add-on's own tests, and for reading it without a walk. */
export function effectReads(row: EffectSourceRow, elements: Elements): EffectRead[] {
  const reads = new SourceReads(row);
  for (const { id } of recordsOfKinds(elements, row.kinds)) reads.ask(ofRecord(id), elements);
  for (const group of reads.groups()) reads.ask(ofGroup(group), elements);
  return [...reads.stated].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, read]) => read);
}
