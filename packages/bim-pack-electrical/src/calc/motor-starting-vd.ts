// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  defineCalc,
  round,
  SQRT3,
  type CalcIssue,
  type CalcOutput,
  type CalcStep,
  type CalcValue,
  type Citation,
} from "@permitzip/bim-calc";
import {
  MOTOR_STARTING_VD_CALC_ID,
  MOTOR_STARTING_VD_CALC_VERSION,
  MOTOR_STARTING_VD_SHEET_ID,
} from "./motor-starting-vd-id";
import { MOTOR_STARTING_VD_REFERENCES } from "./motor-starting-vd-references";

export { MOTOR_STARTING_VD_CALC_ID, MOTOR_STARTING_VD_CALC_VERSION, MOTOR_STARTING_VD_SHEET_ID };

/**
 * IEEE Std 399 (Brown Book, Chapter 9), NEC Table 430.7(B), and NEMA MG 1
 * motor starting voltage dip, locked-rotor inrush, effective starting torque,
 * and reduced-voltage starter sizing calculation.
 */

export const NEMA_CODE_LETTERS = [
  "A",
  "B",
  "C",
  "D",
  "E",
  "F",
  "G",
  "H",
  "J",
  "K",
  "L",
  "M",
  "N",
  "P",
  "R",
  "S",
  "T",
  "U",
  "V",
] as const;

export type NemaCodeLetter = (typeof NEMA_CODE_LETTERS)[number];

export interface CodeLetterEntry {
  readonly minKvaPerHp: number;
  readonly maxKvaPerHp: number;
  readonly midKvaPerHp: number;
  readonly designKvaPerHp: number;
}

/**
 * NEC Table 430.7(B) / NEMA MG 1 locked-rotor indicating code letters (kVA per HP).
 * Conservative design value uses the upper bound of each code band (Code V is
 * 22.40 and up, so explicit locked_rotor_amps or lra_multiplier is recommended).
 */
export const NEC_CODE_LETTER_TABLE: Readonly<Record<NemaCodeLetter, CodeLetterEntry>> = {
  A: { minKvaPerHp: 0.0, maxKvaPerHp: 3.14, midKvaPerHp: 1.57, designKvaPerHp: 3.14 },
  B: { minKvaPerHp: 3.15, maxKvaPerHp: 3.54, midKvaPerHp: 3.35, designKvaPerHp: 3.54 },
  C: { minKvaPerHp: 3.55, maxKvaPerHp: 3.99, midKvaPerHp: 3.77, designKvaPerHp: 3.99 },
  D: { minKvaPerHp: 4.0, maxKvaPerHp: 4.49, midKvaPerHp: 4.25, designKvaPerHp: 4.49 },
  E: { minKvaPerHp: 4.5, maxKvaPerHp: 4.99, midKvaPerHp: 4.75, designKvaPerHp: 4.99 },
  F: { minKvaPerHp: 5.0, maxKvaPerHp: 5.59, midKvaPerHp: 5.3, designKvaPerHp: 5.59 },
  G: { minKvaPerHp: 5.6, maxKvaPerHp: 6.29, midKvaPerHp: 5.95, designKvaPerHp: 6.29 },
  H: { minKvaPerHp: 6.3, maxKvaPerHp: 7.09, midKvaPerHp: 6.7, designKvaPerHp: 7.09 },
  J: { minKvaPerHp: 7.1, maxKvaPerHp: 7.99, midKvaPerHp: 7.55, designKvaPerHp: 7.99 },
  K: { minKvaPerHp: 8.0, maxKvaPerHp: 8.99, midKvaPerHp: 8.5, designKvaPerHp: 8.99 },
  L: { minKvaPerHp: 9.0, maxKvaPerHp: 9.99, midKvaPerHp: 9.5, designKvaPerHp: 9.99 },
  M: { minKvaPerHp: 10.0, maxKvaPerHp: 11.19, midKvaPerHp: 10.6, designKvaPerHp: 11.19 },
  N: { minKvaPerHp: 11.2, maxKvaPerHp: 12.49, midKvaPerHp: 11.85, designKvaPerHp: 12.49 },
  P: { minKvaPerHp: 12.5, maxKvaPerHp: 13.99, midKvaPerHp: 13.25, designKvaPerHp: 13.99 },
  R: { minKvaPerHp: 14.0, maxKvaPerHp: 15.99, midKvaPerHp: 15.0, designKvaPerHp: 15.99 },
  S: { minKvaPerHp: 16.0, maxKvaPerHp: 17.99, midKvaPerHp: 17.0, designKvaPerHp: 17.99 },
  T: { minKvaPerHp: 18.0, maxKvaPerHp: 19.99, midKvaPerHp: 19.0, designKvaPerHp: 19.99 },
  U: { minKvaPerHp: 20.0, maxKvaPerHp: 22.39, midKvaPerHp: 21.2, designKvaPerHp: 22.39 },
  V: { minKvaPerHp: 22.4, maxKvaPerHp: 22.4, midKvaPerHp: 22.4, designKvaPerHp: 22.4 },
};

export const MOTOR_STARTER_TYPES = [
  "dol",
  "part_winding",
  "autotransformer_80",
  "autotransformer_65",
  "soft_starter",
  "wye_delta",
  "autotransformer_50",
  "vfd",
] as const;

export type MotorStarterType = (typeof MOTOR_STARTER_TYPES)[number];

export const MOTOR_STARTER_LABELS: Readonly<Record<MotorStarterType, string>> = {
  dol: "Across-the-Line (DOL)",
  part_winding: "Part-Winding",
  autotransformer_80: "Autotransformer (80% Tap)",
  autotransformer_65: "Autotransformer (65% Tap)",
  soft_starter: "Solid-State Soft Starter",
  wye_delta: "Wye-Delta",
  autotransformer_50: "Autotransformer (50% Tap)",
  vfd: "Variable Frequency Drive (VFD)",
};

/**
 * NEC Table 430.250 three-phase AC induction motor full-load current (A) for
 * standard 200 / 208 / 230 / 460 / 575 V columns (0.5 to 500 HP).
 */
const NEC_430_250_VOLTS = [200, 208, 230, 460, 575] as const;
const NEC_430_250_ROWS: readonly { readonly hp: number; readonly amps: readonly [number | null, number | null, number | null, number, number] }[] = [
  { hp: 0.5, amps: [2.5, 2.4, 2.2, 1.1, 0.9] },
  { hp: 0.75, amps: [3.7, 3.5, 3.2, 1.6, 1.3] },
  { hp: 1, amps: [4.8, 4.6, 4.2, 2.1, 1.7] },
  { hp: 1.5, amps: [6.9, 6.6, 6, 3, 2.4] },
  { hp: 2, amps: [7.8, 7.5, 6.8, 3.4, 2.7] },
  { hp: 3, amps: [11, 10.6, 9.6, 4.8, 3.9] },
  { hp: 5, amps: [17.5, 16.7, 15.2, 7.6, 6.1] },
  { hp: 7.5, amps: [25.3, 24.2, 22, 11, 9] },
  { hp: 10, amps: [32.2, 30.8, 28, 14, 11] },
  { hp: 15, amps: [48.3, 46.2, 42, 21, 17] },
  { hp: 20, amps: [62.1, 59.4, 54, 27, 22] },
  { hp: 25, amps: [78.2, 74.8, 68, 34, 27] },
  { hp: 30, amps: [92, 88, 80, 40, 32] },
  { hp: 40, amps: [120, 114, 104, 52, 41] },
  { hp: 50, amps: [150, 143, 130, 65, 52] },
  { hp: 60, amps: [177, 169, 154, 77, 62] },
  { hp: 75, amps: [221, 211, 192, 96, 77] },
  { hp: 100, amps: [285, 273, 248, 124, 99] },
  { hp: 125, amps: [359, 343, 312, 156, 125] },
  { hp: 150, amps: [414, 396, 360, 180, 144] },
  { hp: 200, amps: [552, 528, 480, 240, 192] },
  { hp: 250, amps: [null, null, null, 302, 242] },
  { hp: 300, amps: [null, null, null, 361, 289] },
  { hp: 350, amps: [null, null, null, 414, 336] },
  { hp: 400, amps: [null, null, null, 477, 382] },
  { hp: 450, amps: [null, null, null, 515, 412] },
  { hp: 500, amps: [null, null, null, 590, 472] },
];

export class MotorStartingVdInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MotorStartingVdInputError";
  }
}

export const motorStartingVdInputSchema = z
  .object({
    motor_hp: z
      .number()
      .min(0.5)
      .max(5000)
      .describe("Motor rated horsepower (0.5 to 5000 hp)."),
    system_voltage_v: z
      .number()
      .positive()
      .max(35000)
      .describe("Three-phase nominal line-to-line voltage in volts (e.g. 208, 240, 480, 600, 4160)."),
    nema_code_letter: z
      .enum(NEMA_CODE_LETTERS)
      .default("G")
      .describe("NEMA MG 1 / NEC Table 430.7(B) locked-rotor code letter (A through V, default G = 6.29 kVA/hp)."),
    motor_fla_a: z
      .number()
      .positive()
      .max(20000)
      .optional()
      .describe("Optional explicit motor full-load current (A). Omit to use NEC Table 430.250 or nameplate estimate."),
    lra_multiplier: z
      .number()
      .min(1.5)
      .max(15)
      .optional()
      .describe("Optional locked-rotor current multiplier times FLA (overrides nema_code_letter when locked_rotor_amps is omitted)."),
    locked_rotor_amps: z
      .number()
      .positive()
      .max(100000)
      .optional()
      .describe("Optional explicit full-voltage locked-rotor current LRA (A). Overrides lra_multiplier and nema_code_letter."),
    starting_pf: z
      .number()
      .min(0.1)
      .max(1.0)
      .optional()
      .describe("Motor locked-rotor starting power factor (lagging). Defaults to 0.30 for AC induction motors, 0.95 for VFD."),
    starter_type: z
      .enum(MOTOR_STARTER_TYPES)
      .default("dol")
      .describe("Starting method: dol, part_winding, autotransformer_80, autotransformer_65, autotransformer_50, wye_delta, soft_starter, or vfd."),
    current_limit_pct: z
      .number()
      .min(150)
      .max(600)
      .default(300)
      .describe("Soft-starter line current limit as percent of motor FLA (default 300%)."),
    vfd_current_factor: z
      .number()
      .min(1.0)
      .max(1.5)
      .default(1.25)
      .describe("VFD starting line current multiple of motor FLA (1.00 to 1.50, default 1.25)."),
    transformer_kva: z
      .number()
      .positive()
      .max(100000)
      .describe("Supply transformer rated apparent power in kVA."),
    transformer_z_pct: z
      .number()
      .min(0.5)
      .max(25)
      .default(5.75)
      .describe("Supply transformer nameplate percent impedance %Z (default 5.75%)."),
    transformer_xr_ratio: z
      .number()
      .min(0.5)
      .max(50)
      .default(6.0)
      .describe("Supply transformer X/R ratio (default 6.0)."),
    utility_fault_mva: z
      .number()
      .positive()
      .max(100000)
      .optional()
      .describe("Optional upstream utility three-phase short-circuit MVA. Omit for an infinite utility bus."),
    utility_xr_ratio: z
      .number()
      .min(1)
      .max(60)
      .default(15.0)
      .describe("Upstream utility source X/R ratio when utility_fault_mva is specified (default 15.0)."),
    pre_existing_load_kva: z
      .number()
      .min(0)
      .max(100000)
      .default(0)
      .describe("Pre-existing running load on the transformer secondary / MCC bus in kVA (default 0)."),
    pre_existing_load_pf: z
      .number()
      .min(0.5)
      .max(1.0)
      .default(0.85)
      .describe("Power factor of the pre-existing running bus load (default 0.85 lagging)."),
    feeder_length_ft: z
      .number()
      .min(0)
      .max(20000)
      .default(0)
      .describe("One-way motor branch/feeder length from MCC bus to motor terminals in feet (default 0)."),
    feeder_r_ohm_per_kft: z
      .number()
      .min(0)
      .max(20)
      .default(0)
      .describe("Feeder conductor AC resistance in ohms per 1,000 ft per conductor (default 0)."),
    feeder_x_ohm_per_kft: z
      .number()
      .min(0)
      .max(20)
      .default(0)
      .describe("Feeder conductor reactance in ohms per 1,000 ft per conductor (default 0)."),
    parallel_sets: z
      .number()
      .int()
      .min(1)
      .max(12)
      .default(1)
      .describe("Number of parallel conductor sets per phase for the motor feeder (default 1)."),
    shared_lighting_bus: z
      .boolean()
      .default(false)
      .describe("True when lighting shares the transformer secondary bus (tightens default max_bus_dip_pct from 10% to 5% for flicker control)."),
    max_bus_dip_pct: z
      .number()
      .min(0.5)
      .max(50)
      .optional()
      .describe("Maximum allowable transformer secondary / MCC bus voltage dip (%). Defaults to 5% when shared_lighting_bus is true, else 10%."),
    max_terminal_dip_pct: z
      .number()
      .min(1)
      .max(50)
      .default(20)
      .describe("Maximum allowable motor terminal voltage dip (%; default 20%, corresponding to >= 80% rated terminal voltage)."),
    min_starting_torque_ratio: z
      .number()
      .min(0.05)
      .max(1.5)
      .optional()
      .describe("Optional minimum required ratio of effective starting torque to full-voltage locked-rotor torque (T_eff / T_LRT)."),
    motor_label: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .optional()
      .describe("Optional equipment tag or motor description (e.g. 'CHWP-1 75 HP Chiller Pump')."),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.feeder_length_ft > 0 && data.feeder_r_ohm_per_kft === 0 && data.feeder_x_ohm_per_kft === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["feeder_r_ohm_per_kft"],
        message: "When feeder_length_ft > 0, provide non-zero feeder_r_ohm_per_kft and/or feeder_x_ohm_per_kft.",
      });
    }
    if (data.pre_existing_load_kva > data.transformer_kva * 1.5) {
      ctx.addIssue({
        code: "custom",
        path: ["pre_existing_load_kva"],
        message: "pre_existing_load_kva exceeds 150% of transformer_kva.",
      });
    }
  });

export type MotorStartingVdRawInput = z.input<typeof motorStartingVdInputSchema>;
export type MotorStartingVdInput = z.output<typeof motorStartingVdInputSchema>;

type Complex = readonly [number, number];

function cAdd(a: Complex, b: Complex): Complex {
  return [a[0] + b[0], a[1] + b[1]];
}

function cMul(a: Complex, b: Complex): Complex {
  return [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
}

function cDiv(a: Complex, b: Complex): Complex {
  const denom = b[0] * b[0] + b[1] * b[1];
  if (denom <= 0) throw new MotorStartingVdInputError("Singular zero impedance encountered in voltage divider.");
  return [(a[0] * b[0] + a[1] * b[1]) / denom, (a[1] * b[0] - a[0] * b[1]) / denom];
}

function cInv(a: Complex): Complex {
  return cDiv([1, 0], a);
}

function cAbs(a: Complex): number {
  return Math.hypot(a[0], a[1]);
}

function citeMethod(code: string, edition: string | null, clause: string, detail?: string): Citation {
  const head = [code, edition, clause].filter(Boolean).join(" ");
  return {
    source: "method",
    code,
    edition,
    clause,
    ...(detail ? { detail } : {}),
    text: detail ? `${head}, ${detail}` : head,
  };
}

function citeCode(code: string, edition: string | null, clause: string, detail?: string): Citation {
  const head = [code, edition, clause].filter(Boolean).join(" ");
  return {
    source: "code",
    code,
    edition,
    clause,
    ...(detail ? { detail } : {}),
    text: detail ? `${head}, ${detail}` : head,
  };
}

function citeCriteria(clause: string, detail: string): Citation {
  return {
    source: "design_criteria",
    code: "IEEE Std 399 / IEEE Std 141",
    edition: "1997",
    clause,
    detail,
    text: `IEEE Std 399 / IEEE Std 141 ${clause}, ${detail}`,
  };
}

function nec430250Column(volts: number): (typeof NEC_430_250_VOLTS)[number] | null {
  if (volts >= 199 && volts <= 201) return 200;
  if (volts >= 202 && volts <= 215) return 208;
  if (volts >= 220 && volts <= 240) return 230;
  if (volts >= 440 && volts <= 480) return 460;
  if (volts >= 550 && volts <= 600) return 575;
  return null;
}

function resolveMotorFla(
  hp: number,
  volts: number,
  explicitFla: number | undefined,
): { readonly flaA: number; readonly basis: string; readonly cite: Citation } {
  if (explicitFla !== undefined) {
    return {
      flaA: explicitFla,
      basis: `Explicit nameplate FLA = ${round(explicitFla, 2)} A`,
      cite: citeMethod("Motor Nameplate", null, "Declared FLA", `${round(explicitFla, 2)} A`),
    };
  }
  const col = nec430250Column(volts);
  if (col !== null) {
    const colIdx = NEC_430_250_VOLTS.indexOf(col);
    const row = NEC_430_250_ROWS.find((r) => Math.abs(r.hp - hp) < 1e-6);
    const tableAmps = row && colIdx >= 0 ? row.amps[colIdx] : null;
    if (tableAmps !== null && tableAmps !== undefined) {
      return {
        flaA: tableAmps,
        basis: `NEC Table 430.250 (${hp} hp, ${col} V column for ${volts} V system): ${tableAmps} A`,
        cite: citeCode("NEC", "2023", "Table 430.250", `${hp} hp at ${col} V column: ${tableAmps} A`),
      };
    }
  }
  const eff = hp >= 100 ? 0.94 : hp >= 10 ? 0.91 : 0.86;
  const pfRun = 0.85;
  const est = (hp * 745.7) / (SQRT3 * volts * eff * pfRun);
  return {
    flaA: est,
    basis: `Estimated FLA = (${hp} hp x 745.7) / (sqrt(3) x ${volts} V x ${eff} eff x ${pfRun} PF) = ${round(est, 2)} A`,
    cite: citeMethod("NEMA MG 1", null, "3-Phase Induction Motor FLA Estimate", `eff=${eff}, PF=${pfRun}`),
  };
}

export interface ComplexImpedanceSummary {
  readonly rOhm: number;
  readonly xOhm: number;
  readonly zOhm: number;
}

export interface StarterEvaluationRow {
  readonly starterType: MotorStarterType;
  readonly label: string;
  readonly lineCurrentFactor: number;
  readonly torqueFactor: number;
  readonly startingPf: number;
  readonly startingKvaRated: number;
  readonly startingCurrentRatedA: number;
  readonly actualStartingCurrentA: number;
  readonly startingKvaActual: number;
  readonly busVoltagePu: number;
  readonly busVoltageDipPct: number;
  readonly incrementalBusDipPct: number;
  readonly terminalVoltagePu: number;
  readonly terminalVoltagePct: number;
  readonly terminalVoltageDipPct: number;
  readonly effectiveTorqueRatio: number;
  readonly kvaBaseBusDipPct: number;
  readonly busDipPass: boolean;
  readonly terminalDipPass: boolean;
  readonly torquePass: boolean;
  readonly status: "PASS" | "FAIL";
}

export interface MotorStartingVdDetail {
  readonly motor: {
    readonly label: string | null;
    readonly hp: number;
    readonly systemVoltageV: number;
    readonly nemaCodeLetter: NemaCodeLetter;
    readonly kvaPerHp: number;
    readonly flaA: number;
    readonly flaBasis: string;
    readonly lockedRotorKva: number;
    readonly lockedRotorAmps: number;
    readonly lraToFlaRatio: number;
    readonly lraBasis: string;
  };
  readonly impedances: {
    readonly utility: ComplexImpedanceSummary;
    readonly transformer: ComplexImpedanceSummary;
    readonly sourceTotal: ComplexImpedanceSummary;
    readonly feeder: ComplexImpedanceSummary;
    readonly motorStarting: ComplexImpedanceSummary;
    readonly transformerScKva: number;
    readonly preExistingLoadKva: number;
    readonly preStartBusVoltagePu: number;
  };
  readonly limits: {
    readonly sharedLightingBus: boolean;
    readonly maxBusDipPct: number;
    readonly maxTerminalDipPct: number;
    readonly minTerminalVoltagePct: number;
    readonly minStartingTorqueRatio: number | null;
  };
  readonly selected: StarterEvaluationRow;
  readonly recommendedStarter: MotorStarterType | null;
  readonly starterComparison: readonly StarterEvaluationRow[];
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
}

function starterFactors(
  starterType: MotorStarterType,
  flaA: number,
  lraA: number,
  input: MotorStartingVdInput,
  explicitStartingPf: number | undefined,
): { readonly lineCurrentFactor: number; readonly torqueFactor: number; readonly startingPf: number } {
  const defaultAcPf = explicitStartingPf ?? 0.3;
  switch (starterType) {
    case "dol":
      return { lineCurrentFactor: 1.0, torqueFactor: 1.0, startingPf: defaultAcPf };
    case "part_winding":
      return { lineCurrentFactor: 0.65, torqueFactor: 0.48, startingPf: defaultAcPf };
    case "autotransformer_80":
      return { lineCurrentFactor: 0.64, torqueFactor: 0.64, startingPf: defaultAcPf };
    case "autotransformer_65":
      return { lineCurrentFactor: 0.4225, torqueFactor: 0.4225, startingPf: defaultAcPf };
    case "autotransformer_50":
      return { lineCurrentFactor: 0.25, torqueFactor: 0.25, startingPf: defaultAcPf };
    case "wye_delta":
      return { lineCurrentFactor: 1 / 3, torqueFactor: 1 / 3, startingPf: defaultAcPf };
    case "soft_starter": {
      const limitedA = Math.min(lraA, (input.current_limit_pct / 100) * flaA);
      const kI = limitedA / lraA;
      return { lineCurrentFactor: kI, torqueFactor: kI * kI, startingPf: defaultAcPf };
    }
    case "vfd": {
      const vfdA = Math.min(lraA, input.vfd_current_factor * flaA);
      const kI = vfdA / lraA;
      return {
        lineCurrentFactor: kI,
        torqueFactor: 1.0,
        startingPf: explicitStartingPf ?? 0.95,
      };
    }
  }
}

function evaluateStarter(
  starterType: MotorStarterType,
  params: {
    readonly volts: number;
    readonly flaA: number;
    readonly lraA: number;
    readonly lraKva: number;
    readonly zSrc: Complex;
    readonly zFdr: Complex;
    readonly yPre: Complex;
    readonly preStartBusVoltagePu: number;
    readonly txScKva: number;
    readonly maxBusDipPct: number;
    readonly maxTerminalDipPct: number;
    readonly minStartingTorqueRatio: number | null;
    readonly input: MotorStartingVdInput;
    readonly explicitStartingPf: number | undefined;
  },
): { readonly row: StarterEvaluationRow; readonly zMotor: Complex } {
  const factors = starterFactors(starterType, params.flaA, params.lraA, params.input, params.explicitStartingPf);
  const startingKvaRated = params.lraKva * factors.lineCurrentFactor;
  const startingCurrentRatedA = params.lraA * factors.lineCurrentFactor;

  const zmMag = (params.volts * params.volts) / (startingKvaRated * 1000);
  const thetaM = Math.acos(factors.startingPf);
  const zMotor: Complex = [zmMag * Math.cos(thetaM), zmMag * Math.sin(thetaM)];

  const zBranch = cAdd(params.zFdr, zMotor);
  const yBus = cAdd(cInv(zBranch), params.yPre);
  const zBusLoad = cInv(yBus);

  const vBusComplex = cDiv(zBusLoad, cAdd(params.zSrc, zBusLoad));
  const vTermComplex = cMul(vBusComplex, cDiv(zMotor, zBranch));

  const busVoltagePu = cAbs(vBusComplex);
  const terminalVoltagePu = cAbs(vTermComplex);
  const busVoltageDipPct = (1 - busVoltagePu) * 100;
  const incrementalBusDipPct = Math.max(0, (params.preStartBusVoltagePu - busVoltagePu) * 100);
  const terminalVoltagePct = terminalVoltagePu * 100;
  const terminalVoltageDipPct = (1 - terminalVoltagePu) * 100;

  const actualStartingCurrentA = startingCurrentRatedA * terminalVoltagePu;
  const startingKvaActual = startingKvaRated * terminalVoltagePu * terminalVoltagePu;
  const effectiveTorqueRatio = terminalVoltagePu * terminalVoltagePu * factors.torqueFactor;
  const kvaBaseBusDipPct = (startingKvaRated / (params.txScKva + startingKvaRated)) * 100;

  const busDipPass = busVoltageDipPct <= params.maxBusDipPct + 1e-9;
  const terminalDipPass = terminalVoltageDipPct <= params.maxTerminalDipPct + 1e-9;
  const torquePass =
    params.minStartingTorqueRatio === null ||
    effectiveTorqueRatio >= params.minStartingTorqueRatio - 1e-9;

  return {
    zMotor,
    row: {
      starterType,
      label: MOTOR_STARTER_LABELS[starterType],
      lineCurrentFactor: factors.lineCurrentFactor,
      torqueFactor: factors.torqueFactor,
      startingPf: factors.startingPf,
      startingKvaRated,
      startingCurrentRatedA,
      actualStartingCurrentA,
      startingKvaActual,
      busVoltagePu,
      busVoltageDipPct,
      incrementalBusDipPct,
      terminalVoltagePu,
      terminalVoltagePct,
      terminalVoltageDipPct,
      effectiveTorqueRatio,
      kvaBaseBusDipPct,
      busDipPass,
      terminalDipPass,
      torquePass,
      status: busDipPass && terminalDipPass && torquePass ? "PASS" : "FAIL",
    },
  };
}

/**
 * Runs the IEEE Std 399 / NEC Table 430.7(B) / NEMA MG 1 motor starting
 * voltage dip and reduced-voltage starter sizing calculation.
 */
export function runMotorStartingVd(raw: MotorStartingVdRawInput): CalcOutput<MotorStartingVdDetail> {
  const parsed = motorStartingVdInputSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new MotorStartingVdInputError(
      first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "Invalid motor starting voltage dip inputs.",
    );
  }
  const input = parsed.data;
  const volts = input.system_voltage_v;

  const flaInfo = resolveMotorFla(input.motor_hp, volts, input.motor_fla_a);
  const codeEntry = NEC_CODE_LETTER_TABLE[input.nema_code_letter];

  let lockedRotorKva: number;
  let lockedRotorAmps: number;
  let lraBasis: string;
  let lraCite: Citation;

  if (input.locked_rotor_amps !== undefined) {
    lockedRotorAmps = input.locked_rotor_amps;
    lockedRotorKva = (SQRT3 * volts * lockedRotorAmps) / 1000;
    lraBasis = `Explicit LRA = ${round(lockedRotorAmps, 1)} A -> ${round(lockedRotorKva, 2)} kVA`;
    lraCite = citeMethod("Motor Data", null, "Explicit Locked-Rotor Current", `${round(lockedRotorAmps, 1)} A`);
  } else if (input.lra_multiplier !== undefined) {
    lockedRotorAmps = input.lra_multiplier * flaInfo.flaA;
    lockedRotorKva = (SQRT3 * volts * lockedRotorAmps) / 1000;
    lraBasis = `${round(input.lra_multiplier, 2)} x FLA (${round(flaInfo.flaA, 1)} A) = ${round(lockedRotorAmps, 1)} A -> ${round(lockedRotorKva, 2)} kVA`;
    lraCite = citeMethod("NEMA MG 1", null, "Locked-Rotor Current Multiplier", `${round(input.lra_multiplier, 2)} x FLA`);
  } else {
    lockedRotorKva = input.motor_hp * codeEntry.designKvaPerHp;
    lockedRotorAmps = (lockedRotorKva * 1000) / (SQRT3 * volts);
    lraBasis = `NEC Table 430.7(B) Code ${input.nema_code_letter} (${codeEntry.minKvaPerHp.toFixed(2)}-${codeEntry.maxKvaPerHp.toFixed(2)} kVA/hp, upper bound ${codeEntry.designKvaPerHp.toFixed(2)} kVA/hp): ${round(lockedRotorKva, 2)} kVA`;
    lraCite = citeCode(
      "NEC",
      "2023",
      "Table 430.7(B)",
      `Code ${input.nema_code_letter} upper bound ${codeEntry.designKvaPerHp.toFixed(2)} kVA/hp`,
    );
  }

  const lraToFlaRatio = lockedRotorAmps / flaInfo.flaA;

  // Source & feeder complex impedances referred to secondary nominal voltage V_LL
  let zUtil: Complex = [0, 0];
  if (input.utility_fault_mva !== undefined) {
    const zUtilMag = (volts * volts) / (input.utility_fault_mva * 1e6);
    const thetaU = Math.atan(input.utility_xr_ratio);
    zUtil = [zUtilMag * Math.cos(thetaU), zUtilMag * Math.sin(thetaU)];
  }

  const zTxMag = (input.transformer_z_pct / 100) * ((volts * volts) / (input.transformer_kva * 1000));
  const thetaTx = Math.atan(input.transformer_xr_ratio);
  const zTx: Complex = [zTxMag * Math.cos(thetaTx), zTxMag * Math.sin(thetaTx)];
  const zSrc = cAdd(zUtil, zTx);

  const zFdr: Complex = [
    (input.feeder_r_ohm_per_kft * input.feeder_length_ft) / (1000 * input.parallel_sets),
    (input.feeder_x_ohm_per_kft * input.feeder_length_ft) / (1000 * input.parallel_sets),
  ];

  let yPre: Complex = [0, 0];
  let preStartBusVoltagePu = 1.0;
  if (input.pre_existing_load_kva > 0) {
    const zPreMag = (volts * volts) / (input.pre_existing_load_kva * 1000);
    const thetaPre = Math.acos(input.pre_existing_load_pf);
    const zPre: Complex = [zPreMag * Math.cos(thetaPre), zPreMag * Math.sin(thetaPre)];
    yPre = cInv(zPre);
    preStartBusVoltagePu = cAbs(cDiv(zPre, cAdd(zSrc, zPre)));
  }

  const txScKva = input.transformer_kva / (input.transformer_z_pct / 100);
  const maxBusDipPct = input.max_bus_dip_pct ?? (input.shared_lighting_bus ? 5.0 : 10.0);
  const maxTerminalDipPct = input.max_terminal_dip_pct;
  const minTerminalVoltagePct = 100 - maxTerminalDipPct;
  const minStartingTorqueRatio = input.min_starting_torque_ratio ?? null;

  const evalParams = {
    volts,
    flaA: flaInfo.flaA,
    lraA: lockedRotorAmps,
    lraKva: lockedRotorKva,
    zSrc,
    zFdr,
    yPre,
    preStartBusVoltagePu,
    txScKva,
    maxBusDipPct,
    maxTerminalDipPct,
    minStartingTorqueRatio,
    input,
    explicitStartingPf: input.starting_pf,
  };

  let selectedEval: { readonly row: StarterEvaluationRow; readonly zMotor: Complex } | null = null;
  const starterComparison: StarterEvaluationRow[] = [];

  for (const st of MOTOR_STARTER_TYPES) {
    const res = evaluateStarter(st, evalParams);
    starterComparison.push(res.row);
    if (st === input.starter_type) {
      selectedEval = res;
    }
  }
  if (!selectedEval) {
    throw new MotorStartingVdInputError(`Unsupported starter_type: ${input.starter_type}`);
  }
  const selected = selectedEval.row;
  const zMotor = selectedEval.zMotor;

  const recommendedStarter: MotorStarterType | null =
    selected.status === "PASS"
      ? selected.starterType
      : (starterComparison.find((r) => r.status === "PASS")?.starterType ?? null);

  const ieeeImpedanceCite = citeMethod(
    "IEEE Std 399",
    "1997",
    "Chapter 9 (Motor-Starting Studies)",
    "Complex impedance voltage-divider bus and terminal voltage dip",
  );
  const ieeeKvaCite = citeMethod(
    "IEEE Std 399",
    "1997",
    "Chapter 9",
    "kVA-base transformer bus voltage dip cross-check",
  );
  const nemaTorqueCite = citeMethod(
    "NEMA MG 1",
    null,
    "Starting Torque Scaling",
    "T_eff / T_LRT = (V_term_pu)^2 x k_torque_starter",
  );
  const busLimitCite = citeCriteria(
    input.shared_lighting_bus ? "Lighting Flicker Bus Limit" : "Industrial/Commercial Bus Limit",
    `<= ${round(maxBusDipPct, 1)}% allowable MCC/transformer bus voltage dip`,
  );
  const termLimitCite = citeCriteria(
    "Motor Terminal Voltage & Contactor Dropout Limit",
    `>= ${round(minTerminalVoltagePct, 1)}% terminal voltage (<= ${round(maxTerminalDipPct, 1)}% dip)`,
  );

  const warnings: string[] = [];
  const issues: CalcIssue[] = [];
  const assumptions: string[] = [
    "Steady-state locked-rotor impedance method (IEEE Std 399 Ch. 9); transient sub-cycle DC offset and dynamic acceleration speed-torque curves are not simulated.",
    input.utility_fault_mva === undefined
      ? "Infinite upstream utility bus assumed (utility_fault_mva not provided)."
      : `Upstream utility modeled at ${input.utility_fault_mva} MVA short-circuit capacity with X/R = ${input.utility_xr_ratio}.`,
    input.pre_existing_load_kva > 0
      ? `Pre-existing bus load of ${input.pre_existing_load_kva} kVA at PF ${input.pre_existing_load_pf} modeled as constant shunt impedance.`
      : "No pre-existing running load on the transformer secondary bus (pre_existing_load_kva = 0).",
  ];

  if (input.nema_code_letter === "V" && input.locked_rotor_amps === undefined && input.lra_multiplier === undefined) {
    const msg =
      "NEMA Code V spans 22.40 kVA/hp and above with no upper bound; supply explicit locked_rotor_amps or lra_multiplier from motor data.";
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [lraCite] });
  }

  if (!selected.busDipPass) {
    const msg = `MCC/transformer bus voltage dip ${round(selected.busVoltageDipPct, 2)}% exceeds the ${round(maxBusDipPct, 1)}% limit${recommendedStarter ? `; consider ${MOTOR_STARTER_LABELS[recommendedStarter]} (${recommendedStarter}).` : "; upsize transformer or split starting load."}`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [ieeeImpedanceCite, busLimitCite] });
  }

  if (!selected.terminalDipPass) {
    const msg = `Motor terminal voltage drops to ${round(selected.terminalVoltagePct, 2)}% (${round(selected.terminalVoltageDipPct, 2)}% dip), below the ${round(minTerminalVoltagePct, 1)}% minimum (risk of stall or magnetic contactor dropout)${recommendedStarter ? `; consider ${MOTOR_STARTER_LABELS[recommendedStarter]} (${recommendedStarter}).` : "."}`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [ieeeImpedanceCite, termLimitCite] });
  } else if (selected.terminalVoltagePct < 80) {
    const msg = `Motor terminal voltage ${round(selected.terminalVoltagePct, 2)}% is below the typical 80% NEMA magnetic contactor dropout threshold (permitted only by custom max_terminal_dip_pct = ${round(maxTerminalDipPct, 1)}%).`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [termLimitCite] });
  } else if (selected.terminalVoltagePct < 85) {
    const msg = `Motor terminal voltage ${round(selected.terminalVoltagePct, 2)}% is within 5% of the 80% NEMA contactor dropout threshold; verify load breakaway torque curve.`;
    warnings.push(msg);
    issues.push({ severity: "info", message: msg, cite: [termLimitCite] });
  }

  if (!selected.torquePass && minStartingTorqueRatio !== null) {
    const msg = `Effective starting torque ratio ${round(selected.effectiveTorqueRatio, 3)} is below required minimum ${round(minStartingTorqueRatio, 3)}${recommendedStarter ? `; consider ${MOTOR_STARTER_LABELS[recommendedStarter]} (${recommendedStarter}).` : "."}`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [nemaTorqueCite] });
  }

  const values: CalcValue[] = [
    { key: "motor_fla_a", label: "Motor full-load current (FLA)", value: round(flaInfo.flaA, 2), unit: "A", cite: [flaInfo.cite] },
    { key: "locked_rotor_kva", label: "Full-voltage locked-rotor kVA", value: round(lockedRotorKva, 2), unit: "kVA", cite: [lraCite] },
    { key: "locked_rotor_amps", label: "Full-voltage locked-rotor current (LRA)", value: round(lockedRotorAmps, 2), unit: "A", cite: [lraCite] },
    { key: "starting_kva_rated", label: "Starter-adjusted starting kVA (rated V)", value: round(selected.startingKvaRated, 2), unit: "kVA", cite: [lraCite, ieeeImpedanceCite] },
    { key: "starting_current_rated_a", label: "Starter-adjusted starting current (rated V)", value: round(selected.startingCurrentRatedA, 2), unit: "A", cite: [lraCite, ieeeImpedanceCite] },
    { key: "actual_starting_current_a", label: "Actual starting current (at depressed V)", value: round(selected.actualStartingCurrentA, 2), unit: "A", cite: [ieeeImpedanceCite] },
    { key: "bus_voltage_dip_pct", label: "Transformer / MCC bus voltage dip", value: round(selected.busVoltageDipPct, 2), unit: "pct", cite: [ieeeImpedanceCite, busLimitCite] },
    { key: "incremental_bus_dip_pct", label: "Incremental bus voltage dip during start", value: round(selected.incrementalBusDipPct, 2), unit: "pct", cite: [ieeeImpedanceCite] },
    { key: "terminal_voltage_dip_pct", label: "Motor terminal voltage dip", value: round(selected.terminalVoltageDipPct, 2), unit: "pct", cite: [ieeeImpedanceCite, termLimitCite] },
    { key: "terminal_voltage_pct", label: "Motor terminal voltage during start", value: round(selected.terminalVoltagePct, 2), unit: "pct", cite: [ieeeImpedanceCite, termLimitCite] },
    { key: "effective_torque_ratio", label: "Effective starting torque ratio (T_eff / T_LRT)", value: round(selected.effectiveTorqueRatio, 4), unit: "ratio", cite: [nemaTorqueCite] },
    { key: "kva_base_bus_dip_pct", label: "kVA-base bus dip cross-check", value: round(selected.kvaBaseBusDipPct, 2), unit: "pct", cite: [ieeeKvaCite] },
    { key: "recommended_starter", label: "Recommended starter", value: recommendedStarter, unit: null, cite: [ieeeImpedanceCite, busLimitCite, termLimitCite] },
    { key: "status", label: "Voltage dip & torque check status", value: selected.status, unit: null, cite: [ieeeImpedanceCite, busLimitCite, termLimitCite] },
  ];

  const steps: CalcStep[] = [
    {
      label: "Motor FLA & full-voltage LRA",
      detail: `${flaInfo.basis}; ${lraBasis} (LRA = ${round(lockedRotorAmps, 1)} A, ${round(lraToFlaRatio, 2)}x FLA).`,
      cite: [flaInfo.cite, lraCite],
    },
    {
      label: "Starter adjustment",
      detail: `${selected.label}: k_I = ${round(selected.lineCurrentFactor, 4)}, k_T = ${round(selected.torqueFactor, 4)}, starting PF = ${round(selected.startingPf, 2)} -> rated starting kVA = ${round(selected.startingKvaRated, 2)} kVA (${round(selected.startingCurrentRatedA, 1)} A).`,
      cite: [lraCite, nemaTorqueCite],
    },
    {
      label: "Complex impedances at motor voltage base",
      detail: `Z_src = ${round(zSrc[0], 5)} + j${round(zSrc[1], 5)} ohm (tx ${input.transformer_kva} kVA, ${input.transformer_z_pct}% Z, X/R ${input.transformer_xr_ratio}${input.utility_fault_mva ? `, util ${input.utility_fault_mva} MVA` : ", infinite utility"}); Z_fdr = ${round(zFdr[0], 5)} + j${round(zFdr[1], 5)} ohm; Z_motor = ${round(zMotor[0], 5)} + j${round(zMotor[1], 5)} ohm.`,
      cite: [ieeeImpedanceCite],
    },
    {
      label: "Voltage dip & effective torque",
      detail: `MCC bus dip = ${round(selected.busVoltageDipPct, 2)}% (limit <= ${round(maxBusDipPct, 1)}%, kVA-base check ${round(selected.kvaBaseBusDipPct, 2)}%); motor terminal voltage = ${round(selected.terminalVoltagePct, 2)}% (dip ${round(selected.terminalVoltageDipPct, 2)}%, limit <= ${round(maxTerminalDipPct, 1)}%); effective torque ratio = ${round(selected.effectiveTorqueRatio, 4)} -> ${selected.status}.`,
      cite: [ieeeImpedanceCite, busLimitCite, termLimitCite, nemaTorqueCite],
    },
  ];

  const toSummary = (c: Complex): ComplexImpedanceSummary => ({
    rOhm: round(c[0], 6),
    xOhm: round(c[1], 6),
    zOhm: round(cAbs(c), 6),
  });

  const detail: MotorStartingVdDetail = {
    motor: {
      label: input.motor_label ?? null,
      hp: input.motor_hp,
      systemVoltageV: volts,
      nemaCodeLetter: input.nema_code_letter,
      kvaPerHp: codeEntry.designKvaPerHp,
      flaA: round(flaInfo.flaA, 3),
      flaBasis: flaInfo.basis,
      lockedRotorKva: round(lockedRotorKva, 3),
      lockedRotorAmps: round(lockedRotorAmps, 3),
      lraToFlaRatio: round(lraToFlaRatio, 3),
      lraBasis,
    },
    impedances: {
      utility: toSummary(zUtil),
      transformer: toSummary(zTx),
      sourceTotal: toSummary(zSrc),
      feeder: toSummary(zFdr),
      motorStarting: toSummary(zMotor),
      transformerScKva: round(txScKva, 2),
      preExistingLoadKva: input.pre_existing_load_kva,
      preStartBusVoltagePu: round(preStartBusVoltagePu, 5),
    },
    limits: {
      sharedLightingBus: input.shared_lighting_bus,
      maxBusDipPct,
      maxTerminalDipPct,
      minTerminalVoltagePct,
      minStartingTorqueRatio,
    },
    selected,
    recommendedStarter,
    starterComparison,
    warnings,
    assumptions,
  };

  return { values, steps, issues, detail };
}

export const motorStartingVdCalc = defineCalc({
  id: MOTOR_STARTING_VD_CALC_ID,
  version: MOTOR_STARTING_VD_CALC_VERSION,
  domain: "electrical",
  title: "Motor starting voltage dip & reduced-voltage starter sizing (IEEE Std 399 / NEC 430.7(B))",
  summary:
    "Computes three-phase induction motor locked-rotor inrush from NEC Table 430.7(B) NEMA code letters (or explicit LRA / multiplier), solves complex source + transformer + feeder + motor impedance voltage division per IEEE Std 399 (Brown Book) for MCC bus voltage dip, motor terminal voltage during start, and effective starting torque ratio (V_term_pu)^2 x k_torque, checks allowable bus/lighting flicker and terminal voltage limits, and compares across-the-line (DOL), part-winding, autotransformer (80%/65%/50%), wye-delta, soft starter, and VFD options to recommend the lightest compliant starter.",
  codeFamily: null,
  needsModel: false,
  input: motorStartingVdInputSchema,
  example: {
    motor_label: "CHWP-1 Chiller Pump",
    motor_hp: 75,
    system_voltage_v: 480,
    nema_code_letter: "G",
    starter_type: "dol",
    transformer_kva: 1500,
    transformer_z_pct: 5.75,
    transformer_xr_ratio: 6.0,
    feeder_length_ft: 120,
    feeder_r_ohm_per_kft: 0.1,
    feeder_x_ohm_per_kft: 0.054,
  },
  references: MOTOR_STARTING_VD_REFERENCES,
  run: (input) => runMotorStartingVd(input),
});
