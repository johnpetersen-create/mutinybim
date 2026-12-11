import { activePackSet } from "../packs/scope";
import type { PackSet } from "../packs/set";
import type { BimElement, MaterialLayerSet, ModelState } from "../types";
import { isCoreElement } from "../elements/feature";
import { elementTypeValue } from "../elements/types";
import {
  MATERIAL_BOTTOM_ID_KEY,
  MATERIAL_EXTERIOR_ID_KEY,
  MATERIAL_ID_KEY,
  MATERIAL_INTERIOR_ID_KEY,
  MATERIAL_LAYER_SET_POINT,
  MATERIAL_POINT,
  MATERIAL_TOP_ID_KEY,
  type MaterialDef,
} from "./contract";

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

/** Look up a material by exact id (e.g. "pack.gypsum_partition"), or case-insensitive name/alias, in O(1). */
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
    null
  );
}

/** Parse a #rrggbb string to a 24-bit integer color (0xRRGGBB). */
export function parseHexColor(hex: string): number | null {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return null;
  return parseInt(hex.slice(1), 16);
}

/** Convert a material's `planCutFill` to a monochrome greyscale value in [0, 1] (0 = black, 1 = white). */
export function materialCutGrey(mat: MaterialDef | null | undefined, fallback = 0.82): number {
  if (!mat || mat.planCutFill === undefined) return fallback;
  if (typeof mat.planCutFill === "number") return Math.max(0, Math.min(1, mat.planCutFill));
  const rgb = parseHexColor(mat.planCutFill);
  if (rgb === null) return fallback;
  const r = (rgb >> 16) & 0xff;
  const g = (rgb >> 8) & 0xff;
  const b = rgb & 0xff;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return Math.max(0, Math.min(1, lum));
}

/**
 * Resolve the active MaterialDef for an element:
 * 1. `el.values["material.id"]` or its element type's `values["material.id"]`
 * 2. `column.material` (e.g. "concrete", "steel")
 * 3. null when unassigned
 */
export function resolveElementMaterial(
  model: Pick<ModelState, "elements">,
  el: BimElement,
  packSet?: PackSet,
): MaterialDef | null {
  const directValues = (el as { readonly values?: Readonly<Record<string, unknown>> }).values;
  const directId = directValues?.[MATERIAL_ID_KEY] ?? directValues?.material_id;
  if (typeof directId === "string") {
    const found = materialOf(directId, packSet ?? activePackSet());
    if (found) return found;
  }
  if (el.kind === "part") {
    const pt = model.elements[el.typeId];
    const ptRef = pt?.kind === "part_type" ? (pt.definition.typeValues[MATERIAL_ID_KEY] ?? pt.definition.typeValues.material_id) : undefined;
    if (typeof ptRef === "string") {
      const found = materialOf(ptRef, packSet ?? activePackSet());
      if (found) return found;
    }
  }
  if (isCoreElement(el) && el.typeId !== undefined) {
    let ref = elementTypeValue(model.elements, el, MATERIAL_ID_KEY);
    if (ref === undefined) {
      const type = model.elements[el.typeId];
      if (isCoreElement(type)) ref = type.values?.[MATERIAL_ID_KEY];
    }
    if (typeof ref === "string") {
      const found = materialOf(ref, packSet ?? activePackSet());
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
    const found = materialOf(el.material, packSet ?? activePackSet());
    if (found) return found;
  }
  return null;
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

function resolveKeyedMaterial(
  model: Pick<ModelState, "elements">,
  el: BimElement,
  key: string,
  packSet: PackSet,
): MaterialDef | null {
  const directValues = (el as { readonly values?: Readonly<Record<string, unknown>> }).values;
  const direct = directValues?.[key];
  if (typeof direct === "string") {
    const found = materialOf(direct, packSet);
    if (found) return found;
  }
  if (isCoreElement(el) && el.typeId !== undefined) {
    let ref = elementTypeValue(model.elements, el, key);
    if (ref === undefined) {
      const type = model.elements[el.typeId];
      if (isCoreElement(type)) ref = type.values?.[key];
    }
    if (typeof ref === "string") {
      const found = materialOf(ref, packSet);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Resolve per-face materials for an element:
 * 1. Explicit per-face values (`material.exterior_id`, `material.interior_id`, `material.top_id`, `material.bottom_id`)
 *    on the element or its element type
 * 2. When `layerCatalogue` is supplied and the element/type names a `material.layer_set`,
 *    outermost/first non-zero layer -> `exterior`/`top`, innermost/last -> `interior`/`bottom`
 * 3. Falls back to `resolveElementMaterial(model, el, packSet)` for any unspecified face.
 */
export function resolveElementFaceMaterials(
  model: Pick<ModelState, "elements">,
  el: BimElement,
  packSet: PackSet = activePackSet(),
  layerCatalogue?: ReadonlyMap<string, MaterialLayerSet>,
): ElementFaceMaterials {
  const primary = resolveElementMaterial(model, el, packSet);
  let exterior = resolveKeyedMaterial(model, el, MATERIAL_EXTERIOR_ID_KEY, packSet);
  let interior = resolveKeyedMaterial(model, el, MATERIAL_INTERIOR_ID_KEY, packSet);
  let top = resolveKeyedMaterial(model, el, MATERIAL_TOP_ID_KEY, packSet);
  let bottom = resolveKeyedMaterial(model, el, MATERIAL_BOTTOM_ID_KEY, packSet);

  const catalogue = layerCatalogue ?? materialLayerSetCatalogue(packSet);
  if (catalogue.size > 0) {
    const directValues = (el as { readonly values?: Readonly<Record<string, unknown>> }).values;
    let setRef: unknown = directValues?.["material.layer_set"];
    if (setRef === undefined && isCoreElement(el)) {
      setRef = elementTypeValue(model.elements, el, "material.layer_set");
      if (setRef === undefined && el.typeId !== undefined) {
        const type = model.elements[el.typeId];
        if (isCoreElement(type)) setRef = type.values?.["material.layer_set"];
      }
    }
    const set = typeof setRef === "string" ? catalogue.get(setRef) : undefined;
    if (set && set.layers.length > 0) {
      const solidLayers = set.layers.filter((l) => l.thicknessMm > 0);
      const first = solidLayers[0] ?? set.layers[0];
      const last = solidLayers[solidLayers.length - 1] ?? set.layers[set.layers.length - 1];
      const firstMat = first ? materialOf(first.materialId, packSet) : null;
      const lastMat = last ? materialOf(last.materialId, packSet) : null;
      if (!exterior && firstMat) exterior = firstMat;
      if (!interior && lastMat) interior = lastMat;
      if (!top && firstMat) top = firstMat;
      if (!bottom && lastMat) bottom = lastMat;
    }
  }

  return {
    primary,
    exterior: exterior ?? primary,
    interior: interior ?? primary,
    top: top ?? primary,
    bottom: bottom ?? primary,
  };
}
