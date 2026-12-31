// SPDX-License-Identifier: Apache-2.0
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { defineCalc, type CalcOutput, type CalcReferenceCase } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import type { CivilCitation } from "./citations";

/**
 * Geotechnical Slope Stability Analysis (`civil.slope_stability`, v1.0.0):
 * - Infinite slope translational stability with pore-water pressure (`ru` or
 *   parallel seepage depth ratio `m = hw/z`), crest surcharge, and pseudostatic
 *   horizontal seismic loading (`kh`).
 * - Circular slip limit-equilibrium analysis computing BOTH Ordinary Method of
 *   Slices (Fellenius / OMS) AND Simplified Bishop fixed-point iteration with
 *   `m_alpha > 0.2` guard, optional explicit slip circle or deterministic
 *   two-stage toe/base critical circle grid search, pore-water pressure (`ru`),
 *   crest surcharge, and pseudostatic horizontal seismic loading (`kh`).
 *
 * Reference basis: USACE EM 1110-2-1902 (2003), FHWA-NHI-11-032 / GEC-11,
 * Duncan, Wright & Brandon (2014), Soil Strength and Slope Stability.
 */

export const SLOPE_STABILITY_CALC_ID = "civil.slope_stability" as const;
export const SLOPE_STABILITY_CALC_VERSION = "1.0.0" as const;
export const SLOPE_STABILITY_SHEET_ID = SLOPE_STABILITY_CALC_ID;

/** Standard unit weight of fresh water in US customary units (pcf). */
export const WATER_UNIT_WEIGHT_PCF = 62.4;

/** Maximum Simplified Bishop fixed-point iterations. */
export const BISHOP_MAX_ITERATIONS = 100;

/** Simplified Bishop convergence tolerance on |FS_(k) - FS_(k-1)|. */
export const BISHOP_TOLERANCE = 1e-6;

/** Whitman & Bailey (1967) / Duncan-Wright-Brandon lower bound on m_alpha. */
export const BISHOP_MIN_M_ALPHA = 0.2;

/** Minimum allowed slope angle in degrees. */
export const MIN_SLOPE_ANGLE_DEG = 10;

/** Maximum allowed slope angle in degrees. */
export const MAX_SLOPE_ANGLE_DEG = 75;

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export const SLOPE_STABILITY_REVIEW_NOTICE =
  "Preliminary geotechnical slope stability calculation for homogeneous soil. Verify subsurface stratigraphy, shear strength parameters, pore-water pressures, and seismic criteria before permit or construction use.";

export const USACE_EM_1110_2_1902_CITATION: CivilCitation = {
  source: "code",
  code: "USACE EM 1110-2-1902, Slope Stability",
  edition: "2003",
  clause: "Table 3-1, Appendix C (Limit Equilibrium Methods)",
  detail:
    "Minimum target factors of safety (1.5 static end-of-construction / long-term steady seepage; 1.1 pseudostatic seismic screening) and slice moment-equilibrium formulations for Ordinary Method of Slices (Fellenius) and Simplified Bishop.",
  text: "USACE EM 1110-2-1902 (2003) Table 3-1 & Appendix C slope stability criteria and slice methods",
};

export const FHWA_GEC11_CITATION: CivilCitation = {
  source: "method",
  code: "FHWA-NHI-11-032 / GEC-11, Geotechnical Engineering Circular No. 11",
  edition: "2011",
  clause: "Chapter 3–4, Limit Equilibrium & Pseudostatic Seismic Slope Stability",
  detail:
    "Simplified Bishop circular slip iterative formulation, horizontal pseudostatic inertial force kh·W applied at slice centroid, and Bishop-Morgenstern pore-water pressure ratio ru = u / (gamma·h).",
  text: "FHWA GEC-11 (2011) limit-equilibrium and pseudostatic seismic slope stability methods",
};

export const DUNCAN_WRIGHT_BRANDON_CITATION: CivilCitation = {
  source: "method",
  code: "Duncan, Wright & Brandon, Soil Strength and Slope Stability",
  edition: "2nd ed. (2014)",
  clause: "Chapters 6 & 9, Infinite Slope, OMS, Simplified Bishop & m_alpha Guard",
  detail:
    "Closed-form infinite slope translational equation with parallel seepage or ru, Ordinary Method of Slices (Fellenius), Simplified Bishop iterative fixed-point solver, and m_alpha > 0.2 numerical validity guard.",
  text: "Duncan, Wright & Brandon (2014) infinite slope, Fellenius OMS, and Simplified Bishop with m_alpha > 0.2 guard",
};

// ---------------------------------------------------------------------------
// Input Schema & Types
// ---------------------------------------------------------------------------

export const slopeStabilitySlipCircleSchema = z
  .object({
    /** Slip circle center X relative to slope toe at (0, 0), ft. */
    center_x_ft: z.number().finite(),
    /** Slip circle center Y above slope toe at (0, 0), ft. */
    center_y_ft: z.number().finite(),
    /** Slip circle radius R, ft. */
    radius_ft: z.number().finite().positive().max(20000),
  })
  .strict();

export type SlopeStabilitySlipCircleInput = z.output<typeof slopeStabilitySlipCircleSchema>;

export const slopeStabilityInputSchema = z
  .object({
    /** Analysis method: closed-form infinite slope or circular Fellenius + Simplified Bishop. */
    mode: z.enum(["infinite_slope", "circular_bishop"]),
    /** Vertical slope height H from toe to crest, ft. */
    slope_height_ft: z.number().finite().positive().max(2000),
    /** Slope face angle beta measured from horizontal, degrees (10 to 75). Provide either slope_angle_deg or horizontal_to_vertical. */
    slope_angle_deg: z.number().finite().min(MIN_SLOPE_ANGLE_DEG).max(MAX_SLOPE_ANGLE_DEG).optional(),
    /** Horizontal-to-vertical slope inclination ratio H:V (e.g. 2.0 for 2H:1V; corresponds to 10 to 75 deg). */
    horizontal_to_vertical: z.number().finite().positive().max(10).optional(),
    /** Uniform vertical surcharge on the upper slope crest (or ground surface for infinite slope), psf. */
    surcharge_psf: z.number().finite().min(0).max(100000).default(0),
    /** Effective soil cohesion c', psf. */
    c_psf: z.number().finite().min(0).max(100000),
    /** Effective soil friction angle phi', degrees (0 to 50). */
    phi_deg: z.number().finite().min(0).max(50),
    /** Moist/total soil unit weight gamma, pcf. */
    gamma_pcf: z.number().finite().positive().max(250),
    /** Pore-water pressure ratio ru = u / (gamma * h), 0 to 0.6. */
    ru: z.number().finite().min(0).max(0.6).default(0),
    /** Pseudostatic horizontal seismic coefficient kh, 0 to 0.5. */
    kh: z.number().finite().min(0).max(0.5).default(0),
    /** Vertical depth z to translational slip plane (required for infinite_slope), ft. */
    slip_depth_ft: z.number().finite().positive().max(500).optional(),
    /** Parallel seepage depth ratio m = hw / z (0 to 1, optional alternative to ru for infinite_slope). */
    seepage_depth_ratio: z.number().finite().min(0).max(1).optional(),
    /** Number of vertical slices for circular_bishop analysis (5 to 100, default 20). */
    n_slices: z.number().int().min(5).max(100).default(20),
    /** Optional explicit slip circle for circular_bishop; omit to run deterministic critical circle grid search. */
    slip_circle: slopeStabilitySlipCircleSchema.optional(),
    /** Required static Factor of Safety target (USACE EM 1110-2-1902 default 1.5). */
    required_fs_static: z.number().finite().positive().max(10).default(1.5),
    /** Required pseudostatic seismic Factor of Safety target when kh > 0 (USACE EM 1110-2-1902 default 1.1). */
    required_fs_seismic: z.number().finite().positive().max(10).default(1.1),
    /** Optional mark or slope identifier shown on reports and calculation sheets. */
    mark: z.string().trim().min(1).max(120).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const hasAngle = v.slope_angle_deg !== undefined;
    const hasRatio = v.horizontal_to_vertical !== undefined;
    if (!hasAngle && !hasRatio) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["slope_angle_deg"],
        message: "Provide either slope_angle_deg or horizontal_to_vertical (H:V ratio).",
      });
    } else if (hasAngle && hasRatio) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["horizontal_to_vertical"],
        message: "Provide either slope_angle_deg or horizontal_to_vertical, not both.",
      });
    } else if (hasRatio && v.horizontal_to_vertical !== undefined) {
      const betaDeg = Math.atan(1 / v.horizontal_to_vertical) * RAD_TO_DEG;
      if (betaDeg < MIN_SLOPE_ANGLE_DEG - 1e-6 || betaDeg > MAX_SLOPE_ANGLE_DEG + 1e-6) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["horizontal_to_vertical"],
          message: `horizontal_to_vertical = ${v.horizontal_to_vertical} corresponds to ${betaDeg.toFixed(2)} deg, outside the supported ${MIN_SLOPE_ANGLE_DEG}–${MAX_SLOPE_ANGLE_DEG} deg range.`,
        });
      }
    }

    if (v.mode === "infinite_slope") {
      if (v.slip_depth_ft === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["slip_depth_ft"],
          message: "infinite_slope mode requires slip_depth_ft (z > 0).",
        });
      }
      if (v.slip_circle !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["slip_circle"],
          message: "slip_circle applies only to circular_bishop mode.",
        });
      }
      if (v.seepage_depth_ratio !== undefined && v.ru > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["seepage_depth_ratio"],
          message: "Specify either ru or seepage_depth_ratio (m = hw/z), not both.",
        });
      }
    } else {
      if (v.slip_depth_ft !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["slip_depth_ft"],
          message: "slip_depth_ft applies only to infinite_slope mode.",
        });
      }
      if (v.seepage_depth_ratio !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["seepage_depth_ratio"],
          message: "seepage_depth_ratio applies only to infinite_slope mode.",
        });
      }
    }

    if (v.c_psf === 0 && v.phi_deg === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["c_psf"],
        message: "Soil shear strength cannot be zero (both c_psf = 0 and phi_deg = 0).",
      });
    }
  });

export type SlopeStabilityInput = z.input<typeof slopeStabilityInputSchema>;
export type ParsedSlopeStabilityInput = z.output<typeof slopeStabilityInputSchema>;

export type SlopeStabilityMode = "infinite_slope" | "circular_bishop";
export type SlopeStabilityStatus = "pass" | "fail";

export interface SlopeStabilitySlice {
  readonly index: number;
  readonly xLeftFt: number;
  readonly xMidFt: number;
  readonly xRightFt: number;
  readonly widthFt: number;
  readonly midHeightFt: number;
  readonly baseElevFt: number;
  readonly topElevFt: number;
  readonly alphaDeg: number;
  readonly baseArcLengthFt: number;
  readonly weightLbPerFt: number;
  readonly surchargeLbPerFt: number;
  readonly porePressurePsf: number;
  readonly poreForceLbPerFt: number;
  readonly leverRatio: number;
  readonly mAlpha: number;
}

export interface CircularSliceSolve {
  readonly centerXFt: number;
  readonly centerYFt: number;
  readonly radiusFt: number;
  readonly entryXFt: number;
  readonly exitXFt: number;
  readonly sliceCount: number;
  readonly fsBishop: number;
  readonly fsFellenius: number;
  readonly bishopIterations: number;
  readonly bishopConverged: boolean;
  readonly minMAlpha: number;
  readonly mAlphaGuardPassed: boolean;
  readonly drivingMomentKipFtPerFt: number;
  readonly resistingMomentBishopKipFtPerFt: number;
  readonly resistingMomentFelleniusKipFtPerFt: number;
  readonly totalWeightKipPerFt: number;
  readonly slices: readonly SlopeStabilitySlice[];
}

export interface InfiniteSlopeDetail {
  readonly slipDepthFt: number;
  readonly seepageDepthRatio: number | null;
  readonly effectiveRu: number;
  readonly porePressurePsf: number;
  readonly overburdenPsf: number;
  readonly normalStressStaticPsf: number;
  readonly effectiveNormalStaticPsf: number;
  readonly drivingShearStaticPsf: number;
  readonly resistingShearStaticPsf: number;
  readonly fsStatic: number;
  readonly normalStressSeismicPsf: number | null;
  readonly effectiveNormalSeismicPsf: number | null;
  readonly drivingShearSeismicPsf: number | null;
  readonly resistingShearSeismicPsf: number | null;
  readonly fsSeismic: number | null;
}

export interface CircularBishopDetail {
  readonly searchMode: "explicit" | "grid_search";
  readonly nSlicesRequested: number;
  readonly trialsEvaluated: number;
  readonly staticResult: CircularSliceSolve;
  readonly seismicResult: CircularSliceSolve | null;
  readonly governingResult: CircularSliceSolve;
}

export interface SlopeStabilityDetail {
  readonly mode: SlopeStabilityMode;
  readonly mark: string | null;
  readonly status: SlopeStabilityStatus;
  readonly staticPass: boolean;
  readonly seismicPass: boolean | null;
  readonly slopeHeightFt: number;
  readonly slopeAngleDeg: number;
  readonly horizontalToVertical: number;
  readonly slopeLengthFt: number;
  readonly surchargePsf: number;
  readonly cPsf: number;
  readonly phiDeg: number;
  readonly gammaPcf: number;
  readonly ru: number;
  readonly kh: number;
  readonly requiredFsStatic: number;
  readonly requiredFsSeismic: number;
  readonly fsStatic: number;
  readonly fsSeismic: number | null;
  readonly governingFs: number;
  readonly infinite: InfiniteSlopeDetail | null;
  readonly circular: CircularBishopDetail | null;
}

// ---------------------------------------------------------------------------
// Geometry & Pure Physics Helpers
// ---------------------------------------------------------------------------

function roundTo(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

/** Piecewise-linear ground profile elevation y_ground(x) with toe at (0, 0) and crest at (L, H). */
function groundElevAt(x: number, heightFt: number, slopeLengthFt: number): number {
  if (x <= 0) return 0;
  if (x >= slopeLengthFt) return heightFt;
  return (x / slopeLengthFt) * heightFt;
}

/** Exact average ground elevation over [xL, xR] via piecewise-linear integration. */
function averageGroundElev(xL: number, xR: number, heightFt: number, slopeLengthFt: number): number {
  const width = xR - xL;
  if (width <= 0) return groundElevAt(xL, heightFt, slopeLengthFt);
  const pts: number[] = [xL];
  if (xL < 0 && 0 < xR) pts.push(0);
  if (xL < slopeLengthFt && slopeLengthFt < xR) pts.push(slopeLengthFt);
  pts.push(xR);
  let area = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (a === undefined || b === undefined) continue;
    const ya = groundElevAt(a, heightFt, slopeLengthFt);
    const yb = groundElevAt(b, heightFt, slopeLengthFt);
    area += 0.5 * (ya + yb) * (b - a);
  }
  return area / width;
}

/** Exact analytic intersections of lower circular arc y = yc - sqrt(R^2 - (x - xc)^2) with ground profile. */
function circleGroundInterval(
  xc: number,
  yc: number,
  radius: number,
  heightFt: number,
  slopeLengthFt: number,
): readonly [number, number] | null {
  const r2 = radius * radius;
  const rawXs: number[] = [];
  const eps = 1e-7;

  // 1. Lower flat (x <= 0, y = 0) on lower arc (yc >= 0)
  if (yc >= -eps) {
    const disc = r2 - yc * yc;
    if (disc >= 0) {
      const root = Math.sqrt(Math.max(0, disc));
      for (const x of [xc - root, xc + root]) {
        if (x <= eps) rawXs.push(Math.min(0, x));
      }
    }
  }

  // 2. Slope face (0 <= x <= L, y = m * x)
  const m = heightFt / slopeLengthFt;
  const a = 1 + m * m;
  const b = -2 * (xc + m * yc);
  const c = xc * xc + yc * yc - r2;
  const discFace = b * b - 4 * a * c;
  if (discFace >= 0) {
    const sqrtD = Math.sqrt(Math.max(0, discFace));
    for (const x of [(-b - sqrtD) / (2 * a), (-b + sqrtD) / (2 * a)]) {
      if (x >= -eps && x <= slopeLengthFt + eps) {
        const clampedX = Math.max(0, Math.min(slopeLengthFt, x));
        const y = m * clampedX;
        if (y <= yc + eps) rawXs.push(clampedX);
      }
    }
  }

  // 3. Upper crest (x >= L, y = H) on lower arc (H <= yc)
  if (yc >= heightFt - eps) {
    const dy = heightFt - yc;
    const discCrest = r2 - dy * dy;
    if (discCrest >= 0) {
      const root = Math.sqrt(Math.max(0, discCrest));
      for (const x of [xc - root, xc + root]) {
        if (x >= slopeLengthFt - eps) rawXs.push(Math.max(slopeLengthFt, x));
      }
    }
  }

  if (rawXs.length < 2) return null;
  rawXs.sort((p, q) => p - q);
  const uniqueXs: number[] = [];
  for (const x of rawXs) {
    const prev = uniqueXs[uniqueXs.length - 1];
    if (prev === undefined || x - prev > 1e-5) {
      uniqueXs.push(x);
    }
  }
  if (uniqueXs.length < 2) return null;

  // Pick the valid contiguous interval [xA, xB] where ground lies strictly above the lower arc.
  let bestInterval: readonly [number, number] | null = null;
  let bestSpan = 0;
  for (let i = 0; i < uniqueXs.length - 1; i++) {
    const xA = uniqueXs[i];
    const xB = uniqueXs[i + 1];
    if (xA === undefined || xB === undefined) continue;
    const span = xB - xA;
    if (span <= 1e-4) continue;
    const xm = 0.5 * (xA + xB);
    const dx = xm - xc;
    if (Math.abs(dx) >= radius) continue;
    const yArc = yc - Math.sqrt(Math.max(0, r2 - dx * dx));
    const yGnd = groundElevAt(xm, heightFt, slopeLengthFt);
    if (yGnd - yArc > 1e-4 && xB > 1e-3 && span > bestSpan) {
      bestSpan = span;
      bestInterval = [xA, xB];
    }
  }

  return bestInterval;
}

/**
 * Evaluate a single circular slip surface by BOTH Ordinary Method of Slices
 * (Fellenius) and Simplified Bishop fixed-point iteration.
 */
export function evaluateCircularSlip(params: {
  readonly heightFt: number;
  readonly slopeLengthFt: number;
  readonly surchargePsf: number;
  readonly cPsf: number;
  readonly phiDeg: number;
  readonly gammaPcf: number;
  readonly ru: number;
  readonly kh: number;
  readonly nSlices: number;
  readonly centerXFt: number;
  readonly centerYFt: number;
  readonly radiusFt: number;
  readonly enforceMAlphaGuard: boolean;
}): CircularSliceSolve | null {
  const {
    heightFt,
    slopeLengthFt,
    surchargePsf,
    cPsf,
    phiDeg,
    gammaPcf,
    ru,
    kh,
    nSlices,
    centerXFt: xc,
    centerYFt: yc,
    radiusFt: R,
    enforceMAlphaGuard,
  } = params;

  const interval = circleGroundInterval(xc, yc, R, heightFt, slopeLengthFt);
  if (!interval) return null;
  const [xMin, xMax] = interval;
  const span = xMax - xMin;
  if (span < 0.05 * heightFt) return null;

  const tanPhi = Math.tan(phiDeg * DEG_TO_RAD);
  const b = span / nSlices;
  const r2 = R * R;

  const rawSlices: {
    index: number;
    xLeftFt: number;
    xMidFt: number;
    xRightFt: number;
    widthFt: number;
    midHeightFt: number;
    baseElevFt: number;
    topElevFt: number;
    sinAlpha: number;
    cosAlpha: number;
    alphaDeg: number;
    baseArcLengthFt: number;
    weightLbPerFt: number;
    surchargeLbPerFt: number;
    porePressurePsf: number;
    poreForceLbPerFt: number;
    leverRatio: number;
  }[] = [];

  let sumDriving = 0;
  let sumOmsResisting = 0;
  let totalWeightLb = 0;

  for (let i = 0; i < nSlices; i++) {
    const xL = xMin + i * b;
    const xR = xL + b;
    const xM = 0.5 * (xL + xR);
    const dx = xM - xc;
    const radTerm = r2 - dx * dx;
    if (radTerm <= 1e-8) return null;
    const dyDown = Math.sqrt(radTerm);
    const yBase = yc - dyDown;
    const yTop = averageGroundElev(xL, xR, heightFt, slopeLengthFt);
    const h = yTop - yBase;
    if (h <= 1e-6) continue;

    const sinAlpha = dx / R;
    const cosAlpha = dyDown / R;
    if (cosAlpha <= 1e-4) return null;
    const alphaDeg = Math.asin(Math.max(-1, Math.min(1, sinAlpha))) * RAD_TO_DEG;
    const lBase = b / cosAlpha;

    const soilWeight = gammaPcf * b * h;
    const surchargeWidth = Math.max(0, xR - Math.max(xL, slopeLengthFt));
    const surchargeWeight = surchargePsf * surchargeWidth;
    const W = soilWeight + surchargeWeight;

    const u = ru * gammaPcf * h;
    const U = u * lBase;

    const soilCentroidY = 0.5 * (yTop + yBase);
    const centroidY = W > 0 ? (soilWeight * soilCentroidY + surchargeWeight * heightFt) / W : soilCentroidY;
    const leverRatio = (yc - centroidY) / R;

    const effNormalOms = Math.max(0, W * cosAlpha - U);
    sumOmsResisting += cPsf * lBase + effNormalOms * tanPhi;
    sumDriving += W * sinAlpha + kh * W * leverRatio;
    totalWeightLb += W;

    rawSlices.push({
      index: rawSlices.length + 1,
      xLeftFt: xL,
      xMidFt: xM,
      xRightFt: xR,
      widthFt: b,
      midHeightFt: h,
      baseElevFt: yBase,
      topElevFt: yTop,
      sinAlpha,
      cosAlpha,
      alphaDeg,
      baseArcLengthFt: lBase,
      weightLbPerFt: W,
      surchargeLbPerFt: surchargeWeight,
      porePressurePsf: u,
      poreForceLbPerFt: U,
      leverRatio,
    });
  }

  if (rawSlices.length < Math.max(3, Math.floor(nSlices * 0.5))) return null;
  if (sumDriving <= 1e-3 || totalWeightLb <= 0) return null;

  const fsFellenius = sumOmsResisting / sumDriving;
  if (!Number.isFinite(fsFellenius) || fsFellenius <= 0) return null;

  // Simplified Bishop fixed-point iteration
  let fs = Math.max(0.25, fsFellenius);
  let converged = false;
  let iterations = 0;
  let minMAlpha = Number.POSITIVE_INFINITY;
  let sumBishopResisting = 0;
  let mAlphas: number[] = [];

  for (let k = 1; k <= BISHOP_MAX_ITERATIONS; k++) {
    iterations = k;
    let res = 0;
    let currentMinMAlpha = Number.POSITIVE_INFINITY;
    const currentMAlphas: number[] = [];

    for (const s of rawSlices) {
      const mAlpha = s.cosAlpha + (s.sinAlpha * tanPhi) / fs;
      if (mAlpha < currentMinMAlpha) currentMinMAlpha = mAlpha;
      currentMAlphas.push(mAlpha);
      if (mAlpha <= 1e-6) {
        return null;
      }
      const numer = Math.max(0, cPsf * s.widthFt + (s.weightLbPerFt - s.porePressurePsf * s.widthFt) * tanPhi);
      res += numer / mAlpha;
    }

    const fsNext = res / sumDriving;
    if (!Number.isFinite(fsNext) || fsNext <= 0) return null;

    minMAlpha = currentMinMAlpha;
    sumBishopResisting = res;
    mAlphas = currentMAlphas;

    if (Math.abs(fsNext - fs) < BISHOP_TOLERANCE) {
      fs = fsNext;
      converged = true;
      break;
    }
    // Damped update only if oscillation were to occur; pure fixed-point otherwise.
    fs = k > 40 ? 0.5 * (fs + fsNext) : fsNext;
  }

  const mAlphaGuardPassed = minMAlpha > BISHOP_MIN_M_ALPHA;
  if (enforceMAlphaGuard && (!mAlphaGuardPassed || !converged)) {
    return null;
  }

  const slices: SlopeStabilitySlice[] = rawSlices.map((s, idx) => ({
    index: s.index,
    xLeftFt: roundTo(s.xLeftFt, 4),
    xMidFt: roundTo(s.xMidFt, 4),
    xRightFt: roundTo(s.xRightFt, 4),
    widthFt: roundTo(s.widthFt, 4),
    midHeightFt: roundTo(s.midHeightFt, 4),
    baseElevFt: roundTo(s.baseElevFt, 4),
    topElevFt: roundTo(s.topElevFt, 4),
    alphaDeg: roundTo(s.alphaDeg, 3),
    baseArcLengthFt: roundTo(s.baseArcLengthFt, 4),
    weightLbPerFt: roundTo(s.weightLbPerFt, 2),
    surchargeLbPerFt: roundTo(s.surchargeLbPerFt, 2),
    porePressurePsf: roundTo(s.porePressurePsf, 2),
    poreForceLbPerFt: roundTo(s.poreForceLbPerFt, 2),
    leverRatio: roundTo(s.leverRatio, 5),
    mAlpha: roundTo(mAlphas[idx] ?? 1, 5),
  }));

  return {
    centerXFt: roundTo(xc, 4),
    centerYFt: roundTo(yc, 4),
    radiusFt: roundTo(R, 4),
    entryXFt: roundTo(xMin, 4),
    exitXFt: roundTo(xMax, 4),
    sliceCount: slices.length,
    fsBishop: fs,
    fsFellenius,
    bishopIterations: iterations,
    bishopConverged: converged,
    minMAlpha,
    mAlphaGuardPassed,
    drivingMomentKipFtPerFt: (R * sumDriving) / 1000,
    resistingMomentBishopKipFtPerFt: (R * sumBishopResisting) / 1000,
    resistingMomentFelleniusKipFtPerFt: (R * sumOmsResisting) / 1000,
    totalWeightKipPerFt: totalWeightLb / 1000,
    slices,
  };
}

/**
 * Deterministic two-stage critical slip circle search (coarse grid over toe &
 * base circles + two-level 5x5x5 local refinement). Identical across runs and platforms.
 */
function searchCriticalCircle(params: {
  readonly heightFt: number;
  readonly slopeLengthFt: number;
  readonly surchargePsf: number;
  readonly cPsf: number;
  readonly phiDeg: number;
  readonly gammaPcf: number;
  readonly ru: number;
  readonly kh: number;
  readonly nSlices: number;
}): { readonly best: CircularSliceSolve; readonly trialsEvaluated: number } {
  const { heightFt: H, slopeLengthFt: L } = params;

  const xMinGrid = -0.6 * H;
  const xMaxGrid = L + 0.35 * H;
  const nx = 15;
  const dx = (xMaxGrid - xMinGrid) / (nx - 1);

  const yMinGrid = 0.85 * H;
  const yMaxGrid = 2.85 * H;
  const ny = 11;
  const dy = (yMaxGrid - yMinGrid) / (ny - 1);

  let best: CircularSliceSolve | null = null;
  let trials = 0;

  const tryCircle = (xc: number, yc: number, r: number): void => {
    if (r <= 0.3 * H || r <= yc - H + 0.05 * H) return;
    trials += 1;
    const res = evaluateCircularSlip({
      ...params,
      centerXFt: xc,
      centerYFt: yc,
      radiusFt: r,
      enforceMAlphaGuard: true,
    });
    if (!res) return;
    if (!best || res.fsBishop < best.fsBishop - 1e-9) {
      best = res;
    }
  };

  // Stage 1: Coarse deterministic grid covering face, toe, and base circles.
  for (let ix = 0; ix < nx; ix++) {
    const xc = xMinGrid + ix * dx;
    for (let iy = 0; iy < ny; iy++) {
      const yc = yMinGrid + iy * dy;
      const rToe = Math.hypot(xc, yc);
      // Face & toe circles plus shallow/moderate base circles below toe
      const candidateRadii = [
        0.92 * rToe,
        rToe,
        Math.max(rToe, yc + 0.1 * H),
        Math.max(rToe, yc + 0.25 * H),
        Math.max(rToe, yc + 0.45 * H),
      ];
      for (const r of candidateRadii) {
        tryCircle(xc, yc, r);
      }
    }
  }

  if (!best) {
    throw new Error("Could not locate a valid circular slip surface satisfying m_alpha > 0.2 for the given slope parameters.");
  }

  // Stage 2: Two deterministic local refinement passes (5x5x5 around current optimum).
  let stepX = dx * 0.5;
  let stepY = dy * 0.5;
  let stepR = 0.12 * H;

  for (let pass = 0; pass < 2; pass++) {
    const center = best as CircularSliceSolve;
    const baseXc = center.centerXFt;
    const baseYc = center.centerYFt;
    const baseR = center.radiusFt;
    for (let ox = -2; ox <= 2; ox++) {
      for (let oy = -2; oy <= 2; oy++) {
        for (let or = -2; or <= 2; or++) {
          if (ox === 0 && oy === 0 && or === 0) continue;
          tryCircle(baseXc + ox * stepX, baseYc + oy * stepY, baseR + or * stepR);
        }
      }
    }
    stepX *= 0.35;
    stepY *= 0.35;
    stepR *= 0.35;
  }

  return { best: best as CircularSliceSolve, trialsEvaluated: trials };
}

/** Pure deterministic solver for `civil.slope_stability`. */
export function solveSlopeStability(raw: SlopeStabilityInput): SlopeStabilityDetail {
  const input = slopeStabilityInputSchema.parse(raw);

  const slopeAngleDeg =
    input.slope_angle_deg !== undefined
      ? input.slope_angle_deg
      : Math.atan(1 / (input.horizontal_to_vertical ?? 1)) * RAD_TO_DEG;
  const betaRad = slopeAngleDeg * DEG_TO_RAD;
  const tanBeta = Math.tan(betaRad);
  const horizontalToVertical =
    input.horizontal_to_vertical !== undefined ? input.horizontal_to_vertical : 1 / tanBeta;
  const slopeLengthFt = input.slope_height_ft / tanBeta;

  if (input.mode === "infinite_slope") {
    const z = input.slip_depth_ft;
    if (z === undefined) {
      throw new Error("infinite_slope mode requires slip_depth_ft.");
    }
    const sinB = Math.sin(betaRad);
    const cosB = Math.cos(betaRad);
    const cos2B = cosB * cosB;
    const sinCosB = sinB * cosB;
    const tanPhi = Math.tan(input.phi_deg * DEG_TO_RAD);

    const overburdenPsf = input.gamma_pcf * z + input.surcharge_psf;
    const porePressurePsf =
      input.seepage_depth_ratio !== undefined
        ? input.seepage_depth_ratio * WATER_UNIT_WEIGHT_PCF * z * cos2B
        : input.ru * input.gamma_pcf * z;
    const effectiveRu = porePressurePsf / (input.gamma_pcf * z);

    const normalStressStaticPsf = overburdenPsf * cos2B;
    const effectiveNormalStaticPsf = Math.max(0, normalStressStaticPsf - porePressurePsf);
    const drivingShearStaticPsf = overburdenPsf * sinCosB;
    const resistingShearStaticPsf = input.c_psf + effectiveNormalStaticPsf * tanPhi;
    const fsStatic = resistingShearStaticPsf / drivingShearStaticPsf;

    let normalStressSeismicPsf: number | null = null;
    let effectiveNormalSeismicPsf: number | null = null;
    let drivingShearSeismicPsf: number | null = null;
    let resistingShearSeismicPsf: number | null = null;
    let fsSeismic: number | null = null;

    if (input.kh > 0) {
      normalStressSeismicPsf = normalStressStaticPsf - input.kh * overburdenPsf * sinCosB;
      effectiveNormalSeismicPsf = Math.max(0, normalStressSeismicPsf - porePressurePsf);
      drivingShearSeismicPsf = drivingShearStaticPsf + input.kh * overburdenPsf * cos2B;
      resistingShearSeismicPsf = input.c_psf + effectiveNormalSeismicPsf * tanPhi;
      fsSeismic = resistingShearSeismicPsf / drivingShearSeismicPsf;
    }

    const staticPass = fsStatic >= input.required_fs_static;
    const seismicPass = fsSeismic === null ? null : fsSeismic >= input.required_fs_seismic;
    const status: SlopeStabilityStatus = staticPass && (seismicPass ?? true) ? "pass" : "fail";
    const governingFs = fsSeismic !== null ? fsSeismic : fsStatic;

    return {
      mode: "infinite_slope",
      mark: input.mark ?? null,
      status,
      staticPass,
      seismicPass,
      slopeHeightFt: input.slope_height_ft,
      slopeAngleDeg,
      horizontalToVertical,
      slopeLengthFt,
      surchargePsf: input.surcharge_psf,
      cPsf: input.c_psf,
      phiDeg: input.phi_deg,
      gammaPcf: input.gamma_pcf,
      ru: effectiveRu,
      kh: input.kh,
      requiredFsStatic: input.required_fs_static,
      requiredFsSeismic: input.required_fs_seismic,
      fsStatic,
      fsSeismic,
      governingFs,
      infinite: {
        slipDepthFt: z,
        seepageDepthRatio: input.seepage_depth_ratio ?? null,
        effectiveRu,
        porePressurePsf,
        overburdenPsf,
        normalStressStaticPsf,
        effectiveNormalStaticPsf,
        drivingShearStaticPsf,
        resistingShearStaticPsf,
        fsStatic,
        normalStressSeismicPsf,
        effectiveNormalSeismicPsf,
        drivingShearSeismicPsf,
        resistingShearSeismicPsf,
        fsSeismic,
      },
      circular: null,
    };
  }

  // Circular slip (Fellenius OMS + Simplified Bishop)
  const common = {
    heightFt: input.slope_height_ft,
    slopeLengthFt,
    surchargePsf: input.surcharge_psf,
    cPsf: input.c_psf,
    phiDeg: input.phi_deg,
    gammaPcf: input.gamma_pcf,
    ru: input.ru,
    nSlices: input.n_slices,
  };

  let staticResult: CircularSliceSolve;
  let seismicResult: CircularSliceSolve | null = null;
  let trialsEvaluated = 0;
  const searchMode = input.slip_circle ? "explicit" : "grid_search";

  if (input.slip_circle) {
    const stat = evaluateCircularSlip({
      ...common,
      kh: 0,
      centerXFt: input.slip_circle.center_x_ft,
      centerYFt: input.slip_circle.center_y_ft,
      radiusFt: input.slip_circle.radius_ft,
      enforceMAlphaGuard: false,
    });
    if (!stat) {
      throw new Error(
        `Explicit slip circle (${input.slip_circle.center_x_ft}, ${input.slip_circle.center_y_ft}), R=${input.slip_circle.radius_ft} ft does not intersect the slope with a valid positive driving mass.`,
      );
    }
    staticResult = stat;
    trialsEvaluated = 1;

    if (input.kh > 0) {
      const seis = evaluateCircularSlip({
        ...common,
        kh: input.kh,
        centerXFt: input.slip_circle.center_x_ft,
        centerYFt: input.slip_circle.center_y_ft,
        radiusFt: input.slip_circle.radius_ft,
        enforceMAlphaGuard: false,
      });
      if (!seis) {
        throw new Error(
          `Explicit slip circle (${input.slip_circle.center_x_ft}, ${input.slip_circle.center_y_ft}), R=${input.slip_circle.radius_ft} ft failed to converge under pseudostatic kh = ${input.kh}.`,
        );
      }
      seismicResult = seis;
      trialsEvaluated = 2;
    }
  } else {
    const staticSearch = searchCriticalCircle({ ...common, kh: 0 });
    staticResult = staticSearch.best;
    trialsEvaluated += staticSearch.trialsEvaluated;

    if (input.kh > 0) {
      const seismicSearch = searchCriticalCircle({ ...common, kh: input.kh });
      seismicResult = seismicSearch.best;
      trialsEvaluated += seismicSearch.trialsEvaluated;
    }
  }

  const governingResult = seismicResult ?? staticResult;
  const fsStatic = staticResult.fsBishop;
  const fsSeismic = seismicResult ? seismicResult.fsBishop : null;
  const staticPass = fsStatic >= input.required_fs_static;
  const seismicPass = fsSeismic === null ? null : fsSeismic >= input.required_fs_seismic;
  const status: SlopeStabilityStatus = staticPass && (seismicPass ?? true) ? "pass" : "fail";

  return {
    mode: "circular_bishop",
    mark: input.mark ?? null,
    status,
    staticPass,
    seismicPass,
    slopeHeightFt: input.slope_height_ft,
    slopeAngleDeg,
    horizontalToVertical,
    slopeLengthFt,
    surchargePsf: input.surcharge_psf,
    cPsf: input.c_psf,
    phiDeg: input.phi_deg,
    gammaPcf: input.gamma_pcf,
    ru: input.ru,
    kh: input.kh,
    requiredFsStatic: input.required_fs_static,
    requiredFsSeismic: input.required_fs_seismic,
    fsStatic,
    fsSeismic,
    governingFs: governingResult.fsBishop,
    infinite: null,
    circular: {
      searchMode,
      nSlicesRequested: input.n_slices,
      trialsEvaluated,
      staticResult,
      seismicResult,
      governingResult,
    },
  };
}

// ---------------------------------------------------------------------------
// Calc Output Builder (`defineCalc`)
// ---------------------------------------------------------------------------

export function runSlopeStability(input: ParsedSlopeStabilityInput): CalcOutput<SlopeStabilityDetail> {
  const detail = solveSlopeStability(input);
  const govCirc = detail.circular?.governingResult ?? null;

  const issues: { readonly severity: "error" | "warning" | "info"; readonly message: string; readonly cite: readonly CivilCitation[] }[] = [
    { severity: "info", message: SLOPE_STABILITY_REVIEW_NOTICE, cite: [USACE_EM_1110_2_1902_CITATION] },
  ];

  if (!detail.staticPass) {
    issues.push({
      severity: "warning",
      message: `Static Factor of Safety (${detail.fsStatic.toFixed(3)}) is below the required target (${detail.requiredFsStatic.toFixed(2)}).`,
      cite: [USACE_EM_1110_2_1902_CITATION],
    });
  }
  if (detail.seismicPass === false && detail.fsSeismic !== null) {
    issues.push({
      severity: "warning",
      message: `Pseudostatic seismic Factor of Safety (${detail.fsSeismic.toFixed(3)} at kh = ${detail.kh}) is below the required target (${detail.requiredFsSeismic.toFixed(2)}).`,
      cite: [USACE_EM_1110_2_1902_CITATION, FHWA_GEC11_CITATION],
    });
  }
  if (govCirc && !govCirc.mAlphaGuardPassed) {
    issues.push({
      severity: "warning",
      message: `Explicit slip circle has minimum m_alpha = ${govCirc.minMAlpha.toFixed(3)} <= ${BISHOP_MIN_M_ALPHA}; Bishop normal force assumptions may be unreliable near the toe exit.`,
      cite: [DUNCAN_WRIGHT_BRANDON_CITATION],
    });
  }
  if (govCirc && !govCirc.bishopConverged) {
    issues.push({
      severity: "warning",
      message: `Simplified Bishop did not reach tolerance ${BISHOP_TOLERANCE} within ${BISHOP_MAX_ITERATIONS} iterations.`,
      cite: [DUNCAN_WRIGHT_BRANDON_CITATION],
    });
  }

  const steps: { readonly label: string; readonly detail: string; readonly cite: readonly CivilCitation[] }[] = [
    {
      label: "Slope geometry & soil strength",
      detail: `H = ${detail.slopeHeightFt.toFixed(2)} ft, slope angle beta = ${detail.slopeAngleDeg.toFixed(2)} deg (${detail.horizontalToVertical.toFixed(2)}H:1V, run L = ${detail.slopeLengthFt.toFixed(2)} ft), surcharge q = ${detail.surchargePsf.toFixed(1)} psf; soil c' = ${detail.cPsf.toFixed(1)} psf, phi' = ${detail.phiDeg.toFixed(1)} deg, gamma = ${detail.gammaPcf.toFixed(1)} pcf, ru = ${detail.ru.toFixed(3)}, kh = ${detail.kh.toFixed(3)}.`,
      cite: [USACE_EM_1110_2_1902_CITATION],
    },
  ];

  if (detail.infinite) {
    const inf = detail.infinite;
    steps.push({
      label: "Infinite slope static equilibrium",
      detail: `z = ${inf.slipDepthFt.toFixed(2)} ft, sigma_v = ${inf.overburdenPsf.toFixed(1)} psf, u = ${inf.porePressurePsf.toFixed(1)} psf, sigma_n' = ${inf.effectiveNormalStaticPsf.toFixed(1)} psf; tau_r = ${inf.resistingShearStaticPsf.toFixed(2)} psf, tau_d = ${inf.drivingShearStaticPsf.toFixed(2)} psf -> FS_static = ${inf.fsStatic.toFixed(4)} (target >= ${detail.requiredFsStatic.toFixed(2)}: ${detail.staticPass ? "PASS" : "FAIL"}).`,
      cite: [DUNCAN_WRIGHT_BRANDON_CITATION, USACE_EM_1110_2_1902_CITATION],
    });
    if (inf.fsSeismic !== null && inf.resistingShearSeismicPsf !== null && inf.drivingShearSeismicPsf !== null) {
      steps.push({
        label: "Infinite slope pseudostatic seismic equilibrium",
        detail: `kh = ${detail.kh.toFixed(3)}: tau_r,seis = ${inf.resistingShearSeismicPsf.toFixed(2)} psf, tau_d,seis = ${inf.drivingShearSeismicPsf.toFixed(2)} psf -> FS_seismic = ${inf.fsSeismic.toFixed(4)} (target >= ${detail.requiredFsSeismic.toFixed(2)}: ${detail.seismicPass ? "PASS" : "FAIL"}).`,
        cite: [FHWA_GEC11_CITATION, USACE_EM_1110_2_1902_CITATION],
      });
    }
  } else if (detail.circular) {
    const circ = detail.circular;
    const st = circ.staticResult;
    steps.push({
      label: "Circular slip static equilibrium (OMS & Simplified Bishop)",
      detail: `${circ.searchMode === "explicit" ? "Explicit" : `Critical (${circ.trialsEvaluated} trials)`} circle center (${st.centerXFt.toFixed(2)}, ${st.centerYFt.toFixed(2)}) ft, R = ${st.radiusFt.toFixed(2)} ft, ${st.sliceCount} slices: M_d = ${st.drivingMomentKipFtPerFt.toFixed(2)} kip-ft/ft, M_r(OMS) = ${st.resistingMomentFelleniusKipFtPerFt.toFixed(2)} kip-ft/ft -> FS_fellenius = ${st.fsFellenius.toFixed(4)}; M_r(Bishop) = ${st.resistingMomentBishopKipFtPerFt.toFixed(2)} kip-ft/ft -> FS_bishop = ${st.fsBishop.toFixed(4)} in ${st.bishopIterations} iterations (min m_alpha = ${st.minMAlpha.toFixed(3)}; target >= ${detail.requiredFsStatic.toFixed(2)}: ${detail.staticPass ? "PASS" : "FAIL"}).`,
      cite: [USACE_EM_1110_2_1902_CITATION, DUNCAN_WRIGHT_BRANDON_CITATION],
    });
    if (circ.seismicResult) {
      const se = circ.seismicResult;
      steps.push({
        label: "Circular slip pseudostatic seismic equilibrium (OMS & Simplified Bishop)",
        detail: `kh = ${detail.kh.toFixed(3)}, circle (${se.centerXFt.toFixed(2)}, ${se.centerYFt.toFixed(2)}) ft, R = ${se.radiusFt.toFixed(2)} ft: M_d = ${se.drivingMomentKipFtPerFt.toFixed(2)} kip-ft/ft, FS_fellenius = ${se.fsFellenius.toFixed(4)}, FS_bishop = ${se.fsBishop.toFixed(4)} in ${se.bishopIterations} iterations (min m_alpha = ${se.minMAlpha.toFixed(3)}; target >= ${detail.requiredFsSeismic.toFixed(2)}: ${detail.seismicPass ? "PASS" : "FAIL"}).`,
        cite: [FHWA_GEC11_CITATION, USACE_EM_1110_2_1902_CITATION],
      });
    }
  }

  return {
    values: [
      { key: "mode", label: "Analysis mode", value: detail.mode, unit: null, cite: [USACE_EM_1110_2_1902_CITATION] },
      { key: "slope_angle_deg", label: "Slope angle beta", value: roundTo(detail.slopeAngleDeg, 3), unit: "deg", cite: [USACE_EM_1110_2_1902_CITATION] },
      { key: "horizontal_to_vertical", label: "Slope inclination (H:V)", value: roundTo(detail.horizontalToVertical, 3), unit: "1", cite: [USACE_EM_1110_2_1902_CITATION] },
      { key: "fs_static", label: "Static Factor of Safety", value: roundTo(detail.fsStatic, 4), unit: "1", cite: [USACE_EM_1110_2_1902_CITATION, DUNCAN_WRIGHT_BRANDON_CITATION] },
      { key: "fs_seismic", label: "Pseudostatic seismic Factor of Safety", value: detail.fsSeismic !== null ? roundTo(detail.fsSeismic, 4) : null, unit: "1", cite: [FHWA_GEC11_CITATION, USACE_EM_1110_2_1902_CITATION] },
      { key: "fs_bishop", label: "Simplified Bishop Factor of Safety", value: govCirc ? roundTo(govCirc.fsBishop, 4) : null, unit: "1", cite: [DUNCAN_WRIGHT_BRANDON_CITATION, FHWA_GEC11_CITATION] },
      { key: "fs_fellenius", label: "Ordinary Method of Slices (Fellenius) FS", value: govCirc ? roundTo(govCirc.fsFellenius, 4) : null, unit: "1", cite: [USACE_EM_1110_2_1902_CITATION, DUNCAN_WRIGHT_BRANDON_CITATION] },
      { key: "critical_center_x_ft", label: "Critical circle center X", value: govCirc ? govCirc.centerXFt : null, unit: "ft", cite: [USACE_EM_1110_2_1902_CITATION] },
      { key: "critical_center_y_ft", label: "Critical circle center Y", value: govCirc ? govCirc.centerYFt : null, unit: "ft", cite: [USACE_EM_1110_2_1902_CITATION] },
      { key: "critical_radius_ft", label: "Critical circle radius R", value: govCirc ? govCirc.radiusFt : null, unit: "ft", cite: [USACE_EM_1110_2_1902_CITATION] },
      { key: "slice_count", label: "Slice count", value: govCirc ? govCirc.sliceCount : null, unit: "1", cite: [USACE_EM_1110_2_1902_CITATION] },
      { key: "bishop_iterations", label: "Bishop iteration count", value: govCirc ? govCirc.bishopIterations : null, unit: "1", cite: [DUNCAN_WRIGHT_BRANDON_CITATION] },
      { key: "driving_moment", label: "Driving moment (per ft width)", value: govCirc ? roundTo(govCirc.drivingMomentKipFtPerFt, 2) : null, unit: "kip.ft", cite: [USACE_EM_1110_2_1902_CITATION] },
      { key: "resisting_moment_bishop", label: "Bishop resisting moment (per ft width)", value: govCirc ? roundTo(govCirc.resistingMomentBishopKipFtPerFt, 2) : null, unit: "kip.ft", cite: [DUNCAN_WRIGHT_BRANDON_CITATION] },
      { key: "resisting_moment_fellenius", label: "Fellenius resisting moment (per ft width)", value: govCirc ? roundTo(govCirc.resistingMomentFelleniusKipFtPerFt, 2) : null, unit: "kip.ft", cite: [USACE_EM_1110_2_1902_CITATION] },
      { key: "required_fs_static", label: "Required static FS", value: detail.requiredFsStatic, unit: "1", cite: [USACE_EM_1110_2_1902_CITATION] },
      { key: "required_fs_seismic", label: "Required seismic FS", value: detail.kh > 0 ? detail.requiredFsSeismic : null, unit: "1", cite: [USACE_EM_1110_2_1902_CITATION] },
      { key: "status", label: "Governing stability compliance", value: detail.status, unit: null, cite: [USACE_EM_1110_2_1902_CITATION] },
    ],
    steps,
    issues,
    detail,
  };
}

export const SLOPE_STABILITY_EXAMPLE: SlopeStabilityInput = {
  mode: "circular_bishop",
  slope_height_ft: 25,
  horizontal_to_vertical: 2.0,
  c_psf: 250,
  phi_deg: 28,
  gamma_pcf: 120,
  ru: 0.1,
  kh: 0,
  n_slices: 20,
  required_fs_static: 1.5,
  mark: "Embankment 2H:1V",
};

// ---------------------------------------------------------------------------
// 4 Pinned Synthetic Reference Cases (v1.0.0)
// ---------------------------------------------------------------------------

export const SLOPE_STABILITY_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: SLOPE_STABILITY_CALC_ID,
    version: SLOPE_STABILITY_CALC_VERSION,
    label: "2H:1V compacted cohesive-frictional embankment (H=25 ft, c'=250 psf, phi'=28 deg, ru=0.1, circular Bishop PASS)",
    inputs: {
      mode: "circular_bishop",
      slope_height_ft: 25,
      horizontal_to_vertical: 2.0,
      c_psf: 250,
      phi_deg: 28,
      gamma_pcf: 120,
      ru: 0.1,
      kh: 0,
      n_slices: 20,
      required_fs_static: 1.5,
    },
    expect: {
      slope_angle_deg: { value: 26.565, unit: "deg", tol: 0.01 },
      fs_static: { value: 1.935, unit: "1", tol: 0.005 },
      fs_bishop: { value: 1.935, unit: "1", tol: 0.005 },
      fs_fellenius: { value: 1.8147, unit: "1", tol: 0.005 },
      slice_count: { value: 20, unit: "1", tol: 0 },
      status: { value: "pass" },
    },
    source: {
      kind: "hand",
      steps: [
        "2H:1V slope geometry: beta = atan(1/2) = 26.565 deg, H = 25 ft, horizontal run L = 50 ft.",
        "Dimensionless stability number c' / (gamma * H) = 250 / (120 * 25) = 0.0833; Bishop-Morgenstern (1960) stability tables for cot(beta)=2.0, phi'=28 deg, ru=0.1 corroborate critical toe-circle FS near 1.93.",
        "On the critical 20-slice circle center (11.34, 51.25) ft, R = 52.49 ft: Md = 1211.86 kip-ft/ft, Mr(OMS) = 2199.17 kip-ft/ft -> FS_fellenius = 1.8147; Mr(Bishop) = 2344.90 kip-ft/ft -> FS_bishop = 1.9350 in 7 iterations (>= 1.50 PASS).",
      ],
    },
  },
  {
    calc: SLOPE_STABILITY_CALC_ID,
    version: SLOPE_STABILITY_CALC_VERSION,
    label: "Steep saturated 1H:1V cut slope (H=30 ft, c'=100 psf, phi'=22 deg, ru=0.35, circular Bishop FAIL)",
    edge: true,
    inputs: {
      mode: "circular_bishop",
      slope_height_ft: 30,
      horizontal_to_vertical: 1.0,
      c_psf: 100,
      phi_deg: 22,
      gamma_pcf: 120,
      ru: 0.35,
      kh: 0,
      n_slices: 20,
      required_fs_static: 1.5,
    },
    expect: {
      slope_angle_deg: { value: 45, unit: "deg", tol: 0.01 },
      fs_static: { value: 0.4784, unit: "1", tol: 0.005 },
      fs_bishop: { value: 0.4784, unit: "1", tol: 0.005 },
      fs_fellenius: { value: 0.445, unit: "1", tol: 0.005 },
      status: { value: "fail" },
    },
    source: {
      kind: "hand",
      steps: [
        "1H:1V steep cut slope: beta = 45 deg, H = 30 ft, L = 30 ft, c' / (gamma * H) = 100 / 3600 = 0.0278.",
        "Elevated pore pressure ru = 0.35 substantially lowers effective normal stress; tan(22 deg) / tan(45 deg) = 0.404 baseline friction contribution.",
        "On the critical 20-slice toe circle center (-11.11, 50.55) ft, R = 51.69 ft: Md = 1039.18 kip-ft/ft, Mr(OMS) = 462.49 kip-ft/ft -> FS_fellenius = 0.4450; Mr(Bishop) = 497.18 kip-ft/ft -> FS_bishop = 0.4784 in 12 iterations (< 1.50 FAIL).",
      ],
    },
  },
  {
    calc: SLOPE_STABILITY_CALC_ID,
    version: SLOPE_STABILITY_CALC_VERSION,
    label: "Pseudostatic seismic 2.5H:1V embankment (H=20 ft, c'=250 psf, phi'=30 deg, kh=0.15, static & seismic PASS)",
    inputs: {
      mode: "circular_bishop",
      slope_height_ft: 20,
      horizontal_to_vertical: 2.5,
      c_psf: 250,
      phi_deg: 30,
      gamma_pcf: 120,
      ru: 0.0,
      kh: 0.15,
      n_slices: 20,
      required_fs_static: 1.5,
      required_fs_seismic: 1.1,
    },
    expect: {
      slope_angle_deg: { value: 21.801, unit: "deg", tol: 0.01 },
      fs_static: { value: 2.7555, unit: "1", tol: 0.005 },
      fs_seismic: { value: 1.9166, unit: "1", tol: 0.005 },
      fs_bishop: { value: 1.9166, unit: "1", tol: 0.005 },
      status: { value: "pass" },
    },
    source: {
      kind: "hand",
      steps: [
        "2.5H:1V embankment: beta = atan(1/2.5) = 21.801 deg, H = 20 ft, L = 50 ft; c' / (gamma * H) = 250 / 2400 = 0.1042, phi' = 30 deg, ru = 0.",
        "Static 20-slice Simplified Bishop search gives FS_static = 2.7555 >= 1.50 (USACE EM 1110-2-1902 Table 3-1 PASS).",
        "Pseudostatic kh = 0.15 adds horizontal driving moment sum(kh * W_i * (yc - y_ci)) on critical seismic circle (13.51, 57.70) ft, R = 59.23 ft: Md = 1450.79 kip-ft/ft, Mr(Bishop) = 2780.62 kip-ft/ft -> FS_seismic = 1.9166 >= 1.10 (PASS).",
      ],
    },
  },
  {
    calc: SLOPE_STABILITY_CALC_ID,
    version: SLOPE_STABILITY_CALC_VERSION,
    label: "Infinite slope shallow translational check (beta=22 deg, z=8 ft, c'=50 psf, phi'=32 deg, ru=0.25, exact closed-form FAIL)",
    edge: true,
    inputs: {
      mode: "infinite_slope",
      slope_height_ft: 25,
      slope_angle_deg: 22,
      slip_depth_ft: 8,
      c_psf: 50,
      phi_deg: 32,
      gamma_pcf: 120,
      ru: 0.25,
      kh: 0,
      required_fs_static: 1.5,
    },
    expect: {
      slope_angle_deg: { value: 22, unit: "deg", tol: 0.001 },
      fs_static: { value: 1.2468, unit: "1", tol: 0.001 },
      status: { value: "fail" },
    },
    source: {
      kind: "hand",
      steps: [
        "Infinite slope closed-form: FS = (c' + (gamma * z * cos^2(beta) - u) * tan(phi')) / (gamma * z * sin(beta) * cos(beta)).",
        "gamma * z = 120 * 8 = 960 psf; u = ru * gamma * z = 0.25 * 960 = 240 psf.",
        "cos(22 deg) = 0.927184, cos^2(22 deg) = 0.859670, sin(22 deg) = 0.374607, tan(32 deg) = 0.624869.",
        "sigma_n' = 960 * 0.859670 - 240 = 585.283 psf; tau_r = 50 + 585.283 * 0.624869 = 415.726 psf.",
        "tau_d = 960 * 0.374607 * 0.927184 = 333.437 psf -> FS = 415.726 / 333.437 = 1.2468 (< 1.50 target -> FAIL).",
      ],
    },
  },
];

export const SLOPE_STABILITY_CALC = defineCalc({
  id: SLOPE_STABILITY_CALC_ID,
  version: SLOPE_STABILITY_CALC_VERSION,
  domain: "civil",
  title: "Geotechnical slope stability (Infinite Slope, Fellenius OMS & Simplified Bishop)",
  summary:
    "Deterministic USACE EM 1110-2-1902 / FHWA GEC-11 slope stability analysis supporting closed-form infinite slope and circular slip Ordinary Method of Slices (Fellenius) plus Simplified Bishop iterative solver with pore-water pressure (ru or parallel seepage), crest surcharge, pseudostatic seismic coefficient (kh), and reproducible critical slip circle search.",
  codeFamily: null,
  needsModel: false,
  input: slopeStabilityInputSchema,
  example: SLOPE_STABILITY_EXAMPLE,
  references: SLOPE_STABILITY_REFERENCES,
  run: (input) => runSlopeStability(input),
});

// ---------------------------------------------------------------------------
// Live Calculation Sheet Block (`CALC_SHEET_POINT`)
// ---------------------------------------------------------------------------

const SHEET_SCALAR_KEYS = [
  "mode",
  "slope_height_ft",
  "slope_angle_deg",
  "horizontal_to_vertical",
  "surcharge_psf",
  "c_psf",
  "phi_deg",
  "gamma_pcf",
  "ru",
  "kh",
  "slip_depth_ft",
  "seepage_depth_ratio",
  "n_slices",
  "slip_center_x_ft",
  "slip_center_y_ft",
  "slip_radius_ft",
  "required_fs_static",
  "required_fs_seismic",
  "mark",
] as const;

const KNOWN_SHEET_KEYS = new Set<string>([...SHEET_SCALAR_KEYS, "useBuiltinFallback"]);

function cleanSheetText(s: string): string {
  return s
    .replace(/\|/g, "/")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/°/g, " deg")
    .replace(/[^\x20-\x7E]/g, " ");
}

function fmt(v: number, places = 2): string {
  return roundTo(v, places).toLocaleString("en-US", {
    minimumFractionDigits: places,
    maximumFractionDigits: places,
  });
}

/** Convert typed `SlopeStabilityInput` to flat scalar block options for `documents.placeCalcBlock`. */
export function slopeStabilitySheetOptions(
  input: SlopeStabilityInput,
): { readonly options: Record<string, string | number> } | { readonly refused: string } {
  const parsed = slopeStabilityInputSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `Slope stability block inputs aren't valid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check them"}`,
    };
  }
  const i = parsed.data;
  const options: Record<string, string | number> = {
    mode: i.mode,
    slope_height_ft: i.slope_height_ft,
    c_psf: i.c_psf,
    phi_deg: i.phi_deg,
    gamma_pcf: i.gamma_pcf,
    ru: i.ru,
    kh: i.kh,
    required_fs_static: i.required_fs_static,
    required_fs_seismic: i.required_fs_seismic,
  };
  if (i.slope_angle_deg !== undefined) options.slope_angle_deg = i.slope_angle_deg;
  if (i.horizontal_to_vertical !== undefined) options.horizontal_to_vertical = i.horizontal_to_vertical;
  if (i.surcharge_psf > 0) options.surcharge_psf = i.surcharge_psf;
  if (i.slip_depth_ft !== undefined) options.slip_depth_ft = i.slip_depth_ft;
  if (i.seepage_depth_ratio !== undefined) options.seepage_depth_ratio = i.seepage_depth_ratio;
  if (i.mode === "circular_bishop") options.n_slices = i.n_slices;
  if (i.slip_circle !== undefined) {
    options.slip_center_x_ft = i.slip_circle.center_x_ft;
    options.slip_center_y_ft = i.slip_circle.center_y_ft;
    options.slip_radius_ft = i.slip_circle.radius_ft;
  }
  if (i.mark !== undefined) options.mark = i.mark;
  return { options };
}

/** Rebuild structured `civil.slope_stability` inputs from flat sheet block options. */
export function slopeStabilityInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_SHEET_KEYS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The slope stability block does not take ${unknown.join(", ")}.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of [
    "mode",
    "slope_height_ft",
    "slope_angle_deg",
    "horizontal_to_vertical",
    "surcharge_psf",
    "c_psf",
    "phi_deg",
    "gamma_pcf",
    "ru",
    "kh",
    "slip_depth_ft",
    "seepage_depth_ratio",
    "n_slices",
    "required_fs_static",
    "required_fs_seismic",
    "mark",
  ] as const) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  if (
    opts.slip_center_x_ft !== undefined ||
    opts.slip_center_y_ft !== undefined ||
    opts.slip_radius_ft !== undefined
  ) {
    inputs.slip_circle = {
      center_x_ft: opts.slip_center_x_ft,
      center_y_ft: opts.slip_center_y_ft,
      radius_ft: opts.slip_radius_ft,
    };
  }
  return { inputs };
}

export function slopeStabilitySheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const rebuilt = slopeStabilityInputsFromOptions(request.options);
  if ("refused" in rebuilt) return rebuilt;
  const parsed = slopeStabilityInputSchema.safeParse(rebuilt.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `Slope stability block options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }
  let r: SlopeStabilityDetail;
  try {
    r = solveSlopeStability(parsed.data);
  } catch (err) {
    return { refused: err instanceof Error ? err.message : String(err) };
  }

  const typed = (
    key: string,
    label: string,
    unit: string,
    value: number,
    basis: string,
    maximumFractionDigits = 3,
  ): CalcSheetInput => ({
    key,
    label: cleanSheetText(label),
    unit,
    bind: { from: "typed", value },
    basis: cleanSheetText(basis),
    maximumFractionDigits,
  });

  const markSuffix = r.mark ? ` - ${r.mark}` : "";
  const modeLabel = r.mode === "circular_bishop" ? "Circular Slip (OMS & Simplified Bishop)" : "Infinite Slope Translational";

  const inputs: CalcSheetInput[] = [
    typed("h", "Slope height H", "ft", r.slopeHeightFt, `${fmt(r.horizontalToVertical, 2)}H:1V (beta = ${fmt(r.slopeAngleDeg, 2)} deg, L = ${fmt(r.slopeLengthFt, 2)} ft)`, 2),
    typed("c", "Effective cohesion c'", "psf", r.cPsf, "Drained shear strength intercept", 1),
    typed("phi", "Friction angle phi'", "deg", r.phiDeg, "Effective internal friction angle", 1),
    typed("gamma", "Unit weight gamma", "lb/ft3", r.gammaPcf, r.surchargePsf > 0 ? `Crest surcharge q = ${fmt(r.surchargePsf, 1)} psf` : "No crest surcharge", 1),
    typed("ru", "Pore pressure ratio ru", "1", roundTo(r.ru, 4), r.infinite?.seepageDepthRatio !== null && r.infinite?.seepageDepthRatio !== undefined ? `Parallel seepage m = hw/z = ${fmt(r.infinite.seepageDepthRatio, 2)}` : "u = ru * gamma * h", 3),
    typed("fs_stat", "Computed static FS", "1", roundTo(r.fsStatic, 4), `${modeLabel}; target >= ${fmt(r.requiredFsStatic, 2)}`, 3),
    typed("req_stat", "Required static FS", "1", r.requiredFsStatic, "USACE EM 1110-2-1902 Table 3-1", 2),
  ];
  if (r.kh > 0 && r.fsSeismic !== null) {
    inputs.push(
      typed("kh", "Seismic coeff kh", "1", r.kh, "Pseudostatic horizontal inertial loading", 3),
      typed("fs_seis", "Computed seismic FS", "1", roundTo(r.fsSeismic, 4), `Target >= ${fmt(r.requiredFsSeismic, 2)}`, 3),
      typed("req_seis", "Required seismic FS", "1", r.requiredFsSeismic, "USACE EM 1110-2-1902 seismic screening", 2),
    );
  }

  const steps: CalcSheetSpec["steps"][number][] = [
    {
      key: "static_ratio",
      label: "Static stability ratio (FS_static / FS_req)",
      formula: "{fs_stat} / {req_stat}",
      unit: "1",
    },
  ];
  if (r.kh > 0 && r.fsSeismic !== null) {
    steps.push({
      key: "seismic_ratio",
      label: "Seismic stability ratio (FS_seismic / FS_req)",
      formula: "{fs_seis} / {req_seis}",
      unit: "1",
    });
  }

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [];

  if (r.circular) {
    const st = r.circular.staticResult;
    const se = r.circular.seismicResult;
    const summaryRows: string[][] = [
      [
        "Static (kh = 0)",
        fmt(st.fsBishop, 3),
        fmt(st.fsFellenius, 3),
        `>= ${fmt(r.requiredFsStatic, 2)}`,
        `${fmt(st.drivingMomentKipFtPerFt, 1)} / ${fmt(st.resistingMomentBishopKipFtPerFt, 1)}`,
        r.staticPass ? "PASS" : "FAIL",
      ],
    ];
    if (se) {
      summaryRows.push([
        `Seismic (kh = ${fmt(r.kh, 2)})`,
        fmt(se.fsBishop, 3),
        fmt(se.fsFellenius, 3),
        `>= ${fmt(r.requiredFsSeismic, 2)}`,
        `${fmt(se.drivingMomentKipFtPerFt, 1)} / ${fmt(se.resistingMomentBishopKipFtPerFt, 1)}`,
        r.seismicPass ? "PASS" : "FAIL",
      ]);
    }
    sections.push({
      title: "Limit-equilibrium stability summary",
      headers: ["Load Case", "FS Bishop", "FS Fellenius", "Target FS", "Md / Mr (kip-ft/ft)", "Status"],
      rows: summaryRows.map((row) => row.map(cleanSheetText)),
    });

    const gov = r.circular.governingResult;
    sections.push({
      title: "Critical slip circle & solver convergence",
      headers: ["Parameter", "Value", "Parameter", "Value"],
      rows: [
        [
          "Search mode",
          r.circular.searchMode === "explicit" ? "Explicit slip circle" : `Deterministic grid (${r.circular.trialsEvaluated} trials)`,
          "Circle center (xc, yc)",
          `(${fmt(gov.centerXFt, 2)}, ${fmt(gov.centerYFt, 2)}) ft`,
        ],
        [
          "Circle radius R",
          `${fmt(gov.radiusFt, 2)} ft`,
          "Toe / crest x-span",
          `${fmt(gov.entryXFt, 2)} ft to ${fmt(gov.exitXFt, 2)} ft`,
        ],
        [
          "Slices / Bishop iters",
          `${gov.sliceCount} slices / ${gov.bishopIterations} iters (${gov.bishopConverged ? "converged" : "max iter"})`,
          "Min m_alpha (guard > 0.2)",
          `${fmt(gov.minMAlpha, 3)} (${gov.mAlphaGuardPassed ? "OK" : "WARN"})`,
        ],
      ].map((row) => row.map(cleanSheetText)),
    });

    // Show 5 evenly sampled representative slices (toe, quarter, mid, three-quarter, crest) to keep sheet compact
    const allSlices = gov.slices;
    const sampleIdxs = Array.from(
      new Set([
        0,
        Math.floor((allSlices.length - 1) * 0.25),
        Math.floor((allSlices.length - 1) * 0.5),
        Math.floor((allSlices.length - 1) * 0.75),
        allSlices.length - 1,
      ]),
    ).filter((idx) => idx >= 0 && idx < allSlices.length);
    sections.push({
      title: `Representative slice table (5 of ${allSlices.length} slices)`,
      headers: ["Slice", "x_mid (ft)", "h (ft)", "alpha (deg)", "W (lb/ft)", "u (psf)", "m_alpha"],
      rows: sampleIdxs.flatMap((idx) => {
        const s = allSlices[idx];
        if (!s) return [];
        return [[
          String(s.index),
          fmt(s.xMidFt, 2),
          fmt(s.midHeightFt, 2),
          fmt(s.alphaDeg, 1),
          fmt(s.weightLbPerFt, 0),
          fmt(s.porePressurePsf, 1),
          fmt(s.mAlpha, 3),
        ].map(cleanSheetText)];
      }),
    });
  } else if (r.infinite) {
    const inf = r.infinite;
    const rows: string[][] = [
      [
        "Static (kh = 0)",
        fmt(inf.effectiveNormalStaticPsf, 1),
        fmt(inf.drivingShearStaticPsf, 1),
        fmt(inf.resistingShearStaticPsf, 1),
        fmt(inf.fsStatic, 3),
        `>= ${fmt(r.requiredFsStatic, 2)}`,
        r.staticPass ? "PASS" : "FAIL",
      ],
    ];
    if (inf.fsSeismic !== null && inf.effectiveNormalSeismicPsf !== null && inf.drivingShearSeismicPsf !== null && inf.resistingShearSeismicPsf !== null) {
      rows.push([
        `Seismic (kh = ${fmt(r.kh, 2)})`,
        fmt(inf.effectiveNormalSeismicPsf, 1),
        fmt(inf.drivingShearSeismicPsf, 1),
        fmt(inf.resistingShearSeismicPsf, 1),
        fmt(inf.fsSeismic, 3),
        `>= ${fmt(r.requiredFsSeismic, 2)}`,
        r.seismicPass ? "PASS" : "FAIL",
      ]);
    }
    sections.push({
      title: `Infinite slope plane stresses (z = ${fmt(inf.slipDepthFt, 2)} ft, u = ${fmt(inf.porePressurePsf, 1)} psf)`,
      headers: ["Load Case", "sigma_n' (psf)", "tau_d (psf)", "tau_r (psf)", "FS", "Target", "Status"],
      rows: rows.map((row) => row.map(cleanSheetText)),
    });
  }

  const resultKey = r.kh > 0 && r.fsSeismic !== null ? "seismic_ratio" : "static_ratio";

  return {
    template: SLOPE_STABILITY_SHEET_ID,
    title: cleanSheetText(`Geotechnical Slope Stability (${r.status.toUpperCase()})${markSuffix}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    citations: [
      { section: "USACE EM 1110-2-1902 Table 3-1 & App. C", edition: "2003", note: cleanSheetText("Minimum static (1.5) and seismic (1.1) FS targets and limit-equilibrium slice methods") },
      { section: "FHWA GEC-11 / Duncan-Wright-Brandon (2014)", note: cleanSheetText("Simplified Bishop iterative solver (m_alpha > 0.2 guard), Fellenius OMS, infinite slope, and pseudostatic kh loading") },
      { section: "Engineering notice", note: cleanSheetText(SLOPE_STABILITY_REVIEW_NOTICE) },
    ],
    sections,
    result: {
      key: resultKey,
      label: cleanSheetText(`Governing status: ${r.status.toUpperCase()} (FS = ${fmt(r.governingFs, 3)})`),
    },
  };
}

export const SLOPE_STABILITY_SHEET: CalcSheetTemplateRow = {
  id: SLOPE_STABILITY_SHEET_ID,
  label: "Geotechnical slope stability (Bishop / Fellenius / Infinite Slope)",
  discipline: "civil",
  build: (_model, request) => slopeStabilitySheetSpec(request),
  additionalReads: () => () => false,
};
