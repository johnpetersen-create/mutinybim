// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  defineCalc,
  necTables,
  round,
  SQRT3,
  type CalcIssue,
  type CalcOutput,
  type CalcStep,
  type CalcValue,
  type Citation,
} from "@permitzip/bim-calc";
import {
  POWER_FACTOR_CAPACITOR_CALC_ID,
  POWER_FACTOR_CAPACITOR_VERSION,
} from "./power-factor-capacitor-id";
import { POWER_FACTOR_CAPACITOR_REFERENCES } from "./power-factor-capacitor-references";

/**
 * IEEE Std 1036-2020 & NEC 2023 Article 460 Shunt Capacitor Bank Sizing,
 * Power Factor Correction, Parallel Harmonic Resonance Screening, Steady-State
 * Bus Voltage Rise, and NEC Conductor / OCPD / Disconnect / Discharge Sizing.
 *
 * Pure deterministic solver shared by `CALC_POINT` (`electrical.power_factor_capacitor`),
 * `CALC_SHEET_POINT` (`electrical.power_factor_capacitor`), and `@permitzip/bim-script`.
 */

/** Standard commercial 3-phase shunt capacitor bank sizes (kvar). */
export const STANDARD_CAPACITOR_BANK_KVAR = [
  15, 25, 30, 50, 75, 100, 125, 150, 200, 250, 300, 400, 500, 600, 750, 900, 1000,
  1200, 1500, 1800, 2000, 2400, 3000,
] as const;

/** Standard capacitor unit RMS voltage ratings (V) for detuned and standard banks. */
export const STANDARD_CAPACITOR_VOLTAGE_V = [
  240, 277, 480, 525, 600, 690, 2400, 4160, 4800, 7200, 12470, 13800, 14400, 24940, 34500,
] as const;

/** Standard disconnecting switch ampere ratings (A). */
export const STANDARD_DISCONNECT_RATINGS_A = [
  30, 60, 100, 200, 400, 600, 800, 1200, 1600, 2000, 2500, 3000, 4000, 5000, 6000,
] as const;

/** Characteristic 6-pulse, 12-pulse, and triplen harmonic orders screened per IEEE 519 / IEEE 1036. */
export const CHARACTERISTIC_HARMONICS = [3, 5, 7, 11, 13] as const;
const SIX_TWELVE_PULSE_HARMONICS = [5, 7, 11, 13] as const;

const HARMONIC_PROXIMITY_BAND = 0.5;
const SERIES_TUNING_BAND = 0.25;
const NONLINEAR_DETUNING_THRESHOLD_PCT = 15;
const VOLTAGE_RISE_WARNING_PCT = 3.0;
const OVER_BANK_STEP_KVAR = 300;

export type PowerFactorCapacitorStatus = "PASS" | "FAIL";
export type PowerFactorDirection = "lagging" | "unity" | "leading";
export type ShortCircuitSource = "short_circuit_mva" | "available_fault_ka" | "transformer_kva" | "none";

const CITE_IEEE_1036_SIZING: Citation = {
  source: "method",
  code: "IEEE Std 1036",
  edition: "2020",
  clause: "§6.1–§6.2",
  text: "IEEE Std 1036-2020 §6.1–§6.2, shunt capacitor reactive power sizing, capacity release, and steady-state voltage rise",
};

const CITE_IEEE_1036_HARMONICS: Citation = {
  source: "method",
  code: "IEEE Std 1036",
  edition: "2020",
  clause: "§7.3 & §8",
  text: "IEEE Std 1036-2020 §7.3 & §8, parallel harmonic resonance screening (h_r = sqrt(MVA_sc / MVAR_cap)) and series detuning reactor voltage rise",
};

const CITE_IEEE_519: Citation = {
  source: "method",
  code: "IEEE Std 519",
  edition: "2022",
  clause: "§5",
  text: "IEEE Std 519-2022 §5, harmonic control in electric power systems and characteristic harmonic orders (3, 5, 7, 11, 13)",
};

const CITE_NEC_460_8A: Citation = {
  source: "code",
  code: "NEC",
  edition: "2023",
  clause: "460.8(A)",
  text: "NEC 2023 §460.8(A), capacitor circuit conductor ampacity not less than 135% of rated capacitor current",
};

const CITE_NEC_460_8B: Citation = {
  source: "code",
  code: "NEC",
  edition: "2023",
  clause: "460.8(B) & 240.6(A)",
  text: "NEC 2023 §460.8(B) & §240.6(A), capacitor overcurrent protection device rated as low as practicable (135%–165% advisory) using standard ampere ratings",
};

const CITE_NEC_460_8C: Citation = {
  source: "code",
  code: "NEC",
  edition: "2023",
  clause: "460.8(C)",
  text: "NEC 2023 §460.8(C), capacitor disconnecting means rated not less than 135% of rated capacitor current",
};

const CITE_NEC_460_6: Citation = {
  source: "code",
  code: "NEC",
  edition: "2023",
  clause: "460.6(A)",
  text: "NEC 2023 §460.6(A), capacitor discharge device reducing residual voltage to 50 V or less within 1 minute (1000 V or less)",
};

const CITE_NEC_460_28: Citation = {
  source: "code",
  code: "NEC",
  edition: "2023",
  clause: "460.28(A)",
  text: "NEC 2023 §460.28(A), capacitor discharge device reducing residual voltage to 50 V or less within 5 minutes (over 1000 V)",
};

export const powerFactorCapacitorInputSchema = z
  .object({
    mark: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .optional()
      .describe('Optional capacitor bank mark or bus identifier (e.g. "CAP-1").'),
    basis: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .optional()
      .describe("Optional design basis note describing metered load and utility tariff target."),
    real_power_kw: z
      .number()
      .finite()
      .positive()
      .max(1_000_000)
      .describe("Real power load P in kW."),
    existing_pf: z
      .number()
      .finite()
      .min(0.4)
      .max(0.99)
      .describe("Existing lagging power factor (0.40 to 0.99)."),
    target_pf: z
      .number()
      .finite()
      .min(0.8)
      .max(0.995)
      .describe("Target lagging power factor (0.80 to 0.995; must exceed existing_pf)."),
    system_voltage_v: z
      .number()
      .finite()
      .positive()
      .max(230_000)
      .describe("Nominal three-phase line-to-line bus voltage in V (e.g. 208, 240, 480, 600, 4160, 13800, or custom)."),
    frequency_hz: z
      .union([z.literal(60), z.literal(50)])
      .default(60)
      .describe("Nominal system frequency in Hz (60 default, or 50)."),
    transformer_kva: z
      .number()
      .finite()
      .positive()
      .max(1_000_000)
      .optional()
      .describe("Optional supply transformer kVA rating (used with transformer_z_pct for MVA_sc and steady-state voltage rise)."),
    transformer_z_pct: z
      .number()
      .finite()
      .min(0.5)
      .max(25)
      .default(5.75)
      .describe("Supply transformer percent impedance %Z (default 5.75%)."),
    short_circuit_mva: z
      .number()
      .finite()
      .positive()
      .max(100_000)
      .optional()
      .describe("Optional explicit three-phase short-circuit MVA at the capacitor bus (overrides available_fault_ka and transformer_kva)."),
    available_fault_ka: z
      .number()
      .finite()
      .positive()
      .max(500)
      .optional()
      .describe("Optional explicit available three-phase symmetrical fault current in kA at the capacitor bus."),
    nonlinear_load_pct: z
      .number()
      .finite()
      .min(0)
      .max(100)
      .default(0)
      .describe("Percentage of bus load that is nonlinear / harmonic-producing (VFDs, rectifiers, UPS; default 0%)."),
    detuning_reactor_pct: z
      .number()
      .finite()
      .min(0)
      .max(20)
      .default(0)
      .describe("Series detuning reactor impedance percentage p (0 = none, 5.67 = ~4.20h, 7.0 = ~3.78h below 5th, 14.0 = ~2.67h below 3rd)."),
    provided_kvar: z
      .number()
      .finite()
      .positive()
      .max(100_000)
      .optional()
      .describe("Optional explicit three-phase net effective capacitor bank rating in kvar at system voltage (omit to auto-select standard commercial bank)."),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.target_pf <= val.existing_pf) {
      ctx.addIssue({
        code: "custom",
        path: ["target_pf"],
        message: `target_pf (${val.target_pf}) must be greater than existing_pf (${val.existing_pf}).`,
      });
    }
  });

export type PowerFactorCapacitorInput = z.input<typeof powerFactorCapacitorInputSchema>;
export type PowerFactorCapacitorResolvedInput = z.output<typeof powerFactorCapacitorInputSchema>;

export interface PowerFactorCapacitorDetail {
  readonly mark: string | null;
  readonly basis: string | null;
  readonly status: PowerFactorCapacitorStatus;
  readonly failedChecks: readonly string[];
  readonly realPowerKw: number;
  readonly existingPf: number;
  readonly targetPf: number;
  readonly systemVoltageV: number;
  readonly frequencyHz: 50 | 60;
  readonly existingReactiveKvar: number;
  readonly targetReactiveKvar: number;
  readonly requiredKvar: number;
  readonly selectionMode: "standard_bank" | "override";
  readonly selectedKvar: number;
  readonly remainingReactiveKvar: number;
  readonly actualPf: number;
  readonly pfDirection: PowerFactorDirection;
  readonly isLeading: boolean;
  readonly targetPfMet: boolean;
  readonly apparentPowerBeforeKva: number;
  readonly apparentPowerAfterKva: number;
  readonly releasedCapacityKva: number;
  readonly releasedCapacityPct: number;
  readonly lineCurrentBeforeA: number;
  readonly lineCurrentAfterA: number;
  readonly currentReductionA: number;
  readonly feederLossReductionPct: number;
  readonly shortCircuitSource: ShortCircuitSource;
  readonly shortCircuitMva: number | null;
  readonly transformerKva: number | null;
  readonly transformerZPct: number;
  readonly nonlinearLoadPct: number;
  readonly detuningReactorPct: number;
  readonly parallelResonanceOrder: number | null;
  readonly detunedParallelResonanceOrder: number | null;
  readonly nearestCharacteristicHarmonic: number | null;
  readonly nearestHarmonicDelta: number | null;
  readonly nearCharacteristicHarmonic: boolean;
  readonly detuningRequired: boolean;
  readonly harmonicResonanceHazard: boolean;
  readonly seriesTunedOrder: number | null;
  readonly seriesTunedFrequencyHz: number | null;
  readonly capacitorVoltageV: number;
  readonly recommendedCapVoltageV: number;
  readonly installedCanKvar: number;
  readonly busVoltageRisePct: number | null;
  readonly voltageRiseWarning: boolean;
  readonly ratedCapacitorCurrentA: number;
  readonly minConductorAmpacityA: number;
  readonly minOcpdA: number;
  readonly advisoryMaxOcpdA: number;
  readonly standardOcpdA: number | null;
  readonly advisory150OcpdA: number | null;
  readonly minDisconnectA: number;
  readonly standardDisconnectA: number | null;
  readonly dischargeMaxVoltageV: number;
  readonly dischargeMaxTimeMin: number;
  readonly dischargeClause: "460.6(A)" | "460.28(A)";
}

/** Pick the smallest standard commercial 3-phase capacitor bank rating >= requiredKvar. */
export function selectStandardBankKvar(requiredKvar: number): number {
  for (const size of STANDARD_CAPACITOR_BANK_KVAR) {
    if (size >= requiredKvar - 1e-9) return size;
  }
  return Math.ceil(requiredKvar / OVER_BANK_STEP_KVAR) * OVER_BANK_STEP_KVAR;
}

/** Pick the smallest standard capacitor RMS voltage rating >= capacitorVoltageV. */
export function selectStandardCapVoltageV(capacitorVoltageV: number): number {
  for (const v of STANDARD_CAPACITOR_VOLTAGE_V) {
    if (v >= capacitorVoltageV - 1e-6) return v;
  }
  return Math.ceil(capacitorVoltageV / 100) * 100;
}

/** Pick the smallest NEC §240.6(A) standard OCPD ampere rating >= minAmps (or null above 6000 A). */
export function selectStandardOcpdA(minAmps: number): number | null {
  return necTables.STANDARD_OCPD_RATINGS.find((r) => r >= minAmps - 1e-9) ?? null;
}

/** Pick the smallest standard disconnecting switch rating >= minAmps (or null above 6000 A). */
export function selectStandardDisconnectA(minAmps: number): number | null {
  return STANDARD_DISCONNECT_RATINGS_A.find((r) => r >= minAmps - 1e-9) ?? null;
}

/** Pure deterministic solver for `electrical.power_factor_capacitor`. */
export function solvePowerFactorCapacitor(
  input: PowerFactorCapacitorResolvedInput,
): CalcOutput<PowerFactorCapacitorDetail> {
  const P = input.real_power_kw;
  const pf1 = input.existing_pf;
  const pf2 = input.target_pf;
  const vLL = input.system_voltage_v;
  const freqHz = input.frequency_hz;
  const txKva = input.transformer_kva ?? null;
  const txZPct = input.transformer_z_pct;
  const nonlinearPct = input.nonlinear_load_pct;
  const detunePct = input.detuning_reactor_pct;
  const p = detunePct / 100;

  // 1. Reactive power correction & commercial bank selection
  const tan1 = Math.tan(Math.acos(pf1));
  const tan2 = Math.tan(Math.acos(pf2));
  const qBefore = P * tan1;
  const qTarget = P * tan2;
  const qReq = P * (tan1 - tan2);

  const selectionMode: "standard_bank" | "override" =
    input.provided_kvar !== undefined ? "override" : "standard_bank";
  const selectedKvar =
    input.provided_kvar !== undefined ? input.provided_kvar : selectStandardBankKvar(qReq);

  const qAfter = qBefore - selectedKvar;
  const isLeading = qAfter < -1e-9;
  const pfDirection: PowerFactorDirection = isLeading
    ? "leading"
    : Math.abs(qAfter) <= 1e-9
      ? "unity"
      : "lagging";

  const sBefore = P / pf1;
  const sAfter = Math.hypot(P, qAfter);
  const actualPf = P / sAfter;
  const targetPfMet = !isLeading && actualPf >= pf2 - 1e-4;

  const releasedCapacityKva = sBefore - sAfter;
  const releasedCapacityPct = (releasedCapacityKva / sBefore) * 100;

  const iBefore = (sBefore * 1000) / (SQRT3 * vLL);
  const iAfter = (sAfter * 1000) / (SQRT3 * vLL);
  const currentReductionA = iBefore - iAfter;
  const feederLossReductionPct = (1 - (pf1 / actualPf) ** 2) * 100;

  // 2. Short-circuit strength, parallel harmonic resonance & detuning reactor
  let shortCircuitMva: number | null = null;
  let shortCircuitSource: ShortCircuitSource = "none";
  if (input.short_circuit_mva !== undefined) {
    shortCircuitMva = input.short_circuit_mva;
    shortCircuitSource = "short_circuit_mva";
  } else if (input.available_fault_ka !== undefined) {
    shortCircuitMva = (SQRT3 * vLL * input.available_fault_ka) / 1000;
    shortCircuitSource = "available_fault_ka";
  } else if (txKva !== null) {
    shortCircuitMva = txKva / (1000 * (txZPct / 100));
    shortCircuitSource = "transformer_kva";
  }

  const shortCircuitKva = shortCircuitMva !== null ? shortCircuitMva * 1000 : null;
  const parallelResonanceOrder =
    shortCircuitKva !== null ? Math.sqrt(shortCircuitKva / selectedKvar) : null;

  let nearestCharacteristicHarmonic: number | null = null;
  let nearestHarmonicDelta: number | null = null;
  if (parallelResonanceOrder !== null) {
    for (const h of CHARACTERISTIC_HARMONICS) {
      const delta = Math.abs(parallelResonanceOrder - h);
      if (nearestHarmonicDelta === null || delta < nearestHarmonicDelta) {
        nearestHarmonicDelta = delta;
        nearestCharacteristicHarmonic = h;
      }
    }
  }

  const nearSixTwelvePulse =
    parallelResonanceOrder !== null &&
    SIX_TWELVE_PULSE_HARMONICS.some((h) => Math.abs(parallelResonanceOrder - h) <= HARMONIC_PROXIMITY_BAND);
  const nearCharacteristicHarmonic =
    nearestHarmonicDelta !== null && nearestHarmonicDelta <= HARMONIC_PROXIMITY_BAND;

  const seriesTunedOrder = p > 0 ? 1 / Math.sqrt(p) : null;
  const seriesTunedFrequencyHz = seriesTunedOrder !== null ? seriesTunedOrder * freqHz : null;
  const detunedParallelResonanceOrder =
    p > 0 && shortCircuitKva !== null
      ? 1 / Math.sqrt(p + (1 - p) * (selectedKvar / shortCircuitKva))
      : null;

  const seriesTunedOnHarmonic =
    seriesTunedOrder !== null &&
    CHARACTERISTIC_HARMONICS.some((h) => Math.abs(seriesTunedOrder - h) <= SERIES_TUNING_BAND);

  const detuningRequired =
    p === 0 &&
    (nonlinearPct >= NONLINEAR_DETUNING_THRESHOLD_PCT ||
      (nonlinearPct > 0 && nearSixTwelvePulse));
  const harmonicResonanceHazard = detuningRequired;

  // Capacitor can RMS voltage with optional series detuning reactor: V_cap = V_sys / (1 - p)
  const capacitorVoltageV = vLL / (1 - p);
  const recommendedCapVoltageV = selectStandardCapVoltageV(capacitorVoltageV);
  // Required can nameplate kvar at recommendedCapVoltageV to deliver selectedKvar net at vLL
  const installedCanKvar = selectedKvar * (1 - p) * (recommendedCapVoltageV / vLL) ** 2;

  // Steady-state voltage rise on bus: ΔV% = kvar * Z% / kVA_tx = (kvar / kVA_sc) * 100
  const busVoltageRisePct =
    txKva !== null
      ? (selectedKvar * txZPct) / txKva
      : shortCircuitKva !== null
        ? (selectedKvar / shortCircuitKva) * 100
        : null;
  const voltageRiseWarning =
    busVoltageRisePct !== null && busVoltageRisePct > VOLTAGE_RISE_WARNING_PCT;

  // 3. NEC 2023 Article 460 Sizing & Protection
  const ratedCapacitorCurrentA = (selectedKvar * 1000) / (SQRT3 * vLL);
  const minConductorAmpacityA = 1.35 * ratedCapacitorCurrentA;
  const minOcpdA = 1.35 * ratedCapacitorCurrentA;
  const advisoryMaxOcpdA = 1.65 * ratedCapacitorCurrentA;
  const standardOcpdA = selectStandardOcpdA(minOcpdA);
  const advisory150OcpdA = selectStandardOcpdA(1.5 * ratedCapacitorCurrentA);
  const minDisconnectA = 1.35 * ratedCapacitorCurrentA;
  const standardDisconnectA = selectStandardDisconnectA(minDisconnectA);

  const over1000V = vLL > 1000;
  const dischargeMaxVoltageV = 50;
  const dischargeMaxTimeMin = over1000V ? 5 : 1;
  const dischargeClause: "460.6(A)" | "460.28(A)" = over1000V ? "460.28(A)" : "460.6(A)";
  const dischargeCite = over1000V ? CITE_NEC_460_28 : CITE_NEC_460_6;

  // 4. Status & issues
  const failedChecks: string[] = [];
  const issues: CalcIssue[] = [];

  if (harmonicResonanceHazard) {
    failedChecks.push("harmonic_resonance_hazard");
    const reasonParts: string[] = [];
    if (nonlinearPct >= NONLINEAR_DETUNING_THRESHOLD_PCT) {
      reasonParts.push(`nonlinear load is ${round(nonlinearPct, 1)}% (>= ${NONLINEAR_DETUNING_THRESHOLD_PCT}% threshold)`);
    }
    if (nonlinearPct > 0 && nearSixTwelvePulse && parallelResonanceOrder !== null && nearestCharacteristicHarmonic !== null) {
      reasonParts.push(
        `un-detuned parallel resonance h_r = ${round(parallelResonanceOrder, 2)} lies within ±${HARMONIC_PROXIMITY_BAND} of the ${nearestCharacteristicHarmonic}th harmonic`,
      );
    }
    issues.push({
      severity: "error",
      message: `Harmonic resonance hazard (${reasonParts.join("; ")}). Specify a series detuning reactor (typically 7% tuned to h_t = 3.78 or 5.67% tuned to h_t = 4.20 below the 5th harmonic, or 14% below the 3rd) with higher-voltage capacitor cans.`,
      cite: [CITE_IEEE_1036_HARMONICS, CITE_IEEE_519],
    });
  }

  if (seriesTunedOnHarmonic && seriesTunedOrder !== null) {
    failedChecks.push("series_resonance_tuning");
    issues.push({
      severity: "error",
      message: `Series detuning reactor (${detunePct}%) tunes the bank to h_t = ${round(seriesTunedOrder, 2)}, within ±${SERIES_TUNING_BAND} of a characteristic harmonic. Use a standard detuning percentage (5.67%, 7.0%, or 14.0%) to stay safely below the target harmonic.`,
      cite: [CITE_IEEE_1036_HARMONICS, CITE_IEEE_519],
    });
  }

  if (isLeading) {
    failedChecks.push("leading_pf_overcorrection");
    issues.push({
      severity: "error",
      message: `Over-correction into leading power factor: ${round(selectedKvar, 1)} kvar exceeds existing reactive load (${round(qBefore, 1)} kvar), resulting in PF = ${round(actualPf, 4)} leading (Q_after = ${round(qAfter, 1)} kvar). Risk of steady-state overvoltage and voltage-regulator instability at light load.`,
      cite: [CITE_IEEE_1036_SIZING],
    });
  } else if (!targetPfMet) {
    failedChecks.push("target_pf_not_met");
    issues.push({
      severity: "error",
      message: `Provided bank (${round(selectedKvar, 1)} kvar) yields PF = ${round(actualPf, 4)}, below target_pf = ${pf2} (required ${round(qReq, 1)} kvar).`,
      cite: [CITE_IEEE_1036_SIZING],
    });
  }

  if (voltageRiseWarning && busVoltageRisePct !== null) {
    issues.push({
      severity: "warning",
      message: `Steady-state bus voltage rise is ${round(busVoltageRisePct, 2)}% (> ${VOLTAGE_RISE_WARNING_PCT}% guideline). Consider a multi-step automatic switched capacitor bank to limit light-load overvoltage.`,
      cite: [CITE_IEEE_1036_SIZING],
    });
  }

  if (p > 0) {
    issues.push({
      severity: "info",
      message: `Series ${detunePct}% detuning reactor raises steady-state capacitor RMS voltage to ${round(capacitorVoltageV, 1)} V; specify ${recommendedCapVoltageV} V (or higher) rated capacitor cans (approx. ${round(installedCanKvar, 1)} kvar installed nameplate rating to deliver ${round(selectedKvar, 1)} kvar net at ${vLL} V).`,
      cite: [CITE_IEEE_1036_HARMONICS],
    });
  }

  if (shortCircuitMva === null) {
    issues.push({
      severity: "warning",
      message: "No short_circuit_mva, available_fault_ka, or transformer_kva supplied: parallel resonance order h_r and steady-state bus voltage rise could not be screened.",
      cite: [CITE_IEEE_1036_HARMONICS],
    });
  } else if (
    p === 0 &&
    !harmonicResonanceHazard &&
    nearCharacteristicHarmonic &&
    parallelResonanceOrder !== null &&
    nearestCharacteristicHarmonic !== null
  ) {
    issues.push({
      severity: "warning",
      message: `Un-detuned parallel resonance order h_r = ${round(parallelResonanceOrder, 2)} is near the ${nearestCharacteristicHarmonic}th harmonic. Re-evaluate with a detuning reactor if nonlinear or VFD loads are present or added later.`,
      cite: [CITE_IEEE_1036_HARMONICS, CITE_IEEE_519],
    });
  }

  if (standardOcpdA === null || standardDisconnectA === null) {
    issues.push({
      severity: "warning",
      message: `Minimum NEC 460.8 circuit rating (${round(minOcpdA, 1)} A) exceeds standard 6000 A tables; split into parallel switched capacitor feeders or medium-voltage switchgear.`,
      cite: [CITE_NEC_460_8B, CITE_NEC_460_8C],
    });
  }

  const status: PowerFactorCapacitorStatus = failedChecks.length === 0 ? "PASS" : "FAIL";

  const detail: PowerFactorCapacitorDetail = {
    mark: input.mark ?? null,
    basis: input.basis ?? null,
    status,
    failedChecks,
    realPowerKw: P,
    existingPf: pf1,
    targetPf: pf2,
    systemVoltageV: vLL,
    frequencyHz: freqHz,
    existingReactiveKvar: round(qBefore, 3),
    targetReactiveKvar: round(qTarget, 3),
    requiredKvar: round(qReq, 3),
    selectionMode,
    selectedKvar: round(selectedKvar, 3),
    remainingReactiveKvar: round(qAfter, 3),
    actualPf: round(actualPf, 4),
    pfDirection,
    isLeading,
    targetPfMet,
    apparentPowerBeforeKva: round(sBefore, 3),
    apparentPowerAfterKva: round(sAfter, 3),
    releasedCapacityKva: round(releasedCapacityKva, 3),
    releasedCapacityPct: round(releasedCapacityPct, 2),
    lineCurrentBeforeA: round(iBefore, 2),
    lineCurrentAfterA: round(iAfter, 2),
    currentReductionA: round(currentReductionA, 2),
    feederLossReductionPct: round(feederLossReductionPct, 2),
    shortCircuitSource,
    shortCircuitMva: shortCircuitMva !== null ? round(shortCircuitMva, 3) : null,
    transformerKva: txKva,
    transformerZPct: txZPct,
    nonlinearLoadPct: nonlinearPct,
    detuningReactorPct: detunePct,
    parallelResonanceOrder: parallelResonanceOrder !== null ? round(parallelResonanceOrder, 3) : null,
    detunedParallelResonanceOrder:
      detunedParallelResonanceOrder !== null ? round(detunedParallelResonanceOrder, 3) : null,
    nearestCharacteristicHarmonic,
    nearestHarmonicDelta: nearestHarmonicDelta !== null ? round(nearestHarmonicDelta, 3) : null,
    nearCharacteristicHarmonic,
    detuningRequired,
    harmonicResonanceHazard,
    seriesTunedOrder: seriesTunedOrder !== null ? round(seriesTunedOrder, 3) : null,
    seriesTunedFrequencyHz: seriesTunedFrequencyHz !== null ? round(seriesTunedFrequencyHz, 2) : null,
    capacitorVoltageV: round(capacitorVoltageV, 2),
    recommendedCapVoltageV,
    installedCanKvar: round(installedCanKvar, 2),
    busVoltageRisePct: busVoltageRisePct !== null ? round(busVoltageRisePct, 3) : null,
    voltageRiseWarning,
    ratedCapacitorCurrentA: round(ratedCapacitorCurrentA, 2),
    minConductorAmpacityA: round(minConductorAmpacityA, 2),
    minOcpdA: round(minOcpdA, 2),
    advisoryMaxOcpdA: round(advisoryMaxOcpdA, 2),
    standardOcpdA,
    advisory150OcpdA,
    minDisconnectA: round(minDisconnectA, 2),
    standardDisconnectA,
    dischargeMaxVoltageV,
    dischargeMaxTimeMin,
    dischargeClause,
  };

  const values: CalcValue[] = [
    { key: "status", label: "Overall check status", value: status, unit: null, cite: [CITE_IEEE_1036_SIZING, CITE_IEEE_1036_HARMONICS, CITE_NEC_460_8A] },
    { key: "required_kvar", label: "Required reactive power Q_req", value: detail.requiredKvar, unit: "kvar", cite: [CITE_IEEE_1036_SIZING] },
    { key: "selected_kvar", label: "Selected net capacitor bank rating", value: detail.selectedKvar, unit: "kvar", cite: [CITE_IEEE_1036_SIZING] },
    { key: "existing_reactive_kvar", label: "Existing reactive power Q_1", value: detail.existingReactiveKvar, unit: "kvar", cite: [CITE_IEEE_1036_SIZING] },
    { key: "remaining_reactive_kvar", label: "Post-correction reactive power Q_2", value: detail.remainingReactiveKvar, unit: "kvar", cite: [CITE_IEEE_1036_SIZING] },
    { key: "actual_pf", label: "Corrected power factor PF_actual", value: detail.actualPf, unit: "1", cite: [CITE_IEEE_1036_SIZING] },
    { key: "pf_direction", label: "Corrected power factor direction", value: detail.pfDirection, unit: null, cite: [CITE_IEEE_1036_SIZING] },
    { key: "is_leading", label: "Leading power factor over-correction", value: detail.isLeading, unit: null, cite: [CITE_IEEE_1036_SIZING] },
    { key: "apparent_power_before_kva", label: "Apparent power before S_1", value: detail.apparentPowerBeforeKva, unit: "kVA", cite: [CITE_IEEE_1036_SIZING] },
    { key: "apparent_power_after_kva", label: "Apparent power after S_2", value: detail.apparentPowerAfterKva, unit: "kVA", cite: [CITE_IEEE_1036_SIZING] },
    { key: "released_capacity_kva", label: "Released apparent power capacity", value: detail.releasedCapacityKva, unit: "kVA", cite: [CITE_IEEE_1036_SIZING] },
    { key: "released_capacity_pct", label: "Released apparent power capacity (%)", value: detail.releasedCapacityPct, unit: "%", cite: [CITE_IEEE_1036_SIZING] },
    { key: "line_current_before_a", label: "Line current before I_1", value: detail.lineCurrentBeforeA, unit: "A", cite: [CITE_IEEE_1036_SIZING] },
    { key: "line_current_after_a", label: "Line current after I_2", value: detail.lineCurrentAfterA, unit: "A", cite: [CITE_IEEE_1036_SIZING] },
    { key: "current_reduction_a", label: "Line current reduction", value: detail.currentReductionA, unit: "A", cite: [CITE_IEEE_1036_SIZING] },
    { key: "feeder_loss_reduction_pct", label: "Feeder I²R loss reduction", value: detail.feederLossReductionPct, unit: "%", cite: [CITE_IEEE_1036_SIZING] },
    { key: "short_circuit_mva", label: "Bus short-circuit strength MVA_sc", value: detail.shortCircuitMva, unit: "MVA", cite: [CITE_IEEE_1036_HARMONICS] },
    { key: "parallel_resonance_order", label: "Parallel resonance harmonic order h_r", value: detail.parallelResonanceOrder, unit: "1", cite: [CITE_IEEE_1036_HARMONICS, CITE_IEEE_519] },
    { key: "detuning_required", label: "Detuning reactor required", value: detail.detuningRequired, unit: null, cite: [CITE_IEEE_1036_HARMONICS, CITE_IEEE_519] },
    { key: "series_tuned_order", label: "Series-tuned harmonic order h_t", value: detail.seriesTunedOrder, unit: "1", cite: [CITE_IEEE_1036_HARMONICS] },
    { key: "series_tuned_frequency_hz", label: "Series-tuned frequency f_t", value: detail.seriesTunedFrequencyHz, unit: "Hz", cite: [CITE_IEEE_1036_HARMONICS] },
    { key: "capacitor_voltage_v", label: "Steady-state capacitor RMS voltage V_cap", value: detail.capacitorVoltageV, unit: "V", cite: [CITE_IEEE_1036_HARMONICS] },
    { key: "recommended_cap_voltage_v", label: "Minimum standard capacitor voltage rating", value: detail.recommendedCapVoltageV, unit: "V", cite: [CITE_IEEE_1036_HARMONICS] },
    { key: "installed_can_kvar", label: "Required can nameplate kvar at rated voltage", value: detail.installedCanKvar, unit: "kvar", cite: [CITE_IEEE_1036_HARMONICS] },
    { key: "bus_voltage_rise_pct", label: "Steady-state bus voltage rise ΔV", value: detail.busVoltageRisePct, unit: "%", cite: [CITE_IEEE_1036_SIZING] },
    { key: "rated_capacitor_current_a", label: "Rated capacitor line current I_c", value: detail.ratedCapacitorCurrentA, unit: "A", cite: [CITE_NEC_460_8A] },
    { key: "min_conductor_ampacity_a", label: "Minimum circuit conductor ampacity (135% I_c)", value: detail.minConductorAmpacityA, unit: "A", cite: [CITE_NEC_460_8A] },
    { key: "standard_ocpd_a", label: "Standard OCPD rating (>= 135% I_c)", value: detail.standardOcpdA, unit: "A", cite: [CITE_NEC_460_8B] },
    { key: "advisory_150_ocpd_a", label: "Advisory OCPD rating (>= 150% I_c)", value: detail.advisory150OcpdA, unit: "A", cite: [CITE_NEC_460_8B] },
    { key: "min_disconnect_a", label: "Minimum disconnect rating (135% I_c)", value: detail.minDisconnectA, unit: "A", cite: [CITE_NEC_460_8C] },
    { key: "standard_disconnect_a", label: "Standard disconnect switch rating", value: detail.standardDisconnectA, unit: "A", cite: [CITE_NEC_460_8C] },
    { key: "discharge_max_voltage_v", label: "Maximum residual voltage after discharge", value: detail.dischargeMaxVoltageV, unit: "V", cite: [dischargeCite] },
    { key: "discharge_max_time_min", label: "Maximum discharge time", value: detail.dischargeMaxTimeMin, unit: "min", cite: [dischargeCite] },
  ];

  const steps: CalcStep[] = [
    {
      label: "Reactive power required (IEEE 1036)",
      detail: `Q_req = ${P} kW × (tan(arccos(${pf1})) − tan(arccos(${pf2}))) = ${P} × (${round(tan1, 4)} − ${round(tan2, 4)}) = ${detail.requiredKvar} kvar → ${selectionMode === "override" ? "provided" : "selected commercial bank"} ${detail.selectedKvar} kvar`,
      cite: [CITE_IEEE_1036_SIZING],
    },
    {
      label: "Corrected power factor, capacity & losses",
      detail: `Q_after = ${detail.existingReactiveKvar} − ${detail.selectedKvar} = ${detail.remainingReactiveKvar} kvar; S: ${detail.apparentPowerBeforeKva} → ${detail.apparentPowerAfterKva} kVA (ΔS = ${detail.releasedCapacityKva} kVA, ${detail.releasedCapacityPct}%); PF = ${detail.actualPf} ${pfDirection}; I: ${detail.lineCurrentBeforeA} → ${detail.lineCurrentAfterA} A (ΔI = ${detail.currentReductionA} A); I²R loss reduction = ${detail.feederLossReductionPct}%`,
      cite: [CITE_IEEE_1036_SIZING],
    },
    {
      label: "Harmonic resonance & voltage rise screening (IEEE 1036 / IEEE 519)",
      detail:
        shortCircuitMva !== null
          ? `MVA_sc = ${detail.shortCircuitMva} MVA (${shortCircuitSource}); h_r = sqrt(${round(shortCircuitMva * 1000, 1)} / ${detail.selectedKvar}) = ${detail.parallelResonanceOrder}; nonlinear load = ${nonlinearPct}%; detuning = ${detunePct}%${seriesTunedOrder !== null ? ` (h_t = ${detail.seriesTunedOrder}, f_t = ${detail.seriesTunedFrequencyHz} Hz, V_cap = ${detail.capacitorVoltageV} V → ${detail.recommendedCapVoltageV} V cans)` : ""}; ΔV = ${detail.busVoltageRisePct}%`
          : `Short-circuit strength not provided; nonlinear load = ${nonlinearPct}%; detuning = ${detunePct}%${seriesTunedOrder !== null ? ` (h_t = ${detail.seriesTunedOrder}, V_cap = ${detail.capacitorVoltageV} V → ${detail.recommendedCapVoltageV} V cans)` : ""}`,
      cite: [CITE_IEEE_1036_HARMONICS, CITE_IEEE_519],
    },
    {
      label: "NEC 2023 Article 460 circuit sizing & discharge",
      detail: `I_c = ${detail.selectedKvar}×1000 / (√3 × ${vLL}) = ${detail.ratedCapacitorCurrentA} A; conductors >= 1.35×I_c = ${detail.minConductorAmpacityA} A (§460.8(A)); OCPD >= 135% = ${detail.standardOcpdA ?? ">6000"} A (150% advisory ${detail.advisory150OcpdA ?? ">6000"} A, 165% upper ${detail.advisoryMaxOcpdA} A, §460.8(B)); disconnect >= 135% = ${detail.standardDisconnectA ?? ">6000"} A (§460.8(C)); discharge <= ${dischargeMaxVoltageV} V within ${dischargeMaxTimeMin} min (§${dischargeClause})`,
      cite: [CITE_NEC_460_8A, CITE_NEC_460_8B, CITE_NEC_460_8C, dischargeCite],
    },
  ];

  return { values, steps, issues, detail };
}

export const POWER_FACTOR_CAPACITOR_CALC = defineCalc({
  id: POWER_FACTOR_CAPACITOR_CALC_ID,
  version: POWER_FACTOR_CAPACITOR_VERSION,
  domain: "electrical",
  title: "Power factor correction capacitor bank sizing, harmonic resonance screening & NEC Art. 460",
  summary:
    "Sizes a three-phase shunt capacitor bank per IEEE Std 1036-2020 and NEC 2023 Article 460: required reactive power Q_req, standard commercial bank selection (or explicit override), corrected power factor (with leading over-correction guard), released apparent power capacity, line current and I²R feeder loss reduction, parallel harmonic resonance screening (h_r = sqrt(MVA_sc / MVAR_cap)) against characteristic harmonics (3, 5, 7, 11, 13) with detuning reactor tuning order h_t and capacitor voltage rise V_cap = V_sys / (1 - p), steady-state bus voltage rise ΔV%, and NEC §460.8 conductor/OCPD/disconnect sizing plus §460.6 / §460.28 discharge resistor requirements.",
  codeFamily: null,
  needsModel: false,
  input: powerFactorCapacitorInputSchema,
  example: {
    mark: "CAP-1",
    real_power_kw: 600,
    existing_pf: 0.78,
    target_pf: 0.95,
    system_voltage_v: 480,
    frequency_hz: 60,
    transformer_kva: 1500,
    transformer_z_pct: 5.75,
    nonlinear_load_pct: 0,
    detuning_reactor_pct: 0,
  },
  references: POWER_FACTOR_CAPACITOR_REFERENCES,
  run: (input) => solvePowerFactorCapacitor(input),
});
