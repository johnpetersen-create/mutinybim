// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { fmt, passes, ratio, round, type CalcIssue, type CalcStep, type CalcValue } from "./aci-concrete";
import { SIMPLE_BEAM_DEFLECTION_METHOD, SIMPLE_BEAM_METHOD } from "./calc";
import { citedTo } from "./wood-design/nds-cite";
import { ndsRuleFor } from "./wood-design/nds-edition";
import { WOOD_BEAM_CALC_ID, WOOD_BEAM_CALC_VERSION, nds, woodBeam, woodBeamInputSchema, type WoodBeamInput, type WoodBeamParsed, type WoodBeamResult } from "./wood-beam";

/** `struct.wood_beam` on the calc point: every value with its unit and clause, and what was left out in words. */

type Citation = CalcValue["cite"][number];

export const WOOD_BEAM_NOTICE =
  "This is a design aid, not a finding that the member meets a code. Confirm the loads, the design values, every factor and the result before relying on it.";

export const WOOD_BEAM_NOT_CHECKED =
  "Not checked: load combinations beyond dead plus one live load and dead alone, uplift, posts and axial load, notches, holes, connections and hangers, the fastening between plies, bearing under point loads, the member below the bearing, vibration, fire, and sloped, continuous or overhanging members.";

const FACTORS = {
  duration: nds("Table 2.3.2", "load duration factor"),
  temperature: nds("Table 2.3.3", "temperature factor"),
  size: nds("4.3.6", "size factor"),
  volume: nds("8.3.6", "volume factor, not combined with beam stability when 1.0 or less"),
  sawn: nds("Table 4.3.1", "which factors apply to sawn lumber"),
  glulamVolume: nds("5.3.6", "glulam volume factor, not combined with beam stability"),
  glulam: nds("Table 5.3.1", "which factors apply to glued laminated timber"),
  scl: nds("Table 8.3.1", "which factors apply to structural composite lumber"),
  incising: nds("Table 4.3.8", "incising factors"),
  repetitiveSawn: nds("4.3.9", "repetitive member factor, sawn lumber"),
  repetitiveScl: nds("8.3.7", "repetitive member factor, structural composite lumber"),
  stability: nds("3.3.3", "beam stability factor"),
  effectiveLength: nds("Table 3.3.3", "effective length for beam stability"),
  bearingArea: nds("3.10.4", "bearing area factor"),
} as const;

const LOADING_WORDS = { uniform: "uniform load over one unbraced span", center_point: "one load at mid-span", other: "loading the table does not list, so its footnote" } as const;

/** What the limits and design values rest on when the engineer states them. */
const stated = (code: string, clause: string, detail: string): Citation => ({ source: "design_criteria", code, edition: null, clause, detail, text: `${code}: ${detail}` });

/** Said when the input names no edition; the framed member designs that run it under a recorded one leave this line out. */
export const WOOD_BEAM_EDITION_NOTE = "Written to the 2018 NDS. Check it against the edition the project's building code adopts.";

export function runWoodBeam(i: WoodBeamParsed): CalcOutput<WoodBeamResult> {
  const r = woodBeam(i);
  // The schema refuses any edition this calc does not implement, so a stated one is 2018 or 2024 here.
  const rule = i.nds ? ndsRuleFor(i.nds, WOOD_BEAM_CALC_ID) : null;
  const edition = rule?.ok ? rule.edition : null;
  const f = r.factors;
  const sawn = i.material === "sawn_lumber";
  const glulam = i.material === "glued_laminated_timber";
  const applies = sawn ? FACTORS.sawn : glulam ? FACTORS.glulam : FACTORS.scl;
  const source = stated("Stated design values", "design_value_source", i.design_value_source);
  const limits = stated("Stated deflection limits", "live_deflection_limit, total_deflection_limit", `L/${i.live_deflection_limit} live, L/${i.total_deflection_limit} total`);
  const deflected = [SIMPLE_BEAM_DEFLECTION_METHOD, limits];
  const citeOf = (key: string) => r.checks.find((c) => c.key === key)?.cite ?? [];
  const v = (key: string, label: string, value: CalcValue["value"], unit: CalcValue["unit"], cite: CalcValue["cite"]): CalcValue => ({ key, label, value, unit, cite });

  const failed = r.checks.filter((c) => !passes(c));
  const worst = r.checks.reduce((a, c) => (c.utilisation > a.utilisation ? c : a));
  const allCites = [...new Map(r.checks.flatMap((c) => c.cite).map((c) => [c.text, c] as const)).values()];
  const bendingCite = [...citeOf("bending"), applies, source];
  const values: CalcValue[] = [
    v("max_moment", "Largest moment, dead plus live", round((r.cases[0]?.momentLbIn ?? 0) / 12, 1), "lbf.ft", [SIMPLE_BEAM_METHOD]),
    v("max_shear", "Largest shear, dead plus live", round(r.cases[0]?.shearLb ?? 0, 1), "lbf", [SIMPLE_BEAM_METHOD]),
    v("start_reaction", "Reaction at start", round(r.startReactionLb, 1), "lbf", [SIMPLE_BEAM_METHOD]),
    v("end_reaction", "Reaction at end", round(r.endReactionLb, 1), "lbf", [SIMPLE_BEAM_METHOD]),
    v("fb", "Bending stress fb", round(r.bending.fb, 1), "psi", citeOf("bending")),
    v("fb_adjusted", "Adjusted bending design value Fb'", round(r.bending.fbAllow, 1), "psi", bendingCite),
    v("cl", "Beam stability factor CL", ratio(r.bending.cl), "1", [FACTORS.stability]),
    ...(r.stability ? [v("rb", "Slenderness ratio RB", round(r.stability.rb, 2), "1", citeOf("slenderness")), v("effective_length", "Effective length for beam stability", round(r.stability.leIn / 12, 2), "ft", [FACTORS.effectiveLength])] : []),
    v("fv", "Shear stress fv", round(r.shear.fv, 1), "psi", citeOf("shear")),
    v("fv_adjusted", "Adjusted shear design value Fv'", round(r.shear.fvAllow, 1), "psi", [...citeOf("shear"), applies, source]),
    v("fc_perp", "Bearing stress fc-perp", round(r.fcPerp, 1), "psi", citeOf("bearing")),
    v("fc_perp_adjusted", "Adjusted bearing design value Fc-perp'", round(r.fcPerpAllow, 1), "psi", [...citeOf("bearing"), FACTORS.bearingArea, applies, source]),
    v("e_adjusted", "Adjusted modulus of elasticity E'", round(r.eAdjusted, 0), "psi", [applies, source]),
    v("emin_adjusted", "Adjusted modulus for beam stability Emin'", round(r.eminAdjusted, 0), "psi", [applies, source]),
    v("live_deflection", "Live-load deflection", round(r.liveDeflectionIn, 3), "in", [...citeOf("live_deflection"), ...deflected]),
    v("live_deflection_limit", "Stated live-load limit", round(r.liveLimitIn, 3), "in", [limits]),
    v("total_deflection", "Total deflection with creep", round(r.totalDeflectionIn, 3), "in", [...citeOf("total_deflection"), ...deflected]),
    v("total_deflection_limit", "Stated total-load limit", round(r.totalLimitIn, 3), "in", [limits]),
    ...r.checks.map((c) => v(`utilisation_${c.key}`, `${c.label}: demand ÷ limit`, ratio(c.utilisation), "1", c.cite)),
    v("governing", "Governing check", worst.label, null, worst.cite),
    v("max_utilisation", "Largest demand ÷ limit", ratio(worst.utilisation), "1", worst.cite),
    v("passes", "Every check listed here is within its limit", failed.length === 0, null, allCites),
  ];

  const steps: CalcStep[] = [
    { label: "Section", detail: `${i.plies} x ${fmt(i.thickness_in, 3)} x ${fmt(i.depth_in, 3)} in.: b = ${fmt(r.breadthIn, 3)} in., A = ${fmt(r.areaIn2)} in², S = bd²/6 = ${fmt(r.sectionModulusIn3)} in³, I = bd³/12 = ${fmt(r.inertiaIn4)} in⁴`, cite: [nds("3.3.2", "section properties of a rectangular member")] },
    { label: "Stated design values", detail: `Fb ${fmt(i.fb_psi, 0)}, Fv ${fmt(i.fv_psi, 0)}, Fc-perp ${fmt(i.fc_perp_psi, 0)}, E ${fmt(i.e_psi, 0)}, Emin ${fmt(i.emin_psi, 0)} psi from ${i.design_value_source}`, cite: [source] },
    {
      label: "Adjustment factors",
      detail: `CD ${fmt(i.load_duration_factor)} for dead plus live and 0.90 for dead alone (not on Fc-perp, E or Emin); CM Fb ${fmt(f.cmFb)}, Fv ${fmt(f.cmFv)}, Fc-perp ${fmt(f.cmFcPerp)}, E ${fmt(f.cmE)}; Ct ${fmt(f.ctStrength)} on strength, ${fmt(f.ctE)} on E; ${sawn ? `CF ${fmt(f.cf, 3)}; Ci ${fmt(f.ciStrength)} on Fb and Fv, ${fmt(f.ciE)} on E` : `CV ${fmt(f.cv, 3)}`}; Cr ${fmt(f.cr)}; Cb ${fmt(f.cb, 3)}`,
      cite: [applies, FACTORS.duration, FACTORS.temperature, sawn ? FACTORS.size : glulam ? FACTORS.glulamVolume : FACTORS.volume, ...(i.incised ? [FACTORS.incising] : []), sawn ? FACTORS.repetitiveSawn : FACTORS.repetitiveScl, FACTORS.bearingArea],
    },
    {
      label: "Beam stability",
      detail: r.stability
        ? `lu = ${fmt(r.stability.luIn, 1)} in., le = ${fmt(r.stability.leIn, 1)} in. (${LOADING_WORDS[r.stability.loading]}); RB = √(le·d/b²) = ${fmt(r.stability.rb)} on a breadth of ${fmt(r.stability.breadthIn, 3)} in.; FbE = 1.20·Emin'/RB² = ${fmt(r.stability.fbE, 0)} psi; Fb* = ${fmt(r.bending.fbStar, 0)} psi; CL = ${fmt(r.bending.cl, 3)}`
        : i.compression_edge === "continuously_braced" ? "CL = 1.0: the compression edge is stated as braced along its length, with the ends kept from rotating" : "CL = 1.0: the member is no deeper than it is wide",
      cite: [FACTORS.stability, FACTORS.effectiveLength],
    },
    ...r.cases.map((c): CalcStep => ({ label: `Bending and shear, ${c.name}`, detail: `M = ${fmt(c.momentLbIn / 12, 0)} lb·ft, V = ${fmt(c.shearLb, 0)} lb; fb = M/S = ${fmt(c.fb, 0)} vs Fb' = ${fmt(c.fbAllow, 0)} psi; fv = 3V/2bd = ${fmt(c.fv, 0)} vs Fv' = ${fmt(c.fvAllow, 0)} psi`, cite: [SIMPLE_BEAM_METHOD, ...citeOf("bending"), ...citeOf("shear")] })),
    { label: "Bearing", detail: `${fmt(Math.max(r.startReactionLb, r.endReactionLb), 0)} lb on ${fmt(i.bearing_width_in ?? r.breadthIn, 3)} x ${fmt(i.bearing_length_in, 3)} in.: fc-perp = ${fmt(r.fcPerp, 0)} vs Fc-perp' = ${fmt(r.fcPerpAllow, 0)} psi`, cite: citeOf("bearing") },
    { label: "Deflection", detail: `E' = ${fmt(r.eAdjusted, 0)} psi; live ${fmt(r.liveDeflectionIn, 3)} in. vs L/${i.live_deflection_limit} = ${fmt(r.liveLimitIn, 3)} in.; ${fmt(f.kcr)} x dead + live = ${fmt(r.totalDeflectionIn, 3)} in. vs L/${i.total_deflection_limit} = ${fmt(r.totalLimitIn, 3)} in.`, cite: [...deflected, ...citeOf("total_deflection")] },
  ];

  const info = (message: string, cite: readonly Citation[] = []): CalcIssue => ({ severity: "info", message, cite });
  const warning = (message: string, cite: readonly Citation[] = []): CalcIssue => ({ severity: "warning", message, cite });
  const issues: CalcIssue[] = [
    info(WOOD_BEAM_NOTICE),
    info(WOOD_BEAM_NOT_CHECKED),
    info(edition && i.nds ? `Written to NDS ${edition}, the project's Code of Record (${i.nds.source_reference}). The design values must come from the supplement that goes with it.` : WOOD_BEAM_EDITION_NOTE),
    info("Shear is taken at the support, with no reduction for load within one depth of it. The dead load must already include the member's own weight, and any sustained part of the live load.", [nds("3.4.3.1", "uniform load near the support may be left out of the shear")]),
    ...failed.map((c): CalcIssue => ({ severity: "error", message: `${r.mark}: ${c.label} is over its limit, ${c.words} (${fmt(c.utilisation * 100, 1)}%)`, cite: c.cite })),
  ];
  if (i.plies > 1) {
    issues.push(warning(`The ${i.plies} plies are counted as sharing the load equally. Design their fastening separately.${r.stability ? (i.plies_buckle_as_one ? " Their full width is counted against buckling, so the fastening must also make them buckle as one." : " Only one ply's thickness is counted against buckling.") : ""}`));
  }
  if (i.repetitive_member) issues.push(info("The repetitive member factor is used as stated: at least three members, no more than 24 in. apart, joined by a floor, roof or other element that shares the load.", [sawn ? FACTORS.repetitiveSawn : FACTORS.repetitiveScl]));
  if (glulam) issues.push(info("Glulam: Fb is taken as Fbx+ with the tension laminations at the bottom, and Emin as the value about the weak axis. Field notches, tapers and curves are not covered.", [FACTORS.glulam]));
  if (!sawn && !glulam) {
    issues.push(warning("Some manufacturers publish an E without shear deflection. If this E is one of those, add the shear deflection by the manufacturer's method: it is not in the deflections here."));
    if (i.wet_service) issues.push(warning("Structural composite lumber may be used in wet service only where its manufacturer permits it.", [nds("8.1.4", "service conditions of structural composite lumber")]));
  }
  const editionValue = edition && i.nds ? [v("nds_edition", "NDS edition (the project's Code of Record)", edition, null, [stated("NDS Code of Record", "nds", i.nds.source_reference)])] : [];
  return citedTo(edition ?? "2018", { values: [...values, ...editionValue], steps, issues, detail: r });
}

/** A two-ply header. The design values are round sample numbers, not those of any species, grade or product. */
export const WOOD_BEAM_EXAMPLE: WoodBeamInput = {
  mark: "H-1",
  material: "sawn_lumber",
  thickness_in: 1.5,
  depth_in: 9.25,
  plies: 2,
  span_ft: 6,
  dead_plf: 150,
  live_plf: 300,
  fb_psi: 1000,
  fv_psi: 150,
  fc_perp_psi: 500,
  e_psi: 1_500_000,
  emin_psi: 550_000,
  design_value_source: "SAMPLE numbers, not a real species or grade",
  size_factor: 1,
  compression_edge: "continuously_braced",
  bearing_length_in: 3,
  live_deflection_limit: 360,
  total_deflection_limit: 240,
};

export const WOOD_BEAM_CALC = defineCalc({
  id: WOOD_BEAM_CALC_ID,
  version: WOOD_BEAM_CALC_VERSION,
  domain: "struct",
  title: "Wood beam (NDS 2018 or 2024, allowable stress design)",
  summary:
    "A simply supported rectangular wood header, joist, beam or girder, sawn lumber (one or more plies), structural composite lumber or glued laminated timber, by allowable stress design to the NDS, 2018 or the 2024 edition the project records: bending with beam stability, shear, bearing, and live and total deflection against stated limits. The engineer states Fb, Fv, Fc-perp, E and Emin and their source. A design aid.",
  codeFamily: null,
  needsModel: false,
  input: woodBeamInputSchema,
  example: WOOD_BEAM_EXAMPLE,
  run: (input) => runWoodBeam(input),
});
