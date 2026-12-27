// SPDX-License-Identifier: Apache-2.0
import { isCodeRecordOf } from "../code-record";
import { fineLengthText, unitSystemOf, type ModelState, type UnitSystem } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef } from "@permitzip/bim-pack/runtime";
import { printableCalcText as print } from "../calc-words";
import { framingSetsOf, isWoodOrderSubject } from "../wood-order/wood-order";
import { framingCutsOf, type FramingCutsRead } from "./framing-cuts";

/** What each service cuts in the framing, on a sheet: for one framing set, or for the house a fire blocking set lists. */
export const FRAMING_CUTS_SHEET_ID = "struct.framing_cuts_schedule";
const STATUS = { over: "OVER", review: "REVIEW", not_covered: "NOT COVERED", not_checked: "NOT CHECKED", ok: "OK" } as const;
type Elements = ModelState["elements"];
const reads = (elements: Elements, id: string, units?: UnitSystem): FramingCutsRead[] => {
  const el = elements[id];
  return el ? framingSetsOf(elements, el).flatMap((s) => { const set = elements[s]; const r = set ? framingCutsOf(elements, set, units) : null; return r ? [r] : []; }) : [];
};
export function framingCutsSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  if (!isWoodOrderSubject(el)) return { refused: "Pick a wood framing set, or a house's fire blocking set, for this block." };
  const units = unitSystemOf(model);
  const all = reads(model.elements, el.id, units);
  const groups = all.flatMap((r) => r.groups);
  const record = all[0]?.record;
  const over = groups.filter((g) => g.status === "over").length;
  const name = (id: string) => { const s = model.elements[id]; return s && "name" in s && typeof s.name === "string" ? s.name : id; };
  return {
    template: FRAMING_CUTS_SHEET_ID, title: `Services through wood framing: ${groups.length} runs, ${over} OVER`,
    inputs: [{ key: "over", label: "Runs past the limits", unit: "1", bind: { from: "typed", value: over }, basis: "each straight run through the framing, below" }], lookups: [], steps: [], checks: [],
    citations: [{ section: "Basis", note: record?.ok ? `IRC ${record.record.edition} R602.6, R502.8, R802.7 and P2603.2.1. The hole is taken as the run's outside size. Flexible runs, tie straps and truss parts are not in it.` : `Not judged: ${record?.reason ?? "no framing is read"}` }],
    sections: [
      { title: "Runs and the members they cut", headers: ["System", "Result", "Members", "Worst cut", "Why"], rows: groups.map((g) => { const c = g.cuts[0]; return [print(name(g.systemId)), STATUS[g.status], c ? print(`${g.cuts.length} x ${c.size} ${c.role.replace(/_/g, " ")}`) : "", c ? fineLengthText(c.cutMm, units) : "", c ? print(`${c.why}${c.clause ? ` (${c.clause})` : ""}`) : ""]; }) },
      ...(groups.some((g) => g.options.length) ? [{ title: "What can be done, and whose it is", headers: ["System", "Owner", "Option"], rows: groups.flatMap((g) => g.options.map((o) => [print(name(g.systemId)), o.owner === "trade" ? "Trade" : "Structural", print(o.text)])) }] : []),
    ],
    result: { key: "over", label: "Runs past the limits" },
  };
}
export const FRAMING_CUTS_SHEET: CalcSheetTemplateRow = { id: FRAMING_CUTS_SHEET_ID, label: "Services through wood framing: what each cuts, the limit and the options", discipline: "structure", subjectKinds: ["component"], build: (model, request) => framingCutsSheetSpec(model, request) };
export const FRAMING_CUTS_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: FRAMING_CUTS_SHEET_ID,
  collect(elements, id, out) {
    if (!isWoodOrderSubject(elements[id])) return false;
    for (const r of reads(elements, id)) for (const dep of [...r.dependsOn, ...r.groups.flatMap((g) => [g.runId, g.systemId])]) { const d = elements[dep]; if (d) out.add(d.id); }
    return true;
  },
  couldRead: (elements, id, candidate) => isWoodOrderSubject(elements[id]) && (candidate.kind === "determination" ? isCodeRecordOf(candidate, "irc") : ["wall", "slab", "beam", "architecture.roof", "component", "opening", "run_segment", "system"].includes(candidate.kind)),
};
