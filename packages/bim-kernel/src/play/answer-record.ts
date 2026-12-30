import { opaqueName } from "../authorship/content-digest";
import { runningNode, runsAt, type EffectRead, type EffectSourceRow } from "../effects/graph";
import type { Lamp, LampSourceRow } from "../lamps/lamps";
import { GLOBAL_LEVEL } from "../partition";
import { asElementId, type BimElement, type ModelState } from "../types";

/**
 * What a guest's copy says in place of what their page can't work out.
 *
 * What lights a room and what turns it off are read from names, notes and files
 * that stay behind. So the server asks the add-ons, and the copy carries their
 * answers. It has a marker too: where that is, only these answers count, and an
 * add-on in the guest's page isn't asked to guess from what is missing.
 */

type Elements = ModelState["elements"];

export const ANSWER_KIND: string = "walk_answer";
/**
 * Which record of the copy an answer is, by which extension point asked, which row
 * answered and about what. What it is about has an id of its own, and that stays out of this one.
 */
export const answerId = (point: string, answer: string): string => `walk-answer-${opaqueName(`${point} ${answer}`)}`;
/** Never a word somebody could have given a record as its id. */
const MARKER = answerId("", "");

export interface WalkAnswer {
  readonly effects?: EffectRead;
  readonly lamps?: readonly Lamp[];
}

/** An answer as a record of the copy, so that it is sent and changed like any other. */
export function answerRecord(id: string, answer: WalkAnswer): BimElement {
  return { id: asElementId(id), kind: ANSWER_KIND, version: 1, authoredRev: {}, partition: { level: GLOBAL_LEVEL, zone: "Z1", discipline: "general" }, ...answer } as BimElement;
}

export const answersMarker = (): BimElement => answerRecord(MARKER, {});

/** The server made it, so its kind says what it holds. */
const isAnswer = (record: object): record is WalkAnswer => "kind" in record && record.kind === ANSWER_KIND;
const answerOf = (record: BimElement | undefined): WalkAnswer | null => (record && isAnswer(record) ? record : null);

/** Whether this is a copy that brings its answers with it. */
export const answersHere = (elements: Elements): boolean => answerOf(elements[asElementId(MARKER)]) !== null;

export const SENT_EFFECTS: EffectSourceRow = { id: "kernel.sent_effects", label: "What the server read", kinds: [ANSWER_KIND], read: (record) => answerOf(record)?.effects ?? null };
export const SENT_LAMPS: LampSourceRow = { id: "kernel.sent_lamps", label: "What the server read", kinds: [ANSWER_KIND], read: (record) => answerOf(record)?.lamps ?? null };

/** An answer whole, as the server keeps it. */
export interface Answer extends WalkAnswer {
  /** These say it themselves. Only somebody who doesn't get all of them is told. */
  readonly by?: readonly string[];
}

/** The elements whose being on or off an answer needs: what gives light, and what something else runs with. */
function neededIn(answer: Answer | null | undefined): Set<string> {
  const { effects: { nodes = [], uses = [], handles = [], off = [] } = {}, lamps = [] } = answer ?? {};
  const named = [...nodes.flatMap(({ id, from = [] }) => [id, ...from]), ...[...uses, ...handles].map(({ node }) => node), ...off];
  return new Set([...named.flatMap((node) => runsAt(node) ?? []), ...lamps.flatMap(({ elementId }) => elementId ?? [])]);
}

/** The elements an answer speaks of. */
function thingsIn(answer: Answer | null | undefined): Set<string> {
  const { effects: { uses = [], handles = [] } = {}, by = [] } = answer ?? {};
  return new Set([...neededIn(answer), ...by, ...[...uses, ...handles].map(({ elementId }) => elementId)]);
}

const UNSEEN = "unseen-";

/**
 * Whether this is a name a guest's copy gives to something their view hides: a lamp whose light still shines, or what
 * something else runs with, such as a panel. The copy has no record of it. An element of the model can have any id, so
 * one that has a record isn't hidden for being called this.
 */
export const isUnseen = (id: string): boolean => id.startsWith(UNSEEN);

/**
 * Every answer whole, so that what a guest gets of one can follow what is
 * hidden. An answer names things by id, and a hidden thing's id says it is
 * there. The light of a hidden lamp still shines, as it does for members: a
 * guest gets the light under another name, and whether it is on, and nothing
 * else of the lamp.
 */
export class Said {
  private readonly answers = new Map<string, Answer>();
  private readonly byThing = new Map<string, Set<string>>();
  /** How many answers need to know whether each of these is on. */
  private readonly needs = new Map<string, number>();
  private readonly names = new Map<string, string>();

  /** `secret`: what no guest ever learns. Without it, somebody could check a guess at what a name stands for. */
  constructor(private readonly secret: string) {}

  /** Keep an answer, or null for one that is gone. The answers to give again: this one, and those that say what turns off a lamp it brings or takes away. */
  put(id: string, answer: Answer | null): Set<string> {
    const again = new Set([id]);
    const had = this.answers.get(id);
    const [before, now] = [neededIn(had), neededIn(answer)];
    for (const thing of thingsIn(had)) this.byThing.get(thing)?.delete(id);
    if (answer) this.answers.set(id, answer);
    else this.answers.delete(id);
    for (const thing of thingsIn(answer)) {
      const known = this.byThing.get(thing);
      if (known) known.add(id);
      else this.byThing.set(thing, new Set([id]));
    }
    for (const [things, by] of [[before, -1], [now, 1]] as const) {
      for (const thing of things) {
        const was = this.needs.get(thing) ?? 0;
        if (was + by > 0) this.needs.set(thing, was + by);
        else this.needs.delete(thing);
        if (before.has(thing) !== now.has(thing) && was * (was + by) === 0) for (const other of this.about(thing)) again.add(other);
      }
    }
    return again;
  }

  ids(): string[] {
    return [...this.answers.keys()];
  }

  /** The answers that speak of this thing. */
  about(thing: string): Iterable<string> {
    return this.byThing.get(thing) ?? [];
  }

  /** What a hidden thing goes by. */
  private unseen(id: string): string {
    let name = this.names.get(id);
    if (name === undefined) this.names.set(id, (name = `${UNSEEN}${opaqueName(`${this.secret} ${id}`)}`));
    return name;
  }

  /** An answer without what it says of hidden things, but for their light. Null when that leaves nothing. */
  forGuests(id: string, hidden: ReadonlySet<string>): BimElement | null {
    const answer = this.answers.get(id);
    if (!answer) return null;
    const { by, ...said } = answer;
    if (![...thingsIn(answer)].some((thing) => hidden.has(thing))) return by ? null : answerRecord(id, said);
    const nodeOf = (node: string) => {
      const runs = runsAt(node);
      return runs !== undefined && hidden.has(runs) ? runningNode(this.unseen(runs)) : node;
    };
    const nodes = (said.effects?.nodes ?? []).map((node) => ({ ...node, id: nodeOf(node.id), ...(node.from ? { from: node.from.map(nodeOf) } : {}) }));
    const uses = (said.effects?.uses ?? []).flatMap((use) => {
      if (!hidden.has(use.elementId)) return [{ ...use, node: nodeOf(use.node) }];
      return this.needs.has(use.elementId) ? [{ elementId: asElementId(this.unseen(use.elementId)), node: nodeOf(use.node), as: use.as }] : [];
    });
    const handles = (said.effects?.handles ?? []).flatMap((handle) => (hidden.has(handle.elementId) ? [] : [{ ...handle, node: nodeOf(handle.node) }]));
    const off = (said.effects?.off ?? []).map(nodeOf);
    const lamps = (said.lamps ?? []).map((lamp) => (lamp.elementId !== undefined && hidden.has(lamp.elementId) ? { ...lamp, id: this.unseen(lamp.id), elementId: this.unseen(lamp.elementId) } : lamp));
    if (uses.length + off.length + lamps.length === 0 && (by || nodes.length + handles.length === 0)) return null;
    return answerRecord(id, { ...(said.effects ? { effects: { nodes, uses, handles, ...(off.length > 0 ? { off } : {}) } } : {}), ...(lamps.length > 0 ? { lamps } : {}) });
  }
}
