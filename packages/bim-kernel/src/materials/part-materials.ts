import { z } from "zod";
import { mapSkinWears, skinWears } from "../part-model/schema-2";
import type { PartTypeDefinition } from "../parts";
import { isRecord, storedList, type MayLack } from "../stored-record";
import type { MaterialDef } from "./contract";
import { MATERIAL_FIELDS } from "./material-fields";
import { contentKey, PAINT_LAYERS, PAINT_LIMITS, paintingCost, paintPictures, texturesNeedPaint2, texturesWithoutPictures, type PictureKept, type PictureRef } from "./painting";

/**
 * Materials a part type brings with it. A saved part, and one a person wears,
 * is its definition and nothing else, so a finish made for it goes in the
 * definition too and looks the same in every model. Its bodies name one as
 * they name any material: `material: "part.<word>"`.
 *
 * A finish many things share belongs to the model (`project.<word>`) or an
 * add-on (`<pack>.<word>`) instead.
 */

/** Peers that store part types with materials of their own. An older one would drop them. */
export const PARTS_MATERIALS_FEATURE = "parts:materials_1";

export const PART_MATERIAL_ID_PATTERN = /^part\.[a-z0-9][a-z0-9_]*$/;
/** The most one part type brings, over all its paintings (`PAINT_LIMITS` holds each one). `pixels` is what a graphics card keeps to draw it, `drawn` and `filled` the work of drawing them once. */
export const PART_MATERIAL_LIMITS = { materials: 40, coords: 60_000, pixels: 4 * 2048 * 2048, drawn: 300_000, filled: PAINT_LIMITS.covered * 2048 * 2048, pictures: 16 } as const;

export const partMaterialSchema = z.strictObject({
  id: z.string().max(80).regex(PART_MATERIAL_ID_PATTERN, 'A part\'s own material is "part." and lower case letters, digits or underscores, such as part.seat'),
  name: z.string().trim().min(1).max(120),
  ...MATERIAL_FIELDS,
});
export type PartMaterial = z.infer<typeof partMaterialSchema>;

export const partMaterialsSchema = z.array(partMaterialSchema).max(PART_MATERIAL_LIMITS.materials).superRefine((materials, ctx) => {
  const seen = new Set<string>();
  const total = { coords: 0, pixels: 0, drawn: 0, filled: 0, pictures: 0 };
  // Materials that show the same painting share one drawing of it, so its pixels count once.
  const drawnOnce = new Set<string>();
  for (const { id, color, roughness, textures } of materials) {
    if (seen.has(id)) ctx.addIssue({ code: "custom", message: `The part has two materials called ${id}` });
    seen.add(id);
    for (const layer of PAINT_LAYERS) {
      const painting = textures?.paint?.[layer];
      if (!painting) continue;
      const cost = paintingCost(painting);
      total.coords += cost.coords;
      total.pictures += cost.pictures;
      const key = [layer, layer === "color" ? color : layer === "roughness" ? roughness : "", textures?.cutout !== undefined, contentKey(painting)].join("|");
      if (drawnOnce.has(key)) continue;
      drawnOnce.add(key);
      total.drawn += cost.drawn;
      total.filled += cost.filled;
      total.pixels += painting.width * painting.height;
    }
  }
  const what = { coords: "coordinates", pixels: "pixels", drawn: "things to draw", filled: "pixels to fill, repeats and overlaps counted,", pictures: "pictures" };
  for (const key of ["coords", "pixels", "drawn", "filled", "pictures"] as const) {
    if (total[key] > PART_MATERIAL_LIMITS[key]) ctx.addIssue({ code: "custom", message: `The part's paintings hold ${Math.ceil(total[key])} ${what[key]} together; the most is ${PART_MATERIAL_LIMITS[key]}` });
  }
});

/** Whether a part type's own materials need a peer that reads `materials:paint_2`. */
export function materialsNeedPaint2(materials: readonly PartMaterial[] | undefined): boolean {
  if (!materials) return false;
  // An older peer counts a painting for every material that shows it.
  const counted = materials.reduce((sum, { textures }) => sum + PAINT_LAYERS.reduce((all, layer) => all + (textures?.paint?.[layer]?.width ?? 0) * (textures?.paint?.[layer]?.height ?? 0), 0), 0);
  return counted > PART_MATERIAL_LIMITS.pixels || materials.some((m) => texturesNeedPaint2(m.textures));
}

export interface OwnsMaterials {
  readonly model?: PartTypeDefinition["model"];
  readonly materials?: readonly PartMaterial[] | undefined;
}

const defs = new WeakMap<PartMaterial, MaterialDef>();

export function isPartMaterialRef(ref: string): boolean {
  return ref.startsWith("part.");
}

/**
 * The part type's own material a body names, or null. Two types may each have
 * a `part.seat`, so the answer's id carries its content: equal ones share it.
 */
export function partOwnMaterial(definition: OwnsMaterials, ref: string | undefined): MaterialDef | null {
  if (ref === undefined || !isPartMaterialRef(ref)) return null;
  const own = definition.materials?.find((m) => m.id === ref);
  if (!own) return null;
  let def = defs.get(own);
  if (!def) defs.set(own, (def = { ...own, id: `${own.id}@${contentKey(own)}` }));
  return def;
}

/**
 * The pictures a part type's own surface files bring (`skinPicture`), as they are; what `others` says of any other. They
 * are no picture file of the project: whoever has the surface has them, and a part without them is no use to anyone.
 */
export function broughtPictures({ model }: Pick<OwnsMaterials, "model">, others: PictureKept = () => null): PictureKept {
  const files = new Set((model?.features ?? []).flatMap((f) => (f.kind === "skin" && f.surface ? [f.surface.contentHash] : [])));
  return (picture) => (files.has(picture.fileId.split("#")[0] ?? "") ? picture : others(picture));
}

/**
 * The part type as a library may keep it, and how many pictures stayed
 * behind. A picture file is read by the people of the project that keeps it,
 * so a library's copy never names one: only the library's own copies, which
 * `keptBy` knows. What was drawn goes. Everything that writes a part type into
 * a library passes it through here first.
 */
export function partWithoutPictures<T extends OwnsMaterials>(definition: T, keptBy: PictureKept = () => null): { readonly definition: T; readonly pictures: number } {
  let pictures = 0;
  let changed = false;
  const kept = broughtPictures(definition, keptBy);
  const materials = definition.materials?.map((m) => {
    const named = m.textures?.paint ? paintPictures(m.textures.paint) : [];
    if (!m.textures?.paint || named.every((picture) => kept(picture) === picture)) return m;
    changed = true;
    pictures += named.filter((picture) => kept(picture) === null).length;
    return { ...m, textures: texturesWithoutPictures(m.textures, kept) };
  });
  return changed ? { definition: { ...definition, materials }, pictures } : { definition, pictures };
}

/** Every picture file of the project the part type's own materials name, each file once. */
export function partPictures(definition: OwnsMaterials): PictureRef[] {
  const brought = broughtPictures(definition);
  const all = (definition.materials ?? []).flatMap((m) => (m.textures?.paint ? paintPictures(m.textures.paint) : [])).filter((picture) => brought(picture) === null);
  return [...new Map(all.map((picture) => [`${picture.fileId} ${picture.contentHash}`, picture])).values()];
}

/** What a save says about the pictures the library copies for itself; empty when there are none. */
export function picturesCopiedWords(pictures: number): string {
  if (pictures === 0) return "";
  return pictures === 1 ? " The library keeps its own copy of the picture on it." : ` The library keeps its own copies of the ${pictures} pictures on it.`;
}

/** What a save to a library says about the pictures it leaves behind; empty when it leaves none. */
export function picturesLeftWords(pictures: number): string {
  if (pictures === 0) return "";
  return pictures === 1 ? " Its picture stays in this project, so copies elsewhere show the color under it." : ` Its ${pictures} pictures stay in this project, so copies elsewhere show the color under them.`;
}

/** Every material the part type's solids, and the surfaces and spans of its skins, name now, each once. A stored type can lack its solids, or hold damaged ones: the rest still count. */
export function partBodyMaterials({ geometry, model }: MayLack<Pick<PartTypeDefinition, "geometry" | "model">, "geometry">): readonly string[] {
  const names = new Set<string>();
  const wears = (surface: object) => {
    if ("material" in surface && typeof surface.material === "string") names.add(surface.material);
  };
  storedList(geometry).forEach(wears);
  for (const f of storedList(model?.features)) {
    wears(f);
    if (f.kind === "skin") for (const m of skinWears(f)) if (typeof m === "string") names.add(m);
  }
  return [...names];
}

/** The part type with each material its solids and skins name renamed by `to`; one it gives back as it was stays, and so does what can't be read. */
export function renamePartBodyMaterials(definition: PartTypeDefinition, to: (name: string) => string): PartTypeDefinition {
  const worn = <T extends object>(of: T): T => ("material" in of && typeof of.material === "string" ? { ...of, material: to(of.material) } : of);
  const { geometry, model } = definition;
  const features = Array.isArray(model?.features)
    ? model.features.map((f) => (isRecord(f) ? worn(f.kind === "skin" ? mapSkinWears(f, (m) => (typeof m === "string" ? to(m) : m)) : f) : f))
    : undefined;
  return {
    ...definition,
    ...(Array.isArray(geometry) ? { geometry: geometry.map((solid) => (isRecord(solid) ? worn(solid) : solid)) } : {}),
    ...(model && features ? { model: { ...model, features } as typeof model } : {}),
  };
}

/** Which solids of a part take a finish: those of these bodies, those that wear this material now (null: those with none of their own), or both. Absent: all of them. */
export interface PaintWhere {
  readonly bodies?: readonly string[];
  readonly replaces?: string | null;
}

/** The features a body is made of, with those its patterns and mirrors repeat: a copy has its source's finish. */
function bodyFeatures(model: NonNullable<PartTypeDefinition["model"]>, bodyIds: readonly string[]): ReadonlySet<string> {
  const byId = new Map(model.features.map((f) => [f.id, f]));
  const bodies = "bodies" in model ? model.bodies : [];
  const out = new Set<string>();
  const queue = bodies.filter((b) => bodyIds.includes(b.id)).flatMap((b) => b.features);
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (out.has(id)) continue;
    out.add(id);
    const feature = byId.get(id);
    if (feature && "features" in feature) queue.push(...feature.features);
  }
  return out;
}

/**
 * The part type with a material of its own on some of its solids: added, or
 * changed when it already has one by that id. A material of its own that no
 * solid and no behavior names any more goes. Null when `where` finds no solid.
 */
export function paintPart(definition: PartTypeDefinition, material: PartMaterial, where: PaintWhere = {}): PartTypeDefinition | null {
  const { model } = definition;
  const within = where.bodies && (model ? bodyFeatures(model, where.bodies) : new Set<string>());
  let found = 0;
  const takes = (now: string | undefined) => {
    const yes = where.replaces === undefined || (now?.trim() || null) === where.replaces;
    if (yes) found++;
    return yes;
  };
  const worn = <T extends { readonly material?: string | undefined }>(of: T): T => (takes(of.material) ? { ...of, material: material.id } : of);
  const features = model?.features.map((f) => {
    if (!("operation" in f) || f.operation !== "join" || (within && !within.has(f.id))) return f;
    if (f.kind !== "skin") return worn(f);
    // Each patch and span of a skin that names a material is one more surface to choose.
    return worn(mapSkinWears(f, (m) => (takes(m) ? material.id : m)));
  });
  const geometry = definition.geometry.map((solid) => (!within && takes(solid.material) ? { ...solid, material: material.id } : solid));
  if (found === 0) return null;
  const painted: PartTypeDefinition = { ...definition, geometry, ...(model && features ? { model: { ...model, features } as typeof model } : {}) };
  const inUse = JSON.stringify([geometry, features, definition.behaviors]);
  const kept = (definition.materials ?? []).filter((m) => m.id !== material.id && inUse.includes(JSON.stringify(m.id)));
  return { ...painted, materials: [...kept, material] };
}
