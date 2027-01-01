// SPDX-License-Identifier: Apache-2.0
import type { CalcReferenceCase } from "@permitzip/bim-calc";
import { LPD_COMPLIANCE_CALC_ID, LPD_COMPLIANCE_CALC_VERSION } from "./lpd-compliance-id";

/**
 * Four hand-worked reference cases pinned to `electrical.lpd_compliance`
 * version `1.0.0`:
 * 1. ASHRAE 90.1-2022 Building-Area Method Office (PASS)
 * 2. ASHRAE 90.1-2022 Space-by-Space Multi-Space Office Suite with fixture lists & §9.5.2.2 trade-off (PASS)
 * 3. ASHRAE 90.1-2022 Space-by-Space Over-Budget Retail/Gallery (FAIL, edge)
 * 4. IECC 2021 Space-by-Space with explicit Control PAF credit turning over-budget into PASS (edge)
 */
export const LPD_COMPLIANCE_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: LPD_COMPLIANCE_CALC_ID,
    version: LPD_COMPLIANCE_CALC_VERSION,
    label: "ASHRAE 90.1-2022 Building-Area Method office (PASS)",
    inputs: {
      edition: "ashrae_90_1_2022",
      method: "building_area",
      project_name: "Single-Tenant Office",
      building_type: "office",
      area_sqft: 10000,
      connected_watts: 5400,
    },
    expect: {
      total_area_sqft: { value: 10000, unit: "ft2", tol: 0.01 },
      total_connected_w: { value: 5400, unit: "W", tol: 0.01 },
      total_allowed_w: { value: 6200, unit: "W", tol: 0.01 },
      overall_actual_lpd_w_sqft: { value: 0.54, unit: "W/ft2", tol: 0.001 },
      overall_allowed_lpd_w_sqft: { value: 0.62, unit: "W/ft2", tol: 0.001 },
      power_margin_w: { value: 800, unit: "W", tol: 0.01 },
      percent_below_code: { value: 12.9, unit: "%", tol: 0.02 },
      utilization: { value: 0.871, unit: "ratio", tol: 0.0005 },
      status: { value: "PASS" },
    },
    source: {
      kind: "hand",
      steps: [
        "ASHRAE 90.1-2022 Table 9.5.1 Office building-area LPD allowance = 0.62 W/ft²",
        "Allowed interior lighting power = 10,000 ft² × 0.62 W/ft² = 6,200 W",
        "Actual connected lighting power = 5,400 W → actual LPD = 5,400 / 10,000 = 0.540 W/ft²",
        "Power margin = 6,200 - 5,400 = +800 W; utilization = 5,400 / 6,200 = 0.8710; percent below code = (1 - 0.870968) × 100 = 12.90%",
        "5,400 W ≤ 6,200 W → PASS",
      ],
    },
  },
  {
    calc: LPD_COMPLIANCE_CALC_ID,
    version: LPD_COMPLIANCE_CALC_VERSION,
    label: "ASHRAE 90.1-2022 Space-by-Space office suite with fixture lists and trade-off (PASS)",
    inputs: {
      edition: "ashrae_90_1_2022",
      method: "space_by_space",
      project_name: "North Office Suite",
      spaces: [
        {
          id: "S-101",
          name: "Open Office",
          space_type: "office_open_plan",
          area_sqft: 2000,
          fixtures: [{ label: "2x4 LED Troffer", count: 30, watts_each: 32 }],
        },
        {
          id: "S-102",
          name: "Conference Room",
          space_type: "conference_meeting",
          area_sqft: 400,
          fixtures: [
            { label: "Linear Pendant", count: 6, watts_each: 45 },
            { label: "6-in Downlight", count: 10, watts_each: 12 },
          ],
        },
        {
          id: "S-103",
          name: "Corridor",
          space_type: "corridor",
          area_sqft: 500,
          fixtures: [{ label: "LED Downlight", count: 12, watts_each: 14 }],
        },
        {
          id: "S-104",
          name: "Lobby",
          space_type: "lobby",
          area_sqft: 300,
          connected_watts: 210,
        },
      ],
    },
    expect: {
      total_area_sqft: { value: 3200, unit: "ft2", tol: 0.01 },
      total_connected_w: { value: 1728, unit: "W", tol: 0.01 },
      total_allowed_w: { value: 2029, unit: "W", tol: 0.01 },
      overall_actual_lpd_w_sqft: { value: 0.54, unit: "W/ft2", tol: 0.001 },
      overall_allowed_lpd_w_sqft: { value: 0.634, unit: "W/ft2", tol: 0.001 },
      power_margin_w: { value: 301, unit: "W", tol: 0.01 },
      percent_below_code: { value: 14.83, unit: "%", tol: 0.02 },
      utilization: { value: 0.8517, unit: "ratio", tol: 0.0005 },
      status: { value: "PASS" },
    },
    source: {
      kind: "hand",
      steps: [
        "S-101 Open Office (0.61 W/ft²): allowed = 2,000 × 0.61 = 1,220 W; connected = 30 × 32 = 960 W (margin +260 W)",
        "S-102 Conference (0.88 W/ft²): allowed = 400 × 0.88 = 352 W; connected = 6 × 45 + 10 × 12 = 390 W (over space allowance by 38 W; covered by §9.5.2.2 trade-off)",
        "S-103 Corridor (0.41 W/ft²): allowed = 500 × 0.41 = 205 W; connected = 12 × 14 = 168 W (margin +37 W)",
        "S-104 Lobby (0.84 W/ft²): allowed = 300 × 0.84 = 252 W; connected = 210 W (margin +42 W)",
        "Totals: area = 3,200 ft², connected = 1,728 W, allowed = 2,029 W, margin = +301 W, utilization = 1,728 / 2,029 = 0.8517, 14.83% below code → PASS",
      ],
    },
  },
  {
    calc: LPD_COMPLIANCE_CALC_ID,
    version: LPD_COMPLIANCE_CALC_VERSION,
    label: "ASHRAE 90.1-2022 Space-by-Space over-budget retail suite (FAIL)",
    edge: true,
    inputs: {
      edition: "ashrae_90_1_2022",
      method: "space_by_space",
      project_name: "Gallery Retail",
      spaces: [
        {
          id: "R-1",
          name: "Main Sales Floor",
          space_type: "retail_sales_area",
          area_sqft: 1500,
          connected_watts: 1800,
        },
        {
          id: "R-2",
          name: "Back Stockroom",
          space_type: "storage_active",
          area_sqft: 500,
          connected_watts: 250,
        },
      ],
    },
    expect: {
      total_area_sqft: { value: 2000, unit: "ft2", tol: 0.01 },
      total_connected_w: { value: 2050, unit: "W", tol: 0.01 },
      total_allowed_w: { value: 1475, unit: "W", tol: 0.01 },
      overall_actual_lpd_w_sqft: { value: 1.025, unit: "W/ft2", tol: 0.001 },
      overall_allowed_lpd_w_sqft: { value: 0.738, unit: "W/ft2", tol: 0.001 },
      power_margin_w: { value: -575, unit: "W", tol: 0.01 },
      percent_below_code: { value: -38.98, unit: "%", tol: 0.02 },
      utilization: { value: 1.3898, unit: "ratio", tol: 0.0005 },
      status: { value: "FAIL" },
    },
    source: {
      kind: "hand",
      steps: [
        "R-1 Main Sales Floor (0.84 W/ft²): allowed = 1,500 × 0.84 = 1,260 W; connected = 1,800 W (deficit -540 W)",
        "R-2 Back Stockroom (0.43 W/ft²): allowed = 500 × 0.43 = 215 W; connected = 250 W (deficit -35 W)",
        "Totals: area = 2,000 ft², connected = 2,050 W, allowed = 1,475 W, margin = -575 W (575 W over code)",
        "Utilization = 2,050 / 1,475 = 1.3898 (> 1.000); percent below code = -38.98% → FAIL",
      ],
    },
  },
  {
    calc: LPD_COMPLIANCE_CALC_ID,
    version: LPD_COMPLIANCE_CALC_VERSION,
    label: "IECC 2021 Space-by-Space with explicit Control PAF credit turning over-budget to PASS",
    edge: true,
    inputs: {
      edition: "iecc_2021",
      method: "space_by_space",
      project_name: "Tuned Office Suite",
      spaces: [
        {
          id: "O-1",
          name: "Open Work Area",
          space_type: "office_open_plan",
          area_sqft: 1000,
          connected_watts: 680,
        },
        {
          id: "O-2",
          name: "Private Office",
          space_type: "office_enclosed",
          area_sqft: 500,
          connected_watts: 360,
        },
      ],
      paf_credits: [
        {
          space_id: "O-1",
          factor: 0.15,
          control_type: "institutional_tuning",
          source: "IECC 2021 Table C405.3.2.2.1 / ASHRAE 90.1 Table 9.6.3 Institutional Tuning (0.15)",
        },
      ],
    },
    expect: {
      total_area_sqft: { value: 1500, unit: "ft2", tol: 0.01 },
      total_connected_w: { value: 1040, unit: "W", tol: 0.01 },
      total_paf_credit_w: { value: 102, unit: "W", tol: 0.01 },
      total_effective_connected_w: { value: 938, unit: "W", tol: 0.01 },
      total_allowed_w: { value: 980, unit: "W", tol: 0.01 },
      overall_actual_lpd_w_sqft: { value: 0.693, unit: "W/ft2", tol: 0.001 },
      overall_effective_lpd_w_sqft: { value: 0.625, unit: "W/ft2", tol: 0.001 },
      overall_allowed_lpd_w_sqft: { value: 0.653, unit: "W/ft2", tol: 0.001 },
      power_margin_w: { value: 42, unit: "W", tol: 0.01 },
      percent_below_code: { value: 4.29, unit: "%", tol: 0.02 },
      utilization: { value: 0.9571, unit: "ratio", tol: 0.0005 },
      status: { value: "PASS" },
    },
    source: {
      kind: "hand",
      steps: [
        "O-1 Open Work Area (IECC 2021 0.61 W/ft²): allowed = 1,000 × 0.61 = 610 W; connected = 680 W",
        "O-2 Private Office (IECC 2021 0.74 W/ft²): allowed = 500 × 0.74 = 370 W; connected = 360 W",
        "Raw connected total = 1,040 W > 980 W allowed (60 W over before control credits)",
        "Explicit PAF credit on O-1: 680 W × 0.15 = 102 W → effective connected = 1,040 - 102 = 938 W",
        "Margin = 980 - 938 = +42 W; utilization = 938 / 980 = 0.9571; 4.29% below code → PASS",
      ],
    },
  },
];
