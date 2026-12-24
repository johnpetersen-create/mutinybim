import { z } from "zod";
import type { PartTypeDefinition } from "../parts";
import type { MaterialDef } from "./contract";
import { MATERIAL_FIELDS } from "./material-fields";
import { contentKey, PAINT_LAYERS, PAINT_LIMITS, paintingCost, paintPictures, texturesWithoutPictures } from "./painting";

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
  for (const { id, textures } of materials) {
    if (seen.has(id)) ctx.addIssue({ code: "custom", message: `The part has two materials called ${id}` });
    seen.add(id);
    for (const layer of PAINT_LAYERS) {
      const painting = textures?.paint?.[layer];
      if (!painting) continue;
      const cost = paintingCost(painting);
      for (const key of ["coords", "drawn", "filled", "pictures"] as const) total[key] += cost[key];
      total.pixels += painting.width * painting.height;
    }
  }
  const what = { coords: "coordinates", pixels: "pixels", drawn: "things to draw", filled: "pixels to fill, repeats and overlaps counted,", pictures: "pictures" };
  for (const key of ["coords", "pixels", "drawn", "filled", "pictures"] as const) {
    if (total[key] > PART_MATERIAL_LIMITS[key]) ctx.addIssue({ code: "custom", message: `The part's paintings hold ${Math.ceil(total[key])} ${what[key]} together; the most is ${PART_MATERIAL_LIMITS[key]}` });
  }
});

export interface OwnsMaterials {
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
 * The part type as a library may keep it, and how many pictures stayed
 * behind. A picture file is read by the people of the project that keeps it,
 * so a library's copy never names one. What was drawn goes. Everything that
 * writes a part type into a library passes it through here first.
 */
export function partWithoutPictures<T extends OwnsMaterials>(definition: T): { readonly definition: T; readonly pictures: number } {
  let pictures = 0;
  const materials = definition.materials?.map((m) => {
    const held = m.textures?.paint ? paintPictures(m.textures.paint).length : 0;
    if (!m.textures?.paint || held === 0) return m;
    pictures += held;
    return { ...m, textures: texturesWithoutPictures(m.textures) };
  });
  return pictures > 0 ? { definition: { ...definition, materials }, pictures } : { definition, pictures };
}

/** What a save to a library says about the pictures it leaves behind; empty when it leaves none. */
export function picturesLeftWords(pictures: number): string {
  if (pictures === 0) return "";
  return pictures === 1 ? " Its picture stays in this project, so copies elsewhere show the color under it." : ` Its ${pictures} pictures stay in this project, so copies elsewhere show the color under them.`;
}

/** Which solids of a part take a finish: those of these bodies, those that wear this material now, or both. Absent: all of them. */
export interface PaintWhere {
  readonly bodies?: readonly string[];
  readonly replaces?: string;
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
    const yes = where.replaces === undefined || now === where.replaces;
    if (yes) found++;
    return yes;
  };
  const features = model?.features.map((f) => ("operation" in f && f.operation === "join" && (!within || within.has(f.id)) && takes(f.material) ? { ...f, material: material.id } : f));
  const geometry = definition.geometry.map((solid) => (!within && takes(solid.material) ? { ...solid, material: material.id } : solid));
  if (found === 0) return null;
  const painted: PartTypeDefinition = { ...definition, geometry, ...(model && features ? { model: { ...model, features } as typeof model } : {}) };
  const named = JSON.stringify([geometry, features, definition.behaviors]);
  const kept = (definition.materials ?? []).filter((m) => m.id !== material.id && named.includes(JSON.stringify(m.id)));
  return { ...painted, materials: [...kept, material] };
}
