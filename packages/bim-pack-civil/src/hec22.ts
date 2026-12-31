import { asElementId, DEFAULT_UNIT_SYSTEM, lengthText, unitSystemOf, type UnitSystem } from "@permitzip/bim-kernel";
import {
  defineCalc,
  END_INVERT_KEY,
  querySurfaceElevation,
  START_INVERT_KEY,
  type BimElement,
  type CalcOutput,
  type ModelState,
  type ProfileSeries,
  type RuleContext,
  type RuleDef,
  type Table2DColumn,
} from "@permitzip/bim-pack/runtime";
import { qty, to, type Quantity } from "@permitzip/bim-units";
import { z } from "zod";
import { MANNING_EQUATION, type CivilCitation } from "./citations";
import { siteRainfall, type RainfallDepth } from "./design-storm";
import {
  DEFAULT_IDF_CURVES,
  DEFAULT_MIN_INLET_TIME_MIN,
  FT2_PER_ACRE,
  IDF_CURVES_CITATION,
  lookupIdfIntensity,
  returnPeriodIssue,
  MANNING_KU_US,
} from "./hydrology";
import { CIVIL_CLASS, CIVIL_PACK_ID, CIVIL_PARAM } from "./ids";
import { manningNFor } from "./manning";
import { solveStormNetwork, type StormNetworkResult, type StormOptions } from "./network";
import { finishedGradingSurfaces } from "./surfaces";

/**
 * FHWA HEC-22 (4th Edition) Storm Drain Hydraulics:
 * - Partial-flow circular pipe and rectangular box culvert normal depth (dn),
 *   critical depth (dc), velocity, velocity head, Froude number, and friction
 *   slope (including pressurized/surcharged conduits where Q > Q_full).
 * - Multi-branch Rational + IDF network hydrology with downstream pipe travel
 *   time accumulation and governing (max) Tc at every junction.
 * - Upstream backwater HGL / EGL marching from outfall tailwater through pipes
 *   and access holes (friction loss Sf·L + HEC-22 junction/bend/benching/
 *   expansion/contraction losses Ea).
 * - Ready-to-plot `ProfileSeries` generator for station-elevation profile views.
 * - Standalone `civil.hec22_hgl` calc and 3 WeakMap-cached hydraulic lint rules.
 */

/** Standard gravitational acceleration in ft/s² (9.80665 m/s² / 0.3048 m/ft). */
export const GRAVITY_FPS2 = 9.80665 / 0.3048;

/** Exact conversion from ac·in/h to cfs (`43560 / (12 * 3600) = 121 / 120 ≈ 1.0083333`). */
export const AC_IN_HR_TO_CFS = FT2_PER_ACRE / (12 * 3600);

/** Millimetres per international foot. */
const MM_PER_FT = 304.8;

/** Default minimum freeboard below rim / top-of-casting (ft). */
export const DEFAULT_MIN_FREEBOARD_FT = 0.5;
/** Default minimum self-cleansing velocity in storm drains (ft/s). */
export const DEFAULT_MIN_VELOCITY_FPS = 2.0;
/** Default maximum non-scouring velocity in storm drains (ft/s). */
export const DEFAULT_MAX_VELOCITY_FPS = 10.0;

/** Central angle (rad) where circular Manning discharge reaches its open-channel maximum (d/D ≈ 0.938). */
const CIRCULAR_MAX_Q_THETA = 5.2781071378;

export const HEC22_HYDRAULICS_CITATION: CivilCitation = {
  source: "method",
  code: "FHWA HEC-22, Urban Drainage Design Manual",
  edition: "4th ed.",
  clause: "Chapter 7, Storm Drain Energy & Hydraulic Grade Lines",
  detail: "Backwater HGL/EGL marching upstream from outfall tailwater using Manning friction slope Sf·L and access-hole energy loss coefficients (Ko, benching, deflection, transition)",
  text: "FHWA HEC-22 4th Ed. Chapter 7 backwater HGL/EGL and access-hole energy loss method",
};

export const HEC22_VELOCITY_CRITERION: CivilCitation = {
  source: "design_criteria",
  code: "FHWA HEC-22, Urban Drainage Design Manual",
  edition: "4th ed.",
  clause: "Storm drain velocity limits",
  detail: "Minimum self-cleansing velocity 2.0 ft/s (typical 2–3 ft/s) and maximum pipe scour velocity 10.0 ft/s (default civil pack criteria)",
  text: "Storm drain velocity bounds 2.0–10.0 ft/s, FHWA HEC-22 4th Ed.",
};

export const HEC22_FREEBOARD_CRITERION: CivilCitation = {
  source: "design_criteria",
  code: "FHWA HEC-22, Urban Drainage Design Manual",
  edition: "4th ed.",
  clause: "Hydraulic grade line clearance below rim",
  detail: "HGL must remain below the structure rim / top-of-casting with positive freeboard (default 0.5 ft clearance)",
  text: "HGL freeboard clearance below rim (default 0.5 ft), FHWA HEC-22 4th Ed.",
};

export interface PartialFlowResult {
  readonly shape: "circular" | "box";
  readonly flowCfs: number;
  readonly normalDepthFt: number;
  readonly criticalDepthFt: number;
  readonly areaFt2: number;
  readonly wettedPerimeterFt: number;
  readonly hydraulicRadiusFt: number;
  readonly topWidthFt: number;
  readonly velocityFps: number;
  readonly velocityHeadFt: number;
  readonly froudeNumber: number;
  readonly frictionSlopeFtPerFt: number;
  readonly fullCapacityCfs: number;
  readonly fullVelocityFps: number;
  /** Depth ratio dn / D (or dn / H for box culverts). */
  readonly depthRatio: number;
  /** True when Q > Q_full or slope <= 0 (pressurized / surcharged full-conduit flow). */
  readonly surcharged: boolean;
}

function circularGeomFromTheta(diameterFt: number, theta: number): {
  depthFt: number;
  areaFt2: number;
  perimeterFt: number;
  hydraulicRadiusFt: number;
  topWidthFt: number;
} {
  const depthFt = (diameterFt / 2) * (1 - Math.cos(theta / 2));
  const areaFt2 = ((diameterFt * diameterFt) / 8) * (theta - Math.sin(theta));
  const perimeterFt = (diameterFt / 2) * theta;
  const hydraulicRadiusFt = perimeterFt > 0 ? areaFt2 / perimeterFt : 0;
  const topWidthFt = diameterFt * Math.sin(theta / 2);
  return { depthFt, areaFt2, perimeterFt, hydraulicRadiusFt, topWidthFt };
}

/**
 * Partial-flow (and surcharged full-flow) hydraulics for a circular conduit.
 * Solves normal depth `dn` by bisection on Manning's partial-flow central-angle
 * equation and critical depth `dc` by bisection on `Q²·T / (g·A³) = 1`.
 * When `flowCfs > Q_full` or `slopeFtPerFt <= 0`, evaluates pressurized full-pipe
 * velocity and pressurized Manning friction slope `Sf`.
 */
export function circularPartialFlow(
  diameterFt: number,
  slopeFtPerFt: number,
  manningN: number,
  flowCfs: number,
): PartialFlowResult {
  if (!Number.isFinite(diameterFt) || diameterFt <= 0) {
    throw new RangeError(`[civil/hec22] pipe diameter (ft) must be positive, not ${diameterFt}`);
  }
  if (!Number.isFinite(manningN) || manningN <= 0) {
    throw new RangeError(`[civil/hec22] Manning's n must be positive, not ${manningN}`);
  }
  if (!Number.isFinite(flowCfs) || flowCfs < 0) {
    throw new RangeError(`[civil/hec22] flow (cfs) must be non-negative, not ${flowCfs}`);
  }
  if (!Number.isFinite(slopeFtPerFt)) {
    throw new RangeError(`[civil/hec22] slope (ft/ft) must be finite, not ${slopeFtPerFt}`);
  }

  const fullAreaFt2 = (Math.PI * diameterFt * diameterFt) / 4;
  const fullPerimeterFt = Math.PI * diameterFt;
  const fullHydraulicRadiusFt = diameterFt / 4;
  const positiveSlope = Math.max(0, slopeFtPerFt);
  const fullVelocityFps =
    positiveSlope > 0
      ? (MANNING_KU_US / manningN) * Math.pow(fullHydraulicRadiusFt, 2 / 3) * Math.sqrt(positiveSlope)
      : 0;
  const fullCapacityCfs = fullVelocityFps * fullAreaFt2;

  if (flowCfs === 0) {
    return {
      shape: "circular",
      flowCfs: 0,
      normalDepthFt: 0,
      criticalDepthFt: 0,
      areaFt2: 0,
      wettedPerimeterFt: 0,
      hydraulicRadiusFt: 0,
      topWidthFt: 0,
      velocityFps: 0,
      velocityHeadFt: 0,
      froudeNumber: 0,
      frictionSlopeFtPerFt: 0,
      fullCapacityCfs,
      fullVelocityFps,
      depthRatio: 0,
      surcharged: false,
    };
  }

  // Critical depth dc: Q²·T / (g·A³) = 1. Strictly decreasing in theta on (0, 2π).
  let dcLo = 1e-7;
  let dcHi = 2 * Math.PI - 1e-7;
  const fCrit = (theta: number): number => {
    const g = circularGeomFromTheta(diameterFt, theta);
    if (g.areaFt2 <= 0) return Number.POSITIVE_INFINITY;
    return (flowCfs * flowCfs * g.topWidthFt) / (GRAVITY_FPS2 * g.areaFt2 * g.areaFt2 * g.areaFt2) - 1;
  };
  let criticalDepthFt: number;
  if (fCrit(dcHi) > 0) {
    criticalDepthFt = diameterFt;
  } else {
    for (let i = 0; i < 80; i++) {
      const mid = 0.5 * (dcLo + dcHi);
      if (fCrit(mid) > 0) dcLo = mid;
      else dcHi = mid;
    }
    criticalDepthFt = Math.min(diameterFt, circularGeomFromTheta(diameterFt, 0.5 * (dcLo + dcHi)).depthFt);
  }

  // Surcharged / pressurized full-pipe flow when Q > Q_full or adverse/zero slope.
  if (positiveSlope <= 0 || flowCfs >= fullCapacityCfs) {
    const velocityFps = flowCfs / fullAreaFt2;
    const velocityHeadFt = (velocityFps * velocityFps) / (2 * GRAVITY_FPS2);
    const conveyance = (MANNING_KU_US / manningN) * fullAreaFt2 * Math.pow(fullHydraulicRadiusFt, 2 / 3);
    const frictionSlopeFtPerFt = Math.pow(flowCfs / conveyance, 2);
    const froudeNumber = velocityFps / Math.sqrt(GRAVITY_FPS2 * diameterFt);
    return {
      shape: "circular",
      flowCfs,
      normalDepthFt: diameterFt,
      criticalDepthFt,
      areaFt2: fullAreaFt2,
      wettedPerimeterFt: fullPerimeterFt,
      hydraulicRadiusFt: fullHydraulicRadiusFt,
      topWidthFt: 0,
      velocityFps,
      velocityHeadFt,
      froudeNumber,
      frictionSlopeFtPerFt,
      fullCapacityCfs,
      fullVelocityFps,
      depthRatio: 1,
      surcharged: flowCfs > fullCapacityCfs || positiveSlope <= 0,
    };
  }

  // Open-channel partial flow: Q(theta) is strictly increasing on (0, CIRCULAR_MAX_Q_THETA).
  let lo = 1e-8;
  let hi = CIRCULAR_MAX_Q_THETA;
  const sqrtS = Math.sqrt(positiveSlope);
  for (let i = 0; i < 80; i++) {
    const mid = 0.5 * (lo + hi);
    const g = circularGeomFromTheta(diameterFt, mid);
    const qMid = (MANNING_KU_US / manningN) * g.areaFt2 * Math.pow(g.hydraulicRadiusFt, 2 / 3) * sqrtS;
    if (qMid < flowCfs) lo = mid;
    else hi = mid;
  }
  const g = circularGeomFromTheta(diameterFt, 0.5 * (lo + hi));
  const velocityFps = flowCfs / g.areaFt2;
  const velocityHeadFt = (velocityFps * velocityFps) / (2 * GRAVITY_FPS2);
  const hydraulicDepthFt = g.topWidthFt > 0 ? g.areaFt2 / g.topWidthFt : diameterFt;
  const froudeNumber = velocityFps / Math.sqrt(GRAVITY_FPS2 * hydraulicDepthFt);
  const conveyance = (MANNING_KU_US / manningN) * g.areaFt2 * Math.pow(g.hydraulicRadiusFt, 2 / 3);
  const frictionSlopeFtPerFt = Math.pow(flowCfs / conveyance, 2);

  return {
    shape: "circular",
    flowCfs,
    normalDepthFt: g.depthFt,
    criticalDepthFt,
    areaFt2: g.areaFt2,
    wettedPerimeterFt: g.perimeterFt,
    hydraulicRadiusFt: g.hydraulicRadiusFt,
    topWidthFt: g.topWidthFt,
    velocityFps,
    velocityHeadFt,
    froudeNumber,
    frictionSlopeFtPerFt,
    fullCapacityCfs,
    fullVelocityFps,
    depthRatio: g.depthFt / diameterFt,
    surcharged: false,
  };
}

/**
 * Partial-flow (and surcharged full-flow) hydraulics for a rectangular box culvert.
 * Normal depth `dn` is solved by bisection on Manning's equation for an open
 * rectangular cross-section; critical depth uses the exact rectangular formula
 * `dc = min(H, (Q² / (g·B²))^(1/3))`.
 */
export function boxPartialFlow(
  widthFt: number,
  heightFt: number,
  slopeFtPerFt: number,
  manningN: number,
  flowCfs: number,
): PartialFlowResult {
  if (!Number.isFinite(widthFt) || widthFt <= 0) {
    throw new RangeError(`[civil/hec22] box width (ft) must be positive, not ${widthFt}`);
  }
  if (!Number.isFinite(heightFt) || heightFt <= 0) {
    throw new RangeError(`[civil/hec22] box height (ft) must be positive, not ${heightFt}`);
  }
  if (!Number.isFinite(manningN) || manningN <= 0) {
    throw new RangeError(`[civil/hec22] Manning's n must be positive, not ${manningN}`);
  }
  if (!Number.isFinite(flowCfs) || flowCfs < 0) {
    throw new RangeError(`[civil/hec22] flow (cfs) must be non-negative, not ${flowCfs}`);
  }
  if (!Number.isFinite(slopeFtPerFt)) {
    throw new RangeError(`[civil/hec22] slope (ft/ft) must be finite, not ${slopeFtPerFt}`);
  }

  const fullAreaFt2 = widthFt * heightFt;
  const fullPerimeterFt = 2 * (widthFt + heightFt);
  const fullHydraulicRadiusFt = fullAreaFt2 / fullPerimeterFt;
  const positiveSlope = Math.max(0, slopeFtPerFt);
  const fullVelocityFps =
    positiveSlope > 0
      ? (MANNING_KU_US / manningN) * Math.pow(fullHydraulicRadiusFt, 2 / 3) * Math.sqrt(positiveSlope)
      : 0;
  const fullCapacityCfs = fullVelocityFps * fullAreaFt2;

  if (flowCfs === 0) {
    return {
      shape: "box",
      flowCfs: 0,
      normalDepthFt: 0,
      criticalDepthFt: 0,
      areaFt2: 0,
      wettedPerimeterFt: 0,
      hydraulicRadiusFt: 0,
      topWidthFt: widthFt,
      velocityFps: 0,
      velocityHeadFt: 0,
      froudeNumber: 0,
      frictionSlopeFtPerFt: 0,
      fullCapacityCfs,
      fullVelocityFps,
      depthRatio: 0,
      surcharged: false,
    };
  }

  const criticalDepthFt = Math.min(heightFt, Math.cbrt((flowCfs * flowCfs) / (GRAVITY_FPS2 * widthFt * widthFt)));

  if (positiveSlope <= 0 || flowCfs >= fullCapacityCfs) {
    const velocityFps = flowCfs / fullAreaFt2;
    const velocityHeadFt = (velocityFps * velocityFps) / (2 * GRAVITY_FPS2);
    const conveyance = (MANNING_KU_US / manningN) * fullAreaFt2 * Math.pow(fullHydraulicRadiusFt, 2 / 3);
    const frictionSlopeFtPerFt = Math.pow(flowCfs / conveyance, 2);
    const froudeNumber = velocityFps / Math.sqrt(GRAVITY_FPS2 * heightFt);
    return {
      shape: "box",
      flowCfs,
      normalDepthFt: heightFt,
      criticalDepthFt,
      areaFt2: fullAreaFt2,
      wettedPerimeterFt: fullPerimeterFt,
      hydraulicRadiusFt: fullHydraulicRadiusFt,
      topWidthFt: 0,
      velocityFps,
      velocityHeadFt,
      froudeNumber,
      frictionSlopeFtPerFt,
      fullCapacityCfs,
      fullVelocityFps,
      depthRatio: 1,
      surcharged: flowCfs > fullCapacityCfs || positiveSlope <= 0,
    };
  }

  let lo = 1e-8 * heightFt;
  let hi = heightFt;
  const sqrtS = Math.sqrt(positiveSlope);
  for (let i = 0; i < 80; i++) {
    const mid = 0.5 * (lo + hi);
    const area = widthFt * mid;
    const perim = widthFt + 2 * mid;
    const r = area / perim;
    const qMid = (MANNING_KU_US / manningN) * area * Math.pow(r, 2 / 3) * sqrtS;
    if (qMid < flowCfs) lo = mid;
    else hi = mid;
  }

  const normalDepthFt = 0.5 * (lo + hi);
  const areaFt2 = widthFt * normalDepthFt;
  const wettedPerimeterFt = widthFt + 2 * normalDepthFt;
  const hydraulicRadiusFt = areaFt2 / wettedPerimeterFt;
  const velocityFps = flowCfs / areaFt2;
  const velocityHeadFt = (velocityFps * velocityFps) / (2 * GRAVITY_FPS2);
  const froudeNumber = velocityFps / Math.sqrt(GRAVITY_FPS2 * normalDepthFt);
  const conveyance = (MANNING_KU_US / manningN) * areaFt2 * Math.pow(hydraulicRadiusFt, 2 / 3);
  const frictionSlopeFtPerFt = Math.pow(flowCfs / conveyance, 2);

  return {
    shape: "box",
    flowCfs,
    normalDepthFt,
    criticalDepthFt,
    areaFt2,
    wettedPerimeterFt,
    hydraulicRadiusFt,
    topWidthFt: widthFt,
    velocityFps,
    velocityHeadFt,
    froudeNumber,
    frictionSlopeFtPerFt,
    fullCapacityCfs,
    fullVelocityFps,
    depthRatio: normalDepthFt / heightFt,
    surcharged: false,
  };
}

// ---------------------------------------------------------------------------
// HEC-22 access-hole / junction energy loss
// ---------------------------------------------------------------------------

export type AccessHoleBenching = "flat" | "depressed" | "half" | "full";

const BENCHING_FACTOR: Readonly<Record<AccessHoleBenching, number>> = {
  flat: 1.0,
  depressed: 1.0,
  half: 0.95,
  full: 0.75,
};

export interface StructureLossInput {
  readonly hasInflowPipe: boolean;
  /** Deflection angle between incoming and outgoing pipe centerlines (degrees, 0 = straight, 90 = right angle). */
  readonly deflectionDeg: number;
  /** Access-hole interior diameter (ft); default 4.0 ft (48 in. manhole). */
  readonly accessHoleDiamFt?: number;
  /** Outgoing pipe diameter (ft). */
  readonly outDiamFt: number;
  /** Outgoing pipe velocity head V_o²/(2g) (ft). */
  readonly outVelHeadFt: number;
  /** Incoming pipe velocity head V_i²/(2g) (ft), when present. */
  readonly inVelHeadFt?: number;
  /** Ratio of dominant incoming flow to outgoing flow (Qi / Qo), 0..1. */
  readonly inflowRatio?: number;
  readonly benching?: AccessHoleBenching;
}

/**
 * Computes FHWA HEC-22 access-hole / junction energy loss `Ea` (ft) combining
 * initial head-loss coefficient `Ko`, deflection angle, benching factor `CB`,
 * relative flow correction `CQ`, and expansion/contraction transition loss.
 * Terminal inlets (no incoming storm pipes) use a square-edged entrance loss `Ke = 0.5`.
 */
export function hec22StructureLossFt(input: StructureLossInput): { readonly kEff: number; readonly eaFt: number } {
  if (input.outVelHeadFt <= 0) return { kEff: 0, eaFt: 0 };
  if (!input.hasInflowPipe) {
    const kEntrance = 0.5;
    return { kEff: kEntrance, eaFt: kEntrance * input.outVelHeadFt };
  }

  const benching = input.benching ?? "half";
  const bFt = Math.max(input.accessHoleDiamFt ?? 4.0, input.outDiamFt);
  const bOverD = bFt / Math.max(input.outDiamFt, 0.25);
  const clampedDefl = Math.max(0, Math.min(90, Math.abs(input.deflectionDeg)));
  const sinDefl = Math.sin((clampedDefl * Math.PI) / 180);

  // HEC-22 Ko: straight-through (defl=0) -> 0.1*(b/Do); 90-deg bend -> 1.4*(b/Do)^0.15
  const ko = 0.1 * bOverD * (1 - sinDefl) + 1.4 * Math.pow(bOverD, 0.15) * sinDefl;
  const cb = BENCHING_FACTOR[benching];
  const qiOverQo = Math.max(0, Math.min(1, input.inflowRatio ?? 1));
  const cqRaw = qiOverQo < 0.999 ? (1 - 2 * sinDefl) * Math.pow(1 - qiOverQo, 0.75) + 1 : 1;
  const cq = Math.max(0.5, Math.min(2.0, cqRaw));
  const kEff = Math.max(0.1, Math.min(3.0, ko * cb * cq));

  const inVh = input.inVelHeadFt ?? input.outVelHeadFt;
  // Expansion (velocity drops, Ke = 0.2) or contraction (velocity rises, Kc = 0.1) transition loss.
  const transitionLoss = inVh > input.outVelHeadFt ? 0.2 * (inVh - input.outVelHeadFt) : 0.1 * (input.outVelHeadFt - inVh);
  const eaFt = kEff * input.outVelHeadFt + transitionLoss;
  return { kEff, eaFt };
}

// ---------------------------------------------------------------------------
// Full Storm Network HEC-22 Hydraulics Solver
// ---------------------------------------------------------------------------

type Elements = Readonly<Record<string, BimElement>>;

export interface StormHydraulicsOptions {
  /** Design storm return period (years) for IDF lookup. Default 10. */
  readonly returnPeriodYr?: number;
  /** When true (default), evaluates IDF rainfall intensity at each structure's governing Tc. When false, uses the storm system's constant `designIntensity`. */
  readonly useIdf?: boolean;
  /** IDF curve family (`Table2DColumn[]`). Defaults to `DEFAULT_IDF_CURVES`. */
  readonly idfCurves?: readonly Table2DColumn[];
  /**
   * The site's own rainfall depths for `returnPeriodYr`, such as NOAA Atlas 14,
   * in place of `idfCurves`. A time of concentration outside their durations is
   * refused: the nearest duration's intensity is another storm's.
   */
  readonly rainfallDepths?: readonly RainfallDepth[];
  /** Explicit constant intensity override (used when `useIdf === false`, or passed through to `solveStormNetwork`). */
  readonly intensity?: Quantity<"rainfall_intensity">;
  readonly minSlope?: Quantity<"slope">;
  readonly units?: UnitSystem;
  /** Minimum inlet time of concentration floor (minutes). Default 5. */
  readonly minInletTimeMin?: number;
  /** Optional per-catchment Tc overrides (minutes), keyed by catchment element id. */
  readonly catchmentTcMin?: Readonly<Record<string, number>>;
  /** Optional per-structure direct inlet time overrides (minutes), keyed by structure element id. */
  readonly structureInletTimeMin?: Readonly<Record<string, number>>;
  /** Optional explicit outfall tailwater elevation (ft). Defaults to max(crown, critical depth). */
  readonly tailwaterElevFt?: number;
  /** Access-hole benching configuration for HEC-22 junction loss. Default `"half"`. */
  readonly benching?: AccessHoleBenching;
  /** Minimum freeboard clearance below rim (ft) for lint checks. Default 0.5. */
  readonly minFreeboardFt?: number;
  /** Minimum self-cleansing velocity (ft/s) for lint checks. Default 2.0. */
  readonly minVelocityFps?: number;
  /** Maximum non-scouring velocity (ft/s) for lint checks. Default 10.0. */
  readonly maxVelocityFps?: number;
}

/** 19-column permit Pipe Capacity row (Rational + IDF + Manning). */
export interface PipeCapacityRow {
  readonly pipeId: string;
  readonly from: string;
  readonly to: string;
  readonly fromName: string;
  readonly toName: string;
  readonly incAc: number;
  readonly totalAc: number;
  readonly c: number;
  readonly incrCa: number;
  readonly accumCa: number;
  readonly inletTimeMin: number;
  readonly intensityInPerHr: number;
  readonly incrQ: number;
  readonly accumQ: number;
  readonly invUpperFt: number;
  readonly invLowerFt: number;
  readonly lengthFt: number;
  readonly slopePct: number;
  readonly diamIn: number;
  readonly manningN: number;
  readonly velFps: number;
  readonly capCfs: number;
  readonly pipeTimeMin: number;
  readonly surcharged: boolean;
  readonly utilizationPct: number;
}

/** 18-column permit HEC-22 HGL / EGL backwater row per pipe run. */
export interface HglPipeRow {
  readonly pipeId: string;
  readonly structId: string;
  readonly structName: string;
  readonly downstreamId: string;
  readonly diamIn: number;
  readonly qCfs: number;
  readonly lengthFt: number;
  readonly velFps: number;
  readonly dnFt: number;
  readonly dcFt: number;
  readonly froudeNumber: number;
  readonly velHeadFt: number;
  readonly eglOutFt: number;
  readonly hglOutFt: number;
  readonly sfFtPerFt: number;
  readonly pipeLossFt: number;
  readonly eglInFt: number;
  readonly hglInFt: number;
  readonly eaFt: number;
  readonly eglAdjFt: number;
  readonly usTocFt: number | null;
  readonly surfaceElevFt: number | null;
  readonly freeboardFt: number | null;
  readonly crownUpperFt: number;
  readonly surcharged: boolean;
}

export interface StructureHydraulicRow {
  readonly id: string;
  readonly name: string;
  readonly classId: string;
  readonly rimFt: number | null;
  readonly invertFt: number | null;
  readonly surfaceElevFt: number | null;
  readonly tcMin: number;
  readonly intensityInPerHr: number;
  readonly incrQ: number;
  readonly accumQ: number;
  readonly hglFt: number | null;
  readonly eglFt: number | null;
  readonly freeboardFt: number | null;
}

export interface StormHydraulicsResult {
  readonly network: StormNetworkResult;
  readonly returnPeriodYr: number;
  readonly useIdf: boolean;
  /** Rainfall table the intensities came from. Null when they came from the site's own depths, or one constant intensity was used. */
  readonly idfCurves: readonly Table2DColumn[] | null;
  /** The site's own depths, when the intensities came from them. */
  readonly rainfallDepths: readonly RainfallDepth[] | null;
  readonly units: UnitSystem;
  readonly minFreeboardFt: number;
  readonly minVelocityFps: number;
  readonly maxVelocityFps: number;
  readonly pipeCapacity: readonly PipeCapacityRow[];
  readonly hgl: readonly HglPipeRow[];
  readonly structures: readonly StructureHydraulicRow[];
  readonly problems: readonly string[];
}

function readElementNumber(elements: Elements, id: string, key: string): number | null {
  const el = elements[id];
  if (!el || !("values" in el) || !el.values) return null;
  const v = (el.values as Readonly<Record<string, unknown>>)[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function angleDeflectionDeg(
  fromPos: { readonly x: number; readonly y: number },
  atPos: { readonly x: number; readonly y: number },
  toPos: { readonly x: number; readonly y: number },
): number {
  const inX = atPos.x - fromPos.x;
  const inY = atPos.y - fromPos.y;
  const outX = toPos.x - atPos.x;
  const outY = toPos.y - atPos.y;
  const inLen = Math.hypot(inX, inY);
  const outLen = Math.hypot(outX, outY);
  if (inLen < 1e-6 || outLen < 1e-6) return 0;
  const cosTheta = Math.max(-1, Math.min(1, (inX * outX + inY * outY) / (inLen * outLen)));
  return (Math.acos(cosTheta) * 180) / Math.PI;
}

/**
 * Full FHWA HEC-22 storm network hydrology & backwater HGL/EGL solver.
 *
 * Pass 1 (downstream topological walk): accumulates catchment areas, CA, and
 * governing time of concentration (inlet Tc + downstream pipe travel times),
 * evaluates IDF intensity (or constant system intensity when `useIdf === false`),
 * and solves Manning partial/full-flow hydraulics per pipe.
 *
 * Pass 2 (upstream backwater walk from outfalls): marches HGL/EGL upstream
 * through Manning friction loss `Sf·L` and HEC-22 access-hole energy losses `Ea`.
 */
export function solveStormHydraulics(elements: Elements, options: StormHydraulicsOptions = {}): StormHydraulicsResult {
  const siteDepths = options.rainfallDepths ?? null;
  if (siteDepths) {
    if (options.returnPeriodYr === undefined) throw new RangeError("[civil/hec22] rainfall depths need their return period, in years");
    if (options.useIdf === false) throw new RangeError("[civil/hec22] give rainfall depths, or set useIdf to false for one constant intensity, not both");
    if (options.idfCurves) throw new RangeError("[civil/hec22] give rainfall depths or a rainfall table, not both");
  }
  const returnPeriodYr = options.returnPeriodYr ?? 10;
  const useIdf = options.useIdf ?? true;
  if (!(Number.isFinite(returnPeriodYr) && returnPeriodYr > 0)) throw new RangeError(`[civil/hec22] the return period must be more than zero years, not ${returnPeriodYr}`);
  const siteRain = siteDepths ? siteRainfall(siteDepths) : null;
  const idfCurves = options.idfCurves ?? DEFAULT_IDF_CURVES;
  const uncovered = useIdf && !siteRain ? returnPeriodIssue(idfCurves, returnPeriodYr) : null;
  if (uncovered) throw new RangeError(`[civil/hec22] ${uncovered}. Give a return period it covers, or set useIdf to false to use the storm system's design intensity`);
  const minInletTimeMin = options.minInletTimeMin ?? DEFAULT_MIN_INLET_TIME_MIN;
  const benching = options.benching ?? "half";
  const minFreeboardFt = options.minFreeboardFt ?? DEFAULT_MIN_FREEBOARD_FT;
  const minVelocityFps = options.minVelocityFps ?? DEFAULT_MIN_VELOCITY_FPS;
  const maxVelocityFps = options.maxVelocityFps ?? DEFAULT_MAX_VELOCITY_FPS;
  const units = options.units ?? DEFAULT_UNIT_SYSTEM;

  const stormOpts: StormOptions = {
    ...(options.intensity !== undefined ? { intensity: options.intensity } : {}),
    ...(options.minSlope !== undefined ? { minSlope: options.minSlope } : {}),
    units,
  };
  const net = solveStormNetwork(elements, stormOpts);
  const problems = [...net.problems];

  const structById = new Map(net.site.structures.map((s) => [s.id, s]));
  const sitePipeById = new Map(net.site.pipes.map((p) => [p.id, p]));
  const pipeByFrom = new Map<string, (typeof net.pipes)[number]>();
  const incomingPipesByTo = new Map<string, (typeof net.pipes)[number][]>();
  for (const p of net.pipes) {
    pipeByFrom.set(p.from, p);
    const list = incomingPipesByTo.get(p.to) ?? [];
    list.push(p);
    incomingPipesByTo.set(p.to, list);
  }

  // Optional proposed grading surfaces for ground/surface elevation lookup.
  const proposedSurfaces = finishedGradingSurfaces(elements).filter((s) => s.role === "proposed");
  const surfaceElevFtOf = (structId: string): number | null => {
    const s = structById.get(structId);
    if (!s) return null;
    for (const surface of proposedSurfaces) {
      const sample = querySurfaceElevation(elements, s.position.x, s.position.y, { elementId: asElementId(surface.id) });
      if (sample) return sample.elevationMm / MM_PER_FT;
    }
    return s.rim !== null ? to(s.rim, "ft") : null;
  };

  // Pre-aggregate direct catchments per structure.
  const directIncAc = new Map<string, number>();
  const directIncrCa = new Map<string, number>();
  const directTcMin = new Map<string, number>();
  for (const c of net.site.catchments) {
    if (!c.drainsTo || c.c === null) continue;
    const areaAc = to(c.area, "acre");
    directIncAc.set(c.drainsTo, (directIncAc.get(c.drainsTo) ?? 0) + areaAc);
    directIncrCa.set(c.drainsTo, (directIncrCa.get(c.drainsTo) ?? 0) + c.c * areaAc);
    const explicitTc =
      options.catchmentTcMin?.[c.id] ?? readElementNumber(elements, c.id, "civil.time_of_concentration");
    const cTc = Math.max(minInletTimeMin, explicitTc ?? minInletTimeMin);
    directTcMin.set(c.drainsTo, Math.max(directTcMin.get(c.drainsTo) ?? minInletTimeMin, cTc));
  }

  // Topological order from upstream leaves down to outfalls.
  const allReachable: string[] = [...net.downstream.keys()];
  const inDegree = new Map<string, number>();
  for (const id of allReachable) inDegree.set(id, (net.upstream.get(id) ?? []).length);
  const topoQueue: string[] = [];
  for (const id of allReachable) {
    if ((inDegree.get(id) ?? 0) === 0) topoQueue.push(id);
  }
  const downstreamOrder: string[] = [];
  for (let i = 0; i < topoQueue.length; i++) {
    const id = topoQueue[i];
    if (id === undefined) continue;
    downstreamOrder.push(id);
    const down = net.downstream.get(id);
    if (down !== undefined && down !== null) {
      const nextDeg = (inDegree.get(down) ?? 1) - 1;
      inDegree.set(down, nextDeg);
      if (nextDeg === 0) topoQueue.push(down);
    }
  }

  interface PipeHydroState {
    readonly pipeId: string;
    readonly from: string;
    readonly to: string;
    readonly diamIn: number;
    readonly diamFt: number;
    readonly manningN: number;
    readonly invUpperFt: number;
    readonly invLowerFt: number;
    readonly lengthFt: number;
    readonly slopeFtPerFt: number;
    readonly partial: PartialFlowResult;
    readonly capacityRow: PipeCapacityRow;
    readonly arrivalTimeMin: number;
  }

  const structTotalAc = new Map<string, number>();
  const structAccumCa = new Map<string, number>();
  const structTcMin = new Map<string, number>();
  const structIntensity = new Map<string, number>();
  const structIncrQ = new Map<string, number>();
  const structAccumQ = new Map<string, number>();
  const pipeStateById = new Map<string, PipeHydroState>();

  const constantIntensityInPerHr = net.intensity !== null ? to(net.intensity, "in/h") : 0;
  const intensityAt = (structId: string, tcMin: number): number => {
    if (!useIdf) return constantIntensityInPerHr;
    if (!siteDepths || !siteRain) return lookupIdfIntensity(idfCurves, returnPeriodYr, tcMin).intensityInPerHr;
    const intensity = siteRain(tcMin);
    if (intensity === null) {
      const known = siteDepths.map((d) => d.durationMin);
      throw new RangeError(
        `[civil/hec22] ${structById.get(structId)?.name ?? structId} needs the rainfall for ${Number(tcMin.toFixed(2))} minutes, and the depths given cover ${Math.min(...known)} to ${Math.max(...known)}. ` +
          `Add the ${returnPeriodYr}-year depth for a ${tcMin < Math.min(...known) ? "shorter" : "longer"} duration`,
      );
    }
    return intensity;
  };

  // Pass 1: Downstream hydrology & pipe Manning hydraulics.
  for (const nodeId of downstreamOrder) {
    const incAc = directIncAc.get(nodeId) ?? 0;
    const incrCa = directIncrCa.get(nodeId) ?? 0;
    let totalAc = incAc;
    let accumCa = incrCa;
    let governingTc = options.structureInletTimeMin?.[nodeId] ?? directTcMin.get(nodeId) ?? minInletTimeMin;
    governingTc = Math.max(minInletTimeMin, governingTc);

    for (const upPipe of incomingPipesByTo.get(nodeId) ?? []) {
      const st = pipeStateById.get(upPipe.id);
      if (!st) continue;
      totalAc += st.capacityRow.totalAc;
      accumCa += st.capacityRow.accumCa;
      if (st.arrivalTimeMin > governingTc) governingTc = st.arrivalTimeMin;
    }

    const intensityInPerHr = intensityAt(nodeId, governingTc);
    const incrQ = incrCa * intensityInPerHr * AC_IN_HR_TO_CFS;
    const accumQ = accumCa * intensityInPerHr * AC_IN_HR_TO_CFS;

    structTotalAc.set(nodeId, totalAc);
    structAccumCa.set(nodeId, accumCa);
    structTcMin.set(nodeId, governingTc);
    structIntensity.set(nodeId, intensityInPerHr);
    structIncrQ.set(nodeId, incrQ);
    structAccumQ.set(nodeId, accumQ);

    const outPipe = pipeByFrom.get(nodeId);
    if (!outPipe) continue;

    const segId = net.runs.segmentOf.get(outPipe.id) ?? outPipe.id;
    const sitePipe = sitePipeById.get(segId);
    const diamIn = sitePipe?.diameter ? to(sitePipe.diameter, "in") : 12;
    const diamFt = diamIn / 12;
    const manningN = sitePipe?.manningN ?? manningNFor(sitePipe?.material ?? null);
    const lengthFt = to(outPipe.length, "ft");

    const fromStruct = structById.get(outPipe.from);
    const toStruct = structById.get(outPipe.to);
    const fallbackStartMm =
      readElementNumber(elements, segId, START_INVERT_KEY) ??
      (fromStruct?.invert !== null && fromStruct?.invert !== undefined ? to(fromStruct.invert, "mm") : 0);
    const fallbackEndMm =
      readElementNumber(elements, segId, END_INVERT_KEY) ??
      (toStruct?.invert !== null && toStruct?.invert !== undefined ? to(toStruct.invert, "mm") : 0);
    const invUpperMm = outPipe.gravity?.upstreamInvertMm ?? fallbackStartMm;
    const invLowerMm = outPipe.gravity?.downstreamInvertMm ?? fallbackEndMm;
    const invUpperFt = invUpperMm / MM_PER_FT;
    const invLowerFt = invLowerMm / MM_PER_FT;
    const slopeFtPerFt =
      outPipe.gravity?.slope !== null && outPipe.gravity?.slope !== undefined
        ? outPipe.gravity.slope
        : lengthFt > 0
          ? (invUpperFt - invLowerFt) / lengthFt
          : 0;

    const partial = circularPartialFlow(diamFt, slopeFtPerFt, manningN, accumQ);
    const pipeTimeMin = partial.velocityFps > 0 ? lengthFt / (60 * partial.velocityFps) : 0;
    const arrivalTimeMin = governingTc + pipeTimeMin;
    const cComposite = incAc > 0 ? incrCa / incAc : totalAc > 0 ? accumCa / totalAc : 0;
    const utilizationPct = partial.fullCapacityCfs > 0 ? (accumQ / partial.fullCapacityCfs) * 100 : accumQ > 0 ? 999 : 0;

    const capacityRow: PipeCapacityRow = {
      pipeId: outPipe.id,
      from: outPipe.from,
      to: outPipe.to,
      fromName: fromStruct?.name ?? outPipe.from,
      toName: toStruct?.name ?? outPipe.to,
      incAc,
      totalAc,
      c: cComposite,
      incrCa,
      accumCa,
      inletTimeMin: governingTc,
      intensityInPerHr,
      incrQ,
      accumQ,
      invUpperFt,
      invLowerFt,
      lengthFt,
      slopePct: slopeFtPerFt * 100,
      diamIn,
      manningN,
      velFps: partial.velocityFps,
      capCfs: partial.fullCapacityCfs,
      pipeTimeMin,
      surcharged: partial.surcharged,
      utilizationPct,
    };

    pipeStateById.set(outPipe.id, {
      pipeId: outPipe.id,
      from: outPipe.from,
      to: outPipe.to,
      diamIn,
      diamFt,
      manningN,
      invUpperFt,
      invLowerFt,
      lengthFt,
      slopeFtPerFt,
      partial,
      capacityRow,
      arrivalTimeMin,
    });
  }

  // Pass 2: Upstream backwater HGL / EGL marching from outfalls.
  const structHglFt = new Map<string, number>();
  const structEglFt = new Map<string, number>();
  const hglRowByPipeId = new Map<string, HglPipeRow>();
  const outfallSet = new Set(net.outfalls);

  const backQueue: string[] = [...net.outfalls];
  const visitedBack = new Set<string>(net.outfalls);

  // Initialize outfall water surface when tailwater is known.
  for (const o of net.outfalls) {
    const oStruct = structById.get(o);
    const oInvFt = oStruct?.invert !== null && oStruct?.invert !== undefined ? to(oStruct.invert, "ft") : null;
    if (options.tailwaterElevFt !== undefined) {
      structHglFt.set(o, options.tailwaterElevFt);
      structEglFt.set(o, options.tailwaterElevFt);
    } else if (oInvFt !== null) {
      structHglFt.set(o, oInvFt);
      structEglFt.set(o, oInvFt);
    }
  }

  for (let i = 0; i < backQueue.length; i++) {
    const downId = backQueue[i];
    if (downId === undefined) continue;
    const incoming = incomingPipesByTo.get(downId) ?? [];

    for (const p of incoming) {
      const st = pipeStateById.get(p.id);
      if (!st) continue;
      const { partial, diamFt, diamIn, invUpperFt, invLowerFt, lengthFt } = st;
      const crownOutFt = invLowerFt + diamFt;
      const crownUpperFt = invUpperFt + diamFt;
      const velHeadFt = partial.velocityHeadFt;
      const freeOutDepthFt = Math.max(partial.normalDepthFt, (partial.criticalDepthFt + diamFt) / 2);

      let hglOutFt: number;
      let eglOutFt: number;

      if (outfallSet.has(downId)) {
        if (options.tailwaterElevFt !== undefined) {
          hglOutFt = Math.max(options.tailwaterElevFt, invLowerFt + freeOutDepthFt);
        } else {
          // Default outfall control: max(crown, critical depth).
          hglOutFt = Math.max(crownOutFt, invLowerFt + partial.criticalDepthFt);
        }
        eglOutFt = hglOutFt + velHeadFt;
        // Record governing water surface at the outfall node.
        const prevOutHgl = structHglFt.get(downId);
        if (prevOutHgl === undefined || hglOutFt > prevOutHgl) {
          structHglFt.set(downId, hglOutFt);
          structEglFt.set(downId, eglOutFt);
        }
      } else {
        const downEgl = structEglFt.get(downId) ?? crownOutFt + velHeadFt;
        const minOutEgl = invLowerFt + freeOutDepthFt + velHeadFt;
        eglOutFt = Math.max(downEgl, minOutEgl);
        hglOutFt = eglOutFt - velHeadFt;
      }

      const fullAreaFt2 = (Math.PI * diamFt * diamFt) / 4;
      const fullConveyance = (MANNING_KU_US / st.manningN) * fullAreaFt2 * Math.pow(diamFt / 4, 2 / 3);
      const fullSf = fullConveyance > 0 && st.capacityRow.accumQ > 0 ? Math.pow(st.capacityRow.accumQ / fullConveyance, 2) : 0;
      const sfFtPerFt = hglOutFt >= crownOutFt - 1e-6 ? fullSf : partial.frictionSlopeFtPerFt;
      const pipeLossFt = sfFtPerFt * lengthFt;
      const minInEgl = invUpperFt + Math.max(partial.normalDepthFt, partial.criticalDepthFt) + velHeadFt;
      const eglInFt = Math.max(eglOutFt + pipeLossFt, minInEgl);
      const hglInFt = eglInFt - velHeadFt;

      // HEC-22 access-hole energy loss at upstream structure (`st.from`).
      const upIncoming = incomingPipesByTo.get(st.from) ?? [];
      let dominantUp: PipeHydroState | null = null;
      for (const up of upIncoming) {
        const upState = pipeStateById.get(up.id);
        if (!upState) continue;
        if (!dominantUp || upState.capacityRow.accumQ > dominantUp.capacityRow.accumQ) {
          dominantUp = upState;
        }
      }

      const fromStruct = structById.get(st.from);
      const toStruct = structById.get(st.to);
      let deflectionDeg = 0;
      if (dominantUp && fromStruct && toStruct) {
        const grandUpStruct = structById.get(dominantUp.from);
        if (grandUpStruct) {
          deflectionDeg = angleDeflectionDeg(grandUpStruct.position, fromStruct.position, toStruct.position);
        }
      }

      const loss = hec22StructureLossFt({
        hasInflowPipe: dominantUp !== null,
        deflectionDeg,
        outDiamFt: diamFt,
        outVelHeadFt: velHeadFt,
        ...(dominantUp ? { inVelHeadFt: dominantUp.partial.velocityHeadFt } : {}),
        inflowRatio: dominantUp && st.capacityRow.accumQ > 0 ? dominantUp.capacityRow.accumQ / st.capacityRow.accumQ : 1,
        benching,
      });

      const eaFt = loss.eaFt;
      const eglAdjFt = eglInFt + eaFt;
      const usTocFt = fromStruct?.rim !== null && fromStruct?.rim !== undefined ? to(fromStruct.rim, "ft") : null;
      const surfaceElevFt = surfaceElevFtOf(st.from);
      const freeboardFt = usTocFt !== null ? usTocFt - eglAdjFt : null;

      structHglFt.set(st.from, eglAdjFt);
      structEglFt.set(st.from, eglAdjFt);

      hglRowByPipeId.set(p.id, {
        pipeId: p.id,
        structId: st.from,
        structName: fromStruct?.name ?? st.from,
        downstreamId: st.to,
        diamIn,
        qCfs: st.capacityRow.accumQ,
        lengthFt,
        velFps: partial.velocityFps,
        dnFt: partial.normalDepthFt,
        dcFt: partial.criticalDepthFt,
        froudeNumber: partial.froudeNumber,
        velHeadFt,
        eglOutFt,
        hglOutFt,
        sfFtPerFt,
        pipeLossFt,
        eglInFt,
        hglInFt,
        eaFt,
        eglAdjFt,
        usTocFt,
        surfaceElevFt,
        freeboardFt,
        crownUpperFt,
        surcharged: partial.surcharged || hglInFt > crownUpperFt + 1e-6,
      });

      if (!visitedBack.has(st.from)) {
        visitedBack.add(st.from);
        backQueue.push(st.from);
      }
    }
  }

  // Emit pipe arrays in deterministic downstream order.
  const pipeCapacity: PipeCapacityRow[] = [];
  const hgl: HglPipeRow[] = [];
  for (const nodeId of downstreamOrder) {
    const outPipe = pipeByFrom.get(nodeId);
    if (!outPipe) continue;
    const st = pipeStateById.get(outPipe.id);
    if (st) pipeCapacity.push(st.capacityRow);
    const h = hglRowByPipeId.get(outPipe.id);
    if (h) hgl.push(h);
  }

  const structures: StructureHydraulicRow[] = net.site.structures.map((s) => {
    const rimFt = s.rim !== null ? to(s.rim, "ft") : null;
    const invertFt = s.invert !== null ? to(s.invert, "ft") : null;
    const surfaceElevFt = surfaceElevFtOf(s.id);
    const hglFt = structHglFt.get(s.id) ?? null;
    const eglFt = structEglFt.get(s.id) ?? null;
    const freeboardFt = rimFt !== null && hglFt !== null ? rimFt - hglFt : null;
    return {
      id: s.id,
      name: s.name,
      classId: s.classId,
      rimFt,
      invertFt,
      surfaceElevFt,
      tcMin: structTcMin.get(s.id) ?? minInletTimeMin,
      intensityInPerHr: structIntensity.get(s.id) ?? intensityAt(s.id, minInletTimeMin),
      incrQ: structIncrQ.get(s.id) ?? 0,
      accumQ: structAccumQ.get(s.id) ?? 0,
      hglFt,
      eglFt,
      freeboardFt,
    };
  });

  return {
    network: net,
    returnPeriodYr,
    useIdf,
    idfCurves: useIdf && !siteDepths ? idfCurves : null,
    rainfallDepths: siteDepths,
    units,
    minFreeboardFt,
    minVelocityFps,
    maxVelocityFps,
    pipeCapacity,
    hgl,
    structures,
    problems: [...new Set(problems)],
  };
}

// ---------------------------------------------------------------------------
// Profile view HGL / EGL overlay series
// ---------------------------------------------------------------------------

type StructureStations = ReadonlyMap<string, number> | Readonly<Record<string, number>>;

// A station record holds only numbers. Maps from other realms have a callable get.
const isStationMap = (stations: StructureStations): stations is ReadonlyMap<string, number> => typeof stations.get === "function";

export interface StormProfileSeriesOptions {
  /** Return period label override (defaults to `hydraulics.returnPeriodYr`). */
  readonly returnPeriodYr?: number;
  /** When true, also emits the halftone EGL series alongside HGL. Default false. */
  readonly includeEgl?: boolean;
}

/**
 * Generates ready-to-plot `ProfileSeries[]` (`10-YR HGL` dashed medium, plus
 * optional `10-YR EGL` halftone thin) from a solved storm hydraulics run and a
 * station mapping (`structureId -> stationMm`) for profile views.
 */
export function stormProfileHydraulicSeries(
  hydraulics: StormHydraulicsResult,
  structureStationsMm: StructureStations,
  options: StormProfileSeriesOptions = {},
): readonly ProfileSeries[] {
  const stationOf = isStationMap(structureStationsMm)
    ? (id: string) => structureStationsMm.get(id)
    : (id: string) => Object.hasOwn(structureStationsMm, id) ? structureStationsMm[id] : undefined;

  const rp = options.returnPeriodYr ?? hydraulics.returnPeriodYr;

  // Collect pipe-segment endpoints where both ends lie on the profile alignment.
  const stationedPipes: Array<{
    readonly row: HglPipeRow;
    readonly fromSta: number;
    readonly toSta: number;
  }> = [];

  for (const row of hydraulics.hgl) {
    const fromSta = stationOf(row.structId);
    const toSta = stationOf(row.downstreamId);
    if (fromSta === undefined || toSta === undefined) continue;
    stationedPipes.push({ row, fromSta, toSta });
  }

  const hglPoints: Array<{ readonly stationMm: number; readonly elevationMm: number }> = [];
  const eglPoints: Array<{ readonly stationMm: number; readonly elevationMm: number }> = [];

  if (stationedPipes.length > 0) {
    // Order segments monotonically along increasing station.
    stationedPipes.sort((a, b) => Math.min(a.fromSta, a.toSta) - Math.min(b.fromSta, b.toSta));
    for (const seg of stationedPipes) {
      const { row, fromSta, toSta } = seg;
      if (toSta <= fromSta) {
        // Downstream is at smaller station (e.g. outfall at 0+00, upstream to the right).
        hglPoints.push(
          { stationMm: toSta, elevationMm: row.hglOutFt * MM_PER_FT },
          { stationMm: fromSta, elevationMm: row.hglInFt * MM_PER_FT },
          { stationMm: fromSta, elevationMm: row.eglAdjFt * MM_PER_FT },
        );
        eglPoints.push(
          { stationMm: toSta, elevationMm: row.eglOutFt * MM_PER_FT },
          { stationMm: fromSta, elevationMm: row.eglInFt * MM_PER_FT },
          { stationMm: fromSta, elevationMm: row.eglAdjFt * MM_PER_FT },
        );
      } else {
        // Upstream is at smaller station (flow left-to-right).
        hglPoints.push(
          { stationMm: fromSta, elevationMm: row.eglAdjFt * MM_PER_FT },
          { stationMm: fromSta, elevationMm: row.hglInFt * MM_PER_FT },
          { stationMm: toSta, elevationMm: row.hglOutFt * MM_PER_FT },
        );
        eglPoints.push(
          { stationMm: fromSta, elevationMm: row.eglAdjFt * MM_PER_FT },
          { stationMm: fromSta, elevationMm: row.eglInFt * MM_PER_FT },
          { stationMm: toSta, elevationMm: row.eglOutFt * MM_PER_FT },
        );
      }
    }
  } else {
    // Fallback: plot structure water-surface points sorted by station.
    const stationedStructs = hydraulics.structures
      .map((s) => ({ s, sta: stationOf(s.id) }))
      .filter((x): x is { s: StructureHydraulicRow; sta: number } => x.sta !== undefined && x.s.hglFt !== null)
      .sort((a, b) => a.sta - b.sta);
    for (const { s, sta } of stationedStructs) {
      if (s.hglFt !== null) hglPoints.push({ stationMm: sta, elevationMm: s.hglFt * MM_PER_FT });
      if (s.eglFt !== null) eglPoints.push({ stationMm: sta, elevationMm: s.eglFt * MM_PER_FT });
    }
  }

  if (hglPoints.length === 0) return [];

  const series: ProfileSeries[] = [
    {
      id: `civil.hgl_${rp}yr`,
      label: `${rp}-YR HGL`,
      points: hglPoints,
      style: "dashed",
      pen: "medium",
    },
  ];

  if (options.includeEgl && eglPoints.length > 0) {
    series.push({
      id: `civil.egl_${rp}yr`,
      label: `${rp}-YR EGL`,
      points: eglPoints,
      style: "halftone",
      pen: "thin",
    });
  }

  return series;
}

// ---------------------------------------------------------------------------
// Standalone Calc Plugin: civil.hec22_hgl
// ---------------------------------------------------------------------------

const hec22SegmentSchema = z
  .object({
    /** Upstream structure name or ID. */
    struct_id: z.string().trim().min(1).max(60),
    /** Pipe diameter (in). */
    diameter_in: z.number().positive(),
    /** Design flow carried by this pipe (cfs). */
    flow_cfs: z.number().nonnegative(),
    /** Pipe length (ft). */
    length_ft: z.number().positive(),
    /** Upstream invert elevation (ft). */
    inv_upper_ft: z.number().finite(),
    /** Downstream invert elevation (ft). */
    inv_lower_ft: z.number().finite(),
    /** Manning's n (default 0.013). */
    manning_n: z.number().positive().optional(),
    /** Upstream structure rim / top-of-casting elevation (ft). */
    rim_elev_ft: z.number().finite().optional(),
    /** Deflection angle at upstream structure (degrees, 0 = straight, 90 = bend). Default 0. */
    deflection_deg: z.number().min(0).max(90).optional(),
    /** Access-hole interior diameter (ft). Default 4.0. */
    access_hole_diam_ft: z.number().positive().optional(),
  })
  .strict();

export const hec22HglInput = z
  .object({
    /** Ordered pipe runs from upstream-most to outfall-most. */
    segments: z.array(hec22SegmentSchema).min(1),
    /** Outfall tailwater elevation (ft). Omit for default max(crown, critical depth). */
    tailwater_elev_ft: z.number().finite().optional(),
    /** Access-hole benching type for HEC-22 energy loss. Default "half". */
    benching: z.enum(["flat", "depressed", "half", "full"]).optional(),
    /** Minimum required freeboard below rim (ft). Default 0.5. */
    min_freeboard_ft: z.number().nonnegative().optional(),
  })
  .strict();

export type Hec22HglInput = z.output<typeof hec22HglInput>;

export interface Hec22CalcDetail {
  readonly rows: readonly HglPipeRow[];
  readonly maxHglFt: number;
  readonly minFreeboardFt: number | null;
  readonly totalHeadLossFt: number;
  readonly maxVelocityFps: number;
}

export function runHec22Hgl(input: Hec22HglInput): CalcOutput<Hec22CalcDetail> {
  const benching = input.benching ?? "half";
  const minFreeboardTarget = input.min_freeboard_ft ?? DEFAULT_MIN_FREEBOARD_FT;
  const n = input.segments.length;
  const rowsReversed: HglPipeRow[] = [];

  let downstreamEglFt: number | null = null;

  // March upstream from last segment (outfall) to first (headwater).
  for (let i = n - 1; i >= 0; i--) {
    const seg = input.segments[i];
    if (!seg) continue;
    const prevUp = i > 0 ? input.segments[i - 1] : undefined;
    const diamFt = seg.diameter_in / 12;
    const manningN = seg.manning_n ?? 0.013;
    const slopeFtPerFt = (seg.inv_upper_ft - seg.inv_lower_ft) / seg.length_ft;
    const partial = circularPartialFlow(diamFt, slopeFtPerFt, manningN, seg.flow_cfs);
    const crownOutFt = seg.inv_lower_ft + diamFt;
    const crownUpperFt = seg.inv_upper_ft + diamFt;
    const velHeadFt = partial.velocityHeadFt;
    const freeOutDepthFt = Math.max(partial.normalDepthFt, (partial.criticalDepthFt + diamFt) / 2);

    let hglOutFt: number;
    let eglOutFt: number;
    if (i === n - 1) {
      hglOutFt =
        input.tailwater_elev_ft !== undefined
          ? Math.max(input.tailwater_elev_ft, seg.inv_lower_ft + freeOutDepthFt)
          : Math.max(crownOutFt, seg.inv_lower_ft + partial.criticalDepthFt);
      eglOutFt = hglOutFt + velHeadFt;
    } else {
      const minOutEgl = seg.inv_lower_ft + freeOutDepthFt + velHeadFt;
      eglOutFt = Math.max(downstreamEglFt ?? minOutEgl, minOutEgl);
      hglOutFt = eglOutFt - velHeadFt;
    }

    const fullAreaFt2 = (Math.PI * diamFt * diamFt) / 4;
    const fullConveyance = (MANNING_KU_US / manningN) * fullAreaFt2 * Math.pow(diamFt / 4, 2 / 3);
    const fullSf = fullConveyance > 0 && seg.flow_cfs > 0 ? Math.pow(seg.flow_cfs / fullConveyance, 2) : 0;
    const sfFtPerFt = hglOutFt >= crownOutFt - 1e-6 ? fullSf : partial.frictionSlopeFtPerFt;
    const pipeLossFt = sfFtPerFt * seg.length_ft;
    const minInEgl = seg.inv_upper_ft + Math.max(partial.normalDepthFt, partial.criticalDepthFt) + velHeadFt;
    const eglInFt = Math.max(eglOutFt + pipeLossFt, minInEgl);
    const hglInFt = eglInFt - velHeadFt;

    let inVelHeadFt = velHeadFt;
    let inflowRatio = 1;
    if (prevUp) {
      const upDiamFt = prevUp.diameter_in / 12;
      const upSlope = (prevUp.inv_upper_ft - prevUp.inv_lower_ft) / prevUp.length_ft;
      const upPartial = circularPartialFlow(upDiamFt, upSlope, prevUp.manning_n ?? 0.013, prevUp.flow_cfs);
      inVelHeadFt = upPartial.velocityHeadFt;
      inflowRatio = seg.flow_cfs > 0 ? Math.min(1, prevUp.flow_cfs / seg.flow_cfs) : 1;
    }

    const loss = hec22StructureLossFt({
      hasInflowPipe: prevUp !== undefined,
      deflectionDeg: seg.deflection_deg ?? 0,
      ...(seg.access_hole_diam_ft !== undefined ? { accessHoleDiamFt: seg.access_hole_diam_ft } : {}),
      outDiamFt: diamFt,
      outVelHeadFt: velHeadFt,
      inVelHeadFt,
      inflowRatio,
      benching,
    });

    const eaFt = loss.eaFt;
    const eglAdjFt = eglInFt + eaFt;
    const usTocFt = seg.rim_elev_ft ?? null;
    const freeboardFt = usTocFt !== null ? usTocFt - eglAdjFt : null;

    rowsReversed.push({
      pipeId: `seg-${i + 1}`,
      structId: seg.struct_id,
      structName: seg.struct_id,
      downstreamId: i < n - 1 ? (input.segments[i + 1]?.struct_id ?? "OUTFALL") : "OUTFALL",
      diamIn: seg.diameter_in,
      qCfs: seg.flow_cfs,
      lengthFt: seg.length_ft,
      velFps: partial.velocityFps,
      dnFt: partial.normalDepthFt,
      dcFt: partial.criticalDepthFt,
      froudeNumber: partial.froudeNumber,
      velHeadFt,
      eglOutFt,
      hglOutFt,
      sfFtPerFt,
      pipeLossFt,
      eglInFt,
      hglInFt,
      eaFt,
      eglAdjFt,
      usTocFt,
      surfaceElevFt: usTocFt,
      freeboardFt,
      crownUpperFt,
      surcharged: partial.surcharged || hglInFt > crownUpperFt + 1e-6,
    });

    downstreamEglFt = eglAdjFt;
  }

  const rows = rowsReversed.reverse();
  const maxHglFt = Math.max(...rows.map((r) => r.eglAdjFt));
  const freeboards = rows.map((r) => r.freeboardFt).filter((f): f is number => f !== null);
  const minFreeboardFt = freeboards.length > 0 ? Math.min(...freeboards) : null;
  const totalHeadLossFt = rows.reduce((acc, r) => acc + r.pipeLossFt + r.eaFt, 0);
  const maxVelocityFps = Math.max(...rows.map((r) => r.velFps));

  const issues: CalcOutput<Hec22CalcDetail>["issues"][number][] = [];
  for (const r of rows) {
    if (r.freeboardFt !== null && r.freeboardFt < 0) {
      issues.push({
        severity: "error",
        message: `${r.structId}: HGL (${r.eglAdjFt.toFixed(2)} ft) exceeds rim (${r.usTocFt?.toFixed(2)} ft) by ${Math.abs(r.freeboardFt).toFixed(2)} ft.`,
        cite: [HEC22_HYDRAULICS_CITATION, HEC22_FREEBOARD_CRITERION],
      });
    } else if (r.freeboardFt !== null && r.freeboardFt < minFreeboardTarget) {
      issues.push({
        severity: "warning",
        message: `${r.structId}: freeboard (${r.freeboardFt.toFixed(2)} ft) is less than the ${minFreeboardTarget.toFixed(2)} ft minimum.`,
        cite: [HEC22_FREEBOARD_CRITERION],
      });
    }
    if (r.qCfs > 0 && (r.velFps < DEFAULT_MIN_VELOCITY_FPS || r.velFps > DEFAULT_MAX_VELOCITY_FPS)) {
      issues.push({
        severity: "warning",
        message: `${r.structId} -> ${r.downstreamId}: velocity ${r.velFps.toFixed(2)} ft/s is outside the ${DEFAULT_MIN_VELOCITY_FPS}–${DEFAULT_MAX_VELOCITY_FPS} ft/s range.`,
        cite: [HEC22_VELOCITY_CRITERION],
      });
    }
  }

  const values: CalcOutput<Hec22CalcDetail>["values"][number][] = [
    { key: "max_hgl_ft", label: "Maximum HGL elevation", value: maxHglFt, unit: "ft", cite: [HEC22_HYDRAULICS_CITATION] },
    { key: "min_freeboard_ft", label: "Minimum freeboard", value: minFreeboardFt, unit: "ft", cite: [HEC22_FREEBOARD_CRITERION] },
    { key: "total_head_loss_ft", label: "Total friction + structure loss", value: totalHeadLossFt, unit: "ft", cite: [HEC22_HYDRAULICS_CITATION] },
    { key: "max_velocity_fps", label: "Maximum pipe velocity", value: maxVelocityFps, unit: "ft/s", cite: [MANNING_EQUATION] },
  ];

  const steps: CalcOutput<Hec22CalcDetail>["steps"][number][] = rows.map((r) => ({
    label: `${r.structId} -> ${r.downstreamId} (${r.diamIn} in.)`,
    detail: `Q=${r.qCfs.toFixed(2)} cfs, V=${r.velFps.toFixed(2)} ft/s, Sf=${r.sfFtPerFt.toFixed(5)} ft/ft, Hf=${r.pipeLossFt.toFixed(3)} ft, Ea=${r.eaFt.toFixed(3)} ft -> HGLo=${r.hglOutFt.toFixed(2)} ft, HGLi=${r.hglInFt.toFixed(2)} ft, EGLa=${r.eglAdjFt.toFixed(2)} ft${r.freeboardFt !== null ? `, FB=${r.freeboardFt.toFixed(2)} ft` : ""}`,
    cite: [HEC22_HYDRAULICS_CITATION, MANNING_EQUATION],
  }));

  return {
    values,
    steps,
    issues,
    detail: { rows, maxHglFt, minFreeboardFt, totalHeadLossFt, maxVelocityFps },
  };
}

export const HEC22_HGL_EXAMPLE: z.input<typeof hec22HglInput> = {
  segments: [
    { struct_id: "I-1", diameter_in: 15, flow_cfs: 2.5, length_ft: 120, inv_upper_ft: 96.5, inv_lower_ft: 95.6, rim_elev_ft: 101.0, deflection_deg: 0 },
    { struct_id: "MH-1", diameter_in: 18, flow_cfs: 5.2, length_ft: 180, inv_upper_ft: 95.5, inv_lower_ft: 94.6, rim_elev_ft: 100.2, deflection_deg: 30 },
  ],
  benching: "half",
  min_freeboard_ft: 0.5,
};

export const HEC22_HGL_CALC = defineCalc({
  id: "civil.hec22_hgl",
  version: "1.0.0",
  domain: "civil",
  title: "HEC-22 storm HGL / EGL backwater",
  summary:
    "Computes multi-segment storm drain hydraulic grade line (HGL), energy grade line (EGL), friction loss Sf·L, HEC-22 access-hole energy loss Ea, and rim freeboard marching upstream from outfall tailwater.",
  codeFamily: null,
  needsModel: false,
  input: hec22HglInput,
  example: HEC22_HGL_EXAMPLE,
  run: (input) => runHec22Hgl(input),
});

// ---------------------------------------------------------------------------
// Hydraulic Lint Rules (3 rules, WeakMap-cached by ModelState["elements"])
// ---------------------------------------------------------------------------

export const HGL_SURCHARGE_RULE = "civil.hgl_surcharge";
export const VELOCITY_OUT_OF_RANGE_RULE = "civil.velocity_out_of_range";
export const PIPE_UNDERSIZED_RULE = "civil.pipe_undersized";

export type HydraulicRuleId =
  | typeof HGL_SURCHARGE_RULE
  | typeof VELOCITY_OUT_OF_RANGE_RULE
  | typeof PIPE_UNDERSIZED_RULE;

export interface HydraulicFinding {
  readonly rule: HydraulicRuleId;
  readonly severity: "warning" | "error";
  /** Primary element first (structure for HGL surcharge; run_segment for velocity/capacity). */
  readonly elementIds: readonly string[];
  readonly message: string;
  readonly fix: string;
  readonly cite: readonly CivilCitation[];
}

function clip160(text: string): string {
  return text.length <= 160 ? text : `${text.slice(0, 157)}...`;
}

function velocityText(fps: number, units: UnitSystem): string {
  if (units === "metric") {
    return `${(fps * 0.3048).toFixed(2)} m/s`;
  }
  return `${fps.toFixed(2)} ft/s`;
}

/**
 * Flags storm structures where the HEC-22 HGL exceeds the rim/TOC (error),
 * violates the minimum rim freeboard (warning), or surcharges above the pipe crown (warning).
 */
export function hglSurchargeFindings(
  hydraulics: StormHydraulicsResult,
  minFreeboardFt = hydraulics.minFreeboardFt,
): HydraulicFinding[] {
  const out: HydraulicFinding[] = [];
  const units = hydraulics.units;
  for (const row of hydraulics.hgl) {
    const hglMm = row.eglAdjFt * MM_PER_FT;
    if (row.freeboardFt !== null && row.freeboardFt < 0 && row.usTocFt !== null) {
      const overMm = Math.abs(row.freeboardFt) * MM_PER_FT;
      const rimMm = row.usTocFt * MM_PER_FT;
      out.push({
        rule: HGL_SURCHARGE_RULE,
        severity: "error",
        elementIds: [row.structId, row.pipeId],
        message: clip160(
          `${row.structName} HGL (${lengthText(hglMm, units)}) exceeds rim (${lengthText(rimMm, units)}) by ${lengthText(overMm, units)}`,
        ),
        fix: `Upsize downstream pipe ${row.pipeId}, steepen slope, or lower downstream tailwater/inverts`,
        cite: [HEC22_HYDRAULICS_CITATION, HEC22_FREEBOARD_CRITERION],
      });
    } else if (row.freeboardFt !== null && row.freeboardFt < minFreeboardFt && row.usTocFt !== null) {
      const fbMm = row.freeboardFt * MM_PER_FT;
      const reqMm = minFreeboardFt * MM_PER_FT;
      out.push({
        rule: HGL_SURCHARGE_RULE,
        severity: "warning",
        elementIds: [row.structId, row.pipeId],
        message: clip160(
          `${row.structName} HGL freeboard (${lengthText(fbMm, units)}) is below the ${lengthText(reqMm, units)} minimum`,
        ),
        fix: `Increase downstream capacity or lower pipe inverts to restore at least ${lengthText(reqMm, units)} freeboard`,
        cite: [HEC22_HYDRAULICS_CITATION, HEC22_FREEBOARD_CRITERION],
      });
    } else if (row.hglInFt > row.crownUpperFt + 1e-4) {
      const aboveCrownMm = (row.hglInFt - row.crownUpperFt) * MM_PER_FT;
      out.push({
        rule: HGL_SURCHARGE_RULE,
        severity: "warning",
        elementIds: [row.structId, row.pipeId],
        message: clip160(
          `${row.structName} pipe ${row.pipeId} surcharges ${lengthText(aboveCrownMm, units)} above crown (HGL ${lengthText(hglMm, units)})`,
        ),
        fix: `Upsize ${row.pipeId} or increase slope so pipe flows unpressurized below crown`,
        cite: [HEC22_HYDRAULICS_CITATION],
      });
    }
  }
  return out;
}

/**
 * Flags storm pipes whose actual flow velocity falls below the self-cleansing
 * minimum (default 2.0 ft/s) or exceeds the scour maximum (default 10.0 ft/s).
 */
export function velocityOutOfRangeFindings(
  hydraulics: StormHydraulicsResult,
  minVelocityFps = hydraulics.minVelocityFps,
  maxVelocityFps = hydraulics.maxVelocityFps,
): HydraulicFinding[] {
  const out: HydraulicFinding[] = [];
  const units = hydraulics.units;
  for (const row of hydraulics.pipeCapacity) {
    if (row.accumQ <= 0) continue;
    const diamMm = row.diamIn * 25.4;
    if (row.velFps < minVelocityFps) {
      out.push({
        rule: VELOCITY_OUT_OF_RANGE_RULE,
        severity: "warning",
        elementIds: [row.pipeId, row.from, row.to],
        message: clip160(
          `Storm pipe ${row.pipeId} (${lengthText(diamMm, units)}) velocity ${velocityText(row.velFps, units)} is below ${velocityText(minVelocityFps, units)} self-cleansing min`,
        ),
        fix: `Steepen pipe ${row.pipeId} slope or verify pipe diameter for self-cleansing flow`,
        cite: [HEC22_VELOCITY_CRITERION, MANNING_EQUATION],
      });
    } else if (row.velFps > maxVelocityFps) {
      out.push({
        rule: VELOCITY_OUT_OF_RANGE_RULE,
        severity: "warning",
        elementIds: [row.pipeId, row.from, row.to],
        message: clip160(
          `Storm pipe ${row.pipeId} (${lengthText(diamMm, units)}) velocity ${velocityText(row.velFps, units)} exceeds ${velocityText(maxVelocityFps, units)} max scour limit`,
        ),
        fix: `Flatten pipe ${row.pipeId} slope, add a drop manhole, or specify scour-resistant lining`,
        cite: [HEC22_VELOCITY_CRITERION, MANNING_EQUATION],
      });
    }
  }
  return out;
}

/**
 * Flags storm pipes where the design flow `Q` exceeds Manning full-pipe gravity capacity `Q_full`.
 */
export function pipeUndersizedFindings(hydraulics: StormHydraulicsResult): HydraulicFinding[] {
  const out: HydraulicFinding[] = [];
  const units = hydraulics.units;
  for (const row of hydraulics.pipeCapacity) {
    if (row.accumQ <= 0) continue;
    if (row.capCfs <= 0 || row.accumQ > row.capCfs) {
      const diamMm = row.diamIn * 25.4;
      out.push({
        rule: PIPE_UNDERSIZED_RULE,
        severity: "warning",
        elementIds: [row.pipeId, row.from, row.to],
        message: clip160(
          `Storm pipe ${row.pipeId} (${lengthText(diamMm, units)}) carries ${row.accumQ.toFixed(2)} cfs, exceeding full capacity ${row.capCfs.toFixed(2)} cfs`,
        ),
        fix: `Increase diameter of ${row.pipeId} or steepen its slope between ${row.fromName} and ${row.toName}`,
        cite: hydraulics.rainfallDepths ? [MANNING_EQUATION] : [MANNING_EQUATION, IDF_CURVES_CITATION],
      });
    }
  }
  return out;
}

interface HydraulicLintCache {
  readonly units: UnitSystem;
  readonly hydraulics: StormHydraulicsResult;
  readonly findingsByElement: ReadonlyMap<string, readonly HydraulicFinding[]>;
}

const hydraulicLintCache = new WeakMap<Elements, HydraulicLintCache>();

function hydraulicLintOf(model: Pick<ModelState, "elements" | "settings">): HydraulicLintCache {
  const elements = model.elements;
  const units: UnitSystem = unitSystemOf(model);
  const hit = hydraulicLintCache.get(elements);
  if (hit && hit.units === units) return hit;

  const hydraulics = solveStormHydraulics(elements, { units });
  const findingsByElement = new Map<string, HydraulicFinding[]>();
  const allFindings = [
    ...hglSurchargeFindings(hydraulics),
    ...velocityOutOfRangeFindings(hydraulics),
    ...pipeUndersizedFindings(hydraulics),
  ];
  for (const f of allFindings) {
    const primaryId = f.elementIds[0];
    if (primaryId === undefined) continue;
    const list = findingsByElement.get(primaryId);
    if (list) list.push(f);
    else findingsByElement.set(primaryId, [f]);
  }
  const entry: HydraulicLintCache = { units, hydraulics, findingsByElement };
  hydraulicLintCache.set(elements, entry);
  return entry;
}

const mmToFt = (mm: number): number => to(qty("length", mm, "mm"), "ft");

function emitHydraulicFinding(
  ctx: RuleContext,
  el: BimElement,
  f: HydraulicFinding,
  at: { readonly x: number; readonly y: number; readonly z: number },
): void {
  ctx.emit({
    rule: f.rule,
    severity: f.severity,
    elementIds: f.elementIds,
    at: { level: ctx.levelNameOf(el), x_ft: mmToFt(at.x), y_ft: mmToFt(at.y), z_ft: mmToFt(at.z) },
    message: f.message,
  });
}

export const HGL_SURCHARGE: RuleDef = {
  id: HGL_SURCHARGE_RULE,
  version: 1,
  pack: CIVIL_PACK_ID,
  severity: "warning",
  title: "Storm HGL surcharges pipe crown or violates rim freeboard",
  scope: "element",
  kinds: ["part"],
  run(ctx, el) {
    if (el.kind !== "part" || (el.classId !== CIVIL_CLASS.stormInlet && el.classId !== CIVIL_CLASS.manhole)) return;
    const { findingsByElement } = hydraulicLintOf(ctx.model);
    const rim = el.values[CIVIL_PARAM.rimElevation];
    const at = { x: el.position.x, y: el.position.y, z: typeof rim === "number" ? rim : 0 };
    for (const f of findingsByElement.get(el.id) ?? []) {
      if (f.rule === HGL_SURCHARGE_RULE) emitHydraulicFinding(ctx, el, f, at);
    }
  },
};

export const VELOCITY_OUT_OF_RANGE: RuleDef = {
  id: VELOCITY_OUT_OF_RANGE_RULE,
  version: 1,
  pack: CIVIL_PACK_ID,
  severity: "warning",
  title: "Storm pipe velocity outside self-cleansing / scour limits",
  scope: "element",
  kinds: ["run_segment"],
  run(ctx, el) {
    if (el.kind !== "run_segment") return;
    const { findingsByElement } = hydraulicLintOf(ctx.model);
    const at = { x: (el.start.x + el.end.x) / 2, y: (el.start.y + el.end.y) / 2, z: (el.start.z + el.end.z) / 2 };
    for (const f of findingsByElement.get(el.id) ?? []) {
      if (f.rule === VELOCITY_OUT_OF_RANGE_RULE) emitHydraulicFinding(ctx, el, f, at);
    }
  },
};

export const PIPE_UNDERSIZED: RuleDef = {
  id: PIPE_UNDERSIZED_RULE,
  version: 1,
  pack: CIVIL_PACK_ID,
  severity: "warning",
  title: "Storm pipe design flow exceeds full gravity capacity",
  scope: "element",
  kinds: ["run_segment"],
  run(ctx, el) {
    if (el.kind !== "run_segment") return;
    const { findingsByElement } = hydraulicLintOf(ctx.model);
    const at = { x: (el.start.x + el.end.x) / 2, y: (el.start.y + el.end.y) / 2, z: (el.start.z + el.end.z) / 2 };
    for (const f of findingsByElement.get(el.id) ?? []) {
      if (f.rule === PIPE_UNDERSIZED_RULE) emitHydraulicFinding(ctx, el, f, at);
    }
  },
};

export const HYDRAULIC_LINT_RULES: readonly RuleDef[] = [HGL_SURCHARGE, VELOCITY_OUT_OF_RANGE, PIPE_UNDERSIZED];
