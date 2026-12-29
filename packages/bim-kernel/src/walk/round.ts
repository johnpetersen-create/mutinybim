import { z } from "zod";
import { sha384Digest } from "../authorship/sha384";
import { isRegistryIdShape } from "../ids";
import { playSky } from "../play/sky";
import type { WalkGame } from "./game";
import { WALK_RULES_MAX_WAITING, walkRuleAsksWhat } from "./rules";
import type { ViewAtmosphere } from "../view-atmosphere";
import { WALK_CHASE_MAX_CRUMBS } from "./chase";
import { DEFAULT_WALK_WITHIN_MM, isKnownWord, isWalkSeatOf, WALK_GAME_MAX_SECONDS, walkLookSchema, walkRoleOf, WALK_SCORE, WALK_STATE_NAME_MAX_CHARS, WALK_USE_MAX_CHARS, walkSeatName, type WalkWhen } from "./words";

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
export type WalkStateValue = number | string | readonly (number | string | Readonly<Record<string, number | string | boolean | undefined>>)[] | ViewAtmosphere;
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
const WHO_MAX_CHARS = 48;
const who = z.string().min(1).max(WHO_MAX_CHARS);
/** The longest an entry's name can be: its kind, a name of the game's, and someone's seat or something people use. */
export const WALK_STATE_MAX_KEY_CHARS = 16 + WHO_MAX_CHARS + WALK_USE_MAX_CHARS;

/** A way back is told this many points at a time. */
export const WALK_TRAIL_PIECE = 8;

const word = z.string().max(WALK_STATE_NAME_MAX_CHARS).optional();
const amount = z.number().optional();
/** What set a rule off (`WalkHappening`), with where as three numbers. */
const happening = z.object({
  kind: z.string().min(1).max(40), role: word, part: word, interaction: z.string().max(WALK_USE_MAX_CHARS).optional(), state: word, place: word, counter: word, objective: word,
  value: amount, before: amount, seconds: amount, every: z.boolean().optional(), x: amount, y: amount, z: amount,
});

/**
 * The entries there are, by what comes before the first colon:
 * the game is over; an objective (opened, done or -1, late, seconds stayed); a
 * counter, or one person's; an item (who has it, or where it stands and how
 * far it was raised), a promised return pass (from, to and when), for one that leans, which way and how steeply, and for
 * one of several in someone's hands, how many they took before it; someone's seat (an NPC's or not, and the watched places
 * they are in); seats given out in a role; an NPC on its way (when and where
 * from, where to and when there) or standing (when, where, which way); how far
 * it is through what it does; an NPC out of the game or back in it, or one only
 * some see; whom one is after (who, where last, since when it looks about,
 * walking back) and its way back; who has met whom; how the game lights the
 * view; a person put somewhere; what a role did; a rule
 * (fired, stopped); one that waits (which, until when, what set it off); a
 * penalty's times; and a part the game moved.
 */
// Fixed-point orientation travels separately so older readers still see the item.
const component = z.number().int().min(-10000).max(10000);
export const WALK_STATE_ENTRIES = {
  phase: z.enum(["complete", "lost", "time_up"]),
  objective: z.tuple([seconds, z.number().min(-1).max(WALK_GAME_MAX_SECONDS), flag, seconds]),
  counter: z.number().min(-1e9).max(1e9),
  item: z.union([who, z.tuple([whole, whole, whole, whole])]),
  spin: z.tuple([component, component, component, component]).refine(q => Math.abs(Math.hypot(...q) - 10000) <= 1.001),
  reply: z.tuple([who, who, z.number().min(0).max(WALK_GAME_MAX_SECONDS + 4)]),
  leans: z.tuple([z.number().min(-720).max(720), z.number().min(0).max(90)]),
  nth: z.number().int().min(1).max(31),
  seat: z.tuple([flag]).rest(who),
  seated: z.number().int().min(0).max(1e6),
  npc: z.union([z.tuple([seconds, whole, whole, whole, whole]), z.tuple([seconds, whole, whole, whole, whole, whole, whole, z.number().min(0).max(1e6)])]),
  does: z.tuple([z.number().int().min(0).max(64), z.number().int().min(0).max(1024), seconds]).rest(z.number().int().min(0).max(64)),
  away: flag,
  only: flag,
  chase: z.tuple([z.string().max(48), whole, whole, whole, z.number().min(-1).max(WALK_GAME_MAX_SECONDS), flag]),
  trail: z.array(whole).max(3 * WALK_TRAIL_PIECE),
  met: z.literal(1),
  look: walkLookSchema,
  put: z.tuple([z.number().int().min(0).max(1e6), whole, whole, whole, z.number().min(-720).max(720).or(z.literal(""))]),
  stats: z.tuple([z.number().min(0).max(1e9), seconds, seconds, seconds]),
  rule: z.tuple([z.number().int().min(0).max(1e9), flag]),
  waits: z.tuple([who, z.number().min(0).max(2 * WALK_GAME_MAX_SECONDS), happening]),
  penalty: z.number().int().min(0).max(1e9),
  /** When someone found that this can't be done. */
  stop: seconds,
  part: z.union([z.string().max(WALK_STATE_NAME_MAX_CHARS), z.number().min(-1e9).max(1e9)]),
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

/**
 * What `walkStateKey` made a name from; null for a kind this reader doesn't
 * know. Only the last part can have a colon in it, as an add-on's id for
 * something people use does.
 */
export function readWalkStateKey(key: string): { readonly kind: WalkStateKind; readonly name: string; readonly more: string } | null {
  const [, kind = "", name = "", more = ""] = /^([^:]*)(?::([^:]*)(?::(.*))?)?$/su.exec(key) ?? [];
  return Object.hasOwn(WALK_STATE_ENTRIES, kind) ? { kind: kind as WalkStateKind, name, more } : null;
}

const stateSchema = z.record(z.string().min(1).max(WALK_STATE_MAX_KEY_CHARS), z.unknown());

/** Round updates reach guests too. Keep a member's own sky in the local play only. */
function sharedEntry(key: string, value: WalkStateValue): WalkStateValue {
  return key.startsWith("look:") ? playSky(value as ViewAtmosphere) : value;
}

/** A state someone else sent, checked. Null when any entry this reader knows isn't what it should be; one it doesn't know is left out. */
export function readWalkState(raw: unknown): WalkGameState | null {
  const read = stateSchema.safeParse(raw);
  if (!read.success || Object.keys(read.data).length > WALK_STATE_MAX_ENTRIES) return null;
  const out: Record<string, WalkStateValue> = {};
  for (const [key, value] of Object.entries(read.data)) {
    const kind = readWalkStateKey(key)?.kind;
    if (!kind) continue;
    const entry = readWalkEntry(kind, value);
    if (entry === null) return null;
    out[key] = sharedEntry(key, entry as WalkStateValue);
  }
  return out;
}

/** What to send of a state, against what was sent before. It keeps each entry as text, so an update costs the entries and never the model. */
export class WalkStateSent {
  private readonly told = new Map<string, string>();

  /** What changed since the last call. */
  changes(state: WalkGameState): WalkStateChange {
    const set: Record<string, WalkStateValue> = {};
    for (const [key, local] of Object.entries(state)) {
      const value = sharedEntry(key, local);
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

const LONGEST_USE = "w".repeat(WALK_USE_MAX_CHARS);

/** An add-on's own word, objective or thing to do: its kind starts with the add-on's name and a dot. */
const isAdded = ({ kind }: { readonly kind: string }) => kind.includes(".");
/** Using a part, as an objective or as something a role does. The kernel's own, so it was checked field by field. */
const isUse = (is: { readonly kind: string }): is is { readonly kind: "use"; readonly part: string; readonly interaction: string } => is.kind === "use";

/** What of each part a game moves by itself. An add-on's word may move anything, so with one of those each part counts once more, at its longest. */
function movedUses(game: WalkGame): ReadonlyMap<string, ReadonlySet<string>> {
  const out = new Map<string, Set<string>>();
  const moved = (part: string, use: string) => { out.set(part, (out.get(part) ?? new Set()).add(use)); };
  for (const act of [...(game.rules ?? []).flatMap((r) => r.do), ...game.roles.flatMap((r) => r.does ?? []), ...(game.objectives ?? [])]) {
    if (isUse(act)) moved(act.part, act.interaction);
    else if (isAdded(act)) for (const part of Object.keys(game.bindings.parts ?? {})) moved(part, LONGEST_USE);
    else if (act.kind === "set" && "interaction" in act && typeof act.interaction === "string" && typeof act.part === "string") moved(act.part, act.interaction);
  }
  return out;
}

/** What people use that a rule can be waiting because of. One that names none waits on any. */
const usesHeard = (when: readonly WalkWhen[]): string[] => when.map((w) => {
  if (!isKnownWord("when", w)) return LONGEST_USE;
  if (w.kind === "used") return w.interaction ?? LONGEST_USE;
  return "interaction" in w ? w.interaction : "";
});

/**
 * How big a play's state can get: every entry there could be, at its longest.
 * Each person is counted in four watched places at once, and each part with
 * everything the game moves of it.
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
  const state = "w".repeat(WALK_STATE_NAME_MAX_CHARS);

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
  count("items", "spin", (game.items ?? []).filter(i => i.toss).map(i => i.part), [-10000, -10000, -10000, -10000]);
  count("items", "reply", (game.items ?? []).filter((i) => i.toss?.handling?.replySeconds).map((i) => i.part), [longest(seats), longest(seats), at]);
  count("items", "leans", (game.items ?? []).map((i) => i.part), [-179.9, 75.5]);
  if (game.carries) count("items", "nth", (game.items ?? []).map((i) => i.part), 31);
  count("people and NPCs", "seat", seats, [1, ...places.slice(0, 4)]);
  count("people and NPCs", "npc", seats, [at, far, far, far, far, far, far, at]);
  count("people and NPCs", "does", seats, [16, 32, at, 1, 2, 3, 4]);
  count("people and NPCs", "put", seats, [1000, far, far, far, -179]);
  count("people and NPCs", "seated", game.roles.map((r) => r.id), 1_000_000);
  count("people and NPCs", "stats", game.roles.map((r) => r.id), [1e8, at, at, at]);
  const rules = game.rules ?? [];
  count("rules", "rule", rules.map((r) => r.id), [1_000_000, 0]);
  const slow = rules.filter((r) => r.afterSeconds !== undefined);
  if (slow.length > 0) {
    const role = longest(seats);
    const asks = slow.filter(walkRuleAsksWhat);
    const event = asks.length > 0 ? { kind: "used", role, part: longest(parts), interaction: longest(asks.flatMap((r) => usesHeard(r.when))), state } : { kind: "counter", role };
    count("rules that wait (`afterSeconds`)", "waits", Array.from({ length: WALK_RULES_MAX_WAITING }, () => "1000000"), [longest(slow.map((r) => r.id)), at, event]);
  }
  const chasers = game.roles.filter((r) => r.chases !== undefined).map((r) => r.id);
  count("NPCs that chase", "chase", chasers, [longest(seats), far, far, far, at, 1]);
  count("NPCs that chase", "trail", chasers, Array.from({ length: 3 * WALK_TRAIL_PIECE }, () => far), Array.from({ length: Math.ceil(WALK_CHASE_MAX_CRUMBS / WALK_TRAIL_PIECE) }, (_, n) => String(n)));
  const away = game.roles.filter((r) => r.npc).map((r) => r.id);
  count("people and NPCs", "away", away, 1);
  count("people and NPCs", "only", away, 1);
  const seatsOf = (role: string | undefined) => seats.filter((id) => (role === undefined ? game.roles.find((r) => r.id === walkRoleOf(id))?.npc !== true : isWalkSeatOf(role, id)));
  // One set of who has met whom for each way of asking.
  const near = new Map(rules.flatMap((r) => r.when.flatMap((w) => {
    if (!isKnownWord("when", w) || w.kind !== "near") return [];
    const { role, other, withinMm: within = DEFAULT_WALK_WITHIN_MM } = w;
    return [[JSON.stringify([role ?? null, other, within, Boolean(w.sees)]), { role, other, within }] as const];
  })));
  for (const { role, other, within } of near.values()) {
    count("people who can come near each other (`near`)", "met", seatsOf(role), 1, seatsOf(other).map((id) => `${id}:${within}:near`));
  }
  // However rules' lights add up, each setting comes from one of them.
  const lights = rules.flatMap((r) => r.do.flatMap((w) => (isKnownWord("do", w) && w.kind === "look" ? [JSON.stringify(w.atmosphere)] : []))).join("");
  if (lights !== "") count("light a game changes (`look`)", "look", ["bold", "gentle"], lights);
  count("stops", "stop", (game.stops ?? []).map((s) => s.id), at);
  count("penalties", "penalty", (game.penalties ?? []).map((p) => p.id), 1_000_000);
  for (const [part, uses] of movedUses(game)) count("parts the game moves", "part", [part], state, [...uses]);

  const by = new Map<string, number>();
  for (const { what, bytes } of sizes) by.set(what, (by.get(what) ?? 0) + bytes);
  const [most = ""] = [...by].sort((a, b) => b[1] - a[1])[0] ?? [];
  return { bytes: 2 + sizes.reduce((sum, { bytes }) => sum + bytes, 0), entries: sizes.reduce((sum, { entries }) => sum + entries, 0), most };
}
