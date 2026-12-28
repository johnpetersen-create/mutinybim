// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, type ModelState, type UnitSystem } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef, RuleContext, RuleDef } from "@permitzip/bim-pack/runtime";
import { formatMoney } from "@permitzip/bim-units";
import { printableCalcText as print } from "../calc-words";
import { isWoodPurchase } from "./purchase-settings";
import { PURCHASE_GROUP_LABELS, WOOD_PURCHASE_NOT_COVERED, woodPurchaseOf, type PurchaseLine } from "./purchase-from-model";

export const WOOD_PURCHASE_SHEET_ID = "struct.wood_purchase_list";
const said = (q: number, unit: string, units: UnitSystem): string => (unit === "ea" ? String(q) : units === "metric" ? (unit === "ft" ? `${(q * 0.3048).toFixed(1)} m` : `${(q * 0.09290304).toFixed(1)} m2`) : `${Math.ceil(q - 1e-6)} ${unit}`);
const STATUS = { priced: "", missing: "NO PRICE", stale: "OUT OF DATE", wrong_unit: "UNIT DIFFERS" } as const;
const priceText = (l: PurchaseLine) => (l.price.status === "priced" && l.price.amount ? formatMoney(l.price.amount) : STATUS[l.price.status]);

export function woodPurchaseSheet(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  const units = unitSystemOf(model);
  const r = el ? woodPurchaseOf(model.elements, el, units) : null;
  if (!r) return { refused: "Pick a wood purchase list for this block." };
  // Match supplier rows to the purchase list even when a long description wraps
  // or clips in a narrow column. The full machine key belongs in the CSV.
  const item = (l: PurchaseLine, index: number) => print(`#${index + 1} ${l.item}`);
  const used = r.lines.flatMap((l, i) => (l.price.row ? [{ label: item(l, i), p: l.price.row }] : []));
  return {
    template: WOOD_PURCHASE_SHEET_ID, title: `Wood purchase list: ${r.complete ? "every quantity counted" : "INCOMPLETE"}${r.priced ? "" : ", NOT FULLY PRICED"}`,
    inputs: [{ key: "lines", label: "Lines with a price that stands", unit: "1", bind: { from: "typed", value: r.lines.filter((l) => l.price.status === "priced").length }, basis: `of ${r.lines.length}${r.prices ? `, on ${r.prices.asOf}` : ""}` }], lookups: [], steps: [], checks: [],
    citations: [
      { section: "Measured and bought", note: "Measured is what the model holds. Buy is whole sticks, panels and pieces by the cutting plans, with the allowance stated." },
      { section: "Prices", note: "As the supplier named gave them. A line with none, or with one that no longer holds, is left out of the totals." },
      { section: "Not covered", note: WOOD_PURCHASE_NOT_COVERED },
    ],
    sections: [
      { title: "To buy", headers: ["Group", "Item", "In model", "Buy", "Spare", "Amount"], rows: r.lines.length ? r.lines.map((l, i) => [PURCHASE_GROUP_LABELS[l.group], item(l, i), said(l.measured.quantity, l.measured.unit, units), said(l.buy, l.unit, units), String(l.allowance || "-"), priceText(l)]) : [["-", "nothing to buy", "", "", "", ""]] },
      { title: "Priced lines, by kind of price", headers: ["Kind", "Currency", "Lines", "Sum"], rows: r.totals.length ? r.totals.map((t) => [t.kind === "quote" ? "Supplier quotation" : t.kind === "list" ? "List price" : "Estimate", t.currency, String(t.lines), formatMoney(t.amount)]) : [["-", "", "0", "no price stated"]] },
      { title: "Prices used", headers: ["Item", "Supplier", "Price", "Date", "Source"], rows: used.length ? used.map(({ label, p }) => [label, print([p.supplier, p.productId].filter(Boolean).join(", ")), `${p.price} ${p.currency} / ${p.unit === "pack" ? `pack of ${p.perPack}` : p.unit.replace("_", " ")}`, p.date, print([p.source, p.revision].filter(Boolean).join(", "))]) : [["-", "none", "", "", ""]] },
      { title: "Open items", headers: ["Severity", "Item"], rows: r.findings.length ? r.findings.slice(0, 20).map((f) => [f.severity, print(f.message)]) : [["-", "none"]] },
    ],
    result: { key: "lines", label: "Lines with a price that stands (a list to check, not a quotation)" },
  };
}
export const WOOD_PURCHASE_SHEET: CalcSheetTemplateRow = { id: WOOD_PURCHASE_SHEET_ID, label: "Wood purchase list, with prices", discipline: "structure", subjectKinds: ["component"], build: (model, request) => woodPurchaseSheet(model, request) };
const READS = ["wall", "slab", "beam", "column", "architecture.roof", "architecture.stair", "ceiling", "component", "opening", "part", "part_type", "determination"];
export const WOOD_PURCHASE_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: WOOD_PURCHASE_SHEET_ID,
  collect(elements, id, out) {
    const el = elements[id];
    if (!el || !isWoodPurchase(el)) return false;
    for (const d of woodPurchaseOf(elements, el)?.dependsOn ?? []) { const e = elements[d]; if (e) out.add(e.id); }
    return true;
  },
  couldRead: (elements, id, candidate) => isWoodPurchase(elements[id]) && READS.includes(candidate.kind),
};

export const WOOD_PURCHASE_RULE_ID = "struct.wood_purchase_open";
export const woodPurchaseRule = (pack: string): RuleDef => ({
  id: WOOD_PURCHASE_RULE_ID, version: 1, pack, severity: "warning",
  title: "Wood purchase list left open: framing with no order, layout or fastening, or a price that no longer holds",
  scope: "element", kinds: ["component"], reads: READS as RuleDef["reads"],
  dependencyIds: (model, el) => woodPurchaseOf(model.elements, el, unitSystemOf(model))?.dependsOn ?? [],
  limits: `Compares the list with the model as it is now. Not covered: ${WOOD_PURCHASE_NOT_COVERED}`,
  run(ctx: RuleContext, el) {
    if (!isWoodPurchase(el)) return;
    const elements = ctx.model.elements;
    const home = el.kind === "component" && el.placement?.kind === "point" ? el.placement : null;
    for (const f of woodPurchaseOf(elements, el, unitSystemOf(ctx.model))?.findings ?? []) {
      if (f.severity === "info") continue;
      ctx.emit({
        rule: WOOD_PURCHASE_RULE_ID, severity: "warning", subject: `${f.code}:${f.message}`, message: f.message.slice(0, 160), elementIds: [...new Set(f.ids)].filter((id) => elements[id]),
        at: { level: home?.levelId ?? "", x_ft: (home?.position.x ?? 0) / 304.8, y_ft: (home?.position.y ?? 0) / 304.8, z_ft: 0 },
        fix: { tool: "bim_run_script", hint: "Read it with structural.woodPurchaseOf, then state what is missing with structural.woodPurchase or structural.woodPrices" },
      });
    }
  },
});
