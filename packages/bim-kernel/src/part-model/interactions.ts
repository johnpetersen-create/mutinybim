import { z } from "zod";
import { isRegistryIdShape } from "../ids";
import { PARAM_NAME } from "../part-dim";
import type { ParamValue } from "../types";
import { positionValuesMatch, type PartPosition } from "./clearance";

/**
 * What a person can do with a part while walking through the model: open a
 * door, throw a switch, press a button, bounce on a trampoline.
 *
 * The part's own bodies and joints (schema-3.ts) already say how it can move,
 * and its instance parameters drive them. An interaction adds only what sets
 * it off and which values it moves between, so anything a script can draw
 * with joints can be used in a walk, whatever trade or game it is for.
 *
 * Using a part is play. It never edits the model: the authored values, the
 * drawings, schedules and checks stay as they were, and leaving the walk puts
 * everything back.
 */

/** A peer that advertises this stores part types with interactions; an older one would drop them. */
export const PARTS_INTERACTIONS_FEATURE = "parts:interactions_1";

/**
 * What sets an interaction off. `use`: a person faces it within reach and
 * presses the use key. `stand`: a person's feet come down on it. `signal`:
 * another part's interaction with the same signal value. Open: a reader keeps
 * a trigger it doesn't know and never fires it.
 */
export const INTERACTION_TRIGGERS = ["use", "stand", "signal"] as const;
export type InteractionTrigger = (typeof INTERACTION_TRIGGERS)[number] | (string & {});

export const DEFAULT_INTERACTION_SECONDS = 0.4;
/** How far a person can reach a part from their eyes, millimetres. */
export const INTERACTION_REACH_MM = 2500;
export const MAX_INTERACTIONS = 128;

const name = z.string().trim().min(1).max(80);

export const interactionStateSchema = z.object({
  /** What it is in this state: "Open", "Off". */
  name,
  /** What a person does to put it in this state, shown beside the use key: "Open", "Switch off". Absent: the state's name. */
  action: name.optional(),
  /** Instance parameter values that put it there. */
  values: z.record(z.string().regex(PARAM_NAME), z.union([z.number().finite(), z.string().max(400), z.boolean()])),
});
export type InteractionState = z.infer<typeof interactionStateSchema>;

export const partInteractionSchema = z.looseObject({
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/, "lower case letters, digits, - and _, starting with a letter (40 at most)"),
  /** What a person uses: "Front door", "Switch 3". */
  name,
  trigger: z.string().refine(isRegistryIdShape, "a trigger such as use, stand or signal, or an add-on's (<pack>.<name>)"),
  /** The body a person faces or stands on. Absent: any of the part. */
  body: z.string().min(1).max(48).optional(),
  /** Each use moves to the next state, and from the last back to the first. */
  states: z.array(interactionStateSchema).min(2).max(12).optional(),
  /** How long a move takes. Absent: `DEFAULT_INTERACTION_SECONDS`. 0 is at once. */
  seconds: z.number().min(0).max(60).optional(),
  /** It goes back to the first state by itself, this long after arriving (a push button, a self-closing door). */
  returnAfterSeconds: z.number().min(0).max(600).optional(),
  /** Throws a person standing on it this high, millimetres. */
  bounceMm: z.number().positive().max(50_000).optional(),
  /**
   * The text parameter whose value links parts: using this one moves every
   * `signal` interaction, on any part, that reads the same value to the same
   * state (a button and the gate it opens). An empty value links nothing.
   */
  signal: z.string().regex(PARAM_NAME).optional(),
});
export type PartInteraction = z.infer<typeof partInteractionSchema>;

export const partInteractionsSchema = z.array(partInteractionSchema).max(MAX_INTERACTIONS);

interface InteractiveDefinition {
  readonly interactions?: readonly PartInteraction[] | undefined;
  readonly positions?: readonly PartPosition[] | undefined;
}

const NONE: readonly PartInteraction[] = Object.freeze([]);
const resolved = new WeakMap<InteractiveDefinition, readonly PartInteraction[]>();

/**
 * What a person can do with parts of this type. A type that lists its own
 * interactions has those. One that only names two or more parked positions
 * (open, closed) can be used between them, so parts made before interactions
 * existed open too. An empty list turns that off.
 */
export function partInteractions(def: InteractiveDefinition): readonly PartInteraction[] {
  if (def.interactions) return def.interactions;
  if (!def.positions || def.positions.length < 2) return NONE;
  let out = resolved.get(def);
  if (!out) {
    const states = def.positions.flatMap((p) => (p.role !== "travel" && p.values ? [{ name: p.name, values: p.values }] : []));
    out = states.length < 2 ? NONE : [{ id: "position", name: "Position", trigger: "use", states }];
    resolved.set(def, out);
  }
  return out;
}

/** The state a part is in with these values, or -1 when it is between them. */
export function interactionStateIndex(interaction: PartInteraction, valueOf: (name: string) => ParamValue | undefined): number {
  return interaction.states?.findIndex((s) => positionValuesMatch(s.values, valueOf)) ?? -1;
}

/** What using it next would do, in words for a prompt; null when it has nothing to move. */
export function interactionAction(interaction: PartInteraction, stateIndex: number): string | null {
  const next = interaction.states?.[(stateIndex + 1) % (interaction.states.length || 1)];
  return next ? (next.action ?? next.name) : null;
}

/** The speed, metres per second, that carries a person `bounceMm` up under standard gravity. */
export function bounceSpeedMps(bounceMm: number): number {
  return Math.sqrt(2 * 9.80665 * (bounceMm / 1000));
}
