// SPDX-License-Identifier: Apache-2.0
import type { CalcReferenceCase } from "@permitzip/bim-calc";
import { GENERATOR_SIZING_CALC_ID } from "./generator-sizing-id";

/**
 * Hand-worked reference cases for `electrical.generator_sizing` pinned to v1.0.0:
 * 1. 3-step healthcare standby generator with across-the-line fire pump, 6-pulse UPS,
 *    VFD chiller, and 24-hr diesel tank (PASS).
 * 2. High-altitude (6,000 ft) + 115 degF ambient site where ISO 8528 derating governs
 *    nameplate kW (PASS, edge case).
 * 3. Large 125 HP motor across-the-line start causing >20% subtransient voltage dip
 *    on a 250 kW standby generator (FAIL, edge case).
 * 4. Same 125 HP motor on VFD starting passing voltage dip + 48-hr NFPA 110 diesel
 *    tank check (PASS).
 */
export const GENERATOR_SIZING_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: GENERATOR_SIZING_CALC_ID,
    version: "1.0.0",
    label: "3-step healthcare standby generator (ATL fire pump + UPS + VFD chiller + 24-hr tank, PASS)",
    inputs: {
      voltage_v: 480,
      phases: 3,
      duty: "standby",
      fuel: "diesel",
      rated_pf: 0.8,
      max_voltage_dip_pct: 20,
      max_freq_dip_pct: 10,
      xd_double_prime_pu: { value: 0.15, source: "Synthetic alternator datasheet (X''d = 0.15 pu)" },
      altitude_ft: 500,
      ambient_temp_f: 90,
      spare_capacity_pct: 10,
      selected_gen_kw: 500,
      runtime_hours: 24,
      selected_tank_gal: 750,
      steps: [
        {
          label: "Step 1: Life Safety & Fire Pump",
          loads: [
            { id: "egress_ltg", label: "Emergency Egress Lighting", load_kind: "resistive_lighting", running_kw: 40, running_pf: 1.0 },
            { id: "fire_pump", label: "75 HP Fire Pump", load_kind: "motor", hp: 75, motor_efficiency: 0.9, running_pf: 0.85, nema_code_letter: "G", starting_method: "across_the_line", starting_pf: 0.4 },
          ],
        },
        {
          label: "Step 2: Critical UPS",
          loads: [
            { id: "icu_ups", label: "ICU 6-Pulse UPS", load_kind: "ups_nonlinear", running_kw: 120, running_pf: 0.95, harmonic_oversize_factor: 1.25 },
          ],
        },
        {
          label: "Step 3: HVAC Chiller & Standby",
          loads: [
            { id: "chiller_1", label: "100 HP VFD Chiller", load_kind: "motor", hp: 100, motor_efficiency: 0.92, running_pf: 0.88, nema_code_letter: "G", starting_method: "vfd", starting_pf: 0.9 },
            { id: "gen_standby", label: "General Standby Branch", load_kind: "general_kva", running_kw: 50, running_pf: 0.85 },
          ],
        },
      ],
    },
    expect: {
      site_derate_factor: { value: 1.0, unit: "ratio", tol: 1e-4 },
      total_running_kw: { value: 353.2, unit: "kW", tol: 0.05 },
      total_running_kva: { value: 384.79, unit: "kVA", tol: 0.05 },
      total_thermal_kva: { value: 416.37, unit: "kVA", tol: 0.05 },
      step_1_peak_skva: { value: 489.13, unit: "kVA", tol: 0.05 },
      step_1_voltage_dip_pct: { value: 10.51, unit: "pct", tol: 0.05 },
      required_site_kw: { value: 455.03, unit: "kW", tol: 0.05 },
      required_nameplate_kw: { value: 455.03, unit: "kW", tol: 0.05 },
      governing_criterion: { value: "peak_starting_kw" },
      max_voltage_dip_actual_pct: { value: 10.51, unit: "pct", tol: 0.05 },
      operating_fuel_rate_gph: { value: 25.43, unit: "gph", tol: 0.05 },
      required_usable_fuel_gal: { value: 610.3, unit: "gal", tol: 0.2 },
      required_gross_tank_gal: { value: 678.1, unit: "gal", tol: 0.2 },
      selected_gen_pass: { value: true },
      fuel_tank_pass: { value: true },
      passes: { value: true },
    },
    source: {
      kind: "hand",
      steps: [
        "ISO 8528-1: altitude 500 ft <= 3,300 ft and ambient 90 degF <= 104 degF => site_derate_factor = 1.0000",
        "Step 1: 40 kW lighting + 75 HP fire pump (P_run = 75*0.7457/0.90 = 62.14 kW, S_start = 75*6.29 = 471.75 kVA at PF 0.40 => P_start = 188.70 kW, Q_start = 432.37 kvar) => Step 1 skVA = hypot(228.70, 432.37) = 489.13 kVA",
        "Voltage dip on 500 kW / 625 kVA (X''d = 0.15): 489.13*0.15 / (625 + 73.37) = 10.51% <= 20% (PASS)",
        "Step 2 (120 kW UPS, PF 0.95, 1.25x harmonic => +31.58 kVA) + Step 3 (100 HP VFD chiller 81.05 kW, S_start = 157.25 kVA at PF 0.90 + 50 kW general) => total P_run = 353.20 kW, S_thermal = 416.37 kVA, peak P_start = 413.67 kW; with 10% spare => req_nameplate = 455.03 kW <= 500 kW (PASS)",
        "NFPA 110 24-hr diesel: 353.20 * 0.072 = 25.43 gph => 610.3 gal usable / 0.90 = 678.1 gal gross <= 750 gal (PASS)",
      ],
    },
  },
  {
    calc: GENERATOR_SIZING_CALC_ID,
    version: "1.0.0",
    edge: true,
    label: "High-altitude 6,000 ft and 115 degF ambient ISO 8528 derating governing nameplate kW (PASS)",
    inputs: {
      voltage_v: 480,
      phases: 3,
      duty: "prime",
      fuel: "diesel",
      rated_pf: 0.8,
      max_voltage_dip_pct: 20,
      max_freq_dip_pct: 10,
      xd_double_prime_pu: 0.15,
      altitude_ft: 6000,
      ambient_temp_f: 115,
      selected_gen_kw: 350,
      steps: [
        {
          label: "Step 1: Lighting & General",
          loads: [
            { id: "ltg", label: "Facility Lighting", load_kind: "resistive_lighting", running_kw: 80, running_pf: 1.0 },
            { id: "gen1", label: "General Equipment", load_kind: "general_kva", running_kw: 80, running_pf: 0.85 },
          ],
        },
        {
          label: "Step 2: IGBT UPS Bank",
          loads: [
            { id: "ups1", label: "Data Hall IGBT UPS", load_kind: "ups_nonlinear", running_kw: 140, running_pf: 0.95, harmonic_oversize_factor: 1.1 },
          ],
        },
      ],
    },
    expect: {
      altitude_derate_pct: { value: 9.45, unit: "pct", tol: 0.02 },
      ambient_derate_pct: { value: 1.1, unit: "pct", tol: 0.02 },
      site_derate_factor: { value: 0.8955, unit: "ratio", tol: 0.0005 },
      total_running_kw: { value: 300.0, unit: "kW", tol: 0.05 },
      required_site_kw: { value: 300.0, unit: "kW", tol: 0.05 },
      required_nameplate_kw: { value: 334.99, unit: "kW", tol: 0.05 },
      selected_gen_site_derated_kw: { value: 313.44, unit: "kW", tol: 0.05 },
      governing_criterion: { value: "running_kw" },
      selected_gen_pass: { value: true },
      passes: { value: true },
    },
    source: {
      kind: "hand",
      steps: [
        "ISO 8528-1 turbocharged diesel altitude derate: (6,000 - 3,300)/1,000 * 3.5% = 9.45% => factor 0.9055",
        "ISO 8528-1 ambient derate: (115 - 104)/10 * 1.0% = 1.10% => factor 0.9890; combined site_derate_factor = 0.9055 * 0.9890 = 0.89554",
        "Total running load = 80 + 80 + 140 = 300.0 kW => required nameplate = 300.0 / 0.89554 = 334.99 kW (derating governs over sea-level 300 kW)",
        "Selected 350 kW prime diesel derates to 350 * 0.89554 = 313.44 kW >= 300.0 kW => PASS",
      ],
    },
  },
  {
    calc: GENERATOR_SIZING_CALC_ID,
    version: "1.0.0",
    edge: true,
    label: "125 HP motor across-the-line start exceeding 20% voltage dip on 250 kW generator (FAIL)",
    inputs: {
      voltage_v: 480,
      phases: 3,
      duty: "standby",
      fuel: "diesel",
      rated_pf: 0.8,
      max_voltage_dip_pct: 20,
      max_freq_dip_pct: 10,
      xd_double_prime_pu: { value: 0.18, source: "Alternator datasheet (250 kW unit, X''d = 0.18 pu)" },
      altitude_ft: 0,
      ambient_temp_f: 77,
      selected_gen_kw: 250,
      steps: [
        {
          label: "Step 1: Emergency Lighting",
          loads: [
            { id: "ltg_base", label: "Emergency Lighting", load_kind: "resistive_lighting", running_kw: 40, running_pf: 1.0 },
          ],
        },
        {
          label: "Step 2: 125 HP Chiller (ATL)",
          loads: [
            { id: "chiller_atl", label: "125 HP Chiller Motor", load_kind: "motor", hp: 125, motor_efficiency: 0.91, running_pf: 0.85, nema_code_letter: "G", starting_method: "across_the_line", starting_pf: 0.4 },
          ],
        },
      ],
    },
    expect: {
      total_running_kw: { value: 142.43, unit: "kW", tol: 0.05 },
      peak_step_added_skva: { value: 786.25, unit: "kVA", tol: 0.05 },
      required_gen_kva_for_dip: { value: 566.1, unit: "kVA", tol: 0.05 },
      required_nameplate_kw: { value: 452.88, unit: "kW", tol: 0.05 },
      governing_criterion: { value: "voltage_dip" },
      step_2_voltage_dip_pct: { value: 31.17, unit: "pct", tol: 0.05 },
      max_voltage_dip_actual_pct: { value: 31.17, unit: "pct", tol: 0.05 },
      selected_gen_effective_skva: { value: 434.03, unit: "kVA", tol: 0.05 },
      selected_gen_pass: { value: false },
      passes: { value: false },
    },
    source: {
      kind: "hand",
      steps: [
        "125 HP Code G motor across-the-line: P_run = 125*0.7457/0.91 = 102.43 kW (total running = 142.43 kW); DeltaS_start = 125 * 6.29 * 1.00 = 786.25 kVA",
        "250 kW / 0.80 PF = 312.5 kVA base; effective skVA at 20% dip (X''d = 0.18) = (312.5/0.18)*(0.20/0.80) = 434.03 kVA",
        "Step 2 voltage dip: (786.25 * 0.18) / (312.5 + 141.525) = 31.17% > 20% => FAIL",
        "Dip-governed requirement: S_req = 786.25 * 0.18 * (0.80/0.20) = 566.10 kVA => 452.88 kW at 0.80 PF",
      ],
    },
  },
  {
    calc: GENERATOR_SIZING_CALC_ID,
    version: "1.0.0",
    label: "125 HP motor on VFD passing 20% voltage dip + 48-hr NFPA 110 diesel tank check (PASS)",
    inputs: {
      voltage_v: 480,
      phases: 3,
      duty: "standby",
      fuel: "diesel",
      rated_pf: 0.8,
      max_voltage_dip_pct: 20,
      max_freq_dip_pct: 10,
      xd_double_prime_pu: { value: 0.18, source: "Alternator datasheet (250 kW unit, X''d = 0.18 pu)" },
      altitude_ft: 0,
      ambient_temp_f: 77,
      selected_gen_kw: 250,
      runtime_hours: 48,
      selected_tank_gal: 600,
      steps: [
        {
          label: "Step 1: Emergency Lighting",
          loads: [
            { id: "ltg_base", label: "Emergency Lighting", load_kind: "resistive_lighting", running_kw: 40, running_pf: 1.0 },
          ],
        },
        {
          label: "Step 2: 125 HP Chiller (VFD)",
          loads: [
            { id: "chiller_vfd", label: "125 HP Chiller Motor (VFD)", load_kind: "motor", hp: 125, motor_efficiency: 0.91, running_pf: 0.85, nema_code_letter: "G", starting_method: "vfd", starting_pf: 0.4 },
          ],
        },
      ],
    },
    expect: {
      total_running_kw: { value: 142.43, unit: "kW", tol: 0.05 },
      peak_step_added_skva: { value: 196.56, unit: "kVA", tol: 0.05 },
      step_2_voltage_dip_pct: { value: 10.17, unit: "pct", tol: 0.05 },
      max_voltage_dip_actual_pct: { value: 10.17, unit: "pct", tol: 0.05 },
      operating_fuel_rate_gph: { value: 10.26, unit: "gph", tol: 0.05 },
      required_usable_fuel_gal: { value: 492.2, unit: "gal", tol: 0.2 },
      required_gross_tank_gal: { value: 546.9, unit: "gal", tol: 0.2 },
      selected_gen_pass: { value: true },
      fuel_tank_pass: { value: true },
      passes: { value: true },
    },
    source: {
      kind: "hand",
      steps: [
        "125 HP Code G motor on VFD (0.25x): DeltaS_start = 125 * 6.29 * 0.25 = 196.56 kVA (reduced from 786.25 kVA)",
        "Step 2 voltage dip on 250 kW / 312.5 kVA (X''d = 0.18): (196.56 * 0.18) / (312.5 + 35.38) = 10.17% <= 20% (PASS)",
        "NFPA 110 48-hr diesel at 142.43 kW operating load: 142.43 * 0.072 = 10.255 gph => 492.2 gal usable / 0.90 = 546.9 gal gross <= 600 gal (PASS)",
      ],
    },
  },
];
