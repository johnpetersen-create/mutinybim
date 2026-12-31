// SPDX-License-Identifier: Apache-2.0
import type { CalcReferenceCase } from "@permitzip/bim-pack/runtime";
import { SEISMIC_DRIFT_CALC_ID } from "./seismic-drift-id";

const SRC = "Synthetic value for a hand-worked reference case";
const s = (value: number) => ({ value, source: SRC });

/**
 * `struct.asce7_seismic_drift`, worked by hand from ASCE/SEI 7-22 §12.8.6
 * (Eq. 12.8-15), Table 12.12-1 (allowable story drift) and §12.8.7
 * (Eq. 12.8-16 stability coefficient θ, Eq. 12.8-17 upper limit θ_max,
 * and drift amplification a_d = 1 / (1 - θ)).
 *
 * Four hand-worked cases cover:
 * 1. Passing 3-story building in the θ <= 0.10 (`not_required`) regime.
 * 2. Building in the 0.10 < θ <= θ_max (`amplify`) regime verifying a_d = 1/(1-θ)
 *    and amplified drift check against Δ_a.
 * 3. Potentially unstable building exceeding θ_max (`potentially_unstable`),
 *    also verifying the θ_max = 0.25 cap when 0.5 / (β·C_d) > 0.25.
 * 4. Drift-only run omitting P_x/V_x and allowable_drift_ratio, verifying
 *    honest `not_checked` status with zero fabricated values.
 */
export const SEISMIC_DRIFT_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: SEISMIC_DRIFT_CALC_ID,
    // Pin independently so any calc version bump requires re-verifying the reference cases.
    version: "1.0.0",
    label: "3-story building passing drift and P-Delta (θ <= 0.10, not_required)",
    inputs: {
      cd: s(4.0),
      ie: s(1.0),
      allowable_drift_ratio: s(0.02),
      stories: [
        { name: "Story 1", story_height_ft: 15, elastic_displacement_in: 0.45, gravity_load_px_kip: 1500, story_shear_vx_kip: 300 },
        { name: "Story 2", story_height_ft: 12, elastic_displacement_in: 0.9, gravity_load_px_kip: 1000, story_shear_vx_kip: 240 },
        { name: "Story 3 (Roof)", story_height_ft: 12, elastic_displacement_in: 1.26, gravity_load_px_kip: 500, story_shear_vx_kip: 120 },
      ],
    },
    expect: {
      beta_used: { value: 1.0, unit: "ratio", tol: 1e-6 },
      theta_max: { value: 0.125, unit: "ratio", tol: 1e-4 },
      story_1_delta_x_in: { value: 1.8, unit: "in", tol: 1e-4 },
      story_1_drift_in: { value: 1.8, unit: "in", tol: 1e-4 },
      story_1_drift_ratio: { value: 0.01, unit: "ratio", tol: 1e-6 },
      story_1_theta: { value: 0.0125, unit: "ratio", tol: 1e-4 },
      story_1_pdelta_status: { value: "not_required" },
      story_1_allowable_drift_in: { value: 3.6, unit: "in", tol: 1e-4 },
      story_1_drift_utilization: { value: 0.5, unit: "ratio", tol: 1e-4 },
      story_2_delta_x_in: { value: 3.6, unit: "in", tol: 1e-4 },
      story_2_drift_in: { value: 1.8, unit: "in", tol: 1e-4 },
      story_2_drift_ratio: { value: 0.0125, unit: "ratio", tol: 1e-6 },
      story_2_theta: { value: 0.013, unit: "ratio", tol: 1e-4 },
      story_2_drift_utilization: { value: 0.625, unit: "ratio", tol: 1e-4 },
      story_3_delta_x_in: { value: 5.04, unit: "in", tol: 1e-4 },
      story_3_drift_in: { value: 1.44, unit: "in", tol: 1e-4 },
      story_3_drift_ratio: { value: 0.01, unit: "ratio", tol: 1e-6 },
      story_3_theta: { value: 0.0104, unit: "ratio", tol: 1e-4 },
      max_drift_in: { value: 1.8, unit: "in", tol: 1e-4 },
      max_drift_ratio: { value: 0.0125, unit: "ratio", tol: 1e-6 },
      max_drift_utilization: { value: 0.625, unit: "ratio", tol: 1e-4 },
      max_theta: { value: 0.013, unit: "ratio", tol: 1e-4 },
      max_amplification_factor: { value: 1.0, unit: "ratio", tol: 1e-4 },
      governing_pdelta_status: { value: "not_required" },
      drift_passes: { value: true },
      pdelta_passes: { value: true },
      passes: { value: true },
    },
    source: {
      kind: "hand",
      steps: [
        "§12.8.7: β omitted => conservative default β = 1.0; Eq. 12.8-17 θ_max = min(0.5/(1.0×4.0), 0.25) = 0.125",
        "Eq. 12.8-15 (C_d = 4.0, I_e = 1.0): δ_1 = 1.80 in, δ_2 = 3.60 in, δ_3 = 5.04 in => Δ_1 = 1.80 in, Δ_2 = 1.80 in, Δ_3 = 1.44 in",
        "Drift ratios: Δ_1/180 = 0.0100, Δ_2/144 = 0.0125, Δ_3/144 = 0.0100; allowable Δ_a = 0.020·h_sx = 3.60, 2.88, 2.88 in => max util = 1.80/2.88 = 0.625 (PASS)",
        "Eq. 12.8-16: θ_1 = 1500×1.80×1/(300×180×4) = 0.0125; θ_2 = 1000×1.80×1/(240×144×4) = 0.01302; θ_3 = 500×1.44×1/(120×144×4) = 0.01042 — all <= 0.10 => not_required",
      ],
    },
  },
  {
    calc: SEISMIC_DRIFT_CALC_ID,
    version: "1.0.0",
    label: "2-story building in 0.10 < θ <= θ_max amplify regime verifying a_d = 1/(1-θ) and amplified drift check",
    inputs: {
      cd: s(2.5),
      ie: s(1.0),
      beta: s(1.0),
      allowable_drift_ratio: s(0.02),
      stories: [
        { name: "Story 1", story_height_ft: 12, elastic_displacement_in: 1.008, gravity_load_px_kip: 4000, story_shear_vx_kip: 200 },
        { name: "Story 2", story_height_ft: 12, elastic_displacement_in: 1.728, gravity_load_px_kip: 2000, story_shear_vx_kip: 120 },
      ],
    },
    expect: {
      theta_max: { value: 0.2, unit: "ratio", tol: 1e-4 },
      story_1_drift_in: { value: 2.52, unit: "in", tol: 1e-4 },
      story_1_theta: { value: 0.14, unit: "ratio", tol: 1e-4 },
      story_1_pdelta_status: { value: "amplify" },
      story_1_amplification_factor: { value: 1.1628, unit: "ratio", tol: 1e-4 },
      story_1_design_drift_in: { value: 2.9302, unit: "in", tol: 1e-4 },
      story_1_design_drift_ratio: { value: 0.020349, unit: "ratio", tol: 1e-5 },
      story_1_drift_utilization: { value: 1.0174, unit: "ratio", tol: 1e-4 },
      story_1_drift_pass: { value: false },
      story_2_drift_in: { value: 1.8, unit: "in", tol: 1e-4 },
      story_2_theta: { value: 0.0833, unit: "ratio", tol: 1e-4 },
      story_2_pdelta_status: { value: "not_required" },
      story_2_amplification_factor: { value: 1.0, unit: "ratio", tol: 1e-4 },
      story_2_drift_utilization: { value: 0.625, unit: "ratio", tol: 1e-4 },
      story_2_drift_pass: { value: true },
      max_theta: { value: 0.14, unit: "ratio", tol: 1e-4 },
      max_amplification_factor: { value: 1.1628, unit: "ratio", tol: 1e-4 },
      max_drift_utilization: { value: 1.0174, unit: "ratio", tol: 1e-4 },
      governing_pdelta_status: { value: "amplify" },
      drift_passes: { value: false },
      pdelta_passes: { value: true },
      passes: { value: false },
    },
    source: {
      kind: "hand",
      steps: [
        "Eq. 12.8-17: θ_max = min(0.5/(1.0×2.5), 0.25) = 0.2000",
        "Story 1: δ_1 = 2.5×1.008/1.0 = 2.52 in; h_s1 = 144 in; Δ_a = 0.020×144 = 2.88 in (unamplified 2.52 <= 2.88)",
        "Eq. 12.8-16 Story 1: θ_1 = 4000×2.52×1.0/(200×144×2.5) = 0.1400 in (0.10, 0.20] => amplify with a_d = 1/(1 - 0.14) = 1/0.86 = 1.1628",
        "Amplified Story 1 drift: Δ_1,amp = 2.52/0.86 = 2.9302 in > Δ_a = 2.88 in (ratio = 0.020349, util = 1.0174 => FAIL)",
        "Story 2: δ_2 = 2.5×1.728 = 4.32 in => Δ_2 = 1.80 in; θ_2 = 2000×1.80/(120×144×2.5) = 0.0833 <= 0.10 => not_required, util = 0.625 (PASS)",
      ],
    },
  },
  {
    calc: SEISMIC_DRIFT_CALC_ID,
    version: "1.0.0",
    edge: true,
    label: "Potentially unstable story exceeding θ_max with 0.25 cap governing Eq. 12.8-17",
    inputs: {
      cd: s(2.0),
      ie: s(1.25),
      beta: s(0.8),
      allowable_drift_ratio: s(0.015),
      stories: [
        { name: "Story 1", story_height_ft: 12, elastic_displacement_in: 1.44, gravity_load_px_kip: 6000, story_shear_vx_kip: 200 },
      ],
    },
    expect: {
      theta_max: { value: 0.25, unit: "ratio", tol: 1e-4 },
      story_1_delta_x_in: { value: 2.304, unit: "in", tol: 1e-4 },
      story_1_drift_in: { value: 2.304, unit: "in", tol: 1e-4 },
      story_1_drift_ratio: { value: 0.016, unit: "ratio", tol: 1e-6 },
      story_1_allowable_drift_in: { value: 2.16, unit: "in", tol: 1e-4 },
      story_1_drift_utilization: { value: 1.0667, unit: "ratio", tol: 1e-4 },
      story_1_theta: { value: 0.3, unit: "ratio", tol: 1e-4 },
      story_1_pdelta_status: { value: "potentially_unstable" },
      max_theta: { value: 0.3, unit: "ratio", tol: 1e-4 },
      governing_pdelta_status: { value: "potentially_unstable" },
      drift_passes: { value: false },
      pdelta_passes: { value: false },
      passes: { value: false },
    },
    source: {
      kind: "hand",
      steps: [
        "Eq. 12.8-17: 0.5/(β·C_d) = 0.5/(0.8×2.0) = 0.3125 > 0.25 => capped at θ_max = 0.2500",
        "Eq. 12.8-15: δ_1 = 2.0×1.44/1.25 = 2.304 in = Δ_1; h_s1 = 144 in => Δ_1/h_s1 = 0.0160; Δ_a = 0.015×144 = 2.16 in (util = 1.0667 => FAIL)",
        "Eq. 12.8-16: θ_1 = 6000×2.304×1.25/(200×144×2.0) = 17,280/57,600 = 0.3000 > θ_max = 0.25 => potentially_unstable (redesign required)",
      ],
    },
  },
  {
    calc: SEISMIC_DRIFT_CALC_ID,
    version: "1.0.0",
    label: "Drift-only run omitting P_x/V_x and allowable_drift_ratio (not_checked, no fabricated values)",
    inputs: {
      cd: s(5.5),
      ie: s(1.0),
      stories: [
        { name: "Level 2", story_height_ft: 14, elastic_displacement_in: 0.35 },
        { name: "Roof", story_height_ft: 12, elastic_displacement_in: 0.65 },
      ],
    },
    expect: {
      beta_used: { value: 1.0, unit: "ratio", tol: 1e-6 },
      theta_max: { value: 0.0909, unit: "ratio", tol: 1e-4 },
      story_1_delta_x_in: { value: 1.925, unit: "in", tol: 1e-4 },
      story_1_drift_in: { value: 1.925, unit: "in", tol: 1e-4 },
      story_1_drift_ratio: { value: 0.011458, unit: "ratio", tol: 1e-5 },
      story_1_pdelta_status: { value: "not_checked" },
      story_2_delta_x_in: { value: 3.575, unit: "in", tol: 1e-4 },
      story_2_drift_in: { value: 1.65, unit: "in", tol: 1e-4 },
      story_2_drift_ratio: { value: 0.011458, unit: "ratio", tol: 1e-5 },
      story_2_pdelta_status: { value: "not_checked" },
      max_drift_in: { value: 1.925, unit: "in", tol: 1e-4 },
      max_drift_ratio: { value: 0.011458, unit: "ratio", tol: 1e-5 },
      governing_pdelta_status: { value: "not_checked" },
    },
    source: {
      kind: "hand",
      steps: [
        "Eq. 12.8-17 (β = 1.0 default, C_d = 5.5): θ_max = min(0.5/5.5, 0.25) = 0.0909",
        "Eq. 12.8-15: δ_1 = 5.5×0.35 = 1.925 in (Δ_1 = 1.925 in, h_s1 = 168 in => ratio = 0.011458); δ_2 = 5.5×0.65 = 3.575 in (Δ_2 = 1.65 in, h_s2 = 144 in => ratio = 0.011458)",
        "allowable_drift_ratio and P_x/V_x omitted => max_drift_utilization = null, max_theta = null, governing_pdelta_status = not_checked, passes = null with explicit Not checked warnings",
      ],
    },
  },
];
