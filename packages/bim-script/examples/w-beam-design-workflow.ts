// A runnable, synthetic beam-sizing proposal using the model-linked calc and
// the Structural pack's approval-staged section assignment command.
import { building, defineScript, units } from "@permitzip/bim-script";

const BEAM_ID = "EXAMPLE-W-BEAM-SIZING";
const DESIGN_CALC = "struct.w_beam_design";
const SET_SECTION_COMMAND = "struct.set_w_beam_section";

// W16X26 is a drawable model designation. The calculation inputs and evidence
// below are synthetic software fixtures. Never use them for engineering design.
const SOURCE = { publication: "Synthetic W design example", release: "example-only" };
const PROPERTIES = [
  { key: "W", unit: "plf", kind: "line_load", metricUnit: "kg/m", metricScale: 1, customary: "26", metric: "38.7" },
  { key: "Ix", unit: "in4", kind: "second_moment_of_area", metricUnit: "mm4", metricScale: 1e6, customary: "301", metric: "125" },
  { key: "bf_2tf", unit: "1", kind: "ratio", metricUnit: "1", metricScale: 1, customary: "7", metric: "7" },
  { key: "h_tw", unit: "1", kind: "ratio", metricUnit: "1", metricScale: 1, customary: "44", metric: "44" },
  { key: "Zx", unit: "in3", kind: "section_modulus", metricUnit: "mm3", metricScale: 1e3, customary: "40", metric: "655" },
  { key: "Sx", unit: "in3", kind: "section_modulus", metricUnit: "mm3", metricScale: 1e3, customary: "38.4", metric: "629" },
  { key: "d", unit: "in", kind: "length", metricUnit: "mm", metricScale: 1, customary: "15.7", metric: "399" },
  { key: "tw", unit: "in", kind: "length", metricUnit: "mm", metricScale: 1, customary: "0.25", metric: "6.35" },
  { key: "ry", unit: "in", kind: "length", metricUnit: "mm", metricScale: 1, customary: "2.5", metric: "63.5" },
] as const;
const CATALOGUE = {
  id: "struct.steel_sections.synthetic-design-example",
  slot: "struct.steel_sections",
  name: "Synthetic W design example",
  columns: [
    { key: "record", label: "Record" },
    { key: "family", label: "Shape family" },
    { key: "manual", label: "Manual designation" },
    { key: "edi", label: "EDI designation" },
    { key: "metric_manual", label: "Metric manual designation" },
    { key: "metric_edi", label: "Metric EDI designation" },
    { key: "special_note", label: "Special note" },
    { key: "source_publication", label: "Source publication" },
    { key: "source_release", label: "Source release" },
    { key: "source_consistent_with", label: "Consistent with" },
    { key: "source_release_date", label: "Source release date" },
    { key: "source_notice", label: "Source notice" },
    { key: "verification_state", label: "Verification model" },
    { key: "verification_note", label: "Legacy verification note" },
    ...PROPERTIES.flatMap((property) => [
      { key: `customary:${property.key}`, label: `${property.key} (customary)`, unit: property.unit },
      { key: `metric:${property.key}`, label: `${property.key} (metric)`, unit: property.metricUnit },
      { key: `verification:${property.key}`, label: `${property.key} property verification evidence` },
    ]),
  ],
  rows: [
    ["catalogue", null, null, null, null, null, null, SOURCE.publication, SOURCE.release, "fabricated example values", null, "Not AISC data or engineering verification.", "property-level", null, ...PROPERTIES.flatMap(() => [null, null, null])],
    ["shape", "W", "W16X26", "W16X26", "W16X26-METRIC", "W16X26-METRIC", "F", null, null, null, null, null, null, null,
      ...PROPERTIES.flatMap((property) => [property.customary, property.metric, JSON.stringify({
        state: "verified",
        designation: "W16X26",
        family: "W",
        propertyKey: property.key,
        unit: property.unit,
        kind: property.kind,
        metricUnit: property.metricUnit,
        metricScale: property.metricScale,
        sourcePublication: SOURCE.publication,
        sourceRelease: SOURCE.release,
        sourceValue: property.customary,
        metricValue: property.metric,
        evidence: {
          method: "other",
          reference: "Synthetic example fixture",
          location: `W16X26 ${property.key}`,
          checkedBy: "Example fixture only",
          checkedAt: "2026-01-01T00:00:00.000Z",
          note: "Fabricated software fixture; not AISC data or engineering evidence.",
        },
      })]),
    ],
  ],
  citation: { source: SOURCE.publication, section: "fabricated example values", edition: SOURCE.release },
} as const;

const DESIGN_INPUT = {
  beam_id: BEAM_ID,
  catalogue: CATALOGUE,
  candidate_designations: ["W16X26"],
  design_basis: "LRFD",
  fy_ksi: 50,
  e_ksi: 29000,
  unbraced_length_ft: 8,
  mu_excluding_self_weight_kip_ft: 80,
  vu_excluding_self_weight_kip: 20,
  strength_self_weight_factor: 1.2,
  restraints: {
    support_rotation: "restrained",
    segment_ends: "both_ends_lateral_or_twist_braced",
    load_height: "shear_center",
    bending_axis: "major",
    support_condition: "simple_span",
    composite_action: "none",
    other_actions: "none",
    section_condition: "intact",
    web_transverse_stiffeners: "none",
  },
  service_loads_complete: true,
  service_dead: { uniform_plf: 100, point_loads: [] },
  service_live: { uniform_plf: 500, point_loads: [] },
  service_equipment: { uniform_plf: 0, point_loads: [] },
  live_limit_denominator: 360,
  total_limit_denominator: 240,
} as const;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["beam"], calc: ["struct.w_beam_design"] },
  parameters: {},
  run(ctx) {
    const prior = ctx.model.find(BEAM_ID);
    if (prior) {
      if (prior.kind !== "beam") throw new Error("The example beam id is already used by a non-beam element.");
      const section = typeof prior.values?.["struct.section"] === "string" ? prior.values["struct.section"] : null;
      ctx.report("Synthetic W-beam sizing example", { beam: BEAM_ID, alreadyApplied: section !== null, currentSection: section });
      ctx.label("W-beam sizing example already exists; inspect it before re-running");
      return;
    }

    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Synthetic W-beam level", elevation: units.ft(0) });
    building.beam(ctx, {
      id: BEAM_ID,
      level,
      from: { x: units.ft(0), y: units.ft(0) },
      to: { x: units.ft(20), y: units.ft(0) },
      classId: "struct.beam_steel",
      mark: "SYN-B1",
    });

    const designInput = { ...DESIGN_INPUT, beam_id: BEAM_ID };
    const preview = ctx.calc({ calc: DESIGN_CALC, inputs: designInput });
    if (!preview.ok) throw new Error(preview.reason);
    const result = preview.run.detail as {
      status: string;
      selected_designation: string | null;
      selected_weight_plf: number | null;
      catalogue: { publication: string; release: string };
      diagnostics: readonly string[];
      candidates: readonly { designation: string; status: string; diagnostics: readonly string[] }[];
    };
    if (result.status !== "selected" || !result.selected_designation) {
      throw new Error("The synthetic design did not establish a passing W-section: " + result.candidates.map((candidate) => `${candidate.designation} (${candidate.status}): ${candidate.diagnostics.join(" ")}`).join(" "));
    }

    ctx.edit({
      type: SET_SECTION_COMMAND,
      beam_id: BEAM_ID,
      designation: result.selected_designation,
      mode: "initial",
      run_key: preview.run.runKey,
      catalogue_publication: result.catalogue.publication,
      catalogue_release: result.catalogue.release,
      reason: "Initial calculation-selected synthetic section; inspect the calc report and approve the edit.",
      design_input: designInput,
    });
    ctx.report("Synthetic W-beam sizing proposal", {
      warning: "The catalogue values and verification evidence are fabricated software fixtures, not AISC data or an engineering design.",
      beam: BEAM_ID,
      selectedSection: result.selected_designation,
      selectedWeightPlf: result.selected_weight_plf,
      calcRunKey: preview.run.runKey,
      proposal: "Section assignment is staged in this script output. It changes the model only after the host's normal approval.",
    });
    ctx.label("Review the synthetic W-beam sizing proposal");
  },
});
