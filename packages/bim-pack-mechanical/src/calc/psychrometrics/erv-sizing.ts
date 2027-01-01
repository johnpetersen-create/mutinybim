// SPDX-License-Identifier: Apache-2.0
/**
 * `mech.erv_psychrometric_sizing`: ASHRAE 90.1-2022 §6.5.6.1 / AHRI 1060 /
 * ASHRAE Handbook—Fundamentals Ch. 1 Energy Recovery Ventilator (ERV/HRV)
 * psychrometric performance, effectiveness, frost control, and fan penalty
 * calculation.
 *
 * Covers:
 * - Altitude-corrected ASHRAE Fundamentals Ch. 1 moist-air psychrometrics
 *   (ISA barometric pressure, Hyland–Wexler saturation vapor pressure,
 *   humidity ratio W in lb_w/lb_da and grains/lb, enthalpy h in Btu/lb_da,
 *   wet-bulb, dew-point, dry/moist air density, and altitude-corrected
 *   sensible 1.08 × (ρ/0.075) and total 4.5 × (ρ/0.075) heat transfer constants).
 * - AHRI 1060 / ASHRAE Standard 84 sensible, latent, and total enthalpy
 *   effectiveness across five recovery device types (`enthalpy_wheel`,
 *   `enthalpy_core`, `sensible_plate`, `heat_pipe`, `runaround_loop`),
 *   unbalanced mass-flow handling (C_min / C_max), EATR (Exhaust Air Transfer
 *   Ratio), and OACF (Outdoor Air Correction Factor).
 * - Single-season or dual-season (cooling + heating) evaluation with leaving
 *   supply and exhaust states, sensible/latent/total recovered MBH & tons,
 *   and change in the OA enthalpy gap to the exhaust inlet (%).
 * - ASHRAE 90.1-2022 §6.5.6.1 Tables 6.5.6.1-1 (< 8,000 hrs/yr) and 6.5.6.1-2
 *   (>= 8,000 hrs/yr) mandatory energy recovery applicability and §6.5.6.1.2.1
 *   minimum enthalpy recovery ratio verification.
 * - ASHRAE HVAC Systems & Equipment Ch. 26 winter exhaust frost/condensation
 *   threshold check, exact frost-free OA temperature, required preheat coil
 *   capacity (MBH), and device-specific frost mitigation options.
 * - Core airway static resistance fan power penalty (kW) vs peak recovered
 *   thermal demand (kW_th / tons) and thermal-to-fan recovery COP.
 */

import { defineCalc, methodCite, round, type CalcIssue, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { convert } from "@permitzip/bim-units";
import { z } from "zod";
import {
  STANDARD_DRY_AIR_DENSITY_KG_PER_M3,
  barometricPressureAtElevationPa,
  enthalpyBtuPerLbFromSI,
  psychrometricState,
  type PsychrometricState,
} from "./engine";
import { ERV_PSYCHROMETRIC_SIZING_CALC_ID, ERV_PSYCHROMETRIC_SIZING_VERSION } from "./erv-sizing-id";
import { ERV_PSYCHROMETRIC_REFERENCES } from "./erv-sizing-references";

export { ERV_PSYCHROMETRIC_SIZING_CALC_ID, ERV_PSYCHROMETRIC_SIZING_VERSION } from "./erv-sizing-id";

export const ERV_DEVICE_TYPES = [
  "enthalpy_wheel",
  "enthalpy_core",
  "sensible_plate",
  "heat_pipe",
  "runaround_loop",
] as const;

export type ErvDeviceType = (typeof ERV_DEVICE_TYPES)[number];

export const ASHRAE_CLIMATE_ZONES = [
  "0A", "0B",
  "1A", "1B",
  "2A", "2B",
  "3A", "3B", "3C",
  "4A", "4B", "4C",
  "5A", "5B", "5C",
  "6A", "6B",
  "7", "8",
] as const;

export type AshraeClimateZone = (typeof ASHRAE_CLIMATE_ZONES)[number];

export type ErvCodeComplianceStatus = "PASS" | "FAIL" | "NOT_REQUIRED" | "NOT_EVALUATED";
export type ErvOverallStatus = ErvCodeComplianceStatus;

export const ERV_SENSIBLE_ONLY_DEVICES: ReadonlySet<ErvDeviceType> = new Set([
  "sensible_plate",
  "heat_pipe",
  "runaround_loop",
]);

/** Default exhaust-side frost threshold temperature (°F) per ASHRAE HVAC Systems & Equipment Ch. 26. */
export const DEFAULT_FROST_THRESHOLD_F: Readonly<Record<ErvDeviceType, number>> = {
  enthalpy_wheel: 15,
  enthalpy_core: 20,
  sensible_plate: 32,
  heat_pipe: 32,
  runaround_loop: 32,
};

export const ERV_DEVICE_LABELS: Readonly<Record<ErvDeviceType, string>> = {
  enthalpy_wheel: "Desiccant enthalpy wheel",
  enthalpy_core: "Fixed-plate enthalpy core",
  sensible_plate: "Sensible plate heat exchanger",
  heat_pipe: "Heat pipe exchanger",
  runaround_loop: "Glycol runaround coil loop",
};

export const ERV_INPUTS_NOTE =
  "Design air states, airflows, site elevation, core effectiveness, EATR/OACF, and core static airway resistances are supplied by the engineer from project criteria and manufacturer AHRI 1060 data.";

export const ERV_SCOPE_NOTE =
  "Steady-state design-point psychrometrics, AHRI 1060 effectiveness, ASHRAE 90.1-2022 6.5.6.1 mandatory applicability and ERR check, winter exhaust frost/preheat threshold, and core fan power penalty. Outside this check: annual bin-hour energy simulation, ASHRAE 90.1 6.5.6.1 exception proofs (e.g., lab hoods, hazardous exhaust), economizer bypass sequence, and duct system external static sizing.";

const PA_PER_PSIA = 6894.757293168;
const KW_PER_MBH = 0.29307107;
const KW_PER_HP = 0.7457;
const FAN_POWER_DENOM = 6356;
const STANDARD_AIR_DENSITY_LB_FT3 = 0.075;
const COOLING_ONLY_EXEMPT_HEATING_ZONES: ReadonlySet<AshraeClimateZone> = new Set(["0A", "0B", "1A", "1B", "2A", "2B"]);
const HEATING_ONLY_EXEMPT_COOLING_ZONES: ReadonlySet<AshraeClimateZone> = new Set(["3C", "4C", "5B", "5C", "6B", "7", "8"]);

const CITE_ASHRAE_PSYCH: Citation = methodCite(
  "ASHRAE Handbook—Fundamentals, Ch. 1 (Psychrometrics)",
  "ISA barometric pressure at elevation (Eq. 3), Hyland–Wexler saturation vapor pressure (Eqs. 5–6), humidity ratio (Eq. 22), enthalpy (Eq. 32), altitude-corrected air factors",
);
const CITE_AHRI_1060: Citation = methodCite(
  "AHRI Standard 1060 / ASHRAE Standard 84",
  "Air-to-air energy recovery sensible/latent/enthalpy effectiveness, unbalanced capacity ratio (C_min/C_max), EATR, and OACF",
);
const CITE_ASHRAE_90_1: Citation = methodCite(
  "ANSI/ASHRAE/IES Standard 90.1-2022, §6.5.6.1",
  "Exhaust air energy recovery Tables 6.5.6.1-1 (< 8,000 hrs/yr), 6.5.6.1-2 (>= 8,000 hrs/yr), and §6.5.6.1.2.1 minimum enthalpy recovery ratio",
);
const CITE_ASHRAE_FROST: Citation = methodCite(
  "ASHRAE Handbook—HVAC Systems and Equipment, Ch. 26",
  "Air-to-air energy recovery frost/condensation threshold and preheat control",
);
const CITE_ASHRAE_FAN: Citation = methodCite(
  "ASHRAE Handbook—HVAC Systems and Equipment, Ch. 21",
  "Fan brake horsepower and electrical power penalty across core static airway resistance",
);

/**
 * ASHRAE 90.1-2022 Table 6.5.6.1-1 (< 8,000 hrs/yr) and Table 6.5.6.1-2 (>= 8,000 hrs/yr).
 * Columns are OA fraction bands: [10-20, 20-30, 30-40, 40-50, 50-60, 60-70, 70-80, >=80] %.
 * `null` = NR (Not Required).
 */
const OA_BAND_FLOORS = [10, 20, 30, 40, 50, 60, 70, 80] as const;

type ThresholdRow = readonly (number | null)[];

const TABLE_6_5_6_1_1_ROWS: Readonly<Record<AshraeClimateZone, ThresholdRow>> = (() => {
  const nr: ThresholdRow = [null, null, null, null, null, null, null, null];
  const dryLow: ThresholdRow = [null, null, null, null, 26_000, 12_000, 5_000, 4_000];
  const cz6b: ThresholdRow = [28_000, 26_500, 11_000, 5_500, 4_500, 3_500, 2_500, 1_500];
  const humid: ThresholdRow = [26_000, 16_000, 5_500, 4_500, 3_500, 2_000, 1_000, 120];
  const cold: ThresholdRow = [4_500, 4_000, 2_500, 1_000, 140, 120, 100, 80];
  return {
    "0A": humid, "0B": dryLow,
    "1A": humid, "1B": dryLow,
    "2A": humid, "2B": dryLow,
    "3A": humid, "3B": nr, "3C": nr,
    "4A": humid, "4B": nr, "4C": nr,
    "5A": humid, "5B": nr, "5C": dryLow,
    "6A": humid, "6B": cz6b,
    "7": cold, "8": cold,
  };
})();

const TABLE_6_5_6_1_2_ROWS: Readonly<Record<AshraeClimateZone, ThresholdRow>> = (() => {
  const nr: ThresholdRow = [null, null, null, null, null, null, null, null];
  const mild: ThresholdRow = [null, 19_500, 9_000, 5_000, 4_000, 3_000, 1_500, 120];
  const warm: ThresholdRow = [2_500, 2_000, 1_000, 500, 140, 120, 100, 80];
  const severe: ThresholdRow = [200, 130, 100, 80, 70, 60, 50, 40];
  return {
    "0A": warm, "0B": mild,
    "1A": warm, "1B": mild,
    "2A": warm, "2B": mild,
    "3A": warm, "3B": mild, "3C": nr,
    "4A": severe, "4B": warm, "4C": mild,
    "5A": severe, "5B": warm, "5C": mild,
    "6A": severe, "6B": severe,
    "7": severe, "8": severe,
  };
})();

export interface Ashrae901RecoveryRule {
  readonly table: "Table 6.5.6.1-1" | "Table 6.5.6.1-2";
  readonly oaBandLabel: string;
  readonly thresholdCfm: number | null;
  readonly recoveryRequired: boolean;
  readonly requiredMinErr: number;
}

/** Look up ASHRAE 90.1-2022 §6.5.6.1 mandatory energy recovery threshold and minimum ERR. */
export function ashrae901EnergyRecoveryRule(
  climateZone: AshraeClimateZone,
  oaFractionPct: number,
  supplyCfm: number,
  operatingHoursPerYear: number,
  minErrOverride?: number,
): Ashrae901RecoveryRule {
  const highHours = operatingHoursPerYear >= 8000;
  const table = highHours ? "Table 6.5.6.1-2" : "Table 6.5.6.1-1";
  const requiredMinErr = minErrOverride ?? (highHours ? 0.6 : 0.5);

  if (oaFractionPct < 10) {
    return {
      table,
      oaBandLabel: "< 10% OA",
      thresholdCfm: null,
      recoveryRequired: false,
      requiredMinErr,
    };
  }

  let bandIndex = 0;
  for (let i = OA_BAND_FLOORS.length - 1; i >= 0; i--) {
    const floor = OA_BAND_FLOORS[i];
    if (floor !== undefined && oaFractionPct >= floor) {
      bandIndex = i;
      break;
    }
  }
  const bandLabels = [
    "10% to < 20% OA",
    "20% to < 30% OA",
    "30% to < 40% OA",
    "40% to < 50% OA",
    "50% to < 60% OA",
    "60% to < 70% OA",
    "70% to < 80% OA",
    ">= 80% OA",
  ] as const;

  const row = highHours ? TABLE_6_5_6_1_2_ROWS[climateZone] : TABLE_6_5_6_1_1_ROWS[climateZone];
  const thresholdCfm = row[bandIndex] ?? null;
  const recoveryRequired =
    thresholdCfm !== null && (thresholdCfm < 200 ? supplyCfm > thresholdCfm : supplyCfm >= thresholdCfm);

  return {
    table,
    oaBandLabel: bandLabels[bandIndex] ?? "10% to < 20% OA",
    thresholdCfm,
    recoveryRequired,
    requiredMinErr,
  };
}

const seasonConditionSchema = z
  .object({
    oa_db_f: z.number().finite().min(-60).max(160).describe("Outdoor air dry-bulb temperature, °F."),
    oa_wb_f: z.number().finite().min(-60).max(140).optional().describe("Outdoor air wet-bulb temperature, °F (provide oa_wb_f or oa_rh_pct)."),
    oa_rh_pct: z.number().finite().min(0).max(100).optional().describe("Outdoor air relative humidity, % (provide oa_rh_pct or oa_wb_f)."),
    ea_db_f: z.number().finite().min(0).max(140).describe("Exhaust/return air dry-bulb temperature, °F."),
    ea_wb_f: z.number().finite().min(-20).max(120).optional().describe("Exhaust/return air wet-bulb temperature, °F (provide ea_wb_f or ea_rh_pct)."),
    ea_rh_pct: z.number().finite().min(0).max(100).optional().describe("Exhaust/return air relative humidity, % (provide ea_rh_pct or ea_wb_f)."),
  })
  .strict()
  .superRefine((s, ctx) => {
    const oaMoisture = (s.oa_wb_f !== undefined ? 1 : 0) + (s.oa_rh_pct !== undefined ? 1 : 0);
    if (oaMoisture !== 1) {
      ctx.addIssue({ code: "custom", path: ["oa_wb_f"], message: "Provide exactly one of oa_wb_f or oa_rh_pct." });
    }
    if (s.oa_wb_f !== undefined && s.oa_wb_f > s.oa_db_f + 1e-6) {
      ctx.addIssue({ code: "custom", path: ["oa_wb_f"], message: "oa_wb_f cannot exceed oa_db_f." });
    }
    const eaMoisture = (s.ea_wb_f !== undefined ? 1 : 0) + (s.ea_rh_pct !== undefined ? 1 : 0);
    if (eaMoisture !== 1) {
      ctx.addIssue({ code: "custom", path: ["ea_wb_f"], message: "Provide exactly one of ea_wb_f or ea_rh_pct." });
    }
    if (s.ea_wb_f !== undefined && s.ea_wb_f > s.ea_db_f + 1e-6) {
      ctx.addIssue({ code: "custom", path: ["ea_wb_f"], message: "ea_wb_f cannot exceed ea_db_f." });
    }
  });

export type ErvSeasonConditionInput = z.infer<typeof seasonConditionSchema>;

export const ervPsychrometricSizingInputSchema = z
  .object({
    mark: z.string().trim().min(1).max(80).optional().describe("Equipment mark or tag (e.g. 'ERV-1')."),
    device_type: z.enum(ERV_DEVICE_TYPES).describe("Energy recovery device type per AHRI 1060 / ASHRAE Ch. 26."),
    oa_cfm: z.number().finite().positive().max(500_000).describe("Outdoor supply airflow through recovery core, cfm."),
    ea_cfm: z.number().finite().positive().max(500_000).optional().describe("Exhaust airflow through recovery core, cfm (defaults to oa_cfm)."),
    supply_cfm: z.number().finite().positive().max(2_000_000).optional().describe("Total AHU supply fan airflow, cfm, for ASHRAE 90.1 §6.5.6.1 OA fraction (defaults to oa_cfm for 100% OA DOAS)."),
    elevation_ft: z.number().finite().min(-1640).max(29_500).default(0).describe("Site elevation above sea level, ft (default 0 ft)."),
    sensible_effectiveness: z.number().finite().min(0).max(1).describe("AHRI 1060 sensible effectiveness (0–1)."),
    latent_effectiveness: z.number().finite().min(0).max(1).default(0).describe("AHRI 1060 latent effectiveness (0–1; must be 0 for sensible-only devices)."),
    eatr_pct: z.number().finite().min(0).max(20).default(0).describe("AHRI 1060 Exhaust Air Transfer Ratio (EATR), % (0–20, default 0%)."),
    oacf: z.number().finite().min(0.7).max(1.4).default(1).describe("AHRI 1060 Outdoor Air Correction Factor (OACF, default 1.0)."),
    cooling: seasonConditionSchema.optional().describe("Summer / cooling design air conditions."),
    heating: seasonConditionSchema.optional().describe("Winter / heating design air conditions."),
    climate_zone: z.enum(ASHRAE_CLIMATE_ZONES).optional().describe("ASHRAE climate zone (0A–8) for 90.1-2022 §6.5.6.1 applicability check."),
    operating_hours_per_year: z.number().finite().min(0).max(8760).default(3500).describe("Annual fan operating hours (< 8,000 uses Table 6.5.6.1-1; >= 8,000 uses Table 6.5.6.1-2)."),
    min_err_override: z.number().finite().min(0).max(1).optional().describe("Optional explicit minimum ERR override (0–1) for local code amendments."),
    frost_threshold_f: z.number().finite().min(-40).max(50).optional().describe("Exhaust leaving air frost threshold temperature, °F (defaults by device type: 15 °F wheel, 20 °F enthalpy core, 32 °F sensible)."),
    oa_pd_inwg: z.number().finite().min(0).max(10).default(0.75).describe("OA airstream core static airway resistance, in. w.g. (default 0.75)."),
    ea_pd_inwg: z.number().finite().min(0).max(10).default(0.75).describe("EA airstream core static airway resistance, in. w.g. (default 0.75)."),
    fan_efficiency: z.number().finite().min(0.1).max(0.95).default(0.65).describe("Fan total/static efficiency fraction (0.1–0.95, default 0.65)."),
    motor_efficiency: z.number().finite().min(0.1).max(0.99).default(0.9).describe("Motor and drive efficiency fraction (0.1–0.99, default 0.90)."),
  })
  .strict()
  .superRefine((i, ctx) => {
    if (i.cooling === undefined && i.heating === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["cooling"],
        message: "Provide at least one design season: cooling, heating, or both.",
      });
    }
    if (ERV_SENSIBLE_ONLY_DEVICES.has(i.device_type) && i.latent_effectiveness > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["latent_effectiveness"],
        message: `Device type "${i.device_type}" is sensible-only and cannot have latent_effectiveness > 0 (got ${i.latent_effectiveness}).`,
      });
    }
    if (i.supply_cfm !== undefined && i.supply_cfm < i.oa_cfm - 1e-6) {
      ctx.addIssue({
        code: "custom",
        path: ["supply_cfm"],
        message: `supply_cfm (${i.supply_cfm}) cannot be less than oa_cfm (${i.oa_cfm}).`,
      });
    }
  });

export type ErvPsychrometricSizingInput = z.input<typeof ervPsychrometricSizingInputSchema>;
export type ErvPsychrometricSizingParsed = z.output<typeof ervPsychrometricSizingInputSchema>;

export interface ErvAirStateIp {
  readonly db_f: number;
  readonly wb_f: number;
  readonly dp_f: number;
  readonly rh_pct: number;
  readonly w_lb_lb: number;
  readonly w_gr_lb: number;
  readonly h_btu_lb: number;
  readonly rho_da_lb_ft3: number;
  readonly rho_moist_lb_ft3: number;
  readonly v_ft3_lb: number;
}

export interface ErvSeasonResult {
  readonly season: "cooling" | "heating";
  readonly oa: ErvAirStateIp;
  readonly ea: ErvAirStateIp;
  readonly sa: ErvAirStateIp;
  readonly la: ErvAirStateIp;
  readonly oa_mass_lb_hr: number;
  readonly ea_mass_lb_hr: number;
  readonly mass_flow_ratio_cmin_cmax: number;
  readonly sensible_factor_ip: number;
  readonly total_factor_ip: number;
  readonly err_apparent: number;
  readonly err_net: number;
  readonly sensible_mbh: number;
  readonly latent_mbh: number;
  readonly total_mbh: number;
  readonly total_tons: number;
  readonly total_kw_th: number;
  readonly unrecovered_oa_mbh: number;
  readonly coil_load_reduction_pct: number | null;
  readonly exhaust_condensate_lb_hr: number;
}

export interface ErvFrostResult {
  readonly evaluated: boolean;
  readonly frost_threshold_f: number;
  readonly la_db_f: number | null;
  readonly ea_dp_f: number | null;
  readonly exhaust_condensation: boolean;
  readonly frost_risk: boolean;
  readonly frost_free_oa_db_f: number | null;
  readonly preheat_mbh: number;
  readonly mitigation_options: readonly string[];
}

export interface ErvCodeCheckResult {
  readonly evaluated: boolean;
  readonly climate_zone: AshraeClimateZone | null;
  readonly operating_hours_per_year: number;
  readonly table: "Table 6.5.6.1-1" | "Table 6.5.6.1-2" | null;
  readonly oa_fraction_pct: number;
  readonly oa_band_label: string | null;
  readonly threshold_cfm: number | null;
  readonly recovery_required: boolean | null;
  readonly required_min_err: number | null;
  readonly governing_err: number;
  readonly governing_season: "cooling" | "heating";
  readonly status: ErvCodeComplianceStatus;
}

export interface ErvFanBalanceResult {
  readonly oa_pd_inwg: number;
  readonly ea_pd_inwg: number;
  readonly fan_efficiency: number;
  readonly motor_efficiency: number;
  readonly oa_fan_penalty_kw: number;
  readonly ea_fan_penalty_kw: number;
  readonly fan_penalty_kw: number;
  readonly peak_recovered_kw_th: number;
  readonly peak_recovered_tons: number;
  readonly recovery_cop: number;
}

export interface ErvPsychrometricSizingDetail {
  readonly mark: string | null;
  readonly device_type: ErvDeviceType;
  readonly device_label: string;
  readonly oa_cfm: number;
  readonly ea_cfm: number;
  readonly supply_cfm: number;
  readonly oa_fraction_pct: number;
  readonly net_oa_cfm: number;
  readonly intake_oa_cfm: number;
  readonly elevation_ft: number;
  readonly barometric_pressure_psia: number;
  readonly barometric_pressure_pa: number;
  readonly sensible_effectiveness: number;
  readonly latent_effectiveness: number;
  readonly eatr_pct: number;
  readonly oacf: number;
  readonly cooling: ErvSeasonResult | null;
  readonly heating: ErvSeasonResult | null;
  readonly frost: ErvFrostResult;
  readonly code_check: ErvCodeCheckResult;
  readonly fan_balance: ErvFanBalanceResult;
  readonly status: ErvOverallStatus;
  readonly failed_checks: readonly string[];
}

function toAirStateIp(state: PsychrometricState): ErvAirStateIp {
  const db_f = convert(state.dryBulbC, "degC", "degF");
  const wb_f = convert(state.wetBulbC, "degC", "degF");
  const dp_f = convert(state.dewPointC, "degC", "degF");
  const w_lb_lb = state.humidityRatioKgPerKg;
  const w_gr_lb = w_lb_lb * 7000;
  const h_btu_lb = enthalpyBtuPerLbFromSI(state.dryBulbC, w_lb_lb);
  const v_ft3_lb = convert(state.specificVolumeM3PerKg, "m3/kg", "ft3/lb");
  const rho_da_lb_ft3 = 1 / v_ft3_lb;
  const rho_moist_lb_ft3 = (1 + w_lb_lb) / v_ft3_lb;
  return {
    db_f,
    wb_f,
    dp_f,
    rh_pct: state.relativeHumidity * 100,
    w_lb_lb,
    w_gr_lb,
    h_btu_lb,
    rho_da_lb_ft3,
    rho_moist_lb_ft3,
    v_ft3_lb,
  };
}

function resolveIpState(
  dbF: number,
  wbF: number | undefined,
  rhPct: number | undefined,
  barometricPressurePa: number,
): PsychrometricState {
  const dryBulbC = convert(dbF, "degF", "degC");
  if (wbF !== undefined) {
    return psychrometricState({
      dryBulbC,
      wetBulbC: convert(wbF, "degF", "degC"),
      barometricPressurePa,
    });
  }
  return psychrometricState({
    dryBulbC,
    relativeHumidity: (rhPct ?? 0) / 100,
    barometricPressurePa,
  });
}

function evaluateSeason(
  season: "cooling" | "heating",
  cond: ErvSeasonConditionInput,
  oaCfm: number,
  eaCfm: number,
  epsS: number,
  epsL: number,
  eatrFrac: number,
  barometricPressurePa: number,
): ErvSeasonResult {
  const oaSi = resolveIpState(cond.oa_db_f, cond.oa_wb_f, cond.oa_rh_pct, barometricPressurePa);
  const eaSi = resolveIpState(cond.ea_db_f, cond.ea_wb_f, cond.ea_rh_pct, barometricPressurePa);
  const oa = toAirStateIp(oaSi);
  const ea = toAirStateIp(eaSi);

  const oaMassLbHr = (oaCfm * 60) / oa.v_ft3_lb;
  const eaMassLbHr = (eaCfm * 60) / ea.v_ft3_lb;
  const mMin = Math.min(oaMassLbHr, eaMassLbHr);
  const mMax = Math.max(oaMassLbHr, eaMassLbHr);
  const massFlowRatio = mMax > 0 ? mMin / mMax : 1;

  const saScale = oaMassLbHr > 0 ? mMin / oaMassLbHr : 1;
  const laScale = eaMassLbHr > 0 ? mMin / eaMassLbHr : 1;

  const saDbF = oa.db_f + epsS * saScale * (ea.db_f - oa.db_f);
  const saW = Math.max(0, oa.w_lb_lb + epsL * saScale * (ea.w_lb_lb - oa.w_lb_lb));
  const saSi = psychrometricState({
    dryBulbC: convert(saDbF, "degF", "degC"),
    humidityRatioKgPerKg: saW,
    barometricPressurePa,
  });
  const sa = toAirStateIp(saSi);

  const laDbF = ea.db_f - epsS * laScale * (ea.db_f - oa.db_f);
  const laWNominal = Math.max(0, ea.w_lb_lb - epsL * laScale * (ea.w_lb_lb - oa.w_lb_lb));
  const laSi = psychrometricState({
    dryBulbC: convert(laDbF, "degF", "degC"),
    humidityRatioKgPerKg: laWNominal,
    barometricPressurePa,
  });
  const la = toAirStateIp(laSi);

  const exhaustCondensateLbHr = Math.max(0, eaMassLbHr * (laWNominal - la.w_lb_lb));

  // Exact ASHRAE Ch. 1 decomposition on IP enthalpy so total === sensible + latent
  const deltaHTot = sa.h_btu_lb - oa.h_btu_lb;
  const wMin = Math.min(oa.w_lb_lb, sa.w_lb_lb);
  const deltaHSens = (0.24 + 0.444 * wMin) * (sa.db_f - oa.db_f);
  const deltaHLat = deltaHTot - deltaHSens;

  // Recovery is signed by season. For example a hot, dry intake can
  // lose sensible heat but gain moisture from the return airstream.
  const direction = season === "cooling" ? -1 : 1;
  const sensibleMbh = direction * oaMassLbHr * deltaHSens / 1000;
  const latentMbh = direction * oaMassLbHr * deltaHLat / 1000;
  const totalMbh = direction * oaMassLbHr * deltaHTot / 1000;
  const totalTons = totalMbh / 12;
  const totalKwTh = totalMbh * KW_PER_MBH;

  const deltaHMax = ea.h_btu_lb - oa.h_btu_lb;
  const unrecoveredOaMbh = Math.abs(oaMassLbHr * deltaHMax) / 1000;
  const errApparent = Math.abs(deltaHMax) > 1e-6 ? Math.max(0, (sa.h_btu_lb - oa.h_btu_lb) / deltaHMax) : 0;
  const errNet = eatrFrac > 0 ? Math.max(0, (errApparent - eatrFrac) / (1 - eatrFrac)) : errApparent;
  // This reference is the exhaust inlet, not an inferred coil or room.
  // Compare the magnitudes of the remaining and original enthalpy gaps.
  // Overshoot may increase the remaining load; a zero baseline has no percentage.
  const remainingMbh = Math.abs(oaMassLbHr * (ea.h_btu_lb - sa.h_btu_lb)) / 1000;
  const coilLoadReductionPct = unrecoveredOaMbh > 1e-6 ? (1 - remainingMbh / unrecoveredOaMbh) * 100 : null;

  const densityRatio = oaSi.dryAirDensityKgPerM3 / STANDARD_DRY_AIR_DENSITY_KG_PER_M3;
  const sensibleFactorIp = 1.08 * densityRatio;
  const totalFactorIp = 4.5 * densityRatio;

  return {
    season,
    oa,
    ea,
    sa,
    la,
    oa_mass_lb_hr: oaMassLbHr,
    ea_mass_lb_hr: eaMassLbHr,
    mass_flow_ratio_cmin_cmax: massFlowRatio,
    sensible_factor_ip: sensibleFactorIp,
    total_factor_ip: totalFactorIp,
    err_apparent: errApparent,
    err_net: errNet,
    sensible_mbh: sensibleMbh,
    latent_mbh: latentMbh,
    total_mbh: totalMbh,
    total_tons: totalTons,
    total_kw_th: totalKwTh,
    unrecovered_oa_mbh: unrecoveredOaMbh,
    coil_load_reduction_pct: coilLoadReductionPct,
    exhaust_condensate_lb_hr: exhaustCondensateLbHr,
  };
}

function buildFrostMitigation(
  deviceType: ErvDeviceType,
  frostRisk: boolean,
  frostThresholdF: number,
  frostFreeOaDbF: number | null,
  preheatMbh: number,
): readonly string[] {
  if (!frostRisk) {
    return [`No winter frost control active at design conditions (exhaust leaving air >= ${round(frostThresholdF, 1)} °F).`];
  }
  const preheatNote =
    frostFreeOaDbF !== null && preheatMbh > 0
      ? `OA preheat coil sized for ${round(preheatMbh, 2)} MBH to raise entering OA to ${round(frostFreeOaDbF, 1)} °F.`
      : `OA preheat coil to maintain exhaust leaving air >= ${round(frostThresholdF, 1)} °F.`;
  switch (deviceType) {
    case "enthalpy_wheel":
      return [
        "Wheel-speed modulation via VFD to hold exhaust leaving air above frost threshold",
        preheatNote,
        "OA face-and-bypass damper around wheel during extreme cold",
      ];
    case "enthalpy_core":
    case "sensible_plate":
      return [
        "OA face-and-bypass damper modulation on exhaust temperature sensor",
        preheatNote,
        "Periodic exhaust-air defrost or temporary OA fan shutdown cycle",
      ];
    case "heat_pipe":
      return [
        "Tilt-angle or bypass damper capacity modulation",
        preheatNote,
      ];
    case "runaround_loop":
      return [
        `Glycol three-way bypass valve modulation to hold exhaust coil leaving air >= ${round(frostThresholdF, 1)} °F`,
        preheatNote,
      ];
  }
}

export function runErvPsychrometricSizing(raw: ErvPsychrometricSizingInput): {
  readonly values: readonly CalcValue[];
  readonly steps: readonly CalcStep[];
  readonly issues: readonly CalcIssue[];
  readonly detail: ErvPsychrometricSizingDetail;
} {
  const i = ervPsychrometricSizingInputSchema.parse(raw);
  const eaCfm = i.ea_cfm ?? i.oa_cfm;
  const supplyCfm = i.supply_cfm ?? i.oa_cfm;
  const oaFractionPct = (i.oa_cfm / supplyCfm) * 100;
  const eatrFrac = i.eatr_pct / 100;
  const netOaCfm = i.oa_cfm * (1 - eatrFrac);
  const intakeOaCfm = i.oa_cfm * i.oacf;

  const elevationM = convert(i.elevation_ft, "ft", "m");
  const barometricPressurePa = barometricPressureAtElevationPa(elevationM);
  const barometricPressurePsia = barometricPressurePa / PA_PER_PSIA;

  const cooling = i.cooling
    ? evaluateSeason("cooling", i.cooling, i.oa_cfm, eaCfm, i.sensible_effectiveness, i.latent_effectiveness, eatrFrac, barometricPressurePa)
    : null;
  const heating = i.heating
    ? evaluateSeason("heating", i.heating, i.oa_cfm, eaCfm, i.sensible_effectiveness, i.latent_effectiveness, eatrFrac, barometricPressurePa)
    : null;

  // Winter frost threshold & preheat evaluation (ASHRAE HVAC Systems & Equipment Ch. 26)
  const frostThresholdF = i.frost_threshold_f ?? DEFAULT_FROST_THRESHOLD_F[i.device_type];
  let frost: ErvFrostResult;
  if (heating) {
    const laDbF = heating.la.db_f;
    const eaDpF = heating.ea.dp_f;
    const exhaustCondensation = laDbF <= eaDpF + 0.05 || heating.exhaust_condensate_lb_hr > 1e-4;
    const frostRisk = laDbF < frostThresholdF - 1e-6;
    const effScale = i.sensible_effectiveness * (Math.min(heating.oa_mass_lb_hr, heating.ea_mass_lb_hr) / heating.ea_mass_lb_hr);
    let frostFreeOaDbF: number | null = null;
    let preheatMbh = 0;
    if (frostRisk) {
      if (effScale > 1e-6 && heating.ea.db_f > frostThresholdF) {
        frostFreeOaDbF = heating.ea.db_f - (heating.ea.db_f - frostThresholdF) / effScale;
      } else {
        frostFreeOaDbF = frostThresholdF;
      }
      const deltaT = Math.max(0, frostFreeOaDbF - heating.oa.db_f);
      const cpMoist = 0.24 + 0.444 * heating.oa.w_lb_lb;
      preheatMbh = (heating.oa_mass_lb_hr * cpMoist * deltaT) / 1000;
    }
    frost = {
      evaluated: true,
      frost_threshold_f: frostThresholdF,
      la_db_f: laDbF,
      ea_dp_f: eaDpF,
      exhaust_condensation: exhaustCondensation,
      frost_risk: frostRisk,
      frost_free_oa_db_f: frostFreeOaDbF,
      preheat_mbh: preheatMbh,
      mitigation_options: buildFrostMitigation(i.device_type, frostRisk, frostThresholdF, frostFreeOaDbF, preheatMbh),
    };
  } else {
    frost = {
      evaluated: false,
      frost_threshold_f: frostThresholdF,
      la_db_f: null,
      ea_dp_f: null,
      exhaust_condensation: false,
      frost_risk: false,
      frost_free_oa_db_f: null,
      preheat_mbh: 0,
      mitigation_options: ["Heating season not supplied; provide winter design conditions to evaluate exhaust frost risk."],
    };
  }

  // ASHRAE 90.1-2022 §6.5.6.1 mandatory energy recovery & ERR check
  const applicableSeasons: ErvSeasonResult[] = [];
  if (cooling && (!i.climate_zone || !HEATING_ONLY_EXEMPT_COOLING_ZONES.has(i.climate_zone) || !heating)) {
    applicableSeasons.push(cooling);
  }
  if (heating && (!i.climate_zone || !COOLING_ONLY_EXEMPT_HEATING_ZONES.has(i.climate_zone) || !cooling)) {
    applicableSeasons.push(heating);
  }
  if (applicableSeasons.length === 0) {
    if (cooling) applicableSeasons.push(cooling);
    if (heating) applicableSeasons.push(heating);
  }
  const primarySeason = cooling ?? heating;
  if (!primarySeason) {
    throw new RangeError("Provide at least one design season (cooling or heating).");
  }
  let governingSeasonObj = applicableSeasons[0] ?? primarySeason;
  for (const s of applicableSeasons) {
    if (s.err_net < governingSeasonObj.err_net) governingSeasonObj = s;
  }

  let codeCheck: ErvCodeCheckResult;
  if (i.climate_zone) {
    const rule = ashrae901EnergyRecoveryRule(
      i.climate_zone,
      oaFractionPct,
      supplyCfm,
      i.operating_hours_per_year,
      i.min_err_override,
    );
    const codeStatus: ErvCodeComplianceStatus = !rule.recoveryRequired
      ? "NOT_REQUIRED"
      : applicableSeasons.some(s => s.coil_load_reduction_pct !== null && s.err_net < rule.requiredMinErr)
        ? "FAIL"
        : applicableSeasons.every(s => s.coil_load_reduction_pct !== null && s.coil_load_reduction_pct >= 0 && s.err_apparent <= 1)
          ? "PASS"
          : "NOT_EVALUATED";
    codeCheck = {
      evaluated: true,
      climate_zone: i.climate_zone,
      operating_hours_per_year: i.operating_hours_per_year,
      table: rule.table,
      oa_fraction_pct: oaFractionPct,
      oa_band_label: rule.oaBandLabel,
      threshold_cfm: rule.thresholdCfm,
      recovery_required: rule.recoveryRequired,
      required_min_err: rule.requiredMinErr,
      governing_err: governingSeasonObj.err_net,
      governing_season: governingSeasonObj.season,
      status: codeStatus,
    };
  } else {
    codeCheck = {
      evaluated: false,
      climate_zone: null,
      operating_hours_per_year: i.operating_hours_per_year,
      table: null,
      oa_fraction_pct: oaFractionPct,
      oa_band_label: null,
      threshold_cfm: null,
      recovery_required: null,
      required_min_err: i.min_err_override ?? null,
      governing_err: governingSeasonObj.err_net,
      governing_season: governingSeasonObj.season,
      status: "NOT_EVALUATED",
    };
  }

  // Fan power penalty vs peak recovered thermal demand
  const oaFanPenaltyKw = (i.oa_cfm * i.oa_pd_inwg * KW_PER_HP) / (FAN_POWER_DENOM * i.fan_efficiency * i.motor_efficiency);
  const eaFanPenaltyKw = (eaCfm * i.ea_pd_inwg * KW_PER_HP) / (FAN_POWER_DENOM * i.fan_efficiency * i.motor_efficiency);
  const fanPenaltyKw = oaFanPenaltyKw + eaFanPenaltyKw;
  const peakRecoveredKwTh = Math.max(cooling?.total_kw_th ?? 0, heating?.total_kw_th ?? 0);
  const peakRecoveredTons = Math.max(cooling?.total_tons ?? 0, heating?.total_tons ?? 0);
  const recoveryCop = fanPenaltyKw > 1e-6 ? peakRecoveredKwTh / fanPenaltyKw : 0;

  const fanBalance: ErvFanBalanceResult = {
    oa_pd_inwg: i.oa_pd_inwg,
    ea_pd_inwg: i.ea_pd_inwg,
    fan_efficiency: i.fan_efficiency,
    motor_efficiency: i.motor_efficiency,
    oa_fan_penalty_kw: oaFanPenaltyKw,
    ea_fan_penalty_kw: eaFanPenaltyKw,
    fan_penalty_kw: fanPenaltyKw,
    peak_recovered_kw_th: peakRecoveredKwTh,
    peak_recovered_tons: peakRecoveredTons,
    recovery_cop: recoveryCop,
  };

  const failedChecks: string[] = [];
  if (codeCheck.status === "FAIL") {
    failedChecks.push(
      `ASHRAE 90.1-2022 §6.5.6.1.2.1 minimum ERR (${round(codeCheck.governing_err * 100, 1)}% < ${round((codeCheck.required_min_err ?? 0.5) * 100, 1)}%)`,
    );
  }
  const status: ErvOverallStatus = codeCheck.status;

  const detail: ErvPsychrometricSizingDetail = {
    mark: i.mark ?? null,
    device_type: i.device_type,
    device_label: ERV_DEVICE_LABELS[i.device_type],
    oa_cfm: i.oa_cfm,
    ea_cfm: eaCfm,
    supply_cfm: supplyCfm,
    oa_fraction_pct: oaFractionPct,
    net_oa_cfm: netOaCfm,
    intake_oa_cfm: intakeOaCfm,
    elevation_ft: i.elevation_ft,
    barometric_pressure_psia: barometricPressurePsia,
    barometric_pressure_pa: barometricPressurePa,
    sensible_effectiveness: i.sensible_effectiveness,
    latent_effectiveness: i.latent_effectiveness,
    eatr_pct: i.eatr_pct,
    oacf: i.oacf,
    cooling,
    heating,
    frost,
    code_check: codeCheck,
    fan_balance: fanBalance,
    status,
    failed_checks: failedChecks,
  };

  const values: CalcValue[] = [
    { key: "barometric_pressure_psia", label: "Site barometric pressure", value: round(barometricPressurePsia, 3), unit: "psi", cite: [CITE_ASHRAE_PSYCH] },
    { key: "oa_fraction_pct", label: "Design outdoor air fraction", value: round(oaFractionPct, 2), unit: "%", cite: [CITE_ASHRAE_90_1] },
    { key: "net_oa_cfm", label: "Net fresh outdoor airflow (after EATR)", value: round(netOaCfm, 1), unit: "cfm", cite: [CITE_AHRI_1060] },
    { key: "intake_oa_cfm", label: "Entering OA intake airflow (with OACF)", value: round(intakeOaCfm, 1), unit: "cfm", cite: [CITE_AHRI_1060] },
    { key: "mass_flow_ratio", label: "Mass flow capacity ratio (C_min / C_max)", value: round(primarySeason.mass_flow_ratio_cmin_cmax, 4), unit: "1", cite: [CITE_AHRI_1060] },
    { key: "rho_da_lb_ft3", label: "Entering OA dry-air density", value: round(primarySeason.oa.rho_da_lb_ft3, 5), unit: "lb/ft3", cite: [CITE_ASHRAE_PSYCH] },
    { key: "sensible_factor_ip", label: "Altitude-corrected sensible factor", value: round(primarySeason.sensible_factor_ip, 4), unit: "1", cite: [CITE_ASHRAE_PSYCH] },
    { key: "total_factor_ip", label: "Altitude-corrected total factor", value: round(primarySeason.total_factor_ip, 4), unit: "1", cite: [CITE_ASHRAE_PSYCH] },
  ];

  if (cooling) {
    values.push(
      { key: "cool_sa_db_f", label: "Cooling leaving supply dry-bulb", value: round(cooling.sa.db_f, 2), unit: "degF", cite: [CITE_AHRI_1060, CITE_ASHRAE_PSYCH] },
      { key: "cool_sa_w_gr_lb", label: "Cooling leaving supply humidity ratio", value: round(cooling.sa.w_gr_lb, 2), unit: "gr/lb", cite: [CITE_AHRI_1060, CITE_ASHRAE_PSYCH] },
      { key: "cool_sa_rh_pct", label: "Cooling leaving supply RH", value: round(cooling.sa.rh_pct, 2), unit: "%", cite: [CITE_AHRI_1060, CITE_ASHRAE_PSYCH] },
      { key: "cool_sa_h_btu_lb", label: "Cooling leaving supply enthalpy", value: round(cooling.sa.h_btu_lb, 2), unit: "Btu/lb", cite: [CITE_AHRI_1060, CITE_ASHRAE_PSYCH] },
      { key: "cool_la_db_f", label: "Cooling leaving exhaust dry-bulb", value: round(cooling.la.db_f, 2), unit: "degF", cite: [CITE_AHRI_1060, CITE_ASHRAE_PSYCH] },
      { key: "cool_la_h_btu_lb", label: "Cooling leaving exhaust enthalpy", value: round(cooling.la.h_btu_lb, 2), unit: "Btu/lb", cite: [CITE_AHRI_1060, CITE_ASHRAE_PSYCH] },
      { key: "cool_err_apparent", label: "Cooling apparent enthalpy recovery ratio", value: round(cooling.err_apparent, 4), unit: "1", cite: [CITE_AHRI_1060] },
      { key: "cool_err_net", label: "Cooling net enthalpy recovery ratio (ERR)", value: round(cooling.err_net, 4), unit: "1", cite: [CITE_AHRI_1060, CITE_ASHRAE_90_1] },
      { key: "cool_sensible_mbh", label: "Cooling recovered sensible load", value: round(cooling.sensible_mbh, 2), unit: "MBH", cite: [CITE_AHRI_1060, CITE_ASHRAE_PSYCH] },
      { key: "cool_latent_mbh", label: "Cooling recovered latent load", value: round(cooling.latent_mbh, 2), unit: "MBH", cite: [CITE_AHRI_1060, CITE_ASHRAE_PSYCH] },
      { key: "cool_total_mbh", label: "Cooling recovered total load", value: round(cooling.total_mbh, 2), unit: "MBH", cite: [CITE_AHRI_1060, CITE_ASHRAE_PSYCH] },
      { key: "cool_total_tons", label: "Cooling recovered load (tons)", value: round(cooling.total_tons, 3), unit: "ton_r", cite: [CITE_AHRI_1060, CITE_ASHRAE_PSYCH] },
      { key: "cool_coil_reduction_pct", label: "Cooling OA enthalpy gap reduction to exhaust inlet", value: cooling.coil_load_reduction_pct === null ? null : round(cooling.coil_load_reduction_pct, 2), unit: "%", cite: [CITE_AHRI_1060] },
    );
  }

  if (heating) {
    values.push(
      { key: "heat_sa_db_f", label: "Heating leaving supply dry-bulb", value: round(heating.sa.db_f, 2), unit: "degF", cite: [CITE_AHRI_1060, CITE_ASHRAE_PSYCH] },
      { key: "heat_sa_w_gr_lb", label: "Heating leaving supply humidity ratio", value: round(heating.sa.w_gr_lb, 2), unit: "gr/lb", cite: [CITE_AHRI_1060, CITE_ASHRAE_PSYCH] },
      { key: "heat_sa_rh_pct", label: "Heating leaving supply RH", value: round(heating.sa.rh_pct, 2), unit: "%", cite: [CITE_AHRI_1060, CITE_ASHRAE_PSYCH] },
      { key: "heat_sa_h_btu_lb", label: "Heating leaving supply enthalpy", value: round(heating.sa.h_btu_lb, 2), unit: "Btu/lb", cite: [CITE_AHRI_1060, CITE_ASHRAE_PSYCH] },
      { key: "heat_la_db_f", label: "Heating leaving exhaust dry-bulb", value: round(heating.la.db_f, 2), unit: "degF", cite: [CITE_AHRI_1060, CITE_ASHRAE_PSYCH] },
      { key: "heat_la_h_btu_lb", label: "Heating leaving exhaust enthalpy", value: round(heating.la.h_btu_lb, 2), unit: "Btu/lb", cite: [CITE_AHRI_1060, CITE_ASHRAE_PSYCH] },
      { key: "heat_err_apparent", label: "Heating apparent enthalpy recovery ratio", value: round(heating.err_apparent, 4), unit: "1", cite: [CITE_AHRI_1060] },
      { key: "heat_err_net", label: "Heating net enthalpy recovery ratio (ERR)", value: round(heating.err_net, 4), unit: "1", cite: [CITE_AHRI_1060, CITE_ASHRAE_90_1] },
      { key: "heat_sensible_mbh", label: "Heating recovered sensible load", value: round(heating.sensible_mbh, 2), unit: "MBH", cite: [CITE_AHRI_1060, CITE_ASHRAE_PSYCH] },
      { key: "heat_latent_mbh", label: "Heating recovered latent load", value: round(heating.latent_mbh, 2), unit: "MBH", cite: [CITE_AHRI_1060, CITE_ASHRAE_PSYCH] },
      { key: "heat_total_mbh", label: "Heating recovered total load", value: round(heating.total_mbh, 2), unit: "MBH", cite: [CITE_AHRI_1060, CITE_ASHRAE_PSYCH] },
      { key: "heat_coil_reduction_pct", label: "Heating OA enthalpy gap reduction to exhaust inlet", value: heating.coil_load_reduction_pct === null ? null : round(heating.coil_load_reduction_pct, 2), unit: "%", cite: [CITE_AHRI_1060] },
    );
  }

  values.push(
    { key: "governing_err", label: "Governing net enthalpy recovery ratio", value: round(codeCheck.governing_err, 4), unit: "1", cite: [CITE_AHRI_1060, CITE_ASHRAE_90_1] },
    { key: "recovery_required", label: "ASHRAE 90.1-2022 §6.5.6.1 recovery required", value: codeCheck.recovery_required, unit: null, cite: [CITE_ASHRAE_90_1] },
    { key: "code_compliance", label: "ASHRAE 90.1-2022 §6.5.6.1 compliance", value: codeCheck.status, unit: null, cite: [CITE_ASHRAE_90_1] },
    { key: "frost_threshold_f", label: "Exhaust frost threshold temperature", value: round(frost.frost_threshold_f, 1), unit: "degF", cite: [CITE_ASHRAE_FROST] },
    { key: "frost_risk", label: "Winter exhaust frost risk", value: frost.frost_risk, unit: null, cite: [CITE_ASHRAE_FROST] },
    { key: "preheat_mbh", label: "Required frost-control preheat capacity", value: round(frost.preheat_mbh, 2), unit: "MBH", cite: [CITE_ASHRAE_FROST] },
    { key: "fan_penalty_kw", label: "Core static airway fan power penalty", value: round(fanBalance.fan_penalty_kw, 3), unit: "kW", cite: [CITE_ASHRAE_FAN] },
    { key: "peak_recovered_kw_th", label: "Peak recovered thermal demand", value: round(fanBalance.peak_recovered_kw_th, 2), unit: "kW", cite: [CITE_AHRI_1060] },
    { key: "recovery_cop", label: "Thermal recovery to fan penalty COP", value: round(fanBalance.recovery_cop, 2), unit: "1", cite: [CITE_AHRI_1060, CITE_ASHRAE_FAN] },
    { key: "status", label: "Overall sizing status", value: status, unit: null, cite: [CITE_ASHRAE_90_1, CITE_AHRI_1060] },
  );

  const steps: CalcStep[] = [
    {
      label: "Site barometric pressure & air density",
      detail: `Elevation ${round(i.elevation_ft, 0)} ft -> P_atm = ${round(barometricPressurePsia, 3)} psia (${round(barometricPressurePa / 1000, 2)} kPa); entering OA density = ${round(primarySeason.oa.rho_da_lb_ft3, 4)} lb_da/ft3 (ratio ${round(primarySeason.oa.rho_da_lb_ft3 / STANDARD_AIR_DENSITY_LB_FT3, 4)} vs 0.075), sensible factor = ${round(primarySeason.sensible_factor_ip, 3)}, total factor = ${round(primarySeason.total_factor_ip, 3)}.`,
      cite: [CITE_ASHRAE_PSYCH],
    },
  ];

  if (cooling) {
    steps.push({
      label: "Cooling design psychrometric recovery",
      detail: `OA ${round(cooling.oa.db_f, 1)} °F DB / ${round(cooling.oa.wb_f, 1)} °F WB (h = ${round(cooling.oa.h_btu_lb, 2)} Btu/lb) -> SA ${round(cooling.sa.db_f, 1)} °F DB / ${round(cooling.sa.w_gr_lb, 1)} gr/lb (h = ${round(cooling.sa.h_btu_lb, 2)} Btu/lb); EA ${round(cooling.ea.db_f, 1)} °F -> LA ${round(cooling.la.db_f, 1)} °F; C_min/C_max = ${round(cooling.mass_flow_ratio_cmin_cmax, 3)}; recovered ${round(cooling.sensible_mbh, 2)} MBH sensible + ${round(cooling.latent_mbh, 2)} MBH latent = ${round(cooling.total_mbh, 2)} MBH (${round(cooling.total_tons, 2)} tons, ${cooling.coil_load_reduction_pct === null ? "n/a" : round(cooling.coil_load_reduction_pct, 1) + "%"} OA enthalpy gap reduction to exhaust inlet); ERR_net = ${round(cooling.err_net * 100, 1)}%.`,
      cite: [CITE_AHRI_1060, CITE_ASHRAE_PSYCH],
    });
  }

  if (heating) {
    steps.push({
      label: "Heating design psychrometric recovery",
      detail: `OA ${round(heating.oa.db_f, 1)} °F DB / ${round(heating.oa.rh_pct, 1)}% RH (h = ${round(heating.oa.h_btu_lb, 2)} Btu/lb) -> SA ${round(heating.sa.db_f, 1)} °F DB / ${round(heating.sa.w_gr_lb, 1)} gr/lb (h = ${round(heating.sa.h_btu_lb, 2)} Btu/lb); EA ${round(heating.ea.db_f, 1)} °F -> LA ${round(heating.la.db_f, 1)} °F; recovered ${round(heating.sensible_mbh, 2)} MBH sensible + ${round(heating.latent_mbh, 2)} MBH latent = ${round(heating.total_mbh, 2)} MBH (${heating.coil_load_reduction_pct === null ? "n/a" : round(heating.coil_load_reduction_pct, 1) + "%"} OA enthalpy gap reduction to exhaust inlet); ERR_net = ${round(heating.err_net * 100, 1)}%.`,
      cite: [CITE_AHRI_1060, CITE_ASHRAE_PSYCH],
    });
  }

  steps.push(
    {
      label: "ASHRAE 90.1-2022 §6.5.6.1 applicability & ERR check",
      detail: codeCheck.evaluated
        ? `CZ ${codeCheck.climate_zone}, ${round(oaFractionPct, 1)}% OA (${codeCheck.oa_band_label}), ${round(supplyCfm, 0)} cfm supply, ${round(i.operating_hours_per_year, 0)} hrs/yr (${codeCheck.table}): threshold = ${codeCheck.threshold_cfm === null ? "NR" : `${codeCheck.threshold_cfm} cfm`} -> recovery ${codeCheck.recovery_required ? "REQUIRED" : "not required"}; governing ${codeCheck.governing_season} ERR_net = ${round(codeCheck.governing_err * 100, 1)}% vs min ${round((codeCheck.required_min_err ?? 0.5) * 100, 1)}% -> ${codeCheck.status}.`
        : `Climate zone omitted; governing ${codeCheck.governing_season} ERR_net = ${round(codeCheck.governing_err * 100, 1)}% (code applicability not evaluated).`,
      cite: [CITE_ASHRAE_90_1],
    },
    {
      label: "Winter frost threshold & preheat control",
      detail: frost.evaluated
        ? `Exhaust leaving DB ${round(frost.la_db_f ?? 0, 1)} °F vs threshold ${round(frost.frost_threshold_f, 1)} °F (EA DP ${round(frost.ea_dp_f ?? 0, 1)} °F): ${frost.frost_risk ? `FROST RISK — lift OA to ${round(frost.frost_free_oa_db_f ?? 0, 1)} °F (${round(frost.preheat_mbh, 2)} MBH preheat)` : "no frost risk at design condition"}.`
        : "Heating season not evaluated.",
      cite: [CITE_ASHRAE_FROST],
    },
    {
      label: "Core airway static fan penalty vs peak recovery",
      detail: `OA ${round(i.oa_cfm, 0)} cfm @ ${round(i.oa_pd_inwg, 2)} in. w.g. (${round(oaFanPenaltyKw, 3)} kW) + EA ${round(eaCfm, 0)} cfm @ ${round(i.ea_pd_inwg, 2)} in. w.g. (${round(eaFanPenaltyKw, 3)} kW) = ${round(fanPenaltyKw, 3)} kW fan penalty vs ${round(peakRecoveredKwTh, 2)} kW_th (${round(peakRecoveredTons, 2)} tons) peak recovered -> recovery COP = ${round(recoveryCop, 1)}.`,
      cite: [CITE_ASHRAE_FAN],
    },
  );

  const issues: CalcIssue[] = [];
  for (const s of [cooling, heating]) {
    if (s && (s.coil_load_reduction_pct === null || s.coil_load_reduction_pct < 0 || s.err_apparent > 1 || s.total_mbh < 0)) {
      issues.push({
        severity: "warning",
        message: `Check ${s.season} bypass and controls. Recovery can oppose the design load or cross the exhaust inlet enthalpy. The outdoor-air comparison does not establish coil or room savings.`,
        cite: [CITE_ASHRAE_PSYCH],
      });
    }
  }
  if (codeCheck.status === "FAIL") {
    issues.push({
      severity: "error",
      message: `ASHRAE 90.1-2022 §6.5.6.1.2.1 failure: governing ${codeCheck.governing_season} net ERR (${round(codeCheck.governing_err * 100, 1)}%) is below required ${round((codeCheck.required_min_err ?? 0.5) * 100, 1)}% for CZ ${codeCheck.climate_zone} (${codeCheck.table}, ${round(supplyCfm, 0)} cfm >= ${codeCheck.threshold_cfm} cfm).`,
      cite: [CITE_ASHRAE_90_1],
    });
  }
  if (frost.frost_risk) {
    issues.push({
      severity: "warning",
      message: `Winter frost risk: exhaust leaving air (${round(frost.la_db_f ?? 0, 1)} °F) falls below ${round(frost.frost_threshold_f, 1)} °F frost threshold; provide ${round(frost.preheat_mbh, 2)} MBH OA preheat (to ${round(frost.frost_free_oa_db_f ?? 0, 1)} °F) or active frost control (${frost.mitigation_options[0]}).`,
      cite: [CITE_ASHRAE_FROST],
    });
  }
  if (i.eatr_pct > 5) {
    issues.push({
      severity: "warning",
      message: `EATR (${round(i.eatr_pct, 1)}%) exceeds 5%; verify ASHRAE 62.1 exhaust air class separation and purge sector sizing.`,
      cite: [CITE_AHRI_1060],
    });
  }
  if (primarySeason.mass_flow_ratio_cmin_cmax < 0.75) {
    issues.push({
      severity: "warning",
      message: `Significant airflow imbalance (C_min/C_max = ${round(primarySeason.mass_flow_ratio_cmin_cmax, 2)}); supply recovery effectiveness is limited by the lower mass-flow airstream.`,
      cite: [CITE_AHRI_1060],
    });
  }

  return { values, steps, issues, detail };
}

export const ervPsychrometricSizingCalc = defineCalc({
  id: ERV_PSYCHROMETRIC_SIZING_CALC_ID,
  version: ERV_PSYCHROMETRIC_SIZING_VERSION,
  domain: "mechanical",
  title: "ERV/HRV psychrometric sizing, ASHRAE 90.1 effectiveness & frost control",
  summary:
    "Sizes and checks an energy recovery ventilator (enthalpy wheel, enthalpy core, sensible plate, heat pipe, or runaround loop) per ASHRAE Fundamentals Ch. 1, AHRI 1060, ASHRAE 90.1-2022 §6.5.6.1, and ASHRAE HVAC Systems & Equipment Ch. 26: altitude-corrected psychrometrics, unbalanced flow, EATR/OACF, cooling and heating recovery loads, code ERR check, winter frost/preheat threshold, and core static fan penalty.",
  codeFamily: null,
  needsModel: false,
  input: ervPsychrometricSizingInputSchema,
  example: {
    mark: "ERV-1",
    device_type: "enthalpy_wheel",
    oa_cfm: 3000,
    ea_cfm: 3000,
    supply_cfm: 3000,
    elevation_ft: 0,
    sensible_effectiveness: 0.75,
    latent_effectiveness: 0.7,
    eatr_pct: 0,
    oacf: 1,
    climate_zone: "4A",
    operating_hours_per_year: 3500,
    cooling: { oa_db_f: 95, oa_wb_f: 75, ea_db_f: 75, ea_rh_pct: 50 },
    heating: { oa_db_f: 15, oa_rh_pct: 70, ea_db_f: 70, ea_rh_pct: 35 },
    oa_pd_inwg: 0.75,
    ea_pd_inwg: 0.75,
    fan_efficiency: 0.65,
    motor_efficiency: 0.9,
  },
  references: ERV_PSYCHROMETRIC_REFERENCES,
  run: (args) => runErvPsychrometricSizing(args),
});
