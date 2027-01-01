// SPDX-License-Identifier: Apache-2.0
/**
 * `mech.chilled_beam_sizing`: ASHRAE Chilled Beam Application Guide / REHVA
 * Guidebook No. 5 active and passive chilled beam cooling/heating sizing,
 * induced air balance, primary air (DOAS) latent balance, and dew-point
 * condensation safety margin.
 *
 * Uses ASHRAE Handbook—Fundamentals Ch. 1 moist-air psychrometrics
 * (`psychrometricState` and ISA `barometricPressureAtElevationPa`) for exact
 * room dew point, humidity ratios, and altitude-corrected sensible (`1.08`)
 * and latent (`0.68` per gr/lb, `4.84 × 1000` basis) air factors.
 */

import { defineCalc, methodCite, round, type CalcIssue, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { STANDARD_BAROMETRIC_PRESSURE_PA } from "@permitzip/bim-kernel";
import { convert } from "@permitzip/bim-units";
import { z } from "zod";
import { barometricPressureAtElevationPa, psychrometricState, type PsychrometricState } from "../psychrometrics/engine";
import { CHILLED_BEAM_REFERENCES } from "./references";

export const CHILLED_BEAM_CALC_ID = "mech.chilled_beam_sizing" as const;

/** Exact conversion from lb_w/lb_da (or kg_w/kg_da) to grains of moisture per lb dry air. */
export const GRAINS_PER_LB = 7000;

/** Standard sea-level sensible air factor, Btu/(h·cfm·°F) = 60 × 0.075 × 0.24. */
export const STD_SENSIBLE_AIR_FACTOR = 1.08;

/** Standard sea-level latent air factor per grain/lb, Btu/(h·cfm·(gr/lb)). */
export const STD_LATENT_AIR_FACTOR_GR = 0.68;

/** Standard sea-level latent air factor per 10^-3 lb/lb (4.84 × 1000 = 4840 basis). */
export const STD_LATENT_AIR_FACTOR_KLB = 4.84;

/** Standard water heat transfer factor, Btu/(h·gpm·°F) ≈ 500. */
export const WATER_HEAT_FACTOR = 500;

/** Standard catalog reference mean water-to-room temperature difference, °F. */
export const REFERENCE_COOLING_DT_F = 15;

/** Standard catalog reference mean water-to-room heating temperature difference, °F. */
export const REFERENCE_HEATING_DT_F = 30;

/** Default active beam sensible cooling rating at ΔT_mean = 15 °F, Btu/(h·ft). */
export const DEFAULT_ACTIVE_RATING_BTUH_PER_FT = 220;

/** Default passive beam sensible cooling rating at ΔT_mean = 15 °F, Btu/(h·ft). */
export const DEFAULT_PASSIVE_RATING_BTUH_PER_FT = 120;

/** Default active beam sensible heating rating at ΔT_mean = 30 °F, Btu/(h·ft). */
export const DEFAULT_ACTIVE_HEATING_RATING_BTUH_PER_FT = 300;

/** Default passive beam sensible heating rating at ΔT_mean = 30 °F, Btu/(h·ft). */
export const DEFAULT_PASSIVE_HEATING_RATING_BTUH_PER_FT = 180;

/** Default nominal natural-convection plume airflow for a passive chilled beam at ΔT_mean = 15 °F, cfm/ft. */
export const PASSIVE_PLUME_CFM_PER_FT_REF = 25;

/** Minimum comfortable beam discharge dry-bulb temperature before cold-air dumping risk, °F. */
export const MIN_COMFORT_DISCHARGE_DB_F = 60;

/** Recommended per-beam chilled-water flow bounds for turbulent heat transfer and valve authority, gpm. */
export const MIN_BEAM_CHW_GPM = 0.5;
export const MAX_BEAM_CHW_GPM = 1.5;

/** Active beam nozzle static pressure advisories, in. w.g. */
export const MIN_NOZZLE_STATIC_IN_WG = 0.2;
export const MAX_NOZZLE_STATIC_IN_WG = 1.0;

/** Recommended maximum heating entering water temperature to limit overhead thermal stratification, °F. */
export const MAX_RECOMMENDED_HEATING_EWT_F = 120;

export const CHILLED_BEAM_INPUTS_NOTE =
  "Synthetic or project-supplied space loads, DOAS supply state, hydronic water temperatures, and beam linear capacity ratings. Verify catalog coil capacity at actual nozzle static pressure, water flow rate, and ceiling geometry before construction.";

export const CHILLED_BEAM_SCOPE_NOTE =
  "Covers steady-state room psychrometrics, DOAS latent balance, condensation margin, sensible split, induced air discharge temperature, hydronic flow, and beam count. Excludes transient start-up/unoccupied purge controls, acoustic NC rating curves, room throw/ADPI CFD, and condensate pan/sensor interlocks.";

export type ChilledBeamMode = "active" | "passive";
export type ChilledBeamCondensationRisk = "safe" | "below_margin" | "condensing";
export type ChilledBeamStatus = "PASS" | "FAIL";

export const chilledBeamInputSchema = z
  .object({
    mark: z.string().trim().min(1).max(120).optional().describe("Optional zone or chilled beam schedule mark (e.g. ACB-1, PCB-1)."),
    mode: z.enum(["active", "passive"]).describe("Chilled beam type: active (primary air induction + chilled-water coil) or passive (buoyancy-driven chilled-water coil)."),
    room_db_f: z.number().min(40).max(120).describe("Room design dry-bulb temperature, °F (e.g. 75)."),
    room_rh_pct: z.number().gt(0).max(100).describe("Room design relative humidity, % (e.g. 50)."),
    elevation_ft: z.number().min(-1500).max(15_000).default(0).describe("Site elevation above sea level, ft (default 0)."),
    space_sensible_btuh: z.number().positive().max(10_000_000).describe("Space design sensible cooling load, Btu/h (> 0)."),
    space_latent_btuh: z.number().min(0).max(10_000_000).describe("Space design latent cooling load, Btu/h (>= 0)."),
    primary_air_cfm: z.number().min(0).max(500_000).optional().describe("Primary (DOAS) supply airflow, cfm. Required (> 0) for active beams; optional ventilation/latent check for passive beams."),
    primary_air_db_f: z.number().min(35).max(100).optional().describe("Primary (DOAS) supply dry-bulb temperature, °F (required when primary_air_cfm > 0)."),
    primary_air_dp_f: z.number().min(-20).max(95).optional().describe("Primary (DOAS) supply dew-point temperature, °F (give one of dp, wb, or w_gr_lb when primary_air_cfm > 0)."),
    primary_air_wb_f: z.number().min(20).max(95).optional().describe("Primary (DOAS) supply wet-bulb temperature, °F (give one of dp, wb, or w_gr_lb when primary_air_cfm > 0)."),
    primary_air_w_gr_lb: z.number().min(0).max(300).optional().describe("Primary (DOAS) supply humidity ratio, gr/lb dry air (give one of dp, wb, or w_gr_lb when primary_air_cfm > 0)."),
    induction_ratio: z.number().min(0).max(12).optional().describe("Active beam induction ratio (induced room cfm / primary air cfm; typical 3.0-5.0 for active, 0 for passive)."),
    nozzle_static_in_wg: z.number().min(0).max(5).optional().describe("Active beam primary air plenum/nozzle static pressure, in. w.g. (typical 0.3-0.8; warn > 1.0)."),
    ewt_f: z.number().min(35).max(85).describe("Chilled-water entering water temperature (EWT), °F (must exceed room dew point + safety margin)."),
    water_delta_t_f: z.number().positive().max(25).default(4).describe("Chilled-water temperature rise (LWT - EWT), °F (typical 4-6 °F; default 4)."),
    min_condensation_margin_f: z.number().min(0).max(20).default(2).describe("Minimum required condensation safety margin (EWT - room dew point), °F (default 2.0 per ASHRAE/REHVA)."),
    beam_rated_sensible_btuh_per_ft: z.number().positive().max(2000).optional().describe("Catalog sensible cooling rating per linear foot at ΔT_mean = 15 °F (default 220 active, 120 passive)."),
    beam_length_ft: z.number().positive().max(30).default(8).describe("Active/passive coil length per chilled beam, ft (e.g. 6 or 8; default 8)."),
    beam_count: z.number().int().min(1).max(500).optional().describe("Provided number of chilled beams. Omit to auto-size to required_beam_count; pass to verify utilization."),
    space_heating_btuh: z.number().min(0).max(10_000_000).optional().describe("Optional space sensible heating load for 4-pipe or changeover heating verification, Btu/h."),
    heating_ewt_f: z.number().min(75).max(180).optional().describe("Optional heating entering water temperature, °F (default 110; ASHRAE/REHVA recommends <= 120 °F)."),
    heating_water_delta_t_f: z.number().positive().max(40).optional().describe("Optional heating water temperature drop, °F (default 15)."),
    heating_room_db_f: z.number().min(50).max(85).optional().describe("Optional winter room design dry-bulb temperature, °F (default 70)."),
    beam_rated_heating_btuh_per_ft: z.number().positive().max(3000).optional().describe("Optional catalog sensible heating rating per ft at ΔT_mean = 30 °F (default 300 active, 180 passive)."),
  })
  .strict()
  .superRefine((v, ctx) => {
    const primaryCfm = v.primary_air_cfm ?? 0;
    if (v.mode === "active" && primaryCfm <= 0) {
      ctx.addIssue({
        code: "custom",
        path: ["primary_air_cfm"],
        message: "Active chilled beams require primary_air_cfm > 0.",
      });
    }
    if (v.mode === "passive" && v.induction_ratio !== undefined && v.induction_ratio > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["induction_ratio"],
        message: "Passive chilled beams are buoyancy-driven and must have induction_ratio = 0 (or omit it).",
      });
    }
    if (v.mode === "active" && v.induction_ratio !== undefined && v.induction_ratio <= 0) {
      ctx.addIssue({
        code: "custom",
        path: ["induction_ratio"],
        message: "Active chilled beams require induction_ratio > 0 (typical 3.0 to 5.0).",
      });
    }
    if (v.mode === "passive" && v.nozzle_static_in_wg !== undefined && v.nozzle_static_in_wg > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["nozzle_static_in_wg"],
        message: "Passive chilled beams have no primary-air induction nozzles; omit nozzle_static_in_wg or set it to 0.",
      });
    }

    const moistureGiven = [v.primary_air_dp_f, v.primary_air_wb_f, v.primary_air_w_gr_lb].filter((x) => x !== undefined).length;
    if (primaryCfm > 0) {
      if (v.primary_air_db_f === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["primary_air_db_f"],
          message: "Give primary_air_db_f whenever primary_air_cfm > 0.",
        });
      }
      if (moistureGiven !== 1) {
        ctx.addIssue({
          code: "custom",
          path: ["primary_air_dp_f"],
          message: "Give exactly one primary air moisture input (primary_air_dp_f, primary_air_wb_f, or primary_air_w_gr_lb) when primary_air_cfm > 0.",
        });
      }
      if (v.primary_air_db_f !== undefined) {
        if (v.primary_air_dp_f !== undefined && v.primary_air_dp_f > v.primary_air_db_f + 1e-6) {
          ctx.addIssue({
            code: "custom",
            path: ["primary_air_dp_f"],
            message: "primary_air_dp_f cannot exceed primary_air_db_f.",
          });
        }
        if (v.primary_air_wb_f !== undefined && v.primary_air_wb_f > v.primary_air_db_f + 1e-6) {
          ctx.addIssue({
            code: "custom",
            path: ["primary_air_wb_f"],
            message: "primary_air_wb_f cannot exceed primary_air_db_f.",
          });
        }
      }
    } else if (moistureGiven > 1) {
      ctx.addIssue({
        code: "custom",
        path: ["primary_air_dp_f"],
        message: "Give at most one primary air moisture property.",
      });
    }
  });

export type ChilledBeamInput = z.input<typeof chilledBeamInputSchema>;
export type ParsedChilledBeamInput = z.output<typeof chilledBeamInputSchema>;

export interface ChilledBeamHeatingResult {
  readonly spaceHeatingBtuh: number;
  readonly heatingRoomDbF: number;
  readonly heatingEwtF: number;
  readonly heatingLwtF: number;
  readonly heatingMwtF: number;
  readonly heatingWaterDeltaTF: number;
  readonly dtHeatingWaterRoomF: number;
  readonly ratedHeatingBtuhPerFt: number;
  readonly effectiveHeatingBtuhPerFt: number;
  readonly installedHeatingCapacityBtuh: number;
  readonly heatingUtilizationPct: number | null;
  readonly heatingHwGpm: number;
  readonly heatingBeamGpm: number;
  readonly heatingPass: boolean;
  readonly stratificationWarning: boolean;
}

export interface ChilledBeamResult {
  readonly mark: string | null;
  readonly mode: ChilledBeamMode;
  readonly status: ChilledBeamStatus;
  readonly elevationFt: number;
  readonly barometricPressurePa: number;
  readonly altitudeFactor: number;
  readonly sensibleFactorIp: number;
  readonly latentFactorGrIp: number;
  readonly latentFactorKlbIp: number;
  // Room & DOAS psychrometrics
  readonly roomDbF: number;
  readonly roomRhPct: number;
  readonly roomWbF: number;
  readonly roomDpF: number;
  readonly wRoomGrLb: number;
  readonly primaryAirCfm: number;
  readonly primaryAirDbF: number | null;
  readonly primaryAirDpF: number | null;
  readonly primaryAirWbF: number | null;
  readonly wPaGrLb: number | null;
  // Latent balance & resulting dew point
  readonly spaceLatentBtuh: number;
  readonly qLatentPaBtuh: number;
  readonly latentSurplusBtuh: number;
  readonly latentBalancePass: boolean;
  readonly resultingRoomWGrLb: number | null;
  readonly resultingRoomDpF: number | null;
  readonly resultingRoomRhPct: number | null;
  readonly secondaryCondensationRisk: boolean;
  // Condensation margin
  readonly ewtF: number;
  readonly minCondensationMarginF: number;
  readonly condensationMarginF: number;
  readonly condensationRisk: ChilledBeamCondensationRisk;
  readonly condensationPass: boolean;
  // Sensible split & induced air balance
  readonly spaceSensibleBtuh: number;
  readonly qSensiblePaBtuh: number;
  readonly qCoilReqBtuh: number;
  readonly inductionRatio: number;
  readonly inducedAirCfm: number;
  readonly totalSupplyCfm: number;
  readonly dischargeDbF: number | null;
  readonly dischargeComfortOk: boolean;
  readonly nozzleStaticInWg: number | null;
  // Hydronic & beam sizing
  readonly waterDeltaTF: number;
  readonly lwtF: number;
  readonly mwtF: number;
  readonly dtRoomWaterF: number;
  readonly ratedSensibleBtuhPerFt: number;
  readonly effectiveSensibleBtuhPerFt: number;
  readonly requiredBeamFt: number;
  readonly beamLengthFt: number;
  readonly requiredBeamCount: number;
  readonly providedBeamCount: number;
  readonly beamCountAutoSized: boolean;
  readonly providedBeamFt: number;
  readonly installedCoilCapacityBtuh: number;
  readonly beamUtilizationPct: number | null;
  readonly beamSizingPass: boolean;
  readonly totalChwGpm: number;
  readonly beamChwGpm: number;
  // Optional heating
  readonly heating: ChilledBeamHeatingResult | null;
  readonly failedChecks: readonly string[];
  readonly advisories: readonly string[];
}

function fToC(f: number): number {
  return convert(f, "degF", "degC");
}

function cToF(c: number): number {
  return convert(c, "degC", "degF");
}

function solvePrimaryAirState(input: ParsedChilledBeamInput, elevationM: number): PsychrometricState | null {
  const cfm = input.primary_air_cfm ?? 0;
  if (cfm <= 0 || input.primary_air_db_f === undefined) return null;
  const dryBulbC = fToC(input.primary_air_db_f);
  if (input.primary_air_dp_f !== undefined) {
    return psychrometricState({ dryBulbC, dewPointC: fToC(input.primary_air_dp_f), elevationM });
  }
  if (input.primary_air_wb_f !== undefined) {
    return psychrometricState({ dryBulbC, wetBulbC: fToC(input.primary_air_wb_f), elevationM });
  }
  if (input.primary_air_w_gr_lb !== undefined) {
    return psychrometricState({ dryBulbC, humidityRatioKgPerKg: input.primary_air_w_gr_lb / GRAINS_PER_LB, elevationM });
  }
  return null;
}

/** Pure deterministic ASHRAE/REHVA chilled beam engineering evaluator. */
export function evaluateChilledBeamSizing(raw: ChilledBeamInput): ChilledBeamResult {
  const input = chilledBeamInputSchema.parse(raw);
  const elevationM = convert(input.elevation_ft, "ft", "m");
  const barometricPressurePa = barometricPressureAtElevationPa(elevationM);
  const altitudeFactor = barometricPressurePa / STANDARD_BAROMETRIC_PRESSURE_PA;
  const sensibleFactorIp = STD_SENSIBLE_AIR_FACTOR * altitudeFactor;
  const latentFactorGrIp = STD_LATENT_AIR_FACTOR_GR * altitudeFactor;
  const latentFactorKlbIp = STD_LATENT_AIR_FACTOR_KLB * altitudeFactor;

  const roomState = psychrometricState({
    dryBulbC: fToC(input.room_db_f),
    relativeHumidity: input.room_rh_pct / 100,
    elevationM,
  });
  const roomDpF = cToF(roomState.dewPointC);
  const roomWbF = cToF(roomState.wetBulbC);
  const wRoomGrLb = roomState.humidityRatioKgPerKg * GRAINS_PER_LB;

  const primaryAirCfm = input.primary_air_cfm ?? 0;
  const paState = solvePrimaryAirState(input, elevationM);
  const primaryAirDbF = paState ? cToF(paState.dryBulbC) : null;
  const primaryAirDpF = paState ? cToF(paState.dewPointC) : null;
  const primaryAirWbF = paState ? cToF(paState.wetBulbC) : null;
  const wPaGrLb = paState ? paState.humidityRatioKgPerKg * GRAINS_PER_LB : null;

  // Latent removal capacity of primary air (DOAS)
  const qLatentPaBtuh = primaryAirCfm > 0 && wPaGrLb !== null ? latentFactorGrIp * primaryAirCfm * (wRoomGrLb - wPaGrLb) : 0;
  const latentSurplusBtuh = qLatentPaBtuh - input.space_latent_btuh;
  const latentBalancePass = latentSurplusBtuh >= -1e-6;

  // Steady-state resulting room dew point & RH under the space latent load
  let resultingRoomWGrLb: number | null = null;
  let resultingRoomDpF: number | null = null;
  let resultingRoomRhPct: number | null = null;
  if (primaryAirCfm > 0 && wPaGrLb !== null) {
    resultingRoomWGrLb = wPaGrLb + input.space_latent_btuh / (latentFactorGrIp * primaryAirCfm);
    const satState = psychrometricState({ dryBulbC: fToC(input.room_db_f), relativeHumidity: 1, elevationM });
    const wSatGrLb = satState.humidityRatioKgPerKg * GRAINS_PER_LB;
    const clampedWKgPerKg = Math.min(resultingRoomWGrLb, wSatGrLb) / GRAINS_PER_LB;
    const resState = psychrometricState({
      dryBulbC: fToC(input.room_db_f),
      humidityRatioKgPerKg: Math.max(0, clampedWKgPerKg),
      elevationM,
    });
    resultingRoomDpF = cToF(resState.dewPointC);
    resultingRoomRhPct = resState.relativeHumidity * 100;
  } else if (input.space_latent_btuh > 0) {
    // Zero DOAS airflow with non-zero space latent load -> moisture accumulates toward saturation.
    const satState = psychrometricState({ dryBulbC: fToC(input.room_db_f), relativeHumidity: 1, elevationM });
    resultingRoomWGrLb = satState.humidityRatioKgPerKg * GRAINS_PER_LB;
    resultingRoomDpF = input.room_db_f;
    resultingRoomRhPct = 100;
  } else {
    resultingRoomWGrLb = wRoomGrLb;
    resultingRoomDpF = roomDpF;
    resultingRoomRhPct = input.room_rh_pct;
  }

  // Condensation safety margin check against nominal room dew point
  const condensationMarginF = input.ewt_f - roomDpF;
  const condensationRisk: ChilledBeamCondensationRisk =
    condensationMarginF <= 0 ? "condensing" : condensationMarginF < input.min_condensation_margin_f - 1e-6 ? "below_margin" : "safe";
  const condensationPass = condensationRisk === "safe";

  // Secondary condensation risk if latent deficit drives resulting room dew point above EWT - margin
  const secondaryCondensationRisk =
    !latentBalancePass && resultingRoomDpF !== null && input.ewt_f - resultingRoomDpF < input.min_condensation_margin_f - 1e-6;

  // Sensible heat split
  const qSensiblePaBtuh = primaryAirCfm > 0 && primaryAirDbF !== null ? sensibleFactorIp * primaryAirCfm * (input.room_db_f - primaryAirDbF) : 0;
  const qCoilReqBtuh = Math.max(0, input.space_sensible_btuh - qSensiblePaBtuh);

  // Hydronic coil temperature and linear rating
  const lwtF = input.ewt_f + input.water_delta_t_f;
  const mwtF = (input.ewt_f + lwtF) / 2;
  const dtRoomWaterF = input.room_db_f - mwtF;
  const ratedSensibleBtuhPerFt =
    input.beam_rated_sensible_btuh_per_ft ?? (input.mode === "active" ? DEFAULT_ACTIVE_RATING_BTUH_PER_FT : DEFAULT_PASSIVE_RATING_BTUH_PER_FT);
  const effectiveSensibleBtuhPerFt = dtRoomWaterF > 0 ? ratedSensibleBtuhPerFt * (dtRoomWaterF / REFERENCE_COOLING_DT_F) : 0;

  // Beam sizing
  const requiredBeamFt = qCoilReqBtuh > 0 ? (effectiveSensibleBtuhPerFt > 0 ? qCoilReqBtuh / effectiveSensibleBtuhPerFt : Infinity) : 0;
  const requiredBeamCount = qCoilReqBtuh > 0 ? (Number.isFinite(requiredBeamFt) ? Math.ceil(requiredBeamFt / input.beam_length_ft) : 0) : 0;
  const beamCountAutoSized = input.beam_count === undefined;
  const providedBeamCount =
    input.beam_count !== undefined
      ? input.beam_count
      : requiredBeamCount > 0
        ? requiredBeamCount
        : input.mode === "active"
          ? 1
          : 0;
  const providedBeamFt = providedBeamCount * input.beam_length_ft;
  const installedCoilCapacityBtuh = providedBeamFt * effectiveSensibleBtuhPerFt;
  const beamUtilizationPct =
    qCoilReqBtuh <= 0
      ? 0
      : installedCoilCapacityBtuh > 0
        ? (qCoilReqBtuh / installedCoilCapacityBtuh) * 100
        : null;
  const beamSizingPass =
    qCoilReqBtuh <= 0 || (dtRoomWaterF > 0 && Number.isFinite(requiredBeamFt) && installedCoilCapacityBtuh + 1e-6 >= qCoilReqBtuh);

  // Hydronic chilled-water flow
  const totalChwGpm = qCoilReqBtuh > 0 ? qCoilReqBtuh / (WATER_HEAT_FACTOR * input.water_delta_t_f) : 0;
  const beamChwGpm = providedBeamCount > 0 ? totalChwGpm / providedBeamCount : 0;

  // Induced air balance & mixed discharge air temperature
  const inductionRatio = input.mode === "active" ? (input.induction_ratio ?? 4.0) : 0;
  const inducedAirCfm = input.mode === "active" ? primaryAirCfm * inductionRatio : 0;
  const totalSupplyCfm = input.mode === "active" ? primaryAirCfm * (1 + inductionRatio) : 0;

  let dischargeDbF: number | null = null;
  if (input.mode === "active" && totalSupplyCfm > 0) {
    // Energy balance across primary air + induced room air cooled by the beam coil:
    // T_dis = T_room - (Q_sens_pa + Q_coil_req) / (C_sens * total_supply_cfm)
    dischargeDbF = input.room_db_f - (qSensiblePaBtuh + qCoilReqBtuh) / (sensibleFactorIp * totalSupplyCfm);
  } else if (input.mode === "passive" && providedBeamFt > 0 && qCoilReqBtuh > 0 && dtRoomWaterF > 0) {
    // REHVA Guidebook No. 5 natural-convection plume estimate (25 cfm/ft at ΔT_mean = 15 °F, scaling as sqrt(ΔT/15))
    const plumeCfm = providedBeamFt * PASSIVE_PLUME_CFM_PER_FT_REF * Math.sqrt(dtRoomWaterF / REFERENCE_COOLING_DT_F);
    const rawPlumeDbF = input.room_db_f - qCoilReqBtuh / (sensibleFactorIp * plumeCfm);
    dischargeDbF = Math.max(mwtF, rawPlumeDbF);
  } else if (input.mode === "passive" && qCoilReqBtuh === 0) {
    dischargeDbF = input.room_db_f;
  }
  const dischargeComfortOk = dischargeDbF === null || dischargeDbF >= MIN_COMFORT_DISCHARGE_DB_F - 1e-6;

  // Optional 4-pipe / changeover heating check
  let heating: ChilledBeamHeatingResult | null = null;
  if (input.space_heating_btuh !== undefined && input.space_heating_btuh > 0) {
    const heatingRoomDbF = input.heating_room_db_f ?? 70;
    const heatingEwtF = input.heating_ewt_f ?? 110;
    const heatingWaterDeltaTF = input.heating_water_delta_t_f ?? 15;
    const heatingLwtF = heatingEwtF - heatingWaterDeltaTF;
    const heatingMwtF = (heatingEwtF + heatingLwtF) / 2;
    const dtHeatingWaterRoomF = heatingMwtF - heatingRoomDbF;
    const ratedHeatingBtuhPerFt =
      input.beam_rated_heating_btuh_per_ft ??
      (input.mode === "active" ? DEFAULT_ACTIVE_HEATING_RATING_BTUH_PER_FT : DEFAULT_PASSIVE_HEATING_RATING_BTUH_PER_FT);
    const effectiveHeatingBtuhPerFt = dtHeatingWaterRoomF > 0 ? ratedHeatingBtuhPerFt * (dtHeatingWaterRoomF / REFERENCE_HEATING_DT_F) : 0;
    const installedHeatingCapacityBtuh = providedBeamFt * effectiveHeatingBtuhPerFt;
    const heatingUtilizationPct = installedHeatingCapacityBtuh > 0 ? (input.space_heating_btuh / installedHeatingCapacityBtuh) * 100 : null;
    const heatingHwGpm = input.space_heating_btuh / (WATER_HEAT_FACTOR * heatingWaterDeltaTF);
    const heatingBeamGpm = providedBeamCount > 0 ? heatingHwGpm / providedBeamCount : 0;
    const heatingPass = dtHeatingWaterRoomF > 0 && installedHeatingCapacityBtuh + 1e-6 >= input.space_heating_btuh;
    const stratificationWarning = heatingEwtF > MAX_RECOMMENDED_HEATING_EWT_F;
    heating = {
      spaceHeatingBtuh: input.space_heating_btuh,
      heatingRoomDbF,
      heatingEwtF,
      heatingLwtF,
      heatingMwtF,
      heatingWaterDeltaTF,
      dtHeatingWaterRoomF,
      ratedHeatingBtuhPerFt,
      effectiveHeatingBtuhPerFt,
      installedHeatingCapacityBtuh,
      heatingUtilizationPct,
      heatingHwGpm,
      heatingBeamGpm,
      heatingPass,
      stratificationWarning,
    };
  }

  const failedChecks: string[] = [];
  if (!condensationPass) {
    failedChecks.push(
      condensationRisk === "condensing"
        ? `Condensation risk (EWT ${round(input.ewt_f, 2)} °F <= room dew point ${round(roomDpF, 2)} °F)`
        : `Condensation margin ${round(condensationMarginF, 2)} °F < required ${round(input.min_condensation_margin_f, 2)} °F`,
    );
  }
  if (!latentBalancePass) {
    failedChecks.push(
      `DOAS latent capacity deficit (${round(qLatentPaBtuh, 0)} Btu/h < ${round(input.space_latent_btuh, 0)} Btu/h space latent load)`,
    );
  }
  if (!beamSizingPass) {
    failedChecks.push(
      dtRoomWaterF <= 0
        ? `Mean water temp ${round(mwtF, 2)} °F >= room dry bulb ${round(input.room_db_f, 2)} °F`
        : `Beam coil capacity shortfall (${round(installedCoilCapacityBtuh, 0)} Btu/h < ${round(qCoilReqBtuh, 0)} Btu/h required)`,
    );
  }
  if (heating && !heating.heatingPass) {
    failedChecks.push(
      `Heating coil capacity shortfall (${round(heating.installedHeatingCapacityBtuh, 0)} Btu/h < ${round(heating.spaceHeatingBtuh, 0)} Btu/h required)`,
    );
  }

  const advisories: string[] = [];
  if (!dischargeComfortOk && dischargeDbF !== null) {
    advisories.push(
      `Beam discharge air temperature ${round(dischargeDbF, 1)} °F is below ${MIN_COMFORT_DISCHARGE_DB_F} °F comfort guideline; risk of cold-air dumping into occupied zone.`,
    );
  }
  if (qCoilReqBtuh > 0 && providedBeamCount > 0 && beamChwGpm < MIN_BEAM_CHW_GPM) {
    advisories.push(
      `Per-beam chilled-water flow ${round(beamChwGpm, 2)} gpm is below ${MIN_BEAM_CHW_GPM} gpm; risk of laminar tube flow and poor control valve authority.`,
    );
  }
  if (beamChwGpm > MAX_BEAM_CHW_GPM) {
    advisories.push(
      `Per-beam chilled-water flow ${round(beamChwGpm, 2)} gpm exceeds ${MAX_BEAM_CHW_GPM} gpm; verify coil tube velocity and hydraulic head.`,
    );
  }
  if (input.nozzle_static_in_wg !== undefined && input.nozzle_static_in_wg > MAX_NOZZLE_STATIC_IN_WG) {
    advisories.push(
      `Nozzle static ${round(input.nozzle_static_in_wg, 2)} in. w.g. exceeds ${MAX_NOZZLE_STATIC_IN_WG} in. w.g.; expect elevated acoustic NC and primary fan energy penalty.`,
    );
  }
  if (input.mode === "active" && input.nozzle_static_in_wg !== undefined && input.nozzle_static_in_wg < MIN_NOZZLE_STATIC_IN_WG) {
    advisories.push(
      `Nozzle static ${round(input.nozzle_static_in_wg, 2)} in. w.g. is below ${MIN_NOZZLE_STATIC_IN_WG} in. w.g.; induction ratio and throw may fall below catalog rating.`,
    );
  }
  if (heating?.stratificationWarning) {
    advisories.push(
      `Heating EWT ${round(heating.heatingEwtF, 1)} °F exceeds ${MAX_RECOMMENDED_HEATING_EWT_F} °F; risk of warm-air stratification at ceiling.`,
    );
  }

  return {
    mark: input.mark ?? null,
    mode: input.mode,
    status: failedChecks.length === 0 ? "PASS" : "FAIL",
    elevationFt: input.elevation_ft,
    barometricPressurePa,
    altitudeFactor,
    sensibleFactorIp,
    latentFactorGrIp,
    latentFactorKlbIp,
    roomDbF: input.room_db_f,
    roomRhPct: input.room_rh_pct,
    roomWbF,
    roomDpF,
    wRoomGrLb,
    primaryAirCfm,
    primaryAirDbF,
    primaryAirDpF,
    primaryAirWbF,
    wPaGrLb,
    spaceLatentBtuh: input.space_latent_btuh,
    qLatentPaBtuh,
    latentSurplusBtuh,
    latentBalancePass,
    resultingRoomWGrLb,
    resultingRoomDpF,
    resultingRoomRhPct,
    secondaryCondensationRisk,
    ewtF: input.ewt_f,
    minCondensationMarginF: input.min_condensation_margin_f,
    condensationMarginF,
    condensationRisk,
    condensationPass,
    spaceSensibleBtuh: input.space_sensible_btuh,
    qSensiblePaBtuh,
    qCoilReqBtuh,
    inductionRatio,
    inducedAirCfm,
    totalSupplyCfm,
    dischargeDbF,
    dischargeComfortOk,
    nozzleStaticInWg: input.nozzle_static_in_wg ?? null,
    waterDeltaTF: input.water_delta_t_f,
    lwtF,
    mwtF,
    dtRoomWaterF,
    ratedSensibleBtuhPerFt,
    effectiveSensibleBtuhPerFt,
    requiredBeamFt,
    beamLengthFt: input.beam_length_ft,
    requiredBeamCount,
    providedBeamCount,
    beamCountAutoSized,
    providedBeamFt,
    installedCoilCapacityBtuh,
    beamUtilizationPct,
    beamSizingPass,
    totalChwGpm,
    beamChwGpm,
    heating,
    failedChecks,
    advisories,
  };
}

const ASHRAE_PSYCH_CITE: Citation = methodCite(
  "ASHRAE Handbook—Fundamentals, Ch. 1 (Psychrometrics)",
  "Hyland–Wexler saturation vapor pressure (Eqs. 5–6), ISA barometric pressure at elevation (Eq. 3), and altitude-corrected air sensible/latent factors",
);
const REHVA_GUIDE_CITE: Citation = methodCite(
  "REHVA Guidebook No. 5 / ASHRAE Chilled Beam Application Guide",
  "Active & passive chilled beam condensation safety margin, DOAS latent decoupling, sensible split, induced air discharge balance, and hydronic coil sizing",
);
const HYDRONIC_CITE: Citation = methodCite(
  "ASHRAE Handbook—HVAC Systems and Equipment",
  "Hydronic chilled-water flow Q = 500 × GPM × ΔT and linear coil rating scaled by (T_room − T_mean_water) / 15 °F",
);

export const chilledBeamSizingCalc = defineCalc({
  id: CHILLED_BEAM_CALC_ID,
  version: "1.0.0",
  domain: "mechanical",
  title: "Active and passive chilled beam sizing & condensation check",
  summary:
    "ASHRAE / REHVA Guidebook No. 5 active and passive chilled beam sizing: ASHRAE Ch. 1 room and DOAS psychrometrics at elevation, primary air latent load balance and resulting room dew point under latent deficit, entering water dew-point condensation safety margin, sensible split between primary air and chilled-water coil, induced air discharge comfort check, hydronic chilled-water flow per beam, linear beam count/utilization, and optional 4-pipe heating verification.",
  codeFamily: null,
  needsModel: false,
  input: chilledBeamInputSchema,
  example: {
    mark: "ACB-1",
    mode: "active",
    room_db_f: 75,
    room_rh_pct: 50,
    elevation_ft: 0,
    space_sensible_btuh: 12_000,
    space_latent_btuh: 2_400,
    primary_air_cfm: 250,
    primary_air_db_f: 55,
    primary_air_dp_f: 46,
    induction_ratio: 4.0,
    nozzle_static_in_wg: 0.5,
    ewt_f: 58,
    water_delta_t_f: 4,
    min_condensation_margin_f: 2.0,
    beam_length_ft: 8,
    beam_count: 4,
  },
  references: CHILLED_BEAM_REFERENCES,
  run: (input) => {
    const r = evaluateChilledBeamSizing(input);
    const values: CalcValue[] = [
      { key: "status", label: "Overall chilled beam status", value: r.status, unit: null, cite: [REHVA_GUIDE_CITE] },
      { key: "mode", label: "Beam mode", value: r.mode, unit: null, cite: [REHVA_GUIDE_CITE] },
      { key: "altitude_factor", label: "Altitude air-density factor (P / P_std)", value: round(r.altitudeFactor, 4), unit: null, cite: [ASHRAE_PSYCH_CITE] },
      { key: "room_dp_f", label: "Room design dew point", value: round(r.roomDpF, 2), unit: "degF", cite: [ASHRAE_PSYCH_CITE] },
      { key: "w_room_gr_lb", label: "Room humidity ratio", value: round(r.wRoomGrLb, 2), unit: "gr/lb", cite: [ASHRAE_PSYCH_CITE] },
      { key: "w_pa_gr_lb", label: "Primary air humidity ratio", value: r.wPaGrLb === null ? null : round(r.wPaGrLb, 2), unit: "gr/lb", cite: [ASHRAE_PSYCH_CITE] },
      { key: "q_latent_pa_btuh", label: "Primary air latent removal capacity", value: round(r.qLatentPaBtuh, 1), unit: "Btu/h", cite: [ASHRAE_PSYCH_CITE, REHVA_GUIDE_CITE] },
      { key: "latent_surplus_btuh", label: "Latent capacity surplus (deficit if negative)", value: round(r.latentSurplusBtuh, 1), unit: "Btu/h", cite: [REHVA_GUIDE_CITE] },
      { key: "latent_balance_pass", label: "Latent balance check", value: r.latentBalancePass, unit: null, cite: [REHVA_GUIDE_CITE] },
      { key: "resulting_room_dp_f", label: "Resulting steady-state room dew point", value: r.resultingRoomDpF === null ? null : round(r.resultingRoomDpF, 2), unit: "degF", cite: [ASHRAE_PSYCH_CITE, REHVA_GUIDE_CITE] },
      { key: "condensation_margin_f", label: "Condensation safety margin (EWT - room DP)", value: round(r.condensationMarginF, 2), unit: "delta_degF", cite: [REHVA_GUIDE_CITE] },
      { key: "condensation_risk", label: "Condensation risk classification", value: r.condensationRisk, unit: null, cite: [REHVA_GUIDE_CITE] },
      { key: "condensation_pass", label: "Condensation safety check", value: r.condensationPass, unit: null, cite: [REHVA_GUIDE_CITE] },
      { key: "q_sensible_pa_btuh", label: "Primary air sensible cooling", value: round(r.qSensiblePaBtuh, 1), unit: "Btu/h", cite: [ASHRAE_PSYCH_CITE, REHVA_GUIDE_CITE] },
      { key: "q_coil_req_btuh", label: "Required chilled-water coil sensible cooling", value: round(r.qCoilReqBtuh, 1), unit: "Btu/h", cite: [REHVA_GUIDE_CITE] },
      { key: "induced_air_cfm", label: "Induced room airflow", value: round(r.inducedAirCfm, 1), unit: "cfm", cite: [REHVA_GUIDE_CITE] },
      { key: "total_supply_cfm", label: "Total beam supply airflow (primary + induced)", value: round(r.totalSupplyCfm, 1), unit: "cfm", cite: [REHVA_GUIDE_CITE] },
      { key: "discharge_db_f", label: "Mixed beam discharge dry-bulb temperature", value: r.dischargeDbF === null ? null : round(r.dischargeDbF, 2), unit: "degF", cite: [REHVA_GUIDE_CITE] },
      { key: "lwt_f", label: "Chilled-water leaving water temperature (LWT)", value: round(r.lwtF, 2), unit: "degF", cite: [HYDRONIC_CITE] },
      { key: "mwt_f", label: "Chilled-water mean water temperature (MWT)", value: round(r.mwtF, 2), unit: "degF", cite: [HYDRONIC_CITE] },
      { key: "dt_room_water_f", label: "Room-to-mean-water ΔT", value: round(r.dtRoomWaterF, 2), unit: "delta_degF", cite: [HYDRONIC_CITE] },
      { key: "effective_capacity_btuh_per_ft", label: "Effective beam sensible capacity per foot", value: round(r.effectiveSensibleBtuhPerFt, 2), unit: null, cite: [REHVA_GUIDE_CITE, HYDRONIC_CITE] },
      { key: "required_beam_ft", label: "Required total beam active length", value: Number.isFinite(r.requiredBeamFt) ? round(r.requiredBeamFt, 2) : null, unit: "ft", cite: [REHVA_GUIDE_CITE, HYDRONIC_CITE] },
      { key: "required_beam_count", label: "Required beam count", value: r.requiredBeamCount, unit: null, cite: [REHVA_GUIDE_CITE] },
      { key: "provided_beam_count", label: "Provided beam count", value: r.providedBeamCount, unit: null, cite: [REHVA_GUIDE_CITE] },
      { key: "installed_coil_capacity_btuh", label: "Installed beam coil sensible capacity", value: round(r.installedCoilCapacityBtuh, 1), unit: "Btu/h", cite: [REHVA_GUIDE_CITE, HYDRONIC_CITE] },
      { key: "beam_utilization_pct", label: "Beam coil capacity utilization", value: r.beamUtilizationPct === null ? null : round(r.beamUtilizationPct, 2), unit: "pct", cite: [REHVA_GUIDE_CITE] },
      { key: "beam_sizing_pass", label: "Beam sizing check", value: r.beamSizingPass, unit: null, cite: [REHVA_GUIDE_CITE] },
      { key: "total_chw_gpm", label: "Total chilled-water flow", value: round(r.totalChwGpm, 3), unit: "gpm", cite: [HYDRONIC_CITE] },
      { key: "beam_chw_gpm", label: "Chilled-water flow per beam", value: round(r.beamChwGpm, 3), unit: "gpm", cite: [HYDRONIC_CITE] },
    ];

    if (r.heating) {
      values.push(
        { key: "installed_heating_capacity_btuh", label: "Installed beam heating capacity", value: round(r.heating.installedHeatingCapacityBtuh, 1), unit: "Btu/h", cite: [REHVA_GUIDE_CITE, HYDRONIC_CITE] },
        { key: "heating_hw_gpm", label: "Total heating hot-water flow", value: round(r.heating.heatingHwGpm, 3), unit: "gpm", cite: [HYDRONIC_CITE] },
        { key: "heating_pass", label: "Heating capacity check", value: r.heating.heatingPass, unit: null, cite: [REHVA_GUIDE_CITE] },
      );
    }

    const steps: CalcStep[] = [
      {
        label: "Room & altitude psychrometrics",
        detail: `${r.roomDbF} °F DB / ${r.roomRhPct}% RH at ${r.elevationFt} ft (P_atm = ${round(r.barometricPressurePa, 0)} Pa, altitude factor = ${round(r.altitudeFactor, 4)}): room DP = ${round(r.roomDpF, 2)} °F, W_room = ${round(r.wRoomGrLb, 2)} gr/lb; C_sens = ${round(r.sensibleFactorIp, 4)}, C_lat = ${round(r.latentFactorGrIp, 4)}`,
        cite: [ASHRAE_PSYCH_CITE],
      },
      {
        label: "DOAS latent balance",
        detail:
          r.primaryAirCfm > 0 && r.wPaGrLb !== null
            ? `${r.primaryAirCfm} cfm at W_pa = ${round(r.wPaGrLb, 2)} gr/lb removes ${round(r.qLatentPaBtuh, 0)} Btu/h vs ${round(r.spaceLatentBtuh, 0)} Btu/h space latent load (${r.latentBalancePass ? "PASS" : "FAIL"}; resulting steady-state room DP = ${r.resultingRoomDpF !== null ? round(r.resultingRoomDpF, 2) : "n/a"} °F)`
            : `No primary air (0 cfm) vs ${round(r.spaceLatentBtuh, 0)} Btu/h space latent load (${r.latentBalancePass ? "PASS" : "FAIL"})`,
        cite: [ASHRAE_PSYCH_CITE, REHVA_GUIDE_CITE],
      },
      {
        label: "Condensation safety margin",
        detail: `EWT ${round(r.ewtF, 2)} °F − room DP ${round(r.roomDpF, 2)} °F = ${round(r.condensationMarginF, 2)} °F vs min ${round(r.minCondensationMarginF, 2)} °F (${r.condensationRisk})`,
        cite: [REHVA_GUIDE_CITE],
      },
      {
        label: "Sensible split & air balance",
        detail: `Primary air sensible = ${round(r.qSensiblePaBtuh, 0)} Btu/h; required beam coil = ${round(r.qCoilReqBtuh, 0)} Btu/h; ${r.mode === "active" ? `induced ${round(r.inducedAirCfm, 0)} cfm + primary ${r.primaryAirCfm} cfm = ${round(r.totalSupplyCfm, 0)} cfm` : "passive buoyancy plume"}; discharge DB = ${r.dischargeDbF !== null ? `${round(r.dischargeDbF, 1)} °F` : "n/a"}`,
        cite: [REHVA_GUIDE_CITE],
      },
      {
        label: "Hydronic flow & beam count",
        detail: `LWT = ${round(r.lwtF, 1)} °F, MWT = ${round(r.mwtF, 1)} °F (ΔT_room-water = ${round(r.dtRoomWaterF, 1)} °F); effective rating = ${round(r.effectiveSensibleBtuhPerFt, 1)} Btu/(h·ft); need ${Number.isFinite(r.requiredBeamFt) ? round(r.requiredBeamFt, 2) : "∞"} ft (${r.requiredBeamCount} × ${r.beamLengthFt} ft), provided ${r.providedBeamCount} × ${r.beamLengthFt} ft (${round(r.installedCoilCapacityBtuh, 0)} Btu/h); CHW = ${round(r.totalChwGpm, 2)} gpm total (${round(r.beamChwGpm, 2)} gpm/beam)`,
        cite: [HYDRONIC_CITE, REHVA_GUIDE_CITE],
      },
    ];

    if (r.heating) {
      steps.push({
        label: "Heating mode verification",
        detail: `Heating EWT ${round(r.heating.heatingEwtF, 1)} °F / LWT ${round(r.heating.heatingLwtF, 1)} °F (MWT ${round(r.heating.heatingMwtF, 1)} °F vs ${r.heating.heatingRoomDbF} °F room): installed ${round(r.heating.installedHeatingCapacityBtuh, 0)} Btu/h vs ${round(r.heating.spaceHeatingBtuh, 0)} Btu/h (${r.heating.heatingPass ? "PASS" : "FAIL"}), HW = ${round(r.heating.heatingHwGpm, 2)} gpm`,
        cite: [REHVA_GUIDE_CITE, HYDRONIC_CITE],
      });
    }

    const issues: CalcIssue[] = [];
    for (const msg of r.failedChecks) {
      issues.push({ severity: "error", message: msg, cite: [REHVA_GUIDE_CITE] });
    }
    if (r.secondaryCondensationRisk && r.resultingRoomDpF !== null) {
      issues.push({
        severity: "error",
        message: `Latent deficit elevates steady-state room dew point to ${round(r.resultingRoomDpF, 2)} °F, causing secondary condensation risk against ${round(r.ewtF, 1)} °F EWT.`,
        cite: [ASHRAE_PSYCH_CITE, REHVA_GUIDE_CITE],
      });
    }
    for (const msg of r.advisories) {
      issues.push({ severity: "warning", message: msg, cite: [REHVA_GUIDE_CITE] });
    }

    return { values, steps, issues, detail: r };
  },
});
