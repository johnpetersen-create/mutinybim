import { EffectRun } from "../effects/run";
import { effectLinksOf } from "../effects/uses";
import { PartPlay, type PlayablePart, type UseEvent } from "../part-model/play";
import type { RunPoint } from "../routing/types";
import type { BimElement } from "../types";
import { mergeViewAtmosphere, type ViewAtmosphere } from "../view-atmosphere";
import { stopShort, WALK_REACH_MM, WalkAisles } from "./aisles";
import { crossedArea, inArea, WalkAreaIndex, type WalkArea } from "./areas";
import { bindWalkGame, type BoundWalkGame } from "./bind";
import { carryRefusal, type CarryRefusal, type WalkCarryLoad } from "./carry";
import { DEFAULT_WALK_CHASE_NEAR_MM, DEFAULT_WALK_LOOK_SECONDS, WalkChaser } from "./chase";
import {
  DEFAULT_NPC_SPEED_MM_PER_SEC, DEFAULT_WALK_FOLLOW_MM, isKnownObjective, isWalkMove, walkOnlyShows,
  type WalkActivity, type WalkChase, type WalkGame, type WalkGameObjective, type WalkGamePenalty, type WalkMove, type WalkRole,
  type WalkStop,
} from "./game";
import { WalkFlight, releaseFor, returnPassPitch, type FlightSample, type Release, type WalkThrow } from "./flight";
import { WalkNearWatch } from "./near";
import { walkCheckpointReached, walkDistanceMm } from "./place";
import { walkActions, walkHappened, walkHolds, WalkRules } from "./rules";
import { readWalkEntry, readWalkStateKey, walkStateKey, type WalkGameState, type WalkStateKind, type WalkStateOf, type WalkStateValue, WALK_TRAIL_PIECE } from "./round";
import { DEFAULT_WALK_SEES_MM, noticed } from "./sight";
import type { WalkHappening, WalkNow } from "./word-point";
import { DEFAULT_WALK_AHEAD_MM, DEFAULT_WALK_SAY_SECONDS, isKnownWord, isWalkSeatOf, WALK_GAME_MAX_SECONDS, walkRoleOf, WALK_SCORE, walkSeatName, type WalkDo, type WalkWhen } from "./words";

/** How near a person's feet are to a thing they can pick up. */
export const WALK_GAME_PICK_UP_MM = WALK_REACH_MM;
/** What someone reads at a lock that says nothing itself. */
export const WALK_LOCKED = "Locked";
/** An NPC stops this far from a part, or from where it sets something down. */
const NPC_REACH_MM = 600;
/** Farther than this in one step is a jump to another place, not walking. */
const JUMP_MM = 3000;
/** Slower than this is standing still. */
const STANDING_MM_PER_SEC = 100;
/** An NPC that was refused something tries again after this long. */
const TRY_AGAIN_SECONDS = 1;
/** The step `simulateWalkGame` takes. */
const SIMULATED_STEP_SECONDS = 0.1;
/** Who sees and meets whom is looked at this often at least, however slow the screen. */
const LOOK_AGAIN_SECONDS = 0.1;
/** How fast someone looking about turns. */
const LOOK_ABOUT_RAD_PER_SEC = 1.4;
/** In front of someone and nearer than they asked for, when a wall is in the way: shares of the distance to try. */
const AHEAD_SHARES = [1, 0.75, 0.5];
const MAX_LOG = 500;
/** Seconds too short to walk or wait in, left by adding decimals up. */
const NO_TIME = 1e-9;
/** Closer than this is there. Any more takes longer than `NO_TIME`, at any speed someone walks. */
const SLIVER_MM = 1e-3;
/** An NPC is told of again once it is this far from where the last word on it puts it, or turned this much. */
const ASTRAY_MM = 250;
const TURNED_DEG = 20;
/** Someone an NPC follows is told of again after this far. */
const CHASED_MM = 1000;
/** How long news of where someone stands may be from before a rule put them somewhere else. */
const HELD_SECONDS = 1;
/** What a role did so far is told this often. */
const STATS_SECONDS = 5;
/** A shared clock that is off by no more than this is brought round gently. */
const DRIFT_SECONDS = 0.5;
/** A counter stays exact and readable whatever a rule adds to it. */
const COUNTER_LIMIT = 1e9;

/** Which way a long thing leans, as someone faces who climbs it (0 along +x), and how steeply, from the floor. */
export interface WalkLeans {
  readonly turnDeg: number;
  readonly tiltDeg: number;
}
/** Where its foot goes, too. */
export interface WalkStands extends WalkLeans {
  readonly at: RunPoint;
}
/** People stand a thing up no further from themselves than this. */
export const WALK_STANDS_WITHIN_MM = 6000;

/** Where a person stands, as a host tells it. */
export interface WalkFoot extends RunPoint {
  /** Which way they look, in plan. Absent: the way they last walked. */
  readonly facing?: { readonly x: number; readonly y: number };
  /** They are off the floor, in a jump or a fall. */
  readonly air?: boolean;
}

/** Who gets to see or hear it. Left out: everyone. Everybody plays the same round, so each screen asks its own person (`walkIsFor`). */
export interface WalkForSome {
  /** Only for people who asked for a gentle game (true), or only for those who didn't. */
  readonly gentle?: boolean;
}

/** Whether something is for someone who asked for a gentle game, or didn't. */
export const walkIsFor = (it: object, gentle: boolean): boolean => !("gentle" in it) || it.gentle === undefined || it.gentle === gentle;

/** What a step did, for a host to show or a script to read. Parts are element ids. Text came from a saved game: draw it as text. */
export type WalkGameEffect =
  | { readonly type: "pick"; readonly role: string; readonly partId: string }
  /** `at` is where the thing stands now. */
  | { readonly type: "drop"; readonly role: string; readonly partId: string; readonly at: RunPoint; readonly spin?: FlightSample["spin"]; /** It leans from there on its foot. */ readonly leans?: WalkLeans }
  | { readonly type: "done"; readonly role: string; readonly objectiveId: string; readonly points: number; readonly late: boolean }
  /** `role` is null when nobody set it off. */
  | { readonly type: "penalty"; readonly role: string | null; readonly penaltyId: string; readonly points: number }
  /** `at`: at this place, for whoever is near. `role`: an NPC says it. Neither: to everyone. */
  | ({ readonly type: "say"; readonly text: string; readonly seconds: number; readonly at?: RunPoint; readonly role?: string } & WalkForSome)
  /** A sound the host makes by its name, or fetches from its https address. */
  | ({ readonly type: "sound"; readonly sound: string; readonly at?: RunPoint } & WalkForSome)
  /** Put this person here. `turnDeg`: facing this way, counterclockwise from east. NPCs are already there. */
  | ({ readonly type: "move"; readonly role: string; readonly at: RunPoint; readonly turnDeg?: number } & WalkForSome)
  /** This NPC is gone until it is moved again. */
  | ({ readonly type: "away"; readonly role: string } & WalkForSome)
  /** Everything the game has changed about how the view is lit so far, over what the view itself says. */
  | ({ readonly type: "look"; readonly atmosphere: ViewAtmosphere } & WalkForSome)
  | { readonly type: "finished"; readonly phase: "complete" | "lost" | "time_up" };

export interface WalkGameObjectiveStatus {
  readonly id: string;
  readonly role: string;
  readonly label: string;
  /** waiting: something before it isn't done. stopped: someone found it can't be, by one of the game's `stops`. */
  readonly state: "waiting" | "open" | "done" | "stopped";
  readonly late: boolean;
  /** How much of a `stay` is done, 0 to 1. */
  readonly progress: number;
  readonly openedAtSeconds: number | null;
  readonly doneAtSeconds: number | null;
  /** Why it can't be done as things stand, in words. */
  readonly stuck?: string;
}

/** What one role's play cost a person: the reason to run a game over a design. */
export interface WalkGameRoleReport {
  readonly id: string;
  readonly name: string;
  readonly npc: boolean;
  readonly walkedMm: number;
  readonly walkingSeconds: number;
  /** Time spent in a `stay`. */
  readonly workingSeconds: number;
  /** Time with no objective open. */
  readonly waitingSeconds: number;
  readonly done: number;
  readonly objectives: number;
}

export interface WalkGameStatus {
  readonly title: string;
  readonly phase: "playing" | "complete" | "lost" | "time_up";
  readonly score: number;
  readonly elapsedSeconds: number;
  /** Null without a time limit. */
  readonly secondsLeft: number | null;
  readonly objectives: readonly WalkGameObjectiveStatus[];
  readonly roles: readonly WalkGameRoleReport[];
  readonly penalties: readonly { readonly id: string; readonly label: string; readonly points: number; readonly times: number }[];
  /** In a game with several ways to win it, how each stands. */
  readonly ways?: readonly { readonly id: string; readonly label: string; readonly state: "open" | "done" | "stopped" }[];
  /** What the design is known to keep people from doing, and when someone found it. Null: nobody tried it. */
  readonly stops?: readonly (Omit<WalkStop, "objectives"> & { readonly foundAtSeconds: number | null })[];
  /** What each person carries, by who they are in the play. */
  readonly carrying: Readonly<Record<string, string>>;
  /** Each person's own score and counters, for a game that keeps them apart. */
  readonly each?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly counters: readonly { readonly id: string; readonly label?: string; readonly value: number }[];
  /** `stopped`: it kept setting itself off, so it was switched off for the rest of this play. */
  readonly rules: readonly { readonly id: string; readonly fired: number; readonly stopped: boolean }[];
  /** The game's names with nothing behind them in this model, in words. */
  readonly missing: readonly string[];
}

/** The parts of the model as a play moves them. `PartPlay` is one. */
export interface WalkGameParts {
  /** The state an interaction is in or on its way to, by name; null between states. */
  stateOf(partId: string, interactionId: string): string | null;
  /** What a dial is turned to; null for anything else. */
  readingOf(partId: string, interactionId: string): number | null;
  /** Send it to a state or a value, or on to its next. Null when it is on its way, otherwise why not, in words. `byHand`: as a person would. */
  send(partId: string, interactionId: string, to?: string | number, byHand?: boolean): string | null;
}

export interface WalkGamePlayOptions {
  /** The roles people play from the start, one for each person. NPCs play the rest, so none at all runs the whole game by itself. */
  readonly people?: readonly string[];
  /** Absent: no part moves. */
  readonly parts?: WalkGameParts;
  /** People carried out by a script, once through: what each does, in order. They count as people. */
  readonly acts?: Readonly<Record<string, readonly WalkActivity[]>>;
  /** Going farther than this in one step is a jump, which touches nothing in between. */
  readonly jumpMm?: number;
}

/** Where a person can go to get something done, for a marker. */
export interface WalkGameMark extends WalkArea {
  readonly objectiveId: string;
  /** It marks a thing to pick up. */
  readonly fetch: boolean;
}

interface Task {
  readonly spec: WalkGameObjective;
  /** Null: the game says no place, or the model has none. */
  readonly area: WalkArea | null;
  /** Objectives that wait for this one. */
  readonly then: number[];
  readonly before: number[];
  waitingFor: number;
  openedAt: number | null;
  /** The press that did the step before, and so opened this one. */
  openedBy?: Press | undefined;
  doneAt: number | null;
  late: boolean;
  /** Someone found that it can't be done. */
  stopped: boolean;
  stayed: number;
  /** When someone last added to `stayed`: two people there at once are no faster. */
  stayedAt: number;
  /** Why it can't be done, and when an NPC tries again (never, for a name with nothing behind it). */
  stuck: string | null;
  retryAt: number;
}

/** Where an NPC is going: to fetch a thing, or to the objective itself. */
interface Goal {
  readonly task: number;
  readonly fetching: boolean;
  readonly target: RunPoint;
  readonly route: readonly RunPoint[];
  next: number;
}

/** How far an NPC is through what it does with no objective to work on. */
interface Doing {
  readonly list: readonly WalkActivity[];
  readonly once: boolean;
  turn: number;
  /** Seconds in this turn, and places of a patrol passed. */
  spent: number;
  leg: number;
  route: readonly RunPoint[] | null;
  next: number;
  /** Seconds in all turns, and what that was when each turn last did something at once. */
  busy: number;
  readonly did: Map<number, number>;
}

/** A role as a whole: its objectives, and what everyone who played it did, added up. */
interface Cast {
  readonly spec: WalkRole;
  readonly speed: number;
  readonly open: Set<number>;
  readonly total: number;
  /** Seats handed out so far. None is used twice, so what is late for one who left reaches nobody else. */
  seated: number;
  walkedMm: number;
  walking: number;
  working: number;
  waiting: number;
  done: number;
  /** What was last told of it, and when. */
  told?: { readonly at: number; readonly stats: WalkStateOf<"stats"> };
}

/** Someone in a role: a person, or the NPC that plays it while nobody does. */
interface Role {
  /** The role's own name, or one of several playing it (`walkSeatName`). */
  readonly id: string;
  readonly cast: Cast;
  npc: boolean;
  /** Watched places they are in. */
  readonly inside: Set<string>;
  doing: Doing;
  at: RunPoint | null;
  heading: { readonly x: number; readonly y: number };
  /** The floor they last stood on. */
  floor: number;
  goal: Goal | null;
  /** The items they hold, by the game's names, in the order they took them. */
  readonly carrying: string[];
  /** How it goes after people while it is an NPC, and its mind on it. */
  readonly hunts: { readonly how: WalkChase; readonly whom: ReadonlySet<string>; readonly avoids: readonly WalkArea[]; readonly chaser: WalkChaser } | null;
  /** An NPC only these people see. */
  only?: boolean | undefined;
  /** Someone just put here, until they are heard to stand nearer to it than to where they were: news of it may be on its way. */
  held: { readonly from: RunPoint; readonly to: RunPoint; readonly until: number } | null;
  /** Where an NPC is walking to and how fast, in the step it last walked in. */
  toward: { readonly to: RunPoint; readonly step: number; readonly speed: number } | null;
  /** The last word on where an NPC is, which others go by. */
  told: WalkStateOf<"npc"> | null;
  toldDoing?: WalkStateOf<"does">;
  /** What was last told of whom it is after, and where they were as that was told. */
  toldChase?: { readonly said: WalkStateOf<"chase">; readonly at: RunPoint | null };
  /** Where a rule last put them, and how many times one has. */
  put?: WalkStateOf<"put">;
}

/** One use of one part. Each press is its own object. */
interface Press {
  readonly element: string;
  readonly use: string;
}

/** Something a person could take, or could if they had the hands and the strength, and where it lies. */
export interface ReachedItem {
  readonly partId: string;
  readonly name: string;
  readonly at: RunPoint;
}

interface Item extends WalkCarryLoad {
  /** How it leans where it stands. Null: it lies there, or someone has it. */
  leans: WalkLeans | null;
  readonly name: string;
  readonly partId: string;
  readonly team: boolean;
  readonly from: RunPoint;
  at: RunPoint;
  /** How far above `at` it was set down. */
  raisedMm: number;
  spin?: FlightSample["spin"];
  heldBy: string | null;
}

interface Timer {
  readonly seconds: number;
  readonly every: boolean;
  next: number;
}

const doingOf = (list: readonly WalkActivity[], once: boolean): Doing => ({ list, once, turn: 0, spent: 0, leg: 0, route: null, next: 0, busy: 0, did: new Map() });

/** What set a waiting rule off, as an entry has it. */
function happeningOf({ x, y, z, ...event }: WalkStateOf<"waits">[2]): WalkHappening {
  return { ...event, ...(x !== undefined && y !== undefined && z !== undefined ? { at: { x, y, z } } : {}) } as WalkHappening;
}
const turnOf = ({ heading }: Role) => Math.round((Math.atan2(heading.y, heading.x) * 180) / Math.PI);
const tenths = (n: number) => Math.round(n * 10) / 10;
const hundredths = (n: number) => Math.round(n * 100) / 100;

/** Where the last word on an NPC puts it at a time, and which way it then faces when it is on its way. */
function toldPlace(told: WalkStateOf<"npc">, now: number): RunPoint {
  const [from, x, y, z] = told;
  if (told.length === 5) return { x, y, z };
  const [, , , , toX, toY, toZ, there] = told;
  const share = there > from ? Math.min(1, Math.max(0, (now - from) / (there - from))) : 1;
  return { x: x + (toX - x) * share, y: y + (toY - y) * share, z: z + (toZ - z) * share };
}

/** They no longer have it. */
function letGo(role: Role | undefined, part: string): void {
  const i = role?.carrying.indexOf(part) ?? -1;
  if (i >= 0) role?.carrying.splice(i, 1);
}

const NO_EFFECTS: readonly WalkGameEffect[] = [];
const NO_PARTS: WalkGameParts = { stateOf: () => null, readingOf: () => null, send: () => "nothing here can move it" };

/**
 * One play of a saved game. It holds no clock, no chance and no scene: the
 * host says how much time passed, where people stand, what they used and
 * which parts changed, and draws the effects it gets back. So a viewer, a
 * script and a test get the same game, and the same moves always end the
 * same way.
 *
 * Whatever happens goes through one queue: penalties, objectives and rules
 * each look at it, and what a rule does can put more in. `WalkRules` stops a
 * rule that goes round in a circle, so the queue always empties.
 *
 * A step costs the roles, the open objectives of the roles people play and
 * the places near them. Nothing here reads the model.
 */
export class WalkGamePlay {
  private readonly tasks: readonly Task[];
  private readonly casts: ReadonlyMap<string, Cast>;
  /** Everyone in the play now. People come and go. */
  private readonly roles = new Map<string, Role>();
  private readonly items: ReadonlyMap<string, Item>;
  private readonly replies = new Map<string, { due: number; from: string; to: string }>();
  private readonly flights = new Map<string, {
    path: WalkFlight; launch: number; role: string; spec: WalkThrow; floor: number; scored: boolean;
  }>();
  /** A deleted model part can return on undo. It occupies no hand while absent. */
  private readonly missingGrips = new Map<string, Role>();
  /** The game's names for each element. */
  private readonly names = new Map<string, string[]>();
  private readonly penalties: readonly WalkGamePenalty[];
  private readonly penaltyTimes: number[];
  private readonly aisles: WalkAisles;
  private readonly watched: WalkAreaIndex;
  private readonly counters: Map<string, number>;
  /** Counters each person has of their own: where they start, and what everyone's stand at. */
  private readonly own: ReadonlyMap<string, { readonly start: number; readonly at: Map<string, number> }>;
  private readonly timers: readonly Timer[];
  private readonly meets: WalkNearWatch;
  /** Someone is waited for or hunted, so a long step is looked at in short ones. */
  private readonly looks: boolean;
  /** How the game lights the view, for those who asked for a gentle game and for the others. */
  private readonly light = { gentle: {} as ViewAtmosphere, bold: {} as ViewAtmosphere };
  private readonly rules: WalkRules;
  private readonly parts: WalkGameParts;
  private readonly jumpMm: number;
  private readonly now: WalkNow;
  /** `press`: the use of a part it came from. One press tells of itself and of where that left the part. */
  private readonly queue: { readonly event: WalkHappening; readonly at: number; readonly press?: Press }[] = [];
  /** The use by hand an NPC is making now, so what is heard of it back is the same press. */
  private pressing: Press | null = null;
  private effects: WalkGameEffect[] = [];
  private phase: WalkGameStatus["phase"] = "playing";
  private elapsed = 0;
  private left: number;
  private lastDoneAt = 0;
  /** The game's stops someone has found, and when. */
  private readonly found = new Map<string, number>();
  /** What each way to win needs, by place in `tasks`. */
  private readonly ways: readonly (readonly number[])[];
  /** How it comes out, once nothing more counts. */
  private outcome: "complete" | "lost" | null = null;
  private version = 0;
  private busy = false;
  private steps = 0;
  /** Someone else plays this and tells of it. How far their clock is ahead of this one. */
  private followed: { ahead: number } | null = null;
  /** The parts the play itself moved, by the game's names. */
  private readonly sentParts = new Map<string, readonly [part: string, interaction: string]>();
  /** Where someone else's play has a part, when it couldn't go there yet: what works it may still be being read. */
  private readonly toSend = new Map<string, string | number>();
  /** What the opening rules move, until the first step: nobody can hear of it while this is being made. */
  private opening: (() => void)[] | null = [];

  constructor(private readonly game: WalkGame, private readonly bound: BoundWalkGame, options: WalkGamePlayOptions = {}) {
    this.parts = options.parts ?? NO_PARTS;
    bound.sight.startOver();
    this.jumpMm = options.jumpMm ?? JUMP_MM;
    const acts = options.acts ?? {};
    this.aisles = new WalkAisles(bound.aisles);
    for (const [name, id] of bound.parts) this.names.set(id, [...(this.names.get(id) ?? []), name]);
    this.items = new Map((game.items ?? []).flatMap(({ part, name, at, team, hands, kg }) => {
      const partId = bound.parts.get(part);
      const from = at === undefined ? bound.under.get(part) : bound.places.get(at)?.at;
      return partId !== undefined && from ? [[part, { name, partId, ...(hands !== undefined ? { hands } : {}), ...(kg !== undefined ? { kg } : {}), team: team === true, from, at: from, raisedMm: 0, heldBy: null, leans: null }] as const] : [];
    }));
    const objectives = game.objectives ?? [];
    this.casts = new Map(game.roles.map((spec) => [spec.id, { spec, speed: spec.speedMmPerSec ?? DEFAULT_NPC_SPEED_MM_PER_SEC, open: new Set<number>(), total: objectives.filter((o) => o.role === spec.id).length, seated: 0, walkedMm: 0, walking: 0, working: 0, waiting: 0, done: 0 }]));
    const own = [...(game.scoreEach ? [{ id: WALK_SCORE, start: 0 }] : []), ...(game.counters ?? []).filter((c) => c.each)];
    this.own = new Map(own.map(({ id, start }) => [id, { start: start ?? 0, at: new Map() }]));
    for (const cast of this.casts.values()) {
      const { id, npc, many = 1 } = cast.spec;
      const script = Object.hasOwn(acts, id) ? acts[id] : undefined;
      const people = npc ? 0 : Math.min(many, Math.max(script ? 1 : 0, (options.people ?? []).filter((name) => name === id).length));
      if (people === 0) this.seat(cast, true);
      for (let n = 0; n < people; n++) {
        const role = this.seat(cast, false);
        // Someone a script carries out is walked by the play; anyone else says where they stand.
        if (n === 0 && script) role.doing = doingOf(script, true);
        else role.at = null;
      }
    }
    this.penalties = game.penalties ?? [];
    this.penaltyTimes = this.penalties.map(() => 0);
    this.counters = new Map([[WALK_SCORE, 0], ...(game.counters ?? []).map((c) => [c.id, c.start ?? 0] as const)]);
    for (const id of this.own.keys()) this.counters.delete(id);
    this.now = this.reading();
    this.rules = new WalkRules(game.rules ?? [], this.now);

    const whens: readonly WalkWhen[] = [
      ...(game.rules ?? []).flatMap((r) => r.when), ...this.penalties.flatMap((p) => p.when),
      ...objectives.flatMap((o) => (isKnownObjective(o) && o.kind === "event" ? o.when : [])),
    ];
    // An add-on's word may ask about any place, so then all are watched.
    const everywhere = whens.some((w) => !isKnownWord("when", w));
    const wanted = new Set(whens.flatMap((w) => (isKnownWord("when", w) && (w.kind === "enter" || w.kind === "leave") ? [w.place] : [])));
    this.watched = new WalkAreaIndex([...bound.places].filter(([name]) => everywhere || wanted.has(name)));
    const timers = new Map<string, Timer>();
    for (const w of whens) if (isKnownWord("when", w) && w.kind === "timer") timers.set(`${w.seconds} ${Boolean(w.every)}`, { seconds: w.seconds, every: Boolean(w.every), next: w.seconds });
    this.timers = [...timers.values()];
    this.meets = new WalkNearWatch(whens.flatMap((w) => (isKnownWord("when", w) && w.kind === "near" ? [w] : [])), game.roles.flatMap((r) => (r.npc === true ? [] : [r.id])));
    this.looks = this.meets.any() || game.roles.some((r) => r.chases !== undefined);
    if (this.looks) bound.sight.prepare();

    this.left = objectives.length;
    this.tasks = objectives.map((spec) => ({ spec, ...this.placed(spec), then: [], before: [], waitingFor: 0, openedAt: null, doneAt: null, late: false, stopped: false, stayed: 0, stayedAt: -1 }));
    const byId = new Map(objectives.map((o, i) => [o.id, i]));
    this.ways = (game.ways ?? []).map((way) => way.objectives.flatMap((id) => byId.get(id) ?? []));
    const lastOf = new Map<string, number>();
    this.tasks.forEach((task, i) => {
      const { spec } = task;
      const before = new Set((spec.after ?? []).flatMap((id) => byId.get(id) ?? []));
      const previous = lastOf.get(spec.role);
      if (game.ordered && previous !== undefined) before.add(previous);
      lastOf.set(spec.role, i);
      for (const b of before) this.tasks[b]?.then.push(i);
      task.before.push(...before);
      task.waitingFor = before.size;
    });
    this.happen({ kind: "begin" }, 0);
    this.tasks.map((task, i) => (task.waitingFor === 0 ? i : -1)).forEach((i) => this.open(i, 0));
    for (const role of this.roles.values()) if (role.at) this.cross(role, role.at, role.at, 0);
  }

  /** Put someone in a role, where it starts. */
  private seat(cast: Cast, npc: boolean, told?: string): Role {
    const { spec } = cast;
    const id = told ?? ((spec.many ?? 1) > 1 ? walkSeatName(spec.id, ++cast.seated) : spec.id);
    const start = this.bound.places.get(spec.start);
    const turn = ((start?.faces ? start.turnDeg ?? 0 : 90) * Math.PI) / 180;
    const { chases: how } = spec;
    const role: Role = {
      hunts: how ? {
        how, whom: new Set(how.roles ?? this.game.roles.flatMap((r) => (r.npc === true || r.id === spec.id ? [] : [r.id]))),
        avoids: (how.avoids ?? []).flatMap((name) => this.bound.places.get(name) ?? []),
        chaser: new WalkChaser(how.nearMm ?? DEFAULT_WALK_CHASE_NEAR_MM, how.lookSeconds ?? DEFAULT_WALK_LOOK_SECONDS),
      } : null,
      floor: start?.at.z ?? 0, held: null,
      id, cast, npc, inside: new Set(), doing: doingOf(npc ? spec.does ?? [] : [], !npc),
      at: spec.away ? null : start?.at ?? null, heading: { x: Math.cos(turn), y: Math.sin(turn) }, goal: null, carrying: [], toward: null, told: null,
    };
    this.roles.set(id, role);
    for (const { start: from, at } of this.own.values()) at.set(id, from);
    return role;
  }

  private seatsOf(cast: Cast): Role[] {
    return [...this.roles.values()].filter((role) => role.cast === cast);
  }

  /** The roles someone could still take, in the game's order. */
  free(): readonly string[] {
    return [...this.casts.values()].flatMap((cast) => (!cast.spec.npc && this.seatsOf(cast).filter((role) => !role.npc).length < (cast.spec.many ?? 1) ? [cast.spec.id] : []));
  }

  /**
   * Someone takes a role, at the start or halfway: who they are in the play
   * from now on. They take over from the NPC that plays it, where it stands
   * and with what it carries. Null when the role is taken or no person's.
   */
  join(roleId: string): string | null {
    const cast = this.casts.get(roleId);
    if (!cast || !this.playing() || !this.free().includes(roleId)) return null;
    this.goOn();
    const role = this.seatsOf(cast).find((r) => r.npc) ?? this.seat(cast, false);
    role.npc = false;
    role.goal = null;
    role.hunts?.chaser.forget();
    role.doing = doingOf([], true);
    this.version++;
    // At the start everyone begins where their role does.
    if (role.at && this.elapsed > 0) this.moved(role, role.at, turnOf(role));
    return role.id;
  }

  /** Someone stops playing. An NPC goes on from where they stood, unless others still play the role: then what they carried stays there. */
  leave(id: string): void {
    const role = this.roles.get(id);
    if (!role || role.npc) return;
    this.goOn();
    this.forgetGrip(role);
    const { cast } = role;
    role.at ??= this.bound.places.get(cast.spec.start)?.at ?? null;
    const stays = this.seatsOf(cast).every((r) => r === role || r.npc);
    const wanted = new Set(!stays ? [] : [...cast.open].flatMap((i) => {
      const spec = this.tasks[i]?.spec;
      return spec && isKnownObjective(spec) && spec.kind === "bring" ? [spec.part] : [];
    }));
    // An NPC with its hands full of something nobody asked for could do nothing else.
    for (const part of [...role.carrying]) if (!wanted.has(part)) this.setDown(role, this.elapsed, undefined, part);
    if (!stays) for (const place of role.inside) this.happen({ kind: "leave", place, role: id }, this.elapsed);
    this.settle();
    this.version++;
    if (stays) {
      role.npc = true;
      role.told = null;
      role.doing = doingOf(cast.spec.does ?? [], false);
      return;
    }
    for (const part of role.carrying) {
      const held = this.items.get(part);
      if (held) held.heldBy = null;
    }
    this.roles.delete(id);
    for (const { at } of this.own.values()) at.delete(id);
    this.meets.gone(id);
  }

  /** Where an objective is, and what the model lacks for it. */
  private placed(spec: WalkGameObjective): Pick<Task, "area" | "stuck" | "retryAt"> {
    const lacks = (name: string) => ({ area: null, stuck: `this model has nothing for "${name}"`, retryAt: Infinity });
    if (!isKnownObjective(spec)) return { area: null, stuck: "this version of MutinyBIM doesn't know how it is done", retryAt: Infinity };
    if ((spec.kind === "use" || spec.kind === "bring") && !this.bound.parts.has(spec.part)) return lacks(spec.part);
    if (spec.kind === "bring" && !this.items.has(spec.part)) return lacks(this.game.items?.find((i) => i.part === spec.part)?.at ?? spec.part);
    if (spec.at !== undefined) {
      const area = this.bound.places.get(spec.at);
      if (area) return { area, stuck: null, retryAt: 0 };
      // An event can still happen where nothing marks it.
      return spec.kind === "event" ? { area: null, stuck: null, retryAt: 0 } : lacks(spec.at);
    }
    const under = spec.kind === "use" ? this.bound.under.get(spec.part) : undefined;
    return { area: under ? { at: under } : null, stuck: null, retryAt: 0 };
  }

  private reading(): WalkNow {
    const those = (who: string) => {
      const one = this.roles.get(who);
      return one ? [one] : [...this.roles.values()].filter((role) => isWalkSeatOf(who, role.id));
    };
    const pairs = (who: string, other: string) => those(who).flatMap((a) => those(other).flatMap((b) => (a === b ? [] : [[a, b] as const])));
    return {
      seconds: () => this.elapsed,
      counter: (name, who) => {
        const own = this.own.get(name);
        if (!own) return this.counters.get(name);
        const theirs = (who === undefined ? [...this.roles.values()] : those(who)).flatMap(({ id }) => own.at.get(id) ?? []);
        return theirs.length === 0 ? undefined : Math.max(...theirs);
      },
      state: (part, interaction) => {
        const id = this.bound.parts.get(part);
        return id === undefined ? undefined : this.parts.stateOf(id, interaction);
      },
      reading: (part, interaction) => {
        const id = this.bound.parts.get(part);
        return id === undefined ? undefined : this.parts.readingOf(id, interaction) ?? undefined;
      },
      holds: (part, who) => {
        const item = this.items.get(part);
        return item && item.heldBy !== null && (who === undefined || item.team || isWalkSeatOf(who, item.heldBy));
      },
      inside: (place, who) => {
        const area = this.bound.places.get(place);
        if (!area) return undefined;
        return (who === undefined ? [...this.roles.values()] : those(who)).some(({ at }) => at !== null && inArea(area, at));
      },
      covers: (place, at) => {
        const area = this.bound.places.get(place);
        return area && inArea(area, at);
      },
      done: (id) => {
        const task = this.tasks.find((t) => t.spec.id === id);
        return task && task.doneAt !== null;
      },
      apart: (who, other) => {
        const all = pairs(who, other).flatMap(([a, b]) => (a.at && b.at ? [walkDistanceMm(a.at, b.at)] : []));
        return all.length > 0 ? Math.min(...all) : undefined;
      },
      sees: (who, other) => {
        const all = pairs(who, other).filter(([a, b]) => a.at && b.at);
        return all.length > 0 ? all.some(([a, b]) => this.sees(a, b)) : undefined;
      },
    };
  }

  /** Whether someone notices someone else now. The cheap questions come first. */
  private sees(who: Role, whom: Role): boolean {
    if (!who.at || !whom.at || !noticed(who.at, who.heading, whom.at, who.cast.spec.chases?.seesMm ?? DEFAULT_WALK_SEES_MM)) return false;
    for (const { place, if: holds } of this.game.hides ?? []) {
      const area = this.bound.places.get(place);
      if (area && inArea(area, whom.at) && !inArea(area, who.at) && walkHolds(holds, { kind: "hides", role: whom.id, place }, this.now)) return false;
    }
    return this.bound.sight.clear({ ...who.at, z: who.floor }, { ...whom.at, z: whom.floor });
  }

  /** How the game lights the view now, for someone who asked for a gentle game or didn't. */
  lighting(gentle: boolean): ViewAtmosphere {
    return this.light[gentle ? "gentle" : "bold"];
  }

  /** Changes whenever anything but the clock and the distances walked does. */
  revision(): number {
    return this.version;
  }

  playing(): boolean {
    return this.phase === "playing";
  }

  secondsPlayed(): number {
    return this.elapsed;
  }

  /** Everyone in the play: the role they play, and whether an NPC does. */
  players(): readonly { readonly id: string; readonly role: string; readonly name: string; readonly npc: boolean }[] {
    return [...this.roles.values()].map(({ id, cast: { spec }, npc }) => ({ id, role: spec.id, name: spec.name, npc }));
  }

  /** Where an NPC stands and faces, in plan. Null for a role a person plays, and for one with nowhere to start. */
  npc(roleId: string): { readonly at: RunPoint; readonly heading: { readonly x: number; readonly y: number }; readonly walking: boolean; readonly carrying: string | null; /** Only for these people to see. */ readonly gentle?: boolean } | null {
    const role = this.roles.get(roleId);
    if (!role?.npc || !role.at) return null;
    return { at: role.at, heading: role.heading, walking: this.followed ? (role.told?.[7] ?? 0) > this.elapsed : role.goal !== null || role.doing.route !== null || (role.hunts?.chaser.chasing() ?? null) !== null, carrying: this.carriedBy(roleId)?.partId ?? null, ...(role.only !== undefined ? { gentle: role.only } : {}) };
  }

  /** Where a role can go now to get something done. A thing to bring is marked where it is until they have it. */
  marks(roleId: string): WalkGameMark[] {
    const role = this.roles.get(roleId);
    return [...(role?.cast.open ?? [])].sort((a, b) => a - b).flatMap((i): readonly WalkGameMark[] => {
      const task = this.tasks[i];
      if (!task?.area) return [];
      const { spec, area } = task;
      if (!isKnownObjective(spec) || spec.kind !== "bring" || role?.carrying.includes(spec.part)) return [{ ...area, objectiveId: spec.id, fetch: false }];
      const at = this.itemAt(spec.part);
      return at ? [{ at, radiusMm: 300, objectiveId: spec.id, fetch: true }] : [];
    });
  }

  /** Where one of the game's items is, by the game's name; null while someone has it. */
  itemAt(part: string): RunPoint | null {
    const item = this.items.get(part);
    return item && item.heldBy === null && !this.flights.has(part) ? item.at : null;
  }

  carriedBy(roleId: string): { readonly partId: string; readonly name: string } | null {
    const role = this.roles.get(roleId), part = role && this.inHand(role);
    const item = part === undefined ? undefined : this.items.get(part);
    return item ? { partId: item.partId, name: item.name } : null;
  }

  /** Everything this person carries, in the order they took it. */
  allCarriedBy(roleId: string): readonly { readonly partId: string; readonly name: string; readonly hands: number }[] {
    return this.loadsOf(this.roles.get(roleId)).map(({ partId, name, hands }) => ({ partId, name, hands: hands ?? 1 }));
  }

  private loadsOf(role: Role | undefined): readonly Item[] {
    return (role?.carrying ?? []).flatMap((part) => this.items.get(part) ?? []);
  }

  /** What they would set down now: what an open objective wants where they stand or are putting it, or else what they took last. */
  private inHand(role: Role, at?: RunPoint): string | undefined {
    const wanted = this.wantedAt(role, at), spec = wanted === undefined ? undefined : this.tasks[wanted]?.spec;
    return spec && isKnownObjective(spec) && spec.kind === "bring" ? spec.part : role.carrying.at(-1);
  }

  /** Why they can't take this with what they have. A game that doesn't say how much people carry lets them hold one thing. */
  private refuses(role: Role, item: Item): CarryRefusal | "full" | null {
    if (!this.game.carries) return role.carrying.length > 0 ? "full" : null;
    return carryRefusal(this.game.carries, this.loadsOf(role), item);
  }

  /** Whether they can take this with what they have. People and the computer's people carry the same. */
  private canCarry(role: Role, part: string): boolean {
    const item = this.items.get(part);
    return item !== undefined && this.refuses(role, item) === null && this.stopOnTaking(role.id, item.partId) === null;
  }

  /** What is known to keep them from picking this up, while nobody found it. The computer's people go and try it once, as a person would. */
  private keptDown(role: Role, part: string): WalkStop | null {
    const { carries } = this.game, item = this.items.get(part);
    if (!item) return null;
    const stop = this.stopOnTaking(role.id, item.partId) ?? (carries && carryRefusal(carries, [], item) ? this.stopOf(item.partId, undefined) : null);
    return stop && !this.found.has(stop.id) ? stop : null;
  }

  /** What keeps this from being picked up however little it weighs: nobody can bring it where it should go. Null when they have somewhere else to bring it, now or later. */
  stopOnTaking(roleId: string, partId: string): WalkStop | null {
    if (!this.playing()) return null;
    const brings = (i: number) => { const spec = this.tasks[i]?.spec; return spec && isKnownObjective(spec) && spec.kind === "bring" && this.bound.parts.get(spec.part) === partId ? spec : null; };
    const stops = (this.game.stops ?? []).filter((stop) => stop.checked !== false && stop.interaction === undefined && this.bound.parts.get(stop.part) === partId &&
      this.tasks.some((_, i) => stop.objectives?.includes(brings(i)?.id ?? "")));
    if (stops.length === 0) return null;
    const cast = this.roles.get(roleId)?.cast.spec.id;
    if (this.tasks.some(({ spec, stopped, doneAt }, i) => spec.role === cast && !stopped && doneAt === null && brings(i) && !this.keeps(spec.id))) return null;
    return stops.find(({ id }) => !this.found.has(id)) ?? stops[0] ?? null;
  }

  /** The nearest item they reach that is `wanted`, by whether they can take it with what they have. */
  private nearestItem(role: Role | undefined, wanted: (item: ReachedItem) => boolean = () => true, takes = true): Item & { readonly part: string } | null {
    if (!this.playing() || !role?.at || role.npc) return null;
    let best: (Item & { readonly part: string }) | null = null;
    let nearest = WALK_GAME_PICK_UP_MM;
    for (const [part, item] of this.items) {
      if (this.flights.has(part) || item.heldBy !== null || !walkCheckpointReached(item.at, role.at, WALK_GAME_PICK_UP_MM)) continue;
      const mm = walkDistanceMm(item.at, role.at);
      if (mm > nearest || (this.refuses(role, item) === null) !== takes || !wanted(item)) continue;
      nearest = mm;
      best = { ...item, part };
    }
    return best;
  }

  /** The nearest thing a person could pick up from where they stand, of those they look at. */
  reachable(roleId: string, looksAt?: (item: ReachedItem) => boolean): ReachedItem | null {
    const found = this.nearestItem(this.roles.get(roleId), looksAt);
    return found && { partId: found.partId, name: found.name, at: found.at };
  }

  /** The nearest thing they reach and can't take with what they have, and why. Only in a game that says how much people carry. */
  tooMuch(roleId: string, looksAt?: (item: ReachedItem) => boolean): ReachedItem & { readonly refusal: CarryRefusal } | null {
    const role = this.roles.get(roleId), found = this.game.carries ? this.nearestItem(role, looksAt, false) : null;
    const refusal = role && found && this.refuses(role, found);
    return found && refusal && refusal !== "full" ? { partId: found.partId, name: found.name, at: found.at, refusal } : null;
  }

  /** A person's word on where they stood as they did something, when it is near where they were last seen: news of it may be on its way. */
  private stood(role: Role | undefined, at: RunPoint | undefined): void {
    if (role && !role.npc && at && (role.at === null || walkDistanceMm(role.at, at) <= WALK_GAME_PICK_UP_MM)) role.at = at;
  }

  /** A person picks up the nearest thing they can reach, or `partId` when they can reach that. False when there is none, or a stop keeps it there, which they find by trying. `at`: where they stood. */
  pickUp(roleId: string, partId?: string, at?: RunPoint): boolean {
    this.goOn();
    const role = this.roles.get(roleId);
    this.stood(role, at);
    const found = this.nearestItem(role, (item) => partId === undefined || item.partId === partId);
    if (!found || !role) return false;
    const stop = this.stopOnTaking(role.id, found.partId);
    if (stop) this.find(stop);
    else this.take(role, found.part, this.elapsed);
    this.settle();
    return !stop;
  }

  /** The open objective that what this person carries would do if they set it down here. */
  wantedHere(roleId: string): WalkGameObjective | null {
    const role = this.roles.get(roleId);
    const wanted = role && this.wantedAt(role);
    return wanted === undefined ? null : this.tasks[wanted]?.spec ?? null;
  }

  /** The open objective that setting it down at `at` would do: where they stand, unless they are putting it somewhere. */
  private wantedAt(role: Role, at: RunPoint | null = role.at, part?: string): number | undefined {
    return [...role.cast.open].find((i) => {
      const task = this.tasks[i];
      return task?.area && isKnownObjective(task.spec) && task.spec.kind === "bring" && (part === undefined ? role.carrying.includes(task.spec.part) : task.spec.part === part) && at !== null && inArea(task.area, at);
    });
  }

  /** A person sets down what they carry, or `partId` of it, where they stand, or in place when an open objective wants it here. With `stands` it leans there on its foot. */
  putDown(roleId: string, at?: RunPoint, partId?: string, stands?: WalkStands): boolean {
    this.goOn();
    const role = this.roles.get(roleId);
    this.stood(role, at);
    const part = role && (partId === undefined ? this.inHand(role) : role.carrying.find((name) => this.items.get(name)?.partId === partId));
    if (!role?.at || part === undefined || !this.playing()) return false;
    // Nobody reaches further than this.
    const near = stands && walkDistanceMm(stands.at, role.at) <= WALK_STANDS_WITHIN_MM ? stands : undefined;
    this.setDown(role, this.elapsed, undefined, part, near);
    this.settle();
    return true;
  }

  /** The held item accepts aim only on the level its target belongs to. */
  canToss(roleId: string, partId: string): boolean {
    return this.tossOf(roleId, partId) !== null;
  }

  throwSpec(roleId: string, partId: string): WalkThrow | null {
    return this.tossOf(roleId, partId)?.spec ?? null;
  }

  private tossOf(roleId: string, partId: string) {
    const role = this.roles.get(roleId);
    if (!role?.at || !this.playing()) return null;
    const part = role.carrying.find((p) => this.items.get(p)?.partId === partId);
    const item = part && this.items.get(part);
    const spec = this.game.items?.find((s) => s.part === part)?.toss;
    const target = spec && this.bound.places.get(spec.target)?.at;
    if (!part || !item || item.heldBy !== roleId || !spec || !target || Math.abs(target.z - role.at.z) > 150) return null;
    return { role, feet: role.at, part, item, spec, target };
  }

  /** Only the runner computes the path and the result. Other seats send angles, never scores. */
  toss(roleId: string, partId: string, headingDeg: number, pitchDeg: number, at?: RunPoint): boolean {
    if (!Number.isFinite(headingDeg) || Math.abs(headingDeg) > 180 || !Number.isFinite(pitchDeg) || Math.abs(pitchDeg) > 90) return false;
    this.goOn();
    this.stood(this.roles.get(roleId), at);
    const held = this.tossOf(roleId, partId);
    if (!held) return false;
    this.launch(held, headingDeg, pitchDeg, this.elapsed, releaseFor(held.spec, pitchDeg));
    return true;
  }

  private launch(held: NonNullable<ReturnType<WalkGamePlay["tossOf"]>>, headingDeg: number, pitchDeg: number, at: number, release: Release): void {
    const { role, feet, part, item, spec, target } = held;
    const path = new WalkFlight(spec, target, feet, headingDeg, pitchDeg, release);
    this.replies.delete(part);
    letGo(role, part);
    item.heldBy = null;
    item.leans = null;
    this.flights.set(part, { path, launch: at, role: role.id, spec, floor: feet.z, scored: false });
    this.fly(this.elapsed);
  }

  private reply(now: number): void {
    for (const [part, reply] of this.replies) {
      if (now < reply.due) continue;
      this.replies.delete(part);
      const item = this.items.get(part);
      const from = this.roles.get(reply.from);
      if (!item || !from?.npc || !from.at || item.heldBy !== from.id) continue;
      const to = this.roles.get(reply.to)?.at;
      const held = this.tossOf(from.id, item.partId);
      if (!to || !held?.spec.handling || Math.abs(to.z - from.at.z) > 150) {
        this.setDown(from, now, undefined, part);
        continue;
      }
      const x = to.x - from.at.x, y = to.y - from.at.y;
      // The partner has already chosen to pass. A high arc must not turn it
      // into a shot just because a player would look up to select one.
      const pitch = returnPassPitch(Math.hypot(x, y), held.spec.handling.passSpeedMmPerSec);
      // A slow frame can span both the catch and the return. Advance the new
      // flight from the scheduled release, including the rest of that frame.
      this.launch(held, Math.atan2(y, x) * 180 / Math.PI, pitch, reply.due, "Pass");
    }
  }

  private fly(now: number): void {
    for (const [part, shot] of this.flights) {
      const item = this.items.get(part);
      if (!item) continue;
      const { role, spec, floor } = shot;
      const elapsed = now - shot.launch;
      const { release } = shot.path;
      const handling = spec.handling;
      const caught: Role[] = [];
      let caughtAt = now;
      const receivers = handling && release !== "Throw" ? [...this.roles.values()].filter(r =>
        (release === "Dribble" ? r.id === role : r.id !== role) && r.at && Math.abs(r.at.z - floor) <= 150 && this.canCarry(r, part)) : [];
      const { center, through, settled, spin } = shot.path.at(Math.min(elapsed, spec.returnSeconds ?? 8),
        handling && receivers.length ? (x, y, z, seconds) => {
          if (z - floor < (release === "Dribble" ? 850 : 650) || z - floor > 1850) return false;
          const receiver = receivers.find(r => r.at && Math.hypot(r.at.x - x, r.at.y - y) <= handling.reachMm);
          if (receiver) {
            caught.push(receiver);
            caughtAt = shot.launch + seconds;
          }
          return !!receiver;
        } : undefined);
      const receiver = caught[0];
      if (receiver) {
        this.flights.delete(part);
        this.take(receiver, part, now);
        this.happen({ kind: release === "Dribble" ? "dribble" : "catch", role: receiver.id, part }, now);
        if (release === "Pass" && receiver.npc && !this.roles.get(role)?.npc && handling?.replySeconds) {
          this.replies.set(part, { from: receiver.id, to: role, due: caughtAt + handling.replySeconds });
        }
        continue;
      }
      const back = spec.returnSeconds !== undefined && elapsed >= spec.returnSeconds;
      const end = back || (settled && spec.returnSeconds === undefined);
      item.at = back ? item.from : { x: center.x, y: center.y, z: floor };
      if (back) delete item.spin;
      else item.spin = spin;
      item.raisedMm = end ? 0 : Math.max(0, center.z - floor - spec.radiusMm);
      this.version++;
      this.effects.push({ type: "drop", role, partId: item.partId, ...(back ? {} : { spin }), at: { ...item.at, z: item.at.z + item.raisedMm } });
      if (release === "Throw" && through && !shot.scored) {
        shot.scored = true;
        this.happen({ kind: "through", role, part }, now);
      }
      if (end) {
        this.flights.delete(part);
        if (!shot.scored) this.happen({ kind: release === "Throw" ? "miss" : "turnover", role, part }, now);
        this.happen({ kind: "drop", role, part, at: item.at }, now);
      }
    }
  }

  /** What is known to stop this. `interaction` absent: picking it up, or standing it somewhere. `roleId`: who would do it. Something they are to do with it that nothing stops comes first. */
  stopOf(partId: string, interaction: string | undefined, roleId?: string): WalkStop | null {
    if (!this.playing()) return null;
    const stops = (this.game.stops ?? []).filter((stop) => stop.checked !== false && stop.interaction === interaction && this.bound.parts.get(stop.part) === partId);
    if (stops.length === 0) return null;
    const open = [...this.roles.get(roleId ?? "")?.cast.open ?? []].flatMap((i) => this.tasks[i]?.spec ?? []);
    if (interaction !== undefined && stops.every((stop) => stop.objectives?.length) && open.some((spec) =>
      isKnownObjective(spec) && spec.kind === "use" && spec.interaction === interaction && this.bound.parts.get(spec.part) === partId && !this.keeps(spec.id))) return null;
    // Of several, the one they are at, then one nobody has found.
    const fresh = stops.filter(({ id }) => !this.found.has(id));
    return fresh.find(({ objectives }) => open.some(({ id }) => objectives?.includes(id))) ?? fresh[0] ?? stops[0] ?? null;
  }

  /** What is known to keep anyone from doing this objective, found or not. */
  private keeps(objective: string): WalkStop | undefined {
    return this.game.stops?.find((stop) => stop.checked !== false && stop.objectives?.includes(objective));
  }

  /** Someone tried it and couldn't. False: nothing is known to stop it. */
  tried(partId: string, interaction?: string, roleId?: string): boolean {
    this.goOn();
    const stop = this.stopOf(partId, interaction, roleId);
    if (!stop) return false;
    this.find(stop);
    this.settle();
    return true;
  }

  private find({ id, objectives = [] }: WalkStop): void {
    if (this.found.has(id)) return;
    this.found.set(id, this.elapsed);
    this.version++;
    this.stop(objectives);
    this.comesOut();
  }

  /** These can't be done, nor anything that waits for them. */
  private stop(objectives: readonly string[]): void {
    const next = this.tasks.flatMap(({ spec }, i) => (objectives.includes(spec.id) ? [i] : []));
    for (let i = next.pop(); i !== undefined; i = next.pop()) {
      const task = this.tasks[i];
      if (!task || task.stopped || task.doneAt !== null) continue;
      task.stopped = true;
      this.casts.get(task.spec.role)?.open.delete(i);
      next.push(...task.then);
    }
  }

  private wayState(way: readonly number[]): "open" | "done" | "stopped" {
    if (way.every((i) => this.tasks[i]?.doneAt !== null)) return "done";
    return way.some((i) => this.tasks[i]?.stopped) ? "stopped" : "open";
  }

  /** Won once everything on one way is done. Lost once no way can be, and everything that was left to try has been. */
  private comesOut(): void {
    const ways = this.ways.length > 0 ? this.ways : [this.tasks.map((_, i) => i)];
    const states = this.tasks.length === 0 ? [] : ways.map((way) => this.wayState(way));
    const trying = this.tasks.some(({ openedAt, doneAt, stopped }) => openedAt !== null && doneAt === null && !stopped);
    this.outcome = states.includes("done") ? "complete" : states.length > 0 && states.every((state) => state === "stopped") && !trying ? "lost" : null;
  }

  /** Why this role can't use a part by hand now, in the game's words; null when they can. Ask before the part moves. */
  refusal(roleId: string, partId: string, interactionId: string): string | null {
    if (!this.playing()) return null;
    const stop = this.stopOf(partId, interactionId, roleId);
    if (stop) return stop.say;
    for (const lock of this.game.locks ?? []) {
      if (this.bound.parts.get(lock.part) !== partId || (lock.interaction !== undefined && lock.interaction !== interactionId)) continue;
      if (!walkHolds(lock.if, { kind: "used", role: roleId, part: lock.part, interaction: interactionId }, this.now)) return lock.say ?? WALK_LOCKED;
    }
    return null;
  }

  /**
   * Something people use was used or moved. This is all a game hears of the
   * model, so it needs each event once: from `PartPlay`, a viewer or a log.
   * `roleId` is the person here, whose hand a "used" event is. Someone else in
   * the walk moves things but plays no role, and what already stood there
   * when they used it didn't change, so it sets nothing off again. While
   * someone else plays this, they hear it.
   */
  heard({ element, use, value, state, cause, still, without }: UseEvent, roleId: string | null = null): void {
    if (state !== undefined) this.bound.sight.moved(element, value);
    if (this.followed) return;
    const now = state !== undefined ? { kind: "state", state } : this.parts.readingOf(element, use) !== null ? { kind: "reading", value } : null;
    const press = this.pressing?.element === element && this.pressing.use === use ? this.pressing : { element, use };
    if (now && !still) for (const part of this.names.get(element) ?? []) this.happen({ ...now, part, interaction: use }, this.elapsed, press);
    const role = cause === "used" && roleId !== null ? this.roles.get(roleId) : undefined;
    if (role && !role.npc && this.playing()) this.useCounts(role, press, state ?? null, this.elapsed, without === undefined);
    this.settle();
  }

  /**
   * Time passes. `feet` is where each person stands, by role; leave one out
   * while they are off the ground or away. No seconds is a look at where they
   * stand. Timers go off at their own time within the step, so a slow screen
   * plays the same game as a fast one.
   */
  step(seconds: number, feet: ReadonlyMap<string, WalkFoot> = new Map()): readonly WalkGameEffect[] {
    if (this.followed) {
      this.sendAgain();
      // Nobody else says where things go from here on.
      this.toSend.clear();
    }
    if (this.playing()) {
      this.goOn();
      this.steps++;
      this.busy = true;
      try {
        const opening = this.opening ?? [];
        this.opening = null;
        for (const send of opening) send();
        this.drain();
        this.pass(Math.max(0, seconds), feet);
      } finally {
        this.busy = false;
      }
    }
    return this.handOver();
  }

  private pass(seconds: number, feet: ReadonlyMap<string, WalkFoot>): void {
    const limit = this.game.timeLimitSeconds ?? Infinity;
    const began = this.elapsed;
    const end = Math.min(began + seconds, limit);
    for (let last = false; !last && this.playing();) {
      const due = Math.min(this.rules.next(), ...this.timers.map((t) => t.next));
      const to = Math.min(end, Math.max(due, this.elapsed), this.looks ? this.elapsed + LOOK_AGAIN_SECONDS : Infinity);
      const span = to - this.elapsed;
      last = to >= end;
      this.elapsed = to;
      for (const role of this.roles.values()) {
        if (role.npc) this.walkNpc(role, span);
        else {
          if (role.doing.list.length > 0) for (let left = span; left > NO_TIME;) left -= this.behave(role, left);
          if (last) this.walkPerson(role, end - began, role.doing.list.length > 0 ? role.at : this.stands(role, feet.get(role.id) ?? null));
        }
        if (this.over()) break;
      }
      if (this.flights.size) this.fly(to);
      if (this.replies.size) this.reply(to);
      if (this.looks) this.meet(to);
      this.drain();
      if (this.playing() && due <= to + NO_TIME) this.ring(to);
    }
    if (this.playing() && this.elapsed >= limit - NO_TIME) this.end("time_up");
  }

  private meet(at: number): void {
    this.meets.check(this.roles.values(), (who, whom) => this.sees(who, whom), (event) => this.happen(event, at));
  }

  /** The timers and waiting rules whose time has come. */
  private ring(at: number): void {
    for (const timer of this.timers) {
      if (timer.next > at + NO_TIME) continue;
      timer.next = timer.every ? timer.next + timer.seconds : Infinity;
      this.happen({ kind: "timer", seconds: timer.seconds, every: timer.every }, at);
    }
    this.rules.chain();
    for (const { event, word, gentle } of this.rules.due(at)) {
      if (!this.playing()) break;
      this.carryOut(word, event, at, { gentle });
    }
    this.drain();
  }

  status(): WalkGameStatus {
    const limit = this.game.timeLimitSeconds;
    return {
      title: this.game.title,
      phase: this.phase,
      score: this.total(WALK_SCORE),
      elapsedSeconds: this.elapsed,
      secondsLeft: limit === undefined ? null : Math.max(0, limit - this.elapsed),
      objectives: this.tasks.map(({ spec, openedAt, doneAt, late, stopped, stayed, stuck }) => ({
        id: spec.id, role: spec.role, label: spec.label, late,
        state: doneAt !== null ? "done" : stopped ? "stopped" : openedAt !== null ? "open" : "waiting",
        progress: doneAt !== null ? 1 : isKnownObjective(spec) && spec.kind === "stay" ? stayed / spec.seconds : 0,
        openedAtSeconds: openedAt, doneAtSeconds: doneAt,
        ...(stuck !== null && doneAt === null ? { stuck } : {}),
      })),
      roles: [...this.casts.values()].map((cast) => ({
        id: cast.spec.id, name: cast.spec.name, npc: this.seatsOf(cast).every((r) => r.npc),
        walkedMm: cast.walkedMm, walkingSeconds: cast.walking, workingSeconds: cast.working, waitingSeconds: cast.waiting, done: cast.done, objectives: cast.total,
      })),
      ...(this.game.ways ? { ways: this.game.ways.map(({ id, label }, i) => ({ id, label, state: this.wayState(this.ways[i] ?? []) })) } : {}),
      ...(this.game.stops ? { stops: this.game.stops.map(({ objectives: _keeps, ...stop }) => ({ ...stop, foundAtSeconds: this.found.get(stop.id) ?? null })) } : {}),
      penalties: this.penalties.map(({ id, label, points }, i) => ({ id, label, points, times: this.penaltyTimes[i] ?? 0 })),
      carrying: Object.fromEntries([...this.roles.values()].flatMap((r) => (r.npc || r.carrying.length === 0 ? [] : [[r.id, this.loadsOf(r).map(({ name }) => name).join(", ")]]))),
      counters: (this.game.counters ?? []).map(({ id, label }) => ({ id, ...(label !== undefined ? { label } : {}), value: this.total(id) })),
      ...(this.own.size > 0 ? { each: Object.fromEntries([...this.roles.values()].flatMap(({ id, npc }) => (npc ? [] : [[id, Object.fromEntries([...this.own].map(([counter, { at }]) => [counter, at.get(id) ?? 0]))]]))) } : {}),
      rules: this.rules.report(),
      missing: this.bound.missing,
    };
  }

  /**
   * Where the play stands, for someone else to show or to go on from
   * (`WalkGameState`). It costs what the game holds, never the model. An NPC
   * on its way is one entry until it strays from it, so walking straight on
   * tells nobody anything.
   */
  save(): WalkGameState {
    const out: Record<string, WalkStateValue> = {};
    const say = <K extends WalkStateKind>(value: WalkStateOf<K>, kind: K, ...names: readonly string[]) => { out[walkStateKey(kind, ...names)] = value as WalkStateValue; };
    if (this.phase !== "playing") say(this.phase, "phase");
    for (const { spec, openedAt, doneAt, late, stayed } of this.tasks) {
      if (openedAt !== null) say([hundredths(openedAt), doneAt === null ? -1 : hundredths(doneAt), late ? 1 : 0, doneAt === null ? Math.floor(2 * stayed) / 2 : 0], "objective", spec.id);
    }
    const start = new Map((this.game.counters ?? []).map((c) => [c.id, c.start ?? 0]));
    for (const [id, value] of this.counters) if (value !== (start.get(id) ?? 0)) say(value, "counter", id);
    for (const [id, { start: from, at }] of this.own) for (const [seat, value] of at) if (value !== from) say(value, "counter", id, seat);
    for (const [part, { at, from, raisedMm, heldBy, leans, spin }] of this.items) {
      if (spin && heldBy === null) say([Math.round(spin[0] * 10000), Math.round(spin[1] * 10000), Math.round(spin[2] * 10000), Math.round(spin[3] * 10000)], "spin", part);
      if (leans) say([tenths(leans.turnDeg), tenths(leans.tiltDeg)], "leans", part);
      if (heldBy !== null) say(heldBy, "item", part);
      else if (at !== from) say([Math.round(at.x), Math.round(at.y), Math.round(at.z), Math.round(raisedMm)], "item", part);
    }
    for (const [part, { from, to, due }] of this.replies) say([from, to, hundredths(due)], "reply", part);
    // Keep the existing item entry across a handoff even while the model lacks the part.
    for (const [part, role] of this.missingGrips) say(role.id, "item", part);
    for (const role of this.roles.values()) this.saveRole(role, say);
    for (const names of this.meets.met()) say(1, "met", ...names);
    if (Object.keys(this.light.bold).length > 0) say(this.light.bold, "look", "bold");
    if (Object.keys(this.light.gentle).length > 0) say(this.light.gentle, "look", "gentle");
    for (const cast of this.casts.values()) {
      const { id, many = 1 } = cast.spec;
      if (many > 1) say(cast.seated, "seated", id);
      if (!cast.told || !this.playing() || this.elapsed - cast.told.at >= STATS_SECONDS) {
        cast.told = { at: this.elapsed, stats: [Math.round(cast.walkedMm), tenths(cast.walking), tenths(cast.working), tenths(cast.waiting)] };
      }
      if (cast.told.stats.some((n) => n > 0)) say(cast.told.stats, "stats", id);
    }
    for (const { id, fired, stopped } of this.rules.report()) if (fired > 0 || stopped) say([fired, stopped ? 1 : 0], "rule", id);
    for (const { n, rule, at, event } of this.rules.waits()) {
      const { at: spot, ...set } = event;
      say([rule, hundredths(at), { ...set, ...(spot ? { x: Math.round(spot.x), y: Math.round(spot.y), z: Math.round(spot.z) } : {}) }], "waits", String(n));
    }
    for (const [id, at] of this.found) say(hundredths(at), "stop", id);
    this.penalties.forEach(({ id }, i) => { if (this.penaltyTimes[i]) say(this.penaltyTimes[i] ?? 0, "penalty", id); });
    for (const [part, interaction] of this.sentParts.values()) {
      const is = this.toSend.get(`${part}:${interaction}`) ?? this.now.reading(part, interaction) ?? this.now.state(part, interaction);
      if (is !== undefined && is !== null) say(is, "part", part, interaction);
    }
    return out;
  }

  private saveRole(role: Role, say: <K extends WalkStateKind>(value: WalkStateOf<K>, kind: K, ...names: readonly string[]) => void): void {
    const { id, npc, inside, at, doing, put, carrying } = role;
    say([npc ? 1 : 0, ...inside], "seat", id);
    // Who has each thing is its own entry. Of several, which they took later is told too: it is what they set down first.
    carrying.forEach((part, n) => { if (n > 0) say(n, "nth", part); });
    if (put && !npc) say(put, "put", id);
    if (npc && (at === null) !== (role.cast.spec.away === true)) say(at === null ? 1 : 0, "away", id);
    if (!npc || !at) return;
    if (role.only !== undefined) say(role.only ? 1 : 0, "only", id);
    this.saveChase(role, say);
    const turn = turnOf(role);
    const { told } = role;
    const astray = !told || walkDistanceMm(toldPlace(told, this.elapsed), at) > ASTRAY_MM;
    const walking = role.toward?.step === this.steps && walkDistanceMm(at, role.toward.to) > 1 ? role.toward.to : null;
    if (astray || (!walking && told.length === 5 && Math.abs(((turn - told[4] + 540) % 360) - 180) > TURNED_DEG)) {
      const here = [hundredths(this.elapsed), Math.round(at.x), Math.round(at.y), Math.round(at.z)] as const;
      role.told = walking
        ? [...here, Math.round(walking.x), Math.round(walking.y), Math.round(walking.z), hundredths(this.elapsed + walkDistanceMm(at, walking) / (role.toward?.speed ?? role.cast.speed))]
        : [...here, turn];
    }
    if (role.told) say(role.told, "npc", id);
    if (doing.list.length === 0) return;
    const began = tenths(Math.max(0, this.elapsed - doing.spent));
    const did = [...doing.did].flatMap(([n, busy]) => (busy === doing.busy ? [n] : []));
    const was = role.toldDoing;
    // Adding seconds up may land either side of a tenth.
    const same = was && was[0] === doing.turn && was[1] === doing.leg && Math.abs(was[2] - began) < 0.15;
    role.toldDoing = [doing.turn, doing.leg, same ? was[2] : began, ...did];
    say(role.toldDoing, "does", id);
  }

  /** Whom an NPC is after. Someone it follows moves all the time, so where they are is told each metre, and again as they stop or are lost. */
  private saveChase(role: Role, say: <K extends WalkStateKind>(value: WalkStateOf<K>, kind: K, ...names: readonly string[]) => void): void {
    if (!role.hunts) return;
    const { after, crumbs, back } = role.hunts.chaser.state();
    if (after || back) {
      const now: WalkStateOf<"chase"> = after ? [after.who, after.at.x, after.at.y, after.at.z, after.since === undefined ? -1 : hundredths(after.since), back ? 1 : 0] : ["", 0, 0, 0, -1, 1];
      const said = role.toldChase?.said;
      const last = role.toldChase?.at;
      const same = said && said[0] === now[0] && said[4] === now[4] && said[5] === now[5];
      const moves = after && last && walkDistanceMm(last, after.at) > 0;
      const kept = same && moves && walkDistanceMm({ x: said[1], y: said[2], z: said[3] }, after.at) < CHASED_MM ? said : now;
      role.toldChase = { said: kept, at: after?.at ?? null };
      say(kept, "chase", role.id);
    }
    for (let i = 0; i * WALK_TRAIL_PIECE < crumbs.length; i++) say(crumbs.slice(i * WALK_TRAIL_PIECE, (i + 1) * WALK_TRAIL_PIECE).flatMap(({ x, y, z }) => [x, y, z]), "trail", role.id, String(i));
  }

  /**
   * Stand where someone else has the play, whatever it did here. From now on
   * it follows them (`follow`), until `step` goes on from there.
   */
  restore(state: WalkGameState, seconds: number): void {
    this.effects = [];
    this.opening = null;
    this.queue.length = 0;
    this.followed = { ahead: 0 };
    this.elapsed = seconds;
    this.apply({ set: state, gone: Object.keys(this.save()).filter((key) => !Object.hasOwn(state, key)) }, seconds);
  }

  /**
   * Go on with a round of this game as it was before someone changed it, or
   * the building. What both have stands where it stood. Someone or something
   * new to do is there from now on, and what is gone is left out.
   */
  goOnFrom(was: WalkGamePlay): void {
    this.bound.sight.goOnFrom(was.bound.sight);
    const state = was.save();
    const tasks = new Set(was.tasks.map(({ spec }) => spec.id));
    const fresh = Object.entries(this.save()).filter(([key]) => {
      const { kind, name = "" } = readWalkStateKey(key) ?? {};
      return kind === "objective" ? !tasks.has(name) : (kind === "seat" || kind === "npc" || kind === "does" || kind === "away") && !was.casts.has(walkRoleOf(name));
    });
    const next = { ...Object.fromEntries(fresh), ...state };
    // Rebinding the name to another model element is not an undo.
    for (const part of was.missingGrips.keys()) {
      if (was.game.bindings.parts?.[part] !== this.game.bindings.parts?.[part]) delete next[walkStateKey("item", part)];
    }
    this.restore(next, was.elapsed);
  }

  /** Entries of a play someone else goes on with, that changed. What this game has no name for is left out. */
  apply({ set, gone }: { readonly set: WalkGameState; readonly gone: readonly string[] }, seconds: number): void {
    // The runner now owns the item poses. A previous local throw must
    // not score or move a ball again if this page takes over later.
    this.flights.clear();
    // A heartbeat from the same runner keeps its promised passes. A new
    // runner supersedes any local promises with the ones in its snapshot.
    if (!this.followed) this.replies.clear();
    this.followed ??= { ahead: 0 };
    this.followed.ahead = seconds - this.elapsed;
    if (Math.abs(this.followed.ahead) > DRIFT_SECONDS) {
      this.elapsed = seconds;
      this.followed.ahead = 0;
    }
    if (gone.length === 0 && Object.keys(set).length === 0) return;
    // Who there is comes first, and who is away before where anyone stands: other entries name them.
    const entries: [string, WalkStateValue | undefined][] = [...gone.map((key): [string, undefined] => [key, undefined]), ...Object.entries(set)];
    const order = new Map([...this.roles.values()].flatMap(({ carrying }) => carrying.map((part, n) => [part, n] as const)));
    for (const [key, value] of entries) {
      const { kind, name = "" } = readWalkStateKey(key) ?? {};
      if (kind === "nth") order.set(name, readWalkEntry("nth", value) ?? 0);
    }
    const first = (key: string) => ({ spin: -1, seat: 0, away: 1, reply: 3 } as Readonly<Record<string, number>>)[readWalkStateKey(key)?.kind ?? ""] ?? 2;
    // Apply orientation before translation, and draw at most once per item.
    const rotated = new Set<string>();
    for (const [key, value] of entries.sort((a, b) => first(a[0]) - first(b[0]))) this.standAt(key, value, rotated);
    for (const name of rotated) {
      const item = this.items.get(name);
      if (item && item.heldBy === null) this.drawItem(item, "");
    }
    for (const { carrying } of this.roles.values()) carrying.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
    this.version++;
    this.left = 0;
    for (const cast of this.casts.values()) {
      cast.open.clear();
      cast.done = 0;
    }
    this.lastDoneAt = 0;
    for (const task of this.tasks) task.stopped = false;
    this.stop((this.game.stops ?? []).flatMap(({ id, checked, objectives = [] }) => (checked !== false && this.found.has(id) ? objectives : [])));
    this.tasks.forEach((task, i) => {
      const cast = this.casts.get(task.spec.role);
      task.waitingFor = task.before.filter((n) => this.tasks[n]?.doneAt === null).length;
      if (task.doneAt === null) {
        this.left++;
        if (task.openedAt !== null && !task.stopped) cast?.open.add(i);
      } else {
        if (cast) cast.done++;
        this.lastDoneAt = Math.max(this.lastDoneAt, task.doneAt);
      }
    });
    this.comesOut();
  }

  /** Stand one entry where it is told, or as the game starts it when it is gone. */
  private standAt(key: string, value: WalkStateValue | undefined, rotated: Set<string>): void {
    const entry = readWalkStateKey(key);
    if (!entry) return;
    const { kind, name, more } = entry;
    const read = <K extends WalkStateKind>(as: K): WalkStateOf<K> | null => (value === undefined ? null : readWalkEntry(as, value));
    switch (kind) {
      case "phase": {
        const phase = read("phase") ?? "playing";
        if (phase !== this.phase && phase !== "playing") this.effects.push({ type: "finished", phase });
        this.phase = phase;
        return;
      }
      case "objective": {
        const task = this.tasks.find(({ spec }) => spec.id === name);
        if (!task) return;
        const is = read("objective");
        const done = is !== null && is[1] >= 0;
        if (done && task.doneAt === null) this.effects.push({ type: "done", role: task.spec.role, objectiveId: name, points: 0, late: is[2] === 1 });
        Object.assign(task, { openedAt: is ? is[0] : null, doneAt: done ? is[1] : null, late: is?.[2] === 1, stayed: is?.[3] ?? 0, stayedAt: -1, openedBy: undefined });
        return;
      }
      case "stop": {
        const at = read("stop");
        if (at === null || !this.game.stops?.some(({ id, checked }) => id === name && checked !== false)) this.found.delete(name);
        else this.found.set(name, at);
        return;
      }
      case "counter": {
        const own = this.own.get(name);
        const spec = this.game.counters?.find((c) => c.id === name);
        if (own && more && this.roles.has(more)) own.at.set(more, read("counter") ?? own.start);
        else if (!own && this.counters.has(name)) this.counters.set(name, read("counter") ?? spec?.start ?? 0);
        return;
      }
      case "spin": {
        const item = this.items.get(name);
        if (!item || !this.game.items?.some(i => i.part === name && i.toss)) return;
        const q = read("spin");
        if (q) {
          const n = Math.hypot(...q);
          item.spin = [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
        } else delete item.spin;
        rotated.add(name);
        return;
      }
      case "item":
        this.takeItem(name, read("item"), rotated.delete(name));
        return;
      case "reply": {
        this.replies.delete(name);
        const pass = read("reply");
        if (!pass || this.items.get(name)?.heldBy !== pass[0] || !this.roles.get(pass[0])?.npc) return;
        const delay = this.game.items?.find((s) => s.part === name)?.toss?.handling?.replySeconds;
        if (delay && this.roles.has(pass[1]) && pass[2] <= this.elapsed + delay + DRIFT_SECONDS + 0.01) {
          this.replies.set(name, { from: pass[0], to: pass[1], due: pass[2] });
        }
        return;
      }
      case "nth":
        // `apply` puts what each person has in order once it knows who has what.
        return;
      case "leans": {
        const item = this.items.get(name);
        const is = read("leans");
        if (!item) return;
        const same = item.leans?.turnDeg === is?.[0] && item.leans?.tiltDeg === is?.[1];
        item.leans = is && { turnDeg: is[0], tiltDeg: is[1] };
        if (!same && is && item.heldBy === null) this.effects.push({ type: "drop", role: "", partId: item.partId, at: { ...item.at, z: item.at.z + item.raisedMm }, leans: { turnDeg: is[0], tiltDeg: is[1] } });
        return;
      }
      case "seat":
        this.takeSeat(name, read("seat"));
        return;
      case "seated": {
        const cast = this.casts.get(name);
        if (cast) cast.seated = Math.max(cast.seated, read("seated") ?? 0);
        return;
      }
      case "npc": {
        const role = this.roles.get(name);
        const told = read("npc");
        if (role) role.told = told;
        if (role && told) this.glide(role, told);
        return;
      }
      case "away": {
        const role = this.roles.get(name);
        if (!role?.npc) return;
        const away = (read("away") ?? (role.cast.spec.away ? 1 : 0)) === 1;
        role.told = null;
        role.at = away ? null : this.bound.places.get(role.cast.spec.start)?.at ?? null;
        return;
      }
      case "only": {
        const role = this.roles.get(name);
        const is = read("only");
        if (role) role.only = is === null ? undefined : is === 1;
        return;
      }
      case "chase": {
        const role = this.roles.get(name);
        const is = read("chase");
        if (!role?.hunts) return;
        const { chaser } = role.hunts;
        const [who, x, y, z, since, back] = is ?? ["", 0, 0, 0, -1, 0];
        chaser.resume({ ...chaser.state(), after: who === "" ? null : { who, at: { x, y, z }, ...(since >= 0 ? { since } : {}) }, back: back === 1 });
        if (is) role.toldChase = { said: is, at: { x, y, z } };
        return;
      }
      case "trail": {
        const role = this.roles.get(name);
        if (!role?.hunts) return;
        const { chaser } = role.hunts;
        const is = read("trail") ?? [];
        const points: RunPoint[] = [];
        for (let i = 0; i + 2 < is.length; i += 3) points.push({ x: is[i] ?? 0, y: is[i + 1] ?? 0, z: is[i + 2] ?? 0 });
        // Every piece but the last is full, so nothing comes after one that isn't.
        const from = Number(more) * WALK_TRAIL_PIECE;
        const { crumbs } = chaser.state();
        chaser.resume({ ...chaser.state(), crumbs: [...crumbs.slice(0, from), ...points, ...(points.length === WALK_TRAIL_PIECE ? crumbs.slice(from + WALK_TRAIL_PIECE) : [])] });
        return;
      }
      case "met":
        this.meets.stand(key.split(":").slice(1), read("met") !== null);
        return;
      case "look":
        if (name === "bold" || name === "gentle") this.shine(name === "gentle", read("look") ?? {});
        return;
      case "does": {
        const role = this.roles.get(name);
        const is = read("does");
        if (!role || !is) return;
        const [turn, leg, began, ...did] = is;
        if (turn >= role.doing.list.length) return;
        Object.assign(role.doing, { turn, leg, spent: Math.max(0, this.elapsed - began), route: null, next: 0, busy: 0 });
        role.doing.did.clear();
        for (const n of did) role.doing.did.set(n, 0);
        role.toldDoing = is;
        return;
      }
      case "put": {
        const role = this.roles.get(name);
        const is = read("put");
        if (!role || !is || role.put?.[0] === is[0]) return;
        role.put = is;
        const [, x, y, z, turnDeg] = is;
        if (!role.npc) this.effects.push({ type: "move", role: name, at: { x, y, z }, ...(turnDeg !== "" ? { turnDeg } : {}) });
        return;
      }
      case "stats": {
        const cast = this.casts.get(name);
        const stats = read("stats") ?? [0, 0, 0, 0];
        const [walkedMm, walking, working, waiting] = stats;
        if (cast) Object.assign(cast, { walkedMm, walking, working, waiting, told: { at: this.elapsed, stats } });
        return;
      }
      case "rule": {
        const [fired, stopped] = read("rule") ?? [0, 0];
        this.rules.stand(name, fired, stopped === 1);
        return;
      }
      case "waits": {
        const is = read("waits");
        this.rules.wait(Number(name), is && { rule: is[0], at: is[1], event: happeningOf(is[2]) });
        return;
      }
      case "penalty": {
        const i = this.penalties.findIndex((p) => p.id === name);
        const spec = this.penalties[i];
        const times = read("penalty") ?? 0;
        if (!spec) return;
        if (times > (this.penaltyTimes[i] ?? 0)) this.effects.push({ type: "penalty", role: spec.role ?? null, penaltyId: name, points: spec.points });
        this.penaltyTimes[i] = times;
        return;
      }
      case "part": {
        const partId = this.bound.parts.get(name);
        const to = read("part");
        const is = partId === undefined ? undefined : this.parts.readingOf(partId, more) ?? this.parts.stateOf(partId, more);
        if (partId === undefined || is === undefined) return;
        this.sentParts.set(`${name}:${more}`, [name, more]);
        this.toSend.delete(`${name}:${more}`);
        if (to !== null && is !== to && this.parts.send(partId, more, to) !== null) this.toSend.set(`${name}:${more}`, to);
      }
    }
  }

  /** Parts that couldn't go where someone else's play has them go there once they can. */
  private sendAgain(): void {
    for (const [key, to] of this.toSend) {
      const [name, use] = this.sentParts.get(key) ?? [];
      const partId = name === undefined ? undefined : this.bound.parts.get(name);
      if (partId === undefined || use === undefined || this.parts.send(partId, use, to) === null) this.toSend.delete(key);
    }
  }

  private forgetGrip(role: Role): void {
    for (const [part, holder] of this.missingGrips) if (holder === role) this.missingGrips.delete(part);
  }

  private takeItem(name: string, is: WalkStateOf<"item"> | null, rotated = false): void {
    const item = this.items.get(name);
    const holder = typeof is === "string" ? this.roles.get(is) : undefined;
    if (!item) {
      this.missingGrips.delete(name);
      if (holder && !holder.npc && holder.carrying.length === 0 && !this.bound.parts.has(name) && this.game.bindings.parts?.[name] && this.game.items?.some(({ part }) => part === name)) {
        this.forgetGrip(holder);
        this.missingGrips.set(name, holder);
      }
      return;
    }
    const before = item.heldBy;
    if (before !== holder?.id) this.replies.delete(name);
    if (before !== null && before !== holder?.id) {
      letGo(this.roles.get(before), name);
    }
    if (holder) {
      this.forgetGrip(holder);
      delete item.spin;
      item.heldBy = holder.id;
      item.leans = null;
      if (!holder.carrying.includes(name)) holder.carrying.push(name);
      if (before !== holder.id) this.effects.push({ type: "pick", role: holder.id, partId: item.partId });
      return;
    }
    // Whoever had it is gone from this game: it lies where it was last.
    const [x, y, z, raisedMm] = Array.isArray(is) ? is : [item.from.x, item.from.y, item.from.z, 0];
    const moved = before !== null || item.at.x !== x || item.at.y !== y || item.at.z !== z || item.raisedMm !== raisedMm;
    item.heldBy = null;
    item.at = Array.isArray(is) ? { x, y, z } : item.from;
    item.raisedMm = raisedMm;
    if (moved || rotated) this.drawItem(item, before ?? "");
  }

  private drawItem(item: Item, role: string): void {
    this.effects.push({ type: "drop", role, partId: item.partId, at: { ...item.at, z: item.at.z + item.raisedMm },
      ...(item.spin ? { spin: item.spin } : {}), ...(item.leans ? { leans: item.leans } : {}) });
  }

  private takeSeat(id: string, is: WalkStateOf<"seat"> | null): void {
    const was = this.roles.get(id);
    if (was && (!is || is[0] === 1)) this.forgetGrip(was);
    if (!is) {
      for (const part of [...was?.carrying ?? []]) this.takeItem(part, null);
      this.roles.delete(id);
      for (const { at } of this.own.values()) at.delete(id);
      this.meets.gone(id);
      return;
    }
    const cast = this.casts.get(walkRoleOf(id));
    // As many as the role takes, whatever is told.
    if (!cast || (!was && this.seatsOf(cast).length >= (cast.spec.many ?? 1))) return;
    const [isNpc, ...inside] = is;
    const npc = isNpc === 1;
    const role = was ?? this.seat(cast, npc, id);
    if (!was && !npc) role.at = null;
    if (was && was.npc !== npc) {
      role.goal = null;
      role.told = null;
      role.doing = doingOf(npc ? cast.spec.does ?? [] : [], !npc);
    }
    role.npc = npc;
    role.inside.clear();
    for (const place of inside) if (this.bound.places.has(place)) role.inside.add(place);
  }

  /**
   * Time passes in a play someone else goes on with. NPCs walk on the way
   * they were last told to, so between two updates nothing stands still, and
   * nothing here sets anything off.
   */
  follow(seconds: number, feet: ReadonlyMap<string, RunPoint> = new Map()): readonly WalkGameEffect[] {
    this.sendAgain();
    if (this.followed && this.playing()) {
      const { ahead } = this.followed;
      const bend = Math.max(-0.2 * seconds, Math.min(0.2 * seconds, ahead));
      this.followed.ahead -= bend;
      this.elapsed = Math.min(this.elapsed + seconds + bend, this.game.timeLimitSeconds ?? Infinity);
      for (const role of this.roles.values()) {
        if (!role.npc) this.standOn(role, feet.get(role.id) ?? null);
        else if (role.told) this.glide(role, role.told);
      }
    }
    return this.handOver();
  }

  private glide(role: Role, told: WalkStateOf<"npc">): void {
    const at = toldPlace(told, this.elapsed);
    if (told.length === 5) role.heading = { x: Math.cos((told[4] * Math.PI) / 180), y: Math.sin((told[4] * Math.PI) / 180) };
    else this.turnTo(role, { x: told[1], y: told[2], z: told[3] }, { x: told[4], y: told[5], z: told[6] });
    role.at = at;
    role.floor = at.z;
  }

  /** Where a person is said to stand. */
  private standOn(role: Role, stands: WalkFoot | null): void {
    const before = role.at;
    role.at = stands && { x: stands.x, y: stands.y, z: stands.z };
    if (stands && !stands.air) role.floor = stands.z;
    if (stands?.facing) role.heading = stands.facing;
    else if (role.at && before) this.turnTo(role, before, role.at);
  }

  /** Someone just put somewhere stays there until news of where they stand is from after that. */
  private stands(role: Role, foot: WalkFoot | null): WalkFoot | null {
    const { held } = role;
    if (!held) return foot;
    if (this.elapsed < held.until && (!foot || walkDistanceMm(foot, held.from) < walkDistanceMm(foot, held.to))) return role.at;
    role.held = null;
    return foot;
  }

  /** Go on with a play that was someone else's until now. */
  private goOn(): void {
    if (!this.followed) return;
    this.followed = null;
    for (const timer of this.timers) {
      const times = Math.floor((this.elapsed + NO_TIME) / timer.seconds);
      timer.next = timer.every ? (times + 1) * timer.seconds : times > 0 ? Infinity : timer.seconds;
    }
    for (const role of this.roles.values()) {
      role.goal = null;
      if (role.toldDoing) role.doing.spent = Math.max(0, this.elapsed - role.toldDoing[2]);
    }
    for (const task of this.tasks) if (task.retryAt !== Infinity) task.retryAt = 0;
  }

  private handOver(): readonly WalkGameEffect[] {
    if (this.effects.length === 0) return NO_EFFECTS;
    const out = this.effects;
    this.effects = [];
    return out;
  }

  /** A counter as everyone's together. */
  private total(counter: string): number {
    const own = this.own.get(counter);
    return own ? [...own.at.values()].reduce((sum, n) => sum + n, 0) : this.counters.get(counter) ?? 0;
  }

  private happen(event: WalkHappening, at: number, press?: Press): void {
    if (this.playing()) this.queue.push({ event, at, ...(press ? { press } : {}) });
  }

  /** Answer what the host just told us, unless a step is under way and will. */
  private settle(): void {
    if (this.busy) return;
    this.busy = true;
    try {
      this.drain();
    } finally {
      this.busy = false;
    }
  }

  /** Every objective is done or can't be, so nothing more counts but what that sets off. */
  private over(): boolean {
    return !this.playing() || this.outcome !== null || (this.left === 0 && this.tasks.length > 0);
  }

  private drain(): void {
    this.rules.chain();
    for (let next = this.queue.shift(); next && this.playing(); next = this.queue.shift()) {
      const { event, at, press } = next;
      const role = event.role === undefined ? undefined : this.roles.get(event.role);
      if (!role?.npc) {
        this.penalties.forEach((spec, i) => {
          if ((spec.role === undefined || role === undefined || spec.role === role.cast.spec.id) && spec.when.some((w) => walkHappened(w, event, this.now)) && walkHolds(spec.if, event, this.now)) this.penalise(role?.id ?? spec.role ?? null, i, spec, event, at);
        });
      }
      // Only what was open before this happened: doing one step opens the next, and that takes another press.
      const open = this.tasks.flatMap(({ openedAt, doneAt, openedBy }, i) => (openedAt !== null && doneAt === null && (press === undefined || openedBy !== press) ? [i] : []));
      for (const i of open) {
        const spec = this.tasks[i]?.spec;
        if (!spec || !isKnownObjective(spec) || spec.kind !== "event" || (role && role.cast.spec.id !== spec.role)) continue;
        if (spec.when.some((w) => walkHappened(w, event, this.now)) && walkHolds(spec.if, event, this.now)) this.finish(i, at, press, event.role);
      }
      for (const { word, gentle } of this.rules.happened(event, at)) {
        if (!this.playing()) break;
        this.carryOut(word, event, at, { gentle });
      }
    }
    this.queue.length = 0;
    if (!this.playing() || !this.over()) return;
    if (this.outcome === "lost") this.end("lost");
    else this.win(this.lastDoneAt);
  }

  /** Do one thing a rule or an NPC's list says. A name with nothing behind it does nothing. */
  private carryOut(word: WalkDo, event: WalkHappening, at: number, { by, gentle }: { readonly by?: string; readonly gentle?: boolean | undefined } = {}): void {
    const some = gentle === undefined ? {} : { gentle };
    for (const act of walkActions(word, event, this.now)) {
      if (!this.playing()) return;
      // One person's choice changes what they see and hear, never the round everybody plays.
      if (gentle !== undefined && !walkOnlyShows(act, this.game)) continue;
      const place = "place" in act && act.place !== undefined ? this.bound.places.get(act.place) : undefined;
      if ("place" in act && act.place !== undefined && !place) continue;
      const where = place ? { at: place.at } : {};
      switch (act.kind) {
        case "set": {
          const partId = this.bound.parts.get(act.part);
          if (partId === undefined) break;
          this.sentParts.set(`${act.part}:${act.interaction}`, [act.part, act.interaction]);
          this.toSend.delete(`${act.part}:${act.interaction}`);
          const send = () => { this.parts.send(partId, act.interaction, act.state ?? act.to); };
          if (this.opening) this.opening.push(send);
          else send();
          break;
        }
        case "count":
          this.count(act.counter, act, event, at);
          break;
        case "say":
          this.effects.push({ type: "say", text: act.text, seconds: act.seconds ?? DEFAULT_WALK_SAY_SECONDS, ...where, ...(by !== undefined && !place ? { role: by } : {}), ...some });
          break;
        case "sound":
          this.effects.push({ type: "sound", sound: act.sound, ...where, ...some });
          break;
        case "move": {
          const who = act.role ?? event.role;
          const to = act.before === undefined ? place : this.inFrontOf(act.before, event.role, act.aheadMm ?? DEFAULT_WALK_AHEAD_MM);
          for (const role of [...this.roles.values()]) if (to && (act.before === undefined || !isWalkSeatOf(act.before, role.id)) && (who === undefined ? !role.npc : isWalkSeatOf(who, role.id))) this.put(role, to, at, gentle);
          break;
        }
        case "away":
          for (const role of [...this.roles.values()]) if (isWalkSeatOf(act.role, role.id)) this.takeAway(role, at);
          break;
        case "look":
          this.relight(act.atmosphere, gentle);
          break;
        case "end":
          if (act.won) this.win(at);
          else this.end("lost");
      }
    }
  }

  /** Change a counter by or to so much: everybody's, or that of whoever did it, and of every person when nobody did. */
  private count(counter: string, { by = 0, to }: { readonly by?: number; readonly to?: number }, event: WalkHappening, at: number): void {
    const own = this.own.get(counter);
    const all = own?.at ?? this.counters;
    const whose = own ? [...this.roles.values()].filter(({ id, npc }) => (event.role === undefined ? !npc : isWalkSeatOf(event.role, id))).map(({ id }) => id) : [counter];
    for (const key of whose) {
      const before = all.get(key);
      if (before === undefined) continue;
      const value = Math.min(COUNTER_LIMIT, Math.max(-COUNTER_LIMIT, to ?? before + by));
      if (before === value) continue;
      all.set(key, value);
      this.version++;
      const role = own ? key : event.role;
      this.happen({ kind: "counter", counter, value, before, ...(role !== undefined ? { role } : {}) }, at);
    }
  }

  private score(by: number, role: string | null, at: number): void {
    this.count(WALK_SCORE, { by }, { kind: "counter", ...(role !== null ? { role } : {}) }, at);
  }

  /** The floor in front of someone, facing them. Nothing where a wall leaves no room. */
  private inFrontOf(id: string, whose: string | undefined, mm: number): WalkArea | undefined {
    const all = [...this.roles.values()].filter((r) => r.at && isWalkSeatOf(id, r.id));
    // Of several, whoever set it off.
    const role = all.find((r) => r.id === whose) ?? all[0];
    if (!role?.at) return undefined;
    const length = Math.hypot(role.heading.x, role.heading.y) || 1;
    const [x, y] = [role.heading.x / length, role.heading.y / length];
    const from = { ...role.at, z: role.floor };
    for (const share of AHEAD_SHARES) {
      const at = { x: from.x + x * mm * share, y: from.y + y * mm * share, z: from.z };
      if (this.bound.sight.clear(from, at)) return { at, turnDeg: (Math.atan2(-y, -x) * 180) / Math.PI, faces: true };
    }
    return undefined;
  }

  /** Change the light, for everyone or for some. */
  private relight(patch: ViewAtmosphere, gentle?: boolean): void {
    const { bold } = this.light;
    const same = gentle === undefined && JSON.stringify(bold) === JSON.stringify(this.light.gentle);
    if (same) {
      this.light.bold = this.light.gentle = mergeViewAtmosphere(bold, patch) ?? bold;
      this.effects.push({ type: "look", atmosphere: this.light.bold });
      return;
    }
    for (const those of gentle === undefined ? [false, true] : [gentle]) this.shine(those, mergeViewAtmosphere(this.light[those ? "gentle" : "bold"], patch) ?? patch);
  }

  private shine(gentle: boolean, atmosphere: ViewAtmosphere): void {
    this.light[gentle ? "gentle" : "bold"] = atmosphere;
    this.effects.push({ type: "look", atmosphere, gentle });
  }

  /** Out of the game, until it is put somewhere again. What it carried stays where it stood. */
  private takeAway(role: Role | undefined, at: number): void {
    if (!role?.at || !role.npc) return;
    for (const part of [...role.carrying]) this.place(role, part, undefined, undefined, at);
    role.goal = null;
    role.doing.route = null;
    role.hunts?.chaser.forget();
    role.at = null;
    role.told = null;
    for (const place of role.inside) this.happen({ kind: "leave", place, role: role.id }, at);
    role.inside.clear();
    this.version++;
    this.effects.push({ type: "away", role: role.id, ...(role.only !== undefined ? { gentle: role.only } : {}) });
    role.only = undefined;
  }

  private put(role: Role, place: WalkArea, at: number, gentle?: boolean): void {
    role.goal = null;
    role.only = role.npc ? gentle : undefined;
    role.held = role.npc || !role.at ? null : { from: role.at, to: place.at, until: this.elapsed + HELD_SECONDS };
    role.doing.route = null;
    role.hunts?.chaser.forget();
    role.at = place.at;
    role.floor = place.at.z;
    if (place.faces) role.heading = { x: Math.cos(((place.turnDeg ?? 0) * Math.PI) / 180), y: Math.sin(((place.turnDeg ?? 0) * Math.PI) / 180) };
    this.version++;
    this.moved(role, place.at, place.faces ? place.turnDeg ?? 0 : undefined, gentle);
    this.cross(role, place.at, place.at, at);
  }

  private moved(role: Role, at: RunPoint, turnDeg?: number, gentle?: boolean): void {
    role.put = [(role.put?.[0] ?? 0) + 1, Math.round(at.x), Math.round(at.y), Math.round(at.z), turnDeg === undefined ? "" : Math.round(turnDeg)];
    this.effects.push({ type: "move", role: role.id, at, ...(turnDeg !== undefined ? { turnDeg } : {}), ...(gentle !== undefined ? { gentle } : {}) });
  }

  /** Say which watched places someone came into or left on their way. */
  private cross(role: Role, from: RunPoint, to: RunPoint, at: number): void {
    const near = this.watched.near(from, to);
    if (near.size === 0 && role.inside.size === 0) return;
    const tell = (kind: "enter" | "leave", place: string) => this.happen({ kind, place, role: role.id }, at);
    const there = (place: string) => {
      const area = this.bound.places.get(place);
      return area !== undefined && inArea(area, to);
    };
    const left = [...role.inside].filter((place) => !there(place));
    for (const place of left) {
      role.inside.delete(place);
      tell("leave", place);
    }
    for (const place of near) {
      const area = this.bound.places.get(place);
      if (!area || role.inside.has(place) || left.includes(place) || !crossedArea(area, from, to)) continue;
      tell("enter", place);
      if (there(place)) role.inside.add(place);
      else tell("leave", place);
    }
  }

  private open(i: number, at: number, press?: Press): void {
    const task = this.tasks[i];
    const cast = task && this.casts.get(task.spec.role);
    if (!task || !cast || task.stopped) return;
    task.openedAt = at;
    task.openedBy = press;
    cast.open.add(i);
    this.version++;
    const { spec } = task;
    // A person who got ahead (the door already open, the thing already there) isn't asked to undo it and do it again.
    if (!isKnownObjective(spec) || this.seatsOf(cast).every((r) => r.npc)) return;
    if (spec.kind === "use" && spec.state !== undefined && !this.keeps(spec.id) && this.now.state(spec.part, spec.interaction) === spec.state) this.finish(i, at);
    else if (spec.kind === "bring") {
      const there = this.itemAt(spec.part);
      if (there && task.area && inArea(task.area, there)) this.finish(i, at);
    }
  }

  /** `by`: who did it, when someone did. */
  private finish(i: number, at: number, press?: Press, by?: string): void {
    const task = this.tasks[i];
    const cast = task && this.casts.get(task.spec.role);
    if (!task || !cast || task.doneAt !== null || task.openedAt === null || task.stopped) return;
    const { spec } = task;
    task.doneAt = at;
    task.late = spec.withinSeconds !== undefined && at - task.openedAt > spec.withinSeconds;
    const points = (spec.points ?? 0) - (task.late ? spec.latePoints ?? 0 : 0);
    const role = by ?? spec.role;
    cast.open.delete(i);
    cast.done++;
    this.left--;
    this.lastDoneAt = at;
    this.version++;
    this.effects.push({ type: "done", role, objectiveId: spec.id, points, late: task.late });
    this.happen({ kind: "done", objective: spec.id, role }, at);
    this.score(points, role, at);
    for (const next of task.then) {
      const waiting = this.tasks[next];
      if (waiting && --waiting.waitingFor === 0) this.open(next, at, press);
    }
    if (this.ways.length > 0 || this.found.size > 0) this.comesOut();
  }

  private win(at: number): void {
    const { timeLimitSeconds, pointsPerSecondLeft } = this.game;
    this.elapsed = at;
    if (timeLimitSeconds !== undefined) this.score(Math.floor(timeLimitSeconds - at) * (pointsPerSecondLeft ?? 0), null, at);
    this.end("complete");
  }

  private end(phase: "complete" | "lost" | "time_up"): void {
    this.phase = phase;
    this.version++;
    this.effects.push({ type: "finished", phase });
  }

  private penalise(role: string | null, i: number, spec: WalkGamePenalty, event: WalkHappening, at: number): void {
    this.penaltyTimes[i] = (this.penaltyTimes[i] ?? 0) + 1;
    this.version++;
    this.effects.push({ type: "penalty", role, penaltyId: spec.id, points: spec.points });
    this.count(WALK_SCORE, { by: -spec.points }, event, at);
  }

  /** Someone used a part by hand. For a person, that does one objective, the first in the list, unless it didn't work. */
  private useCounts(role: Role, press: Press, state: string | null, at: number, worked = true): void {
    const { element: partId, use: interactionId } = press;
    const names = this.names.get(partId) ?? [];
    for (const part of names) this.happen({ kind: "used", role: role.id, part, interaction: interactionId, ...(state !== null ? { state } : {}) }, at, press);
    if (role.npc || !worked) return;
    const i = [...role.cast.open].sort((a, b) => a - b).find((n) => {
      const spec = this.tasks[n]?.spec;
      return spec && isKnownObjective(spec) && spec.kind === "use" && spec.interaction === interactionId && names.includes(spec.part) && (spec.state === undefined || spec.state === state) && !this.keeps(spec.id);
    });
    if (i !== undefined) this.finish(i, at, press, role.id);
  }

  /** Someone the game walks uses a part by hand, for `objective` when that is what they came to do. Null when it moved, otherwise why not. */
  private useByHand(role: Role, use: { readonly part: string; readonly interaction: string; readonly state?: string }, at: number, objective?: string): string | null {
    const partId = this.bound.parts.get(use.part);
    if (partId === undefined) return `this model has nothing for "${use.part}"`;
    const press: Press = { element: partId, use: use.interaction };
    this.pressing = press;
    this.sentParts.set(`${use.part}:${use.interaction}`, [use.part, use.interaction]);
    this.toSend.delete(`${use.part}:${use.interaction}`);
    const stop = (objective === undefined ? undefined : this.keeps(objective)) ?? this.stopOf(partId, use.interaction, role.id);
    if (stop) this.find(stop);
    const refused = stop?.say ?? this.refusal(role.id, partId, use.interaction) ?? this.parts.send(partId, use.interaction, use.state, true);
    this.pressing = null;
    if (refused === null) this.useCounts(role, press, use.state ?? this.parts.stateOf(partId, use.interaction), at);
    return refused;
  }

  private take(role: Role, part: string, at: number): void {
    const item = this.items.get(part);
    if (!item || this.flights.has(part)) return;
    this.forgetGrip(role);
    delete item.spin;
    item.heldBy = role.id;
    item.leans = null;
    role.carrying.push(part);
    this.version++;
    this.effects.push({ type: "pick", role: role.id, partId: item.partId });
    this.happen({ kind: "pick", part, role: role.id }, at);
  }

  /** Set down what is in their hand, or `part` of it: in place when an open objective wants it here, otherwise where they stand or at `to`. */
  private setDown(role: Role, at: number, to?: RunPoint, part = this.inHand(role, to), stands?: WalkStands): void {
    if (part === undefined) return;
    const wanted = this.wantedAt(role, to ?? stands?.at, part) ?? this.wantedAt(role, to, part);
    this.place(role, part, to, wanted === undefined ? undefined : this.tasks[wanted], at, stands);
    if (wanted !== undefined) this.finish(wanted, at, undefined, role.id);
  }

  private place(role: Role, part: string, to: RunPoint | undefined, wantedBy: Task | undefined, at: number, stands?: WalkStands): void {
    const item = this.items.get(part);
    if (!item || !role.at) return;
    this.replies.delete(part);
    item.at = stands?.at ?? wantedBy?.area?.at ?? to ?? role.at;
    item.leans = stands ? { turnDeg: stands.turnDeg, tiltDeg: stands.tiltDeg } : null;
    item.heldBy = null;
    letGo(role, part);
    this.version++;
    const spec = wantedBy?.spec;
    const raised = !stands && spec && isKnownObjective(spec) && spec.kind === "bring" ? spec.heightMm ?? 0 : 0;
    item.raisedMm = raised;
    this.effects.push({ type: "drop", role: role.id, partId: item.partId, at: { ...item.at, z: item.at.z + raised }, ...(item.leans ? { leans: item.leans } : {}) });
    this.happen({ kind: "drop", part, role: role.id, at: item.at }, at);
  }

  private walkPerson(role: Role, seconds: number, stands: WalkFoot | null): void {
    const before = role.at;
    this.standOn(role, stands);
    const foot = role.at;
    const mm = foot && before ? walkDistanceMm(foot, before) : 0;
    if (mm <= JUMP_MM) {
      role.cast.walkedMm += mm;
      if (mm > STANDING_MM_PER_SEC * seconds) role.cast.walking += seconds;
    }
    if (role.cast.open.size === 0) role.cast.waiting += seconds;
    if (!foot) return;
    const from = before && mm <= this.jumpMm ? before : foot;
    this.cross(role, from, foot, this.elapsed);
    // Only what was open when the step began: a place reached now can open the next, which is for the next step.
    for (const i of [...role.cast.open]) {
      const task = this.tasks[i];
      if (!task?.area || !isKnownObjective(task.spec)) continue;
      const { spec, area } = task;
      if (spec.kind === "stay") {
        if (!inArea(area, foot) || (seconds > 0 && task.stayedAt === this.elapsed)) continue;
        task.stayedAt = this.elapsed;
        const worked = Math.min(seconds, spec.seconds - task.stayed);
        task.stayed += worked;
        role.cast.working += worked;
        if (task.stayed < spec.seconds - NO_TIME) continue;
      } else if (spec.kind !== "reach" || !crossedArea(area, from, foot)) continue;
      this.finish(i, this.elapsed, undefined, role.id);
    }
  }

  /** The first open objective an NPC can start on: one that needs a thing someone else has must wait. */
  private nextGoal(role: Role, now: number): Goal | null {
    for (const i of [...role.cast.open].sort((a, b) => a - b)) {
      const task = this.tasks[i];
      if (!task?.area || !role.at || task.retryAt > now || !isKnownObjective(task.spec) || task.spec.kind === "event") continue;
      const { spec, area } = task;
      // Hands full: that thing goes where it was fetched for before anything else.
      if (role.carrying.length > 0 && (spec.kind !== "bring" || !role.carrying.includes(spec.part))) continue;
      if (spec.kind !== "bring" || role.carrying.includes(spec.part)) return this.goalAt(role.at, i, area.at, false, spec.kind === "use" || spec.kind === "bring");
      const at = this.canCarry(role, spec.part) || this.keptDown(role, spec.part) ? this.itemAt(spec.part) : null;
      if (at) return this.goalAt(role.at, i, at, true, true);
    }
    return null;
  }

  private goalAt(from: RunPoint, task: number, target: RunPoint, fetching: boolean, short: boolean): Goal {
    return { task, fetching, target, route: this.route(from, target, short), next: 0 };
  }

  private route(from: RunPoint, target: RunPoint, short: boolean): readonly RunPoint[] {
    const route = this.aisles.route(from, target);
    return short ? stopShort(from, route, NPC_REACH_MM) : route;
  }

  private walkNpc(role: Role, seconds: number): void {
    // Each pass finishes a leg, does what is there, or runs out of time.
    for (let left = seconds; left > NO_TIME && !this.over();) {
      const chased = this.pursue(role, left);
      if (chased > NO_TIME) {
        left -= chased;
        continue;
      }
      const goal = (role.goal ??= this.nextGoal(role, this.elapsed - left));
      if (!goal || !role.at) {
        const took = this.behave(role, left);
        role.cast.waiting += took;
        left -= took;
        continue;
      }
      // Another role opened it partway through this step: nobody starts before that.
      const early = (this.tasks[goal.task]?.openedAt ?? 0) - (this.elapsed - left);
      if (early > NO_TIME) {
        role.cast.waiting += early;
        left -= early;
        continue;
      }
      const to = goal.route[goal.next];
      if (to) {
        left -= this.stride(role, role.at, to, left, () => goal.next++);
        continue;
      }
      left -= this.arrive(role, goal, left);
    }
  }

  /** Go after whoever this NPC sees, look for whoever it lost, or walk back to where it left its round. The seconds it took: none when it has nobody to chase. */
  private pursue(role: Role, left: number): number {
    const { hunts, at } = role;
    if (!hunts || !at) return 0;
    const { how, whom, avoids, chaser } = hunts;
    const barred = (from: RunPoint, to: RunPoint) => avoids.some((area) => crossedArea(area, { ...from, z: area.at.z }, { ...to, z: area.at.z }));
    const seen = [...this.roles.values()].flatMap((other) => {
      if (!other.at || other === role || !whom.has(other.cast.spec.id) || barred(other.at, other.at) || !this.sees(role, other) || !walkHolds(how.if, { kind: "chase", role: other.id }, this.now)) return [];
      return [{ id: other.id, at: { x: other.at.x, y: other.at.y, z: other.floor } }];
    });
    const step = chaser.next(at, seen, (from, to) => !barred(from, to) && this.bound.sight.clear(from, to), this.elapsed - left);
    if (!step) return 0;
    // Its round is planned again from wherever this ends.
    role.goal = null;
    role.doing.route = null;
    if ("look" in step) {
      const turn = LOOK_ABOUT_RAD_PER_SEC * left;
      const { x, y } = role.heading;
      role.heading = { x: x * Math.cos(turn) - y * Math.sin(turn), y: x * Math.sin(turn) + y * Math.cos(turn) };
      return left;
    }
    let to = stopShort(at, [step.to], step.shortMm)[0];
    // A door may have shut since the last sighting. Look about on this side of it.
    if (to && !seen.length && chaser.chasing() !== null && !this.bound.sight.clear(at, to)) {
      chaser.stuck(at);
      this.turnTo(role, at, step.to);
      return left;
    }
    if (to && barred(at, to)) {
      to = this.aisles.route(at, step.to).find((point) => walkDistanceMm(at, point) >= 1);
      if (!to || barred(at, to)) {
        // No way round: it watches from here, or looks about if they are gone.
        if (seen.length === 0) chaser.stuck(at);
        this.turnTo(role, at, step.to);
        return left;
      }
    }
    if (!to || walkDistanceMm(at, to) < 1) {
      this.turnTo(role, at, step.to);
      return left;
    }
    return this.stride(role, at, to, left, () => {}, chaser.chasing() === null ? role.cast.speed : how.speedMmPerSec ?? role.cast.speed);
  }

  /** Walk towards a point for as long as there is. The seconds it took. */
  private stride(role: Role, from: RunPoint, to: RunPoint, left: number, there: () => void, speed = role.cast.speed): number {
    const mm = walkDistanceMm(from, to);
    const share = mm > speed * left ? (speed * left) / mm : 1;
    if (mm > 0) {
      this.turnTo(role, from, to);
      role.toward = { to, step: this.steps, speed };
      const at = share < 1 ? { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share, z: from.z + (to.z - from.z) * share } : to;
      role.at = at;
      role.floor = at.z;
      role.cast.walkedMm += mm * share;
      this.cross(role, from, at, this.elapsed - left);
    }
    const seconds = (mm * share) / speed;
    role.cast.walking += seconds;
    if (share === 1) there();
    return share < 1 ? left : seconds;
  }

  private turnTo(role: Role, from: RunPoint, to: RunPoint): void {
    if (Math.hypot(to.x - from.x, to.y - from.y) > 1) role.heading = { x: to.x - from.x, y: to.y - from.y };
  }

  /** Do what the NPC came for. The seconds it took. */
  private arrive(role: Role, goal: Goal, left: number): number {
    const task = this.tasks[goal.task];
    const now = this.elapsed - left;
    role.goal = null;
    if (!task || !role.at || !isKnownObjective(task.spec)) return left;
    const { spec } = task;
    this.turnTo(role, role.at, goal.target);
    if (goal.fetching) {
      const at = spec.kind === "bring" ? this.itemAt(spec.part) : null;
      // Someone moved it on the way: go after it.
      if (spec.kind === "bring" && at && walkDistanceMm(at, goal.target) < 1) {
        const stop = this.keptDown(role, spec.part);
        if (stop) this.find(stop);
        else if (this.canCarry(role, spec.part)) this.take(role, spec.part, now);
      }
      return 0;
    }
    if (spec.kind === "stay") {
      const worked = Math.min(left, spec.seconds - task.stayed);
      task.stayed += worked;
      role.cast.working += worked;
      if (task.stayed < spec.seconds - NO_TIME) {
        role.goal = goal;
        return left;
      }
      this.finish(goal.task, now + worked, undefined, role.id);
      return worked;
    }
    if (spec.kind === "use") {
      const refused = this.useByHand(role, spec, now, spec.id);
      if (refused !== task.stuck) this.version++;
      task.stuck = refused;
      if (refused !== null) {
        task.retryAt = now + TRY_AGAIN_SECONDS;
        return 0;
      }
    }
    if (spec.kind === "bring") this.place(role, spec.part, undefined, task, now);
    this.finish(goal.task, now, undefined, role.id);
    return 0;
  }

  /**
   * What someone does with no objective to work on: their list, from where
   * they left it. The seconds it took, which is all of them when nothing in
   * the list has anything more to do now.
   */
  private behave(role: Role, left: number): number {
    const { doing } = role;
    for (let n = 0; role.at && n < doing.list.length; n++) {
      const b = doing.list[doing.turn];
      if (!b) break;
      let step = { took: 0, over: true };
      if (isWalkMove(b)) step = this.move(role, role.at, b, left);
      // Again only when something took time since, so a list of nothing else is done once.
      else if (doing.did.get(doing.turn) !== doing.busy) {
        doing.did.set(doing.turn, doing.busy);
        this.carryOut(b, { kind: "does", role: role.id }, this.elapsed - left, { by: role.id });
      }
      doing.busy += step.took;
      doing.spent += step.took;
      if (step.over) {
        doing.turn = doing.once ? doing.turn + 1 : (doing.turn + 1) % doing.list.length;
        doing.spent = doing.leg = 0;
        doing.route = null;
      }
      if (step.took > NO_TIME) return step.took;
      if (!step.over) break;
    }
    return left;
  }

  /** Walk along to a place of this turn. Null once there. */
  private walkTo(role: Role, from: RunPoint, target: RunPoint, short: boolean, left: number): number | null {
    const { doing } = role;
    if (!doing.route) {
      doing.route = this.route(from, target, short);
      doing.next = 0;
    }
    // A route often begins where they stand, and rounding can leave a sliver before a corner. Neither is a step, nor the end of the walk.
    while (doing.next < doing.route.length && walkDistanceMm(from, doing.route[doing.next] ?? from) <= SLIVER_MM) doing.next++;
    const to = doing.route[doing.next];
    if (to) return this.stride(role, from, to, left, () => doing.next++);
    doing.route = null;
    this.turnTo(role, from, target);
    return null;
  }

  /** Where the nearest of those in a role stands. */
  private nearest(roleId: string, from: Role): RunPoint | null {
    let best: RunPoint | null = null;
    for (const { id, at } of this.roles.values()) {
      if (!at || !from.at || id === from.id || !isWalkSeatOf(roleId, id)) continue;
      if (!best || walkDistanceMm(at, from.at) < walkDistanceMm(best, from.at)) best = at;
    }
    return best;
  }

  private move(role: Role, at: RunPoint, b: WalkMove, left: number): { took: number; over: boolean } {
    const { doing } = role;
    const now = this.elapsed - left;
    switch (b.kind) {
      case "wait": {
        const took = Math.min(left, b.seconds - doing.spent);
        return { took, over: doing.spent + took >= b.seconds - NO_TIME };
      }
      case "patrol": {
        for (; doing.leg < b.places.length; doing.leg++) {
          const place = this.bound.places.get(b.places[doing.leg] ?? "");
          const took = place ? this.walkTo(role, at, place.at, false, left) : null;
          if (took !== null && took > NO_TIME) return { took, over: false };
          // Already there: the route ends where they stand.
          doing.route = null;
        }
        return { took: 0, over: true };
      }
      case "follow": {
        const took = b.seconds === undefined ? left : Math.min(left, b.seconds - doing.spent);
        const to = this.nearest(b.role, role);
        const near = b.nearMm ?? DEFAULT_WALK_FOLLOW_MM;
        if (to && walkDistanceMm(at, to) > near) this.stride(role, at, stopShort(at, [to], near)[0] ?? at, took, () => {});
        else if (to) this.turnTo(role, at, to);
        return { took, over: b.seconds !== undefined && doing.spent + took >= b.seconds - NO_TIME };
      }
      case "lead": {
        const stops = this.tasks.filter((t) => t.spec.role === b.role && t.area);
        const undone = stops.findIndex((t) => t.doneAt === null);
        const last = undone < 0 ? stops.length - 1 : undone;
        const stop = (n: number) => (n <= last ? stops[n]?.area?.at : undefined);
        for (let there = stop(doing.leg); there && walkDistanceMm(at, there) < 1; there = stop(doing.leg)) doing.leg++;
        // One stop a step: they pause there, so whoever follows sees where they went.
        const to = stop(doing.leg);
        if (to) this.walkTo(role, at, to, false, left);
        else doing.route = null;
        if (to && role.at && walkDistanceMm(role.at, to) < 1) doing.route = null;
        return { took: left, over: false };
      }
      case "use": {
        const target = this.bound.under.get(b.part);
        const took = target ? this.walkTo(role, at, target, true, left) : null;
        if (took !== null) return { took, over: false };
        this.useByHand(role, b, now);
        return { took: 0, over: true };
      }
      case "pick": {
        const target = this.canCarry(role, b.part) ? this.itemAt(b.part) : null;
        const took = target ? this.walkTo(role, at, target, true, left) : null;
        if (took !== null) return { took, over: false };
        if (target) this.take(role, b.part, now);
        return { took: 0, over: true };
      }
      case "drop": {
        const place = b.place === undefined ? undefined : this.bound.places.get(b.place);
        if (role.carrying.length === 0 || (b.place !== undefined && !place)) return { took: 0, over: true };
        const took = place ? this.walkTo(role, at, place.at, true, left) : null;
        if (took !== null) return { took, over: false };
        this.setDown(role, now, place?.at);
        return { took: 0, over: true };
      }
    }
  }
}

/** One thing that happened in a simulated game, and when. */
export type WalkGameLogEntry = { readonly atSeconds: number } & (WalkGameEffect | { readonly type: "state"; readonly partId: string; readonly interaction: string; readonly state: string });

export interface WalkGameSimulation extends WalkGameStatus {
  /** What happened, in order: what was said, sounded, moved and done, and every state or reading a part went to. The first 500. */
  readonly log: readonly WalkGameLogEntry[];
}

export interface WalkGameSimulationOptions {
  /** Play it as someone who asked for a gentle game would. */
  readonly gentle?: boolean;
  /** Stop here. Default: when the game ends, two hours at most. */
  readonly maxSeconds?: number;
  /** Roles played as a person would, by role: what each does, in order, once. The rest are NPCs. */
  readonly people?: Readonly<Record<string, readonly WalkActivity[]>>;
}

/**
 * The whole game played without a viewer, on the model's real parts: how long
 * it takes, how far each role walks, how long it waits, what the rules did,
 * and which objective never came about. Parts move as `PartPlay` moves them
 * on a walk, with the model's own links between them, so a door that can't
 * open or has no power is found here first. Nobody is stopped
 * by a closed door: walls and doors bar the way only in a viewer.
 */
export function simulateWalkGame(game: WalkGame, elements: Readonly<Record<string, BimElement>>, options: WalkGameSimulationOptions = {}): WalkGameSimulation {
  const maxSeconds = Math.min(options.maxSeconds ?? WALK_GAME_MAX_SECONDS, WALK_GAME_MAX_SECONDS);
  const { uses: index, graph } = effectLinksOf(elements);
  // Asked once each, and only about what the game, a signal or a link reaches.
  const found = new Map<string, PlayablePart | null>();
  const find = (id: string): PlayablePart | null => {
    const known = found.get(id);
    if (known !== undefined) return known;
    const el = elements[id];
    const type = el?.kind === "part" ? elements[el.typeId] : undefined;
    const uses = index.usesOf(id);
    const part = el?.kind === "part" && type?.kind === "part_type" ? { definition: type.definition, values: el.values, uses } : uses.length > 0 ? { uses, values: {} } : null;
    found.set(id, part);
    return part;
  };
  const parts = new PartPlay(find, () => index.ids(), (event) => {
    const state = event.state ?? parts.readingOf(event.element, event.use);
    if (!event.still && state !== null) keep({ atSeconds: play.secondsPlayed(), type: "state", partId: event.element, interaction: event.use, state: String(state) });
    play.heard(event);
  });
  parts.connect(new EffectRun(graph));
  for (const id of index.withTrigger("follow")) parts.started(id);
  const play: WalkGamePlay = new WalkGamePlay(game, bindWalkGame(game, elements), { parts, ...(options.people ? { acts: options.people } : {}) });
  const log: WalkGameLogEntry[] = [];
  const keep = (entry: WalkGameLogEntry) => {
    if (log.length < MAX_LOG) log.push(entry);
  };
  for (let left = maxSeconds; play.playing() && left > NO_TIME; left = maxSeconds - play.secondsPlayed()) {
    // Nothing after the last moment asked for has happened.
    const step = Math.min(SIMULATED_STEP_SECONDS, left);
    parts.step(step);
    for (const effect of play.step(step)) if (walkIsFor(effect, options.gentle === true)) keep({ atSeconds: play.secondsPlayed(), ...effect });
  }
  return { ...play.status(), log };
}
