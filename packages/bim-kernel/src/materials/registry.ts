import { greyOfColor, parseHexColor } from "./luminance";
import { activePackSet } from "../packs/scope";
import type { PackSet } from "../packs/set";
import type { RunFitting } from "../routing/types";
import type { BimElement, ElementId, MaterialLayerSet, ModelState } from "../types";
import { hasElementTypeFields, isCoreElement } from "../elements/feature";
import { elementTypeValue } from "../elements/types";
import {
  DEFAULT_MATERIAL_UV_TRANSFORM,
  GLAZING_CATEGORY,
  MATERIAL_BOTTOM_ID_KEY,
  MATERIAL_EXTERIOR_ID_KEY,
  MATERIAL_GLAZING_ID_KEY,
  MATERIAL_ID_KEY,
  MATERIAL_INTERIOR_ID_KEY,
  MATERIAL_LAYER_SET_KEY,
  MATERIAL_LAYER_SET_POINT,
  MATERIAL_PLANAR_REFLECTION_KEY,
  MATERIAL_PLANAR_REFLECTION_OPACITY_KEY,
  MATERIAL_POINT,
  MATERIAL_TOP_ID_KEY,
  MATERIAL_UV_OFFSET_U_KEY,
  MATERIAL_UV_OFFSET_V_KEY,
  MATERIAL_UV_ROTATION_DEG_KEY,
  MATERIAL_UV_SCALE_U_KEY,
  MATERIAL_UV_SCALE_V_KEY,
  type MaterialDef,
  type MaterialUvTransform,
} from "./contract";
import { partOwnMaterial, type OwnsMaterials } from "./part-materials";
import { projectLayerSetOf, projectMaterialOf, projectMaterials } from "./project";

type Elements = Readonly<Record<string, BimElement>>;

interface MaterialLookupIndex {
  readonly byId: ReadonlyMap<string, MaterialDef>;
  readonly byLowerId: ReadonlyMap<string, MaterialDef>;
  readonly byLowerName: ReadonlyMap<string, MaterialDef>;
  readonly bySuffix: ReadonlyMap<string, MaterialDef>;
  readonly defaultGypsum: MaterialDef | null;
  readonly defaultAcousticGrid: MaterialDef | null;
}

function getMaterialIndex(packSet: PackSet): MaterialLookupIndex {
  return packSet.memo("kernel.material.index", () => {
    const items = packSet.items(MATERIAL_POINT);
    const byId = new Map<string, MaterialDef>();
    const byLowerId = new Map<string, MaterialDef>();
    const byLowerName = new Map<string, MaterialDef>();
    const bySuffix = new Map<string, MaterialDef>();
    let defaultGypsum: MaterialDef | null = null;
    let defaultAcousticGrid: MaterialDef | null = null;
    for (const m of items) {
      if (!byId.has(m.id)) byId.set(m.id, m);
      const lowId = m.id.toLowerCase();
      if (!byLowerId.has(lowId)) byLowerId.set(lowId, m);
      const lowName = m.name.toLowerCase();
      if (!byLowerName.has(lowName)) byLowerName.set(lowName, m);
      const dot = lowId.lastIndexOf(".");
      if (dot >= 0) {
        const suffix = lowId.slice(dot + 1);
        if (suffix && !bySuffix.has(suffix)) bySuffix.set(suffix, m);
      }
      if (!defaultGypsum && m.category === "gypsum") defaultGypsum = m;
      if (!defaultAcousticGrid && (m.surfaceHatch === "grid_600x1200" || m.surfaceHatch === "grid_600")) {
        defaultAcousticGrid = m;
      }
    }
    return { byId, byLowerId, byLowerName, bySuffix, defaultGypsum, defaultAcousticGrid };
  });
}

/** Every registered material in the active pack set. */
export function allMaterials(packSet: PackSet = activePackSet()): readonly MaterialDef[] {
  return packSet.items(MATERIAL_POINT);
}

/** Every registered material layer set in the active pack set (`kernel.material_layer_set`). */
export function allMaterialLayerSets(packSet: PackSet = activePackSet()): readonly MaterialLayerSet[] {
  return packSet.items(MATERIAL_LAYER_SET_POINT);
}

/** O(1) cached catalogue of registered material layer sets for a pack set. */
export function materialLayerSetCatalogue(packSet: PackSet = activePackSet()): ReadonlyMap<string, MaterialLayerSet> {
  return packSet.memo("kernel.material_layer_set.map", () => {
    const map = new Map<string, MaterialLayerSet>();
    for (const set of packSet.items(MATERIAL_LAYER_SET_POINT)) {
      if (!map.has(set.id)) map.set(set.id, set);
    }
    return map;
  });
}

/** O(1) lookup of a registered material layer set by id. */
export function materialLayerSetOf(id: string | undefined | null, packSet: PackSet = activePackSet()): MaterialLayerSet | null {
  if (!id || typeof id !== "string") return null;
  const trimmed = id.trim();
  if (!trimmed) return null;
  return materialLayerSetCatalogue(packSet).get(trimmed) ?? null;
}

const PLAIN_COLOR = /^#[0-9a-f]{6}$/;
const plainColors = new Map<string, MaterialDef>();

/** A material that is only a colour, named by it (`#ffd21f`), so a part can carry its own colours to any model with nothing else to install. */
function plainColor(ref: string): MaterialDef | null {
  if (!PLAIN_COLOR.test(ref)) return null;
  let found = plainColors.get(ref);
  if (!found) {
    if (plainColors.size >= 1000) plainColors.clear();
    plainColors.set(ref, (found = { id: ref, name: ref, color: ref, roughness: 0.65 }));
  }
  return found;
}

/** Look up a material by exact id (e.g. "pack.gypsum_partition"), or case-insensitive name/alias, in O(1). A `#rrggbb` reference is that plain colour. */
export function materialOf(ref: string | undefined | null, packSet: PackSet = activePackSet()): MaterialDef | null {
  if (!ref || typeof ref !== "string") return null;
  const trimmed = ref.trim();
  if (!trimmed) return null;
  const idx = getMaterialIndex(packSet);
  const exact = idx.byId.get(trimmed);
  if (exact) return exact;
  const lower = trimmed.toLowerCase();
  return (
    idx.byLowerName.get(lower) ??
    idx.byLowerId.get(lower) ??
    idx.bySuffix.get(lower.replace(/[^a-z0-9]+/g, "_")) ??
    plainColor(lower)
  );
}

/**
 * A material as a model sees it: an add-on's row by exact id first, then the
 * model's own project material (`project.<word>`, a catalog record), then
 * the add-ons' rows by name or alias (`materialOf`). Pass the model's
 * elements; without them this is `materialOf`.
 */
export function materialIn(elements: Elements | undefined | null, ref: string | undefined | null, packSet: PackSet = activePackSet()): MaterialDef | null {
  if (!ref || typeof ref !== "string") return null;
  const trimmed = ref.trim();
  if (!trimmed) return null;
  const exact = getMaterialIndex(packSet).byId.get(trimmed);
  if (exact) return exact;
  if (elements) {
    const own = projectMaterialOf(elements, trimmed);
    if (own) return own;
  }
  return materialOf(trimmed, packSet);
}

/** An add-on's material by its exact registered id (no name or suffix match), or null. */
export function registeredMaterialById(id: string, packSet: PackSet = activePackSet()): MaterialDef | null {
  return getMaterialIndex(packSet).byId.get(id.trim()) ?? null;
}

/** A layer set as a model sees it: an add-on's registered set by id, else the model's own project layer set. */
export function layerSetIn(elements: Elements | undefined | null, ref: unknown, packSet: PackSet = activePackSet(), catalogue: ReadonlyMap<string, MaterialLayerSet> = materialLayerSetCatalogue(packSet)): MaterialLayerSet | null {
  if (typeof ref !== "string") return null;
  const trimmed = ref.trim();
  if (!trimmed) return null;
  return catalogue.get(trimmed) ?? (elements ? projectLayerSetOf(elements, trimmed) : null);
}

export { parseHexColor };

/** Convert a material's `planCutFill` to a monochrome greyscale value in [0, 1] (0 = black, 1 = white). */
export function materialCutGrey(mat: MaterialDef | null | undefined, fallback = 0.82): number {
  if (!mat || mat.planCutFill === undefined) return fallback;
  if (typeof mat.planCutFill === "number") return Math.max(0, Math.min(1, mat.planCutFill));
  const rgb = parseHexColor(mat.planCutFill);
  return rgb === null ? fallback : greyOfColor(rgb);
}

/** Explicit material reference before catalogue lookup or inheritance, including legacy models. */
export function instanceMaterialId(el: BimElement): string | null {
  const values = (el as { readonly values?: Readonly<Record<string, unknown>> }).values;
  const id = values?.[MATERIAL_ID_KEY] ?? values?.material_id;
  return typeof id === "string" ? id : null;
}

/**
 * A stated material reference, including a type assignment. Preserve an
 * unresolved instance ID, even on a legacy model, so a diagnostic or quantity
 * cannot silently substitute the type's material or a display default.
 */
export function assignedMaterialId(elements: Elements, el: BimElement): string | null {
  const id = instanceMaterialId(el) ?? elementTypeValue(elements, el, MATERIAL_ID_KEY);
  return typeof id === "string" ? id : null;
}

/** The stated material for construction readers. A plain imported colour
 * only controls appearance. Preserve unresolved IDs so a missing assignment
 * cannot silently fall back to a guessed material or an inherited type. */
export function constructionMaterialId(elements: Elements, el: BimElement): string | null {
  const id = assignedMaterialId(elements, el);
  return id && materialIn(elements, id)?.displayColorOnly ? null : id;
}

/** More fittings than this joined one straight to the next, with no run between them, is not a real joint: they keep their own look. */
const MAX_JOINED_FITTINGS = 32;

/**
 * The material the runs around a fitting share: the straight it sits on (a tap, tee or valve) and the piece at each
 * opening. A fitting joined straight to this one is read through to its own runs, unless it has a finish of its own.
 * Null when two differ, when one has none, or when it joins no run. Parts it meets don't count.
 */
function joinedRunMaterial(elements: Elements, fitting: RunFitting, packSet: PackSet): MaterialDef | null {
  const seen = new Set<string>([fitting.id]);
  const open = [fitting];
  let fittingCount = 1;
  let shared: MaterialDef | null = null;
  for (let f = open.pop(); f !== undefined; f = open.pop()) {
    for (let i = f.host ? -1 : 0; i < f.ports.length; i++) {
      const id = i < 0 ? f.host?.segmentId : f.ports[i]?.link?.elementId;
      const el = id === undefined || seen.has(id) ? undefined : elements[id];
      if (el?.kind !== "run_segment" && el?.kind !== "run_fitting") continue;
      seen.add(el.id);
      const ref = instanceMaterialId(el);
      if (ref === null) {
        if (el.kind === "run_segment" || fittingCount >= MAX_JOINED_FITTINGS) return null;
        fittingCount += 1;
        open.push(el);
        continue;
      }
      const mat = materialIn(elements, ref, packSet);
      if (!mat || (shared && shared.id !== mat.id)) return null;
      shared = mat;
    }
  }
  return shared;
}

/**
 * The fittings whose look can change when this run piece's finish does (`joinedRunMaterial`, read the other way): the
 * ones it joins, and on through fittings with no finish of their own. For a display that redraws only what changed.
 */
export function fittingsShowingFinishOf(elements: Elements, id: ElementId): ElementId[] {
  const seen = new Set<string>([id]);
  const out: ElementId[] = [];
  const open = [id];
  for (let at = open.pop(); at !== undefined; at = open.pop()) {
    const el = elements[at];
    const joined = el?.kind === "run_segment"
      ? [el.links.start?.elementId, el.links.end?.elementId, ...el.branches]
      : el?.kind === "run_fitting" ? el.ports.map((p) => p.link?.elementId) : [];
    for (const next of joined) {
      if (next === undefined || seen.has(next)) continue;
      seen.add(next);
      const fitting = elements[next];
      if (fitting?.kind !== "run_fitting" || instanceMaterialId(fitting) !== null) continue;
      out.push(next);
      open.push(next);
    }
  }
  return out;
}

/**
 * The material that covers this whole instance and overrides its part's individual finishes: the one set on it, else,
 * for a run fitting, the one the runs it joins share (`joinedRunMaterial`). Every renderer and exporter reads it here,
 * so an elbow looks the same on screen, in a still and in an export.
 */
export function instanceMaterial(
  model: Pick<ModelState, "elements">,
  el: BimElement,
  packSet: PackSet = activePackSet(),
): MaterialDef | null {
  const id = instanceMaterialId(el);
  if (id !== null) return materialIn(model.elements, id, packSet);
  return el.kind === "run_fitting" ? joinedRunMaterial(model.elements, el, packSet) : null;
}

/**
 * Resolve the active MaterialDef for an element:
 * 1. `el.values["material.id"]`, else a run fitting's shared run finish, else its element type's `values["material.id"]`
 * 2. `column.material` (e.g. "concrete", "steel")
 * 3. null when unassigned
 */
export function resolveElementMaterial(
  model: Pick<ModelState, "elements">,
  el: BimElement,
  packSet?: PackSet,
): MaterialDef | null {
  const direct = instanceMaterial(model, el, packSet);
  if (direct) return direct;
  if (el.kind === "part" || el.kind === "part_type") {
    const pt = el.kind === "part_type" ? el : model.elements[el.typeId];
    const ptRef = pt?.kind === "part_type" ? (pt.definition.typeValues[MATERIAL_ID_KEY] ?? pt.definition.typeValues.material_id) : undefined;
    if (typeof ptRef === "string") {
      const found = materialIn(model.elements, ptRef, packSet ?? activePackSet());
      if (found) return found;
    }
  }
  if (hasElementTypeFields(el) && el.typeId !== undefined) {
    let ref = elementTypeValue(model.elements, el, MATERIAL_ID_KEY);
    if (ref === undefined) {
      const type = model.elements[el.typeId];
      if (isCoreElement(type)) ref = type.values?.[MATERIAL_ID_KEY];
    }
    if (typeof ref === "string") {
      const found = materialIn(model.elements, ref, packSet ?? activePackSet());
      if (found) return found;
    }
  }
  if (el.kind === "ceiling") {
    const form = (el as { readonly form?: string }).form;
    const wantGypsum = form === "soffit" || form === "cloud";
    const idx = getMaterialIndex(packSet ?? activePackSet());
    const found = wantGypsum ? idx.defaultGypsum : idx.defaultAcousticGrid;
    if (found) return found;
  }
  if (el.kind === "column" && typeof el.material === "string") {
    const found = materialIn(model.elements, el.material, packSet ?? activePackSet());
    if (found) return found;
  }
  return null;
}

/**
 * The one material a single-material body shows: its primary material
 * (`resolveElementMaterial`), else the outer (exterior or top) solid layer of
 * the layer set it or its type names. What a roof, a stair or another
 * add-on's body draws in when it carries an assembly and no `material.id`.
 */
export function resolveElementSurfaceMaterial(
  model: Pick<ModelState, "elements">,
  el: BimElement,
  packSet: PackSet = activePackSet(),
): MaterialDef | null {
  const primary = resolveElementMaterial(model, el, packSet);
  if (primary) return primary;
  const directValues = (el as { readonly values?: Readonly<Record<string, unknown>> }).values;
  let ref: unknown = directValues?.[MATERIAL_LAYER_SET_KEY];
  if (ref === undefined && hasElementTypeFields(el) && el.typeId !== undefined) {
    ref = elementTypeValue(model.elements, el, MATERIAL_LAYER_SET_KEY);
    if (ref === undefined) {
      const type = model.elements[el.typeId];
      if (isCoreElement(type)) ref = type.values?.[MATERIAL_LAYER_SET_KEY];
    }
  }
  if (typeof ref !== "string") return null;
  return layerSetFaces(model.elements, ref, materialLayerSetCatalogue(packSet), packSet)?.first ?? null;
}

/** Placement is a property of the body. Painting the top face does not change what can sit on it. */
export function supportsPlacement(model: Pick<ModelState, "elements">, el: BimElement): boolean {
  return resolveElementMaterial(model, el)?.supportsPlacement !== false;
}

/** Resolved per-face PBR materials for layered or multi-finish elements (walls, slabs, roofs, ceilings). */
export interface ElementFaceMaterials {
  /** Fallback / core body material. */
  readonly primary: MaterialDef | null;
  /** Exterior / +normal face material (vertical hosts). */
  readonly exterior: MaterialDef | null;
  /** Interior / -normal face material (vertical hosts). */
  readonly interior: MaterialDef | null;
  /** Top finish face material (horizontal hosts). */
  readonly top: MaterialDef | null;
  /** Bottom / soffit finish face material (horizontal hosts). */
  readonly bottom: MaterialDef | null;
}

function resolveDirectKeyedMaterial(
  elements: Elements,
  el: BimElement,
  key: string,
  packSet: PackSet,
): MaterialDef | null {
  const directValues = (el as { readonly values?: Readonly<Record<string, unknown>> }).values;
  const direct = directValues?.[key];
  if (typeof direct === "string") {
    const found = materialIn(elements, direct, packSet);
    if (found) return found;
  }
  return null;
}

function resolveTypeKeyedMaterial(
  model: Pick<ModelState, "elements">,
  el: BimElement,
  key: string,
  packSet: PackSet,
): MaterialDef | null {
  if (hasElementTypeFields(el) && el.typeId !== undefined) {
    let ref = elementTypeValue(model.elements, el, key);
    if (ref === undefined) {
      const type = model.elements[el.typeId];
      if (isCoreElement(type)) ref = type.values?.[key];
    }
    if (typeof ref === "string") {
      const found = materialIn(model.elements, ref, packSet);
      if (found) return found;
    }
  }
  return null;
}

/** The material an element names for its glass: its own, else its type's. Null when neither names glass this model can find, so the glass keeps its usual look. */
export function glazingMaterialOf(elements: Elements, el: BimElement, packSet: PackSet = activePackSet()): MaterialDef | null {
  const found = resolveDirectKeyedMaterial(elements, el, MATERIAL_GLAZING_ID_KEY, packSet) ?? resolveTypeKeyedMaterial({ elements }, el, MATERIAL_GLAZING_ID_KEY, packSet);
  return found?.category === GLAZING_CATEGORY ? found : null;
}

/** Why these values can't be saved, in words: the material they name for the glass isn't in the model, or isn't glass. Null when it is, or they name none. */
export function glazingMaterialProblem(elements: Elements, values: Readonly<Record<string, unknown>> | undefined, packSet: PackSet = activePackSet()): string | null {
  const ref = values?.[MATERIAL_GLAZING_ID_KEY];
  if (ref === undefined || ref === null) return null;
  const found = typeof ref === "string" ? materialIn(elements, ref, packSet) : null;
  if (found?.category === GLAZING_CATEGORY) return null;
  const glass = [...allMaterials(packSet), ...projectMaterials({ elements })].filter((m) => m.category === GLAZING_CATEGORY).map((m) => m.id);
  const choose = glass.length > 0 ? `Choose one of category "${GLAZING_CATEGORY}": ${glass.slice(0, 6).join(", ")}` : `This model has none. Save one of category "${GLAZING_CATEGORY}" first`;
  return found
    ? `${found.name} (${found.id}) can't be the glass: ${found.category ? `its category is "${found.category}"` : "it has no category"}. ${choose}`
    : `There is no material ${JSON.stringify(ref)} to use as the glass. ${choose}`;
}

function layerSetFaces(
  elements: Elements,
  setRef: unknown,
  catalogue: ReadonlyMap<string, MaterialLayerSet>,
  packSet: PackSet,
): { readonly first: MaterialDef | null; readonly last: MaterialDef | null } | null {
  const set = layerSetIn(elements, setRef, packSet, catalogue);
  if (!set || set.layers.length === 0) return null;
  const solidLayers = set.layers.filter((l) => l.thicknessMm > 0);
  const first = solidLayers[0] ?? set.layers[0];
  const last = solidLayers[solidLayers.length - 1] ?? set.layers[set.layers.length - 1];
  return {
    first: first ? materialIn(elements, first.materialId, packSet) : null,
    last: last ? materialIn(elements, last.materialId, packSet) : null,
  };
}

/**
 * Resolve per-face materials for an element using clean instance-over-type precedence:
 * 1. Instance per-face overrides (`el.values["material.exterior_id"]`, etc.)
 * 2. Instance layered assembly (`el.values["material.layer_set"]`)
 * 3. Instance primary material override (`el.values["material.id"]`) — beats all type-level defaults
 * 4. Type per-face defaults (`type.values["material.exterior_id"]`, etc.)
 * 5. Type layered assembly (`type.values["material.layer_set"]`)
 * 6. Primary fallback (`resolveElementMaterial`)
 */
export function resolveElementFaceMaterials(
  model: Pick<ModelState, "elements">,
  el: BimElement,
  packSet: PackSet = activePackSet(),
  layerCatalogue?: ReadonlyMap<string, MaterialLayerSet>,
): ElementFaceMaterials {
  const primary = resolveElementMaterial(model, el, packSet);
  const directValues = (el as { readonly values?: Readonly<Record<string, unknown>> }).values;
  const catalogue = layerCatalogue ?? materialLayerSetCatalogue(packSet);

  const elements = model.elements;
  // Tier 1: Instance per-face overrides
  let exterior = resolveDirectKeyedMaterial(elements, el, MATERIAL_EXTERIOR_ID_KEY, packSet);
  let interior = resolveDirectKeyedMaterial(elements, el, MATERIAL_INTERIOR_ID_KEY, packSet);
  let top = resolveDirectKeyedMaterial(elements, el, MATERIAL_TOP_ID_KEY, packSet);
  let bottom = resolveDirectKeyedMaterial(elements, el, MATERIAL_BOTTOM_ID_KEY, packSet);

  // Tier 2: Instance layered assembly (an add-on's registered set or the model's own project set)
  {
    const instSet = layerSetFaces(elements, directValues?.["material.layer_set"], catalogue, packSet);
    if (instSet) {
      if (!exterior && instSet.first) exterior = instSet.first;
      if (!interior && instSet.last) interior = instSet.last;
      if (!top && instSet.first) top = instSet.first;
      if (!bottom && instSet.last) bottom = instSet.last;
    }
  }

  // Tier 3: Explicit instance primary material override beats all type-level defaults
  const instancePrimary = instanceMaterial(model, el, packSet);
  if (instancePrimary) {
    return {
      primary,
      exterior: exterior ?? instancePrimary,
      interior: interior ?? instancePrimary,
      top: top ?? instancePrimary,
      bottom: bottom ?? instancePrimary,
    };
  }

  // Tier 4: Type per-face defaults
  if (!exterior) exterior = resolveTypeKeyedMaterial(model, el, MATERIAL_EXTERIOR_ID_KEY, packSet);
  if (!interior) interior = resolveTypeKeyedMaterial(model, el, MATERIAL_INTERIOR_ID_KEY, packSet);
  if (!top) top = resolveTypeKeyedMaterial(model, el, MATERIAL_TOP_ID_KEY, packSet);
  if (!bottom) bottom = resolveTypeKeyedMaterial(model, el, MATERIAL_BOTTOM_ID_KEY, packSet);

  // Tier 5: Type layered assembly default
  if (hasElementTypeFields(el)) {
    let typeSetRef: unknown = elementTypeValue(model.elements, el, "material.layer_set");
    if (typeSetRef === undefined && el.typeId !== undefined) {
      const type = model.elements[el.typeId];
      if (isCoreElement(type)) typeSetRef = type.values?.["material.layer_set"];
    }
    const typeSet = layerSetFaces(elements, typeSetRef, catalogue, packSet);
    if (typeSet) {
      if (!exterior && typeSet.first) exterior = typeSet.first;
      if (!interior && typeSet.last) interior = typeSet.last;
      if (!top && typeSet.first) top = typeSet.first;
      if (!bottom && typeSet.last) bottom = typeSet.last;
    }
  }

  // Tier 6: Primary fallback
  return {
    primary,
    exterior: exterior ?? primary,
    interior: interior ?? primary,
    top: top ?? primary,
    bottom: bottom ?? primary,
  };
}

/** Which assignment gave a face its material, in the order they win. `default`: what the kind shows with nothing assigned. */
export type FaceMaterialSource = "instance_face" | "instance_layers" | "instance_material" | "type_face" | "type_layers" | "type_material" | "default";

export interface TracedFaceMaterial {
  readonly material: MaterialDef | null;
  /** Null when no material was found. */
  readonly source: FaceMaterialSource | null;
  /** A material or layer set stated for this face that nothing registers. It would have won over `material`. */
  readonly missingRef?: string;
}

/**
 * A wall's two face materials as `resolveElementFaceMaterials` gives them, each with the assignment it came from.
 * That function passes over a reference nothing registers, as drawing the wall needs; here it is named.
 */
export function traceWallFaceMaterials(
  model: Pick<ModelState, "elements">,
  el: BimElement,
  packSet: PackSet = activePackSet(),
): { readonly exterior: TracedFaceMaterial; readonly interior: TracedFaceMaterial } {
  const { elements } = model;
  const catalogue = materialLayerSetCatalogue(packSet);
  const faces = resolveElementFaceMaterials(model, el, packSet, catalogue);
  const own = (el as { readonly values?: Readonly<Record<string, unknown>> }).values;
  const type = hasElementTypeFields(el) && el.typeId !== undefined ? elements[el.typeId] : undefined;
  const typed = (key: string): unknown => (type ? (elementTypeValue(elements, el, key) ?? (isCoreElement(type) ? type.values?.[key] : undefined)) : undefined);
  const trace = (material: MaterialDef | null, faceKey: string, layer: "first" | "last"): TracedFaceMaterial => {
    const layerOf = (ref: unknown) => layerSetFaces(elements, ref, catalogue, packSet)?.[layer];
    const keyed = (ref: unknown) => (typeof ref === "string" ? materialIn(elements, ref, packSet) : null);
    const tiers: readonly (readonly [FaceMaterialSource, unknown, (ref: unknown) => MaterialDef | null | undefined])[] = [
      ["instance_face", own?.[faceKey], keyed],
      ["instance_layers", own?.[MATERIAL_LAYER_SET_KEY], layerOf],
      ["instance_material", instanceMaterialId(el), () => instanceMaterial(model, el, packSet)],
      ["type_face", typed(faceKey), keyed],
      ["type_layers", typed(MATERIAL_LAYER_SET_KEY), layerOf],
      ["type_material", typed(MATERIAL_ID_KEY), keyed],
    ];
    let missingRef: string | undefined;
    for (const [source, ref, find] of tiers) {
      if (typeof ref !== "string") continue;
      if (find(ref)) return { material, source, ...(missingRef !== undefined ? { missingRef } : {}) };
      missingRef ??= ref;
    }
    return { material, source: material ? "default" : null, ...(missingRef !== undefined ? { missingRef } : {}) };
  };
  return { exterior: trace(faces.exterior, MATERIAL_EXTERIOR_ID_KEY, "first"), interior: trace(faces.interior, MATERIAL_INTERIOR_ID_KEY, "last") };
}

function resolveNumericKey(
  model: Pick<ModelState, "elements">,
  el: BimElement,
  key: string,
): number | undefined {
  const directValues = (el as { readonly values?: Readonly<Record<string, unknown>> }).values;
  const direct = directValues?.[key];
  if (typeof direct === "number" && Number.isFinite(direct)) return direct;
  if (hasElementTypeFields(el) && el.typeId !== undefined) {
    let ref = elementTypeValue(model.elements, el, key);
    if (ref === undefined) {
      const type = model.elements[el.typeId];
      if (isCoreElement(type)) ref = type.values?.[key];
    }
    if (typeof ref === "number" && Number.isFinite(ref)) return ref;
  }
  return undefined;
}

/**
 * Resolve per-element (falling back to element-type) UV texture transform overrides.
 * Scales are clamped to `[0.05, 100]` to avoid degenerate texture matrices.
 */
export function resolveElementMaterialUvTransform(
  model: Pick<ModelState, "elements">,
  el: BimElement,
): MaterialUvTransform {
  const rawScaleU = resolveNumericKey(model, el, MATERIAL_UV_SCALE_U_KEY);
  const rawScaleV = resolveNumericKey(model, el, MATERIAL_UV_SCALE_V_KEY);
  const rawOffsetU = resolveNumericKey(model, el, MATERIAL_UV_OFFSET_U_KEY);
  const rawOffsetV = resolveNumericKey(model, el, MATERIAL_UV_OFFSET_V_KEY);
  const rawRot = resolveNumericKey(model, el, MATERIAL_UV_ROTATION_DEG_KEY);
  if (
    rawScaleU === undefined &&
    rawScaleV === undefined &&
    rawOffsetU === undefined &&
    rawOffsetV === undefined &&
    rawRot === undefined
  ) {
    return DEFAULT_MATERIAL_UV_TRANSFORM;
  }
  const clampScale = (v: number | undefined): number =>
    v === undefined ? 1 : Math.min(100, Math.max(0.05, v));
  const wrapRot = (v: number | undefined): number => {
    if (v === undefined) return 0;
    const mod = ((v % 360) + 360) % 360;
    return mod > 180 ? mod - 360 : mod;
  };
  return {
    scaleU: clampScale(rawScaleU),
    scaleV: clampScale(rawScaleV),
    offsetU: rawOffsetU ?? 0,
    offsetV: rawOffsetV ?? 0,
    rotationDeg: wrapRot(rawRot),
  };
}

export interface ElementPlanarReflection {
  readonly enabled: boolean;
  readonly opacity: number;
}

/**
 * Resolve whether an element uses real-time planar reflections (from its
 * per-element/type `material.planar_reflection` override, or its resolved
 * `MaterialDef.planarReflection` hint) plus clamped blend opacity in `[0, 1]`.
 */
export function resolveElementPlanarReflection(
  model: Pick<ModelState, "elements">,
  el: BimElement,
  packSet: PackSet = activePackSet(),
): ElementPlanarReflection {
  const directValues = (el as { readonly values?: Readonly<Record<string, unknown>> }).values;
  let explicitFlag: unknown = directValues?.[MATERIAL_PLANAR_REFLECTION_KEY];
  if (explicitFlag === undefined && hasElementTypeFields(el) && el.typeId !== undefined) {
    explicitFlag = elementTypeValue(model.elements, el, MATERIAL_PLANAR_REFLECTION_KEY);
    if (explicitFlag === undefined) {
      const type = model.elements[el.typeId];
      if (isCoreElement(type)) explicitFlag = type.values?.[MATERIAL_PLANAR_REFLECTION_KEY];
    }
  }
  const mat = resolveElementMaterial(model, el, packSet);
  const enabled = typeof explicitFlag === "boolean" ? explicitFlag : mat?.planarReflection === true;
  const rawOpacity = resolveNumericKey(model, el, MATERIAL_PLANAR_REFLECTION_OPACITY_KEY) ?? mat?.planarReflectionOpacity ?? 0.45;
  const opacity = Math.min(1, Math.max(0, Number.isFinite(rawOpacity) ? rawOpacity : 0.45));
  return { enabled, opacity };
}

/** What a part type's body names: its own material (`part.<word>`), or an add-on's. A model's own (`project.<word>`) is read with `materialIn`. */
export function partMaterial(definition: OwnsMaterials, ref: string | undefined): MaterialDef | null {
  return partOwnMaterial(definition, ref) ?? materialOf(ref);
}
