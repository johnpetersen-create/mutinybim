import { z } from "zod";

/**
 * Trade-neutral schematic representation primitives for composable part types
 * (`parts:schematic_1`). Allows an author or script to define custom 2D
 * schematic linework and external port anchors on a part type or individual
 * internal section, or let diagram layouts auto-compose from ordered sections
 * and `sectionLinks` with pluggable role glyphs.
 */

export const PARTS_SCHEMATIC_FEATURE = "parts:schematic_1";

const vec2TupleSchema = z.tuple([z.number().finite().min(-1000).max(1000), z.number().finite().min(-1000).max(1000)]);

const schematicConditionValueSchema = z.union([z.string().max(120), z.number().finite(), z.boolean()]);

export const schematicConditionSchema = z
  .object({
    param: z.string().trim().min(1).max(64),
    equals: schematicConditionValueSchema.optional(),
    notEquals: schematicConditionValueSchema.optional(),
    in: z.array(schematicConditionValueSchema).min(1).max(32).optional(),
    truthy: z.boolean().optional(),
  })
  .strict();

export type SchematicCondition = z.infer<typeof schematicConditionSchema>;

const schematicPenSchema = z.enum(["hair", "thin", "medium", "heavy", "wide"]);
const schematicFillSchema = z.enum(["solid", "mask"]);

const schematicCommonShape = {
  pen: schematicPenSchema.optional(),
  dashed: z.boolean().optional(),
  when: schematicConditionSchema.optional(),
};

/** 2D schematic drawing primitive in local schematic-mm coordinates (origin at frame center, y up). */
export const schematicPrimitiveSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("rect"),
    center: vec2TupleSchema,
    size: z.tuple([z.number().positive().max(2000), z.number().positive().max(2000)]),
    fill: schematicFillSchema.optional(),
    ...schematicCommonShape,
  }).strict(),
  z.object({
    kind: z.literal("circle"),
    center: vec2TupleSchema,
    radius: z.number().positive().max(1000),
    fill: schematicFillSchema.optional(),
    ...schematicCommonShape,
  }).strict(),
  z.object({
    kind: z.literal("arc"),
    center: vec2TupleSchema,
    radius: z.number().positive().max(1000),
    startDeg: z.number().finite().min(-720).max(720),
    sweepDeg: z.number().finite().min(-360).max(360),
    ...schematicCommonShape,
  }).strict(),
  z.object({
    kind: z.literal("line"),
    from: vec2TupleSchema,
    to: vec2TupleSchema,
    ...schematicCommonShape,
  }).strict(),
  z.object({
    kind: z.literal("polyline"),
    points: z.array(vec2TupleSchema).min(2).max(64),
    closed: z.boolean().optional(),
    fill: schematicFillSchema.optional(),
    ...schematicCommonShape,
  }).strict(),
  z.object({
    kind: z.literal("text"),
    at: vec2TupleSchema,
    text: z.string().min(1).max(60),
    heightMm: z.number().positive().max(100).optional(),
    anchor: z.enum(["start", "middle", "end"]).optional(),
    mask: z.boolean().optional(),
    ...schematicCommonShape,
  }).strict(),
]);

export type SchematicPrimitive = z.infer<typeof schematicPrimitiveSchema>;

export const SCHEMATIC_PORT_SIDES = ["left", "right", "top", "bottom"] as const;
export type SchematicPortSide = (typeof SCHEMATIC_PORT_SIDES)[number];

/** Explicit attachment point for an external connector on a part's schematic frame. */
export const partSchematicPortAnchorSchema = z
  .object({
    connectorId: z.string().trim().min(1).max(40),
    /** Coordinates on the schematic frame (local schematic mm relative to frame center). */
    at: vec2TupleSchema,
    side: z.enum(SCHEMATIC_PORT_SIDES),
    label: z.string().trim().min(1).max(24).optional(),
  })
  .strict();

export type PartSchematicPortAnchor = z.infer<typeof partSchematicPortAnchorSchema>;

/** Optional per-section schematic glyph override. */
export const partSectionSchematicSchema = z
  .object({
    widthMm: z.number().positive().max(500).optional(),
    heightMm: z.number().positive().max(500).optional(),
    /** Optional explicit position inside the parent schematic frame (local mm relative to center). */
    at: vec2TupleSchema.optional(),
    /** Optional registered `SYMBOL_POINT` id. */
    symbolId: z.string().trim().min(1).max(80).optional(),
    /** Optional custom 2D schematic primitives for this section. */
    primitives: z.array(schematicPrimitiveSchema).max(64).optional(),
    label: z.string().trim().min(1).max(40).optional(),
    showParams: z.array(z.string().trim().min(1).max(64)).max(6).optional(),
  })
  .strict();

export type PartSectionSchematic = z.infer<typeof partSectionSchematicSchema>;

export const PART_SCHEMATIC_MODES = ["auto", "custom", "hybrid"] as const;
export type PartSchematicMode = (typeof PART_SCHEMATIC_MODES)[number];

/** Whole-part schematic representation contract on `PartTypeDefinition`. */
export const partSchematicSchema = z
  .object({
    /** `auto`: compose from sections + sectionLinks; `custom`: draw primitives/symbol; `hybrid`: custom frame + auto-composed sections. */
    mode: z.enum(PART_SCHEMATIC_MODES).default("auto"),
    widthMm: z.number().positive().max(1000).optional(),
    heightMm: z.number().positive().max(1000).optional(),
    symbolId: z.string().trim().min(1).max(80).optional(),
    primitives: z.array(schematicPrimitiveSchema).max(128).optional(),
    ports: z.array(partSchematicPortAnchorSchema).max(32).optional(),
    /** Ordered label line templates (e.g. `["{mark}", "{capacity}"]`) printed beside or below the schematic block. */
    labelLines: z.array(z.string().trim().min(1).max(120)).max(8).optional(),
  })
  .strict();

export type PartSchematic = z.infer<typeof partSchematicSchema>;

export interface PartSchematicIssue {
  readonly field: string;
  readonly message: string;
}

/** Evaluates a `SchematicCondition` against live part or section parameter values. */
export function schematicConditionMatches(
  when: SchematicCondition | undefined,
  values: Readonly<Record<string, unknown>>,
): boolean {
  if (!when) return true;
  const val = values[when.param];
  if (when.truthy !== undefined) {
    const isTruthy = Boolean(val) && val !== 0 && val !== "";
    if (isTruthy !== when.truthy) return false;
  }
  if (when.equals !== undefined && val !== when.equals) return false;
  if (when.notEquals !== undefined && val === when.notEquals) return false;
  if (when.in !== undefined && !when.in.includes(val as string | number | boolean)) return false;
  return true;
}

/** Validates a part type's `schematic` definition against its declared external connectors. */
export function partSchematicIssues(
  schematic: PartSchematic | undefined,
  knownConnectorIds: ReadonlySet<string>,
): PartSchematicIssue[] {
  if (!schematic) return [];
  const issues: PartSchematicIssue[] = [];
  if (
    schematic.mode === "custom" &&
    !schematic.symbolId &&
    (!schematic.primitives || schematic.primitives.length === 0)
  ) {
    issues.push({
      field: "schematic",
      message: 'Custom schematic mode requires either "symbolId" or at least one primitive in "primitives".',
    });
  }
  const seenPorts = new Set<string>();
  for (const port of schematic.ports ?? []) {
    if (seenPorts.has(port.connectorId)) {
      issues.push({
        field: `schematic.ports.${port.connectorId}`,
        message: `Schematic port anchor for connector "${port.connectorId}" is defined twice.`,
      });
    }
    seenPorts.add(port.connectorId);
    if (!knownConnectorIds.has(port.connectorId)) {
      issues.push({
        field: `schematic.ports.${port.connectorId}`,
        message: `Schematic port anchor references unknown connector "${port.connectorId}".`,
      });
    }
  }
  return issues;
}
