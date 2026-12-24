import { EffectRun } from "../effects/run";
import { effectLinksOf } from "../effects/uses";
import { PartPlay, type PlayablePart, type UseEvent } from "../part-model/play";
import type { RunPoint } from "../routing/types";
import type { BimElement } from "../types";
import { stopShort, WALK_REACH_MM, WalkAisles } from "./aisles";
import { crossedArea, inArea, WalkAreaIndex, type WalkArea } from "./areas";
import { bindWalkGame, type BoundWalkGame } from "./bind";
import {
  DEFAULT_NPC_SPEED_MM_PER_SEC, DEFAULT_WALK_FOLLOW_MM, isKnownObjective, isWalkMove,
  type WalkActivity, type WalkGame, type WalkGameObjective, type WalkGamePenalty, type WalkMove, type WalkRole,
} from "./game";
import { walkCheckpointReached, walkDistanceMm } from "./place";
import { walkActions, walkHappened, walkHolds, WalkRules } from "./rules";
import { readWalkEntry, readWalkStateKey, walkStateKey, type WalkGameState, type WalkStateKind, type WalkStateOf, type WalkStateValue } from "./round";
import type { WalkHappening, WalkNow } from "./word-point";
import { DEFAULT_WALK_SAY_SECONDS, isKnownWord, isWalkSeatOf, WALK_GAME_MAX_SECONDS, walkRoleOf, WALK_SCORE, walkSeatName, type WalkDo, type WalkWhen } from "./words";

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
const MAX_LOG = 500;
/** Seconds too short to walk or wait in, left by adding decimals up. */
const NO_TIME = 1e-9;
/** Closer than this is there. Any more takes longer than `NO_TIME`, at any speed someone walks. */
const SLIVER_MM = 1e-3;
/** An NPC is told of again once it is this far from where the last word on it puts it, or turned this much. */
const ASTRAY_MM = 250;
const TURNED_DEG = 20;
/** What a role did so far is told this often. */
const STATS_SECONDS = 5;
/** A shared clock that is off by no more than this is brought round gently. */
const DRIFT_SECONDS = 0.5;
/** A counter stays exact and readable whatever a rule adds to it. */
const COUNTER_LIMIT = 1e9;

/** What a step did, for a host to show or a script to read. Parts are element ids. Text came from a saved game: draw it as text. */
export type WalkGameEffect =
  | { readonly type: "pick"; readonly role: string; readonly partId: string }
  /** `at` is where the thing stands now. */
  | { readonly type: "drop"; readonly role: string; readonly partId: string; readonly at: RunPoint }
  | { readonly type: "done"; readonly role: string; readonly objectiveId: string; readonly points: number; readonly late: boolean }
  /** `role` is null when nobody set it off. */
  | { readonly type: "penalty"; readonly role: string | null; readonly penaltyId: string; readonly points: number }
  /** `at`: at this place, for whoever is near. `role`: an NPC says it. Neither: to everyone. */
  | { readonly type: "say"; readonly text: string; readonly seconds: number; readonly at?: RunPoint; readonly role?: string }
  /** A sound the host makes by its name, or fetches from its https address. */
  | { readonly type: "sound"; readonly sound: string; readonly at?: RunPoint }
  /** Put this person here. `turnDeg`: facing this way, counterclockwise from east. NPCs are already there. */
  | { readonly type: "move"; readonly role: string; readonly at: RunPoint; readonly turnDeg?: number }
  | { readonly type: "finished"; readonly phase: "complete" | "lost" | "time_up" };

export interface WalkGameObjectiveStatus {
  readonly id: string;
  readonly role: string;
  readonly label: string;
  /** waiting: something before it isn't done. */
  readonly state: "waiting" | "open" | "done";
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
  goal: Goal | null;
  carrying: string | null;
  /** Where an NPC is walking to, in the step it last walked in. */
  toward: { readonly to: RunPoint; readonly step: number } | null;
  /** The last word on where an NPC is, which others go by. */
  told: WalkStateOf<"npc"> | null;
  toldDoing?: WalkStateOf<"does">;
  /** Where a rule last put them, and how many times one has. */
  put?: WalkStateOf<"put">;
}

/** One use of one part. Each press is its own object. */
interface Press {
  readonly element: string;
  readonly use: string;
}

interface Item {
  readonly name: string;
  readonly partId: string;
  readonly team: boolean;
  readonly from: RunPoint;
  at: RunPoint;
  /** How far above `at` it was set down. */
  raisedMm: number;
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
    this.jumpMm = options.jumpMm ?? JUMP_MM;
    const acts = options.acts ?? {};
    this.aisles = new WalkAisles(bound.aisles);
    for (const [name, id] of bound.parts) this.names.set(id, [...(this.names.get(id) ?? []), name]);
    this.items = new Map((game.items ?? []).flatMap(({ part, name, at, team }) => {
      const partId = bound.parts.get(part);
      const from = at === undefined ? bound.under.get(part) : bound.places.get(at)?.at;
      return partId !== undefined && from ? [[part, { name, partId, team: team === true, from, at: from, raisedMm: 0, heldBy: null }] as const] : [];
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

    this.left = objectives.length;
    this.tasks = objectives.map((spec) => ({ spec, ...this.placed(spec), then: [], before: [], waitingFor: 0, openedAt: null, doneAt: null, late: false, stayed: 0, stayedAt: -1 }));
    const byId = new Map(objectives.map((o, i) => [o.id, i]));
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
    const role: Role = {
      id, cast, npc, inside: new Set(), doing: doingOf(npc ? spec.does ?? [] : [], !npc),
      at: start?.at ?? null, heading: { x: Math.cos(turn), y: Math.sin(turn) }, goal: null, carrying: null, toward: null, told: null,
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
    const wanted = stays && [...cast.open].some((i) => {
      const spec = this.tasks[i]?.spec;
      return spec && isKnownObjective(spec) && spec.kind === "bring" && spec.part === role.carrying;
    });
    // An NPC with its hands full of something nobody asked for could do nothing else.
    if (role.carrying && !wanted) this.setDown(role, this.elapsed);
    if (!stays) for (const place of role.inside) this.happen({ kind: "leave", place, role: id }, this.elapsed);
    this.settle();
    this.version++;
    if (stays) {
      role.npc = true;
      role.told = null;
      role.doing = doingOf(cast.spec.does ?? [], false);
      return;
    }
    const held = role.carrying ? this.items.get(role.carrying) : undefined;
    if (held) held.heldBy = null;
    this.roles.delete(id);
    for (const { at } of this.own.values()) at.delete(id);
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
    };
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
  npc(roleId: string): { readonly at: RunPoint; readonly heading: { readonly x: number; readonly y: number }; readonly walking: boolean; readonly carrying: string | null } | null {
    const role = this.roles.get(roleId);
    if (!role?.npc || !role.at) return null;
    return { at: role.at, heading: role.heading, walking: this.followed ? (role.told?.[7] ?? 0) > this.elapsed : role.goal !== null || role.doing.route !== null, carrying: this.carriedBy(roleId)?.partId ?? null };
  }

  /** Where a role can go now to get something done. A thing to bring is marked where it is until they have it. */
  marks(roleId: string): WalkGameMark[] {
    const role = this.roles.get(roleId);
    return [...(role?.cast.open ?? [])].sort((a, b) => a - b).flatMap((i): readonly WalkGameMark[] => {
      const task = this.tasks[i];
      if (!task?.area) return [];
      const { spec, area } = task;
      if (!isKnownObjective(spec) || spec.kind !== "bring" || role?.carrying === spec.part) return [{ ...area, objectiveId: spec.id, fetch: false }];
      const at = this.itemAt(spec.part);
      return at ? [{ at, radiusMm: 300, objectiveId: spec.id, fetch: true }] : [];
    });
  }

  /** Where one of the game's items is, by the game's name; null while someone has it. */
  itemAt(part: string): RunPoint | null {
    const item = this.items.get(part);
    return item && item.heldBy === null ? item.at : null;
  }

  carriedBy(roleId: string): { readonly partId: string; readonly name: string } | null {
    const part = this.roles.get(roleId)?.carrying;
    const item = part ? this.items.get(part) : undefined;
    return item ? { partId: item.partId, name: item.name } : null;
  }

  private nearestItem(role: Role | undefined, partId?: string): Item & { readonly part: string } | null {
    if (!this.playing() || !role?.at || role.npc || role.carrying) return null;
    let best: (Item & { readonly part: string }) | null = null;
    let nearest = WALK_GAME_PICK_UP_MM;
    for (const [part, item] of this.items) {
      if (item.heldBy !== null || (partId !== undefined && item.partId !== partId) || !walkCheckpointReached(item.at, role.at, WALK_GAME_PICK_UP_MM)) continue;
      const mm = walkDistanceMm(item.at, role.at);
      if (mm > nearest) continue;
      nearest = mm;
      best = { ...item, part };
    }
    return best;
  }

  /** The nearest thing a person could pick up from where they stand. */
  reachable(roleId: string): { readonly partId: string; readonly name: string } | null {
    const found = this.nearestItem(this.roles.get(roleId));
    return found && { partId: found.partId, name: found.name };
  }

  /** A person's word on where they stood as they did something, when it is near where they were last seen: news of it may be on its way. */
  private stood(role: Role | undefined, at: RunPoint | undefined): void {
    if (role && !role.npc && at && (role.at === null || walkDistanceMm(role.at, at) <= WALK_GAME_PICK_UP_MM)) role.at = at;
  }

  /** A person picks up the nearest thing they can reach, or `partId` when they can reach that. False when there is none. `at`: where they stood. */
  pickUp(roleId: string, partId?: string, at?: RunPoint): boolean {
    this.goOn();
    const role = this.roles.get(roleId);
    this.stood(role, at);
    const found = this.nearestItem(role, partId);
    if (!found || !role) return false;
    this.take(role, found.part, this.elapsed);
    this.settle();
    return true;
  }

  /** The open objective that what this person carries would do if they set it down here. */
  wantedHere(roleId: string): WalkGameObjective | null {
    const role = this.roles.get(roleId);
    const wanted = role && this.wantedAt(role);
    return wanted === undefined ? null : this.tasks[wanted]?.spec ?? null;
  }

  /** The open objective that setting it down at `at` would do: where they stand, unless they are putting it somewhere. */
  private wantedAt(role: Role, at: RunPoint | null = role.at): number | undefined {
    return [...role.cast.open].find((i) => {
      const task = this.tasks[i];
      return task?.area && isKnownObjective(task.spec) && task.spec.kind === "bring" && task.spec.part === role.carrying && at !== null && inArea(task.area, at);
    });
  }

  /** A person sets down what they carry, where they stand, or in place when an open objective wants it here. */
  putDown(roleId: string, at?: RunPoint): boolean {
    this.goOn();
    const role = this.roles.get(roleId);
    this.stood(role, at);
    if (!role?.at || !role.carrying || !this.playing()) return false;
    this.setDown(role, this.elapsed);
    this.settle();
    return true;
  }

  /** Why this role can't use a part by hand now, in the game's words; null when they can. Ask before the part moves. */
  refusal(roleId: string, partId: string, interactionId: string): string | null {
    if (!this.playing()) return null;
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
  step(seconds: number, feet: ReadonlyMap<string, RunPoint> = new Map()): readonly WalkGameEffect[] {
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

  private pass(seconds: number, feet: ReadonlyMap<string, RunPoint>): void {
    const limit = this.game.timeLimitSeconds ?? Infinity;
    const began = this.elapsed;
    const end = Math.min(began + seconds, limit);
    for (let last = false; !last && this.playing();) {
      const due = Math.min(this.rules.next(), ...this.timers.map((t) => t.next));
      const to = Math.min(end, Math.max(due, this.elapsed));
      const span = to - this.elapsed;
      last = to >= end;
      this.elapsed = to;
      for (const role of this.roles.values()) {
        if (role.npc) this.walkNpc(role, span);
        else {
          if (role.doing.list.length > 0) for (let left = span; left > NO_TIME;) left -= this.behave(role, left);
          if (last) this.walkPerson(role, end - began, role.doing.list.length > 0 ? role.at : feet.get(role.id) ?? null);
        }
        if (this.over()) break;
      }
      this.drain();
      if (this.playing() && due <= to + NO_TIME) this.ring(to);
    }
    if (this.playing() && this.elapsed >= limit - NO_TIME) this.end("time_up");
  }

  /** The timers and waiting rules whose time has come. */
  private ring(at: number): void {
    for (const timer of this.timers) {
      if (timer.next > at + NO_TIME) continue;
      timer.next = timer.every ? timer.next + timer.seconds : Infinity;
      this.happen({ kind: "timer", seconds: timer.seconds, every: timer.every }, at);
    }
    this.rules.chain();
    for (const { event, word } of this.rules.due(at)) {
      if (!this.playing()) break;
      this.carryOut(word, event, at);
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
      objectives: this.tasks.map(({ spec, openedAt, doneAt, late, stayed, stuck }) => ({
        id: spec.id, role: spec.role, label: spec.label, late,
        state: doneAt !== null ? "done" : openedAt !== null ? "open" : "waiting",
        progress: doneAt !== null ? 1 : isKnownObjective(spec) && spec.kind === "stay" ? stayed / spec.seconds : 0,
        openedAtSeconds: openedAt, doneAtSeconds: doneAt,
        ...(stuck !== null && doneAt === null ? { stuck } : {}),
      })),
      roles: [...this.casts.values()].map((cast) => ({
        id: cast.spec.id, name: cast.spec.name, npc: this.seatsOf(cast).every((r) => r.npc),
        walkedMm: cast.walkedMm, walkingSeconds: cast.walking, workingSeconds: cast.working, waitingSeconds: cast.waiting, done: cast.done, objectives: cast.total,
      })),
      penalties: this.penalties.map(({ id, label, points }, i) => ({ id, label, points, times: this.penaltyTimes[i] ?? 0 })),
      carrying: Object.fromEntries([...this.roles.values()].flatMap((r) => (r.npc || !r.carrying ? [] : [[r.id, this.items.get(r.carrying)?.name ?? ""]]))),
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
    for (const [part, { at, from, raisedMm, heldBy }] of this.items) {
      if (heldBy !== null) say(heldBy, "item", part);
      else if (at !== from) say([Math.round(at.x), Math.round(at.y), Math.round(at.z), Math.round(raisedMm)], "item", part);
    }
    // Keep the existing item entry across a handoff even while the model lacks the part.
    for (const [part, role] of this.missingGrips) say(role.id, "item", part);
    for (const role of this.roles.values()) this.saveRole(role, say);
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
    this.penalties.forEach(({ id }, i) => { if (this.penaltyTimes[i]) say(this.penaltyTimes[i] ?? 0, "penalty", id); });
    for (const [part, interaction] of this.sentParts.values()) {
      const is = this.toSend.get(`${part}:${interaction}`) ?? this.now.reading(part, interaction) ?? this.now.state(part, interaction);
      if (is !== undefined && is !== null) say(is, "part", part, interaction);
    }
    return out;
  }

  private saveRole(role: Role, say: <K extends WalkStateKind>(value: WalkStateOf<K>, kind: K, ...names: readonly string[]) => void): void {
    const { id, npc, inside, at, doing, put } = role;
    say([npc ? 1 : 0, ...inside], "seat", id);
    if (put && !npc) say(put, "put", id);
    if (!npc || !at) return;
    const turn = turnOf(role);
    const { told } = role;
    const astray = !told || walkDistanceMm(toldPlace(told, this.elapsed), at) > ASTRAY_MM;
    const walking = role.toward?.step === this.steps && walkDistanceMm(at, role.toward.to) > 1 ? role.toward.to : null;
    if (astray || (!walking && told.length === 5 && Math.abs(((turn - told[4] + 540) % 360) - 180) > TURNED_DEG)) {
      const here = [hundredths(this.elapsed), Math.round(at.x), Math.round(at.y), Math.round(at.z)] as const;
      role.told = walking
        ? [...here, Math.round(walking.x), Math.round(walking.y), Math.round(walking.z), hundredths(this.elapsed + walkDistanceMm(at, walking) / role.cast.speed)]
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
    const state = was.save();
    const tasks = new Set(was.tasks.map(({ spec }) => spec.id));
    const fresh = Object.entries(this.save()).filter(([key]) => {
      const { kind, name = "" } = readWalkStateKey(key) ?? {};
      return kind === "objective" ? !tasks.has(name) : (kind === "seat" || kind === "npc" || kind === "does") && !was.casts.has(walkRoleOf(name));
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
    this.followed ??= { ahead: 0 };
    this.followed.ahead = seconds - this.elapsed;
    if (Math.abs(this.followed.ahead) > DRIFT_SECONDS) {
      this.elapsed = seconds;
      this.followed.ahead = 0;
    }
    if (gone.length === 0 && Object.keys(set).length === 0) return;
    // Who there is comes first: other entries name them.
    const entries: [string, WalkStateValue | undefined][] = [...gone.map((key): [string, undefined] => [key, undefined]), ...Object.entries(set)];
    const first = (key: string) => (readWalkStateKey(key)?.kind === "seat" ? 0 : 1);
    for (const [key, value] of entries.sort((a, b) => first(a[0]) - first(b[0]))) this.standAt(key, value);
    this.version++;
    this.left = 0;
    for (const cast of this.casts.values()) {
      cast.open.clear();
      cast.done = 0;
    }
    this.lastDoneAt = 0;
    this.tasks.forEach((task, i) => {
      const cast = this.casts.get(task.spec.role);
      task.waitingFor = task.before.filter((n) => this.tasks[n]?.doneAt === null).length;
      if (task.doneAt === null) {
        this.left++;
        if (task.openedAt !== null) cast?.open.add(i);
      } else {
        if (cast) cast.done++;
        this.lastDoneAt = Math.max(this.lastDoneAt, task.doneAt);
      }
    });
  }

  /** Stand one entry where it is told, or as the game starts it when it is gone. */
  private standAt(key: string, value: WalkStateValue | undefined): void {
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
      case "counter": {
        const own = this.own.get(name);
        const spec = this.game.counters?.find((c) => c.id === name);
        if (own && more && this.roles.has(more)) own.at.set(more, read("counter") ?? own.start);
        else if (!own && this.counters.has(name)) this.counters.set(name, read("counter") ?? spec?.start ?? 0);
        return;
      }
      case "item":
        this.takeItem(name, read("item"));
        return;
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

  private takeItem(name: string, is: WalkStateOf<"item"> | null): void {
    const item = this.items.get(name);
    const holder = typeof is === "string" ? this.roles.get(is) : undefined;
    if (!item) {
      this.missingGrips.delete(name);
      if (holder && !holder.npc && !holder.carrying && !this.bound.parts.has(name) && this.game.bindings.parts?.[name] && this.game.items?.some(({ part }) => part === name)) {
        this.forgetGrip(holder);
        this.missingGrips.set(name, holder);
      }
      return;
    }
    const before = item.heldBy;
    if (before !== null && before !== holder?.id) {
      const held = this.roles.get(before);
      if (held?.carrying === name) held.carrying = null;
    }
    if (holder) {
      this.forgetGrip(holder);
      item.heldBy = holder.id;
      holder.carrying = name;
      if (before !== holder.id) this.effects.push({ type: "pick", role: holder.id, partId: item.partId });
      return;
    }
    // Whoever had it is gone from this game: it lies where it was last.
    const [x, y, z, raisedMm] = Array.isArray(is) ? is : [item.from.x, item.from.y, item.from.z, 0];
    const moved = before !== null || item.at.x !== x || item.at.y !== y || item.at.z !== z || item.raisedMm !== raisedMm;
    item.heldBy = null;
    item.at = Array.isArray(is) ? { x, y, z } : item.from;
    item.raisedMm = raisedMm;
    if (moved) this.effects.push({ type: "drop", role: before ?? "", partId: item.partId, at: { x, y, z: z + raisedMm } });
  }

  private takeSeat(id: string, is: WalkStateOf<"seat"> | null): void {
    const was = this.roles.get(id);
    if (was && (!is || is[0] === 1)) this.forgetGrip(was);
    if (!is) {
      if (was?.carrying) this.takeItem(was.carrying, null);
      this.roles.delete(id);
      for (const { at } of this.own.values()) at.delete(id);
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
        if (!role.npc) role.at = feet.get(role.id) ?? null;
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

  /** Every objective is done, so nothing more counts but what that sets off. */
  private over(): boolean {
    return !this.playing() || (this.left === 0 && this.tasks.length > 0);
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
      for (const word of this.rules.happened(event, at)) {
        if (!this.playing()) break;
        this.carryOut(word, event, at);
      }
    }
    this.queue.length = 0;
    if (this.playing() && this.over()) this.win(this.lastDoneAt);
  }

  /** Do one thing a rule or an NPC's list says. A name with nothing behind it does nothing. */
  private carryOut(word: WalkDo, event: WalkHappening, at: number, by?: string): void {
    for (const act of walkActions(word, event, this.now)) {
      if (!this.playing()) return;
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
          this.effects.push({ type: "say", text: act.text, seconds: act.seconds ?? DEFAULT_WALK_SAY_SECONDS, ...where, ...(by !== undefined && !place ? { role: by } : {}) });
          break;
        case "sound":
          this.effects.push({ type: "sound", sound: act.sound, ...where });
          break;
        case "move": {
          const who = act.role ?? event.role;
          for (const role of [...this.roles.values()]) if (place && (who === undefined ? !role.npc : isWalkSeatOf(who, role.id))) this.put(role, place, at);
          break;
        }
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

  private put(role: Role, place: WalkArea, at: number): void {
    role.goal = null;
    role.doing.route = null;
    role.at = place.at;
    if (place.faces) role.heading = { x: Math.cos(((place.turnDeg ?? 0) * Math.PI) / 180), y: Math.sin(((place.turnDeg ?? 0) * Math.PI) / 180) };
    this.version++;
    this.moved(role, place.at, place.faces ? place.turnDeg ?? 0 : undefined);
    this.cross(role, place.at, place.at, at);
  }

  private moved(role: Role, at: RunPoint, turnDeg?: number): void {
    role.put = [(role.put?.[0] ?? 0) + 1, Math.round(at.x), Math.round(at.y), Math.round(at.z), turnDeg === undefined ? "" : Math.round(turnDeg)];
    this.effects.push({ type: "move", role: role.id, at, ...(turnDeg !== undefined ? { turnDeg } : {}) });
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
    if (!task || !cast) return;
    task.openedAt = at;
    task.openedBy = press;
    cast.open.add(i);
    this.version++;
    const { spec } = task;
    // A person who got ahead (the door already open, the thing already there) isn't asked to undo it and do it again.
    if (!isKnownObjective(spec) || this.seatsOf(cast).every((r) => r.npc)) return;
    if (spec.kind === "use" && spec.state !== undefined && this.now.state(spec.part, spec.interaction) === spec.state) this.finish(i, at);
    else if (spec.kind === "bring") {
      const there = this.itemAt(spec.part);
      if (there && task.area && inArea(task.area, there)) this.finish(i, at);
    }
  }

  /** `by`: who did it, when someone did. */
  private finish(i: number, at: number, press?: Press, by?: string): void {
    const task = this.tasks[i];
    const cast = task && this.casts.get(task.spec.role);
    if (!task || !cast || task.doneAt !== null || task.openedAt === null) return;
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
      return spec && isKnownObjective(spec) && spec.kind === "use" && spec.interaction === interactionId && names.includes(spec.part) && (spec.state === undefined || spec.state === state);
    });
    if (i !== undefined) this.finish(i, at, press, role.id);
  }

  /** Someone the game walks uses a part by hand. Null when it moved, otherwise why not. */
  private useByHand(role: Role, use: { readonly part: string; readonly interaction: string; readonly state?: string }, at: number): string | null {
    const partId = this.bound.parts.get(use.part);
    if (partId === undefined) return `this model has nothing for "${use.part}"`;
    const press: Press = { element: partId, use: use.interaction };
    this.pressing = press;
    this.sentParts.set(`${use.part}:${use.interaction}`, [use.part, use.interaction]);
    this.toSend.delete(`${use.part}:${use.interaction}`);
    const refused = this.refusal(role.id, partId, use.interaction) ?? this.parts.send(partId, use.interaction, use.state, true);
    this.pressing = null;
    if (refused === null) this.useCounts(role, press, use.state ?? this.parts.stateOf(partId, use.interaction), at);
    return refused;
  }

  private take(role: Role, part: string, at: number): void {
    const item = this.items.get(part);
    if (!item) return;
    this.forgetGrip(role);
    item.heldBy = role.id;
    role.carrying = part;
    this.version++;
    this.effects.push({ type: "pick", role: role.id, partId: item.partId });
    this.happen({ kind: "pick", part, role: role.id }, at);
  }

  /** Set down what they carry: in place when an open objective wants it here, otherwise where they stand or at `to`. */
  private setDown(role: Role, at: number, to?: RunPoint): void {
    const wanted = this.wantedAt(role, to);
    this.place(role, to, wanted === undefined ? undefined : this.tasks[wanted], at);
    if (wanted !== undefined) this.finish(wanted, at, undefined, role.id);
  }

  private place(role: Role, to: RunPoint | undefined, wantedBy: Task | undefined, at: number): void {
    const part = role.carrying;
    const item = part ? this.items.get(part) : undefined;
    if (!part || !item || !role.at) return;
    item.at = wantedBy?.area?.at ?? to ?? role.at;
    item.heldBy = null;
    role.carrying = null;
    this.version++;
    const spec = wantedBy?.spec;
    const raised = spec && isKnownObjective(spec) && spec.kind === "bring" ? spec.heightMm ?? 0 : 0;
    item.raisedMm = raised;
    this.effects.push({ type: "drop", role: role.id, partId: item.partId, at: { ...item.at, z: item.at.z + raised } });
    this.happen({ kind: "drop", part, role: role.id, at: item.at }, at);
  }

  private walkPerson(role: Role, seconds: number, foot: RunPoint | null): void {
    const before = role.at;
    role.at = foot;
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
      if (role.carrying && (spec.kind !== "bring" || spec.part !== role.carrying)) continue;
      if (spec.kind !== "bring" || role.carrying === spec.part) return this.goalAt(role.at, i, area.at, false, spec.kind === "use" || spec.kind === "bring");
      const at = this.itemAt(spec.part);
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

  /** Walk towards a point for as long as there is. The seconds it took. */
  private stride(role: Role, from: RunPoint, to: RunPoint, left: number, there: () => void): number {
    const mm = walkDistanceMm(from, to);
    const share = mm > role.cast.speed * left ? (role.cast.speed * left) / mm : 1;
    if (mm > 0) {
      this.turnTo(role, from, to);
      role.toward = { to, step: this.steps };
      const at = share < 1 ? { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share, z: from.z + (to.z - from.z) * share } : to;
      role.at = at;
      role.cast.walkedMm += mm * share;
      this.cross(role, from, at, this.elapsed - left);
    }
    const seconds = (mm * share) / role.cast.speed;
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
      if (spec.kind === "bring" && at && walkDistanceMm(at, goal.target) < 1) this.take(role, spec.part, now);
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
      const refused = this.useByHand(role, spec, now);
      if (refused !== task.stuck) this.version++;
      task.stuck = refused;
      if (refused !== null) {
        task.retryAt = now + TRY_AGAIN_SECONDS;
        return 0;
      }
    }
    if (spec.kind === "bring") this.place(role, undefined, task, now);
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
        this.carryOut(b, { kind: "does", role: role.id }, this.elapsed - left, role.id);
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
        const target = role.carrying ? null : this.itemAt(b.part);
        const took = target ? this.walkTo(role, at, target, true, left) : null;
        if (took !== null) return { took, over: false };
        if (target) this.take(role, b.part, now);
        return { took: 0, over: true };
      }
      case "drop": {
        const place = b.place === undefined ? undefined : this.bound.places.get(b.place);
        if (!role.carrying || (b.place !== undefined && !place)) return { took: 0, over: true };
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
    for (const effect of play.step(step)) keep({ atSeconds: play.secondsPlayed(), ...effect });
  }
  return { ...play.status(), log };
}
