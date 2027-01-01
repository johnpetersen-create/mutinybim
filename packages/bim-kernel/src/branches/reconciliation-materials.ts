// SPDX-License-Identifier: Apache-2.0
import { paintPictures } from "../materials/painting";
import { projectMaterialEntrySchema, projectLayerSetEntrySchema, projectLayerSetRecordId, projectMaterialRecordId } from "../materials/project";
import type { BimElement } from "../types";

/** An arbitrary service catalog entry cannot cross this boundary. A material with a
 * pinned picture also needs a separate file transfer, not just a catalog record. */
export function reconciliationAsset(el: BimElement | undefined) {
  if (el?.kind !== "service_catalog" || el.trade !== "general") return;
  if (el.entry?.type === "material") {
    const material = projectMaterialEntrySchema.safeParse(el.entry);
    if (!material.success || projectMaterialRecordId(material.data.id) !== el.id) return;
    if (material.data.textures?.paint && paintPictures(material.data.textures.paint).length) return;
    return { entry: material.data, recordId: projectMaterialRecordId };
  }
  if (el.entry?.type !== "material_layer_set") return;
  const layers = projectLayerSetEntrySchema.safeParse(el.entry);
  if (!layers.success || projectLayerSetRecordId(layers.data.id) !== el.id) return;
  return { entry: layers.data, recordId: projectLayerSetRecordId };
}
