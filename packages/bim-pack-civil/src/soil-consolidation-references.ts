// SPDX-License-Identifier: Apache-2.0
import type { CalcReferenceCase } from "@permitzip/bim-pack/runtime";
import { SOIL_CONSOLIDATION_CALC_ID } from "./soil-consolidation-id";

/**
 * Hand-worked reference cases for `civil.soil_consolidation` (v1.0.0) per
 * USACE EM 1110-1-1904 (Settlement Analysis) and FHWA-NHI-06-088 (Soils and
 * Foundations / GEC-5).
 *
 * Covers:
 * 1. Normally consolidated soft marine clay (double drainage, PASS)
 * 2. Overconsolidated stiff clay staying elastic below sigma'_p (OCR = 3.0, PASS)
 * 3. Overconsolidated clay yielding past sigma'_p (single drainage, FAIL, surcharge recommended)
 * 4. Edge: long-term 50-year secondary compression creep in organic clay (fast primary + creep)
 */
export const SOIL_CONSOLIDATION_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: SOIL_CONSOLIDATION_CALC_ID,
    version: "1.0.0",
    label: "Normally consolidated soft marine clay (H0 = 20 ft, double drainage, PASS)",
    inputs: {
      mark: "B-1",
      layer_thickness_ft: 20,
      initial_void_ratio: 1.1,
      compression_index_cc: 0.35,
      initial_effective_stress_psf: 1200,
      delta_stress_psf: 800,
      drainage: "double",
      cv_ft2_per_day: 0.08,
      elapsed_time_years: 1.0,
      allowable_total_settlement_in: 12.0,
    },
    expect: {
      ocr: { value: 1.0, unit: "1", tol: 0.001 },
      final_effective_stress: { value: 2000, unit: "psf", tol: 0.1 },
      consolidation_regime: { value: "normally_consolidated" },
      primary_settlement: { value: 8.874, unit: "in", tol: 0.01 },
      skempton_corrected_settlement: { value: 8.874, unit: "in", tol: 0.01 },
      total_settlement: { value: 8.874, unit: "in", tol: 0.01 },
      drainage_path: { value: 10, unit: "ft", tol: 0.001 },
      time_to_fifty_pct: { value: 0.673, unit: null, tol: 0.005 },
      time_to_ninety_pct: { value: 2.902, unit: null, tol: 0.01 },
      degree_at_elapsed: { value: 60.57, unit: "%", tol: 0.1 },
      settlement_at_elapsed: { value: 5.375, unit: "in", tol: 0.01 },
      residual_primary_settlement: { value: 3.499, unit: "in", tol: 0.01 },
      surcharge_recommended: { value: false },
      status: { value: "PASS" },
    },
    source: {
      kind: "hand",
      steps: [
        "USACE EM 1110-1-1904 Case 1 (normally consolidated): sigma'_p defaults to sigma'_v0 = 1,200 psf -> OCR = 1.0, sigma'_vf = 1,200 + 800 = 2,000 psf",
        "Primary consolidation: Sc = (Cc * H0 / (1 + e0)) * log10(2000 / 1200) = (0.35 * 20 / 2.10) * 0.221849 = 0.73950 ft = 8.8739 in (<= 12.0 in PASS)",
        "Double drainage: H_dr = H0 / 2 = 10.0 ft; with cv = 0.08 ft2/day and 365.25 days/yr: cv * 365.25 = 29.22 ft2/yr",
        "Terzaghi exact series: Tv(50%) = 0.19673 -> t50 = 0.19673 * 100 / 29.22 = 0.6733 yr; Tv(90%) = 0.84809 -> t90 = 0.84809 * 100 / 29.22 = 2.9024 yr",
        "At t = 1.0 yr: Tv = 29.22 / 100 = 0.2922 -> U = 60.57%, S(1 yr) = 8.8739 * 0.6057 = 5.375 in, residual = 3.499 in (<= 12.0 in, surcharge not required)",
      ],
    },
  },
  {
    calc: SOIL_CONSOLIDATION_CALC_ID,
    version: "1.0.0",
    label: "Overconsolidated stiff clay staying elastic below sigma'_p (OCR = 3.0, PASS)",
    inputs: {
      mark: "B-2",
      layer_thickness_ft: 15,
      initial_void_ratio: 0.9,
      compression_index_cc: 0.25,
      recompression_index_cr: 0.04,
      initial_effective_stress_psf: 1500,
      preconsolidation_pressure_psf: 4500,
      delta_stress_psf: 1200,
      drainage: "double",
      cv_ft2_per_day: 0.12,
      elapsed_time_years: 1.0,
      allowable_total_settlement_in: 1.0,
    },
    expect: {
      ocr: { value: 3.0, unit: "1", tol: 0.001 },
      final_effective_stress: { value: 2700, unit: "psf", tol: 0.1 },
      consolidation_regime: { value: "overconsolidated_elastic" },
      primary_settlement: { value: 0.967, unit: "in", tol: 0.005 },
      total_settlement: { value: 0.967, unit: "in", tol: 0.005 },
      drainage_path: { value: 7.5, unit: "ft", tol: 0.001 },
      time_to_fifty_pct: { value: 0.252, unit: null, tol: 0.005 },
      time_to_ninety_pct: { value: 1.088, unit: null, tol: 0.01 },
      degree_at_elapsed: { value: 88.15, unit: "%", tol: 0.1 },
      surcharge_recommended: { value: false },
      status: { value: "PASS" },
    },
    source: {
      kind: "hand",
      steps: [
        "USACE EM 1110-1-1904 Case 2 (overconsolidated elastic): OCR = 4,500 / 1,500 = 3.0; sigma'_vf = 1,500 + 1,200 = 2,700 psf <= 4,500 psf",
        "Primary consolidation on recompression branch only: Sc = (Cr * H0 / (1 + e0)) * log10(2700 / 1500) = (0.04 * 15 / 1.90) * 0.255273 = 0.08061 ft = 0.9673 in (<= 1.0 in PASS)",
        "Double drainage: H_dr = 7.5 ft (H_dr^2 = 56.25 ft2); cv * 365.25 = 0.12 * 365.25 = 43.83 ft2/yr",
        "t50 = 0.19673 * 56.25 / 43.83 = 0.2525 yr; t90 = 0.84809 * 56.25 / 43.83 = 1.0884 yr; at t = 1.0 yr Tv = 0.7792 -> U = 88.15%",
      ],
    },
  },
  {
    calc: SOIL_CONSOLIDATION_CALC_ID,
    version: "1.0.0",
    label: "Overconsolidated clay yielding past sigma'_p (single drainage, FAIL, surcharge recommended)",
    inputs: {
      mark: "B-3",
      layer_thickness_ft: 18,
      initial_void_ratio: 0.95,
      compression_index_cc: 0.32,
      recompression_index_cr: 0.06,
      initial_effective_stress_psf: 1000,
      preconsolidation_pressure_psf: 1600,
      delta_stress_psf: 1800,
      drainage: "single",
      cv_ft2_per_day: 0.05,
      elapsed_time_years: 1.0,
      allowable_total_settlement_in: 2.0,
    },
    expect: {
      ocr: { value: 1.6, unit: "1", tol: 0.001 },
      final_effective_stress: { value: 2800, unit: "psf", tol: 0.1 },
      consolidation_regime: { value: "overconsolidated_yielding" },
      primary_settlement: { value: 9.971, unit: "in", tol: 0.01 },
      total_settlement: { value: 9.971, unit: "in", tol: 0.01 },
      drainage_path: { value: 18, unit: "ft", tol: 0.001 },
      time_to_fifty_pct: { value: 3.49, unit: null, tol: 0.01 },
      time_to_ninety_pct: { value: 15.046, unit: null, tol: 0.02 },
      degree_at_elapsed: { value: 26.79, unit: "%", tol: 0.1 },
      residual_primary_settlement: { value: 7.3, unit: "in", tol: 0.02 },
      surcharge_recommended: { value: true },
      status: { value: "FAIL" },
    },
    source: {
      kind: "hand",
      steps: [
        "USACE EM 1110-1-1904 Case 3 (overconsolidated yielding past sigma'_p): OCR = 1,600 / 1,000 = 1.6; sigma'_vf = 1,000 + 1,800 = 2,800 psf > 1,600 psf",
        "Void ratio change: delta_e = Cr * log10(1600 / 1000) + Cc * log10(2800 / 1600) = 0.06 * 0.204120 + 0.32 * 0.243038 = 0.012247 + 0.077772 = 0.090019",
        "Primary consolidation: Sc = (0.090019 / 1.95) * 18 * 12 = 9.9714 in (> 2.0 in allowable -> FAIL)",
        "Single drainage: H_dr = H0 = 18.0 ft (H_dr^2 = 324 ft2); cv * 365.25 = 0.05 * 365.25 = 18.2625 ft2/yr",
        "t50 = 0.19673 * 324 / 18.2625 = 3.4903 yr; t90 = 0.84809 * 324 / 18.2625 = 15.0461 yr; at t = 1 yr Tv = 0.05637 -> U = 26.79%, residual = 7.300 in > 2.0 in -> surcharge recommended",
      ],
    },
  },
  {
    calc: SOIL_CONSOLIDATION_CALC_ID,
    version: "1.0.0",
    label: "Long-term 50-year secondary compression creep in organic clay (fast primary + creep)",
    edge: true,
    inputs: {
      mark: "B-4-ORG",
      layer_thickness_ft: 12,
      initial_void_ratio: 1.4,
      compression_index_cc: 0.4,
      initial_effective_stress_psf: 900,
      delta_stress_psf: 500,
      drainage: "double",
      cv_ft2_per_day: 0.25,
      elapsed_time_years: 1.0,
      secondary_compression_index_ca: 0.015,
      design_life_years: 50,
      allowable_total_settlement_in: 12.0,
    },
    expect: {
      consolidation_regime: { value: "normally_consolidated" },
      primary_settlement: { value: 4.605, unit: "in", tol: 0.01 },
      end_of_primary_void_ratio: { value: 1.323, unit: "1", tol: 0.005 },
      time_to_ninety_pct: { value: 0.334, unit: null, tol: 0.005 },
      secondary_settlement: { value: 2.022, unit: "in", tol: 0.01 },
      total_settlement: { value: 6.627, unit: "in", tol: 0.01 },
      residual_total_settlement: { value: 2.029, unit: "in", tol: 0.01 },
      surcharge_recommended: { value: false },
      status: { value: "PASS" },
    },
    source: {
      kind: "hand",
      steps: [
        "Normally consolidated organic clay: sigma'_v0 = 900 psf, delta_sigma = 500 psf, sigma'_vf = 1,400 psf",
        "Primary consolidation: delta_e = 0.40 * log10(1400 / 900) = 0.40 * 0.191886 = 0.076754; Sc = (0.076754 / 2.40) * 144 = 4.6053 in",
        "End-of-primary void ratio: e_p = e0 - delta_e = 1.40 - 0.076754 = 1.3232",
        "Double drainage: H_dr = 6.0 ft (H_dr^2 = 36 ft2), cv * 365.25 = 91.3125 ft2/yr -> t_p = t90 = 0.84809 * 36 / 91.3125 = 0.3344 yr",
        "Secondary compression creep over 50 yr design life: Ss = (Ca * H0 / (1 + e_p)) * log10(t2 / t_p) = (0.015 * 144 / 2.3232) * log10(50 / 0.3344) = 0.9297 * 2.1748 = 2.0219 in",
        "Total long-term settlement = 4.6053 + 2.0219 = 6.6272 in (<= 12.0 in PASS)",
      ],
    },
  },
];
