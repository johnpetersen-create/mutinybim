import type { z } from "zod";
import { walkGameSchema, WALK_MOVE_SCHEMAS, WALK_OBJECTIVE_SCHEMAS, WALK_STEP_SCHEMA, type WalkGame } from "../walk/game";
import { isWalkSoundAddress, walkNameSchema, WALK_WORDS, type WalkWordUse } from "../walk/words";
import type { ViewAtmosphere } from "../view-atmosphere";
import { namedOnly } from "./named";
import { playSky } from "./sky";

/** What stands for a sound a guest doesn't get. No viewer makes one of this name, so it is silent. */
const NO_SOUND = "none";
/** Fields that mean the same in every word, so they can be read in one nobody here knows. They hold the game's own short names. */
const NAMES: readonly string[] = ["part", "interaction", "state", "place", "role", "counter", "objective"];

type Json = Readonly<Record<string, unknown>>;
type Kinds = Readonly<Record<string, z.ZodType>>;
const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const listOf = (value: unknown): readonly Json[] => (Array.isArray(value) ? value.filter(isRecord) : []);
const outside = (word: Json): boolean => word.kind === "sound" && typeof word.sound === "string" && isWalkSoundAddress(word.sound);

/**
 * One word of a game: the fields its kind has. Of an add-on's word nobody here
 * can say what a field means, so it keeps numbers, yes and no, and the names
 * above, and any other text stays behind. A word is never dropped: a rule
 * without its condition would fire when it shouldn't.
 */
function playWord(kinds: Kinds, word: Json): Json {
  const { kind } = word;
  const own = typeof kind === "string" && Object.hasOwn(kinds, kind) ? namedOnly(kinds[kind], word) : null;
  if (isRecord(own)) return { kind, ...own, ...(outside(word) ? { sound: NO_SOUND } : {}), ...(kind === "look" && isRecord(own.atmosphere) ? { atmosphere: playSky(own.atmosphere as ViewAtmosphere) } : {}) };
  return { kind, ...Object.fromEntries(Object.entries(word).filter(([key, v]) => typeof v === "number" || typeof v === "boolean" || (NAMES.includes(key) && walkNameSchema.safeParse(v).success))) };
}

const USES = ["when", "if", "do"] as const satisfies readonly WalkWordUse[];
/** The lists of words this holds, each word by its own kind. */
const playWords = (holder: Json): Json => Object.fromEntries(USES.flatMap((use) => (holder[use] === undefined ? [] : [[use, listOf(holder[use]).map((word) => playWord(WALK_WORDS[use], word))]])));

const DOES: Kinds = { ...WALK_WORDS.do, ...WALK_MOVE_SCHEMAS };

/** How many sounds in a game are at an address, for the host to be told. */
export function soundsLeft({ rules = [], roles }: WalkGame): number {
  return [...rules.flatMap((rule) => rule.do), ...roles.flatMap((role) => role.does ?? [])].filter(outside).length;
}

/**
 * A game as a guest gets it: what its own shape names, since everything a game
 * says is for whoever plays it. A sound at an address stays behind: a project
 * may keep it private, and a guest's browser is never sent to one. Null: it
 * isn't a game that can be played.
 */
export function playGame(game: WalkGame): WalkGame | null {
  const own = namedOnly(walkGameSchema, game);
  if (!isRecord(own)) return null;
  const from: Json = { ...game };
  /** A list as its schema names it. Its words are only "a word" there, so each is gone through by its kind. */
  const held = (key: string, more: (one: Json, named: Json) => Json): Json => (own[key] === undefined ? {} : { [key]: listOf(own[key]).map((one, i) => ({ ...one, ...more(listOf(from[key])[i] ?? {}, one) })) });
  const role = (one: Json, named: Json): Json => ({
    ...(one.does === undefined ? {} : { does: listOf(one.does).map((word) => playWord(DOES, word)) }),
    ...(isRecord(one.chases) && isRecord(named.chases) ? { chases: { ...named.chases, ...playWords(one.chases) } } : {}),
  });
  const objectives = from.objectives === undefined ? {} : { objectives: listOf(from.objectives).map((o) => ({ ...playWord(WALK_OBJECTIVE_SCHEMAS, o), ...(namedOnly(WALK_STEP_SCHEMA, o) as Json), ...playWords(o) })) };
  const read = walkGameSchema.safeParse({ ...own, ...held("roles", role), ...held("penalties", playWords), ...held("locks", playWords), ...held("hides", playWords), ...held("rules", playWords), ...objectives });
  return read.success ? read.data : null;
}
