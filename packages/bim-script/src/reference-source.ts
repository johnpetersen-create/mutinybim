import { CALC_CODE_OF_RECORD_DISCIPLINES, supportedCodeOfRecordEditions } from "@permitzip/bim-calc";
import { COMMAND_POINT, MARKUP_KINDS, LEGACY_PART_GEOMETRY_LIMIT, PART_GEOMETRY_LIMIT, PARTS_EXTENDED_GEOMETRY_FEATURE, LOCKABLE_CATEGORIES, MAX_MERGE_INTO_CHOICES, MAX_MERGE_RESOLUTIONS, commandSchema } from "@permitzip/bim-kernel";
import { MAX_SCRIPT_SOURCE_CHARS, scriptParameterSchema } from "@permitzip/bim-library";
import { z } from "zod";
import type { Json, LookupCatalog, ReferenceSource } from "./lookup-catalog";
import { notOffered } from "./output";

export const PREBUILT_LOOKUP_CATALOG: LookupCatalog | null = null;

/**
 * The one place the reference reads the kernel's commands, bim-calc and the
 * library. A lookup's program has `reference-source.prebuilt.ts` in its place
 * (bim-script-runner's `build.ts`), so a value the reference needs from them
 * goes here and in the catalog. An import of them elsewhere in the reference
 * would load them into every lookup.
 */

function typeOf(schema: z.ZodObject): string | null {
  const t: unknown = schema.shape.type;
  return t instanceof z.ZodLiteral && typeof t.value === "string" ? t.value : null;
}

function jsonSchemaOf(schema: z.ZodType): Json {
  const out = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" });
  const { $schema: _drop, ...rest } = out as Json;
  return rest;
}

export const REFERENCE_SOURCE: ReferenceSource = {
  markupKinds: MARKUP_KINDS,
  lockableCategories: LOCKABLE_CATEGORIES,
  maxMergeResolutions: MAX_MERGE_RESOLUTIONS,
  maxMergeIntoChoices: MAX_MERGE_INTO_CHOICES,
  partGeometry: { standard: LEGACY_PART_GEOMETRY_LIMIT, extended: PART_GEOMETRY_LIMIT, feature: PARTS_EXTENDED_GEOMETRY_FEATURE },
  // From bim-calc's own lists: "electrical: NFPA 70 (NEC) 2020 or NFPA 70 (NEC) 2023; …".
  calcCodeEditions: CALC_CODE_OF_RECORD_DISCIPLINES.map((d) => `${d}: ${supportedCodeOfRecordEditions(d).map((o) => o.label).join(" or ")}`).join("; "),
  maxScriptSourceChars: MAX_SCRIPT_SOURCE_CHARS,
  scriptParameterSchema: jsonSchemaOf(scriptParameterSchema),
  commandPoint: COMMAND_POINT,
  kernelCommands: () => commandSchema.options.flatMap((option) => {
    const type = typeOf(option);
    return type && notOffered({ type }) === null ? [{ type, schema: option }] : [];
  }),
  jsonSchemaOf,
};
