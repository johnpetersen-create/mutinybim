// SPDX-License-Identifier: Apache-2.0
import { defineCalc } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import type { CivilCitation } from "./citations";
import { SHEET_PILE_WALL_ID } from "./sheet-pile-wall-id";
import { SHEET_PILE_WALL_REFERENCES } from "./sheet-pile-wall-references";

/**
 * USACE EM 1110-2-2504 / USS Steel Sheet Piling Design Manual cantilever &
 * anchored (free-earth support) steel sheet pile wall embedment, bending
 * moment, elastic section modulus, tieback anchor force, and hydraulic piping
 * screening calculator (`civil.sheet_pile_wall`).
 */

export const WATER_UNIT_WEIGHT_PCF = 62.4;
export const DEFAULT_SOIL_UNIT_WEIGHT_PCF = 120;
export const DEFAULT_SATURATED_UNIT_WEIGHT_PCF = 125;
export const DEFAULT_PASSIVE_FS = 1.5;
export const DEFAULT_CANTILEVER_EMBEDMENT_INCREASE_PCT = 30;
export const DEFAULT_ANCHORED_EMBEDMENT_INCREASE_PCT = 20;
export const DEFAULT_STEEL_FY_KSI = 50;
export const DEFAULT_ALLOWABLE_STRESS_FACTOR = 0.65;
export const TIE_ROD_DESIGN_FACTOR = 1.25;

export const USACE_SHEET_PILE_CITE: CivilCitation = {
  source: "method",
  code: "USACE EM 1110-2-2504, Design of Sheet Pile Walls",
  edition: "1994",
  clause: "Ch. 3 & Ch. 5",
  detail: "Cantilever and anchored free-earth support sheet pile wall equilibrium, factored passive resistance, embedment increase, and allowable steel bending stress F_b = 0.65 F_y",
  text: "USACE EM 1110-2-2504 (1994), Design of Sheet Pile Walls, Ch. 3 & Ch. 5",
};

export const USS_SHEET_PILING_CITE: CivilCitation = {
  source: "method",
  code: "USS Steel Sheet Piling Design Manual",
  edition: "1984",
  clause: "Ch. 2 & Ch. 3",
  detail: "Simplified net lateral earth pressure diagram, cantilever 4th-order equilibrium, free-earth support tieback tension with 1.25 tie-rod allowance, and PZ/PZC sheet pile section moduli",
  text: "USS Steel Sheet Piling Design Manual (1984), Ch. 2 & Ch. 3",
};

export const EARTH_PRESSURE_CITE: CivilCitation = {
  source: "method",
  code: "Das, Principles of Foundation Engineering",
  edition: "8th ed.",
  clause: "Ch. 9 (Sheet Pile Walls)",
  detail: "Rankine (delta = 0) and Coulomb (delta > 0) lateral earth pressure coefficients Ka, Kp, zero-pressure depth L3, cantilever equilibrium L4, and free-earth support equations",
  text: "Rankine / Coulomb earth pressure & sheet pile equilibrium, Das Ch. 9",
};

export const USACE_PIPING_CITE: CivilCitation = {
  source: "method",
  code: "USACE EM 1110-2-2504, Design of Sheet Pile Walls",
  edition: "1994",
  clause: "§3-7 (Seepage & Piping)",
  detail: "Differential hydrostatic head across sheet pile cutoff: simplified creep-path exit gradient i_avg = delta_h / (2 D) versus critical gradient i_c = gamma' / gamma_w",
  text: "USACE EM 1110-2-2504 (1994) §3-7, Seepage & Piping Screening",
};

export interface SheetPileSectionSpec {
  readonly designation: SheetPileSectionName;
  readonly family: "PZ" | "PZC";
  /** Elastic section modulus per linear foot of wall (in³/ft). */
  readonly sxIn3PerFt: number;
  /** Nominal wall weight per square foot of wall face (lb/ft²). */
  readonly weightPsf: number;
  /** Nominal section depth (in). */
  readonly depthIn: number;
}

export const SHEET_PILE_SECTION_NAMES = [
  "PZ22",
  "PZ27",
  "PZ35",
  "PZ40",
  "PZC13",
  "PZC18",
  "PZC26",
] as const;

export type SheetPileSectionName = (typeof SHEET_PILE_SECTION_NAMES)[number];

/** Standard ASTM A572 PZ & PZC steel sheet pile section catalog. */
export const SHEET_PILE_SECTIONS: readonly SheetPileSectionSpec[] = Object.freeze([
  { designation: "PZ22", family: "PZ", sxIn3PerFt: 18.1, weightPsf: 22.0, depthIn: 9.0 },
  { designation: "PZC13", family: "PZC", sxIn3PerFt: 24.4, weightPsf: 21.7, depthIn: 12.56 },
  { designation: "PZ27", family: "PZ", sxIn3PerFt: 30.2, weightPsf: 27.0, depthIn: 12.0 },
  { designation: "PZC18", family: "PZC", sxIn3PerFt: 33.5, weightPsf: 24.3, depthIn: 15.2 },
  { designation: "PZC26", family: "PZC", sxIn3PerFt: 48.4, weightPsf: 31.6, depthIn: 17.7 },
  { designation: "PZ35", family: "PZ", sxIn3PerFt: 48.5, weightPsf: 35.0, depthIn: 14.9 },
  { designation: "PZ40", family: "PZ", sxIn3PerFt: 60.7, weightPsf: 40.0, depthIn: 16.1 },
]);

const SECTION_BY_NAME: ReadonlyMap<SheetPileSectionName, SheetPileSectionSpec> = new Map(
  SHEET_PILE_SECTIONS.map((s) => [s.designation, s]),
);

export const SHEET_PILE_WALL_TYPES = ["cantilever", "anchored_free_earth"] as const;
export type SheetPileWallType = (typeof SHEET_PILE_WALL_TYPES)[number];

export const sheetPileWallInputSchema = z
  .object({
    /** Wall structural system: cantilever or anchored (free-earth support). */
    wall_type: z.enum(SHEET_PILE_WALL_TYPES),
    /** Retained soil height H from top of wall to dredge line (ft). */
    retained_height_ft: z.number().finite().positive().max(120),
    /** Tieback/strut anchor depth below top of wall (ft); required for anchored_free_earth, omitted for cantilever. */
    anchor_depth_ft: z.number().finite().positive().optional(),
    /** Groundwater table depth behind wall from top of wall (ft); omit for dry soil. */
    water_table_depth_ft: z.number().finite().nonnegative().optional(),
    /** Water level depth in front of wall (dredge side) from top of wall (ft); defaults to water_table_depth_ft when water_table_depth_ft is set. */
    dredge_water_depth_ft: z.number().finite().nonnegative().optional(),
    /** Uniform surface surcharge q behind wall (psf). */
    surcharge_psf: z.number().finite().nonnegative().max(10000).optional(),
    /** Moist soil unit weight gamma above water table (pcf, default 120). */
    soil_unit_weight_pcf: z.number().finite().min(65).max(165).optional(),
    /** Saturated soil unit weight gamma_sat below water table (pcf, default 125 or soil_unit_weight_pcf if higher). */
    saturated_unit_weight_pcf: z.number().finite().gt(WATER_UNIT_WEIGHT_PCF).max(175).optional(),
    /** Effective soil internal friction angle phi' (deg, 10 to 45). */
    friction_angle_deg: z.number().finite().min(10).max(45),
    /** Effective soil cohesion c' (psf, default 0 for granular soil). */
    cohesion_psf: z.number().finite().nonnegative().max(5000).optional(),
    /** Soil-wall interface friction angle delta (deg, default 0 for Rankine; > 0 uses Coulomb). */
    wall_friction_deg: z.number().finite().nonnegative().max(35).optional(),
    /** Factor of safety applied to passive earth pressure coefficient Kp (default 1.5). */
    passive_fs: z.number().finite().min(1.0).max(4.0).optional(),
    /** Conventional embedment depth increase over theoretical embedment (%, default 30 cantilever, 20 anchored). */
    embedment_increase_pct: z.number().finite().min(0).max(100).optional(),
    /** Sheet pile steel yield strength Fy (ksi, default 50 for ASTM A572 Gr. 50). */
    steel_fy_ksi: z.number().finite().min(30).max(80).optional(),
    /** Allowable bending stress ratio Fb / Fy (default 0.65 per USACE EM 1110-2-2504). */
    allowable_stress_factor: z.number().finite().gt(0).max(1.0).optional(),
    /** Optional standard PZ/PZC section designation to check instead of auto-selecting. */
    provided_section: z.enum(SHEET_PILE_SECTION_NAMES).optional(),
    /** Optional custom provided elastic section modulus Sx (in³/ft); mutually exclusive with provided_section. */
    provided_sx_in3_per_ft: z.number().finite().positive().max(1000).optional(),
    /** Optional provided embedment depth below dredge line (ft) to verify against design embedment. */
    provided_embedment_ft: z.number().finite().positive().max(300).optional(),
    /** Optional wall mark/designation for reporting. */
    mark: z.string().trim().min(1).max(60).optional(),
    /** Optional geotechnical report or project basis citation. */
    basis: z.string().trim().min(1).max(240).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.wall_type === "anchored_free_earth") {
      if (v.anchor_depth_ft === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["anchor_depth_ft"],
          message: "anchor_depth_ft is required when wall_type is anchored_free_earth",
        });
      } else if (v.anchor_depth_ft >= v.retained_height_ft) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["anchor_depth_ft"],
          message: "anchor_depth_ft must be strictly less than retained_height_ft",
        });
      }
    } else if (v.anchor_depth_ft !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["anchor_depth_ft"],
        message: "anchor_depth_ft is only used when wall_type is anchored_free_earth",
      });
    }

    if (v.dredge_water_depth_ft !== undefined && v.water_table_depth_ft === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["dredge_water_depth_ft"],
        message: "water_table_depth_ft is required when dredge_water_depth_ft is specified",
      });
    }

    if (v.provided_section !== undefined && v.provided_sx_in3_per_ft !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["provided_sx_in3_per_ft"],
        message: "provide either provided_section or provided_sx_in3_per_ft, not both",
      });
    }

    const delta = v.wall_friction_deg ?? 0;
    if (delta >= v.friction_angle_deg) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["wall_friction_deg"],
        message: "wall_friction_deg must be strictly less than friction_angle_deg",
      });
    }
    if (delta + v.friction_angle_deg >= 89) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["wall_friction_deg"],
        message: "friction_angle_deg + wall_friction_deg must be less than 89 deg for Coulomb passive stability",
      });
    }

    const gamma = v.soil_unit_weight_pcf ?? DEFAULT_SOIL_UNIT_WEIGHT_PCF;
    if (v.saturated_unit_weight_pcf !== undefined && v.saturated_unit_weight_pcf < gamma) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["saturated_unit_weight_pcf"],
        message: "saturated_unit_weight_pcf must be greater than or equal to soil_unit_weight_pcf",
      });
    }
  });

export type SheetPileWallInput = z.output<typeof sheetPileWallInputSchema>;

export interface SheetPilePressurePoint {
  readonly depthFt: number;
  readonly label: string;
  readonly activeEarthPsf: number;
  readonly passiveEarthPsf: number;
  readonly netWaterPsf: number;
  readonly netPressurePsf: number;
}

export interface SheetPileWallDetail {
  readonly wallType: SheetPileWallType;
  readonly mark: string | null;
  readonly basis: string | null;
  readonly earthPressureTheory: "Rankine" | "Coulomb";
  readonly geometry: {
    readonly retainedHeightFt: number;
    readonly anchorDepthFt: number | null;
    readonly waterTableDepthFt: number | null;
    readonly dredgeWaterDepthFt: number | null;
    readonly differentialWaterHeadFt: number;
    readonly surchargePsf: number;
  };
  readonly soil: {
    readonly unitWeightPcf: number;
    readonly saturatedUnitWeightPcf: number;
    readonly submergedUnitWeightPcf: number;
    readonly frictionAngleDeg: number;
    readonly cohesionPsf: number;
    readonly wallFrictionDeg: number;
    readonly passiveFs: number;
    readonly ka: number;
    readonly kp: number;
    readonly kpDesign: number;
  };
  readonly embedment: {
    readonly zeroPressureDepthBelowDredgeFt: number;
    readonly cantileverL4Ft: number | null;
    readonly theoreticalEmbedmentFt: number;
    readonly embedmentIncreasePct: number;
    readonly designEmbedmentFt: number;
    readonly totalPileLengthFt: number;
    readonly providedEmbedmentFt: number | null;
    readonly embedmentUtilization: number;
    readonly embedmentPass: boolean;
  };
  readonly forces: {
    readonly totalActiveForceAboveZeroKlf: number;
    readonly activeCentroidAboveZeroFt: number;
    readonly zeroShearDepthFt: number;
    readonly maxMomentKipFtPerFt: number;
    readonly anchorCantileverMomentKipFtPerFt: number | null;
    readonly anchorForceKipPerFt: number | null;
    readonly designAnchorForceKipPerFt: number | null;
    readonly tieRodDesignFactor: number | null;
    readonly roweReductionNote: string | null;
  };
  readonly section: {
    readonly steelFyKsi: number;
    readonly allowableStressFactor: number;
    readonly allowableBendingStressKsi: number;
    readonly requiredSxIn3PerFt: number;
    readonly selectionMode: "auto" | "provided_section" | "provided_sx";
    readonly selectedSection: SheetPileSectionName | null;
    readonly providedSxIn3PerFt: number | null;
    readonly sectionWeightPsf: number | null;
    readonly sectionDepthIn: number | null;
    readonly bendingUtilization: number | null;
    readonly bendingPass: boolean;
  };
  readonly piping: {
    readonly applicable: boolean;
    readonly differentialHeadFt: number;
    readonly governingEmbedmentFt: number;
    readonly averageGradient: number | null;
    readonly criticalGradient: number | null;
    readonly safetyFactor: number | null;
    readonly advisory: string | null;
  };
  readonly pressureProfile: readonly SheetPilePressurePoint[];
  readonly status: "pass" | "fail";
}

export interface SheetPileWallOutput {
  readonly values: readonly {
    readonly key: string;
    readonly label: string;
    readonly value: number | string | null;
    readonly unit: "1" | "ft" | "kip.ft" | "klf" | "ksi" | "in3" | null;
    readonly cite: readonly CivilCitation[];
  }[];
  readonly steps: readonly {
    readonly label: string;
    readonly detail: string;
    readonly cite: readonly CivilCitation[];
  }[];
  readonly issues: readonly {
    readonly severity: "error" | "warning" | "info";
    readonly message: string;
    readonly cite: readonly CivilCitation[];
  }[];
  readonly detail: SheetPileWallDetail;
}

export class SheetPileInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SheetPileInputError";
  }
}

function roundTo(v: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
}

function computeEarthPressureCoefficients(
  phiDeg: number,
  deltaDeg: number,
  passiveFs: number,
): { readonly theory: "Rankine" | "Coulomb"; readonly ka: number; readonly kp: number; readonly kpDesign: number } {
  const phi = (phiDeg * Math.PI) / 180;
  const delta = (deltaDeg * Math.PI) / 180;
  let ka: number;
  let kp: number;
  let theory: "Rankine" | "Coulomb";

  if (deltaDeg === 0) {
    theory = "Rankine";
    ka = Math.tan(Math.PI / 4 - phi / 2) ** 2;
    kp = Math.tan(Math.PI / 4 + phi / 2) ** 2;
  } else {
    theory = "Coulomb";
    const cosPhiSq = Math.cos(phi) ** 2;
    const cosDelta = Math.cos(delta);
    const radTerm = Math.sqrt((Math.sin(phi + delta) * Math.sin(phi)) / cosDelta);
    if (!Number.isFinite(radTerm) || radTerm >= 0.999) {
      throw new SheetPileInputError(
        `Coulomb passive coefficient becomes singular for phi=${phiDeg} deg and delta=${deltaDeg} deg; reduce wall_friction_deg.`,
      );
    }
    ka = cosPhiSq / (cosDelta * (1 + radTerm) ** 2);
    kp = cosPhiSq / (cosDelta * (1 - radTerm) ** 2);
  }

  const kpDesign = kp / passiveFs;
  if (kpDesign <= ka * 1.001) {
    throw new SheetPileInputError(
      `Factored passive coefficient Kp_design (${kpDesign.toFixed(3)}) must exceed active coefficient Ka (${ka.toFixed(3)}); check friction_angle_deg and passive_fs.`,
    );
  }
  return { theory, ka, kp, kpDesign };
}

function selectLightestSection(requiredSx: number): SheetPileSectionSpec | null {
  const compliant = SHEET_PILE_SECTIONS.filter((s) => s.sxIn3PerFt >= requiredSx).sort(
    (a, b) => a.weightPsf - b.weightPsf || a.sxIn3PerFt - b.sxIn3PerFt,
  );
  return compliant[0] ?? null;
}

/**
 * Pure deterministic solver for `civil.sheet_pile_wall`.
 * Uses exact piecewise-linear integration across soil/water/cohesion breakpoints
 * and bracketed monotonic bisection (< 1e-9 ft) for embedment & zero-shear roots.
 */
export function solveSheetPileWall(input: SheetPileWallInput): SheetPileWallOutput {
  const H = input.retained_height_ft;
  const wallType = input.wall_type;
  const anchorDepth = wallType === "anchored_free_earth" ? (input.anchor_depth_ft ?? null) : null;
  const zWa = input.water_table_depth_ft ?? Number.POSITIVE_INFINITY;
  const zWp = input.water_table_depth_ft !== undefined ? (input.dredge_water_depth_ft ?? input.water_table_depth_ft) : Number.POSITIVE_INFINITY;
  const q = input.surcharge_psf ?? 0;
  const gamma = input.soil_unit_weight_pcf ?? DEFAULT_SOIL_UNIT_WEIGHT_PCF;
  const gammaSat = input.saturated_unit_weight_pcf ?? Math.max(DEFAULT_SATURATED_UNIT_WEIGHT_PCF, gamma);
  const gammaSub = gammaSat - WATER_UNIT_WEIGHT_PCF;
  const phiDeg = input.friction_angle_deg;
  const cohesion = input.cohesion_psf ?? 0;
  const deltaDeg = input.wall_friction_deg ?? 0;
  const passiveFs = input.passive_fs ?? DEFAULT_PASSIVE_FS;
  const embedmentIncreasePct =
    input.embedment_increase_pct ??
    (wallType === "cantilever" ? DEFAULT_CANTILEVER_EMBEDMENT_INCREASE_PCT : DEFAULT_ANCHORED_EMBEDMENT_INCREASE_PCT);
  const fyKsi = input.steel_fy_ksi ?? DEFAULT_STEEL_FY_KSI;
  const allowableFactor = input.allowable_stress_factor ?? DEFAULT_ALLOWABLE_STRESS_FACTOR;
  const fbKsi = fyKsi * allowableFactor;

  const { theory, ka, kp, kpDesign } = computeEarthPressureCoefficients(phiDeg, deltaDeg, passiveFs);
  const activeCohesionTerm = 2 * cohesion * Math.sqrt(ka);
  const passiveCohesionTerm = (2 * cohesion * Math.sqrt(kp)) / passiveFs;

  const sigmaVa = (z: number): number =>
    z <= zWa ? q + gamma * z : q + gamma * zWa + gammaSub * (z - zWa);

  const sigmaVp = (z: number): number => {
    if (z <= H) return 0;
    if (zWp <= H) return gammaSub * (z - H);
    if (z <= zWp) return gamma * (z - H);
    return gamma * (zWp - H) + gammaSub * (z - zWp);
  };

  const uNet = (z: number): number => {
    const ua = Number.isFinite(zWa) && z > zWa ? WATER_UNIT_WEIGHT_PCF * (z - zWa) : 0;
    const up = Number.isFinite(zWp) && z > zWp ? WATER_UNIT_WEIGHT_PCF * (z - zWp) : 0;
    return ua - up;
  };

  const pActive = (z: number): number => Math.max(0, ka * sigmaVa(z) - activeCohesionTerm);
  const pPassiveBelow = (z: number): number => kpDesign * sigmaVp(z) + passiveCohesionTerm;

  /** Net pressure acting toward dredge side (+x). `belowDredge` selects right limit at z = H. */
  const pNetAt = (z: number, belowDredge: boolean): number => {
    const activePlusWater = pActive(z) + uNet(z);
    if (!belowDredge || z < H) return activePlusWater;
    return activePlusWater - pPassiveBelow(z);
  };

  /** Kickback net pressure toward dredge side at tip when cantilever toe rotates backward. */
  const pBackAt = (z: number): number => {
    const retainedPassive = kpDesign * sigmaVa(z) + passiveCohesionTerm;
    const dredgeActive = Math.max(0, ka * sigmaVp(z) - activeCohesionTerm);
    return retainedPassive - dredgeActive + uNet(z);
  };

  // Tension crack depth zCrack (exact breakpoint where Ka * sigmaVa(z) - 2 c sqrt(Ka) = 0).
  let zCrack: number | null = null;
  if (cohesion > 0 && ka * q < activeCohesionTerm) {
    const targetSigma = activeCohesionTerm / ka;
    const sigmaAtWa = Number.isFinite(zWa) ? q + gamma * zWa : Number.POSITIVE_INFINITY;
    if (targetSigma <= sigmaAtWa) {
      zCrack = (targetSigma - q) / gamma;
    } else if (Number.isFinite(zWa)) {
      zCrack = zWa + (targetSigma - sigmaAtWa) / gammaSub;
    }
  }

  const baseBreakpoints: number[] = [H];
  if (Number.isFinite(zWa) && zWa > 0) baseBreakpoints.push(zWa);
  if (Number.isFinite(zWp) && zWp > 0) baseBreakpoints.push(zWp);
  if (zCrack !== null && zCrack > 0) baseBreakpoints.push(zCrack);
  if (anchorDepth !== null) baseBreakpoints.push(anchorDepth);

  /**
   * Exact piecewise-linear integration of pNet(x) over [zStart, zEnd]:
   * returns total force F (lb/ft) and moment M (lb-ft/ft) about `pivot`.
   * `momentDir = +1` integrates (pivot - x) p(x) dx; `-1` integrates (x - pivot) p(x) dx.
   */
  const integrate = (
    zStart: number,
    zEnd: number,
    pivot: number,
    momentDir: 1 | -1,
  ): { readonly forceLbPerFt: number; readonly momentLbFtPerFt: number } => {
    if (zEnd <= zStart) return { forceLbPerFt: 0, momentLbFtPerFt: 0 };
    const pts: number[] = [zStart, zEnd];
    for (const bp of baseBreakpoints) {
      if (bp > zStart + 1e-12 && bp < zEnd - 1e-12) pts.push(bp);
    }
    pts.sort((a, b) => a - b);

    let force = 0;
    let moment = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (a === undefined || b === undefined) continue;
      const len = b - a;
      if (len <= 1e-12) continue;
      const below = (a + b) * 0.5 > H;
      const p1 = pNetAt(a, below);
      const p2 = pNetAt(b, below);
      const segForce = 0.5 * (p1 + p2) * len;
      const mAboutA = len * len * (p1 / 6 + p2 / 3);
      force += segForce;
      if (momentDir === 1) {
        moment += (pivot - a) * segForce - mAboutA;
      } else {
        moment += (a - pivot) * segForce + mAboutA;
      }
    }
    return { forceLbPerFt: force, momentLbFtPerFt: moment };
  };

  // Step 1: Zero net lateral pressure depth L3 below dredge line (z0 = H + L3).
  let l3Ft = 0;
  if (pNetAt(H, true) > 0) {
    let lo = 0;
    let hi = Math.max(1, H * 0.5);
    let guard = 0;
    while (pNetAt(H + hi, true) > 0 && guard < 60) {
      hi *= 2;
      guard++;
    }
    if (pNetAt(H + hi, true) > 0) {
      throw new SheetPileInputError("Net lateral pressure does not cross zero below dredge line; check soil friction angle and water head.");
    }
    for (let i = 0; i < 80; i++) {
      const mid = 0.5 * (lo + hi);
      if (pNetAt(H + mid, true) > 0) lo = mid;
      else hi = mid;
    }
    l3Ft = 0.5 * (lo + hi);
  }
  const zZero = H + l3Ft;

  const aboveZero = integrate(0, zZero, zZero, 1);
  const totalActiveLbPerFt = aboveZero.forceLbPerFt;
  if (totalActiveLbPerFt <= 1e-6) {
    throw new SheetPileInputError(
      "Net active lateral force above zero-pressure point is zero or negative (cohesion holds cut without lateral earth thrust); verify cohesion_psf and site inputs.",
    );
  }
  const zBarAboveZeroFt = aboveZero.momentLbFtPerFt / totalActiveLbPerFt;

  // Step 2: Equilibrium theoretical embedment, shear, bending moment, and tieback force.
  let cantileverL4Ft: number | null = null;
  let theoreticalEmbedmentFt: number;
  let designEmbedmentFt: number;
  let zeroShearDepthFt: number;
  let maxMomentKipFtPerFt: number;
  let anchorCantileverMomentKipFtPerFt: number | null = null;
  let anchorForceKipPerFt: number | null = null;
  let designAnchorForceKipPerFt: number | null = null;
  let tieRodDesignFactor: number | null = null;
  let roweReductionNote: string | null = null;

  if (wallType === "cantilever") {
    // Lower bound L4_min where p3(L4) * L4 = 2 * P (so kickback length L5 > 0).
    let minLo = 0;
    let minHi = Math.max(1, H * 0.5);
    let guard = 0;
    while (-pNetAt(zZero + minHi, true) * minHi < 2 * totalActiveLbPerFt && guard < 60) {
      minHi *= 2;
      guard++;
    }
    for (let i = 0; i < 80; i++) {
      const mid = 0.5 * (minLo + minHi);
      if (-pNetAt(zZero + mid, true) * mid < 2 * totalActiveLbPerFt) minLo = mid;
      else minHi = mid;
    }
    const l4Min = minHi;

    const momentResidual = (l4: number): number => {
      const zTip = zZero + l4;
      const p3 = -pNetAt(zTip, true);
      const p4 = pBackAt(zTip);
      const denom = p3 + p4;
      if (denom <= 1e-9) return Number.POSITIVE_INFINITY;
      const excess = p3 * l4 - 2 * totalActiveLbPerFt;
      return totalActiveLbPerFt * (zBarAboveZeroFt + l4) - (p3 * l4 * l4) / 6 + (excess * excess) / (6 * denom);
    };

    let lo = l4Min;
    let hi = Math.max(l4Min * 2, H);
    guard = 0;
    while (momentResidual(hi) > 0 && guard < 60) {
      hi *= 2;
      guard++;
    }
    if (momentResidual(hi) > 0) {
      throw new SheetPileInputError("Cantilever equilibrium did not converge within physical embedment bounds; consider an anchored wall.");
    }
    for (let i = 0; i < 80; i++) {
      const mid = 0.5 * (lo + hi);
      if (momentResidual(mid) > 0) lo = mid;
      else hi = mid;
    }
    cantileverL4Ft = 0.5 * (lo + hi);
    theoreticalEmbedmentFt = l3Ft + cantileverL4Ft;
    designEmbedmentFt = theoreticalEmbedmentFt * (1 + embedmentIncreasePct / 100);

    // Zero shear below zZero (exact monotonic root of V(z) = 0 on [zZero, zZero + L4]).
    let sLo = zZero;
    let sHi = zZero + cantileverL4Ft;
    for (let i = 0; i < 80; i++) {
      const mid = 0.5 * (sLo + sHi);
      if (integrate(0, mid, mid, 1).forceLbPerFt > 0) sLo = mid;
      else sHi = mid;
    }
    zeroShearDepthFt = 0.5 * (sLo + sHi);
    maxMomentKipFtPerFt = integrate(0, zeroShearDepthFt, zeroShearDepthFt, 1).momentLbFtPerFt / 1000;
  } else {
    if (anchorDepth === null) {
      throw new SheetPileInputError("anchor_depth_ft is required when wall_type is anchored_free_earth.");
    }
    const l1 = anchorDepth;
    const momentAboutAnchor = (dTrial: number): number => integrate(0, H + dTrial, l1, -1).momentLbFtPerFt;
    if (momentAboutAnchor(l3Ft) <= 0) {
      throw new SheetPileInputError(
        `Net driving moment about anchor depth (${l1} ft) is non-positive at zero-pressure point; move anchor_depth_ft closer to top of wall.`,
      );
    }

    let lo = l3Ft;
    let hi = Math.max(l3Ft + 1, H);
    let guard = 0;
    while (momentAboutAnchor(hi) > 0 && guard < 60) {
      hi *= 2;
      guard++;
    }
    if (momentAboutAnchor(hi) > 0) {
      throw new SheetPileInputError("Anchored free-earth moment equilibrium did not converge within physical embedment bounds.");
    }
    for (let i = 0; i < 80; i++) {
      const mid = 0.5 * (lo + hi);
      if (momentAboutAnchor(mid) > 0) lo = mid;
      else hi = mid;
    }
    theoreticalEmbedmentFt = 0.5 * (lo + hi);
    designEmbedmentFt = theoreticalEmbedmentFt * (1 + embedmentIncreasePct / 100);

    // Horizontal equilibrium sum F_H = 0 -> tieback anchor force T.
    const anchorForceLbPerFt = integrate(0, H + theoreticalEmbedmentFt, l1, -1).forceLbPerFt;
    if (anchorForceLbPerFt <= 0) {
      throw new SheetPileInputError("Computed tieback anchor force is non-positive; verify anchor_depth_ft and soil parameters.");
    }
    anchorForceKipPerFt = anchorForceLbPerFt / 1000;
    tieRodDesignFactor = TIE_ROD_DESIGN_FACTOR;
    designAnchorForceKipPerFt = anchorForceKipPerFt * TIE_ROD_DESIGN_FACTOR;

    // Cantilever negative moment above anchor at z = l1.
    const cantAtAnchorLbFt = integrate(0, l1, l1, 1).momentLbFtPerFt;
    anchorCantileverMomentKipFtPerFt = cantAtAnchorLbFt / 1000;

    // Positive span zero-shear depth zMax in [l1, zZero] where integral(0..z) pNet dx = T.
    const forceAtAnchor = integrate(0, l1, l1, 1).forceLbPerFt;
    if (forceAtAnchor >= anchorForceLbPerFt) {
      zeroShearDepthFt = l1;
      maxMomentKipFtPerFt = Math.abs(anchorCantileverMomentKipFtPerFt);
    } else {
      let sLo = l1;
      let sHi = zZero;
      for (let i = 0; i < 80; i++) {
        const mid = 0.5 * (sLo + sHi);
        if (integrate(0, mid, mid, 1).forceLbPerFt < anchorForceLbPerFt) sLo = mid;
        else sHi = mid;
      }
      zeroShearDepthFt = 0.5 * (sLo + sHi);
      const posMomentLbFt =
        anchorForceLbPerFt * (zeroShearDepthFt - l1) - integrate(0, zeroShearDepthFt, zeroShearDepthFt, 1).momentLbFtPerFt;
      const posMomentKipFt = Math.abs(posMomentLbFt) / 1000;
      if (Math.abs(anchorCantileverMomentKipFtPerFt) > posMomentKipFt) {
        zeroShearDepthFt = l1;
        maxMomentKipFtPerFt = Math.abs(anchorCantileverMomentKipFtPerFt);
      } else {
        maxMomentKipFtPerFt = posMomentKipFt;
      }
    }

    roweReductionNote =
      "Unreduced free-earth support bending moment governs conservatively; for flexible anchored walls in granular sand, Rowe (1952) moment reduction per USACE EM 1110-2-2504 §5-4 may be evaluated once pile stiffness EI is fixed.";
  }

  const totalPileLengthFt = H + designEmbedmentFt;

  // Step 3: Steel sheet pile section modulus sizing & pass/fail checks.
  const requiredSx = (maxMomentKipFtPerFt * 12) / fbKsi;
  let selectionMode: "auto" | "provided_section" | "provided_sx";
  let selectedSectionSpec: SheetPileSectionSpec | null = null;
  let providedSx: number | null = null;

  if (input.provided_section !== undefined) {
    selectionMode = "provided_section";
    selectedSectionSpec = SECTION_BY_NAME.get(input.provided_section) ?? null;
    providedSx = selectedSectionSpec?.sxIn3PerFt ?? null;
  } else if (input.provided_sx_in3_per_ft !== undefined) {
    selectionMode = "provided_sx";
    providedSx = input.provided_sx_in3_per_ft;
  } else {
    selectionMode = "auto";
    selectedSectionSpec = selectLightestSection(requiredSx);
    providedSx = selectedSectionSpec?.sxIn3PerFt ?? null;
  }

  const bendingUtilization = providedSx !== null ? requiredSx / providedSx : null;
  const bendingPass = bendingUtilization !== null && bendingUtilization <= 1.0 + 1e-9;

  const providedEmbedmentFt = input.provided_embedment_ft ?? null;
  const embedmentUtilization = providedEmbedmentFt !== null ? designEmbedmentFt / providedEmbedmentFt : 1.0;
  const embedmentPass = embedmentUtilization <= 1.0 + 1e-9;

  const status: "pass" | "fail" = bendingPass && embedmentPass ? "pass" : "fail";

  // Step 4: Differential water head & hydraulic piping/heave screening.
  const differentialHeadFt =
    Number.isFinite(zWa) && Number.isFinite(zWp) ? Math.abs(zWp - zWa) : 0;
  const governingEmbedmentFt = providedEmbedmentFt ?? designEmbedmentFt;
  let avgGradient: number | null = null;
  let critGradient: number | null = null;
  let pipingFs: number | null = null;
  let pipingAdvisory: string | null = null;

  if (differentialHeadFt > 1e-6) {
    avgGradient = differentialHeadFt / (2 * governingEmbedmentFt);
    critGradient = gammaSub / WATER_UNIT_WEIGHT_PCF;
    pipingFs = critGradient / avgGradient;
    pipingAdvisory =
      pipingFs < 2.0
        ? `Unbalanced hydrostatic head of ${roundTo(differentialHeadFt, 2)} ft across wall yields simplified piping/heave safety factor FS = ${roundTo(pipingFs, 2)} < 2.0 (i_avg = ${roundTo(avgGradient, 3)} vs i_c = ${roundTo(critGradient, 3)}); deepen embedment or provide seepage cutoff / dewatering per USACE EM 1110-2-2504 §3-7.`
        : `Unbalanced hydrostatic head of ${roundTo(differentialHeadFt, 2)} ft across wall: simplified creep-path gradient i_avg = ${roundTo(avgGradient, 3)} vs i_c = ${roundTo(critGradient, 3)} (FS_piping = ${roundTo(pipingFs, 2)} >= 2.0); verify seepage flow net and toe stability per USACE EM 1110-2-2504 §3-7.`;
  }

  // Step 5: Characteristic net lateral pressure profile stations for schedule/reporting.
  const stationSpecs: { readonly depth: number; readonly label: string; readonly below: boolean }[] = [
    { depth: 0, label: "Top of wall", below: false },
  ];
  if (zCrack !== null && zCrack > 0 && zCrack < H) {
    stationSpecs.push({ depth: zCrack, label: "Tension crack bottom", below: false });
  }
  if (anchorDepth !== null) {
    stationSpecs.push({ depth: anchorDepth, label: "Tieback anchor level", below: false });
  }
  if (Number.isFinite(zWa) && zWa > 0 && zWa < H) {
    stationSpecs.push({ depth: zWa, label: "Retained water table", below: false });
  }
  if (Number.isFinite(zWp) && zWp > 0 && zWp < H && Math.abs(zWp - zWa) > 1e-6) {
    stationSpecs.push({ depth: zWp, label: "Dredge water level", below: false });
  }
  stationSpecs.push({ depth: H, label: "Dredge line (above)", below: false });
  if (cohesion > 0) {
    stationSpecs.push({ depth: H, label: "Dredge line (below)", below: true });
  }
  stationSpecs.push({ depth: zZero, label: "Zero net pressure (H + L3)", below: true });
  stationSpecs.push({ depth: zeroShearDepthFt, label: "Zero shear / M_max", below: zeroShearDepthFt >= H });
  stationSpecs.push({ depth: H + theoreticalEmbedmentFt, label: "Theoretical tip (H + D_theo)", below: true });

  stationSpecs.sort((a, b) => a.depth - b.depth || (a.below === b.below ? 0 : a.below ? 1 : -1));
  const pressureProfile: SheetPilePressurePoint[] = stationSpecs.map((st) => {
    const pa = pActive(st.depth);
    const pp = st.below && st.depth >= H ? pPassiveBelow(st.depth) : 0;
    const uw = uNet(st.depth);
    return {
      depthFt: roundTo(st.depth, 3),
      label: st.label,
      activeEarthPsf: roundTo(pa, 1),
      passiveEarthPsf: roundTo(pp, 1),
      netWaterPsf: roundTo(uw, 1),
      netPressurePsf: roundTo(pa + uw - pp, 1),
    };
  });

  // Step 6: Issues & Advisories.
  const issues: { severity: "error" | "warning" | "info"; message: string; cite: readonly CivilCitation[] }[] = [];
  if (!bendingPass) {
    if (selectionMode === "auto") {
      issues.push({
        severity: "error",
        message: `Required section modulus Sx = ${roundTo(requiredSx, 2)} in³/ft exceeds largest standard PZ/PZC catalog section (PZ40, 60.7 in³/ft); specify a heavier Z/AZ profile, higher-grade steel, or combi-wall.`,
        cite: [USACE_SHEET_PILE_CITE, USS_SHEET_PILING_CITE],
      });
    } else {
      issues.push({
        severity: "error",
        message: `Provided section (${selectedSectionSpec?.designation ?? "custom"}, Sx = ${roundTo(providedSx ?? 0, 2)} in³/ft) is overstressed: required Sx = ${roundTo(requiredSx, 2)} in³/ft (bending utilization = ${roundTo(bendingUtilization ?? 0, 3)} > 1.00).`,
        cite: [USACE_SHEET_PILE_CITE, USS_SHEET_PILING_CITE],
      });
    }
  }
  if (!embedmentPass && providedEmbedmentFt !== null) {
    issues.push({
      severity: "error",
      message: `Provided embedment (${roundTo(providedEmbedmentFt, 2)} ft) is less than required design embedment (${roundTo(designEmbedmentFt, 2)} ft; embedment utilization = ${roundTo(embedmentUtilization, 3)} > 1.00).`,
      cite: [USACE_SHEET_PILE_CITE, USS_SHEET_PILING_CITE],
    });
  }
  if (pipingAdvisory !== null && pipingFs !== null) {
    issues.push({
      severity: pipingFs < 2.0 ? "warning" : "info",
      message: pipingAdvisory,
      cite: [USACE_PIPING_CITE],
    });
  }
  if (deltaDeg > phiDeg / 2) {
    issues.push({
      severity: "warning",
      message: `Wall friction angle delta = ${deltaDeg} deg exceeds phi'/2 (${roundTo(phiDeg / 2, 1)} deg); planar Coulomb passive theory can unconservatively overestimate Kp at high delta/phi' ratios (verify with log-spiral tables per USACE EM 1110-2-2504).`,
      cite: [USACE_SHEET_PILE_CITE, EARTH_PRESSURE_CITE],
    });
  }
  if (wallType === "cantilever" && H > 18) {
    issues.push({
      severity: "info",
      message: `Retained height H = ${H} ft is tall for a cantilever sheet pile wall (typically economical up to ~15–18 ft); evaluate an anchored wall for reduced deflection and section weight.`,
      cite: [USACE_SHEET_PILE_CITE],
    });
  }

  // Step 7: Plain-language calculation steps.
  const steps: { label: string; detail: string; cite: readonly CivilCitation[] }[] = [
    {
      label: "Lateral earth pressure coefficients",
      detail: `${theory} coefficients for phi' = ${phiDeg} deg${deltaDeg > 0 ? `, delta = ${deltaDeg} deg` : ""}: Ka = ${roundTo(ka, 4)}, unfactored Kp = ${roundTo(kp, 4)}, design Kp_design = Kp / ${passiveFs} = ${roundTo(kpDesign, 4)}.`,
      cite: [EARTH_PRESSURE_CITE, USACE_SHEET_PILE_CITE],
    },
    {
      label: "Zero net lateral pressure point",
      detail: `Depth below dredge line L3 = ${roundTo(l3Ft, 3)} ft (z0 = ${roundTo(zZero, 3)} ft). Resultant active/hydrostatic thrust above z0: P = ${roundTo(totalActiveLbPerFt / 1000, 3)} kip/ft at centroid z_bar = ${roundTo(zBarAboveZeroFt, 3)} ft above z0.`,
      cite: [USS_SHEET_PILING_CITE, EARTH_PRESSURE_CITE],
    },
    wallType === "cantilever"
      ? {
          label: "Cantilever embedment equilibrium",
          detail: `USS/Das 4th-order tip moment equilibrium yields L4 = ${roundTo(cantileverL4Ft ?? 0, 3)} ft -> D_theo = L3 + L4 = ${roundTo(theoreticalEmbedmentFt, 3)} ft. Applying +${embedmentIncreasePct}% USACE/USS embedment increase gives D_design = ${roundTo(designEmbedmentFt, 3)} ft and total pile length L_total = ${roundTo(totalPileLengthFt, 3)} ft.`,
          cite: [USACE_SHEET_PILE_CITE, USS_SHEET_PILING_CITE],
        }
      : {
          label: "Anchored free-earth equilibrium & tieback tension",
          detail: `Moment equilibrium about anchor at l1 = ${anchorDepth} ft yields D_theo = ${roundTo(theoreticalEmbedmentFt, 3)} ft; +${embedmentIncreasePct}% increase gives D_design = ${roundTo(designEmbedmentFt, 3)} ft (L_total = ${roundTo(totalPileLengthFt, 3)} ft). Horizontal equilibrium gives tieback force T = ${roundTo(anchorForceKipPerFt ?? 0, 3)} klf (design tie-rod tension 1.25T = ${roundTo(designAnchorForceKipPerFt ?? 0, 3)} klf).`,
          cite: [USACE_SHEET_PILE_CITE, USS_SHEET_PILING_CITE],
        },
    {
      label: "Maximum bending moment & section modulus",
      detail: `Zero shear occurs at z_max = ${roundTo(zeroShearDepthFt, 3)} ft below top of wall with M_max = ${roundTo(maxMomentKipFtPerFt, 3)} kip-ft/ft. Allowable bending stress Fb = ${allowableFactor} * ${fyKsi} = ${roundTo(fbKsi, 2)} ksi -> required Sx = M_max * 12 / Fb = ${roundTo(requiredSx, 3)} in³/ft.${selectedSectionSpec ? ` Governing section ${selectedSectionSpec.designation} (Sx = ${selectedSectionSpec.sxIn3PerFt} in³/ft, ${selectedSectionSpec.weightPsf} psf), utilization = ${roundTo(bendingUtilization ?? 0, 3)}.` : providedSx !== null ? ` Custom provided Sx = ${roundTo(providedSx, 2)} in³/ft, utilization = ${roundTo(bendingUtilization ?? 0, 3)}.` : " No standard PZ/PZC catalog section meets Sx_req."}${roweReductionNote ? ` ${roweReductionNote}` : ""}`,
      cite: [USACE_SHEET_PILE_CITE, USS_SHEET_PILING_CITE],
    },
  ];
  if (pipingAdvisory !== null) {
    steps.push({
      label: "Hydraulic piping & heave screening",
      detail: pipingAdvisory,
      cite: [USACE_PIPING_CITE],
    });
  }

  const detail: SheetPileWallDetail = {
    wallType,
    mark: input.mark ?? null,
    basis: input.basis ?? null,
    earthPressureTheory: theory,
    geometry: {
      retainedHeightFt: H,
      anchorDepthFt: anchorDepth,
      waterTableDepthFt: Number.isFinite(zWa) ? zWa : null,
      dredgeWaterDepthFt: Number.isFinite(zWp) ? zWp : null,
      differentialWaterHeadFt: roundTo(differentialHeadFt, 3),
      surchargePsf: q,
    },
    soil: {
      unitWeightPcf: gamma,
      saturatedUnitWeightPcf: gammaSat,
      submergedUnitWeightPcf: roundTo(gammaSub, 2),
      frictionAngleDeg: phiDeg,
      cohesionPsf: cohesion,
      wallFrictionDeg: deltaDeg,
      passiveFs,
      ka: roundTo(ka, 5),
      kp: roundTo(kp, 5),
      kpDesign: roundTo(kpDesign, 5),
    },
    embedment: {
      zeroPressureDepthBelowDredgeFt: roundTo(l3Ft, 4),
      cantileverL4Ft: cantileverL4Ft !== null ? roundTo(cantileverL4Ft, 4) : null,
      theoreticalEmbedmentFt: roundTo(theoreticalEmbedmentFt, 4),
      embedmentIncreasePct,
      designEmbedmentFt: roundTo(designEmbedmentFt, 4),
      totalPileLengthFt: roundTo(totalPileLengthFt, 4),
      providedEmbedmentFt,
      embedmentUtilization: roundTo(embedmentUtilization, 4),
      embedmentPass,
    },
    forces: {
      totalActiveForceAboveZeroKlf: roundTo(totalActiveLbPerFt / 1000, 4),
      activeCentroidAboveZeroFt: roundTo(zBarAboveZeroFt, 4),
      zeroShearDepthFt: roundTo(zeroShearDepthFt, 4),
      maxMomentKipFtPerFt: roundTo(maxMomentKipFtPerFt, 3),
      anchorCantileverMomentKipFtPerFt:
        anchorCantileverMomentKipFtPerFt !== null ? roundTo(anchorCantileverMomentKipFtPerFt, 3) : null,
      anchorForceKipPerFt: anchorForceKipPerFt !== null ? roundTo(anchorForceKipPerFt, 4) : null,
      designAnchorForceKipPerFt: designAnchorForceKipPerFt !== null ? roundTo(designAnchorForceKipPerFt, 4) : null,
      tieRodDesignFactor,
      roweReductionNote,
    },
    section: {
      steelFyKsi: fyKsi,
      allowableStressFactor: allowableFactor,
      allowableBendingStressKsi: roundTo(fbKsi, 3),
      requiredSxIn3PerFt: roundTo(requiredSx, 3),
      selectionMode,
      selectedSection: selectedSectionSpec?.designation ?? null,
      providedSxIn3PerFt: providedSx !== null ? roundTo(providedSx, 3) : null,
      sectionWeightPsf: selectedSectionSpec?.weightPsf ?? null,
      sectionDepthIn: selectedSectionSpec?.depthIn ?? null,
      bendingUtilization: bendingUtilization !== null ? roundTo(bendingUtilization, 4) : null,
      bendingPass,
    },
    piping: {
      applicable: differentialHeadFt > 1e-6,
      differentialHeadFt: roundTo(differentialHeadFt, 3),
      governingEmbedmentFt: roundTo(governingEmbedmentFt, 4),
      averageGradient: avgGradient !== null ? roundTo(avgGradient, 4) : null,
      criticalGradient: critGradient !== null ? roundTo(critGradient, 4) : null,
      safetyFactor: pipingFs !== null ? roundTo(pipingFs, 3) : null,
      advisory: pipingAdvisory,
    },
    pressureProfile,
    status,
  };

  // Clean alphabetical snake_case output keys (no digit sequences) with valid bim-units codes.
  return {
    values: [
      { key: "ka", label: "Active earth pressure coefficient Ka", value: detail.soil.ka, unit: "1", cite: [EARTH_PRESSURE_CITE] },
      { key: "kp", label: "Unfactored passive coefficient Kp", value: detail.soil.kp, unit: "1", cite: [EARTH_PRESSURE_CITE] },
      { key: "kp_design", label: "Factored design passive coefficient Kp_design", value: detail.soil.kpDesign, unit: "1", cite: [USACE_SHEET_PILE_CITE] },
      { key: "zero_pressure_depth_ft", label: "Zero net pressure depth below dredge L3", value: detail.embedment.zeroPressureDepthBelowDredgeFt, unit: "ft", cite: [USS_SHEET_PILING_CITE] },
      { key: "theoretical_embedment_ft", label: "Theoretical embedment depth D_theo", value: detail.embedment.theoreticalEmbedmentFt, unit: "ft", cite: [USACE_SHEET_PILE_CITE] },
      { key: "design_embedment_ft", label: "Design embedment depth D_design", value: detail.embedment.designEmbedmentFt, unit: "ft", cite: [USACE_SHEET_PILE_CITE] },
      { key: "total_pile_length_ft", label: "Total sheet pile length L_total", value: detail.embedment.totalPileLengthFt, unit: "ft", cite: [USACE_SHEET_PILE_CITE] },
      { key: "zero_shear_depth_ft", label: "Depth of zero shear (M_max) from top", value: detail.forces.zeroShearDepthFt, unit: "ft", cite: [USS_SHEET_PILING_CITE] },
      { key: "max_moment_kip_ft_per_ft", label: "Maximum bending moment M_max (per ft of wall)", value: detail.forces.maxMomentKipFtPerFt, unit: "kip.ft", cite: [USACE_SHEET_PILE_CITE, USS_SHEET_PILING_CITE] },
      { key: "anchor_force_kip_per_ft", label: "Equilibrium tieback anchor force T", value: detail.forces.anchorForceKipPerFt, unit: "klf", cite: [USACE_SHEET_PILE_CITE] },
      { key: "design_anchor_force_kip_per_ft", label: "Design tie-rod tension (1.25 T)", value: detail.forces.designAnchorForceKipPerFt, unit: "klf", cite: [USS_SHEET_PILING_CITE] },
      { key: "allowable_bending_stress_ksi", label: "Allowable steel bending stress Fb", value: detail.section.allowableBendingStressKsi, unit: "ksi", cite: [USACE_SHEET_PILE_CITE] },
      { key: "required_section_modulus", label: "Required elastic section modulus Sx (in³/ft of wall)", value: detail.section.requiredSxIn3PerFt, unit: "in3", cite: [USACE_SHEET_PILE_CITE] },
      { key: "selected_section", label: "Selected / evaluated PZ or PZC section", value: detail.section.selectedSection ?? (selectionMode === "provided_sx" ? "CUSTOM" : "NONE"), unit: null, cite: [USS_SHEET_PILING_CITE] },
      { key: "provided_section_modulus", label: "Provided elastic section modulus Sx (in³/ft of wall)", value: detail.section.providedSxIn3PerFt, unit: "in3", cite: [USS_SHEET_PILING_CITE] },
      { key: "bending_utilization", label: "Flexural utilization ratio (Sx_req / Sx_prov)", value: detail.section.bendingUtilization, unit: "1", cite: [USACE_SHEET_PILE_CITE] },
      { key: "embedment_utilization", label: "Embedment utilization ratio (D_design / D_prov)", value: detail.embedment.embedmentUtilization, unit: "1", cite: [USACE_SHEET_PILE_CITE] },
      { key: "differential_water_head_ft", label: "Differential hydrostatic water head", value: detail.piping.differentialHeadFt, unit: "ft", cite: [USACE_PIPING_CITE] },
      { key: "piping_safety_factor", label: "Simplified hydraulic piping safety factor", value: detail.piping.safetyFactor, unit: "1", cite: [USACE_PIPING_CITE] },
      { key: "status", label: "Overall wall check status", value: detail.status, unit: null, cite: [USACE_SHEET_PILE_CITE] },
    ],
    steps,
    issues,
    detail,
  };
}

export const SHEET_PILE_WALL_EXAMPLE: z.input<typeof sheetPileWallInputSchema> = {
  wall_type: "cantilever",
  retained_height_ft: 12,
  friction_angle_deg: 32,
  soil_unit_weight_pcf: 120,
  surcharge_psf: 200,
  passive_fs: 1.5,
  embedment_increase_pct: 30,
};

export const SHEET_PILE_WALL_CALC = defineCalc({
  id: SHEET_PILE_WALL_ID,
  version: "1.0.0",
  domain: "civil",
  title: "Sheet pile wall embedment, bending & tieback design (USACE EM 1110-2-2504)",
  summary:
    "Cantilever and anchored (free-earth support) steel sheet pile wall design per USACE EM 1110-2-2504 and USS Steel Sheet Piling Design Manual: Rankine/Coulomb earth pressures, factored passive embedment, maximum bending moment, tieback anchor tension, PZ/PZC section modulus selection, and differential-water piping screening.",
  codeFamily: null,
  needsModel: false,
  input: sheetPileWallInputSchema,
  example: SHEET_PILE_WALL_EXAMPLE,
  references: SHEET_PILE_WALL_REFERENCES,
  run: (input) => solveSheetPileWall(input),
});
