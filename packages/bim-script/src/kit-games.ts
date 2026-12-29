import {
  avatarOf,
  bindWalkGame,
  carryRefusal,
  carryRefusalText,
  CARRY_TRIGGER,
  builtinPartType,
  builtinPartTypes,
  elementsOfKind,
  simulateWalkGame,
  effectLinksOf,
  forkLoadOf,
  leanAgainst,
  leanOf,
  leanProblemText,
  partInteractions,
  tripsFor,
  unitSystemOf,
  walkCarriesSchema,
  walkCarryLoadShape,
  usableKinds,
  usablesOf,
  WALK_GAME_MAX_SECONDS,
  WALK_MOVES,
  WALK_WORDS,
  WalkGamePlay,
  walkGameSchema,
  walkMoveFields,
  walkWordFields,
  type ModelState,
  type PartTypeDefinition,
  type View3dCamera,
  type ViewAtmosphere,
  type ViewElement,
  type WalkBindings,
  type WalkCarryLoad,
  type WalkGame,
  type WalkGameSimulation,
  type WalkHearing,
  type WalkPlace,
  WALK_STOP_MAX_ELEMENTS,
} from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { z } from "zod";
import { ScriptRunError, type ScriptContext } from "./context";
import type { PlacedPart } from "./kit-building";
import { findsOfGame, gameFromFindings, type FindingGame, type FindingGameSpec, type GameCheckSpec, type GameFindStatus } from "./kit-finding-games";
import { serviceCall, type ServiceCall, type ServiceCallSpec } from "./kit-service-call";
import { levelOf } from "./levels";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onWorking } from "./working";

/** A name in the game's `parts`, a placed part, or a placed element's id. */
export type GamePart = string | PlacedPart;

/** How far sound carries to whoever stands there: voices in a meeting, when they fade with distance, and the game's own sounds. Voices never fade out altogether. */
export interface GameHearing {
  /** This close, it is at full volume. Default 3 m; 0.5 to 100 m. */
  readonly fullWithin?: Measure;
  /** From here on, voices are at their quietest and the game's sounds are gone. More than `fullWithin`. Default 30 m; 1 to 500 m. */
  readonly faintFrom?: Measure;
}

/** A place on a floor, and how much of it counts as there. */
export interface GamePlace {
  readonly x: Measure;
  readonly y: Measure;
  /** Above the floor. */
  readonly z?: Measure;
  /** Default: the game's level. */
  readonly level?: string;
  /** Measure from this part instead, turning with it. */
  readonly part?: GamePart;
  /** How near counts as there. Default 800 mm. */
  readonly radius?: Measure;
  /** A rectangle about the point instead of a circle. */
  readonly size?: { readonly x: Measure; readonly y: Measure };
  /** The way a person put here faces and a rectangle turns, counterclockwise from east. */
  readonly turnDeg?: number;
  /** For whoever stands here, in place of the game's. Where two overlap, the smaller place's holds. */
  readonly hearing?: GameHearing;
}

/** A name in the game's `places`, or a place. */
export type GameAt = string | GamePlace;

/** An add-on's own kind, `<pack>.<name>`, with its own fields. */
export interface GameAddedWord {
  readonly kind: `${string}.${string}`;
  readonly [field: string]: unknown;
}

/** What sets a rule off. A role left out: anyone. */
export type GameWhen =
  | { readonly kind: "begin" }
  /** Someone used a part by hand. `state`: only when that left it there. */
  | { readonly kind: "used"; readonly part: GamePart; readonly interaction?: string; readonly state?: string; readonly role?: string }
  /** A part went to a state, whatever sent it there. */
  | { readonly kind: "state"; readonly part: GamePart; readonly interaction: string; readonly state: string }
  /** A dial (a thermostat, a dimmer) was turned to a value in the range, whatever turned it. */
  | { readonly kind: "reading"; readonly part: GamePart; readonly interaction: string; readonly atLeast?: number; readonly atMost?: number }
  | { readonly kind: "enter"; readonly place: GameAt; readonly role?: string }
  | { readonly kind: "leave"; readonly place: GameAt; readonly role?: string }
  /** This long after the start. `every`: and again each time that long has passed. */
  | { readonly kind: "timer"; readonly seconds: number; readonly every?: boolean }
  /** A counter came into the range. `score` is one. */
  | { readonly kind: "counter"; readonly counter: string; readonly atLeast?: number; readonly atMost?: number }
  | { readonly kind: "pick"; readonly part: GamePart; readonly role?: string }
  | { readonly kind: "dribble"; readonly part: GamePart; readonly role?: string }
  | { readonly kind: "catch"; readonly part: GamePart; readonly role?: string }
  | { readonly kind: "turnover"; readonly part: GamePart; readonly role?: string }
  | { readonly kind: "through"; readonly part: GamePart; readonly role?: string }
  | { readonly kind: "miss"; readonly part: GamePart; readonly role?: string }
  | { readonly kind: "drop"; readonly part: GamePart; readonly role?: string; readonly place?: GameAt }
  | { readonly kind: "done"; readonly objective: string }
  /** `role` came `within` this of the role `other` (default 1.2 m). `sees`: and `other` can see them. Again only once they have parted. */
  | { readonly kind: "near"; readonly other: string; readonly role?: string; readonly within?: Measure; readonly sees?: boolean }
  | GameAddedWord;

/** What must hold. `not` turns it round. A role left out: whoever set the rule off, or anyone when nobody did. */
export type GameIf =
  | { readonly kind: "counter"; readonly counter: string; readonly atLeast?: number; readonly atMost?: number; readonly not?: boolean }
  | { readonly kind: "state"; readonly part: GamePart; readonly interaction: string; readonly state: string; readonly not?: boolean }
  | { readonly kind: "reading"; readonly part: GamePart; readonly interaction: string; readonly atLeast?: number; readonly atMost?: number; readonly not?: boolean }
  | { readonly kind: "holds"; readonly part: GamePart; readonly role?: string; readonly not?: boolean }
  /** This role set the rule off. */
  | { readonly kind: "role"; readonly role: string; readonly not?: boolean }
  | { readonly kind: "inside"; readonly place: GameAt; readonly role?: string; readonly not?: boolean }
  | { readonly kind: "done"; readonly objective: string; readonly not?: boolean }
  /** `role` is `within` this of the role `other` now (default 1.2 m). */
  | { readonly kind: "near"; readonly other: string; readonly role?: string; readonly within?: Measure; readonly sees?: boolean; readonly not?: boolean }
  /**
   * For people who asked for a gentle game: nothing sudden, loud or flashing.
   * Everyone plays the same round and each chooses for themselves, so a rule
   * that asks this may only `say`, `sound`, `look`, or `move` an NPC that
   * starts away, and only those it is for see and hear it.
   */
  | { readonly kind: "gentle"; readonly not?: boolean }
  | GameAddedWord;

/** What happens. */
export type GameDo =
  /** Send a part to a state, or turn a dial `to` a value. Neither: on to its next. */
  | { readonly kind: "set"; readonly part: GamePart; readonly interaction: string; readonly state?: string; readonly to?: number }
  /** Add to a counter, or set it. `score` is one. */
  | { readonly kind: "count"; readonly counter: string; readonly by?: number; readonly to?: number }
  /** Words on the screen, or standing at a place. */
  | { readonly kind: "say"; readonly text: string; readonly seconds?: number; readonly place?: GameAt }
  /** chime, bell, click, buzzer, alarm, cheer, creak, thud, whoosh, heartbeat, music_box, or the https address of a sound. */
  | { readonly kind: "sound"; readonly sound: string; readonly place?: GameAt }
  /** Put someone somewhere else at once: at a `place`, or `before` a role, facing them, this far `ahead` (default 1.5 m) and never past a wall. A role left out: whoever set the rule off. */
  | { readonly kind: "move"; readonly place: GameAt; readonly role?: string }
  | { readonly kind: "move"; readonly before: string; readonly ahead?: Measure; readonly role?: string }
  /** Take an NPC out of the game until something moves it. Its role has `npc: true`. */
  | { readonly kind: "away"; readonly role: string }
  /** Change how the view is lit, for this play only. The model's view stays as it is. */
  | { readonly kind: "look"; readonly atmosphere: ViewAtmosphere }
  /** End the game. Lost, unless `won`. */
  | { readonly kind: "end"; readonly won?: boolean }
  | GameAddedWord;

/** What an NPC does with no objective to work on, one after another and then again: a way to move, or anything a rule can do. Not a part type's `behaviors` (PartBuilder.behavior): those say what the part itself is made for, in any walk. */
export type GameActivity =
  | { readonly kind: "patrol"; readonly places: readonly GameAt[] }
  /** Without `seconds`, for good. `near`: default 1.5 m. */
  | { readonly kind: "follow"; readonly role: string; readonly near?: Measure; readonly seconds?: number }
  /** Walk ahead through someone's objectives, as far as the first they haven't done. */
  | { readonly kind: "lead"; readonly role: string }
  | { readonly kind: "wait"; readonly seconds: number }
  /** Go to a part and use it by hand, as far as its locks allow. */
  | { readonly kind: "use"; readonly part: GamePart; readonly interaction: string; readonly state?: string }
  /** Go to an item and pick it up. */
  | { readonly kind: "pick"; readonly part: GamePart }
  /** Set down what they carry, here or at a place. */
  | { readonly kind: "drop"; readonly place?: GameAt }
  | GameDo;

/** Whom an NPC goes after. It leaves its round when it sees them, on or off the aisles, and goes back to it when it has lost them. */
export interface GameChaseSpec {
  /** Default: every role people can play. */
  readonly roles?: readonly string[];
  /** How far it sees. Default 12 m. Walls, shut doors and the game's `hides` keep people out of sight. */
  readonly sees?: Measure;
  /** How near it comes. Default 0.6 m. */
  readonly near?: Measure;
  /** Its pace while it is after someone. Default: the role's own. */
  readonly speedPerSecond?: Measure;
  /** How long it looks about where it last saw them. Default 4. */
  readonly lookSeconds?: number;
  /** Places it never goes into, such as a raised stage. It goes round them by the `aisles`, and leaves whoever is in one alone. */
  readonly avoids?: readonly GameAt[];
  /** It goes after someone only while these hold of them. */
  readonly if?: readonly GameIf[];
}

export interface GameRoleSpec {
  /** What the rest of the game calls it: letters, digits, `-` and `_`. */
  readonly id: string;
  readonly name: string;
  /** Where they begin. A person who takes the role is put there. */
  readonly start: GameAt;
  /** The part type they are drawn as: the id of one with an avatar, the model's own, a built-in, or a library type named in reads.partTypes. */
  readonly avatar?: string;
  /** How far its NPC walks in a second. Default 1.4 m. */
  readonly speedPerSecond?: Measure;
  /** Never played by a person. */
  readonly npc?: boolean;
  /** How many people can play it at once, up to 32. They share its objectives. Default 1. */
  readonly many?: number;
  readonly does?: readonly GameActivity[];
  /** Whom its NPC goes after. What happens when it reaches them is a rule's to say: `{ kind: "near", other: <this role>, sees: true }`. */
  readonly chases?: GameChaseSpec;
  /** Not in the game until a rule moves it in. Needs `npc: true`. */
  readonly away?: boolean;
}

export interface GameItemSpec {
  /** Aim with the camera and use the carried item to throw. All distances are lengths. */
  readonly toss?: {
    readonly target: GameAt;
    readonly radius: Measure;
    readonly release: Measure;
    /** Additional launch angle above the line of sight, allowing a player to see the target. */
    readonly loftDeg?: number;
    readonly speedPerSecond: Measure;
    readonly height: Measure;
    /** Clear radius of the horizontal opening. */
    readonly opening: Measure;
    readonly edge?: Measure;
    readonly bounce?: number;
    readonly returnSeconds?: number;
    /** Optional ball handling. Look down 18–55 degrees to bounce, level to pass, up to shoot.
     * NPC receivers can pass back after replySeconds. Follow is a right palm path relative to the eyes on a shot. */
    readonly handling?: {
      readonly passSpeedPerSecond: Measure; readonly reach: Measure; readonly pushPerSecond: Measure;
      readonly replySeconds?: number;
      readonly follow?: readonly { readonly seconds: number; readonly ahead: Measure; readonly below: Measure; readonly side: Measure }[];
    };
    /** Vertical rebound surface behind the opening. Direction from target, east = 0, north = 90. */
    readonly board?: { readonly directionDeg: number; readonly distance: Measure; readonly width: Measure; readonly bottom: Measure; readonly top: Measure };
  };
  readonly part: GamePart;
  /** What people read. Default: the part's mark. */
  readonly name?: string;
  /** Where people stand to pick it up. Default: at the part. */
  readonly at?: GameAt;
  /** While one person carries it, everyone counts as holding it. */
  readonly team?: boolean;
  /** Hands it takes, in a game with `carries`: 0 rides on a belt. Default: one for each place its type is carried by (PartBuilder.interaction, trigger "carry"), or else 1. */
  readonly hands?: number;
  /** What it weighs, in a game with `carries`. Default: what its type says (PartBuilder.load). Unknown, nobody finds it too heavy. */
  readonly kg?: number;
}
/** What one person carries at once. The rest takes another trip. */
export interface GameCarriesSpec {
  /** Default: 2. */
  readonly hands?: number;
  /** Everything together, in kilograms. Default: 23 (50 lb). */
  readonly kg?: number;
}

export interface GameStepSpec {
  readonly id: string;
  /** What to do, as the player reads it. */
  readonly label: string;
  readonly role: string;
  readonly points?: number;
  /** Objectives, any role's, to finish first. Each must be earlier in the list. */
  readonly after?: readonly string[];
  /** Done later than this after it opened, it counts as late. */
  readonly withinSeconds?: number;
  /** What being late costs. */
  readonly latePoints?: number;
}
export type GameObjectiveSpec =
  | (GameStepSpec & { readonly kind: "reach"; readonly at: GameAt })
  | (GameStepSpec & {
      readonly kind: "use";
      readonly part: GamePart;
      /** One of the part's interactions, by id. */
      readonly interaction: string;
      /** The state to leave it in, by name. Default: any use counts. */
      readonly state?: string;
      /** Where a person stands to use it. Default: at the part. */
      readonly at?: GameAt;
    })
  | (GameStepSpec & {
      readonly kind: "bring";
      /** One of the game's items. */
      readonly part: GamePart;
      readonly at: GameAt;
      /** Set down this far above the floor there. */
      readonly height?: Measure;
    })
  | (GameStepSpec & { readonly kind: "stay"; readonly at: GameAt; readonly seconds: number })
  /** Done when one of these happens and all of `if` hold. Only a person can do it. */
  | (GameStepSpec & { readonly kind: "event"; readonly when: GameWhen | readonly GameWhen[]; readonly if?: readonly GameIf[]; readonly at?: GameAt });

/** Costs points each time it happens. What an NPC does never counts. */
export interface GamePenaltySpec {
  readonly id: string;
  readonly label: string;
  readonly points: number;
  readonly role?: string;
  readonly when: GameWhen | readonly GameWhen[];
  readonly if?: readonly GameIf[];
}
/** A part that can be used by hand only while all of `if` hold. Rules still move it. */
export interface GameLockSpec {
  readonly part: GamePart;
  /** Default: anything the part does. */
  readonly interaction?: string;
  readonly if: readonly GameIf[];
  /** What someone it refuses reads. Default: Locked. */
  readonly say?: string;
}
/** Something the design is known to keep people from doing. Whoever tries it reads `say`, can't do it, and it is listed at the end. */
export interface GameStopSpec {
  /** Default: stop-1, stop-2, … */
  readonly id?: string;
  readonly part: GamePart;
  /** What about the part can't be used. Left out: it can't be picked up, or stood where it should. Something light enough to carry stays where it is when objectives names one that brings it. */
  readonly interaction?: string;
  /** One sentence, with its measurements. */
  readonly say: string;
  /** What is in the way. The game keeps the first 16 by name and counts the others. */
  readonly elementIds?: readonly string[];
  readonly needsMm?: number;
  readonly hasMm?: number;
  /** Objectives nobody can do because of it, by id. Those after them can't be done either. Another objective that uses the same thing, and that no stop names, still can. Left out: it stops everyone. */
  readonly objectives?: readonly string[];
  /** false: nobody could measure it, and `say` says why. It stops no one, and counts neither as passed nor as failed. */
  readonly checked?: boolean;
}
/** One of several ways to win: all of its objectives done is enough. */
export interface GameWaySpec {
  readonly id: string;
  readonly label: string;
  readonly objectives: readonly string[];
}
/** Somewhere nobody outside can see the people in it, while all of `if` hold: a cupboard while its door is shut. */
export interface GameHideSpec {
  readonly place: GameAt;
  readonly if?: readonly GameIf[];
}
export interface GameCounterSpec {
  readonly id: string;
  /** Shown while playing. Default: kept quiet. */
  readonly label?: string;
  readonly start?: number;
  /** Each person has their own. Default: one for everybody. */
  readonly each?: boolean;
}
/** When any of `when` happens and all of `if` hold, do each of `do` in order. */
export interface GameRuleSpec {
  /** Default: rule-1, rule-2, … */
  readonly id?: string;
  readonly when: GameWhen | readonly GameWhen[];
  readonly if?: readonly GameIf[];
  readonly do: GameDo | readonly GameDo[];
  /** Wait this long first. `if` is read when the wait is over. */
  readonly afterSeconds?: number;
  /** Only this many times in a play. */
  readonly times?: number;
}

export interface GameSpec {
  /** The 3D view that holds the game. Saving to a view that exists replaces its game and keeps its camera. */
  readonly id?: string;
  /** The view's name. */
  readonly name: string;
  /** What players read. Default: the view's name. */
  readonly title?: string;
  readonly intro?: string;
  /** The level places are on when they don't say. */
  readonly level: string;
  /** Names for parts, to use anywhere the game says a part, and to fill in again in another project. */
  readonly parts?: Readonly<Record<string, string | PlacedPart>>;
  /** Names for places. */
  readonly places?: Readonly<Record<string, GamePlace>>;
  readonly timeLimitSeconds?: number;
  /** Each role's objectives open one at a time, in list order. */
  readonly ordered?: boolean;
  /** Added for every whole second left on the clock when it is won. */
  readonly pointsPerSecondLeft?: number;
  /** How far voices and the game's sounds carry. Default: voices as people talking in a building, and sounds 40 m. */
  readonly hearing?: GameHearing;
  readonly counters?: readonly GameCounterSpec[];
  /** Each person has a score of their own. Default: one score for everybody. */
  readonly scoreEach?: boolean;
  readonly roles: readonly GameRoleSpec[];
  readonly items?: readonly GameItemSpec[];
  /** People hold as many items as their hands and strength allow. `{}` is two hands and 23 kg. Default: one item at a time, whatever it is. */
  readonly carries?: GameCarriesSpec;
  /** When all are done the game is won. */
  readonly objectives?: readonly GameObjectiveSpec[];
  /** Several ways to win it. The end of the game compares the ones people tried. */
  readonly ways?: readonly GameWaySpec[];
  /** What the design is known to keep people from doing, such as what checks.uses says of a cover. The game is lost when every way is stopped and nothing is left to try. */
  readonly stops?: readonly GameStopSpec[];
  readonly penalties?: readonly GamePenaltySpec[];
  readonly locks?: readonly GameLockSpec[];
  readonly hides?: readonly GameHideSpec[];
  readonly rules?: readonly GameRuleSpec[];
  /** Lines NPCs walk along, joined where they meet or cross. Default: straight from place to place, through anything between. */
  readonly aisles?: readonly (readonly GamePlace[])[];
}

/** `games.reuse`: a game from anywhere, with its names filled in for this model. */
export interface GameReuseSpec {
  readonly id?: string;
  readonly name: string;
  /** What `games.data` returned. */
  readonly game: WalkGame;
  /** A level for each of the game's level names. */
  readonly levels?: Readonly<Record<string, string>>;
  readonly parts?: Readonly<Record<string, string | PlacedPart>>;
  readonly places?: Readonly<Record<string, GamePlace>>;
}

export interface GameTripsThing {
  /** Default: the part's mark. */
  readonly name?: string;
  /** A placed part, whose type may say what it takes to carry. */
  readonly part?: string | PlacedPart;
  readonly hands?: number;
  readonly kg?: number;
}
/** `games.trips`: what one person has to bring. */
export interface GameTripsSpec {
  readonly things: readonly GameTripsThing[];
  readonly carries?: GameCarriesSpec;
}
export interface GameTripsAnswer {
  /** The names of what goes on each trip. */
  readonly trips: readonly (readonly string[])[];
  /** What one person can't carry at all, and why. */
  readonly never: readonly { readonly name: string; readonly says: string }[];
  /** Nobody has said what these weigh, so they count as nothing. */
  readonly weightUnknown: readonly string[];
}

/** `games.lean`: a long part stood against an edge. */
export interface GameLeanSpec {
  /** A placed part whose type leans (PartBuilder.leans). */
  readonly part: string | PlacedPart;
  /** How far up the edge is from where its foot stands. */
  readonly rise: Measure;
  /** Free floor out from the edge. Default: enough. */
  readonly room?: Measure;
}
export interface GameLeanAnswer {
  /** It gets someone up there. */
  readonly reaches: boolean;
  /** How far out its foot stands, and how far past the edge its top comes. */
  readonly footMm: number;
  readonly pastMm: number;
  /** What is wrong, with both numbers. */
  readonly problems: readonly { readonly why: "short" | "room"; readonly needsMm: number; readonly hasMm: number; readonly says: string }[];
}

export interface GameInfo {
  /** The 3D view's id. */
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly timeLimitSeconds?: number;
  readonly roles: readonly { readonly id: string; readonly name: string }[];
  readonly objectives: readonly { readonly id: string; readonly label: string; readonly role: string; readonly kind: string }[];
  readonly rules: readonly string[];
  /** The game's names with nothing behind them, in this model or in what the script reads. What needs them never happens. */
  readonly missing: readonly string[];
}

const GAME_OPTIONS = knownOptionKeys<GameSpec>({
  id: true, name: true, title: true, intro: true, level: true, parts: true, places: true, timeLimitSeconds: true, ordered: true,
  pointsPerSecondLeft: true, hearing: true, counters: true, scoreEach: true, roles: true, items: true, carries: true, objectives: true, ways: true, stops: true, penalties: true, locks: true, hides: true, rules: true, aisles: true,
});
const REUSE_OPTIONS = knownOptionKeys<GameReuseSpec>({ id: true, name: true, game: true, levels: true, parts: true, places: true });
const ROLE_OPTIONS = knownOptionKeys<GameRoleSpec>({ id: true, name: true, start: true, avatar: true, speedPerSecond: true, npc: true, many: true, does: true, chases: true, away: true });
const CHASE_OPTIONS = knownOptionKeys<GameChaseSpec>({ roles: true, sees: true, near: true, speedPerSecond: true, lookSeconds: true, avoids: true, if: true });
const HIDE_OPTIONS = knownOptionKeys<GameHideSpec>({ place: true, if: true });
const ITEM_OPTIONS = knownOptionKeys<GameItemSpec>({ toss: true, part: true, name: true, at: true, team: true, hands: true, kg: true });
const CARRIES_OPTIONS = knownOptionKeys<GameCarriesSpec>({ hands: true, kg: true });
const TRIPS_OPTIONS = knownOptionKeys<GameTripsSpec>({ things: true, carries: true });
const LEAN_OPTIONS = knownOptionKeys<GameLeanSpec>({ part: true, rise: true, room: true });
const THING_OPTIONS = knownOptionKeys<GameTripsThing>({ name: true, part: true, hands: true, kg: true });
const PLACE_OPTIONS = knownOptionKeys<GamePlace>({ x: true, y: true, z: true, level: true, part: true, radius: true, size: true, turnDeg: true, hearing: true });
const HEARING_OPTIONS = knownOptionKeys<GameHearing>({ fullWithin: true, faintFrom: true });
const PENALTY_OPTIONS = knownOptionKeys<GamePenaltySpec>({ id: true, label: true, points: true, role: true, when: true, if: true });
const LOCK_OPTIONS = knownOptionKeys<GameLockSpec>({ part: true, interaction: true, if: true, say: true });
const STOP_OPTIONS = knownOptionKeys<GameStopSpec>({ id: true, part: true, interaction: true, say: true, elementIds: true, needsMm: true, hasMm: true, objectives: true, checked: true });
const WAY_OPTIONS = knownOptionKeys<GameWaySpec>({ id: true, label: true, objectives: true });
const COUNTER_OPTIONS = knownOptionKeys<GameCounterSpec>({ id: true, label: true, start: true, each: true });
const RULE_OPTIONS = knownOptionKeys<GameRuleSpec>({ id: true, when: true, if: true, do: true, afterSeconds: true, times: true });
const STEP = ["id", "label", "role", "points", "after", "withinSeconds", "latePoints", "kind", "at"];
const OBJECTIVE_OPTIONS = {
  reach: new Set(STEP),
  use: new Set([...STEP, "part", "interaction", "state"]),
  bring: new Set([...STEP, "part", "height"]),
  stay: new Set([...STEP, "seconds"]),
  event: new Set([...STEP, "when", "if"]),
} satisfies Record<GameObjectiveSpec["kind"], ReadonlySet<string>>;

const EYE_MM = 1650;
const tripsSchema = z.looseObject({ carries: walkCarriesSchema, things: z.array(z.looseObject({ name: z.string().trim().min(1).max(64), ...walkCarryLoadShape })).max(200) });

function lengthMm(value: Measure, what: string): number {
  if (!value || typeof value !== "object" || value.kind !== "length") throw new ScriptRunError(`${what} must be a length, such as units.m(2) or units.ft(6).`);
  return Math.round(measureIn(value, "mm") * 1000) / 1000;
}

function listOf<T>(value: readonly T[] | undefined, what: string): readonly T[] {
  if (value === undefined) return [];
  // `isArray` turns a readonly list into any[], so keep the one that still knows its type.
  const list: readonly T[] = value;
  if (!Array.isArray(value)) throw new ScriptRunError(`${what} must be a list.`);
  return list;
}

function sentence(where: string, issue: { readonly path: readonly PropertyKey[]; readonly message: string }): string {
  const path = issue.path.map((p) => (typeof p === "number" ? `[${p}]` : `.${String(p)}`)).join("").replace(/^\./, "");
  return `${where}${path ? ` ${path}` : ""}: ${issue.message}.`;
}

/** Leave out what a script didn't say: a saved view holds no undefined values. */
function said<T extends object>(fields: T): T {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as T;
}

/** A game as it will be saved, or what is wrong with it in words. */
function checked(caller: string, game: unknown): WalkGame {
  const parsed = walkGameSchema.safeParse(game);
  if (!parsed.success) throw new ScriptRunError(parsed.error.issues.slice(0, 5).map((issue) => sentence(caller, issue)).join(" "));
  return parsed.data;
}

/** A name for something a script didn't name: its words, as a game writes names. */
function slug(words: string): string {
  const out = words.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "").slice(0, 34);
  return out || "it";
}

function hearing(given: GameHearing | undefined, what: string): WalkHearing | undefined {
  if (given === undefined) return undefined;
  assertKnownOptions(given, HEARING_OPTIONS, what);
  const { fullWithin, faintFrom } = given;
  return said({ fullWithinMm: fullWithin && lengthMm(fullWithin, `${what} fullWithin`), faintFromMm: faintFrom && lengthMm(faintFrom, `${what} faintFrom`) });
}

function typeOf(model: ModelState, id: string | null | undefined): PartTypeDefinition | undefined {
  const el = model.elements[id ?? ""];
  const type = el?.kind === "part" ? model.elements[el.typeId] : undefined;
  return type?.kind === "part_type" ? type.definition : undefined;
}

/** What something takes to carry: as the script says, or else its type. */
function loadOf(model: ModelState, id: string | null | undefined, { hands, kg }: WalkCarryLoad): { readonly hands?: number | undefined; readonly kg?: number | undefined } {
  const definition = typeOf(model, id);
  const grips = definition ? partInteractions(definition).filter(({ trigger, grip }) => trigger === CARRY_TRIGGER && grip).length : 0;
  return { hands: hands ?? (grips > 1 ? 2 : undefined), kg: kg ?? (definition && forkLoadOf(definition)?.massKg) };
}

type Table<T> = Record<string, T | null>;
interface Tables {
  readonly levels: Table<string>;
  readonly parts: Table<string>;
  readonly places: Table<WalkPlace>;
}

/** What a script says about a game, read against the model it runs on. Everything it mentions gets a name in the game's own tables. */
class GameReader {
  readonly libraryAvatars = new Map<string, PartTypeDefinition>();
  readonly tables: Tables;

  constructor(private readonly ctx: ScriptContext, private readonly model: ModelState, private readonly caller: string, private readonly level: string | null, from: WalkBindings = {}, private readonly partRefs: "names-or-ids" | "ids" = "names-or-ids") {
    this.tables = { levels: { ...from.levels }, parts: { ...from.parts }, places: { ...from.places } };
  }

  /** The name this already has, or a new one like `wanted`. */
  private named<T>(table: Table<T>, value: T, wanted: string): string {
    const same = JSON.stringify(value);
    const known = Object.entries(table).find(([, other]) => JSON.stringify(other) === same);
    if (known) return known[0];
    const base = slug(wanted);
    let name = base;
    for (let n = 2; Object.hasOwn(table, name); n++) name = `${base}-${n}`;
    table[name] = value;
    return name;
  }

  private floor(given: string | undefined, what: string): { readonly name: string; readonly elevationMm: number } {
    const wanted = given ?? this.level;
    if (wanted === null) throw new ScriptRunError(`${what}: say which level the place is on.`);
    const id = levelOf(this.ctx, wanted, `${what} level`);
    const level = this.model.elements[id];
    if (level?.kind !== "level") throw new ScriptRunError(`${this.caller} needs the level "${id}": add levels: true to the script's reads.`);
    return { name: this.named(this.tables.levels, level.id, level.name), elevationMm: level.elevationMm };
  }

  private spot(place: GamePlace, what: string): WalkPlace {
    if (!place || typeof place !== "object") throw new ScriptRunError(`${what} must be a place, such as { x: units.m(2), y: units.m(3) }, or a name in the game's places.`);
    assertKnownOptions(place, PLACE_OPTIONS, what);
    if (place.part !== undefined && place.level !== undefined) throw new ScriptRunError(`${what}: measure it from a level or from a part, not both.`);
    const { size } = place;
    return said({
      ...(place.part !== undefined ? { part: this.part(place.part, `${what} part`) } : { level: this.floor(place.level, what).name }),
      x: lengthMm(place.x, `${what} x`), y: lengthMm(place.y, `${what} y`), z: place.z && lengthMm(place.z, `${what} z`),
      radiusMm: place.radius && lengthMm(place.radius, `${what} radius`),
      sizeMm: size && { x: lengthMm(size.x, `${what} size x`), y: lengthMm(size.y, `${what} size y`) },
      turnDeg: place.turnDeg, hearing: hearing(place.hearing, `${what} hearing`),
    });
  }

  place(given: GameAt, what: string, wanted: string): string {
    if (typeof given !== "string") return this.named(this.tables.places, this.spot(given, what), wanted);
    if (Object.hasOwn(this.tables.places, given)) return given;
    throw new ScriptRunError(`${what}: the game names no place "${given}". Its places: ${Object.keys(this.tables.places).join(", ") || "none"}.`);
  }

  /** Something people can use or carry. */
  private thing(id: string | undefined, what: string): { readonly id: string; readonly mark?: string } {
    const el = id === undefined ? undefined : this.model.elements[id];
    if (!el) throw new ScriptRunError(`${what}: no placed part "${id}". Use a name from the game's parts or what equipment.place returned, or add it to the script's reads.`);
    if (el.kind !== "opening" && !usableKinds().has(el.kind)) throw new ScriptRunError(`${what}: "${id}" is a ${el.kind}, not a placed part or anything else people can use.`);
    return el as { readonly id: string; readonly mark?: string };
  }

  part(given: GamePart, what: string): string {
    if (this.partRefs === "names-or-ids" && typeof given === "string" && Object.hasOwn(this.tables.parts, given)) return given;
    const id = typeof given === "string" ? given : given?.id;
    const { id: known, mark } = this.thing(id, what);
    return this.named(this.tables.parts, known, mark || known);
  }

  /** The spec's own names, before anything uses them. */
  names(parts: GameSpec["parts"], places: GameSpec["places"], known?: WalkBindings): void {
    const ours = <T>(list: "parts" | "places", given: Readonly<Record<string, T>> | undefined, read: (name: string, value: T, what: string) => void) => {
      for (const [name, value] of Object.entries(given ?? {})) {
        const what = `${this.caller} ${list}.${name}`;
        if (known && !Object.hasOwn(known[list] ?? {}, name)) throw new ScriptRunError(`${what}: the game names nothing "${name}". Its ${list}: ${Object.keys(known[list] ?? {}).join(", ") || "none"}.`);
        read(name, value, what);
      }
    };
    ours("parts", parts, (name, value, what) => {
      const id = typeof value === "string" ? value : value?.id;
      this.tables.parts[name] = this.thing(id, what).id;
    });
    ours("places", places, (name, value, what) => { this.tables.places[name] = this.spot(value, what); });
  }

  /** Refuse an interaction or a state the part doesn't have. One on a name still to be filled in is taken on trust. */
  private interaction(part: string, interaction: unknown, state: unknown, what: string, dial = false): void {
    const el = this.model.elements[this.tables.parts[part] ?? ""];
    if (!el || typeof interaction !== "string") return;
    const { typeId, hostId } = el as { readonly typeId?: string; readonly hostId?: string };
    // Without its type, or the wall it is in, nothing says what it does.
    if ([typeId, hostId].some((id) => id !== undefined && !this.model.elements[id])) return;
    let all = usablesOf(this.model.elements, el.id);
    // A breaker or a wall switch has something to use because of what it is wired to.
    if (!all.some((i) => i.id === interaction)) all = effectLinksOf(this.model.elements).uses.usesOf(el.id);
    const found = all.find((i) => i.id === interaction);
    if (!found) {
      throw new ScriptRunError(all.length === 0
        ? `${what}: nothing on "${el.id}" can be used. ${el.kind === "part" ? "Give its type an interaction (PartBuilder.interaction)." : "use.list says what people can use."}`
        : `${what}: "${el.id}" has no interaction "${interaction}". It has: ${all.map((i) => i.id).join(", ")}.`);
    }
    const { level } = found;
    if (level && state !== undefined) throw new ScriptRunError(`${what}: "${interaction}" turns from ${level.min} to ${level.max}${level.unit ? ` ${level.unit}` : ""} and has no states. Wait for a reading, or set it "to" a number.`);
    if (!level && dial) throw new ScriptRunError(`${what}: "${interaction}" isn't a dial, so it has no reading. Its states: ${found.states?.map((s) => s.name).join(", ") || "none"}.`);
    const states = found.states ?? [];
    if (state !== undefined && !states.some((s) => s.name === state)) {
      throw new ScriptRunError(`${what}: "${interaction}" has no state "${String(state)}". It has: ${states.map((s) => s.name).join(", ") || "none"}.`);
    }
  }

  /** One word of a rule, with its parts and places by name. */
  word(use: "when" | "if" | "do" | "does", given: GameWhen | GameIf | GameDo | GameActivity, what: string): object {
    const kind: unknown = given?.kind;
    if (typeof kind !== "string") throw new ScriptRunError(`${what} must be an object with a kind, such as ${use === "when" ? '{ kind: "timer", seconds: 60 }' : use === "if" ? '{ kind: "holds", part: key }' : '{ kind: "say", text: "Lights out" }'}.`);
    const own = use === "does" ? walkMoveFields(kind) ?? walkWordFields("do", kind) : walkWordFields(use, kind);
    if (!own) {
      if (kind.includes(".")) return given;
      const all = use === "does" ? [...WALK_MOVES, ...Object.keys(WALK_WORDS.do)] : Object.keys(WALK_WORDS[use]);
      throw new ScriptRunError(`${what}: kind must be ${all.slice(0, -1).join(", ")} or ${all[all.length - 1] ?? ""}, or an add-on's.`);
    }
    assertKnownOptions(given, new Set(["kind", ...own.map((field) => field.replace(/Mm$/, ""))]), what);
    const { part, place, places, near, within, ahead, ...rest } = given as { readonly part?: GamePart; readonly place?: GameAt; readonly places?: readonly GameAt[]; readonly near?: Measure; readonly within?: Measure; readonly ahead?: Measure; readonly [field: string]: unknown };
    const name = part === undefined ? undefined : this.part(part, what);
    if (name !== undefined) this.interaction(name, rest.interaction, rest.state, what, kind === "reading" || rest.to !== undefined);
    return said({
      ...rest, part: name,
      place: place === undefined ? undefined : this.place(place, `${what} place`, kind),
      places: places && listOf(places, `${what} places`).map((p, i) => this.place(p, `${what} places[${i}]`, kind)),
      nearMm: near && lengthMm(near, `${what} near`),
      withinMm: within && lengthMm(within, `${what} within`),
      aheadMm: ahead && lengthMm(ahead, `${what} ahead`),
    });
  }

  words(use: "when" | "if" | "do" | "does", given: Parameters<GameReader["word"]>[1] | readonly Parameters<GameReader["word"]>[1][] | undefined, what: string): object[] | undefined {
    if (given === undefined) return undefined;
    const list = "kind" in given ? [given] : listOf(given, what);
    return list.map((word, i) => this.word(use, word, `${what}[${i}]`));
  }

  private objective(spec: GameObjectiveSpec, what: string): object {
    const allowed = spec && Object.hasOwn(OBJECTIVE_OPTIONS, spec.kind) ? OBJECTIVE_OPTIONS[spec.kind] : undefined;
    if (!allowed) throw new ScriptRunError(`${what}: kind must be reach, use, bring, stay or event.`);
    assertKnownOptions(spec, allowed, what);
    const at = spec.at === undefined ? undefined : this.place(spec.at, `${what} at`, spec.id);
    switch (spec.kind) {
      case "reach":
      case "stay": return said({ ...spec, at: at ?? this.place(spec.at, `${what} at`, spec.id) });
      case "event": return said({ ...spec, at, when: this.words("when", spec.when, `${what} when`), if: this.words("if", spec.if, `${what} if`) });
      case "bring": {
        const { height, ...rest } = spec;
        return said({ ...rest, part: this.part(spec.part, what), at: at ?? this.place(spec.at, `${what} at`, spec.id), heightMm: height && lengthMm(height, `${what} height`) });
      }
      case "use": {
        const part = this.part(spec.part, what);
        this.interaction(part, spec.interaction, spec.state, what);
        return said({ ...spec, part, at });
      }
    }
  }

  private avatar(id: string | undefined, what: string): string | undefined {
    if (id === undefined) return undefined;
    const type = this.model.elements[id];
    const known = type?.kind === "part_type" ? type.definition : builtinPartType(id)?.definition;
    const definition = known ?? (type ? undefined : this.ctx.model.libraryPart(id));
    if (definition && avatarOf(definition)) {
      if (!known) this.libraryAvatars.set(id, definition);
      return id;
    }
    throw new ScriptRunError(`${what} avatar: ${definition ? `"${id}" isn't made to be worn` : `no part type "${id}" here`}. The built-in ones: ${builtinPartTypes().filter((t) => avatarOf(t.definition)).map((t) => t.id).join(", ")}.`);
  }

  private chase({ sees, near, speedPerSecond, avoids, ...chase }: GameChaseSpec, what: string): object {
    assertKnownOptions({ sees, near, speedPerSecond, avoids, ...chase }, CHASE_OPTIONS, what);
    return said({
      ...chase, seesMm: sees && lengthMm(sees, `${what} sees`), nearMm: near && lengthMm(near, `${what} near`),
      speedMmPerSec: speedPerSecond && lengthMm(speedPerSecond, `${what} speedPerSecond`),
      avoids: avoids?.map((place, i) => this.place(place, `${what} avoids ${i + 1}`, `avoid-${i + 1}`)), if: this.words("if", chase.if, `${what} if`),
    });
  }

  private aisle(line: readonly GamePlace[], what: string): object {
    const points = listOf(line, what);
    const [first] = points;
    if (!first) throw new ScriptRunError(`${what} needs two places or more.`);
    const base = this.floor(first.level, `${what}[0]`);
    // A line up a stair names another level on the way: it is as far above the first as that floor is.
    return { level: base.name, points: points.map((p, i) => {
      const at = `${what}[${i}]`;
      assertKnownOptions(p, new Set(["x", "y", "z", "level"]), at);
      const z = this.floor(p.level, at).elevationMm - base.elevationMm + (p.z ? lengthMm(p.z, `${at} z`) : 0);
      return { x: lengthMm(p.x, `${at} x`), y: lengthMm(p.y, `${at} y`), ...(z !== 0 ? { z } : {}) };
    }) };
  }

  private carries(spec: GameCarriesSpec): object {
    assertKnownOptions(spec, CARRIES_OPTIONS, `${this.caller} carries`);
    return said({ ...spec });
  }

  game(spec: GameSpec, title: string): object {
    const each = <T extends object>(list: string, given: readonly T[] | undefined, options: ReadonlySet<string> | null, read: (row: T, what: string, i: number) => object) =>
      given && listOf(given, `${this.caller} ${list}`).map((row, i) => {
        const what = `${this.caller} ${list}[${i}]`;
        if (options) assertKnownOptions(row, options, what);
        return said(read(row, what, i));
      });
    this.names(spec.parts, spec.places);
    const body = {
      counters: each("counters", spec.counters, COUNTER_OPTIONS, (c) => c),
      items: each("items", spec.items, ITEM_OPTIONS, (item, what) => {
        const part = this.part(item.part, what);
        const el = this.model.elements[this.tables.parts[part] ?? ""];
        const t = item.toss;
        const board = t?.board;
        if (t) assertKnownOptions(t, new Set(["target", "radius", "release", "speedPerSecond", "loftDeg", "height", "opening", "edge", "bounce", "returnSeconds", "handling", "board"]), what + " toss");
        if (board) assertKnownOptions(board, new Set(["directionDeg", "distance", "width", "bottom", "top"]), what + " toss board");
        const h = t?.handling;
        if (h) assertKnownOptions(h, new Set(["passSpeedPerSecond", "reach", "pushPerSecond", "replySeconds", "follow"]), what + " handling");
        const handling = h && said({
          passSpeedMmPerSec: lengthMm(h.passSpeedPerSecond, what + " pass speed"),
          reachMm: lengthMm(h.reach, what + " reach"), pushMmPerSec: lengthMm(h.pushPerSecond, what + " push"),
          replySeconds: h.replySeconds,
          follow: h.follow?.map(p => {
            assertKnownOptions(p, new Set(["seconds", "ahead", "below", "side"]), what + " follow");
            return { seconds: p.seconds, aheadMm: lengthMm(p.ahead, what + " ahead"), belowMm: lengthMm(p.below, what + " below"), sideMm: lengthMm(p.side, what + " side") };
          }),
        });
        const toss = t && said({
          handling,
          target: this.place(t.target, what + " toss target", part + "-target"),
          radiusMm: lengthMm(t.radius, what + " radius"), releaseMm: lengthMm(t.release, what + " release"),
          speedMmPerSec: lengthMm(t.speedPerSecond, what + " speedPerSecond"), heightMm: lengthMm(t.height, what + " height"),
          openingMm: lengthMm(t.opening, what + " opening"), edgeMm: t.edge === undefined ? 10 : lengthMm(t.edge, what + " edge"),
          loftDeg: t.loftDeg, bounce: t.bounce ?? 0.7, returnSeconds: t.returnSeconds,
          board: board && { directionDeg: board.directionDeg, distanceMm: lengthMm(board.distance, what + " board distance"),
            widthMm: lengthMm(board.width, what + " board width"), bottomMm: lengthMm(board.bottom, what + " board bottom"), topMm: lengthMm(board.top, what + " board top") },
        });
        return { part, toss, name: item.name ?? (el?.kind === "part" && el.mark ? el.mark : part), at: item.at && this.place(item.at, `${what} at`, part), team: item.team, ...loadOf(this.model, this.tables.parts[part], item) };
      }),
      roles: each("roles", spec.roles, ROLE_OPTIONS, ({ speedPerSecond, ...role }, what) => ({
        ...role, start: this.place(role.start, `${what} start`, `${role.id}-start`), avatar: this.avatar(role.avatar, what),
        speedMmPerSec: speedPerSecond && lengthMm(speedPerSecond, `${what} speedPerSecond`), does: this.words("does", role.does, `${what} does`),
        chases: role.chases && this.chase(role.chases, `${what} chases`),
      })),
      objectives: each("objectives", spec.objectives, null, (o, what) => this.objective(o, what)),
      penalties: each("penalties", spec.penalties, PENALTY_OPTIONS, (p, what) => ({ ...p, when: this.words("when", p.when, `${what} when`), if: this.words("if", p.if, `${what} if`) })),
      locks: each("locks", spec.locks, LOCK_OPTIONS, (lock, what) => {
        const part = this.part(lock.part, what);
        this.interaction(part, lock.interaction, undefined, what);
        return { ...lock, part, if: this.words("if", lock.if, `${what} if`) };
      }),
      ways: each("ways", spec.ways, WAY_OPTIONS, (way) => way),
      stops: each("stops", spec.stops, STOP_OPTIONS, (stop, what, i) => {
        const part = this.part(stop.part, what);
        this.interaction(part, stop.interaction, undefined, what);
        const { elementIds, ...kept } = stop, more = (elementIds?.length ?? 0) - WALK_STOP_MAX_ELEMENTS;
        return { ...kept, id: stop.id ?? `stop-${i + 1}`, part, ...(elementIds ? { elementIds: elementIds.slice(0, WALK_STOP_MAX_ELEMENTS) } : {}), ...(more > 0 ? { elementsMore: more } : {}) };
      }),
      hides: each("hides", spec.hides, HIDE_OPTIONS, (hide, what, i) => ({ place: this.place(hide.place, `${what} place`, `hide-${i + 1}`), if: this.words("if", hide.if, `${what} if`) })),
      rules: each("rules", spec.rules, RULE_OPTIONS, (rule, what, i) => ({
        ...rule, id: rule.id ?? `rule-${i + 1}`, when: this.words("when", rule.when, `${what} when`), if: this.words("if", rule.if, `${what} if`), do: this.words("do", rule.do, `${what} do`),
      })),
    };
    const aisles = spec.aisles && listOf(spec.aisles, `${this.caller} aisles`).map((line, i) => this.aisle(line, `${this.caller} aisles[${i}]`));
    return said({
      version: 1, title, intro: spec.intro, timeLimitSeconds: spec.timeLimitSeconds, ordered: spec.ordered, pointsPerSecondLeft: spec.pointsPerSecondLeft, scoreEach: spec.scoreEach,
      carries: spec.carries && this.carries(spec.carries),
      hearing: hearing(spec.hearing, `${this.caller} hearing`),
      bindings: said({ ...this.tables, aisles }), ...body,
    });
  }
}

function gameView(model: ModelState, given: string, caller: string): ViewElement {
  const views = elementsOfKind(model.elements, "view").filter((v) => !v.deleted && v.props?.walkGame);
  const named = views.filter((v) => v.name.trim().toLowerCase() === given.trim().toLowerCase());
  const view = views.find((v) => v.id === given) ?? named[0];
  if (view && (view.id === given || named.length === 1)) return view;
  throw new ScriptRunError(named.length > 1
    ? `${caller}: ${named.length} views named "${given}" hold a game (${named.map((v) => v.id).join(", ")}). Give the view's id.`
    : `${caller}: no view "${given}" holds a game. The games: ${views.map((v) => v.name).join(", ") || "none"}.`);
}

function savedGame(model: ModelState, view: string, caller: string): WalkGame {
  const game = gameView(model, view, caller).props?.walkGame;
  if (!game) throw new ScriptRunError(`${caller}: "${view}" holds no game.`);
  return game;
}

/** Put a game on a 3D view, a new one unless `id` names one. */
function store(ctx: ScriptContext, caller: string, spec: { readonly id?: string; readonly name: string }, read: (model: ModelState, name: string) => WalkGame): string {
  const name = typeof spec.name === "string" ? spec.name.trim() : "";
  if (!name) throw new ScriptRunError(`${caller} needs a name.`);
  const { id, game, existing, camera } = onWorking(ctx, caller, (model) => {
    const wanted = spec.id?.trim();
    const there = wanted ? model.elements[wanted] : undefined;
    if (there && (there.kind !== "view" || there.viewType !== "three_d")) throw new ScriptRunError(`${caller}: "${wanted ?? ""}" is not a 3D view, so it can't hold a game. Pick another id.`);
    const saved = read(model, name);
    return { id: wanted, game: saved, existing: there?.kind === "view" && !there.deleted ? there : undefined, camera: startCamera(saved, model) };
  });
  if (existing) {
    if (existing.name !== name) ctx.edit({ type: "rename_view", viewId: existing.id, name });
    ctx.edit({ type: "set_view_properties", viewId: existing.id, props: { walkGame: game } });
    return existing.id;
  }
  const viewId = id || ctx.id("game");
  ctx.edit({
    type: "create_view", viewId, name, viewType: "three_d",
    props: { visualStyle: "realistic", projection: "perspective", detailLevel: "fine", cropView: false, showCropBox: false, walkGame: game },
  });
  if (camera) ctx.edit({ type: "set_3d_view_camera", viewId, camera, projection: "perspective" });
  return viewId;
}

/** A walk starts where the view looks from: the first role's start, facing the first thing it does. */
function startCamera(game: WalkGame, model: ModelState): View3dCamera | null {
  const bound = bindWalkGame(game, model.elements);
  const role = game.roles.find((r) => !r.npc) ?? game.roles[0];
  const start = role && bound.places.get(role.start);
  if (!role || !start) return null;
  const [first] = new WalkGamePlay(game, bound, { people: [role.id] }).marks(role.id);
  const { x, y, z } = start.at;
  const turn = ((start.faces ? start.turnDeg ?? 0 : 90) * Math.PI) / 180;
  const toFirst = first && !start.faces && Math.hypot(first.at.x - x, first.at.y - y) > 1;
  const target = toFirst ? { x: first.at.x, y: first.at.y } : { x: x + 1000 * Math.cos(turn), y: y + 1000 * Math.sin(turn) };
  return { eye: { x, y, z: z + EYE_MM }, target: { ...target, z: z + EYE_MM }, up: { x: 0, y: 0, z: 1 }, fovDeg: 60, orthoHeightMm: 3000 };
}

function saveGame(ctx: ScriptContext, spec: GameSpec, partRefs: "names-or-ids" | "ids"): string {
  const caller = "games.save";
  assertKnownOptions(spec, GAME_OPTIONS, caller);
  if (typeof spec.level !== "string") throw new ScriptRunError(`${caller} needs the level the game is on.`);
  return store(ctx, caller, spec, (model, name) => {
    const reader = new GameReader(ctx, model, caller, spec.level, {}, partRefs);
    const game = checked(caller, reader.game(spec, spec.title ?? name));
    // Roles have no placed instance to bring the library definition into the model.
    // Save only after validating every role, once per type, before writing the view.
    if (reader.libraryAvatars.size) {
      const types = Array.from(reader.libraryAvatars, ([typeId, definition]) => ({ typeId, definition }));
      ctx.edit({ type: "save_part_types", types });
    }
    return game;
  });
}

/** Games people play while walking through the model in 3D. The rules are data saved on a view: no script runs while someone plays. */
export const games = {
  /** Save a game on a 3D view. Returns the view's id. */
  save(ctx: ScriptContext, spec: GameSpec): string {
    return saveGame(ctx, spec, "names-or-ids");
  },

  /** A saved game as data, to look at, change, or hand to `games.reuse` in another project. */
  data(ctx: ScriptContext, view: string): WalkGame {
    return onWorking(ctx, "games.data", (model) => savedGame(model, view, "games.data"));
  },

  /** Save a game made somewhere else, with its names filled in for this model. A name left out keeps what it stood for if this model has it, and is otherwise left empty: `games.list` names those. */
  reuse(ctx: ScriptContext, spec: GameReuseSpec): string {
    const caller = "games.reuse";
    assertKnownOptions(spec, REUSE_OPTIONS, caller);
    const game = checked(`${caller} game`, spec.game);
    return store(ctx, caller, spec, (model) => {
      const { levels = {}, parts = {}, places = {} } = game.bindings;
      const here = (table: Table<string>) => Object.fromEntries(Object.entries(table).map(([name, id]) => [name, id !== null && model.elements[id] ? id : null]));
      const reader = new GameReader(ctx, model, caller, null, { levels: here(levels), parts: here(parts), places });
      for (const [name, level] of Object.entries(spec.levels ?? {})) {
        if (!Object.hasOwn(levels, name)) throw new ScriptRunError(`${caller} levels.${name}: the game names nothing "${name}". Its levels: ${Object.keys(levels).join(", ") || "none"}.`);
        reader.tables.levels[name] = levelOf(ctx, level, `${caller} levels.${name}`);
      }
      reader.names(spec.parts, spec.places, game.bindings);
      return checked(caller, { ...game, bindings: { ...game.bindings, ...reader.tables } });
    });
  },

  /**
   * Make a game from what the model's own checks find on a level: a stand by each finding a walking person can see and get to, and by a few things no finding names. Calling the right ones scores.
   * Run it again with the same name to bring the game up to date: what has been fixed drops out, new findings come in, and the rest keep their numbers.
   */
  fromFindings(ctx: ScriptContext, spec: FindingGameSpec): FindingGame {
    return gameFromFindings(ctx, spec, games.save);
  },

  /** What each number of a game made by `games.fromFindings` stands for now: its finding, or none once it is fixed. Pass the `check` the game was made with, if it had one. */
  finds(ctx: ScriptContext, view: string, check?: GameCheckSpec): readonly GameFindStatus[] {
    return findsOfGame(ctx, view, check);
  },

  /** The fewest trips one person needs to bring all of these. Nobody has to walk it. */
  trips(ctx: ScriptContext, spec: GameTripsSpec): GameTripsAnswer {
    const caller = "games.trips";
    assertKnownOptions(spec, TRIPS_OPTIONS, caller);
    const carries = spec.carries ?? {};
    assertKnownOptions(carries, CARRIES_OPTIONS, `${caller} carries`);
    return onWorking(ctx, caller, (model) => {
      const things = listOf(spec.things, `${caller} things`).map((thing, i) => {
        const what = `${caller} things[${i}]`;
        assertKnownOptions(thing, THING_OPTIONS, what);
        const id = typeof thing.part === "string" ? thing.part : thing.part?.id;
        const el = id === undefined ? undefined : model.elements[id];
        if (id !== undefined && el?.kind !== "part") throw new ScriptRunError(`${what}: no placed part "${id}". Use what equipment.place returned, or add it to the script's reads.`);
        const name = thing.name ?? (el?.kind === "part" ? el.mark || el.id : undefined);
        if (name === undefined) throw new ScriptRunError(`${what} needs a name or a part.`);
        return { name, ...said(loadOf(model, id, thing)) };
      });
      const read = tripsSchema.safeParse({ carries, things });
      if (!read.success) throw new ScriptRunError(read.error.issues.slice(0, 5).map((issue) => sentence(caller, issue)).join(" "));
      const { trips, never } = tripsFor(carries, things);
      const nameOf = (i: number) => things[i]?.name ?? "";
      return {
        trips: trips.map((trip) => trip.map(nameOf)),
        never: never.flatMap((i) => {
          const thing = things[i], refusal = thing && carryRefusal(carries, [], thing);
          return thing && refusal ? [{ name: thing.name, says: `${carryRefusalText(thing.name, refusal, unitSystemOf(model))}.` }] : [];
        }),
        weightUnknown: things.flatMap(({ name, kg }) => (kg === undefined ? [name] : [])),
      };
    });
  },

  /** Whether a long part gets someone up to an edge, before anyone carries it there. */
  lean(ctx: ScriptContext, spec: GameLeanSpec): GameLeanAnswer {
    const caller = "games.lean";
    assertKnownOptions(spec, LEAN_OPTIONS, caller);
    const riseMm = lengthMm(spec.rise, `${caller} rise`), roomMm = spec.room && lengthMm(spec.room, `${caller} room`);
    if (riseMm <= 0) throw new ScriptRunError(`${caller} rise must be more than zero.`);
    return onWorking(ctx, caller, (model) => {
      const id = typeof spec.part === "string" ? spec.part : spec.part.id;
      const el = model.elements[id], type = typeOf(model, id), lean = type && leanOf(type);
      if (el?.kind !== "part" || !type) throw new ScriptRunError(`${caller}: no placed part "${id}". Use what equipment.place returned, or add it to the script's reads.`);
      if (!lean) throw new ScriptRunError(`${caller}: "${el.mark || id}" doesn't lean. Give its type PartBuilder.leans.`);
      const { footMm, pastMm, problems } = leanAgainst(lean, { riseMm, ...(roomMm !== undefined ? { roomMm } : {}) });
      return { reaches: problems.length === 0, footMm, pastMm: pastMm ?? 0, problems: problems.map((p) => ({ ...p, says: `${leanProblemText(el.mark || type.typeName, p, unitSystemOf(model))}.` })) };
    });
  },

  /**
   * Make a game of someone coming to work on what is already designed: from their vehicle, with what one person can carry, in as many trips as it takes.
   * What the design keeps them from doing is measured first and comes back as a list to fix it from. Rerun the same game only after reviewing and explicitly cleaning up previously claimed props; no saved binding authorizes moving or deleting a physical part.
   */
  serviceCall(ctx: ScriptContext, spec: ServiceCallSpec): Promise<ServiceCall> {
    // A measured element id can also be the binding name of an earlier part.
    return serviceCall(ctx, spec, (context, game) => saveGame(context, game, "ids"));
  },

  /** The games saved in the model. */
  list(ctx: ScriptContext): readonly GameInfo[] {
    return onWorking(ctx, "games.list", (model) => elementsOfKind(model.elements, "view").flatMap((view) => {
      const game = view.deleted ? undefined : view.props?.walkGame;
      if (!game) return [];
      return [{
        id: view.id, name: view.name, title: game.title,
        ...(game.timeLimitSeconds !== undefined ? { timeLimitSeconds: game.timeLimitSeconds } : {}),
        roles: game.roles.map((r) => ({ id: r.id, name: r.name })),
        objectives: (game.objectives ?? []).map((o) => ({ id: o.id, label: o.label, role: o.role, kind: o.kind })),
        rules: (game.rules ?? []).map((r) => r.id),
        missing: bindWalkGame(game, model.elements).missing,
      }];
    }).sort((a, b) => a.name.localeCompare(b.name)));
  },

  /** Play a saved game through on the model's real parts: how long it took, what its rules did, and what never came about. */
  simulate(ctx: ScriptContext, view: string, options: { readonly maxSeconds?: number; readonly gentle?: boolean; readonly people?: Readonly<Record<string, readonly GameActivity[]>> } = {}): WalkGameSimulation {
    const caller = "games.simulate";
    assertKnownOptions(options, new Set(["maxSeconds", "gentle", "people"]), caller);
    const { maxSeconds = WALK_GAME_MAX_SECONDS, gentle = false } = options;
    if (!Number.isFinite(maxSeconds) || maxSeconds <= 0 || maxSeconds > WALK_GAME_MAX_SECONDS) throw new ScriptRunError(`${caller} maxSeconds must be more than 0 and at most ${WALK_GAME_MAX_SECONDS}.`);
    return onWorking(ctx, caller, (model) => {
      const game = savedGame(model, view, caller);
      if (!options.people) return simulateWalkGame(game, model.elements, { maxSeconds, gentle });
      const reader = new GameReader(ctx, model, caller, Object.values(game.bindings.levels ?? {}).find((id) => id !== null) ?? null, game.bindings);
      const roles = game.roles.map((role) => {
        const script = Object.hasOwn(options.people ?? {}, role.id) ? options.people?.[role.id] : undefined;
        return script ? { ...role, does: reader.words("does", script, `${caller} people.${role.id}`) } : role;
      });
      for (const id of Object.keys(options.people)) if (!game.roles.some((r) => r.id === id && !r.npc)) throw new ScriptRunError(`${caller} people: no role "${id}" for a person. The game has: ${game.roles.filter((r) => !r.npc).map((r) => r.id).join(", ") || "none"}.`);
      // Read as part of the game, so a person's list is held to the same rules as an NPC's.
      const read = checked(caller, { ...game, bindings: { ...game.bindings, ...reader.tables }, roles });
      const people = Object.fromEntries(read.roles.flatMap((r) => (Object.hasOwn(options.people ?? {}, r.id) ? [[r.id, r.does ?? []]] : [])));
      return simulateWalkGame(read, model.elements, { maxSeconds, gentle, people });
    });
  },
};
