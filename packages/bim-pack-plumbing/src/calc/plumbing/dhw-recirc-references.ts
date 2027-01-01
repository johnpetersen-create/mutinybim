// SPDX-License-Identifier: Apache-2.0
import type { CalcReferenceCase } from "@permitzip/bim-calc";
import { DHW_RECIRC_CALC_ID, DHW_RECIRC_VERSION } from "./dhw-recirc-id";

/**
 * Four hand-worked synthetic ASPE Vol. 2 / ASHRAE 90.1-2022 Table 6.8.3-1 /
 * IECC C404.4 / ASHRAE 188 DHW recirculation loop reference cases, pinned to
 * calc version `1.0.0`:
 *
 * 1. 4-story hotel copper DHW loop (140 °F, 10 °F ΔT, 1.0"/1.5" fiberglass
 *    insulation compliant, 3/4" return at safe < 3.0 fps velocity) -> PASS
 * 2. Hospital high-temp loop (140 °F, 5 °F ΔT) with undersized 1/2" copper
 *    return exceeding 4.0 fps erosion-corrosion velocity -> FAIL
 * 3. Uninsulated 2" copper basement main violating ASHRAE 90.1 Table 6.8.3-1
 *    (insulation_thickness_in: 0) -> FAIL
 * 4. Edge case: Low-temp 115 °F PEX residential multifamily loop (16 hr/day)
 *    triggering ASHRAE 188 Legionella temperature advisory (< 120 °F) -> PASS
 *    with advisory
 */

export const DHW_RECIRC_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: DHW_RECIRC_CALC_ID,
    version: DHW_RECIRC_VERSION,
    label: "4-story hotel copper DHW recirculation loop (compliant insulation & safe < 3.0 fps velocity)",
    inputs: {
      loop_name: "4-Story Hotel DHW Loop A",
      basis: "Hand-worked ASPE Vol. 2 / ASHRAE 90.1-2022 Table 6.8.3-1 hotel copper loop (140 °F, 10 °F ΔT)",
      supply_temp_f: 140,
      allowable_delta_t_f: 10,
      fitting_allowance_pct: 30,
      static_balancing_loss_ft: 5,
      pump_efficiency: 0.45,
      operating_hours_per_day: 24,
      segments: [
        { id: "S-MAIN", nominal_size_in: 2, length_ft: 250, pipe_material: "copper_l", insulation_thickness_in: 1.5, insulation_k_btu_in_hr_ft2_f: 0.27, ambient_temp_f: 70, segment_role: "supply_main" },
        { id: "S-RISER", nominal_size_in: 1.25, length_ft: 150, pipe_material: "copper_l", insulation_thickness_in: 1.0, insulation_k_btu_in_hr_ft2_f: 0.27, ambient_temp_f: 70, segment_role: "supply_riser" },
        { id: "R-RISER", nominal_size_in: 0.75, length_ft: 150, pipe_material: "copper_l", insulation_thickness_in: 1.0, insulation_k_btu_in_hr_ft2_f: 0.27, ambient_temp_f: 70, segment_role: "return_riser" },
        { id: "R-MAIN", nominal_size_in: 0.75, length_ft: 250, pipe_material: "copper_l", insulation_thickness_in: 1.0, insulation_k_btu_in_hr_ft2_f: 0.27, ambient_temp_f: 70, segment_role: "return_main" },
      ],
    },
    expect: {
      status: { value: "pass" },
      pass: { value: true },
      total_loop_length_ft: { value: 800, unit: "ft", tol: 0.01 },
      average_loop_temp_f: { value: 135, unit: "degF", tol: 0.01 },
      return_temp_f: { value: 130, unit: "degF", tol: 0.01 },
      total_heat_loss_btuh: { value: 6638.45, unit: "Btu/h", tol: 2 },
      required_pump_gpm: { value: 1.346, unit: "gpm", tol: 0.005 },
      friction_head_ft: { value: 3.434, unit: "ft_wc", tol: 0.02 },
      total_dynamic_head_ft: { value: 8.434, unit: "ft_wc", tol: 0.02 },
      governing_return_velocity_fps: { value: 0.892, unit: "fps", tol: 0.005 },
      governing_velocity_limit_fps: { value: 4.0, unit: "fps", tol: 0 },
      velocity_compliant: { value: true },
      insulation_compliant: { value: true },
      non_compliant_insulation_count: { value: 0, unit: "ea", tol: 0 },
      pump_input_w: { value: 4.68, unit: "W", tol: 0.05 },
      annual_standby_loss_mmbtu: { value: 58.153, unit: null, tol: 0.05 },
      annual_standby_loss_kwh: { value: 17042.9, unit: "kWh", tol: 10 },
      legionella_risk_advisory: { value: false },
    },
    source: {
      kind: "hand",
      steps: [
        "Loop temperature: T_avg = 140 − 10/2 = 135 °F; ρ(135 °F) = 61.4797 lb/ft³ (S_g = 0.98481); C_w = 8.02083 × 61.4797 = 493.118 Btu/(hr·gpm·°F)",
        "Cylindrical heat loss (k_ft = 0.27/12 = 0.0225, h_o = 1.65): S-MAIN (2\" Cu L, OD 2.125\", 1.5\" ins) q = 9.732 Btu/(hr·ft) × 250 = 2433.01; S-RISER (1.25\", 1.0\" ins) q = 9.236 × 150 = 1385.42; R-RISER + R-MAIN (0.75\", 1.0\" ins, 400 ft) q = 7.050 × 400 = 2820.02; total Q_loss = 6638.45 Btu/hr",
        "ASHRAE 90.1-2022 Table 6.8.3-1: 2\" >= 1.5\" requires 1.5\" (has 1.5\" OK); 1.25\" and 0.75\" < 1.5\" require 1.0\" (have 1.0\" OK)",
        "Recirculation flow: Q_recirc = 6638.45 / (493.118 × 10) = 1.346 gpm; velocity in 0.75\" Cu L (ID 0.785\") V = 1.346 / (448.831 × 0.0033610) = 0.892 fps <= 3.0 fps recommended & <= 4.0 fps hard limit",
        "Hazen-Williams (C = 140, 1.30 eq. length, 144/61.4797 = 2.3422 ft/psi): H_f = 0.022 + 0.121 + 1.234 + 2.057 = 3.434 ft; TDH = 3.434 + 5 = 8.434 ft; P_in = (1.346 × 8.434 × 0.98481 / 3960) / 0.45 × 745.7 = 4.68 W; annual loss = 6638.45 × 8760 / 1e6 = 58.153 MMBtu/yr",
      ],
    },
  },
  {
    calc: DHW_RECIRC_CALC_ID,
    version: DHW_RECIRC_VERSION,
    label: "Hospital high-temp loop with undersized 1/2 in. copper return exceeding 4.0 fps erosion-corrosion limit",
    inputs: {
      loop_name: "Hospital Wing B High-Temp Loop",
      basis: "Hand-worked ASPE / CDA copper erosion-corrosion failure check (140 °F, 5 °F ΔT, 1/2\" copper return)",
      supply_temp_f: 140,
      allowable_delta_t_f: 5,
      fitting_allowance_pct: 30,
      static_balancing_loss_ft: 5,
      pump_efficiency: 0.45,
      operating_hours_per_day: 24,
      segments: [
        { id: "S-MAIN", nominal_size_in: 2.5, length_ft: 400, pipe_material: "copper_l", insulation_thickness_in: 1.5, insulation_k_btu_in_hr_ft2_f: 0.27, ambient_temp_f: 70, segment_role: "supply_main" },
        { id: "S-RISER", nominal_size_in: 1.5, length_ft: 300, pipe_material: "copper_l", insulation_thickness_in: 1.5, insulation_k_btu_in_hr_ft2_f: 0.27, ambient_temp_f: 70, segment_role: "supply_riser" },
        { id: "R-RISER", nominal_size_in: 0.5, length_ft: 150, pipe_material: "copper_l", insulation_thickness_in: 1.0, insulation_k_btu_in_hr_ft2_f: 0.27, ambient_temp_f: 70, segment_role: "return_riser" },
        { id: "R-MAIN", nominal_size_in: 0.5, length_ft: 400, pipe_material: "copper_l", insulation_thickness_in: 1.0, insulation_k_btu_in_hr_ft2_f: 0.27, ambient_temp_f: 70, segment_role: "return_main" },
      ],
    },
    expect: {
      status: { value: "fail" },
      pass: { value: false },
      total_heat_loss_btuh: { value: 10581.52, unit: "Btu/h", tol: 3 },
      required_pump_gpm: { value: 4.295, unit: "gpm", tol: 0.01 },
      governing_return_velocity_fps: { value: 5.907, unit: "fps", tol: 0.01 },
      governing_velocity_limit_fps: { value: 4.0, unit: "fps", tol: 0 },
      velocity_compliant: { value: false },
      insulation_compliant: { value: true },
      non_compliant_insulation_count: { value: 0, unit: "ea", tol: 0 },
      total_dynamic_head_ft: { value: 235.563, unit: "ft_wc", tol: 0.5 },
    },
    source: {
      kind: "hand",
      steps: [
        "T_avg = 140 − 5/2 = 137.5 °F; ρ(137.5 °F) = 61.4309 lb/ft³; C_w = 492.727 Btu/(hr·gpm·°F)",
        "Segment heat losses: S-MAIN (2.5\", 1.5\" ins) = 4653.09; S-RISER (1.5\", 1.5\" ins) = 2563.53; R-RISER (0.5\", 1.0\" ins) = 917.70; R-MAIN (0.5\", 1.0\" ins) = 2447.19; total Q_loss = 10581.52 Btu/hr",
        "Required flow for tight 5 °F ΔT: Q_recirc = 10581.52 / (492.727 × 5) = 4.295 gpm",
        "In 0.5\" Cu L (ID 0.545\", A = 0.001620 ft²): V = 4.295 / (448.831 × 0.001620) = 5.907 fps > 4.0 fps copper hot-water limit -> FAIL (velocity_compliant: false)",
      ],
    },
  },
  {
    calc: DHW_RECIRC_CALC_ID,
    version: DHW_RECIRC_VERSION,
    label: "Uninsulated 2 in. basement supply main violating ASHRAE 90.1 Table 6.8.3-1 (bare pipe fallback)",
    inputs: {
      loop_name: "Uninsulated Basement Main Audit",
      basis: "ASHRAE 90.1-2022 Table 6.8.3-1 / IECC C404.4 bare-pipe compliance failure in 60 °F basement",
      supply_temp_f: 140,
      allowable_delta_t_f: 10,
      fitting_allowance_pct: 30,
      static_balancing_loss_ft: 5,
      pump_efficiency: 0.45,
      operating_hours_per_day: 24,
      segments: [
        { id: "BSMT-MAIN", nominal_size_in: 2, length_ft: 150, pipe_material: "copper_l", insulation_thickness_in: 0, insulation_k_btu_in_hr_ft2_f: 0.27, ambient_temp_f: 60, segment_role: "supply_main" },
        { id: "RET-MAIN", nominal_size_in: 1.25, length_ft: 150, pipe_material: "copper_l", insulation_thickness_in: 1.0, insulation_k_btu_in_hr_ft2_f: 0.27, ambient_temp_f: 60, segment_role: "return_main" },
      ],
    },
    expect: {
      status: { value: "fail" },
      pass: { value: false },
      total_heat_loss_btuh: { value: 11925.32, unit: "Btu/h", tol: 3 },
      required_pump_gpm: { value: 2.418, unit: "gpm", tol: 0.005 },
      governing_return_velocity_fps: { value: 0.617, unit: "fps", tol: 0.005 },
      velocity_compliant: { value: true },
      insulation_compliant: { value: false },
      non_compliant_insulation_count: { value: 1, unit: "ea", tol: 0 },
      annual_standby_loss_mmbtu: { value: 104.466, unit: null, tol: 0.1 },
    },
    source: {
      kind: "hand",
      steps: [
        "BSMT-MAIN bare 2\" Cu L (OD 2.125\", r_i = 0.08854 ft, t_ins = 0): R_ins = 0, R_surf = 1 / (2π × 0.08854 × 1.65) = 1.0894 hr·ft·°F/Btu; q = (135 − 60) / 1.0894 = 68.845 Btu/(hr·ft) -> Q = 10326.76 Btu/hr",
        "RET-MAIN insulated 1.25\" Cu L (1.0\" ins, 60 °F ambient): q = 10.657 Btu/(hr·ft) -> Q = 1598.57 Btu/hr; total Q_loss = 11925.32 Btu/hr (104.466 MMBtu/yr)",
        "ASHRAE 90.1-2022 Table 6.8.3-1 requires 1.5\" on 2\" pipe; BSMT-MAIN has 0\" -> non_compliant_insulation_count = 1, status = fail",
        "Q_recirc = 11925.32 / (493.118 × 10) = 2.418 gpm; 1.25\" Cu L return (ID 1.265\") velocity V = 0.617 fps <= 4.0 fps (velocity passes)",
      ],
    },
  },
  {
    calc: DHW_RECIRC_CALC_ID,
    version: DHW_RECIRC_VERSION,
    label: "Low-temperature 115 °F PEX residential multifamily loop triggering ASHRAE 188 Legionella advisory",
    edge: true,
    inputs: {
      loop_name: "Multifamily Low-Temp PEX Loop",
      basis: "Edge case: 115 °F PEX loop with 16 hr/day time-clock control triggering ASHRAE 188 < 120 °F advisory",
      supply_temp_f: 115,
      allowable_delta_t_f: 10,
      fitting_allowance_pct: 30,
      static_balancing_loss_ft: 5,
      pump_efficiency: 0.45,
      operating_hours_per_day: 16,
      segments: [
        { id: "S-MAIN", nominal_size_in: 1, length_ft: 100, pipe_material: "pex", insulation_thickness_in: 1.0, insulation_k_btu_in_hr_ft2_f: 0.27, ambient_temp_f: 70, segment_role: "supply_main" },
        { id: "R-MAIN", nominal_size_in: 0.75, length_ft: 100, pipe_material: "pex", insulation_thickness_in: 1.0, insulation_k_btu_in_hr_ft2_f: 0.27, ambient_temp_f: 70, segment_role: "return_main" },
      ],
    },
    expect: {
      status: { value: "pass" },
      pass: { value: true },
      average_loop_temp_f: { value: 110, unit: "degF", tol: 0.01 },
      return_temp_f: { value: 105, unit: "degF", tol: 0.01 },
      total_heat_loss_btuh: { value: 935.89, unit: "Btu/h", tol: 1 },
      required_pump_gpm: { value: 0.189, unit: "gpm", tol: 0.002 },
      total_dynamic_head_ft: { value: 5.049, unit: "ft_wc", tol: 0.01 },
      governing_return_velocity_fps: { value: 0.166, unit: "fps", tol: 0.005 },
      governing_velocity_limit_fps: { value: 5.0, unit: "fps", tol: 0 },
      velocity_compliant: { value: true },
      insulation_compliant: { value: true },
      annual_standby_loss_mmbtu: { value: 5.466, unit: null, tol: 0.02 },
      legionella_risk_advisory: { value: true },
    },
    source: {
      kind: "hand",
      steps: [
        "T_avg = 115 − 10/2 = 110 °F; ρ(110 °F) = 61.8998 lb/ft³; C_w = 496.488 Btu/(hr·gpm·°F)",
        "PEX CTS ODs match copper (1\": 1.125\", 0.75\": 0.875\") with 1.0\" fiberglass insulation (k = 0.27): S-MAIN q = 5.020 × 100 = 502.04 Btu/hr; R-MAIN q = 4.338 × 100 = 433.85 Btu/hr; total Q_loss = 935.89 Btu/hr",
        "Q_recirc = 935.89 / (496.488 × 10) = 0.189 gpm; 0.75\" PEX (ID 0.681\") velocity V = 0.166 fps <= 5.0 fps non-copper limit",
        "Operating 16 hr/day × 365 = 5840 hr/yr -> annual standby loss = 935.89 × 5840 / 1e6 = 5.466 MMBtu/yr; supply_temp_f = 115 °F < 120 °F sets legionella_risk_advisory = true",
      ],
    },
  },
];
