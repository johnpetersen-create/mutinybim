// SPDX-License-Identifier: Apache-2.0
/**
 * Read the material layers walls and slabs kept from an IFC file.
 *
 * An IFC import brings in a wall's, slab's or roof's layer build-up when the
 * file places it (IfcMaterialLayerSetUsage) and it fits the element: each
 * layer's material, thickness and order, and for a wall the face its first
 * layer is on. Layers that would contradict the element are left off, with a
 * note in the import report. `building.layers` reads them back, exterior (or
 * top) layer first, and says whether they add up to the element's thickness
 * (`fits`), the same check the import and the IFC export make.
 *
 * Run it on the Showcase model: `npm run example -- ifc-layers --showcase`.
 */
import { building, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "slab", "architecture.roof", "element_type"] },
  parameters: {},
  notes: { publicNote: "Read the material layers imported walls and slabs kept from their IFC file." },
  run(ctx) {
    const imported = [...ctx.model.ofKind("wall"), ...ctx.model.ofKind("slab")].filter((el) => {
      const from = "provenance" in el ? el.provenance?.ifcGlobalId : undefined;
      return typeof from === "string" && "values" in el && el.values?.["material.layer_set"] !== undefined;
    });
    const rows = imported.map((el) => {
      const layers = building.layers(ctx, el.id);
      return {
        id: el.id,
        kind: el.kind,
        layerSet: layers?.name ?? layers?.layerSet ?? null,
        firstLayerOn: layers?.exteriorSide ?? (el.kind === "wall" ? "not set" : "top"),
        layers: (layers?.layers ?? []).map((l) => `${l.material ?? l.materialId} ${l.thicknessMm} mm${l.function ? ` (${l.function})` : ""}`),
        totalMm: layers?.totalMm ?? null,
        thicknessMm: layers?.thicknessMm ?? null,
        fits: layers?.fits ?? null,
      };
    });
    ctx.report("Layers kept from IFC", rows);
    ctx.label(`${rows.length} imported wall${rows.length === 1 ? "" : "s"} and slabs with their file's layers`);
  },
});
