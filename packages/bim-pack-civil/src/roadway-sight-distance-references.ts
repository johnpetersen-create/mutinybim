// SPDX-License-Identifier: Apache-2.0
import type { CalcReferenceCase } from "@permitzip/bim-pack/runtime";
import { ROADWAY_SIGHT_DISTANCE_CALC_ID } from "./roadway-sight-distance-id";

/**
 * Hand-worked AASHTO Green Book (7th Ed., 2018, Chapter 3) reference cases for
 * `civil.roadway_sight_distance` pinned to calc version 1.0.0.
 */
export const ROADWAY_SIGHT_DISTANCE_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: ROADWAY_SIGHT_DISTANCE_CALC_ID,
    version: "1.0.0",
    label: "55 mph rural collector on -4% downgrade with crest vertical curve (A = 7%, L = 950 ft, PASS)",
    inputs: {
      design_speed_mph: 55,
      grade_pct: -4,
      vertical_curve: {
        kind: "crest",
        g1_pct: 3,
        g2_pct: -4,
        provided_length_ft: 950,
      },
    },
    expect: {
      brake_reaction_distance_ft: { value: 202.125, unit: "ft", tol: 0.01 },
      braking_distance_ft: { value: 327.566, unit: "ft", tol: 0.05 },
      ssd_level_ft: { value: 492.021, unit: "ft", tol: 0.05 },
      ssd_ft: { value: 529.691, unit: "ft", tol: 0.05 },
      ssd_design_ft: { value: 530, unit: "ft", tol: 0 },
      vc_min_length_ft: { value: 911.041, unit: "ft", tol: 0.1 },
      vc_k_min: { value: 130.149, unit: null, tol: 0.05 },
      vc_k_provided: { value: 135.714, unit: null, tol: 0.05 },
      status: { value: "PASS" },
    },
    source: {
      kind: "hand",
      steps: [
        "AASHTO Green Book (7th Ed.) Eq. 3-3 at V = 55 mph, t = 2.5 s, a = 11.2 ft/s², G = -0.04:",
        "d_br = 1.47 × 55 × 2.5 = 202.125 ft",
        "Level braking distance: d_b,level = 55² / (30 × (11.2 / 32.2)) = 3,025 / 10.43478 = 289.896 ft -> SSD_level = 492.021 ft",
        "Downgrade braking distance: d_b = 55² / (30 × (11.2 / 32.2 - 0.04)) = 3,025 / 9.23478 = 327.566 ft",
        "SSD = 202.125 + 327.566 = 529.691 ft -> AASHTO design SSD (rounded up to 5 ft) = 530 ft",
        "Crest vertical curve (AASHTO Eq. 3-42, h1 = 3.5 ft, h2 = 2.0 ft): A = |-4 - 3| = 7%, C = 100 × (sqrt(7) + 2)² = 2,158.301",
        "L_min (L >= S) = 7 × 530² / 2,158.301 = 911.041 ft >= 530 ft (L >= S controls); K_min = 911.041 / 7 = 130.149",
        "Provided L = 950 ft >= 911.041 ft (K_provided = 135.714 <= 167 drainage limit) -> PASS",
      ],
    },
  },
  {
    calc: ROADWAY_SIGHT_DISTANCE_CALC_ID,
    version: "1.0.0",
    label: "45 mph urban arterial sag vertical curve (A = 7%, L = 600 ft) with Maneuver C DSD (PASS)",
    inputs: {
      design_speed_mph: 45,
      grade_pct: 0,
      vertical_curve: {
        kind: "sag",
        g1_pct: -4,
        g2_pct: 3,
        provided_length_ft: 600,
      },
      dsd_maneuver: "C",
    },
    expect: {
      brake_reaction_distance_ft: { value: 165.375, unit: "ft", tol: 0.01 },
      braking_distance_ft: { value: 194.063, unit: "ft", tol: 0.05 },
      ssd_ft: { value: 359.438, unit: "ft", tol: 0.05 },
      ssd_design_ft: { value: 360, unit: "ft", tol: 0 },
      vc_min_length_ft: { value: 547.573, unit: "ft", tol: 0.1 },
      vc_comfort_length_ft: { value: 304.839, unit: "ft", tol: 0.05 },
      vc_k_min: { value: 78.225, unit: null, tol: 0.05 },
      vc_k_provided: { value: 85.714, unit: null, tol: 0.05 },
      dsd_ft: { value: 675, unit: "ft", tol: 0 },
      status: { value: "PASS" },
    },
    source: {
      kind: "hand",
      steps: [
        "AASHTO Green Book (7th Ed.) Eq. 3-2/3-3 at V = 45 mph, G = 0, t = 2.5 s, a = 11.2 ft/s²:",
        "d_br = 1.47 × 45 × 2.5 = 165.375 ft; d_b = 45² / (30 × (11.2 / 32.2)) = 194.063 ft",
        "SSD = 359.438 ft -> design SSD = 360 ft",
        "Sag vertical curve (AASHTO Eq. 3-49, H = 2.0 ft, beta = 1.0 deg): A = |3 - (-4)| = 7%",
        "Denominator = 200 × (2.0 + 360 × tan(1°)) = 1,656.765; L_min = 7 × 360² / 1,656.765 = 547.573 ft >= 360 ft (L >= S controls)",
        "Rider comfort check (AASHTO Eq. 3-52): L_comfort = 7 × 45² / 46.5 = 304.839 ft (headlight sight distance governs)",
        "K_min = 547.573 / 7 = 78.225; K_provided = 600 / 7 = 85.714 <= 167 (no drainage advisory); L = 600 >= 547.573 -> PASS",
        "Decision Sight Distance (AASHTO Table 3-3, 45 mph Maneuver C): DSD = 675 ft",
      ],
    },
  },
  {
    calc: ROADWAY_SIGHT_DISTANCE_CALC_ID,
    version: "1.0.0",
    label: "50 mph horizontal curve (R = 800 ft, e = 6%, provided offset 18 ft < required HSO -> FAIL)",
    edge: true,
    inputs: {
      design_speed_mph: 50,
      grade_pct: 0,
      horizontal_curve: {
        radius_ft: 800,
        superelevation_pct: 6,
        provided_offset_ft: 18,
      },
    },
    expect: {
      ssd_ft: { value: 423.333, unit: "ft", tol: 0.05 },
      ssd_design_ft: { value: 425, unit: "ft", tol: 0 },
      hc_f_max: { value: 0.14, unit: "1", tol: 0 },
      hc_min_radius_ft: { value: 833.333, unit: "ft", tol: 0.05 },
      hc_hso_ft: { value: 28.057, unit: "ft", tol: 0.05 },
      status: { value: "FAIL" },
    },
    source: {
      kind: "hand",
      steps: [
        "AASHTO Green Book (7th Ed.) at V = 50 mph, G = 0: d_br = 1.47 × 50 × 2.5 = 183.750 ft",
        "d_b = 50² / (30 × (11.2 / 32.2)) = 239.583 ft -> SSD = 423.333 ft -> design SSD = 425 ft",
        "Table 3-7 side friction factor at 50 mph: f_max = 0.14; Eq. 3-8 R_min = 50² / (15 × (0.06 + 0.14)) = 833.333 ft (R = 800 < R_min -> FAIL)",
        "Eq. 3-38 Horizontal Sightline Offset: HSO = 800 × (1 - cos(425 / (2 × 800))) = 800 × (1 - cos(0.265625 rad)) = 28.057 ft",
        "Provided offset 18 ft < required HSO 28.057 ft -> FAIL horizontal sightline clearance",
      ],
    },
  },
  {
    calc: ROADWAY_SIGHT_DISTANCE_CALC_ID,
    version: "1.0.0",
    label: "35 mph tight residential crest curve (A = 10%, L = 220 ft < L_min -> FAIL, with PSD)",
    edge: true,
    inputs: {
      design_speed_mph: 35,
      grade_pct: 0,
      vertical_curve: {
        kind: "crest",
        g1_pct: 5,
        g2_pct: -5,
        provided_length_ft: 220,
      },
      include_passing_sight: true,
    },
    expect: {
      ssd_ft: { value: 246.021, unit: "ft", tol: 0.05 },
      ssd_design_ft: { value: 250, unit: "ft", tol: 0 },
      vc_min_length_ft: { value: 289.58, unit: "ft", tol: 0.1 },
      vc_k_min: { value: 28.958, unit: null, tol: 0.05 },
      vc_k_provided: { value: 22, unit: null, tol: 0.01 },
      psd_ft: { value: 550, unit: "ft", tol: 0 },
      status: { value: "FAIL" },
    },
    source: {
      kind: "hand",
      steps: [
        "AASHTO Green Book (7th Ed.) at V = 35 mph, G = 0: d_br = 1.47 × 35 × 2.5 = 128.625 ft",
        "d_b = 35² / (30 × (11.2 / 32.2)) = 117.396 ft -> SSD = 246.021 ft -> design SSD = 250 ft",
        "Crest curve (A = |-5 - 5| = 10%, C = 2,158.301): L_ge = 10 × 250² / 2,158.301 = 289.580 ft >= 250 ft (L >= S governs)",
        "L < S equation check: 2 × 250 - 2,158.301 / 10 = 284.170 ft; K_min = 28.958",
        "Provided L = 220 ft < 289.580 ft (K_provided = 22.0, and provided L < S = 250 ft) -> FAIL",
        "Passing Sight Distance (AASHTO Table 3-4, 35 mph two-lane highway): PSD = 550 ft",
      ],
    },
  },
];
