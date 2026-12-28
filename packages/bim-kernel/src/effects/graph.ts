import { opaqueName } from "../authorship/content-digest";
import { defineExtensionPoint } from "../packs/contract";
import type { BimElement, ElementId } from "../types";

/**
 * What follows what (contract 1.31.0, `kernel.effect_source` v1): the things in
 * a model that are on or off, and which of them follow which. Turning one off
 * reaches everything that depends on it.
 *
 * The kernel holds the graph and nothing about what it stands for. An add-on
 * reads its own records and states the links they give: a supply and what is on
 * it, a control and what it works. It never guesses one. Where a model states
 * no link, the element isn't in the graph and works as it always did.
 *
 * This follows how a design is connected. It is no calculation and no check.
 */

type Elements = Readonly<Record<string, BimElement>>;

/**
 * How a thing follows several others. `all`: every one is on. `any`: one of
 * them is. `each`: a change to any one of them changes it (two switches for the
 * same light).
 */
export type EffectRule = "all" | "any" | "each";

/** One thing that is on or off. */
export interface EffectNode {
  /** `<pack>:<anything>`, unique in the model. */
  readonly id: string;
  /** What a person calls it, for "because". */
  readonly name: string;
  /** The nodes it follows. None, or none that exist: it is on until someone turns it off. */
  readonly from?: readonly string[];
  /** Default `all`. */
  readonly rule?: EffectRule;
  /** Off until someone turns it on (a call for something to run). */
  readonly startsOff?: true;
}

/** An element that works only while a node is on. */
export interface EffectUse {
  readonly elementId: ElementId;
  readonly node: string;
  /** `supply`: without it nothing on the element works. `control`: it is what turns the element on and off. */
  readonly as: "supply" | "control";
  /** For a supply: what a person is told when it is off, in a few words. */
  readonly without?: string;
}

/** What a person can turn on and off at an element (effects/uses.ts makes a use of it). */
export interface EffectHandle {
  readonly elementId: ElementId;
  readonly node: string;
  /** The numbered positions it takes on its element. Absent: it is the element's one main handle. */
  readonly positions?: readonly number[];
  /** The one of its element's uses that works it, by id, when the link names it. */
  readonly use?: string;
  /** "Way 3", "Main". */
  readonly name: string;
  /** What it is for, when the model says. */
  readonly note?: string;
}

/** What one record, or one group of records, states. */
export interface EffectRead {
  /** Several may state one node: what each says it follows is taken together. */
  readonly nodes?: readonly EffectNode[];
  readonly uses?: readonly EffectUse[];
  readonly handles?: readonly EffectHandle[];
  /** Nodes it leaves off until someone turns them on. A switch that is drawn off says so by itself: this is for something nobody draws. */
  readonly off?: readonly string[];
  /** Links the model leaves open, in words: what is missing and what to add. */
  readonly unstated?: readonly string[];
  /** Groups this record is in, by any name. What its records state together is asked of `readGroup`. */
  readonly groups?: readonly string[];
}

/**
 * Reads the links a model states, a record at a time. What an answer looks up
 * in `elements` is noted, and it is asked for again only after one of those
 * records changes, so an edit costs what depends on it and not the model. Look
 * up what a record names. Going through every record of a kind
 * (`elementsOfKind`) works, and then each record of that kind that changes asks
 * again.
 */
export interface EffectSourceRow {
  /** `<pack>.<name>`; a first-party row keeps its bare id. */
  readonly id: string;
  readonly label: string;
  /** The kinds of record it asks about. */
  readonly kinds: readonly string[];
  /**
   * `links`: what these answers say of an element comes from its own record,
   * the groups that is in, the service links it is on, and in the same way
   * from what those leave. A walk can then answer for what a person stands by
   * as soon as those few are read. Absent: this source answers for nothing
   * until all its records are read.
   */
  readonly along?: "links";
  /** What this record states. Null: nothing. */
  read(record: BimElement, elements: Elements): EffectRead | null;
  /** What the records that named one group state together, in the order of their ids. */
  readGroup?(group: string, records: readonly BimElement[], elements: Elements): EffectRead | null;
}

export const EFFECT_SOURCE_POINT = defineExtensionPoint<EffectSourceRow>({
  id: "kernel.effect_source",
  version: 1,
  label: "What follows what",
  idOf: (row) => row.id,
});

/** Problems with effect source rows (pack conformance), in words. */
export function effectSourceRowProblems(rows: readonly EffectSourceRow[]): string[] {
  return rows.flatMap((row) => [
    ...(row.label.trim() ? [] : [`effect source ${row.id} has no label`]),
    ...(row.kinds.length > 0 ? [] : [`effect source ${row.id} names no kinds of record it reads`]),
    ...(typeof row.read === "function" ? [] : [`effect source ${row.id}: read must be a function`]),
  ]);
}

const RUNNING = "running:";

/** The node that is on while an element runs. One nothing turns on or off has none, and what follows it is always on. */
export const runningNode = (elementId: string): string => `${RUNNING}${elementId}`;
/** Whose node that is; undefined for any other node. */
export const runsAt = (node: string): string | undefined => (node.startsWith(RUNNING) ? node.slice(RUNNING.length) : undefined);

const SENT = /^sent:[0-9a-f]{24}$/;

/**
 * What a node goes by where its own id may not be seen: that is made from the
 * ids of records, and a script can call a record anything. One that has such a
 * name keeps it, so both sides of a link and both sides of a walk come to the
 * same one. The node of an element that runs says only which element.
 */
export const sentNode = (id: string): string => (SENT.test(id) || id.startsWith(RUNNING) ? id : `sent:${opaqueName(id)}`);

/** One thing that is on or off, joined to what it follows and what follows it. An element's own node is on while it runs. */
export interface EffectItem {
  readonly id: string;
  readonly name: string;
  readonly elementId: ElementId | undefined;
  /** Whether anything states it. One nothing states is on, and counts for nothing. */
  readonly stated: boolean;
  /** Off by itself as the model stands, whatever it follows: it waits for a call, or its handle is drawn off. */
  readonly leftOff: boolean;
  readonly rule: EffectRule;
  readonly from: readonly EffectItem[];
  readonly to: readonly EffectItem[];
  /** On as the model stands, before anyone has touched anything. */
  readonly on: boolean;
  /** For `inOrder`: which pass last saw it, when, and the first it leads back to. */
  pass: number;
  at: number;
  low: number;
}

interface Item extends EffectItem {
  /** What each piece states about it, and for an element's own node, what it works from. */
  nodes: Piece<EffectNode>[];
  uses: Piece<EffectUse>[];
  name: string;
  elementId: ElementId | undefined;
  stated: boolean;
  leftOff: boolean;
  rule: EffectRule;
  from: Item[];
  to: Item[];
  on: boolean;
}

const NOTHING: never[] = [];

/** What an edit to a graph did, for `EffectRun.follow`. */
export interface EffectEdit {
  /** Nodes stated anew, or no longer. */
  readonly items: ReadonlySet<EffectItem>;
  /** What was on or off before as the model stood, where that is different now. */
  readonly was: ReadonlyMap<EffectItem, boolean>;
  /** The supplies of each element that was stated anew, as they were. One that is new isn't among them. */
  readonly supplies: ReadonlyMap<ElementId, readonly EffectItem[]>;
  /** Elements that had no answer yet and have one now (`reveal`). */
  readonly revealed: ReadonlySet<ElementId>;
}

type Piece<T> = readonly [piece: string, stated: T];

/** Put what a piece states in its place, so that the order never depends on which edit came first. The list, or a new one for none. */
function placed<T>(all: Piece<T>[], piece: string, stated: T): Piece<T>[] {
  if (all.length === 0) return [[piece, stated]];
  let i = all.length;
  while (i > 0 && (all[i - 1]?.[0] ?? "") > piece) i--;
  all.splice(i, 0, [piece, stated]);
  return all;
}

const taken = <T>(all: Piece<T>[], piece: string): Piece<T>[] => (all.some(([of]) => of === piece) ? all.filter(([of]) => of !== piece) : all);

const nodeOrder = (a: string, b: string) => (a === b ? 0 : sentNode(a) < sentNode(b) ? -1 : 1);

/** Main handles first, then by position. Two in one place come in the same order for a guest, who has other names for the nodes. */
const handleOrder = (a: EffectHandle, b: EffectHandle) => (a.positions?.[0] ?? -1) - (b.positions?.[0] ?? -1) || nodeOrder(a.node, b.node);

/**
 * What a model's links join, in pieces that are stated and taken back one at a
 * time. Working out an edit visits what it changed and what follows from that.
 */
export class EffectGraph {
  private readonly pieces = new Map<string, EffectRead>();
  private readonly handlesOn = new Map<string, Piece<EffectHandle>[]>();
  private readonly open = new Map<string, readonly string[]>();
  private readonly drawnOff = new Map<string, readonly string[]>();
  private readonly offAt = new Map<string, number>();
  private readonly items = new Map<string, Item>();
  /** Nodes to join again when this settles, and what elements stated anew had for supplies. */
  private touched = new Set<Item>();
  private supplies = new Map<ElementId, readonly EffectItem[]>();
  /** Links that close a circle, by the node that would follow. */
  private readonly leftOut = new Map<EffectItem, ReadonlySet<EffectItem>>();
  private pass = 0;
  /** What is off as the model stands. */
  private readonly off = new Set<EffectItem>();
  /** While a model is still being read: the elements all of whose links are in. Null: all is read. */
  private answered: Set<string> | null = null;
  private revealed = new Set<ElementId>();

  /** `partial`: it answers for nothing until `reveal` says what is read. */
  constructor(reads: Iterable<EffectRead> = [], partial = false) {
    if (partial) this.answered = new Set();
    let i = 0;
    for (const read of reads) this.state(String(i++).padStart(9, "0"), read);
    this.settle();
  }

  /** All that bears on this element is stated, so it can be answered for. */
  reveal(id: ElementId): void {
    if (!this.answered || this.answered.has(id)) return;
    this.answered.add(id);
    this.revealed.add(id);
  }

  /** Everything is stated: answer for any element. */
  complete(): void {
    this.answered = null;
  }

  answers(id: string): boolean {
    return this.answered?.has(id) ?? true;
  }

  /** What a piece states now. */
  stated(piece: string): EffectRead | undefined {
    return this.pieces.get(piece);
  }

  /** Whether a node is stated to wait for a call. */
  startsOff(nodeId: string): boolean {
    return this.items.get(nodeId)?.nodes[0]?.[1].startsOff === true;
  }

  /** Take what a piece of the model states, in place of what it stated before. Null: nothing any more. Then `settle`. */
  state(piece: string, read: EffectRead | null): void {
    const before = this.pieces.get(piece);
    if (before) {
      for (const { id } of before.nodes ?? NOTHING) {
        const item = this.touch(id);
        item.nodes = taken(item.nodes, piece);
      }
      for (const { elementId } of before.uses ?? NOTHING) {
        const item = this.touchElement(elementId);
        item.uses = taken(item.uses, piece);
      }
      for (const { elementId } of before.handles ?? NOTHING) {
        const left = taken(this.handlesOn.get(elementId) ?? NOTHING, piece);
        if (left.length > 0) this.handlesOn.set(elementId, left);
        else this.handlesOn.delete(elementId);
      }
      if (before.off) this.draw(piece, NOTHING);
      this.open.delete(piece);
      this.pieces.delete(piece);
    }
    if (!read) return;
    this.pieces.set(piece, read);
    for (const node of read.nodes ?? NOTHING) {
      const item = this.touch(node.id);
      item.nodes = placed(item.nodes, piece, node);
    }
    for (const use of read.uses ?? NOTHING) {
      const item = this.touchElement(use.elementId);
      item.uses = placed(item.uses, piece, use);
    }
    for (const handle of read.handles ?? NOTHING) this.handlesOn.set(handle.elementId, placed(this.handlesOn.get(handle.elementId) ?? NOTHING, piece, handle));
    if (read.off?.length) this.draw(piece, read.off);
    if (read.unstated?.length) this.open.set(piece, read.unstated);
  }

  private touch(id: string): Item {
    const item = this.item(id);
    this.touched.add(item);
    return item;
  }

  /** The nodes an element draws off. */
  drawnOffAt(elementId: string): readonly string[] {
    return this.drawnOff.get(elementId) ?? NOTHING;
  }

  /** The nodes whose handles an element draws off, or that a piece leaves off. False when it already did. */
  draw(elementId: string, off: readonly string[]): boolean {
    const before = this.drawnOffAt(elementId);
    if (before.length === off.length && before.every((id, i) => id === off[i])) return false;
    for (const [ids, by] of [[before, -1], [off, 1]] as const) {
      for (const id of ids) {
        this.touch(id);
        const count = (this.offAt.get(id) ?? 0) + by;
        if (count > 0) this.offAt.set(id, count);
        else this.offAt.delete(id);
      }
    }
    if (off.length > 0) this.drawnOff.set(elementId, off);
    else this.drawnOff.delete(elementId);
    return true;
  }

  private touchElement(id: ElementId): Item {
    const item = this.touch(runningNode(id));
    // One the graph hadn't heard of had none.
    if (item.uses.length > 0 && !this.supplies.has(id)) this.supplies.set(id, this.suppliesOf(id));
    return item;
  }

  /** Join what was stated since the last time. Null when it comes to the same. */
  settle(): EffectEdit | null {
    if (this.touched.size === 0 && this.revealed.size === 0) return null;
    const items = new Set<Item>();
    for (const item of this.touched) if (this.join(item)) items.add(item);
    const was = new Map<Item, boolean>();
    for (const next of this.inOrder(items)) {
      const on = !next.leftOff && this.follows(next, (from) => from.on);
      const item = on === next.on ? undefined : this.items.get(next.id);
      if (!item) continue;
      was.set(item, item.on);
      item.on = on;
      if (on) this.off.delete(item);
      else this.off.add(item);
    }
    // Nothing states it and nothing follows it.
    for (const item of items) if (!item.stated && item.to.length === 0) this.forget(item);
    const { supplies, revealed } = this;
    this.revealed = new Set();
    this.touched = new Set();
    this.supplies = new Map();
    for (const [id, had] of supplies) {
      const has = this.suppliesOf(id);
      if (had.length === has.length && had.every((item, i) => item === has[i])) supplies.delete(id);
    }
    return items.size > 0 || supplies.size > 0 || revealed.size > 0 ? { items, was, supplies, revealed } : null;
  }

  private forget(item: Item): void {
    this.items.delete(item.id);
    this.off.delete(item);
  }

  private item(id: string): Item {
    let item = this.items.get(id);
    if (!item) {
      item = { id, name: id, elementId: undefined, nodes: NOTHING, uses: NOTHING, stated: false, leftOff: false, rule: "all", from: NOTHING, to: NOTHING, on: true, pass: 0, at: 0, low: 0 };
      this.items.set(id, item);
    }
    return item;
  }

  /** Put together what is stated about a node now. False when nothing it follows, or how, is different. */
  private join(item: Item): boolean {
    const { id, nodes, uses } = item;
    const followed = new Set<string>();
    for (const [, use] of uses) followed.add(use.node);
    for (const [, node] of nodes) for (const other of node.from ?? NOTHING) followed.add(other);
    followed.delete(id);
    const said = nodes[0]?.[1];
    const rule = said?.rule ?? "all";
    const stated = uses.length > 0 || nodes.length > 0;
    const leftOff = said?.startsOff === true || this.offAt.has(id);
    const asBefore = item.rule === rule && item.stated === stated && item.leftOff === leftOff && item.from.length === followed.size && item.from.every((other) => followed.has(other.id));
    item.elementId = uses[0]?.[1].elementId;
    item.name = said?.name ?? id;
    item.rule = rule;
    item.stated = stated;
    item.leftOff = leftOff;
    if (asBefore) return !stated && item.to.length === 0;
    const before = new Set<string>();
    for (const other of item.from) {
      before.add(other.id);
      if (followed.has(other.id)) continue;
      other.to = other.to.filter((to) => to !== item);
      if (!other.stated && other.to.length === 0 && !this.touched.has(other)) this.forget(other);
    }
    const from: Item[] = [];
    for (const otherId of followed) {
      const other = this.item(otherId);
      from.push(other);
      if (before.has(otherId)) continue;
      if (other.to.length === 0) other.to = [item];
      else other.to.push(item);
    }
    item.from = from;
    return true;
  }

  /**
   * These nodes and all that follows from them, each after everything it
   * follows. Links that run in a circle have no such order: the ones that close
   * it, going round from its first node by id, are left out (`follows`), so the
   * answer is the same whatever was drawn first.
   */
  inOrder(starts: Iterable<EffectItem>): EffectItem[] {
    const pass = ++this.pass;
    const out: EffectItem[] = [];
    const path: { readonly item: EffectItem; next: number }[] = [];
    const waiting: EffectItem[] = [];
    let count = 0;
    const enter = (item: EffectItem) => {
      item.pass = pass;
      item.at = item.low = ++count;
      waiting.push(item);
      path.push({ item, next: 0 });
    };
    for (const start of starts) {
      if (start.pass === pass) continue;
      enter(start);
      for (let top = path.at(-1); top; top = path.at(-1)) {
        const { item } = top;
        const to = item.to[top.next++];
        if (to) {
          if (to.pass !== pass) enter(to);
          else if (to.at > 0) item.low = Math.min(item.low, to.at);
          continue;
        }
        path.pop();
        const under = path.at(-1);
        if (under) under.item.low = Math.min(under.item.low, item.low);
        if (item.low !== item.at) continue;
        const group = waiting.splice(waiting.lastIndexOf(item));
        for (const member of group) {
          member.at = 0;
          if (this.leftOut.size > 0) this.leftOut.delete(member);
        }
        if (group.length === 1) out.push(item);
        else out.push(...this.unwind(group));
      }
    }
    return out.reverse();
  }

  /** The nodes of a circle, last first, noting the links that close it. */
  private unwind(group: readonly EffectItem[]): EffectItem[] {
    const inside = new Set(group);
    const byId = (a: EffectItem, b: EffectItem) => (a.id < b.id ? -1 : 1);
    const seen = new Set<EffectItem>();
    const done: EffectItem[] = [];
    for (const start of [...group].sort(byId)) {
      if (seen.has(start)) continue;
      const path = [{ item: start, to: start.to.filter((n) => inside.has(n)).sort(byId), next: 0 }];
      seen.add(start);
      for (let top = path.at(-1); top; top = path.at(-1)) {
        const to = top.to[top.next++];
        if (!to) {
          done.push(top.item);
          path.pop();
        } else if (!seen.has(to)) {
          seen.add(to);
          path.push({ item: to, to: to.to.filter((n) => inside.has(n)).sort(byId), next: 0 });
        }
      }
    }
    const place = new Map(done.map((item, at) => [item, at]));
    done.forEach((item, at) => {
      const closing = item.from.filter((from) => (place.get(from) ?? at) < at);
      if (closing.length > 0) this.leftOut.set(item, new Set(closing));
    });
    return done;
  }

  /** Whether a node is on by what it follows, left alone itself. `isOn` says which of those are. */
  follows(item: EffectItem, isOn: (from: EffectItem) => boolean): boolean {
    const { rule } = item;
    const without = this.leftOut.get(item);
    let count = 0;
    let off = 0;
    for (const from of item.from) {
      if (without?.has(from) || !(from.stated || from.id.startsWith(RUNNING))) continue;
      count++;
      if (!isOn(from)) off++;
    }
    return rule === "any" ? count === 0 || off < count : rule === "each" ? off % 2 === 0 : off === 0;
  }

  /** A node by id, if anything states it or follows it. */
  find(nodeId: string): EffectItem | undefined {
    return this.items.get(nodeId);
  }

  private usesOf(elementId: string): readonly Piece<EffectUse>[] {
    if (!this.answers(elementId)) return NOTHING;
    return this.items.get(runningNode(elementId))?.uses ?? NOTHING;
  }

  /** Whether the model states what an element works from or what turns it on. */
  has(elementId: string): boolean {
    return this.usesOf(elementId).some(([, { node }]) => node.startsWith(RUNNING) || this.items.get(node)?.stated);
  }

  /** The nodes an element is supplied from. */
  suppliesOf(elementId: string): readonly EffectItem[] {
    return this.usesOf(elementId).flatMap(([, use]) => (use.as === "supply" ? this.items.get(use.node) ?? [] : []));
  }

  /** What to tell a person when an element isn't supplied. */
  withoutOf(elementId: string): string {
    return this.usesOf(elementId).find(([, use]) => use.as === "supply" && use.without)?.[1].without ?? "Off";
  }

  /** What is off as the model stands, before anyone has touched anything. */
  offAsDrawn(): Iterable<EffectItem> {
    return this.off;
  }

  /** Every element the model states something for, and its own node. */
  *elements(): Iterable<readonly [elementId: ElementId, item: EffectItem]> {
    for (const item of this.items.values()) if (item.elementId !== undefined && this.has(item.elementId)) yield [item.elementId, item];
  }

  /** What a person can turn on and off at an element: main handles first, then by position. `from`: only what these pieces state. */
  handlesOf(elementId: string, from: (piece: string) => boolean = () => true): readonly EffectHandle[] {
    const found = new Map<string, EffectHandle>();
    for (const [piece, handle] of this.handlesOn.get(elementId) ?? NOTHING) if (from(piece) && this.items.get(handle.node)?.nodes.length && !found.has(handle.node)) found.set(handle.node, handle);
    return [...found.values()].sort(handleOrder);
  }

  /** The elements that what a person can turn at an element is stated of. */
  workedFrom(elementId: string): ReadonlySet<ElementId> {
    return new Set((this.handlesOn.get(elementId) ?? NOTHING).flatMap(([piece]) => (this.pieces.get(piece)?.uses ?? NOTHING).map((use: EffectUse) => use.elementId)));
  }

  hasHandles(elementId: string): boolean {
    return this.handlesOn.has(elementId);
  }

  /** The elements that have handles. */
  handled(): Iterable<string> {
    return this.handlesOn.keys();
  }

  /** The handle at a numbered position of an element, or without one the handle that has no position. */
  handle(elementId: string, position?: number): EffectHandle | undefined {
    return this.handlesOf(elementId).find((h) => (position === undefined ? !h.positions : h.positions?.includes(position)));
  }

  /** Links the model leaves open, in words. */
  get unstated(): readonly string[] {
    return [...this.open].sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([, said]) => said);
  }

  /** Nodes whose links run in a circle: the link that closes it is left out. */
  get loops(): readonly string[] {
    return [...this.leftOut.keys()].map((item) => item.name).sort();
  }

  /** Every element that follows a node, however far down. */
  reach(nodeId: string): ElementId[] {
    const item = this.items.get(nodeId);
    return item ? this.inOrder([item]).flatMap(({ elementId }) => (elementId !== undefined && this.answers(elementId) ? elementId : [])) : [];
  }
}
