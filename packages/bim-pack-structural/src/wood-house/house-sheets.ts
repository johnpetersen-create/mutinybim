// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, type ModelState, type UnitSystem } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef } from "@permitzip/bim-pack/runtime";
import { printableCalcText as print } from "../calc-words";
import { houseSetsOf, isHouseSubject, type Elements } from "./house-scope";
import { HOUSE_NOT_COVERED, HOUSE_STAGE_LABELS, HOUSE_STATE_LABELS, HOUSE_STATES, woodHouseStatus } from "./house-status";
import { TAKEOFF_GROUP_LABELS, TAKEOFF_NOT_COVERED, woodTakeoffOf, type TakeoffLine } from "./house-takeoff";

export const WOOD_HOUSE_STATUS_SHEET_ID = "struct.wood_house_status";
export const WOOD_TAKEOFF_SHEET_ID = "struct.wood_takeoff";
const REFUSED = "Pick a lumber order, a gravity load transfer, a fire blocking set or a wood framing set for this block.";
/** A row's reasons are cut to this many, and says how many are left: the kit gives them all. */
const REASONS = 2;

const quantity = (l: TakeoffLine, units: UnitSystem): readonly [string, string] =>
  l.unit === "mm" ? (units === "metric" ? [(l.quantity / 1000).toFixed(1), "m"] : [Math.ceil(l.quantity / 304.8 - 1e-6).toString(), "ft"]) : l.unit === "mm2" ? (units === "metric" ? [(l.quantity / 1e6).toFixed(1), "m2"] : [(l.quantity / 92903.04).toFixed(0), "sq ft"]) : [Math.round(l.quantity).toString(), l.unit];

export function woodHouseStatusSheet(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  if (!isHouseSubject(el)) return { refused: REFUSED };
  const s = woodHouseStatus(model.elements, houseSetsOf(model.elements, el), unitSystemOf(model));
  const done = s.rows.filter((r) => r.state === "pass").length;
  return {
    template: WOOD_HOUSE_STATUS_SHEET_ID,
    title: `Wood structure status: ${HOUSE_STATE_LABELS[s.state]}`,
    inputs: [{ key: "done", label: "Rows that pass", unit: "1", bind: { from: "typed", value: done }, basis: `of ${s.rows.length}` }], lookups: [], steps: [], checks: [],
    citations: [
      { section: "How it is read", note: "Each state is read from the set or check that owns it, on the model as it is now. The worst state counts for the house." },
      { section: "Pass", note: "Every check made is within its limit. A pass is not an approval." },
      { section: "Not covered", note: HOUSE_NOT_COVERED },
    ],
    sections: [
      { title: "Count", headers: HOUSE_STATES.map((k) => HOUSE_STATE_LABELS[k]), rows: [HOUSE_STATES.map((k) => String(s.rows.filter((r) => r.state === k).length))] },
      { title: "Stages", headers: ["Stage", "Set", "State", "Why"], rows: s.rows.map((r) => [HOUSE_STAGE_LABELS[r.stage], print(r.id ?? "-"), HOUSE_STATE_LABELS[r.state], print(`${r.reasons.slice(0, REASONS).join(" ")}${r.reasons.length > REASONS ? ` And ${r.reasons.length - REASONS} more.` : ""}`)]) },
    ],
    result: { key: "done", label: "Rows that pass (a list of what is done and open, not a design)" },
  };
}

export function woodTakeoffSheet(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  if (!isHouseSubject(el)) return { refused: REFUSED };
  const units = unitSystemOf(model);
  const t = woodTakeoffOf(model.elements, houseSetsOf(model.elements, el), units);
  return {
    template: WOOD_TAKEOFF_SHEET_ID,
    title: `Wood material takeoff: ${t.missing.length ? `${t.missing.length} OPEN ITEMS` : "nothing left open"}`,
    inputs: [{ key: "lines", label: "Lines", unit: "1", bind: { from: "typed", value: t.lines.length }, basis: "counted from the model" }], lookups: [], steps: [], checks: [],
    citations: [
      { section: "How it is counted", note: "From the framing, connector, fire blocking and lumber order sets as they are now. Lumber to buy is the lumber order's plan." },
      { section: "Not covered", note: TAKEOFF_NOT_COVERED },
    ],
    sections: [
      { title: "Quantities", headers: ["Group", "Item", "Qty", "Unit", "What it is"], rows: t.lines.length ? t.lines.map((l) => [TAKEOFF_GROUP_LABELS[l.group], print(l.item), ...quantity(l, units), print(l.basis)]) : [["-", "nothing to count", "-", "-", "-"]] },
      { title: "Not counted, and why", headers: ["Group", "Why"], rows: t.missing.length ? t.missing.map((m) => [TAKEOFF_GROUP_LABELS[m.group], print(m.why)]) : [["-", "none"]] },
    ],
    result: { key: "lines", label: "Lines (a list to check, not an order)" },
  };
}

export const WOOD_HOUSE_STATUS_SHEET: CalcSheetTemplateRow = { id: WOOD_HOUSE_STATUS_SHEET_ID, label: "Wood structure status: every stage of a house, done and open", discipline: "structure", subjectKinds: ["component"], build: (model, request) => woodHouseStatusSheet(model, request) };
export const WOOD_TAKEOFF_SHEET: CalcSheetTemplateRow = { id: WOOD_TAKEOFF_SHEET_ID, label: "Wood material takeoff: lumber, sheathing, connectors, anchors and fire blocking", discipline: "structure", subjectKinds: ["component"], build: (model, request) => woodTakeoffSheet(model, request) };

const READS = ["wall", "slab", "beam", "column", "architecture.roof", "architecture.stair", "ceiling", "component", "opening", "part", "part_type", "determination", "struct.wood_design_record", "run_segment", "run_fitting"];
const dependency = (id: string, read: (elements: Elements, sets: readonly string[]) => { readonly dependsOn: readonly string[] }): BlockDependencyDef => ({
  id,
  // Only this sheet reads the whole house. Any other block about the same set keeps that set's own row.
  collect(elements, subject, out, opts) {
    if (opts?.calc !== id) return false;
    const el = elements[subject];
    if (!isHouseSubject(el)) return false;
    for (const d of read(elements, houseSetsOf(elements, el)).dependsOn) { const e = elements[d]; if (e) out.add(e.id); }
    return true;
  },
  // A set, record or run added later can change a row without being named by one yet.
  couldRead: (elements, subject, candidate, opts) => opts?.calc === id && isHouseSubject(elements[subject]) && READS.includes(candidate.kind),
});
export const WOOD_HOUSE_STATUS_BLOCK_DEPENDENCY = dependency(WOOD_HOUSE_STATUS_SHEET_ID, woodHouseStatus);
export const WOOD_TAKEOFF_BLOCK_DEPENDENCY = dependency(WOOD_TAKEOFF_SHEET_ID, woodTakeoffOf);
