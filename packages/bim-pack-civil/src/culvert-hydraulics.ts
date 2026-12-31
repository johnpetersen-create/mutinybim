// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput, type CalcReferenceCase } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import type { CivilCitation } from "./citations";
import { boxPartialFlow, circularPartialFlow, GRAVITY_FPS2 } from "./hec22";

/**
 * FHWA HDS-5 (3rd Edition, Publication No. FHWA-HIF-12-026) Highway Culvert
 * Hydraulics:
 * - Circular (concrete / CMP / HDPE) and rectangular reinforced-concrete box
 *   culverts, single or multi-barrel (`Q_b = Q / N`).
 * - Inlet control (Appendix A, Eqs. A.1, A.2, A.3) with Table A.1 entrance
 *   coefficients (K, M, c, Y, ke, form) and HY-8 linear transition across
 *   3.5 < Q_b / (A * D^0.5) < 4.0.
 * - Outlet control (Chapter 3, full-flow energy balance) with entrance loss
 *   He = ke * hv, Manning friction loss Hf = (29 * n^2 * L / R^1.33) * hv
 *   (Eq. 3.4b, US customary), exit loss Ho = 1.0 * hv, and tailwater control
 *   ho = max(TW_depth, min(D, (dc + D) / 2)).
 * - Governing headwater HW = max(HW_i, HW_o), HW/D ratio check, roadway
 *   overtopping & freeboard check, normal depth dn, outlet depth & velocity,
 *   and scour protection warning.
 */

export const CULVERT_HYDRAULICS_CALC_ID = "civil.culvert_hydraulics" as const;
export const CULVERT_HYDRAULICS_VERSION = "1.0.0" as const;

export const DEFAULT_MAX_HW_TO_D = 1.2;
export const DEFAULT_MIN_ROADWAY_FREEBOARD_FT = 1.0;
export const DEFAULT_MAX_OUTLET_VELOCITY_FPS = 10.0;

/** Inlet-control transition band bounds for discharge factor Q_b / (A * D^0.5) (US customary). */
export const INLET_UNSUBMERGED_LIMIT = 3.5;
export const INLET_SUBMERGED_LIMIT = 4.0;

export const HDS5_INLET_CONTROL_CITATION: CivilCitation = {
  source: "method",
  code: "FHWA HDS-5, Hydraulic Design of Highway Culverts",
  edition: "3rd ed. (FHWA-HIF-12-026, 2012)",
  clause: "Appendix A, Table A.1 & Eqs. A.1–A.3",
  detail:
    "Inlet control headwater equations (Form 1 unsubmerged Eq. A.1, Form 2 unsubmerged Eq. A.2, submerged Eq. A.3) with linear transition across 3.5 < Q/(A·D^0.5) < 4.0",
  text: "FHWA HDS-5 (3rd Ed., FHWA-HIF-12-026) Appendix A inlet control equations and Table A.1 coefficients",
};

export const HDS5_OUTLET_CONTROL_CITATION: CivilCitation = {
  source: "method",
  code: "FHWA HDS-5, Hydraulic Design of Highway Culverts",
  edition: "3rd ed. (FHWA-HIF-12-026, 2012)",
  clause: "Chapter 3, Eqs. 3.4b & 3.6–3.9, Table C.2",
  detail:
    "Full-flow outlet control energy balance H = (ke + 29·n²·L/R^1.33 + 1.0)·(V²/2g), ho = max(TW, (dc + D)/2), HW_o,elev = inv_out + ho + H",
  text: "FHWA HDS-5 (3rd Ed., FHWA-HIF-12-026) Chapter 3 outlet control energy balance and entrance loss coefficients",
};

export const HDS5_DESIGN_CRITERIA_CITATION: CivilCitation = {
  source: "design_criteria",
  code: "FHWA HDS-5 / HEC-14 Culvert Design Criteria",
  edition: "3rd ed. (2012)",
  clause: "Allowable HW/D, roadway freeboard, and outlet scour velocity",
  detail:
    "Project/DOT criteria: allowable HW/D (default 1.2), roadway overtopping and minimum freeboard (default 1.0 ft), and outlet scour warning threshold (default 10.0 ft/s, evaluate HEC-14 riprap apron when exceeded)",
  text: "Culvert HW/D, roadway freeboard, and outlet scour velocity design criteria (FHWA HDS-5 / HEC-14)",
};

export type CulvertShape = "circular" | "box";
export type CulvertMaterial = "concrete" | "cmp" | "hdpe";
export type CulvertControlRegime = "inlet" | "outlet";
export type CulvertInletFlowState = "unsubmerged" | "transition" | "submerged";

export const CULVERT_MATERIAL_MANNING_N: Readonly<Record<CulvertMaterial, number>> = {
  concrete: 0.012,
  cmp: 0.024,
  hdpe: 0.012,
};

export interface CulvertEntranceCoeffs {
  readonly id: CulvertEntranceType;
  readonly shape: CulvertShape;
  readonly label: string;
  readonly defaultMaterial: CulvertMaterial;
  readonly form: 1 | 2;
  readonly K: number;
  readonly M: number;
  readonly c: number;
  readonly Y: number;
  readonly ke: number;
  /** Slope factor Ks in Appendix A: -0.5 for standard entrances, +0.7 for mitered-to-slope CMP. */
  readonly slopeFactor: number;
}

export const CULVERT_ENTRANCE_TYPES = [
  "concrete_square_edge_headwall",
  "concrete_groove_end_headwall",
  "concrete_groove_end_projecting",
  "cmp_headwall",
  "cmp_mitered_to_slope",
  "cmp_projecting",
  "box_wingwall_30_to_75",
  "box_wingwall_90_headwall",
  "box_wingwall_parallel",
] as const;

export type CulvertEntranceType = (typeof CULVERT_ENTRANCE_TYPES)[number];

/** Exact FHWA HDS-5 (3rd Ed.) Appendix A Table A.1 & Table C.2 coefficients. */
export const CULVERT_ENTRANCE_TABLE: Readonly<Record<CulvertEntranceType, CulvertEntranceCoeffs>> = {
  concrete_square_edge_headwall: {
    id: "concrete_square_edge_headwall",
    shape: "circular",
    label: "Circular concrete pipe, square edge with headwall",
    defaultMaterial: "concrete",
    form: 1,
    K: 0.0098,
    M: 2.0,
    c: 0.0398,
    Y: 0.67,
    ke: 0.5,
    slopeFactor: -0.5,
  },
  concrete_groove_end_headwall: {
    id: "concrete_groove_end_headwall",
    shape: "circular",
    label: "Circular concrete pipe, groove end with headwall",
    defaultMaterial: "concrete",
    form: 1,
    K: 0.0018,
    M: 2.0,
    c: 0.0292,
    Y: 0.74,
    ke: 0.2,
    slopeFactor: -0.5,
  },
  concrete_groove_end_projecting: {
    id: "concrete_groove_end_projecting",
    shape: "circular",
    label: "Circular concrete pipe, groove end projecting",
    defaultMaterial: "concrete",
    form: 1,
    K: 0.0045,
    M: 2.0,
    c: 0.0317,
    Y: 0.69,
    ke: 0.2,
    slopeFactor: -0.5,
  },
  cmp_headwall: {
    id: "cmp_headwall",
    shape: "circular",
    label: "Circular CMP, headwall",
    defaultMaterial: "cmp",
    form: 1,
    K: 0.0078,
    M: 2.0,
    c: 0.0379,
    Y: 0.69,
    ke: 0.5,
    slopeFactor: -0.5,
  },
  cmp_mitered_to_slope: {
    id: "cmp_mitered_to_slope",
    shape: "circular",
    label: "Circular CMP, mitered to conform to slope",
    defaultMaterial: "cmp",
    form: 1,
    K: 0.021,
    M: 1.33,
    c: 0.0463,
    Y: 0.75,
    ke: 0.7,
    slopeFactor: 0.7,
  },
  cmp_projecting: {
    id: "cmp_projecting",
    shape: "circular",
    label: "Circular CMP, projecting from fill",
    defaultMaterial: "cmp",
    form: 1,
    K: 0.034,
    M: 1.5,
    c: 0.0553,
    Y: 0.54,
    ke: 0.9,
    slopeFactor: -0.5,
  },
  // FHWA HDS-5 Table A.1, Chart 8 (Rectangular Concrete Box Culverts): all three
  // standard wingwall flare configurations use Unsubmerged Equation Form 1.
  box_wingwall_30_to_75: {
    id: "box_wingwall_30_to_75",
    shape: "box",
    label: "Reinforced concrete box, 30-75 deg wingwall flares",
    defaultMaterial: "concrete",
    form: 1,
    K: 0.026,
    M: 1.0,
    c: 0.0347,
    Y: 0.81,
    ke: 0.4,
    slopeFactor: -0.5,
  },
  box_wingwall_90_headwall: {
    id: "box_wingwall_90_headwall",
    shape: "box",
    label: "Reinforced concrete box, 90 deg headwall",
    defaultMaterial: "concrete",
    form: 1,
    K: 0.061,
    M: 0.75,
    c: 0.04,
    Y: 0.8,
    ke: 0.5,
    slopeFactor: -0.5,
  },
  box_wingwall_parallel: {
    id: "box_wingwall_parallel",
    shape: "box",
    label: "Reinforced concrete box, parallel wingwalls (0 deg)",
    defaultMaterial: "concrete",
    form: 1,
    K: 0.061,
    M: 0.75,
    c: 0.0423,
    Y: 0.82,
    ke: 0.7,
    slopeFactor: -0.5,
  },
};

export const culvertHydraulicsInput = z
  .object({
    shape: z.enum(["circular", "box"]),
    /** Number of identical parallel barrels (default 1; Q_b = flow_cfs / barrels). */
    barrels: z.number().int().positive().max(20).optional(),
    /** Circular culvert inside diameter in inches (required for circular). */
    diameter_in: z.number().finite().positive().optional(),
    /** Box culvert inside span (width B) in feet (required for box). */
    span_ft: z.number().finite().positive().optional(),
    /** Box culvert inside rise (height D) in feet (required for box). */
    rise_ft: z.number().finite().positive().optional(),
    entrance_type: z.enum(CULVERT_ENTRANCE_TYPES),
    /** Total design discharge Q across all barrels (cfs). */
    flow_cfs: z.number().finite().positive(),
    /** Barrel length L (ft). */
    length_ft: z.number().finite().positive(),
    /** Upstream (inlet) barrel invert elevation (ft). */
    inlet_invert_ft: z.number().finite(),
    /** Downstream (outlet) barrel invert elevation (ft). */
    outlet_invert_ft: z.number().finite(),
    /** Tailwater depth above outlet invert (ft, default 0). */
    tailwater_depth_ft: z.number().finite().nonnegative().optional(),
    /** Roadway crest / low-point elevation above culvert for overtopping and freeboard checks (ft). */
    roadway_crest_elev_ft: z.number().finite(),
    /** Optional barrel material for default Manning's n (concrete 0.012, cmp 0.024, hdpe 0.012). */
    material: z.enum(["concrete", "cmp", "hdpe"]).optional(),
    /** Optional explicit Manning's n (overrides material / entrance default). */
    manning_n: z.number().finite().positive().optional(),
    /** Optional provenance note when specifying manning_n explicitly. */
    manning_n_source: z.string().trim().min(1).max(200).optional(),
    /** Maximum allowable headwater-to-rise ratio HW/D (default 1.2). */
    max_hw_to_d: z.number().finite().positive().optional(),
    /** Minimum required roadway freeboard below roadway_crest_elev_ft (ft, default 1.0). */
    min_freeboard_ft: z.number().finite().nonnegative().optional(),
    /** Outlet velocity scour warning threshold (ft/s, default 10.0). */
    max_outlet_velocity_fps: z.number().finite().positive().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.shape === "circular") {
      if (v.diameter_in === undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["diameter_in"], message: "circular culvert requires diameter_in" });
      }
      if (v.span_ft !== undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["span_ft"], message: "circular culvert does not take span_ft" });
      }
      if (v.rise_ft !== undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["rise_ft"], message: "circular culvert does not take rise_ft" });
      }
    } else {
      if (v.span_ft === undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["span_ft"], message: "box culvert requires span_ft" });
      }
      if (v.rise_ft === undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["rise_ft"], message: "box culvert requires rise_ft" });
      }
      if (v.diameter_in !== undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["diameter_in"], message: "box culvert does not take diameter_in" });
      }
    }
    const entrance = CULVERT_ENTRANCE_TABLE[v.entrance_type];
    if (entrance.shape !== v.shape) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["entrance_type"],
        message: `entrance_type "${v.entrance_type}" is for ${entrance.shape} culverts, not ${v.shape}`,
      });
    }
    if (v.roadway_crest_elev_ft < v.inlet_invert_ft) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["roadway_crest_elev_ft"],
        message: `roadway_crest_elev_ft (${v.roadway_crest_elev_ft} ft) cannot be below inlet_invert_ft (${v.inlet_invert_ft} ft)`,
      });
    }
  });

export type CulvertHydraulicsInput = z.output<typeof culvertHydraulicsInput>;

export interface CulvertHydraulicsDetail {
  readonly shape: CulvertShape;
  readonly barrels: number;
  readonly diameterIn: number | null;
  readonly spanFt: number | null;
  readonly riseFt: number;
  readonly barrelAreaFt2: number;
  readonly barrelPerimeterFt: number;
  readonly barrelHydraulicRadiusFt: number;
  readonly entranceType: CulvertEntranceType;
  readonly entranceLabel: string;
  readonly entranceCoeffs: CulvertEntranceCoeffs;
  readonly lengthFt: number;
  readonly inletInvertFt: number;
  readonly outletInvertFt: number;
  readonly barrelSlopeFtPerFt: number;
  readonly slopeKind: "positive" | "zero" | "adverse";
  readonly manningN: number;
  readonly manningNBasis: string;
  readonly totalFlowCfs: number;
  readonly barrelFlowCfs: number;
  readonly tailwaterDepthFt: number;
  readonly tailwaterElevFt: number;
  readonly roadwayCrestElevFt: number;
  readonly dischargeFactor: number;
  readonly criticalDepthFt: number;
  readonly criticalAreaFt2: number;
  readonly criticalVelocityFps: number;
  readonly criticalEnergyHcFt: number;
  readonly inletFlowState: CulvertInletFlowState;
  readonly inletHwToD: number;
  readonly inletHwDepthFt: number;
  readonly inletHwElevFt: number;
  readonly fullVelocityFps: number;
  readonly velocityHeadFt: number;
  readonly entranceLossHeFt: number;
  readonly frictionLossHfFt: number;
  readonly exitLossHoFt: number;
  readonly totalHeadLossHFt: number;
  readonly outletControlDepthHoFt: number;
  readonly outletHwDepthFt: number;
  readonly outletHwElevFt: number;
  readonly outletHwToD: number;
  readonly controlRegime: CulvertControlRegime;
  readonly hwDepthFt: number;
  readonly hwElevFt: number;
  readonly hwToD: number;
  readonly maxHwToD: number;
  readonly hwToDPass: boolean;
  readonly freeboardFt: number;
  readonly minFreeboardFt: number;
  readonly overtopped: boolean;
  readonly freeboardPass: boolean;
  readonly normalDepthFt: number | null;
  readonly fullCapacityCfs: number | null;
  readonly outletDepthFt: number;
  readonly outletAreaFt2: number;
  readonly outletVelocityFps: number;
  readonly maxOutletVelocityFps: number;
  readonly scourWarning: boolean;
  readonly passes: boolean;
}

/** Wetted cross-sectional area (ft^2) of a circular pipe at depth `depthFt`. */
function circularWettedAreaFt2(diameterFt: number, depthFt: number): number {
  if (depthFt <= 0) return 0;
  if (depthFt >= diameterFt) return (Math.PI * diameterFt * diameterFt) / 4;
  const cosHalf = Math.max(-1, Math.min(1, 1 - (2 * depthFt) / diameterFt));
  const theta = 2 * Math.acos(cosHalf);
  return ((diameterFt * diameterFt) / 8) * (theta - Math.sin(theta));
}

/** Exact critical depth dc, critical area Ac, critical velocity Vc, and critical energy Hc = dc + Vc^2/(2g). */
function solveCriticalFlow(
  shape: CulvertShape,
  spanOrDiamFt: number,
  riseFt: number,
  barrelFlowCfs: number,
): {
  readonly criticalDepthFt: number;
  readonly criticalAreaFt2: number;
  readonly criticalVelocityFps: number;
  readonly criticalEnergyHcFt: number;
} {
  if (shape === "box") {
    const dcRaw = Math.cbrt((barrelFlowCfs * barrelFlowCfs) / (GRAVITY_FPS2 * spanOrDiamFt * spanOrDiamFt));
    const criticalDepthFt = Math.min(riseFt, dcRaw);
    const criticalAreaFt2 = spanOrDiamFt * criticalDepthFt;
    const criticalVelocityFps = barrelFlowCfs / criticalAreaFt2;
    const criticalEnergyHcFt = criticalDepthFt + (criticalVelocityFps * criticalVelocityFps) / (2 * GRAVITY_FPS2);
    return { criticalDepthFt, criticalAreaFt2, criticalVelocityFps, criticalEnergyHcFt };
  }

  // Circular critical depth via bisection on Q^2 * T / (g * A^3) = 1.
  const pf = circularPartialFlow(spanOrDiamFt, 0.01, 0.012, barrelFlowCfs);
  const criticalDepthFt = pf.criticalDepthFt;
  const criticalAreaFt2 = circularWettedAreaFt2(spanOrDiamFt, criticalDepthFt);
  const criticalVelocityFps = barrelFlowCfs / criticalAreaFt2;
  const criticalEnergyHcFt = criticalDepthFt + (criticalVelocityFps * criticalVelocityFps) / (2 * GRAVITY_FPS2);
  return { criticalDepthFt, criticalAreaFt2, criticalVelocityFps, criticalEnergyHcFt };
}

function inletUnsubmergedHwToD(
  coeffs: CulvertEntranceCoeffs,
  shape: CulvertShape,
  spanOrDiamFt: number,
  riseFt: number,
  barrelAreaFt2: number,
  slopeFtPerFt: number,
  x: number,
): number {
  if (coeffs.form === 2) {
    return coeffs.K * Math.pow(x, coeffs.M);
  }
  const qAtX = x * barrelAreaFt2 * Math.sqrt(riseFt);
  const crit = solveCriticalFlow(shape, spanOrDiamFt, riseFt, qAtX);
  return crit.criticalEnergyHcFt / riseFt + coeffs.K * Math.pow(x, coeffs.M) + coeffs.slopeFactor * slopeFtPerFt;
}

function inletSubmergedHwToD(coeffs: CulvertEntranceCoeffs, slopeFtPerFt: number, x: number): number {
  return coeffs.c * x * x + coeffs.Y + coeffs.slopeFactor * slopeFtPerFt;
}

/** Pure FHWA HDS-5 culvert hydraulics solver shared by `CALC_POINT` and `CALC_SHEET_POINT`. */
export function solveCulvertHydraulics(input: CulvertHydraulicsInput): CulvertHydraulicsDetail {
  const barrels = input.barrels ?? 1;
  const entranceCoeffs = CULVERT_ENTRANCE_TABLE[input.entrance_type];
  const tailwaterDepthFt = input.tailwater_depth_ft ?? 0;
  const maxHwToD = input.max_hw_to_d ?? DEFAULT_MAX_HW_TO_D;
  const minFreeboardFt = input.min_freeboard_ft ?? DEFAULT_MIN_ROADWAY_FREEBOARD_FT;
  const maxOutletVelocityFps = input.max_outlet_velocity_fps ?? DEFAULT_MAX_OUTLET_VELOCITY_FPS;

  const material: CulvertMaterial = input.material ?? entranceCoeffs.defaultMaterial;
  const manningN = input.manning_n ?? CULVERT_MATERIAL_MANNING_N[material];
  const manningNBasis =
    input.manning_n !== undefined
      ? input.manning_n_source
        ? `User-specified (${input.manning_n_source})`
        : "User-specified Manning's n"
      : input.material !== undefined
        ? `Default for ${material.toUpperCase()} barrel`
        : `Default for ${entranceCoeffs.defaultMaterial.toUpperCase()} (${entranceCoeffs.id})`;

  const diameterIn = input.shape === "circular" ? (input.diameter_in as number) : null;
  const spanFt = input.shape === "box" ? (input.span_ft as number) : null;
  const riseFt = input.shape === "circular" ? (diameterIn as number) / 12 : (input.rise_ft as number);
  const spanOrDiamFt = input.shape === "circular" ? riseFt : (spanFt as number);

  const barrelAreaFt2 =
    input.shape === "circular" ? (Math.PI * riseFt * riseFt) / 4 : (spanFt as number) * riseFt;
  const barrelPerimeterFt =
    input.shape === "circular" ? Math.PI * riseFt : 2 * ((spanFt as number) + riseFt);
  const barrelHydraulicRadiusFt = barrelAreaFt2 / barrelPerimeterFt;

  const barrelSlopeFtPerFt = (input.inlet_invert_ft - input.outlet_invert_ft) / input.length_ft;
  const slopeKind: CulvertHydraulicsDetail["slopeKind"] =
    barrelSlopeFtPerFt > 0 ? "positive" : barrelSlopeFtPerFt < 0 ? "adverse" : "zero";

  const totalFlowCfs = input.flow_cfs;
  const barrelFlowCfs = totalFlowCfs / barrels;
  const dischargeFactor = barrelFlowCfs / (barrelAreaFt2 * Math.sqrt(riseFt));

  // Critical depth & specific energy at the actual barrel discharge.
  const crit = solveCriticalFlow(input.shape, spanOrDiamFt, riseFt, barrelFlowCfs);

  // 1. Inlet Control (FHWA HDS-5 Appendix A, Eqs. A.1–A.3 + HY-8 linear transition).
  let inletFlowState: CulvertInletFlowState;
  let rawInletHwToD: number;
  if (dischargeFactor <= INLET_UNSUBMERGED_LIMIT) {
    inletFlowState = "unsubmerged";
    rawInletHwToD = inletUnsubmergedHwToD(
      entranceCoeffs,
      input.shape,
      spanOrDiamFt,
      riseFt,
      barrelAreaFt2,
      barrelSlopeFtPerFt,
      dischargeFactor,
    );
  } else if (dischargeFactor >= INLET_SUBMERGED_LIMIT) {
    inletFlowState = "submerged";
    rawInletHwToD = inletSubmergedHwToD(entranceCoeffs, barrelSlopeFtPerFt, dischargeFactor);
  } else {
    inletFlowState = "transition";
    const t = (dischargeFactor - INLET_UNSUBMERGED_LIMIT) / (INLET_SUBMERGED_LIMIT - INLET_UNSUBMERGED_LIMIT);
    const hwLow = inletUnsubmergedHwToD(
      entranceCoeffs,
      input.shape,
      spanOrDiamFt,
      riseFt,
      barrelAreaFt2,
      barrelSlopeFtPerFt,
      INLET_UNSUBMERGED_LIMIT,
    );
    const hwHigh = inletSubmergedHwToD(entranceCoeffs, barrelSlopeFtPerFt, INLET_SUBMERGED_LIMIT);
    rawInletHwToD = (1 - t) * hwLow + t * hwHigh;
  }

  const inletHwToD = Math.max(0, rawInletHwToD);
  const inletHwDepthFt = inletHwToD * riseFt;
  const inletHwElevFt = input.inlet_invert_ft + inletHwDepthFt;

  // 2. Outlet Control (FHWA HDS-5 Chapter 3, Full-Flow Energy Balance).
  const fullVelocityFps = barrelFlowCfs / barrelAreaFt2;
  const velocityHeadFt = (fullVelocityFps * fullVelocityFps) / (2 * GRAVITY_FPS2);
  const entranceLossHeFt = entranceCoeffs.ke * velocityHeadFt;
  // FHWA HDS-5 Eq. 3.4b (US customary units): Hf = (29 * n^2 * L / R^1.33) * (V^2 / 2g).
  const frictionLossHfFt =
    ((29 * manningN * manningN * input.length_ft) / Math.pow(barrelHydraulicRadiusFt, 1.33)) * velocityHeadFt;
  const exitLossHoFt = 1.0 * velocityHeadFt;
  const totalHeadLossHFt = entranceLossHeFt + frictionLossHfFt + exitLossHoFt;

  // ho = max(TW_depth, min(D, (dc + D) / 2)) — preserves submerged TW > D.
  const freeOutletControlDepthFt = Math.min(riseFt, 0.5 * (crit.criticalDepthFt + riseFt));
  const outletControlDepthHoFt = Math.max(tailwaterDepthFt, freeOutletControlDepthFt);
  const tailwaterElevFt = input.outlet_invert_ft + tailwaterDepthFt;
  const outletHwElevFt = input.outlet_invert_ft + outletControlDepthHoFt + totalHeadLossHFt;
  const outletHwDepthFt = outletHwElevFt - input.inlet_invert_ft;
  const outletHwToD = outletHwDepthFt / riseFt;

  // 3. Governing Control Regime.
  const controlRegime: CulvertControlRegime = outletHwDepthFt > inletHwDepthFt ? "outlet" : "inlet";
  const hwDepthFt = controlRegime === "outlet" ? outletHwDepthFt : inletHwDepthFt;
  const hwElevFt = controlRegime === "outlet" ? outletHwElevFt : inletHwElevFt;
  const hwToD = hwDepthFt / riseFt;
  const hwToDPass = hwToD <= maxHwToD;

  // 4. Roadway Overtopping & Freeboard.
  const freeboardFt = input.roadway_crest_elev_ft - hwElevFt;
  const overtopped = hwElevFt > input.roadway_crest_elev_ft;
  const freeboardPass = !overtopped && freeboardFt >= minFreeboardFt;

  // 5. Normal Depth & Outlet Velocity.
  let normalDepthFt: number | null = null;
  let fullCapacityCfs: number | null = null;
  if (barrelSlopeFtPerFt > 0) {
    const pf =
      input.shape === "circular"
        ? circularPartialFlow(riseFt, barrelSlopeFtPerFt, manningN, barrelFlowCfs)
        : boxPartialFlow(spanFt as number, riseFt, barrelSlopeFtPerFt, manningN, barrelFlowCfs);
    normalDepthFt = pf.normalDepthFt;
    fullCapacityCfs = pf.fullCapacityCfs;
  }

  let outletDepthFt: number;
  if (controlRegime === "outlet") {
    outletDepthFt = riseFt;
  } else {
    const effectiveNormalDepthFt = normalDepthFt ?? riseFt;
    outletDepthFt = Math.min(riseFt, Math.max(effectiveNormalDepthFt, crit.criticalDepthFt, tailwaterDepthFt));
  }

  const outletAreaFt2 =
    input.shape === "circular"
      ? circularWettedAreaFt2(riseFt, outletDepthFt)
      : (spanFt as number) * outletDepthFt;
  const outletVelocityFps = barrelFlowCfs / outletAreaFt2;
  const scourWarning = outletVelocityFps > maxOutletVelocityFps;
  const passes = hwToDPass && freeboardPass;

  return {
    shape: input.shape,
    barrels,
    diameterIn,
    spanFt,
    riseFt,
    barrelAreaFt2,
    barrelPerimeterFt,
    barrelHydraulicRadiusFt,
    entranceType: input.entrance_type,
    entranceLabel: entranceCoeffs.label,
    entranceCoeffs,
    lengthFt: input.length_ft,
    inletInvertFt: input.inlet_invert_ft,
    outletInvertFt: input.outlet_invert_ft,
    barrelSlopeFtPerFt,
    slopeKind,
    manningN,
    manningNBasis,
    totalFlowCfs,
    barrelFlowCfs,
    tailwaterDepthFt,
    tailwaterElevFt,
    roadwayCrestElevFt: input.roadway_crest_elev_ft,
    dischargeFactor,
    criticalDepthFt: crit.criticalDepthFt,
    criticalAreaFt2: crit.criticalAreaFt2,
    criticalVelocityFps: crit.criticalVelocityFps,
    criticalEnergyHcFt: crit.criticalEnergyHcFt,
    inletFlowState,
    inletHwToD,
    inletHwDepthFt,
    inletHwElevFt,
    fullVelocityFps,
    velocityHeadFt,
    entranceLossHeFt,
    frictionLossHfFt,
    exitLossHoFt,
    totalHeadLossHFt,
    outletControlDepthHoFt,
    outletHwDepthFt,
    outletHwElevFt,
    outletHwToD,
    controlRegime,
    hwDepthFt,
    hwElevFt,
    hwToD,
    maxHwToD,
    hwToDPass,
    freeboardFt,
    minFreeboardFt,
    overtopped,
    freeboardPass,
    normalDepthFt,
    fullCapacityCfs,
    outletDepthFt,
    outletAreaFt2,
    outletVelocityFps,
    maxOutletVelocityFps,
    scourWarning,
    passes,
  };
}

export function runCulvertHydraulics(input: CulvertHydraulicsInput): CalcOutput<CulvertHydraulicsDetail> {
  const d = solveCulvertHydraulics(input);
  const allCites = [HDS5_INLET_CONTROL_CITATION, HDS5_OUTLET_CONTROL_CITATION, HDS5_DESIGN_CRITERIA_CITATION];
  const issues: CalcOutput<CulvertHydraulicsDetail>["issues"][number][] = [];

  if (d.slopeKind !== "positive") {
    issues.push({
      severity: "warning",
      message: `Barrel slope S0 = ${(d.barrelSlopeFtPerFt * 100).toFixed(2)}% is ${d.slopeKind}; open-channel normal depth is not defined and culvert relies on headwater/tailwater energy gradient`,
      cite: [HDS5_OUTLET_CONTROL_CITATION],
    });
  }
  if (!d.hwToDPass) {
    issues.push({
      severity: "error",
      message: `Governing HW/D = ${d.hwToD.toFixed(3)} exceeds allowable max_hw_to_d = ${d.maxHwToD.toFixed(2)}`,
      cite: [HDS5_DESIGN_CRITERIA_CITATION],
    });
  }
  if (d.overtopped) {
    issues.push({
      severity: "error",
      message: `Roadway overtopped: headwater elevation ${d.hwElevFt.toFixed(2)} ft exceeds roadway crest ${d.roadwayCrestElevFt.toFixed(2)} ft by ${Math.abs(d.freeboardFt).toFixed(2)} ft`,
      cite: [HDS5_DESIGN_CRITERIA_CITATION],
    });
  } else if (!d.freeboardPass) {
    issues.push({
      severity: "error",
      message: `Roadway freeboard ${d.freeboardFt.toFixed(2)} ft is below required minimum ${d.minFreeboardFt.toFixed(2)} ft`,
      cite: [HDS5_DESIGN_CRITERIA_CITATION],
    });
  }
  if (d.scourWarning) {
    issues.push({
      severity: "warning",
      message: `Outlet velocity ${d.outletVelocityFps.toFixed(2)} ft/s exceeds ${d.maxOutletVelocityFps.toFixed(1)} ft/s scour threshold; provide outlet scour protection / FHWA HEC-14 riprap apron`,
      cite: [HDS5_DESIGN_CRITERIA_CITATION],
    });
  }

  const sizeDesc =
    d.shape === "circular"
      ? `${d.barrels}x ${d.diameterIn} in circular`
      : `${d.barrels}x ${d.spanFt} ft x ${d.riseFt} ft box`;

  return {
    values: [
      { key: "control_regime", label: "Governing control regime", value: d.controlRegime, unit: null, cite: [HDS5_INLET_CONTROL_CITATION, HDS5_OUTLET_CONTROL_CITATION] },
      { key: "hw_depth_ft", label: "Governing headwater depth HW", value: d.hwDepthFt, unit: "ft", cite: [HDS5_INLET_CONTROL_CITATION, HDS5_OUTLET_CONTROL_CITATION] },
      { key: "hw_elev_ft", label: "Governing headwater elevation", value: d.hwElevFt, unit: "ft", cite: [HDS5_INLET_CONTROL_CITATION, HDS5_OUTLET_CONTROL_CITATION] },
      { key: "hw_to_d", label: "Governing headwater ratio HW/D", value: d.hwToD, unit: "1", cite: [HDS5_INLET_CONTROL_CITATION, HDS5_OUTLET_CONTROL_CITATION, HDS5_DESIGN_CRITERIA_CITATION] },
      { key: "inlet_hw_ft", label: "Inlet control headwater HW_i", value: d.inletHwDepthFt, unit: "ft", cite: [HDS5_INLET_CONTROL_CITATION] },
      { key: "outlet_hw_ft", label: "Outlet control headwater HW_o", value: d.outletHwDepthFt, unit: "ft", cite: [HDS5_OUTLET_CONTROL_CITATION] },
      { key: "head_loss_ft", label: "Outlet control total head loss H", value: d.totalHeadLossHFt, unit: "ft", cite: [HDS5_OUTLET_CONTROL_CITATION] },
      { key: "critical_depth_ft", label: "Critical depth dc", value: d.criticalDepthFt, unit: "ft", cite: [HDS5_INLET_CONTROL_CITATION] },
      { key: "normal_depth_ft", label: "Normal depth dn", value: d.normalDepthFt, unit: "ft", cite: [HDS5_OUTLET_CONTROL_CITATION] },
      { key: "freeboard_ft", label: "Roadway freeboard", value: d.freeboardFt, unit: "ft", cite: [HDS5_DESIGN_CRITERIA_CITATION] },
      { key: "overtopped", label: "Roadway overtopped", value: d.overtopped, unit: null, cite: [HDS5_DESIGN_CRITERIA_CITATION] },
      { key: "outlet_depth_ft", label: "Outlet flow depth d_out", value: d.outletDepthFt, unit: "ft", cite: [HDS5_OUTLET_CONTROL_CITATION] },
      { key: "outlet_velocity_fps", label: "Outlet velocity V_out", value: d.outletVelocityFps, unit: "ft/s", cite: [HDS5_OUTLET_CONTROL_CITATION, HDS5_DESIGN_CRITERIA_CITATION] },
      { key: "barrel_flow_cfs", label: "Discharge per barrel Q_b", value: d.barrelFlowCfs, unit: "cfs", cite: [HDS5_INLET_CONTROL_CITATION] },
      { key: "barrel_slope", label: "Barrel slope S0", value: d.barrelSlopeFtPerFt, unit: "1", cite: [HDS5_OUTLET_CONTROL_CITATION] },
      { key: "manning_n", label: "Manning roughness n", value: d.manningN, unit: null, cite: [HDS5_OUTLET_CONTROL_CITATION] },
      { key: "passes", label: "Meets HW/D and roadway freeboard limits", value: d.passes, unit: null, cite: allCites },
    ],
    steps: [
      {
        label: "Geometry & barrel flow",
        detail: `${sizeDesc}, L = ${d.lengthFt.toFixed(1)} ft, S0 = ${(d.barrelSlopeFtPerFt * 100).toFixed(3)}%, A = ${d.barrelAreaFt2.toFixed(3)} ft², R = ${d.barrelHydraulicRadiusFt.toFixed(3)} ft, n = ${d.manningN} (${d.manningNBasis}), Q_b = ${d.barrelFlowCfs.toFixed(2)} cfs, Q_b/(A·D^0.5) = ${d.dischargeFactor.toFixed(3)}.`,
        cite: [HDS5_INLET_CONTROL_CITATION, HDS5_OUTLET_CONTROL_CITATION],
      },
      {
        label: "Inlet control (HDS-5 Appendix A)",
        detail: `${d.entranceLabel} (Form ${d.entranceCoeffs.form}, K=${d.entranceCoeffs.K}, M=${d.entranceCoeffs.M}, c=${d.entranceCoeffs.c}, Y=${d.entranceCoeffs.Y}, Ks=${d.entranceCoeffs.slopeFactor}): ${d.inletFlowState} regime, dc = ${d.criticalDepthFt.toFixed(3)} ft, Hc = ${d.criticalEnergyHcFt.toFixed(3)} ft -> HW_i/D = ${d.inletHwToD.toFixed(3)}, HW_i = ${d.inletHwDepthFt.toFixed(3)} ft (Elev ${d.inletHwElevFt.toFixed(2)} ft).`,
        cite: [HDS5_INLET_CONTROL_CITATION],
      },
      {
        label: "Outlet control (HDS-5 Chapter 3)",
        detail: `V_full = ${d.fullVelocityFps.toFixed(2)} ft/s, hv = ${d.velocityHeadFt.toFixed(3)} ft, He = ${d.entranceLossHeFt.toFixed(3)} ft (ke=${d.entranceCoeffs.ke}), Hf = ${d.frictionLossHfFt.toFixed(3)} ft, Ho = ${d.exitLossHoFt.toFixed(3)} ft -> H = ${d.totalHeadLossHFt.toFixed(3)} ft, ho = ${d.outletControlDepthHoFt.toFixed(3)} ft -> HW_o = ${d.outletHwDepthFt.toFixed(3)} ft (Elev ${d.outletHwElevFt.toFixed(2)} ft).`,
        cite: [HDS5_OUTLET_CONTROL_CITATION],
      },
      {
        label: "Governing headwater, freeboard & outlet velocity",
        detail: `Governing ${d.controlRegime} control: HW = ${d.hwDepthFt.toFixed(3)} ft (Elev ${d.hwElevFt.toFixed(2)} ft), HW/D = ${d.hwToD.toFixed(3)} (limit ${d.maxHwToD.toFixed(2)}, ${d.hwToDPass ? "PASS" : "FAIL"}), freeboard = ${d.freeboardFt.toFixed(2)} ft (min ${d.minFreeboardFt.toFixed(2)} ft, ${d.overtopped ? "OVERTOPPED" : d.freeboardPass ? "PASS" : "FAIL"}), d_out = ${d.outletDepthFt.toFixed(3)} ft -> V_out = ${d.outletVelocityFps.toFixed(2)} ft/s${d.scourWarning ? " (scour warning)" : ""}.`,
        cite: allCites,
      },
    ],
    issues,
    detail: d,
  };
}

export const CULVERT_HYDRAULICS_EXAMPLE: z.input<typeof culvertHydraulicsInput> = {
  shape: "circular",
  barrels: 1,
  diameter_in: 36,
  entrance_type: "concrete_square_edge_headwall",
  flow_cfs: 35,
  length_ft: 80,
  inlet_invert_ft: 100.0,
  outlet_invert_ft: 98.4,
  tailwater_depth_ft: 1.5,
  roadway_crest_elev_ft: 106.0,
  max_hw_to_d: 1.2,
};

export function createCulvertHydraulicsCalc(references: readonly CalcReferenceCase[]) {
  return defineCalc({
    id: CULVERT_HYDRAULICS_CALC_ID,
    version: CULVERT_HYDRAULICS_VERSION,
    domain: "civil",
    title: "Highway culvert hydraulics (FHWA HDS-5)",
    summary:
      "FHWA HDS-5 (3rd Ed.) circular and box culvert inlet-control (Appendix A) and outlet-control (Chapter 3) headwater, governing control regime, HW/D ratio, roadway overtopping/freeboard, and outlet velocity check.",
    codeFamily: null,
    needsModel: false,
    input: culvertHydraulicsInput,
    example: CULVERT_HYDRAULICS_EXAMPLE,
    references,
    run: (input) => runCulvertHydraulics(input),
  });
}
