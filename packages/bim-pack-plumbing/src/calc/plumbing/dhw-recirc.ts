// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, methodCite, round, type CalcIssue, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { hazenWilliamsPsiPer100Ft } from "../../routing/pipe/hydraulics";
import { DHW_RECIRC_CALC_ID, DHW_RECIRC_VERSION } from "./dhw-recirc-id";
import { DHW_RECIRC_REFERENCES } from "./dhw-recirc-references";

/**
 * Domestic Hot Water (DHW) Recirculation Loop Heat Loss, Pump Flow/Head Sizing,
 * ASHRAE 90.1-2022 Table 6.8.3-1 / IECC C404.4 Pipe Insulation Compliance &
 * Copper Erosion-Corrosion Velocity Check (`plumbing.dhw_recirculation_loop`).
 *
 * Pure deterministic solver shared by both `CALC_POINT` and `CALC_SHEET_POINT`
 * so script runs and live calculation sheet blocks cannot diverge.
 */

export const DHW_RECIRC_NOMINAL_SIZES = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4] as const;
export type DhwRecircNominalSizeIn = (typeof DHW_RECIRC_NOMINAL_SIZES)[number];

export const DHW_RECIRC_PIPE_MATERIALS = ["copper_l", "copper_k", "pex", "cpvc", "stainless"] as const;
export type DhwRecircPipeMaterial = (typeof DHW_RECIRC_PIPE_MATERIALS)[number];

export const DHW_RECIRC_INSULATION_THICKNESSES = [0, 0.5, 1, 1.5, 2] as const;
export type DhwRecircInsulationThicknessIn = (typeof DHW_RECIRC_INSULATION_THICKNESSES)[number];

export const DHW_RECIRC_SEGMENT_ROLES = ["supply_main", "supply_riser", "return_main", "return_riser"] as const;
export type DhwRecircSegmentRole = (typeof DHW_RECIRC_SEGMENT_ROLES)[number];

/** Exterior still-air convection + radiation surface film coefficient, Btu/(hr·ft²·°F). */
export const SURFACE_FILM_HO_BTU_HR_FT2_F = 1.65;

/** Default fiberglass / elastomeric pipe insulation conductivity at ~100 °F mean temp, Btu·in/(hr·ft²·°F). */
export const DEFAULT_INSULATION_K = 0.27;

/** Watts per mechanical horsepower (NIST SP 811). */
const WATTS_PER_HP = 745.7;

/** Btu per kWh (IT Btu). */
const BTU_PER_KWH = 3412.142;

/** Pipe outer/inner diameter row in inches. */
interface PipeDimRow {
  readonly odIn: number;
  readonly idIn: number;
}

interface PipeMaterialSpec {
  readonly label: string;
  readonly standard: string;
  readonly isCopper: boolean;
  readonly hazenC: number;
  readonly sizes: Readonly<Record<DhwRecircNominalSizeIn, PipeDimRow>>;
}

/**
 * Published pipe dimensions (OD and ID in inches) and Hazen-Williams C factors:
 * - Copper Type L & K: ASTM B88 (matching `packages/bim-pack-plumbing/src/routing/pipe/products.ts`)
 * - PEX SDR 9 CTS: ASTM F876
 * - CPVC: ASTM D2846 SDR 11 CTS (0.5"–2") and ASTM F441 Sch 80 IPS (2.5"–4")
 * - Stainless Steel: ASME B36.19M Sch 10S IPS (ASTM A312)
 */
export const DHW_PIPE_TABLE: Readonly<Record<DhwRecircPipeMaterial, PipeMaterialSpec>> = {
  copper_l: {
    label: "Copper Type L",
    standard: "ASTM B88",
    isCopper: true,
    hazenC: 140,
    sizes: {
      0.5: { odIn: 0.625, idIn: 0.545 },
      0.75: { odIn: 0.875, idIn: 0.785 },
      1: { odIn: 1.125, idIn: 1.025 },
      1.25: { odIn: 1.375, idIn: 1.265 },
      1.5: { odIn: 1.625, idIn: 1.505 },
      2: { odIn: 2.125, idIn: 1.985 },
      2.5: { odIn: 2.625, idIn: 2.465 },
      3: { odIn: 3.125, idIn: 2.945 },
      4: { odIn: 4.125, idIn: 3.905 },
    },
  },
  copper_k: {
    label: "Copper Type K",
    standard: "ASTM B88",
    isCopper: true,
    hazenC: 140,
    sizes: {
      0.5: { odIn: 0.625, idIn: 0.527 },
      0.75: { odIn: 0.875, idIn: 0.745 },
      1: { odIn: 1.125, idIn: 0.995 },
      1.25: { odIn: 1.375, idIn: 1.245 },
      1.5: { odIn: 1.625, idIn: 1.481 },
      2: { odIn: 2.125, idIn: 1.959 },
      2.5: { odIn: 2.625, idIn: 2.435 },
      3: { odIn: 3.125, idIn: 2.907 },
      4: { odIn: 4.125, idIn: 3.857 },
    },
  },
  pex: {
    label: "PEX SDR 9",
    standard: "ASTM F876 (CTS)",
    isCopper: false,
    hazenC: 150,
    sizes: {
      0.5: { odIn: 0.625, idIn: 0.485 },
      0.75: { odIn: 0.875, idIn: 0.681 },
      1: { odIn: 1.125, idIn: 0.875 },
      1.25: { odIn: 1.375, idIn: 1.069 },
      1.5: { odIn: 1.625, idIn: 1.264 },
      2: { odIn: 2.125, idIn: 1.653 },
      2.5: { odIn: 2.625, idIn: 2.042 },
      3: { odIn: 3.125, idIn: 2.431 },
      4: { odIn: 4.125, idIn: 3.208 },
    },
  },
  cpvc: {
    label: "CPVC",
    standard: "ASTM D2846 SDR 11 CTS (<=2\") / ASTM F441 Sch 80 IPS (>2\")",
    isCopper: false,
    hazenC: 150,
    sizes: {
      0.5: { odIn: 0.625, idIn: 0.489 },
      0.75: { odIn: 0.875, idIn: 0.716 },
      1: { odIn: 1.125, idIn: 0.920 },
      1.25: { odIn: 1.375, idIn: 1.125 },
      1.5: { odIn: 1.625, idIn: 1.330 },
      2: { odIn: 2.125, idIn: 1.739 },
      2.5: { odIn: 2.875, idIn: 2.323 },
      3: { odIn: 3.500, idIn: 2.900 },
      4: { odIn: 4.500, idIn: 3.826 },
    },
  },
  stainless: {
    label: "Stainless Steel Sch 10S",
    standard: "ASTM A312 / ASME B36.19M",
    isCopper: false,
    hazenC: 150,
    sizes: {
      0.5: { odIn: 0.840, idIn: 0.674 },
      0.75: { odIn: 1.050, idIn: 0.884 },
      1: { odIn: 1.315, idIn: 1.097 },
      1.25: { odIn: 1.660, idIn: 1.442 },
      1.5: { odIn: 1.900, idIn: 1.682 },
      2: { odIn: 2.375, idIn: 2.157 },
      2.5: { odIn: 2.875, idIn: 2.635 },
      3: { odIn: 3.500, idIn: 3.260 },
      4: { odIn: 4.500, idIn: 4.260 },
    },
  },
};

const nominalSizeSchema = z.union([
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

const insulationThicknessSchema = z.union([
  z.literal(0),
  z.literal(0.5),
  z.literal(1),
  z.literal(1.5),
  z.literal(2),
]);

export const dhwRecircSegmentSchema = z
  .object({
    id: z.string().trim().min(1).max(80).describe("Unique segment identifier (e.g. 'S-1', 'R-Main')."),
    nominal_size_in: nominalSizeSchema.describe("Nominal pipe size in inches (0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, or 4)."),
    length_ft: z.number().finite().positive().max(10_000).describe("Straight pipe run length in feet."),
    pipe_material: z.enum(DHW_RECIRC_PIPE_MATERIALS).describe("Pipe material: copper_l, copper_k, pex, cpvc, or stainless."),
    insulation_thickness_in: insulationThicknessSchema.describe("Pipe insulation thickness in inches (0, 0.5, 1.0, 1.5, or 2.0)."),
    insulation_k_btu_in_hr_ft2_f: z
      .number()
      .finite()
      .min(0.1)
      .max(1.5)
      .default(DEFAULT_INSULATION_K)
      .describe("Insulation thermal conductivity k in Btu·in/(hr·ft²·°F); default 0.27 for fiberglass/elastomeric at ~100 °F."),
    ambient_temp_f: z
      .number()
      .finite()
      .min(-20)
      .max(150)
      .default(70)
      .describe("Surrounding ambient air temperature in °F (default 70 °F)."),
    segment_role: z
      .enum(DHW_RECIRC_SEGMENT_ROLES)
      .optional()
      .describe("Optional loop segment role: supply_main, supply_riser, return_main, or return_riser."),
  })
  .strict();

export const dhwRecircInputSchema = z
  .object({
    loop_name: z.string().trim().min(1).max(160).optional().describe("Optional DHW recirculation loop name for reporting."),
    basis: z.string().trim().min(1).max(300).optional().describe("Optional project or code basis note."),
    supply_temp_f: z
      .number()
      .finite()
      .min(90)
      .max(200)
      .default(140)
      .describe("DHW supply temperature leaving heater/mixing valve in °F (default 140 °F)."),
    allowable_delta_t_f: z
      .number()
      .finite()
      .min(5)
      .max(20)
      .default(10)
      .describe("Allowable loop temperature drop ΔT in °F (5–20 °F; default 10 °F)."),
    fitting_allowance_pct: z
      .number()
      .finite()
      .min(0)
      .max(200)
      .default(30)
      .describe("Equivalent length allowance for fittings and valves as % of straight length (default 30%)."),
    static_balancing_loss_ft: z
      .number()
      .finite()
      .min(0)
      .max(200)
      .default(5)
      .describe("Fixed head loss across balancing valves, check valve, strainer, and thermometer in ft w.c. (default 5 ft)."),
    pump_efficiency: z
      .number()
      .finite()
      .gt(0.05)
      .lte(0.95)
      .default(0.45)
      .describe("Circulator overall hydraulic/wire-to-water efficiency (default 0.45 for small inline bronze/SS circulator)."),
    operating_hours_per_day: z
      .number()
      .finite()
      .gt(0)
      .lte(24)
      .default(24)
      .describe("Daily pump and loop recirculation operating hours (default 24 hr/day = 8,760 hr/yr)."),
    return_pipe_size_in: nominalSizeSchema
      .optional()
      .describe("Optional explicit governing return pipe nominal size in inches for erosion-corrosion velocity check."),
    return_pipe_material: z
      .enum(DHW_RECIRC_PIPE_MATERIALS)
      .optional()
      .describe("Optional material for explicit return_pipe_size_in (defaults to smallest return segment material)."),
    provided_pump_gpm: z
      .number()
      .finite()
      .positive()
      .max(1000)
      .optional()
      .describe("Optional selected circulator flow rate in gpm to verify capacity and operating velocity."),
    provided_pump_head_ft: z
      .number()
      .finite()
      .positive()
      .max(500)
      .optional()
      .describe("Optional selected circulator head in ft w.c. at design flow to verify TDH margin."),
    segments: z
      .array(dhwRecircSegmentSchema)
      .min(1, "Provide at least 1 pipe segment.")
      .max(12, "At most 12 pipe segments are supported per loop.")
      .describe("Ordered recirculation index circuit pipe segments (1–12 segments)."),
  })
  .strict()
  .superRefine((data, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < data.segments.length; i++) {
      const seg = data.segments[i];
      if (!seg) continue;
      const key = seg.id.toLowerCase();
      if (seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["segments", i, "id"],
          message: `Duplicate segment id "${seg.id}"; every segment in the loop must have a unique id.`,
        });
      }
      seen.add(key);
    }
    if (data.supply_temp_f - data.allowable_delta_t_f < 50) {
      ctx.addIssue({
        code: "custom",
        path: ["allowable_delta_t_f"],
        message: "Loop return temperature (supply_temp_f - allowable_delta_t_f) must be at least 50 °F.",
      });
    }
  });

export type DhwRecircInput = z.input<typeof dhwRecircInputSchema>;
export type DhwRecircParsedInput = z.output<typeof dhwRecircInputSchema>;

export interface DhwRecircSegmentResult {
  readonly id: string;
  readonly segmentRole: DhwRecircSegmentRole | null;
  readonly nominalSizeIn: DhwRecircNominalSizeIn;
  readonly pipeMaterial: DhwRecircPipeMaterial;
  readonly materialLabel: string;
  readonly odIn: number;
  readonly idIn: number;
  readonly hazenC: number;
  readonly lengthFt: number;
  readonly equivalentLengthFt: number;
  readonly insulationThicknessIn: DhwRecircInsulationThicknessIn;
  readonly minInsulationRequiredIn: number;
  readonly insulationCompliant: boolean;
  readonly insulationK: number;
  readonly ambientTempF: number;
  readonly rInsulationHrFtFBtu: number;
  readonly rSurfaceHrFtFBtu: number;
  readonly rTotalHrFtFBtu: number;
  readonly heatLossPerFtBtuh: number;
  readonly heatLossBtuh: number;
  readonly velocityFps: number;
  readonly maxVelocityFps: number;
  readonly recommendedVelocityFps: number;
  readonly velocityCompliant: boolean;
  readonly velocityCaution: boolean;
  readonly frictionPsiPer100Ft: number;
  readonly frictionHeadPer100Ft: number;
  readonly frictionHeadFt: number;
}

export interface DhwRecircDetail {
  readonly status: "pass" | "fail";
  readonly pass: boolean;
  readonly loopName: string | null;
  readonly basis: string | null;
  readonly thermal: {
    readonly supplyTempF: number;
    readonly allowableDeltaTF: number;
    readonly returnTempF: number;
    readonly averageLoopTempF: number;
    readonly waterDensityLbFt3: number;
    readonly specificGravity: number;
    readonly heatCapacityFactorBtuhPerGpmF: number;
    readonly surfaceFilmHo: number;
    readonly totalLoopLengthFt: number;
    readonly totalEquivalentLengthFt: number;
    readonly totalHeatLossBtuh: number;
    readonly annualOperatingHours: number;
    readonly annualStandbyLossMmbtu: number;
    readonly annualStandbyLossKwh: number;
  };
  readonly hydraulics: {
    readonly requiredPumpGpm: number;
    readonly providedPumpGpm: number | null;
    readonly designFlowGpm: number;
    readonly pumpFlowCompliant: boolean;
    readonly fittingAllowancePct: number;
    readonly frictionHeadFt: number;
    readonly staticBalancingLossFt: number;
    readonly totalDynamicHeadFt: number;
    readonly providedPumpHeadFt: number | null;
    readonly pumpHeadCompliant: boolean;
    readonly pumpEfficiency: number;
    readonly waterHp: number;
    readonly pumpInputHp: number;
    readonly pumpInputW: number;
    readonly annualPumpKwh: number;
  };
  readonly velocity: {
    readonly governingSegmentId: string;
    readonly governingNominalSizeIn: DhwRecircNominalSizeIn;
    readonly governingMaterial: DhwRecircPipeMaterial;
    readonly governingVelocityFps: number;
    readonly governingLimitFps: number;
    readonly governingRecommendedFps: number;
    readonly maxLoopVelocityFps: number;
    readonly velocityCompliant: boolean;
    readonly copperHighTempCaution: boolean;
  };
  readonly compliance: {
    readonly allInsulationCompliant: boolean;
    readonly nonCompliantInsulationSegments: readonly string[];
    readonly velocityCompliant: boolean;
    readonly velocityExceedanceSegments: readonly string[];
    readonly pumpFlowCompliant: boolean;
    readonly pumpHeadCompliant: boolean;
    readonly legionellaRiskAdvisory: boolean;
    readonly highTempScaldAdvisory: boolean;
  };
  readonly segments: readonly DhwRecircSegmentResult[];
}

// ------------------------------------------------------------------ citations

const CITE_ASPE_HEAT_LOSS: Citation = methodCite(
  "ASPE Plumbing Engineering Design Handbook Vol. 2",
  "Cylindrical radial heat loss: q = (T_avg - T_amb) / (ln(r_o/r_i)/(2π·k_ft) + 1/(2π·r_o·h_o)), h_o = 1.65 Btu/(hr·ft²·°F)",
);

const CITE_ASHRAE_INSULATION: Citation = {
  source: "code",
  code: "ASHRAE 90.1 / IECC",
  edition: "90.1-2022 / 2021 IECC",
  clause: "Table 6.8.3-1 / C404.4",
  detail: "Recirculating service hot water (105–140 °F): min 1.0 in. for pipe < 1.5 in., min 1.5 in. for pipe >= 1.5 in.",
  text: "ASHRAE 90.1-2022 Table 6.8.3-1 / IECC C404.4, service hot water pipe insulation",
};

const CITE_ASPE_FLOW: Citation = methodCite(
  "ASPE Plumbing Engineering Design Handbook Vol. 2",
  "Recirculation flow Q = Q_loss / (C_w(T_avg) · ΔT_allow) with C_w = 8.0208 · ρ(T_avg) · c_p",
);

const CITE_HAZEN_WILLIAMS: Citation = methodCite(
  "Hazen–Williams / ASPE Vol. 2",
  "p_100 = 4.52 · Q^1.852 / (C^1.852 · d^4.8704) × 100 psi/100 ft; head = p · 144 / ρ(T_avg)",
);

const CITE_CDA_VELOCITY: Citation = methodCite(
  "ASPE Vol. 2 / Copper Development Association",
  "Hot water velocity limit to prevent erosion-corrosion: <= 4.0 fps for copper > 120 °F (<= 3.0 fps recommended >= 140 °F); <= 5.0 fps for <= 120 °F or non-copper",
);

const CITE_PUMP_POWER: Citation = methodCite(
  "Hydraulic Institute / ASPE Vol. 2",
  "WHP = Q · TDH · S_g / 3960; P_in = WHP / η_pump; W = P_in · 745.7",
);

const CITE_ASHRAE_CONTROLS: Citation = {
  source: "code",
  code: "ASHRAE 90.1 / IECC",
  edition: "90.1-2022 / 2021 IECC",
  clause: "§6.5.4.1 / C404.6.1.1",
  detail: "Automatic controls required to turn off DHW recirculation pump when water temperature is satisfied or hot water is not required",
  text: "ASHRAE 90.1-2022 §6.5.4.1 / IECC C404.6.1.1, DHW circulation pump controls",
};

const CITE_ASHRAE_188: Citation = methodCite(
  "ASHRAE Standard 188 / ASPE",
  "Legionella risk management: maintain DHW loop >= 120 °F (typical 140 °F supply with ASSE 1017 mixing valve)",
);

const CITE_SCALD: Citation = {
  source: "code",
  code: "IPC / ASSE 1017",
  edition: "2021",
  clause: "IPC 607.1.2 / ASSE 1017",
  detail: "Distribution temperatures above 145 °F require master or point-of-use thermostatic mixing valves",
  text: "IPC 2021 607.1.2 / ASSE 1017, hot water temperature limiting",
};

// ------------------------------------------------------------------ physics helpers

/** Liquid water density in lb/ft³ at temperature T (°F) over 50–200 °F (within 0.1% of NIST). */
export function waterDensityLbFt3(tempF: number): number {
  const dt = tempF - 40;
  return 62.428 - 0.00072 * dt - 0.0000975 * dt * dt;
}

/** ASHRAE 90.1-2022 Table 6.8.3-1 / IECC C404.4 minimum insulation thickness (in.) for recirculating DHW (105–140 °F). */
export function requiredDhwInsulationIn(nominalSizeIn: DhwRecircNominalSizeIn): number {
  return nominalSizeIn < 1.5 ? 1.0 : 1.5;
}

/** Velocity limits (hard fail max and recommended caution threshold) in ft/s. */
export function velocityLimitsFps(
  material: DhwRecircPipeMaterial,
  supplyTempF: number,
): { readonly maxFps: number; readonly recommendedFps: number } {
  const spec = DHW_PIPE_TABLE[material];
  if (spec.isCopper && supplyTempF > 120) {
    return {
      maxFps: 4.0,
      recommendedFps: supplyTempF >= 140 ? 3.0 : 4.0,
    };
  }
  return { maxFps: 5.0, recommendedFps: 5.0 };
}

function velocityFromGpmAndId(gpm: number, idIn: number): number {
  const areaFt2 = (Math.PI * (idIn / 12) ** 2) / 4;
  return gpm / 448.831 / areaFt2;
}

// ------------------------------------------------------------------ core solver

export function solveDhwRecirculationLoop(input: DhwRecircParsedInput): {
  readonly values: readonly CalcValue[];
  readonly steps: readonly CalcStep[];
  readonly issues: readonly CalcIssue[];
  readonly detail: DhwRecircDetail;
} {
  const supplyTempF = input.supply_temp_f;
  const deltaTF = input.allowable_delta_t_f;
  const returnTempF = supplyTempF - deltaTF;
  const avgTempF = supplyTempF - deltaTF / 2;

  const rho = waterDensityLbFt3(avgTempF);
  const sg = rho / 62.428;
  // 60 min/hr / 7.48052 gal/ft³ = 8.02083 (with c_p = 1.00 Btu/(lb·°F))
  const cw = 8.02083 * rho;
  const ftHeadPerPsi = 144 / rho;
  const eqFactor = 1 + input.fitting_allowance_pct / 100;

  // Pass 1: Cylindrical radial heat loss and ASHRAE 90.1 insulation compliance per segment.
  let totalHeatLossBtuh = 0;
  let totalLoopLengthFt = 0;
  let totalEquivalentLengthFt = 0;
  const nonCompliantInsulationSegments: string[] = [];

  const thermalPass = input.segments.map((seg) => {
    const mat = DHW_PIPE_TABLE[seg.pipe_material];
    const dims = mat.sizes[seg.nominal_size_in];
    const riFt = dims.odIn / 24;
    const roFt = riFt + seg.insulation_thickness_in / 12;
    const kFt = seg.insulation_k_btu_in_hr_ft2_f / 12;
    const rIns = seg.insulation_thickness_in > 0 ? Math.log(roFt / riFt) / (2 * Math.PI * kFt) : 0;
    const rSurf = 1 / (2 * Math.PI * roFt * SURFACE_FILM_HO_BTU_HR_FT2_F);
    const rTot = rIns + rSurf;
    const qPerFt = Math.max(0, (avgTempF - seg.ambient_temp_f) / rTot);
    const qSeg = qPerFt * seg.length_ft;
    const eqLen = seg.length_ft * eqFactor;
    const minIns = requiredDhwInsulationIn(seg.nominal_size_in);
    const insCompliant = seg.insulation_thickness_in >= minIns;

    totalHeatLossBtuh += qSeg;
    totalLoopLengthFt += seg.length_ft;
    totalEquivalentLengthFt += eqLen;
    if (!insCompliant) nonCompliantInsulationSegments.push(seg.id);

    return { seg, mat, dims, rIns, rSurf, rTot, qPerFt, qSeg, eqLen, minIns, insCompliant };
  });

  // Pass 2: Required recirculation flow & design flow.
  const requiredPumpGpm = totalHeatLossBtuh / (cw * deltaTF);
  const providedPumpGpm = input.provided_pump_gpm ?? null;
  const designFlowGpm = providedPumpGpm ?? requiredPumpGpm;
  const pumpFlowCompliant = providedPumpGpm === null || providedPumpGpm >= requiredPumpGpm - 1e-9;

  // Pass 3: Segment velocities and Hazen-Williams index circuit friction head loss.
  let totalFrictionHeadFt = 0;
  let maxLoopVelocityFps = 0;
  const velocityExceedanceSegments: string[] = [];
  let copperHighTempCaution = false;

  const segments: DhwRecircSegmentResult[] = thermalPass.map((t) => {
    const vFps = velocityFromGpmAndId(designFlowGpm, t.dims.idIn);
    const limits = velocityLimitsFps(t.seg.pipe_material, supplyTempF);
    const vCompliant = vFps <= limits.maxFps + 1e-9;
    const vCaution = vCompliant && t.mat.isCopper && supplyTempF >= 140 && vFps > limits.recommendedFps;
    if (!vCompliant) velocityExceedanceSegments.push(t.seg.id);
    if (vCaution) copperHighTempCaution = true;
    if (vFps > maxLoopVelocityFps) maxLoopVelocityFps = vFps;

    const psiPer100 = designFlowGpm > 0 ? hazenWilliamsPsiPer100Ft(designFlowGpm, t.mat.hazenC, t.dims.idIn) : 0;
    const headPer100 = psiPer100 * ftHeadPerPsi;
    const segHeadFt = headPer100 * (t.eqLen / 100);
    totalFrictionHeadFt += segHeadFt;

    return {
      id: t.seg.id,
      segmentRole: t.seg.segment_role ?? null,
      nominalSizeIn: t.seg.nominal_size_in,
      pipeMaterial: t.seg.pipe_material,
      materialLabel: t.mat.label,
      odIn: t.dims.odIn,
      idIn: t.dims.idIn,
      hazenC: t.mat.hazenC,
      lengthFt: t.seg.length_ft,
      equivalentLengthFt: round(t.eqLen, 2),
      insulationThicknessIn: t.seg.insulation_thickness_in,
      minInsulationRequiredIn: t.minIns,
      insulationCompliant: t.insCompliant,
      insulationK: t.seg.insulation_k_btu_in_hr_ft2_f,
      ambientTempF: t.seg.ambient_temp_f,
      rInsulationHrFtFBtu: round(t.rIns, 4),
      rSurfaceHrFtFBtu: round(t.rSurf, 4),
      rTotalHrFtFBtu: round(t.rTot, 4),
      heatLossPerFtBtuh: round(t.qPerFt, 3),
      heatLossBtuh: round(t.qSeg, 2),
      velocityFps: round(vFps, 3),
      maxVelocityFps: limits.maxFps,
      recommendedVelocityFps: limits.recommendedFps,
      velocityCompliant: vCompliant,
      velocityCaution: vCaution,
      frictionPsiPer100Ft: round(psiPer100, 4),
      frictionHeadPer100Ft: round(headPer100, 4),
      frictionHeadFt: round(segHeadFt, 3),
    };
  });

  // Determine governing return pipe velocity.
  const returnSegments = segments.filter((s) => s.segmentRole === "return_main" || s.segmentRole === "return_riser");
  const candidatePool = returnSegments.length > 0 ? returnSegments : segments;
  const firstCandidate = candidatePool[0];
  if (!firstCandidate) {
    throw new Error("DHW recirculation loop requires at least one pipe segment.");
  }
  const governingSeg = candidatePool.reduce((best, cur) => (cur.velocityFps > best.velocityFps ? cur : best), firstCandidate);

  let governingSegmentId = governingSeg.id;
  let governingNominalSizeIn: DhwRecircNominalSizeIn = governingSeg.nominalSizeIn;
  let governingMaterial: DhwRecircPipeMaterial = governingSeg.pipeMaterial;
  let governingVelocityFps = velocityFromGpmAndId(designFlowGpm, governingSeg.idIn);
  let governingLimits = velocityLimitsFps(governingMaterial, supplyTempF);

  if (input.return_pipe_size_in !== undefined) {
    governingSegmentId = "return_pipe_size_in";
    governingNominalSizeIn = input.return_pipe_size_in;
    governingMaterial = input.return_pipe_material ?? governingSeg.pipeMaterial;
    const explicitId = DHW_PIPE_TABLE[governingMaterial].sizes[governingNominalSizeIn].idIn;
    governingVelocityFps = velocityFromGpmAndId(designFlowGpm, explicitId);
    governingLimits = velocityLimitsFps(governingMaterial, supplyTempF);
    if (governingVelocityFps > governingLimits.maxFps + 1e-9 && !velocityExceedanceSegments.includes(governingSegmentId)) {
      velocityExceedanceSegments.push(governingSegmentId);
    }
    if (
      governingVelocityFps <= governingLimits.maxFps + 1e-9 &&
      DHW_PIPE_TABLE[governingMaterial].isCopper &&
      supplyTempF >= 140 &&
      governingVelocityFps > governingLimits.recommendedFps
    ) {
      copperHighTempCaution = true;
    }
  }

  const velocityCompliant = velocityExceedanceSegments.length === 0;
  const allInsulationCompliant = nonCompliantInsulationSegments.length === 0;

  // TDH & Pump Power.
  const tdhFt = totalFrictionHeadFt + input.static_balancing_loss_ft;
  const providedPumpHeadFt = input.provided_pump_head_ft ?? null;
  const pumpHeadCompliant = providedPumpHeadFt === null || providedPumpHeadFt >= tdhFt - 1e-9;

  const waterHp = (designFlowGpm * tdhFt * sg) / 3960;
  const pumpInputHp = waterHp / input.pump_efficiency;
  const pumpInputW = pumpInputHp * WATTS_PER_HP;

  // Annual standby energy loss & pump electricity.
  const annualHours = input.operating_hours_per_day * 365;
  const annualStandbyLossMmbtu = (totalHeatLossBtuh * annualHours) / 1e6;
  const annualStandbyLossKwh = (totalHeatLossBtuh * annualHours) / BTU_PER_KWH;
  const annualPumpKwh = (pumpInputW * annualHours) / 1000;

  // Temperature advisories.
  const legionellaRiskAdvisory = supplyTempF < 120;
  const highTempScaldAdvisory = supplyTempF > 145;

  const pass = allInsulationCompliant && velocityCompliant && pumpFlowCompliant && pumpHeadCompliant;
  const status: "pass" | "fail" = pass ? "pass" : "fail";

  // Build issues.
  const issues: CalcIssue[] = [];

  for (const s of segments) {
    if (!s.insulationCompliant) {
      issues.push({
        severity: "error",
        message: `Segment "${s.id}" (${s.nominalSizeIn}" ${s.materialLabel}) has ${s.insulationThicknessIn}" insulation; ASHRAE 90.1-2022 Table 6.8.3-1 / IECC C404.4 requires at least ${s.minInsulationRequiredIn}" for recirculating DHW.`,
        cite: [CITE_ASHRAE_INSULATION],
      });
    }
  }

  for (const s of segments) {
    if (!s.velocityCompliant) {
      issues.push({
        severity: "error",
        message: `Segment "${s.id}" (${s.nominalSizeIn}" ${s.materialLabel}, ID ${s.idIn}") velocity is ${s.velocityFps} fps at ${round(designFlowGpm, 2)} gpm, exceeding the ${s.maxVelocityFps} fps erosion-corrosion limit.`,
        cite: [CITE_CDA_VELOCITY],
      });
    } else if (s.velocityCaution) {
      issues.push({
        severity: "warning",
        message: `Segment "${s.id}" (${s.nominalSizeIn}" ${s.materialLabel}) velocity is ${s.velocityFps} fps at ${supplyTempF} °F; CDA/ASPE recommends <= 3.0 fps for copper at >= 140 °F (hard limit 4.0 fps).`,
        cite: [CITE_CDA_VELOCITY],
      });
    }
  }

  if (input.return_pipe_size_in !== undefined) {
    const matLabel = DHW_PIPE_TABLE[governingMaterial].label;
    if (governingVelocityFps > governingLimits.maxFps + 1e-9) {
      issues.push({
        severity: "error",
        message: `Return pipe (${governingNominalSizeIn}" ${matLabel}) velocity is ${round(governingVelocityFps, 2)} fps at ${round(designFlowGpm, 2)} gpm, exceeding the ${governingLimits.maxFps} fps erosion-corrosion limit.`,
        cite: [CITE_CDA_VELOCITY],
      });
    } else if (DHW_PIPE_TABLE[governingMaterial].isCopper && supplyTempF >= 140 && governingVelocityFps > governingLimits.recommendedFps) {
      issues.push({
        severity: "warning",
        message: `Return pipe (${governingNominalSizeIn}" ${matLabel}) velocity is ${round(governingVelocityFps, 2)} fps at ${supplyTempF} °F; CDA/ASPE recommends <= 3.0 fps for copper at >= 140 °F.`,
        cite: [CITE_CDA_VELOCITY],
      });
    }
  }

  if (!pumpFlowCompliant && providedPumpGpm !== null) {
    issues.push({
      severity: "error",
      message: `Provided circulator flow (${round(providedPumpGpm, 2)} gpm) is below required loop recirculation flow (${round(requiredPumpGpm, 2)} gpm) for ${deltaTF} °F ΔT.`,
      cite: [CITE_ASPE_FLOW],
    });
  }

  if (!pumpHeadCompliant && providedPumpHeadFt !== null) {
    issues.push({
      severity: "error",
      message: `Provided circulator head (${round(providedPumpHeadFt, 2)} ft) is below total dynamic head (${round(tdhFt, 2)} ft) along the index circuit.`,
      cite: [CITE_HAZEN_WILLIAMS],
    });
  }

  if (legionellaRiskAdvisory) {
    issues.push({
      severity: "warning",
      message: `DHW supply temperature (${supplyTempF} °F) is below 120 °F, increasing Legionella pneumophila growth risk per ASHRAE Standard 188; consider >= 120 °F (or 140 °F storage with ASSE 1017 mixing valve).`,
      cite: [CITE_ASHRAE_188],
    });
  } else if (returnTempF < 120) {
    issues.push({
      severity: "info",
      message: `Loop return temperature (${round(returnTempF, 1)} °F = ${supplyTempF} °F − ${deltaTF} °F ΔT) falls below 120 °F; ASHRAE 188 recommends maintaining return >= 120 °F in healthcare and hospitality loops.`,
      cite: [CITE_ASHRAE_188],
    });
  }

  if (highTempScaldAdvisory) {
    issues.push({
      severity: "warning",
      message: `DHW supply temperature (${supplyTempF} °F) exceeds 145 °F; provide ASSE 1017 master or point-of-use thermostatic mixing valves to prevent scalding.`,
      cite: [CITE_SCALD],
    });
  }

  issues.push({
    severity: "info",
    message: `ASHRAE 90.1-2022 §6.5.4.1 / IECC C404.6.1.1: provide automatic aquastat, time-clock, or demand-initiated controls to shut off the DHW circulator when loop temperature is satisfied or hot water is not required (annual standby loss modeled at ${round(annualHours, 0)} hr/yr = ${round(annualStandbyLossMmbtu, 2)} MMBtu/yr).`,
    cite: [CITE_ASHRAE_CONTROLS],
  });

  // Build CalcValues (every value cites its basis).
  const values: CalcValue[] = [
    { key: "status", label: "Overall loop status", value: status, unit: null, cite: [CITE_ASHRAE_INSULATION, CITE_CDA_VELOCITY, CITE_ASPE_FLOW] },
    { key: "pass", label: "All insulation, velocity, and pump checks pass", value: pass, unit: null, cite: [CITE_ASHRAE_INSULATION, CITE_CDA_VELOCITY, CITE_ASPE_FLOW] },
    { key: "total_loop_length_ft", label: "Total loop straight length", value: round(totalLoopLengthFt, 2), unit: "ft", cite: [CITE_ASPE_HEAT_LOSS] },
    { key: "average_loop_temp_f", label: "Average loop water temperature", value: round(avgTempF, 2), unit: "degF", cite: [CITE_ASPE_HEAT_LOSS] },
    { key: "return_temp_f", label: "Loop return water temperature", value: round(returnTempF, 2), unit: "degF", cite: [CITE_ASPE_FLOW] },
    { key: "total_heat_loss_btuh", label: "Total recirculation loop heat loss", value: round(totalHeatLossBtuh, 2), unit: "Btu/h", cite: [CITE_ASPE_HEAT_LOSS] },
    { key: "required_pump_gpm", label: "Required recirculation flow", value: round(requiredPumpGpm, 3), unit: "gpm", cite: [CITE_ASPE_FLOW] },
    { key: "design_flow_gpm", label: "Operating design flow", value: round(designFlowGpm, 3), unit: "gpm", cite: [CITE_ASPE_FLOW] },
    { key: "friction_head_ft", label: "Index circuit pipe & fitting friction head", value: round(totalFrictionHeadFt, 3), unit: "ft_wc", cite: [CITE_HAZEN_WILLIAMS] },
    { key: "total_dynamic_head_ft", label: "Total dynamic head (TDH)", value: round(tdhFt, 3), unit: "ft_wc", cite: [CITE_HAZEN_WILLIAMS] },
    { key: "governing_return_velocity_fps", label: "Governing return pipe velocity", value: round(governingVelocityFps, 3), unit: "fps", cite: [CITE_CDA_VELOCITY] },
    { key: "governing_velocity_limit_fps", label: "Maximum allowable velocity", value: governingLimits.maxFps, unit: "fps", cite: [CITE_CDA_VELOCITY] },
    { key: "velocity_compliant", label: "Erosion-corrosion velocity check", value: velocityCompliant, unit: null, cite: [CITE_CDA_VELOCITY] },
    { key: "insulation_compliant", label: "ASHRAE 90.1 / IECC insulation check", value: allInsulationCompliant, unit: null, cite: [CITE_ASHRAE_INSULATION] },
    { key: "non_compliant_insulation_count", label: "Under-insulated segments", value: nonCompliantInsulationSegments.length, unit: "ea", cite: [CITE_ASHRAE_INSULATION] },
    { key: "pump_input_w", label: "Circulator electrical input power", value: round(pumpInputW, 2), unit: "W", cite: [CITE_PUMP_POWER] },
    { key: "pump_input_hp", label: "Circulator input horsepower", value: round(pumpInputHp, 4), unit: "hp", cite: [CITE_PUMP_POWER] },
    { key: "annual_standby_loss_mmbtu", label: "Annual standby heat loss (MMBtu/yr)", value: round(annualStandbyLossMmbtu, 3), unit: null, cite: [CITE_ASPE_HEAT_LOSS, CITE_ASHRAE_CONTROLS] },
    { key: "annual_standby_loss_kwh", label: "Annual thermal standby heat loss", value: round(annualStandbyLossKwh, 1), unit: "kWh", cite: [CITE_ASPE_HEAT_LOSS, CITE_ASHRAE_CONTROLS] },
    { key: "annual_pump_kwh", label: "Annual circulator electrical energy", value: round(annualPumpKwh, 2), unit: "kWh", cite: [CITE_PUMP_POWER, CITE_ASHRAE_CONTROLS] },
    { key: "legionella_risk_advisory", label: "ASHRAE 188 low-temperature Legionella advisory (< 120 °F)", value: legionellaRiskAdvisory, unit: null, cite: [CITE_ASHRAE_188] },
  ];

  // Build steps.
  const steps: CalcStep[] = [
    {
      label: "Loop thermal state & water properties",
      detail: `T_supply = ${supplyTempF} °F, ΔT = ${deltaTF} °F -> T_return = ${round(returnTempF, 1)} °F, T_avg = ${round(avgTempF, 1)} °F; ρ = ${round(rho, 3)} lb/ft³ (S_g = ${round(sg, 4)}), C_w = ${round(cw, 2)} Btu/(hr·gpm·°F).`,
      cite: [CITE_ASPE_FLOW],
    },
    {
      label: "Cylindrical radial heat loss & insulation check",
      detail: `${segments.length} segment(s), ${round(totalLoopLengthFt, 1)} ft total -> Q_loss = ${round(totalHeatLossBtuh, 1)} Btu/hr; insulation compliant: ${allInsulationCompliant ? "YES" : `NO (${nonCompliantInsulationSegments.join(", ")})`}.`,
      cite: [CITE_ASPE_HEAT_LOSS, CITE_ASHRAE_INSULATION],
    },
    {
      label: "Required recirculation flow",
      detail: `Q_recirc = ${round(totalHeatLossBtuh, 1)} / (${round(cw, 2)} × ${deltaTF}) = ${round(requiredPumpGpm, 3)} gpm${providedPumpGpm !== null ? ` (provided ${round(providedPumpGpm, 2)} gpm -> ${pumpFlowCompliant ? "OK" : "UNDERSIZED"})` : ""}.`,
      cite: [CITE_ASPE_FLOW],
    },
    {
      label: "Velocity & copper erosion-corrosion check",
      detail: `Governing return (${governingSegmentId}, ${governingNominalSizeIn}" ${DHW_PIPE_TABLE[governingMaterial].label}): V = ${round(governingVelocityFps, 3)} fps vs ${governingLimits.maxFps} fps limit -> ${velocityCompliant ? "PASS" : "FAIL"}.`,
      cite: [CITE_CDA_VELOCITY],
    },
    {
      label: "Index circuit TDH, pump power & annual energy",
      detail: `H_f = ${round(totalFrictionHeadFt, 2)} ft (${input.fitting_allowance_pct}% fitting eq. length) + ${input.static_balancing_loss_ft} ft static/balancing = TDH ${round(tdhFt, 2)} ft; P_in = ${round(pumpInputW, 1)} W (${round(pumpInputHp, 4)} hp) at η = ${input.pump_efficiency}; standby loss = ${round(annualStandbyLossMmbtu, 2)} MMBtu/yr (${round(annualStandbyLossKwh, 0)} kWh_th/yr) over ${round(annualHours, 0)} hr/yr.`,
      cite: [CITE_HAZEN_WILLIAMS, CITE_PUMP_POWER, CITE_ASHRAE_CONTROLS],
    },
  ];

  const detail: DhwRecircDetail = {
    status,
    pass,
    loopName: input.loop_name ?? null,
    basis: input.basis ?? null,
    thermal: {
      supplyTempF,
      allowableDeltaTF: deltaTF,
      returnTempF: round(returnTempF, 2),
      averageLoopTempF: round(avgTempF, 2),
      waterDensityLbFt3: round(rho, 4),
      specificGravity: round(sg, 5),
      heatCapacityFactorBtuhPerGpmF: round(cw, 3),
      surfaceFilmHo: SURFACE_FILM_HO_BTU_HR_FT2_F,
      totalLoopLengthFt: round(totalLoopLengthFt, 2),
      totalEquivalentLengthFt: round(totalEquivalentLengthFt, 2),
      totalHeatLossBtuh: round(totalHeatLossBtuh, 2),
      annualOperatingHours: round(annualHours, 1),
      annualStandbyLossMmbtu: round(annualStandbyLossMmbtu, 3),
      annualStandbyLossKwh: round(annualStandbyLossKwh, 1),
    },
    hydraulics: {
      requiredPumpGpm: round(requiredPumpGpm, 3),
      providedPumpGpm,
      designFlowGpm: round(designFlowGpm, 3),
      pumpFlowCompliant,
      fittingAllowancePct: input.fitting_allowance_pct,
      frictionHeadFt: round(totalFrictionHeadFt, 3),
      staticBalancingLossFt: input.static_balancing_loss_ft,
      totalDynamicHeadFt: round(tdhFt, 3),
      providedPumpHeadFt,
      pumpHeadCompliant,
      pumpEfficiency: input.pump_efficiency,
      waterHp: round(waterHp, 5),
      pumpInputHp: round(pumpInputHp, 5),
      pumpInputW: round(pumpInputW, 2),
      annualPumpKwh: round(annualPumpKwh, 2),
    },
    velocity: {
      governingSegmentId,
      governingNominalSizeIn,
      governingMaterial,
      governingVelocityFps: round(governingVelocityFps, 3),
      governingLimitFps: governingLimits.maxFps,
      governingRecommendedFps: governingLimits.recommendedFps,
      maxLoopVelocityFps: round(maxLoopVelocityFps, 3),
      velocityCompliant,
      copperHighTempCaution,
    },
    compliance: {
      allInsulationCompliant,
      nonCompliantInsulationSegments,
      velocityCompliant,
      velocityExceedanceSegments,
      pumpFlowCompliant,
      pumpHeadCompliant,
      legionellaRiskAdvisory,
      highTempScaldAdvisory,
    },
    segments,
  };

  return { values, steps, issues, detail };
}

export const dhwRecirculationLoopCalc = defineCalc({
  id: DHW_RECIRC_CALC_ID,
  version: DHW_RECIRC_VERSION,
  domain: "plumbing",
  title: "DHW recirculation loop heat loss, pump sizing & erosion-corrosion velocity check",
  summary:
    "Multi-segment domestic hot water (DHW) recirculation loop cylindrical radial heat loss, ASHRAE 90.1-2022 Table 6.8.3-1 / IECC C404.4 pipe insulation check, required circulator flow (GPM) and index-circuit TDH (ft w.c.), ASPE / CDA copper erosion-corrosion velocity check, pump input power, annual standby energy loss, and ASHRAE 188 / 90.1 §6.5.4.1 advisories.",
  codeFamily: null,
  needsModel: false,
  input: dhwRecircInputSchema,
  example: {
    loop_name: "4-Story Hotel DHW Loop A",
    supply_temp_f: 140,
    allowable_delta_t_f: 10,
    fitting_allowance_pct: 30,
    static_balancing_loss_ft: 5,
    pump_efficiency: 0.45,
    segments: [
      { id: "S-MAIN", nominal_size_in: 2, length_ft: 250, pipe_material: "copper_l", insulation_thickness_in: 1.5, insulation_k_btu_in_hr_ft2_f: 0.27, ambient_temp_f: 70, segment_role: "supply_main" },
      { id: "S-RISER", nominal_size_in: 1.25, length_ft: 150, pipe_material: "copper_l", insulation_thickness_in: 1.0, insulation_k_btu_in_hr_ft2_f: 0.27, ambient_temp_f: 70, segment_role: "supply_riser" },
      { id: "R-RISER", nominal_size_in: 0.75, length_ft: 150, pipe_material: "copper_l", insulation_thickness_in: 1.0, insulation_k_btu_in_hr_ft2_f: 0.27, ambient_temp_f: 70, segment_role: "return_riser" },
      { id: "R-MAIN", nominal_size_in: 0.75, length_ft: 250, pipe_material: "copper_l", insulation_thickness_in: 1.0, insulation_k_btu_in_hr_ft2_f: 0.27, ambient_temp_f: 70, segment_role: "return_main" },
    ],
  },
  references: DHW_RECIRC_REFERENCES,
  run: (input) => solveDhwRecirculationLoop(input),
});
