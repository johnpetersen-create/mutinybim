// SPDX-License-Identifier: Apache-2.0
import { defineCalc, methodCite, round, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { z } from "zod";
import { STEAM_PIPE_SIZING_CALC_ID, STEAM_PIPE_SIZING_CALC_VERSION } from "./steam-pipe-id";
import { STEAM_PIPE_SIZING_REFERENCES } from "./steam-pipe-references";

/**
 * `mech.steam_pipe_sizing`: ASHRAE Handbook—Fundamentals Ch. 22 (*Pipe Sizing —
 * Steam & Condensate*) & ASME B36.10M saturated steam supply and condensate
 * return pipe sizing calculation.
 *
 * Thermodynamic basis:
 * - IAPWS-IF97 Region 4 saturation temperature T_sat(P) and Clausius–Clapeyron
 *   slope dP/dT.
 * - IAPWS-95 (Wagner & Pruss 2002, J. Phys. Chem. Ref. Data 31(2), Eqs. 2.6,
 *   2.7, 2.10, 2.11) saturated liquid/vapor density, specific volume, liquid
 *   enthalpy h_f, and latent heat h_fg (agrees with ASME Steam Tables within
 *   < 0.05% across 0–250 psig).
 * - IAPWS-2008 dilute-gas steam viscosity and Vogel saturated liquid water
 *   viscosity for Darcy–Weisbach / Colebrook–White cross-checks.
 *
 * Hydraulic basis:
 * - Babcock / Unwin steam pressure drop equation (ASHRAE Ch. 22 standard) with
 *   Darcy–Weisbach / Colebrook–White (commercial steel roughness 0.00015 ft)
 *   cross-check.
 * - ASHRAE Ch. 22 Table 16 velocity limits and friction drop defaults by
 *   pressure regime and service (`main`, `branch`, `riser_upflow`,
 *   `riser_counterflow`).
 * - Optional adiabatic flash steam percentage & mass/volume rate, plus
 *   condensate return sizing (`dry_gravity`, `wet_gravity`, `vacuum`,
 *   `pumped_condensate`) using ASHRAE Ch. 22 return capacity tables, two-phase
 *   flash-vapor velocity checks, and Colebrook–White liquid hydraulics.
 */

export type SteamPipeSchedule = "sch40" | "sch80";
export type SteamPressureRegime = "low_pressure" | "medium_pressure" | "high_pressure";
export type SteamServiceType = "main" | "branch" | "riser_upflow" | "riser_counterflow";
export type CondensateReturnType = "dry_gravity" | "wet_gravity" | "vacuum" | "pumped_condensate";
export type ReturnDpGrade = 0.0625 | 0.125 | 0.25 | 0.5;

export interface AsmePipeDimension {
  readonly nominalIn: number;
  readonly label: string;
  readonly odIn: number;
  readonly sch40IdIn: number;
  readonly sch80IdIn: number;
}

/** ASME B36.10M welded and seamless wrought carbon steel pipe dimensions (1/2" to 12"). */
export const ASME_B36_10M_PIPES: readonly AsmePipeDimension[] = [
  { nominalIn: 0.5, label: '1/2"', odIn: 0.84, sch40IdIn: 0.622, sch80IdIn: 0.546 },
  { nominalIn: 0.75, label: '3/4"', odIn: 1.05, sch40IdIn: 0.824, sch80IdIn: 0.742 },
  { nominalIn: 1, label: '1"', odIn: 1.315, sch40IdIn: 1.049, sch80IdIn: 0.957 },
  { nominalIn: 1.25, label: '1-1/4"', odIn: 1.66, sch40IdIn: 1.38, sch80IdIn: 1.278 },
  { nominalIn: 1.5, label: '1-1/2"', odIn: 1.9, sch40IdIn: 1.61, sch80IdIn: 1.5 },
  { nominalIn: 2, label: '2"', odIn: 2.375, sch40IdIn: 2.067, sch80IdIn: 1.939 },
  { nominalIn: 2.5, label: '2-1/2"', odIn: 2.875, sch40IdIn: 2.469, sch80IdIn: 2.323 },
  { nominalIn: 3, label: '3"', odIn: 3.5, sch40IdIn: 3.068, sch80IdIn: 2.9 },
  { nominalIn: 4, label: '4"', odIn: 4.5, sch40IdIn: 4.026, sch80IdIn: 3.826 },
  { nominalIn: 5, label: '5"', odIn: 5.563, sch40IdIn: 5.047, sch80IdIn: 4.813 },
  { nominalIn: 6, label: '6"', odIn: 6.625, sch40IdIn: 6.065, sch80IdIn: 5.761 },
  { nominalIn: 8, label: '8"', odIn: 8.625, sch40IdIn: 7.981, sch80IdIn: 7.625 },
  { nominalIn: 10, label: '10"', odIn: 10.75, sch40IdIn: 10.02, sch80IdIn: 9.562 },
  { nominalIn: 12, label: '12"', odIn: 12.75, sch40IdIn: 11.938, sch80IdIn: 11.374 },
];

export const STEAM_NOMINAL_PIPE_SIZES_IN: readonly number[] = ASME_B36_10M_PIPES.map((p) => p.nominalIn);

const VALID_NOMINAL_SET = new Set<number>(STEAM_NOMINAL_PIPE_SIZES_IN);

/** Commercial carbon steel pipe absolute roughness, ft (ASHRAE Ch. 22 / Crane TP-410: 0.00015 ft = 0.0457 mm). */
export const COMMERCIAL_STEEL_ROUGHNESS_FT = 0.00015;
const G_C = 32.174; // lbm*ft / (lbf*s^2)
const GAL_PER_FT3 = 7.48051948;
const GPM_PER_CFS = 448.831169;
const VELOCITY_FPM_FACTOR = (144 * 4) / (60 * Math.PI); // 3.0557749...
const DEFAULT_PUMPED_MAX_VELOCITY_FPS = 5.0;
const DEFAULT_PUMPED_MAX_DP_PSI_PER_100FT = 2.0;
const DRY_RETURN_MAX_FLASH_VELOCITY_FPM = 5000;

/**
 * ASHRAE Handbook—Fundamentals Ch. 22 low-pressure condensate return main
 * capacity tables (lb/hr) by nominal pipe size and design pressure-drop grade
 * (`1/16`, `1/8`, `1/4`, `1/2` psi per 100 ft).
 */
interface ReturnCapacityRow {
  readonly nominalIn: number;
  readonly dry: Readonly<Record<ReturnDpGrade, number>>;
  readonly wet: Readonly<Record<ReturnDpGrade, number>>;
  readonly vacuum: Readonly<Record<ReturnDpGrade, number>>;
}

const ASHRAE_RETURN_CAPACITY_TABLE: readonly ReturnCapacityRow[] = [
  { nominalIn: 0.75, dry: { 0.0625: 115, 0.125: 170, 0.25: 245, 0.5: 345 }, wet: { 0.0625: 250, 0.125: 350, 0.25: 500, 0.5: 700 }, vacuum: { 0.0625: 175, 0.125: 250, 0.25: 350, 0.5: 500 } },
  { nominalIn: 1, dry: { 0.0625: 210, 0.125: 300, 0.25: 425, 0.5: 600 }, wet: { 0.0625: 450, 0.125: 640, 0.25: 900, 0.5: 1270 }, vacuum: { 0.0625: 350, 0.125: 500, 0.25: 700, 0.5: 1000 } },
  { nominalIn: 1.25, dry: { 0.0625: 410, 0.125: 580, 0.25: 820, 0.5: 1160 }, wet: { 0.0625: 950, 0.125: 1340, 0.25: 1900, 0.5: 2680 }, vacuum: { 0.0625: 700, 0.125: 1000, 0.25: 1400, 0.5: 2000 } },
  { nominalIn: 1.5, dry: { 0.0625: 620, 0.125: 880, 0.25: 1240, 0.5: 1750 }, wet: { 0.0625: 1450, 0.125: 2050, 0.25: 2900, 0.5: 4100 }, vacuum: { 0.0625: 1100, 0.125: 1550, 0.25: 2200, 0.5: 3100 } },
  { nominalIn: 2, dry: { 0.0625: 1200, 0.125: 1700, 0.25: 2400, 0.5: 3400 }, wet: { 0.0625: 2800, 0.125: 4000, 0.25: 5600, 0.5: 8000 }, vacuum: { 0.0625: 2000, 0.125: 2850, 0.25: 4000, 0.5: 5700 } },
  { nominalIn: 2.5, dry: { 0.0625: 1900, 0.125: 2700, 0.25: 3800, 0.5: 5400 }, wet: { 0.0625: 4500, 0.125: 6400, 0.25: 9000, 0.5: 12800 }, vacuum: { 0.0625: 3300, 0.125: 4700, 0.25: 6600, 0.5: 9400 } },
  { nominalIn: 3, dry: { 0.0625: 3300, 0.125: 4700, 0.25: 6600, 0.5: 9300 }, wet: { 0.0625: 7800, 0.125: 11000, 0.25: 15600, 0.5: 22000 }, vacuum: { 0.0625: 5800, 0.125: 8200, 0.25: 11600, 0.5: 16400 } },
  { nominalIn: 4, dry: { 0.0625: 6700, 0.125: 9500, 0.25: 13400, 0.5: 19000 }, wet: { 0.0625: 16000, 0.125: 22500, 0.25: 32000, 0.5: 45000 }, vacuum: { 0.0625: 12000, 0.125: 17000, 0.25: 24000, 0.5: 34000 } },
  { nominalIn: 5, dry: { 0.0625: 12000, 0.125: 17000, 0.25: 24000, 0.5: 34000 }, wet: { 0.0625: 28500, 0.125: 40000, 0.25: 57000, 0.5: 80000 }, vacuum: { 0.0625: 21500, 0.125: 30500, 0.25: 43000, 0.5: 61000 } },
  { nominalIn: 6, dry: { 0.0625: 19500, 0.125: 27500, 0.25: 39000, 0.5: 55000 }, wet: { 0.0625: 46000, 0.125: 65000, 0.25: 92000, 0.5: 130000 }, vacuum: { 0.0625: 35000, 0.125: 49500, 0.25: 70000, 0.5: 99000 } },
];

// ---------------------------------------------------------------------------
// IAPWS-IF97 Region 4 + IAPWS-95 (Wagner & Pruss 2002) Saturated Steam Props
// ---------------------------------------------------------------------------

const IF97_N = [
  0.11670521452767e4,
  -0.72421316703206e6,
  -0.17073846940092e2,
  0.1202082470247e5,
  -0.32325550322333e7,
  0.1491510861353e2,
  -0.48232657361591e4,
  0.40511340542057e6,
  -0.23855557567849,
  0.65017534844798e3,
] as const;

const T_CRIT_K = 647.096;
const RHO_CRIT_KG_M3 = 322.0;
const MPA_PER_PSI = 0.006894757293168;
const LB_FT3_PER_KG_M3 = 0.06242796057614461;
const BTU_LB_PER_KJ_KG = 0.42992261392949266;
const LB_FTS_PER_PAS = 0.6719689751395089;
const IAPWS_VISC_H0 = [1.67752, 2.20462, 0.6366564, -0.241605] as const;

function if97SaturationPressureMpa(tempK: number): number {
  const theta = tempK + IF97_N[8] / (tempK - IF97_N[9]);
  const a = theta * theta + IF97_N[0] * theta + IF97_N[1];
  const b = IF97_N[2] * theta * theta + IF97_N[3] * theta + IF97_N[4];
  const c = IF97_N[5] * theta * theta + IF97_N[6] * theta + IF97_N[7];
  return ((2 * c) / (-b + Math.sqrt(b * b - 4 * a * c))) ** 4;
}

function if97SaturationTempK(pressureMpa: number): number {
  const beta = pressureMpa ** 0.25;
  const e = beta * beta + IF97_N[2] * beta + IF97_N[5];
  const f = IF97_N[0] * beta * beta + IF97_N[3] * beta + IF97_N[6];
  const g = IF97_N[1] * beta * beta + IF97_N[4] * beta + IF97_N[7];
  const d = (2 * g) / (-f - Math.sqrt(f * f - 4 * e * g));
  return (IF97_N[9] + d - Math.sqrt((IF97_N[9] + d) ** 2 - 4 * (IF97_N[8] + IF97_N[9] * d))) / 2;
}

export interface SaturatedSteamProperties {
  readonly pressurePsig: number;
  readonly pressurePsia: number;
  readonly saturationTempF: number;
  readonly specificVolumeVgFt3Lb: number;
  readonly densityVaporLbFt3: number;
  readonly specificVolumeVfFt3Lb: number;
  readonly densityLiquidLbFt3: number;
  readonly enthalpyLiquidHfBtuLb: number;
  readonly latentHeatHfgBtuLb: number;
  readonly enthalpyVaporHgBtuLb: number;
  readonly viscosityVaporLbFtS: number;
  readonly viscosityLiquidLbFtS: number;
}

/**
 * Compute saturated steam & liquid water properties at `pressurePsig` + `barometricPsia`
 * using IAPWS-IF97 Region 4 and IAPWS-95 Wagner & Pruss (2002) auxiliary equations.
 */
export function saturatedSteamProperties(pressurePsig: number, barometricPsia = 14.696): SaturatedSteamProperties {
  const pressurePsia = pressurePsig + barometricPsia;
  if (!Number.isFinite(pressurePsia) || pressurePsia < 0.5 || pressurePsia > 350) {
    throw new RangeError(`Absolute steam pressure ${pressurePsia} psia is outside the supported saturated range (0.5 to 350 psia).`);
  }
  const pressureMpa = pressurePsia * MPA_PER_PSI;
  const tempK = if97SaturationTempK(pressureMpa);
  const tau = 1 - tempK / T_CRIT_K;

  // Wagner & Pruss (2002) Eq. 2.6: saturated liquid density
  const rhoFKgM3 =
    RHO_CRIT_KG_M3 *
    (1 +
      1.99274064 * tau ** (1 / 3) +
      1.09965342 * tau ** (2 / 3) -
      0.510839303 * tau ** (5 / 3) -
      1.75493479 * tau ** (16 / 3) -
      45.5170352 * tau ** (43 / 3) -
      6.7469445e5 * tau ** (110 / 3));

  // Wagner & Pruss (2002) Eq. 2.7: saturated vapor density
  const rhoGKgM3 =
    RHO_CRIT_KG_M3 *
    Math.exp(
      -2.0315024 * tau ** (2 / 6) -
        2.6830294 * tau ** (4 / 6) -
        5.38626492 * tau ** (8 / 6) -
        17.2991605 * tau ** (18 / 6) -
        44.7586581 * tau ** (37 / 6) -
        63.9201063 * tau ** (71 / 6),
    );

  // Exact central-difference Clausius–Clapeyron slope dP/dT [Pa/K]
  const stepK = 1e-4;
  const dpDtPaK = ((if97SaturationPressureMpa(tempK + stepK) - if97SaturationPressureMpa(tempK - stepK)) / (2 * stepK)) * 1e6;

  // Latent heat h_fg = T * (1/rho_g - 1/rho_f) * (dP/dT) [kJ/kg]
  const hFgKjKg = (tempK * (1 / rhoGKgM3 - 1 / rhoFKgM3) * dpDtPaK) / 1000;

  // Wagner & Pruss (2002) Eq. 2.10: saturated liquid enthalpy h_f [kJ/kg]
  const th = tempK / T_CRIT_K;
  const alphaKjKg =
    -1135.905627715 -
    5.65134998e-8 * th ** -19 +
    2690.66631 * th +
    127.287297 * th ** 4.5 -
    135.003439 * th ** 5 +
    0.981825814 * th ** 54.5;
  const hFKjKg = alphaKjKg + ((tempK / rhoFKgM3) * dpDtPaK) / 1000;

  // IAPWS-2008 dilute-gas vapor viscosity & Vogel saturated liquid water viscosity
  const tBar = tempK / T_CRIT_K;
  const viscDenom =
    IAPWS_VISC_H0[0] +
    IAPWS_VISC_H0[1] / tBar +
    IAPWS_VISC_H0[2] / (tBar * tBar) +
    IAPWS_VISC_H0[3] / (tBar * tBar * tBar);
  const muGPaS = ((100 * Math.sqrt(tBar)) / viscDenom) * 1e-6;
  const muFPaS = 2.414e-5 * 10 ** (247.8 / (tempK - 140));

  const densityVaporLbFt3 = rhoGKgM3 * LB_FT3_PER_KG_M3;
  const densityLiquidLbFt3 = rhoFKgM3 * LB_FT3_PER_KG_M3;
  const enthalpyLiquidHfBtuLb = hFKjKg * BTU_LB_PER_KJ_KG;
  const latentHeatHfgBtuLb = hFgKjKg * BTU_LB_PER_KJ_KG;

  return {
    pressurePsig,
    pressurePsia,
    saturationTempF: ((tempK - 273.15) * 9) / 5 + 32,
    specificVolumeVgFt3Lb: 1 / densityVaporLbFt3,
    densityVaporLbFt3,
    specificVolumeVfFt3Lb: 1 / densityLiquidLbFt3,
    densityLiquidLbFt3,
    enthalpyLiquidHfBtuLb,
    latentHeatHfgBtuLb,
    enthalpyVaporHgBtuLb: enthalpyLiquidHfBtuLb + latentHeatHfgBtuLb,
    viscosityVaporLbFtS: muGPaS * LB_FTS_PER_PAS,
    viscosityLiquidLbFtS: muFPaS * LB_FTS_PER_PAS,
  };
}

// ---------------------------------------------------------------------------
// Pipe Lookup, Regime Defaults & Hydraulic Equations
// ---------------------------------------------------------------------------

export function lookupAsmePipe(nominalIn: number): AsmePipeDimension {
  const found = ASME_B36_10M_PIPES.find((p) => p.nominalIn === nominalIn);
  if (!found) {
    throw new RangeError(`Nominal pipe size ${nominalIn} in. is not in ASME B36.10M list (${STEAM_NOMINAL_PIPE_SIZES_IN.join(", ")}).`);
  }
  return found;
}

export function pipeInternalDiameterIn(pipe: AsmePipeDimension, schedule: SteamPipeSchedule): number {
  return schedule === "sch80" ? pipe.sch80IdIn : pipe.sch40IdIn;
}

export function classifySteamRegime(inletPsig: number): SteamPressureRegime {
  if (inletPsig <= 15) return "low_pressure";
  if (inletPsig <= 100) return "medium_pressure";
  return "high_pressure";
}

/** ASHRAE Handbook—Fundamentals Ch. 22 Table 16 recommended velocity limits (fpm). */
export function defaultSteamMaxVelocityFpm(regime: SteamPressureRegime, service: SteamServiceType): number {
  if (service === "riser_counterflow") return 2000;
  if (regime === "low_pressure") return service === "main" ? 6000 : 4000;
  if (regime === "medium_pressure") {
    if (service === "main") return 10_000;
    if (service === "branch") return 8000;
    return 6000;
  }
  if (service === "main") return 12_000;
  if (service === "branch") return 10_000;
  return 8000;
}

/** ASHRAE Handbook—Fundamentals Ch. 22 recommended friction drop limits (psi/100 ft). */
export function defaultSteamMaxDpPsiPer100Ft(inletPsig: number): number {
  if (inletPsig < 5) return 0.125;
  if (inletPsig <= 15) return 0.25;
  if (inletPsig <= 100) return 1.0;
  return 2.0;
}

/** Colebrook–White Darcy friction factor for turbulent flow (laminar 64/Re below Re = 2,300). */
export function colebrookFrictionFactor(reynolds: number, relativeRoughness: number): number {
  if (reynolds <= 0) return 0;
  if (reynolds < 2300) return 64 / Math.max(reynolds, 1);
  let f = 0.02;
  for (let iter = 0; iter < 30; iter++) {
    const rhs = -2 * Math.log10(relativeRoughness / 3.7 + 2.51 / (reynolds * Math.sqrt(f)));
    f = 1 / (rhs * rhs);
  }
  return f;
}

export interface SteamHydraulicEvaluation {
  readonly pipe: AsmePipeDimension;
  readonly internalDiameterIn: number;
  readonly velocityFpm: number;
  readonly velocityFps: number;
  readonly dpBabcockPsiPer100Ft: number;
  readonly dpDarcyPsiPer100Ft: number;
  readonly reynoldsNumber: number;
  readonly darcyFrictionFactor: number;
  readonly totalDpPsi: number;
  readonly totalDpDarcyPsi: number;
  readonly outletPsig: number;
  readonly velocityUtilization: number;
  readonly dpUtilization: number;
  readonly velocityPasses: boolean;
  readonly dpRatePasses: boolean;
  readonly totalDpPasses: boolean;
  readonly outletPressurePasses: boolean;
  readonly passes: boolean;
}

function evaluateSteamPipe(
  pipe: AsmePipeDimension,
  schedule: SteamPipeSchedule,
  steamLbHr: number,
  props: SaturatedSteamProperties,
  totalEquivLengthFt: number,
  maxVelocityFpm: number,
  maxDpPsiPer100Ft: number,
  maxTotalDpPsi: number | null,
): SteamHydraulicEvaluation {
  const diIn = pipeInternalDiameterIn(pipe, schedule);
  const diFt = diIn / 12;
  const wLbMin = steamLbHr / 60;

  // Continuity: V (fpm) = (m_dot/60 * v_g) / (pi/4 * (d_i/12)^2) = 3.0558 * m_dot * v_g / d_i^2
  const velocityFpm = (VELOCITY_FPM_FACTOR * steamLbHr * props.specificVolumeVgFt3Lb) / (diIn * diIn);
  const velocityFps = velocityFpm / 60;

  // Babcock / Unwin equation (ASHRAE Ch. 22): dP = 0.0001306 * W^2 * L * v_g * (1 + 3.6/d_i) / d_i^5
  const dpBabcockPsiPer100Ft =
    (0.0001306 * wLbMin * wLbMin * 100 * props.specificVolumeVgFt3Lb * (1 + 3.6 / diIn)) / diIn ** 5;

  // Darcy–Weisbach / Colebrook–White cross-check (commercial steel roughness 0.00015 ft)
  const reynoldsNumber = (props.densityVaporLbFt3 * velocityFps * diFt) / props.viscosityVaporLbFtS;
  const darcyFrictionFactor = colebrookFrictionFactor(reynoldsNumber, COMMERCIAL_STEEL_ROUGHNESS_FT / diFt);
  const dpDarcyPsiPer100Ft =
    (darcyFrictionFactor * (100 / diFt) * props.densityVaporLbFt3 * velocityFps * velocityFps) / (2 * G_C * 144);

  const totalDpPsi = (dpBabcockPsiPer100Ft * totalEquivLengthFt) / 100;
  const totalDpDarcyPsi = (dpDarcyPsiPer100Ft * totalEquivLengthFt) / 100;
  const outletPsig = props.pressurePsig - totalDpPsi;

  const velocityUtilization = velocityFpm / maxVelocityFpm;
  const dpUtilization = dpBabcockPsiPer100Ft / maxDpPsiPer100Ft;
  const velocityPasses = velocityFpm <= maxVelocityFpm;
  const dpRatePasses = dpBabcockPsiPer100Ft <= maxDpPsiPer100Ft;
  const withinGaugeDropLimit = props.pressurePsig > 0 ? totalDpPsi < 0.5 * props.pressurePsig : outletPsig >= 0;
  const withinUserTotalLimit = maxTotalDpPsi === null || totalDpPsi <= maxTotalDpPsi;
  const totalDpPasses = withinGaugeDropLimit && withinUserTotalLimit;
  const outletPressurePasses = outletPsig >= 0;
  const passes = velocityPasses && dpRatePasses && totalDpPasses && outletPressurePasses;

  return {
    pipe,
    internalDiameterIn: diIn,
    velocityFpm,
    velocityFps,
    dpBabcockPsiPer100Ft,
    dpDarcyPsiPer100Ft,
    reynoldsNumber,
    darcyFrictionFactor,
    totalDpPsi,
    totalDpDarcyPsi,
    outletPsig,
    velocityUtilization,
    dpUtilization,
    velocityPasses,
    dpRatePasses,
    totalDpPasses,
    outletPressurePasses,
    passes,
  };
}

// ---------------------------------------------------------------------------
// Input Schema & Result Types
// ---------------------------------------------------------------------------

export const steamPipeSizingInputSchema = z
  .object({
    inlet_psig: z.number().min(0).max(250).describe("Inlet saturated steam gauge pressure, psig (0 to 250 psig)."),
    barometric_psia: z.number().min(10).max(16).default(14.696).describe("Local atmospheric pressure, psia (default 14.696 psia sea level)."),
    steam_lb_hr: z.number().positive().max(500_000).optional().describe("Saturated steam mass flow rate, lb/hr. Provide either steam_lb_hr or load_mbh."),
    load_mbh: z.number().positive().max(500_000).optional().describe("Thermal heating load, MBH (1,000 BTU/hr). Converted to lb/hr via latent heat h_fg."),
    schedule: z.enum(["sch40", "sch80"]).default("sch40").describe("ASME B36.10M carbon steel pipe schedule for steam supply (sch40 or sch80)."),
    service: z.enum(["main", "branch", "riser_upflow", "riser_counterflow"]).default("main").describe("Steam pipe service: main, branch, riser_upflow, or riser_counterflow."),
    nominal_pipe_in: z.number().positive().max(12).optional().describe("Fixed ASME B36.10M nominal pipe size (0.5 to 12 in.) to check. Omit to auto-select minimum compliant size."),
    equiv_length_ft: z.number().positive().max(50_000).default(100).describe("Run length or equivalent length, ft (default 100 ft)."),
    fittings_pct: z.number().min(0).max(200).default(0).describe("Additional equivalent length allowance for fittings and valves, % (default 0%)."),
    max_velocity_fpm: z.number().positive().max(30_000).optional().describe("Optional override for maximum allowable steam velocity, fpm."),
    max_dp_psi_per_100ft: z.number().positive().max(50).optional().describe("Optional override for maximum pressure drop rate, psi per 100 ft."),
    max_total_dp_psi: z.number().positive().max(125).optional().describe("Optional maximum allowable total pressure drop across the run, psi."),
    return_type: z.enum(["dry_gravity", "wet_gravity", "vacuum", "pumped_condensate"]).optional().describe("Optional condensate return type: dry_gravity, wet_gravity, vacuum, or pumped_condensate."),
    return_schedule: z.enum(["sch40", "sch80"]).default("sch80").describe("ASME B36.10M schedule for condensate return pipe (default sch80 for corrosion allowance)."),
    trap_downstream_psig: z.number().min(-10).max(249).optional().describe("Downstream pressure after steam trap / at condensate return header, psig (for flash steam calculation)."),
    return_dp_grade_psi_per_100ft: z
      .union([z.literal(0.0625), z.literal(0.125), z.literal(0.25), z.literal(0.5)])
      .default(0.125)
      .describe("Design pressure drop grade for gravity/vacuum condensate return, psi/100 ft (0.0625, 0.125, 0.25, or 0.5)."),
    return_nominal_pipe_in: z.number().positive().max(12).optional().describe("Optional fixed ASME B36.10M nominal condensate return pipe size (in.) to check; omit to auto-select."),
    max_return_velocity_fps: z.number().positive().max(15).optional().describe("Optional override for maximum pumped condensate liquid velocity, ft/s (default 5.0 ft/s)."),
  })
  .strict()
  .superRefine((v, ctx) => {
    const hasMass = v.steam_lb_hr !== undefined;
    const hasLoad = v.load_mbh !== undefined;
    if (!hasMass && !hasLoad) {
      ctx.addIssue({ code: "custom", path: ["steam_lb_hr"], message: "Provide either steam_lb_hr or load_mbh." });
    }
    if (hasMass && hasLoad) {
      ctx.addIssue({ code: "custom", path: ["load_mbh"], message: "Provide either steam_lb_hr or load_mbh, not both." });
    }
    if (v.nominal_pipe_in !== undefined && !VALID_NOMINAL_SET.has(v.nominal_pipe_in)) {
      ctx.addIssue({
        code: "custom",
        path: ["nominal_pipe_in"],
        message: `nominal_pipe_in must be a standard ASME B36.10M size (${STEAM_NOMINAL_PIPE_SIZES_IN.join(", ")}).`,
      });
    }
    if (v.return_nominal_pipe_in !== undefined) {
      if (!v.return_type) {
        ctx.addIssue({ code: "custom", path: ["return_nominal_pipe_in"], message: "return_nominal_pipe_in requires return_type to be specified." });
      }
      if (!VALID_NOMINAL_SET.has(v.return_nominal_pipe_in)) {
        ctx.addIssue({
          code: "custom",
          path: ["return_nominal_pipe_in"],
          message: `return_nominal_pipe_in must be a standard ASME B36.10M size (${STEAM_NOMINAL_PIPE_SIZES_IN.join(", ")}).`,
        });
      }
    }
    if (v.trap_downstream_psig !== undefined) {
      if (v.trap_downstream_psig > v.inlet_psig) {
        ctx.addIssue({
          code: "custom",
          path: ["trap_downstream_psig"],
          message: `trap_downstream_psig (${v.trap_downstream_psig} psig) cannot exceed inlet_psig (${v.inlet_psig} psig).`,
        });
      }
      if (v.trap_downstream_psig + v.barometric_psia < 1.5) {
        ctx.addIssue({
          code: "custom",
          path: ["trap_downstream_psig"],
          message: `Downstream absolute pressure (${round(v.trap_downstream_psig + v.barometric_psia, 3)} psia) is below the 1.5 psia minimum.`,
        });
      }
    }
  });

export type SteamPipeSizingInput = z.output<typeof steamPipeSizingInputSchema>;
export type SteamPipeSizingRawInput = z.input<typeof steamPipeSizingInputSchema>;

export interface FlashSteamResult {
  readonly downstreamPsig: number;
  readonly downstreamPsia: number;
  readonly downstreamSaturationTempF: number;
  readonly flashFractionPct: number;
  readonly flashSteamLbHr: number;
  readonly flashSteamCfm: number;
  readonly liquidCondensateLbHr: number;
  readonly liquidCondensateGpm: number;
}

export interface CondensateReturnResult {
  readonly returnType: CondensateReturnType;
  readonly schedule: SteamPipeSchedule;
  readonly mode: "auto_size" | "check";
  readonly nominalPipeIn: number;
  readonly nominalPipeLabel: string;
  readonly internalDiameterIn: number;
  readonly condensateMassLbHr: number;
  readonly condensateGpm: number;
  readonly dpGradePsiPer100Ft: ReturnDpGrade | null;
  readonly tableCapacityLbHr: number | null;
  readonly tableUtilization: number | null;
  readonly liquidVelocityFps: number | null;
  readonly maxLiquidVelocityFps: number | null;
  readonly dpPsiPer100Ft: number | null;
  readonly flashVelocityFpm: number | null;
  readonly maxFlashVelocityFpm: number | null;
  readonly passes: boolean;
}

export interface SteamPipeSizingDetail {
  readonly mode: "auto_size" | "check";
  readonly regime: SteamPressureRegime;
  readonly service: SteamServiceType;
  readonly schedule: SteamPipeSchedule;
  readonly steam: SaturatedSteamProperties;
  readonly loadSource: "steam_lb_hr" | "load_mbh";
  readonly steamLbHr: number;
  readonly loadMbh: number;
  readonly steamVolumetricFlowCfm: number;
  readonly baseEquivLengthFt: number;
  readonly fittingsPct: number;
  readonly totalEquivLengthFt: number;
  readonly maxVelocityFpm: number;
  readonly maxDpPsiPer100Ft: number;
  readonly maxTotalDpPsi: number | null;
  readonly supply: {
    readonly nominalPipeIn: number;
    readonly nominalPipeLabel: string;
    readonly internalDiameterIn: number;
    readonly velocityFpm: number;
    readonly velocityFps: number;
    readonly dpBabcockPsiPer100Ft: number;
    readonly dpDarcyPsiPer100Ft: number;
    readonly reynoldsNumber: number;
    readonly darcyFrictionFactor: number;
    readonly totalDpPsi: number;
    readonly totalDpDarcyPsi: number;
    readonly outletPsig: number;
    readonly velocityUtilization: number;
    readonly dpUtilization: number;
    readonly velocityPasses: boolean;
    readonly dpRatePasses: boolean;
    readonly totalDpPasses: boolean;
    readonly outletPressurePasses: boolean;
    readonly passes: boolean;
  };
  readonly flash: FlashSteamResult | null;
  readonly condensateReturn: CondensateReturnResult | null;
  readonly passes: boolean;
}

// ---------------------------------------------------------------------------
// Citations
// ---------------------------------------------------------------------------

const CITE_IAPWS: Citation = methodCite(
  "IAPWS-95 / ASME Steam Tables",
  "IAPWS-IF97 Region 4 saturation temperature and Wagner & Pruss (2002) saturated vapor/liquid properties",
);
const CITE_BABCOCK: Citation = methodCite(
  "ASHRAE Handbook—Fundamentals, Ch. 22",
  "Babcock / Unwin steam pressure drop equation: dP = 0.0001306 * W^2 * L * v_g * (1 + 3.6/d_i) / d_i^5",
);
const CITE_DARCY: Citation = methodCite(
  "ASHRAE Handbook—Fundamentals, Ch. 22 / Crane TP-410",
  "Darcy–Weisbach with Colebrook–White friction factor (commercial steel roughness 0.00015 ft)",
);
const CITE_VEL_LIMITS: Citation = methodCite(
  "ASHRAE Handbook—Fundamentals, Ch. 22, Table 16",
  "Recommended steam piping velocity and pressure-drop limits by pressure regime and service",
);
const CITE_ASME_PIPE: Citation = methodCite(
  "ASME B36.10M",
  "Welded and seamless wrought carbon steel pipe internal diameters (Schedule 40 & Schedule 80)",
);
const CITE_FLASH: Citation = methodCite(
  "ASHRAE Handbook—Fundamentals, Ch. 22 / Spirax Sarco",
  "Adiabatic isenthalpic flash steam fraction: f_flash = (h_f,in - h_f,out) / h_fg,out",
);
const CITE_RETURN: Citation = methodCite(
  "ASHRAE Handbook—Fundamentals, Ch. 22",
  "Condensate return main capacity tables (dry/wet/vacuum gravity) and pumped condensate liquid sizing (Sch 80 recommended)",
);

// ---------------------------------------------------------------------------
// Condensate Return Sizing Solver
// ---------------------------------------------------------------------------

function tableCapacityFor(nominalIn: number, returnType: "dry_gravity" | "wet_gravity" | "vacuum", grade: ReturnDpGrade): number | null {
  const row = ASHRAE_RETURN_CAPACITY_TABLE.find((r) => r.nominalIn === nominalIn);
  if (!row) return null;
  if (returnType === "dry_gravity") return row.dry[grade];
  if (returnType === "wet_gravity") return row.wet[grade];
  return row.vacuum[grade];
}

function sizeCondensateReturn(
  input: SteamPipeSizingInput,
  steamLbHr: number,
  inletProps: SaturatedSteamProperties,
  flash: FlashSteamResult | null,
): CondensateReturnResult | null {
  if (!input.return_type) return null;

  const returnType = input.return_type;
  const schedule = input.return_schedule;
  const mode: "auto_size" | "check" = input.return_nominal_pipe_in !== undefined ? "check" : "auto_size";

  // Return fluid properties: downstream saturation if trap_downstream_psig given, else inlet saturation.
  const returnProps =
    input.trap_downstream_psig !== undefined
      ? saturatedSteamProperties(input.trap_downstream_psig, input.barometric_psia)
      : inletProps;

  // Pumped condensate from a vented receiver carries liquid condensate after flash; gravity returns carry total condensate load.
  const liquidMassLbHr = flash ? flash.liquidCondensateLbHr : steamLbHr;
  const condensateGpm = (liquidMassLbHr * returnProps.specificVolumeVfFt3Lb * GAL_PER_FT3) / 60;

  if (returnType === "pumped_condensate") {
    const maxLiquidVelFps = input.max_return_velocity_fps ?? DEFAULT_PUMPED_MAX_VELOCITY_FPS;
    const candidates =
      input.return_nominal_pipe_in !== undefined
        ? [lookupAsmePipe(input.return_nominal_pipe_in)]
        : ASME_B36_10M_PIPES.filter((p) => p.nominalIn >= 0.75);

    let chosenEval: {
      pipe: AsmePipeDimension;
      diIn: number;
      velFps: number;
      dp100: number;
      passes: boolean;
    } | null = null;

    for (const pipe of candidates) {
      const diIn = pipeInternalDiameterIn(pipe, schedule);
      const diFt = diIn / 12;
      const areaFt2 = (Math.PI * diFt * diFt) / 4;
      const qCfs = condensateGpm / GPM_PER_CFS;
      const velFps = qCfs / areaFt2;
      const re = (returnProps.densityLiquidLbFt3 * velFps * diFt) / returnProps.viscosityLiquidLbFtS;
      const f = colebrookFrictionFactor(re, COMMERCIAL_STEEL_ROUGHNESS_FT / diFt);
      const dp100 = (f * (100 / diFt) * returnProps.densityLiquidLbFt3 * velFps * velFps) / (2 * G_C * 144);
      const passes = velFps <= maxLiquidVelFps && dp100 <= DEFAULT_PUMPED_MAX_DP_PSI_PER_100FT;
      chosenEval = { pipe, diIn, velFps, dp100, passes };
      if (passes) break;
    }

    if (!chosenEval) {
      throw new RangeError("No ASME B36.10M pipe candidates available for pumped condensate return.");
    }
    return {
      returnType,
      schedule,
      mode,
      nominalPipeIn: chosenEval.pipe.nominalIn,
      nominalPipeLabel: chosenEval.pipe.label,
      internalDiameterIn: chosenEval.diIn,
      condensateMassLbHr: liquidMassLbHr,
      condensateGpm,
      dpGradePsiPer100Ft: null,
      tableCapacityLbHr: null,
      tableUtilization: null,
      liquidVelocityFps: chosenEval.velFps,
      maxLiquidVelocityFps: maxLiquidVelFps,
      dpPsiPer100Ft: chosenEval.dp100,
      flashVelocityFpm: null,
      maxFlashVelocityFpm: null,
      passes: chosenEval.passes,
    };
  }

  // Gravity or vacuum condensate return (ASHRAE Ch. 22 table + flash-steam vapor velocity check for dry/vacuum)
  const grade = input.return_dp_grade_psi_per_100ft;
  const checksFlashVelocity = (returnType === "dry_gravity" || returnType === "vacuum") && flash !== null && flash.flashSteamLbHr > 0;
  const candidates =
    input.return_nominal_pipe_in !== undefined
      ? [lookupAsmePipe(input.return_nominal_pipe_in)]
      : ASME_B36_10M_PIPES.filter((p) => p.nominalIn >= 0.75 && p.nominalIn <= 6);

  let chosenEval: {
    pipe: AsmePipeDimension;
    diIn: number;
    capacityLbHr: number | null;
    utilization: number | null;
    flashVelFpm: number | null;
    passes: boolean;
  } | null = null;

  for (const pipe of candidates) {
    const diIn = pipeInternalDiameterIn(pipe, schedule);
    const capacityLbHr = tableCapacityFor(pipe.nominalIn, returnType, grade);
    const utilization = capacityLbHr !== null ? steamLbHr / capacityLbHr : null;
    const flashVelFpm =
      checksFlashVelocity && flash
        ? (VELOCITY_FPM_FACTOR * flash.flashSteamLbHr * returnProps.specificVolumeVgFt3Lb) / (diIn * diIn)
        : null;
    const tableOk = capacityLbHr !== null ? steamLbHr <= capacityLbHr : true;
    const flashOk = flashVelFpm === null || flashVelFpm <= DRY_RETURN_MAX_FLASH_VELOCITY_FPM;
    const passes = tableOk && flashOk;
    chosenEval = { pipe, diIn, capacityLbHr, utilization, flashVelFpm, passes };
    if (passes) break;
  }

  if (!chosenEval) {
    throw new RangeError("No ASME B36.10M pipe candidates available for condensate return.");
  }
  return {
    returnType,
    schedule,
    mode,
    nominalPipeIn: chosenEval.pipe.nominalIn,
    nominalPipeLabel: chosenEval.pipe.label,
    internalDiameterIn: chosenEval.diIn,
    condensateMassLbHr: steamLbHr,
    condensateGpm,
    dpGradePsiPer100Ft: grade,
    tableCapacityLbHr: chosenEval.capacityLbHr,
    tableUtilization: chosenEval.utilization,
    liquidVelocityFps: null,
    maxLiquidVelocityFps: null,
    dpPsiPer100Ft: grade,
    flashVelocityFpm: chosenEval.flashVelFpm,
    maxFlashVelocityFpm: checksFlashVelocity ? DRY_RETURN_MAX_FLASH_VELOCITY_FPM : null,
    passes: chosenEval.passes,
  };
}

// ---------------------------------------------------------------------------
// Core Calculation Entry Point
// ---------------------------------------------------------------------------

export function runSteamPipeSizing(input: SteamPipeSizingInput): CalcOutput<SteamPipeSizingDetail> {
  const steam = saturatedSteamProperties(input.inlet_psig, input.barometric_psia);
  const regime = classifySteamRegime(input.inlet_psig);
  const loadSource: "steam_lb_hr" | "load_mbh" = input.steam_lb_hr !== undefined ? "steam_lb_hr" : "load_mbh";
  const steamLbHr =
    input.steam_lb_hr !== undefined
      ? input.steam_lb_hr
      : ((input.load_mbh ?? 0) * 1000) / steam.latentHeatHfgBtuLb;
  const loadMbh = input.load_mbh !== undefined ? input.load_mbh : (steamLbHr * steam.latentHeatHfgBtuLb) / 1000;
  const steamVolumetricFlowCfm = (steamLbHr * steam.specificVolumeVgFt3Lb) / 60;

  const totalEquivLengthFt = input.equiv_length_ft * (1 + input.fittings_pct / 100);
  const maxVelocityFpm = input.max_velocity_fpm ?? defaultSteamMaxVelocityFpm(regime, input.service);
  const maxDpPsiPer100Ft = input.max_dp_psi_per_100ft ?? defaultSteamMaxDpPsiPer100Ft(input.inlet_psig);
  const maxTotalDpPsi = input.max_total_dp_psi ?? null;

  const mode: "auto_size" | "check" = input.nominal_pipe_in !== undefined ? "check" : "auto_size";
  const candidates =
    input.nominal_pipe_in !== undefined ? [lookupAsmePipe(input.nominal_pipe_in)] : ASME_B36_10M_PIPES;

  let selectedEval: SteamHydraulicEvaluation | null = null;
  for (const pipe of candidates) {
    const ev = evaluateSteamPipe(
      pipe,
      input.schedule,
      steamLbHr,
      steam,
      totalEquivLengthFt,
      maxVelocityFpm,
      maxDpPsiPer100Ft,
      maxTotalDpPsi,
    );
    selectedEval = ev;
    if (ev.passes) break;
  }
  if (!selectedEval) {
    throw new RangeError("No ASME B36.10M pipe candidates available for steam supply sizing.");
  }

  // Optional flash steam calculation when trap_downstream_psig is provided
  let flash: FlashSteamResult | null = null;
  if (input.trap_downstream_psig !== undefined) {
    const down = saturatedSteamProperties(input.trap_downstream_psig, input.barometric_psia);
    const rawFrac = Math.max(0, (steam.enthalpyLiquidHfBtuLb - down.enthalpyLiquidHfBtuLb) / down.latentHeatHfgBtuLb);
    const flashSteamLbHr = steamLbHr * rawFrac;
    const liquidCondensateLbHr = steamLbHr - flashSteamLbHr;
    flash = {
      downstreamPsig: input.trap_downstream_psig,
      downstreamPsia: down.pressurePsia,
      downstreamSaturationTempF: down.saturationTempF,
      flashFractionPct: rawFrac * 100,
      flashSteamLbHr,
      flashSteamCfm: (flashSteamLbHr * down.specificVolumeVgFt3Lb) / 60,
      liquidCondensateLbHr,
      liquidCondensateGpm: (liquidCondensateLbHr * down.specificVolumeVfFt3Lb * GAL_PER_FT3) / 60,
    };
  }

  const condensateReturn = sizeCondensateReturn(input, steamLbHr, steam, flash);
  const overallPasses = selectedEval.passes && (condensateReturn === null || condensateReturn.passes);

  const detail: SteamPipeSizingDetail = {
    mode,
    regime,
    service: input.service,
    schedule: input.schedule,
    steam,
    loadSource,
    steamLbHr,
    loadMbh,
    steamVolumetricFlowCfm,
    baseEquivLengthFt: input.equiv_length_ft,
    fittingsPct: input.fittings_pct,
    totalEquivLengthFt,
    maxVelocityFpm,
    maxDpPsiPer100Ft,
    maxTotalDpPsi,
    supply: {
      nominalPipeIn: selectedEval.pipe.nominalIn,
      nominalPipeLabel: selectedEval.pipe.label,
      internalDiameterIn: selectedEval.internalDiameterIn,
      velocityFpm: selectedEval.velocityFpm,
      velocityFps: selectedEval.velocityFps,
      dpBabcockPsiPer100Ft: selectedEval.dpBabcockPsiPer100Ft,
      dpDarcyPsiPer100Ft: selectedEval.dpDarcyPsiPer100Ft,
      reynoldsNumber: selectedEval.reynoldsNumber,
      darcyFrictionFactor: selectedEval.darcyFrictionFactor,
      totalDpPsi: selectedEval.totalDpPsi,
      totalDpDarcyPsi: selectedEval.totalDpDarcyPsi,
      outletPsig: selectedEval.outletPsig,
      velocityUtilization: selectedEval.velocityUtilization,
      dpUtilization: selectedEval.dpUtilization,
      velocityPasses: selectedEval.velocityPasses,
      dpRatePasses: selectedEval.dpRatePasses,
      totalDpPasses: selectedEval.totalDpPasses,
      outletPressurePasses: selectedEval.outletPressurePasses,
      passes: selectedEval.passes,
    },
    flash,
    condensateReturn,
    passes: overallPasses,
  };

  const values: CalcValue[] = [
    { key: "inlet_psia", label: "Inlet absolute pressure", value: round(steam.pressurePsia, 3), unit: "psi", cite: [CITE_IAPWS] },
    { key: "saturation_temp_f", label: "Saturation temperature", value: round(steam.saturationTempF, 2), unit: "degF", cite: [CITE_IAPWS] },
    { key: "specific_volume_ft3_lb", label: "Saturated vapor specific volume v_g", value: round(steam.specificVolumeVgFt3Lb, 4), unit: "ft3/lb", cite: [CITE_IAPWS] },
    { key: "density_lb_ft3", label: "Saturated vapor density", value: round(steam.densityVaporLbFt3, 5), unit: "lb/ft3", cite: [CITE_IAPWS] },
    { key: "liquid_enthalpy_btu_lb", label: "Saturated liquid enthalpy h_f", value: round(steam.enthalpyLiquidHfBtuLb, 2), unit: "Btu/lb", cite: [CITE_IAPWS] },
    { key: "latent_heat_btu_lb", label: "Latent heat of vaporization h_fg", value: round(steam.latentHeatHfgBtuLb, 2), unit: "Btu/lb", cite: [CITE_IAPWS] },
    { key: "steam_lb_hr", label: "Steam mass flow rate", value: round(steamLbHr, 2), unit: "lb/h", cite: [CITE_IAPWS] },
    { key: "load_mbh", label: "Thermal steam load", value: round(loadMbh, 2), unit: "mbh", cite: [CITE_IAPWS] },
    { key: "steam_cfm", label: "Steam volumetric flow rate", value: round(steamVolumetricFlowCfm, 2), unit: "cfm", cite: [CITE_IAPWS] },
    { key: "regime", label: "Steam pressure regime", value: regime, unit: null, cite: [CITE_VEL_LIMITS] },
    { key: "nominal_pipe_in", label: "Supply nominal pipe size", value: selectedEval.pipe.nominalIn, unit: "in", cite: [CITE_ASME_PIPE] },
    { key: "internal_diameter_in", label: "Supply pipe internal diameter", value: round(selectedEval.internalDiameterIn, 3), unit: "in", cite: [CITE_ASME_PIPE] },
    { key: "total_equiv_length_ft", label: "Total equivalent length", value: round(totalEquivLengthFt, 1), unit: "ft", cite: [CITE_BABCOCK] },
    { key: "velocity_fpm", label: "Steam velocity", value: round(selectedEval.velocityFpm, 1), unit: "fpm", cite: [CITE_VEL_LIMITS] },
    { key: "max_velocity_fpm", label: "Allowable steam velocity", value: round(maxVelocityFpm, 1), unit: "fpm", cite: [CITE_VEL_LIMITS] },
    { key: "velocity_utilization", label: "Steam velocity utilization", value: round(selectedEval.velocityUtilization, 4), unit: "ratio", cite: [CITE_VEL_LIMITS] },
    { key: "dp_babcock_psi_per_100ft", label: "Pressure drop rate (Babcock/Unwin)", value: round(selectedEval.dpBabcockPsiPer100Ft, 4), unit: "psi_per_100ft", cite: [CITE_BABCOCK] },
    { key: "dp_darcy_psi_per_100ft", label: "Pressure drop rate (Darcy–Weisbach)", value: round(selectedEval.dpDarcyPsiPer100Ft, 4), unit: "psi_per_100ft", cite: [CITE_DARCY] },
    { key: "max_dp_psi_per_100ft", label: "Allowable pressure drop rate", value: round(maxDpPsiPer100Ft, 4), unit: "psi_per_100ft", cite: [CITE_VEL_LIMITS] },
    { key: "dp_utilization", label: "Pressure drop rate utilization", value: round(selectedEval.dpUtilization, 4), unit: "ratio", cite: [CITE_BABCOCK] },
    { key: "reynolds_number", label: "Steam Reynolds number", value: Math.round(selectedEval.reynoldsNumber), unit: null, cite: [CITE_DARCY] },
    { key: "darcy_friction_factor", label: "Colebrook–White friction factor", value: round(selectedEval.darcyFrictionFactor, 5), unit: "ratio", cite: [CITE_DARCY] },
    { key: "total_dp_psi", label: "Total run pressure drop (Babcock)", value: round(selectedEval.totalDpPsi, 4), unit: "psi", cite: [CITE_BABCOCK] },
    { key: "outlet_psig", label: "Outlet gauge pressure", value: round(selectedEval.outletPsig, 3), unit: "psi", cite: [CITE_BABCOCK] },
    ...(flash
      ? [
          { key: "flash_steam_pct", label: "Flash steam percentage", value: round(flash.flashFractionPct, 2), unit: "pct" as const, cite: [CITE_FLASH] },
          { key: "flash_steam_lb_hr", label: "Flash steam mass rate", value: round(flash.flashSteamLbHr, 2), unit: "lb/h" as const, cite: [CITE_FLASH] },
          { key: "flash_steam_cfm", label: "Flash steam volumetric flow", value: round(flash.flashSteamCfm, 2), unit: "cfm" as const, cite: [CITE_FLASH] },
          { key: "condensate_gpm", label: "Liquid condensate flow", value: round(flash.liquidCondensateGpm, 2), unit: "gpm" as const, cite: [CITE_FLASH] },
        ]
      : []),
    ...(condensateReturn
      ? [
          { key: "return_nominal_pipe_in", label: "Condensate return nominal pipe size", value: condensateReturn.nominalPipeIn, unit: "in" as const, cite: [CITE_RETURN, CITE_ASME_PIPE] },
          { key: "return_internal_diameter_in", label: "Condensate return internal diameter", value: round(condensateReturn.internalDiameterIn, 3), unit: "in" as const, cite: [CITE_ASME_PIPE] },
          ...(!flash
            ? [{ key: "condensate_gpm", label: "Condensate volumetric flow", value: round(condensateReturn.condensateGpm, 2), unit: "gpm" as const, cite: [CITE_RETURN] }]
            : []),
          ...(condensateReturn.liquidVelocityFps !== null
            ? [{ key: "return_liquid_velocity_fps", label: "Condensate liquid velocity", value: round(condensateReturn.liquidVelocityFps, 3), unit: "fps" as const, cite: [CITE_RETURN] }]
            : []),
          ...(condensateReturn.dpPsiPer100Ft !== null
            ? [{ key: "return_dp_psi_per_100ft", label: "Condensate return pressure drop", value: round(condensateReturn.dpPsiPer100Ft, 4), unit: "psi_per_100ft" as const, cite: [CITE_RETURN] }]
            : []),
          ...(condensateReturn.flashVelocityFpm !== null
            ? [{ key: "return_flash_velocity_fpm", label: "Return flash-steam velocity", value: round(condensateReturn.flashVelocityFpm, 1), unit: "fpm" as const, cite: [CITE_FLASH, CITE_RETURN] }]
            : []),
          { key: "return_passes", label: "Condensate return check passes", value: condensateReturn.passes, unit: null, cite: [CITE_RETURN] },
        ]
      : []),
    { key: "passes", label: "Overall steam & condensate sizing passes", value: overallPasses, unit: null, cite: [CITE_BABCOCK, CITE_VEL_LIMITS] },
  ];

  const steps: CalcStep[] = [
    {
      label: "Saturated steam properties (IAPWS-95)",
      detail: `${input.inlet_psig} psig (${round(steam.pressurePsia, 3)} psia): T_sat = ${round(steam.saturationTempF, 2)} °F, v_g = ${round(steam.specificVolumeVgFt3Lb, 4)} ft³/lb, h_f = ${round(steam.enthalpyLiquidHfBtuLb, 2)} BTU/lb, h_fg = ${round(steam.latentHeatHfgBtuLb, 2)} BTU/lb`,
      cite: [CITE_IAPWS],
    },
    {
      label: "Steam mass & volumetric flow",
      detail:
        loadSource === "load_mbh"
          ? `${round(loadMbh, 2)} MBH / ${round(steam.latentHeatHfgBtuLb, 2)} BTU/lb = ${round(steamLbHr, 2)} lb/hr (${round(steamVolumetricFlowCfm, 1)} cfm)`
          : `${round(steamLbHr, 2)} lb/hr = ${round(loadMbh, 2)} MBH (${round(steamVolumetricFlowCfm, 1)} cfm)`,
      cite: [CITE_IAPWS],
    },
    {
      label: `Supply pipe ${mode === "auto_size" ? "selection" : "check"} (${selectedEval.pipe.label} ${input.schedule.toUpperCase()}, ID ${selectedEval.internalDiameterIn} in.)`,
      detail: `V = ${round(selectedEval.velocityFpm, 1)} fpm vs ${round(maxVelocityFpm, 0)} fpm limit (util ${round(selectedEval.velocityUtilization, 3)}); Babcock dP = ${round(selectedEval.dpBabcockPsiPer100Ft, 4)} psi/100 ft vs ${round(maxDpPsiPer100Ft, 4)} limit (Darcy–Weisbach cross-check = ${round(selectedEval.dpDarcyPsiPer100Ft, 4)} psi/100 ft, Re = ${Math.round(selectedEval.reynoldsNumber)}, f = ${round(selectedEval.darcyFrictionFactor, 5)})`,
      cite: [CITE_BABCOCK, CITE_DARCY, CITE_ASME_PIPE, CITE_VEL_LIMITS],
    },
    {
      label: `Run pressure drop (${round(totalEquivLengthFt, 1)} ft equiv.)`,
      detail: `Total dP = ${round(selectedEval.totalDpPsi, 4)} psi => outlet P = ${round(selectedEval.outletPsig, 3)} psig (${selectedEval.passes ? "PASS" : "FAIL"})`,
      cite: [CITE_BABCOCK],
    },
  ];

  if (flash) {
    steps.push({
      label: `Flash steam across trap (${input.inlet_psig} -> ${flash.downstreamPsig} psig)`,
      detail: `f_flash = ${round(flash.flashFractionPct, 2)}% => ${round(flash.flashSteamLbHr, 2)} lb/hr flash steam (${round(flash.flashSteamCfm, 1)} cfm) and ${round(flash.liquidCondensateLbHr, 2)} lb/hr liquid condensate (${round(flash.liquidCondensateGpm, 2)} gpm)`,
      cite: [CITE_FLASH],
    });
  }

  if (condensateReturn) {
    const retDetail =
      condensateReturn.returnType === "pumped_condensate"
        ? `${condensateReturn.nominalPipeLabel} ${condensateReturn.schedule.toUpperCase()} (ID ${condensateReturn.internalDiameterIn} in.): ${round(condensateReturn.condensateGpm, 2)} gpm, V = ${round(condensateReturn.liquidVelocityFps ?? 0, 3)} ft/s vs ${condensateReturn.maxLiquidVelocityFps} ft/s limit, dP = ${round(condensateReturn.dpPsiPer100Ft ?? 0, 4)} psi/100 ft (${condensateReturn.passes ? "PASS" : "FAIL"})`
        : `${condensateReturn.nominalPipeLabel} ${condensateReturn.schedule.toUpperCase()} (ID ${condensateReturn.internalDiameterIn} in., ${condensateReturn.returnType} at ${condensateReturn.dpGradePsiPer100Ft} psi/100 ft): ${round(condensateReturn.condensateMassLbHr, 1)} lb/hr vs ${condensateReturn.tableCapacityLbHr ?? "N/A"} lb/hr table capacity${condensateReturn.flashVelocityFpm !== null ? `, flash V = ${round(condensateReturn.flashVelocityFpm, 0)} fpm vs ${condensateReturn.maxFlashVelocityFpm} fpm` : ""} (${condensateReturn.passes ? "PASS" : "FAIL"})`;
    steps.push({
      label: `Condensate return ${condensateReturn.mode === "auto_size" ? "selection" : "check"}`,
      detail: retDetail,
      cite: [CITE_RETURN, CITE_ASME_PIPE],
    });
  }

  const issues: CalcIssue[] = [];
  if (!selectedEval.velocityPasses) {
    issues.push({
      severity: "error",
      message: `Steam velocity ${round(selectedEval.velocityFpm, 1)} fpm in ${selectedEval.pipe.label} ${input.schedule.toUpperCase()} exceeds the ${round(maxVelocityFpm, 0)} fpm limit (${input.service}, ${regime}; utilization ${round(selectedEval.velocityUtilization, 3)}).`,
      cite: [CITE_VEL_LIMITS],
    });
  }
  if (!selectedEval.dpRatePasses) {
    issues.push({
      severity: "error",
      message: `Babcock pressure drop rate ${round(selectedEval.dpBabcockPsiPer100Ft, 4)} psi/100 ft in ${selectedEval.pipe.label} ${input.schedule.toUpperCase()} exceeds the ${round(maxDpPsiPer100Ft, 4)} psi/100 ft limit (utilization ${round(selectedEval.dpUtilization, 3)}).`,
      cite: [CITE_BABCOCK, CITE_VEL_LIMITS],
    });
  }
  if (!selectedEval.outletPressurePasses) {
    issues.push({
      severity: "error",
      message: `Total pressure drop ${round(selectedEval.totalDpPsi, 3)} psi drops outlet pressure to ${round(selectedEval.outletPsig, 3)} psig (< 0 psig); upsize pipe or shorten run.`,
      cite: [CITE_BABCOCK],
    });
  } else if (!selectedEval.totalDpPasses) {
    const reasons: string[] = [];
    if (input.inlet_psig > 0 && selectedEval.totalDpPsi >= 0.5 * input.inlet_psig) {
      reasons.push(`equals or exceeds 50% of inlet gauge pressure (${round(0.5 * input.inlet_psig, 2)} psi)`);
    }
    if (maxTotalDpPsi !== null && selectedEval.totalDpPsi > maxTotalDpPsi) {
      reasons.push(`exceeds max_total_dp_psi (${maxTotalDpPsi} psi)`);
    }
    issues.push({
      severity: "error",
      message: `Total pressure drop ${round(selectedEval.totalDpPsi, 3)} psi ${reasons.join(" and ")}.`,
      cite: [CITE_BABCOCK],
    });
  } else if (selectedEval.totalDpPsi / steam.pressurePsia > 0.1) {
    issues.push({
      severity: "warning",
      message: `Total pressure drop (${round(selectedEval.totalDpPsi, 3)} psi) exceeds 10% of absolute inlet pressure (${round(steam.pressurePsia, 2)} psia): steam expansion accelerates downstream velocity; verify with stepped compressible segments.`,
      cite: [CITE_BABCOCK, CITE_DARCY],
    });
  }

  if (condensateReturn) {
    if (condensateReturn.schedule === "sch40") {
      issues.push({
        severity: "warning",
        message: "Condensate return is set to Schedule 40; ASHRAE Ch. 22 and steam piping practice recommend Schedule 80 carbon steel for carbonic-acid corrosion allowance.",
        cite: [CITE_RETURN],
      });
    }
    if (!condensateReturn.passes) {
      issues.push({
        severity: "error",
        message: `Condensate return pipe ${condensateReturn.nominalPipeLabel} ${condensateReturn.schedule.toUpperCase()} (${condensateReturn.returnType}) exceeds design capacity or velocity limits; upsize return piping.`,
        cite: [CITE_RETURN],
      });
    }
  }

  issues.push({
    severity: "info",
    message: "Scope: steady-state saturated steam supply and condensate return sizing only. Thermal expansion loops, drip-leg/trap sizing, startup warm-up condensate loads, ASME B31.1/B31.9 pipe stress, and insulation thickness are not checked here.",
    cite: [],
  });

  return { values, steps, issues, detail };
}

export const STEAM_PIPE_SIZING_EXAMPLE: SteamPipeSizingRawInput = {
  inlet_psig: 15,
  steam_lb_hr: 2500,
  schedule: "sch40",
  service: "main",
  equiv_length_ft: 150,
  return_type: "dry_gravity",
  return_schedule: "sch80",
  trap_downstream_psig: 0,
};

export const STEAM_PIPE_SIZING_CALC = defineCalc({
  id: STEAM_PIPE_SIZING_CALC_ID,
  version: STEAM_PIPE_SIZING_CALC_VERSION,
  domain: "mechanical",
  title: "Saturated steam & condensate return pipe sizing (ASHRAE Ch. 22)",
  summary:
    "ASHRAE Handbook—Fundamentals Ch. 22 saturated steam supply and condensate return pipe sizing (0–250 psig) over ASME B36.10M Schedule 40/80 carbon steel pipe (1/2\" to 12\"). Computes IAPWS-95 saturated steam properties (T_sat, v_g, h_f, h_fg, viscosity), Babcock/Unwin and Darcy–Weisbach (Colebrook–White) pressure drops, ASHRAE Table 16 velocity checks (including 2,000 fpm counterflow risers), adiabatic flash steam percentage/flow across traps, and dry/wet/vacuum gravity or Schedule 80 pumped condensate return pipe sizing.",
  codeFamily: null,
  needsModel: false,
  input: steamPipeSizingInputSchema,
  example: STEAM_PIPE_SIZING_EXAMPLE,
  references: STEAM_PIPE_SIZING_REFERENCES,
  run: (input) => runSteamPipeSizing(input),
});
