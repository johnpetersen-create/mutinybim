import { z } from "zod";
import { sha384Digest } from "../authorship/sha384";
import { isRegistryIdShape } from "../ids";
import type { WalkGame } from "./game";
import { WALK_RULES_MAX_WAITING } from "./rules";
import { WALK_GAME_MAX_SECONDS, WALK_SCORE, walkSeatName } from "./words";

/**
 * Where a play of a walk game stands, as plain data in small entries, so
 * several screens can hold the same round. Only one of them plays it and
 * tells the others which entries changed. Any of them can go on from there.
 *
 * - An entry goes by the game's own names (`counter:score`, `item:key`), never by an
 *   element's id or its place in a list. So it still means the same after the
 *   building or the game was edited, and what is gone from it is ignored.
 * - An entry that isn't there stands as the game starts it.
 * - Every time is in seconds played, the round's own clock. That clock goes
 *   with each update, so no device's time matters, and nothing has to be sent
 *   because time passes.
 */
export type WalkStateValue = number | string | readonly (number | string | Readonly<Record<string, number | string | boolean | undefined>>)[];
export type WalkGameState = Readonly<Record<string, WalkStateValue>>;

/** What of a state changed, and the entries that stand as the game starts them again. */
export interface WalkStateChange {
  readonly set: WalkGameState;
  readonly gone: readonly string[];
}

/** The most a whole state may take, in bytes of JSON. A game whose state could take more isn't saved. */
export const WALK_STATE_MAX_BYTES = 64 * 1024;
export const WALK_STATE_MAX_ENTRIES = 2048;

const seconds = z.number().min(0).max(WALK_GAME_MAX_SECONDS);
const whole = z.number().int().min(-1e9).max(1e9);
const flag = z.union([z.literal(0), z.literal(1)]);
const who = z.string().min(1).max(48);

const word = z.string().max(80).optional();
const amount = z.number().optional();
/** What set a rule off (`WalkHappening`), with where as three numbers. */
const happening = z.object({
  kind: z.string().min(1).max(40), role: word, part: word, interaction: word, state: word, place: word, counter: word, objective: word,
  value: amount, before: amount, seconds: amount, every: z.boolean().optional(), x: amount, y: amount, z: amount,
});

/**
 * The entries there are, by what comes before the first colon:
 * the game is over; an objective (opened, done or -1, late, seconds stayed); a
 * counter, or one person's; an item (who has it, or where it stands and how
 * far it was raised); someone's seat (an NPC's or not, and the watched places
 * they are in); seats given out in a role; an NPC on its way (when and where
 * from, where to and when there) or standing (when, where, which way); how far
 * it is through what it does; a person put somewhere; what a role did; a rule
 * (fired, stopped); one that waits (which, until when, what set it off); a
 * penalty's times; and a part the game moved.
 */
export const WALK_STATE_ENTRIES = {
  phase: z.enum(["complete", "lost", "time_up"]),
  objective: z.tuple([seconds, z.number().min(-1).max(WALK_GAME_MAX_SECONDS), flag, seconds]),
  counter: z.number().min(-1e9).max(1e9),
  item: z.union([who, z.tuple([whole, whole, whole, whole])]),
  seat: z.tuple([flag]).rest(who),
  seated: z.number().int().min(0).max(1e6),
  npc: z.union([z.tuple([seconds, whole, whole, whole, whole]), z.tuple([seconds, whole, whole, whole, whole, whole, whole, z.number().min(0).max(1e6)])]),
  does: z.tuple([z.number().int().min(0).max(64), z.number().int().min(0).max(1024), seconds]).rest(z.number().int().min(0).max(64)),
  put: z.tuple([z.number().int().min(0).max(1e6), whole, whole, whole, z.number().min(-720).max(720).or(z.literal(""))]),
  stats: z.tuple([z.number().min(0).max(1e9), seconds, seconds, seconds]),
  rule: z.tuple([z.number().int().min(0).max(1e9), flag]),
  waits: z.tuple([who, z.number().min(0).max(2 * WALK_GAME_MAX_SECONDS), happening]),
  penalty: z.number().int().min(0).max(1e9),
  part: z.union([z.string().max(80), z.number().min(-1e9).max(1e9)]),
} as const;
type Entries = typeof WALK_STATE_ENTRIES;
export type WalkStateKind = keyof Entries;
export type WalkStateOf<K extends WalkStateKind> = z.infer<Entries[K]>;

/** An entry's name. `phase` is one by itself. */
export const walkStateKey = (kind: WalkStateKind, ...names: readonly string[]): string => [kind, ...names].join(":");

/** An entry read from its name and value; null when it isn't one, or holds something else. */
export function readWalkEntry<K extends WalkStateKind>(kind: K, value: unknown): WalkStateOf<K> | null {
  const read = WALK_STATE_ENTRIES[kind].safeParse(value);
  // The schema is the one this kind names.
  return read.success ? (read.data as WalkStateOf<K>) : null;
}

export function walkStateKindOf(key: string): WalkStateKind | null {
  const kind = key.split(":", 1)[0] ?? "";
  return Object.hasOwn(WALK_STATE_ENTRIES, kind) ? (kind as WalkStateKind) : null;
}

const stateSchema = z.record(z.string().min(1).max(140), z.unknown());

/** A state someone else sent, checked. Null when any entry this reader knows isn't what it should be; one it doesn't know is left out. */
export function readWalkState(raw: unknown): WalkGameState | null {
  const read = stateSchema.safeParse(raw);
  if (!read.success || Object.keys(read.data).length > WALK_STATE_MAX_ENTRIES) return null;
  const out: Record<string, WalkStateValue> = {};
  for (const [key, value] of Object.entries(read.data)) {
    const kind = walkStateKindOf(key);
    if (!kind) continue;
    const entry = readWalkEntry(kind, value);
    if (entry === null) return null;
    out[key] = entry as WalkStateValue;
  }
  return out;
}

/** What to send of a state, against what was sent before. It keeps each entry as text, so an update costs the entries and never the model. */
export class WalkStateSent {
  private readonly told = new Map<string, string>();

  /** What changed since the last call. */
  changes(state: WalkGameState): WalkStateChange {
    const set: Record<string, WalkStateValue> = {};
    for (const [key, value] of Object.entries(state)) {
      const text = JSON.stringify(value);
      if (this.told.get(key) === text) continue;
      this.told.set(key, text);
      set[key] = value;
    }
    const gone = [...this.told.keys()].filter((key) => !Object.hasOwn(state, key));
    for (const key of gone) this.told.delete(key);
    return { set, gone };
  }
}

/**
 * What a sound goes by between pages: its own name, or a short fingerprint of its address. So nobody is told an address
 * their copy of the game leaves out, and no page fetches one because someone else says so.
 */
export function walkSoundMark(sound: string): string {
  return isRegistryIdShape(sound) ? sound : `#${sha384Digest(new TextEncoder().encode(sound)).split(":").at(-1)?.slice(0, 16) ?? ""}`;
}

/** The sounds a game makes from an address, by what each goes by. */
export function walkSoundsOf(game: WalkGame): ReadonlyMap<string, string> {
  const heard = (word: object) => ("sound" in word && typeof word.sound === "string" && !isRegistryIdShape(word.sound) ? [word.sound] : []);
  const all = [...(game.rules ?? []).flatMap((r) => r.do.flatMap(heard)), ...game.roles.flatMap((r) => (r.does ?? []).flatMap(heard))];
  return new Map([...new Set(all)].map((sound) => [walkSoundMark(sound), sound]));
}

/** How big a play of this game can get as a state, and what takes the most of it. */
export interface WalkStateSize {
  readonly bytes: number;
  readonly entries: number;
  readonly most: string;
}

/**
 * How big a play's state can get: every entry there could be, at its longest.
 * Each person is counted in four watched places at once, and each part with
 * one way of being used that the game moves.
 */
export function walkStateSize(game: WalkGame): WalkStateSize {
  const at = WALK_GAME_MAX_SECONDS - 0.01;
  const far = -100_000_000;
  const amount = far + 0.123456;
  const seats = game.roles.flatMap((r) => ((r.many ?? 1) > 1 ? Array.from({ length: r.many ?? 1 }, (_, n) => walkSeatName(r.id, 1000 + n)) : [r.id]));
  const parts = Object.keys(game.bindings.parts ?? {});
  const places = Object.keys(game.bindings.places ?? {}).sort((a, b) => b.length - a.length);
  const counters = (each: boolean) => [...((game.scoreEach ?? false) === each ? [WALK_SCORE] : []), ...(game.counters ?? []).filter((c) => (c.each ?? false) === each).map((c) => c.id)];
  const longest = (names: readonly string[]) => names.reduce((long, name) => (name.length > long.length ? name : long), "");
  const word = "w".repeat(40);

  const sizes: { readonly what: string; readonly entries: number; readonly bytes: number }[] = [];
  const letters = (names: readonly string[]) => names.reduce((sum, name) => sum + name.length, 0);
  const count = (what: string, kind: WalkStateKind, names: readonly string[], value: unknown, each: readonly string[] = [""]) => {
    const entries = names.length * each.length;
    // Quotes, colons and the comma after it.
    const own = kind.length + 6 + JSON.stringify(value).length;
    sizes.push({ what, entries, bytes: entries * own + letters(names) * each.length + letters(each) * names.length });
  };
  count("objectives", "objective", (game.objectives ?? []).map((o) => o.id), [at, at, 1, at]);
  count("counters everybody shares", "counter", counters(false), amount);
  count("counters and scores each person has (`each`, `scoreEach`)", "counter", counters(true), amount, seats);
  count("items", "item", (game.items ?? []).map((i) => i.part), [far, far, far, far]);
  count("people and NPCs", "seat", seats, [1, ...places.slice(0, 4)]);
  count("people and NPCs", "npc", seats, [at, far, far, far, far, far, far, at]);
  count("people and NPCs", "does", seats, [16, 32, at, 1, 2, 3, 4]);
  count("people and NPCs", "put", seats, [1000, far, far, far, -179]);
  count("people and NPCs", "seated", game.roles.map((r) => r.id), 1_000_000);
  count("people and NPCs", "stats", game.roles.map((r) => r.id), [1e8, at, at, at]);
  const rules = game.rules ?? [];
  count("rules", "rule", rules.map((r) => r.id), [1_000_000, 0]);
  const slow = rules.filter((r) => r.afterSeconds !== undefined).map((r) => r.id);
  if (slow.length > 0) {
    const event = { kind: "used", role: longest(seats), part: longest(parts), interaction: word, state: word };
    count("rules that wait (`afterSeconds`)", "waits", Array.from({ length: WALK_RULES_MAX_WAITING }, () => "1000000"), [longest(slow), at, event]);
  }
  count("penalties", "penalty", (game.penalties ?? []).map((p) => p.id), 1_000_000);
  count("parts", "part", parts, word, [word]);

  const by = new Map<string, number>();
  for (const { what, bytes } of sizes) by.set(what, (by.get(what) ?? 0) + bytes);
  const [most = ""] = [...by].sort((a, b) => b[1] - a[1])[0] ?? [];
  return { bytes: 2 + sizes.reduce((sum, { bytes }) => sum + bytes, 0), entries: sizes.reduce((sum, { entries }) => sum + entries, 0), most };
}
