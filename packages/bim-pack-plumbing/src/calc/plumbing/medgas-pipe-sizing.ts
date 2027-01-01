// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, methodCite, round } from "@permitzip/bim-calc";
import type { CalcIssue, CalcStep, CalcValue, Citation } from "@permitzip/bim-calc";
import { MEDGAS_PIPE_SIZING_CALC_ID, MEDGAS_PIPE_SIZING_CALC_VERSION } from "./medgas-pipe-sizing-id";
import { MEDGAS_PIPE_SIZING_REFERENCES } from "./medgas-pipe-sizing-references";

/**
 * NFPA 99-2024 Health Care Facilities Code & ASPE Plumbing Engineering Design
 * Handbook Vol. 3 medical gas and vacuum pipe sizing (`plumbing.medgas_pipe_sizing`).
 *
 * Covers:
 *  - Positive-pressure medical gases: O2, MA, N2O, CO2 (50–55 psig, 5 psi default
 *    allowable loss) and N2, IA (160–185 psig, 20 psi default allowable loss)
 *  - Vacuum services: Medical-Surgical Vacuum and WAGD (19–22 in. Hg vac, 3 in. Hg
 *    default allowable loss, 3/4" minimum main/branch per NFPA 99 5.1.10.11.1)
 *  - Clinical zone simultaneous-use diversity schedules (ASPE PEDH Vol. 3) with
 *    LPM -> SCFM (1 SCFM = 28.3168 LPM) and SCFM -> ACFM line-condition conversion
 *  - Exact ASTM B819 Type L and Type K copper tube bores (1/2" through 4")
 *  - Isothermal compressible Darcy-Weisbach friction loss (Swamee-Jain friction
 *    factor on drawn copper roughness eps = 0.000005 ft) and velocity limit advisory
 */

export const LPM_PER_SCFM = 28.3168;
export const P_STD_PSIA = 14.696;
export const BARO_STD_IN_HG = 29.92;
export const PSI_PER_IN_HG = P_STD_PSIA / BARO_STD_IN_HG;
export const T_STD_RANKINE = 527.67; // 68 degF
export const RHO_AIR_STD_LB_FT3 = 0.0752;
export const GC_FT_S2 = 32.174;
export const COPPER_ROUGHNESS_FT = 0.000005;
const CP_TO_LB_FT_S = 0.000671968975;

export const MEDGAS_SERVICE_IDS = [
  "oxygen",
  "medical_air",
  "nitrous_oxide",
  "carbon_dioxide",
  "nitrogen",
  "instrument_air",
  "medical_vacuum",
  "wagd",
] as const;
export type MedgasServiceId = (typeof MEDGAS_SERVICE_IDS)[number];

export const MEDGAS_TUBE_TYPES = ["type_l", "type_k"] as const;
export type MedgasTubeType = (typeof MEDGAS_TUBE_TYPES)[number];

export const MEDGAS_SEGMENT_ROLES = ["main_or_branch", "drop"] as const;
export type MedgasSegmentRole = (typeof MEDGAS_SEGMENT_ROLES)[number];

export const MEDGAS_SPACE_TYPES = [
  "operating_room",
  "icu_ccu",
  "recovery_pacu",
  "patient_room",
  "emergency_trauma",
  "exam_treatment",
] as const;
export type MedgasSpaceType = (typeof MEDGAS_SPACE_TYPES)[number];

export const ASTM_B819_NOMINAL_SIZES_IN = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4] as const;
export type AstmB819NominalIn = (typeof ASTM_B819_NOMINAL_SIZES_IN)[number];

export type MedgasServiceMode = "pressure" | "vacuum";
export type MedgasStatus = "PASS" | "FAIL";

export interface MedgasServiceSpec {
  readonly id: MedgasServiceId;
  readonly symbol: string;
  readonly label: string;
  readonly mode: MedgasServiceMode;
  readonly colorCode: string;
  readonly operatingBandLabel: string;
  readonly defaultPressurePsig: number | null;
  readonly defaultVacuumInHg: number | null;
  readonly defaultAllowableLossPsi: number | null;
  readonly defaultAllowableLossInHg: number | null;
  readonly specificGravity: number;
  readonly dynamicViscosityCp: number;
  readonly defaultMaxVelocityFpm: number;
  readonly minMainNominalIn: AstmB819NominalIn;
  readonly minDropNominalIn: AstmB819NominalIn;
}

export const MEDGAS_SERVICES: Readonly<Record<MedgasServiceId, MedgasServiceSpec>> = {
  oxygen: {
    id: "oxygen",
    symbol: "O2",
    label: "Oxygen (O2)",
    mode: "pressure",
    colorCode: "Green",
    operatingBandLabel: "50-55 psig",
    defaultPressurePsig: 50,
    defaultVacuumInHg: null,
    defaultAllowableLossPsi: 5,
    defaultAllowableLossInHg: null,
    specificGravity: 1.105,
    dynamicViscosityCp: 0.0204,
    defaultMaxVelocityFpm: 4000,
    minMainNominalIn: 0.5,
    minDropNominalIn: 0.5,
  },
  medical_air: {
    id: "medical_air",
    symbol: "MA",
    label: "Medical Air (MA)",
    mode: "pressure",
    colorCode: "Yellow",
    operatingBandLabel: "50-55 psig",
    defaultPressurePsig: 50,
    defaultVacuumInHg: null,
    defaultAllowableLossPsi: 5,
    defaultAllowableLossInHg: null,
    specificGravity: 1.0,
    dynamicViscosityCp: 0.0182,
    defaultMaxVelocityFpm: 4000,
    minMainNominalIn: 0.5,
    minDropNominalIn: 0.5,
  },
  nitrous_oxide: {
    id: "nitrous_oxide",
    symbol: "N2O",
    label: "Nitrous Oxide (N2O)",
    mode: "pressure",
    colorCode: "Blue",
    operatingBandLabel: "50-55 psig",
    defaultPressurePsig: 50,
    defaultVacuumInHg: null,
    defaultAllowableLossPsi: 5,
    defaultAllowableLossInHg: null,
    specificGravity: 1.53,
    dynamicViscosityCp: 0.0146,
    defaultMaxVelocityFpm: 4000,
    minMainNominalIn: 0.5,
    minDropNominalIn: 0.5,
  },
  carbon_dioxide: {
    id: "carbon_dioxide",
    symbol: "CO2",
    label: "Carbon Dioxide (CO2)",
    mode: "pressure",
    colorCode: "Gray",
    operatingBandLabel: "50-55 psig",
    defaultPressurePsig: 50,
    defaultVacuumInHg: null,
    defaultAllowableLossPsi: 5,
    defaultAllowableLossInHg: null,
    specificGravity: 1.529,
    dynamicViscosityCp: 0.0147,
    defaultMaxVelocityFpm: 4000,
    minMainNominalIn: 0.5,
    minDropNominalIn: 0.5,
  },
  nitrogen: {
    id: "nitrogen",
    symbol: "N2",
    label: "Nitrogen (N2)",
    mode: "pressure",
    colorCode: "Black",
    operatingBandLabel: "160-185 psig",
    defaultPressurePsig: 160,
    defaultVacuumInHg: null,
    defaultAllowableLossPsi: 20,
    defaultAllowableLossInHg: null,
    specificGravity: 0.967,
    dynamicViscosityCp: 0.0176,
    defaultMaxVelocityFpm: 5000,
    minMainNominalIn: 0.5,
    minDropNominalIn: 0.5,
  },
  instrument_air: {
    id: "instrument_air",
    symbol: "IA",
    label: "Instrument Air (IA)",
    mode: "pressure",
    colorCode: "Red",
    operatingBandLabel: "160-185 psig",
    defaultPressurePsig: 160,
    defaultVacuumInHg: null,
    defaultAllowableLossPsi: 20,
    defaultAllowableLossInHg: null,
    specificGravity: 1.0,
    dynamicViscosityCp: 0.0182,
    defaultMaxVelocityFpm: 5000,
    minMainNominalIn: 0.5,
    minDropNominalIn: 0.5,
  },
  medical_vacuum: {
    id: "medical_vacuum",
    symbol: "MedVac",
    label: "Medical-Surgical Vacuum",
    mode: "vacuum",
    colorCode: "White",
    operatingBandLabel: "19-22 in. Hg vac",
    defaultPressurePsig: null,
    defaultVacuumInHg: 19,
    defaultAllowableLossPsi: null,
    defaultAllowableLossInHg: 3,
    specificGravity: 1.0,
    dynamicViscosityCp: 0.0182,
    defaultMaxVelocityFpm: 5000,
    minMainNominalIn: 0.75,
    minDropNominalIn: 0.5,
  },
  wagd: {
    id: "wagd",
    symbol: "WAGD",
    label: "Waste Anesthetic Gas Disposal (WAGD)",
    mode: "vacuum",
    colorCode: "Violet",
    operatingBandLabel: "19 in. Hg vac",
    defaultPressurePsig: null,
    defaultVacuumInHg: 19,
    defaultAllowableLossPsi: null,
    defaultAllowableLossInHg: 3,
    specificGravity: 1.0,
    dynamicViscosityCp: 0.0182,
    defaultMaxVelocityFpm: 5000,
    minMainNominalIn: 0.75,
    minDropNominalIn: 0.5,
  },
};

export interface AstmB819TubeRow {
  readonly nominalIn: AstmB819NominalIn;
  readonly nominalLabel: string;
  readonly odIn: number;
  readonly wallLIn: number;
  readonly idLIn: number;
  readonly wallKIn: number;
  readonly idKIn: number;
}

/** Exact ASTM B819 hard-drawn seamless copper medical gas tube dimensions (inches). */
export const ASTM_B819_TUBE_TABLE: readonly AstmB819TubeRow[] = [
  { nominalIn: 0.5, nominalLabel: '1/2"', odIn: 0.625, wallLIn: 0.04, idLIn: 0.545, wallKIn: 0.049, idKIn: 0.527 },
  { nominalIn: 0.75, nominalLabel: '3/4"', odIn: 0.875, wallLIn: 0.045, idLIn: 0.785, wallKIn: 0.065, idKIn: 0.745 },
  { nominalIn: 1, nominalLabel: '1"', odIn: 1.125, wallLIn: 0.05, idLIn: 1.025, wallKIn: 0.065, idKIn: 0.995 },
  { nominalIn: 1.25, nominalLabel: '1-1/4"', odIn: 1.375, wallLIn: 0.055, idLIn: 1.265, wallKIn: 0.065, idKIn: 1.245 },
  { nominalIn: 1.5, nominalLabel: '1-1/2"', odIn: 1.625, wallLIn: 0.06, idLIn: 1.505, wallKIn: 0.072, idKIn: 1.481 },
  { nominalIn: 2, nominalLabel: '2"', odIn: 2.125, wallLIn: 0.07, idLIn: 1.985, wallKIn: 0.083, idKIn: 1.959 },
  { nominalIn: 2.5, nominalLabel: '2-1/2"', odIn: 2.625, wallLIn: 0.08, idLIn: 2.465, wallKIn: 0.095, idKIn: 2.435 },
  { nominalIn: 3, nominalLabel: '3"', odIn: 3.125, wallLIn: 0.09, idLIn: 2.945, wallKIn: 0.109, idKIn: 2.907 },
  { nominalIn: 4, nominalLabel: '4"', odIn: 4.125, wallLIn: 0.11, idLIn: 3.905, wallKIn: 0.134, idKIn: 3.857 },
];

export function astmB819InsideDiameterIn(nominalIn: AstmB819NominalIn, tubeType: MedgasTubeType): number {
  const row = ASTM_B819_TUBE_TABLE.find((r) => r.nominalIn === nominalIn);
  if (!row) throw new Error(`Unsupported ASTM B819 nominal tube size: ${nominalIn}`);
  return tubeType === "type_k" ? row.idKIn : row.idLIn;
}

export function astmB819NominalLabel(nominalIn: AstmB819NominalIn): string {
  const row = ASTM_B819_TUBE_TABLE.find((r) => r.nominalIn === nominalIn);
  return row ? row.nominalLabel : `${nominalIn}"`;
}

export const MEDGAS_SPACE_LABELS: Readonly<Record<MedgasSpaceType, string>> = {
  operating_room: "Operating Room (OR)",
  icu_ccu: "ICU / CCU",
  recovery_pacu: "Recovery / PACU",
  patient_room: "Patient Room",
  emergency_trauma: "Emergency / Trauma",
  exam_treatment: "Exam / Treatment",
};

interface DiversityTier {
  readonly maxOutlets: number;
  readonly factor: number;
}

/** Standard ASPE simultaneous-use diversity schedules by clinical space type and outlet count. */
export const ASPE_DIVERSITY_SCHEDULE: Readonly<Record<MedgasSpaceType, readonly DiversityTier[]>> = {
  operating_room: [
    { maxOutlets: 4, factor: 1.0 },
    { maxOutlets: 10, factor: 0.8 },
    { maxOutlets: 20, factor: 0.65 },
    { maxOutlets: Number.POSITIVE_INFINITY, factor: 0.55 },
  ],
  icu_ccu: [
    { maxOutlets: 4, factor: 1.0 },
    { maxOutlets: 10, factor: 0.75 },
    { maxOutlets: 20, factor: 0.6 },
    { maxOutlets: 40, factor: 0.5 },
    { maxOutlets: Number.POSITIVE_INFINITY, factor: 0.4 },
  ],
  recovery_pacu: [
    { maxOutlets: 4, factor: 1.0 },
    { maxOutlets: 10, factor: 0.7 },
    { maxOutlets: 20, factor: 0.55 },
    { maxOutlets: 40, factor: 0.45 },
    { maxOutlets: Number.POSITIVE_INFINITY, factor: 0.35 },
  ],
  emergency_trauma: [
    { maxOutlets: 4, factor: 1.0 },
    { maxOutlets: 10, factor: 0.75 },
    { maxOutlets: 20, factor: 0.6 },
    { maxOutlets: 40, factor: 0.45 },
    { maxOutlets: Number.POSITIVE_INFINITY, factor: 0.35 },
  ],
  patient_room: [
    { maxOutlets: 3, factor: 1.0 },
    { maxOutlets: 10, factor: 0.5 },
    { maxOutlets: 25, factor: 0.35 },
    { maxOutlets: 50, factor: 0.25 },
    { maxOutlets: Number.POSITIVE_INFINITY, factor: 0.2 },
  ],
  exam_treatment: [
    { maxOutlets: 3, factor: 1.0 },
    { maxOutlets: 10, factor: 0.45 },
    { maxOutlets: 25, factor: 0.3 },
    { maxOutlets: 50, factor: 0.22 },
    { maxOutlets: Number.POSITIVE_INFINITY, factor: 0.18 },
  ],
};

export function lookupAspeDiversityFactor(spaceType: MedgasSpaceType, outletCount: number): number {
  const tiers = ASPE_DIVERSITY_SCHEDULE[spaceType];
  for (const tier of tiers) {
    if (outletCount <= tier.maxOutlets) return tier.factor;
  }
  const last = tiers[tiers.length - 1];
  return last ? last.factor : 1;
}

/** Default outlet demand (SCFM) per clinical space and service when neither LPM nor SCFM per outlet is specified. */
export function defaultOutletFlowScfm(service: MedgasServiceId, spaceType: MedgasSpaceType): number {
  switch (service) {
    case "oxygen":
      return (spaceType === "operating_room" ? 50 : spaceType === "icu_ccu" || spaceType === "emergency_trauma" ? 30 : 20) / LPM_PER_SCFM;
    case "medical_air":
      return (spaceType === "operating_room" ? 50 : spaceType === "icu_ccu" ? 40 : spaceType === "emergency_trauma" ? 30 : 20) / LPM_PER_SCFM;
    case "nitrous_oxide":
    case "carbon_dioxide":
      return (spaceType === "operating_room" ? 20 : 15) / LPM_PER_SCFM;
    case "nitrogen":
    case "instrument_air":
      return spaceType === "operating_room" ? 15 : 10;
    case "medical_vacuum":
      return spaceType === "operating_room" ? 2.0 : spaceType === "icu_ccu" || spaceType === "recovery_pacu" || spaceType === "emergency_trauma" ? 1.5 : 1.0;
    case "wagd":
      return spaceType === "operating_room" ? 1.5 : 1.0;
  }
}

const nominalInSchema = z.union([
  z.literal(0.5),
  z.literal(0.75),
  z.literal(1),
  z.literal(1.25),
  z.literal(1.5),
  z.literal(2),
  z.literal(2.5),
  z.literal(3),
  z.literal(4),
]);

export const medgasZoneInputSchema = z
  .object({
    label: z.string().trim().min(1).max(80).optional().describe("Optional clinical zone or wing label."),
    space_type: z.enum(MEDGAS_SPACE_TYPES).describe("Clinical room classification for ASPE simultaneous-use diversity."),
    outlet_count: z.number().int().min(1).max(2000).describe("Number of station outlets or vacuum inlets in this zone."),
    flow_per_outlet_lpm: z.number().positive().max(2000).optional().describe("Outlet flow in LPM (converted via 1 SCFM = 28.3168 LPM). Mutually exclusive with flow_per_outlet_scfm."),
    flow_per_outlet_scfm: z.number().positive().max(200).optional().describe("Outlet flow in SCFM. Mutually exclusive with flow_per_outlet_lpm."),
    diversity_factor: z.number().gt(0).max(1).optional().describe("Optional explicit simultaneous-use diversity factor override in (0, 1]."),
  })
  .strict()
  .superRefine((zone, ctx) => {
    if (zone.flow_per_outlet_lpm !== undefined && zone.flow_per_outlet_scfm !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["flow_per_outlet_scfm"],
        message: "Provide either flow_per_outlet_lpm or flow_per_outlet_scfm, not both.",
      });
    }
  });

export const medgasPipeSizingInputSchema = z
  .object({
    mark: z.string().trim().min(1).max(80).optional().describe("Pipe segment, riser, or branch identifier (e.g. O2-MAIN-1)."),
    service: z.enum(MEDGAS_SERVICE_IDS).describe("NFPA 99 medical gas or vacuum service."),
    tube_type: z.enum(MEDGAS_TUBE_TYPES).default("type_l").describe("ASTM B819 copper tube wall schedule: type_l (default) or type_k (required above 185 psig)."),
    segment_role: z.enum(MEDGAS_SEGMENT_ROLES).default("main_or_branch").describe("main_or_branch (3/4 in min for vacuum, 1/2 in for positive pressure) or drop (1/2 in min)."),
    design_flow_scfm: z.number().positive().max(20_000).optional().describe("Direct diversity-adjusted design flow in SCFM. Mutually exclusive with zones."),
    zones: z.array(medgasZoneInputSchema).min(1).max(50).optional().describe("Clinical outlet zones sized with ASPE simultaneous-use diversity. Mutually exclusive with design_flow_scfm."),
    actual_length_ft: z.number().positive().max(20_000).optional().describe("Measured developed pipe run length in feet (multiplied by fitting_allowance_factor). Mutually exclusive with equiv_length_ft."),
    fitting_allowance_factor: z.number().min(1).max(4).optional().describe("Equivalent-length multiplier for valves and fittings when using actual_length_ft (default 1.5)."),
    equiv_length_ft: z.number().positive().max(50_000).optional().describe("Explicit total equivalent length including fittings in feet. Mutually exclusive with actual_length_ft."),
    operating_pressure_psig: z.number().min(10).max(300).optional().describe("Line gauge pressure in psig (positive-pressure gases only; defaults 50 psig or 160 psig for N2/IA)."),
    operating_vacuum_in_hg: z.number().min(5).max(27).optional().describe("Operating vacuum level in in. Hg gauge (vacuum services only; default 19 in. Hg)."),
    allowable_loss_psi: z.number().positive().max(100).optional().describe("Allowable friction loss in psi (positive-pressure gases only; default 5 psi or 20 psi for N2/IA)."),
    allowable_loss_in_hg: z.number().positive().max(15).optional().describe("Allowable vacuum loss in in. Hg (vacuum services only; default 3 in. Hg)."),
    max_velocity_fpm: z.number().positive().max(12_000).optional().describe("Advisory line velocity cap in ft/min (defaults 4000 fpm for O2/MA/N2O/CO2, 5000 fpm for N2/IA/Vac)."),
    provided_nominal_in: nominalInSchema.optional().describe("Optional ASTM B819 nominal copper tube size (inches) to verify against NFPA 99 limits."),
    temperature_f: z.number().min(32).max(140).default(68).describe("Operating gas temperature in degF (default 68 degF)."),
    barometric_in_hg: z.number().min(20).max(32).default(BARO_STD_IN_HG).describe("Local barometric pressure in in. Hg absolute (default 29.92 in. Hg)."),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.design_flow_scfm === undefined && input.zones === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["design_flow_scfm"],
        message: "Provide either design_flow_scfm or zones.",
      });
    }
    if (input.design_flow_scfm !== undefined && input.zones !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["zones"],
        message: "Provide either design_flow_scfm or zones, not both.",
      });
    }
    if (input.actual_length_ft === undefined && input.equiv_length_ft === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["actual_length_ft"],
        message: "Provide either actual_length_ft or equiv_length_ft.",
      });
    }
    if (input.actual_length_ft !== undefined && input.equiv_length_ft !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["equiv_length_ft"],
        message: "Provide either actual_length_ft or equiv_length_ft, not both.",
      });
    }
    if (input.equiv_length_ft !== undefined && input.fitting_allowance_factor !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["fitting_allowance_factor"],
        message: "fitting_allowance_factor applies only with actual_length_ft, not equiv_length_ft.",
      });
    }

    const svc = MEDGAS_SERVICES[input.service];
    if (svc.mode === "pressure") {
      if (input.operating_vacuum_in_hg !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["operating_vacuum_in_hg"],
          message: `operating_vacuum_in_hg applies only to vacuum services, not ${svc.label}.`,
        });
      }
      if (input.allowable_loss_in_hg !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["allowable_loss_in_hg"],
          message: `allowable_loss_in_hg applies only to vacuum services, not ${svc.label}.`,
        });
      }
    } else {
      if (input.operating_pressure_psig !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["operating_pressure_psig"],
          message: `operating_pressure_psig applies only to positive-pressure gases, not ${svc.label}.`,
        });
      }
      if (input.allowable_loss_psi !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["allowable_loss_psi"],
          message: `allowable_loss_psi applies only to positive-pressure gases, not ${svc.label}.`,
        });
      }
      const vac = input.operating_vacuum_in_hg ?? svc.defaultVacuumInHg ?? 19;
      if (vac >= input.barometric_in_hg - 0.5) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["operating_vacuum_in_hg"],
          message: `operating_vacuum_in_hg (${vac}) must stay at least 0.5 in. Hg below barometric_in_hg (${input.barometric_in_hg}).`,
        });
      }
    }
  });

export type MedgasPipeSizingInput = z.input<typeof medgasPipeSizingInputSchema>;
export type MedgasPipeSizingParsedInput = z.output<typeof medgasPipeSizingInputSchema>;

export interface MedgasZoneResult {
  readonly label: string;
  readonly spaceType: MedgasSpaceType;
  readonly outletCount: number;
  readonly flowPerOutletScfm: number;
  readonly flowPerOutletLpm: number;
  readonly connectedScfm: number;
  readonly diversityFactor: number;
  readonly diversitySource: "override" | "aspe_schedule";
  readonly designScfm: number;
}

export interface MedgasTubeCandidate {
  readonly nominalIn: AstmB819NominalIn;
  readonly nominalLabel: string;
  readonly insideDiameterIn: number;
  readonly velocityFpm: number;
  readonly reynolds: number;
  readonly frictionFactor: number;
  readonly lossPsi: number;
  readonly lossInHg: number;
  readonly lossPrimary: number;
  readonly lossUtilization: number;
  readonly velocityUtilization: number;
  readonly choked: boolean;
  readonly meetsMinSize: boolean;
  readonly meetsLoss: boolean;
  readonly meetsVelocity: boolean;
  readonly compliant: boolean;
}

export interface MedgasPipeSizingDetail {
  readonly mark: string | null;
  readonly service: MedgasServiceId;
  readonly serviceSymbol: string;
  readonly serviceLabel: string;
  readonly mode: MedgasServiceMode;
  readonly colorCode: string;
  readonly operatingBandLabel: string;
  readonly tubeType: MedgasTubeType;
  readonly segmentRole: MedgasSegmentRole;
  readonly specificGravity: number;
  readonly dynamicViscosityCp: number;
  readonly temperatureF: number;
  readonly barometricInHg: number;
  readonly operatingPressurePsig: number | null;
  readonly operatingVacuumInHg: number | null;
  readonly operatingAbsPsia: number;
  readonly operatingAbsInHg: number;
  readonly operatingDensityLbFt3: number;
  readonly allowableLossPsi: number | null;
  readonly allowableLossInHg: number | null;
  readonly allowableLossPrimary: number;
  readonly lossUnit: "psi" | "inHg";
  readonly maxVelocityFpm: number;
  readonly minCodeNominalIn: AstmB819NominalIn;
  readonly minCodeNominalLabel: string;
  readonly actualLengthFt: number | null;
  readonly fittingAllowanceFactor: number | null;
  readonly equivLengthFt: number;
  readonly zones: readonly MedgasZoneResult[];
  readonly totalOutlets: number;
  readonly connectedFlowScfm: number;
  readonly designFlowScfm: number;
  readonly effectiveDiversity: number;
  readonly designFlowAcfm: number;
  readonly providedNominalIn: AstmB819NominalIn | null;
  readonly recommendedNominalIn: AstmB819NominalIn | null;
  readonly recommendedNominalLabel: string | null;
  readonly evaluatedNominalIn: AstmB819NominalIn;
  readonly evaluatedNominalLabel: string;
  readonly insideDiameterIn: number;
  readonly velocityFpm: number;
  readonly reynolds: number;
  readonly frictionFactor: number;
  readonly lossPsi: number;
  readonly lossInHg: number;
  readonly lossPrimary: number;
  readonly lossUtilization: number;
  readonly velocityUtilization: number;
  readonly terminalPressurePsig: number | null;
  readonly terminalVacuumInHg: number | null;
  readonly choked: boolean;
  readonly tubePressureRatingOk: boolean;
  readonly meetsMinSize: boolean;
  readonly meetsLoss: boolean;
  readonly meetsVelocity: boolean;
  readonly status: MedgasStatus;
  readonly failedChecks: readonly string[];
  readonly candidates: readonly MedgasTubeCandidate[];
}

export const MEDGAS_SCOPE_NOTE =
  "Distribution line friction/vacuum loss and velocity sizing per NFPA 99-2024 and ASPE PEDH Vol. 3. " +
  "Does not size source manifolds, bulk cryogenic reserves, vacuum pump receivers, zone valve box placement, or brazing/purging verification.";

const CITE_NFPA_MIN_SIZE: Citation = {
  source: "code",
  code: "NFPA 99",
  edition: "2024",
  clause: "5.1.10.11.1",
  detail: "Minimum medical gas and vacuum tube sizes and allowable distribution loss",
  text: "NFPA 99-2024 5.1.10.11.1 (minimum tube sizes: 1/2 in positive pressure, 3/4 in vacuum mains/branches, 1/2 in vacuum drops)",
};

const CITE_NFPA_COLOR: Citation = {
  source: "code",
  code: "NFPA 99",
  edition: "2024",
  clause: "Table 5.1.11",
  detail: "Standard designation colors and operating pressures",
  text: "NFPA 99-2024 Table 5.1.11 (gas identification colors and standard operating pressures)",
};

const CITE_NFPA_TUBE: Citation = {
  source: "code",
  code: "NFPA 99",
  edition: "2024",
  clause: "5.1.10.1.4 / ASTM B819",
  detail: "Hard-drawn seamless copper medical gas tube (Type L <= 185 psig; Type K required > 185 psig)",
  text: "NFPA 99-2024 5.1.10.1.4 / ASTM B819 (cleaned seamless copper Type L and Type K tube dimensions)",
};

const CITE_ASPE_DIVERSITY: Citation = methodCite(
  "ASPE PEDH Vol. 3 Ch. 1",
  "Simultaneous-use diversity factors and outlet demand (1 SCFM = 28.3168 LPM); SCFM -> ACFM by ideal gas law",
);

const CITE_DARCY: Citation = methodCite(
  "Darcy-Weisbach / Swamee-Jain (isothermal compressible)",
  "P1^2 - P2^2 = 2 P_ref dP_dw, f via Swamee-Jain (copper roughness eps = 0.000005 ft)",
);

const CITE_VELOCITY: Citation = {
  source: "design_criteria",
  code: "ASPE / NFPA 99 Advisory",
  edition: "2024",
  clause: "Line velocity cap",
  detail: "4,000 fpm max for 50-55 psig medical gases; 5,000 fpm max for N2, IA, and vacuum lines",
  text: "ASPE / NFPA 99 advisory velocity cap (4,000 fpm O2/MA/N2O/CO2; 5,000 fpm N2/IA/MedVac/WAGD)",
};

function evaluateTubeCandidate(params: {
  readonly row: AstmB819TubeRow;
  readonly tubeType: MedgasTubeType;
  readonly mode: MedgasServiceMode;
  readonly designFlowAcfm: number;
  readonly operatingAbsPsia: number;
  readonly operatingDensityLbFt3: number;
  readonly dynamicViscosityCp: number;
  readonly equivLengthFt: number;
  readonly minCodeNominalIn: AstmB819NominalIn;
  readonly allowableLossPrimary: number;
  readonly maxVelocityFpm: number;
}): MedgasTubeCandidate {
  const idIn = params.tubeType === "type_k" ? params.row.idKIn : params.row.idLIn;
  const dFt = idIn / 12;
  const areaFt2 = (Math.PI * dFt * dFt) / 4;
  const velocityFpm = params.designFlowAcfm / areaFt2;
  const velocityFps = velocityFpm / 60;
  const muLbFtS = params.dynamicViscosityCp * CP_TO_LB_FT_S;
  const reynolds = (params.operatingDensityLbFt3 * velocityFps * dFt) / muLbFtS;

  let frictionFactor = 0;
  if (reynolds > 0) {
    if (reynolds < 2300) {
      frictionFactor = 64 / reynolds;
    } else {
      const term = (COPPER_ROUGHNESS_FT / dFt) / 3.7 + 5.74 / Math.pow(reynolds, 0.9);
      frictionFactor = 0.25 / Math.pow(Math.log10(term), 2);
    }
  }

  const dpDwPsi =
    frictionFactor *
    (params.equivLengthFt / dFt) *
    ((params.operatingDensityLbFt3 * velocityFps * velocityFps) / (2 * GC_FT_S2 * 144));

  let lossPsi: number;
  let choked = false;
  if (params.mode === "pressure") {
    const disc = params.operatingAbsPsia * params.operatingAbsPsia - 2 * params.operatingAbsPsia * dpDwPsi;
    if (disc <= 0) {
      lossPsi = params.operatingAbsPsia;
      choked = true;
    } else {
      lossPsi = params.operatingAbsPsia - Math.sqrt(disc);
    }
  } else {
    lossPsi = Math.sqrt(params.operatingAbsPsia * params.operatingAbsPsia + 2 * params.operatingAbsPsia * dpDwPsi) - params.operatingAbsPsia;
  }

  const lossInHg = lossPsi / PSI_PER_IN_HG;
  const lossPrimary = params.mode === "pressure" ? lossPsi : lossInHg;
  const lossUtilization = lossPrimary / params.allowableLossPrimary;
  const velocityUtilization = velocityFpm / params.maxVelocityFpm;

  const meetsMinSize = params.row.nominalIn >= params.minCodeNominalIn;
  const meetsLoss = !choked && lossPrimary <= params.allowableLossPrimary + 1e-9;
  const meetsVelocity = velocityFpm <= params.maxVelocityFpm + 1e-9;
  const compliant = meetsMinSize && meetsLoss && meetsVelocity;

  return {
    nominalIn: params.row.nominalIn,
    nominalLabel: params.row.nominalLabel,
    insideDiameterIn: idIn,
    velocityFpm,
    reynolds,
    frictionFactor,
    lossPsi,
    lossInHg,
    lossPrimary,
    lossUtilization,
    velocityUtilization,
    choked,
    meetsMinSize,
    meetsLoss,
    meetsVelocity,
    compliant,
  };
}

export function runMedgasPipeSizing(rawInput: MedgasPipeSizingInput): {
  readonly values: readonly CalcValue[];
  readonly steps: readonly CalcStep[];
  readonly issues: readonly CalcIssue[];
  readonly detail: MedgasPipeSizingDetail;
} {
  const input = medgasPipeSizingInputSchema.parse(rawInput);
  const svc = MEDGAS_SERVICES[input.service];
  const minCodeNominalIn = input.segment_role === "drop" ? svc.minDropNominalIn : svc.minMainNominalIn;
  const minCodeNominalLabel = astmB819NominalLabel(minCodeNominalIn);

  // 1. Demand & diversity calculation
  const zones: MedgasZoneResult[] = [];
  let totalOutlets = 0;
  let connectedFlowScfm = 0;
  let designFlowScfm = 0;

  if (input.zones !== undefined) {
    for (let idx = 0; idx < input.zones.length; idx++) {
      const z = input.zones[idx];
      if (!z) continue;
      const flowPerOutletScfm =
        z.flow_per_outlet_scfm !== undefined
          ? z.flow_per_outlet_scfm
          : z.flow_per_outlet_lpm !== undefined
            ? z.flow_per_outlet_lpm / LPM_PER_SCFM
            : defaultOutletFlowScfm(input.service, z.space_type);
      const flowPerOutletLpm = flowPerOutletScfm * LPM_PER_SCFM;
      const connectedScfm = z.outlet_count * flowPerOutletScfm;
      const diversitySource = z.diversity_factor !== undefined ? "override" : "aspe_schedule";
      const diversityFactor = z.diversity_factor ?? lookupAspeDiversityFactor(z.space_type, z.outlet_count);
      const designScfm = connectedScfm * diversityFactor;

      zones.push({
        label: z.label ?? `${MEDGAS_SPACE_LABELS[z.space_type]} #${idx + 1}`,
        spaceType: z.space_type,
        outletCount: z.outlet_count,
        flowPerOutletScfm,
        flowPerOutletLpm,
        connectedScfm,
        diversityFactor,
        diversitySource,
        designScfm,
      });

      totalOutlets += z.outlet_count;
      connectedFlowScfm += connectedScfm;
      designFlowScfm += designScfm;
    }
  } else {
    const directFlow = input.design_flow_scfm ?? 0;
    connectedFlowScfm = directFlow;
    designFlowScfm = directFlow;
  }

  const effectiveDiversity = connectedFlowScfm > 0 ? designFlowScfm / connectedFlowScfm : 1;

  // 2. Operating thermodynamic state & equivalent length
  const pAtmPsia = input.barometric_in_hg * PSI_PER_IN_HG;
  const operatingPressurePsig = svc.mode === "pressure" ? (input.operating_pressure_psig ?? svc.defaultPressurePsig ?? 50) : null;
  const operatingVacuumInHg = svc.mode === "vacuum" ? (input.operating_vacuum_in_hg ?? svc.defaultVacuumInHg ?? 19) : null;
  const operatingAbsInHg =
    svc.mode === "pressure"
      ? input.barometric_in_hg + (operatingPressurePsig ?? 50) / PSI_PER_IN_HG
      : input.barometric_in_hg - (operatingVacuumInHg ?? 19);
  const operatingAbsPsia = svc.mode === "pressure" ? pAtmPsia + (operatingPressurePsig ?? 50) : operatingAbsInHg * PSI_PER_IN_HG;

  const tAbsRankine = input.temperature_f + 459.67;
  const designFlowAcfm = designFlowScfm * (P_STD_PSIA / operatingAbsPsia) * (tAbsRankine / T_STD_RANKINE);
  const operatingDensityLbFt3 = RHO_AIR_STD_LB_FT3 * svc.specificGravity * (operatingAbsPsia / P_STD_PSIA) * (T_STD_RANKINE / tAbsRankine);

  const actualLengthFt = input.actual_length_ft ?? null;
  const fittingAllowanceFactor = input.actual_length_ft !== undefined ? (input.fitting_allowance_factor ?? 1.5) : null;
  const equivLengthFt = input.equiv_length_ft ?? (input.actual_length_ft ?? 0) * (fittingAllowanceFactor ?? 1.5);

  const allowableLossPsi = svc.mode === "pressure" ? (input.allowable_loss_psi ?? svc.defaultAllowableLossPsi ?? 5) : null;
  const allowableLossInHg = svc.mode === "vacuum" ? (input.allowable_loss_in_hg ?? svc.defaultAllowableLossInHg ?? 3) : null;
  const allowableLossPrimary = svc.mode === "pressure" ? (allowableLossPsi ?? 5) : (allowableLossInHg ?? 3);
  const lossUnit: "psi" | "inHg" = svc.mode === "pressure" ? "psi" : "inHg";
  const maxVelocityFpm = input.max_velocity_fpm ?? svc.defaultMaxVelocityFpm;

  // 3. Evaluate ASTM B819 candidate tube sizes
  const candidates = ASTM_B819_TUBE_TABLE.map((row) =>
    evaluateTubeCandidate({
      row,
      tubeType: input.tube_type,
      mode: svc.mode,
      designFlowAcfm,
      operatingAbsPsia,
      operatingDensityLbFt3,
      dynamicViscosityCp: svc.dynamicViscosityCp,
      equivLengthFt,
      minCodeNominalIn,
      allowableLossPrimary,
      maxVelocityFpm,
    }),
  );

  const largestCandidate = candidates[candidates.length - 1];
  if (!largestCandidate) throw new Error("ASTM B819 tube table is empty.");
  const recommendedCandidate = candidates.find((c) => c.compliant) ?? null;
  const evaluatedCandidate =
    input.provided_nominal_in !== undefined
      ? (candidates.find((c) => c.nominalIn === input.provided_nominal_in) ?? largestCandidate)
      : (recommendedCandidate ?? largestCandidate);

  // 4. Compliance & issues
  const tubePressureRatingOk = !(svc.mode === "pressure" && (operatingPressurePsig ?? 0) > 185 && input.tube_type === "type_l");
  const failedChecks: string[] = [];
  const issues: CalcIssue[] = [];

  if (!tubePressureRatingOk) {
    failedChecks.push("tube_pressure_rating");
    issues.push({
      severity: "error",
      message: `Operating pressure ${operatingPressurePsig} psig exceeds 185 psig; NFPA 99 5.1.10.1.4.2 requires ASTM B819 Type K copper tube above 185 psig.`,
      cite: [CITE_NFPA_TUBE],
    });
  }

  if (recommendedCandidate === null) {
    failedChecks.push("exceeds_4in_max");
    issues.push({
      severity: "error",
      message: `Design demand (${round(designFlowScfm, 2)} SCFM / ${round(designFlowAcfm, 2)} ACFM over ${round(equivLengthFt, 1)} ft eq) exceeds 4" ASTM B819 ${input.tube_type === "type_k" ? "Type K" : "Type L"} capacity within allowable limits; split into parallel mains or shorten equivalent run.`,
      cite: [CITE_DARCY, CITE_NFPA_TUBE],
    });
  }

  if (!evaluatedCandidate.meetsMinSize) {
    failedChecks.push("min_size");
    issues.push({
      severity: "error",
      message: `Provided ${evaluatedCandidate.nominalLabel} tube is below NFPA 99 5.1.10.11.1 minimum ${minCodeNominalLabel} for ${svc.label} (${input.segment_role === "drop" ? "drop" : "main/branch"}).`,
      cite: [CITE_NFPA_MIN_SIZE],
    });
  }

  if (evaluatedCandidate.choked) {
    failedChecks.push("choked_flow");
    issues.push({
      severity: "error",
      message: `Provided ${evaluatedCandidate.nominalLabel} tube reaches choked flow before delivering ${round(designFlowScfm, 2)} SCFM over ${round(equivLengthFt, 1)} ft eq.${recommendedCandidate ? ` Upsize to ${recommendedCandidate.nominalLabel}.` : ""}`,
      cite: [CITE_DARCY],
    });
  }

  if (!evaluatedCandidate.meetsLoss) {
    const lossCheckName = svc.mode === "pressure" ? "friction_loss" : "vacuum_loss";
    failedChecks.push(lossCheckName);
    const unitText = svc.mode === "pressure" ? "psi" : "in. Hg";
    issues.push({
      severity: "error",
      message: `${svc.mode === "pressure" ? "Friction loss" : "Vacuum loss"} of ${round(evaluatedCandidate.lossPrimary, 3)} ${unitText} in ${evaluatedCandidate.nominalLabel} ${input.tube_type === "type_k" ? "Type K" : "Type L"} exceeds allowable ${round(allowableLossPrimary, 2)} ${unitText} (utilization ${round(evaluatedCandidate.lossUtilization, 3)}).${recommendedCandidate ? ` Minimum compliant size: ${recommendedCandidate.nominalLabel}.` : ""}`,
      cite: [CITE_DARCY, CITE_NFPA_MIN_SIZE],
    });
  }

  if (!evaluatedCandidate.meetsVelocity) {
    failedChecks.push("velocity");
    issues.push({
      severity: "error",
      message: `Line velocity of ${round(evaluatedCandidate.velocityFpm, 1)} fpm in ${evaluatedCandidate.nominalLabel} exceeds advisory limit ${maxVelocityFpm} fpm.${recommendedCandidate ? ` Minimum compliant size: ${recommendedCandidate.nominalLabel}.` : ""}`,
      cite: [CITE_VELOCITY],
    });
  }

  const status: MedgasStatus = failedChecks.length === 0 ? "PASS" : "FAIL";
  const terminalPressurePsig = svc.mode === "pressure" ? Math.max(0, (operatingPressurePsig ?? 0) - evaluatedCandidate.lossPsi) : null;
  const terminalVacuumInHg = svc.mode === "vacuum" ? Math.max(0, (operatingVacuumInHg ?? 0) - evaluatedCandidate.lossInHg) : null;

  const detail: MedgasPipeSizingDetail = {
    mark: input.mark ?? null,
    service: input.service,
    serviceSymbol: svc.symbol,
    serviceLabel: svc.label,
    mode: svc.mode,
    colorCode: svc.colorCode,
    operatingBandLabel: svc.operatingBandLabel,
    tubeType: input.tube_type,
    segmentRole: input.segment_role,
    specificGravity: svc.specificGravity,
    dynamicViscosityCp: svc.dynamicViscosityCp,
    temperatureF: input.temperature_f,
    barometricInHg: input.barometric_in_hg,
    operatingPressurePsig,
    operatingVacuumInHg,
    operatingAbsPsia,
    operatingAbsInHg,
    operatingDensityLbFt3,
    allowableLossPsi,
    allowableLossInHg,
    allowableLossPrimary,
    lossUnit,
    maxVelocityFpm,
    minCodeNominalIn,
    minCodeNominalLabel,
    actualLengthFt,
    fittingAllowanceFactor,
    equivLengthFt,
    zones,
    totalOutlets,
    connectedFlowScfm,
    designFlowScfm,
    effectiveDiversity,
    designFlowAcfm,
    providedNominalIn: input.provided_nominal_in ?? null,
    recommendedNominalIn: recommendedCandidate?.nominalIn ?? null,
    recommendedNominalLabel: recommendedCandidate?.nominalLabel ?? null,
    evaluatedNominalIn: evaluatedCandidate.nominalIn,
    evaluatedNominalLabel: evaluatedCandidate.nominalLabel,
    insideDiameterIn: evaluatedCandidate.insideDiameterIn,
    velocityFpm: evaluatedCandidate.velocityFpm,
    reynolds: evaluatedCandidate.reynolds,
    frictionFactor: evaluatedCandidate.frictionFactor,
    lossPsi: evaluatedCandidate.lossPsi,
    lossInHg: evaluatedCandidate.lossInHg,
    lossPrimary: evaluatedCandidate.lossPrimary,
    lossUtilization: evaluatedCandidate.lossUtilization,
    velocityUtilization: evaluatedCandidate.velocityUtilization,
    terminalPressurePsig,
    terminalVacuumInHg,
    choked: evaluatedCandidate.choked,
    tubePressureRatingOk,
    meetsMinSize: evaluatedCandidate.meetsMinSize,
    meetsLoss: evaluatedCandidate.meetsLoss,
    meetsVelocity: evaluatedCandidate.meetsVelocity,
    status,
    failedChecks,
    candidates,
  };

  const tubeLabel = input.tube_type === "type_k" ? "ASTM B819 Type K" : "ASTM B819 Type L";
  const lossLabel = svc.mode === "pressure" ? "Friction loss" : "Vacuum loss";
  const values: CalcValue[] = [
    { key: "service_color", label: "NFPA 99 color code", value: svc.colorCode, unit: null, cite: [CITE_NFPA_COLOR] },
    { key: "connected_flow_scfm", label: "Connected flow", value: round(connectedFlowScfm, 3), unit: "cfm", cite: [CITE_ASPE_DIVERSITY] },
    { key: "effective_diversity", label: "Effective diversity factor", value: round(effectiveDiversity, 4), unit: "ratio", cite: [CITE_ASPE_DIVERSITY] },
    { key: "design_flow_scfm", label: "Design flow (SCFM)", value: round(designFlowScfm, 3), unit: "cfm", cite: [CITE_ASPE_DIVERSITY] },
    { key: "design_flow_acfm", label: "Actual line flow (ACFM)", value: round(designFlowAcfm, 3), unit: "cfm", cite: [CITE_ASPE_DIVERSITY] },
    { key: "equiv_length_ft", label: "Equivalent length", value: round(equivLengthFt, 2), unit: "ft", cite: [CITE_DARCY] },
    { key: "min_code_nominal_in", label: "NFPA 99 minimum size", value: minCodeNominalIn, unit: "in", cite: [CITE_NFPA_MIN_SIZE] },
    { key: "recommended_nominal_in", label: "Recommended ASTM B819 size", value: recommendedCandidate?.nominalIn ?? null, unit: "in", cite: [CITE_NFPA_TUBE, CITE_NFPA_MIN_SIZE] },
    { key: "evaluated_nominal_in", label: "Evaluated ASTM B819 size", value: evaluatedCandidate.nominalIn, unit: "in", cite: [CITE_NFPA_TUBE] },
    { key: "inside_diameter_in", label: "Tube inside diameter", value: evaluatedCandidate.insideDiameterIn, unit: "in", cite: [CITE_NFPA_TUBE] },
    { key: "velocity_fpm", label: "Line velocity", value: round(evaluatedCandidate.velocityFpm, 1), unit: "fpm", cite: [CITE_VELOCITY] },
    { key: "reynolds_number", label: "Reynolds number", value: round(evaluatedCandidate.reynolds, 0), unit: "ratio", cite: [CITE_DARCY] },
    { key: "friction_factor", label: "Darcy friction factor", value: round(evaluatedCandidate.frictionFactor, 5), unit: "ratio", cite: [CITE_DARCY] },
    { key: "loss_psi", label: "Friction loss (psi)", value: round(evaluatedCandidate.lossPsi, 4), unit: "psi", cite: [CITE_DARCY] },
    { key: "loss_in_hg", label: "Vacuum loss (in. Hg)", value: round(evaluatedCandidate.lossInHg, 4), unit: "inHg", cite: [CITE_DARCY] },
    { key: "allowable_loss", label: `Allowable ${lossLabel.toLowerCase()}`, value: round(allowableLossPrimary, 3), unit: lossUnit, cite: [CITE_NFPA_MIN_SIZE] },
    { key: "loss_utilization", label: "Line loss utilization", value: round(evaluatedCandidate.lossUtilization, 3), unit: "ratio", cite: [CITE_DARCY, CITE_NFPA_MIN_SIZE] },
    { key: "velocity_utilization", label: "Velocity utilization", value: round(evaluatedCandidate.velocityUtilization, 3), unit: "ratio", cite: [CITE_VELOCITY] },
    { key: "status", label: "NFPA 99 compliance status", value: status, unit: null, cite: [CITE_NFPA_MIN_SIZE, CITE_NFPA_TUBE, CITE_VELOCITY] },
  ];

  const steps: CalcStep[] = [
    {
      label: "Service & operating conditions",
      detail: `${svc.label} (${svc.colorCode}, ${tubeLabel}, SG ${svc.specificGravity}, mu ${svc.dynamicViscosityCp} cP): ${
        svc.mode === "pressure"
          ? `${operatingPressurePsig} psig (${round(operatingAbsPsia, 3)} psia), allowable friction loss ${allowableLossPrimary} psi`
          : `${operatingVacuumInHg} in. Hg vac (${round(operatingAbsInHg, 2)} in. Hg abs / ${round(operatingAbsPsia, 3)} psia), allowable vacuum loss ${allowableLossPrimary} in. Hg`
      }, velocity cap ${maxVelocityFpm} fpm, NFPA 99 min size ${minCodeNominalLabel}.`,
      cite: [CITE_NFPA_COLOR, CITE_NFPA_MIN_SIZE, CITE_NFPA_TUBE],
    },
    {
      label: "Demand & line expansion",
      detail:
        zones.length > 0
          ? `${totalOutlets} outlets across ${zones.length} clinical zone(s): connected ${round(connectedFlowScfm, 3)} SCFM x effective diversity ${round(effectiveDiversity, 3)} = ${round(designFlowScfm, 3)} SCFM -> ${round(designFlowAcfm, 3)} ACFM at line conditions (rho = ${round(operatingDensityLbFt3, 4)} lb/ft3).`
          : `Direct design flow ${round(designFlowScfm, 3)} SCFM -> ${round(designFlowAcfm, 3)} ACFM at line conditions (rho = ${round(operatingDensityLbFt3, 4)} lb/ft3).`,
      cite: [CITE_ASPE_DIVERSITY],
    },
    {
      label: "Equivalent length",
      detail:
        actualLengthFt !== null
          ? `Leq = ${actualLengthFt} ft x ${fittingAllowanceFactor} fitting factor = ${round(equivLengthFt, 2)} ft.`
          : `Explicit equivalent length Leq = ${round(equivLengthFt, 2)} ft.`,
      cite: [CITE_DARCY],
    },
    {
      label: "ASTM B819 tube evaluation",
      detail: `Evaluated ${evaluatedCandidate.nominalLabel} ${tubeLabel} (ID ${evaluatedCandidate.insideDiameterIn} in): V = ${round(evaluatedCandidate.velocityFpm, 1)} fpm, Re = ${round(evaluatedCandidate.reynolds, 0)}, f = ${round(evaluatedCandidate.frictionFactor, 5)}, ${lossLabel.toLowerCase()} = ${round(evaluatedCandidate.lossPrimary, 3)} ${svc.mode === "pressure" ? "psi" : "in. Hg"} (${round(evaluatedCandidate.lossUtilization * 100, 1)}% of limit). Recommended minimum compliant size: ${recommendedCandidate ? recommendedCandidate.nominalLabel : "exceeds 4 in"}. Status: ${status}.`,
      cite: [CITE_DARCY, CITE_NFPA_TUBE, CITE_VELOCITY],
    },
  ];

  return { values, steps, issues, detail };
}

export const medgasPipeSizingCalc = defineCalc({
  id: MEDGAS_PIPE_SIZING_CALC_ID,
  version: MEDGAS_PIPE_SIZING_CALC_VERSION,
  domain: "plumbing",
  title: "Medical gas & vacuum pipe sizing (NFPA 99-2024)",
  summary:
    "Sizes ASTM B819 Type L and Type K copper medical gas (O2, MA, N2O, CO2, N2, IA) and vacuum (MedVac, WAGD) distribution piping per NFPA 99-2024 and ASPE PEDH Vol. 3: clinical room simultaneous-use diversity, LPM/SCFM to ACFM line conversion, isothermal compressible Darcy-Weisbach friction loss and vacuum loss, advisory velocity cap, and minimum tube size checks.",
  codeFamily: null,
  needsModel: false,
  input: medgasPipeSizingInputSchema,
  example: {
    mark: "O2-MAIN-1",
    service: "oxygen",
    tube_type: "type_l",
    zones: [
      { label: "OR Suite", space_type: "operating_room", outlet_count: 4, flow_per_outlet_lpm: 50 },
      { label: "ICU Wing", space_type: "icu_ccu", outlet_count: 12, flow_per_outlet_lpm: 30 },
      { label: "Patient Wing", space_type: "patient_room", outlet_count: 30, flow_per_outlet_lpm: 20 },
    ],
    actual_length_ft: 300,
    fitting_allowance_factor: 1.5,
    provided_nominal_in: 1,
  },
  references: MEDGAS_PIPE_SIZING_REFERENCES,
  run: (input) => runMedgasPipeSizing(input),
});
