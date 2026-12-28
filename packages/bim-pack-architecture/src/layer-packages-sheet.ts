// SPDX-License-Identifier: Apache-2.0
import { asElementId, hostedIds, layerPackageTakeoff, layerSetOf, lengthText, projectLayerSetRecordId, unitSystemOf, type ElementId, type LayerPackageTakeoff, type LayerProduct, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { measure, measureIn } from "@permitzip/bim-units";

/**
 * `architecture.layer_packages` as a live block: the boards, boxes or rolls the named elements' layers take. Built from
 * the elements each time the sheet draws, so a new door or a different wall make-up reprints it.
 */
export const LAYER_PACKAGES_SHEET_ID = "architecture.layer_packages";

const NOT_MEASURED: Record<LayerPackageTakeoff["notMeasured"][number]["reason"], string> = {
  not_found: "is not in the model",
  not_layered: "is not a wall, slab or roof",
  no_layer_set: "names no layers",
  unknown_layer_set: "names layers the model doesn't have",
  no_area: "has no area to measure",
  no_thickness: "has no thickness",
};
const HOW = 'Give products as "material, m² each, waste %", with semicolons between: "architecture.gypsum_partition, 2.973, 10".';

const listOf = (v: unknown): readonly string[] => (typeof v === "string" ? v.split(",").map((x) => x.trim()).filter((x) => x !== "") : []);

/** A block's option holds one value, so the products are a line of text. */
function productsOf(text: unknown): readonly LayerProduct[] | null {
  if (typeof text !== "string") return null;
  const rows = text.split(";").map((r) => r.split(",").map((x) => x.trim())).filter((r) => r.some((x) => x !== ""));
  const out: LayerProduct[] = [];
  for (const [materialId, covers, waste, thickness, ...more] of rows) {
    if (!materialId || !covers || !waste || more.length > 0) return null;
    const [coversM2, wastePct, thicknessMm] = [Number(covers), Number(waste), thickness ? Number(thickness) : undefined];
    if (![coversM2, wastePct, thicknessMm ?? 1].every(Number.isFinite)) return null;
    out.push({ materialId, coversM2, wasteRatio: wastePct / 100, ...(thicknessMm !== undefined ? { thicknessMm } : {}) });
  }
  return out.length > 0 ? out : null;
}

export function layerPackagesSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const o = request.options ?? {};
  const unknown = Object.keys(o).filter((k) => k !== "products" && k !== "elementIds");
  if (unknown.length > 0) return { refused: `Boards by layer takes products and elementIds; ${unknown.join(", ")} is not an option.` };
  const products = productsOf(o.products);
  if (!products) return { refused: HOW };
  if (o.elementIds !== undefined && typeof o.elementIds !== "string") return { refused: "elementIds must be ids with commas between." };
  const elementIds = [...new Set([...(request.subjectId ? [String(request.subjectId)] : []), ...listOf(o.elementIds)])];
  if (elementIds.length === 0) return { refused: "Place this block on a wall, slab or roof, or name them in elementIds." };
  let t: LayerPackageTakeoff;
  try {
    t = layerPackageTakeoff(model.elements, { products, elementIds });
  } catch (error) {
    return { refused: error instanceof Error ? error.message : String(error) };
  }

  const units = unitSystemOf(model);
  const area = (m2: number): string => (units === "imperial" ? `${measureIn(measure("area", m2, "m2"), "ft2").toFixed(1)} sq ft` : `${m2.toFixed(2)} m²`);
  const thick = (mm: number): string => lengthText(mm, units);
  const unread = [...t.notMeasured.map((n) => `${n.elementId} ${NOT_MEASURED[n.reason]}.`), ...t.unused.map((p) => `None of these elements has ${p.materialId}${p.thicknessMm === undefined ? "" : ` ${thick(p.thicknessMm)} thick`}.`)];
  const depends = elementIds.filter((id) => model.elements[id]).flatMap((id): readonly ElementId[] => {
    const el = model.elements[id];
    const set = el ? layerSetOf(model.elements, el) : null;
    const record = set ? projectLayerSetRecordId(set.id) : null;
    return [
      asElementId(id), ...[...hostedIds(model.elements, id)].map(asElementId),
      ...(el && "typeId" in el && typeof el.typeId === "string" ? [asElementId(el.typeId)] : []),
      ...(record && model.elements[record] ? [record] : []),
    ];
  });
  return {
    template: LAYER_PACKAGES_SHEET_ID,
    title: "Boards, boxes and rolls by layer",
    inputs: [
      { key: "elements", label: "Elements named", unit: "1", bind: { from: "typed", value: elementIds.length }, basis: "walls, slabs and roofs" },
      { key: "unread", label: "Problems", unit: "1", bind: { from: "typed", value: unread.length }, basis: unread.length === 0 ? "all measured" : "see below" },
    ],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "Area", note: "Net of doors, windows and openings. Each layer counts, so board on both faces is two." },
      { section: "Whole pieces", note: "Area and waste over what one covers, rounded up once for the lot. What one covers and the waste are as entered." },
    ],
    sections: [
      {
        title: "Order",
        headers: ["Material", "Thick", "Each covers", "Net area", "Waste", "Order", "Spare"],
        rows: t.packages.map((p) => [p.material ?? p.materialId, thick(p.thicknessMm), area(p.coversM2), area(p.areaM2), area(p.wasteM2), String(p.count), area(p.spareM2)]),
      },
      ...(t.unordered.length > 0 ? [{ title: "Layers with no product here", headers: ["Material", "Thick", "Net area"], rows: t.unordered.map((l) => [l.material ?? l.materialId, thick(l.thicknessMm), area(l.areaM2)]) }] : []),
      ...(unread.length > 0 ? [{ title: "Problems", headers: ["No.", "What"], rows: unread.map((w, i) => [String(i + 1), w]) }] : []),
    ],
    result: { key: "unread", label: "Problems" },
    reads: [...new Set<ElementId>(depends)],
  };
}

export const LAYER_PACKAGES_SHEET: CalcSheetTemplateRow = {
  id: LAYER_PACKAGES_SHEET_ID,
  label: "Boards, boxes and rolls by layer",
  discipline: "architecture",
  build: (model, request) => layerPackagesSheetSpec(model, request),
};
