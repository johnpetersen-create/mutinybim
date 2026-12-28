// SPDX-License-Identifier: Apache-2.0
import { formatter, toSI } from "@permitzip/bim-units";
import { displayProfileOf, lengthText, unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef } from "@permitzip/bim-pack/runtime";
import { printableCalcText as print, stockThickness } from "../calc-words";
import { framingSetsOf, isWoodOrderSubject, SAW_KERF_MM, STOCK_FEET, woodOrderOf, woodPiecesOf, type WoodCutRow } from "./wood-order";

/** The lumber list on a sheet, for one framing set or for the house a fire blocking set lists. */
export const WOOD_ORDER_SHEET_ID = "struct.wood_cut_list";
export function woodOrderSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  if (!isWoodOrderSubject(el)) return { refused: "Pick a wood framing set, or a house's fire blocking set, for this block." };
  const units = unitSystemOf(model);
  const o = woodOrderOf(model.elements, framingSetsOf(model.elements, el));
  if (o.pieces.length === 0) return { refused: o.notes[0] ?? "There is no wood framing to list." };
  // Keep the ordered lengths and blade width exact. Rounding to the nearest
  // millimetre could leave a cut short or undercount waste across many cuts.
  const metric = units === "metric";
  const stockUnit = metric ? "mm" : "ft";
  const stock = formatter("length", displayProfileOf(units), { unit: stockUnit, format: "decimal", label: "none", precision: { kind: "decimals", digits: metric ? 1 : 0 } });
  const stockLength = (ft: number) => stock(toSI(ft, "ft"));
  const kerf = stockThickness(SAW_KERF_MM, units);
  const cut = (r: WoodCutRow) => [print(r.size), lengthText(r.lengthMm, units), String(r.count), print(r.uses.join(", "))];
  return {
    template: WOOD_ORDER_SHEET_ID, title: `Wood cut list: ${o.pieces.length} pieces${o.tooLong.length ? `, ${o.tooLong.reduce((s, r) => s + r.count, 0)} LONGER THAN STOCK` : ""}`,
    inputs: [{ key: "boardFeet", label: "Sawn lumber, nominal board feet", unit: "1", bind: { from: "typed", value: Math.round(o.boardFeet) }, basis: "stock below, nominal sizes" }], lookups: [], steps: [], checks: [],
    citations: [{ section: "How it is worked out", note: `Every piece is a member of the framing as it is now. Stock lengths ${STOCK_FEET.map(stockLength).join(", ")} ${stockUnit}, ${kerf} saw kerf, no allowance for waste, defects or damage. ${o.notLeast.length ? `The boards for ${o.notLeast.join(", ")} are a good plan, not proved the least.` : "No plan from these lengths buys less."} Sheathing, connectors and fasteners are not in it.` }],
    sections: [
      { title: "Stock to order (sawn)", headers: ["Size", `Stock length (${stockUnit})`, "Count", "Board feet"], rows: o.stock.map((r) => [print(r.size), stockLength(r.stockFt), String(r.count), String(Math.round(r.boardFeet))]) },
      { title: "Cut list (sawn)", headers: ["Size", "Cut length", "Count", "Use"], rows: o.cuts.map(cut) },
      ...(o.tooLong.length ? [{ title: "Longer than stock: splice over a support, or order", headers: ["Size", "Cut length", "Count", "Use"], rows: o.tooLong.map(cut) }] : []),
      ...(o.engineered.length ? [{ title: "Engineered wood (cut by its maker)", headers: ["Product", "Length", "Count", "Use"], rows: o.engineered.map(cut) }] : []),
      ...(o.notes.length ? [{ title: "Notes", headers: ["Note"], rows: o.notes.map((n) => [print(n)]) }] : []),
    ],
    result: { key: "boardFeet", label: `Sawn lumber, nominal board feet (${Math.round(o.leftOver * 100)}% of the stock's length left over)` },
  };
}
export const WOOD_ORDER_SHEET: CalcSheetTemplateRow = { id: WOOD_ORDER_SHEET_ID, label: "Wood cut list: stock to order and every cut, from the framing", discipline: "structure", subjectKinds: ["component"], build: (model, request) => woodOrderSheetSpec(model, request) };
export const WOOD_ORDER_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: WOOD_ORDER_SHEET_ID,
  collect(elements, id, out) {
    const el = elements[id];
    if (!isWoodOrderSubject(el)) return false;
    for (const dep of woodPiecesOf(elements, framingSetsOf(elements, el)).dependsOn) { const d = elements[dep]; if (d) out.add(d.id); }
    return true;
  },
  couldRead: (elements, id, candidate) => isWoodOrderSubject(elements[id]) && ["wall", "slab", "beam", "architecture.roof", "ceiling", "component", "opening"].includes(candidate.kind),
};
