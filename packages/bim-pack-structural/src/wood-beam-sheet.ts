// SPDX-License-Identifier: Apache-2.0
import { isSteelJoist } from "./steel-joist";
import { memberSectionOutline, statedBeamDimensions, unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import type { BlockDependencyDef } from "@permitzip/bim-pack/runtime";
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { fmt, passes, round } from "./aci-concrete";
import { printableCalcText } from "./calc-words";
import { memberSectionOf } from "./frame";
import { WOOD_BEAM_CALC_ID, woodBeamInputSchema } from "./wood-beam";
import { WOOD_BEAM_NOTICE, WOOD_BEAM_NOT_CHECKED, runWoodBeam } from "./wood-beam-calc";

/**
 * `struct.wood_beam` as a live calculation block. The options are the calc's
 * own inputs. A block's options are flat, so one point load is written
 * `point_dead_lbf`, `point_live_lbf`, `point_at_ft` and `point_label`, and the
 * NDS Code of Record `nds_edition` and `nds_source`. When
 * the block names a beam, the span, the size and the mark come from it.
 */

const MM_PER_FT = 304.8;
const MM_PER_IN = 25.4;

type Refusal = { readonly refused: string };
type Options = Record<string, unknown>;

/** What a modeled beam says about itself, or why this check can't use it. */
function fromBeam(model: ModelState, el: BimElement | undefined, plies: number): Options | Refusal {
  if (el?.kind !== "beam") return { refused: "Pick a beam for this check, or give its span and size with no beam picked." };
  const mark = typeof el.values?.mark === "string" && el.values.mark.trim() ? el.values.mark.trim() : el.id;
  const place = el.placement?.kind === "line" ? el.placement : null;
  if (place && Math.abs(place.startOffsetMm - place.endOffsetMm) > 1) return { refused: `${mark} slopes. This check is for horizontal members.` };
  if (place && (place.rollDeg ?? 0) % 180 !== 0) return { refused: `${mark} is turned about its own length. This check is for loads on the narrow face.` };
  // A steel or precast section's width and depth are only its outer box, so they must never be checked as solid wood.
  if (isSteelJoist(el.classId) || el.classId === "struct.beam_steel" || memberSectionOf(model.elements, el)) return { refused: `${mark} is a steel or precast member in the model. Pick a wood beam with a rectangular width and depth.` };
  const size = memberSectionOutline(el) ? null : statedBeamDimensions(model.elements, el);
  if (!size) return { refused: `Give ${mark} a rectangular width and depth: this check reads its actual size from the model.` };
  return {
    mark,
    span_ft: round(Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y) / MM_PER_FT, 2),
    thickness_in: round(size.widthMm / MM_PER_IN / plies, 3),
    depth_in: round(size.depthMm / MM_PER_IN, 3),
  };
}

export function woodBeamSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | Refusal {
  const { useBuiltinFallback: _unused, point_dead_lbf, point_live_lbf, point_at_ft, point_label, nds_edition, nds_source, ...options } = request.options ?? {};
  let read: Options = {};
  if (request.subjectId) {
    const clash = ["span_ft", "thickness_in", "depth_in"].filter((key) => options[key] !== undefined);
    if (clash.length > 0) return { refused: `Leave out ${clash.join(", ")}: the beam this block names supplies them.` };
    const plies = typeof options.plies === "number" && options.plies >= 1 ? options.plies : 1;
    const beam = fromBeam(model, model.elements[request.subjectId], plies);
    if ("refused" in beam && typeof beam.refused === "string") return { refused: beam.refused };
    read = beam;
  }
  const point = { dead_lbf: point_dead_lbf, live_lbf: point_live_lbf, at_ft: point_at_ft, label: point_label };
  const hasPoint = Object.values(point).some((value) => value !== undefined);
  const parsed = woodBeamInputSchema.safeParse({ ...read, ...options, ...(nds_edition !== undefined || nds_source !== undefined ? { nds: { edition: nds_edition, source_reference: nds_source } } : {}), ...(hasPoint ? { point_loads: [point] } : {}) });
  if (!parsed.success) return { refused: `This wood beam check needs: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "options"}: ${issue.message}`).join("; ")}` };
  const i = parsed.data;
  const edition = i.nds?.edition ?? "2018";
  const { detail: r, issues } = runWoodBeam(i);
  const metric = unitSystemOf(model) === "metric";
  const worst = r.checks.reduce((a, c) => (c.utilisation > a.utilisation ? c : a));
  const over = r.checks.some((c) => !passes(c));
  const from = request.subjectId ? "from the model" : "stated";
  const typed = (key: string, label: string, unit: string, value: number, basis: string): CalcSheetInput => ({ key, label, unit, bind: { from: "typed", value: round(value, 3) }, basis: printableCalcText(basis) });
  const inputs: CalcSheetInput[] = [
    typed("span", "Design span", "ft", i.span_ft, request.subjectId ? "drawn length in the model" : "stated"),
    typed("breadth", "Breadth, all plies", "in", r.breadthIn, `${from}, ${i.plies} ply`),
    typed("depth", "Depth", "in", i.depth_in, from),
    typed("dead", "Dead load, own weight included", "plf", i.dead_plf, "stated"),
    typed("live", "Live load", "plf", i.live_plf, `stated, CD ${fmt(i.load_duration_factor)}`),
    ...i.point_loads.map((p, n) => typed(`point_${n + 1}`, `Point load ${p.label ?? n + 1}, dead + live`, "lbf", p.dead_lbf + p.live_lbf, `stated: ${fmt(p.dead_lbf, 0)} dead + ${fmt(p.live_lbf, 0)} live, ${fmt(p.at_ft)} ft from the start`)),
    typed("fb_ref", "Reference Fb", "psi", i.fb_psi, i.design_value_source),
    typed("fv_ref", "Reference Fv", "psi", i.fv_psi, "same source"),
    typed("fc_perp_ref", "Reference Fc-perp", "psi", i.fc_perp_psi, "same source"),
    typed("e_ref", "Reference E", "psi", i.e_psi, "same source"),
    typed("emin_ref", "Reference Emin", "psi", i.emin_psi, "same source"),
    typed("cl", "Beam stability factor CL", "1", r.bending.cl, r.stability ? `unbraced ${fmt(r.stability.luIn / 12)} ft, RB ${fmt(r.stability.rb, 1)}` : i.compression_edge === "continuously_braced" ? "compression edge braced, as stated" : "no deeper than wide"),
    typed("max_utilisation", "Largest demand / limit", "1", worst.utilisation, `governs: ${worst.label}`),
  ];
  return {
    template: WOOD_BEAM_CALC_ID,
    title: `Wood beam ${r.mark}`,
    inputs,
    lookups: [],
    steps: [],
    checks: [],
    citations: [
      { section: "NDS 3.3, 3.4, 3.5, 3.10 and Chapter 4 or 8", edition, note: i.nds ? `allowable stress design; ${i.nds.source_reference}` : "allowable stress design" },
      { section: "Not checked", note: WOOD_BEAM_NOT_CHECKED.replace(/^Not checked: /, "") },
      ...issues.filter((issue) => issue.severity === "warning").map((issue) => ({ section: "Caution", note: issue.message })),
      { section: "Use", note: WOOD_BEAM_NOTICE },
    ],
    sections: [
      {
        title: `NDS ${edition} checks`,
        headers: ["Check", "Demand vs limit", "D/C", "", "NDS"],
        rows: r.checks.map((c) => [c.label, printableCalcText(metric ? c.wordsMetric ?? c.words : c.words), fmt(c.utilisation), passes(c) ? "WITHIN" : "OVER", c.cite.map((x) => x.clause).join(", ")]),
      },
    ],
    result: { key: "max_utilisation", label: over ? "Largest demand / limit (OVER: a listed check exceeds its limit)" : "Largest demand / limit (within the limits listed; engineer to confirm)" },
  };
}

export const WOOD_BEAM_SHEET: CalcSheetTemplateRow = {
  id: WOOD_BEAM_CALC_ID,
  label: "Wood beam (NDS 2018 or 2024)",
  discipline: "structure",
  subjectKinds: ["beam"],
  build: (model, request) => woodBeamSheetSpec(model, request),
};

/** A block about a beam also depends on the beam's type, which can hold its size. */
export const BEAM_TYPE_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: "struct.beam_type",
  collect(elements, id, out) {
    const el = elements[id];
    if (el?.kind !== "beam" || el.typeId === undefined) return false;
    out.add(el.id);
    out.add(el.typeId);
    return true;
  },
};
