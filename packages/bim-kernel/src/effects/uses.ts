import { activePackSet } from "../packs/scope";
import type { PackSet } from "../packs/set";
import { isOnAt, startOf, type PlayablePart } from "../part-model/play";
import { Listed } from "../elements/reads";
import { changesBetween, recordsOfKinds } from "../store";
import { answersHere, SENT_EFFECTS } from "../play/answer-record";
import { asElementId, type BimElement, type ModelState } from "../types";
import { settableUse } from "../use/settings";
import { UsableIndex, type Usable } from "../use/usable";
import { endsOf, FirstRead, targetIds, type Reading } from "./first-read";
import { EFFECT_SOURCE_POINT, EffectGraph, runningNode, sentNode, type EffectEdit, type EffectHandle, type EffectRead, type EffectSourceRow } from "./graph";
import { ofGroup, ofRecord, same, sameHandle, sameRead, SourceReads } from "./source-reads";

/**
 * Where what people use meets what a model's links turn on and off.
 *
 * A handle an add-on states becomes something people use like any other. When
 * the element already has a use that `turns` it, that use works it. When it
 * has none, it gets a plain one, On and Off. So a walk, a script and someone
 * who joins late all go through one state and one message.
 *
 * It also reads the one link anyone can state without an add-on: an element
 * that `use.follows` another, or one thing people use on it.
 */

type Elements = ModelState["elements"];

/** The mover of something with nothing to move: its drawing stays still while people use it. */
export const STILL_MOVER = "still";
/** How far off the line of sight something with no drawing of its own may be aimed at, millimetres. */
const MISS_MM = 280;

function playable(el: BimElement | undefined, elements: Elements, uses: readonly Usable[]): PlayablePart {
  const type = el?.kind === "part" ? elements[el.typeId] : undefined;
  return el?.kind === "part" && type?.kind === "part_type" ? { definition: type.definition, values: el.values, uses } : { values: {}, uses };
}

/** A type that lists nothing to use means it: its links are worked from somewhere else. */
function leftAlone(el: BimElement | undefined, elements: Elements): boolean {
  const type = el?.kind === "part" ? elements[el.typeId] : undefined;
  return type?.kind === "part_type" && type.definition.interactions?.length === 0;
}

/** Where a handle is on its element. */
const placeOf = ({ positions }: EffectHandle): string => `way:${positions?.[0] ?? "main"}`;

/**
 * A plain use for a handle its element has no use for. Everyone in a walk, a
 * game and a script call it by its place ("way:3"): the node's id can hold what
 * somebody named a record, and a guest has another one.
 */
function handleUse(id: string, { node, name, note }: EffectHandle, startsOff: boolean): Usable {
  const on = { name: "On", action: "Turn on", values: { [node]: true } };
  const off = { name: "Off", action: "Turn off", values: { [node]: false } };
  return {
    id, name: note ? `${name}, ${note}` : name, trigger: "use", seconds: 0, states: startsOff ? [off, on] : [on, off],
    turns: { off: "Off" }, aim: { missMm: MISS_MM }, mover: STILL_MOVER, works: { node, startsOff },
  };
}

const worksHandle = (use: Usable, handle: EffectHandle) => handle.use === use.id
  || (use.turns !== undefined && (use.turns.position === undefined ? !handle.positions && handle.use === undefined : handle.positions?.includes(use.turns.position) === true));

interface Linked {
  readonly own: readonly Usable[];
  readonly handles: readonly EffectHandle[];
  readonly uses: readonly Usable[];
}

const FOLLOWS = "use.follows|";
const DRAWN = "drawn.off|";
const fromAddOn = (piece: string) => !piece.startsWith(FOLLOWS);

/** Something stated anew, for whoever passes it on to people who don't have the whole model (play/answers.ts). */
export interface StatedAnew {
  readonly piece: string;
  /** Null: nothing any more. */
  readonly read: EffectRead | null;
  /** What the elements themselves say, whoever has all of these. Absent: an add-on said it. */
  readonly by?: readonly string[];
}

/** An edit that isn't read to its end. */
interface Edit {
  /** Pieces that state something else now, by whose they are. Null: nobody's any more. */
  readonly pieces: Map<string, SourceReads | null>;
  /** Elements to join to their handles again, and ones that may follow something else. */
  readonly touched: Set<string>;
  readonly followers: Set<string>;
  /** During the first read: elements that may be on other links now. */
  readonly moved: Set<string>;
  check: Iterator<void> | null;
}

/**
 * What follows what in a model, kept across edits, and the uses that work it.
 * It looks at what an edit changed and what depends on that, and nothing else.
 *
 * `read` does all of it at once. A walk calls `change`, and then `step` for as
 * long as it can spare in a frame:
 *
 * - The first time, each element works as if nothing were linked to it until
 *   everything it follows is read (first-read.ts).
 * - After an edit, the answers from before it stand until everything it touched
 *   is read. Then they all change together.
 */
export class EffectIndex implements Reading {
  readonly graph = new EffectGraph([], true);
  elements: Elements = {};
  uses = new UsableIndex();
  sources: SourceReads[] = [];
  edits = 0;
  /** How many answers were asked for since the last `change`. */
  asked = 0;
  private begun = false;
  private first: FirstRead | null = null;
  private edit: Edit | null = null;
  private readonly linked = new Map<string, Linked>();
  /** Elements with a handle for a node, and elements that follow another. */
  private readonly handledAt = new Listed();
  private readonly followedBy = new Listed();
  private readonly targets = new Map<string, string>();
  /** Elements to join to what is stated of them now. */
  private touched = new Set<string>();
  /** Elements whose uses differ since `takeLinked`. */
  private relinked = new Set<string>();
  /** Pieces stated since `takeStated`, when somebody asks for them. */
  private readonly anew: Set<string> | null;

  /** `tells`: whether what it reads is passed on (`takeStated`). */
  constructor(tells = false) {
    this.anew = tells ? new Set() : null;
  }

  /** Read all there is to read. What it did to the graph; null when nothing changed there. */
  read(elements: Elements, uses: UsableIndex): EffectEdit | null {
    const { begun } = this;
    this.change(elements, uses);
    if (!begun) this.readAll();
    return this.step(() => true);
  }

  /** The model as it is now. Call it with its add-ons in force, after `uses` has read the same. `step` does the work. */
  change(elements: Elements, uses: UsableIndex): void {
    // Somebody else's copy of a building brings the answers its server worked out.
    const rows = answersHere(elements) ? [SENT_EFFECTS] : activePackSet().items(EFFECT_SOURCE_POINT);
    const again = uses.takeAsked();
    const before = this.elements;
    this.asked = 0;
    this.elements = elements;
    this.uses = uses;
    if (!this.begun) {
      this.begun = true;
      this.sources = rows.map((row) => new SourceReads(row));
      this.first = new FirstRead(this);
      return;
    }
    const changes = changesBetween(before, elements);
    const sameRows = rows.length === this.sources.length && rows.every((row, i) => row === this.sources[i]?.row);
    if (sameRows && again?.size === 0 && changes.length === 0) return;
    this.edits++;
    const edit = (this.edit ??= { pieces: new Map(), touched: new Set(), followers: new Set(), moved: new Set(), check: null });
    for (const { id, was, is } of changes) {
      edit.touched.add(id);
      this.first?.list(was, false);
      this.first?.list(is, true);
      if (this.first) for (const end of [...endsOf(was), ...endsOf(is)]) edit.moved.add(end);
    }
    for (const id of again ?? [...this.linked.keys(), ...this.targets.keys(), ...uses.following()]) {
      edit.touched.add(id);
      if (this.targets.get(id) === uses.followOf(id)) continue;
      edit.followers.add(id);
      if (this.first) edit.moved.add(id);
    }
    for (const source of this.sources) source.follow(changes);
    if (!sameRows) this.changeRows(rows, edit);
  }

  /** Whether there is anything left to read. */
  get reading(): boolean {
    return this.first !== null || this.edit !== null;
  }

  /** Whether what people can turn on and off at an element is read, as the model is now. */
  knows(id: string): boolean {
    return !this.edit && (!this.first || this.first.opened.has(id) || !this.elements[asElementId(id)]);
  }

  /** While the model is read the first time: what to read before the rest, nearest first. */
  near(ids: Iterable<string>): void {
    this.first?.near(ids);
  }

  /** Read on for as long as `more` says there is time. It is asked after each answer. What that did to the graph. */
  step(more: () => boolean): EffectEdit | null {
    while (this.next() && more());
    return this.graph.settle();
  }

  /** The elements whose uses the links changed since this was last called. */
  takeLinked(): ReadonlySet<string> {
    const { relinked } = this;
    if (relinked.size > 0) this.relinked = new Set();
    return relinked;
  }

  /** How many answers of add-ons there are to ask for again. */
  get waiting(): number {
    return this.sources.reduce((sum, source) => sum + source.waiting, 0);
  }

  /** What is stated anew since this was last called. */
  takeStated(): StatedAnew[] {
    const told = [...(this.anew ?? [])].map((piece): StatedAnew => {
      if (piece.startsWith(DRAWN)) {
        const id = piece.slice(DRAWN.length), off = this.graph.drawnOffAt(id);
        return { piece, read: off.length > 0 ? { off } : null, by: [id] };
      }
      const read = this.graph.stated(piece) ?? null;
      if (fromAddOn(piece)) return { piece, read };
      const id = piece.slice(FOLLOWS.length), target = this.targets.get(id);
      return { piece, read, by: [id, ...(target === undefined ? [] : targetIds(target))] };
    });
    this.anew?.clear();
    return told;
  }

  private next(): boolean {
    if (this.edit) return this.nextOfEdit(this.edit);
    if (!this.first) return false;
    if (!this.first.step()) this.complete();
    // An answer that changed one given before is taken up like an edit.
    if (this.sources.some((source) => source.next() !== undefined)) this.edit = { pieces: new Map(), touched: new Set(), followers: new Set(), moved: new Set(), check: null };
    return true;
  }

  private nextOfEdit(edit: Edit): boolean {
    for (const source of this.sources) {
      const answer = source.next();
      if (answer === undefined) continue;
      this.asked++;
      const piece = source.ask(answer, this.elements);
      if (piece) edit.pieces.set(piece, source);
      return true;
    }
    if (this.first && !edit.check && edit.moved.size > 0) {
      const answered = [...edit.moved].filter((id) => this.graph.answers(id));
      edit.moved.clear();
      edit.check = this.first.close(answered, true);
    }
    if (edit.check) {
      if (edit.check.next().done) edit.check = null;
      return true;
    }
    this.edit = null;
    for (const [piece, source] of edit.pieces) this.state(piece, source?.stated.get(piece) ?? null);
    for (const id of edit.touched) if (this.linked.has(id) || this.graph.hasHandles(id) || this.followedBy.get(id).size > 0) this.touched.add(id);
    this.readFollowersOf(this.touched, edit.followers);
    this.joinTouched();
    return true;
  }

  private complete(): void {
    this.first = null;
    this.graph.complete();
    for (const source of this.sources) source.complete();
  }

  /** All of it, with nobody waiting. */
  private readAll(): void {
    for (const source of this.sources) {
      for (const { id } of recordsOfKinds(this.elements, source.row.kinds)) this.ask(source, ofRecord(id));
      for (const group of source.groups()) this.ask(source, ofGroup(group));
    }
    this.complete();
    for (const id of this.uses.following()) this.readFollower(id);
    this.joinTouched();
  }

  /** An add-on came or went while people walk. */
  private changeRows(rows: readonly EffectSourceRow[], edit: Edit): void {
    // It bears on every element, so what is left of the first read can't go nearest first any more.
    while (this.first?.step());
    if (this.first) this.complete();
    const left = new Map(this.sources.map((source) => [source.row, source]));
    this.sources = rows.map((row) => {
      const source = left.get(row) ?? new SourceReads(row);
      if (!left.delete(row)) source.askAll(this.elements);
      return source;
    });
    for (const { stated } of left.values()) for (const piece of stated.keys()) edit.pieces.set(piece, null);
  }

  private ask(source: SourceReads, answer: string): void {
    this.asked++;
    const piece = source.ask(answer, this.elements);
    if (piece) this.state(piece, source.stated.get(piece) ?? null);
  }

  /** For the first read: ask for one answer and take it up at once. Nothing it bears on has been answered for. */
  take(source: SourceReads, answer: string): void {
    this.ask(source, answer);
    if (this.touched.size > 0) this.readFollowersOf(this.touched);
    this.joinTouched();
  }

  follow(id: string): void {
    this.readFollower(id);
    this.joinTouched();
  }

  /** State a piece, and note the elements whose uses it bears on. */
  private state(piece: string, read: EffectRead | null): void {
    const before = this.graph.stated(piece);
    for (const { node, elementId } of before?.handles ?? []) {
      this.handledAt.remove(node, elementId);
      this.touched.add(elementId);
    }
    this.graph.state(piece, read);
    this.anew?.add(piece);
    for (const { node, elementId } of read?.handles ?? []) {
      this.handledAt.add(node, elementId);
      this.touched.add(elementId);
      this.first?.mention(elementId);
    }
    if (this.first) for (const { elementId } of read?.uses ?? []) this.first.mention(elementId);
    // Whether a node waits for a call may be stated apart from its handle.
    for (const nodes of [before?.nodes, read?.nodes]) for (const { id } of nodes ?? []) for (const elementId of this.handledAt.get(id)) this.touched.add(elementId);
  }

  /** What says it follows these may follow another handle there now. Reading one lists it again, so they are gathered first. */
  private readFollowersOf(ids: ReadonlySet<string>, also: Iterable<string> = []): void {
    const followers = new Set(also);
    for (const id of ids) for (const follower of this.followedBy.get(id)) followers.add(follower);
    for (const id of followers) this.readFollower(id);
  }

  /** What an element says it follows. */
  private readFollower(id: string): void {
    const target = this.uses.followOf(id);
    const before = this.targets.get(id);
    if (before !== undefined) for (const from of targetIds(before)) this.followedBy.remove(from, id);
    if (target === undefined) this.targets.delete(id);
    else {
      this.targets.set(id, target);
      for (const from of targetIds(target)) this.followedBy.add(from, id);
    }
    const piece = `${FOLLOWS}${id}`;
    const held = this.graph.stated(piece);
    const read = target === undefined ? null : readFollow(id, target, this.elements, this.uses, (from) => this.graph.handlesOf(from, fromAddOn));
    if (held ? !read || !sameRead(held, read) : read) this.state(piece, read);
  }

  private joinTouched(): void {
    const { touched } = this;
    if (touched.size === 0) return;
    this.touched = new Set();
    for (const id of touched) this.join(id);
  }

  /** Join the handles on an element to what people use there. */
  join(id: string): void {
    const { elements, uses } = this;
    const handles = this.graph.handlesOf(id);
    const el = elements[asElementId(id)];
    const held = this.linked.get(id);
    const before = uses.usesOf(id);
    if (handles.length === 0 || !el || leftAlone(el, elements)) {
      if (!held) return;
      this.linked.delete(id);
      uses.link(id, null);
      this.draw(id, []);
      this.relinked.add(id);
      return;
    }
    const own = uses.ownUsesOf(id);
    const shown = !this.first || this.first.opened.has(id);
    // Nothing of its own is drawn off, and what the links give it shows once all of them are read.
    if (!shown && own.length === 0) return;
    const startsOff = new Set(handles.flatMap(({ node }) => (this.graph.startsOff(node) ? [node] : [])));
    const kept = held?.own === own && same(handles, held.handles, sameHandle) && held.uses.every((u) => !u.works || startsOff.has(u.works.node) === u.works.startsOff);
    const entry = kept ? held : { own, handles, uses: withHandles(own, handles, startsOff, held) };
    this.linked.set(id, entry);
    if (shown) {
      uses.link(id, entry.uses);
      if (!same(before, entry.uses)) this.relinked.add(id);
    }
    const part = playable(el, elements, entry.uses);
    this.draw(id, entry.uses.flatMap((use) => (use.works && !isOnAt(part, use, startOf(part, use)) ? [use.works.node] : [])));
  }

  private draw(id: string, off: readonly string[]): void {
    if (this.graph.draw(id, off)) this.anew?.add(`${DRAWN}${id}`);
  }
}

/** `held` is what this element had before: one that comes out the same stays the very same, so whoever threw it finds it as they left it. */
function withHandles(own: readonly Usable[], handles: readonly EffectHandle[], startsOff: ReadonlySet<string>, held: Linked | undefined): readonly Usable[] {
  const uses = [...own];
  const places = new Map<string, number>();
  for (const handle of handles) places.set(placeOf(handle), (places.get(placeOf(handle)) ?? 0) + 1);
  /** Two in one place are told apart by what they work. */
  const idOf = (handle: EffectHandle) => (places.get(placeOf(handle)) === 1 ? placeOf(handle) : `${placeOf(handle)}:${sentNode(handle.node).slice(-8)}`);
  for (const handle of handles) {
    const off = startsOff.has(handle.node);
    // One use works one handle. A second handle for the same use gets a plain one of its own.
    const at = own.findIndex((use, i) => worksHandle(use, handle) && !uses[i]?.works);
    const use = own[at];
    // Followed, though its type says nothing about off: its first state is.
    const first = handle.use !== undefined && !use?.turns ? use?.states?.[0]?.name : undefined;
    const made = use ? { ...use, ...(first !== undefined ? { turns: { off: first } } : {}), works: { node: handle.node, startsOff: off } } : handleUse(idOf(handle), handle, off);
    const before = held?.uses.find((u, i) => u.id === made.id && u.works?.node === handle.node && u.works.startsOff === off && u.name === made.name && held.own[i] === use);
    if (use) uses[at] = before ?? made;
    else uses.push(before ?? made);
  }
  return uses;
}

/** The link an element states itself, with a node and a handle for the thing people use that it follows. */
function readFollow(id: string, target: string, elements: Elements, index: UsableIndex, handlesOf: (id: string) => readonly EffectHandle[]): EffectRead {
  const called = (of: string) => {
    const el = elements[asElementId(of)];
    return el && "mark" in el && typeof el.mark === "string" && el.mark ? el.mark : of;
  };
  const cut = elements[asElementId(target)] ? -1 : target.lastIndexOf("#");
  const from = cut < 0 ? target : target.slice(0, cut);
  const which = cut < 0 ? undefined : target.slice(cut + 1);
  if (from === id) return { unstated: [`${called(id)} follows itself, so nothing turns it on or off.`] };
  if (!elements[asElementId(from)]) return { unstated: [`${called(id)} follows "${from}", which isn't in this model.`] };
  const by = (node: string, more: EffectRead = {}): EffectRead => ({ ...more, uses: [{ elementId: asElementId(id), node, as: "control" }] });
  const all = handlesOf(from);
  const byUse = (use: Usable): EffectRead => {
    const found = all.find((h) => worksHandle(use, h));
    if (found) return by(found.node);
    const node = `use:${from}:${use.id}`;
    return by(node, {
      nodes: [{ id: node, name: `${called(from)} ${use.name}`, ...(use.level ? { startsOff: true } : {}) }],
      handles: [{ elementId: asElementId(from), node, name: use.name, use: use.id }],
    });
  };
  const own = index.ownUsesOf(from);
  if (which === undefined) {
    const main = all.find((h) => !h.positions && h.use === undefined);
    const use = main ? undefined : settableUse(own);
    if (main) return by(main.node);
    return use && (use.states ?? use.level) ? byUse(use) : by(runningNode(from));
  }
  const position = /^\d+$/.test(which) ? Number(which) : undefined;
  const handle = all.find((h) => (position !== undefined && h.positions?.includes(position)) || h.use === which);
  if (handle) return by(handle.node);
  const use = own.find((u) => u.id === which || (position !== undefined && u.turns?.position === position));
  // Followers can be read before the handles are joined. Use the same ids as the walk, even for two handles in one place.
  if (!use && all.length > 0 && !leftAlone(elements[asElementId(from)], elements)) {
    const linked = withHandles(own, all, new Set(), undefined).find((u) => u.id === which);
    if (linked?.works) return by(linked.works.node);
  }
  return use ? byUse(use) : { unstated: [`${called(id)} follows "${which}" on ${called(from)}, which has nothing by that name or number.`] };
}

const graphs = new WeakMap<Elements, { readonly packs: PackSet; readonly links: EffectLinks }>();

export interface EffectLinks {
  readonly graph: EffectGraph;
  /** What people can use, with what the links add. */
  readonly uses: UsableIndex;
}

/** What people can use in this model state and what follows it, from every add-on in force. Worked out once for a state. */
export function effectLinksOf(elements: Elements): EffectLinks {
  const packs = activePackSet();
  const known = graphs.get(elements);
  if (known?.packs === packs) return known.links;
  const uses = new UsableIndex();
  uses.read(elements);
  const index = new EffectIndex();
  index.read(elements, uses);
  const links = { uses, graph: index.graph };
  graphs.set(elements, { packs, links });
  return links;
}
