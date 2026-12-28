import { z } from "zod";
import { dimSchema } from "../part-dim";
import { PLANE_AXES, partModelSchema, type PartModel } from "./schema";
import { PART_MODEL_SCHEMA_2, partModelSchema2, type PartModel2 } from "./schema-2";

/** Schema 3 adds rigid bodies, parent-relative joints, and closures to the schema 2 solid program. */
export const GEOMETRY_PART_MECHANISM_1_FEATURE = "geometry:part_mechanism_1";

export const PART_MODEL_SCHEMA_3 = 3;

/** The part's fixed piece: the parent of a joint that holds a body to the part itself, and the home of every feature no body lists. */
export const GROUND_BODY = "ground";

/** How far a closure may be open before the model says so (millimetres), unless it names its own. */
export const DEFAULT_CLOSURE_TOLERANCE_MM = 0.01;

const ID = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;
const idSchema = z.string().regex(ID, "starts with a letter; letters, digits, - and _ (48 at most)");
const nameSchema = z.string().trim().min(1).max(80);
const point3Schema = z.object({ x: dimSchema, y: dimSchema, z: dimSchema });

export const partBodySchema = z.object({
  id: idSchema,
  name: nameSchema,
  /** The features that make this body, built in the model's feature order. Empty: it only carries other bodies, as a steering knuckle carries its wheel, or skins. */
  features: z.array(idSchema).max(400),
});
export type PartBody = z.infer<typeof partBodySchema>;

/** A line through `at` along one of the part's axes, in the part's frame as drawn (every joint at 0). */
export const jointAxisSchema = z.object({ at: point3Schema, along: z.enum(PLANE_AXES) });
export type JointAxis = z.infer<typeof jointAxisSchema>;

const jointBase = {
  id: idSchema,
  name: nameSchema,
  /** The body this one rides on, or `ground`. */
  parent: idSchema,
  /** The body the joint moves. A body has at most one joint; a body with none stays where it was drawn. */
  child: idSchema,
};

const movingJoint = {
  ...jointBase,
  axis: jointAxisSchema,
  /** Degrees for a turn, millimetres for a slide, relative to the drawn pose. */
  value: dimSchema.optional(),
  limits: z.object({ min: dimSchema, max: dimSchema }).optional(),
};

export const JOINT_KINDS = ["revolute", "prismatic", "fixed"] as const;
export type JointKind = (typeof JOINT_KINDS)[number];

export const partJointSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("revolute"), ...movingJoint }),
  z.object({ kind: z.literal("prismatic"), ...movingJoint }),
  z.object({ kind: z.literal("fixed"), ...jointBase }),
]);
export type PartJoint = z.infer<typeof partJointSchema>;

/** A point that moves with a body (or stays with `ground`), given in the part's frame as drawn. */
export const bodyPointSchema = z.object({ body: idSchema, at: point3Schema });
export type BodyPoint = z.infer<typeof bodyPointSchema>;

/** A line's direction: one of the part's axes, or any direction in the part's frame as drawn (a track set at an angle). Its length doesn't matter. */
export const lineDirectionSchema = z.union([z.enum(PLANE_AXES), point3Schema]);
export type LineDirection = z.infer<typeof lineDirectionSchema>;

/** The joint a track solves, or the shoulder and elbow a pin solves, with one branch for the loop. */
export const closureSolveSchema = z.object({
  joints: z.array(idSchema).min(1).max(2),
  branch: z.union([z.literal(1), z.literal(-1)]),
});
export type ClosureSolve = z.infer<typeof closureSolveSchema>;

const closureBase = {
  id: idSchema,
  name: nameSchema,
  /** How far open it may be, millimetres; absent: `DEFAULT_CLOSURE_TOLERANCE_MM`. */
  toleranceMm: z.number().positive().max(1000).optional(),
  /** The joints this closure sets by a closed formula; absent: it only checks. */
  solve: closureSolveSchema.optional(),
};

export const partClosureSchema = z.discriminatedUnion("kind", [
  /** The two points stay together (a pin through two links). */
  z.object({ kind: z.literal("coincident"), ...closureBase, a: bodyPointSchema, b: bodyPointSchema }),
  /** The point stays on a line that moves with a body or stays with ground (a roller in a track). */
  z.object({ kind: z.literal("on_line"), ...closureBase, point: bodyPointSchema, line: z.object({ body: idSchema, at: point3Schema, along: lineDirectionSchema }) }),
]);
export type PartClosure = z.infer<typeof partClosureSchema>;

export const partModelSchema3 = partModelSchema2.extend({
  schema: z.literal(PART_MODEL_SCHEMA_3),
  bodies: z.array(partBodySchema).max(100),
  joints: z.array(partJointSchema).max(100),
  closures: z.array(partClosureSchema).max(100),
});
export type PartModel3 = z.infer<typeof partModelSchema3>;

/**
 * Any stored part model: schema 3 or 2, or schema 1 read exactly as before.
 * Schema 1 names no version, so only a model that names none is read as one:
 * a model that says `schema: 3` (or 2) and doesn't parse as that is refused,
 * never read as a still part with its bodies and joints dropped.
 */
export const anyPartModelSchema = z.union([partModelSchema3, partModelSchema2, partModelSchema.extend({ schema: z.never().optional() })]);
export type AnyPartModel = PartModel | PartModel2 | PartModel3;

export function isPartModel2(model: AnyPartModel): model is PartModel2 {
  return "schema" in model && model.schema === PART_MODEL_SCHEMA_2;
}

export function isPartModel3(model: AnyPartModel): model is PartModel3 {
  return "schema" in model && model.schema === PART_MODEL_SCHEMA_3;
}

/** A model whose body is a solid program (schema 2 or 3): profiles, body and repeat features, symbols. */
export function isSolidProgramModel(model: AnyPartModel): model is PartModel2 | PartModel3 {
  return "schema" in model && (model.schema === PART_MODEL_SCHEMA_2 || model.schema === PART_MODEL_SCHEMA_3);
}

/** Which schema a stored part model is written in. */
export function partModelSchemaVersion(model: AnyPartModel): 1 | 2 | 3 {
  return isPartModel3(model) ? 3 : isSolidProgramModel(model) ? 2 : 1;
}

/** A model with a skin whose surface is in a file. */
export function partModelHasFileSkins(model: AnyPartModel | undefined): boolean {
  return model?.features.some((f) => f.kind === "skin" && f.surface !== undefined) ?? false;
}

/** A model an older reader refuses: it has a skin, or a body that draws nothing of its own. */
export function partModelHasSkins(model: AnyPartModel | undefined): boolean {
  if (!model || !isSolidProgramModel(model)) return false;
  return model.features.some((f) => f.kind === "skin") || (isPartModel3(model) && model.bodies.some((b) => b.features.length === 0));
}
