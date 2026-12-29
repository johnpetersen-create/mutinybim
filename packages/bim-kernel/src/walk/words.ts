import { z } from "zod";
import { isRegistryIdShape } from "../ids";
import { viewAtmosphereSchema, type ViewAtmosphere } from "../view-atmosphere";

/**
 * The words a game's rules are written in: when something happens, if
 * something holds, do something. A word is data with a `kind` and that kind's
 * own fields. It names parts, places, counters, roles and objectives as the
 * game's own tables do (game.ts), never by element id.
 *
 * Kinds are open. A reader keeps one it doesn't know and never fires it, so a
 * newer release's game opens in an older one, and an add-on can bring its own
 * (word-point.ts). To add a kind to the kernel, give it a type and a schema
 * here and a case in game-play.ts.
 */

/** A name in one of the game's tables, and the id of anything the game lists. */
export const walkNameSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/, "a name is letters, digits, - and _, starting with a letter (40 at most)");
/** The longest id of something people can use, and the longest name of a state it can be in. Whatever says one to other people has room for these. */
export const WALK_USE_MAX_CHARS = 200;
export const WALK_STATE_NAME_MAX_CHARS = 80;
/** The id of something people can use, as `use.list` gives it. An add-on's says what it is wired to, so it is longer than a name. */
export const walkUseSchema = z.string().max(WALK_USE_MAX_CHARS, `at most ${WALK_USE_MAX_CHARS} characters`)
  .regex(/^[A-Za-z][^\s\p{Cc}]*$/u, "the id of something people can use: it starts with a letter and has no spaces");
export const WALK_GAME_MAX_SECONDS = 7200;
/** A timer that repeats waits at least this long, so no game can ask for one every frame. */
export const WALK_TIMER_MIN_SECONDS = 1;
export const WALK_SAY_MAX_CHARS = 200;
/** How long words stay up when nobody says. */
export const DEFAULT_WALK_SAY_SECONDS = 4;
/** How near counts as near someone, when nobody says. */
export const DEFAULT_WALK_WITHIN_MM = 1200;
/** How far in front of someone a character is put, when nobody says. */
export const DEFAULT_WALK_AHEAD_MM = 1500;
/** The counter that holds the score. */
export const WALK_SCORE = "score";

/** Sounds every viewer can make by itself. Open: a viewer stays silent for one it doesn't know. */
export const WALK_SOUNDS = ["chime", "bell", "click", "buzzer", "alarm", "cheer", "creak", "thud", "whoosh", "heartbeat", "music_box"] as const;
export type WalkSound = (typeof WALK_SOUNDS)[number] | (string & {});

/**
 * Who is who in a play. A role one person plays goes by the role's own name.
 * Each of several playing one role goes by the role and a number, with this
 * between them, which no name can hold.
 */
const SEAT_MARK = "~";
export const walkSeatName = (role: string, n: number): string => `${role}${SEAT_MARK}${n}`;
export const walkRoleOf = (seat: string): string => {
  const mark = seat.indexOf(SEAT_MARK);
  return mark < 0 ? seat : seat.slice(0, mark);
};
/** Whether `seat` is who `wanted` means: that very person, or anyone in that role. */
export const isWalkSeatOf = (wanted: string, seat: string): boolean => wanted === seat || wanted === walkRoleOf(seat);

/** An add-on's kind, `<pack>.<name>`. At run time a newer release's bare word can stand here too. */
export type WalkAddedKind = `${string}.${string}`;
export interface WalkAddedWord {
  readonly kind: WalkAddedKind;
  readonly [field: string]: unknown;
}

/** True from `atLeast` up to `atMost`, whichever are given. Both the same: exactly that. */
interface Range {
  readonly atLeast?: number;
  readonly atMost?: number;
}
interface CounterRange extends Range {
  readonly counter: string;
}

/** What sets a rule off. */
export type WalkWhen =
  | { readonly kind: "begin" }
  /** Someone used a part. `state`: only when that left it there. */
  | { readonly kind: "used"; readonly part: string; readonly interaction?: string; readonly state?: string; readonly role?: string }
  /** A part went to a state, whatever sent it: a person, another part's signal, a rule, its own spring. */
  | { readonly kind: "state"; readonly part: string; readonly interaction: string; readonly state: string }
  /** A dial was turned to a value in the range, whatever turned it: a thermostat, a dimmer. */
  | ({ readonly kind: "reading"; readonly part: string; readonly interaction: string } & Range)
  | { readonly kind: "enter"; readonly place: string; readonly role?: string }
  | { readonly kind: "leave"; readonly place: string; readonly role?: string }
  /** This long after the start. `every`: and again each time that long has passed. */
  | { readonly kind: "timer"; readonly seconds: number; readonly every?: boolean }
  /** A counter came into the range. */
  | ({ readonly kind: "counter" } & CounterRange)
  | { readonly kind: "pick"; readonly part: string; readonly role?: string }
  | { readonly kind: "dribble"; readonly part: string; readonly role?: string }
  | { readonly kind: "catch"; readonly part: string; readonly role?: string }
  | { readonly kind: "turnover"; readonly part: string; readonly role?: string }
  | { readonly kind: "through"; readonly part: string; readonly role?: string }
  | { readonly kind: "miss"; readonly part: string; readonly role?: string }
  /** `place`: only when it was set down there. */
  | { readonly kind: "drop"; readonly part: string; readonly role?: string; readonly place?: string }
  | { readonly kind: "done"; readonly objective: string }
  /** `role` came this near to `other`. `sees`: and `other` can see them, so not from behind a wall or out of a hiding place. It counts again once they have parted. A role left out: any that people can play. */
  | { readonly kind: "near"; readonly other: string; readonly role?: string; readonly withinMm?: number; readonly sees?: boolean }
  | WalkAddedWord;

interface Not {
  /** The other way round. A condition that can't be read is still false. */
  readonly not?: boolean;
}

/** What must hold. A role left out is whoever set the rule off, or anyone when nobody did. */
export type WalkIf =
  | ({ readonly kind: "counter" } & CounterRange & Not)
  | ({ readonly kind: "state"; readonly part: string; readonly interaction: string; readonly state: string } & Not)
  /** What a dial is turned to. */
  | ({ readonly kind: "reading"; readonly part: string; readonly interaction: string } & Range & Not)
  | ({ readonly kind: "holds"; readonly part: string; readonly role?: string } & Not)
  /** This role set the rule off. */
  | ({ readonly kind: "role"; readonly role: string } & Not)
  | ({ readonly kind: "inside"; readonly place: string; readonly role?: string } & Not)
  | ({ readonly kind: "done"; readonly objective: string } & Not)
  /** `role` is this near to `other` now. `sees`: and `other` can see them. */
  | ({ readonly kind: "near"; readonly other: string; readonly role?: string; readonly withinMm?: number; readonly sees?: boolean } & Not)
  /**
   * For people who asked for a gentle game: nothing sudden, loud or flashing.
   * Everyone plays the same round and each chooses for themselves, so a rule
   * that asks this goes off for all, and only those it is for see and hear it.
   */
  | ({ readonly kind: "gentle" } & Not)
  | WalkAddedWord;

/** What happens. */
export type WalkDo =
  /** Send a part to a state, or turn a dial `to` a value. Neither: on to the next. */
  | { readonly kind: "set"; readonly part: string; readonly interaction: string; readonly state?: string; readonly to?: number }
  /** Add to a counter, or set it. `score` is one. */
  | { readonly kind: "count"; readonly counter: string; readonly by?: number; readonly to?: number }
  /** Words on the screen, or at a place for whoever is near it. Always drawn as text. */
  | { readonly kind: "say"; readonly text: string; readonly seconds?: number; readonly place?: string }
  /** A sound every viewer knows, or the https address of one. */
  | { readonly kind: "sound"; readonly sound: WalkSound; readonly place?: string }
  /**
   * Put someone somewhere else at once: at a place, or in front of a role and
   * facing them, as near as `aheadMm` and never past a wall. A role left out
   * is whoever set the rule off. One that is `away` is back.
   */
  | { readonly kind: "move"; readonly place?: string; readonly before?: string; readonly aheadMm?: number; readonly role?: string }
  /** Take an NPC out of the game until something moves it: nobody sees it or comes near it, and it does nothing. */
  | { readonly kind: "away"; readonly role: string }
  /** Change how the view is lit, for this play only: what is left out stays as it is. */
  | { readonly kind: "look"; readonly atmosphere: ViewAtmosphere }
  | { readonly kind: "end"; readonly won?: boolean }
  | WalkAddedWord;

const name = walkNameSchema;
const interaction = walkUseSchema;
const stateName = z.string().trim().min(1).max(WALK_STATE_NAME_MAX_CHARS);
const amount = z.number().finite().min(-1_000_000).max(1_000_000);
const saySeconds = z.number().finite().min(0.5).max(600);
const range = { atLeast: amount.optional(), atMost: amount.optional() };
const not = { not: z.boolean().optional() };
/** How far apart two people are. */
const apart = z.number().finite().min(200).max(50_000);
const near = { other: name, role: name.optional(), withinMm: apart.optional(), sees: z.boolean().optional() };

/** A view's own settings, checked as a view checks them. One a newer release added is kept, and changes nothing here. */
export const walkLookSchema: z.ZodType<ViewAtmosphere> = z.custom<ViewAtmosphere>().superRefine((value: unknown, ctx) => {
  const read = viewAtmosphereSchema.safeParse(value);
  for (const issue of read.success ? [] : read.error.issues) if (issue.code !== "unrecognized_keys") ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
});

/**
 * Whether a viewer may fetch a sound from this address: https, a public host
 * by name, and no sign-in in it. A game must not reach into the network of
 * whoever plays it.
 */
export function isWalkSoundAddress(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  const labels = url.hostname.toLowerCase().split(".");
  const top = labels[labels.length - 1] ?? "";
  return url.protocol === "https:" && !url.username && !url.password && url.port === ""
    && labels.length > 1 && /^[a-z][a-z0-9-]+$/.test(top) && !["local", "localhost", "internal", "lan", "home", "corp"].includes(top);
}

const sound = z.string().max(500).refine((v) => isRegistryIdShape(v) || isWalkSoundAddress(v), `a sound such as ${WALK_SOUNDS.join(", ")}, or the https address of one`);

type Fields = Readonly<Record<string, z.ZodObject>>;

const WHEN: Fields = {
  begin: z.looseObject({}),
  used: z.looseObject({ part: name, interaction: interaction.optional(), state: stateName.optional(), role: name.optional() }),
  state: z.looseObject({ part: name, interaction, state: stateName }),
  reading: z.looseObject({ part: name, interaction, ...range }),
  enter: z.looseObject({ place: name, role: name.optional() }),
  leave: z.looseObject({ place: name, role: name.optional() }),
  timer: z.looseObject({ seconds: z.number().finite().positive().max(WALK_GAME_MAX_SECONDS), every: z.boolean().optional() }),
  counter: z.looseObject({ counter: name, ...range }),
  pick: z.looseObject({ part: name, role: name.optional() }),
  dribble: z.looseObject({ part: name, role: name.optional() }),
  catch: z.looseObject({ part: name, role: name.optional() }),
  turnover: z.looseObject({ part: name, role: name.optional() }),
  through: z.looseObject({ part: name, role: name.optional() }),
  miss: z.looseObject({ part: name, role: name.optional() }),
  drop: z.looseObject({ part: name, role: name.optional(), place: name.optional() }),
  done: z.looseObject({ objective: name }),
  near: z.looseObject(near),
};
const IF: Fields = {
  counter: z.looseObject({ counter: name, ...range, ...not }),
  state: z.looseObject({ part: name, interaction, state: stateName, ...not }),
  reading: z.looseObject({ part: name, interaction, ...range, ...not }),
  holds: z.looseObject({ part: name, role: name.optional(), ...not }),
  role: z.looseObject({ role: name, ...not }),
  inside: z.looseObject({ place: name, role: name.optional(), ...not }),
  done: z.looseObject({ objective: name, ...not }),
  near: z.looseObject({ ...near, ...not }),
  gentle: z.looseObject(not),
};
const DO: Fields = {
  set: z.looseObject({ part: name, interaction, state: stateName.optional(), to: amount.optional() }),
  count: z.looseObject({ counter: name, by: amount.optional(), to: amount.optional() }),
  say: z.looseObject({ text: z.string().trim().min(1).max(WALK_SAY_MAX_CHARS), seconds: saySeconds.optional(), place: name.optional() }),
  sound: z.looseObject({ sound, place: name.optional() }),
  move: z.looseObject({ place: name.optional(), before: name.optional(), aheadMm: apart.optional(), role: name.optional() }),
  away: z.looseObject({ role: name }),
  look: z.looseObject({ atmosphere: walkLookSchema }),
  end: z.looseObject({ won: z.boolean().optional() }),
};

export const WALK_WORDS = { when: WHEN, if: IF, do: DO } as const;
export type WalkWordUse = keyof typeof WALK_WORDS;

/** The fields one of the kernel's own kinds has; null for a kind it doesn't know. */
export function walkWordFields(use: WalkWordUse, kind: string): readonly string[] | null {
  const known = Object.hasOwn(WALK_WORDS[use], kind) ? WALK_WORDS[use][kind] : undefined;
  return known ? Object.keys(known.shape) : null;
}

const anyWord = z.looseObject({ kind: z.string().refine(isRegistryIdShape, "a kind such as used, or an add-on's (<pack>.<name>)") });

function wordSchema<T>(use: WalkWordUse, what: string): z.ZodType<T> {
  return z.custom<T>().superRefine((word: unknown, ctx) => {
    const read = anyWord.safeParse(word);
    const fields = read.success && Object.hasOwn(WALK_WORDS[use], read.data.kind) ? WALK_WORDS[use][read.data.kind] : undefined;
    const checked = read.success && fields ? fields.safeParse(word) : read;
    if (!checked.success) for (const { path, message } of checked.error.issues) ctx.addIssue({ code: "custom", path, message });
  }).describe(what);
}

export const walkWhenSchema: z.ZodType<WalkWhen> = wordSchema("when", `What sets it off: { kind: ${Object.keys(WHEN).join(" | ")} } and that kind's fields`);
export const walkIfSchema: z.ZodType<WalkIf> = wordSchema("if", `What must hold: { kind: ${Object.keys(IF).join(" | ")} } and that kind's fields`);
export const walkDoSchema: z.ZodType<WalkDo> = wordSchema("do", `What happens: { kind: ${Object.keys(DO).join(" | ")} } and that kind's fields`);

/** Whether a word is one of the kernel's own, so its fields can be read. */
export function isKnownWord<W extends { readonly kind: string }>(use: WalkWordUse, word: W): word is Exclude<W, WalkAddedWord> {
  return Object.hasOwn(WALK_WORDS[use], word.kind);
}

export function inRange({ atLeast, atMost }: { readonly atLeast?: number | undefined; readonly atMost?: number | undefined }, value: number): boolean {
  return (atLeast === undefined || value >= atLeast) && (atMost === undefined || value <= atMost);
}
