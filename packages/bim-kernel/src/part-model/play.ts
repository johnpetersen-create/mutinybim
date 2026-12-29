import { modelShapeParams, paramValue, type PartTypeDefinition } from "../parts";
import type { ParamValue } from "../types";
import type { Usable } from "../use/usable";
import { partPoser } from "./engine";
import { DEFAULT_INTERACTION_SECONDS, interactionAction, interactionStateIndex, partInteractions, type InteractionLevel, type PartInteraction } from "./interactions";
import { isPartModel3 } from "./schema-3";

const NONE: readonly PartInteraction[] = Object.freeze([]);
const playable = new WeakMap<PartTypeDefinition, readonly PartInteraction[]>();

/**
 * The interactions a walk can carry out. Moving a part turns its joints, so a
 * state that would redraw a body's shape is left out: a new solid each frame
 * is no way to swing a door. `partTypeIssues` refuses one a type declares;
 * this also drops one read from positions made for other uses.
 */
export function playInteractions(def: PartTypeDefinition): readonly PartInteraction[] {
  const known = playable.get(def);
  if (known) return known;
  const all = partInteractions(def);
  let out = NONE;
  if (all.length > 0) {
    const moves = def.model !== undefined && isPartModel3(def.model);
    const shape = moves ? modelShapeParams(def) : new Set<string>();
    out = all.filter((i) => i.mover !== undefined || !i.states || (moves && i.states.every((s) => Object.keys(s.values).every((name) => !shape.has(name)))));
  }
  playable.set(def, out);
  return out;
}

/** Something placed in the model, as play reads it: a part, or anything else people can use. */
export interface PlayablePart {
  readonly definition?: PartTypeDefinition;
  /** Placement/geometry revision when a host binds reach to historical geometry. */
  readonly geometryRevision?: string;
  /** What people can do with it. Absent: what its type says. Keep the same list while it means the same. */
  readonly uses?: readonly Usable[];
  readonly values: Readonly<Record<string, ParamValue>>;
}

/**
 * One thing that happened while people walked: something was used, or went
 * back by itself, and this is what it is now. Plain data with no scene and no
 * model in it, so a game, a score, a log or another walker's screen reads the
 * same event.
 */
export interface UseEvent {
  /** The element's id. */
  readonly element: string;
  /** Which of its uses, by id. */
  readonly use: string;
  /** The number of the state it went to, or the level it was turned to. */
  readonly value: number;
  /** That state's name. */
  readonly state?: string;
  /** Why: the person here used it, someone else in the walk did, a game's rule or NPC sent it, a signal reached it, or it went back by itself. */
  readonly cause: "used" | "peer" | "sent" | "signal" | "returned";
  /** It already stood there, so nothing moved: two people opened one door at once. */
  readonly still?: true;
  /** A person tried it, and it had nothing to work from, so it is where it was: "No power". */
  readonly without?: string;
}

/** Where one use stands: the same three facts an event carries. */
export type UseState = Pick<UseEvent, "element" | "use" | "value">;

/** Sender's wall clock and an identity unique to one walk. A clock offset may
 * change which action wins, but never changes the order another peer reads. */
export interface UseOrder { readonly at: number; readonly origin: string; readonly seq: number; readonly eye?: readonly [number, number, number]; }
export interface OrderedUse extends UseState {
  readonly order: UseOrder;
  readonly reached?: readonly UseState[];
  readonly lead: number;
  /** Playback time since the last action, sent only in a greeting. Outside the action identity. */
  readonly elapsedMs?: number;
}
// Maximum delay and travel in each direction, plus the longest hold (interactions.ts).
export const MAX_WALK_ELAPSED_MS = (2 * (60 + 60) + 600) * 1000;
// Four actions per presence at twelve poses/sec. Leave a full second for
// delivery and retries before the three-second greeting deadline. The budget
// covers the entire session including unreachable actions and both sides of
// quarantined identities. Never discard a prefix and replay from the wrong base.
export const MAX_WALK_ACTIONS = 96;

/** A local control that drives other controls needs ordered replay. Discover
 * the dependency on the part itself, including custom and renamed mechanisms. */
export function hasLocalControls(_part: PlayablePart, uses: readonly Usable[]): boolean {
  return uses.some(u => u.trigger === "use" && u.moves?.length) &&
    uses.every(u => (u.states || u.level) && (u.moves ?? []).every(id =>
      uses.some(target => target.id === id && target.trigger === "signal")));
}

const orderOf = (a: UseOrder, b: UseOrder): number => a.at - b.at || (a.origin < b.origin ? -1 : a.origin > b.origin ? 1 : a.seq - b.seq);
const keyOf = ({ origin, seq }: UseOrder): string => JSON.stringify([origin, seq]);
const sameAction = (a: OrderedUse, b: OrderedUse): boolean => a.element === b.element && a.use === b.use &&
  a.value === b.value && a.lead === b.lead && a.order.at === b.order.at &&
  JSON.stringify(a.reached ?? []) === JSON.stringify(b.reached ?? []) &&
  JSON.stringify(a.order.eye) === JSON.stringify(b.order.eye);

interface OrderedPart {
  readonly base: PlayablePart;
  readonly actions: OrderedUse[];
  readonly conflicts: Map<string, readonly OrderedUse[]>;
  latest?: { readonly order: UseOrder; readonly started: number };
  at: number;
  clock: number;
}
interface WriteIntent { readonly use: Usable; readonly seconds: number; readonly clearMm: number | undefined; }

/** What is on and off around the things people use (`EffectRun`). */
export interface PlayEffects {
  /** Whether an element has what it works from. */
  isSupplied(elementId: string): boolean;
  /** What to tell a person about an element that hasn't; null when it has. */
  without(elementId: string): string | null;
  /** Whether it runs; null when nothing says. */
  isRunning(elementId: string): boolean | null;
  /** Turn a node on or off. */
  put(node: string, on: boolean): void;
  /** Hear which elements a change reached. Returns what stops it. */
  onChange(listener: (elementIds: ReadonlySet<string>) => void): () => void;
}

interface Tween {
  readonly use: Usable;
  readonly from: ParamValue | undefined;
  readonly to: ParamValue;
  readonly seconds: number;
  /** It doesn't move while a person is this close, millimetres. */
  readonly clearMm: number | undefined;
  /** How long it waits before it sets off, and how much of that is left. */
  readonly delay: number;
  wait: number;
  elapsed: number;
  /** Someone else's word on where it stands, so nothing is in its way. */
  readonly atOnce: boolean;
}

interface Played {
  part: PlayablePart;
  /** Values play has changed. The part's own stand for the rest. */
  readonly changed: Record<string, ParamValue>;
  /** Values that stand where someone else said (`place`), and nobody here has worked since. */
  readonly told: Set<string>;
  readonly tweens: Map<string, Tween>;
  /** Interactions on their way back to their first state, by id: seconds left. */
  readonly returning: Map<string, number>;
  /** The `run` uses going round now, by id, and how far round each is from 0 to 1. */
  readonly running: Map<string, number>;
  /** The state or level each use was last put in, by id. Several states, and several uses, can have the same values. */
  readonly went: Map<string, number>;
  readonly written: Map<string, WriteIntent>;
  /** Used since the last step, so the host hears of it even when nothing has to move. */
  touched: boolean;
}

/** A value on its way, and how many seconds of this step it moves for. */
interface Going {
  readonly name: string;
  readonly tween: Tween;
  readonly by: number;
}

interface Heard {
  readonly id: string;
  readonly interaction: Usable;
}

/** Interactions waiting on each signal value. */
type Listeners = Map<string, Heard[]>;

const posers = new WeakMap<PartTypeDefinition, ReturnType<typeof partPoser>>();

/** Whether the part's joints reach a state's values. One past a joint's limit is drawn nowhere, so it can't be sent there. */
function stands(def: PartTypeDefinition, values: Readonly<Record<string, ParamValue>>): boolean {
  let pose = posers.get(def);
  if (pose === undefined) posers.set(def, (pose = partPoser(def)));
  return pose === null || pose(values) !== null;
}

const ease = (t: number) => t * t * (3 - 2 * t);

/** How far along its move it is, 0 to 1. One that takes no time takes this step. */
const along = ({ seconds }: Tween, elapsed: number, by: number) => Math.min(1, elapsed / (seconds > 0 ? seconds : by));

/** What a value is this much of the step on. */
function valueAt({ tween, by }: Going, share: number): ParamValue | undefined {
  const { from, to } = tween;
  const t = along(tween, tween.elapsed + by * share, by);
  // Anything that isn't a number has nothing between, so it changes halfway.
  return typeof from === "number" && typeof to === "number" ? from + (to - from) * ease(t) : t >= 0.5 ? to : from;
}

const usesOf = (part: PlayablePart): readonly Usable[] => part.uses ?? (part.definition ? playInteractions(part.definition) : NONE);

/** What a value is before anyone moves it. One that only a walk knows starts in the first state, or at the level's start. */
function authored(part: PlayablePart, use: Usable, name: string): ParamValue | undefined {
  const own = part.definition ? paramValue(part.definition, part.values, name) : part.values[name];
  return own ?? (use.level?.param === name ? use.level.start : use.states?.[0]?.values[name]);
}

/** The nearest value the level can be set to: a step from its least, or its most, which a step need not land on. */
export function levelValue(level: InteractionLevel, value: number): number {
  const steps = Math.round((value - level.min) / level.step);
  const step = Math.min(level.max, Math.max(level.min, level.min + steps * level.step));
  const at = level.max - value < Math.abs(value - step) ? level.max : step;
  // 0.1 + 0.2: keep the digits a step has, and no more.
  return Math.round(at * 1e6) / 1e6;
}

/** Where using it once takes it from `at`, the number of its state or its level: the next state, round to the first, or `turn` steps of its level, no further than its limits. */
export function useStep(use: Usable, at: number, turn = 1): number {
  if (!use.level) return (at + 1) % (use.states?.length || 1);
  // From between two steps, as at a limit no step lands on, the first turn is to the next one along.
  const { min, step } = use.level;
  const steps = Math.round(((at - min) / step) * 1e6) / 1e6;
  return levelValue(use.level, min + ((turn < 0 ? Math.ceil(steps) : Math.floor(steps)) + turn) * step);
}

/** The values that put it there. */
export function useValues({ level, states }: Pick<Usable, "level" | "states">, at: number): Readonly<Record<string, ParamValue>> {
  return level ? { [level.param]: at } : (states?.[at]?.values ?? {});
}

/** Where a use stands before anyone moves it: the number of its state, -1 between states, or its level. */
export function useRest(part: PlayablePart, use: Usable): number {
  if (!use.level) return interactionStateIndex(use, (name) => authored(part, use, name));
  const at = authored(part, use, use.level.param);
  return typeof at === "number" ? at : use.level.start;
}

/** How far along its travel a use is, 0 in its first state or at its least and 1 at its last: what a mover draws from. */
export function useFraction(use: Usable, values: Readonly<Record<string, ParamValue>>): number {
  const { level, states } = use;
  if (level) {
    const at = values[level.param];
    return ((typeof at === "number" ? at : level.start) - level.min) / (level.max - level.min);
  }
  const [first, last] = [states?.[0]?.values, states?.at(-1)?.values];
  for (const [name, from] of Object.entries(first ?? {})) {
    const to = last?.[name];
    if (typeof from !== "number" || typeof to !== "number" || from === to) continue;
    const at = values[name];
    return Math.min(1, Math.max(0, ((typeof at === "number" ? at : from) - from) / (to - from)));
  }
  return 0;
}

/** Shared label for use-key prompts. A short target such as "A" must
 * still appear beside "Grab", even though it occurs inside the verb. */
export function walkActionLabel(action: string, name: string): string {
  const target = name.trim().toLowerCase();
  const given = action.trim().toLowerCase();
  if (!target || given === target || (" " + given + " ").includes(" " + target + " ")) return action;
  return `${action} · ${name}`;
}

/** What to say beside the use key. `mark` names the element when the use has a value to show. */
export function usePrompt(use: Usable, value: number, mark = ""): string {
  if (use.level) return `Adjust ${mark.trim() || use.name} · − / + · Walk simulation`;
  const action = interactionAction(use, value) ?? "Press";
  return walkActionLabel(action, use.name);
}

/**
 * What people have used in one walk, and where each thing is now. It holds no
 * scene and writes no model: a host steps it once a frame and draws what it
 * names, so a viewer, a test and a game script share the same rules.
 *
 * A step costs the things still moving, never the things in the model.
 */
export class PartPlay {
  private readonly played = new Map<string, Played>();
  private readonly moving = new Set<string>();
  private listeners: Listeners | null = null;
  /** The last use's targets in the order they moved, before a later one could overwrite an earlier one's values. */
  private lastReached: { element: string; use: string; states: UseState[] } | undefined;
  private effects: PlayEffects | null = null;
  private unhear: (() => void) | null = null;
  /** Something that went round has stopped since the last step. */
  private stopped = false;
  private readonly ordered = new Map<string, OrderedPart>();
  private readonly unordered = new Set<string>();
  private orderStopped = false;
  /** Only an arithmetic increment per frame, never a walk over the history. */
  private clock = 0;

  /** Ordered replay is for one independently worked part, with no external
   * effect/supply/signal. Linked machines need their own shared authority. */
  canOrder(id: string): boolean {
    if (this.orderStopped || this.unordered.has(id)) return false;
    const part = this.find(id);
    const uses = part && usesOf(part);
    return !!part && !!uses?.length && (this.orderedScope?.(part, uses) ?? true) && uses.every((u) =>
      (u.trigger === "use" || u.trigger === "signal") &&
      !u.works && !u.needsSupply && !u.hears && !u.link && !u.signal && u.mover === undefined && (u.moves?.length ?? 0) <= 16);
  }

  orderingAvailable(): boolean { return !this.orderStopped; }

  /** A mixed or incomplete walk falls back to ordinary use. Retain the actual
   * drawing, values and running tweens; never restart from a lost journal. */
  stopOrdering(): void {
    this.orderStopped = true;
    this.ordered.clear();
  }

  orderedActions(): OrderedUse[] {
    return [...this.ordered.values()].flatMap(({ actions, conflicts, latest }) => {
      const elapsedMs = latest ? Math.min(MAX_WALK_ELAPSED_MS, Math.round((this.clock - latest.started) * 1000)) : 0;
      const greeting = actions.map((action) => elapsedMs > 0 && action.order === latest?.order ? { ...action, elapsedMs } : action);
      return [...greeting, ...[...conflicts.values()].flat()];
    });
  }

  hasOrdered(id: string): boolean { return this.ordered.has(id); }

  /** Replay a complete greeting once per part, rather than replaying each
   * prefix and rebuilding the geometry for every intermediate state. */
  joinOrdered(history: readonly OrderedUse[]): number {
    if (history.length > MAX_WALK_ACTIONS) return 0;
    const groups = new Map<string, OrderedUse[]>();
    for (const input of history) {
      const group = groups.get(input.element) ?? [];
      group.push(input);
      groups.set(input.element, group);
    }
    let at = 0;
    for (const [id, group] of groups) {
      let changed: OrderedUse | undefined;
      for (const input of group) {
        if (this.remember(input)) changed = input;
        if (this.journalFull()) break;
      }
      const record = this.ordered.get(id);
      if (!record) continue;
      record.actions.sort((a, b) => orderOf(a.order, b.order));
      // Only an exact match of the complete part journal can age a duplicate.
      // In particular, never age a new live press on a shorter prefix.
      const coherent = !record.conflicts.size && record.actions.length === group.length &&
        group.every((input, i) => {
          const local = record.actions[i];
          return local && keyOf(local.order) === keyOf(input.order) && sameAction(local, input);
        });
      const aged = coherent ? group.find(a => a.elapsedMs && Number.isSafeInteger(a.elapsedMs) &&
        a.elapsedMs > 0 && a.elapsedMs <= MAX_WALK_ELAPSED_MS) : undefined;
      const fresher = aged?.elapsedMs && record.latest && keyOf(aged.order) === keyOf(record.latest.order)
        && aged.elapsedMs > (this.clock - record.latest.started) * 1000;
      const input = changed ?? (fresher ? aged : undefined);
      if (!input) continue;
      this.replay(record, input, "join", false, aged);
      if (record.latest) at = Math.max(at, record.latest.order.at);
      if (this.journalFull()) {
        this.stopOrdering();
        break;
      }
    }
    return at;
  }

  private journalFull(): boolean {
    let retained = 0;
    for (const item of this.ordered.values()) retained += item.actions.length + 2 * item.conflicts.size;
    return retained >= MAX_WALK_ACTIONS;
  }

  /** Work one independent part in the order its actions have, not the order
   * packets arrived. A scratch PartPlay calculates target/return intent from
   * the authored baseline; only this part's physical movement is retargeted.
   * The real frame still runs collision/near tests. No replayed work or scores. */
  orderedUse(input: OrderedUse, cause: "used" | "peer" | "join" = "peer"): boolean {
    const added = this.remember(input);
    if (!added) return false;
    const { record, action, conflict } = added;
    record.actions.sort((a, b) => orderOf(a.order, b.order));
    const admitted = this.replay(record, action, cause, conflict, cause === "join" ? input : undefined);
    // Keep current values and motion when returning to ordinary controls.
    if (this.journalFull()) this.stopOrdering();
    return admitted;
  }

  private remember(input: OrderedUse) {
    const { elapsedMs = 0, ...action } = input;
    if (!Number.isSafeInteger(elapsedMs) || elapsedMs < 0 || elapsedMs > MAX_WALK_ELAPSED_MS) return null;
    const { element: id, use: useId, order, value, lead } = action;
    if (!this.canOrder(id) || !Number.isSafeInteger(order.at) || order.at < 0 ||
        !Number.isSafeInteger(order.seq) || order.seq < 0 || !order.origin ||
        !Number.isFinite(value) || !Number.isFinite(lead) || lead < 0 || lead > 1) return null;
    const part = this.find(id);
    const use = part && usesOf(part).find((u) => u.id === useId);
    if (!part || use?.trigger !== "use" || (!use.states && !use.level)) return null;
    const record: OrderedPart = this.ordered.get(id) ?? { base: part, actions: [], conflicts: new Map<string, readonly OrderedUse[]>(), at: order.at, clock: this.clock };
    const key = keyOf(order);
    if (record.conflicts.has(key)) return null;
    const earlier = record.actions.find((a) => keyOf(a.order) === key);
    if (earlier && sameAction(earlier, action)) return null;
    // A repeated identity must describe exactly one action. Neither conflicting
    // version is replayed; pass both along in greetings so a late peer can
    // reach the same quarantine decision.
    const conflict = earlier !== undefined;
    if (earlier) {
      record.conflicts.set(key, [earlier, action]);
      record.actions.splice(record.actions.indexOf(earlier), 1);
    } else record.actions.push(action);
    this.ordered.set(id, record);
    return { record, action, conflict };
  }

  private replay(record: OrderedPart, action: OrderedUse, cause: "used" | "peer" | "join", conflict: boolean, aged?: OrderedUse): boolean {
    const { element: id, use: useId, order } = action;
    const part = record.base;
    const events: UseEvent[] = [];
    let hearing = false;
    const shadow = new PartPlay((element) => element === id ? record.base : null, () => [id],
      (event) => { if (hearing) events.push(event); });
    let at = record.actions[0]?.order.at ?? order.at;
    let reached: UseState[] = [];
    let admitted = false;
    let latest: OrderedUse | undefined;
    const admission = this.orderedAdmission?.(id);
    try {
      for (const one of record.actions) {
        shadow.advance(id, Math.max(0, (one.order.at - at) / 1000));
        at = one.order.at;
        // Keep candidate packets even when not reachable yet: an earlier late
        // action can change the event-time geometry. Re-evaluate every event
        // from the same authored baseline, not today's scene pose.
        if (admission && !admission.accepts(one, shadow.valuesOf(id))) continue;
        latest = one;
        if (one === action) admitted = true;
        hearing = one === action && cause !== "join";
        shadow.use(id, one.use, one.value, hearing && cause === "used" ? "used" : "peer", one.reached, one.lead);
        hearing = false;
        if (one === action) reached = shadow.reachedBy(id, one.use);
      }
    } finally {
      admission?.close();
    }
    // An old packet must not restart a return that had already finished.
    if (cause === "used" && !conflict && !admitted) {
      record.actions.splice(record.actions.indexOf(action), 1);
      if (!record.actions.length && !record.conflicts.size) this.ordered.delete(id);
      return false;
    }
    const now = Math.max(at, record.at + (this.clock - record.clock) * 1000);
    // An idle room can have a long-settled last action. Carry only the
    // simulation time a peer has actually stepped since that action. A
    // duplicate, live action or rejected entry cannot advance the greeting.
    if (!latest) delete record.latest;
    else {
      const age = aged?.elapsedMs && keyOf(aged.order) === keyOf(latest.order) ? aged.elapsedMs / 1000 : 0;
      const started = record.latest?.order === latest.order ? record.latest.started : this.clock;
      record.latest = { order: latest.order, started: Math.min(started, this.clock - age) };
    }
    // Keep this relative age out of the timestamp used to order future actions.
    const playedSince = record.latest ? this.clock - record.latest.started - (at - record.latest.order.at) / 1000 : 0;
    shadow.advance(id, Math.max((now - at) / 1000, playedSince));
    record.at = now;
    record.clock = this.clock;
    const planned = shadow.played.get(id) ?? shadow.playedOf(id, part);
    const actual = this.playedOf(id, part);
    // An old unversioned greeting may have drawn another value before the
    // ordered journal reached us. It is not an action; return those values to
    // the authored baseline unless a real ordered action names them.
    for (const [name, writer] of actual.written) {
      if (planned.written.has(name)) continue;
      const target = authored(part, writer.use, name);
      if (target !== undefined) this.set(actual, writer.use, name, target, writer.seconds, 0, writer.clearMm);
    }
    for (const [name, writer] of planned.written) {
      const target = goal(planned, planned.part, writer.use, name);
      if (target === undefined) continue;
      const pending = actual.tweens.get(name);
      if (pending?.to === target && pending.use === writer.use) continue;
      this.set(actual, writer.use, name, target, writer.seconds, Math.max(0, planned.tweens.get(name)?.wait ?? 0), writer.clearMm);
    }
    actual.returning.clear();
    for (const [name, left] of planned.returning) actual.returning.set(name, left);
    actual.went.clear();
    for (const [name, value] of planned.went) actual.went.set(name, value);
    this.touch(id);
    this.lastReached = { element: id, use: useId, states: reached };
    // The local sender records the exact reached states it chose, so another
    // arrival order does not turn a "next" signal into a different action.
    if (cause === "used" && !conflict && admitted) record.actions[record.actions.indexOf(action)] = { ...action, reached };
    for (const event of events) this.heard?.(event);
    return !conflict && admitted;
  }

  /** Advance a shadow without a frame loop over a long idle gap. In the
   * independent scope it has only finite tweens and one-shot returns. */
  private advance(id: string, seconds: number): void {
    while (seconds > 1e-9 && this.moving.has(id)) {
      const played = this.played.get(id);
      if (!played) break;
      let by = seconds;
      for (const t of played.tweens.values()) {
        const left = Math.max(0, t.wait) + Math.max(0, t.seconds - t.elapsed);
        if (left > 1e-9) by = Math.min(by, left);
      }
      for (const left of played.returning.values()) if (left > 1e-9) by = Math.min(by, left);
      this.step(by);
      seconds -= by;
    }
  }

  private forgetOrder(id: string): void {
    this.ordered.delete(id);
    this.unordered.add(id);
  }

  /**
   * `find` reads one element people can use, null when there is none. `ids`
   * lists them; it is read once, when the first signal is sent. `heard` is
   * told of everything that is used, moved by a signal or goes back.
   */
  constructor(
    private readonly find: (id: string) => PlayablePart | null,
    private readonly ids: () => Iterable<string>,
    private readonly heard?: (event: UseEvent) => void,
    private readonly orderedAdmission?: (id: string) => { accepts(action: OrderedUse, values: Readonly<Record<string, ParamValue>>): boolean; close(): void },
    /** A host's explicit policy can limit ordering to a proven family of parts. */
    private readonly orderedScope?: (part: PlayablePart, uses: readonly Usable[]) => boolean,
  ) {}

  /**
   * What the model's links turn on and off, once they are known: uses that
   * turn something turn it here, one that needs a supply waits for it, and
   * what follows an element moves when that starts or stops. Null: nothing is
   * linked, and everything has what it needs.
   */
  connect(effects: PlayEffects | null): void {
    this.unhear?.();
    this.effects = effects;
    this.unhear = effects?.onChange((ids) => { for (const id of ids) this.runs(id, true); }) ?? null;
    this.linked(this.played.keys());
  }

  /** The links changed what people can use at these. What they already used stands, and turns what it works now. */
  linked(ids: Iterable<string>): void {
    this.listeners = null;
    for (const id of ids) {
      const played = this.played.get(id);
      const part = played && this.find(id);
      if (!part) continue;
      played.part = part;
      for (const { use: useId, value } of this.statesOf(id, played)) {
        const use = usesOf(part).find((u) => u.id === useId);
        if (use) this.work(part, use, value);
      }
    }
  }

  /** Whether an element has what this use moves by. */
  able(id: string, use: Usable): boolean {
    return this.lacks(id, use) === null;
  }

  private lacks(id: string, use: Usable): string | null {
    return use.needsSupply && this.effects ? this.effects.without(id) : null;
  }

  /**
   * Set what follows an element going, or stop it, as its links have it now.
   * A host asks this about what a person comes near; after that every change
   * is heard. It only catches up with what was so already, so nobody is told.
   * True when something began to move.
   */
  started(id: string): boolean {
    return this.runs(id, false);
  }

  private runs(id: string, told: boolean): boolean {
    const running = this.effects?.isRunning(id) ?? null;
    const part = running === null ? null : this.find(id);
    if (!part) return false;
    let moved = false;
    for (const use of usesOf(part)) {
      if (!use.states) continue;
      const round = this.played.get(id)?.running;
      if (use.trigger === "run" && (round?.has(use.id) ?? false) !== running) {
        const played = this.playedOf(id, part);
        if (running) played.running.set(use.id, roundTo(use, (name) => played.changed[name]));
        else {
          played.running.delete(use.id);
          this.stopped = true;
        }
        this.moving.add(id);
        moved = true;
      }
      const goes = running ? use.states.length - 1 : 0;
      if (use.trigger !== "follow" || this.stateIndex(id, use) === goes) continue;
      this.move(id, part, use, goes);
      if (told) this.tell(id, use, goes, "signal");
      moved = true;
    }
    return moved;
  }

  /** The elements with something going round now. */
  goingRound(): string[] {
    return [...this.moving].filter((id) => (this.played.get(id)?.running.size ?? 0) > 0);
  }

  /** Leave what goes round on an element where it is, for want of anyone near enough to see it. `started` sets it going again. */
  rest(id: string): void {
    const played = this.played.get(id);
    if (!played?.running.size) return;
    played.running.clear();
    this.stopped = true;
  }

  /** The part's values now: its own, with whatever play has moved. */
  valuesOf(id: string): Readonly<Record<string, ParamValue>> {
    const played = this.played.get(id);
    return played ? { ...played.part.values, ...played.changed } : (this.find(id)?.values ?? {});
  }

  /** Where one value is, or is on its way to. */
  goalOf(id: string, name: string): ParamValue | undefined {
    return this.played.get(id)?.tweens.get(name)?.to ?? this.valuesOf(id)[name];
  }

  /** Whether anyone moved or set this value here, so an older account of it doesn't count. */
  worked(id: string, name: string): boolean {
    const played = this.played.get(id);
    return played !== undefined && (played.tweens.has(name) || Object.hasOwn(played.changed, name));
  }

  inMotion(): boolean { return this.moving.size > 0; }

  /** Snapshot before the first tween advances so another part can see this
   * one at the same instant, independent of which button was pressed first. */
  preview(seconds: number, near: (id: string, mm: number) => boolean) {
    const paths = new Map<string, (share: number) => Readonly<Record<string, ParamValue>>>();
    const immediate = new Map<string, Usable>();
    const stationary = new Set<string>();
    for (const [id, played] of this.played) {
      if (this.atHome(id) || usesOf(played.part).some(use => use.mover !== undefined)) continue;
      const start = this.valuesOf(id);
      const steps = [...played.tweens].flatMap(([name, tween]) => {
        if (tween.atOnce || (tween.clearMm !== undefined && near(id, tween.clearMm))) return [];
        return [{ name, tween: { ...tween }, by: seconds - Math.max(0, tween.wait) }];
      });
      // Only a single immediate use has the same frame fraction as step's
      // callback. Delayed, instantaneous and independently timed uses retain
      // the existing local behavior; they are not a coordinated advance.
      const first = steps[0]?.tween.use;
      if (first && steps.length === played.tweens.size && played.running.size === 0 &&
          steps.every(({ tween }) => tween.use === first && tween.wait <= 0)) immediate.set(id, first);
      if (played.tweens.size === 0 && played.running.size === 0 && played.returning.size === 0) stationary.add(id);
      paths.set(id, share => {
        const values = { ...start };
        for (const move of steps) {
          const elapsed = seconds * share - Math.max(0, move.tween.wait);
          if (elapsed > 0) values[move.name] = valueAt(move, elapsed / move.by) ?? move.tween.to;
        }
        return values;
      });
    }
    return { paths, immediate, stationary };
  }

  /** Parts that no longer stand as the model has them. */
  usedIds(): string[] {
    return [...this.played.keys()];
  }

  /** Whether it stands still where the model has it. */
  atHome(id: string): boolean {
    const played = this.played.get(id);
    if (!played) return true;
    if (played.tweens.size > 0 || played.returning.size > 0 || played.running.size > 0) return false;
    return usesOf(played.part).every((use) => namesOf(use).every((name) => (played.changed[name] ?? authored(played.part, use, name)) === authored(played.part, use, name)));
  }

  /** Which state an interaction is in or on its way to; -1 between states. */
  stateIndex(id: string, interaction: Usable): number {
    const played = this.played.get(id);
    const part = played?.part ?? this.find(id);
    if (!part) return -1;
    return interactionStateIndex(interaction, (name) => goal(played, part, interaction, name));
  }

  /** Where a use is, or is on its way to: the number of its state, or its level. */
  valueOf(id: string, use: Usable): number {
    if (!use.level) return this.stateIndex(id, use);
    const played = this.played.get(id);
    const part = played?.part ?? this.find(id);
    if (!part) return use.level.start;
    const at = played && goal(played, part, use, use.level.param);
    return typeof at === "number" ? at : useRest(part, use);
  }

  /** How far it is through the wait before it moves: 0 as it is used, and 1 from when it sets off. */
  leadOf(id: string): number {
    let lead = 1;
    for (const { delay, wait } of this.played.get(id)?.tweens.values() ?? []) if (wait > 0) lead = Math.min(lead, 1 - wait / delay);
    return lead;
  }

  /** The state a use is in or on its way to, by name; null between states and when it has none. */
  stateOf(id: string, useId: string): string | null {
    const use = this.usable(id, useId);
    return use?.states?.[this.stateIndex(id, use)]?.name ?? null;
  }

  /** The value a level is turned to; null for anything else. */
  readingOf(id: string, useId: string): number | null {
    const use = this.usable(id, useId);
    return use?.level ? this.valueOf(id, use) : null;
  }

  /**
   * Send something to a state by name or a level to a value, or on to its next
   * when neither is given, for whatever moves things by rule. Null when it is
   * there or on its way, otherwise why it can't be, in words. `byHand`: as a
   * person would, so what only a signal works stays shut.
   */
  send(id: string, useId: string, to?: string | number, byHand = false): string | null {
    const part = this.find(id);
    if (!part) return "the model no longer has it";
    const use = usesOf(part).find((u) => u.id === useId);
    if (!use) return `it has no "${useId}" that can be used while walking`;
    if (byHand && use.trigger === "signal") return `${use.name} can't be used by hand`;
    const without = this.lacks(id, use);
    if (without !== null) return without;
    const { states, level } = use;
    let goes: number | undefined;
    if (level) {
      if (typeof to === "string") return `${use.name} turns from ${level.min} to ${level.max}, so it has no state "${to}"`;
      if (to !== undefined) goes = levelValue(level, to);
    } else if (states) {
      const now = this.stateIndex(id, use);
      goes = to === undefined ? (now + 1) % states.length : states.findIndex((s) => s.name === to);
      const next = states[goes];
      if (!next) return `${use.name} has no state "${to ?? ""}"`;
      if (goes === now) return null;
      if (part.definition && !stands(part.definition, { ...this.valuesOf(id), ...next.values })) return `${use.name} can't reach "${next.name}": a joint would pass its limit`;
    } else if (to !== undefined) return `${use.name} has no states`;
    return this.use(id, useId, goes, "sent") ? null : `${use.name} moves nothing`;
  }

  private usable(id: string, useId: string): Usable | undefined {
    const part = this.find(id);
    return part ? usesOf(part).find((u) => u.id === useId) : undefined;
  }

  /**
   * Move an interaction to its next state (or to state `to`), and whatever it
   * moves on its own part or its signal reaches. A level goes up a step, or to the value nearest `to`.
   * False when it has nothing to move, or nothing to move by. Its state is the new one at once; what
   * is drawn sets off no sooner than `lead` seconds later, when a hand is
   * there to move it.
   *
   * `reached` is where the person who used it says its signal left everything
   * (`reachedBy`). A signal can say "next", which means something else to
   * whoever already heard where things stand, so what they say stands.
   */
  use(id: string, interactionId: string, to?: number, cause: "used" | "peer" | "sent" = "used", reached?: readonly UseState[], lead = 0): boolean {
    const part = this.find(id);
    const interaction = part && usesOf(part).find((i) => i.id === interactionId);
    if (!interaction || (to !== undefined && !Number.isFinite(to))) return false;
    const without = this.lacks(id, interaction);
    if (without !== null) {
      if (cause === "used") this.tell(id, interaction, Math.max(interaction.level ? -Infinity : 0, this.valueOf(id, interaction)), cause, true, without);
      return false;
    }
    this.forgetOrder(id);
    let next = -1;
    const before = this.valueOf(id, interaction);
    if (interaction.level) {
      next = to === undefined ? useStep(interaction, this.valueOf(id, interaction)) : levelValue(interaction.level, to);
      this.turn(id, part, interaction, interaction.level, next, lead);
    } else if (interaction.states) {
      next = to === undefined ? useStep(interaction, this.stateIndex(id, interaction)) : Math.min(Math.max(0, Math.round(to)), interaction.states.length - 1);
      this.move(id, part, interaction, next, lead);
    }
    const moved = Boolean(interaction.level ?? interaction.states);
    const signal = this.sentBy(part, interaction);
    const reaches = this.reaches(id, part, interaction);
    const sent: UseState[] = [];
    if (moved || signal || reaches.length > 0 || interaction.bounceMm !== undefined) this.tell(id, interaction, interaction.level ? next : Math.max(0, next), cause, moved && next === before);
    if (reaches.length > 0) {
      // A button that springs back says "next", so one press opens a gate and another shuts it. A switch that stays says which state.
      const latched = interaction.states !== undefined && next >= 0 && interaction.returnAfterSeconds === undefined;
      for (const heard of reaches) {
        const other = this.find(heard.id);
        const states = heard.interaction.states?.length ?? 0;
        if (!other || states === 0 || !this.able(heard.id, heard.interaction)) continue;
        const was = this.stateIndex(heard.id, heard.interaction);
        const stood = this.putAt(heard.id, heard.interaction) ?? was;
        const said = reached?.find((r) => r.element === heard.id && r.use === heard.interaction.id)?.value;
        const told = said !== undefined && heard.interaction.states?.[said] !== undefined;
        const goes = told ? said : latched ? Math.min(next, states - 1) : (was + 1) % states;
        sent.push({ element: heard.id, use: heard.interaction.id, value: goes });
        this.move(heard.id, other, heard.interaction, goes, lead);
        if (!told || (goes !== was && goes !== stood)) this.tell(heard.id, heard.interaction, goes, "signal", goes === was);
      }
    }
    this.lastReached = { element: id, use: interactionId, states: sent };
    return moved || Boolean(signal) || reaches.length > 0;
  }

  /** What using this moves besides itself: what it names on its own part, then whatever answers its signal, each once. */
  private reaches(id: string, part: PlayablePart, use: Usable): readonly Heard[] {
    const signal = this.sentBy(part, use);
    // Only a signal has to know what listens in the whole model.
    const heard = (signal && this.listening().get(signal)) || [];
    const { moves } = use;
    const own = moves ? usesOf(part).flatMap((interaction) => (moves.includes(interaction.id) ? [{ id, interaction }] : [])) : [];
    return [...own, ...heard.filter((h) => h.id !== id || (h.interaction.id !== use.id && !moves?.includes(h.interaction.id)))];
  }

  /** Where the things a use reaches stand, or are on their way to. Read it right after `use`, to tell someone else. */
  reachedBy(id: string, interactionId: string): UseState[] {
    const last = this.lastReached;
    if (last?.element === id && last.use === interactionId) return last.states.slice();
    const part = this.find(id);
    const use = part && usesOf(part).find((i) => i.id === interactionId);
    if (!use) return [];
    return this.reaches(id, part, use).flatMap((heard) => {
      // The state it was sent to, not the first with the same values: someone else goes on from what they are told.
      const value = this.putAt(heard.id, heard.interaction) ?? this.stateIndex(heard.id, heard.interaction);
      return value < 0 ? [] : [{ element: heard.id, use: heard.interaction.id, value }];
    });
  }

  /** Where everything stands that isn't where the model has it, for someone who joins late. What goes back by itself does so again where it is placed. */
  states(): UseState[] {
    return [...this.played].flatMap(([id, played]) => this.statesOf(id, played));
  }

  /**
   * Several uses can move one value. One that was put where it stands speaks
   * for its values, and another that only matches them is left out: told of
   * it, someone would start a return or turn a switch that nobody worked.
   */
  private statesOf(id: string, played: Played): UseState[] {
    const { part } = played;
    const moved = (use: Usable, name: string) => goal(played, part, use, name) !== authored(part, use, name);
    const standing = usesOf(part).flatMap((use) => {
      // What follows something is worked out from it again by whoever joins.
      if (use.trigger === "run" || use.trigger === "follow") return [];
      const put = this.putAt(id, use);
      const value = put ?? this.valueOf(id, use);
      // A state can move parameters the first state leaves alone. Keep the first state's values too for a pending return.
      if (![...Object.keys(useValues(use, 0)), ...Object.keys(useValues(use, value))].some((name) => moved(use, name))) return [];
      // One that would go back by itself is the last to speak for what it didn't move.
      return [{ use, value, rank: put !== undefined ? 0 : use.returnAfterSeconds === undefined ? 1 : 2 }];
    });
    const spoken = new Set<string>();
    return standing.sort((a, b) => a.rank - b.rank).flatMap(({ use, value, rank }) => {
      const names = Object.keys(useValues(use, value)).filter((name) => moved(use, name) && !spoken.has(name));
      if (rank > 0 && names.length === 0) return [];
      for (const name of names) spoken.add(name);
      return [{ element: id, use: use.id, value }];
    });
  }

  /** The state or level this use was last put in, while everything it moves still stands so. */
  private putAt(id: string, use: Usable): number | undefined {
    const played = this.played.get(id);
    const at = played?.went.get(use.id);
    if (!played || at === undefined) return undefined;
    return Object.entries(useValues(use, at)).every(([name, value]) => goal(played, played.part, use, name) === value) ? at : undefined;
  }

  /**
   * Stand one use of something where another person has it, at once: no
   * signal, no event. False when what it moves was already worked here, or it
   * can't be. Several uses can move one value, as a key and a thumbturn move a
   * bolt: one of them placed is no reason to refuse the next, unless that one
   * would move the value somewhere else.
   */
  place({ element, use: useId, value }: UseState): boolean {
    if (this.ordered.has(element)) return false;
    if (!Number.isFinite(value)) return false;
    const part = this.find(element);
    const use = part && usesOf(part).find((u) => u.id === useId);
    if (!use) return false;
    const values = use.level ? { [use.level.param]: levelValue(use.level, value) } : (use.states?.[value]?.values ?? {});
    const { told, returning } = this.played.get(element) ?? {};
    // Already on its way back here: hearing of it again doesn't start its wait over.
    if (returning?.has(useId)) return false;
    const agrees = (name: string) => told?.has(name) && (values[name] ?? this.goalOf(element, name)) === this.goalOf(element, name);
    // Check this state and where it returns, leaving parameters of unrelated states alone.
    if ([...Object.keys(useValues(use, 0)), ...Object.keys(values)].some((name) => this.worked(element, name) && !agrees(name))) return false;
    // Told the same again, as when someone else arrives: it stands so, and what it works may have been turned by another since.
    if (Object.keys(values).length > 0 && Object.keys(values).every((name) => told?.has(name)) && this.putAt(element, use) === (use.level ? levelValue(use.level, value) : value)) return true;
    if (use.level) this.turn(element, part, use, use.level, levelValue(use.level, value), 0, true);
    else if (use.states?.[value]) this.move(element, part, use, value, 0, true);
    else return false;
    for (const name of Object.keys(values)) this.played.get(element)?.told.add(name);
    return true;
  }

  /** Put values on a part at once, over whatever it was moving to: a driver working its controls. */
  put(id: string, values: Readonly<Record<string, ParamValue>>): void {
    this.forgetOrder(id);
    const part = this.find(id);
    if (!part) return;
    const played = this.playedOf(id, part);
    for (const [name, value] of Object.entries(values)) {
      played.tweens.delete(name);
      played.told.delete(name);
      played.changed[name] = value;
    }
  }

  /**
   * Advance by `seconds`: the parts that moved, and whether one of them has now
   * come to rest. `near` says whether a person is within so many millimetres of
   * something; it is asked only about what is on its way back to its first state.
   *
   * `clear` says how much of this step, 0 to 1, a part's own bodies can make
   * before one meets a person: `at` gives the part's values that far along it.
   * A number pauses for a person, while { stop } ends travel at a solid.
   * A thing with a mover of its
   * own is drawn by that mover, so it isn't asked about.
   */
  step(seconds: number, near?: (id: string, mm: number) => boolean, clear?: (id: string, use: Usable, at: (share: number) => Readonly<Record<string, ParamValue>>) => number | { stop: number }, elapsed = seconds): { readonly moved: readonly string[]; readonly settled: boolean } {
    const moved: string[] = [];
    let settled = false;
    if (!(seconds > 0)) return { moved, settled };
    this.clock += seconds;
    this.lastReached = undefined;
    if (this.stopped) settled = true;
    this.stopped = false;
    for (const id of this.moving) {
      const played = this.played.get(id);
      if (!played) {
        this.moving.delete(id);
        continue;
      }
      const moving = played.tweens.size > 0;
      let went = false;
      const going = new Map<Usable, Going[]>();
      for (const [name, tween] of played.tweens) {
        // What is left of a step after its wait is over already moves it.
        const by = Math.min(seconds, seconds - tween.wait);
        if (tween.wait > 0) tween.wait -= seconds;
        if (by <= 0) {
          // What a mover draws is drawn through its wait too: a lever turns before its door goes.
          if (tween.use.mover !== undefined) went = true;
          continue;
        }
        if (tween.clearMm !== undefined && near?.(id, tween.clearMm)) continue;
        const move = { name, tween, by };
        const together = going.get(tween.use);
        if (together) together.push(move);
        else going.set(tween.use, [move]);
      }
      for (const [use, moves] of going) {
        const { changed, part } = played;
        const allowed = !clear || use.mover !== undefined || moves.some(({ tween }) => tween.atOnce) ? 1
          : clear(id, use, (of) => {
            const values: Record<string, ParamValue> = { ...part.values, ...changed };
            for (const move of moves) values[move.name] = valueAt(move, of) ?? move.tween.to;
            return values;
          });
        // People may step away. A solid ends the stroke, even at its start.
        const share = typeof allowed === "number" ? allowed : allowed.stop;
        if (typeof allowed !== "number") {
          for (const { name } of moves) played.tweens.delete(name);
          played.returning.delete(use.id);
        }
        if (!(share > 0)) continue;
        went = true;
        for (const move of moves) {
          const { name, tween, by } = move;
          const at = valueAt(move, share);
          if (at !== undefined) played.changed[name] = at;
          const arrived = along(tween, tween.elapsed + by * share, by) === 1;
          tween.elapsed += by * share;
          if (!arrived) continue;
          played.changed[name] = tween.to;
          played.tweens.delete(name);
        }
      }
      for (const useId of played.running.keys()) went = this.goRound(played, useId, seconds) || went;
      if (went || (!moving && played.touched)) moved.push(id);
      played.touched = false;
      for (const [interactionId, left] of played.returning) {
        // Return timers measure real visible time. Collision and tween steps remain bounded.
        if (left > elapsed) {
          played.returning.set(interactionId, left - elapsed);
          continue;
        }
        played.returning.delete(interactionId);
        const interaction = usesOf(played.part).find((i) => i.id === interactionId);
        if (!interaction) continue;
        this.move(id, played.part, interaction, 0);
        this.tell(id, interaction, 0, "returned");
      }
      if (moving && played.tweens.size === 0) settled = true;
      if (played.tweens.size === 0 && played.returning.size === 0 && played.running.size === 0) this.moving.delete(id);
    }
    return { moved, settled };
  }

  /**
   * The model changed: follow the parts to their new values and types, and
   * forget any that are gone or can't be used now. A use that is still the
   * very same stays as people left it, whatever changed beside it.
   */
  modelChanged(): void {
    for (const [id, ordered] of this.ordered) {
      const part = this.find(id);
      if (!part || part.definition !== ordered.base.definition || part.geometryRevision !== ordered.base.geometryRevision || usesOf(part) !== usesOf(ordered.base) ||
          Object.keys({...part.values, ...ordered.base.values}).some((name) => part.values[name] !== ordered.base.values[name])) this.forgetOrder(id);
    }
    this.lastReached = undefined;
    this.listeners = null;
    for (const [id, played] of this.played) {
      const part = this.find(id);
      const before = usesOf(played.part);
      const kept = part && part.definition === played.part.definition ? before.filter((use) => usesOf(part).includes(use)) : [];
      for (const use of before) if (!kept.includes(use)) this.work(played.part, use, startOf(played.part, use));
      if (part && kept.length === before.length) played.part = part;
      else if (part && kept.some((use) => namesOf(use).some((name) => Object.hasOwn(played.changed, name)))) {
        const names = new Set(kept.flatMap(namesOf));
        for (const name of Object.keys(played.changed)) if (!names.has(name)) {
          delete played.changed[name];
          played.told.delete(name);
        }
        for (const name of played.tweens.keys()) if (!names.has(name)) played.tweens.delete(name);
        for (const map of [played.returning, played.running, played.went]) for (const useId of map.keys()) if (!kept.some((use) => use.id === useId)) map.delete(useId);
        played.part = part;
        this.moving.add(id);
      } else {
        this.played.delete(id);
        this.moving.delete(id);
      }
    }
  }

  private tell(element: string, use: Usable, value: number, cause: UseEvent["cause"], still = false, without?: string): void {
    if (!this.heard) return;
    const state = use.states?.[value]?.name;
    this.heard({ element, use: use.id, value, ...(state !== undefined ? { state } : {}), cause, ...(still ? { still } : {}), ...(without !== undefined ? { without } : {}) });
  }

  private playedOf(id: string, part: PlayablePart): Played {
    let played = this.played.get(id);
    if (!played) this.played.set(id, (played = { part, changed: {}, told: new Set(), tweens: new Map(), returning: new Map(), running: new Map(), went: new Map(), written: new Map(), touched: false }));
    return played;
  }

  private turn(id: string, part: PlayablePart, use: Usable, level: InteractionLevel, to: number, lead = 0, atOnce = false): void {
    const played = this.playedOf(id, part);
    // A hand already on it turns it on from there, so quick presses keep it moving.
    const left = played.tweens.get(level.param)?.wait ?? lead;
    this.set(played, use, level.param, to, use.seconds ?? 0, Math.min(lead, Math.max(0, left)), undefined, atOnce);
    played.went.set(use.id, to);
    this.touch(id);
    this.work(part, use, to);
  }

  /** Turn on or off what a use works, now that it stands at this state or level. */
  private work(part: PlayablePart, use: Usable, value: number): void {
    if (use.works) this.effects?.put(use.works.node, isOnAt(part, use, value));
  }

  /** One steady step round a use's states. The last one leads straight into the first, so a full turn is 0 to 360. */
  private goRound(played: Played, useId: string, seconds: number): boolean {
    const use = usesOf(played.part).find((u) => u.id === useId);
    const states = use?.states;
    if (!states) {
      played.running.delete(useId);
      return false;
    }
    const period = use.seconds ?? DEFAULT_INTERACTION_SECONDS;
    const now = period > 0 ? ((played.running.get(useId) ?? 0) + seconds / period) % 1 : 0;
    played.running.set(useId, now);
    const at = now * (states.length - 1);
    const [from, to] = [states[Math.floor(at)], states[Math.floor(at) + 1]];
    if (!from || !to) return false;
    for (const [name, value] of Object.entries(from.values)) {
      const end = to.values[name];
      played.changed[name] = typeof value === "number" && typeof end === "number" ? value + (end - value) * (at % 1) : value;
    }
    return true;
  }

  private set(played: Played, use: Usable, name: string, to: ParamValue, seconds: number, wait: number, clearMm: number | undefined, atOnce = false): void {
    played.written.set(name, { use, seconds, clearMm });
    const from = played.changed[name] ?? authored(played.part, use, name);
    played.told.delete(name);
    if (from === to) {
      played.tweens.delete(name);
      // It was told to be here, so an older account of where it stands doesn't move it.
      played.changed[name] = to;
    } else played.tweens.set(name, { use, from, to, seconds, clearMm, delay: wait, wait, elapsed: 0, atOnce });
  }

  private move(id: string, part: PlayablePart, interaction: Usable, index: number, lead = 0, atOnce = false): void {
    const state = interaction.states?.[index];
    if (!state) return;
    const played = this.playedOf(id, part);
    const seconds = atOnce ? 0 : (interaction.seconds ?? DEFAULT_INTERACTION_SECONDS);
    const wait = atOnce ? 0 : Math.max(interaction.delaySeconds ?? 0, lead);
    for (const [name, to] of Object.entries(state.values)) this.set(played, interaction, name, to, seconds, wait, index === 0 ? interaction.clearMm : undefined, atOnce);
    if (interaction.returnAfterSeconds !== undefined && index !== 0) played.returning.set(interaction.id, wait + seconds + interaction.returnAfterSeconds);
    else played.returning.delete(interaction.id);
    played.went.set(interaction.id, index);
    this.touch(id);
    this.work(part, interaction, index);
  }

  private touch(id: string): void {
    const played = this.played.get(id);
    if (played) played.touched = true;
    this.moving.add(id);
  }

  /** The signal using it sends. */
  private sentBy(part: PlayablePart, use: Usable): string | undefined {
    return use.link ?? (use.signal === undefined ? undefined : this.signalOf(part, use, use.signal));
  }

  private signalOf(part: PlayablePart, use: Usable, param: string): string | undefined {
    const value = authored(part, use, param);
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  }

  private listening(): Listeners {
    if (this.listeners) return this.listeners;
    const out: Listeners = new Map();
    const listen = (key: string | undefined, id: string, interaction: Usable) => {
      if (!key) return;
      const heard = out.get(key);
      if (heard) heard.push({ id, interaction });
      else out.set(key, [{ id, interaction }]);
    };
    for (const id of this.ids()) {
      const part = this.find(id);
      if (!part) continue;
      for (const interaction of usesOf(part)) {
        if (interaction.hears !== undefined) listen(interaction.hears, id, interaction);
        else if (interaction.trigger === "signal") listen(this.sentBy(part, interaction), id, interaction);
      }
    }
    return (this.listeners = out);
  }
}

/** Whether what a use turns is on while the use stands at this state or level. */
export function isOnAt(part: PlayablePart, use: Usable, value: number): boolean {
  const off = use.level ? undefined : use.turns?.off;
  if (off !== undefined) return use.states?.[value]?.name !== off;
  const atStart = value === startOf(part, use);
  return atStart !== (use.works?.startsOff ?? false);
}

/** The level or the number of the state a use stands at before anyone moves it. */
export const startOf = (part: PlayablePart, use: Usable): number => (use.level ? use.level.start : Math.max(0, startIndex(part, use)));

/** The state a use stands in before anyone moves it. */
function startIndex(part: PlayablePart, use: Usable): number {
  return interactionStateIndex(use, (name) => authored(part, use, name));
}

/** How far round its states something stopped, from 0 to 1, so it goes on from there. */
function roundTo(use: Usable, valueOf: (name: string) => ParamValue | undefined): number {
  const states = use.states ?? [];
  for (const [i, { values }] of states.slice(0, -1).entries()) {
    for (const [name, from] of Object.entries(values)) {
      const [at, to] = [valueOf(name), states[i + 1]?.values[name]];
      if (typeof at !== "number" || typeof from !== "number" || typeof to !== "number" || from === to) continue;
      const share = (at - from) / (to - from);
      if (share >= 0 && share < 1) return (i + share) / (states.length - 1);
    }
  }
  return 0;
}

/** All parameters this use can move, for checking rest and keeping values across edits. */
const namesOf = (use: Usable): string[] => (use.level ? [use.level.param] : [...new Set(use.states?.flatMap((state) => Object.keys(state.values)))]);

/** What a value is, or is on its way to. */
function goal(played: Played | undefined, part: PlayablePart, use: Usable, name: string): ParamValue | undefined {
  return played?.tweens.get(name)?.to ?? played?.changed[name] ?? authored(part, use, name);
}
