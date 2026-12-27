import { opaqueName } from "../authorship/content-digest";
import type { EffectRead, EffectSourceRow } from "../effects/graph";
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
