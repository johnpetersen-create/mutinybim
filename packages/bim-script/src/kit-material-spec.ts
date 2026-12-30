import { glazingMaterialProblem, MATERIAL_GLAZING_ID_KEY, materialIn, type ClearanceFace, type MaterialDef, type MaterialPaint, type MaterialPattern, type MaterialTextureMaps, type PaintFit } from "@permitzip/bim-kernel";
import { convert, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { refuseExtraUnit } from "./length-option";
import { onWorking } from "./working";

/**
 * What a script says of a material, wherever it is kept: in the model
 * (`rendering.defineMaterial`) or in a part type (`PartBuilder.material`,
 * `parts.paint`).
 */
export interface MaterialSpec {
  /** Free grouping word shown in pickers: `"finish"`, `"masonry"`, `"roofing"`, … */
  readonly category?: string;
  /** Base colour, `#rrggbb`. */
  readonly color: string;
  /** Light emitted by the surface, as #rrggbb. This is a render colour, independent of electrical loads and photometry. */
  readonly emissive?: string;
  /** Brightness multiplier for the emitted colour. Defaults to 1. Zero turns it off. */
  readonly emissiveIntensity?: number;
  /** 0 (polished) to 1 (matte). */
  readonly roughness?: number;
  /** 0 (dielectric) to 1 (metal). */
  readonly metalness?: number;
  /** Above 0 up to 1 (opaque). */
  readonly opacity?: number;
  /** Procedural surface pattern the viewer draws (`"stucco"`, `"stone"`, `"tile"`, `"wood"`, …): see `MATERIAL_PATTERNS`. */
  readonly pattern?: MaterialPattern;
  /** Procedural ripple texture for water surfaces. */
  readonly ripples?: MaterialDef["ripples"];
  /** Set false when the body is a liquid or other non-supporting volume. */
  readonly supportsPlacement?: boolean;
  /** Index of refraction, 1 to 2.5. */
  readonly ior?: number;
  /** Fraction of incident light transmitted, 0 to 1. */
  readonly transmission?: number;
  /** Real-world size of one repeat of the pattern: one length (square) or `{ width, height }`. */
  readonly tile?: Measure | { readonly width: Measure; readonly height?: Measure };
  /** Turn of the pattern on the surface, degrees (-360 to 360). */
  readonly tileRotationDeg?: number;
  /** Strength of the pattern's relief, 0 to 4 (1 as made). */
  readonly relief?: number;
  /** Thermal conductivity, W/(m·K). Give this or `rPerInch`, not both. */
  readonly thermalConductivityWPerMK?: number;
  /** R-value per inch of thickness (h·ft²·°F/Btu per in.), as product data sheets print it. Converted to conductivity. */
  readonly rPerInch?: number;
  readonly densityKgPerM3?: number;
  readonly specificHeatJPerKgK?: number;
  /** Visible reflectance, 0 to 1. */
  readonly reflectance?: number;
  /**
   * `true`: the colour is only how it looks, not a measured surface, as an IFC import marks the materials it makes
   * from its file's colours. Lighting then keeps its standard room values and glass is judged by opacity alone.
   * Saving a material writes only what the spec gives, so leaving this out clears it.
   */
  readonly displayColorOnly?: true;
  /** Solar reflectance, 0 to 1 (cool-roof data). */
  readonly solarReflectance?: number;
  /** Thermal emittance, 0 to 1 (cool-roof data). */
  readonly thermalEmittance?: number;
  readonly clearcoat?: number;
  readonly clearcoatRoughness?: number;
  /** Plan cut fill: `#rrggbb` or a grey level 0 to 1. */
  readonly planCutFill?: string | number;
  /** Plan cut hatch (`MATERIAL_CUT_HATCHES`). */
  readonly planCutHatch?: string;
  /** Elevation surface hatch (`MATERIAL_SURFACE_HATCHES`). */
  readonly surfaceHatch?: string;
  /**
   * What is painted on it, as data: `{ color?, relief?, roughness?, glow?, normal?, shine? }`, each a painting
   * `{ width, height, marks }`. Marks are drawn in order: `rect`, `ellipse`, `path`, `text`, `speckle`,
   * `picture` (a file the project keeps, by id and digest) `repeat` (its marks again in columns
   * and rows) and `ring` (its marks again round a point).
   */
  readonly paint?: MaterialPaint;
  /** `"repeat"`: the painting at its real size (`tile`), again and again. `"once"`: fitted to each side of a body. `"wrap"`: by a file's own picture coordinates (`skinFile`). */
  readonly fit?: PaintFit;
  /** With `fit: "once"`, only these sides: `"front"` (+x), `"back"`, `"left"` (+y), `"right"`, `"top"`, `"bottom"`. */
  readonly faces?: readonly ClearanceFace[];
  /** Not there where `paint.color` covers less than this, 0 to 1: hair, leaves, netting. */
  readonly cutout?: number;
}

/** Every key of `MaterialSpec`, for `knownOptionKeys`. */
export const MATERIAL_SPEC_OPTIONS = {
  category: true,
  color: true,
  emissive: true,
  emissiveIntensity: true,
  roughness: true,
  metalness: true,
  opacity: true,
  pattern: true,
  ripples: true,
  supportsPlacement: true,
  ior: true,
  transmission: true,
  tile: true,
  tileRotationDeg: true,
  relief: true,
  paint: true,
  fit: true,
  faces: true,
  cutout: true,
  thermalConductivityWPerMK: true,
  rPerInch: true,
  densityKgPerM3: true,
  specificHeatJPerKgK: true,
  reflectance: true,
  displayColorOnly: true,
  solarReflectance: true,
  thermalEmittance: true,
  clearcoat: true,
  clearcoatRoughness: true,
  planCutFill: true,
  planCutHatch: true,
  surfaceHatch: true,
} as const satisfies Record<keyof MaterialSpec, true>;

export function firstIssue(error: { readonly issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[] }): string {
  const issue = error.issues[0];
  if (!issue) return "is not valid";
  const path = issue.path.map(String).join(".");
  return path ? `${path}: ${issue.message}` : issue.message;
}

export function mm(m: Measure, what: string): number {
  if (!m || typeof m !== "object" || m.kind !== "length") {
    throw new ScriptRunError(`${what} must be a length Measure (e.g. units.m(...) or units.ft(...)).`);
  }
  refuseExtraUnit(m, what);
  const value = measureIn(m, "mm");
  if (!Number.isFinite(value)) {
    throw new ScriptRunError(`${what} must be a finite length.`);
  }
  return Math.round(value * 1000) / 1000;
}

/** W/(m·K) from an R-value per inch (h·ft²·°F/Btu per in.), through bim-units. */
function conductivityFromRPerInch(rPerInch: number, helper: string): number {
  if (typeof rPerInch !== "number" || !Number.isFinite(rPerInch) || rPerInch <= 0) {
    throw new ScriptRunError(`${helper}: rPerInch must be a positive number (R per inch of thickness), got ${String(rPerInch)}.`);
  }
  const k = convert(1 / rPerInch, "Btu.in/h.ft2.degF", "W/m.K");
  return Math.round(k * 1e6) / 1e6;
}

function tileTextures(spec: MaterialSpec, helper: string): MaterialTextureMaps | undefined {
  const out: { -readonly [K in keyof MaterialTextureMaps]: MaterialTextureMaps[K] } = {};
  if (spec.tile !== undefined) {
    const tile = spec.tile;
    if (tile !== null && typeof tile === "object" && "width" in tile) {
      out.tileWidthMm = mm(tile.width, `${helper} tile.width`);
      out.tileHeightMm = tile.height !== undefined ? mm(tile.height, `${helper} tile.height`) : out.tileWidthMm;
    } else {
      out.tileWidthMm = mm(tile as Measure, `${helper} tile`);
      out.tileHeightMm = out.tileWidthMm;
    }
  }
  if (spec.tileRotationDeg !== undefined) out.rotationDeg = spec.tileRotationDeg;
  if (spec.relief !== undefined) out.normalScale = spec.relief;
  if (spec.paint !== undefined) out.paint = spec.paint;
  if (spec.fit !== undefined) out.fit = spec.fit;
  if (spec.faces !== undefined) out.faces = spec.faces;
  if (spec.cutout !== undefined) out.cutout = spec.cutout;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Kept under their own names. The rest are turned into what a record holds. */
const SAME_NAME = [
  "category", "color", "emissive", "emissiveIntensity", "roughness", "metalness", "opacity", "pattern", "ripples", "supportsPlacement", "ior", "transmission",
  "planCutFill", "planCutHatch", "surfaceHatch", "densityKgPerM3", "specificHeatJPerKgK", "reflectance", "displayColorOnly",
  "solarReflectance", "thermalEmittance", "clearcoat", "clearcoatRoughness",
] as const satisfies readonly (keyof MaterialSpec)[];

/** The spec's fields as a record keeps them (`MATERIAL_FIELDS` in the kernel checks them). */
export function materialFields(spec: MaterialSpec, helper: string): Record<string, unknown> {
  if (spec.thermalConductivityWPerMK !== undefined && spec.rPerInch !== undefined) {
    throw new ScriptRunError(`${helper}: give thermalConductivityWPerMK or rPerInch, not both.`);
  }
  const conductivity = spec.rPerInch !== undefined ? conductivityFromRPerInch(spec.rPerInch, helper) : spec.thermalConductivityWPerMK;
  const textures = tileTextures(spec, helper);
  const out: Record<string, unknown> = {};
  for (const key of SAME_NAME) if (spec[key] !== undefined) out[key] = spec[key];
  if (textures) out.textures = textures;
  if (conductivity !== undefined) out.thermalConductivityWPerMK = conductivity;
  return out;
}

/** The value that gives an element's or a type's glass this material. Refuses, in words, one the model doesn't have or that isn't glass. */
export function glazingMaterialValue(ctx: ScriptContext, ref: string, helper: string): { readonly [MATERIAL_GLAZING_ID_KEY]: string } {
  return onWorking(ctx, helper, ({ elements }) => {
    const why = glazingMaterialProblem(elements, { [MATERIAL_GLAZING_ID_KEY]: ref });
    if (why) throw new ScriptRunError(`${helper}: ${why}.`);
    return { [MATERIAL_GLAZING_ID_KEY]: materialIn(elements, ref)?.id ?? ref };
  });
}
