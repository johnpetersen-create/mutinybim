// SPDX-License-Identifier: Apache-2.0
import type { CalcReferenceCase } from "@permitzip/bim-calc";
import {
  ASHRAE15_REFRIGERANT_RCL_CALC_ID,
  ASHRAE15_REFRIGERANT_RCL_VERSION,
} from "./ashrae15-refrigerant-rcl-id";

/**
 * Four hand-worked ASHRAE Standard 15-2022 & ASHRAE Standard 34-2022 reference
 * cases pinned to version `1.0.0`:
 *
 * 1. Commercial VRF office room (`R-410A`, 45 lb circuit, 200 sf x 10 ft =
 *    2,000 ft³) -> M_max = 52 lb >= 45 lb -> PASS.
 * 2. Institutional hospital patient room with same VRF circuit (`R-410A`,
 *    45 lb, 2,000 ft³, `occupancy_class: "institutional"`) -> 50% derating
 *    cuts M_max = 26 lb < 45 lb -> FAIL.
 * 3. A2L `R-454B` VRF hotel bedroom (32 lb circuit, 1,800 ft³) -> illustrative Mdef 10 lb,
 *    EDVC = 9.7 lb < 32 lb -> FAIL with A2L mitigation/EDVC advisory.
 * 4. Edge case (`edge: true`): Centrifugal chiller machinery room (`R-514A`
 *    Group B1, G = 900 lb largest chiller -> Q_emerg = 100 * sqrt(900) =
 *    3,000 cfm, 1,200 sf floor -> 600 cfm normal ventilation, provided
 *    emergency exhaust 3,200 cfm) -> PASS.
 */

export const ASHRAE15_REFRIGERANT_RCL_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: ASHRAE15_REFRIGERANT_RCL_CALC_ID,
    version: ASHRAE15_REFRIGERANT_RCL_VERSION,
    label: "Commercial VRF office room (R-410A, 45 lb in 2,000 ft3 -> PASS)",
    inputs: {
      application: "occupied_space",
      space_name: "Commercial VRF Office 101",
      system_name: "VRF-1",
      basis: "ASHRAE 15-2022 §7.2 commercial direct-expansion VRF charge check (R-410A, 200 sf x 10 ft)",
      refrigerant: "R-410A",
      occupancy_class: "commercial",
      total_charge_lb: 45,
      room_area_sf: 200,
      ceiling_height_ft: 10,
    },
    expect: {
      status: { value: "pass" },
      application: { value: "occupied_space" },
      refrigerant: { value: "R-410A" },
      safety_group: { value: "A1" },
      rcl_base_lb_per_kcf: { value: 26, unit: null, tol: 0.001 },
      occupancy_factor: { value: 1, unit: "1", tol: 0 },
      rcl_limit_lb_per_kcf: { value: 26, unit: null, tol: 0.001 },
      effective_volume_cf: { value: 2000, unit: "ft3", tol: 0.1 },
      total_charge_lb: { value: 45, unit: "lb", tol: 0.01 },
      max_charge_lb: { value: 52, unit: "lb", tol: 0.01 },
      actual_conc_lb_per_kcf: { value: 22.5, unit: null, tol: 0.01 },
      rcl_utilization: { value: 0.8654, unit: "ratio", tol: 0.0005 },
      min_volume_cf: { value: 1730.77, unit: "ft3", tol: 0.1 },
      mitigation_required: { value: false },
    },
    source: {
      kind: "hand",
      steps: [
        "ASHRAE 34-2022 Table 4-2: R-410A is Safety Group A1 with RCL = 26 lb/1000 ft³ (416.5 g/m³).",
        "Commercial occupancy factor per ASHRAE 15-2022 §7.2: F_occ = 1.0 -> RCL_eff = 26.0 lb/1000 ft³.",
        "Effective dispersal volume: V_eff = 200 sf × 10 ft = 2,000 ft³.",
        "Maximum allowable charge: M_max = 26 × (2,000 / 1,000) = 52.0 lb >= 45.0 lb -> PASS.",
        "Actual leaked concentration: C = 45 / (2,000 / 1,000) = 22.50 lb/1000 ft³; utilization = 45 / 52 = 0.8654 (86.54%); V_min = (45 / 26) × 1,000 = 1,730.77 ft³.",
      ],
    },
  },
  {
    calc: ASHRAE15_REFRIGERANT_RCL_CALC_ID,
    version: ASHRAE15_REFRIGERANT_RCL_VERSION,
    label: "Institutional hospital patient room with same VRF circuit (R-410A, 50% derating -> FAIL)",
    inputs: {
      application: "occupied_space",
      space_name: "Patient Room 204",
      system_name: "VRF-1",
      basis: "ASHRAE 15-2022 §7.2.1 institutional occupancy 50% RCL derating (R-410A, 45 lb in 2,000 ft3)",
      refrigerant: "R-410A",
      occupancy_class: "institutional",
      total_charge_lb: 45,
      room_area_sf: 200,
      ceiling_height_ft: 10,
    },
    expect: {
      status: { value: "fail" },
      application: { value: "occupied_space" },
      refrigerant: { value: "R-410A" },
      safety_group: { value: "A1" },
      rcl_base_lb_per_kcf: { value: 26, unit: null, tol: 0.001 },
      occupancy_factor: { value: 0.5, unit: "1", tol: 0 },
      rcl_limit_lb_per_kcf: { value: 13, unit: null, tol: 0.001 },
      effective_volume_cf: { value: 2000, unit: "ft3", tol: 0.1 },
      total_charge_lb: { value: 45, unit: "lb", tol: 0.01 },
      max_charge_lb: { value: 26, unit: "lb", tol: 0.01 },
      actual_conc_lb_per_kcf: { value: 22.5, unit: null, tol: 0.01 },
      rcl_utilization: { value: 1.7308, unit: "ratio", tol: 0.0005 },
      min_volume_cf: { value: 3461.54, unit: "ft3", tol: 0.1 },
      mitigation_required: { value: false },
    },
    source: {
      kind: "hand",
      steps: [
        "ASHRAE 34-2022 Table 4-2: R-410A is Safety Group A1 with base RCL = 26 lb/1000 ft³.",
        "ASHRAE 15-2022 §7.2.1 institutional occupancy applies 50% derating: F_occ = 0.50 -> RCL_eff = 0.50 × 26 = 13.0 lb/1000 ft³.",
        "Effective volume: V_eff = 200 sf × 10 ft = 2,000 ft³.",
        "Maximum allowable charge: M_max = 13 × (2,000 / 1,000) = 26.0 lb < 45.0 lb -> FAIL.",
        "Utilization = 45 / 26 = 1.7308 (173.08%); minimum required volume V_min = (45 / 13) × 1,000 = 3,461.54 ft³.",
      ],
    },
  },
  {
    calc: ASHRAE15_REFRIGERANT_RCL_CALC_ID,
    version: ASHRAE15_REFRIGERANT_RCL_VERSION,
    label: "A2L R-454B VRF hotel bedroom (32 lb in 1,800 ft3 -> FAIL with A2L mitigation/EDVC advisory)",
    inputs: {
      application: "occupied_space",
      space_name: "Hotel Guestroom 312",
      system_name: "VRF-A2L-2",
      basis: "ASHRAE 15-2022 §7.6 A2L VRF check (R-454B, 32 lb circuit in 1,800 ft3 guestroom)",
      refrigerant: "R-454B",
      a2l_mdef_lb: 10, // Illustrative table input, not inferred from room volume.
      occupancy_class: "residential",
      total_charge_lb: 32,
      effective_volume_ft3: 1800,
    },
    expect: {
      status: { value: "fail" },
      application: { value: "occupied_space" },
      refrigerant: { value: "R-454B" },
      safety_group: { value: "A2L" },
      rcl_base_lb_per_kcf: { value: 4.6, unit: null, tol: 0.001 },
      occupancy_factor: { value: 1, unit: "1", tol: 0 },
      rcl_limit_lb_per_kcf: { value: 4.6, unit: null, tol: 0.001 },
      lfl_lb_per_kcf: { value: 18.5, unit: null, tol: 0.01 },
      effective_volume_cf: { value: 1800, unit: "ft3", tol: 0.1 },
      total_charge_lb: { value: 32, unit: "lb", tol: 0.01 },
      max_charge_lb: { value: 8.28, unit: "lb", tol: 0.01 },
      edvc_lb: { value: 9.7, unit: "lb", tol: 0.01 },
      actual_conc_lb_per_kcf: { value: 17.7778, unit: null, tol: 0.005 },
      rcl_utilization: { value: 3.8647, unit: "ratio", tol: 0.001 },
      min_volume_cf: { value: 6956.52, unit: "ft3", tol: 0.2 },
      mitigation_required: { value: true },
    },
    source: {
      kind: "hand",
      steps: [
        "ASHRAE 34-2022 Table 4-2: R-454B is Safety Group A2L with RCL = 4.6 lb/1000 ft³ and LFL = 18.5 lb/1000 ft³.",
        "Residential occupancy factor F_occ = 1.0 -> RCL_eff = 4.6 lb/1000 ft³.",
        "Effective dispersal volume: V_eff = 1,800 ft³.",
        "RCL comparison = 4.6 × 1.8 = 8.28 lb. With synthetic Mdef = 10 lb and Addendum h, EDVC = 10 × 0.97 × 1 = 9.70 lb < 32.0 lb -> FAIL.",
        "Actual concentration = 32 / 1.8 = 17.7778 lb/1000 ft³; utilization = 32 / 8.28 = 3.8647; V_min = (32 / 4.6) × 1,000 = 6,956.52 ft³; review A2L listing and mitigation per ASHRAE 15-2022 §7.6.",
      ],
    },
  },
  {
    calc: ASHRAE15_REFRIGERANT_RCL_CALC_ID,
    version: ASHRAE15_REFRIGERANT_RCL_VERSION,
    label: "Centrifugal chiller machinery room emergency exhaust (R-514A B1, G = 900 lb -> 3,000 cfm PASS)",
    edge: true,
    inputs: {
      application: "machinery_room",
      space_name: "Central Chiller Plant Room B101",
      system_name: "CH-1 (900 lb R-514A centrifugal chiller)",
      basis: "ASHRAE 15-2022 §8.11.5 machinery room emergency purge exhaust and IMC §1106.4.2 continuous normal ventilation",
      refrigerant: "R-514A",
      largest_system_charge_lb: 900,
      room_area_sf: 1200,
      ceiling_height_ft: 16,
      provided_emergency_exhaust_cfm: 3200,
      provided_normal_exhaust_cfm: 650,
    },
    expect: {
      status: { value: "pass" },
      application: { value: "machinery_room" },
      refrigerant: { value: "R-514A" },
      safety_group: { value: "B1" },
      rcl_base_lb_per_kcf: { value: 0.86, unit: null, tol: 0.001 },
      rcl_limit_lb_per_kcf: { value: 0.86, unit: null, tol: 0.001 },
      effective_volume_cf: { value: 19200, unit: "ft3", tol: 0.1 },
      total_charge_lb: { value: 900, unit: "lb", tol: 0.01 },
      emergency_exhaust_cfm: { value: 3000, unit: "cfm", tol: 0.1 },
      normal_exhaust_cfm: { value: 600, unit: "cfm", tol: 0.1 },
      emergency_ach: { value: 9.375, unit: "ACH", tol: 0.01 },
      makeup_louver_free_area_sf: { value: 6, unit: "ft2", tol: 0.01 },
      emergency_exhaust_margin_cfm: { value: 200, unit: "cfm", tol: 0.1 },
      normal_exhaust_margin_cfm: { value: 50, unit: "cfm", tol: 0.1 },
    },
    source: {
      kind: "hand",
      steps: [
        "ASHRAE 34-2022 Table 4-2: R-514A is Safety Group B1 (low-pressure centrifugal chiller, higher toxicity) with RCL = 0.86 lb/1000 ft³.",
        "ASHRAE 15-2022 §8.11.5 Eq. 8-1 emergency purge exhaust: Q_emerg = 100 × G^0.5 = 100 × sqrt(900) = 100 × 30 = 3,000 cfm.",
        "Continuous normal ventilation (ASHRAE 15 §8.11.5 / IMC §1106.4.2): Q_normal = 0.5 cfm/ft² × 1,200 ft² = 600 cfm.",
        "Room volume V = 1,200 sf × 16 ft = 19,200 ft³ -> emergency ACH = (3,000 × 60) / 19,200 = 9.375 ACH.",
        "Required makeup air intake louver free area at 500 fpm max velocity: A_free = 3,000 / 500 = 6.00 ft².",
        "Provided exhaust checks: emergency 3,200 >= 3,000 cfm (+200 cfm margin) and normal 650 >= 600 cfm (+50 cfm margin) -> PASS; Group B1 refrigerant leak detector required (alarm <= OEL/TLV-TWA).",
      ],
    },
  },
];
