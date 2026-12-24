import { z } from "zod";
import { isRegistryIdShape } from "../ids";
import { PARAM_NAME } from "../part-dim";
import { DEFAULT_WALKER_BODY } from "../walk/body";
import type { PartIssue } from "../parts";
import { behaviorReader, type PartBehaviorRow, type PartBehaviorSubject } from "./behaviors";

/**
 * A part type a person can wear while walking through a model with others.
 *
 * The part's own bodies and joints (schema-3.ts) already say how it can move,
 * and its instance parameters drive them. This adds only which values it
 * takes while its wearer stands, walks, crouches or is in the air, so
 * whatever someone draws with joints can be worn, whatever it looks like.
 *
 * The wearer looks along the part's front (+x) and stands at its origin.
 * Wearing a part is play: it places nothing and never edits the model.
 */

/**
 * When a motion plays. `still`: always, under the others. `walk`, `crouch`
 * and `air` (a jump or a flight) take over as their wearer does that, and
 * `use` over them all while they reach for a door or a switch, so it names
 * only the arm that reaches. Open: a reader keeps a word it doesn't know and
 * never plays it.
 */
export const AVATAR_MOTIONS = ["still", "walk", "crouch", "air", "use"] as const;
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

const avatarMotionSchema = z.looseObject({
  when: z.string().refine(isRegistryIdShape, "when it plays: still, walk, crouch, air or use, or an add-on's (<pack>.<name>)"),
  /** Gone through in order and round again, smoothly. One pose is held. */
  poses: z.array(avatarPoseSchema).min(1).max(16),
  /** One time round, by the clock. */
  seconds: z.number().min(0.1).max(60).optional(),
  /** One time round, by the ground covered, so feet keep up with any speed. Used instead of `seconds`. */
  strideMm: z.number().min(50).max(50_000).optional(),
});
export type AvatarMotion = z.infer<typeof avatarMotionSchema>;

export const partAvatarSchema = z.looseObject({
  /** The wearer's eyes above the part's base. Absent: `DEFAULT_AVATAR_EYE_HEIGHT_MM`. */
  eyeHeightMm: z.number().min(100).max(4000).optional(),
  /** The parameter that follows how far up (+) or down (-) the wearer looks, degrees, kept within the parameter's own range. */
  look: z.string().regex(PARAM_NAME).optional(),
  /** Colours of the hands its wearer sees in front of them, as materials (`#rrggbb` is a plain colour). Absent: plain gloves. */
  hands: z.looseObject({ hand: z.string().trim().min(1).max(80), sleeve: z.string().trim().min(1).max(80).optional() }).optional(),
  /** Absent: it glides. */
  motions: z.array(avatarMotionSchema).max(8).optional(),
});
export type PartAvatar = z.infer<typeof partAvatarSchema>;

/** What an avatar says that the part can't do. Like an interaction's states, each pose is one its joints alone can reach, so wearing it never redraws a solid. */
function avatarIssues(avatar: PartAvatar, { definition, moves, redraws, standsAt, spanMm, length }: PartBehaviorSubject): PartIssue[] {
  if (!definition.model) return [{ field: "", message: "An avatar is drawn from the part's model; give the part a modeled shape" }];
  const { look, motions = [] } = avatar;
  if (!moves && (look !== undefined || motions.length > 0)) return [{ field: "", message: "The avatar moves, and a part moves by its bodies and joints; this part has none. Leave out its motions to let it glide" }];
  const issues: PartIssue[] = [];
  if (look !== undefined) {
    const param = definition.instanceParams.find((p) => p.name === look);
    const why = !param ? "isn't an instance parameter of the part" : param.kind !== "angle" ? "isn't an angle" : redraws(look) ? "changes a body's drawn shape" : null;
    if (why) issues.push({ field: "look", message: `The avatar looks up and down with ${look}, which ${why}; name an angle that turns a joint` });
  }
  const seen = new Set<string>();
  for (const { when, poses } of motions) {
    const field = `motions.${when}`;
    if (seen.has(when)) issues.push({ field, message: `The avatar has two motions for ${when}` });
    seen.add(when);
    for (const [i, p] of poses.entries()) issues.push(...standsAt(p.values, field, `Avatar ${when}, ${p.name ?? `pose ${i + 1}`}`));
  }
  const span = issues.length === 0 ? spanMm() : null;
  if (span !== null && span > MAX_AVATAR_SPAN_MM) issues.push({ field: "", message: `The avatar is ${length(span)} across; one a person wears is at most ${length(MAX_AVATAR_SPAN_MM)}` });
  return issues;
}

export const AVATAR_BEHAVIOR: PartBehaviorRow<PartAvatar> = { kind: "avatar", label: "How it is worn", schema: partAvatarSchema, issues: avatarIssues };
/** How a person wears this type, null when nobody can. */
export const avatarOf = behaviorReader(AVATAR_BEHAVIOR);
