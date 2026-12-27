// SPDX-License-Identifier: Apache-2.0
import { citedTo } from "./nds-cite";
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { fmt, ratio, round, type CalcIssue, type CalcStep, type CalcValue } from "../aci-concrete";
import { nds } from "../wood-beam";
import { WOOD_BEAM_NOTICE } from "../wood-beam-calc";
import { designHeader, headerDesignInputSchema, WOOD_HEADER_DESIGN_CALC_ID, WOOD_HEADER_DESIGN_VERSION, type HeaderDesignInput, type HeaderDesignParsed, type HeaderDesignResult } from "./header-design";
import { studPasses, WOOD_STUD_CALC_ID, WOOD_STUD_NOT_CHECKED, WOOD_STUD_VERSION, woodStud, woodStudInputSchema, type WoodStudInput, type WoodStudParsed, type WoodStudResult } from "./stud-design";
import type { SawnValueSet } from "./wood-materials";

/** `struct.wood_header_design` and `struct.wood_stud` on the calc point. */

type Citation = CalcValue["cite"][number];

export const WOOD_DESIGN_REVIEW =
  "A design aid, not a finding of NDS compliance. It checks only what it lists, to the NDS edition it names: compare the loads, the design values and every result with the project's own calculations before relying on it. It runs only when the input names NDS 2018 or 2024 as the project's Code of Record, with its source; any other edition is refused.";

export const WOOD_HEADER_NOT_CHECKED =
  "Not checked: load combinations beyond dead plus one live load and dead alone, wind or seismic load on the header, uplift, the jack and king studs (use struct.wood_stud with the reaction), fastening between plies, connections, notches and holes, continuous or cantilevered headers, glulam.";

const stated = (code: string, detail: string): Citation => ({ source: "design_criteria", code, edition: null, clause: "stated", detail, text: `${code}: ${detail}` });
const v = (key: string, label: string, value: CalcValue["value"], unit: CalcValue["unit"], cite: CalcValue["cite"]): CalcValue => ({ key, label, value, unit, cite });
const info = (message: string, cite: readonly Citation[] = []): CalcIssue => ({ severity: "info", message, cite });

/** The NDS edition a design ran under, cited to the project's Code of Record. */
const ndsCite = (n: { readonly edition: string; readonly source: string }): Citation => ({ source: "design_criteria", code: "NDS Code of Record", edition: n.edition, clause: "stated", detail: n.source.slice(0, 300), text: `NDS ${n.edition} Code of Record: ${n.source.slice(0, 300)}` });

export function runHeaderDesign(i: HeaderDesignParsed): CalcOutput<HeaderDesignResult> {
  const r = designHeader(i);
  if (r.status === "incomplete" || !r.nds) {
    return {
      values: [v("passes", "A size passes every check listed", false, null, []), v("status", "Design status", "incomplete", null, [])],
      steps: [],
      issues: [info(WOOD_DESIGN_REVIEW), ...r.missing.map((m) => ({ severity: "error" as const, message: m, cite: [] }))],
      detail: r,
    };
  }
  const edition = ndsCite(r.nds);
  const sel = r.selected;
  const source = stated("Stated design values", r.sources.join("; ").slice(0, 600));
  const beamClauses = [nds("3.3", "bending members, with beam stability"), nds("3.4.2", "shear"), nds("3.10.2", "bearing"), nds("3.5", "deflection")];
  const values: CalcValue[] = [
    v("status", "Design status", r.status, null, beamClauses),
    v("passes", "A size passes every check listed", r.status === "selected", null, beamClauses),
    v("selected", "Selected size", sel?.size.label ?? "none", null, [source]),
    v("design_span", "Design span", round(r.designSpanFt ?? 0, 3), "ft", [nds("3.2.1", "design span: clear span plus half the bearing at each end")]),
    v("nds_edition", "NDS edition (the project's Code of Record)", r.nds.edition, null, [edition]),
    v("candidates_checked", "Sizes checked", r.candidates.filter((c) => c.outcome === "passes" || c.outcome === "fails").length, "1", [source, ...beamClauses]),
    v("candidates_rejected", "Sizes left out or over a limit", r.candidates.filter((c) => c.outcome !== "passes").length, "1", [source, ...beamClauses]),
    ...(sel?.governing
      ? [
        v("governing", "Governing check of the selected size", sel.governing.label, null, beamClauses),
        v("max_utilisation", "Largest demand ÷ limit of the selected size", ratio(sel.governing.utilisation), "1", beamClauses),
        v("reaction", "Larger end reaction, dead plus live", round(sel.reactionLb ?? 0, 0), "lbf", beamClauses),
        v("self_weight", "Own weight added to the dead load", round(sel.selfWeightPlf, 1), "plf", [stated("Stated own weight", i.self_weight === "included_in_dead" ? "included in the dead load" : `${i.self_weight.density_pcf} pcf`)]),
      ]
      : []),
  ];
  const steps: CalcStep[] = r.candidates.map((c) => ({
    label: `${c.size.label} (${c.outcome})`,
    detail: c.checks.length > 0 ? `${c.reason}. ${c.checks.map((x) => `${x.label}: ${x.words} = ${fmt(x.utilisation, 3)}`).join("; ")}` : c.reason,
    cite: c.checks.length > 0 ? beamClauses : [],
  }));
  const issues: CalcIssue[] = [
    info(WOOD_DESIGN_REVIEW),
    info(WOOD_BEAM_NOTICE),
    info(WOOD_HEADER_NOT_CHECKED),
    info("Each size is checked with struct.wood_beam (NDS ASD) as a simply supported header on its jack studs, with no bearing area factor at its ends. Sizes are tried from the shallowest; the first that passes every check is selected, so a deeper or wider size may also pass."),
    ...r.skipped.map((s) => ({ severity: "warning" as const, message: s, cite: [] })),
  ];
  if (r.status === "none_passes") issues.push({ severity: "error", message: `${r.mark}: no candidate size passes. ${r.candidates.map((c) => `${c.size.label}: ${c.reason}`).join("; ")}`, cite: beamClauses });
  return citedTo(r.nds.edition, { values, steps, issues, detail: r });
}

export function runWoodStud(i: WoodStudParsed): CalcOutput<WoodStudResult | null> {
  const out = woodStud(i);
  if (!out.ok) {
    return {
      values: [v("passes", "Every check listed is within its limit", false, null, []), v("status", "Design status", "incomplete", null, [])],
      steps: [],
      issues: [info(WOOD_DESIGN_REVIEW), ...out.missing.map((m) => ({ severity: "error" as const, message: m, cite: [] }))],
      detail: null,
    };
  }
  const r = out.result;
  const f = r.factors;
  const source = stated("Stated design values", r.source.slice(0, 600));
  const citeOf = (key: string) => r.checks.find((c) => c.key === key)?.cite ?? [];
  const worst = r.checks.reduce((a, c) => (c.utilisation > a.utilisation ? c : a));
  const ok = studPasses(r);
  const sawn = r.size.family === "sawn_lumber";
  const applies = sawn ? nds("Table 4.3.1", "which factors apply to sawn lumber") : nds("Table 8.3.1", "which factors apply to structural composite lumber");
  const values: CalcValue[] = [
    v("status", "Design status", ok ? "passes" : "fails", null, citeOf("compression")),
    v("nds_edition", "NDS edition (the project's Code of Record)", r.nds.edition, null, [ndsCite(r.nds)]),
    v("passes", "Every check listed is within its limit", ok, null, r.checks.flatMap((c) => c.cite)),
    v("size", "Size", r.size.label, null, [source]),
    v("area", "Gross area", round(r.areaIn2, 3), "in2", [nds("3.6.3", "gross section")]),
    v("slenderness", "Slenderness le/d", round(r.slenderness, 2), "1", citeOf("slenderness")),
    v("fce", "Critical buckling design value FcE", round(r.fcE, 0), "psi", [nds("3.7.1", "FcE = 0.822 Emin'/(le/d)²")]),
    v("cp", "Column stability factor CP", ratio(r.compression.cp), "1", [nds("3.7.1", "Eq. 3.7-1")]),
    v("fc", "Compression stress fc", round(r.compression.fc, 1), "psi", citeOf("compression")),
    v("fc_adjusted", "Adjusted compression design value Fc'", round(r.compression.fcAllow, 1), "psi", [...citeOf("compression"), applies, source]),
    v("fc_perp", "Bearing stress on the plates", round(r.fcPerp, 1), "psi", citeOf("plate_bearing")),
    v("fc_perp_adjusted", "Adjusted plate bearing design value Fc-perp'", round(r.fcPerpAllow, 1), "psi", [...citeOf("plate_bearing"), applies]),
    ...r.checks.map((c) => v(`utilisation_${c.key}`, `${c.label}: demand ÷ limit`, ratio(c.utilisation), "1", c.cite)),
    v("governing", "Governing check", worst.label, null, worst.cite),
    v("max_utilisation", "Largest demand ÷ limit", ratio(worst.utilisation), "1", worst.cite),
  ];
  const steps: CalcStep[] = [
    { label: "Section", detail: `${r.size.label}: ${r.size.plies} x ${fmt(r.size.thicknessIn, 3)} x ${fmt(r.size.depthIn, 3)} in., A = ${fmt(r.areaIn2, 3)} in²`, cite: [nds("3.6.3", "gross section")] },
    { label: "Stated design values", detail: `${r.source}; plates: ${r.plateSource}`, cite: [source] },
    { label: "Adjustment factors", detail: `CD ${fmt(i.load_duration_factor)} for dead plus live, 0.90 for dead alone (not on Fc-perp or Emin); CM Fc ${fmt(f.cmFc)}, Fc-perp ${fmt(f.cmFcPerp)}, E ${fmt(f.cmE)}; Ct ${fmt(f.ctStrength)} on strength, ${fmt(f.ctE)} on Emin; ${sawn ? `CF on Fc ${fmt(f.cf, 3)}; Ci ${fmt(f.ciStrength)} on Fc, ${fmt(f.ciE)} on Emin` : "no size or volume factor on Fc"}; Cb ${fmt(f.cb, 3)}; c = ${fmt(f.c, 1)}`, cite: [applies, nds("Table 2.3.2", "load duration factor"), nds("Table 2.3.3", "temperature factor"), ...(sawn ? [nds("4.3.6", "size factor")] : []), nds("3.10.4", "bearing area factor")] },
    { label: "Column stability", detail: `${r.axis === "weak" ? "weak axis" : r.axis === "strong" ? "strong axis (the weak axis, unbraced, is less slender)" : "strong axis (weak axis braced by sheathing, as stated)"}: le = ${fmt(r.leIn, 1)} in., d = ${fmt(r.dIn, 3)} in., le/d = ${fmt(r.slenderness, 2)}; Emin' = ${fmt(r.eminAdjusted, 0)} psi; FcE = ${fmt(r.fcE, 0)} psi`, cite: [nds("3.7.1", "column stability"), nds("Appendix G", "effective length of compression members")] },
    ...r.cases.map((c): CalcStep => ({ label: `Compression, ${c.name}`, detail: `P = ${fmt(c.loadLb, 0)} lb; fc = ${fmt(c.fc, 0)} psi; Fc* = ${fmt(c.fcStar, 0)} psi; CP = ${fmt(c.cp, 3)}; Fc' = ${fmt(c.fcAllow, 0)} psi`, cite: citeOf("compression") })),
    { label: "Bearing on the plates", detail: `fc-perp = ${fmt(r.fcPerp, 0)} vs Fc-perp' = ${fmt(r.fcPerpAllow, 0)} psi`, cite: citeOf("plate_bearing") },
  ];
  const issues: CalcIssue[] = [
    info(WOOD_DESIGN_REVIEW),
    info(WOOD_BEAM_NOTICE),
    info(WOOD_STUD_NOT_CHECKED),
    ...(r.size.plies > 1 ? [{ severity: "warning" as const, message: `The ${r.size.plies} studs are counted as sharing the load equally, each braced on its weak axis as stated. Design their fastening separately.`, cite: [] }] : []),
    ...r.checks.filter((c) => c.utilisation > 1 + 1e-9).map((c): CalcIssue => ({ severity: "error", message: `${r.mark}: ${c.label} is over its limit, ${c.words} (${fmt(c.utilisation * 100, 1)}%)`, cite: c.cite })),
  ];
  return citedTo(r.nds.edition, { values, steps, issues, detail: r });
}

/** Round sample numbers, not the values of any species, grade or product. */
export const SAMPLE_SAWN_VALUES: SawnValueSet = {
  id: "sample-sawn",
  family: "sawn_lumber",
  species: "SAMPLE species",
  grade: "SAMPLE grade",
  fb_psi: 900, fv_psi: 180, fc_psi: 1350, fc_perp_psi: 625, e_psi: 1_600_000, emin_psi: 580_000,
  size_factors: { "2x6": { fb: 1.3, fc: 1.1 }, "2x8": { fb: 1.2, fc: 1.05 }, "2x10": { fb: 1.1, fc: 1 }, "2x12": { fb: 1, fc: 1 } },
  source: { document: "SAMPLE numbers for the worked example", edition: "none", table: "none", note: "not a real species or grade" },
};

export const WOOD_HEADER_DESIGN_EXAMPLE: HeaderDesignInput = {
  mark: "W1 header",
  nds: { edition: "2018", source_reference: "SAMPLE: the project's NDS Code of Record, for the worked example" },
  clear_span_in: 60,
  bearing_length_in: 3,
  max_depth_in: 11.25,
  max_breadth_in: 5.5,
  plies: [2, 3],
  value_sets: [SAMPLE_SAWN_VALUES],
  support: "simply_supported",
  dead_plf: 200,
  live_plf: 450,
  load_duration_factor: 1.15,
  self_weight: { density_pcf: 35 },
  compression_edge: "continuously_braced",
  live_deflection_limit: 360,
  total_deflection_limit: 240,
};

export const WOOD_STUD_EXAMPLE: WoodStudInput = {
  mark: "Common stud",
  nds: { edition: "2018", source_reference: "SAMPLE: the project's NDS Code of Record, for the worked example" },
  values: SAMPLE_SAWN_VALUES,
  nominal: "2x6",
  length_in: 104.625,
  ke: 1,
  weak_axis: "braced_by_sheathing",
  dead_lbf: 400,
  live_lbf: 900,
  load_duration_factor: 1.15,
  bending: "none",
  plate_values: "same_as_stud",
  bearing_clear_of_plate_end: true,
};

export const WOOD_HEADER_DESIGN_CALC = defineCalc({
  id: WOOD_HEADER_DESIGN_CALC_ID,
  version: WOOD_HEADER_DESIGN_VERSION,
  domain: "struct",
  title: "Wood header design and size selection (NDS 2018 or 2024)",
  summary:
    "Selects a header size for one opening: every size the stated design value sets are made in, within the depth, breadth and ply limits, is checked with struct.wood_beam (bending, shear, bearing, deflection; NDS 2018 or 2024, ASD) under stated loads, from the shallowest. Returns the selected size, its governing check, and every rejected size with why. Selects nothing when no size passes or an input is missing.",
  codeFamily: null,
  needsModel: false,
  input: headerDesignInputSchema,
  example: WOOD_HEADER_DESIGN_EXAMPLE,
  run: (input) => runHeaderDesign(input),
});

export const WOOD_STUD_CALC = defineCalc({
  id: WOOD_STUD_CALC_ID,
  version: WOOD_STUD_VERSION,
  domain: "struct",
  title: "Wood stud in axial compression (NDS 2018 or 2024)",
  summary:
    "A wood stud or group of studs in concentric axial compression to the NDS, 2018 or 2024: compression with the column stability factor CP, le/d ≤ 50, and bearing on the plates. Loads, Ke, weak-axis bracing and design values are stated. For bending with axial load use struct.wood_beam_column.",
  codeFamily: null,
  needsModel: false,
  input: woodStudInputSchema,
  example: WOOD_STUD_EXAMPLE,
  run: (input) => runWoodStud(input),
});
