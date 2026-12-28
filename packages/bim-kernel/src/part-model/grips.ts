import { z } from "zod";
import { isRegistryIdShape } from "../ids";
import { dimSchema } from "../part-dim";

/**
 * How a person's hand takes hold of what they use while walking through the
 * model. Absent, a viewer works one out from the shape of the body that
 * moves, so a part needs this only when that guess is wrong.
 */

/** A peer that advertises this knows the grips on a part type's interactions. */
export const PARTS_INTERACTION_GRIPS_FEATURE = "parts:interaction_grips_1";

/**
 * `lever`, `bar`: fingers close round it. `push`: the open palm goes on it.
 * `knob`: fingertips pinch it and turn with it. `press`: one finger, straight
 * on. `flick`: one finger beside it, pushing it over. `hook`: fingers go round
 * a free edge. `carry`: the palm on its side. Open: a reader that doesn't know
 * a kind still holds it at the same point (`heldGripKind`).
 */
export const PART_GRIP_KINDS = ["lever", "bar", "push", "knob", "press", "flick", "hook", "carry"] as const;
export type PartGripKind = (typeof PART_GRIP_KINDS)[number] | (string & {});

const isPartGripKind = (kind: string): kind is (typeof PART_GRIP_KINDS)[number] => PART_GRIP_KINDS.some((known) => known === kind);

/**
 * The kind a reader holds a grip as. An add-on's own kind that the reader has
 * no pose for is held by what else the grip says: fingers close round
 * something with a thickness, and otherwise one finger touches it.
 */
export function heldGripKind(grip: PartGrip): (typeof PART_GRIP_KINDS)[number] {
  return isPartGripKind(grip.kind) ? grip.kind : grip.thicknessMm !== undefined ? "bar" : "press";
}

const direction = z.tuple([z.number().min(-1).max(1), z.number().min(-1).max(1), z.number().min(-1).max(1)])
  .refine((v) => Math.hypot(...v) > 0.01, "a direction such as [0, 1, 0]");

export const partGripSchema = z.looseObject({
  kind: z.string().refine(isRegistryIdShape, "a grip such as lever, bar, push, knob, press, flick, hook or carry, or an add-on's (<pack>.<name>)"),
  /** The middle of what is held, or the point touched, in the part's own frame as it is drawn (mm). It moves with the interaction's body. What is climbed is held anywhere along `along` from here. */
  at: z.tuple([dimSchema, dimSchema, dimSchema]),
  /** Out of its face, toward the person: [0, 1, 0]. */
  out: direction,
  /** The way a bar or an edge runs, or the way a flick pushes. Absent: level. */
  along: direction.optional(),
  /** From what it hangs on toward its free side, so the nearer hand takes it. An edge needs it: fingers go round that side. */
  free: direction.optional(),
  /** How thick what the fingers close round is, millimetres. */
  thicknessMm: dimSchema.optional(),
  /** For a bar that isn't round: its measure from the face `out` looks from to its back. `thicknessMm` is then how wide that face is. */
  depthMm: dimSchema.optional(),
});
export type PartGrip = z.infer<typeof partGripSchema>;
