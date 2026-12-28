import { z } from "zod";
import { isRegistryIdShape } from "../ids";
import { PARAM_NAME } from "../part-dim";
import { DEFAULT_WALKER_BODY } from "../walk/body";
import type { PartIssue } from "../parts";
import { isPartModel3 } from "./schema-3";
import { behaviorReader, type PartBehaviorRow, type PartBehaviorSubject } from "./behaviors";

/**
 * A part type a person can wear while walking through a model with others.
 *
 * The part's own bodies and joints (schema-3.ts) already say how it can move,
 * and its instance parameters drive them. This adds only which values it
 * takes while its wearer stands, walks, crouches, climbs or is in the air, so
 * whatever someone draws with joints can be worn, whatever it looks like.
 *
 * The wearer looks along the part's front (+x) and stands at its origin.
 * Wearing a part is play: it places nothing and never edits the model.
 */

/**
 * When a motion plays. `still`: always, under the others. `walk`, `crouch`,
 * `air` (a jump or a flight) and `climb` take over as their wearer does that,
 * `sit` while they drive something with a seat, and `use` over them all while
 * they reach for a door or a switch, so it names only the arm that reaches.
 * Open: a reader keeps a word it doesn't know and never plays it.
 */
export const AVATAR_MOTIONS = ["still", "walk", "crouch", "air", "climb", "sit", "use"] as const;
export type AvatarMotionKind = (typeof AVATAR_MOTIONS)[number] | (string & {});

export const DEFAULT_AVATAR_EYE_HEIGHT_MM = DEFAULT_WALKER_BODY.eyeHeightMm;
/** One time round a motion's poses when it says neither how long nor how far. */
export const DEFAULT_AVATAR_MOTION_SECONDS = 2;
/** The longest side an avatar may have, millimetres: wings and tail included. */
export const MAX_AVATAR_SPAN_MM = 12_000;

const avatarPoseSchema = z.object({
  /** What the pose is: "Stride", "Wings up". */
  name: z.string().trim().min(1).max(80).optional(),
  /** Instance parameter values that put it there. One another pose names and this doesn't is at the part's own value. */
  values: z.record(z.string().regex(PARAM_NAME), z.number().finite()),
});
export type AvatarPose = z.infer<typeof avatarPoseSchema>;

const pointSchema = z.object({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite() });
const avatarPlantSchema = z.looseObject({
  body: z.string().min(1).max(64),
  /** The point, in the part's frame as drawn, millimetres. */
  at: pointSchema,
  /** When it lands and when it leaves, as shares of the way round. Past 1 is the next time round. */
  from: z.number().min(0).max(1),
  to: z.number().min(0).max(2),
  /** The angles and lengths that may be altered to hold it there. */
  with: z.array(z.string().regex(PARAM_NAME)).min(1).max(8),
});
/** A point of a body that stands on the ground while its wearer passes over it. */
export type AvatarPlant = z.infer<typeof avatarPlantSchema>;

/** Colours are materials (`#rrggbb` is a plain colour). */
export const avatarHandsSchema = z.looseObject({
  hand: z.string().trim().min(1).max(80),
  /** Absent: the hand's colour goes on up the arm, which is bare when the hand is. */
  sleeve: z.string().trim().min(1).max(80).optional(),
  /** What covers them: `skin` is nothing, with nails and creases. Absent, and any other a later version adds: a glove. */
  finish: z.string().trim().min(1).max(40).optional(),
});
export type AvatarHands = z.infer<typeof avatarHandsSchema>;

const avatarHoldSchema = z.looseObject({
  /** Which of its wearer's hands this is. */
  side: z.enum(["left", "right"]),
  body: z.string().min(1).max(64),
  /** The point that goes to what is held, in the part's frame as drawn: the hollow of a palm. */
  at: pointSchema,
  /** A point behind `at`, away from what is held: the back of the hand. Absent: it holds at any turn. */
  back: pointSchema.optional(),
  /** The angles and lengths that take it there. */
  with: z.array(z.string().regex(PARAM_NAME)).min(1).max(8),
  /** Values while it holds something: fingers closed. */
  values: z.record(z.string().regex(PARAM_NAME), z.number().finite()).optional(),
});
/** What an avatar takes hold of things with, such as a wheel its wearer steers by. */
export type AvatarHold = z.infer<typeof avatarHoldSchema>;

const avatarMotionSchema = z.looseObject({
  when: z.string().refine(isRegistryIdShape, "when it plays: still, walk, crouch, air, climb, sit or use, or an add-on's (<pack>.<name>)"),
  /** Gone through in order and round again, smoothly. One pose is held. */
  poses: z.array(avatarPoseSchema).min(1).max(16),
  /** One time round, by the clock. */
  seconds: z.number().min(0.1).max(60).optional(),
  /** One time round, by the ground covered, or for `climb` by the height gained, so limbs keep up with any speed. Used instead of `seconds`. */
  strideMm: z.number().min(50).max(50_000).optional(),
  /** Points that stay where they are on the ground for part of the way round. Needs `strideMm`. */
  plants: z.array(avatarPlantSchema).max(32).optional(),
});
export type AvatarMotion = z.infer<typeof avatarMotionSchema>;

const avatarLayerSchema = z.looseObject({
  name: z.string().trim().min(1).max(80).optional(),
  /** Gone through in order and round again. What each value adds is its difference from the part's own. */
  poses: z.array(avatarPoseSchema).min(1).max(16),
  /** One time round. */
  seconds: z.number().min(0.05).max(60),
  /** Rest between one time round and the next, for some time from the first to the second. It then starts and ends at rest by itself. Absent: it never stops. */
  restSeconds: z.tuple([z.number().min(0).max(600), z.number().min(0).max(600)]).optional(),
});
/** A small movement over whatever else the avatar does: a breath, a blink, a tail that sways. */
export type AvatarLayer = z.infer<typeof avatarLayerSchema>;

export const partAvatarSchema = z.looseObject({
  /** The wearer's eyes above the part's base. Absent: `DEFAULT_AVATAR_EYE_HEIGHT_MM`. */
  eyeHeightMm: z.number().min(100).max(4000).optional(),
  /** The parameter that follows how far up (+) or down (-) the wearer looks, degrees, kept within the parameter's own range. */
  look: z.string().regex(PARAM_NAME).optional(),
  /** The parameter that follows how far to the left (+) or right (-) of its body the wearer looks, degrees. The body then turns after the look, not with it. */
  turn: z.string().regex(PARAM_NAME).optional(),
  /** The hands its wearer sees in front of them. Absent: plain gloves. */
  hands: avatarHandsSchema.optional(),
  /** Absent: it glides. */
  motions: z.array(avatarMotionSchema).max(8).optional(),
  /** Over the motions, each adding to what they do. */
  layers: z.array(avatarLayerSchema).max(16).optional(),
  /** One for each hand. Absent: its hands stay in its motions' poses. */
  holds: z.array(avatarHoldSchema).max(2).optional(),
});
export type PartAvatar = z.infer<typeof partAvatarSchema>;

/** What an avatar says that the part can't do. Like an interaction's states, each pose is one its joints alone can reach, so wearing it never redraws a solid. */
function avatarIssues(avatar: PartAvatar, { definition, moves, redraws, standsAt, spanMm, length }: PartBehaviorSubject): PartIssue[] {
  if (!definition.model) return [{ field: "", message: "An avatar is drawn from the part's model; give the part a modeled shape" }];
  const { look, turn, motions = [], layers = [], holds = [] } = avatar;
  if (!moves && (look !== undefined || turn !== undefined || motions.length + layers.length + holds.length > 0)) return [{ field: "", message: "The avatar moves, and a part moves by its bodies and joints; this part has none. Leave out its motions to let it glide" }];
  const issues: PartIssue[] = [];
  const { instanceParams, model } = definition;
  const whyNot = (name: string): string | null => {
    const param = instanceParams.find((p) => p.name === name);
    return !param ? "isn't an instance parameter of the part" : param.kind !== "angle" ? "isn't an angle" : redraws(name) ? "changes a body's drawn shape" : null;
  };
  for (const [field, name, how] of [["look", look, "looks up and down"], ["turn", turn, "looks left and right"]] as const) {
    const why = name === undefined ? null : whyNot(name);
    if (why) issues.push({ field, message: `The avatar ${how} with ${name}, which ${why}; name an angle that turns a joint` });
  }
  const seen = new Set<string>();
  const bodies = new Set(isPartModel3(model) ? model.bodies.map((b) => b.id) : []);
  const cantMove = (params: readonly string[]) => params.find((name) => !instanceParams.some((p) => p.name === name && (p.kind === "angle" || p.kind === "length") && p.formula === undefined) || redraws(name));
  for (const { when, poses, plants = [], strideMm } of motions) {
    const field = `motions.${when}`;
    if (seen.has(when)) issues.push({ field, message: `The avatar has two motions for ${when}` });
    seen.add(when);
    for (const [i, p] of poses.entries()) issues.push(...standsAt(p.values, field, `Avatar ${when}, ${p.name ?? `pose ${i + 1}`}`));
    if (plants.length > 0 && strideMm === undefined) issues.push({ field, message: `The avatar's ${when} holds points to the ground, so it goes by the ground covered; give it a stride` });
    for (const { body, from, to, with: params } of plants) {
      const free = cantMove(params);
      const why = !bodies.has(body) ? `there is no body ${body}` : !(to > from && to - from <= 1) ? "it lands and leaves within one time round, in that order" : free !== undefined ? `${free} isn't an angle or a length that only moves joints` : null;
      if (why) issues.push({ field, message: `The avatar's ${when} can't hold a point of ${body} to the ground: ${why}` });
    }
  }
  for (const [i, { side, body, with: params, values = {} }] of holds.entries()) {
    const field = `holds.${i}`;
    const free = cantMove(params);
    const why = !bodies.has(body) ? `there is no body ${body}` : free !== undefined ? `${free} isn't an angle or a length that only moves joints` : holds.some((h, k) => k < i && h.side === side) ? "there are two for that hand" : holds.some((h, k) => k < i && h.with.some((name) => params.includes(name))) ? "both hands would move the same joint" : null;
    if (why) issues.push({ field, message: `The avatar can't hold things with its ${side} hand: ${why}` });
    else issues.push(...standsAt(values, field, `Avatar ${side} hand holding`));
  }
  for (const [i, { name, poses, restSeconds }] of layers.entries()) {
    const what = name ?? `layer ${i + 1}`;
    for (const [k, p] of poses.entries()) issues.push(...standsAt(p.values, `layers.${i}`, `Avatar ${what}, ${p.name ?? `pose ${k + 1}`}`));
    if (restSeconds && restSeconds[1] < restSeconds[0]) issues.push({ field: `layers.${i}`, message: `Avatar ${what} rests from ${restSeconds[0]} s to ${restSeconds[1]} s; put the shorter first` });
  }
  const span = issues.length === 0 ? spanMm() : null;
  if (span !== null && span > MAX_AVATAR_SPAN_MM) issues.push({ field: "", message: `The avatar is ${length(span)} across; one a person wears is at most ${length(MAX_AVATAR_SPAN_MM)}` });
  return issues;
}

export const AVATAR_BEHAVIOR: PartBehaviorRow<PartAvatar> = { kind: "avatar", label: "How it is worn", schema: partAvatarSchema, issues: avatarIssues };
/** How a person wears this type, null when nobody can. */
export const avatarOf = behaviorReader(AVATAR_BEHAVIOR);
