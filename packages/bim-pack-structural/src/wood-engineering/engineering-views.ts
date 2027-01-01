// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, type ClassSolidsRow, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef, RuleContext, RuleDef } from "@permitzip/bim-pack/runtime";
import { metricText, measure, printableCalcText as print } from "../calc-words";
import { ENGINEERING_CALCS, ENGINEERING_KINDS, isWoodEngineering, trussResultOf, WOOD_ENGINEERING_CLASS, woodEngineeringOf, type WoodEngineeringRead } from "./engineering-record";
import type { WoodTrussFabricationResult } from "./truss-fabrication";

export const WOOD_ENGINEERING_SHEET_ID = "struct.wood_engineering_check";
/** Nothing stands in the building for a check. */
export const WOOD_ENGINEERING_BODY: ClassSolidsRow = { classId: WOOD_ENGINEERING_CLASS, label: "Wood engineering check", solids: () => [] };

const STANDING = { passes: "EVERY CHECK WITHIN ITS LIMIT", fails: "FAILS", incomplete: "INCOMPLETE", refused: "NOT WORKED OUT" } as const;
const percent = (v: unknown) => (typeof v === "number" ? `${Math.round(v * 100)}%` : "-");


const clauses = (r: WoodEngineeringRead, key: string) => [...new Set((r.output?.values.find((v) => v.key === key)?.cite ?? []).map((c) => `${c.code} ${c.clause}`))].join("; ");

/** Each check once: how it was worked out, its share of the limit, and the clause. */
function checkRows(r: WoodEngineeringRead): string[][] {
  const steps = new Map(r.output?.steps.map((s) => [s.label, s] as const));
  return (r.output?.values ?? []).filter((v) => v.key.startsWith("utilisation_")).map((v) => {
    const label = v.label.replace(/: demand ÷ limit$/, "");
    return [print(label), print(steps.get(label)?.detail ?? "-"), percent(v.value), typeof v.value === "number" && v.value > 1 ? "OVER" : "OK", print([...new Set(v.cite.map((c) => (c.source === "code" ? `${c.code} ${c.clause ?? ""}`.trim() : c.code)))].join("; "))];
  });
}
export function woodEngineeringSheet(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  const r = el ? woodEngineeringOf(model.elements, el, unitSystemOf(model)) : null;
  if (!r) return { refused: "Pick a wood engineering check for this block." };
  const metric = unitSystemOf(model) === "metric";
  const lb = (v: number) => metric ? metricText(measure(v, "lb")) : `${Math.round(v).toLocaleString("en-US")} lb`;
  const length = (v: unknown) => typeof v !== "number" ? "-" : metric ? metricText(measure(v, "in")) : `${v} in`;
  const cut = (v: unknown) => metric ? length(v) : String(v);
  const kind = r.record?.kind;
  const truss = trussResultOf(r);
  const fabrication = kind === "truss_fabrication" ? r.output?.detail as WoodTrussFabricationResult | null | undefined : null;
  const checks = checkRows(r);
  const barred = r.notPermitted;
  const shown = checks.sort((a, b) => Number.parseInt(b[2] ?? "0", 10) - Number.parseInt(a[2] ?? "0", 10)).slice(0, 40);
  const notes = [...new Set((r.output?.issues ?? []).filter((i) => i.severity !== "error").map((i) => i.message))];
  const cuts = kind === "cut_section" && Array.isArray(r.input.cuts) ? (r.input.cuts as Record<string, unknown>[]) : [];
  return {
    template: WOOD_ENGINEERING_SHEET_ID, title: print(`${r.record?.name ?? el?.id}: ${STANDING[r.status]}${r.stale ? ", CHANGED SINCE SAVED" : ""}`),
    inputs: [{ key: "worst", label: barred ? "Greatest demand / limit, but a cut is not permitted" : "Greatest demand / limit", unit: "1", bind: { from: "typed", value: r.utilisation === null ? 0 : Math.round(r.utilisation * 1000) / 1000 }, basis: print([barred && `NOT PERMITTED: ${barred}`, r.utilisation === null ? "not worked out" : r.governing ?? ""].filter(Boolean).join(". ")) }], lookups: [], steps: [], checks: [],
    citations: [
      { section: kind ? ENGINEERING_CALCS[kind] : "-", note: kind ? `${ENGINEERING_KINDS[kind]}. Run again each time this sheet is drawn, on what is stated and what the model has.` : "Nothing stored can be read." },
      ...notes.slice(0, 6).map((n, k) => ({ section: `Note ${k + 1}`, note: print(n) })),
      { section: "Not for construction", note: "Compare the loads, every stated value and each result with the project's own calculations before relying on it." },
    ],
    sections: [
      { title: "Basis", headers: ["Item", "Value"], rows: [
        ["Subject", print(r.record?.member ? `${r.record.member.key} in ${r.record.member.framing}, ${r.input.plies && r.input.plies !== 1 ? `${String(r.input.plies)}-` : ""}${String(r.input.nominal ?? "-")}, ${length(r.input.length_in)} long` : r.record?.name ?? "-")],
        ["Revision saved", print(r.record?.revision ?? "-")], ["Result", STANDING[r.status]], ["Standing", r.stale ? "CHANGED SINCE SAVED: the answer here is today's" : "as saved"],
        ["Loads", print(typeof r.stated.load_source === "string" ? r.stated.load_source : Array.isArray(r.stated.loads) ? [...new Set((r.stated.loads as { source?: string }[]).map((l) => l.source).filter(Boolean))].join("; ") || "-" : "-")],
      ] },
      ...(cuts.length ? [{ title: "Cuts", headers: ["Cut", "Kind", metric ? "At" : "At, in", metric ? "Takes" : "Takes, in", metric ? "Along" : "Along, in", "IRC limit"], rows: cuts.slice(0, 20).map((c) => [print(String(c.id)), c.kind === "hole" ? "hole" : `${String(c.edge)} notch, ${String(c.place)}`, cut(c.at_in), cut(c.height_in ?? c.depth_in), cut(c.length_in), String(c.prescriptive ?? "-").replace("_", " ")]) }] : []),
      { title: checks.length > shown.length ? `Checks, the ${shown.length} greatest of ${checks.length}` : "Checks", headers: ["Check", "Worked out", "Share of limit", "Status", "By"], rows: barred ? [["What may be cut", print(barred), "-", "BARRED", print(clauses(r, "not_permitted"))], ...shown] : shown.length ? shown : [["-", "nothing was worked out", "-", "-", "-"]] },
      ...(truss ? [
        { title: "Truss members", headers: ["Member", "Size", "Pull", "Push", metric ? "Moment" : "Moment, lb-ft"], rows: truss.members.slice(0, 40).map((m) => [print(m.label), print(m.size), lb(m.tensionLb), lb(m.compressionLb), metric ? metricText(measure(m.momentLbIn / 12_000, "kip·ft")) : String(Math.round(m.momentLbIn / 12))]) },
        { title: "Reactions by load case, unfactored (down positive)", headers: ["Load set", "Joint", "Case", "Down", "Sideways"], rows: truss.reactions.slice(0, 40).map((x) => [print(x.set), x.joint, x.case, lb(x.downLb), Math.abs(x.rightLb) > 0.5 ? lb(x.rightLb) : "-"]) },
        { title: "Greatest at each support, combined", headers: ["Joint", "Down", "Up", "Sideways"], rows: truss.supports.map((x) => [x.joint, lb(x.downLb), lb(x.upLb), lb(x.sidewaysLb)]) },
        ...(truss.restraints.length ? [{ title: "Held sideways by bracing, designed apart", headers: ["Member", "Rows", "No further apart than", "Push in the member", "Force on each row"], rows: truss.restraints.slice(0, 40).map((x) => [print(x.member), String(x.rows), length(x.unbracedIn), lb(x.compressionLb), x.forceLb === null ? "not stated" : lb(x.forceLb)]) }] : []),
      ] : []),
      ...(fabrication ? [
        { title: "Fabrication handoff", headers: ["Item", "Value"], rows: [
          ["Input digest, first 16", fabrication.basisDigest.slice(7, 23)],
          ["Basis", "Cuts and plates as stated; external design record required"],
        ] },
        { title: "Straight member cuts", headers: ["Member", "Size", "Stock length", "Start angle", "End angle"], rows: fabrication.cuts.slice(0, 40).map((c) => [
          print(c.member), print(c.size), length(c.stockLengthIn), String(c.startAngleDeg), String(c.endAngleDeg),
        ]) },
        ...(fabrication.bracing.length ? [{ title: "Bracing the lumber check counts on, put on where the truss stands", headers: ["Member", "Between", "Rows", "No further apart than", "From the member's first joint", "Force on each row"], rows: fabrication.bracing.slice(0, 40).map((b) => [print(b.member), `${print(b.from)} and ${print(b.to)}`, String(b.rows), length(b.atMostIn), b.atIn.map((x) => length(x)).join(", "), b.forceLb === null ? "not stated" : lb(b.forceLb)]) }] : []),
        { title: "Plate placement", headers: ["Joint", "Face", "Product", "Width", "Height"], rows: fabrication.plates.slice(0, 40).map((p) => [
          print(p.joint), p.face, print(p.product), length(p.width_in), length(p.height_in),
        ]) },
      ] : []),
      { title: "Open items", headers: ["Severity", "Item"], rows: [...r.findings.map((f) => [f.severity, print(f.message)]), ...(r.output?.issues ?? []).filter((i) => i.severity === "error" && !(barred && barred.split("; ").some((b) => i.message.endsWith(b)))).slice(0, 12).map((i) => ["open", print(i.message)])].concat(r.findings.length || r.output?.issues.some((i) => i.severity === "error") ? [] : [["-", "none"]]) },
    ],
    result: { key: "worst", label: barred ? "NOT PERMITTED AS CUT, whatever the strength. Greatest demand / limit of the checks" : "Greatest demand / limit (a design aid)" },
  };
}
export const WOOD_ENGINEERING_SHEET: CalcSheetTemplateRow = { id: WOOD_ENGINEERING_SHEET_ID, label: "Wood engineering check: member at a cut, fastener group or truss analysis", discipline: "structure", subjectKinds: ["component"], build: (model, request) => woodEngineeringSheet(model, request) };

const READS = ["component", "determination", "part_type", "part", "run_segment", "run_fitting", "wall", "slab", "beam", "architecture.roof", "opening"];
export const WOOD_ENGINEERING_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: WOOD_ENGINEERING_SHEET_ID,
  collect(elements, id, out) {
    const el = elements[id];
    if (!el || !isWoodEngineering(el)) return false;
    for (const d of woodEngineeringOf(elements, el)?.dependsOn ?? []) { const e = elements[d]; if (e) out.add(e.id); }
    return true;
  },
  couldRead: (elements, id, candidate) => isWoodEngineering(elements[id]) && READS.includes(candidate.kind),
};

export const WOOD_ENGINEERING_RULE_ID = "struct.wood_engineering_review";
export const woodEngineeringRule = (pack: string): RuleDef => ({
  id: WOOD_ENGINEERING_RULE_ID, version: 1, pack, severity: "error",
  title: "A saved wood engineering check that fails, is incomplete, or no longer matches what it was worked out from",
  scope: "element", kinds: ["component"], reads: READS as RuleDef["reads"],
  dependencyIds: (model, el) => woodEngineeringOf(model.elements, el, unitSystemOf(model))?.dependsOn ?? [],
  limits: "Runs each saved check again on what is stated and what the model has now. It says nothing of a member, joint or truss no check is saved for.",
  run(ctx: RuleContext, el) {
    if (!isWoodEngineering(el)) return;
    const { elements } = ctx.model;
    const home = el.kind === "component" && el.placement?.kind === "point" ? el.placement : null;
    for (const f of woodEngineeringOf(elements, el, unitSystemOf(ctx.model))?.findings ?? []) {
      ctx.emit({
        rule: WOOD_ENGINEERING_RULE_ID, severity: f.severity, subject: f.code === "reactions" ? `${f.code}:${f.ids[1] ?? ""}` : f.code, message: f.message.slice(0, 160), elementIds: [...new Set(f.ids)].filter((id) => elements[id]),
        at: { level: home?.levelId ?? "", x_ft: (home?.position.x ?? 0) / 304.8, y_ft: (home?.position.y ?? 0) / 304.8, z_ft: 0 },
        fix: { tool: "bim_run_script", hint: "Read it with structural.woodEngineeringOf; change the design, or save it again with structural.woodEngineering" },
      });
    }
  },
});
