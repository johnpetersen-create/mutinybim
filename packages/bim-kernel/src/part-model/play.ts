import { modelShapeParams, paramValue, type PartTypeDefinition } from "../parts";
import type { ParamValue } from "../types";
import { DEFAULT_INTERACTION_SECONDS, interactionStateIndex, partInteractions, type PartInteraction } from "./interactions";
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
    out = all.filter((i) => !i.states || (moves && i.states.every((s) => Object.keys(s.values).every((name) => !shape.has(name)))));
  }
  playable.set(def, out);
  return out;
}

/** A placed part as play reads it. */
export interface PlayablePart {
  readonly definition: PartTypeDefinition;
  readonly values: Readonly<Record<string, ParamValue>>;
}

interface Tween {
  readonly from: ParamValue | undefined;
  readonly to: ParamValue;
  readonly seconds: number;
  elapsed: number;
}

interface Played {
  part: PlayablePart;
  /** Values play has changed. The part's own stand for the rest. */
  readonly changed: Record<string, ParamValue>;
  readonly tweens: Map<string, Tween>;
  /** Interactions on their way back to their first state, by id: seconds left. */
  readonly returning: Map<string, number>;
}

/** Interactions waiting on each signal value. */
type Listeners = Map<string, { readonly id: string; readonly interaction: PartInteraction }[]>;

const ease = (t: number) => t * t * (3 - 2 * t);

/**
 * The parts people have used in one walk, and where each is now. It holds no
 * scene and writes no model: a host steps it once a frame and draws the parts
 * it names, so a viewer, a test and a game script share the same rules.
 *
 * A step costs the parts still moving, never the parts in the model.
 */
export class PartPlay {
  private readonly played = new Map<string, Played>();
  private readonly moving = new Set<string>();
  private listeners: Listeners | null = null;

  /**
   * `find` reads one placed part, null when there is none. `ids` lists the
   * placed parts; it is read once, when the first signal is sent.
   */
  constructor(private readonly find: (id: string) => PlayablePart | null, private readonly ids: () => Iterable<string>) {}

  /** The part's values now: its own, with whatever play has moved. */
  valuesOf(id: string): Readonly<Record<string, ParamValue>> {
    const played = this.played.get(id);
    return played ? { ...played.part.values, ...played.changed } : (this.find(id)?.values ?? {});
  }

  /** Parts that no longer stand as the model has them. */
  usedIds(): string[] {
    return [...this.played.keys()];
  }

  /** Which state an interaction is in or on its way to; -1 between states. */
  stateIndex(id: string, interaction: PartInteraction): number {
    const played = this.played.get(id);
    const part = played?.part ?? this.find(id);
    if (!part) return -1;
    return interactionStateIndex(interaction, (name) => played?.tweens.get(name)?.to ?? played?.changed[name] ?? paramValue(part.definition, part.values, name));
  }

  /** Move an interaction to its next state (or to state `to`), and whatever its signal reaches. False when it has nothing to move. */
  use(id: string, interactionId: string, to?: number): boolean {
    const part = this.find(id);
    const interaction = part && playInteractions(part.definition).find((i) => i.id === interactionId);
    if (!interaction) return false;
    let next = -1;
    if (interaction.states) {
      next = to === undefined ? (this.stateIndex(id, interaction) + 1) % interaction.states.length : Math.min(to, interaction.states.length - 1);
      this.move(id, part, interaction, next);
    }
    const signal = interaction.signal === undefined ? undefined : this.signalOf(part, interaction.signal);
    if (signal) {
      // A button that springs back says "next", so one press opens a gate and another shuts it. A switch that stays says which state.
      const latched = next >= 0 && interaction.returnAfterSeconds === undefined;
      for (const heard of this.listening().get(signal) ?? []) {
        const other = this.find(heard.id);
        const states = heard.interaction.states?.length ?? 0;
        if (!other || states === 0) continue;
        this.move(heard.id, other, heard.interaction, latched ? Math.min(next, states - 1) : (this.stateIndex(heard.id, heard.interaction) + 1) % states);
      }
    }
    return next >= 0 || Boolean(signal);
  }

  /** Advance by `seconds`: the parts that moved, and whether one of them has now come to rest. */
  step(seconds: number): { readonly moved: readonly string[]; readonly settled: boolean } {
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
      if (moving) moved.push(id);
      for (const [name, tween] of played.tweens) {
        tween.elapsed += seconds;
        const t = tween.seconds > 0 ? Math.min(1, tween.elapsed / tween.seconds) : 1;
        const { from, to } = tween;
        // Anything that isn't a number has nothing between, so it changes halfway.
        if (typeof from === "number" && typeof to === "number") played.changed[name] = from + (to - from) * ease(t);
        else if (t >= 0.5) played.changed[name] = to;
        if (t < 1) continue;
        played.changed[name] = to;
        played.tweens.delete(name);
      }
      for (const [interactionId, left] of played.returning) {
        if (left > seconds) {
          played.returning.set(interactionId, left - seconds);
          continue;
        }
        played.returning.delete(interactionId);
        const interaction = playInteractions(played.part.definition).find((i) => i.id === interactionId);
        if (interaction) this.move(id, played.part, interaction, 0);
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
      if (!part || part.definition !== played.part.definition) {
        this.played.delete(id);
        this.moving.delete(id);
      } else played.part = part;
    }
  }

  private move(id: string, part: PlayablePart, interaction: PartInteraction, index: number): void {
    const state = interaction.states?.[index];
    if (!state) return;
    let played = this.played.get(id);
    if (!played) this.played.set(id, (played = { part, changed: {}, tweens: new Map(), returning: new Map() }));
    for (const [name, to] of Object.entries(state.values)) {
      const from = played.changed[name] ?? paramValue(part.definition, part.values, name);
      if (from === to) played.tweens.delete(name);
      else played.tweens.set(name, { from, to, seconds: interaction.seconds ?? DEFAULT_INTERACTION_SECONDS, elapsed: 0 });
    }
    if (interaction.returnAfterSeconds !== undefined && index !== 0) {
      played.returning.set(interaction.id, (interaction.seconds ?? DEFAULT_INTERACTION_SECONDS) + interaction.returnAfterSeconds);
    } else played.returning.delete(interaction.id);
    this.moving.add(id);
  }

  private signalOf(part: PlayablePart, param: string): string | undefined {
    const value = paramValue(part.definition, part.values, param);
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  }

  private listening(): Listeners {
    if (this.listeners) return this.listeners;
    const out: Listeners = new Map();
    for (const id of this.ids()) {
      const part = this.find(id);
      if (!part) continue;
      for (const interaction of playInteractions(part.definition)) {
        if (interaction.trigger !== "signal" || interaction.signal === undefined) continue;
        const key = this.signalOf(part, interaction.signal);
        if (!key) continue;
        const heard = out.get(key);
        if (heard) heard.push({ id, interaction });
        else out.set(key, [{ id, interaction }]);
      }
    }
    return (this.listeners = out);
  }
}
