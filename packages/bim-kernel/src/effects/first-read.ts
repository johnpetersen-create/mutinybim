import { Listed } from "../elements/reads";
import { recordsOfKinds } from "../store";
import { asElementId, type BimElement, type ModelState } from "../types";
import type { UsableIndex } from "../use/usable";
import type { EffectGraph } from "./graph";
import { LINK, ofGroup, ofRecord, type SourceReads } from "./source-reads";

type Elements = ModelState["elements"];

/** The elements a link joins; none for any other record. */
export const endsOf = (el: BimElement | undefined): readonly string[] => (el?.kind === LINK ? [el.source.elementId, ...el.members.map((m) => m.elementId)] : []);

/** Where a `use.follows` may point: the element, or the one before the last `#` when it names one thing there. */
export const targetIds = (target: string): string[] => {
  const cut = target.lastIndexOf("#");
  return cut < 0 ? [target] : [target, target.slice(0, cut)];
};

/** Work done a step at a time. */
type Steps = Generator<void, void>;

/** What the first read needs of the index it fills. */
export interface Reading {
  readonly graph: EffectGraph;
  readonly elements: Elements;
  readonly uses: UsableIndex;
  readonly sources: readonly SourceReads[];
  /** Edits so far: work begun before one looks again. */
  readonly edits: number;
  /** Ask for one answer and put it in the graph. */
  take(source: SourceReads, answer: string): void;
  /** Read again what an element follows, or join it to its handles. */
  follow(id: string): void;
  join(id: string): void;
}

/**
 * The order a model is read in the first time, when that can't all be done at
 * once. An element gets its answer (`EffectGraph.reveal`) when everything it
 * follows is read and not before, so it never says one thing and then another.
 *
 * First come the answers that may bear on any element: every record but the
 * links, then the sources that don't read `along` links, and the elements that
 * say what they follow. Then what a person is near (`near`), and then the rest.
 */
export class FirstRead {
  /** Elements whose handles are all read, and what those turn. */
  readonly opened = new Set<string>();
  /** The links an element is on, and the ones that leave it. */
  private readonly on = new Listed();
  private readonly from = new Listed();
  private readonly mentioned = new Set<string>();
  private readonly rest: Steps;
  private nearer: Steps | null = null;
  private wanted: string[] = [];
  private ready = false;

  constructor(private readonly of: Reading) {
    this.rest = this.all();
  }

  /** Do a little more. False when all of it is done. */
  step(): boolean {
    if (this.ready && this.wanted.length > 0) this.nearer ??= this.wants();
    if (this.nearer && !this.nearer.next().done) return true;
    this.nearer = null;
    return !this.rest.next().done;
  }

  /** What to read before the rest, nearest first. */
  near(ids: Iterable<string>): void {
    this.wanted = [...ids].filter((id) => !this.opened.has(id));
  }

  /** Something is stated of this element. */
  mention(id: string): void {
    this.mentioned.add(id);
  }

  /** A link as it was, or as it is now. */
  list(link: BimElement | undefined, is: boolean): void {
    const [source, ...members] = endsOf(link);
    if (!link || source === undefined) return;
    for (const [by, ids] of [[this.from, [source]], [this.on, members]] as const) {
      for (const id of ids) {
        if (is) by.add(id, link.id);
        else by.remove(id, link.id);
      }
    }
  }

  private *all(): Steps {
    const { of } = this;
    const links = recordsOfKinds(of.elements, [LINK]).map(({ id }) => id);
    for (const source of of.sources) {
      for (const { id, kind } of recordsOfKinds(of.elements, source.row.kinds)) {
        if (kind === LINK && source.row.along) continue;
        of.take(source, ofRecord(id));
        yield;
      }
    }
    for (const id of links) {
      this.list(of.elements[id], true);
      yield;
    }
    for (const source of of.sources) if (!source.row.along) for (const group of source.groups()) yield* this.need(source, ofGroup(group));
    const followers = [...of.uses.following()];
    for (const id of followers) {
      of.follow(id);
      yield;
    }
    for (const id of followers) yield* this.open(id);
    this.ready = true;
    for (const id of links) for (const end of endsOf(of.elements[id])) yield* this.open(end);
    for (const source of of.sources) for (const group of source.groups()) yield* this.need(source, ofGroup(group));
    for (const id of this.mentioned) yield* this.open(id);
  }

  private *wants(): Steps {
    for (let id = this.wanted.shift(); id !== undefined; id = this.wanted.shift()) yield* this.open(id);
  }

  private *need(source: SourceReads, answer: string): Steps {
    if (source.knows(answer)) return;
    this.of.take(source, answer);
    yield;
  }

  /** The answers of the links in a list. */
  private *read(links: ReadonlySet<string>): Steps {
    for (const link of links) for (const source of this.of.sources) if (source.row.along) yield* this.need(source, ofRecord(link));
  }

  /** Everything a person can turn on and off at an element, with what that turns: it is no use to throw a switch whose light doesn't know yet. */
  private *open(id: string): Steps {
    const { of } = this;
    for (let edit = -1; !this.opened.has(id) && edit !== of.edits;) {
      edit = of.edits;
      yield* this.close([id]);
      yield* this.read(this.from.get(id));
      for (const worked of of.graph.workedFrom(id)) yield* this.close([worked]);
    }
    if (this.opened.has(id)) return;
    this.opened.add(id);
    of.join(id);
  }

  /** Read all that these elements follow, however far up, and answer for them and for what is on the way. `again`: links they were given since. */
  *close(ids: readonly string[], again = false): Steps {
    const { of } = this;
    const starts = new Set(ids);
    let seen = new Set<string>();
    for (let edit = -1; edit !== of.edits;) {
      edit = of.edits;
      seen = new Set(ids);
      for (const id of seen) {
        if (of.graph.answers(id) && !(again && starts.has(id))) continue;
        for (const source of of.sources) {
          if (!source.row.along) continue;
          for (const group of source.groupsOf(id)) yield* this.need(source, ofGroup(group));
        }
        yield* this.read(this.on.get(id));
        for (const link of this.on.get(id)) for (const source of endsOf(of.elements[asElementId(link)]).slice(0, 1)) seen.add(source);
        const target = of.uses.followOf(id);
        for (const from of target === undefined ? [] : targetIds(target)) {
          yield* this.read(this.from.get(from));
          seen.add(from);
        }
      }
    }
    for (const id of seen) of.graph.reveal(asElementId(id));
    yield;
  }
}
