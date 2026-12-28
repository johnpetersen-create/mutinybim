// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import type { BlockDependencyDef } from "@permitzip/bim-pack/runtime";
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { fmt, round } from "../aci-concrete";
import { inUnitSystem, printableCalcText } from "../calc-words";
import { WOOD_BEAM_NOTICE } from "../wood-beam-calc";
import { wallFramingOf } from "../wood-framing/wall-framing-from-model";
import { isWallFraming } from "../wood-framing/wall-framing-settings";
import { floorFramingOf } from "../wood-floor/floor-framing-from-model";
import { isFloorFraming } from "../wood-floor/floor-framing-settings";
import { floorDesignRecordId, readWoodDesignRecord, roofDesignRecordId, woodDesignDependencies, woodDesignRecordId, woodDesignRecords, woodDesignState, type WoodDesignRecord } from "./design-record";
import { designFloorMember, WOOD_FLOOR_MEMBER_NOT_CHECKED, WOOD_FLOOR_MEMBER_REVIEW } from "./floor-member-design";
import { designRoofMember, WOOD_ROOF_MEMBER_NOT_CHECKED, WOOD_ROOF_MEMBER_REVIEW } from "./roof-member-design";
import { roofFramingOf } from "../wood-roof/roof-framing-from-model";
import { isRoofFraming } from "../wood-roof/roof-framing-settings";
import { gravityTransferOf } from "../gravity-transfer/transfer-from-model";
import { isGravityTransfer } from "../gravity-transfer/transfer-settings";
import { isLoadingStandard } from "../governing-loading-standard";
import { pathDesignSheet } from "./path-design-sheet";
import { slopedDesignSheet } from "./sloped-design-sheet";
import { designHeader } from "./header-design";
import { isNdsCodeOfRecord } from "./nds-edition";
import { WOOD_STUD_NOT_CHECKED, woodStud } from "./stud-design";
import { WOOD_DESIGN_REVIEW, WOOD_HEADER_NOT_CHECKED } from "./wood-design-calc";

/**
 * `struct.wood_design` as a live calculation block about a wall framing set.
 * It prints a stored header or stud design: the block's `opening` option names
 * the header's opening; with no `opening` it prints the stud design. The
 * design is run again from its stored input, so the sheet and the record
 * cannot disagree, and the sheet says STALE when the framing has changed
 * since the design was saved. About a floor framing set, the `member` option
 * names the floor member whose stored design to print. About a gravity
 * transfer set, it names the member of the path.
 */

export const WOOD_DESIGN_SHEET_ID = "struct.wood_design";
type Refusal = { readonly refused: string };

export function woodDesignSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | Refusal {
  if (!request.subjectId) return { refused: "Pick a wall, floor or roof framing set for this block." };
  const framing = model.elements[request.subjectId];
  if (framing && isGravityTransfer(framing)) return pathDesignSheet(model, framing, request, WOOD_DESIGN_SHEET_ID);
  if (framing && isFloorFraming(framing)) return floorSheet(model, framing, request);
  if (framing && isRoofFraming(framing)) return roofSheet(model, framing, request);
  if (!framing || !isWallFraming(framing)) return { refused: "Pick a wall, floor or roof framing set for this block." };
  const opening = typeof request.options?.opening === "string" && request.options.opening.trim() ? request.options.opening.trim() : null;
  const units = unitSystemOf(model);
  const recordId = woodDesignRecordId(framing.id, opening);
  const r = woodDesignRecords(model.elements, framing.id).find((x) => x.id === recordId) ?? woodDesignRecords(model.elements, framing.id).find((x) => x.openingId === opening && x.member === (opening ? "header" : "stud"));
  if (!r) return { refused: opening ? `There is no saved header design for opening ${opening} on ${framing.id}. Save one with structural.saveWoodDesign.` : `There is no saved stud design on ${framing.id}. Save one with structural.saveWoodDesign.` };
  const state = woodDesignState(model.elements, r, units);
  const typed = (key: string, label: string, unit: string, value: number, basis: string): CalcSheetInput => ({ key, label, unit, bind: { from: "typed", value: round(value, 3) }, basis: printableCalcText(basis) });
  const wall = wallFramingOf(model.elements, framing, units)?.wallId ?? framing.id;
  const stale = state.stale ? " (STALE design)" : "";
  const statusRows: string[][] = [
    ["Status", `${r.status}${stale}`],
    ...state.reasons.map((x) => ["Stale", printableCalcText(x)]),
    ...(r.member === "header" ? [["Framing uses", state.currentSize ?? "no header"], ["Applied", state.applied === null ? "n/a (no framing size)" : state.applied ? "yes" : "NO: the framing uses another size"]] : []),
    ["Code of Record", printableCalcText(`NDS ${r.codeOfRecord.edition} (${r.codeOfRecord.source})`)],
    ["Saved", `${r.savedAt}, revision ${r.revision}`],
  ];
  const citations = [
    { section: "NDS 3.3, 3.4, 3.5, 3.6, 3.7, 3.10 and Chapter 4 or 8", edition: r.codeOfRecord.edition, note: "allowable stress design, the project's NDS Code of Record" },
    { section: "Not for construction", note: WOOD_DESIGN_REVIEW },
    { section: "Engineer's review", note: WOOD_BEAM_NOTICE },
  ];

  if (r.member === "header") {
    const d = designHeader(r.input);
    if (d.status === "incomplete") return { refused: `The stored header design no longer parses: ${d.missing.slice(0, 3).join("; ")}` };
    const g = r.input;
    const num = (k: string) => (typeof g[k] === "number" ? Number(g[k]) : 0);
    const sel = d.selected;
    const inputs: CalcSheetInput[] = [
      typed("clear_span", "Clear span", "in", num("clear_span_in"), `from the framing of ${wall}`),
      typed("bearing", "Bearing on the jacks, each end", "in", num("bearing_length_in"), "from the framing"),
      typed("max_depth", "Room for the header", "in", num("max_depth_in"), "head to top plates, from the framing"),
      typed("dead", "Dead load", "plf", num("dead_plf"), "stated"),
      typed("live", "Live load", "plf", num("live_plf"), `stated, CD ${fmt(num("load_duration_factor"))}`),
      ...(sel?.governing ? [typed("max_utilisation", "Largest demand / limit, selected size", "1", sel.governing.utilisation, `governs: ${sel.governing.label}`)] : []),
      typed("rejected", "Sizes left out or over a limit", "1", d.candidates.filter((c) => c.outcome !== "passes").length, "see the candidate table"),
    ];
    return {
      template: WOOD_DESIGN_SHEET_ID,
      title: `Header design ${d.mark}: ${sel ? sel.size.label : "NO SIZE PASSES"}${stale}`,
      inputs, lookups: [], steps: [], checks: [],
      citations: [...citations, { section: "Design values", note: printableCalcText(d.sources.join("; ")) }, { section: "Not checked", note: WOOD_HEADER_NOT_CHECKED.replace(/^Not checked: /, "") }],
      sections: [
        { title: `Design status: ${r.status}${stale}`, headers: ["Item", "Value"], rows: statusRows },
        { title: "Candidate sizes, shallowest first", headers: ["Size", "Outcome", "D/C", "Why"], rows: d.candidates.map((c) => [c.size.label, c.outcome.toUpperCase(), c.governing ? fmt(c.governing.utilisation, 3) : "-", printableCalcText(c.reason)]) },
        ...(sel ? [{ title: `Checks of ${sel.size.label}`, headers: ["Check", "Demand vs limit", "D/C", "NDS"], rows: sel.checks.map((c) => [c.label, printableCalcText(c.words), fmt(c.utilisation, 3), c.clauses]) }] : []),
      ],
      result: sel?.governing
        ? { key: "max_utilisation", label: "Largest demand / limit of the selected size (within the limits listed)" }
        : { key: "rejected", label: "Sizes rejected (NO SIZE PASSES: the header is not designed)" },
    };
  }

  const s = woodStud(r.input);
  if (!s.ok) return { refused: `The stored stud design no longer parses: ${s.missing.slice(0, 3).join("; ")}` };
  const st = s.result;
  const worst = st.checks.reduce((a, c) => (c.utilisation > a.utilisation ? c : a));
  const load = typeof r.input.dead_lbf === "number" && typeof r.input.live_lbf === "number" ? r.input.dead_lbf + r.input.live_lbf : 0;
  return {
    template: WOOD_DESIGN_SHEET_ID,
    title: `Stud design ${st.mark}: ${st.size.label}${stale}`,
    inputs: [
      typed("length", "Stud length between plates", "in", typeof r.input.length_in === "number" ? r.input.length_in : 0, `from the framing of ${wall}`),
      typed("load", "Axial load, dead + live", "lbf", load, "stated"),
      typed("slenderness", "le/d", "1", st.slenderness, st.axis === "weak" ? "weak axis" : "strong axis"),
      typed("cp", "Column stability factor CP", "1", st.compression.cp, "NDS Eq. 3.7-1"),
      typed("max_utilisation", "Largest demand / limit", "1", worst.utilisation, `governs: ${worst.label}`),
    ],
    lookups: [], steps: [], checks: [],
    citations: [...citations, { section: "Design values", note: printableCalcText(`${st.source}; plates: ${st.plateSource}`) }, { section: "Not checked", note: WOOD_STUD_NOT_CHECKED.replace(/^Not checked: /, "") }],
    sections: [
      { title: `Design status: ${r.status}${stale}`, headers: ["Item", "Value"], rows: statusRows },
      { title: `NDS ${r.codeOfRecord.edition} checks`, headers: ["Check", "Demand vs limit", "D/C", "", "NDS"], rows: st.checks.map((c) => [c.label, printableCalcText(c.words), fmt(c.utilisation, 3), c.utilisation <= 1 + 1e-9 ? "WITHIN" : "OVER", c.cite.map((x) => x.clause).join(", ")]) },
    ],
    result: { key: "max_utilisation", label: worst.utilisation <= 1 + 1e-9 ? "Largest demand / limit (within the limits listed)" : "Largest demand / limit (OVER: a listed check exceeds its limit)" },
  };
}

/** A floor member's stored design (struct.wood_floor_member), run again from its input. */
function floorSheet(model: ModelState, framing: BimElement, request: CalcSheetBuildRequest): CalcSheetSpec | Refusal {
  const framingId = framing.id;
  const key = typeof request.options?.member === "string" ? request.options.member.trim() : "";
  if (!key) return { refused: `Name the floor member whose design to print: options.member, a key from structural.floorFraming.` };
  const id = floorDesignRecordId(framingId, key);
  const r: WoodDesignRecord | undefined = woodDesignRecords(model.elements, framingId).find((x) => x.id === id);
  if (!r) return { refused: `There is no saved design for floor member ${key} on ${framingId}. Save one with structural.saveWoodDesign.` };
  const state = woodDesignState(model.elements, r, unitSystemOf(model));
  const d = designFloorMember(r.input);
  if (!d.ok) return { refused: `The stored floor member design no longer runs: ${d.missing.slice(0, 3).join("; ")}` };
  const stale = state.stale ? " (STALE design)" : "";
  const num = (k: string) => (typeof r.input[k] === "number" ? Number(r.input[k]) : 0);
  const value = (k: string) => d.output.values.find((x) => x.key === k)?.value;
  const typed = (k: string, label: string, unit: string, v: number, basis: string): CalcSheetInput => ({ key: k, label, unit, bind: { from: "typed", value: round(v, 3) }, basis: printableCalcText(basis) });
  const util = typeof value("max_utilisation") === "number" ? Number(value("max_utilisation")) : 0;
  const governing = typeof value("governing") === "string" ? String(value("governing")) : "-";
  const role = String(r.input.role ?? "member").replace("_", " ");
  const floor = floorFramingOf(model.elements, framing)?.floorId ?? framingId;
  return {
    template: WOOD_DESIGN_SHEET_ID,
    title: `Floor ${role} ${key}: ${typeof r.input.product === "string" ? `${printableCalcText(r.input.product)}, ` : ""}${inUnitSystem(`${d.beam.plies} x ${d.beam.thickness_in} x ${d.beam.depth_in} in.`, unitSystemOf(model))}${stale}`,
    inputs: [
      typed("span", "Span, bearing centre to centre", "ft", num("span_ft"), `from the framing of ${floor}`),
      typed("bearing", "Bearing length", "in", num("bearing_length_in"), typeof r.input.stated_bearing_at === "string" ? `the shortest; the engineer states it at ${r.input.stated_bearing_at}` : "the shorter seat, from the framing"),
      typed("dead", "Dead load", "plf", num("dead_plf"), printableCalcText(`stated: ${String(r.input.load_source ?? "")}`)),
      typed("live", "Live load", "plf", num("live_plf"), "stated"),
      typed("max_utilisation", "Largest demand / limit", "1", util, `governs: ${governing}`),
    ],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: r.input.product_kind === "i_joist" ? "NDS Chapter 7 and 3.5" : `NDS 3.3, 3.4, 3.5, 3.10 and Chapter ${r.input.material === "glued_laminated_timber" ? "5" : r.input.material === "sawn_lumber" ? "4" : "8"}`, edition: r.codeOfRecord.edition, note: "allowable stress design, the project's NDS Code of Record" },
      { section: "Not for construction", note: WOOD_FLOOR_MEMBER_REVIEW },
      { section: "Engineer's review", note: WOOD_BEAM_NOTICE },
      { section: "Design values", note: printableCalcText(String(r.input.design_value_source ?? "not stated")) },
      { section: "Not checked", note: WOOD_FLOOR_MEMBER_NOT_CHECKED.replace(/^Not checked: /, "") },
    ],
    sections: [
      {
        title: `Design status: ${r.status}${stale}`, headers: ["Item", "Value"],
        rows: [["Status", `${r.status}${stale}`], ...state.reasons.map((x) => ["Stale", printableCalcText(x)]), ["Code of Record", printableCalcText(`NDS ${r.codeOfRecord.edition} (${r.codeOfRecord.source})`)], ["Saved", `${r.savedAt}, revision ${r.revision}`]],
      },
      { title: "Steps", headers: ["Step", "Working"], rows: d.output.steps.slice(0, 40).map((x) => [printableCalcText(x.label), printableCalcText(inUnitSystem(x.detail, unitSystemOf(model)))]) },
    ],
    result: { key: "max_utilisation", label: util <= 1 + 1e-9 ? "Largest demand / limit (within the limits listed)" : "Largest demand / limit (OVER: a listed check exceeds its limit)" },
  };
}

/** A roof member's stored design (struct.wood_roof_member), run again from its input. */
function roofSheet(model: ModelState, framing: BimElement, request: CalcSheetBuildRequest): CalcSheetSpec | Refusal {
  const framingId = framing.id;
  const key = typeof request.options?.member === "string" ? request.options.member.trim() : "";
  if (!key) return { refused: `Name the roof member whose design to print: options.member, a key from structural.roofFraming.` };
  const r: WoodDesignRecord | undefined = woodDesignRecords(model.elements, framingId).find((x) => x.id === roofDesignRecordId(framingId, key));
  if (!r || request.options?.check === "sloped") return slopedDesignSheet(model, framing, key, WOOD_DESIGN_SHEET_ID);
  const state = woodDesignState(model.elements, r, unitSystemOf(model));
  const d = designRoofMember(r.input);
  if (!d.ok) return { refused: `The stored roof member design no longer runs: ${d.missing.slice(0, 3).join("; ")}` };
  const stale = state.stale ? " (STALE design)" : "";
  const value = (k: string) => d.output.values.find((x) => x.key === k)?.value;
  const typed = (k: string, label: string, unit: string, v: number, basis: string): CalcSheetInput => ({ key: k, label, unit, bind: { from: "typed", value: round(v, 3) }, basis: printableCalcText(basis) });
  const util = typeof value("max_utilisation") === "number" ? Number(value("max_utilisation")) : 0;
  const governing = typeof value("governing") === "string" ? String(value("governing")) : "-";
  const roof = roofFramingOf(model.elements, framing)?.roofId ?? framingId;
  const basis = d.loadBasis === "horizontal" ? "per foot of horizontal projection" : "per foot along the slope";
  return {
    template: WOOD_DESIGN_SHEET_ID,
    title: `Roof ${d.role.replace("_", " ")} ${key}: ${inUnitSystem(`${d.beam.plies} x ${d.beam.thickness_in} x ${d.beam.depth_in} in.`, unitSystemOf(model))} at ${round(d.conversion.slope * 12, 2)}/12${stale}`,
    inputs: [
      typed("span_h", "Horizontal span, bearing centre to centre", "ft", d.stated.horizontalSpanFt, `from the framing of ${roof}`),
      typed("slope", "Slope (rise over run)", "1", d.conversion.slope, "from the roof's plane"),
      typed("span", "Span along the slope", "ft", d.conversion.spanFt, "horizontal span / cos(slope)"),
      typed("seat", "Level seat", "in", d.stated.seatIn, d.statedBearingAt ? printableCalcText(`the shortest; the engineer states it at ${d.statedBearingAt}`) : "the shorter seat, from the framing"),
      typed("dead", "Dead load", "plf", d.stated.deadPlf, printableCalcText(`stated ${basis}: ${d.loadSource}`)),
      typed("live", "Roof live or snow load", "plf", d.stated.livePlf, `stated ${basis}`),
      typed("max_utilisation", "Largest demand / limit", "1", util, `governs: ${governing}`),
    ],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "NDS 3.3, 3.4, 3.5, 3.10 and Chapter 4", edition: r.codeOfRecord.edition, note: "allowable stress design, the project's NDS Code of Record" },
      { section: "Not for construction", note: WOOD_ROOF_MEMBER_REVIEW },
      { section: "Engineer's review", note: WOOD_BEAM_NOTICE },
      { section: "Design values", note: printableCalcText(String(r.input.design_value_source ?? "not stated")) },
      { section: "Not checked", note: WOOD_ROOF_MEMBER_NOT_CHECKED.replace(/^Not checked: /, "") },
    ],
    sections: [
      {
        title: `Design status: ${r.status}${stale}`, headers: ["Item", "Value"],
        rows: [["Status", `${r.status}${stale}`], ...state.reasons.map((x) => ["Stale", printableCalcText(x)]), ["Code of Record", printableCalcText(`NDS ${r.codeOfRecord.edition} (${r.codeOfRecord.source})`)], ["Saved", `${r.savedAt}, revision ${r.revision}`]],
      },
      { title: "Steps", headers: ["Step", "Working"], rows: d.output.steps.slice(0, 40).map((x) => [printableCalcText(x.label), printableCalcText(inUnitSystem(x.detail, unitSystemOf(model)))]) },
    ],
    result: { key: "max_utilisation", label: util <= 1 + 1e-9 ? "Largest demand / limit (within the limits listed)" : "Largest demand / limit (OVER: a listed check exceeds its limit)" },
  };
}

export const WOOD_DESIGN_SHEET: CalcSheetTemplateRow = {
  id: WOOD_DESIGN_SHEET_ID,
  label: "Wood header, stud, floor, roof or load path member design (NDS)",
  discipline: "structure",
  subjectKinds: ["component"],
  build: (model, request) => woodDesignSheetSpec(model, request),
};

const designed = (el: BimElement): boolean => isWallFraming(el) || isFloorFraming(el) || isRoofFraming(el) || isGravityTransfer(el);

/** A block about a framing set's design also depends on what the framing reads, the design records, and the NDS Code of Record they ran under and the project has now (its STALE wording). */
export const WOOD_DESIGN_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: "struct.wood_design",
  collect(elements, id, out) {
    const el = elements[id];
    if (!el || !designed(el)) return false;
    out.add(el.id);
    for (const dep of (isGravityTransfer(el) ? gravityTransferOf(elements, el)?.dependsOn : isFloorFraming(el) ? floorFramingOf(elements, el)?.dependsOn : isRoofFraming(el) ? roofFramingOf(elements, el)?.dependsOn : wallFramingOf(elements, el)?.dependsOn) ?? []) if (elements[dep]) out.add(elements[dep].id);
    for (const dep of woodDesignDependencies({ elements }, el.id)) { const e = elements[dep]; if (e) out.add(e.id); }
    return true;
  },
  // An NDS record or a design of this set saved after the sheet was drawn.
  couldRead(elements, id, candidate) {
    const el = elements[id];
    return !!el && designed(el) && ((isGravityTransfer(el) && isLoadingStandard(candidate)) || isNdsCodeOfRecord(candidate) || readWoodDesignRecord(candidate)?.framingId === el.id);
  },
};
