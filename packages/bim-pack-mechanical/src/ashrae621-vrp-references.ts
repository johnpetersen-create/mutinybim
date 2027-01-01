// SPDX-License-Identifier: Apache-2.0
import type { CalcReferenceCase } from "@permitzip/bim-pack/runtime";
import { ASHRAE621_VRP_CALC_ID, ASHRAE621_VRP_CALC_VERSION } from "./ashrae621-vrp-id";

/**
 * Hand-worked ASHRAE 62.1-2022 Ventilation Rate Procedure (VRP) reference cases
 * pinned to calc version 1.0.0 (#190, #822).
 *
 * Covers:
 * 1. Single-zone office (§6.2.3)
 * 2. Multi-zone recirculating VAV AHU with diversity D = 0.85 under Appendix A
 * 3. Multi-zone recirculating system with legacy ventilation efficiency interpolation and
 *    Ez = 0.8 heating ceiling-supply penalty
 * 4. Edge case: multi-zone high Zpz > 0.55 with undersized design OA intake (FAIL)
 */
export const ASHRAE621_VRP_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: ASHRAE621_VRP_CALC_ID,
    version: ASHRAE621_VRP_CALC_VERSION,
    label: "Single-zone office space (2000 ft2, 10 people, Ez = 1.0)",
    inputs: {
      system_type: "single_zone",
      system_label: "RTU-1 (Office)",
      zones: [
        {
          zone_id: "z1",
          name: "Open Office",
          occupancy_category: "office_space",
          area_ft2: 2000,
          occupants: 10,
          air_distribution: "ceiling_cool_supply",
        },
      ],
    },
    expect: {
      sum_vbz_cfm: { value: 170, unit: "cfm", tol: 0.01 },
      vou_cfm: { value: 170, unit: "cfm", tol: 0.01 },
      ev: { value: 1.0, unit: "ratio", tol: 0.0001 },
      vot_cfm: { value: 170, unit: "cfm", tol: 0.01 },
      status: { value: "CALCULATED" },
    },
    source: {
      kind: "hand",
      steps: [
        "ASHRAE 62.1-2022 Table 6-1 office_space: Rp = 5 cfm/person, Ra = 0.06 cfm/ft2",
        "Eq. 6-1: Vbz = 5 * 10 + 0.06 * 2000 = 50 + 120 = 170 cfm",
        "Table 6-4 ceiling_cool_supply: Ez = 1.0; Eq. 6-2: Voz = 170 / 1.0 = 170 cfm",
        "§6.2.3 single-zone Eq. 6-3: Vot = Voz = 170 cfm, Ev = 1.0",
      ],
    },
  },
  {
    calc: ASHRAE621_VRP_CALC_ID,
    version: ASHRAE621_VRP_CALC_VERSION,
    label: "Multi-zone VAV AHU (3 zones, Appendix A, D = 0.85, PASS)",
    inputs: {
      system_type: "multi_zone_recirculating",
      system_label: "AHU-1 (Office VAV)",
      ev_method: "appendix_a",
      system_population: 34,
      design_oa_intake_cfm: 650,
      zones: [
        {
          zone_id: "z1",
          name: "Open Office",
          occupancy_category: "office_space",
          area_ft2: 4000,
          occupants: 20,
          air_distribution: "ceiling_cool_supply",
          primary_airflow_vpz_cfm: 3200,
        },
        {
          zone_id: "z2",
          name: "Conference Room",
          occupancy_category: "conference_meeting",
          area_ft2: 500,
          occupants: 20,
          air_distribution: "ceiling_cool_supply",
          primary_airflow_vpz_cfm: 400,
        },
        {
          zone_id: "z3",
          name: "Corridor",
          occupancy_category: "corridor",
          area_ft2: 1000,
          occupants: 0,
          air_distribution: "ceiling_cool_supply",
          primary_airflow_vpz_cfm: 400,
        },
      ],
    },
    expect: {
      occupant_diversity_d: { value: 0.85, unit: "ratio", tol: 0.0001 },
      vou_cfm: { value: 500, unit: "cfm", tol: 0.01 },
      vps_cfm: { value: 4000, unit: "cfm", tol: 0.01 },
      xs: { value: 0.125, unit: "ratio", tol: 0.0001 },
      max_zpz: { value: 0.325, unit: "ratio", tol: 0.0001 },
      critical_zone_id: { value: "z2" },
      ev: { value: 0.8, unit: "ratio", tol: 0.0001 },
      vot_cfm: { value: 625, unit: "cfm", tol: 0.01 },
      oa_percent: { value: 15.63, unit: "%", tol: 0.01 },
      margin_cfm: { value: 25, unit: "cfm", tol: 0.01 },
      status: { value: "PASS" },
    },
    source: {
      kind: "hand",
      steps: [
        "z1 Open Office: Vbz = 5*20 + 0.06*4000 = 340 cfm, Voz = 340 cfm, Zpz = 340/3200 = 0.10625",
        "z2 Conference Room: Vbz = 5*20 + 0.06*500 = 130 cfm, Voz = 130 cfm, Zpz = 130/400 = 0.325",
        "z3 Corridor: Vbz = 0 + 0.06*1000 = 60 cfm, Voz = 60 cfm, Zpz = 60/400 = 0.15",
        "Eq. 6-6: D = Ps / sum(Pz) = 34 / (20 + 20 + 0) = 0.85",
        "Eq. 6-7: Vou = 0.85 * (100 + 100 + 0) + (240 + 30 + 60) = 170 + 330 = 500 cfm",
        "Vps = 3200 + 400 + 400 = 4000 cfm; Eq. 6-8: Xs = 500 / 4000 = 0.125",
        "Appendix A Eq. A-2: Ev = min(Evz) = 1 + 0.125 - 0.325 = 0.8000 (critical zone z2)",
        "Eq. 6-9: Vot = 500 / 0.80 = 625 cfm; %OA = 625 / 4000 * 100 = 15.625%; margin = 650 - 625 = +25 cfm (PASS)",
      ],
    },
  },
  {
    calc: ASHRAE621_VRP_CALC_ID,
    version: ASHRAE621_VRP_CALC_VERSION,
    label: "Multi-zone legacy ventilation efficiency interpolation with Ez = 0.8 warm ceiling supply",
    inputs: {
      system_type: "multi_zone_recirculating",
      system_label: "AHU-2 (Heating Mode)",
      ev_method: "simplified_table_6_5",
      zones: [
        {
          zone_id: "z1",
          name: "Office Wing",
          occupancy_category: "office_space",
          area_ft2: 2000,
          occupants: 10,
          air_distribution: "ceiling_warm_supply_high_deltaT_ceiling_return",
          primary_airflow_vpz_cfm: 1500,
        },
        {
          zone_id: "z2",
          name: "Classroom",
          occupancy_category: "classroom_ages_9_plus",
          area_ft2: 1000,
          occupants: 20,
          air_distribution: "ceiling_warm_supply_high_deltaT_ceiling_return",
          primary_airflow_vpz_cfm: 1000,
        },
      ],
    },
    expect: {
      vou_cfm: { value: 490, unit: "cfm", tol: 0.01 },
      vps_cfm: { value: 2500, unit: "cfm", tol: 0.01 },
      xs: { value: 0.196, unit: "ratio", tol: 0.0001 },
      max_zpz: { value: 0.4, unit: "ratio", tol: 0.0001 },
      critical_zone_id: { value: "z2" },
      ev: { value: 0.75, unit: "ratio", tol: 0.0001 },
      vot_cfm: { value: 653.33, unit: "cfm", tol: 0.02 },
      oa_percent: { value: 26.13, unit: "%", tol: 0.02 },
      status: { value: "CALCULATED" },
    },
    source: {
      kind: "hand",
      steps: [
        "Table 6-4 ceiling_warm_supply_high_deltaT_ceiling_return: Ez = 0.8",
        "z1 Office Wing: Vbz = 5*10 + 0.06*2000 = 170 cfm; Voz = 170 / 0.8 = 212.5 cfm; Zpz = 212.5 / 1500 = 0.1417",
        "z2 Classroom: Vbz = 10*20 + 0.12*1000 = 320 cfm; Voz = 320 / 0.8 = 400 cfm; Zpz = 400 / 1000 = 0.4000",
        "Eq. 6-7 (D = 1.0): Vou = (50 + 200) + (120 + 120) = 490 cfm; Vps = 2500 cfm; Xs = 490 / 2500 = 0.196",
        "Legacy Table 6.2.5.2 interpolation at max(Zpz) = 0.40 between (0.35, 0.8) and (0.45, 0.7): Ev = 0.75",
        "Eq. 6-9: Vot = 490 / 0.75 = 653.33 cfm; %OA = 653.33 / 2500 * 100 = 26.13%",
      ],
    },
  },
  {
    calc: ASHRAE621_VRP_CALC_ID,
    version: ASHRAE621_VRP_CALC_VERSION,
    label: "Multi-zone high Zpz > 0.55 with undersized design OA intake (FAIL)",
    edge: true,
    inputs: {
      system_type: "multi_zone_recirculating",
      system_label: "AHU-3 (Undersized Intake)",
      ev_method: "appendix_a",
      design_oa_intake_cfm: 900,
      zones: [
        {
          zone_id: "z1",
          name: "Open Office",
          occupancy_category: "office_space",
          area_ft2: 3000,
          occupants: 15,
          air_distribution: "ceiling_cool_supply",
          primary_airflow_vpz_cfm: 2400,
        },
        {
          zone_id: "z2",
          name: "Lecture Hall",
          occupancy_category: "lecture_classroom",
          area_ft2: 1000,
          occupants: 40,
          air_distribution: "ceiling_cool_supply",
          primary_airflow_vpz_cfm: 600,
        },
      ],
    },
    expect: {
      vou_cfm: { value: 615, unit: "cfm", tol: 0.01 },
      vps_cfm: { value: 3000, unit: "cfm", tol: 0.01 },
      xs: { value: 0.205, unit: "ratio", tol: 0.0001 },
      max_zpz: { value: 0.6, unit: "ratio", tol: 0.0001 },
      critical_zone_id: { value: "z2" },
      ev: { value: 0.605, unit: "ratio", tol: 0.0001 },
      vot_cfm: { value: 1016.53, unit: "cfm", tol: 0.02 },
      oa_percent: { value: 33.88, unit: "%", tol: 0.02 },
      margin_cfm: { value: -116.53, unit: "cfm", tol: 0.02 },
      status: { value: "FAIL" },
    },
    source: {
      kind: "hand",
      steps: [
        "z1 Open Office: Vbz = 5*15 + 0.06*3000 = 255 cfm, Voz = 255 cfm, Zpz = 255 / 2400 = 0.10625",
        "z2 Lecture Hall: Vbz = 7.5*40 + 0.06*1000 = 360 cfm, Voz = 360 cfm, Zpz = 360 / 600 = 0.6000 (> 0.55 warning)",
        "Eq. 6-7 (D = 1.0): Vou = 255 + 360 = 615 cfm; Vps = 3000 cfm; Xs = 615 / 3000 = 0.205",
        "Appendix A Eq. A-2: Ev = 1 + 0.205 - 0.600 = 0.605 (critical zone z2)",
        "Eq. 6-9: Vot = 615 / 0.605 = 1016.53 cfm; %OA = 33.88%; margin = 900 - 1016.53 = -116.53 cfm (FAIL)",
      ],
    },
  },
];
