// SPDX-License-Identifier: Apache-2.0
import type { CalcReferenceCase } from "@permitzip/bim-calc";
import { CONDENSATION_RISK_CALC_ID, CONDENSATION_RISK_VERSION } from "./condensation-risk-id";

/**
 * Four hand-worked ISO 13788:2012 / ASHRAE Handbook—Fundamentals Ch. 25 Glaser
 * interstitial condensation and interior surface mold-risk reference cases,
 * pinned to version `1.0.0`:
 *
 * 1. Cold-climate insulated wall WITHOUT interior vapor retarder -> interstitial
 *    condensation at insulation/OSB sheathing interface.
 * 2. Same wall WITH warm-side interior vapor retarder (sd = 50 m) -> zero
 *    interstitial condensation (`status: "pass"`).
 * 3. Uninsulated solid brick masonry wall in severe cold -> interior surface
 *    mold risk (φ_si >= 80%) and exact f_Rsi temperature factor (edge case).
 * 4. Hot-humid cooling climate reverse inward vapor drive -> interstitial
 *    condensation behind cool interior vinyl wall covering (multi-plane hull edge case).
 */

export const CONDENSATION_RISK_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: CONDENSATION_RISK_CALC_ID,
    version: CONDENSATION_RISK_VERSION,
    label: "Cold-climate insulated wall without interior vapor retarder (winter outward drive)",
    inputs: {
      assembly_name: "Insulated wall without vapor retarder",
      basis: "Hand-worked ISO 13788 winter design case (20 °C / 50% RH indoor, -10 °C / 80% RH outdoor, 60-day winter period)",
      interior_temp_c: 20,
      interior_rh_pct: 50,
      exterior_temp_c: -10,
      exterior_rh_pct: 80,
      r_si_m2k_w: 0.13,
      r_se_m2k_w: 0.04,
      condensation_duration_hours: 1440,
      layers: [
        { name: "Gypsum board", thickness_mm: 12.5, thermal_conductivity_w_mk: 0.25, mu: 8, source: "ISO 10456:2007 Table 3 — Gypsum plasterboard" },
        { name: "Mineral wool insulation", thickness_mm: 140, thermal_conductivity_w_mk: 0.035, mu: 1, source: "ISO 10456:2007 Table 4 — Mineral wool" },
        { name: "OSB exterior sheathing", thickness_mm: 12, thermal_conductivity_w_mk: 0.13, mu: 50, source: "ISO 10456:2007 Table 3 — Oriented strand board" },
      ],
    },
    expect: {
      status: { value: "condensation_risk" },
      total_r_m2k_w: { value: 4.3123, unit: "m2.K/W", tol: 0.001 },
      u_value_w_m2k: { value: 0.2319, unit: "W/m2.K", tol: 0.0005 },
      total_sd_m: { value: 0.84, unit: "m", tol: 0.001 },
      interior_vapor_pressure_pa: { value: 1169.4, unit: "Pa", tol: 0.5 },
      exterior_vapor_pressure_pa: { value: 207.92, unit: "Pa", tol: 0.5 },
      interior_surface_temp_c: { value: 19.096, unit: "degC", tol: 0.01 },
      interior_surface_rh_pct: { value: 52.89, unit: "%", tol: 0.1 },
      temperature_factor_f_rsi: { value: 0.9699, unit: "1", tol: 0.0005 },
      interior_surface_condensation: { value: false },
      interior_mold_risk: { value: false },
      interstitial_condensation: { value: true },
      condensation_plane_count: { value: 1, unit: "ea", tol: 0 },
      total_condensation_rate_g_m2_day: { value: 61.764, unit: null, tol: 0.1 },
      accumulated_moisture_g_m2: { value: 3705.9, unit: null, tol: 5 },
    },
    source: {
      kind: "hand",
      steps: [
        "Layer thermal resistances: R_gyp = 0.0125/0.25 = 0.0500, R_wool = 0.140/0.035 = 4.0000, R_osb = 0.012/0.13 = 0.092308 m²·K/W; R_T = 0.13 + 0.05 + 4.00 + 0.092308 + 0.04 = 4.312308 m²·K/W (U = 0.23189 W/(m²·K))",
        "Layer vapor thicknesses: sd_gyp = 8 × 0.0125 = 0.10 m, sd_wool = 1 × 0.140 = 0.14 m, sd_osb = 50 × 0.012 = 0.60 m; S_d = 0.84 m",
        "Boundary vapor pressures (Hyland–Wexler): p_i = 0.50 × 2338.80 = 1169.40 Pa; p_e = 0.80 × 259.90 = 207.92 Pa",
        "At insulation/OSB interface (j = 2, R_cum = 4.18 m²·K/W, sd_cum = 0.24 m): T_2 = 20 − (4.18/4.312308)×30 = −9.080 °C, p_sat(T_2) = 281.95 Pa < p_lin(0.24) = 894.69 Pa -> condensation plane at j = 2",
        "Glaser condensation flux (δ₀ = 2.0×10⁻¹⁰ kg/(m·s·Pa)): g_c = 2.0e-10 × ((1169.40 − 281.95)/0.24 − (281.95 − 207.92)/0.60) = 7.1487×10⁻⁷ kg/(m²·s) = 61.764 g/(m²·day); over 1440 h (60 d) = 3705.9 g/m²",
      ],
    },
  },
  {
    calc: CONDENSATION_RISK_CALC_ID,
    version: CONDENSATION_RISK_VERSION,
    label: "Cold-climate insulated wall with warm-side vapor retarder (sd = 50 m, pass)",
    inputs: {
      assembly_name: "Insulated wall with interior PE vapor retarder",
      basis: "Same wall as Case 1 with warm-side sd = 50 m polyethylene vapor retarder (ISO 13788 §6.4)",
      interior_temp_c: 20,
      interior_rh_pct: 50,
      exterior_temp_c: -10,
      exterior_rh_pct: 80,
      r_si_m2k_w: 0.13,
      r_se_m2k_w: 0.04,
      condensation_duration_hours: 1440,
      layers: [
        { name: "Gypsum board", thickness_mm: 12.5, thermal_conductivity_w_mk: 0.25, mu: 8, source: "ISO 10456:2007 Table 3 — Gypsum plasterboard" },
        { name: "Polyethylene vapor retarder", thickness_mm: 0.2, thermal_conductivity_w_mk: 0.33, sd_m: 50, source: "ISO 10456:2007 Table 3 — PE vapor control layer (sd = 50 m)" },
        { name: "Mineral wool insulation", thickness_mm: 140, thermal_conductivity_w_mk: 0.035, mu: 1, source: "ISO 10456:2007 Table 4 — Mineral wool" },
        { name: "OSB exterior sheathing", thickness_mm: 12, thermal_conductivity_w_mk: 0.13, mu: 50, source: "ISO 10456:2007 Table 3 — Oriented strand board" },
      ],
    },
    expect: {
      status: { value: "pass" },
      total_r_m2k_w: { value: 4.3129, unit: "m2.K/W", tol: 0.001 },
      u_value_w_m2k: { value: 0.2319, unit: "W/m2.K", tol: 0.0005 },
      total_sd_m: { value: 50.84, unit: "m", tol: 0.001 },
      interior_surface_temp_c: { value: 19.096, unit: "degC", tol: 0.01 },
      interior_surface_rh_pct: { value: 52.89, unit: "%", tol: 0.1 },
      temperature_factor_f_rsi: { value: 0.9699, unit: "1", tol: 0.0005 },
      interior_surface_condensation: { value: false },
      interior_mold_risk: { value: false },
      interstitial_condensation: { value: false },
      condensation_plane_count: { value: 0, unit: "ea", tol: 0 },
      total_condensation_rate_g_m2_day: { value: 0, unit: null, tol: 0 },
      accumulated_moisture_g_m2: { value: 0, unit: null, tol: 0 },
    },
    source: {
      kind: "hand",
      steps: [
        "Adding 0.2 mm PE membrane (λ = 0.33, R = 0.000606 m²·K/W, sd = 50 m) yields R_T = 4.312914 m²·K/W and S_d = 0.10 + 50 + 0.14 + 0.60 = 50.84 m",
        "At insulation/OSB interface (j = 3, sd_cum = 50.24 m): T_3 = −9.080 °C, p_sat(T_3) = 281.95 Pa; linear vapor pressure p_lin(50.24) = 1169.40 + (207.92 − 1169.40) × (50.24 / 50.84) = 219.27 Pa < 281.95 Pa",
        "At gypsum/retarder (j = 1, p_lin = 1167.51 Pa < 2163.45 Pa) and retarder/wool (j = 2, p_lin = 221.92 Pa < 2162.88 Pa), p_lin < p_sat at every interface -> zero condensation, status = pass",
      ],
    },
  },
  {
    calc: CONDENSATION_RISK_CALC_ID,
    version: CONDENSATION_RISK_VERSION,
    label: "Uninsulated solid masonry wall in severe cold (interior surface mold risk φ_si >= 80%)",
    edge: true,
    inputs: {
      assembly_name: "Uninsulated 200 mm solid brick masonry wall",
      basis: "ISO 13788 §5.2 interior surface mold-risk check (20 °C / 50% RH indoor, -10 °C / 80% RH outdoor)",
      interior_temp_c: 20,
      interior_rh_pct: 50,
      exterior_temp_c: -10,
      exterior_rh_pct: 80,
      r_si_m2k_w: 0.13,
      r_se_m2k_w: 0.04,
      layers: [
        { name: "Solid brick masonry", thickness_mm: 200, thermal_conductivity_w_mk: 0.77, mu: 10, source: "ISO 10456:2007 Table 3 — Solid clay brick masonry (1700 kg/m³)" },
      ],
    },
    expect: {
      status: { value: "mold_risk" },
      total_r_m2k_w: { value: 0.42974, unit: "m2.K/W", tol: 0.0005 },
      u_value_w_m2k: { value: 2.327, unit: "W/m2.K", tol: 0.002 },
      total_sd_m: { value: 2.0, unit: "m", tol: 0.001 },
      interior_surface_temp_c: { value: 10.925, unit: "degC", tol: 0.01 },
      interior_surface_rh_pct: { value: 89.53, unit: "%", tol: 0.1 },
      temperature_factor_f_rsi: { value: 0.69749, unit: "1", tol: 0.0005 },
      interior_surface_condensation: { value: false },
      interior_mold_risk: { value: true },
      interstitial_condensation: { value: false },
      condensation_plane_count: { value: 0, unit: "ea", tol: 0 },
      total_condensation_rate_g_m2_day: { value: 0, unit: null, tol: 0 },
    },
    source: {
      kind: "hand",
      steps: [
        "R_masonry = 0.200 / 0.77 = 0.259740 m²·K/W; R_T = 0.13 + 0.259740 + 0.04 = 0.429740 m²·K/W (U = 2.32699 W/(m²·K))",
        "Interior surface temperature factor: f_Rsi = 1 − R_si / R_T = 1 − 0.13 / 0.429740 = 0.69749",
        "Interior surface temperature: T_si = 20 − (0.13 / 0.429740) × 30 = 10.925 °C; p_sat(10.925 °C) = 1306.19 Pa",
        "Interior surface RH: φ_si = p_i / p_sat(T_si) = 1169.40 / 1306.19 = 89.53% (exceeds ISO 13788 §5.2 80% mold risk threshold, below 100% surface condensation)",
      ],
    },
  },
  {
    calc: CONDENSATION_RISK_CALC_ID,
    version: CONDENSATION_RISK_VERSION,
    label: "Hot-humid cooling climate reverse inward vapor drive behind interior vinyl wall covering",
    edge: true,
    inputs: {
      assembly_name: "Cooled wall with low-permeance interior vinyl wall covering",
      basis: "ASHRAE Ch. 25 hot-humid reverse vapor drive (24 °C / 50% RH cooled indoor, 35 °C / 80% RH humid outdoor, 60-day cooling period)",
      interior_temp_c: 24,
      interior_rh_pct: 50,
      exterior_temp_c: 35,
      exterior_rh_pct: 80,
      r_si_m2k_w: 0.13,
      r_se_m2k_w: 0.04,
      condensation_duration_hours: 1440,
      layers: [
        { name: "Vinyl wall covering", thickness_mm: 1, thermal_conductivity_w_mk: 0.17, sd_m: 10, source: "ASHRAE Handbook—Fundamentals Ch. 25 — Type II vinyl wall covering (low permeance)" },
        { name: "Gypsum board", thickness_mm: 12.5, thermal_conductivity_w_mk: 0.25, mu: 8, source: "ISO 10456:2007 Table 3 — Gypsum plasterboard" },
        { name: "Mineral wool insulation", thickness_mm: 140, thermal_conductivity_w_mk: 0.035, mu: 1, source: "ISO 10456:2007 Table 4 — Mineral wool" },
        { name: "Exterior cement stucco", thickness_mm: 20, thermal_conductivity_w_mk: 0.72, mu: 15, source: "ISO 10456:2007 Table 3 — Exterior cement rendering" },
      ],
    },
    expect: {
      status: { value: "condensation_risk" },
      total_r_m2k_w: { value: 4.2537, unit: "m2.K/W", tol: 0.001 },
      u_value_w_m2k: { value: 0.2351, unit: "W/m2.K", tol: 0.0005 },
      total_sd_m: { value: 10.54, unit: "m", tol: 0.001 },
      interior_vapor_pressure_pa: { value: 1492.56, unit: "Pa", tol: 0.5 },
      exterior_vapor_pressure_pa: { value: 4502.26, unit: "Pa", tol: 0.5 },
      interior_surface_temp_c: { value: 24.336, unit: "degC", tol: 0.01 },
      interior_surface_rh_pct: { value: 49.0, unit: "%", tol: 0.1 },
      interior_surface_condensation: { value: false },
      interior_mold_risk: { value: false },
      interstitial_condensation: { value: true },
      condensation_plane_count: { value: 2, unit: "ea", tol: 0 },
      total_condensation_rate_g_m2_day: { value: 53.465, unit: null, tol: 0.1 },
      accumulated_moisture_g_m2: { value: 3207.9, unit: null, tol: 5 },
    },
    source: {
      kind: "hand",
      steps: [
        "R_T = 0.13 + 0.001/0.17 + 0.0125/0.25 + 0.14/0.035 + 0.02/0.72 + 0.04 = 4.25366 m²·K/W (U = 0.23509 W/(m²·K)); S_d = 10 + 0.10 + 0.14 + 0.30 = 10.54 m",
        "Reverse inward vapor drive: p_i = 0.50 × 2985.12 = 1492.56 Pa < p_e = 0.80 × 5627.83 = 4502.26 Pa",
        "At j = 1 (Vinyl/Gypsum, sd = 10.00 m): T_1 = 24.351 °C, p_sat = 3048.72 Pa < p_lin = 4348.06 Pa; at j = 2 (Gypsum/Wool, sd = 10.10 m): T_2 = 24.481 °C, p_sat = 3072.42 Pa < p_lin = 4376.61 Pa",
        "Lower convex hull vertices (0, 1492.56) -> (10.00, 3048.72) -> (10.10, 3072.42) -> (10.54, 4502.26): increasing slopes 155.62 < 236.96 < 3249.64 Pa/m yield two active planes",
        "Condensation fluxes: g_c1 = δ₀(236.96 − 155.62) = 1.406 g/(m²·day) behind vinyl; g_c2 = δ₀(3249.64 − 236.96) = 52.059 g/(m²·day) at gypsum/wool; total = 53.465 g/(m²·day) = 3207.9 g/m² over 1440 h",
      ],
    },
  },
];
