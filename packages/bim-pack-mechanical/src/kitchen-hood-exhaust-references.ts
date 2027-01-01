// SPDX-License-Identifier: Apache-2.0
import type { CalcReferenceCase } from "@permitzip/bim-calc";
import { KITCHEN_HOOD_EXHAUST_CALC_ID, KITCHEN_HOOD_EXHAUST_VERSION } from "./kitchen-hood-exhaust-id";

/**
 * Four hand-worked IMC 2021 §506–§508 / NFPA 96 / ASHRAE Applications Ch. 34
 * commercial kitchen exhaust hood, grease duct velocity, and makeup air
 * balance reference cases, pinned to version `1.0.0`:
 *
 * 1. 12-ft Wall Canopy Medium-Duty Restaurant Line (300 cfm/ft = 3,600 cfm,
 *    18"×16" grease duct at 1,800 fpm, 85% tempered MUA, PASS).
 * 2. 14-ft Heavy-Duty Single-Island Charbroiler Hood (600 cfm/ft = 8,400 cfm,
 *    triggers ASHRAE 90.1-2022 §6.5.7.1 > 5,000 cfm DCKV advisory, PASS).
 * 3. Oversized Grease Duct Velocity Failure (2,400 cfm in 30"×24" duct =
 *    480 fpm < 500 fpm IMC §506.3.4 minimum -> FAIL, edge case).
 * 4. Extra-Heavy Solid Fuel Under Backshelf Hood (NOT PERMITTED per IMC
 *    §507 -> FAIL) with positive kitchen pressurization check (edge case).
 */

export const KITCHEN_HOOD_EXHAUST_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: KITCHEN_HOOD_EXHAUST_CALC_ID,
    version: KITCHEN_HOOD_EXHAUST_VERSION,
    label: "12-ft wall canopy medium-duty restaurant line (3,600 cfm, 18x16 duct @ 1,800 fpm, 85% tempered MUA)",
    inputs: {
      hood_name: "KH-1 Main Cookline",
      basis: "IMC 2021 §507 wall canopy medium-duty line (griddles, fryers, ranges), 18x16 welded black steel grease duct, 85% tempered MUA",
      hood_type: "type_i_wall_canopy",
      duty_category: "medium_duty",
      hood_length_ft: 12,
      hood_depth_ft: 4.5,
      provided_duct_width_in: 18,
      provided_duct_height_in: 16,
      makeup_air_pct: 85,
      kitchen_space_temp_f: 75,
      mua_supply_temp_f: 65,
      outdoor_winter_db_f: 15,
      outdoor_summer_db_f: 95,
    },
    expect: {
      status: { value: "pass" },
      hood_duty_permitted: { value: true },
      prescriptive_rate_cfm_per_ft: { value: 300, unit: null, tol: 0 },
      required_exhaust_cfm: { value: 3600, unit: "cfm", tol: 0.5 },
      design_exhaust_cfm: { value: 3600, unit: "cfm", tol: 0.5 },
      provided_duct_area_ft2: { value: 2, unit: "ft2", tol: 0.001 },
      provided_duct_velocity_fpm: { value: 1800, unit: "fpm", tol: 1 },
      duct_velocity_status: { value: "pass" },
      direct_mua_cfm: { value: 3060, unit: "cfm", tol: 0.5 },
      transfer_air_cfm: { value: 0, unit: "cfm", tol: 0.5 },
      total_mua_cfm: { value: 3060, unit: "cfm", tol: 0.5 },
      net_negative_cfm: { value: 540, unit: "cfm", tol: 0.5 },
      net_negative_pct: { value: 15, unit: "%", tol: 0.1 },
      kitchen_pressure_state: { value: "negative_balanced" },
      mua_tempering_compliant: { value: true },
      mua_heating_load_mbh: { value: 165.24, unit: "mbh", tol: 0.1 },
      mua_cooling_sensible_tons: { value: 8.262, unit: null, tol: 0.01 },
      dckv_advisory: { value: false },
    },
    source: {
      kind: "hand",
      steps: [
        "IMC 2021 §507 wall-mounted canopy, medium-duty: 300 cfm/ft × 12 ft = 3,600 cfm required and design exhaust",
        "Provided 18 in. × 16 in. grease duct cross-sectional area: A = (18 × 16) / 144 = 2.000 ft²; velocity V = 3,600 / 2.000 = 1,800 fpm (within 500 fpm IMC §506.3.4 floor and 1,500–2,000 fpm ASHRAE Ch. 34 band)",
        "Makeup air balance at 85%: Q_mua = 0.85 × 3,600 = 3,060 cfm direct MUA (0 cfm transfer); net negative offset = 3,600 − 3,060 = 540 cfm (15.0%, negative_balanced)",
        "IMC §508.1.1 tempering check: |65 − 75| = 10 °F <= 10 °F limit (compliant); winter heating Q_h = 1.08 × 3,060 × (65 − 15) = 165,240 Btu/h = 165.24 MBH",
        "Summer sensible cooling Q_c = 1.08 × 3,060 × (95 − 65) = 99,144 Btu/h = 8.262 tons; 3,600 cfm <= 5,000 cfm so ASHRAE 90.1 §6.5.7.1 DCKV trigger is false",
      ],
    },
  },
  {
    calc: KITCHEN_HOOD_EXHAUST_CALC_ID,
    version: KITCHEN_HOOD_EXHAUST_VERSION,
    label: "14-ft heavy-duty single-island charbroiler hood (8,400 cfm, triggers ASHRAE 90.1 DCKV advisory)",
    inputs: {
      hood_name: "KH-2 Island Charbroiler",
      basis: "IMC 2021 §507 single-island heavy-duty charbroiler hood with 1,000 cfm dining transfer air and ASHRAE 90.1 §6.5.7.1 > 5,000 cfm trigger",
      hood_type: "type_i_single_island",
      duty_category: "heavy_duty",
      hood_length_ft: 14,
      hood_depth_ft: 6,
      provided_duct_width_in: 28,
      provided_duct_height_in: 24,
      makeup_air_pct: 85,
      transfer_air_cfm: 1000,
      kitchen_space_temp_f: 75,
      mua_supply_temp_f: 65,
      outdoor_winter_db_f: 10,
    },
    expect: {
      status: { value: "pass" },
      hood_duty_permitted: { value: true },
      prescriptive_rate_cfm_per_ft: { value: 600, unit: null, tol: 0 },
      required_exhaust_cfm: { value: 8400, unit: "cfm", tol: 0.5 },
      design_exhaust_cfm: { value: 8400, unit: "cfm", tol: 0.5 },
      provided_duct_area_ft2: { value: 4.667, unit: "ft2", tol: 0.002 },
      provided_duct_velocity_fpm: { value: 1800, unit: "fpm", tol: 1 },
      duct_velocity_status: { value: "pass" },
      direct_mua_cfm: { value: 6140, unit: "cfm", tol: 0.5 },
      transfer_air_cfm: { value: 1000, unit: "cfm", tol: 0.5 },
      total_mua_cfm: { value: 7140, unit: "cfm", tol: 0.5 },
      net_negative_cfm: { value: 1260, unit: "cfm", tol: 0.5 },
      net_negative_pct: { value: 15, unit: "%", tol: 0.1 },
      kitchen_pressure_state: { value: "negative_balanced" },
      mua_tempering_compliant: { value: true },
      mua_heating_load_mbh: { value: 364.716, unit: "mbh", tol: 0.1 },
      dckv_advisory: { value: true },
    },
    source: {
      kind: "hand",
      steps: [
        "IMC 2021 §507 single-island canopy, heavy-duty: 600 cfm/ft × 14 ft = 8,400 cfm required and design exhaust",
        "Provided 28 in. × 24 in. grease duct area: A = (28 × 24) / 144 = 4.6667 ft²; velocity V = 8,400 / 4.6667 = 1,800 fpm (PASS)",
        "Target 85% total replacement air = 0.85 × 8,400 = 7,140 cfm; with 1,000 cfm conditioned dining transfer air, direct MUA = 7,140 − 1,000 = 6,140 cfm; net negative = 1,260 cfm (15.0%)",
        "Direct MUA winter heating load: Q_h = 1.08 × 6,140 × (65 − 10) = 364,716 Btu/h = 364.716 MBH",
        "Total exhaust 8,400 cfm > 5,000 cfm triggers ASHRAE 90.1-2022 §6.5.7.1 Demand-Controlled Kitchen Ventilation (DCKV) / transfer-air advisory while passing mandatory checks",
      ],
    },
  },
  {
    calc: KITCHEN_HOOD_EXHAUST_CALC_ID,
    version: KITCHEN_HOOD_EXHAUST_VERSION,
    label: "Oversized grease duct velocity failure (2,400 cfm in 30x24 duct = 480 fpm < 500 fpm IMC 506.3.4)",
    edge: true,
    inputs: {
      hood_name: "KH-3 Underspeed Grease Duct",
      basis: "IMC 2021 §506.3.4 minimum 500 fpm grease transport velocity failure check",
      hood_type: "type_i_wall_canopy",
      duty_category: "medium_duty",
      hood_length_ft: 8,
      hood_depth_ft: 4,
      provided_duct_width_in: 30,
      provided_duct_height_in: 24,
      makeup_air_pct: 85,
    },
    expect: {
      status: { value: "fail" },
      hood_duty_permitted: { value: true },
      prescriptive_rate_cfm_per_ft: { value: 300, unit: null, tol: 0 },
      required_exhaust_cfm: { value: 2400, unit: "cfm", tol: 0.5 },
      design_exhaust_cfm: { value: 2400, unit: "cfm", tol: 0.5 },
      provided_duct_area_ft2: { value: 5, unit: "ft2", tol: 0.001 },
      provided_duct_velocity_fpm: { value: 480, unit: "fpm", tol: 0.5 },
      duct_velocity_status: { value: "fail" },
      direct_mua_cfm: { value: 2040, unit: "cfm", tol: 0.5 },
      net_negative_cfm: { value: 360, unit: "cfm", tol: 0.5 },
      dckv_advisory: { value: false },
    },
    source: {
      kind: "hand",
      steps: [
        "IMC 2021 §507 wall-mounted canopy, medium-duty: 300 cfm/ft × 8 ft = 2,400 cfm",
        "Provided 30 in. × 24 in. grease duct area: A = (30 × 24) / 144 = 5.000 ft²",
        "Grease duct velocity: V = 2,400 / 5.000 = 480.0 fpm < 500 fpm mandatory minimum per IMC §506.3.4 / NFPA 96 -> duct_velocity_status = fail, overall status = fail",
      ],
    },
  },
  {
    calc: KITCHEN_HOOD_EXHAUST_CALC_ID,
    version: KITCHEN_HOOD_EXHAUST_VERSION,
    label: "Extra-heavy solid fuel under backshelf hood (NOT PERMITTED per IMC §507) and positive pressurization",
    edge: true,
    inputs: {
      hood_name: "KH-4 Solid Fuel Backshelf",
      basis: "IMC 2021 §507 prohibited hood/duty pairing plus positive kitchen pressurization check",
      hood_type: "type_i_backshelf",
      duty_category: "extra_heavy_duty",
      hood_length_ft: 10,
      hood_depth_ft: 3,
      provided_exhaust_cfm: 4000,
      makeup_air_pct: 105,
    },
    expect: {
      status: { value: "fail" },
      hood_duty_permitted: { value: false },
      design_exhaust_cfm: { value: 4000, unit: "cfm", tol: 0.5 },
      direct_mua_cfm: { value: 4200, unit: "cfm", tol: 0.5 },
      total_mua_cfm: { value: 4200, unit: "cfm", tol: 0.5 },
      net_negative_cfm: { value: -200, unit: "cfm", tol: 0.5 },
      net_negative_pct: { value: -5, unit: "%", tol: 0.1 },
      kitchen_pressure_state: { value: "positive_or_neutral" },
      dckv_advisory: { value: false },
    },
    source: {
      kind: "hand",
      steps: [
        "IMC 2021 §507: Extra-heavy-duty (solid-fuel) appliances are NOT PERMITTED under backshelf/pass-over hoods -> hood_duty_permitted = false, overall status = fail",
        "Using provided exhaust 4,000 cfm at 105% makeup air: direct_mua_cfm = 1.05 × 4,000 = 4,200 cfm",
        "Net kitchen offset = 4,000 − 4,200 = −200 cfm (−5.0%) -> kitchen_pressure_state = positive_or_neutral (warning: odors and grease vapor migrate into adjacent dining space)",
      ],
    },
  },
];
