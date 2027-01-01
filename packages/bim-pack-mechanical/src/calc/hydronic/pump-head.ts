// SPDX-License-Identifier: Apache-2.0
import { defineCalc, methodCite, round, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { z } from "zod";
import {
  DEFAULT_MAX_FRICTION_FT_PER_100FT,
  GPM_PER_CFS,
  GRAVITY_FT_S2,
  HYDRONIC_FLUID_TYPES,
  HYDRONIC_PIPE_MATERIALS,
  HYDRONIC_STANDARD_FITTINGS,
  atmosphericPressurePsia,
  defaultMaxVelocityFps,
  nextNemaMotorHp,
  resolveFluidProperties,
  resolvePipeGeometry,
  standardFittingK,
  type FluidProperties,
  type HydronicPipeMaterial,
  type HydronicStandardFittingType,
} from "./tables";
import { HYDRONIC_PUMP_HEAD_REFERENCES } from "./references";

/**
 * `mech.hydronic_pump_head`: closed-loop and open-loop hydronic pipe sizing,
 * Darcy–Weisbach / Colebrook–White friction loss, Crane TP-410 fitting minor
 * losses, index-circuit total dynamic head (TDH), pump hydraulic/brake
 * horsepower, motor input kW, NEMA motor selection, and optional NPSHa
 * cavitation verification.
 *
 * Pure deterministic solver shared directly by `CALC_POINT` and
 * `CALC_SHEET_POINT` so script calls and live drawing calculation sheets
 * produce identical numbers.
 */

export const HYDRONIC_PUMP_HEAD_CALC_ID = "mech.hydronic_pump_head";
export const HYDRONIC_PUMP_HEAD_VERSION = "1.0.0";

const CITE_ASHRAE_PIPE: Citation = methodCite(
  "ASHRAE Handbook—Fundamentals",
  "Ch. 22 (Pipe Sizing)",
  "Darcy–Weisbach friction loss, velocity & 4 ft/100 ft design criteria, Q = 500·SG·cp·GPM·ΔT",
);
const CITE_ASHRAE_FLUID: Citation = methodCite(
  "ASHRAE Handbook—Fundamentals",
  "Ch. 31 (Physical Properties of Secondary Coolants) & NIST water properties",
  "density, specific gravity, dynamic viscosity, specific heat, and saturation vapor pressure",
);
const CITE_CRANE: Citation = methodCite(
  "Crane Technical Paper No. 410",
  "Flow of Fluids Through Valves, Fittings, and Pipe, pp. A-23–A-29",
  "Colebrook–White friction factor, pipe dimensions, and fitting K = (L/D)_eq · f_T",
);
const CITE_PUMP: Citation = methodCite(
  "ASHRAE Handbook—HVAC Systems and Equipment",
  "Ch. 13 & Ch. 44 (Hydronic Heating & Cooling / Centrifugal Pumps)",
  "TDH, WHP = GPM·TDH·SG/3960, BHP = WHP/η_p, kW = BHP·0.7457/η_m, NPSHa",
);
const CITE_NEMA: Citation = methodCite(
  "NEMA MG 1",
  "Standard AC induction motor horsepower ratings",
  "next standard motor HP >= calculated BHP",
);
const CITE_ATMOS: Citation = methodCite(
  "ASHRAE Handbook—Fundamentals",
  "Ch. 1 (Psychrometrics / Standard Atmosphere)",
  "barometric pressure adjusted for site elevation",
);

const trimmedText = (max: number) => z.string().trim().min(1).max(max);

const standardFittingSchema = z
  .object({
    type: z.enum(HYDRONIC_STANDARD_FITTINGS).describe("Standard Crane TP-410 / ASHRAE fitting type."),
    count: z.number().int().min(1).max(500).describe("Quantity of this fitting in the segment."),
    beta: z
      .number()
      .gt(0)
      .lt(1)
      .optional()
      .describe("Diameter ratio d1/d2 in (0, 1), optional for sudden_enlargement and sudden_contraction."),
  })
  .strict()
  .superRefine((f, ctx) => {
    if (f.beta !== undefined && f.type !== "sudden_enlargement" && f.type !== "sudden_contraction") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["beta"],
        message: "beta is only valid for sudden_enlargement or sudden_contraction fittings.",
      });
    }
  });

const customFittingSchema = z
  .object({
    type: z.literal("custom").optional().describe("Optional explicit discriminator for custom fittings."),
    label: trimmedText(120).describe("Custom fitting description."),
    k: z.number().finite().min(0).max(10_000).describe("Loss coefficient K per fitting (dimensionless)."),
    count: z.number().int().min(1).max(500).describe("Quantity of this custom fitting."),
  })
  .strict();

export const hydronicFittingSchema = z.union([standardFittingSchema, customFittingSchema]);

export const hydronicSegmentSchema = z
  .object({
    id: trimmedText(80).describe("Unique segment identifier along the index circuit (e.g. 'S1', 'CHW-MAIN')."),
    label: trimmedText(160).describe("Human-readable segment description (e.g. 'Chiller plant main supply')."),
    flow_gpm: z.number().finite().positive().max(1_000_000).optional().describe("Segment volumetric flow rate in US GPM (exclusive with load_btuh + delta_t_f)."),
    load_btuh: z.number().finite().positive().max(1e10).optional().describe("Thermal load in Btu/h used with delta_t_f to derive GPM (exclusive with flow_gpm)."),
    delta_t_f: z.number().finite().positive().max(200).optional().describe("Temperature difference ΔT in °F used with load_btuh to derive GPM."),
    length_ft: z.number().finite().positive().max(500_000).describe("Straight pipe length in feet."),
    nominal_size_in: z.number().finite().positive().max(24).describe("Nominal pipe size (NPS) in inches, 0.5 to 24."),
    pipe_material: z.enum(HYDRONIC_PIPE_MATERIALS).optional().describe("Pipe material and schedule; defaults to top-level pipe_material when provided."),
    fittings: z.array(hydronicFittingSchema).max(50).default([]).describe("Fittings and valves along this segment."),
    equipment_drop_ft: z.number().finite().min(0).max(10_000).optional().describe("Inline equipment pressure drop in ft of fluid (exclusive with equipment_drop_psi)."),
    equipment_drop_psi: z.number().finite().min(0).max(5_000).optional().describe("Inline equipment pressure drop in psi, converted to ft of fluid (exclusive with equipment_drop_ft)."),
    equipment_label: trimmedText(120).optional().describe("Optional name of the equipment contributing equipment_drop_ft/psi (e.g. 'Chiller evaporator', 'AHU-1 coil + CV')."),
    max_velocity_fps: z.number().finite().positive().max(100).optional().describe("Optional velocity limit override in ft/s for this segment."),
    max_head_loss_ft_per_100ft: z.number().finite().positive().max(100).optional().describe("Optional friction gradient limit override in ft/100 ft for this segment."),
  })
  .strict();

export const hydronicSuctionSchema = z
  .object({
    elevation_ft: z.number().finite().min(-1000).max(15_000).default(0).describe("Site elevation above sea level in ft for barometric pressure derate."),
    static_head_ft: z.number().finite().min(-100).max(500).describe("Static suction head in ft (+ flooded suction above pump centerline, - suction lift below centerline)."),
    surface_gauge_pressure_psi: z.number().finite().min(0).max(500).default(0).describe("Gauge pressure at the suction fluid surface / expansion tank in psig (0 for open vented sump)."),
    friction_loss_ft: z.number().finite().min(0).max(500).default(0).describe("Suction pipe, fitting, and strainer head loss in ft."),
    npshr_ft: z.number().finite().positive().max(500).optional().describe("Pump manufacturer's required NPSH (NPSHr) at design flow in ft."),
    safety_margin_ft: z.number().finite().min(0).max(100).default(2.0).describe("Required safety margin above NPSHr in ft (default 2.0 ft)."),
  })
  .strict();

export const hydronicPumpHeadInput = z
  .object({
    mark: trimmedText(120).optional().describe("Optional system or pump identifier (e.g. 'CHWP-1 Index Circuit')."),
    fluid_type: z.enum(HYDRONIC_FLUID_TYPES).default("water").describe("Circulating fluid type."),
    glycol_pct: z.number().finite().min(0).max(50).default(0).describe("Glycol concentration by weight in % (0 for water; >0..50 for glycol solutions)."),
    temp_f: z.number().finite().min(0).max(250).describe("Mean or supply fluid temperature in °F."),
    pipe_material: z.enum(HYDRONIC_PIPE_MATERIALS).optional().describe("Optional default pipe material for segments that omit pipe_material."),
    pump_flow_gpm: z.number().finite().positive().max(1_000_000).optional().describe("Optional total pump flow in GPM; defaults to the maximum segment flow along the index circuit."),
    static_head_ft: z.number().finite().min(0).max(5_000).default(0).describe("Open-loop static elevation lift in ft (0 for closed hydronic loops)."),
    safety_factor_pct: z.number().finite().min(0).max(50).default(0).describe("Explicit transparent TDH safety factor in % (default 0%)."),
    pump_efficiency: z.number().finite().gt(0).lte(1).default(0.75).describe("Pump hydraulic efficiency as a decimal in (0, 1] (default 0.75)."),
    motor_efficiency: z.number().finite().gt(0).lte(1).default(0.9).describe("Motor efficiency as a decimal in (0, 1] (default 0.90)."),
    max_velocity_fps: z.number().finite().positive().max(100).optional().describe("Optional global velocity limit override in ft/s (default ASHRAE Ch. 22: 4/6/8 fps by NPS)."),
    max_head_loss_ft_per_100ft: z.number().finite().positive().max(100).default(DEFAULT_MAX_FRICTION_FT_PER_100FT).describe("Design pipe friction gradient limit in ft/100 ft (default 4.0 ft/100 ft)."),
    suction: hydronicSuctionSchema.optional().describe("Optional pump suction parameters for atmospheric/elevation-adjusted NPSHa cavitation check."),
    segments: z.array(hydronicSegmentSchema).min(1).max(100).describe("Ordered pipe segments along the critical index circuit."),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.fluid_type === "water" && data.glycol_pct !== 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["glycol_pct"],
        message: "glycol_pct must be 0 when fluid_type is 'water'.",
      });
    }
    if (data.fluid_type !== "water" && data.glycol_pct <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["glycol_pct"],
        message: `glycol_pct must be greater than 0 for ${data.fluid_type} (use fluid_type: 'water' for pure water).`,
      });
    }

    const fluidCheck = resolveFluidProperties(data.fluid_type, data.glycol_pct, data.temp_f);
    if (!fluidCheck.ok) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["temp_f"],
        message: fluidCheck.reason,
      });
    }

    const seenIds = new Set<string>();
    for (let idx = 0; idx < data.segments.length; idx++) {
      const seg = data.segments[idx];
      if (!seg) continue;
      const normId = seg.id.toLowerCase();
      if (seenIds.has(normId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["segments", idx, "id"],
          message: `Duplicate segment id "${seg.id}". Segment ids must be unique.`,
        });
      }
      seenIds.add(normId);

      const hasFlow = seg.flow_gpm !== undefined;
      const hasLoad = seg.load_btuh !== undefined;
      const hasDt = seg.delta_t_f !== undefined;
      if (hasFlow && (hasLoad || hasDt)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["segments", idx, "flow_gpm"],
          message: `Segment "${seg.id}": provide either flow_gpm OR (load_btuh + delta_t_f), not both.`,
        });
      } else if (!hasFlow && (!hasLoad || !hasDt)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["segments", idx],
          message: `Segment "${seg.id}": provide flow_gpm, or provide both load_btuh and delta_t_f.`,
        });
      }

      if (seg.equipment_drop_ft !== undefined && seg.equipment_drop_psi !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["segments", idx, "equipment_drop_psi"],
          message: `Segment "${seg.id}": provide either equipment_drop_ft or equipment_drop_psi, not both.`,
        });
      }

      const mat = seg.pipe_material ?? data.pipe_material;
      if (!mat) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["segments", idx, "pipe_material"],
          message: `Segment "${seg.id}": pipe_material is required when top-level pipe_material is omitted.`,
        });
      } else {
        const geom = resolvePipeGeometry(mat, seg.nominal_size_in);
        if (!geom.ok) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["segments", idx, "nominal_size_in"],
            message: `Segment "${seg.id}": ${geom.reason}`,
          });
        }
      }
    }
  });

export type HydronicPumpHeadInput = z.output<typeof hydronicPumpHeadInput>;
export type HydronicPumpHeadRawInput = z.input<typeof hydronicPumpHeadInput>;

export interface SolvedFitting {
  readonly label: string;
  readonly count: number;
  readonly kEach: number;
  readonly kTotal: number;
  readonly basis: string;
}

export interface SolvedSegment {
  readonly id: string;
  readonly label: string;
  readonly flowGpm: number;
  readonly flowSource: "given_gpm" | "derived_from_load";
  readonly loadBtuh: number | null;
  readonly deltaTF: number | null;
  readonly lengthFt: number;
  readonly nominalSizeIn: number;
  readonly pipeMaterial: HydronicPipeMaterial;
  readonly pipeMaterialShort: string;
  readonly pipeMaterialStandard: string;
  readonly insideDiameterIn: number;
  readonly roughnessFt: number;
  readonly velocityFps: number;
  readonly velocityHeadFt: number;
  readonly reynoldsNumber: number;
  readonly flowRegime: "laminar" | "transitional" | "turbulent";
  readonly frictionFactor: number;
  readonly frictionMethod: "hagen_poiseuille" | "colebrook_white";
  readonly pipeHeadLossFt: number;
  readonly frictionFtPer100Ft: number;
  readonly totalK: number;
  readonly fittings: readonly SolvedFitting[];
  readonly fittingHeadLossFt: number;
  readonly equipmentHeadLossFt: number;
  readonly equipmentLabel: string | null;
  readonly totalHeadLossFt: number;
  readonly velocityLimitFps: number;
  readonly frictionLimitFtPer100Ft: number;
  readonly velocityPass: boolean;
  readonly frictionPass: boolean;
  readonly segmentPass: boolean;
}

export interface SolvedNpsh {
  readonly elevationFt: number;
  readonly atmosphericPressurePsia: number;
  readonly atmosphericHeadFt: number;
  readonly surfaceGaugePressurePsi: number;
  readonly surfaceGaugeHeadFt: number;
  readonly staticHeadFt: number;
  readonly frictionLossFt: number;
  readonly vaporPressurePsia: number;
  readonly vaporHeadFt: number;
  readonly npshaFt: number;
  readonly npshrFt: number | null;
  readonly safetyMarginFt: number;
  readonly requiredNpshWithMarginFt: number | null;
  readonly marginAboveNpshrFt: number | null;
  readonly pass: boolean;
}

export interface HydronicPumpHeadDetail {
  readonly mark: string | null;
  readonly fluid: FluidProperties;
  readonly segments: readonly SolvedSegment[];
  readonly pumpFlowGpm: number;
  readonly pumpFlowSource: "given" | "max_segment_flow";
  readonly totalPipeHeadFt: number;
  readonly totalFittingHeadFt: number;
  readonly totalEquipmentHeadFt: number;
  readonly staticHeadFt: number;
  readonly tdhCalculatedFt: number;
  readonly safetyFactorPct: number;
  readonly safetyHeadFt: number;
  readonly tdhDesignFt: number;
  readonly tdhDesignPsi: number;
  readonly pumpEfficiency: number;
  readonly motorEfficiency: number;
  readonly whp: number;
  readonly bhp: number;
  readonly motorInputKw: number;
  readonly recommendedMotorHp: number | null;
  readonly maxVelocityFps: number;
  readonly maxVelocitySegmentId: string;
  readonly maxVelocityUtilPct: number;
  readonly maxFrictionFtPer100Ft: number;
  readonly maxFrictionSegmentId: string;
  readonly maxFrictionUtilPct: number;
  readonly npsh: SolvedNpsh | null;
  readonly status: "PASS" | "FAIL";
}

/**
 * Darcy friction factor solver:
 * - Laminar (Re < 2300): exact Hagen–Poiseuille `f = 64 / Re`.
 * - Transitional / Turbulent (Re >= 2300): Colebrook–White fixed-point iteration
 *   seeded by Swamee–Jain (1976), converged to `|f_{n+1} - f_n| <= 1e-10`.
 */
export function solveDarcyFrictionFactor(
  reynolds: number,
  relativeRoughness: number,
): { readonly f: number; readonly regime: "laminar" | "transitional" | "turbulent"; readonly method: "hagen_poiseuille" | "colebrook_white"; readonly iterations: number } {
  if (reynolds < 2300) {
    return { f: 64 / reynolds, regime: "laminar", method: "hagen_poiseuille", iterations: 0 };
  }
  const regime = reynolds < 4000 ? "transitional" : "turbulent";
  const term1 = relativeRoughness / 3.7;
  // Swamee–Jain explicit initial approximation.
  const sjDenom = Math.log10(term1 + 5.74 / reynolds ** 0.9);
  let f = 0.25 / (sjDenom * sjDenom);
  let iterations = 0;
  for (let i = 1; i <= 50; i++) {
    iterations = i;
    const invSqrtF = -2 * Math.log10(term1 + 2.51 / (reynolds * Math.sqrt(f)));
    const nextF = 1 / (invSqrtF * invSqrtF);
    if (Math.abs(nextF - f) <= 1e-10) {
      f = nextF;
      break;
    }
    f = nextF;
  }
  return { f, regime, method: "colebrook_white", iterations };
}

/** Pure deterministic solver shared by `CALC_POINT` and `CALC_SHEET_POINT`. */
export function runHydronicPumpHead(input: HydronicPumpHeadInput): CalcOutput<HydronicPumpHeadDetail> {
  const fluidRes = resolveFluidProperties(input.fluid_type, input.glycol_pct, input.temp_f);
  if (!fluidRes.ok) {
    throw new Error(`[mech.hydronic_pump_head] ${fluidRes.reason}`);
  }
  const fluid = fluidRes.props;

  const solvedSegments: SolvedSegment[] = [];
  const issues: CalcIssue[] = [];
  const steps: CalcStep[] = [
    {
      label: "Fluid properties",
      detail: `${fluid.fluidType === "water" ? "Water" : `${fluid.glycolPct}% ${fluid.fluidType.replace("_", " ")}`} at ${fluid.tempF} °F: rho = ${round(fluid.densityLbFt3, 3)} lb/ft³ (SG = ${round(fluid.specificGravity, 4)}), mu = ${round(fluid.dynamicViscosityCp, 3)} cP (nu = ${fluid.kinematicViscosityFt2S.toExponential(3)} ft²/s), cp = ${round(fluid.specificHeatBtuLbF, 4)} Btu/(lb·°F), Pv = ${round(fluid.vaporPressurePsia, 4)} psia`,
      cite: [CITE_ASHRAE_FLUID],
    },
  ];

  let totalPipeHeadFt = 0;
  let totalFittingHeadFt = 0;
  let totalEquipmentHeadFt = 0;
  let maxSegmentFlowGpm = 0;

  let maxVelocityFps = 0;
  let maxVelocitySegmentId = input.segments[0]?.id ?? "";
  let maxVelocityUtilPct = 0;

  let maxFrictionFtPer100Ft = 0;
  let maxFrictionSegmentId = input.segments[0]?.id ?? "";
  let maxFrictionUtilPct = 0;

  for (const seg of input.segments) {
    const material = (seg.pipe_material ?? input.pipe_material) as HydronicPipeMaterial;
    const geom = resolvePipeGeometry(material, seg.nominal_size_in);
    if (!geom.ok) throw new Error(`[mech.hydronic_pump_head] Segment "${seg.id}": ${geom.reason}`);

    let flowGpm: number;
    let flowSource: "given_gpm" | "derived_from_load";
    if (seg.flow_gpm !== undefined) {
      flowGpm = seg.flow_gpm;
      flowSource = "given_gpm";
    } else {
      flowGpm = (seg.load_btuh as number) / (500 * fluid.specificGravity * fluid.specificHeatBtuLbF * (seg.delta_t_f as number));
      flowSource = "derived_from_load";
    }
    if (flowGpm > maxSegmentFlowGpm) maxSegmentFlowGpm = flowGpm;

    const dFt = geom.insideDiameterIn / 12;
    const areaFt2 = (Math.PI * dFt * dFt) / 4;
    const qCfs = flowGpm / GPM_PER_CFS;
    const velocityFps = qCfs / areaFt2;
    const velocityHeadFt = (velocityFps * velocityFps) / (2 * GRAVITY_FT_S2);
    const reynoldsNumber = (velocityFps * dFt) / fluid.kinematicViscosityFt2S;
    const { f, regime, method } = solveDarcyFrictionFactor(reynoldsNumber, geom.spec.roughnessFt / dFt);

    const pipeHeadLossFt = f * (seg.length_ft / dFt) * velocityHeadFt;
    const frictionFtPer100Ft = (pipeHeadLossFt / seg.length_ft) * 100;

    const solvedFittings: SolvedFitting[] = [];
    let totalK = 0;
    for (const fit of seg.fittings) {
      if ("label" in fit) {
        const kTotal = fit.k * fit.count;
        totalK += kTotal;
        solvedFittings.push({
          label: fit.label,
          count: fit.count,
          kEach: fit.k,
          kTotal,
          basis: `Custom K = ${fit.k}`,
        });
      } else {
        const std = standardFittingK(fit.type as HydronicStandardFittingType, seg.nominal_size_in, fit.beta);
        const kTotal = std.k * fit.count;
        totalK += kTotal;
        solvedFittings.push({
          label: std.label,
          count: fit.count,
          kEach: std.k,
          kTotal,
          basis: std.basis,
        });
      }
    }
    const fittingHeadLossFt = totalK * velocityHeadFt;
    const equipmentHeadLossFt =
      seg.equipment_drop_ft !== undefined
        ? seg.equipment_drop_ft
        : seg.equipment_drop_psi !== undefined
          ? (seg.equipment_drop_psi * 144) / fluid.densityLbFt3
          : 0;
    const totalHeadLossFt = pipeHeadLossFt + fittingHeadLossFt + equipmentHeadLossFt;

    const velocityLimitFps = seg.max_velocity_fps ?? input.max_velocity_fps ?? defaultMaxVelocityFps(seg.nominal_size_in);
    const frictionLimitFtPer100Ft = seg.max_head_loss_ft_per_100ft ?? input.max_head_loss_ft_per_100ft;
    const velocityPass = velocityFps <= velocityLimitFps + 1e-9;
    const frictionPass = frictionFtPer100Ft <= frictionLimitFtPer100Ft + 1e-9;
    const segmentPass = velocityPass && frictionPass;

    const velUtilPct = (velocityFps / velocityLimitFps) * 100;
    const fricUtilPct = (frictionFtPer100Ft / frictionLimitFtPer100Ft) * 100;
    if (velUtilPct > maxVelocityUtilPct) maxVelocityUtilPct = velUtilPct;
    if (fricUtilPct > maxFrictionUtilPct) maxFrictionUtilPct = fricUtilPct;

    if (velocityFps > maxVelocityFps) {
      maxVelocityFps = velocityFps;
      maxVelocitySegmentId = seg.id;
    }
    if (frictionFtPer100Ft > maxFrictionFtPer100Ft) {
      maxFrictionFtPer100Ft = frictionFtPer100Ft;
      maxFrictionSegmentId = seg.id;
    }

    totalPipeHeadFt += pipeHeadLossFt;
    totalFittingHeadFt += fittingHeadLossFt;
    totalEquipmentHeadFt += equipmentHeadLossFt;

    if (regime === "transitional") {
      issues.push({
        severity: "warning",
        message: `Segment ${seg.id} (${seg.label}) operates in transitional flow (Re = ${Math.round(reynoldsNumber)} in [2300, 4000]); Colebrook–White friction factor used conservatively.`,
        cite: [CITE_CRANE],
      });
    }
    if (!velocityPass) {
      issues.push({
        severity: "error",
        message: `Segment ${seg.id} (${seg.label}) velocity ${round(velocityFps, 2)} ft/s exceeds ${round(velocityLimitFps, 2)} ft/s limit for ${seg.nominal_size_in}" ${geom.spec.shortLabel}.`,
        cite: [CITE_ASHRAE_PIPE],
      });
    }
    if (!frictionPass) {
      issues.push({
        severity: "error",
        message: `Segment ${seg.id} (${seg.label}) friction rate ${round(frictionFtPer100Ft, 2)} ft/100 ft exceeds ${round(frictionLimitFtPer100Ft, 2)} ft/100 ft limit.`,
        cite: [CITE_ASHRAE_PIPE],
      });
    }

    steps.push({
      label: `Segment ${seg.id} (${seg.label})`,
      detail: `${round(flowGpm, 2)} GPM${flowSource === "derived_from_load" ? ` (from ${seg.load_btuh} Btu/h, dT ${seg.delta_t_f} °F)` : ""} in ${seg.length_ft} ft of ${seg.nominal_size_in}" ${geom.spec.shortLabel} (ID ${geom.insideDiameterIn}"): V = ${round(velocityFps, 2)} fps, Re = ${Math.round(reynoldsNumber)}, f = ${round(f, 5)}, pipe = ${round(pipeHeadLossFt, 2)} ft (${round(frictionFtPer100Ft, 2)} ft/100 ft), fittings (sum K = ${round(totalK, 2)}) = ${round(fittingHeadLossFt, 2)} ft, equip = ${round(equipmentHeadLossFt, 2)} ft -> total ${round(totalHeadLossFt, 2)} ft`,
      cite: [CITE_ASHRAE_PIPE, CITE_CRANE],
    });

    solvedSegments.push({
      id: seg.id,
      label: seg.label,
      flowGpm,
      flowSource,
      loadBtuh: seg.load_btuh ?? null,
      deltaTF: seg.delta_t_f ?? null,
      lengthFt: seg.length_ft,
      nominalSizeIn: seg.nominal_size_in,
      pipeMaterial: material,
      pipeMaterialShort: geom.spec.shortLabel,
      pipeMaterialStandard: geom.spec.standard,
      insideDiameterIn: geom.insideDiameterIn,
      roughnessFt: geom.spec.roughnessFt,
      velocityFps,
      velocityHeadFt,
      reynoldsNumber,
      flowRegime: regime,
      frictionFactor: f,
      frictionMethod: method,
      pipeHeadLossFt,
      frictionFtPer100Ft,
      totalK,
      fittings: solvedFittings,
      fittingHeadLossFt,
      equipmentHeadLossFt,
      equipmentLabel: seg.equipment_label ?? null,
      totalHeadLossFt,
      velocityLimitFps,
      frictionLimitFtPer100Ft,
      velocityPass,
      frictionPass,
      segmentPass,
    });
  }

  const pumpFlowGpm = input.pump_flow_gpm ?? maxSegmentFlowGpm;
  const pumpFlowSource: "given" | "max_segment_flow" = input.pump_flow_gpm !== undefined ? "given" : "max_segment_flow";

  const staticHeadFt = input.static_head_ft;
  const tdhCalculatedFt = totalPipeHeadFt + totalFittingHeadFt + totalEquipmentHeadFt + staticHeadFt;
  const safetyHeadFt = tdhCalculatedFt * (input.safety_factor_pct / 100);
  const tdhDesignFt = tdhCalculatedFt + safetyHeadFt;
  const tdhDesignPsi = (tdhDesignFt * fluid.densityLbFt3) / 144;

  const whp = (pumpFlowGpm * tdhDesignFt * fluid.specificGravity) / 3960;
  const bhp = whp / input.pump_efficiency;
  const motorInputKw = (bhp * 0.7457) / input.motor_efficiency;
  const recommendedMotorHp = nextNemaMotorHp(bhp);

  if (recommendedMotorHp === null) {
    issues.push({
      severity: "warning",
      message: `Calculated brake horsepower (${round(bhp, 2)} HP) exceeds the 500 HP standard NEMA table; confirm custom or medium-voltage motor selection.`,
      cite: [CITE_NEMA],
    });
  }

  steps.push({
    label: "System TDH and pump power",
    detail: `TDH_calc = ${round(totalPipeHeadFt, 2)} pipe + ${round(totalFittingHeadFt, 2)} fittings + ${round(totalEquipmentHeadFt, 2)} equip + ${round(staticHeadFt, 2)} static = ${round(tdhCalculatedFt, 2)} ft; safety (${input.safety_factor_pct}%) = +${round(safetyHeadFt, 2)} ft -> TDH_design = ${round(tdhDesignFt, 2)} ft (${round(tdhDesignPsi, 2)} psi). At ${round(pumpFlowGpm, 2)} GPM & SG ${round(fluid.specificGravity, 4)}: WHP = ${round(whp, 3)} hp, BHP = ${round(bhp, 3)} hp (eta_p=${input.pump_efficiency}), Motor = ${round(motorInputKw, 3)} kW (eta_m=${input.motor_efficiency}), next NEMA motor = ${recommendedMotorHp !== null ? `${recommendedMotorHp} HP` : ">500 HP"}`,
    cite: [CITE_PUMP, CITE_NEMA],
  });

  let npsh: SolvedNpsh | null = null;
  if (input.suction) {
    const s = input.suction;
    const patmPsia = atmosphericPressurePsia(s.elevation_ft);
    const hatmFt = (patmPsia * 144) / fluid.densityLbFt3;
    const hgaugeFt = (s.surface_gauge_pressure_psi * 144) / fluid.densityLbFt3;
    const npshaFt = hatmFt + hgaugeFt + s.static_head_ft - s.friction_loss_ft - fluid.vaporHeadFt;
    const requiredNpshWithMarginFt = s.npshr_ft !== undefined ? s.npshr_ft + s.safety_margin_ft : null;
    const marginAboveNpshrFt = s.npshr_ft !== undefined ? npshaFt - s.npshr_ft : null;
    const pass = requiredNpshWithMarginFt !== null ? npshaFt >= requiredNpshWithMarginFt - 1e-9 && npshaFt > 0 : npshaFt > 0;

    if (!pass) {
      const msg =
        requiredNpshWithMarginFt !== null
          ? `Cavitation risk: NPSHa ${round(npshaFt, 2)} ft is below required NPSHr + margin (${round(s.npshr_ft as number, 2)} + ${round(s.safety_margin_ft, 2)} = ${round(requiredNpshWithMarginFt, 2)} ft).`
          : `Cavitation risk: NPSHa ${round(npshaFt, 2)} ft is non-positive (fluid flashes at suction).`;
      issues.push({ severity: "error", message: msg, cite: [CITE_PUMP, CITE_ATMOS] });
    }

    steps.push({
      label: "Cavitation / NPSHa check",
      detail: `At ${s.elevation_ft} ft elevation (Patm = ${round(patmPsia, 3)} psia -> ${round(hatmFt, 2)} ft): NPSHa = ${round(hatmFt, 2)} atm${hgaugeFt > 0 ? ` + ${round(hgaugeFt, 2)} gauge` : ""} + (${round(s.static_head_ft, 2)}) static - ${round(s.friction_loss_ft, 2)} suction loss - ${round(fluid.vaporHeadFt, 2)} vapor = ${round(npshaFt, 2)} ft${s.npshr_ft !== undefined ? ` vs NPSHr ${s.npshr_ft} ft + ${s.safety_margin_ft} ft margin (${pass ? "PASS" : "FAIL"})` : ""}`,
      cite: [CITE_PUMP, CITE_ATMOS, CITE_ASHRAE_FLUID],
    });

    npsh = {
      elevationFt: s.elevation_ft,
      atmosphericPressurePsia: patmPsia,
      atmosphericHeadFt: hatmFt,
      surfaceGaugePressurePsi: s.surface_gauge_pressure_psi,
      surfaceGaugeHeadFt: hgaugeFt,
      staticHeadFt: s.static_head_ft,
      frictionLossFt: s.friction_loss_ft,
      vaporPressurePsia: fluid.vaporPressurePsia,
      vaporHeadFt: fluid.vaporHeadFt,
      npshaFt,
      npshrFt: s.npshr_ft ?? null,
      safetyMarginFt: s.safety_margin_ft,
      requiredNpshWithMarginFt,
      marginAboveNpshrFt,
      pass,
    };
  }

  const status: "PASS" | "FAIL" = issues.some((i) => i.severity === "error") ? "FAIL" : "PASS";

  const values: CalcValue[] = [
    { key: "fluid_sg", label: "Fluid specific gravity", value: round(fluid.specificGravity, 4), unit: "1", cite: [CITE_ASHRAE_FLUID] },
    { key: "fluid_density_lb_ft3", label: "Fluid density", value: round(fluid.densityLbFt3, 3), unit: "lb/ft3", cite: [CITE_ASHRAE_FLUID] },
    { key: "fluid_viscosity_cp", label: "Fluid dynamic viscosity (cP)", value: round(fluid.dynamicViscosityCp, 3), unit: null, cite: [CITE_ASHRAE_FLUID] },
    { key: "fluid_cp", label: "Fluid specific heat", value: round(fluid.specificHeatBtuLbF, 4), unit: "Btu/lb.degF", cite: [CITE_ASHRAE_FLUID] },
    { key: "pump_flow_gpm", label: "Pump design flow", value: round(pumpFlowGpm, 2), unit: "gpm", cite: [CITE_ASHRAE_PIPE] },
    { key: "pipe_head_loss_ft", label: "Straight pipe friction head", value: round(totalPipeHeadFt, 2), unit: "ft_wc", cite: [CITE_ASHRAE_PIPE, CITE_CRANE] },
    { key: "fitting_head_loss_ft", label: "Fitting minor loss head", value: round(totalFittingHeadFt, 2), unit: "ft_wc", cite: [CITE_CRANE] },
    { key: "equipment_head_loss_ft", label: "Equipment head loss", value: round(totalEquipmentHeadFt, 2), unit: "ft_wc", cite: [CITE_PUMP] },
    { key: "static_head_ft", label: "Open-loop static head", value: round(staticHeadFt, 2), unit: "ft_wc", cite: [CITE_PUMP] },
    { key: "tdh_calculated_ft", label: "Calculated index-circuit TDH", value: round(tdhCalculatedFt, 2), unit: "ft_wc", cite: [CITE_ASHRAE_PIPE, CITE_CRANE, CITE_PUMP] },
    { key: "tdh_design_ft", label: "Design pump TDH (with safety factor)", value: round(tdhDesignFt, 2), unit: "ft_wc", cite: [CITE_PUMP] },
    { key: "tdh_design_psi", label: "Design pump differential pressure", value: round(tdhDesignPsi, 2), unit: "psi", cite: [CITE_PUMP, CITE_ASHRAE_FLUID] },
    { key: "max_velocity_fps", label: "Peak pipe velocity", value: round(maxVelocityFps, 2), unit: "ft/s", cite: [CITE_ASHRAE_PIPE] },
    { key: "max_friction_ft_per_100ft", label: "Peak pipe friction rate", value: round(maxFrictionFtPer100Ft, 2), unit: "ft_wc/100ft", cite: [CITE_ASHRAE_PIPE, CITE_CRANE] },
    { key: "whp", label: "Hydraulic (water) horsepower", value: round(whp, 3), unit: "hp", cite: [CITE_PUMP] },
    { key: "bhp", label: "Brake horsepower", value: round(bhp, 3), unit: "hp", cite: [CITE_PUMP] },
    { key: "motor_input_kw", label: "Motor electrical input power", value: round(motorInputKw, 3), unit: "kW", cite: [CITE_PUMP] },
    { key: "recommended_motor_hp", label: "Next standard NEMA motor size", value: recommendedMotorHp, unit: "hp", cite: [CITE_NEMA] },
    ...(npsh
      ? [
          { key: "npsha_ft", label: "Net positive suction head available (NPSHa)", value: round(npsh.npshaFt, 2), unit: "ft_wc" as const, cite: [CITE_PUMP, CITE_ATMOS, CITE_ASHRAE_FLUID] },
          ...(npsh.marginAboveNpshrFt !== null
            ? [{ key: "npsh_margin_ft", label: "NPSH margin (NPSHa - NPSHr)", value: round(npsh.marginAboveNpshrFt, 2), unit: "ft_wc" as const, cite: [CITE_PUMP] }]
            : []),
        ]
      : []),
    { key: "status", label: "Design criteria check status", value: status, unit: null, cite: [CITE_ASHRAE_PIPE, CITE_PUMP] },
  ];

  const detail: HydronicPumpHeadDetail = {
    mark: input.mark ?? null,
    fluid,
    segments: solvedSegments,
    pumpFlowGpm,
    pumpFlowSource,
    totalPipeHeadFt,
    totalFittingHeadFt,
    totalEquipmentHeadFt,
    staticHeadFt,
    tdhCalculatedFt,
    safetyFactorPct: input.safety_factor_pct,
    safetyHeadFt,
    tdhDesignFt,
    tdhDesignPsi,
    pumpEfficiency: input.pump_efficiency,
    motorEfficiency: input.motor_efficiency,
    whp,
    bhp,
    motorInputKw,
    recommendedMotorHp,
    maxVelocityFps,
    maxVelocitySegmentId,
    maxVelocityUtilPct,
    maxFrictionFtPer100Ft,
    maxFrictionSegmentId,
    maxFrictionUtilPct,
    npsh,
    status,
  };

  return { values, steps, issues, detail };
}

export const hydronicPumpHeadCalc = defineCalc({
  id: HYDRONIC_PUMP_HEAD_CALC_ID,
  version: HYDRONIC_PUMP_HEAD_VERSION,
  domain: "mechanical",
  title: "Hydronic pipe sizing, pump head (TDH), BHP & NPSHa (ASHRAE / Crane TP-410)",
  summary:
    "Closed-loop and open-loop hydronic index-circuit sizing and pump selection: water or propylene/ethylene glycol properties (0–50%), Darcy–Weisbach friction via Colebrook–White (Swamee–Jain seed), Crane TP-410 fitting minor losses, equipment pressure drops, transparent TDH safety factor, WHP/BHP/kW, next NEMA motor HP, and elevation-adjusted NPSHa cavitation verification.",
  codeFamily: null,
  needsModel: false,
  input: hydronicPumpHeadInput,
  example: {
    mark: "CHWP-1 Index Circuit",
    fluid_type: "water",
    glycol_pct: 0,
    temp_f: 44,
    pipe_material: "steel_sch40",
    pump_efficiency: 0.75,
    motor_efficiency: 0.9,
    safety_factor_pct: 10,
    segments: [
      {
        id: "S1",
        label: "Chiller plant supply & return main",
        flow_gpm: 120,
        length_ft: 160,
        nominal_size_in: 3,
        fittings: [
          { type: "elbow_90_lr", count: 4 },
          { type: "gate_valve", count: 2 },
          { type: "swing_check_valve", count: 1 },
          { type: "y_strainer", count: 1 },
        ],
        equipment_drop_ft: 14,
        equipment_label: "Chiller evaporator",
      },
      {
        id: "S2",
        label: "AHU-1 index branch",
        load_btuh: 180_000,
        delta_t_f: 12,
        length_ft: 120,
        nominal_size_in: 2,
        pipe_material: "copper_type_l",
        fittings: [
          { type: "tee_branch", count: 2 },
          { type: "elbow_90_std", count: 4 },
          { type: "ball_valve", count: 2 },
          { type: "balancing_valve", count: 1 },
        ],
        equipment_drop_ft: 18,
        equipment_label: "AHU-1 cooling coil + control valve",
      },
    ],
  },
  references: HYDRONIC_PUMP_HEAD_REFERENCES,
  run: (input) => runHydronicPumpHead(input),
});
