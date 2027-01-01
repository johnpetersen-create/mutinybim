// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, methodCite, round } from "@permitzip/bim-calc";
import type { CalcIssue, CalcOutput, CalcStep, CalcValue, Citation } from "@permitzip/bim-calc";
import {
  COMPRESSED_AIR_RECEIVER_CALC_ID,
  COMPRESSED_AIR_RECEIVER_CALC_VERSION,
  COMPRESSED_AIR_RECEIVER_SHEET_ID,
} from "./compressed-air-receiver-id";
import { COMPRESSED_AIR_RECEIVER_REFERENCES } from "./compressed-air-receiver-references";

export { COMPRESSED_AIR_RECEIVER_CALC_ID, COMPRESSED_AIR_RECEIVER_CALC_VERSION, COMPRESSED_AIR_RECEIVER_SHEET_ID };

/**
 * ASPE Plumbing Engineering Design Handbook (Vol. 3, Ch. 4 Compressed Air
 * Systems) & CAGI (Compressed Air and Gas Institute) air receiver tank sizing,
 * compressor duty-cycle & specific-power estimation, refrigerated/desiccant
 * dryer purge allowance, and distribution header velocity & Harris friction
 * loss calculation (`plumbing.compressed_air_receiver`, v1.0.0).
 *
 * Scope: single compressed-air plant (compressor, dryer, receiver, and main
 * distribution header). Multi-loop ring network balancing is handled by the
 * separate model-read tool `plumbing.compressed_air_loop`.
 */

export const GAL_PER_CUFT = 7.48052;
export const STANDARD_TEMP_RANKINE = 528;
export const NOMINAL_SCFM_PER_BHP_AT_100_PSIG = 4.5;
export const DEFAULT_HEATLESS_PURGE_FRACTION = 0.15;
export const ISENTROPIC_EXPONENT_FACTOR = 0.2857; // (k - 1) / k for dry air (k = 1.4)
const REF_COMPRESSION_RATIO_100_PSIG = (100 + 14.7) / 14.7;
const REF_POWER_TERM = Math.pow(REF_COMPRESSION_RATIO_100_PSIG, ISENTROPIC_EXPONENT_FACTOR) - 1;

/** Standard vertical/horizontal ASME air receiver tank sizes in US gallons. */
export const STANDARD_ASME_RECEIVER_GAL = [
  30, 60, 80, 120, 200, 240, 400, 500, 660, 1060, 1550, 2100,
] as const;

export const CONTROL_MODE_GAL_PER_SCFM = {
  load_unload: 3.5,
  modulating: 2.5,
  vsd: 1.5,
} as const;

export const CONTROL_MODE_LABELS = {
  load_unload: "Load / Unload",
  modulating: "Inlet Modulating",
  vsd: "Variable Speed Drive (VSD)",
} as const;

export const DRYER_TYPE_LABELS = {
  refrigerated: "Refrigerated (35-40 F PDP)",
  desiccant_heatless: "Heatless Desiccant (-40 F PDP)",
  none: "None (Wet Air)",
} as const;

export const COMPRESSED_AIR_INPUTS_NOTE =
  "Inputs are engineering design values entered on the calc (demand SCFM, duty cycle, leakage, growth, dryer type, cut-out/cut-in pressures, barometric pressure, pump-down time, header bore, and equivalent length).";

export const COMPRESSED_AIR_SCOPE_NOTE =
  "Single-plant receiver storage, compressor duty-cycle/BHP, dryer purge sizing, and straight/equivalent-length header velocity and Harris friction loss. Looped ring balance, aftercooler heat rejection, and ASME Section VIII shell thickness are out of scope.";

const CITE_CAGI_RECEIVER: Citation = methodCite(
  "CAGI / ASPE Vol. 3 Ch. 4",
  "Receiver volume V = max(t * (Q_peak - C_net) * P0 / (P1 - P2) * 7.48052, gal_per_scfm * C)",
);
const CITE_ASPE_DEMAND: Citation = methodCite(
  "ASPE Vol. 3 Ch. 4",
  "Design demand with leakage allowance, future growth factor, desiccant purge air, and compressor duty cycle",
);
const CITE_ASPE_VELOCITY: Citation = methodCite(
  "ASPE Vol. 3 Ch. 4",
  "Actual flow Q_acfm = Q_scfm * (P0 / (P2 + P0)) * (T_R / 528); header velocity V = (Q_acfm / 60) / A (recommended 20-30 fps)",
);
const CITE_HARRIS_FRICTION: Citation = methodCite(
  "Harris / ASPE Vol. 3 Ch. 4",
  "Header friction loss dP = 0.1025 * L_eq * (Q_scfm / 60)^2 / (r_comp * d_in^5.31) where r_comp = (P1 + P0) / P0",
);
const CITE_CAGI_POWER: Citation = methodCite(
  "CAGI Compressed Air & Gas Handbook",
  "Specific power estimate anchored at 4.5 SCFM/BHP (100 psig) scaled by isentropic compression ratio factor",
);

export type CompressedAirDryerType = "refrigerated" | "desiccant_heatless" | "none";
export type CompressedAirControlMode = "load_unload" | "modulating" | "vsd";
export type CompressedAirStatus = "PASS" | "FAIL";

export const compressedAirReceiverInputSchema = z
  .object({
    mark: z.string().trim().min(1).max(40).optional().describe("Equipment or system mark (e.g. CA-1)."),
    peak_demand_scfm: z
      .number()
      .positive()
      .max(100_000)
      .optional()
      .describe("Peak intermittent or burst demand in SCFM before leakage and growth factors."),
    average_demand_scfm: z
      .number()
      .positive()
      .max(100_000)
      .optional()
      .describe("Continuous average system demand in SCFM before leakage and growth factors."),
    compressor_capacity_scfm: z
      .number()
      .positive()
      .max(100_000)
      .optional()
      .describe("Installed compressor delivery C in SCFM; omit to auto-size from average demand and duty cycle."),
    duty_cycle_fraction: z
      .number()
      .gt(0)
      .max(1)
      .default(0.7)
      .describe("Target continuous compressor duty cycle for auto-sizing (default 0.70)."),
    max_duty_cycle_fraction: z
      .number()
      .gt(0)
      .max(1)
      .default(0.8)
      .describe("Maximum allowable continuous compressor duty cycle (default 0.80)."),
    leakage_allowance_fraction: z
      .number()
      .min(0)
      .max(0.5)
      .default(0.1)
      .describe("System leakage allowance fraction (default 0.10 = 10%)."),
    future_growth_factor: z
      .number()
      .min(1)
      .max(3)
      .default(1.15)
      .describe("Future demand growth multiplier (default 1.15 = +15%)."),
    dryer_type: z
      .enum(["refrigerated", "desiccant_heatless", "none"])
      .default("refrigerated")
      .describe("Air dryer type: refrigerated (0% purge), desiccant_heatless (~15% purge), or none."),
    dryer_purge_fraction: z
      .number()
      .min(0)
      .max(0.35)
      .optional()
      .describe("Optional desiccant dryer purge fraction override (default 0.15 for desiccant_heatless, 0 otherwise)."),
    control_mode: z
      .enum(["load_unload", "modulating", "vsd"])
      .default("load_unload")
      .describe("Compressor control mode setting the receiver cycling floor (gal/SCFM)."),
    gal_per_scfm_override: z
      .number()
      .min(0.5)
      .max(15)
      .optional()
      .describe("Optional explicit receiver cycling storage factor override in gal/SCFM."),
    receiver_pressure_psig: z
      .number()
      .positive()
      .max(500)
      .default(120)
      .describe("Receiver cut-out / upper storage pressure P1 in psig (default 120)."),
    min_system_pressure_psig: z
      .number()
      .positive()
      .max(500)
      .default(95)
      .describe("Cut-in / minimum usable system pressure P2 in psig (default 95)."),
    atmospheric_pressure_psia: z
      .number()
      .min(8)
      .max(16)
      .default(14.7)
      .describe("Local barometric pressure P0 in psia (default 14.7 at sea level; altitude-adjustable)."),
    storage_time_min: z
      .number()
      .min(0)
      .max(60)
      .default(2.0)
      .describe("Pump-down / peak surge duration t in minutes (default 2.0)."),
    provided_receiver_gal: z
      .number()
      .positive()
      .max(50_000)
      .optional()
      .describe("Provided ASME air receiver tank volume in US gallons; omit to select next standard ASME size."),
    distribution_pipe_id_in: z
      .number()
      .positive()
      .max(36)
      .describe("Actual internal diameter of the distribution header in inches."),
    equivalent_length_ft: z
      .number()
      .positive()
      .max(50_000)
      .describe("Total equivalent length of the distribution header (pipe + fittings) in feet."),
    air_temperature_f: z
      .number()
      .min(32)
      .max(200)
      .default(68)
      .describe("Flowing air temperature in distribution header in deg F (default 68 F = 528 R)."),
    max_velocity_fps: z
      .number()
      .positive()
      .max(150)
      .default(30)
      .describe("Maximum allowable header velocity in ft/s (ASPE recommended 20-30 fps, default 30)."),
    max_friction_loss_psi: z
      .number()
      .positive()
      .max(50)
      .optional()
      .describe("Maximum allowable distribution header friction loss in psi (default min(2.0 psi, 3% of P2))."),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.peak_demand_scfm === undefined && data.average_demand_scfm === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["peak_demand_scfm"],
        message: "Provide at least one of peak_demand_scfm or average_demand_scfm.",
      });
    }
    if (
      data.peak_demand_scfm !== undefined &&
      data.average_demand_scfm !== undefined &&
      data.peak_demand_scfm < data.average_demand_scfm
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["peak_demand_scfm"],
        message: "peak_demand_scfm must be greater than or equal to average_demand_scfm.",
      });
    }
    if (data.min_system_pressure_psig >= data.receiver_pressure_psig) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["min_system_pressure_psig"],
        message: "min_system_pressure_psig (P2) must be strictly less than receiver_pressure_psig (P1).",
      });
    }
    if (data.dryer_purge_fraction !== undefined && data.dryer_purge_fraction > 0 && data.dryer_type !== "desiccant_heatless") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["dryer_purge_fraction"],
        message: "dryer_purge_fraction > 0 applies only when dryer_type is desiccant_heatless.",
      });
    }
    if (data.duty_cycle_fraction > data.max_duty_cycle_fraction) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["duty_cycle_fraction"],
        message: "duty_cycle_fraction cannot exceed max_duty_cycle_fraction.",
      });
    }
  });

export type CompressedAirReceiverInput = z.input<typeof compressedAirReceiverInputSchema>;
export type ParsedCompressedAirReceiverInput = z.output<typeof compressedAirReceiverInputSchema>;

export interface CompressedAirReceiverChecks {
  readonly dutyCycleOk: boolean;
  readonly receiverVolumeOk: boolean;
  readonly headerVelocityOk: boolean;
  readonly headerFrictionOk: boolean;
}

export interface CompressedAirReceiverDetail {
  readonly mark: string | null;
  readonly status: CompressedAirStatus;
  readonly overallPass: boolean;
  readonly failedChecks: readonly string[];
  readonly demandMode: "average_and_peak" | "peak_burst_with_compressor";
  readonly baseAverageDemandScfm: number | null;
  readonly basePeakDemandScfm: number;
  readonly leakageAllowanceFraction: number;
  readonly futureGrowthFactor: number;
  readonly designAverageScfm: number | null;
  readonly designPeakScfm: number;
  readonly dryerType: CompressedAirDryerType;
  readonly dryerTypeLabel: string;
  readonly dryerPurgeFraction: number;
  readonly dryerPurgeScfm: number;
  readonly dryerRatedScfm: number;
  readonly totalAverageLoadScfm: number | null;
  readonly targetDutyCycleFraction: number;
  readonly maxDutyCycleFraction: number;
  readonly compressorAutoSized: boolean;
  readonly requiredCompressorScfm: number;
  readonly effectiveCompressorScfm: number;
  readonly netCompressorScfm: number;
  readonly actualDutyCycleFraction: number | null;
  readonly surgeDeficitScfm: number;
  readonly controlMode: CompressedAirControlMode;
  readonly controlModeLabel: string;
  readonly galPerScfmFactor: number;
  readonly receiverPressurePsig: number;
  readonly minSystemPressurePsig: number;
  readonly pressureBandPsi: number;
  readonly atmosphericPressurePsia: number;
  readonly storageTimeMin: number;
  readonly surgeReceiverCuft: number;
  readonly surgeReceiverGal: number;
  readonly controlFloorReceiverCuft: number;
  readonly controlFloorReceiverGal: number;
  readonly requiredReceiverCuft: number;
  readonly requiredReceiverGal: number;
  readonly governingReceiverBasis: "surge_storage" | "control_cycling_floor";
  readonly recommendedReceiverGal: number | null;
  readonly parallelTanksRecommended: number;
  readonly providedReceiverGal: number | null;
  readonly evaluatedReceiverGal: number;
  readonly receiverAutoSelected: boolean;
  readonly receiverUtilization: number;
  readonly distributionPipeIdIn: number;
  readonly equivalentLengthFt: number;
  readonly airTemperatureF: number;
  readonly airTemperatureRankine: number;
  readonly compressionRatio: number;
  readonly headerAcfm: number;
  readonly headerAreaFt2: number;
  readonly headerVelocityFps: number;
  readonly maxVelocityFps: number;
  readonly headerFrictionPsi: number;
  readonly maxFrictionLossPsi: number;
  readonly specificScfmPerBhp: number;
  readonly estimatedCompressorBhp: number;
  readonly checks: CompressedAirReceiverChecks;
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
}

export class CompressedAirReceiverInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CompressedAirReceiverInputError";
  }
}

export function selectStandardAsmeReceiverGal(requiredGal: number): {
  readonly recommendedGal: number | null;
  readonly parallelTanks: number;
} {
  for (const size of STANDARD_ASME_RECEIVER_GAL) {
    if (size >= requiredGal) {
      return { recommendedGal: size, parallelTanks: 1 };
    }
  }
  const largest = STANDARD_ASME_RECEIVER_GAL[STANDARD_ASME_RECEIVER_GAL.length - 1] ?? 2100;
  return { recommendedGal: null, parallelTanks: Math.ceil(requiredGal / largest) };
}

export function runCompressedAirReceiver(rawInput: CompressedAirReceiverInput): CalcOutput<CompressedAirReceiverDetail> {
  const parsedResult = compressedAirReceiverInputSchema.safeParse(rawInput);
  if (!parsedResult.success) {
    const first = parsedResult.error.issues[0];
    throw new CompressedAirReceiverInputError(
      first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "Invalid compressed air receiver inputs.",
    );
  }
  const input: ParsedCompressedAirReceiverInput = parsedResult.data;

  const scaleFactor = (1 + input.leakage_allowance_fraction) * input.future_growth_factor;
  const purgeFraction =
    input.dryer_purge_fraction !== undefined
      ? input.dryer_purge_fraction
      : input.dryer_type === "desiccant_heatless"
        ? DEFAULT_HEATLESS_PURGE_FRACTION
        : 0;

  const rawPeakDemand = input.peak_demand_scfm ?? input.average_demand_scfm;
  if (rawPeakDemand === undefined) {
    throw new CompressedAirReceiverInputError("Provide at least one of peak_demand_scfm or average_demand_scfm.");
  }

  const isPeakBurstOnly = input.average_demand_scfm === undefined && input.compressor_capacity_scfm !== undefined;
  const demandMode: CompressedAirReceiverDetail["demandMode"] = isPeakBurstOnly
    ? "peak_burst_with_compressor"
    : "average_and_peak";

  const baseAverageDemandScfm = isPeakBurstOnly ? null : (input.average_demand_scfm ?? rawPeakDemand);
  const basePeakDemandScfm = rawPeakDemand;

  const designAverageScfm = baseAverageDemandScfm !== null ? baseAverageDemandScfm * scaleFactor : null;
  const designPeakScfm = basePeakDemandScfm * scaleFactor;

  const purgeBaseScfm = designAverageScfm ?? designPeakScfm;
  const dryerPurgeScfm = purgeBaseScfm * purgeFraction;
  const totalAverageLoadScfm = designAverageScfm !== null ? designAverageScfm + dryerPurgeScfm : null;

  const compressorAutoSized = input.compressor_capacity_scfm === undefined;
  const requiredCompressorScfm =
    totalAverageLoadScfm !== null
      ? totalAverageLoadScfm / input.duty_cycle_fraction
      : (input.compressor_capacity_scfm ?? 0);
  const effectiveCompressorScfm = input.compressor_capacity_scfm ?? requiredCompressorScfm;
  const netCompressorScfm = effectiveCompressorScfm - dryerPurgeScfm;
  const actualDutyCycleFraction =
    totalAverageLoadScfm !== null ? totalAverageLoadScfm / effectiveCompressorScfm : null;

  const surgeDeficitScfm = Math.max(0, designPeakScfm - netCompressorScfm);
  const pressureBandPsi = input.receiver_pressure_psig - input.min_system_pressure_psig;
  const surgeReceiverCuft =
    surgeDeficitScfm > 0 && input.storage_time_min > 0
      ? (input.storage_time_min * surgeDeficitScfm * input.atmospheric_pressure_psia) / pressureBandPsi
      : 0;
  const surgeReceiverGal = surgeReceiverCuft * GAL_PER_CUFT;

  const galPerScfmFactor = input.gal_per_scfm_override ?? CONTROL_MODE_GAL_PER_SCFM[input.control_mode];
  const controlFloorReceiverGal = galPerScfmFactor * effectiveCompressorScfm;
  const controlFloorReceiverCuft = controlFloorReceiverGal / GAL_PER_CUFT;

  const governingReceiverBasis: CompressedAirReceiverDetail["governingReceiverBasis"] =
    surgeReceiverGal > controlFloorReceiverGal ? "surge_storage" : "control_cycling_floor";
  const requiredReceiverGal = Math.max(surgeReceiverGal, controlFloorReceiverGal);
  const requiredReceiverCuft = requiredReceiverGal / GAL_PER_CUFT;

  const asmeSelection = selectStandardAsmeReceiverGal(requiredReceiverGal);
  const providedReceiverGal = input.provided_receiver_gal ?? null;
  const receiverAutoSelected = providedReceiverGal === null;
  const evaluatedReceiverGal =
    providedReceiverGal ?? asmeSelection.recommendedGal ?? Math.ceil(requiredReceiverGal);
  const receiverUtilization = requiredReceiverGal / evaluatedReceiverGal;

  const airTemperatureRankine = input.air_temperature_f + 460;
  const compressionRatio = (input.receiver_pressure_psig + input.atmospheric_pressure_psia) / input.atmospheric_pressure_psia;
  const headerAcfm =
    designPeakScfm *
    (input.atmospheric_pressure_psia / (input.min_system_pressure_psig + input.atmospheric_pressure_psia)) *
    (airTemperatureRankine / STANDARD_TEMP_RANKINE);
  const headerAreaFt2 = (Math.PI / 4) * Math.pow(input.distribution_pipe_id_in / 12, 2);
  const headerVelocityFps = headerAcfm / 60 / headerAreaFt2;

  const headerScfs = designPeakScfm / 60;
  const headerFrictionPsi =
    (0.1025 * input.equivalent_length_ft * headerScfs * headerScfs) /
    (compressionRatio * Math.pow(input.distribution_pipe_id_in, 5.31));
  const maxFrictionLossPsi =
    input.max_friction_loss_psi ?? Math.min(2.0, round(0.03 * input.min_system_pressure_psig, 3));

  const powerFactor = (Math.pow(compressionRatio, ISENTROPIC_EXPONENT_FACTOR) - 1) / REF_POWER_TERM;
  const specificScfmPerBhp = NOMINAL_SCFM_PER_BHP_AT_100_PSIG / powerFactor;
  const estimatedCompressorBhp = effectiveCompressorScfm / specificScfmPerBhp;
  const dryerRatedScfm = input.dryer_type === "none" ? 0 : Math.max(effectiveCompressorScfm, designPeakScfm);

  const dutyCycleOk =
    netCompressorScfm > 0 &&
    (actualDutyCycleFraction === null || actualDutyCycleFraction <= input.max_duty_cycle_fraction);
  const receiverVolumeOk = providedReceiverGal === null || providedReceiverGal >= requiredReceiverGal;
  const headerVelocityOk = headerVelocityFps <= input.max_velocity_fps;
  const headerFrictionOk = headerFrictionPsi <= maxFrictionLossPsi;

  const failedChecks: string[] = [];
  if (!dutyCycleOk) failedChecks.push("compressor_duty_cycle");
  if (!receiverVolumeOk) failedChecks.push("receiver_volume");
  if (!headerVelocityOk) failedChecks.push("header_velocity");
  if (!headerFrictionOk) failedChecks.push("header_friction");

  const overallPass = failedChecks.length === 0;
  const status: CompressedAirStatus = overallPass ? "PASS" : "FAIL";

  const warnings: string[] = [];
  const issues: CalcIssue[] = [];

  if (!dutyCycleOk) {
    const msg =
      netCompressorScfm <= 0
        ? `Provided compressor capacity (${round(effectiveCompressorScfm, 1)} SCFM) does not cover dryer purge demand (${round(dryerPurgeScfm, 1)} SCFM).`
        : `Compressor duty cycle ${round((actualDutyCycleFraction ?? 0) * 100, 1)}% exceeds maximum ${round(input.max_duty_cycle_fraction * 100, 1)}% (required >= ${round(requiredCompressorScfm, 1)} SCFM at ${round(input.duty_cycle_fraction * 100, 0)}% target duty).`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_ASPE_DEMAND] });
  }
  if (!receiverVolumeOk && providedReceiverGal !== null) {
    const recText =
      asmeSelection.recommendedGal !== null
        ? `Select at least a ${asmeSelection.recommendedGal} gal standard ASME receiver.`
        : `Required volume exceeds 2,100 gal single tank; use ${asmeSelection.parallelTanks}x 2,100 gal parallel ASME receivers.`;
    const msg = `Provided receiver (${round(providedReceiverGal, 1)} gal) is smaller than required ${round(requiredReceiverGal, 1)} gal (${governingReceiverBasis === "surge_storage" ? "pump-down surge governs" : "compressor cycling floor governs"}). ${recText}`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_CAGI_RECEIVER] });
  }
  if (asmeSelection.recommendedGal === null) {
    const msg = `Required receiver volume (${round(requiredReceiverGal, 1)} gal) exceeds the largest single standard ASME receiver (2,100 gal); specify ${asmeSelection.parallelTanks}x 2,100 gal tanks in parallel.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_CAGI_RECEIVER] });
  }
  if (!headerVelocityOk) {
    const msg = `Distribution header velocity (${round(headerVelocityFps, 2)} fps) exceeds maximum ${round(input.max_velocity_fps, 1)} fps; increase header pipe bore above ${input.distribution_pipe_id_in} in.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_ASPE_VELOCITY] });
  }
  if (!headerFrictionOk) {
    const msg = `Distribution header Harris friction loss (${round(headerFrictionPsi, 3)} psi) exceeds allowable ${round(maxFrictionLossPsi, 2)} psi over ${input.equivalent_length_ft} ft equivalent length; upsize header bore.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_HARRIS_FRICTION] });
  }

  const assumptions: string[] = [
    `Dryer: ${DRYER_TYPE_LABELS[input.dryer_type]} (purge allowance ${round(purgeFraction * 100, 1)}%).`,
    `Control mode: ${CONTROL_MODE_LABELS[input.control_mode]} (${galPerScfmFactor} gal/SCFM cycling floor).`,
    `Pressure band: cut-out P1 = ${input.receiver_pressure_psig} psig, cut-in P2 = ${input.min_system_pressure_psig} psig, barometric P0 = ${input.atmospheric_pressure_psia} psia.`,
    `Header air temperature: ${input.air_temperature_f} F (${airTemperatureRankine} R vs 528 R standard).`,
    `Max header friction loss limit: ${round(maxFrictionLossPsi, 2)} psi${input.max_friction_loss_psi === undefined ? " (default min(2.0 psi, 3% of P2))" : " (explicit)"}.`,
  ];

  const values: CalcValue[] = [
    { key: "design_peak_scfm", label: "Design peak air demand", value: round(designPeakScfm, 3), unit: "cfm", cite: [CITE_ASPE_DEMAND] },
    { key: "dryer_purge_scfm", label: "Dryer regeneration purge air", value: round(dryerPurgeScfm, 3), unit: "cfm", cite: [CITE_ASPE_DEMAND] },
    { key: "required_compressor_scfm", label: "Required compressor capacity", value: round(requiredCompressorScfm, 3), unit: "cfm", cite: [CITE_ASPE_DEMAND] },
    { key: "effective_compressor_scfm", label: "Evaluated compressor capacity", value: round(effectiveCompressorScfm, 3), unit: "cfm", cite: [CITE_ASPE_DEMAND] },
    {
      key: "duty_cycle_fraction",
      label: "Actual compressor duty cycle",
      value: actualDutyCycleFraction === null ? null : round(actualDutyCycleFraction, 4),
      unit: "ratio",
      cite: [CITE_ASPE_DEMAND],
    },
    { key: "surge_receiver_gal", label: "Pump-down surge receiver volume", value: round(surgeReceiverGal, 2), unit: "gal", cite: [CITE_CAGI_RECEIVER] },
    { key: "control_floor_receiver_gal", label: "Control cycling floor receiver volume", value: round(controlFloorReceiverGal, 2), unit: "gal", cite: [CITE_CAGI_RECEIVER] },
    { key: "required_receiver_gal", label: "Governing required receiver volume", value: round(requiredReceiverGal, 2), unit: "gal", cite: [CITE_CAGI_RECEIVER] },
    { key: "required_receiver_cuft", label: "Governing required receiver volume (ft3)", value: round(requiredReceiverCuft, 3), unit: "ft3", cite: [CITE_CAGI_RECEIVER] },
    { key: "recommended_receiver_gal", label: "Recommended standard ASME receiver", value: asmeSelection.recommendedGal, unit: "gal", cite: [CITE_CAGI_RECEIVER] },
    { key: "provided_receiver_gal", label: "Provided receiver volume", value: providedReceiverGal === null ? null : round(providedReceiverGal, 2), unit: "gal", cite: [CITE_CAGI_RECEIVER] },
    { key: "receiver_utilization", label: "Receiver volume utilization", value: round(receiverUtilization, 4), unit: "ratio", cite: [CITE_CAGI_RECEIVER] },
    { key: "header_acfm", label: "Distribution header actual flow", value: round(headerAcfm, 3), unit: "cfm", cite: [CITE_ASPE_VELOCITY] },
    { key: "header_velocity_fps", label: "Distribution header velocity", value: round(headerVelocityFps, 3), unit: "fps", cite: [CITE_ASPE_VELOCITY] },
    { key: "header_friction_psi", label: "Distribution header friction loss", value: round(headerFrictionPsi, 4), unit: "psi", cite: [CITE_HARRIS_FRICTION] },
    { key: "estimated_compressor_bhp", label: "Estimated compressor brake horsepower", value: round(estimatedCompressorBhp, 2), unit: "hp", cite: [CITE_CAGI_POWER] },
    { key: "pass", label: "Meets all compressed air design checks", value: overallPass, unit: null, cite: [CITE_CAGI_RECEIVER, CITE_ASPE_VELOCITY, CITE_HARRIS_FRICTION] },
    { key: "status", label: "Overall compressed air compliance status", value: status, unit: null, cite: [CITE_CAGI_RECEIVER, CITE_ASPE_VELOCITY, CITE_HARRIS_FRICTION] },
  ];

  const steps: CalcStep[] = [
    {
      label: "Design demand and dryer purge",
      detail:
        designAverageScfm !== null && totalAverageLoadScfm !== null
          ? `Avg ${baseAverageDemandScfm} x (1 + ${input.leakage_allowance_fraction}) x ${input.future_growth_factor} = ${round(designAverageScfm, 2)} SCFM; Peak = ${round(designPeakScfm, 2)} SCFM; ${DRYER_TYPE_LABELS[input.dryer_type]} purge = ${round(dryerPurgeScfm, 2)} SCFM; Total avg load = ${round(totalAverageLoadScfm, 2)} SCFM.`
          : `Peak burst ${basePeakDemandScfm} x (1 + ${input.leakage_allowance_fraction}) x ${input.future_growth_factor} = ${round(designPeakScfm, 2)} SCFM; ${DRYER_TYPE_LABELS[input.dryer_type]} purge = ${round(dryerPurgeScfm, 2)} SCFM.`,
      cite: [CITE_ASPE_DEMAND],
    },
    {
      label: "Compressor capacity, duty cycle, and power",
      detail: `${compressorAutoSized ? "Auto-sized" : "Provided"} compressor C = ${round(effectiveCompressorScfm, 2)} SCFM (net ${round(netCompressorScfm, 2)} SCFM after purge); ${actualDutyCycleFraction !== null ? `duty cycle = ${round(actualDutyCycleFraction * 100, 1)}% (limit ${round(input.max_duty_cycle_fraction * 100, 0)}%)` : "peak-burst mode"}; est. power = ${round(estimatedCompressorBhp, 2)} BHP at ${round(specificScfmPerBhp, 2)} SCFM/BHP.`,
      cite: [CITE_ASPE_DEMAND, CITE_CAGI_POWER],
    },
    {
      label: "CAGI / ASPE air receiver sizing",
      detail: `Surge volume = ${round(surgeReceiverCuft, 2)} ft3 (${round(surgeReceiverGal, 1)} gal) for ${round(surgeDeficitScfm, 2)} SCFM deficit over ${input.storage_time_min} min across ${input.receiver_pressure_psig}->${input.min_system_pressure_psig} psig; ${CONTROL_MODE_LABELS[input.control_mode]} floor = ${round(controlFloorReceiverGal, 1)} gal (${galPerScfmFactor} gal/SCFM); Governing = ${round(requiredReceiverGal, 1)} gal (${governingReceiverBasis}); Recommended ASME tank = ${asmeSelection.recommendedGal !== null ? `${asmeSelection.recommendedGal} gal` : `${asmeSelection.parallelTanks}x 2100 gal`}.`,
      cite: [CITE_CAGI_RECEIVER],
    },
    {
      label: "Header velocity and Harris friction loss",
      detail: `At P2 = ${input.min_system_pressure_psig} psig & ${input.air_temperature_f} F: Q_acfm = ${round(headerAcfm, 2)} ACFM in ${input.distribution_pipe_id_in} in bore -> V = ${round(headerVelocityFps, 2)} fps (limit ${input.max_velocity_fps} fps); Harris friction loss over ${input.equivalent_length_ft} ft (r_comp = ${round(compressionRatio, 3)}) = ${round(headerFrictionPsi, 3)} psi (limit ${round(maxFrictionLossPsi, 2)} psi) -> ${status}.`,
      cite: [CITE_ASPE_VELOCITY, CITE_HARRIS_FRICTION],
    },
  ];

  const detail: CompressedAirReceiverDetail = {
    mark: input.mark ?? null,
    status,
    overallPass,
    failedChecks,
    demandMode,
    baseAverageDemandScfm,
    basePeakDemandScfm,
    leakageAllowanceFraction: input.leakage_allowance_fraction,
    futureGrowthFactor: input.future_growth_factor,
    designAverageScfm,
    designPeakScfm,
    dryerType: input.dryer_type,
    dryerTypeLabel: DRYER_TYPE_LABELS[input.dryer_type],
    dryerPurgeFraction: purgeFraction,
    dryerPurgeScfm,
    dryerRatedScfm,
    totalAverageLoadScfm,
    targetDutyCycleFraction: input.duty_cycle_fraction,
    maxDutyCycleFraction: input.max_duty_cycle_fraction,
    compressorAutoSized,
    requiredCompressorScfm,
    effectiveCompressorScfm,
    netCompressorScfm,
    actualDutyCycleFraction,
    surgeDeficitScfm,
    controlMode: input.control_mode,
    controlModeLabel: CONTROL_MODE_LABELS[input.control_mode],
    galPerScfmFactor,
    receiverPressurePsig: input.receiver_pressure_psig,
    minSystemPressurePsig: input.min_system_pressure_psig,
    pressureBandPsi,
    atmosphericPressurePsia: input.atmospheric_pressure_psia,
    storageTimeMin: input.storage_time_min,
    surgeReceiverCuft,
    surgeReceiverGal,
    controlFloorReceiverCuft,
    controlFloorReceiverGal,
    requiredReceiverCuft,
    requiredReceiverGal,
    governingReceiverBasis,
    recommendedReceiverGal: asmeSelection.recommendedGal,
    parallelTanksRecommended: asmeSelection.parallelTanks,
    providedReceiverGal,
    evaluatedReceiverGal,
    receiverAutoSelected,
    receiverUtilization,
    distributionPipeIdIn: input.distribution_pipe_id_in,
    equivalentLengthFt: input.equivalent_length_ft,
    airTemperatureF: input.air_temperature_f,
    airTemperatureRankine,
    compressionRatio,
    headerAcfm,
    headerAreaFt2,
    headerVelocityFps,
    maxVelocityFps: input.max_velocity_fps,
    headerFrictionPsi,
    maxFrictionLossPsi,
    specificScfmPerBhp,
    estimatedCompressorBhp,
    checks: {
      dutyCycleOk,
      receiverVolumeOk,
      headerVelocityOk,
      headerFrictionOk,
    },
    warnings,
    assumptions,
  };

  return { values, steps, issues, detail };
}

export const compressedAirReceiverCalc = defineCalc({
  id: COMPRESSED_AIR_RECEIVER_CALC_ID,
  version: COMPRESSED_AIR_RECEIVER_CALC_VERSION,
  domain: "plumbing",
  title: "Compressed air receiver, compressor, dryer & header sizing (ASPE / CAGI)",
  summary:
    "Sizes an ASME compressed air receiver tank (pump-down surge storage vs compressor control cycling floor), checks compressor duty-cycle SCFM and specific BHP, accounts for refrigerated or heatless desiccant dryer purge air, and verifies distribution header velocity and Harris friction loss per ASPE Vol. 3 Ch. 4 and CAGI.",
  codeFamily: null,
  needsModel: false,
  input: compressedAirReceiverInputSchema,
  example: {
    mark: "CA-1",
    average_demand_scfm: 80,
    peak_demand_scfm: 140,
    leakage_allowance_fraction: 0.1,
    future_growth_factor: 1.15,
    duty_cycle_fraction: 0.7,
    dryer_type: "desiccant_heatless",
    control_mode: "load_unload",
    receiver_pressure_psig: 120,
    min_system_pressure_psig: 95,
    storage_time_min: 2.0,
    provided_receiver_gal: 660,
    distribution_pipe_id_in: 2.067,
    equivalent_length_ft: 250,
  },
  references: COMPRESSED_AIR_RECEIVER_REFERENCES,
  run: (input) => runCompressedAirReceiver(input),
});
