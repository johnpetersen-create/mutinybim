import { isRecord } from "../stored-record";
import type { BimElement, ElementId } from "../types";
import { MATERIAL_BOTTOM_ID_KEY, MATERIAL_EXTERIOR_ID_KEY, MATERIAL_GLAZING_ID_KEY, MATERIAL_ID_KEY, MATERIAL_INTERIOR_ID_KEY, MATERIAL_LAYER_SET_KEY, MATERIAL_TOP_ID_KEY } from "./contract";
import { partBodyMaterials, renamePartBodyMaterials } from "./part-materials";
import { isProjectAssetRef, PROJECT_LAYER_SET_ENTRY_TYPE, projectLayerSetRecordId, projectMaterialRecordId } from "./project";

/**
 * What a record names of the model's own materials and layer sets. The edit gate (`gate.ts`), the catalog's rename and
 * delete (`catalog/material-rows.ts`) and merges (`branches/merge-deps.ts`) read references from here.
 */

/** Value keys naming a material (`material.id`, the per-face keys, the glass and the older `material_id`). */
export const MATERIAL_VALUE_KEYS: readonly string[] = [MATERIAL_ID_KEY, "material_id", MATERIAL_EXTERIOR_ID_KEY, MATERIAL_INTERIOR_ID_KEY, MATERIAL_TOP_ID_KEY, MATERIAL_BOTTOM_ID_KEY, MATERIAL_GLAZING_ID_KEY];
export const LAYER_SET_VALUE_KEYS: readonly string[] = [MATERIAL_LAYER_SET_KEY];

const NO_REFS: readonly string[] = [];

/** The materials a project layer set's layers name; empty for any other record. */
export function layerMaterials(el: BimElement | undefined): readonly string[] {
  if (el?.kind !== "service_catalog") return NO_REFS;
  const entry: object = el.entry;
  if (!("type" in entry) || entry.type !== PROJECT_LAYER_SET_ENTRY_TYPE || !("layers" in entry) || !Array.isArray(entry.layers)) return NO_REFS;
  const out: string[] = [];
  for (const l of entry.layers as readonly unknown[]) if (isRecord(l) && typeof l.materialId === "string") out.push(l.materialId);
  return out;
}

/** The records of the project materials and layer sets that `el` names, each once. An add-on's material has no record. */
export function projectAssetRecordRefs(el: BimElement): ElementId[] {
  const out = new Set<ElementId>();
  const take = (ref: unknown, recordId: (id: string) => ElementId) => {
    if (typeof ref === "string" && isProjectAssetRef(ref.trim())) out.add(recordId(ref));
  };
  const fromValues = (values: unknown) => {
    if (!isRecord(values)) return;
    for (const key of MATERIAL_VALUE_KEYS) take(values[key], projectMaterialRecordId);
    for (const key of LAYER_SET_VALUE_KEYS) take(values[key], projectLayerSetRecordId);
  };
  fromValues("values" in el ? el.values : undefined);
  if (el.kind === "part_type") {
    fromValues(el.definition.typeValues);
    for (const ref of partBodyMaterials(el.definition)) take(ref, projectMaterialRecordId);
  }
  for (const ref of layerMaterials(el)) take(ref, projectMaterialRecordId);
  return [...out];
}

/** Rebind the same slots read by projectAssetRecordRefs in a single pass. An imported
 * key can itself be a source name, so successive single-record renames are unsafe. */
export function remapProjectAssetRefs(el: BimElement, names: ReadonlyMap<ElementId, string>): BimElement {
  if (!names.size) return el;
  const material = (value: string) => names.get(projectMaterialRecordId(value)) ?? value;
  const values = <T extends Readonly<Record<string, unknown>>>(from: T): T => {
    const result: Record<string, unknown> = { ...from };
    for (const key of MATERIAL_VALUE_KEYS) {
      const value = from[key];
      if (typeof value === "string") result[key] = material(value);
    }
    for (const key of LAYER_SET_VALUE_KEYS) {
      const value = from[key];
      if (typeof value === "string") result[key] = names.get(projectLayerSetRecordId(value)) ?? value;
    }
    return result as T;
  };
  if (el.kind === "service_catalog" && el.entry.type === PROJECT_LAYER_SET_ENTRY_TYPE) {
    return { ...el, entry: { ...el.entry, layers: el.entry.layers.map(layer => ({ ...layer, materialId: material(layer.materialId) })) } };
  }
  if (el.kind === "part_type") {
    const definition = renamePartBodyMaterials(el.definition, material);
    return { ...el, definition: definition.typeValues ? { ...definition, typeValues: values(definition.typeValues) } : definition };
  }
  return "values" in el && isRecord(el.values) ? { ...el, values: values(el.values) } as BimElement : el;
}
