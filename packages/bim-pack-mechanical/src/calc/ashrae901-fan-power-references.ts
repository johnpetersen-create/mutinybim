// SPDX-License-Identifier: Apache-2.0
import type { CalcReferenceCase } from "@permitzip/bim-pack/runtime";
import { ASHRAE901_FAN_POWER_CALC_ID } from "./ashrae901-fan-power-id";

/**
 * Hand-worked deterministic reference cases for `mech.ashrae901_fan_power`
 * (ANSI/ASHRAE/IES Standard 90.1-2022 §6.5.3.1 Tables 6.5.3.1-1 & 6.5.3.1-2 /
 * IECC 2021 §C403.8.1 Tables C403.8.1(1) & C403.8.1(2)).
 *
 * Five cases cover:
 * 1. 20,000 CFM VAV AHU Option 2 BHP with MERV 13 + fully ducted return + 70% ERV (PASS).
 * 2. 12,000 CFM CV AHU Option 1 nameplate HP with default NEMA Premium motor efficiencies (PASS).
 * 3. 15,000 CFM cooling-only VAV AHU with -0.3 in. w.g. no-central-heating deduction + series FPBs (PASS).
 * 4. Over-powered 25,000 CFM VAV AHU with HEPA 2x clean PD + electric-heat deduction exceeding allowable BHP (FAIL edge case).
 * 5. Small 3,500 CFM CV system at <= 5 hp total motor nameplate HP (small-system exemption flag + PASS).
 */
export const ASHRAE901_FAN_POWER_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: ASHRAE901_FAN_POWER_CALC_ID,
    version: "1.0.0",
    label: "20,000 CFM VAV AHU Option 2 BHP with MERV 13, fully ducted return, and 70% ERV (PASS)",
    inputs: {
      system_name: "AHU-1",
      standard: "ashrae_90_1_2022",
      system_type: "variable_volume",
      compliance_option: "option2_bhp",
      design_supply_cfm: 20_000,
      pressure_drop_adjustments: [
        { kind: "fully_ducted_return_or_exhaust", cfm_d: 18_000 },
        { kind: "particulate_filtration_merv13_15" },
        { kind: "energy_recovery_device", erv_effectiveness: 0.7, airstreams: 2, cfm_d: 6_000 },
      ],
      fans: [
        {
          name: "SF-1",
          role: "supply",
          airflow_cfm: 20_000,
          total_static_pressure_inwg: 4.5,
          fan_total_efficiency: 0.72,
          drive_type: "direct",
          nameplate_hp: 25,
          motor_efficiency: 0.936,
          has_vfd: true,
          vfd_efficiency: 0.97,
        },
        {
          name: "RF-1",
          role: "return",
          airflow_cfm: 18_000,
          total_static_pressure_inwg: 1.8,
          fan_total_efficiency: 0.68,
          drive_type: "belt",
          nameplate_hp: 10,
          motor_efficiency: 0.917,
          has_vfd: true,
          vfd_efficiency: 0.97,
        },
      ],
    },
    expect: {
      base_allowable_hp: { value: 26.0, unit: "hp", tol: 1e-4 },
      adjustment_a_bhp: { value: 9.557, unit: "hp", tol: 1e-3 },
      allowable_hp: { value: 35.557, unit: "hp", tol: 1e-3 },
      total_bhp: { value: 28.1656, unit: "hp", tol: 1e-3 },
      total_nameplate_hp: { value: 35.0, unit: "hp", tol: 1e-4 },
      actual_hp: { value: 28.1656, unit: "hp", tol: 1e-3 },
      total_kw_e: { value: 23.2675, unit: "kW", tol: 1e-3 },
      w_per_cfm: { value: 1.1634, unit: null, tol: 1e-3 },
      utilization: { value: 0.7921, unit: "ratio", tol: 1e-3 },
      margin_hp: { value: 7.3914, unit: "hp", tol: 1e-3 },
      passes: { value: true },
      status: { value: "PASS" },
      small_system_exempt: { value: false },
    },
    source: {
      kind: "hand",
      steps: [
        "Table 6.5.3.1-1 VAV Option 2 base BHP = 20,000 × 0.0013 = 26.0000 bhp",
        "Table 6.5.3.1-2 credits: fully ducted return (+0.5 × 18,000 / 4131 = 2.1786 bhp) + MERV 13 (+0.9 × 20,000 / 4131 = 4.3573 bhp) + 70% ERV 2 airstreams ((2.2×0.70 - 0.5)×2 = 2.08 in. w.g., 2.08 × 6,000 / 4131 = 3.0211 bhp) => A = 9.5570 bhp; BHP_allow = 35.5570 bhp",
        "SF-1 BHP = (20,000 × 4.5) / (6356 × 0.72 × 0.97) = 20.2747 bhp; kW_e = 20.2747 × 0.7457 / (0.936 × 0.97) = 16.6522 kW",
        "RF-1 BHP = (18,000 × 1.8) / (6356 × 0.68 × 0.95) = 7.8909 bhp; kW_e = 7.8909 × 0.7457 / (0.917 × 0.97) = 6.6153 kW",
        "Total BHP = 28.1656 bhp <= 35.5570 bhp (utilization = 0.7921, margin = +7.3914 bhp => PASS); kW_e = 23.2675 kW (1.1634 W/CFM)",
      ],
    },
  },
  {
    calc: ASHRAE901_FAN_POWER_CALC_ID,
    version: "1.0.0",
    label: "12,000 CFM Constant Volume AHU Option 1 nameplate HP with NEMA Premium default motor efficiencies (PASS)",
    inputs: {
      system_name: "RTU-2",
      standard: "iecc_2021",
      system_type: "constant_volume",
      compliance_option: "option1_nameplate_hp",
      design_supply_cfm: 12_000,
      fans: [
        { name: "SF-2", role: "supply", airflow_cfm: 12_000, nameplate_hp: 10, bhp: 8.6, has_vfd: false },
        { name: "EF-2", role: "exhaust", airflow_cfm: 3_000, nameplate_hp: 3, bhp: 2.2, has_vfd: false },
      ],
    },
    expect: {
      base_allowable_hp: { value: 13.2, unit: "hp", tol: 1e-4 },
      adjustment_a_bhp: { value: 0.0, unit: "hp", tol: 1e-4 },
      allowable_hp: { value: 13.2, unit: "hp", tol: 1e-4 },
      total_nameplate_hp: { value: 13.0, unit: "hp", tol: 1e-4 },
      total_bhp: { value: 10.8, unit: "hp", tol: 1e-4 },
      actual_hp: { value: 13.0, unit: "hp", tol: 1e-4 },
      total_kw_e: { value: 8.8265, unit: "kW", tol: 1e-3 },
      w_per_cfm: { value: 0.7355, unit: null, tol: 1e-3 },
      utilization: { value: 0.9848, unit: "ratio", tol: 1e-3 },
      margin_hp: { value: 0.2, unit: "hp", tol: 1e-4 },
      passes: { value: true },
      status: { value: "PASS" },
      small_system_exempt: { value: false },
    },
    source: {
      kind: "hand",
      steps: [
        "IECC 2021 Table C403.8.1(1) / ASHRAE 90.1 Table 6.5.3.1-1 CV Option 1 allowable HP = 12,000 × 0.0011 = 13.2000 hp (no pressure adjustment A under Option 1)",
        "Total motor nameplate HP = 10 + 3 = 13.0 hp <= 13.2 hp (utilization = 0.9848, margin = +0.2000 hp => PASS)",
        "NEMA MG 1 Premium 4-pole defaults: 10 hp => 0.917, 3 hp => 0.895 (no VFD => eta_vfd = 1.0)",
        "kW_e = 8.6×0.7457/0.917 + 2.2×0.7457/0.895 = 6.9935 + 1.8330 = 8.8265 kW (0.7355 W/CFM)",
      ],
    },
  },
  {
    calc: ASHRAE901_FAN_POWER_CALC_ID,
    version: "1.0.0",
    label: "15,000 CFM cooling-only VAV AHU with -0.3 no-central-heating deduction and series fan-powered boxes (PASS)",
    inputs: {
      system_name: "AHU-3",
      standard: "ashrae_90_1_2022",
      system_type: "variable_volume",
      compliance_option: "option2_bhp",
      design_supply_cfm: 15_000,
      pressure_drop_adjustments: [
        { kind: "deduction_systems_without_central_heating" },
        { kind: "particulate_filtration_merv9_12" },
        { kind: "sound_attenuation_section" },
      ],
      fans: [
        { name: "SF-3", role: "supply", airflow_cfm: 15_000, bhp: 16.5, nameplate_hp: 20, motor_efficiency: 0.93, has_vfd: true, vfd_efficiency: 0.97 },
        { name: "FPB-ALL", role: "series_fan_powered_box", airflow_cfm: 6_000, bhp: 2.5, nameplate_hp: 3, motor_efficiency: 0.85, has_vfd: false },
      ],
    },
    expect: {
      base_allowable_hp: { value: 19.5, unit: "hp", tol: 1e-4 },
      adjustment_a_bhp: { value: 1.2709, unit: "hp", tol: 1e-3 },
      allowable_hp: { value: 20.7709, unit: "hp", tol: 1e-3 },
      total_bhp: { value: 19.0, unit: "hp", tol: 1e-4 },
      actual_hp: { value: 19.0, unit: "hp", tol: 1e-4 },
      total_kw_e: { value: 15.8326, unit: "kW", tol: 1e-3 },
      w_per_cfm: { value: 1.0555, unit: null, tol: 1e-3 },
      utilization: { value: 0.9147, unit: "ratio", tol: 1e-3 },
      margin_hp: { value: 1.7709, unit: "hp", tol: 1e-3 },
      passes: { value: true },
      status: { value: "PASS" },
    },
    source: {
      kind: "hand",
      steps: [
        "VAV Option 2 base BHP = 15,000 × 0.0013 = 19.5000 bhp",
        "Table 6.5.3.1-2 adjustments at CFM_D = 15,000: no central heating (-0.3) + MERV 9-12 (+0.5) + sound attenuation (+0.15) = net +0.35 in. w.g. => A = 0.35 × 15,000 / 4131 = 1.2709 bhp",
        "BHP_allow = 19.5 + 1.2709 = 20.7709 bhp; total BHP = 16.5 + 2.5 = 19.0000 bhp (utilization = 0.9147, margin = +1.7709 bhp => PASS)",
        "kW_e = 16.5×0.7457/(0.93×0.97) + 2.5×0.7457/0.85 = 13.6393 + 2.1932 = 15.8326 kW (1.0555 W/CFM)",
      ],
    },
  },
  {
    calc: ASHRAE901_FAN_POWER_CALC_ID,
    version: "1.0.0",
    edge: true,
    label: "Over-powered 25,000 CFM VAV AHU with HEPA 2x clean PD and electric-heat deduction exceeding allowable BHP (FAIL)",
    inputs: {
      system_name: "AHU-4",
      standard: "ashrae_90_1_2022",
      system_type: "variable_volume",
      compliance_option: "option2_bhp",
      design_supply_cfm: 25_000,
      pressure_drop_adjustments: [
        { kind: "particulate_filtration_merv16_hepa", clean_filter_pd_inwg: 0.8 },
        { kind: "deduction_systems_with_electric_resistance_heat" },
      ],
      fans: [
        {
          name: "SF-4",
          role: "supply",
          airflow_cfm: 25_000,
          total_static_pressure_inwg: 7.5,
          fan_total_efficiency: 0.65,
          drive_type: "belt",
          nameplate_hp: 50,
          motor_efficiency: 0.945,
          has_vfd: true,
          vfd_efficiency: 0.97,
        },
      ],
    },
    expect: {
      base_allowable_hp: { value: 32.5, unit: "hp", tol: 1e-4 },
      adjustment_a_bhp: { value: 8.4725, unit: "hp", tol: 1e-3 },
      allowable_hp: { value: 40.9725, unit: "hp", tol: 1e-3 },
      total_bhp: { value: 47.7728, unit: "hp", tol: 1e-3 },
      actual_hp: { value: 47.7728, unit: "hp", tol: 1e-3 },
      total_kw_e: { value: 38.8634, unit: "kW", tol: 1e-3 },
      w_per_cfm: { value: 1.5545, unit: null, tol: 1e-3 },
      utilization: { value: 1.166, unit: "ratio", tol: 1e-3 },
      margin_hp: { value: -6.8002, unit: "hp", tol: 1e-3 },
      passes: { value: false },
      status: { value: "FAIL" },
      small_system_exempt: { value: false },
    },
    source: {
      kind: "hand",
      steps: [
        "VAV Option 2 base BHP = 25,000 × 0.0013 = 32.5000 bhp",
        "Table 6.5.3.1-2 adjustments at CFM_D = 25,000: HEPA 2 × 0.8 = +1.6 in. w.g. (+9.6829 bhp) + electric resistance heat deduction -0.2 in. w.g. (-1.2104 bhp) => net A = 8.4725 bhp; BHP_allow = 40.9725 bhp",
        "SF-4 belt drive (0.95): BHP = (25,000 × 7.5) / (6356 × 0.65 × 0.95) = 47.7728 bhp > 40.9725 bhp (utilization = 1.1660, margin = -6.8002 bhp => FAIL)",
        "kW_e = 47.7728 × 0.7457 / (0.945 × 0.97) = 38.8634 kW (1.5545 W/CFM)",
      ],
    },
  },
  {
    calc: ASHRAE901_FAN_POWER_CALC_ID,
    version: "1.0.0",
    label: "Small 3,500 CFM CV system at <= 5 hp total nameplate HP (small-system threshold + PASS)",
    inputs: {
      system_name: "RTU-SMALL",
      standard: "ashrae_90_1_2022",
      system_type: "constant_volume",
      compliance_option: "option1_nameplate_hp",
      design_supply_cfm: 3_500,
      fans: [
        { name: "SF-S1", role: "supply", airflow_cfm: 3_500, nameplate_hp: 3, bhp: 2.6, has_vfd: false },
      ],
    },
    expect: {
      base_allowable_hp: { value: 3.85, unit: "hp", tol: 1e-4 },
      allowable_hp: { value: 3.85, unit: "hp", tol: 1e-4 },
      actual_hp: { value: 3.0, unit: "hp", tol: 1e-4 },
      utilization: { value: 0.7792, unit: "ratio", tol: 1e-3 },
      margin_hp: { value: 0.85, unit: "hp", tol: 1e-4 },
      passes: { value: true },
      status: { value: "PASS" },
      small_system_exempt: { value: true },
    },
    source: {
      kind: "hand",
      steps: [
        "CV Option 1 allowable HP = 3,500 × 0.0011 = 3.8500 hp",
        "Total nameplate HP = 3.0 hp <= 5 hp threshold (ASHRAE 90.1 §6.5.3.1.1 / IECC C403.8.1 small-system exemption applies; check also passes at 3.0 <= 3.85 hp, utilization = 0.7792)",
      ],
    },
  },
];
