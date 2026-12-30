import type { MaterialDef, MaterialTextureMaps } from "../materials/contract";
import { materialPaintSchema, paintPictures, texturesWithoutPictures, type PictureKept } from "../materials/painting";
import { parseHexColor } from "../materials/luminance";
import { sentOf, travels, type Decided } from "./named";

/** The light takes a material for glass by one of these words in its name. */
const GLASS = /\b(?:glass|glazing|storefront|curtain)\b/i;

/** How a finish looks and how light meets it. Who makes it, what it weighs, how it is drawn on sheets and what it does for heat stay behind. */
const MATERIAL: Decided<MaterialDef> = {
  id: true, name: false, category: false, color: true, roughness: true, metalness: true, opacity: true, pattern: true, ripples: true, supportsPlacement: true,
  planCutFill: false, planCutHatch: false, surfaceHatch: false, thermalConductivityWPerMK: false, densityKgPerM3: false, specificHeatJPerKgK: false,
  shgc: true, reflectance: true, displayColorOnly: true, visibleTransmittance: true, solarReflectance: false, thermalEmittance: false,
  clearcoat: true, clearcoatRoughness: true, ior: true, transmission: true, sheen: true, sheenColor: true, emissive: false, emissiveIntensity: false,
  planarReflection: true, planarReflectionOpacity: true, textures: false,
};
/** Each picture on a finish, and whether it can go at all: see `travels`. */
const PICTURES = ["albedo", "normal", "roughness", "ao", "metalness", "emissive", "bump"] as const satisfies readonly (keyof MaterialTextureMaps)[];
/** A painting goes as it is drawn, with its words, which people see on the wall. Its picture files are the project's, so they stay behind. */
const TEXTURES: Decided<MaterialTextureMaps> = {
  albedo: false, normal: false, roughness: false, ao: false, metalness: false, emissive: false, bump: false, tileWidthMm: true, tileHeightMm: true, rotationDeg: true, normalScale: true,
  scan: true, tufts: true, scanColor: true, topped: true, paint: true, fit: true, faces: true, cutout: true,
};

function playTextures(from: MaterialTextureMaps, kept: PictureKept | undefined): MaterialTextureMaps {
  const pictures = PICTURES.flatMap((key) => (from[key] !== undefined && travels(from[key]) ? [[key, from[key]] as const] : []));
  return { ...sentOf(texturesWithoutPictures(from, kept), TEXTURES), ...Object.fromEntries(pictures) };
}

/** What a material is called in a copy that leaves its own name out. */
export const UNNAMED_MATERIAL = "Material";

/** A finish as a guest sees it, whether the model, a part or an add-on has it. `kept`: the pictures that come with it (`broughtPictures`). */
export function playMaterial(def: MaterialDef, kept?: PictureKept): MaterialDef {
  // Both daylight and enclosed-interior detection recognize this exact category. All user labels stay private.
  const glazing = def.category === "glazing" ? { category: "glazing" } : {};
  // Guest copies can also come from older records that predate validation at the write gate.
  const glow = typeof def.emissive === "string" && parseHexColor(def.emissive) !== null ? { emissive: def.emissive } : {};
  const intensity = def.emissiveIntensity;
  const brightness = typeof intensity === "number" && Number.isFinite(intensity) && intensity >= 0 ? { emissiveIntensity: intensity } : {};
  return { ...sentOf(def, MATERIAL), ...glow, ...brightness, ...glazing, ...(def.textures ? { textures: playTextures(def.textures, kept) } : {}), name: GLASS.exec(def.name)?.[0] ?? UNNAMED_MATERIAL };
}

/** Pictures of a stored finish that a guest does without, read as they are stored: one the reader doesn't take is still one the host may see somewhere. */
export function picturesLeft(entry: object): number {
  const textures = "textures" in entry && typeof entry.textures === "object" ? entry.textures : null;
  const paint = materialPaintSchema.safeParse(textures && "paint" in textures ? textures.paint : undefined);
  return PICTURES.filter((key) => {
    const uri: unknown = textures && Reflect.get(textures, key);
    return typeof uri === "string" && !travels(uri);
  }).length + (paint.success ? paintPictures(paint.data).length : 0);
}
