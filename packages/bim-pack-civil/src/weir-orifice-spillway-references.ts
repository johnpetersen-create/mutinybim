// SPDX-License-Identifier: Apache-2.0
import type { CalcReferenceCase } from "@permitzip/bim-pack/runtime";
import { WEIR_ORIFICE_SPILLWAY_CALC_ID, WEIR_ORIFICE_SPILLWAY_VERSION } from "./weir-orifice-spillway-id";

/**
 * Four hand-worked USBR Design of Small Dams / FHWA HDS-4 / HEC-22 hydraulic
 * weir, orifice, and multi-stage outlet spillway rating curve reference cases,
 * pinned to version `1.0.0`:
 *
 * 1. Two-stage detention riser: 12-in circular low-flow orifice + 8-ft
 *    sharp-crested rectangular weir with 2 end contractions, free discharge,
 *    45 cfs design inflow -> PASS with freeboard > 1.0 ft.
 * 2. USBR Ogee dam spillway: 40-ft crest, Hd = 5.0 ft, C0 = 3.90, 1,800 cfs
 *    design inflow -> PASS.
 * 3. Submerged broad-crested emergency spillway with high tailwater (102.5 ft):
 *    Villemonte reduction drops allowable capacity from 148.09 cfs to 85.39 cfs
 *    (< 120 cfs inflow), violating 1.0 ft freeboard -> FAIL.
 * 4. Edge case: 90° V-notch water-quality weir + 2-ft Cipolletti secondary weir
 *    at 2.5 cfs low-flow check -> PASS.
 */

export const WEIR_ORIFICE_SPILLWAY_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: WEIR_ORIFICE_SPILLWAY_CALC_ID,
    version: WEIR_ORIFICE_SPILLWAY_VERSION,
    label: "2-stage detention riser (12-in circular orifice + 8-ft contracted rectangular weir, 45 cfs, PASS)",
    inputs: {
      structure_name: "Detention Basin Multi-Stage Riser",
      basis: "Hand-worked FHWA HEC-22 / USBR 2-stage riser check (45 cfs design storm, 1.0 ft min freeboard)",
      design_inflow_cfs: 45,
      top_of_dam_el_ft: 106.0,
      min_freeboard_ft: 1.0,
      rating_steps: 8,
      stages: [
        {
          id: "low-orifice",
          label: "12-in Low-Flow Orifice",
          type: "orifice_circular",
          invert_el_ft: 100.0,
          diameter_ft: 1.0,
          cd: 0.6,
        },
        {
          id: "main-weir",
          label: "8-ft Sharp-Crested Riser Weir",
          type: "sharp_crested_rect",
          invert_el_ft: 103.0,
          crest_length_ft: 8.0,
          cw: 3.33,
          n_contractions: 2,
        },
      ],
    },
    expect: {
      status: { value: "pass" },
      design_wse_ft: { value: 104.287, unit: "ft", tol: 0.002 },
      total_discharge_at_design_wse_cfs: { value: 45.0, unit: "cfs", tol: 0.01 },
      max_capacity_cfs: { value: 79.601, unit: "cfs", tol: 0.05 },
      top_of_dam_capacity_cfs: { value: 136.909, unit: "cfs", tol: 0.05 },
      provided_freeboard_ft: { value: 1.713, unit: "ft", tol: 0.002 },
      utilization: { value: 0.5653, unit: "1", tol: 0.001 },
      freeboard_met: { value: true },
      overtopping: { value: false },
      controlling_regime: { value: "weir_controlled" },
      active_stage_count: { value: 2, unit: "ea", tol: 0 },
    },
    source: {
      kind: "hand",
      steps: [
        "Orifice area A = π(1.0)²/4 = 0.785398 ft², centroid z_c = 100.50 ft, g = 32.17405 ft/s² (√(2g) = 8.02173)",
        "At allowable WSE = 106.0 − 1.0 = 105.0 ft: orifice H = 4.50 ft -> Q_1 = 0.60 × 0.785398 × √(2g × 4.50) = 8.0189 cfs; weir H = 2.00 ft, L_eff = 8.0 − 0.1(2)(2.0) = 7.60 ft -> Q_2 = 3.33 × 7.60 × 2.0^1.5 = 71.5818 cfs; max capacity = 79.6007 cfs",
        "Solving Q_1(WSE) + Q_2(WSE) = 45.0 cfs by bisection gives WSE = 104.2870 ft (orifice H = 3.7870 ft -> Q_1 = 7.356 cfs at 9.37 fps; weir H = 1.2870 ft, L_eff = 7.7426 ft -> Q_2 = 37.644 cfs; sum = 45.000 cfs)",
        "Provided freeboard = 106.0 − 104.2870 = 1.7130 ft >= 1.0 ft minimum; utilization = 45.0 / 79.6007 = 0.5653 -> PASS",
      ],
    },
  },
  {
    calc: WEIR_ORIFICE_SPILLWAY_CALC_ID,
    version: WEIR_ORIFICE_SPILLWAY_VERSION,
    label: "USBR Ogee dam spillway (40-ft crest, Hd = 5 ft, C0 = 3.90, 1,800 cfs, PASS)",
    inputs: {
      structure_name: "USBR Ogee Dam Spillway",
      basis: "Hand-worked USBR Design of Small Dams Ch. 9 Ogee spillway rating (1,800 cfs inflow, 2.0 ft min freeboard)",
      design_inflow_cfs: 1800,
      top_of_dam_el_ft: 258.0,
      min_freeboard_ft: 2.0,
      rating_steps: 8,
      stages: [
        {
          id: "ogee-crest",
          label: "40-ft USBR Ogee Crest",
          type: "ogee_spillway",
          invert_el_ft: 250.0,
          crest_length_ft: 40.0,
          co: 3.9,
          design_head_ft: 5.0,
        },
      ],
    },
    expect: {
      status: { value: "pass" },
      design_wse_ft: { value: 255.0983, unit: "ft", tol: 0.002 },
      total_discharge_at_design_wse_cfs: { value: 1800.0, unit: "cfs", tol: 0.1 },
      max_capacity_cfs: { value: 2343.44, unit: "cfs", tol: 0.2 },
      top_of_dam_capacity_cfs: { value: 3734.69, unit: "cfs", tol: 0.2 },
      provided_freeboard_ft: { value: 2.9017, unit: "ft", tol: 0.002 },
      utilization: { value: 0.7681, unit: "1", tol: 0.001 },
      freeboard_met: { value: true },
      overtopping: { value: false },
      controlling_regime: { value: "weir_controlled" },
      active_stage_count: { value: 1, unit: "ea", tol: 0 },
    },
    source: {
      kind: "hand",
      steps: [
        "USBR Ogee discharge with head-ratio adjustment: Q = C_0 × (H / H_d)^0.12 × L × H^1.5 = 3.90 × 40 × 5^(-0.12) × H^1.62",
        "At design head H = H_d = 5.0 ft: Q = 3.90 × 40 × 5^1.5 = 1,744.133 cfs",
        "Solving (H / 5)^1.62 = 1800 / 1744.133 = 1.032031 gives H = 5.0 × 1.032031^(1/1.62) = 5.0983 ft -> design WSE = 255.0983 ft (C_eff = 3.9091)",
        "At allowable WSE = 258.0 − 2.0 = 256.0 ft (H = 6.0 ft): C_eff = 3.90 × (6/5)^0.12 = 3.9863 -> max capacity = 3.9863 × 40 × 6^1.5 = 2,343.44 cfs",
        "Provided freeboard = 258.0 − 255.0983 = 2.9017 ft >= 2.0 ft; utilization = 1800 / 2343.44 = 0.7681 -> PASS",
      ],
    },
  },
  {
    calc: WEIR_ORIFICE_SPILLWAY_CALC_ID,
    version: WEIR_ORIFICE_SPILLWAY_VERSION,
    label: "Submerged broad-crested emergency spillway with high tailwater (Villemonte reduction -> FAIL)",
    inputs: {
      structure_name: "Submerged Broad-Crested Emergency Spillway",
      basis: "Hand-worked Villemonte (1947) tailwater submergence check (120 cfs inflow, TW = 102.5 ft)",
      design_inflow_cfs: 120,
      top_of_dam_el_ft: 104.0,
      min_freeboard_ft: 1.0,
      tailwater_el_ft: 102.5,
      rating_steps: 8,
      stages: [
        {
          id: "emergency-weir",
          label: "10-ft Broad-Crested Spillway",
          type: "broad_crested",
          invert_el_ft: 100.0,
          crest_length_ft: 10.0,
          cw: 2.85,
        },
      ],
    },
    expect: {
      status: { value: "fail" },
      design_wse_ft: { value: 103.38, unit: "ft", tol: 0.002 },
      total_discharge_at_design_wse_cfs: { value: 120.0, unit: "cfs", tol: 0.05 },
      max_capacity_cfs: { value: 85.389, unit: "cfs", tol: 0.05 },
      top_of_dam_capacity_cfs: { value: 175.387, unit: "cfs", tol: 0.05 },
      provided_freeboard_ft: { value: 0.62, unit: "ft", tol: 0.002 },
      utilization: { value: 1.4053, unit: "1", tol: 0.002 },
      freeboard_met: { value: false },
      overtopping: { value: false },
      controlling_regime: { value: "submerged" },
      active_stage_count: { value: 1, unit: "ea", tol: 0 },
    },
    source: {
      kind: "hand",
      steps: [
        "At allowable WSE = 104.0 − 1.0 = 103.0 ft (H_1 = 3.0 ft, H_2 = 102.5 − 100.0 = 2.5 ft): free discharge Q_free = 2.85 × 10 × 3^1.5 = 148.090 cfs",
        "Villemonte submergence factor (n = 1.5): K_s = (1 − (2.5 / 3.0)^1.5)^0.385 = (1 − 0.760726)^0.385 = 0.57660",
        "Submerged allowable capacity = 0.57660 × 148.090 = 85.389 cfs < 120 cfs design inflow (utilization = 1.4053)",
        "Solving submerged Q(WSE) = 120 cfs gives WSE = 103.3800 ft (H_1 = 3.380 ft, K_s = 0.6776) -> provided freeboard = 0.620 ft < 1.0 ft minimum -> FAIL",
      ],
    },
  },
  {
    calc: WEIR_ORIFICE_SPILLWAY_CALC_ID,
    version: WEIR_ORIFICE_SPILLWAY_VERSION,
    label: "90° V-notch water-quality weir + 2-ft Cipolletti secondary weir (2.5 cfs low-flow edge case, PASS)",
    edge: true,
    inputs: {
      structure_name: "Water-Quality V-Notch & Cipolletti Outlet",
      basis: "Hand-worked low-flow water-quality 90° V-notch + Cipolletti compound weir (2.5 cfs, 1.0 ft min freeboard)",
      design_inflow_cfs: 2.5,
      top_of_dam_el_ft: 53.0,
      min_freeboard_ft: 1.0,
      rating_steps: 8,
      stages: [
        {
          id: "wq-vnotch",
          label: "90° V-Notch Water-Quality Weir",
          type: "v_notch",
          invert_el_ft: 50.0,
          notch_angle_deg: 90,
          cv: 2.5,
        },
        {
          id: "secondary-cipolletti",
          label: "2-ft Cipolletti Secondary Weir",
          type: "cipolletti",
          invert_el_ft: 50.75,
          crest_length_ft: 2.0,
          cw: 3.367,
        },
      ],
    },
    expect: {
      status: { value: "pass" },
      design_wse_ft: { value: 50.9198, unit: "ft", tol: 0.002 },
      total_discharge_at_design_wse_cfs: { value: 2.5, unit: "cfs", tol: 0.005 },
      max_capacity_cfs: { value: 23.553, unit: "cfs", tol: 0.02 },
      top_of_dam_capacity_cfs: { value: 61.698, unit: "cfs", tol: 0.05 },
      provided_freeboard_ft: { value: 2.0802, unit: "ft", tol: 0.002 },
      utilization: { value: 0.1061, unit: "1", tol: 0.001 },
      freeboard_met: { value: true },
      overtopping: { value: false },
      controlling_regime: { value: "weir_controlled" },
      active_stage_count: { value: 2, unit: "ea", tol: 0 },
    },
    source: {
      kind: "hand",
      steps: [
        "90° V-notch weir: Q_1 = 2.50 × tan(45°) × H_1^2.5 = 2.50 × H_1^2.5; Cipolletti weir (L = 2.0 ft at 50.75 ft): Q_2 = 3.367 × 2.0 × H_2^1.5",
        "At WSE = 50.9198 ft: H_1 = 0.9198 ft -> Q_1 = 2.50 × 0.9198^2.5 = 2.0287 cfs; H_2 = 0.1698 ft -> Q_2 = 6.734 × 0.1698^1.5 = 0.4713 cfs; total = 2.500 cfs",
        "At allowable WSE = 53.0 − 1.0 = 52.0 ft: H_1 = 2.0 ft -> Q_1 = 14.142 cfs; H_2 = 1.25 ft -> Q_2 = 9.411 cfs; max capacity = 23.553 cfs",
        "Provided freeboard = 53.0 − 50.9198 = 2.0802 ft >= 1.0 ft; utilization = 2.5 / 23.553 = 0.1061 -> PASS",
      ],
    },
  },
];
