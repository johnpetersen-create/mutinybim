// SPDX-License-Identifier: Apache-2.0
import type { CalcReferenceCase } from "@permitzip/bim-calc";
import { CABLE_TRAY_NEC392_CALC_ID, CABLE_TRAY_NEC392_CALC_VERSION } from "./cable-tray-nec392-id";

/**
 * Four hand-worked NFPA 70 (NEC 2023) Article 392 & NEMA VE 1 reference cases
 * for `electrical.cable_tray_nec392`, pinned to version 1.0.0:
 *  1. Mixed industrial ladder tray (18 in x 4 in, 4 x 4/0+ TC + 24 x #10 TC)
 *     using NEC Table 392.22(A) Col 2 formula (21.0 - 1.2 * Sd) -> PASS (NEMA 12A)
 *  2. Overfilled solid-bottom tray (12 in, 30 x power cables exceeding 11.0 in²
 *     Table 392.22(A) Col 3 limit) -> FAIL (recommends 24 in tray with 20% spare)
 *  3. Single-conductor feeder ladder tray (24 in, 12 x 500 kcmil + 3 x 1000 kcmil)
 *     using NEC Table 392.22(B) Col 2 formula (26.0 - 1.1 * Sd) with
 *     covered_unventilated: true (0.95 cover derating) -> PASS
 *  4. Edge case: Mixed 600V power + 15kV MV cables in a 12 in ladder tray
 *     requiring NEC 392.20(A) solid fixed barrier and 85 lb/ft cable load
 *     requiring NEMA 12C (100 lb/ft) load class -> PASS with barrier_required: true
 */
export const CABLE_TRAY_NEC392_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: CABLE_TRAY_NEC392_CALC_ID,
    version: CABLE_TRAY_NEC392_CALC_VERSION,
    label: "Mixed industrial ladder tray 18x4 in (4x 250 kcmil TC + 24x #10 TC, Table 392.22(A) Col 2) — PASS",
    inputs: {
      mark: "CT-1",
      tray_type: "ladder",
      tray_width_in: 18,
      tray_depth_in: 4,
      covered_unventilated: false,
      future_spare_pct: 20,
      support_span_ft: 12,
      cables: [
        {
          label: "3/C 250 kcmil Cu Type TC-ER",
          cable_category: "multiconductor_4_0_and_larger",
          count: 4,
          outer_diameter_in: 1.65,
          weight_lb_per_ft: 2.95,
          voltage_class: "power_600v",
        },
        {
          label: "4/C #10 AWG Cu Type TC",
          cable_category: "multiconductor_smaller_than_4_0",
          count: 24,
          outer_diameter_in: 0.56,
          weight_lb_per_ft: 0.25,
          voltage_class: "power_600v",
        },
      ],
    },
    expect: {
      tray_width_in: { value: 18, unit: "in", tol: 0 },
      sum_large_diameters_in: { value: 6.6, unit: "in", tol: 0.001 },
      sum_area_sqin: { value: 5.9112, unit: "in2", tol: 0.005 },
      allowable_area_sqin: { value: 21.0, unit: "in2", tol: 0.001 },
      remaining_allowable_area_sqin: { value: 13.08, unit: "in2", tol: 0.005 },
      fill_utilization_pct: { value: 65.86, unit: "pct", tol: 0.05 },
      spare_capacity_pct: { value: 34.14, unit: "pct", tol: 0.05 },
      ampacity_adjustment_factor: { value: 1.0, unit: "ratio", tol: 0.001 },
      total_cable_weight_lb_per_ft: { value: 17.8, unit: "plf", tol: 0.01 },
      recommended_tray_width_in: { value: 18, unit: "in", tol: 0 },
      required_nema_load_class: { value: "12A" },
      barrier_required: { value: false },
      overall_pass: { value: true },
      status: { value: "PASS" },
    },
    source: {
      kind: "hand",
      steps: [
        "Large multiconductor (>=4/0 AWG) diameter sum: Sd = 4 * 1.65 = 6.60 in <= 18.0 in single-layer limit (NEC 392.22(A)(3)).",
        "Smaller multiconductor (<4/0 AWG) area sum: 24 * (pi/4 * 0.56^2) = 24 * 0.24630 = 5.9112 in².",
        "NEC 2023 Table 392.22(A) Col 1 for 18 in ladder tray = 21.0 in²; Col 2 remaining area = 21.0 - 1.2 * 6.60 = 13.08 in² >= 5.9112 in².",
        "Effective combined fill = (5.9112 + 1.2 * 6.60) / 21.0 = 13.8312 / 21.0 = 65.86%; spare capacity = 34.14% >= 20% design reserve.",
        "12 in tray Col 1 = 14.0 in² gives 98.79% fill (< 20% spare), so recommended_tray_width_in = 18 in.",
        "Total cable weight = 4 * 2.95 + 24 * 0.25 = 17.80 lb/ft <= 50 lb/ft at 12 ft span -> NEMA VE 1 Class 12A.",
      ],
    },
  },
  {
    calc: CABLE_TRAY_NEC392_CALC_ID,
    version: CABLE_TRAY_NEC392_CALC_VERSION,
    label: "Overfilled 12 in solid-bottom tray (30x #6 TC exceeding 11.0 in² Table 392.22(A) Col 3) — FAIL",
    inputs: {
      mark: "CT-OVF",
      tray_type: "solid_bottom",
      tray_width_in: 12,
      tray_depth_in: 4,
      covered_unventilated: false,
      future_spare_pct: 20,
      support_span_ft: 12,
      cables: [
        {
          label: "3/C #6 AWG Cu Type TC",
          cable_category: "multiconductor_smaller_than_4_0",
          count: 30,
          outer_diameter_in: 0.78,
          weight_lb_per_ft: 0.55,
          voltage_class: "power_600v",
        },
      ],
    },
    expect: {
      tray_width_in: { value: 12, unit: "in", tol: 0 },
      sum_area_sqin: { value: 14.3351, unit: "in2", tol: 0.005 },
      allowable_area_sqin: { value: 11.0, unit: "in2", tol: 0.001 },
      fill_utilization_pct: { value: 130.32, unit: "pct", tol: 0.05 },
      ampacity_adjustment_factor: { value: 0.7, unit: "ratio", tol: 0.001 },
      total_cable_weight_lb_per_ft: { value: 16.5, unit: "plf", tol: 0.01 },
      recommended_tray_width_in: { value: 24, unit: "in", tol: 0 },
      required_nema_load_class: { value: "12A" },
      fill_ok: { value: false },
      spare_capacity_ok: { value: false },
      overall_pass: { value: false },
      status: { value: "FAIL" },
    },
    source: {
      kind: "hand",
      steps: [
        "All cables <4/0 AWG in 12 in solid-bottom tray: NEC 2023 Table 392.22(A) Col 3 allowable fill = 11.0 in².",
        "Cable area = 30 * (pi/4 * 0.78^2) = 30 * 0.477836 = 14.3351 in² > 11.0 in² (130.32% fill) -> FAIL.",
        "With 20% future spare (max 80% utilization), required Col 3 area >= 14.3351 / 0.80 = 17.919 in²: 18 in Col 3 (16.5 in²) fails spare; 24 in Col 3 (22.0 in², 65.16% fill) passes -> recommends 24 in.",
        "Solid-bottom multiconductor ampacity adjustment factor = 0.70; cable weight = 30 * 0.55 = 16.50 lb/ft -> NEMA 12A.",
      ],
    },
  },
  {
    calc: CABLE_TRAY_NEC392_CALC_ID,
    version: CABLE_TRAY_NEC392_CALC_VERSION,
    label: "Single-conductor feeder ladder tray 24 in (12x 500 kcmil + 3x 1000 kcmil, covered_unventilated: true) — PASS",
    inputs: {
      mark: "CT-2",
      tray_type: "ladder",
      tray_width_in: 24,
      tray_depth_in: 4,
      covered_unventilated: true,
      future_spare_pct: 20,
      support_span_ft: 12,
      cables: [
        {
          label: "1/C 1000 kcmil Cu XHHW-2",
          cable_category: "single_conductor_1000_kcmil_and_larger",
          count: 3,
          outer_diameter_in: 1.38,
          weight_lb_per_ft: 3.45,
          voltage_class: "power_600v",
        },
        {
          label: "1/C 500 kcmil Cu XHHW-2",
          cable_category: "single_conductor_250_to_900_kcmil",
          count: 12,
          outer_diameter_in: 0.99,
          weight_lb_per_ft: 1.75,
          voltage_class: "power_600v",
        },
      ],
    },
    expect: {
      tray_width_in: { value: 24, unit: "in", tol: 0 },
      sum_large_diameters_in: { value: 4.14, unit: "in", tol: 0.001 },
      sum_area_sqin: { value: 9.2372, unit: "in2", tol: 0.005 },
      allowable_area_sqin: { value: 26.0, unit: "in2", tol: 0.001 },
      remaining_allowable_area_sqin: { value: 21.446, unit: "in2", tol: 0.005 },
      fill_utilization_pct: { value: 53.04, unit: "pct", tol: 0.05 },
      spare_capacity_pct: { value: 46.96, unit: "pct", tol: 0.05 },
      ampacity_adjustment_factor: { value: 0.6175, unit: "ratio", tol: 0.001 },
      total_cable_weight_lb_per_ft: { value: 31.35, unit: "plf", tol: 0.01 },
      recommended_tray_width_in: { value: 18, unit: "in", tol: 0 },
      required_nema_load_class: { value: "12A" },
      barrier_required: { value: false },
      overall_pass: { value: true },
      status: { value: "PASS" },
    },
    source: {
      kind: "hand",
      steps: [
        "1000 kcmil single-conductor diameter sum: Sd = 3 * 1.38 = 4.14 in <= 24.0 in (NEC 392.22(B)(1)(c)).",
        "500 kcmil single-conductor area sum: 12 * (pi/4 * 0.99^2) = 12 * 0.769769 = 9.2372 in².",
        "NEC 2023 Table 392.22(B) Col 1 for 24 in ladder tray = 26.0 in²; Col 2 remaining area = 26.0 - 1.1 * 4.14 = 21.446 in² >= 9.2372 in².",
        "Effective combined fill = (9.2372 + 4.554) / 26.0 = 13.7912 / 26.0 = 53.04%; spare = 46.96% >= 20%.",
        "Governing NEC 392.80(A)(2)(b) single-conductor base factor = 0.65 (500 kcmil) * 0.95 solid unventilated cover derating (392.80(A)(1)(c)) = 0.6175.",
        "Total cable weight = 3 * 3.45 + 12 * 1.75 = 31.35 lb/ft <= 50 lb/ft at 12 ft span -> NEMA 12A.",
      ],
    },
  },
  {
    calc: CABLE_TRAY_NEC392_CALC_ID,
    version: CABLE_TRAY_NEC392_CALC_VERSION,
    label: "Edge: Mixed 600V power + 15kV MV in 12 in ladder tray with NEC 392.20(A) barrier and 85 lb/ft NEMA 12C load — PASS",
    edge: true,
    inputs: {
      mark: "CT-MV",
      tray_type: "ladder",
      tray_width_in: 12,
      tray_depth_in: 4,
      covered_unventilated: false,
      barrier_installed: true,
      future_spare_pct: 20,
      support_span_ft: 12,
      cables: [
        {
          label: "3/C 500 kcmil Cu 15kV MV-105 Armored",
          cable_category: "multiconductor_4_0_and_larger",
          count: 2,
          outer_diameter_in: 2.85,
          weight_lb_per_ft: 26.5,
          voltage_class: "mv_over_2000v",
        },
        {
          label: "3/C 350 kcmil Cu 600V Type MC-HL",
          cable_category: "multiconductor_4_0_and_larger",
          count: 2,
          outer_diameter_in: 1.9,
          weight_lb_per_ft: 16.0,
          voltage_class: "power_600v",
        },
      ],
    },
    expect: {
      tray_width_in: { value: 12, unit: "in", tol: 0 },
      sum_large_diameters_in: { value: 9.5, unit: "in", tol: 0.001 },
      allowable_diameter_limit_in: { value: 12.0, unit: "in", tol: 0.001 },
      fill_utilization_pct: { value: 79.17, unit: "pct", tol: 0.05 },
      spare_capacity_pct: { value: 20.83, unit: "pct", tol: 0.05 },
      ampacity_adjustment_factor: { value: 1.0, unit: "ratio", tol: 0.001 },
      total_cable_weight_lb_per_ft: { value: 85.0, unit: "plf", tol: 0.01 },
      recommended_tray_width_in: { value: 12, unit: "in", tol: 0 },
      required_nema_load_class: { value: "12C" },
      nema_working_load_lb_per_ft: { value: 100, unit: "plf", tol: 0 },
      barrier_required: { value: true },
      voltage_separation_ok: { value: true },
      structural_load_ok: { value: true },
      overall_pass: { value: true },
      status: { value: "PASS" },
    },
    source: {
      kind: "hand",
      steps: [
        "All cables are multiconductor >=4/0 AWG: NEC 392.22(A)(1) single-layer rule requires sum(D) <= tray width.",
        "Sum of diameters Sd = 2 * 2.85 + 2 * 1.90 = 5.70 + 3.80 = 9.50 in <= 12.0 in -> fill = 79.17%, spare = 20.83% >= 20%.",
        "Mixing 15kV MV (>2000V) and 600V power cables requires a solid fixed barrier per NEC 392.20(A) (barrier_required: true; barrier_installed: true -> voltage_separation_ok: true).",
        "Total cable weight = 2 * 26.5 + 2 * 16.0 = 85.0 lb/ft > 75 lb/ft (12B) and <= 100 lb/ft (12C) at 12 ft span -> NEMA VE 1 Class 12C (100 lb/ft working, 150 lb/ft destruction).",
      ],
    },
  },
];
