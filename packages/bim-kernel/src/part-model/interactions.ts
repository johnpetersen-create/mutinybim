import { z } from "zod";
import { DEFAULT_WALKER_BODY } from "../walk/body";
import { isRegistryIdShape } from "../ids";
import { PARAM_NAME } from "../part-dim";
import type { ParamValue } from "../types";
import { partGripSchema } from "./grips";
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
/** A peer that advertises this also reads a value turned up and down, a wait, a clear distance and a named mover. */
export const PARTS_INTERACTIONS_2_FEATURE = "parts:interactions_2";
/** A peer that advertises this also works the other interactions of a part that one of them `moves`. */
export const PARTS_INTERACTIONS_3_FEATURE = "parts:interactions_3";

/**
 * What sets an interaction off. `use`: a person faces it within reach and
 * presses the use key. `stand`: a person's feet come down on it. `signal`:
 * another part's interaction with the same signal value, or one of its own
 * part's that `moves` it. `climb`: a person walking into it climbs it. `carry`: a person carries the part, and its
 * `grip` says how a hand holds it; two of them are for two hands. `run`: it
 * goes round its states, over and over, while the element runs. `follow`: it
 * stands in its last state while the element runs and in its first while it
 * doesn't. The model's links say what runs (effects/graph.ts). Open: a reader
 * keeps a trigger it doesn't know and never fires it.
 */
export const INTERACTION_TRIGGERS = ["use", "stand", "signal", "climb", "carry", "run", "follow"] as const;
export const CARRY_TRIGGER = "carry";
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

/** A value a person turns up and down a step at a time: a dial, a reading on a wall. */
export const interactionLevelSchema = z.object({
  /** What it is kept under while people walk: one of the part's own parameters, which then moves its joints, or a new name, which moves nothing. */
  param: z.string().regex(PARAM_NAME),
  min: z.number().finite(),
  max: z.number().finite(),
  step: z.number().finite().positive(),
  start: z.number().finite(),
  /** Shown after the value: "°F". */
  unit: z.string().trim().min(1).max(12).optional(),
}).refine((l) => l.min < l.max && l.start >= l.min && l.start <= l.max, "min must be below max, with start between them");
export type InteractionLevel = z.infer<typeof interactionLevelSchema>;

const waterCoordinate = z.number().finite().min(-100000).max(100000);
const waterPoint = z.tuple([waterCoordinate, waterCoordinate, waterCoordinate]);

/** A visual outlet on a part. Positions are in its own frame in mm. */
export const walkWaterSchema = z.object({
  param: z.string().regex(PARAM_NAME),
  fromMm: waterPoint,
  toMm: waterPoint,
  diameterMm: z.number().finite().positive().max(100),
  flightSeconds: z.number().finite().min(0.02).max(2),
}).strict().refine(jet => jet.fromMm.some((n, i) => n !== jet.toMm[i]), "Choose a different end point for the water.");
export type WalkWater = z.infer<typeof walkWaterSchema>;

export const partInteractionSchema = z.looseObject({
  waterJet: walkWaterSchema.optional(),
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/, "lower case letters, digits, - and _, starting with a letter (40 at most)"),
  /** What a person uses: "Front door", "Switch 3". */
  name,
  trigger: z.string().refine(isRegistryIdShape, "a trigger such as use, stand or signal, or an add-on's (<pack>.<name>)"),
  /** The body a person faces or stands on. Absent: any of the part. */
  body: z.string().min(1).max(48).optional(),
  /** Each use moves to the next state, and from the last back to the first. */
  states: z.array(interactionStateSchema).min(2).max(12).optional(),
  /** Each use moves it a step, in place of `states`. */
  level: interactionLevelSchema.optional(),
  /** How long a move takes. Absent: `DEFAULT_INTERACTION_SECONDS`. 0 is at once. */
  seconds: z.number().min(0).max(60).optional(),
  /** It goes back to the first state by itself, this long after arriving (a push button, a self-closing door). */
  returnAfterSeconds: z.number().min(0).max(600).optional(),
  /** It starts to move this long after it is used. */
  delaySeconds: z.number().min(0).max(60).optional(),
  /** It waits to go back to its first state while a person is this close, millimetres. */
  clearMm: z.number().positive().max(10_000).optional(),
  /** Throws a person standing on it this high, millimetres. */
  bounceMm: z.number().positive().max(50_000).optional(),
  /**
   * The text parameter whose value links parts: using this one moves every
   * `signal` interaction, on any part, that reads the same value to the same
   * state (a button and the gate it opens). An empty value links nothing.
   */
  signal: z.string().regex(PARAM_NAME).optional(),
  /**
   * Other interactions of this same part that using this one moves, by id: a
   * lever and the leaf it opens. They answer as they would a signal, but it
   * stays inside the part, so a second one of the type is left alone.
   */
  moves: z.array(z.string().min(1).max(40)).min(1).max(MAX_INTERACTIONS).optional(),
  /** Where a hand takes hold of it. Absent: worked out from the shape of the body that moves, or of what is in reach on a `climb`. */
  grip: partGripSchema.optional(),
  /** It moves only while the element has what it works from (a door with a motor). Absent: it moves by hand. */
  needsSupply: z.boolean().optional(),
  /**
   * What this turns on and off in the model's own links. `position` is the
   * numbered position it works, on something that has several; absent, the one
   * it has. `off` names the state that is off, and every other state is on.
   * Without `off`, where it starts is how the model has it (a source is on,
   * a call for something to run is off) and anywhere else is the other way.
   */
  turns: z.looseObject({ position: z.number().int().min(0).max(10_000).optional(), off: name.optional() }).optional(),
  /** What moves its drawing, by id (`<pack>.<name>`). Absent: the part's own bodies and joints. A viewer without that mover leaves it still. */
  mover: z.string().refine(isRegistryIdShape, "a mover such as an add-on's <pack>.<name>").optional(),
  /** What that mover needs to know, in its own words. The mover checks it. */
  how: z.record(z.string().max(80), z.json()).optional(),
});
export type PartInteraction = z.infer<typeof partInteractionSchema>;

export const partInteractionsSchema = z.array(partInteractionSchema).max(MAX_INTERACTIONS);

interface InteractiveDefinition {
  readonly interactions?: readonly PartInteraction[] | undefined;
  readonly positions?: readonly PartPosition[] | undefined;
}

/** Whether a peer that reads only the first kind of interaction would misread this one. */
export function interactionNeedsFeature2(i: PartInteraction): boolean {
  return i.level !== undefined || i.delaySeconds !== undefined || i.clearMm !== undefined || i.mover !== undefined || i.how !== undefined;
}

/** Whether a peer without `parts:interactions_3` would leave what this one moves still. */
export const interactionNeedsFeature3 = (i: PartInteraction): boolean => i.moves !== undefined;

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

/** The speed, metres per second, that carries a person `bounceMm` up under the gravity they walk in. */
export function bounceSpeedMps(bounceMm: number, gravityMmPerSec2: number = DEFAULT_WALKER_BODY.gravityMmPerSec2): number {
  return Math.sqrt(2 * gravityMmPerSec2 * bounceMm) / 1000;
}
