import { WALK_STATE_MAX_BYTES, WALK_STATE_MAX_ENTRIES, walkStateSize } from "./round";
import { z } from "zod";
import { isRegistryIdShape } from "../ids";
import { walkCarriesSchema, walkCarryLoadShape, type WalkCarries, type WalkCarryLoad } from "./carry";
import { walkThrowSchema, type WalkThrow } from "./flight";
import { walkHearingSchema, type WalkHearing } from "./hearing";
import { walkLabelSchema, walkPointSchema, walkRadiusSchema } from "./place";
import {
  isKnownWord, WALK_GAME_MAX_SECONDS, walkDoSchema, walkIfSchema, walkNameSchema, walkUseSchema, WALK_SCORE, WALK_STATE_NAME_MAX_CHARS, WALK_TIMER_MIN_SECONDS, walkWhenSchema, walkWordFields,
  type WalkAddedWord, type WalkDo, type WalkIf, type WalkWhen, type WalkWordUse,
} from "./words";

/**
 * A game people play while walking through the model. It is saved on a 3D view
 * as data (`ViewProps.walkGame`), so anyone who can script the model can make
 * one, and nothing in it is ever run as code.
 *
 * Three layers, each usable without the next:
 * - `bindings` names the levels, parts and places the game uses. It is the
 *   only thing that says which model this is, so a game goes to another
 *   project by filling the table in again.
 * - `rules` say what happens when (words.ts). They can make any game.
 * - `objectives` and `penalties` are the common case written shorter: things
 *   to do in order, and things that cost points. They run on the same events.
 *
 * Counted things, `locks` and `roles` with something to do complete it. The
 * rules that read it are `WalkGamePlay` (game-play.ts); a play never edits
 * the model.
 */

/** Peers that store and read `ViewProps.walkGame` (an older peer's strict view schema refuses the field). */
export const VIEW_WALK_GAME_FEATURE = "views:walk-game_2";

export const WALK_GAME_MAX_ROLES = 64;
/** People who can play one role at once. */
export const WALK_ROLE_MAX_PEOPLE = 32;
export const WALK_GAME_MAX_OBJECTIVES = 64;
export const WALK_GAME_MAX_RULES = 128;
/** Room for what is in the way and why it couldn't be read. */
export const WALK_STOP_SAY_MAX_CHARS = 400;
/** How many things in the way a stop names. `elementsMore` counts the others. */
export const WALK_STOP_MAX_ELEMENTS = 16;
export const WALK_GAME_MAX_BINDINGS = 128;
/** The whole game as JSON. Bounds the fields a newer release added, which are kept unread. */
export const WALK_GAME_MAX_CHARS = 200_000;
/** Every aisle's points together. Bounds the crossings a saved game can ask a viewer to join up. */
export const WALK_GAME_MAX_AISLE_POINTS = 96;
/** An ordinary walking pace, for an NPC that doesn't say. */
export const DEFAULT_NPC_SPEED_MM_PER_SEC = 1400;
/** How near a follower comes, when it doesn't say. */
export const DEFAULT_WALK_FOLLOW_MM = 1500;

/**
 * Where something is, and how much floor counts as there. Measured in plan
 * from project zero and up from a level's floor; from a part, turning with
 * it, and up from that part's floor; or, with neither, up from project zero.
 */
export interface WalkPlace {
  /** A name in `bindings.levels`. */
  readonly level?: string;
  /** A name in `bindings.parts`. */
  readonly part?: string;
  readonly x: number;
  readonly y: number;
  /** Default 0. */
  readonly z?: number;
  /** A circle. Default `DEFAULT_WALK_RADIUS_MM`. */
  readonly radiusMm?: number;
  /** A rectangle about the point instead. */
  readonly sizeMm?: { readonly x: number; readonly y: number };
  /** Which way a person put here faces and a rectangle turns, counterclockwise from east (or from the part's own). */
  readonly turnDeg?: number;
  /** How far voices and sounds carry to someone standing here, in place of the game's. Where two such places overlap, the smaller one's holds. */
  readonly hearing?: WalkHearing;
}

/** A line NPCs walk along, measured like a place. */
export interface WalkAisle {
  readonly level?: string;
  readonly part?: string;
  readonly points: readonly { readonly x: number; readonly y: number; readonly z?: number }[];
}

/**
 * The game's own names for what it uses. `null` is a name still to be filled
 * in. What a name with nothing behind it does, here or because the model lost
 * the element: the game still plays; nothing on it ever happens, no condition
 * on it holds, no action on it does anything, and an objective that needs it
 * stays undone. A play lists such names (`WalkGameStatus.missing`).
 */
export interface WalkBindings {
  readonly levels?: Readonly<Record<string, string | null>>;
  readonly parts?: Readonly<Record<string, string | null>>;
  readonly places?: Readonly<Record<string, WalkPlace | null>>;
  /** Joined where they meet or cross. None: NPCs walk straight from place to place. */
  readonly aisles?: readonly WalkAisle[];
}

/** Something counted. `score` is always there and needs no row. */
export interface WalkCounter {
  readonly id: string;
  /** Shown while playing. Absent: kept quiet. */
  readonly label?: string;
  /** Default 0. */
  readonly start?: number;
  /** Each person has their own. Default: one for everybody. */
  readonly each?: boolean;
}

/**
 * What an NPC does while it has no objective to work on, one after another
 * and then again from the first: a way to move, or anything a rule can do.
 * A list that takes no time is done once. Kinds are open.
 */
export type WalkActivity =
  | { readonly kind: "patrol"; readonly places: readonly string[] }
  /** Stay near someone. Without `seconds`, for good. */
  | { readonly kind: "follow"; readonly role: string; readonly nearMm?: number; readonly seconds?: number }
  /** Walk ahead through someone's objectives, in order, as far as the first they haven't done. */
  | { readonly kind: "lead"; readonly role: string }
  | { readonly kind: "wait"; readonly seconds: number }
  /** Go to a part and use it by hand, as far as its locks allow. */
  | { readonly kind: "use"; readonly part: string; readonly interaction: string; readonly state?: string }
  /** Go to one of the game's items and pick it up. */
  | { readonly kind: "pick"; readonly part: string }
  /** Set down what they carry, here or at a place. */
  | { readonly kind: "drop"; readonly place?: string }
  | WalkDo;

/**
 * An NPC that goes after people. Whenever it sees one it leaves what it was
 * doing and goes straight at them, on or off its aisles. When it loses them
 * it goes to where it last saw them, looks about, and goes back to what it
 * was doing. What counts as caught is a rule's to say (`near`).
 */
export interface WalkChase {
  /** Whom. Absent: every role people can play. */
  readonly roles?: readonly string[];
  /** How far it sees. Default `DEFAULT_WALK_SEES_MM`. */
  readonly seesMm?: number;
  /** How near it comes. Default `DEFAULT_WALK_CHASE_NEAR_MM`. */
  readonly nearMm?: number;
  /** Its pace while it is after someone. Default: the role's own. */
  readonly speedMmPerSec?: number;
  /** How long it looks about before it gives up. Default `DEFAULT_WALK_LOOK_SECONDS`. */
  readonly lookSeconds?: number;
  /** Places it never goes into. It goes round them by the aisles, and leaves whoever is in one alone. */
  readonly avoids?: readonly string[];
  /** It goes after someone only while these hold of them. */
  readonly if?: readonly WalkIf[];
}

/** Somewhere nobody outside it can see the people in it, while everything in `if` holds. */
export interface WalkHide {
  readonly place: string;
  readonly if?: readonly WalkIf[];
}

export interface WalkRole {
  readonly id: string;
  readonly name: string;
  /** Where they begin. A person who takes the role is put there. */
  readonly start: string;
  /** The part type they are drawn as (its `avatar` says how it moves). */
  readonly avatar?: string;
  readonly speedMmPerSec?: number;
  /** Never played by a person. */
  readonly npc?: boolean;
  /** How many people can play it at once. They share its objectives. Default 1. */
  readonly many?: number;
  readonly does?: readonly WalkActivity[];
  /** Whom it goes after while an NPC plays it. */
  readonly chases?: WalkChase;
  /** Not in the game until a rule moves it in (`move`). Only for a role that is always an NPC. */
  readonly away?: boolean;
}

/** Something people pick up and carry. What it weighs and how many hands it takes count only in a game that says how much people carry. */
export interface WalkItem extends WalkCarryLoad {
  readonly toss?: WalkThrow;
  readonly part: string;
  readonly name: string;
  /** Where it is reached from. Default: where it stands. */
  readonly at?: string;
  /** While one person carries it, everyone counts as holding it: a key that opens a door for all. */
  readonly team?: boolean;
}

interface WalkStep {
  readonly id: string;
  readonly label: string;
  /** Whose objective it is. */
  readonly role: string;
  readonly points?: number;
  /** Objectives, any role's, that must be done first. Each is earlier in the list, so none waits for itself. */
  readonly after?: readonly string[];
  /** Done later than this after it opened, it counts as late and costs `latePoints`. */
  readonly withinSeconds?: number;
  readonly latePoints?: number;
}

/** The kinds an NPC can carry out by itself, and `event` for whatever else a person can be asked to make happen. */
export type WalkGameObjective =
  | (WalkStep & { readonly kind: "reach"; readonly at: string })
  /** `state`: what to leave it in, by name. Absent: any use counts. `at`: where a person stands to use it; absent, at the part. */
  | (WalkStep & { readonly kind: "use"; readonly part: string; readonly interaction: string; readonly state?: string; readonly at?: string })
  /** One of the game's items, set down `heightMm` above the floor there. */
  | (WalkStep & { readonly kind: "bring"; readonly part: string; readonly at: string; readonly heightMm?: number })
  /** Time adds up while the person is there, and waits while they are away. */
  | (WalkStep & { readonly kind: "stay"; readonly at: string; readonly seconds: number })
  /** Done when one of these happens while it is open and everything in `if` holds. `at` only marks where to go. */
  | (WalkStep & { readonly kind: "event"; readonly when: readonly WalkWhen[]; readonly if?: readonly WalkIf[]; readonly at?: string })
  | (WalkStep & WalkAddedWord);

/** Something that costs points each time it happens. What an NPC does never counts. */
export interface WalkGamePenalty {
  readonly id: string;
  readonly label: string;
  readonly points: number;
  /** Absent: whoever does it. */
  readonly role?: string;
  readonly when: readonly WalkWhen[];
  readonly if?: readonly WalkIf[];
}

/** A part that can be used by hand only while everything in `if` holds. Rules and signals still move it. */
export interface WalkLock {
  readonly part: string;
  /** Absent: anything the part does. */
  readonly interaction?: string;
  readonly if: readonly WalkIf[];
  /** What someone it refuses reads. */
  readonly say?: string;
}

/**
 * Something the design keeps people from doing, measured before anyone
 * plays. Whoever tries it finds it, reads `say`, and can't do it. The end of
 * a play lists every one, with what is in the way.
 */
export interface WalkStop {
  readonly id: string;
  readonly part: string;
  /**
   * What about the part can't be used. Absent: it can't be picked up, or
   * stood where it should. Something light enough to carry stays where it is
   * when `objectives` names one that brings it. When it names none, people
   * can carry it off, and find out where they stand it.
   */
  readonly interaction?: string;
  /** One sentence, with the measurements in it. */
  readonly say: string;
  /** What is in the way, by element id. */
  readonly elementIds?: readonly string[];
  /** How many more are in the way than `elementIds` names. */
  readonly elementsMore?: number;
  readonly needsMm?: number;
  readonly hasMm?: number;
  /**
   * Objectives that can't be done because of it, once someone has found it.
   * Those after them can't either. Another open objective that uses the same
   * thing, and that no stop names, still can: they open it from the other
   * side. Absent or empty: it stops everyone.
   */
  readonly objectives?: readonly string[];
  /** False: nobody could measure it, and `say` says why. It stops no one, and counts neither as passed nor as failed. */
  readonly checked?: boolean;
}

/** One of several ways to win: the game is won when everything on one of them is done. */
export interface WalkWay {
  readonly id: string;
  readonly label: string;
  readonly objectives: readonly string[];
}

/** When any of `when` happens and all of `if` hold, do each of `do` in order. */
export interface WalkRule {
  readonly id: string;
  readonly when: readonly WalkWhen[];
  readonly if?: readonly WalkIf[];
  readonly do: readonly WalkDo[];
  /** Wait this long first. `if` is read when the wait is over. */
  readonly afterSeconds?: number;
  /** Only this many times in a play. */
  readonly times?: number;
}

export interface WalkGame {
  readonly version: 1;
  readonly title: string;
  readonly intro?: string;
  readonly timeLimitSeconds?: number;
  /** Each role's objectives open one at a time, in list order. */
  readonly ordered?: boolean;
  /** Added for every whole second left on the clock when it is won. */
  readonly pointsPerSecondLeft?: number;
  /** How far voices in a meeting and the game's own sounds carry. */
  readonly hearing?: WalkHearing;
  readonly bindings: WalkBindings;
  readonly counters?: readonly WalkCounter[];
  /** Each person has a score of their own. Default: one score for everybody. */
  readonly scoreEach?: boolean;
  /** A role nobody takes is played by an NPC. */
  readonly roles: readonly WalkRole[];
  readonly items?: readonly WalkItem[];
  /** How much one person carries at once. Absent: one item, whatever it is. */
  readonly carries?: WalkCarries;
  /** When all are done the game is won, or all of one of `ways`. */
  readonly objectives?: readonly WalkGameObjective[];
  /** The game is lost when each way has something on it that `stops` keep from being done, and nothing else is left to try. */
  readonly ways?: readonly WalkWay[];
  readonly stops?: readonly WalkStop[];
  readonly penalties?: readonly WalkGamePenalty[];
  readonly locks?: readonly WalkLock[];
  readonly hides?: readonly WalkHide[];
  readonly rules?: readonly WalkRule[];
}

const name = walkNameSchema;
const elementId = z.string().min(1).max(200);
const points = z.number().int().min(0).max(100_000);
const seconds = z.number().finite().positive().max(WALK_GAME_MAX_SECONDS);
const stateName = z.string().trim().min(1).max(WALK_STATE_NAME_MAX_CHARS);
const coord = walkPointSchema.shape.x;
const spot = { x: coord, y: coord, z: coord.optional() };
const side = z.number().finite().min(200).max(100_000);
const conditions = z.array(walkIfSchema).max(16).readonly();
const whens = z.array(walkWhenSchema).min(1).max(16).readonly();

const placeSchema: z.ZodType<WalkPlace> = z.looseObject({
  level: name.optional(), part: name.optional(), ...spot,
  radiusMm: walkRadiusSchema.optional(),
  sizeMm: z.looseObject({ x: side, y: side }).optional(),
  turnDeg: z.number().finite().min(-360).max(360).optional(),
  hearing: walkHearingSchema.optional(),
});

const table = <T>(value: z.ZodType<T>, max = WALK_GAME_MAX_BINDINGS) =>
  z.record(name, value.nullable()).refine((t) => Object.keys(t).length <= max, `at most ${max} names`).readonly().optional();

const bindingsSchema: z.ZodType<WalkBindings> = z.looseObject({
  levels: table(elementId),
  parts: table(elementId),
  places: table(placeSchema),
  aisles: z.array(z.looseObject({ level: name.optional(), part: name.optional(), points: z.array(z.looseObject(spot)).min(2).max(32).readonly() })).max(24).readonly().optional(),
});

/** A kind this release knows is checked field by field; another is kept as it came. */
function openKind<T>(known: Readonly<Record<string, z.ZodType>>, other: z.ZodType, what: string): z.ZodType<T> {
  return z.custom<T>().superRefine((value: unknown, ctx) => {
    const read = z.looseObject({ kind: z.string().refine(isRegistryIdShape, "a kind such as reach") }).safeParse(value);
    const own = read.success && Object.hasOwn(known, read.data.kind) ? known[read.data.kind] : undefined;
    const checked = read.success ? (own ?? other).safeParse(value) : read;
    if (!checked.success) for (const { path, message } of checked.error.issues) ctx.addIssue({ code: "custom", path, message });
  }).describe(what);
}

/** Each kind's own fields. */
export const WALK_MOVE_SCHEMAS: Readonly<Record<string, z.ZodObject>> = {
  patrol: z.looseObject({ places: z.array(name).min(1).max(32).readonly() }),
  follow: z.looseObject({ role: name, nearMm: z.number().finite().min(500).max(20_000).optional(), seconds: seconds.optional() }),
  lead: z.looseObject({ role: name }),
  wait: z.looseObject({ seconds }),
  use: z.looseObject({ part: name, interaction: walkUseSchema, state: stateName.optional() }),
  pick: z.looseObject({ part: name }),
  drop: z.looseObject({ place: name.optional() }),
};
const activitySchema = openKind<WalkActivity>(WALK_MOVE_SCHEMAS, walkDoSchema, `One of ${Object.keys(WALK_MOVE_SCHEMAS).join(", ")}, or anything a rule can do`);

const step = {
  id: name,
  label: walkLabelSchema,
  role: name,
  points: points.optional(),
  after: z.array(name).max(16).readonly().optional(),
  withinSeconds: seconds.optional(),
  latePoints: points.optional(),
};
/** What every objective says, whatever its kind. */
export const WALK_STEP_SCHEMA = z.looseObject(step);
export const WALK_OBJECTIVE_SCHEMAS: Readonly<Record<string, z.ZodObject>> = {
  reach: z.looseObject({ ...step, at: name }),
  use: z.looseObject({ ...step, part: name, interaction: walkUseSchema, state: stateName.optional(), at: name.optional() }),
  bring: z.looseObject({ ...step, part: name, at: name, heightMm: z.number().finite().min(0).max(5000).optional() }),
  stay: z.looseObject({ ...step, at: name, seconds }),
  event: z.looseObject({ ...step, when: whens, if: conditions.optional(), at: name.optional() }),
};
export const walkGameObjectiveSchema = openKind<WalkGameObjective>(WALK_OBJECTIVE_SCHEMAS, WALK_STEP_SCHEMA, `Something to do: { kind: ${Object.keys(WALK_OBJECTIVE_SCHEMAS).join(" | ")} } and that kind's fields`);

const walkGameShape: z.ZodType<WalkGame> = z.looseObject({
  version: z.literal(1),
  title: walkLabelSchema,
  intro: z.string().trim().min(1).max(400).optional(),
  timeLimitSeconds: seconds.optional(),
  ordered: z.boolean().optional(),
  pointsPerSecondLeft: z.number().int().min(0).max(1000).optional(),
  hearing: walkHearingSchema.optional(),
  bindings: bindingsSchema,
  scoreEach: z.boolean().optional(),
  counters: z.array(z.looseObject({ id: name, label: walkLabelSchema.optional(), start: z.number().finite().min(-1_000_000).max(1_000_000).optional(), each: z.boolean().optional() })).max(32).readonly().optional(),
  roles: z.array(z.looseObject({
    id: name, name: walkLabelSchema, start: name, avatar: elementId.optional(),
    speedMmPerSec: z.number().finite().min(100).max(8000).optional(),
    npc: z.boolean().optional(),
    many: z.number().int().min(1).max(WALK_ROLE_MAX_PEOPLE).optional(),
    does: z.array(activitySchema).max(16).readonly().optional(),
    chases: z.looseObject({
      roles: z.array(name).min(1).max(WALK_GAME_MAX_ROLES).readonly().optional(),
      seesMm: z.number().finite().min(500).max(50_000).optional(),
      nearMm: z.number().finite().min(200).max(20_000).optional(),
      speedMmPerSec: z.number().finite().min(100).max(8000).optional(),
      lookSeconds: z.number().finite().min(0).max(600).optional(),
      avoids: z.array(name).max(16).readonly().optional(),
      if: conditions.optional(),
    }).optional(),
    away: z.boolean().optional(),
  })).min(1).max(WALK_GAME_MAX_ROLES).readonly(),
  items: z.array(z.looseObject({ part: name, name: walkLabelSchema, at: name.optional(), team: z.boolean().optional(), toss: walkThrowSchema.optional(), ...walkCarryLoadShape })).max(32).readonly().optional(),
  carries: walkCarriesSchema.optional(),
  objectives: z.array(walkGameObjectiveSchema).max(WALK_GAME_MAX_OBJECTIVES).readonly().optional(),
  penalties: z.array(z.looseObject({ id: name, label: walkLabelSchema, points, role: name.optional(), when: whens, if: conditions.optional() })).max(32).readonly().optional(),
  locks: z.array(z.looseObject({ part: name, interaction: walkUseSchema.optional(), if: conditions, say: z.string().trim().min(1).max(200).optional() })).max(32).readonly().optional(),
  ways: z.array(z.looseObject({ id: name, label: walkLabelSchema, objectives: z.array(name).min(1).max(WALK_GAME_MAX_OBJECTIVES).readonly() })).max(8).readonly().optional(),
  stops: z.array(z.looseObject({
    id: name, part: name, interaction: walkUseSchema.optional(), say: z.string().trim().min(1).max(WALK_STOP_SAY_MAX_CHARS),
    elementIds: z.array(elementId).max(WALK_STOP_MAX_ELEMENTS).readonly().optional(), elementsMore: z.number().int().min(1).optional(), needsMm: z.number().finite().min(0).max(1e6).optional(), hasMm: z.number().finite().min(0).max(1e6).optional(),
    objectives: z.array(name).max(WALK_GAME_MAX_OBJECTIVES).readonly().optional(), checked: z.boolean().optional(),
  })).max(64).readonly().optional(),
  hides: z.array(z.looseObject({ place: name, if: conditions.optional() })).max(32).readonly().optional(),
  rules: z.array(z.looseObject({
    id: name, when: whens, if: conditions.optional(), do: z.array(walkDoSchema).min(1).max(8).readonly(),
    afterSeconds: z.number().finite().min(0.1).max(WALK_GAME_MAX_SECONDS).optional(),
    times: z.number().int().min(1).max(1000).optional(),
  })).max(WALK_GAME_MAX_RULES).readonly().optional(),
});

type Path = readonly (string | number)[];
export interface WalkGameProblem {
  readonly path: Path;
  readonly message: string;
}

/** What a role's list can do besides what a rule can. */
export const WALK_MOVES: readonly string[] = Object.keys(WALK_MOVE_SCHEMAS);

/** Whether an objective is one of the kinds this release can finish. */
export function isKnownObjective(o: WalkGameObjective): o is Exclude<WalkGameObjective, WalkAddedWord> {
  return Object.hasOwn(WALK_OBJECTIVE_SCHEMAS, o.kind);
}

/** The fields one of a role's own ways to move has; null for anything else it does. */
export function walkMoveFields(kind: string): readonly string[] | null {
  const own = Object.hasOwn(WALK_MOVE_SCHEMAS, kind) ? WALK_MOVE_SCHEMAS[kind] : undefined;
  return own ? Object.keys(own.shape) : null;
}

export type WalkMove = Extract<WalkActivity, { readonly kind: "patrol" | "follow" | "lead" | "wait" | "use" | "pick" | "drop" }>;

export function isWalkMove(b: WalkActivity): b is WalkMove {
  return Object.hasOwn(WALK_MOVE_SCHEMAS, b.kind);
}

interface HoldsWords {
  readonly when?: readonly WalkWhen[];
  readonly if?: readonly WalkIf[];
  readonly do?: readonly WalkDo[];
}

/** Every word a game uses, and where it stands. */
function* wordsOf(game: WalkGame): Generator<{ readonly use: WalkWordUse; readonly word: WalkWhen | WalkIf | WalkDo; readonly path: Path }> {
  const lists: Readonly<Record<string, readonly HoldsWords[]>> = { objectives: (game.objectives ?? []).map((o) => (isKnownObjective(o) && o.kind === "event" ? { when: o.when, if: o.if } : {})), penalties: game.penalties ?? [], locks: game.locks ?? [], hides: game.hides ?? [], rules: game.rules ?? [] };
  for (const [list, holders] of Object.entries(lists)) {
    for (const [i, holder] of holders.entries()) {
      for (const use of ["when", "if", "do"] as const) for (const [n, word] of (holder[use] ?? []).entries()) yield { use, word, path: [list, i, use, n] };
    }
  }
  for (const [i, r] of game.roles.entries()) {
    for (const [n, b] of (r.does ?? []).entries()) if (!isWalkMove(b)) yield { use: "do", word: b, path: ["roles", i, "does", n] };
    for (const [n, word] of (r.chases?.if ?? []).entries()) yield { use: "if", word, path: ["roles", i, "chases", "if", n] };
  }
}

/** Whether a game can startle whoever plays it, so a host offers a gentle setting: it asks for one, changes the light, or puts someone right in front of them. */
export function walkGameStartles(game: WalkGame): boolean {
  for (const { use, word } of wordsOf(game)) if ((use === "if" && word.kind === "gentle") || (use === "do" && (word.kind === "look" || (word.kind === "move" && "before" in word && word.before !== undefined)))) return true;
  return false;
}

/** Whether doing this only changes what people see and hear, so it can be for some of them: words, sounds, light, and an NPC that comes from nowhere and is after nobody. */
export function walkOnlyShows(act: WalkDo, game: WalkGame): boolean {
  if (!isKnownWord("do", act)) return true;
  if (act.kind === "say" || act.kind === "sound" || act.kind === "look") return true;
  const role = act.kind === "move" ? game.roles.find((r) => r.id === act.role) : undefined;
  return role?.away === true && role.chases === undefined;
}

/** What a saved game gets wrong, in words, each with where it is: names it uses and never lists, and things listed twice. */
export function walkGameProblems(game: WalkGame): readonly WalkGameProblem[] {
  const out: WalkGameProblem[] = [];
  const { levels = {}, parts = {}, places = {}, aisles = [] } = game.bindings;
  const objectives = game.objectives ?? [];
  const known = {
    level: new Set(Object.keys(levels)),
    part: new Set(Object.keys(parts)),
    place: new Set(Object.keys(places)),
    role: new Set(game.roles.map((r) => r.id)),
    counter: new Set([WALK_SCORE, ...(game.counters ?? []).map((c) => c.id)]),
    objective: new Set(objectives.map((o) => o.id)),
  };
  const uses = (what: keyof typeof known, value: unknown, path: Path) => {
    if (typeof value === "string" && !known[what].has(value)) out.push({ path, message: what === "level" || what === "part" || what === "place" ? `"${value}" isn't in bindings.${what}s` : `the game has no ${what} "${value}"` });
  };
  const twice = (list: string, field: string, ids: readonly string[]) => {
    const seen = new Set<string>();
    ids.forEach((own, i) => {
      if (seen.has(own)) out.push({ path: [list, i, field], message: `"${own}" is used twice` });
      seen.add(own);
    });
  };
  twice("roles", "id", game.roles.map((r) => r.id));
  twice("objectives", "id", objectives.map((o) => o.id));
  twice("penalties", "id", (game.penalties ?? []).map((p) => p.id));
  twice("rules", "id", (game.rules ?? []).map((r) => r.id));
  twice("items", "part", (game.items ?? []).map((i) => i.part));
  twice("counters", "id", [...(game.counters ?? []).map((c) => c.id)]);
  (game.counters ?? []).forEach((c, i) => {
    if (c.id === WALK_SCORE) out.push({ path: ["counters", i, "id"], message: `every game already counts "${WALK_SCORE}"` });
  });

  const measured = (at: { readonly level?: string; readonly part?: string }, path: Path) => {
    uses("level", at.level, [...path, "level"]);
    uses("part", at.part, [...path, "part"]);
    if (at.level !== undefined && at.part !== undefined) out.push({ path, message: "measure it from a level or from a part, not both" });
  };
  for (const [own, place] of Object.entries(places)) if (place) measured(place, ["bindings", "places", own]);
  aisles.forEach((a, i) => measured(a, ["bindings", "aisles", i]));
  if (aisles.reduce((n, a) => n + a.points.length, 0) > WALK_GAME_MAX_AISLE_POINTS) out.push({ path: ["bindings", "aisles"], message: `at most ${WALK_GAME_MAX_AISLE_POINTS} points in all` });

  const items = new Set((game.items ?? []).map((i) => i.part));
  game.roles.forEach((r, i) => {
    uses("place", r.start, ["roles", i, "start"]);
    r.chases?.roles?.forEach((who, n) => {
      uses("role", who, ["roles", i, "chases", "roles", n]);
      if (who === r.id) out.push({ path: ["roles", i, "chases", "roles", n], message: `"${who}" can't chase itself` });
    });
    r.chases?.avoids?.forEach((place, n) => uses("place", place, ["roles", i, "chases", "avoids", n]));
    if (r.away && r.npc !== true) out.push({ path: ["roles", i, "away"], message: "only a role with npc: true can start away: a person has to be somewhere" });
    if (r.npc && r.many !== undefined) out.push({ path: ["roles", i, "many"], message: `"${r.id}" is always an NPC, so nobody can play it. Leave out npc or many` });
    (r.does ?? []).forEach((b, n) => {
      if (!isWalkMove(b)) return;
      if (b.kind === "patrol") b.places.forEach((p, k) => uses("place", p, ["roles", i, "does", n, "places", k]));
      if (b.kind === "follow" || b.kind === "lead") uses("role", b.role, ["roles", i, "does", n, "role"]);
      if (b.kind === "drop") uses("place", b.place, ["roles", i, "does", n, "place"]);
      if (b.kind === "use" || b.kind === "pick") uses("part", b.part, ["roles", i, "does", n, "part"]);
      if (b.kind === "pick" && known.part.has(b.part) && !items.has(b.part)) out.push({ path: ["roles", i, "does", n, "part"], message: `"${b.part}" isn't one of the game's items` });
    });
  });
  (game.items ?? []).forEach((item, i) => {
    uses("part", item.part, ["items", i, "part"]);
    uses("place", item.at, ["items", i, "at"]);
    if (item.toss) uses("place", item.toss.target, ["items", i, "toss", "target"]);
  });
  const earlier = new Set<string>();
  objectives.forEach((o, i) => {
    const path = ["objectives", i];
    uses("role", o.role, [...path, "role"]);
    if (o.latePoints !== undefined && o.withinSeconds === undefined) out.push({ path: [...path, "latePoints"], message: "needs withinSeconds: nothing is late without a time" });
    (o.after ?? []).forEach((before, n) => {
      if (!earlier.has(before)) out.push({ path: [...path, "after", n], message: `"${before}" isn't an objective earlier in the list` });
    });
    earlier.add(o.id);
    if (!isKnownObjective(o)) return;
    uses("place", o.at, [...path, "at"]);
    if (o.kind === "use" || o.kind === "bring") uses("part", o.part, [...path, "part"]);
    if (o.kind === "bring" && known.part.has(o.part) && !items.has(o.part)) out.push({ path: [...path, "part"], message: `"${o.part}" isn't one of the game's items` });
  });
  (game.penalties ?? []).forEach((p, i) => uses("role", p.role, ["penalties", i, "role"]));
  (game.locks ?? []).forEach((l, i) => uses("part", l.part, ["locks", i, "part"]));
  twice("ways", "id", (game.ways ?? []).map((w) => w.id));
  twice("stops", "id", (game.stops ?? []).map((s) => s.id));
  (game.ways ?? []).forEach((w, i) => w.objectives.forEach((o, n) => uses("objective", o, ["ways", i, "objectives", n])));
  (game.stops ?? []).forEach((s, i) => {
    uses("part", s.part, ["stops", i, "part"]);
    (s.objectives ?? []).forEach((o, n) => uses("objective", o, ["stops", i, "objectives", n]));
  });
  (game.hides ?? []).forEach((h, i) => uses("place", h.place, ["hides", i, "place"]));

  for (const { use, word, path } of wordsOf(game)) {
    if (!isKnownWord(use, word)) continue;
    // A field with one of these names means the same in every word.
    for (const what of ["part", "place", "role", "counter", "objective"] as const) {
      if (walkWordFields(use, word.kind)?.includes(what)) uses(what, (word as Readonly<Record<string, unknown>>)[what], [...path, what]);
    }
    if ((word.kind === "pick" || word.kind === "drop" || word.kind === "dribble" || word.kind === "catch" || word.kind === "turnover" || word.kind === "through" || word.kind === "miss" || word.kind === "holds") && known.part.has(word.part) && !items.has(word.part)) out.push({ path: [...path, "part"], message: `"${word.part}" isn't one of the game's items` });
    if (word.kind === "counter") {
      if (word.atLeast === undefined && word.atMost === undefined) out.push({ path, message: "say atLeast, atMost or both" });
      else if ((word.atLeast ?? -Infinity) > (word.atMost ?? Infinity)) out.push({ path, message: "atLeast is above atMost" });
    }
    if (word.kind === "near") {
      uses("role", word.other, [...path, "other"]);
      if (word.role === word.other && (game.roles.find((r) => r.id === word.other)?.many ?? 1) === 1) out.push({ path: [...path, "other"], message: `"${word.other}" is always near itself` });
    }
    if (word.kind === "move") {
      uses("role", word.before, [...path, "before"]);
      if ((word.place === undefined) === (word.before === undefined)) out.push({ path, message: "say place or before" });
    }
    if (word.kind === "away" && known.role.has(word.role) && game.roles.find((r) => r.id === word.role)?.npc !== true) out.push({ path: [...path, "role"], message: `"${word.role}" can be played by a person, who can't be taken away. Give the role npc: true` });
    if (word.kind === "gentle" && path[0] !== "rules") out.push({ path, message: "only a rule can ask this: everyone plays the same round, and each person chooses for themselves" });
    if (word.kind === "count" && (word.by === undefined) === (word.to === undefined)) out.push({ path, message: "say by or to" });
    if (word.kind === "timer" && word.every && word.seconds < WALK_TIMER_MIN_SECONDS) out.push({ path: [...path, "seconds"], message: "a timer that repeats waits at least 1 second" });
  }
  (game.rules ?? []).forEach((rule, i) => {
    if (!(rule.if ?? []).some((cond) => cond.kind === "gentle")) return;
    rule.do.forEach((act, n) => {
      if (!walkOnlyShows(act, game)) out.push({ path: ["rules", i, "do", n], message: `a rule that asks "gentle" can only say, sound, look, or move an NPC that starts away and chases nobody: everyone plays the same round, so one person's choice can't change it. Put this in a rule of its own` });
    });
  });
  // Everyone in a round holds all of it, so it has to be small enough to send.
  const size = walkStateSize(game);
  if (size.bytes > WALK_STATE_MAX_BYTES || size.entries > WALK_STATE_MAX_ENTRIES) {
    out.push({ path: [], message: `too much for everyone in it to keep up with: a round could take ${Math.ceil(size.bytes / 1024)} KB in ${size.entries} pieces, and the most is ${WALK_STATE_MAX_BYTES / 1024} KB in ${WALK_STATE_MAX_ENTRIES}. Most of it is ${size.most}: have fewer of those, or a smaller \`many\`` });
  }
  return out;
}

export const walkGameSchema: z.ZodType<WalkGame> = walkGameShape.superRefine((game, ctx) => {
  if (JSON.stringify(game).length > WALK_GAME_MAX_CHARS) ctx.addIssue({ code: "custom", message: `at most ${WALK_GAME_MAX_CHARS} characters of JSON` });
  for (const { path, message } of walkGameProblems(game)) ctx.addIssue({ code: "custom", path: [...path], message });
});
