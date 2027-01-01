// SPDX-License-Identifier: Apache-2.0
import type { CalcReferenceCase } from "@permitzip/bim-pack/runtime";
import { STEAM_PIPE_SIZING_CALC_ID } from "./steam-pipe-id";

/**
 * Hand-worked reference cases for `mech.steam_pipe_sizing` pinned to `1.0.0`.
 *
 * Cross-checked against:
 * - IAPWS-IF97 Region 4 / IAPWS-95 (Wagner & Pruss 2002) saturated steam tables
 * - ASME B36.10M Schedule 40 & Schedule 80 carbon steel internal pipe diameters
 * - ASHRAE Handbook—Fundamentals Ch. 22 (Pipe Sizing — Steam & Condensate,
 *   Babcock/Unwin equation, Darcy–Weisbach / Colebrook–White verification,
 *   Table 16 velocity limits, and return main capacity tables)
 *
 * Five cases cover:
 * 1. Low-pressure 15 psig, 2,500 lb/hr main auto-sizing (PASS, selects 5" Sch 40).
 * 2. Medium/high-pressure 100 psig, 8,000 lb/hr main with 5 psig dry_gravity
 *    condensate return and flash steam calculation (PASS).
 * 3. Counterflow riser at 5 psig sized from thermal load (150 MBH -> lb/hr via h_fg)
 *    under the 2,000 fpm counterflow limit (PASS, selects 2-1/2" Sch 40).
 * 4. 50 psig, 4,000 lb/hr main with 0 psig vented receiver flash steam and
 *    Schedule 80 pumped condensate return sizing (PASS).
 * 5. Edge case: Undersized fixed 2" Sch 40 pipe at 15 psig, 2,500 lb/hr over 200 ft
 *    exceeding velocity, friction rate, and 50% gauge pressure / negative outlet limits (FAIL).
 */
export const STEAM_PIPE_SIZING_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: STEAM_PIPE_SIZING_CALC_ID,
    version: "1.0.0",
    label: "15 psig low-pressure 2,500 lb/hr steam main auto-sizing (5 in. Sch 40 PASS)",
    inputs: {
      inlet_psig: 15,
      steam_lb_hr: 2500,
      schedule: "sch40",
      service: "main",
      equiv_length_ft: 150,
    },
    expect: {
      inlet_psia: { value: 29.696, unit: "psi", tol: 0.01 },
      saturation_temp_f: { value: 249.72, unit: "degF", tol: 0.2 },
      specific_volume_ft3_lb: { value: 13.8803, unit: "ft3/lb", tol: 0.05 },
      latent_heat_btu_lb: { value: 945.58, unit: "Btu/lb", tol: 1.0 },
      steam_lb_hr: { value: 2500, unit: "lb/h", tol: 0.1 },
      nominal_pipe_in: { value: 5, unit: "in", tol: 0 },
      internal_diameter_in: { value: 5.047, unit: "in", tol: 0.001 },
      velocity_fpm: { value: 4162.9, unit: "fpm", tol: 15 },
      max_velocity_fpm: { value: 6000, unit: "fpm", tol: 0 },
      dp_babcock_psi_per_100ft: { value: 0.1647, unit: "psi_per_100ft", tol: 0.003 },
      dp_darcy_psi_per_100ft: { value: 0.1577, unit: "psi_per_100ft", tol: 0.005 },
      total_dp_psi: { value: 0.247, unit: "psi", tol: 0.005 },
      outlet_psig: { value: 14.753, unit: "psi", tol: 0.01 },
      passes: { value: true },
    },
    source: {
      kind: "hand",
      steps: [
        "15 psig + 14.696 psia = 29.696 psia => T_sat = 249.72 F, v_g = 13.8803 ft3/lb, h_fg = 945.58 Btu/lb (IAPWS-95 / ASME Steam Tables).",
        "Low-pressure main defaults: max_velocity = 6,000 fpm, max_dp = 0.25 psi/100 ft.",
        "4 in. Sch 40 (ID 4.026 in): V = 3.0558 * 2500 * 13.8803 / 4.026^2 = 6,542.0 fpm > 6,000 fpm and dP_100 = 0.5636 psi/100 ft > 0.25 (fails).",
        "5 in. Sch 40 (ID 5.047 in): V = 4,162.9 fpm <= 6,000 fpm; Babcock dP_100 = 0.0001306 * (2500/60)^2 * 100 * 13.8803 * (1 + 3.6/5.047) / 5.047^5 = 0.1647 psi/100 ft <= 0.25; Darcy-Weisbach dP_100 = 0.1577 psi/100 ft; total dP (150 ft) = 0.2470 psi, P_out = 14.753 psig (PASS).",
      ],
    },
  },
  {
    calc: STEAM_PIPE_SIZING_CALC_ID,
    version: "1.0.0",
    label: "100 psig 8,000 lb/hr main with 5 psig dry-gravity condensate return & flash steam (PASS)",
    inputs: {
      inlet_psig: 100,
      steam_lb_hr: 8000,
      schedule: "sch40",
      service: "main",
      equiv_length_ft: 300,
      return_type: "dry_gravity",
      return_schedule: "sch80",
      trap_downstream_psig: 5,
      return_dp_grade_psi_per_100ft: 0.125,
    },
    expect: {
      inlet_psia: { value: 114.696, unit: "psi", tol: 0.01 },
      saturation_temp_f: { value: 337.88, unit: "degF", tol: 0.2 },
      specific_volume_ft3_lb: { value: 3.8919, unit: "ft3/lb", tol: 0.02 },
      latent_heat_btu_lb: { value: 880.77, unit: "Btu/lb", tol: 1.0 },
      nominal_pipe_in: { value: 5, unit: "in", tol: 0 },
      velocity_fpm: { value: 3735.1, unit: "fpm", tol: 15 },
      dp_babcock_psi_per_100ft: { value: 0.4728, unit: "psi_per_100ft", tol: 0.005 },
      total_dp_psi: { value: 1.4184, unit: "psi", tol: 0.02 },
      outlet_psig: { value: 98.582, unit: "psi", tol: 0.03 },
      flash_steam_pct: { value: 11.82, unit: "pct", tol: 0.1 },
      flash_steam_lb_hr: { value: 945.8, unit: "lb/h", tol: 5.0 },
      flash_steam_cfm: { value: 321.3, unit: "cfm", tol: 2.0 },
      return_nominal_pipe_in: { value: 4, unit: "in", tol: 0 },
      return_flash_velocity_fpm: { value: 4024.5, unit: "fpm", tol: 20 },
      passes: { value: true },
    },
    source: {
      kind: "hand",
      steps: [
        "100 psig (114.696 psia): T_sat = 337.88 F, v_g = 3.8919 ft3/lb, h_f = 309.00 Btu/lb, h_fg = 880.77 Btu/lb.",
        "Medium-pressure main (15 < P <= 100 psig): max_velocity = 10,000 fpm, max_dp = 1.0 psi/100 ft. 4 in. Sch 40 dP_100 = 1.618 psi/100 ft > 1.0 => auto-selects 5 in. Sch 40 (V = 3,735.1 fpm, dP_100 = 0.4728 psi/100 ft, total dP = 1.418 psi).",
        "Flash steam from 100 psig (h_f = 309.00) to 5 psig (h_f = 195.44, h_fg = 960.49, v_g = 20.3829): f_flash = (309.00 - 195.44)/960.49 = 11.823% => 945.8 lb/hr (321.3 cfm).",
        "Dry gravity return at 1/8 psi/100 ft: 4 in. Sch 80 (ID 3.826 in) has 9,500 lb/hr table capacity >= 8,000 lb/hr and flash steam velocity = 4,024.5 fpm <= 5,000 fpm (PASS).",
      ],
    },
  },
  {
    calc: STEAM_PIPE_SIZING_CALC_ID,
    version: "1.0.0",
    label: "5 psig counterflow riser from 150 MBH thermal load (2,000 fpm limit, 2-1/2 in. Sch 40 PASS)",
    inputs: {
      inlet_psig: 5,
      load_mbh: 150,
      schedule: "sch40",
      service: "riser_counterflow",
      equiv_length_ft: 60,
    },
    expect: {
      saturation_temp_f: { value: 227.1, unit: "degF", tol: 0.2 },
      latent_heat_btu_lb: { value: 960.49, unit: "Btu/lb", tol: 1.0 },
      steam_lb_hr: { value: 156.17, unit: "lb/h", tol: 0.3 },
      max_velocity_fpm: { value: 2000, unit: "fpm", tol: 0 },
      nominal_pipe_in: { value: 2.5, unit: "in", tol: 0 },
      velocity_fpm: { value: 1595.7, unit: "fpm", tol: 10 },
      dp_babcock_psi_per_100ft: { value: 0.0483, unit: "psi_per_100ft", tol: 0.002 },
      total_dp_psi: { value: 0.029, unit: "psi", tol: 0.002 },
      outlet_psig: { value: 4.971, unit: "psi", tol: 0.005 },
      passes: { value: true },
    },
    source: {
      kind: "hand",
      steps: [
        "5 psig (19.696 psia): T_sat = 227.10 F, v_g = 20.3829 ft3/lb, h_fg = 960.49 Btu/lb.",
        "Mass flow from thermal load: m_dot = 150,000 / 960.49 = 156.17 lb/hr.",
        "Counterflow riser velocity limit = 2,000 fpm (ASHRAE Ch. 22 Table 16). 2 in. Sch 40 yields V = 2,276.7 fpm > 2,000 fpm => selects 2-1/2 in. Sch 40 (ID 2.469 in): V = 1,595.7 fpm, dP_100 = 0.0483 psi/100 ft, total dP (60 ft) = 0.0290 psi (PASS).",
      ],
    },
  },
  {
    calc: STEAM_PIPE_SIZING_CALC_ID,
    version: "1.0.0",
    label: "50 psig 4,000 lb/hr main with 0 psig vented receiver & Sch 80 pumped condensate return (PASS)",
    inputs: {
      inlet_psig: 50,
      steam_lb_hr: 4000,
      schedule: "sch40",
      service: "main",
      equiv_length_ft: 200,
      return_type: "pumped_condensate",
      return_schedule: "sch80",
      trap_downstream_psig: 0,
    },
    expect: {
      saturation_temp_f: { value: 297.65, unit: "degF", tol: 0.2 },
      nominal_pipe_in: { value: 4, unit: "in", tol: 0 },
      velocity_fpm: { value: 5041.0, unit: "fpm", tol: 15 },
      dp_babcock_psi_per_100ft: { value: 0.6949, unit: "psi_per_100ft", tol: 0.008 },
      total_dp_psi: { value: 1.3897, unit: "psi", tol: 0.02 },
      outlet_psig: { value: 48.61, unit: "psi", tol: 0.03 },
      flash_steam_pct: { value: 8.98, unit: "pct", tol: 0.1 },
      condensate_gpm: { value: 7.59, unit: "gpm", tol: 0.05 },
      return_nominal_pipe_in: { value: 1.25, unit: "in", tol: 0 },
      return_liquid_velocity_fps: { value: 1.898, unit: "fps", tol: 0.03 },
      return_dp_psi_per_100ft: { value: 0.5327, unit: "psi_per_100ft", tol: 0.02 },
      passes: { value: true },
    },
    source: {
      kind: "hand",
      steps: [
        "50 psig (64.696 psia): T_sat = 297.65 F, v_g = 6.6848 ft3/lb, h_f = 267.30 Btu/lb. 4 in. Sch 40: V = 5,041.0 fpm <= 10,000, dP_100 = 0.6949 <= 1.0 psi/100 ft, total dP (200 ft) = 1.390 psi.",
        "Vented 0 psig receiver flash: f_flash = (267.30 - 180.16)/970.18 = 8.981% => remaining liquid = 3,640.8 lb/hr = 7.587 gpm at 212 F (rho_f = 59.81 lb/ft3).",
        "Pumped condensate Sch 80 (limits <= 5.0 ft/s and <= 2.0 psi/100 ft): 1 in. Sch 80 has dP_100 = 2.32 psi/100 ft > 2.0 => auto-selects 1-1/4 in. Sch 80 (ID 1.278 in): V = 1.898 ft/s, dP_100 = 0.5327 psi/100 ft (PASS).",
      ],
    },
  },
  {
    calc: STEAM_PIPE_SIZING_CALC_ID,
    version: "1.0.0",
    edge: true,
    label: "Undersized fixed 2 in. Sch 40 pipe at 15 psig, 2,500 lb/hr over 200 ft (FAIL)",
    inputs: {
      inlet_psig: 15,
      steam_lb_hr: 2500,
      schedule: "sch40",
      service: "main",
      nominal_pipe_in: 2,
      equiv_length_ft: 200,
    },
    expect: {
      nominal_pipe_in: { value: 2, unit: "in", tol: 0 },
      internal_diameter_in: { value: 2.067, unit: "in", tol: 0.001 },
      velocity_fpm: { value: 24818.6, unit: "fpm", tol: 40 },
      velocity_utilization: { value: 4.1364, unit: "ratio", tol: 0.01 },
      dp_babcock_psi_per_100ft: { value: 22.868, unit: "psi_per_100ft", tol: 0.1 },
      total_dp_psi: { value: 45.736, unit: "psi", tol: 0.2 },
      outlet_psig: { value: -30.736, unit: "psi", tol: 0.2 },
      passes: { value: false },
    },
    source: {
      kind: "hand",
      steps: [
        "Fixed 2 in. Sch 40 (ID 2.067 in) carrying 2,500 lb/hr at 15 psig (v_g = 13.8803 ft3/lb).",
        "Velocity = 3.0558 * 2500 * 13.8803 / 2.067^2 = 24,818.6 fpm (4.136x the 6,000 fpm limit => FAIL).",
        "Babcock dP_100 = 22.868 psi/100 ft (91.5x the 0.25 psi/100 ft limit); over 200 ft total dP = 45.736 psi => P_out = -30.736 psig (< 0 psig and > 50% gauge pressure => FAIL).",
      ],
    },
  },
];
