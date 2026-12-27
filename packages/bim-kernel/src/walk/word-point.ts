import { isRegistryIdShape } from "../ids";
import { defineExtensionPoint } from "../packs/contract";
import { activePackSet } from "../packs/scope";
import type { PackSet } from "../packs/set";
import type { RunPoint } from "../routing/types";
import type { WalkAddedKind, WalkAddedWord, WalkDo, WalkWordUse } from "./words";

/**
 * An add-on's own words for the rules of a walk game (contract 1.29.0,
 * `kernel.walk_word` v1). A row reads what the game already knows and answers
 * yes, no, or with the kernel's own actions, so it can put new ideas in a
 * game but never do anything a rule couldn't.
 *
 * Each function must be quick and give the same answer every time for the
 * same input: it runs while people walk, and a play must end the same way in
 * a viewer and in a script. One that throws counts as no.
 *
 * Someone with a guest link gets a word's numbers, yes and no, and the names
 * every word shares (part, interaction, state, place, role, counter,
 * objective). Any other text in it stays behind (play/game.ts).
 */

/** Something that happened in a play. Names are the game's own. */
export interface WalkHappening {
  /** One of the kernel's `when` kinds. */
  readonly kind: string;
  /** Who did it, a person or an NPC; absent when nobody did. One of several people in a role goes by the role and a number: `isWalkSeatOf` says whether that is who a word means. */
  readonly role?: string;
  readonly part?: string;
  readonly interaction?: string;
  readonly state?: string;
  /** Where: the place entered or left. */
  readonly place?: string;
  readonly counter?: string;
  readonly value?: number;
  readonly before?: number;
  readonly objective?: string;
  readonly seconds?: number;
  readonly every?: boolean;
  /** `role` is one people can play. */
  readonly person?: boolean;
  /** Whom they came near, and the word's own `withinMm` and `sees`. */
  readonly other?: string;
  readonly withinMm?: number;
  readonly sees?: boolean;
  /** Where a thing was set down. */
  readonly at?: RunPoint;
}

/** A play as a condition reads it. Undefined: the game has nothing behind that name. */
export interface WalkNow {
  /** Seconds played. */
  seconds(): number;
  /** `who`: for a counter each person has of their own. Left out, or a role several play: the highest of theirs. */
  counter(name: string, who?: string): number | undefined;
  /** The state's name; null when the part stands in none of them. */
  state(part: string, interaction: string): string | null | undefined;
  /** What a dial is turned to. */
  reading(part: string, interaction: string): number | undefined;
  /** Whether this person or role, or anyone, carries it. */
  holds(part: string, role?: string): boolean | undefined;
  inside(place: string, role?: string): boolean | undefined;
  /** Whether a point is in a place. */
  covers(place: string, at: RunPoint): boolean | undefined;
  done(objective: string): boolean | undefined;
  /** How far apart two roles are, in millimetres. Undefined while either is nowhere. */
  apart(role: string, other: string): number | undefined;
  /** Whether `role` notices `other`: near and ahead, with no wall, shut door or hiding place between. */
  sees(role: string, other: string): boolean | undefined;
}

interface WalkWordBase {
  /** `<pack>.<name>`: the word's `kind`. */
  readonly id: WalkAddedKind;
  readonly label: string;
}

export type WalkWordRow =
  /** Whether what just happened is what this word waits for. Asked for everything that happens. */
  | (WalkWordBase & { readonly use: "when"; happens(word: WalkAddedWord, event: WalkHappening, now: WalkNow): boolean })
  | (WalkWordBase & { readonly use: "if"; holds(word: WalkAddedWord, now: WalkNow, event: WalkHappening): boolean })
  /** The kernel's own actions to carry out in its place, eight at most. */
  | (WalkWordBase & { readonly use: "do"; does(word: WalkAddedWord, now: WalkNow, event: WalkHappening): readonly WalkDo[] });

export const WALK_WORD_POINT = defineExtensionPoint<WalkWordRow>({
  id: "kernel.walk_word",
  version: 1,
  label: "Walk game words",
  idOf: (row) => row.id,
});

const FACE = { when: "happens", if: "holds", do: "does" } as const;

/** Problems with walk word rows (pack conformance), in words. */
export function walkWordRowProblems(rows: readonly WalkWordRow[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const given: Readonly<Record<string, unknown>> = { ...row };
    if (seen.has(row.id)) out.push(`walk word ${row.id} is declared twice`);
    seen.add(row.id);
    if (!isRegistryIdShape(row.id)) out.push(`walk word ${row.id}: the id must be lower case, <pack>.<name>`);
    if (row.label.trim().length === 0) out.push(`walk word ${row.id} has no label`);
    const face = Object.hasOwn(FACE, row.use) ? FACE[row.use] : null;
    if (!face) out.push(`walk word ${row.id}: use must be when, if or do`);
    else if (typeof given[face] !== "function") out.push(`walk word ${row.id}: ${face} must be a function`);
  }
  return out;
}

const tableOf = (set: PackSet): ReadonlyMap<string, WalkWordRow> => new Map(set.items(WALK_WORD_POINT).map((r) => [r.id, r] as const));

/** The add-on row in force for a word this kernel doesn't know, if it is for this use. */
export function walkWordRow<U extends WalkWordUse>(use: U, kind: string): Extract<WalkWordRow, { use: U }> | null {
  const row = activePackSet().memo("kernel.walk_word#table", tableOf).get(kind);
  return row?.use === use ? (row as Extract<WalkWordRow, { use: U }>) : null;
}
