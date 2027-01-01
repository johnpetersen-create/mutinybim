// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { fmt, passes, ratio, round, type CalcIssue, type CalcStep, type CalcValue } from "../aci-concrete";
import { ndsCiter } from "../wood-design/nds-cite";
import { ndsRuleFor } from "../wood-design/nds-edition";
import { refusedOutput } from "../wood-connection/connection-calc";
import { asce7, LOAD_CASE_WORDS, LOAD_CASES } from "./load-combinations";
import { WOOD_MEMBER_CALC_ID, WOOD_MEMBER_VERSION, woodMember, woodMemberInputSchema, type WoodMemberInput, type WoodMemberResult } from "./wood-member";

type Citation = CalcValue["cite"][number];
export const stated = (code: string, detail: string): Citation => ({ source: "design_criteria", code, edition: null, clause: "stated", detail, text: `${code}: ${detail}` });

/** passes and fails are findings; incomplete says something is still open; refused says this calc does not do it. */
export type DesignStatus = "passes" | "fails" | "incomplete" | "refused";

export const WOOD_MEMBER_NOTICE =
  "A design aid, not a finding of NDS compliance. It checks only what it lists: compare the loads, the design values, the bracing and every result with the project's own calculations before relying on it.";
export const WOOD_MEMBER_NOT_CHECKED =
  "Not checked: the connections and hold-downs at the supports, the members below, bearing under point loads, the fastening between plies, holes and notches not stated, bending about the other axis, torsion, vibration, ponding, deflection under wind, and fire design.";

/** `struct.wood_member` on parsed or raw input: never a utilisation from a refused design. */
export function runWoodMember(raw: unknown): CalcOutput<WoodMemberResult | null> {
  const p = woodMemberInputSchema.safeParse(raw);
  if (!p.success) return refusedOutput(WOOD_MEMBER_NOTICE, "incomplete", p.error.issues.map((x) => ({ message: `${x.path.join(".") || "input"}: ${x.message}` })));
  const i = p.data;
  const rule = ndsRuleFor(i.nds, WOOD_MEMBER_CALC_ID);
  if (!rule.ok) return refusedOutput(WOOD_MEMBER_NOTICE, "refused", [{ message: `nds: ${rule.reason}` }]);
  const o = woodMember(i, rule.edition);
  if (!o.ok) return refusedOutput(WOOD_MEMBER_NOTICE, "incomplete", o.missing.map((message) => ({ message })));
  const r = o.result;
  const cite = ndsCiter(rule.edition);
  const combos = asce7(i.asce7.edition, i.method === "ASD" ? "2.4" : "2.3");
  const statics: Citation = { source: "method", code: "Beam analysis", edition: null, clause: "stiffness method", detail: "elastic beam on supports", text: "Elastic beam analysis by the stiffness method, constant EI" };
  const source = stated("Stated design values", r.source);
  const loads = stated("Stated loads", i.load_source);
  const failed = r.checks.filter((c) => !passes(c));
  const worst = r.checks.reduce((a, c) => (c.utilisation > a.utilisation ? c : a));
  const status: DesignStatus = failed.length > 0 ? "fails" : r.open.length > 0 ? "incomplete" : "passes";
  const cites = [...new Map([...r.checks.flatMap((c) => c.cite), combos, source].map((c) => [c.text, c] as const)).values()];
  const v = (key: string, label: string, value: CalcValue["value"], unit: CalcValue["unit"], by: CalcValue["cite"] = cites): CalcValue => ({ key, label, value, unit, cite: by });
  const from = (e: { combination: string; pattern: string }) => `${e.combination}${e.pattern ? `, ${e.pattern}` : ""}`;

  const values: CalcValue[] = [
    v("status", "Design status", status, null),
    v("nds_edition", "NDS edition (the project's Code of Record)", rule.edition, null, [stated("NDS Code of Record", rule.source)]),
    v("asce7_edition", "ASCE 7 edition of the loads", i.asce7.edition, null, [stated("ASCE 7 Code of Record", i.asce7.source_reference)]),
    v("size", "Member", r.sizeLabel, null, [source]),
    ...r.supports.flatMap((s, k) => [
      v(`reaction_${k + 1}`, `${s.name}: largest reaction (${from(s.down)})`, round(s.down.value, 0), "lbf", [statics, combos, loads]),
      ...(s.uplift ? [v(`uplift_${k + 1}`, `${s.name}: net uplift (${from(s.uplift)})`, round(s.uplift.lb, 0), "lbf", [statics, combos, loads])] : []),
    ]),
    ...r.checks.map((c) => v(`utilisation_${c.key}`, `${c.label}: demand ÷ limit`, ratio(c.utilisation), "1", c.cite)),
    v("governing", "Governing check", worst.label, null, worst.cite),
    v("max_utilisation", "Largest demand ÷ limit", ratio(worst.utilisation), "1", worst.cite),
    v("passes", "Every check listed is within its limit and nothing is left open", status === "passes", null),
  ];

  const steps: CalcStep[] = [
    ...(r.section ? [{ label: "Section", detail: `${r.sizeLabel}: b = ${fmt(r.section.breadthIn, 3)} in., d = ${fmt(r.section.depthIn, 3)} in., A = ${fmt(r.section.areaIn2)} in², S = ${fmt(r.section.sxIn3)} in³, I = ${fmt(r.section.ixIn4)} in⁴`, cite: [cite("3.3.2", "section properties of a rectangular member")] }] : []),
    { label: "Design values", detail: `${r.source}. ${Object.entries(r.factors).filter(([, f]) => Math.abs(f - 1) > 1e-9).map(([k, f]) => `${k} ${fmt(f, 3)}`).join(", ") || "Every service factor is 1.0"}`, cite: [source] },
    { label: "Loads", detail: `${i.loads.map((l) => `${l.case} ${l.kind === "point" ? `${fmt(l.lb, 0)} lb at ${fmt(l.at_ft)} ft${l.reaction_range_lb ? ` (patterned ${l.reaction_range_lb.join(" to ")} lb)` : ""}` : `${fmt(l.plf, 1)}${l.end_plf !== undefined ? ` to ${fmt(l.end_plf, 1)}` : ""} plf`}${l.label ? ` (${l.label})` : ""}`).join("; ")}${r.selfWeightPlf > 0 ? `; own weight ${fmt(r.selfWeightPlf, 1)} plf` : "; own weight stated as in the loads"}`, cite: [loads] },
    { label: "Combinations", detail: r.combinations.map((c) => `${c.name} (${c.clause}, ${i.method === "ASD" ? `CD ${fmt(c.cd)}` : `λ ${fmt(c.lambda)}`})`).join("; "), cite: [combos, cite("Table 2.3.2", "load duration factor by the shortest load in the combination"), ...(i.method === "LRFD" ? [cite("Appendix N", "format conversion, resistance and time effect factors")] : [])] },
    ...r.spans.map((s): CalcStep => ({
      label: s.name,
      detail: [
        s.positive ? `M+ ${fmt(s.positive.value / 12, 0)} lb·ft at ${fmt(s.positive.xFt)} ft (${from(s.positive)})` : null,
        s.negative ? `M- ${fmt(s.negative.value / 12, 0)} lb·ft at ${fmt(s.negative.xFt)} ft (${from(s.negative)})` : null,
        `V ${fmt(s.shear.value, 0)} lb at ${fmt(s.shear.xFt)} ft`,
        `deflection ${fmt(s.liveDeflection.value, 3)} in. live, ${fmt(s.totalDeflection.value, 3)} in. total`,
      ].filter((x) => x !== null).join("; "),
      cite: [statics, combos],
    })),
    ...r.supports.map((s): CalcStep => ({ label: s.name, detail: `By case: ${LOAD_CASES.flatMap((c) => (s.byCase[c] === undefined ? [] : [`${LOAD_CASE_WORDS[c]} ${fmt(s.byCase[c] ?? 0, 0)} lb`])).join(", ")}. Largest ${fmt(s.down.value, 0)} lb (${from(s.down)})${s.uplift ? `; net uplift ${fmt(s.uplift.lb, 0)} lb (${from(s.uplift)}), ${s.holdDown ? `held by ${s.holdDown}` : "NOT HELD"}` : ""}`, cite: [statics, combos] })),
    ...r.checks.map((c): CalcStep => ({ label: c.label, detail: c.words, cite: c.cite })),
  ];
  const info = (message: string): CalcIssue => ({ severity: "info", message, cite: [] });
  const issues: CalcIssue[] = [
    info(WOOD_MEMBER_NOTICE), info(WOOD_MEMBER_NOT_CHECKED),
    ...r.open.map((message): CalcIssue => ({ severity: "error", message: `${r.mark}: ${message}`, cite: [] })),
    ...failed.map((c): CalcIssue => ({ severity: "error", message: `${r.mark}: ${c.label} is over its limit, ${c.words} (${fmt(c.utilisation * 100, 1)}%)`, cite: c.cite })),
    ...(i.plies > 1 ? [{ severity: "warning" as const, message: `The ${i.plies} plies are counted as sharing the load equally. Design their fastening separately.`, cite: [] }] : []),
    ...(i.pattern_live_load ? [] : [{ severity: "warning" as const, message: "Live load is taken on every span at once, as stated. Loading spans one at a time can give more moment, uplift and deflection.", cite: [combos] }]),
  ];
  return { values, steps, issues, detail: r };
}

const SAMPLE_SET = {
  id: "SAMPLE", family: "sawn_lumber" as const, species: "SAMPLE species", grade: "SAMPLE grade",
  fb_psi: 1000, fv_psi: 150, fc_psi: 1300, fc_perp_psi: 500, e_psi: 1_500_000, emin_psi: 550_000,
  size_factors: { "2x4": { fb: 1.5, fc: 1.15 }, "2x6": { fb: 1.3, fc: 1.1 }, "2x8": { fb: 1.2, fc: 1.05 }, "2x10": { fb: 1.1, fc: 1 }, "2x12": { fb: 1, fc: 1 } },
  source: { document: "SAMPLE numbers, not a real species or grade", edition: "none", table: "none" },
};
export const SAMPLE_MEMBER_VALUES = SAMPLE_SET;

export const WOOD_MEMBER_EXAMPLE: WoodMemberInput = {
  mark: "GD-1, two spans and an overhang",
  nds: { edition: "2018", source_reference: "SAMPLE: the project's NDS Code of Record, for the worked example" },
  method: "ASD",
  asce7: { edition: "2016", source_reference: "SAMPLE: the project's ASCE 7 Code of Record, for the worked example" },
  length_ft: 22,
  supports: [
    { at_ft: 0, name: "Wall A", bearing_length_in: 3.5 },
    { at_ft: 10, name: "Post B", bearing_length_in: 5.5 },
    { at_ft: 20, name: "Wall C", bearing_length_in: 3.5 },
  ],
  values: SAMPLE_SET,
  nominal: "2x12",
  plies: 3,
  loads: [{ kind: "line", case: "D", plf: 90 }, { kind: "line", case: "L", plf: 240 }, { kind: "point", case: "D", at_ft: 22, lb: 150, label: "rail" }],
  load_source: "SAMPLE: 15 psf dead and 40 psf live over a 6 ft tributary width",
  self_weight: { density_pcf: 35 },
  top_edge: "continuously_braced",
  bottom_edge: "at_supports",
  live_deflection_limit: 360,
  total_deflection_limit: 240,
  overhang_length_counts: "twice",
};

export const WOOD_MEMBER_CALC = defineCalc({
  id: WOOD_MEMBER_CALC_ID,
  version: WOOD_MEMBER_VERSION,
  domain: "struct",
  title: "Wood member on several supports (NDS 2018 or 2024, ASD or LRFD)",
  summary:
    "A continuous, cantilevered or simple wood beam, joist or girder under signed dead, live, roof live, snow, wind and seismic loads: every ASCE 7 basic combination with live load span by span, moment and shear envelopes, bending with each edge's own bracing, shear, end notches, bearing and net uplift at each support, and deflection. Sawn dimension lumber, LVL, PSL, LSL, glulam or an I-joist, from the values the engineer states. A design aid.",
  codeFamily: null,
  needsModel: false,
  input: woodMemberInputSchema,
  example: WOOD_MEMBER_EXAMPLE,
  run: (input) => runWoodMember(input),
});
