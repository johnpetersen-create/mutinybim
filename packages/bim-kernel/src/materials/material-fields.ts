import { z } from "zod";
import { MATERIAL_CUT_HATCHES, MATERIAL_PATTERNS, MATERIAL_RIPPLES, MATERIAL_SURFACE_HATCHES } from "./contract";
import { materialPaintSchema, PAINT_FITS } from "./painting";
import { CLEARANCE_FACES } from "../part-model/faces";

/** The fields of `MaterialDef` a record may hold, wherever it is kept: in the model (`project.ts`) or in a part type (`part-materials.ts`). */

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Give a colour as #rrggbb");
const unit = z.number().finite().min(0).max(1);

/** Real-world size of one repeat of the material's pattern or paint, and its turn. No image addresses (`project.ts`). */
const texturesSchema = z
  .object({
    /** Width of one repeat on the surface, mm. */
    tileWidthMm: z.number().finite().min(1).max(100_000).optional(),
    /** Height of one repeat on the surface, mm. */
    tileHeightMm: z.number().finite().min(1).max(100_000).optional(),
    /** Turn on the surface, degrees. */
    rotationDeg: z.number().finite().min(-360).max(360).optional(),
    /** Strength of the relief, 0 to 4 (1 as made). */
    normalScale: z.number().finite().min(0).max(4).optional(),
    paint: materialPaintSchema.optional(),
    fit: z.enum(PAINT_FITS).optional(),
    faces: z.array(z.enum(CLEARANCE_FACES)).min(1).max(6).optional(),
    /** Not there where the color painting covers less than this. */
    cutout: z.number().finite().gt(0).max(1).optional(),
  })
  .strict()
  .refine((t) => t.paint || (!t.fit && !t.faces), "fit and faces say where a paint goes; give paint too")
  .refine((t) => !t.faces || t.fit === "once", 'A paint on some faces only is laid once on each: give fit "once"')
  .refine((t) => t.cutout === undefined || t.paint?.color, "cutout goes by what paint.color leaves clear; give that too");

/** Older peers reject both fields, even when brightness is zero. */
export const MATERIALS_EMISSION_FEATURE = "materials:emission_1";

export function hasEmissionFields(material: object): boolean {
  return ("emissive" in material && material.emissive !== undefined) ||
    ("emissiveIntensity" in material && material.emissiveIntensity !== undefined);
}

export const MATERIAL_FIELDS = {
  category: z.string().trim().min(1).max(60).optional(),
  color: hexColor,
  emissive: hexColor.optional(),
  emissiveIntensity: z.number().finite().min(0, "Use zero or a positive brightness multiplier").optional(),
  roughness: unit.optional(),
  metalness: unit.optional(),
  opacity: z.number().finite().gt(0).max(1).optional(),
  pattern: z.enum(MATERIAL_PATTERNS).optional(),
  ripples: z.enum(MATERIAL_RIPPLES).optional(),
  supportsPlacement: z.boolean().optional(),
  ior: z.number().finite().min(1).max(2.5).optional(),
  transmission: unit.optional(),
  textures: texturesSchema.optional(),
  planCutFill: z.union([hexColor, unit]).optional(),
  planCutHatch: z.enum(MATERIAL_CUT_HATCHES).optional(),
  surfaceHatch: z.enum(MATERIAL_SURFACE_HATCHES).optional(),
  thermalConductivityWPerMK: z.number().finite().positive().max(1000).optional(),
  densityKgPerM3: z.number().finite().positive().max(30_000).optional(),
  specificHeatJPerKgK: z.number().finite().positive().max(10_000).optional(),
  reflectance: unit.optional(),
  displayColorOnly: z.literal(true).optional(),
  solarReflectance: unit.optional(),
  thermalEmittance: unit.optional(),
  clearcoat: unit.optional(),
  clearcoatRoughness: unit.optional(),
};
