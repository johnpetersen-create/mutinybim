// SPDX-License-Identifier: Apache-2.0
import { lengthText, unitSystemOf, type ClassPlanGraphicsRow, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef, RuleContext, RuleDef } from "@permitzip/bim-pack/runtime";
import { printableCalcText as print } from "../calc-words";
import { LUMBER_ORDER_NOT_COVERED, lumberOrderOf } from "./lumber-order-from-model";
import { isLumberOrder, LUMBER_ORDER_CLASS } from "./lumber-order-settings";

/** A list has no place in a building: it draws nothing on a plan. */
export const LUMBER_ORDER_PLAN_GRAPHICS: ClassPlanGraphicsRow = { classId: LUMBER_ORDER_CLASS, label: "Lumber order", planGraphics: () => [] };

export const LUMBER_ORDER_SHEET_ID = "struct.lumber_order_schedule";
const PATTERN_ROWS = 36;

export function lumberOrderSheet(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  const units = unitSystemOf(model);
  const read = el ? lumberOrderOf(model.elements, el, units) : null;
  if (!read) return { refused: "Pick a lumber order for this block." };
  const len = (mm: number) => lengthText(mm, units);
  const s = read.settings;
  const wood = (g: (typeof read.groups)[number]) => print([g.material.species, g.material.grade, g.material.treatment].filter(Boolean).join(", "));
  const share = (g: (typeof read.groups)[number]) => `${((g.offcutMm / g.boughtMm) * 100).toFixed(1)}%`;
  const patterns = read.groups.flatMap((g) => g.patterns.map((p) => [`${g.size} ${print(g.material.id)}`, String(p.count), len(p.stockMm), p.cuts.map((c) => `${c.count} at ${len(c.lengthMm)}`).join(", "), len(p.offcutMm)]));
  const total = read.groups.reduce((n, g) => n + (g.orderedBoardFeet ?? 0), 0);
  const c = read.count;
  return {
    template: LUMBER_ORDER_SHEET_ID,
    title: `Lumber order and cutting plan: ${read.complete ? "every piece of the listed framing" : "INCOMPLETE"}`,
    inputs: [{ key: "bf", label: "To buy, nominal", unit: "1", bind: { from: "typed", value: Math.round(total) }, basis: "board feet" }],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "How it is planned", note: `Least total length bought, then fewest sticks. ${s ? `${len(s.kerfIn * 25.4)} is lost to each saw cut.` : ""} "Least" means no plan from these lengths buys less; otherwise the least possible is given.` },
      { section: "Columns", note: "To buy includes the spare sticks stated; every other table is the cutting plan alone. Cuts is lost to the saw, Left is offcuts. Net, Cuts and Left add up to Bought." },
      { section: "Not covered", note: LUMBER_ORDER_NOT_COVERED },
    ],
    sections: [
      { title: "To buy", headers: ["Size", "Wood", "Lengths", "Spare", "Bd ft"], rows: read.groups.length ? read.groups.map((g) => [g.size, wood(g), g.buy.map((b) => `${b.count + b.spare} at ${len(b.stockMm)}`).join(", "), String(g.buy.reduce((n, b) => n + b.spare, 0)), g.orderedBoardFeet?.toFixed(0) ?? "-"]) : [["-", "-", "none", "-", "-"]] },
      { title: "Net and bought", headers: ["Size", "Wood", "No.", "Net", "Cuts", "Left", "Bought", "Left %", "Least?"], rows: read.groups.map((g) => [g.size, print(g.material.id), String(g.pieces.length), len(g.netMm), len(g.kerfMm), len(g.offcutMm), len(g.boughtMm), share(g), g.least ? "least" : `not under ${len(g.boundMm)}`]) },
      { title: "Count", headers: ["Members in the framing", "Cut whole", "Joined from parts", "Left out"], rows: [[String(c.framing), String(c.whole), String(c.joined), String(c.leftOut)]] },
      { title: "Cutting plan", headers: ["Stock", "No.", "Length", "Cut from each", "Left"], rows: [...patterns.slice(0, PATTERN_ROWS), ...(patterns.length > PATTERN_ROWS ? [["...", "", "", `${patterns.length - PATTERN_ROWS} more ways to cut: structural.lumberOrderOf gives them all`, ""]] : [])] },
      { title: "Wood stated", headers: ["Name", "Sizes", "Lengths sold", "Source"], rows: (s?.materials ?? []).map((m) => [print(m.id), print([m.sizes.join(", "), m.roles?.join(", ").replace(/_/g, " ")].filter(Boolean).join(": ")), [...m.stockIn].sort((a, b) => a - b).map((x) => len(x * 25.4)).join(", "), print(m.spare ? `${m.source}. ${m.spare.percent}% spare: ${m.spare.source}` : m.source)]) },
      { title: "Open items", headers: ["Severity", "Item"], rows: read.findings.length ? read.findings.slice(0, 20).map((f) => [f.severity, print(f.message)]) : [["-", "none"]] },
    ],
    result: { key: "bf", label: "To buy, nominal board feet (a list to order from, not a design)" },
  };
}
export const LUMBER_ORDER_SHEET: CalcSheetTemplateRow = { id: LUMBER_ORDER_SHEET_ID, label: "Lumber order and cutting plan", discipline: "structure", subjectKinds: ["component"], build: (model, request) => lumberOrderSheet(model, request) };
export const LUMBER_ORDER_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: LUMBER_ORDER_SHEET_ID,
  collect(elements, id, out) {
    const el = elements[id];
    if (!el || !isLumberOrder(el)) return false;
    for (const dep of lumberOrderOf(elements, el)?.dependsOn ?? []) { const other = elements[dep]; if (other) out.add(other.id); }
    return true;
  },
  couldRead: (elements, id, candidate) => isLumberOrder(elements[id]) && ["wall", "slab", "architecture.roof", "beam", "column", "component", "part", "opening", "determination"].includes(candidate.kind),
};

export const LUMBER_ORDER_RULE_ID = "struct.lumber_order_open";
export const lumberOrderRule = (pack: string): RuleDef => ({
  id: LUMBER_ORDER_RULE_ID, version: 1, pack, severity: "warning",
  title: "Lumber order that leaves framing out: no wood stated, longer than any length sold, framing in error, or bought twice",
  scope: "element", kinds: ["component"], reads: ["wall", "opening", "slab", "architecture.roof", "beam", "column", "component", "part", "part_type", "determination"],
  dependencyIds: (model, el) => lumberOrderOf(model.elements, el, unitSystemOf(model))?.dependsOn ?? [],
  limits: `Counts the framing sets' own members. Not covered: ${LUMBER_ORDER_NOT_COVERED}`,
  run(ctx: RuleContext, el) {
    if (!isLumberOrder(el)) return;
    const elements = ctx.model.elements;
    const home = el.kind === "component" && el.placement?.kind === "point" ? el.placement : null;
    for (const f of lumberOrderOf(elements, el, unitSystemOf(ctx.model))?.findings ?? []) {
      if (f.severity === "info") continue;
      ctx.emit({
        rule: LUMBER_ORDER_RULE_ID, severity: "warning", subject: `${f.code}:${f.message}`, message: f.message.slice(0, 160), elementIds: [...new Set(f.ids)].filter((id) => elements[id]),
        at: { level: home?.levelId ?? "", x_ft: (home?.position.x ?? 0) / 304.8, y_ft: (home?.position.y ?? 0) / 304.8, z_ft: 0 },
        fix: { tool: "bim_run_script", hint: "Read it with structural.lumberOrderOf, then state what is missing with structural.lumberOrder" },
      });
    }
  },
});
