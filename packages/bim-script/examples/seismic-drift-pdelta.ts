// SPDX-License-Identifier: Apache-2.0
/**
 * ASCE/SEI 7-22 §12.8.6 story drift, Table 12.12-1 allowable drift check, and
 * §12.8.7 P-Delta stability coefficient (`struct.asce7_seismic_drift`) via
 * `structural.seismicDriftCheck` and `structural.seismicDriftBlock`, plus a
 * live calculation block placed on a new sheet.
 *
 * Every code/table coefficient (`cd`, `ie`, optional `allowable_drift_ratio`,
 * optional `beta`) goes in with its explicit `{ value, source }`; none are
 * hardcoded from tables silently. Omitting `allowable_drift_ratio` or per-story
 * `gravity_load_px_kip` / `story_shear_vx_kip` returns `null` / `"not_checked"`
 * with explicit `"Not checked"` warnings, never silent zero.
 *
 * Run it: `npm run example -- seismic-drift-pdelta`
 */
import { defineScript, documents, structural, units } from "@permitzip/bim-script";

const BASIS = "Synthetic frame basis (use project structural analysis and ASCE 7-22 tables)";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "S-793", maxLength: 20 } },
  run(ctx, params) {
    ctx.label("Seismic story drift and P-Delta stability on a new sheet");
    ctx.note({
      publicNote:
        "Run ASCE 7-22 §12.8.6 story drift and §12.8.7 P-Delta stability checks via structural.seismicDriftCheck on synthetic 3-story inputs, demonstrate amplify and drift-only (Not checked) cases, and place the live calculation block on a new sheet.",
    });

    const passingInputs = {
      cd: { value: 4.0, source: "ASCE 7-22 Table 12.2-1 (example C_d = 4.0)" },
      ie: { value: 1.0, source: "ASCE 7-22 Table 1.5-2, Risk Category II (example value)" },
      allowable_drift_ratio: { value: 0.02, source: "ASCE 7-22 Table 12.12-1, Risk Category II other structures (0.020 h_sx)" },
      stories: [
        { name: "Story 1", story_height_ft: 15, elastic_displacement_in: 0.45, gravity_load_px_kip: 1500, story_shear_vx_kip: 300 },
        { name: "Story 2", story_height_ft: 12, elastic_displacement_in: 0.9, gravity_load_px_kip: 1000, story_shear_vx_kip: 240 },
        { name: "Story 3 (Roof)", story_height_ft: 12, elastic_displacement_in: 1.26, gravity_load_px_kip: 500, story_shear_vx_kip: 120 },
      ],
    };

    const passing = structural.seismicDriftCheck(ctx, passingInputs);
    const checked = ctx.calcs().find((c) => c.id === "struct.asce7_seismic_drift")?.references.count ?? 0;

    ctx.report("Seismic drift & P-Delta (ASCE 7-22 §12.8.6 & §12.8.7)", {
      passes: passing.passes,
      governing_pdelta_status: passing.governingPDeltaStatus,
      theta_max: passing.detail.thetaMax,
      max_drift_ratio: passing.detail.maxDriftRatio,
      max_drift_utilization: passing.detail.maxDriftUtilization,
      max_theta: passing.detail.maxTheta,
      stories: passing.detail.stories.map((st) => ({
        name: st.name,
        delta_x_in: st.amplifiedDisplacementIn,
        drift_in: st.driftIn,
        drift_ratio: st.driftRatio,
        theta: st.theta,
        pdelta_status: st.pdeltaStatus,
        drift_pass: st.driftPass,
      })),
      reference_cases: checked,
    });

    // Drift-only run omitting allowable_drift_ratio and P_x/V_x: honest "Not checked" warnings, zero fabricated values.
    const driftOnly = structural.seismicDriftCheck(ctx, {
      cd: { value: 5.5, source: `${BASIS}: ASCE 7-22 Table 12.2-1` },
      ie: { value: 1.0, source: `${BASIS}: ASCE 7-22 Table 1.5-2` },
      stories: [
        { name: "Level 2", story_height_ft: 14, elastic_displacement_in: 0.35 },
        { name: "Roof", story_height_ft: 12, elastic_displacement_in: 0.65 },
      ],
    });
    ctx.report("Drift-only (unchecked allowable & P-Delta)", {
      passes: driftOnly.passes,
      governing_pdelta_status: driftOnly.governingPDeltaStatus,
      max_drift_ratio: driftOnly.detail.maxDriftRatio,
      max_theta: driftOnly.detail.maxTheta,
      warnings: driftOnly.calculation.ok ? driftOnly.calculation.run.issues.filter((i) => i.severity === "warning").map((i) => i.message) : [],
    });

    // Place the live calculation sheet block via structural.seismicDriftBlock + documents.placeCalcBlock.
    const block = structural.seismicDriftBlock({ ...passingInputs, mark: "Synthetic 3-story frame" });
    const sheet = documents.sheet(ctx, { number: params.sheet, name: "SEISMIC DRIFT & P-DELTA (SYNTHETIC CASE)" });
    documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(20) }, {
      title: block.title,
      options: block.options,
    });
  },
});
