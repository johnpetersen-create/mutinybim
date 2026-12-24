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
}

/** Where one use stands: the same three facts an event carries. */
export type UseState = Pick<UseEvent, "element" | "use" | "value">;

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
  readonly tweens: Map<string, Tween>;
  /** Interactions on their way back to their first state, by id: seconds left. */
  readonly returning: Map<string, number>;
  /** Used since the last step, so the host hears of it even when nothing has to move. */
  touched: boolean;
}

/** A value on its way, and how many seconds of this step it moves for. */
interface Going {
  readonly name: string;
  readonly tween: Tween;
  readonly by: number;
}

/** Interactions waiting on each signal value. */
type Listeners = Map<string, { readonly id: string; readonly interaction: Usable }[]>;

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

/** What to say beside the use key. `mark` names the element when the use has a value to show. */
export function usePrompt(use: Usable, value: number, mark = ""): string {
  if (use.level) return `Adjust ${mark.trim() || use.name} · − / + · Walk simulation`;
  const action = interactionAction(use, value) ?? "Press";
  return action.toLowerCase().includes(use.name.toLowerCase()) ? action : `${action} · ${use.name}`;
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

  /**
   * `find` reads one element people can use, null when there is none. `ids`
   * lists them; it is read once, when the first signal is sent. `heard` is
   * told of everything that is used, moved by a signal or goes back.
   */
  constructor(
    private readonly find: (id: string) => PlayablePart | null,
    private readonly ids: () => Iterable<string>,
    private readonly heard?: (event: UseEvent) => void,
  ) {}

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

  /** Parts that no longer stand as the model has them. */
  usedIds(): string[] {
    return [...this.played.keys()];
  }

  /** Whether it stands still where the model has it. */
  atHome(id: string): boolean {
    const played = this.played.get(id);
    if (!played) return true;
    if (played.tweens.size > 0 || played.returning.size > 0) return false;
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
   * Move an interaction to its next state (or to state `to`), and whatever its
   * signal reaches. A level goes up a step, or to the value nearest `to`.
   * False when it has nothing to move. Its state is the new one at once; what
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
    if (moved || signal || interaction.bounceMm !== undefined) this.tell(id, interaction, interaction.level ? next : Math.max(0, next), cause, moved && next === before);
    if (signal) {
      // A button that springs back says "next", so one press opens a gate and another shuts it. A switch that stays says which state.
      const latched = interaction.states !== undefined && next >= 0 && interaction.returnAfterSeconds === undefined;
      for (const heard of this.listening().get(signal) ?? []) {
        if (heard.id === id && heard.interaction.id === interactionId) continue;
        const other = this.find(heard.id);
        const states = heard.interaction.states?.length ?? 0;
        if (!other || states === 0) continue;
        const was = this.stateIndex(heard.id, heard.interaction);
        const said = reached?.find((r) => r.element === heard.id && r.use === heard.interaction.id)?.value;
        const told = said !== undefined && heard.interaction.states?.[said] !== undefined;
        const goes = told ? said : latched ? Math.min(next, states - 1) : (was + 1) % states;
        this.move(heard.id, other, heard.interaction, goes, lead);
        if (!told || goes !== was) this.tell(heard.id, heard.interaction, goes, "signal", goes === was);
      }
    }
    return moved || Boolean(signal);
  }

  /** Where the things a use's signal reaches stand, or are on their way to. Read it right after `use`, to tell someone else. */
  reachedBy(id: string, interactionId: string): UseState[] {
    const part = this.find(id);
    const use = part && usesOf(part).find((i) => i.id === interactionId);
    const signal = use && this.sentBy(part, use);
    if (!signal) return [];
    return (this.listening().get(signal) ?? []).flatMap((heard) => {
      if (heard.id === id && heard.interaction.id === interactionId) return [];
      const value = this.stateIndex(heard.id, heard.interaction);
      return value < 0 ? [] : [{ element: heard.id, use: heard.interaction.id, value }];
    });
  }

  /** Where everything stands that isn't where the model has it, for someone who joins late. What goes back by itself does so again where it is placed. */
  states(): UseState[] {
    const out: UseState[] = [];
    for (const [id, played] of this.played) {
      for (const use of usesOf(played.part)) {
        if (namesOf(use).every((name) => goal(played, played.part, use, name) === authored(played.part, use, name))) continue;
        out.push({ element: id, use: use.id, value: this.valueOf(id, use) });
      }
    }
    return out;
  }

  /** Stand one use of something where another person has it, at once: no signal, no event. False when that use already moved here, or can't be. */
  place({ element, use: useId, value }: UseState): boolean {
    if (!Number.isFinite(value)) return false;
    const part = this.find(element);
    const use = part && usesOf(part).find((u) => u.id === useId);
    if (!use) return false;
    // Each use by itself: one thing can have a door and a row of switches.
    if (namesOf(use).some((name) => this.worked(element, name))) return false;
    if (use.level) this.turn(element, part, use, use.level, levelValue(use.level, value), 0, true);
    else if (use.states?.[value]) this.move(element, part, use, value, 0, true);
    else return false;
    return true;
  }

  /** Put values on a part at once, over whatever it was moving to: a driver working its controls. */
  put(id: string, values: Readonly<Record<string, ParamValue>>): void {
    const part = this.find(id);
    if (!part) return;
    const played = this.playedOf(id, part);
    for (const [name, value] of Object.entries(values)) {
      played.tweens.delete(name);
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
   * What is held up goes on once they step away. A thing with a mover of its
   * own is drawn by that mover, so it isn't asked about.
   */
  step(seconds: number, near?: (id: string, mm: number) => boolean, clear?: (id: string, use: Usable, at: (share: number) => Readonly<Record<string, ParamValue>>) => number): { readonly moved: readonly string[]; readonly settled: boolean } {
    const moved: string[] = [];
    let settled = false;
    if (!(seconds > 0)) return { moved, settled };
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
        const share = !clear || use.mover !== undefined || moves.some(({ tween }) => tween.atOnce) ? 1
          : clear(id, use, (of) => {
            const values: Record<string, ParamValue> = { ...part.values, ...changed };
            for (const move of moves) values[move.name] = valueAt(move, of) ?? move.tween.to;
            return values;
          });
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
      if (went || (!moving && played.touched)) moved.push(id);
      played.touched = false;
      for (const [interactionId, left] of played.returning) {
        if (left > seconds) {
          played.returning.set(interactionId, left - seconds);
          continue;
        }
        played.returning.delete(interactionId);
        const interaction = usesOf(played.part).find((i) => i.id === interactionId);
        if (!interaction) continue;
        this.move(id, played.part, interaction, 0);
        this.tell(id, interaction, 0, "returned");
      }
      if (moving && played.tweens.size === 0) settled = true;
      if (played.tweens.size === 0 && played.returning.size === 0) this.moving.delete(id);
    }
    return { moved, settled };
  }

  /** The model changed: follow the parts to their new values and types, and forget any that are gone or can't be used now. */
  modelChanged(): void {
    this.listeners = null;
    for (const [id, played] of this.played) {
      const part = this.find(id);
      if (!part || part.definition !== played.part.definition || (part.uses ?? null) !== (played.part.uses ?? null)) {
        this.played.delete(id);
        this.moving.delete(id);
      } else played.part = part;
    }
  }

  private tell(element: string, use: Usable, value: number, cause: UseEvent["cause"], still = false): void {
    if (!this.heard) return;
    const state = use.states?.[value]?.name;
    this.heard({ element, use: use.id, value, ...(state !== undefined ? { state } : {}), cause, ...(still ? { still } : {}) });
  }

  private playedOf(id: string, part: PlayablePart): Played {
    let played = this.played.get(id);
    if (!played) this.played.set(id, (played = { part, changed: {}, tweens: new Map(), returning: new Map(), touched: false }));
    return played;
  }

  private turn(id: string, part: PlayablePart, use: Usable, level: InteractionLevel, to: number, lead = 0, atOnce = false): void {
    const played = this.playedOf(id, part);
    // A hand already on it turns it on from there, so quick presses keep it moving.
    const left = played.tweens.get(level.param)?.wait ?? lead;
    this.set(played, use, level.param, to, use.seconds ?? 0, Math.min(lead, Math.max(0, left)), undefined, atOnce);
    this.touch(id);
  }

  private set(played: Played, use: Usable, name: string, to: ParamValue, seconds: number, wait: number, clearMm: number | undefined, atOnce = false): void {
    const from = played.changed[name] ?? authored(played.part, use, name);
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
    this.touch(id);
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

const namesOf = (use: Usable): string[] => (use.level ? [use.level.param] : Object.keys(use.states?.[0]?.values ?? {}));

/** What a value is, or is on its way to. */
function goal(played: Played | undefined, part: PlayablePart, use: Usable, name: string): ParamValue | undefined {
  return played?.tweens.get(name)?.to ?? played?.changed[name] ?? authored(part, use, name);
}
