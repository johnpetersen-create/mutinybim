// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, round, SQRT3, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { GENERATOR_SIZING_CALC_ID, GENERATOR_SIZING_CALC_VERSION } from "./generator-sizing-id";
import { GENERATOR_SIZING_REFERENCES } from "./generator-sizing-references";

/**
 * `electrical.generator_sizing`: standby & emergency generator sizing,
 * ISO 8528-1 environmental derating, NFPA 110 / IEEE Std 446 multi-step load
 * sequencing with motor locked-rotor starting & alternator subtransient voltage
 * dip, nonlinear UPS harmonic oversizing, and NFPA 110 on-site fuel tank
 * runtime sizing (#822).
 *
 * Pure standalone engineering calculation (no model reads). Both `CALC_POINT`
 * and `CALC_SHEET_POINT` validate inputs through `generatorSizingInputSchema`
 * and solve through `sizeGenerator` so script and sheet outputs never diverge.
 */

export { GENERATOR_SIZING_CALC_ID, GENERATOR_SIZING_CALC_VERSION } from "./generator-sizing-id";

const cite = (
  source: Citation["source"],
  code: string,
  edition: string | null,
  clause: string,
  detail: string,
): Citation => ({
  source,
  code,
  edition,
  clause,
  detail,
  text: `${code}${edition ? ` ${edition}` : ""} ${clause}: ${detail}`,
});

export const CITE_ISO_DERATE = cite(
  "method",
  "ISO 8528-1 / IEEE Std 446",
  "2018 / 1995",
  "Site altitude & ambient derating",
  "altitude derating above 3,300 ft (3.5%/1,000 ft turbocharged diesel, 4.0%/1,000 ft naturally aspirated/NG) and ambient derating above 104 degF (1.0%/10 degF)",
);

export const CITE_NEMA_LRA = cite(
  "code",
  "NEMA MG 1 / NEC",
  "2023",
  "Table 430.7(B)",
  "locked-rotor indicating code letter upper-bound kVA/hp",
);

export const CITE_MOTOR_START = cite(
  "method",
  "IEEE Std 446 (Orange Book)",
  "1995",
  "Ch. 3 Motor Starting",
  "reduced-voltage / VFD motor starting kVA multipliers (ATL 1.00, wye-delta 0.33, 65% autotransformer 0.42, soft starter 0.50, VFD 0.25)",
);

export const CITE_STEP_LOADING = cite(
  "code",
  "NFPA 110 / NEC Articles 700, 701, 702",
  "2022 / 2023",
  "Step-loading sequence",
  "ordered emergency, legally required standby, and optional standby load steps with cumulative running and vector-summed peak starting demand",
);

export const CITE_VOLTAGE_DIP = cite(
  "method",
  "IEEE Std 446 (Orange Book)",
  "1995",
  "Ch. 3 Subtransient Voltage Dip",
  "DeltaV = (DeltaS_start * X''_d) / (S_gen + DeltaS_start * X''_d) and S_start,max = (S_base / X''_d) * (DeltaV_max / (1 - DeltaV_max))",
);

export const CITE_FREQ_DIP = cite(
  "method",
  "ISO 8528-5",
  "2022",
  "Class G2/G3 Block-Load Screening",
  "transient frequency dip screening against single-step real power block load (70% site kW reference for diesel, 50% for natural gas at 10% dip)",
);

export const CITE_HARMONICS = cite(
  "method",
  "IEEE Std 446 / Alternator Thermal Sizing",
  "1995",
  "Nonlinear & UPS Loads",
  "alternator apparent-power thermal oversizing for rectifier harmonic heating (typical 1.25x for 6-pulse, 1.10x for IGBT active front-end)",
);

export const CITE_NFPA110_FUEL = cite(
  "code",
  "NFPA 110",
  "2022",
  "5.5.3 / Class Runtime",
  "on-site fuel supply sizing (diesel 0.072 gal/kW-hr with unusable bottom/headspace margin; natural gas 10.5 scfh/kW)",
);

export const CITE_XD_DEFAULT = cite(
  "method",
  "IEEE Std 446",
  "1995",
  "Default alternator X''_d",
  "typical synchronous alternator subtransient reactance X''_d = 0.15 pu when not supplied from datasheet",
);

/** Standard reference limits and physical constants. */
export const ALTITUDE_THRESHOLD_FT = 3300;
export const ALTITUDE_DERATE_PCT_PER_KFT_TURBO_DIESEL = 3.5;
export const ALTITUDE_DERATE_PCT_PER_KFT_NA_OR_NG = 4.0;
export const AMBIENT_THRESHOLD_F = 104;
export const AMBIENT_DERATE_PCT_PER_10F = 1.0;
export const KW_PER_HP = 0.7457;
export const DEFAULT_XD_DOUBLE_PRIME_PU = 0.15;
export const DIESEL_GAL_PER_KW_HR = 0.072;
export const NG_SCFH_PER_KW = 10.5;
export const DIESEL_BLOCK_LOAD_REF_FRAC = 0.70;
export const NG_BLOCK_LOAD_REF_FRAC = 0.50;

/**
 * NEMA MG 1 / NEC Table 430.7(B) locked-rotor kVA/hp upper bounds by code letter.
 * Letters I, O, and Q are intentionally absent from NEMA/NEC.
 */
export const NEMA_CODE_LETTERS = [
  "A", "B", "C", "D", "E", "F", "G", "H", "J", "K", "L", "M", "N", "P", "R", "S", "T", "U", "V",
] as const;
export type NemaCodeLetter = (typeof NEMA_CODE_LETTERS)[number];

export const NEMA_CODE_LETTER_KVA_PER_HP: Readonly<Record<NemaCodeLetter, number>> = {
  A: 3.14,
  B: 3.54,
  C: 3.99,
  D: 4.49,
  E: 4.99,
  F: 5.59,
  G: 6.29,
  H: 7.09,
  J: 7.99,
  K: 8.99,
  L: 9.99,
  M: 11.19,
  N: 12.49,
  P: 13.99,
  R: 15.99,
  S: 17.99,
  T: 19.99,
  U: 22.39,
  V: 22.40,
};

export const MOTOR_STARTING_METHODS = [
  "across_the_line",
  "wye_delta",
  "autotransformer_65",
  "soft_starter",
  "vfd",
] as const;
export type MotorStartingMethod = (typeof MOTOR_STARTING_METHODS)[number];

export const MOTOR_STARTING_METHOD_FACTORS: Readonly<Record<MotorStartingMethod, number>> = {
  across_the_line: 1.0,
  wye_delta: 0.33,
  autotransformer_65: 0.42,
  soft_starter: 0.50,
  vfd: 0.25,
};

export type GeneratorDuty = "standby" | "prime";
export type GeneratorFuel = "diesel" | "natural_gas";
export type GeneratorAspiration = "turbocharged" | "naturally_aspirated";
export type GeneratorFuelLoadBasis = "operating" | "full_load";
export type GeneratorGoverningCriterion = "running_kw" | "peak_starting_kw" | "harmonic_kva" | "voltage_dip";

const xdSourcedSchema = z
  .object({
    value: z.number().finite().gt(0.05).lte(0.40),
    source: z.string().trim().min(3, "Provide the source (e.g. alternator datasheet)").max(200),
  })
  .strict();

const xdInputSchema = z.union([
  z.number().finite().gt(0.05).lte(0.40),
  xdSourcedSchema,
]);

const resistiveLightingLoadSchema = z
  .object({
    id: z.string().trim().min(1).max(60),
    label: z.string().trim().min(1).max(120),
    load_kind: z.literal("resistive_lighting"),
    running_kw: z.number().finite().positive().max(20_000),
    running_pf: z.number().finite().gt(0).lte(1).default(1.0),
  })
  .strict();

const generalKvaLoadSchema = z
  .object({
    id: z.string().trim().min(1).max(60),
    label: z.string().trim().min(1).max(120),
    load_kind: z.literal("general_kva"),
    running_kw: z.number().finite().positive().max(20_000),
    running_pf: z.number().finite().gt(0).lte(1).default(0.85),
  })
  .strict();

const upsNonlinearLoadSchema = z
  .object({
    id: z.string().trim().min(1).max(60),
    label: z.string().trim().min(1).max(120),
    load_kind: z.literal("ups_nonlinear"),
    running_kw: z.number().finite().positive().max(20_000),
    running_pf: z.number().finite().gt(0).lte(1).default(0.95),
    harmonic_oversize_factor: z.number().finite().gte(1.0).lte(2.5).default(1.25),
  })
  .strict();

const motorLoadSchema = z
  .object({
    id: z.string().trim().min(1).max(60),
    label: z.string().trim().min(1).max(120),
    load_kind: z.literal("motor"),
    hp: z.number().finite().positive().max(10_000).optional(),
    running_kw: z.number().finite().positive().max(10_000).optional(),
    motor_efficiency: z.number().finite().gt(0).lte(1).default(0.90),
    running_pf: z.number().finite().gt(0).lte(1).default(0.85),
    nema_code_letter: z.enum(NEMA_CODE_LETTERS).optional(),
    lra_kva_per_hp: z.number().finite().positive().max(30).optional(),
    starting_method: z.enum(MOTOR_STARTING_METHODS).default("across_the_line"),
    starting_kva_multiplier: z.number().finite().gt(0).lte(2.0).optional(),
    starting_pf: z.number().finite().gt(0).lte(1).default(0.40),
    harmonic_oversize_factor: z.number().finite().gte(1.0).lte(2.5).default(1.0),
  })
  .strict();

export const generatorLoadSchema = z.discriminatedUnion("load_kind", [
  resistiveLightingLoadSchema,
  generalKvaLoadSchema,
  upsNonlinearLoadSchema,
  motorLoadSchema,
]);

export const generatorStepSchema = z
  .object({
    label: z.string().trim().min(1).max(120).optional(),
    loads: z.array(generatorLoadSchema).min(1, "Each step must contain at least one load").max(50),
  })
  .strict();

export const generatorSizingInputSchema = z
  .object({
    voltage_v: z.number().finite().positive().max(35_000).describe("Nominal generator service voltage, V (line-to-line for 3-phase)."),
    phases: z.union([z.literal(1), z.literal(3)]).default(3),
    duty: z.enum(["standby", "prime"]).default("standby"),
    fuel: z.enum(["diesel", "natural_gas"]).default("diesel"),
    aspiration: z.enum(["turbocharged", "naturally_aspirated"]).optional(),
    rated_pf: z.number().finite().gt(0).lte(1).default(0.80),
    max_voltage_dip_pct: z.number().finite().gt(0).lte(50).default(20),
    max_freq_dip_pct: z.number().finite().gt(0).lte(25).default(10),
    xd_double_prime_pu: xdInputSchema.optional(),
    altitude_ft: z.number().finite().min(0).max(15_000).default(0),
    ambient_temp_f: z.number().finite().min(-60).max(150).default(77),
    spare_capacity_pct: z.number().finite().min(0).max(100).default(0),
    selected_gen_kw: z.number().finite().positive().max(50_000).optional(),
    selected_gen_skva: z.number().finite().positive().max(250_000).optional(),
    runtime_hours: z.number().finite().positive().max(720).optional(),
    fuel_load_basis: z.enum(["operating", "full_load"]).default("operating"),
    tank_unusable_margin_pct: z.number().finite().min(0).max(30).default(10),
    selected_tank_gal: z.number().finite().positive().max(500_000).optional(),
    steps: z.array(generatorStepSchema).min(1, "Provide at least one load step").max(10, "At most 10 load steps are supported"),
  })
  .strict()
  .superRefine((val, ctx) => {
    const seenIds = new Set<string>();
    val.steps.forEach((step, sIdx) => {
      step.loads.forEach((load, lIdx) => {
        const norm = load.id.toLowerCase();
        if (seenIds.has(norm)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["steps", sIdx, "loads", lIdx, "id"],
            message: `Duplicate load id "${load.id}". Every load across all steps must have a unique id.`,
          });
        }
        seenIds.add(norm);
        if (load.load_kind === "motor" && load.hp === undefined && load.running_kw === undefined) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["steps", sIdx, "loads", lIdx, "hp"],
            message: `Motor load "${load.id}" requires either hp or running_kw.`,
          });
        }
      });
    });

    if (val.selected_gen_skva !== undefined && val.selected_gen_kw === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["selected_gen_kw"],
        message: "selected_gen_kw is required when selected_gen_skva is provided.",
      });
    }

    if (val.selected_tank_gal !== undefined) {
      if (val.fuel !== "diesel") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["selected_tank_gal"],
          message: "selected_tank_gal applies only to diesel on-site fuel storage tanks (natural_gas uses utility gas flow in scfh).",
        });
      }
      if (val.runtime_hours === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["runtime_hours"],
          message: "runtime_hours is required when checking selected_tank_gal.",
        });
      }
    }
  });

export type GeneratorLoadInput = z.input<typeof generatorLoadSchema>;
export type GeneratorStepInput = z.input<typeof generatorStepSchema>;
export type GeneratorSizingInput = z.input<typeof generatorSizingInputSchema>;
export type GeneratorSizingParsedInput = z.output<typeof generatorSizingInputSchema>;

export interface GeneratorLoadResult {
  readonly id: string;
  readonly label: string;
  readonly loadKind: "resistive_lighting" | "motor" | "ups_nonlinear" | "general_kva";
  readonly hp: number | null;
  readonly runningKw: number;
  readonly runningKvar: number;
  readonly runningKva: number;
  readonly runningPf: number;
  readonly startingKw: number;
  readonly startingKvar: number;
  readonly startingKva: number;
  readonly startingPf: number;
  readonly harmonicOversizeFactor: number;
  readonly harmonicExtraKva: number;
  readonly nemaCodeLetter: NemaCodeLetter | null;
  readonly lraKvaPerHp: number | null;
  readonly startingMethod: MotorStartingMethod | null;
  readonly startingMultiplier: number | null;
}

export interface GeneratorStepResult {
  readonly stepNumber: number;
  readonly label: string;
  readonly loads: readonly GeneratorLoadResult[];
  readonly stepRunningKw: number;
  readonly stepRunningKvar: number;
  readonly cumulativeRunningKw: number;
  readonly cumulativeRunningKvar: number;
  readonly cumulativeRunningKva: number;
  readonly cumulativePf: number;
  readonly cumulativeThermalKva: number;
  readonly stepAddedStartKw: number;
  readonly stepAddedStartKvar: number;
  readonly stepAddedStartKva: number;
  readonly stepPeakKw: number;
  readonly stepPeakKvar: number;
  readonly stepPeakSkva: number;
  readonly voltageDipPct: number;
  readonly voltageDipPass: boolean;
  readonly estFreqDipPct: number;
  readonly freqDipPass: boolean;
}

export interface GeneratorFuelResult {
  readonly fuel: GeneratorFuel;
  readonly runtimeHours: number | null;
  readonly fuelLoadBasis: GeneratorFuelLoadBasis;
  readonly operatingLoadKw: number;
  readonly fullLoadKw: number;
  readonly operatingFuelRateGph: number | null;
  readonly fullLoadFuelRateGph: number | null;
  readonly operatingFuelRateScfh: number | null;
  readonly fullLoadFuelRateScfh: number | null;
  readonly requiredUsableFuelGal: number | null;
  readonly tankUnusableMarginPct: number | null;
  readonly requiredGrossTankGal: number | null;
  readonly totalGasVolumeScf: number | null;
  readonly selectedTankGal: number | null;
  readonly fuelTankPass: boolean | null;
}

export interface GeneratorSizingResult {
  readonly voltageV: number;
  readonly phases: 1 | 3;
  readonly duty: GeneratorDuty;
  readonly fuel: GeneratorFuel;
  readonly aspiration: GeneratorAspiration;
  readonly ratedPf: number;
  readonly maxVoltageDipPct: number;
  readonly maxFreqDipPct: number;
  readonly xdDoublePrimePu: number;
  readonly xdSource: string;
  readonly xdDefaulted: boolean;
  readonly altitudeFt: number;
  readonly ambientTempF: number;
  readonly altitudeDeratePct: number;
  readonly altitudeFactor: number;
  readonly ambientDeratePct: number;
  readonly ambientFactor: number;
  readonly siteDerateFactor: number;
  readonly spareCapacityPct: number;
  readonly totalRunningKw: number;
  readonly totalRunningKvar: number;
  readonly totalRunningKva: number;
  readonly overallRunningPf: number;
  readonly totalThermalKva: number;
  readonly peakStartingKw: number;
  readonly peakStepAddedSkva: number;
  readonly peakTotalSkva: number;
  readonly requiredSiteKw: number;
  readonly requiredSiteKva: number;
  readonly requiredSkva: number;
  readonly requiredGenKvaForDip: number;
  readonly requiredNameplateKw: number;
  readonly requiredNameplateKva: number;
  readonly governingCriterion: GeneratorGoverningCriterion;
  readonly runningAmps: number;
  readonly requiredGenAmps: number;
  readonly selectedGenKw: number | null;
  readonly selectedGenNameplateKva: number | null;
  readonly selectedGenSiteDeratedKw: number | null;
  readonly selectedGenSiteDeratedKva: number | null;
  readonly selectedGenEffectiveSkva: number | null;
  readonly maxVoltageDipActualPct: number;
  readonly maxFreqDipActualPct: number;
  readonly kwPass: boolean | null;
  readonly kvaPass: boolean | null;
  readonly voltageDipPass: boolean | null;
  readonly freqDipPass: boolean | null;
  readonly selectedGenPass: boolean | null;
  readonly fuelSizing: GeneratorFuelResult;
  readonly passes: boolean | null;
  readonly steps: readonly GeneratorStepResult[];
}

function sinFromPf(pf: number): number {
  return Math.sqrt(Math.max(0, 1 - pf * pf));
}

function lineAmps(kva: number, voltageV: number, phases: 1 | 3): number {
  return (kva * 1000) / (phases === 3 ? SQRT3 * voltageV : voltageV);
}

/** Pure NFPA 110 / IEEE Std 446 / ISO 8528 generator sizing solver. */
export function sizeGenerator(input: GeneratorSizingParsedInput): GeneratorSizingResult {
  const aspiration: GeneratorAspiration =
    input.aspiration ?? (input.fuel === "diesel" ? "turbocharged" : "naturally_aspirated");

  const altitudeRatePctPerKft =
    input.fuel === "diesel" && aspiration === "turbocharged"
      ? ALTITUDE_DERATE_PCT_PER_KFT_TURBO_DIESEL
      : ALTITUDE_DERATE_PCT_PER_KFT_NA_OR_NG;
  const altitudeDeratePct =
    input.altitude_ft > ALTITUDE_THRESHOLD_FT
      ? ((input.altitude_ft - ALTITUDE_THRESHOLD_FT) / 1000) * altitudeRatePctPerKft
      : 0;
  const altitudeFactor = 1 - altitudeDeratePct / 100;

  const ambientDeratePct =
    input.ambient_temp_f > AMBIENT_THRESHOLD_F
      ? ((input.ambient_temp_f - AMBIENT_THRESHOLD_F) / 10) * AMBIENT_DERATE_PCT_PER_10F
      : 0;
  const ambientFactor = 1 - ambientDeratePct / 100;
  const siteDerateFactor = altitudeFactor * ambientFactor;

  const xdDefaulted = input.xd_double_prime_pu === undefined;
  const xdDoublePrimePu =
    input.xd_double_prime_pu === undefined
      ? DEFAULT_XD_DOUBLE_PRIME_PU
      : typeof input.xd_double_prime_pu === "number"
        ? input.xd_double_prime_pu
        : input.xd_double_prime_pu.value;
  const xdSource =
    input.xd_double_prime_pu === undefined
      ? "IEEE Std 446 typical synchronous alternator default (0.15 pu)"
      : typeof input.xd_double_prime_pu === "number"
        ? "Caller-supplied alternator subtransient reactance"
        : input.xd_double_prime_pu.source;

  // First pass: evaluate load electrical characteristics and cumulative/peak envelopes.
  let prevRunKw = 0;
  let prevRunKvar = 0;
  let cumulativeHarmonicExtraKva = 0;
  let peakStartingKw = 0;
  let peakStepAddedSkva = 0;
  let peakTotalSkva = 0;

  interface StepDraft {
    readonly stepNumber: number;
    readonly label: string;
    readonly loads: readonly GeneratorLoadResult[];
    readonly stepRunningKw: number;
    readonly stepRunningKvar: number;
    readonly cumulativeRunningKw: number;
    readonly cumulativeRunningKvar: number;
    readonly cumulativeRunningKva: number;
    readonly cumulativePf: number;
    readonly cumulativeThermalKva: number;
    readonly stepAddedStartKw: number;
    readonly stepAddedStartKvar: number;
    readonly stepAddedStartKva: number;
    readonly stepPeakKw: number;
    readonly stepPeakKvar: number;
    readonly stepPeakSkva: number;
  }

  const stepDrafts: StepDraft[] = input.steps.map((step, sIdx) => {
    const stepNumber = sIdx + 1;
    const label = step.label ?? `Step ${stepNumber}`;
    let stepRunKw = 0;
    let stepRunKvar = 0;
    let stepStartKw = 0;
    let stepStartKvar = 0;

    const loads: GeneratorLoadResult[] = step.loads.map((load) => {
      if (load.load_kind === "motor") {
        const eff = load.motor_efficiency;
        const hp = load.hp ?? (load.running_kw as number * eff) / KW_PER_HP;
        const runningKw = load.running_kw ?? (hp * KW_PER_HP) / eff;
        const runningPf = load.running_pf;
        const runningKva = runningKw / runningPf;
        const runningKvar = runningKva * sinFromPf(runningPf);

        const codeLetter: NemaCodeLetter | null =
          load.lra_kva_per_hp === undefined ? (load.nema_code_letter ?? "G") : (load.nema_code_letter ?? null);
        const lraKvaPerHp = load.lra_kva_per_hp ?? NEMA_CODE_LETTER_KVA_PER_HP[codeLetter as NemaCodeLetter];
        const startingMultiplier = load.starting_kva_multiplier ?? MOTOR_STARTING_METHOD_FACTORS[load.starting_method];
        const startingKva = hp * lraKvaPerHp * startingMultiplier;
        const startingPf = load.starting_pf;
        const startingKw = startingKva * startingPf;
        const startingKvar = startingKva * sinFromPf(startingPf);
        const harmonicOversizeFactor = load.harmonic_oversize_factor;
        const harmonicExtraKva = (harmonicOversizeFactor - 1) * runningKva;

        stepRunKw += runningKw;
        stepRunKvar += runningKvar;
        stepStartKw += startingKw;
        stepStartKvar += startingKvar;
        cumulativeHarmonicExtraKva += harmonicExtraKva;

        return {
          id: load.id,
          label: load.label,
          loadKind: load.load_kind,
          hp,
          runningKw,
          runningKvar,
          runningKva,
          runningPf,
          startingKw,
          startingKvar,
          startingKva,
          startingPf,
          harmonicOversizeFactor,
          harmonicExtraKva,
          nemaCodeLetter: codeLetter,
          lraKvaPerHp,
          startingMethod: load.starting_method,
          startingMultiplier,
        };
      }

      const runningKw = load.running_kw;
      const runningPf = load.running_pf;
      const runningKva = runningKw / runningPf;
      const runningKvar = runningKva * sinFromPf(runningPf);
      const harmonicOversizeFactor = load.load_kind === "ups_nonlinear" ? load.harmonic_oversize_factor : 1.0;
      const harmonicExtraKva = (harmonicOversizeFactor - 1) * runningKva;

      stepRunKw += runningKw;
      stepRunKvar += runningKvar;
      stepStartKw += runningKw;
      stepStartKvar += runningKvar;
      cumulativeHarmonicExtraKva += harmonicExtraKva;

      return {
        id: load.id,
        label: load.label,
        loadKind: load.load_kind,
        hp: null,
        runningKw,
        runningKvar,
        runningKva,
        runningPf,
        startingKw: runningKw,
        startingKvar: runningKvar,
        startingKva: runningKva,
        startingPf: runningPf,
        harmonicOversizeFactor,
        harmonicExtraKva,
        nemaCodeLetter: null,
        lraKvaPerHp: null,
        startingMethod: null,
        startingMultiplier: null,
      };
    });

    const cumulativeRunningKw = prevRunKw + stepRunKw;
    const cumulativeRunningKvar = prevRunKvar + stepRunKvar;
    const cumulativeRunningKva = Math.hypot(cumulativeRunningKw, cumulativeRunningKvar);
    const cumulativePf = cumulativeRunningKva > 0 ? cumulativeRunningKw / cumulativeRunningKva : 1;
    const cumulativeThermalKva = cumulativeRunningKva + cumulativeHarmonicExtraKva;

    const stepAddedStartKva = Math.hypot(stepStartKw, stepStartKvar);
    const stepPeakKw = prevRunKw + stepStartKw;
    const stepPeakKvar = prevRunKvar + stepStartKvar;
    const stepPeakSkva = Math.hypot(stepPeakKw, stepPeakKvar);

    if (stepPeakKw > peakStartingKw) peakStartingKw = stepPeakKw;
    if (stepAddedStartKva > peakStepAddedSkva) peakStepAddedSkva = stepAddedStartKva;
    if (stepPeakSkva > peakTotalSkva) peakTotalSkva = stepPeakSkva;

    prevRunKw = cumulativeRunningKw;
    prevRunKvar = cumulativeRunningKvar;

    return {
      stepNumber,
      label,
      loads,
      stepRunningKw: stepRunKw,
      stepRunningKvar: stepRunKvar,
      cumulativeRunningKw,
      cumulativeRunningKvar,
      cumulativeRunningKva,
      cumulativePf,
      cumulativeThermalKva,
      stepAddedStartKw: stepStartKw,
      stepAddedStartKvar: stepStartKvar,
      stepAddedStartKva,
      stepPeakKw,
      stepPeakKvar,
      stepPeakSkva,
    };
  });

  const lastStep = stepDrafts[stepDrafts.length - 1] as StepDraft;
  const totalRunningKw = lastStep.cumulativeRunningKw;
  const totalRunningKvar = lastStep.cumulativeRunningKvar;
  const totalRunningKva = lastStep.cumulativeRunningKva;
  const overallRunningPf = lastStep.cumulativePf;
  const totalThermalKva = lastStep.cumulativeThermalKva;

  const spareFactor = 1 + input.spare_capacity_pct / 100;
  const requiredSiteKwFromRunning = totalRunningKw * spareFactor;
  const requiredSiteKwFromPeak = peakStartingKw * spareFactor;
  const requiredSiteKw = Math.max(requiredSiteKwFromRunning, requiredSiteKwFromPeak);
  const requiredSiteKva = totalThermalKva * spareFactor;

  const maxDipFrac = input.max_voltage_dip_pct / 100;
  const requiredSkva = peakStepAddedSkva;
  const requiredGenKvaForDip = (peakStepAddedSkva * xdDoublePrimePu * (1 - maxDipFrac)) / maxDipFrac;
  const requiredNameplateKwFromDip = requiredGenKvaForDip * input.rated_pf;
  const requiredNameplateKwFromRunning = requiredSiteKwFromRunning / siteDerateFactor;
  const requiredNameplateKwFromPeak = requiredSiteKwFromPeak / siteDerateFactor;
  const requiredNameplateKwFromHarmonicKva = (requiredSiteKva * input.rated_pf) / siteDerateFactor;

  const requiredNameplateKw = Math.max(
    requiredNameplateKwFromRunning,
    requiredNameplateKwFromPeak,
    requiredNameplateKwFromHarmonicKva,
    requiredNameplateKwFromDip,
  );
  const requiredNameplateKva = requiredNameplateKw / input.rated_pf;

  let governingCriterion: GeneratorGoverningCriterion = "running_kw";
  if (requiredNameplateKwFromDip >= requiredNameplateKw - 1e-9 && requiredNameplateKwFromDip > Math.max(requiredNameplateKwFromRunning, requiredNameplateKwFromPeak, requiredNameplateKwFromHarmonicKva)) {
    governingCriterion = "voltage_dip";
  } else if (requiredNameplateKwFromHarmonicKva >= requiredNameplateKw - 1e-9 && requiredNameplateKwFromHarmonicKva > Math.max(requiredNameplateKwFromRunning, requiredNameplateKwFromPeak)) {
    governingCriterion = "harmonic_kva";
  } else if (requiredNameplateKwFromPeak >= requiredNameplateKw - 1e-9 && requiredNameplateKwFromPeak > requiredNameplateKwFromRunning) {
    governingCriterion = "peak_starting_kw";
  }

  const runningAmps = lineAmps(totalRunningKva, input.voltage_v, input.phases);
  const requiredGenAmps = lineAmps(requiredNameplateKva, input.voltage_v, input.phases);

  const selectedGenKw = input.selected_gen_kw ?? null;
  const selectedGenNameplateKva = selectedGenKw !== null ? selectedGenKw / input.rated_pf : null;
  const selectedGenSiteDeratedKw = selectedGenKw !== null ? selectedGenKw * siteDerateFactor : null;
  const selectedGenSiteDeratedKva = selectedGenNameplateKva !== null ? selectedGenNameplateKva * siteDerateFactor : null;

  let selectedGenEffectiveSkva: number | null = null;
  let dipBaseKva: number;
  if (selectedGenNameplateKva !== null) {
    if (input.selected_gen_skva !== undefined) {
      selectedGenEffectiveSkva = input.selected_gen_skva;
      dipBaseKva = (input.selected_gen_skva * xdDoublePrimePu * (1 - maxDipFrac)) / maxDipFrac;
    } else {
      selectedGenEffectiveSkva = (selectedGenNameplateKva / xdDoublePrimePu) * (maxDipFrac / (1 - maxDipFrac));
      dipBaseKva = selectedGenNameplateKva;
    }
  } else {
    dipBaseKva = requiredNameplateKva;
  }

  const freqSiteKwBase = selectedGenSiteDeratedKw ?? requiredNameplateKw * siteDerateFactor;
  const blockLoadRefFrac = input.fuel === "diesel" ? DIESEL_BLOCK_LOAD_REF_FRAC : NG_BLOCK_LOAD_REF_FRAC;

  let maxVoltageDipActualPct = 0;
  let maxFreqDipActualPct = 0;

  const steps: GeneratorStepResult[] = stepDrafts.map((st) => {
    const xdTerm = st.stepAddedStartKva * xdDoublePrimePu;
    const voltageDipPct = dipBaseKva + xdTerm > 0 ? (xdTerm / (dipBaseKva + xdTerm)) * 100 : 0;
    const voltageDipPass = voltageDipPct <= input.max_voltage_dip_pct + 1e-9;

    const estFreqDipPct = freqSiteKwBase > 0 ? 10 * (st.stepAddedStartKw / (blockLoadRefFrac * freqSiteKwBase)) : 0;
    const freqDipPass = estFreqDipPct <= input.max_freq_dip_pct + 1e-9;

    if (voltageDipPct > maxVoltageDipActualPct) maxVoltageDipActualPct = voltageDipPct;
    if (estFreqDipPct > maxFreqDipActualPct) maxFreqDipActualPct = estFreqDipPct;

    return {
      ...st,
      voltageDipPct,
      voltageDipPass,
      estFreqDipPct,
      freqDipPass,
    };
  });

  const kwPass = selectedGenSiteDeratedKw !== null ? selectedGenSiteDeratedKw >= requiredSiteKw - 1e-9 : null;
  const kvaPass = selectedGenSiteDeratedKva !== null ? selectedGenSiteDeratedKva >= requiredSiteKva - 1e-9 : null;
  const voltageDipPass = selectedGenKw !== null ? maxVoltageDipActualPct <= input.max_voltage_dip_pct + 1e-9 : null;
  const freqDipPass = selectedGenKw !== null ? maxFreqDipActualPct <= input.max_freq_dip_pct + 1e-9 : null;
  const selectedGenPass =
    selectedGenKw !== null ? Boolean(kwPass && kvaPass && voltageDipPass && freqDipPass) : null;

  // NFPA 110 fuel consumption and on-site storage sizing.
  const fullLoadKw = selectedGenKw ?? requiredNameplateKw;
  const operatingFuelRateGph = input.fuel === "diesel" ? totalRunningKw * DIESEL_GAL_PER_KW_HR : null;
  const fullLoadFuelRateGph = input.fuel === "diesel" ? fullLoadKw * DIESEL_GAL_PER_KW_HR : null;
  const operatingFuelRateScfh = input.fuel === "natural_gas" ? totalRunningKw * NG_SCFH_PER_KW : null;
  const fullLoadFuelRateScfh = input.fuel === "natural_gas" ? fullLoadKw * NG_SCFH_PER_KW : null;

  const runtimeHours = input.runtime_hours ?? null;
  let requiredUsableFuelGal: number | null = null;
  let requiredGrossTankGal: number | null = null;
  let totalGasVolumeScf: number | null = null;
  const selectedTankGal = input.selected_tank_gal ?? null;
  let fuelTankPass: boolean | null = null;

  if (runtimeHours !== null) {
    if (input.fuel === "diesel") {
      const rateGph = input.fuel_load_basis === "full_load" ? (fullLoadFuelRateGph as number) : (operatingFuelRateGph as number);
      requiredUsableFuelGal = rateGph * runtimeHours;
      requiredGrossTankGal = requiredUsableFuelGal / (1 - input.tank_unusable_margin_pct / 100);
      if (selectedTankGal !== null) {
        fuelTankPass = selectedTankGal >= requiredGrossTankGal - 1e-9;
      }
    } else {
      const rateScfh = input.fuel_load_basis === "full_load" ? (fullLoadFuelRateScfh as number) : (operatingFuelRateScfh as number);
      totalGasVolumeScf = rateScfh * runtimeHours;
    }
  }

  const fuelSizing: GeneratorFuelResult = {
    fuel: input.fuel,
    runtimeHours,
    fuelLoadBasis: input.fuel_load_basis,
    operatingLoadKw: totalRunningKw,
    fullLoadKw,
    operatingFuelRateGph,
    fullLoadFuelRateGph,
    operatingFuelRateScfh,
    fullLoadFuelRateScfh,
    requiredUsableFuelGal,
    tankUnusableMarginPct: input.fuel === "diesel" && runtimeHours !== null ? input.tank_unusable_margin_pct : null,
    requiredGrossTankGal,
    totalGasVolumeScf,
    selectedTankGal,
    fuelTankPass,
  };

  let passes: boolean | null = null;
  if (selectedGenPass === false || fuelTankPass === false) {
    passes = false;
  } else if (selectedGenPass === true && (fuelTankPass === true || selectedTankGal === null)) {
    passes = true;
  }

  return {
    voltageV: input.voltage_v,
    phases: input.phases,
    duty: input.duty,
    fuel: input.fuel,
    aspiration,
    ratedPf: input.rated_pf,
    maxVoltageDipPct: input.max_voltage_dip_pct,
    maxFreqDipPct: input.max_freq_dip_pct,
    xdDoublePrimePu,
    xdSource,
    xdDefaulted,
    altitudeFt: input.altitude_ft,
    ambientTempF: input.ambient_temp_f,
    altitudeDeratePct,
    altitudeFactor,
    ambientDeratePct,
    ambientFactor,
    siteDerateFactor,
    spareCapacityPct: input.spare_capacity_pct,
    totalRunningKw,
    totalRunningKvar,
    totalRunningKva,
    overallRunningPf,
    totalThermalKva,
    peakStartingKw,
    peakStepAddedSkva,
    peakTotalSkva,
    requiredSiteKw,
    requiredSiteKva,
    requiredSkva,
    requiredGenKvaForDip,
    requiredNameplateKw,
    requiredNameplateKva,
    governingCriterion,
    runningAmps,
    requiredGenAmps,
    selectedGenKw,
    selectedGenNameplateKva,
    selectedGenSiteDeratedKw,
    selectedGenSiteDeratedKva,
    selectedGenEffectiveSkva,
    maxVoltageDipActualPct,
    maxFreqDipActualPct,
    kwPass,
    kvaPass,
    voltageDipPass,
    freqDipPass,
    selectedGenPass,
    fuelSizing,
    passes,
    steps,
  };
}

export function runGeneratorSizing(input: GeneratorSizingParsedInput): CalcOutput<GeneratorSizingResult> {
  const r = sizeGenerator(input);

  const xdCite: Citation = r.xdDefaulted
    ? CITE_XD_DEFAULT
    : cite("design_criteria", "Given with the inputs", null, r.xdSource, `X''_d = ${r.xdDoublePrimePu} pu`);

  const dipCites: Citation[] = [CITE_VOLTAGE_DIP, xdCite];
  const sizingCites: Citation[] = [CITE_STEP_LOADING, CITE_ISO_DERATE, CITE_HARMONICS, CITE_VOLTAGE_DIP];

  const values: CalcValue[] = [
    { key: "altitude_derate_pct", label: "Altitude derating", value: round(r.altitudeDeratePct, 2), unit: "pct", cite: [CITE_ISO_DERATE] },
    { key: "ambient_derate_pct", label: "Ambient temperature derating", value: round(r.ambientDeratePct, 2), unit: "pct", cite: [CITE_ISO_DERATE] },
    { key: "site_derate_factor", label: "Combined site derating factor", value: round(r.siteDerateFactor, 4), unit: "ratio", cite: [CITE_ISO_DERATE] },
    { key: "total_running_kw", label: "Cumulative running real power", value: round(r.totalRunningKw, 2), unit: "kW", cite: [CITE_STEP_LOADING] },
    { key: "total_running_kvar", label: "Cumulative running reactive power", value: round(r.totalRunningKvar, 2), unit: "kvar", cite: [CITE_STEP_LOADING] },
    { key: "total_running_kva", label: "Cumulative running apparent power", value: round(r.totalRunningKva, 2), unit: "kVA", cite: [CITE_STEP_LOADING] },
    { key: "overall_running_pf", label: "Effective running power factor", value: round(r.overallRunningPf, 4), unit: "ratio", cite: [CITE_STEP_LOADING] },
    { key: "total_thermal_kva", label: "Alternator thermal kVA (incl. nonlinear harmonics)", value: round(r.totalThermalKva, 2), unit: "kVA", cite: [CITE_HARMONICS] },
    { key: "peak_starting_kw", label: "Peak step starting real power", value: round(r.peakStartingKw, 2), unit: "kW", cite: [CITE_STEP_LOADING, CITE_MOTOR_START] },
    { key: "peak_step_added_skva", label: "Maximum single-step starting kVA", value: round(r.peakStepAddedSkva, 2), unit: "kVA", cite: [CITE_NEMA_LRA, CITE_MOTOR_START] },
    { key: "peak_total_skva", label: "Peak vector-summed starting kVA", value: round(r.peakTotalSkva, 2), unit: "kVA", cite: [CITE_STEP_LOADING, CITE_MOTOR_START] },
    { key: "required_site_kw", label: "Required minimum site-rated kW", value: round(r.requiredSiteKw, 2), unit: "kW", cite: [CITE_STEP_LOADING] },
    { key: "required_site_kva", label: "Required minimum site-rated kVA", value: round(r.requiredSiteKva, 2), unit: "kVA", cite: [CITE_STEP_LOADING, CITE_HARMONICS] },
    { key: "required_gen_kva_for_dip", label: "Required alternator kVA for voltage dip limit", value: round(r.requiredGenKvaForDip, 2), unit: "kVA", cite: dipCites },
    { key: "required_nameplate_kw", label: "Required standard-conditions nameplate kW", value: round(r.requiredNameplateKw, 2), unit: "kW", cite: sizingCites },
    { key: "required_nameplate_kva", label: "Required standard-conditions nameplate kVA", value: round(r.requiredNameplateKva, 2), unit: "kVA", cite: sizingCites },
    { key: "governing_criterion", label: "Governing sizing criterion", value: r.governingCriterion, unit: null, cite: sizingCites },
    { key: "running_amps", label: "Steady-state full-load current", value: round(r.runningAmps, 1), unit: "A", cite: [CITE_STEP_LOADING] },
    { key: "max_voltage_dip_actual_pct", label: "Worst-step transient voltage dip", value: round(r.maxVoltageDipActualPct, 2), unit: "pct", cite: dipCites },
    { key: "max_freq_dip_actual_pct", label: "Worst-step estimated frequency dip", value: round(r.maxFreqDipActualPct, 2), unit: "pct", cite: [CITE_FREQ_DIP] },
    { key: "selected_gen_site_derated_kw", label: "Selected generator site-derated kW", value: r.selectedGenSiteDeratedKw !== null ? round(r.selectedGenSiteDeratedKw, 2) : null, unit: "kW", cite: [CITE_ISO_DERATE] },
    { key: "selected_gen_effective_skva", label: "Selected generator starting kVA at max dip", value: r.selectedGenEffectiveSkva !== null ? round(r.selectedGenEffectiveSkva, 2) : null, unit: "kVA", cite: dipCites },
    { key: "selected_gen_pass", label: "Selected generator check", value: r.selectedGenPass, unit: null, cite: sizingCites },
    { key: "passes", label: "Overall generator & fuel compliance", value: r.passes, unit: null, cite: [...sizingCites, CITE_NFPA110_FUEL] },
  ];

  // Per-step summary values so reference cases and consumers can assert exact step numbers.
  for (const st of r.steps) {
    const p = `step_${st.stepNumber}`;
    values.push(
      { key: `${p}_running_kw`, label: `${st.label}: cumulative running kW`, value: round(st.cumulativeRunningKw, 2), unit: "kW", cite: [CITE_STEP_LOADING] },
      { key: `${p}_running_kva`, label: `${st.label}: cumulative running kVA`, value: round(st.cumulativeRunningKva, 2), unit: "kVA", cite: [CITE_STEP_LOADING] },
      { key: `${p}_peak_skva`, label: `${st.label}: peak starting kVA`, value: round(st.stepPeakSkva, 2), unit: "kVA", cite: [CITE_STEP_LOADING, CITE_MOTOR_START] },
      { key: `${p}_voltage_dip_pct`, label: `${st.label}: transient voltage dip`, value: round(st.voltageDipPct, 2), unit: "pct", cite: dipCites },
    );
  }

  // Fuel values
  if (r.fuel === "diesel") {
    values.push(
      { key: "operating_fuel_rate_gph", label: "Diesel burn rate at operating load", value: round(r.fuelSizing.operatingFuelRateGph as number, 2), unit: "gph", cite: [CITE_NFPA110_FUEL] },
      { key: "full_load_fuel_rate_gph", label: "Diesel burn rate at full rated load", value: round(r.fuelSizing.fullLoadFuelRateGph as number, 2), unit: "gph", cite: [CITE_NFPA110_FUEL] },
      { key: "required_usable_fuel_gal", label: "Required usable diesel fuel", value: r.fuelSizing.requiredUsableFuelGal !== null ? round(r.fuelSizing.requiredUsableFuelGal, 1) : null, unit: "gal", cite: [CITE_NFPA110_FUEL] },
      { key: "required_gross_tank_gal", label: "Required gross diesel tank volume", value: r.fuelSizing.requiredGrossTankGal !== null ? round(r.fuelSizing.requiredGrossTankGal, 1) : null, unit: "gal", cite: [CITE_NFPA110_FUEL] },
      { key: "fuel_tank_pass", label: "Selected diesel tank check", value: r.fuelSizing.fuelTankPass, unit: null, cite: [CITE_NFPA110_FUEL] },
    );
  } else {
    values.push(
      { key: "operating_fuel_rate_scfh", label: "Natural gas consumption at operating load", value: round(r.fuelSizing.operatingFuelRateScfh as number, 1), unit: "cfh", cite: [CITE_NFPA110_FUEL] },
      { key: "full_load_fuel_rate_scfh", label: "Natural gas consumption at full rated load", value: round(r.fuelSizing.fullLoadFuelRateScfh as number, 1), unit: "cfh", cite: [CITE_NFPA110_FUEL] },
    );
  }

  const steps: CalcStep[] = [
    {
      label: "Site & environmental derating (ISO 8528-1)",
      detail: `${r.duty} ${r.fuel} (${r.aspiration}), ${r.voltageV} V ${r.phases}-phase, PF ${r.ratedPf}: altitude ${r.altitudeFt} ft (derate ${round(r.altitudeDeratePct, 2)}%, factor ${round(r.altitudeFactor, 4)}), ambient ${r.ambientTempF} degF (derate ${round(r.ambientDeratePct, 2)}%, factor ${round(r.ambientFactor, 4)}) => combined site derate factor ${round(r.siteDerateFactor, 4)}`,
      cite: [CITE_ISO_DERATE],
    },
    ...r.steps.map((st) => ({
      label: `${st.label} (${st.loads.length} load${st.loads.length === 1 ? "" : "s"})`,
      detail: `Cum. running ${round(st.cumulativeRunningKw, 2)} kW / ${round(st.cumulativeRunningKva, 2)} kVA (PF ${round(st.cumulativePf, 3)}); step starting ${round(st.stepAddedStartKva, 2)} skVA, peak total ${round(st.stepPeakSkva, 2)} skVA; voltage dip ${round(st.voltageDipPct, 2)}% (limit ${r.maxVoltageDipPct}%), est. freq dip ${round(st.estFreqDipPct, 2)}% (limit ${r.maxFreqDipPct}%)`,
      cite: [CITE_STEP_LOADING, ...dipCites, CITE_FREQ_DIP],
    })),
    {
      label: "Governing generator size",
      detail: `Required site ${round(r.requiredSiteKw, 2)} kW / ${round(r.requiredSiteKva, 2)} kVA (spare ${r.spareCapacityPct}%); dip-limited base ${round(r.requiredGenKvaForDip, 2)} kVA => required standard nameplate ${round(r.requiredNameplateKw, 2)} kW (${round(r.requiredNameplateKva, 2)} kVA at PF ${r.ratedPf}), governed by ${r.governingCriterion}${r.selectedGenKw !== null ? `; selected ${r.selectedGenKw} kW (${round(r.selectedGenSiteDeratedKw as number, 2)} kW at site, ${round(r.selectedGenEffectiveSkva as number, 1)} skVA) => ${r.selectedGenPass ? "PASS" : "FAIL"}` : "; no selected_gen_kw supplied (not checked)"}`,
      cite: sizingCites,
    },
    {
      label: "NFPA 110 fuel & runtime sizing",
      detail:
        r.fuel === "diesel"
          ? r.fuelSizing.runtimeHours !== null
            ? `${r.fuelSizing.runtimeHours} hr (${r.fuelSizing.fuelLoadBasis} basis): operating ${round(r.fuelSizing.operatingFuelRateGph as number, 2)} gph, full-load ${round(r.fuelSizing.fullLoadFuelRateGph as number, 2)} gph => usable ${round(r.fuelSizing.requiredUsableFuelGal as number, 1)} gal, gross tank ${round(r.fuelSizing.requiredGrossTankGal as number, 1)} gal (incl. ${r.fuelSizing.tankUnusableMarginPct}% unusable margin)${r.fuelSizing.selectedTankGal !== null ? ` vs selected ${r.fuelSizing.selectedTankGal} gal (${r.fuelSizing.fuelTankPass ? "PASS" : "FAIL"})` : ""}`
            : `Operating burn rate ${round(r.fuelSizing.operatingFuelRateGph as number, 2)} gph, full-load ${round(r.fuelSizing.fullLoadFuelRateGph as number, 2)} gph (runtime_hours not supplied; tank volume not checked)`
          : `Natural gas flow: operating ${round(r.fuelSizing.operatingFuelRateScfh as number, 1)} scfh, full-load ${round(r.fuelSizing.fullLoadFuelRateScfh as number, 1)} scfh${r.fuelSizing.runtimeHours !== null ? ` (${round(r.fuelSizing.totalGasVolumeScf as number, 0)} scf over ${r.fuelSizing.runtimeHours} hr)` : ""}`,
      cite: [CITE_NFPA110_FUEL],
    },
  ];

  const issues: CalcIssue[] = [];
  if (r.selectedGenKw === null) {
    issues.push({
      severity: "warning",
      message: "Not checked: selected_gen_kw was not provided; step voltage and frequency dips were evaluated at the minimum required generator size.",
      cite: [],
    });
  } else {
    if (r.kwPass === false) {
      issues.push({
        severity: "error",
        message: `Selected generator site-derated capacity (${round(r.selectedGenSiteDeratedKw as number, 2)} kW) is less than required site real power (${round(r.requiredSiteKw, 2)} kW). Increase nameplate rating to at least ${round(r.requiredNameplateKw, 2)} kW.`,
        cite: [CITE_ISO_DERATE, CITE_STEP_LOADING],
      });
    }
    if (r.kvaPass === false) {
      issues.push({
        severity: "error",
        message: `Selected generator site-derated apparent power (${round(r.selectedGenSiteDeratedKva as number, 2)} kVA) is less than required thermal/harmonic kVA (${round(r.requiredSiteKva, 2)} kVA).`,
        cite: [CITE_HARMONICS, CITE_ISO_DERATE],
      });
    }
    if (r.voltageDipPass === false) {
      issues.push({
        severity: "error",
        message: `Worst-step transient voltage dip (${round(r.maxVoltageDipActualPct, 2)}%) exceeds the ${r.maxVoltageDipPct}% limit (required alternator base ${round(r.requiredGenKvaForDip, 1)} kVA). Upsize the alternator, re-sequence motor starts, or add reduced-voltage/VFD starting.`,
        cite: dipCites,
      });
    }
    if (r.freqDipPass === false) {
      issues.push({
        severity: "error",
        message: `Worst-step estimated transient frequency dip (${round(r.maxFreqDipActualPct, 2)}%) exceeds the ${r.maxFreqDipPct}% ISO 8528-5 screening limit. Split the step or upsize the prime mover.`,
        cite: [CITE_FREQ_DIP],
      });
    }
  }

  if (r.fuelSizing.fuelTankPass === false) {
    issues.push({
      severity: "error",
      message: `Selected diesel tank (${r.fuelSizing.selectedTankGal} gal) is smaller than the required gross tank volume (${round(r.fuelSizing.requiredGrossTankGal as number, 1)} gal for ${r.fuelSizing.runtimeHours} hr including ${r.fuelSizing.tankUnusableMarginPct}% unusable margin).`,
      cite: [CITE_NFPA110_FUEL],
    });
  }

  // Warn if any motor uses NEMA Code V (open-ended >= 22.4 kVA/hp).
  for (const st of r.steps) {
    for (const ld of st.loads) {
      if (ld.nemaCodeLetter === "V" && ld.loadKind === "motor") {
        issues.push({
          severity: "warning",
          message: `Motor "${ld.id}" uses NEMA Code Letter V (22.4 kVA/hp and up); verify exact locked-rotor kVA/hp from the motor datasheet and pass lra_kva_per_hp.`,
          cite: [CITE_NEMA_LRA],
        });
      }
    }
  }

  return { values, steps, issues, detail: r };
}

export const generatorSizingCalc = defineCalc({
  id: GENERATOR_SIZING_CALC_ID,
  version: GENERATOR_SIZING_CALC_VERSION,
  domain: "electrical",
  title: "Standby & emergency generator sizing (NFPA 110 / IEEE 446 / ISO 8528)",
  summary:
    "Size or verify a standby/prime diesel or natural-gas generator across ordered NFPA 110 load steps: ISO 8528-1 site altitude and ambient temperature derating, NEMA MG 1 / NEC Table 430.7(B) motor locked-rotor starting with reduced-voltage/VFD multipliers, nonlinear UPS harmonic oversizing, IEEE Std 446 subtransient voltage dip and ISO 8528-5 frequency dip screening, and NFPA 110 on-site diesel tank / natural gas runtime sizing.",
  codeFamily: null,
  needsModel: false,
  input: generatorSizingInputSchema,
  example: {
    voltage_v: 480,
    phases: 3,
    duty: "standby",
    fuel: "diesel",
    rated_pf: 0.8,
    max_voltage_dip_pct: 20,
    max_freq_dip_pct: 10,
    xd_double_prime_pu: { value: 0.15, source: "Alternator datasheet (example 500 kW standby unit)" },
    altitude_ft: 500,
    ambient_temp_f: 90,
    spare_capacity_pct: 10,
    selected_gen_kw: 500,
    runtime_hours: 24,
    selected_tank_gal: 750,
    steps: [
      {
        label: "Step 1: Life Safety & Fire Pump",
        loads: [
          { id: "egress_ltg", label: "Emergency Egress Lighting", load_kind: "resistive_lighting", running_kw: 40, running_pf: 1.0 },
          { id: "fire_pump", label: "75 HP Fire Pump", load_kind: "motor", hp: 75, motor_efficiency: 0.9, running_pf: 0.85, nema_code_letter: "G", starting_method: "across_the_line", starting_pf: 0.4 },
        ],
      },
      {
        label: "Step 2: Critical UPS",
        loads: [
          { id: "icu_ups", label: "ICU 6-Pulse UPS", load_kind: "ups_nonlinear", running_kw: 120, running_pf: 0.95, harmonic_oversize_factor: 1.25 },
        ],
      },
      {
        label: "Step 3: HVAC Chiller & Standby",
        loads: [
          { id: "chiller_1", label: "100 HP VFD Chiller", load_kind: "motor", hp: 100, motor_efficiency: 0.92, running_pf: 0.88, nema_code_letter: "G", starting_method: "vfd", starting_pf: 0.9 },
          { id: "gen_standby", label: "General Standby Branch", load_kind: "general_kva", running_kw: 50, running_pf: 0.85 },
        ],
      },
    ],
  },
  references: GENERATOR_SIZING_REFERENCES,
  run: (input) => runGeneratorSizing(input),
});
