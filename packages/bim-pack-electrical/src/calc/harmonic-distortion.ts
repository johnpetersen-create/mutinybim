// SPDX-License-Identifier: Apache-2.0
import { defineCalc, round, SQRT3, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { z } from "zod";
import { HARMONIC_DISTORTION_CALC_ID, HARMONIC_DISTORTION_CALC_VERSION } from "./harmonic-distortion-id";
import { HARMONIC_DISTORTION_REFERENCES } from "./harmonic-distortion-references";

export { HARMONIC_DISTORTION_CALC_ID, HARMONIC_DISTORTION_CALC_VERSION } from "./harmonic-distortion-id";

/**
 * `electrical.harmonic_distortion_ieee519`:
 * - Voltage harmonic distortion limits at PCC per IEEE Std 519-2022 Table 1
 *   (`<= 1.0 kV`, `1.0 < V <= 69 kV`, `69 < V <= 161 kV`, `> 161 kV`).
 * - Current harmonic distortion (TDD and individual odd/even harmonic limits)
 *   per IEEE Std 519-2022 Table 2 (120 V through 69 kV, across all five
 *   `I_SC / I_L` tiers and five harmonic bands, with even harmonics capped at
 *   25% of the odd harmonic limit in the same band).
 * - Transformer K-factor (`K`), harmonic loss factor (`F_HL`), standard K-rated
 *   tier selection (`K-1` through `K-40`), and winding eddy-current derating
 *   (`I_max_pu`, derated kVA) per IEEE Std C57.110-2018.
 * - Triplen harmonic neutral current (`h = 3, 9, 15, ...`) in 3-phase 4-wire
 *   wye systems (`I_N = 3 * sqrt(sum(I_triplen^2))`), flagging neutral
 *   oversizing when `I_N > 100%` of phase RMS current.
 */

const ieee519 = (clause: string, detail: string): Citation => ({
  source: "code",
  code: "IEEE Std 519",
  edition: "2022",
  clause,
  detail,
  text: `IEEE Std 519-2022 ${clause}: ${detail}`,
});

const ieeeC57 = (clause: string, detail: string): Citation => ({
  source: "method",
  code: "IEEE Std C57.110",
  edition: "2018",
  clause,
  detail,
  text: `IEEE Std C57.110-2018 ${clause}: ${detail}`,
});

export const CITE_IEEE519_TABLE1 = ieee519("Table 1", "voltage distortion limits at PCC");
export const CITE_IEEE519_TABLE2 = ieee519("Table 2", "current distortion limits for systems rated 120 V through 69 kV");
export const CITE_IEEE519_EVEN = ieee519("Table 2 Note", "even harmonics limited to 25% of odd harmonic limits");
export const CITE_IEEE519_TDD = ieee519("§3.1 & Table 2", "TDD = sqrt(sum(I_h^2 for h>=2)) / I_L x 100%");
export const CITE_IEEE519_THDI = ieee519("§3.1", "THD_I = sqrt(sum(I_h^2 for h>=2)) / I_1 x 100% (diagnostic)");
export const CITE_C57_KFACTOR = ieeeC57("§4.2 & Annex", "K-factor K = sum((I_h / I_rms)^2 * h^2)");
export const CITE_C57_FHL = ieeeC57("§4.2.3", "harmonic loss factor F_HL = sum((I_h / I_1)^2 * h^2) / sum((I_h / I_1)^2)");
export const CITE_C57_DERATING = ieeeC57("§5.2", "permissible load I_max_pu = sqrt((1 + P_EC_R) / (1 + F_HL * P_EC_R))");
export const CITE_TRIPLEN_NEUTRAL = ieeeC57("§4.1", "3-phase 4-wire wye triplen neutral current I_N = 3 * sqrt(sum(I_triplen^2))");

export const HARMONIC_SYSTEM_TYPES = ["3ph_4w_wye", "3ph_3w", "1ph_2w"] as const;
export type HarmonicSystemType = (typeof HARMONIC_SYSTEM_TYPES)[number];

export const HARMONIC_LOAD_PRESETS = ["vfd_6_pulse", "vfd_12_pulse", "vfd_18_pulse", "smps_data_center", "linear"] as const;
export type HarmonicLoadPreset = (typeof HARMONIC_LOAD_PRESETS)[number];

export type VoltageLimitTierId = "lte_1kv" | "gt_1kv_lte_69kv" | "gt_69kv_lte_161kv" | "gt_161kv";
export type IscIlTierId = "lt_20" | "20_to_50" | "50_to_100" | "100_to_1000" | "gte_1000";
export type HarmonicBandId = "3_to_10" | "11_to_16" | "17_to_22" | "23_to_34" | "35_to_50" | "gt_50";
export type KRatingTier = "K-1" | "K-4" | "K-13" | "K-20" | "K-30" | "K-40" | "> K-40";

export interface VoltageDistortionTier {
  readonly id: VoltageLimitTierId;
  readonly label: string;
  readonly individualLimitPct: number;
  readonly thdLimitPct: number;
}

/** IEEE Std 519-2022 Table 1 — Voltage distortion limits (% of nominal bus voltage at PCC). */
export const IEEE519_TABLE1_VOLTAGE_LIMITS: readonly [
  VoltageDistortionTier,
  VoltageDistortionTier,
  VoltageDistortionTier,
  VoltageDistortionTier,
] = [
  { id: "lte_1kv", label: "V <= 1.0 kV", individualLimitPct: 5.0, thdLimitPct: 8.0 },
  { id: "gt_1kv_lte_69kv", label: "1.0 kV < V <= 69 kV", individualLimitPct: 3.0, thdLimitPct: 5.0 },
  { id: "gt_69kv_lte_161kv", label: "69 kV < V <= 161 kV", individualLimitPct: 1.5, thdLimitPct: 2.5 },
  { id: "gt_161kv", label: "V > 161 kV", individualLimitPct: 1.0, thdLimitPct: 1.5 },
] as const;

export interface CurrentDistortionTier {
  readonly id: IscIlTierId;
  readonly label: string;
  /** Odd harmonic limits (% of I_L) by IEEE 519-2022 Table 2 band. Even harmonics are 25% of odd. */
  readonly oddLimitsPct: Readonly<{
    readonly "3_to_10": number;
    readonly "11_to_16": number;
    readonly "17_to_22": number;
    readonly "23_to_34": number;
    readonly "35_to_50": number;
  }>;
  readonly tddLimitPct: number;
}

/** IEEE Std 519-2022 Table 2 — Current distortion limits for systems rated 120 V through 69 kV (% of I_L). */
export const IEEE519_TABLE2_CURRENT_LIMITS: readonly [
  CurrentDistortionTier,
  CurrentDistortionTier,
  CurrentDistortionTier,
  CurrentDistortionTier,
  CurrentDistortionTier,
] = [
  { id: "lt_20", label: "I_SC / I_L < 20", oddLimitsPct: { "3_to_10": 4.0, "11_to_16": 2.0, "17_to_22": 1.5, "23_to_34": 0.6, "35_to_50": 0.3 }, tddLimitPct: 5.0 },
  { id: "20_to_50", label: "20 <= I_SC / I_L < 50", oddLimitsPct: { "3_to_10": 7.0, "11_to_16": 3.5, "17_to_22": 2.5, "23_to_34": 1.0, "35_to_50": 0.5 }, tddLimitPct: 8.0 },
  { id: "50_to_100", label: "50 <= I_SC / I_L < 100", oddLimitsPct: { "3_to_10": 10.0, "11_to_16": 4.5, "17_to_22": 4.0, "23_to_34": 1.5, "35_to_50": 0.7 }, tddLimitPct: 12.0 },
  { id: "100_to_1000", label: "100 <= I_SC / I_L < 1000", oddLimitsPct: { "3_to_10": 12.0, "11_to_16": 5.5, "17_to_22": 5.0, "23_to_34": 2.0, "35_to_50": 1.0 }, tddLimitPct: 15.0 },
  { id: "gte_1000", label: "I_SC / I_L >= 1000", oddLimitsPct: { "3_to_10": 15.0, "11_to_16": 7.0, "17_to_22": 6.0, "23_to_34": 2.5, "35_to_50": 1.4 }, tddLimitPct: 20.0 },
] as const;

export interface HarmonicPresetSpectrum {
  readonly id: HarmonicLoadPreset;
  readonly label: string;
  readonly note: string;
  readonly harmonics: readonly { readonly order: number; readonly pct_of_fundamental: number }[];
}

/** Representative engineering nonlinear load current spectra (% of fundamental I_1). */
export const HARMONIC_LOAD_PRESET_SPECTRA: Readonly<Record<HarmonicLoadPreset, HarmonicPresetSpectrum>> = {
  vfd_6_pulse: {
    id: "vfd_6_pulse",
    label: "6-pulse VFD (with 3% AC line reactor)",
    note: "Representative 6-pulse PWM VFD spectrum; verify against manufacturer harmonic data or field measurements.",
    harmonics: [
      { order: 5, pct_of_fundamental: 30.0 },
      { order: 7, pct_of_fundamental: 16.0 },
      { order: 11, pct_of_fundamental: 9.0 },
      { order: 13, pct_of_fundamental: 6.0 },
      { order: 17, pct_of_fundamental: 4.0 },
      { order: 19, pct_of_fundamental: 3.0 },
      { order: 23, pct_of_fundamental: 2.0 },
      { order: 25, pct_of_fundamental: 1.5 },
    ],
  },
  vfd_12_pulse: {
    id: "vfd_12_pulse",
    label: "12-pulse VFD",
    note: "Representative 12-pulse VFD spectrum (phase-shifting cancels 5th, 7th, 17th, 19th); verify against manufacturer data.",
    harmonics: [
      { order: 11, pct_of_fundamental: 7.5 },
      { order: 13, pct_of_fundamental: 5.0 },
      { order: 23, pct_of_fundamental: 2.5 },
      { order: 25, pct_of_fundamental: 2.0 },
      { order: 35, pct_of_fundamental: 1.0 },
      { order: 37, pct_of_fundamental: 0.8 },
    ],
  },
  vfd_18_pulse: {
    id: "vfd_18_pulse",
    label: "18-pulse VFD",
    note: "Representative 18-pulse VFD spectrum (cancels harmonics below 17th); verify against manufacturer data.",
    harmonics: [
      { order: 17, pct_of_fundamental: 2.4 },
      { order: 19, pct_of_fundamental: 1.8 },
      { order: 35, pct_of_fundamental: 0.6 },
      { order: 37, pct_of_fundamental: 0.5 },
    ],
  },
  smps_data_center: {
    id: "smps_data_center",
    label: "Switch-mode power supply / data center (single-phase IT)",
    note: "Representative single-phase SMPS / IT load spectrum with high 3rd and 9th triplen currents; verify against equipment data.",
    harmonics: [
      { order: 3, pct_of_fundamental: 65.0 },
      { order: 5, pct_of_fundamental: 42.0 },
      { order: 7, pct_of_fundamental: 20.0 },
      { order: 9, pct_of_fundamental: 8.0 },
      { order: 11, pct_of_fundamental: 5.0 },
      { order: 13, pct_of_fundamental: 3.0 },
      { order: 15, pct_of_fundamental: 2.0 },
    ],
  },
  linear: {
    id: "linear",
    label: "Pure linear / sinusoidal load",
    note: "Ideal sinusoidal load with zero harmonic currents (h >= 2).",
    harmonics: [],
  },
};

export const currentHarmonicEntrySchema = z
  .object({
    order: z.number().int().min(2).max(100),
    amps: z.number().finite().min(0).max(1_000_000).optional(),
    pct_of_fundamental: z.number().finite().min(0).max(1000).optional(),
  })
  .strict()
  .superRefine((entry, ctx) => {
    const hasAmps = entry.amps !== undefined;
    const hasPct = entry.pct_of_fundamental !== undefined;
    if (hasAmps === hasPct) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Harmonic order ${entry.order}: supply exactly one of "amps" or "pct_of_fundamental".`,
      });
    }
  });

export const voltageHarmonicEntrySchema = z
  .object({
    order: z.number().int().min(2).max(100),
    volts: z.number().finite().min(0).max(1_000_000).optional(),
    pct_of_fundamental: z.number().finite().min(0).max(1000).optional(),
  })
  .strict()
  .superRefine((entry, ctx) => {
    const hasVolts = entry.volts !== undefined;
    const hasPct = entry.pct_of_fundamental !== undefined;
    if (hasVolts === hasPct) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Voltage harmonic order ${entry.order}: supply exactly one of "volts" or "pct_of_fundamental".`,
      });
    }
  });

export const harmonicDistortionInputSchema = z
  .object({
    /** Nominal line-to-line bus voltage at PCC, V (e.g. 480, 208, 13800, 138000). */
    bus_voltage_v: z.number().finite().positive().max(1_000_000),
    /** Maximum demand load current I_L at PCC, A (IEEE 519-2022). */
    max_demand_load_current_a: z.number().finite().positive().max(1_000_000),
    /** Maximum available short-circuit current I_SC at PCC, A. */
    short_circuit_current_a: z.number().finite().positive().max(10_000_000),
    /** Optional fundamental current I_1, A. Defaults to max_demand_load_current_a when omitted. */
    fundamental_current_a: z.number().finite().positive().max(1_000_000).optional(),
    /** Optional fundamental voltage V_1, V, used as denominator for voltage harmonics. Defaults to bus_voltage_v. */
    fundamental_voltage_v: z.number().finite().positive().max(1_000_000).optional(),
    /** System wiring configuration controlling triplen neutral summation and kVA calculation. */
    system_type: z.enum(HARMONIC_SYSTEM_TYPES).default("3ph_4w_wye"),
    /** Representative nonlinear load spectrum preset. Mutually exclusive with current_harmonics. */
    load_preset: z.enum(HARMONIC_LOAD_PRESETS).optional(),
    /** Explicit current harmonic spectrum (h >= 2). Mutually exclusive with load_preset. */
    current_harmonics: z.array(currentHarmonicEntrySchema).max(100).optional(),
    /** Optional voltage harmonic spectrum at PCC (h >= 2) for IEEE 519-2022 Table 1 check. */
    voltage_harmonics: z.array(voltageHarmonicEntrySchema).max(100).optional(),
    /** Transformer rated eddy-current loss factor P_EC_R per IEEE C57.110-2018 (default 0.15 dry-type). */
    eddy_current_loss_factor: z.number().finite().positive().max(1.0).default(0.15),
    /** Optional transformer nameplate rating (kVA) to compute derated kVA and check loading. */
    transformer_kva: z.number().finite().positive().max(1_000_000).optional(),
  })
  .strict()
  .superRefine((i, ctx) => {
    const hasPreset = i.load_preset !== undefined;
    const hasExplicit = i.current_harmonics !== undefined;
    if (hasPreset === hasExplicit) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: hasPreset ? ["current_harmonics"] : ["load_preset"],
        message: hasPreset
          ? 'Supply either "load_preset" or "current_harmonics", not both.'
          : 'Supply either "load_preset" (e.g. "vfd_6_pulse") or an explicit "current_harmonics" array.',
      });
    }

    if (i.current_harmonics) {
      const seen = new Set<number>();
      i.current_harmonics.forEach((h, idx) => {
        if (seen.has(h.order)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["current_harmonics", idx, "order"],
            message: `Duplicate current harmonic order ${h.order}. Each harmonic order must appear once.`,
          });
        }
        seen.add(h.order);
      });
    }

    if (i.voltage_harmonics) {
      const seen = new Set<number>();
      i.voltage_harmonics.forEach((h, idx) => {
        if (seen.has(h.order)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["voltage_harmonics", idx, "order"],
            message: `Duplicate voltage harmonic order ${h.order}. Each harmonic order must appear once.`,
          });
        }
        seen.add(h.order);
      });
    }
  });

export type CurrentHarmonicEntry = z.input<typeof currentHarmonicEntrySchema>;
export type VoltageHarmonicEntry = z.input<typeof voltageHarmonicEntrySchema>;
export type HarmonicDistortionInput = z.input<typeof harmonicDistortionInputSchema>;

export interface VoltageHarmonicCheckRow {
  readonly order: number;
  readonly volts: number;
  readonly pctOfFundamental: number;
  readonly limitPct: number;
  readonly pass: boolean;
}

export interface CurrentHarmonicCheckRow {
  readonly order: number;
  readonly parity: "odd" | "even";
  readonly triplen: boolean;
  readonly band: HarmonicBandId;
  readonly amps: number;
  readonly pctOfFundamental: number;
  readonly pctOfIl: number;
  /** Table 2 limit (% of I_L), or null when bus voltage is outside 120 V–69 kV or h > 50. */
  readonly limitPct: number | null;
  readonly pass: boolean | null;
}

export interface HarmonicDistortionResult {
  readonly busVoltageV: number;
  readonly busVoltageKv: number;
  readonly fundamentalVoltageV: number;
  readonly maxDemandLoadCurrentA: number;
  readonly shortCircuitCurrentA: number;
  readonly fundamentalCurrentA: number;
  readonly fundamentalDefaultedToIl: boolean;
  readonly systemType: HarmonicSystemType;
  readonly spectrumSource: "preset" | "explicit";
  readonly loadPreset: HarmonicLoadPreset | null;
  /** IEEE 519-2022 Table 1 voltage distortion results. */
  readonly voltageTier: VoltageDistortionTier;
  readonly voltageChecked: boolean;
  readonly voltageRmsV: number | null;
  readonly thdVPct: number | null;
  readonly maxIndividualVoltagePct: number | null;
  readonly voltageIndividualPass: boolean | null;
  readonly voltageThdPass: boolean | null;
  readonly voltageStatus: "pass" | "fail" | "not_checked";
  readonly voltageHarmonics: readonly VoltageHarmonicCheckRow[];
  /** IEEE 519-2022 Table 2 current distortion results. */
  readonly iscIlRatio: number;
  readonly currentTier: CurrentDistortionTier;
  readonly currentTable2Applicable: boolean;
  readonly harmonicCurrentRmsA: number;
  readonly phaseRmsCurrentA: number;
  readonly tddPct: number;
  readonly thdIPct: number;
  readonly tddPass: boolean | null;
  readonly currentIndividualPass: boolean | null;
  readonly failingCurrentHarmonicOrders: readonly number[];
  readonly currentStatus: "pass" | "fail" | "not_applicable";
  readonly currentHarmonics: readonly CurrentHarmonicCheckRow[];
  /** IEEE C57.110-2018 transformer K-factor & derating results. */
  readonly kFactor: number;
  readonly harmonicLossFactorFhl: number;
  readonly recommendedKRating: KRatingTier;
  readonly eddyCurrentLossFactor: number;
  readonly iMaxPu: number;
  readonly transformerRatedKva: number | null;
  readonly transformerDeratedKva: number | null;
  readonly loadApparentKva: number;
  readonly transformerLoadingPctOfDerated: number | null;
  readonly transformerStatus: "pass" | "fail" | "not_checked";
  /** Triplen harmonic neutral current (3-phase 4-wire wye systems). */
  readonly triplenHarmonicRmsA: number;
  readonly triplenNeutralCurrentA: number | null;
  readonly neutralToPhasePct: number | null;
  readonly neutralOversizingRequired: boolean;
  /** Overall compliance summary. */
  readonly status: "pass" | "fail";
  readonly governingLimit: string;
}

export function selectVoltageTier(busVoltageKv: number): VoltageDistortionTier {
  if (busVoltageKv <= 1.0) return IEEE519_TABLE1_VOLTAGE_LIMITS[0];
  if (busVoltageKv <= 69.0) return IEEE519_TABLE1_VOLTAGE_LIMITS[1];
  if (busVoltageKv <= 161.0) return IEEE519_TABLE1_VOLTAGE_LIMITS[2];
  return IEEE519_TABLE1_VOLTAGE_LIMITS[3];
}

export function selectIscIlTier(iscIlRatio: number): CurrentDistortionTier {
  if (iscIlRatio < 20) return IEEE519_TABLE2_CURRENT_LIMITS[0];
  if (iscIlRatio < 50) return IEEE519_TABLE2_CURRENT_LIMITS[1];
  if (iscIlRatio < 100) return IEEE519_TABLE2_CURRENT_LIMITS[2];
  if (iscIlRatio < 1000) return IEEE519_TABLE2_CURRENT_LIMITS[3];
  return IEEE519_TABLE2_CURRENT_LIMITS[4];
}

export function currentHarmonicBand(order: number): HarmonicBandId {
  if (order < 11) return "3_to_10";
  if (order < 17) return "11_to_16";
  if (order < 23) return "17_to_22";
  if (order < 35) return "23_to_34";
  if (order <= 50) return "35_to_50";
  return "gt_50";
}

export function recommendKRating(kFactor: number): KRatingTier {
  if (kFactor <= 1.0 + 1e-9) return "K-1";
  if (kFactor <= 4.0 + 1e-9) return "K-4";
  if (kFactor <= 13.0 + 1e-9) return "K-13";
  if (kFactor <= 20.0 + 1e-9) return "K-20";
  if (kFactor <= 30.0 + 1e-9) return "K-30";
  if (kFactor <= 40.0 + 1e-9) return "K-40";
  return "> K-40";
}

/** Pure IEEE Std 519-2022 + IEEE Std C57.110-2018 calculation solver. */
export function harmonicDistortionIeee519(i: z.output<typeof harmonicDistortionInputSchema>): HarmonicDistortionResult {
  const busVoltageV = i.bus_voltage_v;
  const busVoltageKv = busVoltageV / 1000;
  const fundamentalVoltageV = i.fundamental_voltage_v ?? busVoltageV;
  const iL = i.max_demand_load_current_a;
  const iSc = i.short_circuit_current_a;
  const fundamentalDefaultedToIl = i.fundamental_current_a === undefined;
  const i1 = i.fundamental_current_a ?? iL;
  const iscIlRatio = iSc / iL;

  const voltageTier = selectVoltageTier(busVoltageKv);
  const currentTier = selectIscIlTier(iscIlRatio);
  const currentTable2Applicable = busVoltageV >= 120 && busVoltageV <= 69_000;

  // Resolve current harmonic spectrum (preset or explicit), sorted ascending by order.
  const spectrumSource = i.load_preset !== undefined ? "preset" : "explicit";
  const loadPreset = i.load_preset ?? null;
  const rawCurrent: readonly CurrentHarmonicEntry[] = (
    i.load_preset !== undefined ? HARMONIC_LOAD_PRESET_SPECTRA[i.load_preset].harmonics : i.current_harmonics ?? []
  )
    .slice()
    .sort((a, b) => a.order - b.order);

  let sumIhSq = 0;
  let sumIhSqH2 = 0;
  let sumTriplenSq = 0;
  const failingCurrentHarmonicOrders: number[] = [];

  const currentHarmonics: CurrentHarmonicCheckRow[] = rawCurrent.map((entry) => {
    const amps = entry.amps !== undefined ? entry.amps : (i1 * (entry.pct_of_fundamental ?? 0)) / 100;
    const pctOfFundamental = (amps / i1) * 100;
    const pctOfIl = (amps / iL) * 100;
    const parity: "odd" | "even" = entry.order % 2 === 0 ? "even" : "odd";
    const triplen = parity === "odd" && entry.order % 3 === 0;
    const band = currentHarmonicBand(entry.order);

    let limitPct: number | null = null;
    if (currentTable2Applicable && band !== "gt_50") {
      const oddLimit = currentTier.oddLimitsPct[band];
      limitPct = parity === "even" ? oddLimit * 0.25 : oddLimit;
    }
    const pass = limitPct === null ? null : pctOfIl <= limitPct + 1e-9;
    if (pass === false) failingCurrentHarmonicOrders.push(entry.order);

    sumIhSq += amps * amps;
    sumIhSqH2 += amps * amps * entry.order * entry.order;
    if (triplen) sumTriplenSq += amps * amps;

    return {
      order: entry.order,
      parity,
      triplen,
      band,
      amps,
      pctOfFundamental,
      pctOfIl,
      limitPct,
      pass,
    };
  });

  const harmonicCurrentRmsA = Math.sqrt(sumIhSq);
  const phaseRmsCurrentA = Math.sqrt(i1 * i1 + sumIhSq);
  const tddPct = (harmonicCurrentRmsA / iL) * 100;
  const thdIPct = (harmonicCurrentRmsA / i1) * 100;

  const tddPass = currentTable2Applicable ? tddPct <= currentTier.tddLimitPct + 1e-9 : null;
  const currentIndividualPass = currentTable2Applicable ? failingCurrentHarmonicOrders.length === 0 : null;
  const currentStatus: "pass" | "fail" | "not_applicable" = !currentTable2Applicable
    ? "not_applicable"
    : tddPass && currentIndividualPass
      ? "pass"
      : "fail";

  // Transformer K-factor (K = sum((Ih / I_rms)^2 * h^2)) and harmonic loss factor (F_HL).
  const totalCurrentSq = i1 * i1 + sumIhSq;
  const totalWeightedSq = i1 * i1 + sumIhSqH2;
  const kFactor = totalWeightedSq / totalCurrentSq;

  const sumPuSq = 1 + sumIhSq / (i1 * i1);
  const sumPuSqH2 = 1 + sumIhSqH2 / (i1 * i1);
  const harmonicLossFactorFhl = sumPuSqH2 / sumPuSq;

  const recommendedKRating = recommendKRating(kFactor);
  const eddyCurrentLossFactor = i.eddy_current_loss_factor;
  const iMaxPu = Math.sqrt((1 + eddyCurrentLossFactor) / (1 + harmonicLossFactorFhl * eddyCurrentLossFactor));

  const loadApparentKva =
    i.system_type === "1ph_2w"
      ? (busVoltageV * phaseRmsCurrentA) / 1000
      : (SQRT3 * busVoltageV * phaseRmsCurrentA) / 1000;
  const transformerRatedKva = i.transformer_kva ?? null;
  const transformerDeratedKva = transformerRatedKva !== null ? transformerRatedKva * iMaxPu : null;
  const transformerLoadingPctOfDerated =
    transformerDeratedKva !== null ? (loadApparentKva / transformerDeratedKva) * 100 : null;
  const transformerStatus: "pass" | "fail" | "not_checked" =
    transformerDeratedKva === null ? "not_checked" : loadApparentKva <= transformerDeratedKva + 1e-9 ? "pass" : "fail";

  // Triplen harmonic neutral current (3-phase 4-wire wye).
  const triplenHarmonicRmsA = Math.sqrt(sumTriplenSq);
  const isWye4w = i.system_type === "3ph_4w_wye";
  const triplenNeutralCurrentA = isWye4w ? 3 * triplenHarmonicRmsA : null;
  const neutralToPhasePct = triplenNeutralCurrentA !== null ? (triplenNeutralCurrentA / phaseRmsCurrentA) * 100 : null;
  const neutralOversizingRequired = neutralToPhasePct !== null && neutralToPhasePct > 100 + 1e-9;

  // Voltage harmonics (IEEE 519-2022 Table 1).
  const voltageChecked = i.voltage_harmonics !== undefined;
  let voltageRmsV: number | null = null;
  let thdVPct: number | null = null;
  let maxIndividualVoltagePct: number | null = null;
  let voltageIndividualPass: boolean | null = null;
  let voltageThdPass: boolean | null = null;
  let voltageStatus: "pass" | "fail" | "not_checked" = "not_checked";
  let voltageHarmonics: VoltageHarmonicCheckRow[] = [];

  if (i.voltage_harmonics !== undefined) {
    const sortedV = i.voltage_harmonics.slice().sort((a, b) => a.order - b.order);
    let sumVhSq = 0;
    let maxInd = 0;
    voltageHarmonics = sortedV.map((entry) => {
      const volts = entry.volts !== undefined ? entry.volts : (fundamentalVoltageV * (entry.pct_of_fundamental ?? 0)) / 100;
      const pctOfFundamental = (volts / fundamentalVoltageV) * 100;
      const pass = pctOfFundamental <= voltageTier.individualLimitPct + 1e-9;
      if (pctOfFundamental > maxInd) maxInd = pctOfFundamental;
      sumVhSq += volts * volts;
      return {
        order: entry.order,
        volts,
        pctOfFundamental,
        limitPct: voltageTier.individualLimitPct,
        pass,
      };
    });
    voltageRmsV = Math.sqrt(fundamentalVoltageV * fundamentalVoltageV + sumVhSq);
    thdVPct = (Math.sqrt(sumVhSq) / fundamentalVoltageV) * 100;
    maxIndividualVoltagePct = maxInd;
    voltageIndividualPass = voltageHarmonics.every((row) => row.pass);
    voltageThdPass = thdVPct <= voltageTier.thdLimitPct + 1e-9;
    voltageStatus = voltageIndividualPass && voltageThdPass ? "pass" : "fail";
  }

  // Overall status & governing limit summary.
  const failures: string[] = [];
  if (voltageStatus === "fail") {
    if (voltageThdPass === false && thdVPct !== null) {
      failures.push(`THD_V ${round(thdVPct, 2)}% > ${voltageTier.thdLimitPct}% (IEEE 519-2022 Table 1, ${voltageTier.label})`);
    }
    if (voltageIndividualPass === false && maxIndividualVoltagePct !== null) {
      failures.push(`Individual V_h ${round(maxIndividualVoltagePct, 2)}% > ${voltageTier.individualLimitPct}% (IEEE 519-2022 Table 1)`);
    }
  }
  if (currentStatus === "fail") {
    if (tddPass === false) {
      failures.push(`TDD ${round(tddPct, 2)}% > ${currentTier.tddLimitPct}% (IEEE 519-2022 Table 2, ${currentTier.label})`);
    }
    if (failingCurrentHarmonicOrders.length > 0) {
      failures.push(`Individual I_h orders [${failingCurrentHarmonicOrders.join(", ")}] exceed IEEE 519-2022 Table 2 (${currentTier.label})`);
    }
  }
  if (transformerStatus === "fail" && transformerDeratedKva !== null) {
    failures.push(`Load ${round(loadApparentKva, 1)} kVA > derated ${round(transformerDeratedKva, 1)} kVA (IEEE C57.110-2018)`);
  }

  const status: "pass" | "fail" = failures.length > 0 ? "fail" : "pass";
  let governingLimit: string;
  const firstFailure = failures[0];
  if (firstFailure !== undefined) {
    governingLimit = firstFailure;
  } else if (currentTable2Applicable) {
    governingLimit = `TDD ${round(tddPct, 2)}% <= ${currentTier.tddLimitPct}% (IEEE 519-2022 Table 2, ${currentTier.label})`;
  } else if (voltageChecked && thdVPct !== null) {
    governingLimit = `THD_V ${round(thdVPct, 2)}% <= ${voltageTier.thdLimitPct}% (IEEE 519-2022 Table 1, ${voltageTier.label})`;
  } else {
    governingLimit = `K-factor ${round(kFactor, 2)} (${recommendedKRating}), I_max_pu ${round(iMaxPu, 4)} (IEEE C57.110-2018)`;
  }

  return {
    busVoltageV,
    busVoltageKv,
    fundamentalVoltageV,
    maxDemandLoadCurrentA: iL,
    shortCircuitCurrentA: iSc,
    fundamentalCurrentA: i1,
    fundamentalDefaultedToIl,
    systemType: i.system_type,
    spectrumSource,
    loadPreset,
    voltageTier,
    voltageChecked,
    voltageRmsV,
    thdVPct,
    maxIndividualVoltagePct,
    voltageIndividualPass,
    voltageThdPass,
    voltageStatus,
    voltageHarmonics,
    iscIlRatio,
    currentTier,
    currentTable2Applicable,
    harmonicCurrentRmsA,
    phaseRmsCurrentA,
    tddPct,
    thdIPct,
    tddPass,
    currentIndividualPass,
    failingCurrentHarmonicOrders,
    currentStatus,
    currentHarmonics,
    kFactor,
    harmonicLossFactorFhl,
    recommendedKRating,
    eddyCurrentLossFactor,
    iMaxPu,
    transformerRatedKva,
    transformerDeratedKva,
    loadApparentKva,
    transformerLoadingPctOfDerated,
    transformerStatus,
    triplenHarmonicRmsA,
    triplenNeutralCurrentA,
    neutralToPhasePct,
    neutralOversizingRequired,
    status,
    governingLimit,
  };
}

export function runHarmonicDistortionIeee519(i: z.output<typeof harmonicDistortionInputSchema>): CalcOutput<HarmonicDistortionResult> {
  const r = harmonicDistortionIeee519(i);
  const issues: CalcIssue[] = [];

  if (!r.voltageChecked) {
    issues.push({
      severity: "info",
      message: "Voltage harmonics were not supplied; IEEE 519-2022 Table 1 voltage distortion was not checked.",
      cite: [CITE_IEEE519_TABLE1],
    });
  } else if (r.voltageStatus === "fail") {
    issues.push({
      severity: "warning",
      message: `Voltage distortion exceeds IEEE 519-2022 Table 1 (${r.voltageTier.label}): THD_V = ${round(r.thdVPct ?? 0, 2)}% (limit ${r.voltageTier.thdLimitPct}%), max individual = ${round(r.maxIndividualVoltagePct ?? 0, 2)}% (limit ${r.voltageTier.individualLimitPct}%).`,
      cite: [CITE_IEEE519_TABLE1],
    });
  }

  if (!r.currentTable2Applicable) {
    issues.push({
      severity: "warning",
      message: `Bus voltage ${r.busVoltageV} V is outside IEEE 519-2022 Table 2 scope (120 V through 69 kV); verify current limits against Table 3 or Table 4 separately.`,
      cite: [CITE_IEEE519_TABLE2],
    });
  } else if (r.currentStatus === "fail") {
    const parts: string[] = [];
    if (r.tddPass === false) parts.push(`TDD ${round(r.tddPct, 2)}% > ${r.currentTier.tddLimitPct}%`);
    if (r.failingCurrentHarmonicOrders.length > 0) parts.push(`orders [${r.failingCurrentHarmonicOrders.join(", ")}] exceed individual limits`);
    issues.push({
      severity: "warning",
      message: `Current distortion exceeds IEEE 519-2022 Table 2 (${r.currentTier.label}): ${parts.join("; ")}.`,
      cite: [CITE_IEEE519_TABLE2],
    });
  }

  if (r.currentHarmonics.some((h) => h.band === "gt_50")) {
    issues.push({
      severity: "info",
      message: "Current harmonics above order 50 are included in RMS, TDD, THD_I, and K-factor, but fall outside IEEE 519-2022 Table 2 individual band limits (h <= 50).",
      cite: [CITE_IEEE519_TABLE2],
    });
  }

  if (r.recommendedKRating === "> K-40") {
    issues.push({
      severity: "warning",
      message: `Calculated K-factor (${round(r.kFactor, 2)}) exceeds standard K-40 transformer ratings; harmonic filtering or custom transformer design is required.`,
      cite: [CITE_C57_KFACTOR],
    });
  }

  if (r.transformerStatus === "fail" && r.transformerRatedKva !== null && r.transformerDeratedKva !== null) {
    issues.push({
      severity: "warning",
      message: `Non-sinusoidal load (${round(r.loadApparentKva, 1)} kVA) exceeds IEEE C57.110-2018 derated capacity (${round(r.transformerDeratedKva, 1)} kVA of ${r.transformerRatedKva} kVA nameplate, I_max_pu = ${round(r.iMaxPu, 4)}).`,
      cite: [CITE_C57_DERATING],
    });
  }

  if (r.neutralOversizingRequired && r.triplenNeutralCurrentA !== null && r.neutralToPhasePct !== null) {
    issues.push({
      severity: "warning",
      message: `3-phase 4-wire wye triplen neutral current is ${round(r.triplenNeutralCurrentA, 2)} A (${round(r.neutralToPhasePct, 1)}% of phase RMS current > 100%); specify a 200%-rated neutral bus and oversized neutral conductor.`,
      cite: [CITE_TRIPLEN_NEUTRAL],
    });
  }

  if (r.loadPreset !== null) {
    issues.push({
      severity: "info",
      message: HARMONIC_LOAD_PRESET_SPECTRA[r.loadPreset].note,
      cite: [CITE_IEEE519_TABLE2],
    });
  }

  const values: CalcValue[] = [
    { key: "isc_il_ratio", label: "Short-circuit ratio (I_SC / I_L)", value: round(r.iscIlRatio, 2), unit: "ratio", cite: [CITE_IEEE519_TABLE2] },
    { key: "phase_rms_a", label: "Total RMS phase current", value: round(r.phaseRmsCurrentA, 2), unit: "A", cite: [CITE_IEEE519_TDD] },
    { key: "tdd_pct", label: "Total Demand Distortion (TDD)", value: round(r.tddPct, 2), unit: "pct", cite: [CITE_IEEE519_TDD] },
    { key: "tdd_limit_pct", label: "IEEE 519 Table 2 TDD limit", value: r.currentTable2Applicable ? r.currentTier.tddLimitPct : null, unit: "pct", cite: [CITE_IEEE519_TABLE2] },
    { key: "thd_i_pct", label: "Current THD (referenced to I_1)", value: round(r.thdIPct, 2), unit: "pct", cite: [CITE_IEEE519_THDI] },
    { key: "thd_v_pct", label: "Voltage THD (THD_V)", value: r.thdVPct !== null ? round(r.thdVPct, 2) : null, unit: "pct", cite: [CITE_IEEE519_TABLE1] },
    { key: "thd_v_limit_pct", label: "IEEE 519 Table 1 THD_V limit", value: r.voltageTier.thdLimitPct, unit: "pct", cite: [CITE_IEEE519_TABLE1] },
    { key: "voltage_rms_v", label: "RMS distorted voltage", value: r.voltageRmsV !== null ? round(r.voltageRmsV, 2) : null, unit: "V", cite: [CITE_IEEE519_TABLE1] },
    { key: "k_factor", label: "Transformer K-factor", value: round(r.kFactor, 4), unit: "ratio", cite: [CITE_C57_KFACTOR] },
    { key: "f_hl", label: "Harmonic loss factor (F_HL)", value: round(r.harmonicLossFactorFhl, 4), unit: "ratio", cite: [CITE_C57_FHL] },
    { key: "k_rating", label: "Recommended K-rated tier", value: r.recommendedKRating, unit: null, cite: [CITE_C57_KFACTOR] },
    { key: "i_max_pu", label: "IEEE C57.110 derating factor (I_max_pu)", value: round(r.iMaxPu, 4), unit: "ratio", cite: [CITE_C57_DERATING] },
    { key: "derated_kva", label: "Derated transformer capacity", value: r.transformerDeratedKva !== null ? round(r.transformerDeratedKva, 2) : null, unit: "kVA", cite: [CITE_C57_DERATING] },
    { key: "neutral_current_a", label: "Triplen neutral current (I_N)", value: r.triplenNeutralCurrentA !== null ? round(r.triplenNeutralCurrentA, 2) : null, unit: "A", cite: [CITE_TRIPLEN_NEUTRAL] },
    { key: "neutral_to_phase_pct", label: "Neutral-to-phase current ratio", value: r.neutralToPhasePct !== null ? round(r.neutralToPhasePct, 2) : null, unit: "pct", cite: [CITE_TRIPLEN_NEUTRAL] },
    { key: "status", label: "Overall compliance status", value: r.status, unit: null, cite: [CITE_IEEE519_TABLE1, CITE_IEEE519_TABLE2, CITE_C57_DERATING] },
  ];

  const steps: CalcStep[] = [
    {
      label: "IEEE 519-2022 Table 1 (Voltage Distortion)",
      detail: r.voltageChecked
        ? `Bus ${r.busVoltageKv} kV (${r.voltageTier.label}): V_rms = ${round(r.voltageRmsV ?? 0, 2)} V, THD_V = ${round(r.thdVPct ?? 0, 2)}% (limit ${r.voltageTier.thdLimitPct}%), max individual = ${round(r.maxIndividualVoltagePct ?? 0, 2)}% (limit ${r.voltageTier.individualLimitPct}%) -> ${r.voltageStatus.toUpperCase()}`
        : `Bus ${r.busVoltageKv} kV (${r.voltageTier.label}, limits ${r.voltageTier.individualLimitPct}% ind / ${r.voltageTier.thdLimitPct}% THD): voltage_harmonics omitted (not checked)`,
      cite: [CITE_IEEE519_TABLE1],
    },
    {
      label: "IEEE 519-2022 Table 2 (Current Distortion / TDD)",
      detail: `I_SC / I_L = ${r.shortCircuitCurrentA} / ${r.maxDemandLoadCurrentA} = ${round(r.iscIlRatio, 2)} (${r.currentTier.label}); I_rms = ${round(r.phaseRmsCurrentA, 2)} A; TDD = ${round(r.tddPct, 2)}% (limit ${r.currentTable2Applicable ? `${r.currentTier.tddLimitPct}%` : "N/A"}), THD_I = ${round(r.thdIPct, 2)}% -> ${r.currentStatus.toUpperCase()}`,
      cite: [CITE_IEEE519_TABLE2, CITE_IEEE519_EVEN],
    },
    {
      label: "IEEE C57.110-2018 (K-Factor & Transformer Derating)",
      detail: `K = ${round(r.kFactor, 4)} (${r.recommendedKRating}), F_HL = ${round(r.harmonicLossFactorFhl, 4)}, P_EC_R = ${r.eddyCurrentLossFactor} -> I_max_pu = ${round(r.iMaxPu, 4)}${r.transformerDeratedKva !== null && r.transformerRatedKva !== null ? `; derated = ${round(r.transformerDeratedKva, 2)} kVA of ${r.transformerRatedKva} kVA (load ${round(r.loadApparentKva, 2)} kVA)` : ""}`,
      cite: [CITE_C57_KFACTOR, CITE_C57_FHL, CITE_C57_DERATING],
    },
    {
      label: "Triplen Neutral Current",
      detail:
        r.triplenNeutralCurrentA !== null && r.neutralToPhasePct !== null
          ? `3-phase 4-wire wye: I_N = 3 x ${round(r.triplenHarmonicRmsA, 2)} A = ${round(r.triplenNeutralCurrentA, 2)} A (${round(r.neutralToPhasePct, 2)}% of phase RMS${r.neutralOversizingRequired ? " -> 200%-rated neutral required" : ""})`
          : `System type "${r.systemType}": 3-phase 4-wire wye triplen neutral addition not applicable`,
      cite: [CITE_TRIPLEN_NEUTRAL],
    },
  ];

  return { values, steps, issues, detail: r };
}

export const harmonicDistortionCalc = defineCalc({
  id: HARMONIC_DISTORTION_CALC_ID,
  version: HARMONIC_DISTORTION_CALC_VERSION,
  domain: "electrical",
  title: "Harmonic distortion & transformer K-factor derating (IEEE 519-2022 / C57.110-2018)",
  summary:
    "Checks PCC voltage harmonic distortion (IEEE Std 519-2022 Table 1 across <=1 kV, 1–69 kV, 69–161 kV, >161 kV), current TDD and individual odd/even harmonic limits across all five I_SC/I_L tiers (IEEE Std 519-2022 Table 2, with even harmonics capped at 25% of odd limits), transformer K-factor, harmonic loss factor F_HL, standard K-rating tier, eddy-current derating I_max_pu and derated kVA (IEEE Std C57.110-2018), and 3-phase 4-wire wye triplen neutral current.",
  codeFamily: null,
  needsModel: false,
  input: harmonicDistortionInputSchema,
  example: {
    bus_voltage_v: 480,
    max_demand_load_current_a: 400,
    short_circuit_current_a: 24000,
    system_type: "3ph_4w_wye",
    load_preset: "vfd_18_pulse",
    voltage_harmonics: [
      { order: 17, pct_of_fundamental: 0.8 },
      { order: 19, pct_of_fundamental: 0.6 },
    ],
    eddy_current_loss_factor: 0.15,
    transformer_kva: 500,
  },
  references: HARMONIC_DISTORTION_REFERENCES,
  run: (input) => runHarmonicDistortionIeee519(input),
});
