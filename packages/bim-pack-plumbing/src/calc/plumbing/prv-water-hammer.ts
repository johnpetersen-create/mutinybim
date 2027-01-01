// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  defineCalc,
  methodCite,
  round,
  type CalcIssue,
  type CalcOutput,
  type CalcStep,
  type CalcValue,
} from "@permitzip/bim-calc";
import { saturationVaporPressurePa } from "@permitzip/bim-kernel";
import { waterDensity } from "../../routing/pipe/hydraulics";
import { PIPE_PRODUCTS } from "../../routing/pipe/products";
import { PRV_WATER_HAMMER_CALC_ID, PRV_WATER_HAMMER_VERSION } from "./prv-water-hammer-id";
import { PRV_WATER_HAMMER_REFERENCES } from "./prv-water-hammer-references";

/**
 * ASPE Plumbing Engineering Design Handbook Vol. 2 / IPC 2021 §604.8, §604.9,
 * §607.3 & PDI-WH 201 Water Pressure Reducing Valve (PRV) Sizing, Cavitation &
 * Two-Stage Reduction Check, Joukowsky Water Hammer Surge, and Water Hammer
 * Arrester Selection (`plumbing.prv_water_hammer`).
 *
 * Reuses the kernel's Hyland–Wexler `saturationVaporPressurePa`, the plumbing
 * pack's Kell/Thiesen `waterDensity(tempF)`, and `PIPE_PRODUCTS` dimensional
 * tables so saturation vapor pressure, water specific gravity, and ASTM/ASME
 * pipe bores stay consistent across every calculation in MutinyBIM.
 */

export const PRV_PIPE_MATERIALS = ["copper_l", "copper_k", "sch40_steel", "pex", "cpvc"] as const;
export type PrvPipeMaterial = (typeof PRV_PIPE_MATERIALS)[number];

export const PRV_NOMINAL_DIAMETERS_IN = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6] as const;

export const IPC_MAX_STATIC_PSI = 80;
export const DEFAULT_PRV_OUTLET_SETPOINT_PSI = 60;
export const DEFAULT_WATER_TEMP_F = 60;
export const DEFAULT_BRANCH_LENGTH_FT = 20;
export const DEFAULT_MAX_TRANSIENT_PSI = 150;
export const HOT_WATER_TEMP_THRESHOLD_F = 110;
export const MAX_COLD_VELOCITY_FPS = 8.0;
export const MAX_HOT_VELOCITY_FPS = 5.0;
export const ASPE_MAX_SINGLE_STAGE_RATIO = 3.0;
export const ISA_MIN_CAVITATION_INDEX = 1.5;
export const ASPE_PARALLEL_PEAK_FLOW_GPM = 30;
export const ASPE_PARALLEL_TURNDOWN_RATIO = 5.0;
export const PDI_MAX_BRANCH_DISTANCE_FT = 20;

const ATM_PSIA = 14.7;
const PA_PER_PSI = 6894.757293168;
const LBM_FT3_PER_KG_M3 = 0.062427960576;
const GC_LBM_FT_LBF_S2 = 32.17405;
const WATER_BULK_MODULUS_PSI = 319_000; // ~2.20 GPa for liquid water at 60 °F
const MM_PER_IN = 25.4;
const VELOCITY_CONST = 1 / (448.8311688 * (Math.PI / 4) / 144); // 0.408498...
const PRV_MAX_CV_UTILIZATION = 0.85; // Keep operating Cv <= 85% of rated Cv to limit falloff & seat wear
const PARALLEL_STAGE_OFFSET_PSI = 5;

export interface PrvValveSizeRow {
  readonly nominalIn: number;
  readonly typicalCv: number;
  readonly typicalFalloffPsi: number;
}

/** Typical commercial water PRV nominal valve capacities (ASPE Vol. 2 typical band; verify against selected valve submittal). */
export const PRV_VALVE_SIZE_TABLE: readonly PrvValveSizeRow[] = [
  { nominalIn: 0.5, typicalCv: 2.8, typicalFalloffPsi: 15 },
  { nominalIn: 0.75, typicalCv: 5.5, typicalFalloffPsi: 15 },
  { nominalIn: 1.0, typicalCv: 9.5, typicalFalloffPsi: 15 },
  { nominalIn: 1.25, typicalCv: 15.0, typicalFalloffPsi: 15 },
  { nominalIn: 1.5, typicalCv: 22.0, typicalFalloffPsi: 15 },
  { nominalIn: 2.0, typicalCv: 38.0, typicalFalloffPsi: 15 },
  { nominalIn: 2.5, typicalCv: 60.0, typicalFalloffPsi: 12 },
  { nominalIn: 3.0, typicalCv: 95.0, typicalFalloffPsi: 12 },
  { nominalIn: 4.0, typicalCv: 170.0, typicalFalloffPsi: 12 },
];

export type PdiArresterSize = "none" | "A" | "B" | "C" | "D" | "E" | "F";

interface PdiArresterBand {
  readonly size: Exclude<PdiArresterSize, "none">;
  readonly minWsfu: number;
  readonly maxWsfu: number;
}

/** PDI-WH 201 Water Hammer Arrester Sizing Table (fixture unit ranges). */
export const PDI_WH_201_TABLE: readonly PdiArresterBand[] = [
  { size: "A", minWsfu: 1, maxWsfu: 11 },
  { size: "B", minWsfu: 12, maxWsfu: 32 },
  { size: "C", minWsfu: 33, maxWsfu: 60 },
  { size: "D", minWsfu: 61, maxWsfu: 113 },
  { size: "E", minWsfu: 114, maxWsfu: 154 },
  { size: "F", minWsfu: 155, maxWsfu: 330 },
];

interface PipeMaterialProps {
  readonly label: string;
  readonly standard: string;
  readonly productId: string;
  readonly elasticModulusPsi: number;
}

const PIPE_MATERIAL_PROPS: Readonly<Record<PrvPipeMaterial, PipeMaterialProps>> = {
  copper_l: {
    label: "Copper Type L",
    standard: "ASTM B88 Type L",
    productId: "plumbing_gas.copper_type_l",
    elasticModulusPsi: 17_000_000,
  },
  copper_k: {
    label: "Copper Type K",
    standard: "ASTM B88 Type K",
    productId: "plumbing_gas.copper_type_k",
    elasticModulusPsi: 17_000_000,
  },
  sch40_steel: {
    label: "Schedule 40 Steel",
    standard: "ASTM A53 / ASME B36.10M Sch 40",
    productId: "plumbing_gas.steel_sch40",
    elasticModulusPsi: 29_000_000,
  },
  pex: {
    label: "PEX SDR 9",
    standard: "ASTM F876 SDR 9",
    productId: "plumbing_gas.pex_sdr9",
    elasticModulusPsi: 140_000,
  },
  cpvc: {
    label: "CPVC",
    standard: "ASTM D2846 SDR 11 (<= 2\") / ASTM F441 Sch 80 (>= 2.5\")",
    productId: "plumbing_gas.cpvc_sdr11",
    elasticModulusPsi: 360_000,
  },
};

// ASTM F441 Schedule 80 IPS CPVC dimensions for 2.5"–6" (beyond ASTM D2846 CTS 2" ceiling in PIPE_PRODUCTS).
const CPVC_SCH80_IPS: Readonly<Record<number, readonly [number, number]>> = {
  2.5: [2.875, 0.276],
  3: [3.5, 0.3],
  4: [4.5, 0.337],
  5: [5.563, 0.375],
  6: [6.625, 0.432],
};

interface PipeGeometry {
  readonly nominalIn: number;
  readonly odIn: number;
  readonly wallIn: number;
  readonly idIn: number;
  readonly elasticModulusPsi: number;
  readonly materialLabel: string;
  readonly standard: string;
}

/** Resolve pipe OD, wall thickness, and inside diameter from `PIPE_PRODUCTS` (with ASTM F441 / SDR 9 extensions above 2–3"). */
export function resolvePrvPipeGeometry(material: PrvPipeMaterial, nominalIn: number): PipeGeometry {
  const meta = PIPE_MATERIAL_PROPS[material];
  const prod = PIPE_PRODUCTS.find((p) => p.id === meta.productId);
  const row = prod?.sizes.find((s) => Math.abs(s.nominalIn - nominalIn) < 1e-6);
  if (row) {
    return {
      nominalIn,
      odIn: row.odMm / MM_PER_IN,
      wallIn: row.wallMm / MM_PER_IN,
      idIn: row.idMm / MM_PER_IN,
      elasticModulusPsi: meta.elasticModulusPsi,
      materialLabel: meta.label,
      standard: meta.standard,
    };
  }
  if (material === "cpvc") {
    const sch80 = CPVC_SCH80_IPS[nominalIn];
    if (sch80) {
      const [odIn, wallIn] = sch80;
      return {
        nominalIn,
        odIn,
        wallIn,
        idIn: odIn - 2 * wallIn,
        elasticModulusPsi: meta.elasticModulusPsi,
        materialLabel: meta.label,
        standard: "ASTM F441 Sch 80 CPVC",
      };
    }
  }
  // PEX SDR 9 CTS > 3"
  const odIn = nominalIn + 0.125;
  const wallIn = Math.max(0.07, odIn / 9);
  return {
    nominalIn,
    odIn,
    wallIn,
    idIn: odIn - 2 * wallIn,
    elasticModulusPsi: meta.elasticModulusPsi,
    materialLabel: meta.label,
    standard: "ASTM F876 / SDR 9 CTS",
  };
}

const CITE_IPC_604_8 = methodCite("IPC 2021 §604.8", "Water pressure-reducing valve required where static water pressure exceeds 80 psi; downstream pressure limited to 80 psi max.");
const CITE_IPC_604_9 = methodCite("IPC 2021 §604.9", "Water hammer arresters required at quick-closing valves, conforming to ASSE 1010 / PDI-WH 201.");
const CITE_IPC_607_3 = methodCite("IPC 2021 §607.3", "Thermal expansion control required where a PRV, check valve, or backflow preventer creates a closed potable water system.");
const CITE_ASPE_PRV = methodCite("ASPE PEDH Vol. 2 (PRV Sizing & Staging)", "Cv = Q / sqrt(dP / Sg); parallel 1/3 + 2/3 staging for peak > 30 gpm or turndown > 5:1; two-stage reduction when P1/P2 > 3.0.");
const CITE_ISA_CAV = methodCite("ISA-RP75.23 / ASPE Cavitation Index", "sigma = (P2 + Patm - Pv(T)) / (P1 - P2) at flowing inlet P1; incipient/choking threshold sigma < 1.5.");
const CITE_JOUKOWSKY = methodCite("Joukowsky / Korteweg Surge Theory (ASPE / AWWA M11)", "a = sqrt(K*144*gc/rho) / sqrt(1 + (K/E)*(d_id/t)); dP = rho*a*V/(144*gc); tc = 2L/a; gradual attenuation dP_eff = dP*(tc/t_close).");
const CITE_PDI_WH201 = methodCite("PDI-WH 201 (Water Hammer Arresters)", "Arrester size A (1–11), B (12–32), C (33–60), D (61–113), E (114–154), F (155–330 WSFU); locate <= 20 ft from quick-closing valves.");
const CITE_CONTINUITY = methodCite("Continuity & ASPE Velocity Limits", "V = 0.4085 * Q / d_id^2; limit <= 8 fps cold water (< 110 °F), <= 5 fps hot water (>= 110 °F).");

const trimmedText = (max: number) => z.string().trim().min(1).max(max);

export const prvWaterHammerInputSchema = z
  .object({
    station_label: trimmedText(160).optional().describe("Optional PRV station or branch label for reporting."),
    basis: trimmedText(500).optional().describe("Optional project design basis note."),
    inlet_static_psi: z
      .number()
      .finite()
      .positive("Inlet static pressure must be positive (psig).")
      .max(500, "Inlet static pressure must be <= 500 psig.")
      .describe("Street/main static water pressure at PRV inlet (psig). IPC §604.8 requires a PRV when > 80 psig."),
    inlet_residual_psi: z
      .number()
      .finite()
      .positive("Inlet residual pressure must be positive (psig).")
      .max(500, "Inlet residual pressure must be <= 500 psig.")
      .describe("Street/main residual pressure at peak flow at PRV inlet (psig); must be <= inlet_static_psi."),
    outlet_setpoint_psi: z
      .number()
      .finite()
      .positive("Outlet setpoint pressure must be positive (psig).")
      .max(200, "Outlet setpoint pressure must be <= 200 psig.")
      .optional()
      .describe("Regulated downstream setpoint pressure (psig). Defaults to 60 psig when PRV is required (static > 80 psig), or inlet_static_psi when <= 80 psig."),
    peak_flow_gpm: z
      .number()
      .finite()
      .positive("Peak flow must be positive (gpm).")
      .max(5000, "Peak flow must be <= 5,000 gpm.")
      .describe("Peak simultaneous domestic water demand (gpm)."),
    low_flow_gpm: z
      .number()
      .finite()
      .positive("Low flow must be positive (gpm).")
      .max(5000, "Low flow must be <= 5,000 gpm.")
      .optional()
      .describe("Minimum / low-demand flow rate for PRV turndown check (gpm). Defaults to 10% of peak_flow_gpm."),
    water_temp_f: z
      .number()
      .finite()
      .min(33, "Water temperature must be >= 33 °F (liquid water).")
      .max(200, "Water temperature must be <= 200 °F (liquid water).")
      .default(DEFAULT_WATER_TEMP_F)
      .describe("Water temperature (°F, default 60 °F). Used for Sg, vapor pressure Pv(T), and hot/cold velocity limit."),
    pipe_material: z
      .enum(PRV_PIPE_MATERIALS)
      .describe("Branch pipe material for inside diameter and acoustic wave speed (copper_l, copper_k, sch40_steel, pex, cpvc)."),
    branch_diameter_in: z
      .number()
      .finite()
      .refine((n) => (PRV_NOMINAL_DIAMETERS_IN as readonly number[]).some((d) => Math.abs(d - n) < 1e-6), {
        message: `Nominal branch diameter must be a standard pipe size in [${PRV_NOMINAL_DIAMETERS_IN.join(", ")}] inches.`,
      })
      .describe("Nominal branch pipe diameter in inches (0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5, or 6)."),
    fixture_units_wsfu: z
      .number()
      .finite()
      .nonnegative("Fixture units (WSFU) must be >= 0.")
      .max(5000, "Fixture units (WSFU) must be <= 5,000.")
      .optional()
      .describe("Water Supply Fixture Units (WSFU) served by quick-closing valves for PDI-WH 201 arrester sizing."),
    quick_closing_fixture_count: z
      .number()
      .int("Quick-closing fixture count must be an integer.")
      .nonnegative("Quick-closing fixture count must be >= 0.")
      .max(500, "Quick-closing fixture count must be <= 500.")
      .optional()
      .describe("Optional count of quick-closing fixtures/valves used to infer WSFU if fixture_units_wsfu is omitted."),
    branch_length_ft: z
      .number()
      .finite()
      .positive("Branch length must be positive (ft).")
      .max(2000, "Branch length must be <= 2,000 ft.")
      .default(DEFAULT_BRANCH_LENGTH_FT)
      .describe("Developed length from main/riser to quick-closing valve (ft, default 20 ft) for critical time tc = 2L/a."),
    closure_time_s: z
      .number()
      .finite()
      .positive("Valve closure time must be positive (s).")
      .max(60, "Valve closure time must be <= 60 s.")
      .optional()
      .describe("Valve closure time in seconds. Omit for rapid/instantaneous closure (full Joukowsky surge)."),
    max_transient_psi: z
      .number()
      .finite()
      .positive("Allowable transient pressure must be positive (psig).")
      .max(600, "Allowable transient pressure must be <= 600 psig.")
      .default(DEFAULT_MAX_TRANSIENT_PSI)
      .describe("Allowable peak transient pressure (psig, default 150 psig)."),
    two_stage_provided: z
      .boolean()
      .default(false)
      .describe("True when two-stage pressure reduction in series is provided."),
    arrester_provided: z
      .boolean()
      .default(false)
      .describe("True when sized PDI-WH 201 water hammer arrester(s) are provided on the branch."),
    arrester_distance_ft: z
      .number()
      .finite()
      .nonnegative("Arrester distance must be >= 0 ft.")
      .max(500, "Arrester distance must be <= 500 ft.")
      .optional()
      .describe("Installed distance from quick-closing valves to the arrester (ft; PDI-WH 201 limit <= 20 ft)."),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.inlet_residual_psi > data.inlet_static_psi) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["inlet_residual_psi"],
        message: `Inlet residual pressure (${data.inlet_residual_psi} psig) cannot exceed inlet static pressure (${data.inlet_static_psi} psig).`,
      });
    }
    if (data.low_flow_gpm !== undefined && data.low_flow_gpm > data.peak_flow_gpm) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["low_flow_gpm"],
        message: `Low flow (${data.low_flow_gpm} gpm) cannot exceed peak flow (${data.peak_flow_gpm} gpm).`,
      });
    }
  });

export type PrvWaterHammerInput = z.input<typeof prvWaterHammerInputSchema>;
export type PrvWaterHammerParsed = z.infer<typeof prvWaterHammerInputSchema>;

export interface SelectedPrvValve {
  readonly role: "single" | "low_flow_1_3" | "high_flow_2_3";
  readonly designFlowGpm: number;
  readonly setpointPsi: number;
  readonly requiredCv: number;
  readonly nominalSizeIn: number;
  readonly ratedCv: number;
  readonly cvUtilizationPct: number;
  readonly estimatedFalloffPsi: number;
  readonly oversizedCvWarning: boolean;
}

export interface PrvWaterHammerDetail {
  readonly stationLabel: string;
  readonly basis: string | null;
  readonly status: "PASS" | "FAIL";
  readonly pass: boolean;
  readonly fluid: {
    readonly waterTempF: number;
    readonly densityLbmFt3: number;
    readonly specificGravity: number;
    readonly vaporPressurePsia: number;
  };
  readonly prv: {
    readonly required: boolean;
    readonly active: boolean;
    readonly inletStaticPsi: number;
    readonly inletResidualPsi: number;
    readonly outletSetpointPsi: number;
    readonly peakDeltaPPsi: number;
    readonly lowFlowDeltaPPsi: number;
    readonly peakFlowGpm: number;
    readonly lowFlowGpm: number;
    readonly flowTurndownRatio: number;
    readonly requiredCvPeak: number;
    readonly requiredCvLow: number;
    readonly configuration: "none_required" | "single" | "parallel_1_3_2_3";
    readonly parallelRecommended: boolean;
    readonly valves: readonly SelectedPrvValve[];
    readonly recommendedPrvSizeIn: number | null;
    readonly lowFlowPrvSizeIn: number | null;
    readonly highFlowPrvSizeIn: number | null;
    readonly reductionRatio: number;
    readonly cavitationIndex: number | null;
    readonly cavitationIndexStatic: number | null;
    readonly cavitationRisk: boolean;
    readonly twoStageRequired: boolean;
    readonly twoStageProvided: boolean;
    readonly recommendedIntermediatePsi: number | null;
    readonly thermalExpansionRequired: boolean;
  };
  readonly waterHammer: {
    readonly pipeMaterial: PrvPipeMaterial;
    readonly pipeMaterialLabel: string;
    readonly pipeStandard: string;
    readonly nominalDiameterIn: number;
    readonly insideDiameterIn: number;
    readonly wallThicknessIn: number;
    readonly elasticModulusPsi: number;
    readonly branchVelocityFps: number;
    readonly maxVelocityFps: number;
    readonly velocityOk: boolean;
    readonly waveSpeedFps: number;
    readonly branchLengthFt: number;
    readonly criticalClosureTimeS: number;
    readonly closureTimeS: number | null;
    readonly closureRegime: "rapid" | "gradual";
    readonly fullJoukowskySurgePsi: number;
    readonly effectiveSurgePsi: number;
    readonly peakTransientUnmitigatedPsi: number;
    readonly maxTransientPsi: number;
    readonly effectiveWsfu: number;
    readonly wsfuSource: "input" | "inferred_from_fixture_count" | "inferred_from_peak_flow";
    readonly pdiArresterSize: PdiArresterSize;
    readonly pdiArresterCount: number;
    readonly pdiRangeLabel: string;
    readonly maxBranchDistanceFt: number;
    readonly arresterProvided: boolean;
    readonly arresterDistanceFt: number | null;
    readonly arresterPlacementOk: boolean;
    readonly arresterRequired: boolean;
    readonly transientOk: boolean;
  };
  readonly checks: {
    readonly outletPressureOk: boolean;
    readonly inletResidualOk: boolean;
    readonly cavitationAndStagingOk: boolean;
    readonly velocityOk: boolean;
    readonly transientOk: boolean;
    readonly arresterPlacementOk: boolean;
  };
}

function selectPrvValve(
  role: SelectedPrvValve["role"],
  designFlowGpm: number,
  setpointPsi: number,
  requiredCv: number,
): SelectedPrvValve {
  // Size for operating Cv <= 85% of rated Cv to maintain linear control and avoid excessive droop.
  const targetCv = requiredCv / PRV_MAX_CV_UTILIZATION;
  const largest = PRV_VALVE_SIZE_TABLE[PRV_VALVE_SIZE_TABLE.length - 1] ?? {
    nominalIn: 4.0,
    typicalCv: 170.0,
    typicalFalloffPsi: 12,
  };
  const picked = PRV_VALVE_SIZE_TABLE.find((row) => row.typicalCv >= targetCv) ?? largest;
  const ratio = requiredCv / picked.typicalCv;
  const cvUtilizationPct = ratio * 100;
  const estimatedFalloffPsi = picked.typicalFalloffPsi * Math.min(1.5, ratio * ratio);
  return {
    role,
    designFlowGpm: round(designFlowGpm, 2),
    setpointPsi: round(setpointPsi, 1),
    requiredCv: round(requiredCv, 3),
    nominalSizeIn: picked.nominalIn,
    ratedCv: picked.typicalCv,
    cvUtilizationPct: round(cvUtilizationPct, 1),
    estimatedFalloffPsi: round(estimatedFalloffPsi, 1),
    oversizedCvWarning: ratio > 1.0,
  };
}

function inferWsfuFromPeakFlow(peakGpm: number): number {
  // Conservative inverse approximation for quick-closing commercial branches when WSFU is not supplied.
  if (peakGpm <= 0) return 0;
  if (peakGpm <= 15) return Math.max(1, Math.round(peakGpm * 1.1));
  if (peakGpm <= 50) return Math.round(peakGpm * 1.4);
  return Math.round(peakGpm * 1.8);
}

function selectPdiArrester(wsfu: number): {
  readonly size: PdiArresterSize;
  readonly count: number;
  readonly rangeLabel: string;
} {
  if (wsfu <= 0) return { size: "none", count: 0, rangeLabel: "0 WSFU (none)" };
  for (const band of PDI_WH_201_TABLE) {
    if (wsfu <= band.maxWsfu) {
      return {
        size: band.size,
        count: 1,
        rangeLabel: `Size ${band.size} (${band.minWsfu}–${band.maxWsfu} WSFU)`,
      };
    }
  }
  const count = Math.ceil(wsfu / 330);
  return {
    size: "F",
    count,
    rangeLabel: `${count} × Size F (> 330 WSFU; 330 WSFU/unit max)`,
  };
}

/** Pure, deterministic solver shared by both `CALC_POINT` and `CALC_SHEET_POINT`. */
export function solvePrvWaterHammer(input: PrvWaterHammerParsed): CalcOutput<PrvWaterHammerDetail> {
  const stationLabel = input.station_label ?? "PRV Station & Water Hammer Check";
  const tempF = input.water_temp_f;
  const tempC = ((tempF - 32) * 5) / 9;
  const densityKgM3 = waterDensity(tempF);
  const specificGravity = densityKgM3 / 1000;
  const densityLbmFt3 = densityKgM3 * LBM_FT3_PER_KG_M3;
  const vaporPressurePsia = saturationVaporPressurePa(tempC) / PA_PER_PSI;

  // 1. PRV requirement, Cv, staging, and cavitation check (IPC §604.8, ASPE Vol. 2, ISA)
  const prvRequired = input.inlet_static_psi > IPC_MAX_STATIC_PSI;
  const outletSetpointPsi =
    input.outlet_setpoint_psi ?? (prvRequired ? DEFAULT_PRV_OUTLET_SETPOINT_PSI : input.inlet_static_psi);
  const prvActive = prvRequired || outletSetpointPsi < input.inlet_static_psi;
  const lowFlowGpm = input.low_flow_gpm ?? input.peak_flow_gpm * 0.1;
  const flowTurndownRatio = input.peak_flow_gpm / lowFlowGpm;

  const peakDeltaPPsi = input.inlet_residual_psi - outletSetpointPsi;
  const lowFlowDeltaPPsi = input.inlet_static_psi - outletSetpointPsi;
  const inletResidualOk = !prvActive || peakDeltaPPsi > 0;
  const outletPressureOk = outletSetpointPsi <= IPC_MAX_STATIC_PSI;

  const requiredCvPeak =
    prvActive && peakDeltaPPsi > 0 ? input.peak_flow_gpm / Math.sqrt(peakDeltaPPsi / specificGravity) : 0;
  const requiredCvLow =
    prvActive && lowFlowDeltaPPsi > 0 ? lowFlowGpm / Math.sqrt(lowFlowDeltaPPsi / specificGravity) : 0;

  const parallelRecommended =
    prvActive &&
    inletResidualOk &&
    (input.peak_flow_gpm > ASPE_PARALLEL_PEAK_FLOW_GPM || flowTurndownRatio > ASPE_PARALLEL_TURNDOWN_RATIO);

  const configuration: PrvWaterHammerDetail["prv"]["configuration"] = !prvActive
    ? "none_required"
    : parallelRecommended
      ? "parallel_1_3_2_3"
      : "single";

  const valves: SelectedPrvValve[] = [];
  if (prvActive && inletResidualOk) {
    if (parallelRecommended) {
      const lowDesignGpm = input.peak_flow_gpm / 3;
      const highDesignGpm = (input.peak_flow_gpm * 2) / 3;
      valves.push(
        selectPrvValve("low_flow_1_3", lowDesignGpm, outletSetpointPsi, requiredCvPeak / 3),
        selectPrvValve(
          "high_flow_2_3",
          highDesignGpm,
          Math.max(15, outletSetpointPsi - PARALLEL_STAGE_OFFSET_PSI),
          (requiredCvPeak * 2) / 3,
        ),
      );
    } else {
      valves.push(selectPrvValve("single", input.peak_flow_gpm, outletSetpointPsi, requiredCvPeak));
    }
  }

  const lowValve = valves.find((v) => v.role === "low_flow_1_3") ?? null;
  const highValve = valves.find((v) => v.role === "high_flow_2_3") ?? null;
  const singleValve = valves.find((v) => v.role === "single") ?? null;
  const recommendedPrvSizeIn = singleValve?.nominalSizeIn ?? highValve?.nominalSizeIn ?? null;

  const reductionRatio = prvActive ? input.inlet_static_psi / outletSetpointPsi : 1.0;
  const cavitationIndex =
    prvActive && peakDeltaPPsi > 0
      ? (outletSetpointPsi + ATM_PSIA - vaporPressurePsia) / peakDeltaPPsi
      : null;
  const cavitationIndexStatic =
    prvActive && lowFlowDeltaPPsi > 0
      ? (outletSetpointPsi + ATM_PSIA - vaporPressurePsia) / lowFlowDeltaPPsi
      : null;

  const cavitationRisk = cavitationIndex !== null && cavitationIndex < ISA_MIN_CAVITATION_INDEX;
  const twoStageRequired =
    prvActive && (reductionRatio > ASPE_MAX_SINGLE_STAGE_RATIO || cavitationRisk);
  const cavitationAndStagingOk = !twoStageRequired || input.two_stage_provided;

  // Equal cavitation margin intermediate pressure when two-stage reduction is required.
  const recommendedIntermediatePsi = twoStageRequired
    ? Math.sqrt(
        (input.inlet_static_psi + ATM_PSIA - vaporPressurePsia) *
          (outletSetpointPsi + ATM_PSIA - vaporPressurePsia),
      ) -
      ATM_PSIA +
      vaporPressurePsia
    : null;

  const thermalExpansionRequired = prvActive;

  // 2. Water hammer surge & PDI-WH 201 arrester sizing (IPC §604.9, Joukowsky, PDI-WH 201)
  const pipe = resolvePrvPipeGeometry(input.pipe_material, input.branch_diameter_in);
  const branchVelocityFps = (VELOCITY_CONST * input.peak_flow_gpm) / (pipe.idIn * pipe.idIn);
  const maxVelocityFps = tempF >= HOT_WATER_TEMP_THRESHOLD_F ? MAX_HOT_VELOCITY_FPS : MAX_COLD_VELOCITY_FPS;
  const velocityOk = branchVelocityFps <= maxVelocityFps;

  // Korteweg acoustic wave speed a (ft/s)
  const rigidWaveSpeedFps = Math.sqrt((WATER_BULK_MODULUS_PSI * 144 * GC_LBM_FT_LBF_S2) / densityLbmFt3);
  const dOverT = pipe.idIn / pipe.wallIn;
  const waveSpeedFps = rigidWaveSpeedFps / Math.sqrt(1 + (WATER_BULK_MODULUS_PSI / pipe.elasticModulusPsi) * dOverT);

  const criticalClosureTimeS = (2 * input.branch_length_ft) / waveSpeedFps;
  const closureTimeS = input.closure_time_s ?? null;
  const closureRegime: "rapid" | "gradual" =
    closureTimeS !== null && closureTimeS > criticalClosureTimeS ? "gradual" : "rapid";

  const fullJoukowskySurgePsi = (densityLbmFt3 * waveSpeedFps * branchVelocityFps) / (144 * GC_LBM_FT_LBF_S2);
  const effectiveSurgePsi =
    closureRegime === "gradual" && closureTimeS !== null
      ? fullJoukowskySurgePsi * (criticalClosureTimeS / closureTimeS)
      : fullJoukowskySurgePsi;

  const peakTransientUnmitigatedPsi = outletSetpointPsi + effectiveSurgePsi;

  let effectiveWsfu: number;
  let wsfuSource: PrvWaterHammerDetail["waterHammer"]["wsfuSource"];
  if (input.fixture_units_wsfu !== undefined) {
    effectiveWsfu = input.fixture_units_wsfu;
    wsfuSource = "input";
  } else if (input.quick_closing_fixture_count !== undefined) {
    effectiveWsfu = round(input.quick_closing_fixture_count * 2.5, 1);
    wsfuSource = "inferred_from_fixture_count";
  } else {
    effectiveWsfu = inferWsfuFromPeakFlow(input.peak_flow_gpm);
    wsfuSource = "inferred_from_peak_flow";
  }

  const pdi = selectPdiArrester(effectiveWsfu);
  const arresterDistanceFt = input.arrester_distance_ft ?? null;
  const arresterPlacementOk =
    !input.arrester_provided || arresterDistanceFt === null || arresterDistanceFt <= PDI_MAX_BRANCH_DISTANCE_FT;
  const arresterEffective = input.arrester_provided && arresterPlacementOk && pdi.size !== "none";
  const arresterRequired = peakTransientUnmitigatedPsi > input.max_transient_psi;
  const transientOk = !arresterRequired || arresterEffective;

  const pass =
    outletPressureOk &&
    inletResidualOk &&
    cavitationAndStagingOk &&
    velocityOk &&
    transientOk &&
    arresterPlacementOk;
  const status: "PASS" | "FAIL" = pass ? "PASS" : "FAIL";

  // 3. Structured issues
  const issues: CalcIssue[] = [];
  if (!outletPressureOk) {
    issues.push({
      severity: "error",
      message: `Outlet setpoint ${round(outletSetpointPsi, 1)} psig exceeds IPC §604.8 maximum 80 psig.`,
      cite: [CITE_IPC_604_8],
    });
  }
  if (!inletResidualOk) {
    issues.push({
      severity: "error",
      message: `Inlet residual pressure (${round(input.inlet_residual_psi, 1)} psig) does not exceed outlet setpoint (${round(outletSetpointPsi, 1)} psig) at peak flow; insufficient differential pressure across PRV.`,
      cite: [CITE_ASPE_PRV],
    });
  }
  if (twoStageRequired && !input.two_stage_provided) {
    const reasons: string[] = [];
    if (reductionRatio > ASPE_MAX_SINGLE_STAGE_RATIO) {
      reasons.push(`reduction ratio ${round(reductionRatio, 2)}:1 > 3.0:1`);
    }
    if (cavitationRisk && cavitationIndex !== null) {
      reasons.push(`cavitation index sigma = ${round(cavitationIndex, 3)} < 1.5`);
    }
    issues.push({
      severity: "error",
      message: `Two-stage pressure reduction in series is required (${reasons.join("; ")}), recommended intermediate stage ~${round(recommendedIntermediatePsi ?? 0, 0)} psig, but two_stage_provided is false.`,
      cite: [CITE_ASPE_PRV, CITE_ISA_CAV],
    });
  }
  if (!velocityOk) {
    issues.push({
      severity: "error",
      message: `Branch velocity ${round(branchVelocityFps, 2)} ft/s exceeds ${maxVelocityFps} ft/s limit (${tempF >= HOT_WATER_TEMP_THRESHOLD_F ? "hot water >= 110 °F" : "cold water"}) for ${pipe.nominalIn}" ${pipe.materialLabel}.`,
      cite: [CITE_CONTINUITY],
    });
  }
  if (!arresterPlacementOk) {
    issues.push({
      severity: "error",
      message: `Water hammer arrester distance ${round(arresterDistanceFt ?? 0, 1)} ft exceeds PDI-WH 201 / ASPE maximum ${PDI_MAX_BRANCH_DISTANCE_FT} ft from quick-closing valves.`,
      cite: [CITE_PDI_WH201, CITE_IPC_604_9],
    });
  }
  if (!transientOk) {
    issues.push({
      severity: "error",
      message: `Unmitigated peak transient pressure ${round(peakTransientUnmitigatedPsi, 1)} psig (${round(outletSetpointPsi, 1)} + ${round(effectiveSurgePsi, 1)} psi surge) exceeds ${round(input.max_transient_psi, 1)} psig limit; install ${pdi.rangeLabel} within ${PDI_MAX_BRANCH_DISTANCE_FT} ft of quick-closing valves.`,
      cite: [CITE_JOUKOWSKY, CITE_PDI_WH201, CITE_IPC_604_9],
    });
  }
  if (valves.some((v) => v.oversizedCvWarning)) {
    issues.push({
      severity: "warning",
      message: "Required Cv exceeds the largest standard 4\" PRV row (Cv 170); split into additional parallel PRV trains or verify a larger valve submittal.",
      cite: [CITE_ASPE_PRV],
    });
  }
  if (thermalExpansionRequired) {
    issues.push({
      severity: "info",
      message: "IPC §607.3 thermal expansion advisory: installing a PRV creates a closed domestic water system; provide a listed potable thermal expansion tank on downstream water heater(s).",
      cite: [CITE_IPC_607_3],
    });
  }

  // 4. Calculation steps
  const steps: CalcStep[] = [
    {
      label: "PRV requirement (IPC §604.8)",
      detail: prvRequired
        ? `Inlet static ${round(input.inlet_static_psi, 1)} psig > 80 psig -> PRV required; target outlet ${round(outletSetpointPsi, 1)} psig (reduction ratio ${round(reductionRatio, 2)}:1).`
        : prvActive
          ? `Inlet static ${round(input.inlet_static_psi, 1)} psig <= 80 psig (PRV not mandated by IPC §604.8); optional reduction to ${round(outletSetpointPsi, 1)} psig evaluated.`
          : `Inlet static ${round(input.inlet_static_psi, 1)} psig <= 80 psig -> no PRV required by IPC §604.8.`,
      cite: [CITE_IPC_604_8],
    },
    {
      label: "PRV Cv & parallel staging (ASPE Vol. 2)",
      detail: !prvActive
        ? "No PRV active; Cv sizing not required."
        : !inletResidualOk
          ? `Inlet residual ${round(input.inlet_residual_psi, 1)} psig <= outlet ${round(outletSetpointPsi, 1)} psig -> cannot size PRV Cv.`
          : `Sg = ${round(specificGravity, 4)} at ${tempF} °F; peak Cv = ${round(requiredCvPeak, 2)} (dP = ${round(peakDeltaPPsi, 1)} psi), low-flow Cv = ${round(requiredCvLow, 3)} (dP = ${round(lowFlowDeltaPPsi, 1)} psi, turndown ${round(flowTurndownRatio, 1)}:1) -> ${configuration === "parallel_1_3_2_3" ? `parallel 1/3 (${lowValve?.nominalSizeIn}") + 2/3 (${highValve?.nominalSizeIn}") PRV bank` : `single ${singleValve?.nominalSizeIn}" PRV`}.`,
      cite: [CITE_ASPE_PRV],
    },
    {
      label: "Cavitation & two-stage check (ISA / ASPE)",
      detail: !prvActive || cavitationIndex === null
        ? "No active PRV differential; cavitation check not applicable."
        : `Pv(${tempF} °F) = ${round(vaporPressurePsia, 3)} psia; flowing sigma = (${round(outletSetpointPsi, 1)} + 14.7 - ${round(vaporPressurePsia, 3)}) / ${round(peakDeltaPPsi, 1)} = ${round(cavitationIndex, 3)} (limit >= 1.5); ratio r = ${round(reductionRatio, 2)}:1 (limit <= 3.0) -> ${twoStageRequired ? `two-stage reduction required (intermediate ~${round(recommendedIntermediatePsi ?? 0, 0)} psig); provided: ${input.two_stage_provided ? "yes" : "no"}` : "single-stage reduction safe"}.`,
      cite: [CITE_ISA_CAV, CITE_ASPE_PRV],
    },
    {
      label: "Branch velocity & wave speed",
      detail: `${pipe.nominalIn}" ${pipe.materialLabel} (${pipe.standard}, ID = ${round(pipe.idIn, 3)} in, t = ${round(pipe.wallIn, 3)} in): V = ${round(branchVelocityFps, 2)} ft/s (limit <= ${maxVelocityFps} ft/s), Korteweg wave speed a = ${round(waveSpeedFps, 0)} ft/s, critical time tc = ${round(criticalClosureTimeS, 4)} s.`,
      cite: [CITE_CONTINUITY, CITE_JOUKOWSKY],
    },
    {
      label: "Water hammer surge & PDI-WH 201 arrester",
      detail: `${closureRegime === "gradual" ? `Gradual closure (${closureTimeS} s > tc ${round(criticalClosureTimeS, 4)} s)` : "Rapid closure (<= tc)"}: surge dP = ${round(effectiveSurgePsi, 1)} psi (full Joukowsky ${round(fullJoukowskySurgePsi, 1)} psi) -> unmitigated peak ${round(peakTransientUnmitigatedPsi, 1)} psig vs ${round(input.max_transient_psi, 1)} psig limit. ${round(effectiveWsfu, 1)} WSFU (${wsfuSource}) -> PDI-WH 201 ${pdi.rangeLabel}, max distance <= ${PDI_MAX_BRANCH_DISTANCE_FT} ft.`,
      cite: [CITE_JOUKOWSKY, CITE_PDI_WH201, CITE_IPC_604_9],
    },
  ];

  // 5. Typed values (every value cites its basis)
  const values: CalcValue[] = [
    { key: "status", label: "Overall check status", value: status, unit: null, cite: [CITE_IPC_604_8, CITE_IPC_604_9, CITE_ASPE_PRV] },
    { key: "pass", label: "Passes all PRV, velocity & transient checks", value: pass, unit: null, cite: [CITE_IPC_604_8, CITE_IPC_604_9] },
    { key: "prv_required", label: "PRV required by IPC §604.8", value: prvRequired, unit: null, cite: [CITE_IPC_604_8] },
    { key: "outlet_setpoint_psi", label: "Downstream setpoint pressure", value: round(outletSetpointPsi, 1), unit: "psi", cite: [CITE_IPC_604_8] },
    { key: "reduction_ratio", label: "Static pressure reduction ratio (P1/P2)", value: round(reductionRatio, 3), unit: "ratio", cite: [CITE_ASPE_PRV] },
    { key: "cavitation_index", label: "Flowing cavitation index (sigma)", value: cavitationIndex !== null ? round(cavitationIndex, 3) : null, unit: cavitationIndex !== null ? "ratio" : null, cite: [CITE_ISA_CAV] },
    { key: "two_stage_required", label: "Two-stage pressure reduction required", value: twoStageRequired, unit: null, cite: [CITE_ASPE_PRV, CITE_ISA_CAV] },
    { key: "required_cv_peak", label: "Required PRV Cv at peak flow", value: round(requiredCvPeak, 3), unit: null, cite: [CITE_ASPE_PRV] },
    { key: "required_cv_low", label: "Required PRV Cv at low flow", value: round(requiredCvLow, 3), unit: null, cite: [CITE_ASPE_PRV] },
    { key: "prv_configuration", label: "Recommended PRV configuration", value: configuration, unit: null, cite: [CITE_ASPE_PRV] },
    { key: "recommended_prv_size_in", label: "Recommended PRV nominal size", value: recommendedPrvSizeIn, unit: recommendedPrvSizeIn !== null ? "in" : null, cite: [CITE_ASPE_PRV] },
    { key: "low_flow_prv_size_in", label: "Parallel low-flow (1/3) PRV size", value: lowValve?.nominalSizeIn ?? null, unit: lowValve !== null ? "in" : null, cite: [CITE_ASPE_PRV] },
    { key: "high_flow_prv_size_in", label: "Parallel high-flow (2/3) PRV size", value: highValve?.nominalSizeIn ?? null, unit: highValve !== null ? "in" : null, cite: [CITE_ASPE_PRV] },
    { key: "thermal_expansion_required", label: "Thermal expansion control required (IPC §607.3)", value: thermalExpansionRequired, unit: null, cite: [CITE_IPC_607_3] },
    { key: "pipe_id_in", label: "Branch pipe inside diameter", value: round(pipe.idIn, 3), unit: "in", cite: [CITE_CONTINUITY] },
    { key: "branch_velocity_fps", label: "Branch water velocity", value: round(branchVelocityFps, 2), unit: "fps", cite: [CITE_CONTINUITY] },
    { key: "max_velocity_fps", label: "Allowable branch velocity", value: maxVelocityFps, unit: "fps", cite: [CITE_CONTINUITY] },
    { key: "wave_speed_fps", label: "Acoustic wave speed (a)", value: round(waveSpeedFps, 0), unit: "fps", cite: [CITE_JOUKOWSKY] },
    { key: "critical_closure_time_s", label: "Critical reflection time (tc = 2L/a)", value: round(criticalClosureTimeS, 4), unit: "s", cite: [CITE_JOUKOWSKY] },
    { key: "closure_regime", label: "Valve closure regime", value: closureRegime, unit: null, cite: [CITE_JOUKOWSKY] },
    { key: "surge_pressure_psi", label: "Effective water hammer surge (dP)", value: round(effectiveSurgePsi, 1), unit: "psi", cite: [CITE_JOUKOWSKY] },
    { key: "peak_transient_psi", label: "Unmitigated peak transient pressure", value: round(peakTransientUnmitigatedPsi, 1), unit: "psi", cite: [CITE_JOUKOWSKY] },
    { key: "effective_wsfu", label: "Effective fixture units for arrester sizing", value: round(effectiveWsfu, 1), unit: "wsfu", cite: [CITE_PDI_WH201] },
    { key: "pdi_arrester_size", label: "PDI-WH 201 water hammer arrester size", value: pdi.size, unit: null, cite: [CITE_PDI_WH201, CITE_IPC_604_9] },
    { key: "pdi_arrester_count", label: "PDI-WH 201 arrester count", value: pdi.count, unit: "ea", cite: [CITE_PDI_WH201, CITE_IPC_604_9] },
    { key: "max_branch_distance_ft", label: "Max arrester distance from quick-closing valves", value: PDI_MAX_BRANCH_DISTANCE_FT, unit: "ft", cite: [CITE_PDI_WH201] },
  ];

  const detail: PrvWaterHammerDetail = {
    stationLabel,
    basis: input.basis ?? null,
    status,
    pass,
    fluid: {
      waterTempF: tempF,
      densityLbmFt3: round(densityLbmFt3, 3),
      specificGravity: round(specificGravity, 4),
      vaporPressurePsia: round(vaporPressurePsia, 4),
    },
    prv: {
      required: prvRequired,
      active: prvActive,
      inletStaticPsi: input.inlet_static_psi,
      inletResidualPsi: input.inlet_residual_psi,
      outletSetpointPsi: round(outletSetpointPsi, 1),
      peakDeltaPPsi: round(peakDeltaPPsi, 2),
      lowFlowDeltaPPsi: round(lowFlowDeltaPPsi, 2),
      peakFlowGpm: input.peak_flow_gpm,
      lowFlowGpm: round(lowFlowGpm, 2),
      flowTurndownRatio: round(flowTurndownRatio, 2),
      requiredCvPeak: round(requiredCvPeak, 3),
      requiredCvLow: round(requiredCvLow, 3),
      configuration,
      parallelRecommended,
      valves,
      recommendedPrvSizeIn,
      lowFlowPrvSizeIn: lowValve?.nominalSizeIn ?? null,
      highFlowPrvSizeIn: highValve?.nominalSizeIn ?? null,
      reductionRatio: round(reductionRatio, 3),
      cavitationIndex: cavitationIndex !== null ? round(cavitationIndex, 3) : null,
      cavitationIndexStatic: cavitationIndexStatic !== null ? round(cavitationIndexStatic, 3) : null,
      cavitationRisk,
      twoStageRequired,
      twoStageProvided: input.two_stage_provided,
      recommendedIntermediatePsi: recommendedIntermediatePsi !== null ? round(recommendedIntermediatePsi, 1) : null,
      thermalExpansionRequired,
    },
    waterHammer: {
      pipeMaterial: input.pipe_material,
      pipeMaterialLabel: pipe.materialLabel,
      pipeStandard: pipe.standard,
      nominalDiameterIn: pipe.nominalIn,
      insideDiameterIn: round(pipe.idIn, 4),
      wallThicknessIn: round(pipe.wallIn, 4),
      elasticModulusPsi: pipe.elasticModulusPsi,
      branchVelocityFps: round(branchVelocityFps, 3),
      maxVelocityFps,
      velocityOk,
      waveSpeedFps: round(waveSpeedFps, 1),
      branchLengthFt: input.branch_length_ft,
      criticalClosureTimeS: round(criticalClosureTimeS, 4),
      closureTimeS,
      closureRegime,
      fullJoukowskySurgePsi: round(fullJoukowskySurgePsi, 2),
      effectiveSurgePsi: round(effectiveSurgePsi, 2),
      peakTransientUnmitigatedPsi: round(peakTransientUnmitigatedPsi, 2),
      maxTransientPsi: input.max_transient_psi,
      effectiveWsfu: round(effectiveWsfu, 1),
      wsfuSource,
      pdiArresterSize: pdi.size,
      pdiArresterCount: pdi.count,
      pdiRangeLabel: pdi.rangeLabel,
      maxBranchDistanceFt: PDI_MAX_BRANCH_DISTANCE_FT,
      arresterProvided: input.arrester_provided,
      arresterDistanceFt,
      arresterPlacementOk,
      arresterRequired,
      transientOk,
    },
    checks: {
      outletPressureOk,
      inletResidualOk,
      cavitationAndStagingOk,
      velocityOk,
      transientOk,
      arresterPlacementOk,
    },
  };

  return { values, steps, issues, detail };
}

export const prvWaterHammerCalc = defineCalc({
  id: PRV_WATER_HAMMER_CALC_ID,
  version: PRV_WATER_HAMMER_VERSION,
  domain: "plumbing",
  title: "Water PRV Sizing, Cavitation & Water Hammer Arrester (ASPE / IPC §604.8 & PDI-WH 201)",
  summary:
    "Sizes domestic water pressure-reducing valve (PRV) stations (Cv, single vs parallel 1/3 + 2/3 staging), checks ISA cavitation index and two-stage reduction thresholds (r > 3.0 or sigma < 1.5), flags IPC §607.3 thermal expansion control, computes Joukowsky acoustic wave speed and transient surge pressure (rapid or gradual valve closure), and selects PDI-WH 201 water hammer arresters (Sizes A–F, <= 20 ft branch distance).",
  codeFamily: null,
  needsModel: false,
  input: prvWaterHammerInputSchema,
  example: {
    station_label: "PRV-1 Commercial Office Main",
    inlet_static_psi: 110,
    inlet_residual_psi: 95,
    outlet_setpoint_psi: 60,
    peak_flow_gpm: 45,
    low_flow_gpm: 4.5,
    water_temp_f: 60,
    pipe_material: "copper_l",
    branch_diameter_in: 2,
    fixture_units_wsfu: 28,
    branch_length_ft: 20,
    arrester_provided: true,
    arrester_distance_ft: 12,
  },
  references: PRV_WATER_HAMMER_REFERENCES,
  run: (input) => solvePrvWaterHammer(input),
});
