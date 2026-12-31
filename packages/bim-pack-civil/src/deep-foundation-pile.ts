// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, type CalcValue } from "@permitzip/bim-pack/runtime";
import { type CivilCitation } from "./citations";
import {
  DEEP_FOUNDATION_PILE_CALC_ID,
  DEEP_FOUNDATION_PILE_VERSION,
} from "./deep-foundation-pile-id";
import { DEEP_FOUNDATION_PILE_REFERENCES } from "./deep-foundation-pile-references";

interface DeepFoundationStep {
  readonly label: string;
  readonly detail: string;
  readonly cite: readonly CivilCitation[];
}

interface DeepFoundationIssue {
  readonly severity: "error" | "warning" | "info";
  readonly message: string;
  readonly cite: readonly CivilCitation[];
}

export interface DeepFoundationCalcOutput {
  readonly values: readonly CalcValue[];
  readonly steps: readonly DeepFoundationStep[];
  readonly issues: readonly DeepFoundationIssue[];
  readonly detail: DeepFoundationPileResult;
}

/**
 * FHWA GEC-10 (Drilled Shafts) / FHWA GEC-12 (Driven Piles) & AASHTO LRFD
 * §10.7–10.8 Deep Foundation Axial Compression, Uplift, Negative Skin Friction
 * (Downdrag), and Pile Group Capacity (`civil.deep_foundation_pile`).
 *
 * Self-contained, deterministic geotechnical axial resistance solver covering:
 * - Exact piecewise-linear effective overburden stress sigma_v_eff(z) with GWT
 * - Drilled shafts: O'Neill & Reese alpha-method (clay, top 5 ft + bottom 1B
 *   exclusions), beta-method (sand, N60 < 15 reduction, 4.0 ksf cap), Horvath &
 *   Kenney rock socket side & tip bearing
 * - Driven piles (closed-end pipe, precast square concrete, H-pile): API/Tomlinson
 *   alpha-method (clay), Burland/FHWA beta-method (sand), Meyerhof/Vesic tip bearing
 * - Separate positive side resistance vs negative skin friction (downdrag Dn)
 * - AASHTO LRFD Tables 10.5.5.2.3-1 / 10.5.5.2.4-1 resistance factors & ASD FS
 * - Pile group Converse-Labarre efficiency and Terzaghi-Peck block failure
 */

export const PA_PSI = 14.696;
export const PA_PSF = PA_PSI * 144; // 2116.224 psf
export const PA_KSF = PA_PSF / 1000; // 2.116224 ksf
export const GAMMA_WATER_PCF = 62.4;
export const GAMMA_CONCRETE_PCF = 150.0;
export const GAMMA_STEEL_PCF = 490.0;
export const H_PILE_STEEL_AREA_RATIO = 0.16;

export const DEFAULT_DRILLED_SHAFT_TOP_EXCLUSION_FT = 5.0;
export const DEFAULT_ASD_FS_COMPRESSION = 2.5;
export const DEFAULT_ASD_FS_UPLIFT = 3.0;
export const LRFD_UPLIFT_WEIGHT_FACTOR = 0.9;

export const CLAY_TIP_MAX_KSF = 80.0;
export const DRILLED_SAND_SIDE_MAX_KSF = 4.0;
export const DRILLED_SAND_TIP_MAX_KSF = 60.0;
export const DRIVEN_SAND_SIDE_MAX_KSF = 2.5;
export const DRIVEN_SAND_TIP_MAX_KSF = 100.0;
export const ROCK_SIDE_MAX_KSF = 20.0;
export const ROCK_TIP_MAX_KSF = 450.0;

export type DeepFoundationType =
  | "drilled_shaft"
  | "driven_pipe_closed"
  | "driven_concrete_square"
  | "driven_h_pile";

export type SoilLayerType = "clay" | "sand" | "rock_socket";
export type FoundationDesignMethod = "LRFD" | "ASD";

export const deepFoundationLayerSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    thickness_ft: z.number().finite().positive().max(500),
    soil_type: z.enum(["clay", "sand", "rock_socket"]),
    gamma_pcf: z.number().finite().min(65).max(200),
    su_psf: z.number().finite().positive().max(50000).optional(),
    phi_deg: z.number().finite().min(15).max(50).optional(),
    n60: z.number().finite().min(1).max(100).optional(),
    qu_psi: z.number().finite().positive().max(50000).optional(),
    downdrag: z.boolean().optional(),
  })
  .strict()
  .superRefine((layer, ctx) => {
    if (layer.soil_type === "clay" && layer.su_psf === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["su_psf"],
        message: 'Clay layers require undrained shear strength "su_psf" (psf).',
      });
    }
    if (layer.soil_type === "sand" && layer.phi_deg === undefined && layer.n60 === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["phi_deg"],
        message: 'Sand layers require friction angle "phi_deg" (deg) and/or SPT "n60".',
      });
    }
    if (layer.soil_type === "rock_socket" && layer.qu_psi === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["qu_psi"],
        message: 'Rock socket layers require unconfined compressive strength "qu_psi" (psi).',
      });
    }
  });

export const deepFoundationGroupSchema = z
  .object({
    rows: z.number().int().min(1).max(20),
    cols: z.number().int().min(1).max(20),
    spacing_diameters: z.number().finite().min(2.0).max(12.0),
  })
  .strict()
  .superRefine((g, ctx) => {
    if (g.rows * g.cols < 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["rows"],
        message: "Pile group must contain at least 2 piles (rows * cols >= 2).",
      });
    }
  });

export const deepFoundationPileInputSchema = z
  .object({
    foundation_name: z.string().trim().min(1).max(120).optional(),
    basis: z.string().trim().min(1).max(240).optional(),
    foundation_type: z.enum([
      "drilled_shaft",
      "driven_pipe_closed",
      "driven_concrete_square",
      "driven_h_pile",
    ]),
    diameter_or_width_in: z.number().finite().min(6).max(180),
    embedment_ft: z.number().finite().min(3).max(300),
    groundwater_depth_ft: z.number().finite().min(0).max(500).optional(),
    top_exclusion_ft: z.number().finite().min(0).max(100).optional(),
    layers: z.array(deepFoundationLayerSchema).min(1).max(10),
    design_method: z.enum(["LRFD", "ASD"]).optional(),
    factored_compression_kips: z.number().finite().min(0).max(1e6),
    factored_uplift_kips: z.number().finite().min(0).max(1e6).optional(),
    structural_limit_kips: z.number().finite().positive().max(1e6).optional(),
    group: deepFoundationGroupSchema.optional(),
    fs_compression: z.number().finite().min(1.5).max(6.0).optional(),
    fs_uplift: z.number().finite().min(1.5).max(6.0).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const totalDepth = data.layers.reduce((sum, l) => sum + l.thickness_ft, 0);
    if (totalDepth + 1e-6 < data.embedment_ft) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["layers"],
        message: `Total soil profile thickness (${totalDepth.toFixed(2)} ft) is less than embedment_ft (${data.embedment_ft.toFixed(2)} ft).`,
      });
    }
    if (data.top_exclusion_ft !== undefined && data.top_exclusion_ft >= data.embedment_ft) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["top_exclusion_ft"],
        message: "top_exclusion_ft must be less than embedment_ft.",
      });
    }
  });

export type DeepFoundationLayerInput = z.infer<typeof deepFoundationLayerSchema>;
export type DeepFoundationGroupInput = z.infer<typeof deepFoundationGroupSchema>;
export type DeepFoundationPileInput = z.infer<typeof deepFoundationPileInputSchema>;

export interface DeepFoundationSegmentResult {
  readonly index: number;
  readonly layerIndex: number;
  readonly layerName: string;
  readonly soilType: SoilLayerType;
  readonly zTopFt: number;
  readonly zBottomFt: number;
  readonly thicknessFt: number;
  readonly zMidFt: number;
  readonly submerged: boolean;
  readonly gammaEffPcf: number;
  readonly sigmaVTopKsf: number;
  readonly sigmaVMidKsf: number;
  readonly sigmaVBottomKsf: number;
  readonly methodNote: string;
  readonly coeffLabel: string;
  readonly coeffValue: number;
  readonly unitSideKsf: number;
  readonly nominalSideKips: number;
  readonly downdrag: boolean;
  readonly excludedReason: string | null;
  readonly phiSide: number;
  readonly phiUplift: number;
  readonly factoredSideKips: number;
  readonly factoredUpliftSideKips: number;
}

export interface DeepFoundationTipResult {
  readonly bearingLayerIndex: number;
  readonly bearingLayerName: string;
  readonly belowTipReview: string | null;
  readonly soilType: SoilLayerType;
  readonly sigmaVTipKsf: number;
  readonly unitTipKsf: number;
  readonly nominalTipKips: number;
  readonly phiTip: number;
  readonly factoredTipKips: number;
  readonly methodNote: string;
}

export interface DeepFoundationGroupResult {
  readonly rows: number;
  readonly cols: number;
  readonly pileCount: number;
  readonly spacingDiameters: number;
  readonly spacingFt: number;
  readonly thetaDeg: number;
  readonly converseLabarreEfficiency: number;
  readonly blockWidthFt: number;
  readonly blockLengthFt: number;
  readonly blockPerimeterFt: number;
  readonly blockBaseAreaFt2: number;
  readonly blockNominalSideKips: number;
  readonly blockNominalTipKips: number;
  readonly blockNominalCapacityKips: number;
  readonly blockPhi: number;
  readonly blockDesignCompressionKips: number;
  readonly efficiencyDesignCompressionKips: number;
  readonly governingMode: "efficiency" | "block" | "structural";
  readonly designCompressionKips: number;
  readonly blockDesignUpliftKips: number;
  readonly efficiencyDesignUpliftKips: number;
  readonly designUpliftKips: number;
  readonly unfactoredDowndragKips: number;
  readonly factoredDowndragKips: number;
}

export interface DeepFoundationPileResult {
  readonly foundationName: string | null;
  readonly basis: string | null;
  readonly foundationType: DeepFoundationType;
  readonly designMethod: FoundationDesignMethod;
  readonly status: "pass" | "fail" | "review";
  readonly governingMode: "compression" | "uplift";
  readonly governingUtilization: number;
  readonly geometry: {
    readonly diameterOrWidthIn: number;
    readonly widthFt: number;
    readonly embedmentFt: number;
    readonly perimeterFt: number;
    readonly tipAreaFt2: number;
    readonly slendernessLOverB: number;
    readonly groundwaterDepthFt: number | null;
    readonly topExclusionFt: number;
    readonly bottomExclusionFt: number;
    readonly buoyantSelfWeightKips: number;
  };
  readonly segments: readonly DeepFoundationSegmentResult[];
  readonly tip: DeepFoundationTipResult;
  readonly single: {
    readonly nominalPositiveSideKips: number;
    readonly nominalTipKips: number;
    readonly nominalCompressionKips: number;
    readonly unfactoredDowndragKips: number;
    readonly downdragLoadFactor: number;
    readonly factoredDowndragKips: number;
    readonly geoDesignCompressionKips: number;
    readonly structuralLimitKips: number | null;
    readonly structuralCapGoverns: boolean;
    readonly designCompressionKips: number;
    readonly designUpliftKips: number;
  };
  readonly group: DeepFoundationGroupResult | null;
  readonly checks: {
    readonly demandCompressionKips: number;
    readonly effectiveCompressionDemandKips: number;
    readonly designCompressionKips: number;
    readonly compressionUtilization: number;
    readonly compressionPass: boolean;
    readonly demandUpliftKips: number | null;
    readonly designUpliftKips: number;
    readonly upliftUtilization: number | null;
    readonly upliftPass: boolean | null;
  };
  readonly factors: {
    readonly fsCompression: number | null;
    readonly fsUplift: number | null;
    readonly phiSideClay: number;
    readonly phiSideSand: number;
    readonly phiSideRock: number;
    readonly phiTipClay: number;
    readonly phiTipSand: number;
    readonly phiTipRock: number;
    readonly phiUpliftClay: number;
    readonly phiUpliftSand: number;
    readonly phiUpliftRock: number;
  };
  readonly assumptions: readonly string[];
}

const CITE_GEC10: CivilCitation = {
  source: "code",
  code: "FHWA GEC-10 (FHWA-NHI-10-016)",
  edition: "2010",
  clause: "Ch. 13 (§13.3.1–13.3.5)",
  detail: "Drilled shafts: O'Neill & Reese alpha-method in clay, beta-method in sand, and Horvath & Kenney rock socket resistance",
  text: "FHWA GEC-10 (2010) Ch. 13 — Drilled shaft static axial resistance",
};

const CITE_GEC12: CivilCitation = {
  source: "code",
  code: "FHWA GEC-12 (FHWA-NHI-16-009)",
  edition: "2016",
  clause: "Ch. 7 (§7.2)",
  detail: "Driven piles: API/Tomlinson alpha-method in clay, Burland/Nordlund beta-method in sand, Meyerhof/Vesic end bearing, and pile group efficiency",
  text: "FHWA GEC-12 (2016) Ch. 7 — Driven pile static axial resistance",
};

const CITE_AASHTO_LRFD: CivilCitation = {
  source: "code",
  code: "AASHTO LRFD Bridge Design Specifications",
  edition: "9th ed. (2020)",
  clause: "§10.5.5.2, §10.7–10.8, Tables 10.5.5.2.3-1 & 10.5.5.2.4-1",
  detail: "Resistance factors for driven piles and drilled shafts (side, tip, uplift, block failure) and Table 3.4.1-2 downdrag load factors",
  text: "AASHTO LRFD (9th ed.) §10.5.5.2 & §10.7–10.8 — Deep foundation resistance factors",
};

const CITE_GROUP: CivilCitation = {
  source: "method",
  code: "Converse-Labarre & Terzaghi-Peck Pile Group Method",
  edition: null,
  clause: "AASHTO LRFD §10.7.3.9 / FHWA GEC-12 §7.2.7",
  detail: "Converse-Labarre geometric efficiency eta_CL combined with perimeter block shear + block base bearing check Q_block",
  text: "Converse-Labarre efficiency & Terzaghi-Peck block failure (AASHTO §10.7.3.9)",
};

const CITE_ASD: CivilCitation = {
  source: "design_criteria",
  code: "Allowable Stress Design (ASD) Geotechnical Safety Factors",
  edition: null,
  clause: "FS_comp = 2.5 (default), FS_uplift = 3.0 (default)",
  detail: "Conventional static geotechnical factors of safety for axial compression and uplift when design_method is ASD",
  text: "ASD static axial safety factors (default FS_comp = 2.5, FS_uplift = 3.0)",
};

function roundTo(v: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Estimate friction angle from SPT N60 when phi_deg is omitted (Peck, Hanson & Thornburn / AASHTO Table 10.4.6.2.4-1). */
function phiDegFromN60(n60: number): number {
  return clamp(27.1 + 0.3 * n60 - 0.00054 * n60 * n60, 26, 45);
}

/** Estimate SPT N60 from phi_deg when n60 is omitted (inverse linear approximation for drilled shaft sand tip). */
function approxN60FromPhiDeg(phiDeg: number): number {
  return clamp((phiDeg - 27.0) / 0.28, 4, 60);
}

/** Reissner / Vesic deep-foundation bearing capacity factor Nq = exp(pi * tan(phi)) * tan^2(45 + phi/2). */
function bearingFactorNq(phiDeg: number): number {
  const rad = (phiDeg * Math.PI) / 180;
  const tanPhi = Math.tan(rad);
  const tanHalf = Math.tan(Math.PI / 4 + rad / 2);
  return Math.exp(Math.PI * tanPhi) * tanHalf * tanHalf;
}

function resistanceFactorsFor(foundationType: DeepFoundationType) {
  if (foundationType === "drilled_shaft") {
    return {
      phiSideClay: 0.45,
      phiSideSand: 0.55,
      phiSideRock: 0.55,
      phiTipClay: 0.4,
      phiTipSand: 0.5,
      phiTipRock: 0.5,
      phiUpliftClay: 0.35,
      phiUpliftSand: 0.45,
      phiUpliftRock: 0.4,
    };
  }
  return {
    phiSideClay: 0.35,
    phiSideSand: 0.45,
    phiSideRock: 0.45,
    phiTipClay: 0.35,
    phiTipSand: 0.45,
    phiTipRock: 0.45,
    phiUpliftClay: 0.35,
    phiUpliftSand: 0.35,
    phiUpliftRock: 0.35,
  };
}

function downdragLoadFactorFor(
  foundationType: DeepFoundationType,
  designMethod: FoundationDesignMethod,
  hasClayDowndrag: boolean,
): number {
  if (designMethod === "ASD") return 1.0;
  if (foundationType === "drilled_shaft") return 1.25; // AASHTO Table 3.4.1-2 O'Neill & Reese
  return hasClayDowndrag ? 1.4 : 1.05; // AASHTO Table 3.4.1-2 alpha-method (1.40) vs beta-method (1.05)
}

function geometryFor(
  foundationType: DeepFoundationType,
  diameterOrWidthIn: number,
  embedmentFt: number,
  groundwaterDepthFt: number | null,
) {
  const widthFt = diameterOrWidthIn / 12;
  const circular = foundationType === "drilled_shaft" || foundationType === "driven_pipe_closed";
  const perimeterFt = circular ? Math.PI * widthFt : 4 * widthFt;
  const tipAreaFt2 = circular ? (Math.PI * widthFt * widthFt) / 4 : widthFt * widthFt;

  const dryLenFt = groundwaterDepthFt === null ? embedmentFt : clamp(groundwaterDepthFt, 0, embedmentFt);
  const subLenFt = embedmentFt - dryLenFt;

  let buoyantSelfWeightKips: number;
  if (foundationType === "driven_h_pile") {
    const steelAreaFt2 = tipAreaFt2 * H_PILE_STEEL_AREA_RATIO;
    const dryKips = (steelAreaFt2 * dryLenFt * GAMMA_STEEL_PCF) / 1000;
    const subKips = (steelAreaFt2 * subLenFt * (GAMMA_STEEL_PCF - GAMMA_WATER_PCF)) / 1000;
    buoyantSelfWeightKips = dryKips + subKips;
  } else {
    const dryKips = (tipAreaFt2 * dryLenFt * GAMMA_CONCRETE_PCF) / 1000;
    const subKips = (tipAreaFt2 * subLenFt * (GAMMA_CONCRETE_PCF - GAMMA_WATER_PCF)) / 1000;
    buoyantSelfWeightKips = dryKips + subKips;
  }

  return {
    widthFt,
    perimeterFt,
    tipAreaFt2,
    slendernessLOverB: embedmentFt / widthFt,
    buoyantSelfWeightKips,
  };
}

function drivenSandBetaParams(foundationType: Exclude<DeepFoundationType, "drilled_shaft">): {
  readonly kOverK0: number;
  readonly deltaOverPhi: number;
  readonly note: string;
} {
  if (foundationType === "driven_concrete_square") {
    return { kOverK0: 1.35, deltaOverPhi: 0.85, note: "precast concrete K=1.35*K0, delta=0.85*phi" };
  }
  if (foundationType === "driven_pipe_closed") {
    return { kOverK0: 1.25, deltaOverPhi: 0.75, note: "closed-end steel pipe K=1.25*K0, delta=0.75*phi" };
  }
  return { kOverK0: 1.0, deltaOverPhi: 0.75, note: "low-displacement H-pile K=1.0*K0, delta=0.75*phi" };
}

export function solveDeepFoundationPile(input: DeepFoundationPileInput): DeepFoundationCalcOutput {
  const designMethod: FoundationDesignMethod = input.design_method ?? "LRFD";
  const fsCompNum = input.fs_compression ?? DEFAULT_ASD_FS_COMPRESSION;
  const fsUpliftNum = input.fs_uplift ?? DEFAULT_ASD_FS_UPLIFT;
  const fsComp = designMethod === "ASD" ? fsCompNum : null;
  const fsUplift = designMethod === "ASD" ? fsUpliftNum : null;
  const gwtFt = input.groundwater_depth_ft ?? null;
  const isShaft = input.foundation_type === "drilled_shaft";

  const geom = geometryFor(input.foundation_type, input.diameter_or_width_in, input.embedment_ft, gwtFt);
  const factors = resistanceFactorsFor(input.foundation_type);

  // A tip resting at an interface bears on the material below the face.
  // Preserve the actual layer intersections above the tip for shaft resistance.
  let depthCursor = 0;
  let bearingLayerIndex = input.layers.length - 1;
  for (let i = 0; i < input.layers.length; i++) {
    const layer = input.layers[i];
    if (!layer) continue;
    const zNext = depthCursor + layer.thickness_ft;
    if (input.embedment_ft < zNext - 1e-9 || i === input.layers.length - 1) {
      bearingLayerIndex = i;
      break;
    }
    depthCursor = zNext;
  }
  const bearingLayer = input.layers[bearingLayerIndex] ?? input.layers[0];
  if (!bearingLayer) {
    throw new Error("At least one soil layer is required.");
  }

  const topExclusionFt = input.top_exclusion_ft ?? (isShaft ? DEFAULT_DRILLED_SHAFT_TOP_EXCLUSION_FT : 0);
  // Bottom 1*B clay side-resistance exclusion applies to straight-sided drilled shafts bearing in clay (FHWA GEC-10 §13.3.1)
  const bottomExclusionFt = isShaft && bearingLayer.soil_type === "clay" ? Math.min(geom.widthFt, input.embedment_ft) : 0;
  const bottomExclStartFt = input.embedment_ft - bottomExclusionFt;

  // Build exact homogeneous sub-segments by splitting each layer at embedment_ft, GWT, topExclusionFt, and bottomExclStartFt
  const segments: DeepFoundationSegmentResult[] = [];
  let zTopLayer = 0;
  let sigmaVRunningKsf = 0;
  let segIndex = 0;

  let nominalPositiveSideKips = 0;
  let factoredPositiveSideKips = 0;
  let factoredUpliftSideKips = 0;
  let unfactoredDowndragKips = 0;
  let hasClayDowndrag = false;

  // Also track block perimeter shear & downdrag for optional group analysis
  let blockPosShearPerFtPerimKips = 0;
  let blockDowndragPerFtPerimKips = 0;
  let blockDowndragWeightPerFt2Ksf = 0;

  for (let li = 0; li < input.layers.length; li++) {
    const layer = input.layers[li];
    if (!layer) continue;
    const zBotLayer = zTopLayer + layer.thickness_ft;
    if (zTopLayer >= input.embedment_ft - 1e-9) break;
    const zEndInPile = Math.min(zBotLayer, input.embedment_ft);

    const cuts = new Set<number>([zTopLayer, zEndInPile]);
    if (gwtFt !== null && gwtFt > zTopLayer + 1e-9 && gwtFt < zEndInPile - 1e-9) cuts.add(gwtFt);
    if (topExclusionFt > zTopLayer + 1e-9 && topExclusionFt < zEndInPile - 1e-9) cuts.add(topExclusionFt);
    if (bottomExclusionFt > 0 && bottomExclStartFt > zTopLayer + 1e-9 && bottomExclStartFt < zEndInPile - 1e-9) {
      cuts.add(bottomExclStartFt);
    }
    const sortedCuts = [...cuts].sort((a, b) => a - b);
    const layerName = layer.name ?? `Layer ${li + 1} (${layer.soil_type.replace("_", " ")})`;
    const isDowndrag = layer.downdrag === true;

    for (let ci = 0; ci < sortedCuts.length - 1; ci++) {
      const zA = sortedCuts[ci];
      const zB = sortedCuts[ci + 1];
      if (zA === undefined || zB === undefined) continue;
      const dz = zB - zA;
      if (dz <= 1e-9) continue;

      const zMid = 0.5 * (zA + zB);
      const submerged = gwtFt !== null && zMid > gwtFt;
      const gammaEffPcf = submerged ? layer.gamma_pcf - GAMMA_WATER_PCF : layer.gamma_pcf;
      const sigmaTopKsf = sigmaVRunningKsf;
      const dSigmaKsf = (gammaEffPcf * dz) / 1000;
      const sigmaMidKsf = sigmaTopKsf + 0.5 * dSigmaKsf;
      const sigmaBotKsf = sigmaTopKsf + dSigmaKsf;
      sigmaVRunningKsf = sigmaBotKsf;

      // Determine whether this sub-segment is excluded from positive side resistance
      let excludedReason: string | null = null;
      if (!isDowndrag && layer.soil_type === "clay") {
        if (topExclusionFt > 0 && zMid < topExclusionFt - 1e-9) {
          excludedReason = `Top ${topExclusionFt.toFixed(1)} ft clay exclusion (FHWA GEC-10 §13.3.1)`;
        } else if (bottomExclusionFt > 0 && zMid > bottomExclStartFt + 1e-9) {
          excludedReason = `Bottom 1B (${bottomExclusionFt.toFixed(2)} ft) clay exclusion (FHWA GEC-10 §13.3.1)`;
        }
      }

      let unitSideKsf = 0;
      let coeffLabel = "";
      let coeffValue = 0;
      let methodNote = "";
      let phiSide = 0;
      let phiUplift = 0;
      let blockUnitShearKsf = 0;

      if (layer.soil_type === "clay") {
        const suKsf = (layer.su_psf ?? 0) / 1000;
        phiSide = factors.phiSideClay;
        phiUplift = factors.phiUpliftClay;
        blockUnitShearKsf = suKsf; // Terzaghi-Peck soil-to-soil clay shear

        if (isShaft) {
          const ratio = suKsf / PA_KSF;
          const alpha =
            ratio <= 1.5 ? 0.55 : ratio <= 2.5 ? 0.55 - 0.1 * (ratio - 1.5) : 0.45;
          coeffLabel = "alpha";
          coeffValue = alpha;
          unitSideKsf = excludedReason ? 0 : alpha * suKsf;
          methodNote = excludedReason
            ? excludedReason
            : `Drilled shaft alpha-method (Su/pa=${ratio.toFixed(2)}, alpha=${alpha.toFixed(3)})`;
        } else {
          const psi = suKsf / Math.max(sigmaMidKsf, 0.05);
          const alpha = Math.min(1.0, psi <= 1.0 ? 0.5 * Math.pow(psi, -0.5) : 0.5 * Math.pow(psi, -0.25));
          coeffLabel = "alpha";
          coeffValue = alpha;
          unitSideKsf = alpha * suKsf;
          methodNote = `Driven pile API/Tomlinson alpha-method (psi=${psi.toFixed(2)}, alpha=${alpha.toFixed(3)})`;
        }
      } else if (layer.soil_type === "sand") {
        const phiDeg = layer.phi_deg ?? phiDegFromN60(layer.n60 ?? 15);
        const phiRad = (phiDeg * Math.PI) / 180;
        const k0 = 1 - Math.sin(phiRad);
        phiSide = factors.phiSideSand;
        phiUplift = factors.phiUpliftSand;
        blockUnitShearKsf = Math.min(k0 * Math.tan(phiRad) * sigmaMidKsf, DRILLED_SAND_SIDE_MAX_KSF);

        if (isShaft) {
          const betaRaw = clamp(1.5 - 0.135 * Math.sqrt(zMid), 0.25, 1.2);
          const looseFactor = layer.n60 !== undefined && layer.n60 < 15 ? layer.n60 / 15 : 1.0;
          const beta = betaRaw * looseFactor;
          coeffLabel = "beta";
          coeffValue = beta;
          unitSideKsf = Math.min(beta * sigmaMidKsf, DRILLED_SAND_SIDE_MAX_KSF);
          methodNote = `Drilled shaft O'Neill & Reese beta-method (beta=${beta.toFixed(3)}${looseFactor < 1 ? `, N60/15=${looseFactor.toFixed(2)}` : ""})`;
        } else {
          const params = drivenSandBetaParams(input.foundation_type as Exclude<DeepFoundationType, "drilled_shaft">);
          const deltaRad = phiRad * params.deltaOverPhi;
          const beta = params.kOverK0 * k0 * Math.tan(deltaRad);
          coeffLabel = "beta";
          coeffValue = beta;
          unitSideKsf = Math.min(beta * sigmaMidKsf, DRIVEN_SAND_SIDE_MAX_KSF);
          methodNote = `Driven pile beta-method (${params.note}, beta=${beta.toFixed(3)})`;
        }
      } else {
        const quKsf = ((layer.qu_psi ?? 0) * 144) / 1000;
        phiSide = factors.phiSideRock;
        phiUplift = factors.phiUpliftRock;
        const rawFs = 0.65 * PA_KSF * Math.sqrt(quKsf / PA_KSF);
        unitSideKsf = Math.min(rawFs, ROCK_SIDE_MAX_KSF);
        blockUnitShearKsf = unitSideKsf;
        coeffLabel = "C_rock";
        coeffValue = 0.65;
        methodNote = `Horvath & Kenney rock socket (qu=${(layer.qu_psi ?? 0).toFixed(0)} psi, fs=${unitSideKsf.toFixed(2)} ksf)`;
      }

      const nominalSideKips = unitSideKsf * geom.perimeterFt * dz;
      const factoredSide =
        isDowndrag || excludedReason
          ? 0
          : designMethod === "LRFD"
            ? phiSide * nominalSideKips
            : nominalSideKips / fsCompNum;
      const factoredUplift =
        isDowndrag || excludedReason
          ? 0
          : designMethod === "LRFD"
            ? phiUplift * nominalSideKips
            : nominalSideKips / fsUpliftNum;

      if (isDowndrag) {
        unfactoredDowndragKips += nominalSideKips;
        if (layer.soil_type === "clay") hasClayDowndrag = true;
        blockDowndragPerFtPerimKips += blockUnitShearKsf * dz;
        blockDowndragWeightPerFt2Ksf += dSigmaKsf;
      } else {
        nominalPositiveSideKips += nominalSideKips;
        factoredPositiveSideKips += factoredSide;
        factoredUpliftSideKips += factoredUplift;
        if (!excludedReason) {
          blockPosShearPerFtPerimKips += blockUnitShearKsf * dz;
        }
      }

      segIndex += 1;
      segments.push({
        index: segIndex,
        layerIndex: li + 1,
        layerName,
        soilType: layer.soil_type,
        zTopFt: roundTo(zA, 4),
        zBottomFt: roundTo(zB, 4),
        thicknessFt: roundTo(dz, 4),
        zMidFt: roundTo(zMid, 4),
        submerged,
        gammaEffPcf: roundTo(gammaEffPcf, 3),
        sigmaVTopKsf: roundTo(sigmaTopKsf, 4),
        sigmaVMidKsf: roundTo(sigmaMidKsf, 4),
        sigmaVBottomKsf: roundTo(sigmaBotKsf, 4),
        methodNote,
        coeffLabel,
        coeffValue: roundTo(coeffValue, 4),
        unitSideKsf: roundTo(unitSideKsf, 4),
        nominalSideKips: roundTo(nominalSideKips, 3),
        downdrag: isDowndrag,
        excludedReason,
        phiSide,
        phiUplift,
        factoredSideKips: roundTo(factoredSide, 3),
        factoredUpliftSideKips: roundTo(factoredUplift, 3),
      });
    }

    zTopLayer = zBotLayer;
  }

  // Tip / End Bearing at z = embedment_ft
  const sigmaVTipKsf = sigmaVRunningKsf;
  const bearingLayerName = bearingLayer.name ?? `Layer ${bearingLayerIndex + 1} (${bearingLayer.soil_type.replace("_", " ")})`;
  // Compare all supplied strata at the same tip stress and geometry. This
  // checks sensitivity without inventing an influence depth or assigning a
  // layered punch-through resistance to either the pile or its group.
  function bearingAtTip(layer: DeepFoundationLayerInput) {
    let unitTipKsf = 0;
    let phiTip = 0;
    let tipMethodNote = "";

    if (layer.soil_type === "clay") {
      const suKsf = (layer.su_psf ?? 0) / 1000;
      const nc = geom.slendernessLOverB >= 3.0 ? 9.0 : 6.0 + geom.slendernessLOverB;
      unitTipKsf = Math.min(nc * suKsf, CLAY_TIP_MAX_KSF);
      phiTip = factors.phiTipClay;
      tipMethodNote = `Cohesive end bearing (Nc=${nc.toFixed(2)}, Su=${suKsf.toFixed(2)} ksf, cap 80 ksf)`;
    } else if (layer.soil_type === "sand") {
      phiTip = factors.phiTipSand;
      if (isShaft) {
        const n60Used = layer.n60 ?? approxN60FromPhiDeg(layer.phi_deg ?? 32);
        const rawQp = Math.min(1.2 * n60Used, DRILLED_SAND_TIP_MAX_KSF);
        const sizeReduction = input.diameter_or_width_in > 50 ? 50 / input.diameter_or_width_in : 1.0;
        unitTipKsf = rawQp * sizeReduction;
        tipMethodNote = `Drilled shaft sand tip (qp=min(1.2*N60, 60 ksf), N60=${n60Used.toFixed(1)}${layer.n60 === undefined ? " est." : ""}${sizeReduction < 1 ? `, 50/B=${sizeReduction.toFixed(2)}` : ""})`;
      } else {
        const phiDeg = layer.phi_deg ?? phiDegFromN60(layer.n60 ?? 25);
        const nq = bearingFactorNq(phiDeg);
        unitTipKsf = Math.min(nq * sigmaVTipKsf, DRIVEN_SAND_TIP_MAX_KSF);
        tipMethodNote = `Driven pile sand tip (Meyerhof/Vesic Nq=${nq.toFixed(2)}, phi=${phiDeg.toFixed(1)} deg, cap 100 ksf)`;
      }
    } else {
      const quKsf = ((layer.qu_psi ?? 0) * 144) / 1000;
      unitTipKsf = Math.min(2.5 * quKsf, ROCK_TIP_MAX_KSF);
      phiTip = factors.phiTipRock;
      tipMethodNote = `Rock socket tip bearing (qp=min(2.5*qu, 450 ksf), qu=${(layer.qu_psi ?? 0).toFixed(0)} psi)`;
    }

    return { unitTipKsf, phiTip, tipMethodNote };
  }
  const { unitTipKsf, phiTip, tipMethodNote } = bearingAtTip(bearingLayer);
  let layerBaseFt = depthCursor + bearingLayer.thickness_ft;
  let belowTipReview: string | null = null;
  if (layerBaseFt <= input.embedment_ft + 1e-9) {
    belowTipReview = "The soil profile ends at the tip. Verify the material and depth below it before relying on tip resistance.";
  }
  for (let i = bearingLayerIndex + 1; i < input.layers.length; i++) {
    const layer = input.layers[i];
    if (!layer) continue;
    const trial = bearingAtTip(layer);
    const lowerDesign = designMethod === "LRFD" && trial.unitTipKsf * trial.phiTip < unitTipKsf * phiTip;
    if (trial.unitTipKsf < unitTipKsf || lowerDesign) {
      const name = layer.name ?? `Layer ${i + 1} (${layer.soil_type.replace("_", " ")})`;
      const depth = layerBaseFt - input.embedment_ft;
      belowTipReview = `${name} starts ${depth.toFixed(3)} ft below the tip and gives lower resistance at the same tip stress. Check punch-through before relying on end bearing.`;
      break;
    }
    layerBaseFt += layer.thickness_ft;
  }

  const nominalTipKips = unitTipKsf * geom.tipAreaFt2;
  const factoredTipKips = designMethod === "LRFD" ? phiTip * nominalTipKips : nominalTipKips / fsCompNum;

  const tip: DeepFoundationTipResult = {
    bearingLayerIndex: bearingLayerIndex + 1,
    bearingLayerName,
    belowTipReview,
    soilType: bearingLayer.soil_type,
    sigmaVTipKsf: roundTo(sigmaVTipKsf, 4),
    unitTipKsf: roundTo(unitTipKsf, 4),
    nominalTipKips: roundTo(nominalTipKips, 3),
    phiTip,
    factoredTipKips: roundTo(factoredTipKips, 3),
    methodNote: tipMethodNote,
  };

  // Single pile totals
  const nominalCompressionKips = nominalPositiveSideKips + nominalTipKips;
  const downdragLoadFactor = downdragLoadFactorFor(input.foundation_type, designMethod, hasClayDowndrag);
  const factoredDowndragKips = unfactoredDowndragKips * downdragLoadFactor;

  const geoDesignCompressionKips = factoredPositiveSideKips + factoredTipKips;
  const structuralLimitKips = input.structural_limit_kips ?? null;
  const structuralCapGoverns = structuralLimitKips !== null && structuralLimitKips < geoDesignCompressionKips;
  const singleDesignCompressionKips =
    structuralLimitKips !== null ? Math.min(geoDesignCompressionKips, structuralLimitKips) : geoDesignCompressionKips;

  const weightContributionUplift =
    designMethod === "LRFD" ? LRFD_UPLIFT_WEIGHT_FACTOR * geom.buoyantSelfWeightKips : geom.buoyantSelfWeightKips;
  const singleDesignUpliftKips = factoredUpliftSideKips + weightContributionUplift;

  // Optional Pile Group Evaluation (Converse-Labarre & Terzaghi-Peck Block Failure)
  let groupResult: DeepFoundationGroupResult | null = null;
  if (input.group) {
    const m = input.group.rows;
    const n = input.group.cols;
    const pileCount = m * n;
    const spacingFt = input.group.spacing_diameters * geom.widthFt;
    const thetaDeg = (Math.atan(geom.widthFt / spacingFt) * 180) / Math.PI;
    const etaCL = clamp(1 - (thetaDeg / 90) * (((n - 1) * m + (m - 1) * n) / (m * n)), 0.1, 1.0);

    const blockWidthFt = (n - 1) * spacingFt + geom.widthFt;
    const blockLengthFt = (m - 1) * spacingFt + geom.widthFt;
    const bMin = Math.min(blockWidthFt, blockLengthFt);
    const lMax = Math.max(blockWidthFt, blockLengthFt);
    const blockPerimeterFt = 2 * (blockWidthFt + blockLengthFt);
    const blockBaseAreaFt2 = blockWidthFt * blockLengthFt;

    const blockNominalSideKips = blockPosShearPerFtPerimKips * blockPerimeterFt;

    let blockUnitTipKsf = unitTipKsf;
    if (bearingLayer.soil_type === "clay") {
      const suKsf = (bearingLayer.su_psf ?? 0) / 1000;
      const ncBlock = Math.min(
        9.0,
        5.0 * (1 + 0.2 * (bMin / lMax)) * (1 + 0.2 * Math.min(input.embedment_ft / bMin, 2.5)),
      );
      blockUnitTipKsf = Math.min(ncBlock * suKsf, CLAY_TIP_MAX_KSF);
    }
    const blockNominalTipKips = blockUnitTipKsf * blockBaseAreaFt2;
    const blockNominalCapacityKips = blockNominalSideKips + blockNominalTipKips;

    // AASHTO Table 10.5.5.2.3-1: phi = 0.60 for block failure in clay; 0.50 in sand/rock
    const blockPhi = bearingLayer.soil_type === "clay" ? 0.6 : 0.5;
    const blockDesignCompressionKips =
      designMethod === "LRFD" ? blockPhi * blockNominalCapacityKips : blockNominalCapacityKips / fsCompNum;

    const efficiencyGeoDesignCompressionKips = etaCL * pileCount * geoDesignCompressionKips;
    const groupStructuralCap = structuralLimitKips !== null ? pileCount * structuralLimitKips : Infinity;
    const geoGoverningGroupComp = Math.min(efficiencyGeoDesignCompressionKips, blockDesignCompressionKips);
    const designCompressionKips = Math.min(geoGoverningGroupComp, groupStructuralCap);

    const governingMode: "efficiency" | "block" | "structural" =
      groupStructuralCap < geoGoverningGroupComp
        ? "structural"
        : blockDesignCompressionKips < efficiencyGeoDesignCompressionKips
          ? "block"
          : "efficiency";

    // Group uplift: min(eta_CL * m * n * single_uplift, block perimeter shear + buoyant soil/pile block weight)
    const efficiencyDesignUpliftKips = etaCL * pileCount * singleDesignUpliftKips;
    const blockSoilWeightKips = sigmaVTipKsf * blockBaseAreaFt2;
    const blockUpliftWeightFactor = designMethod === "LRFD" ? LRFD_UPLIFT_WEIGHT_FACTOR : 1.0;
    const blockUpliftPhi = bearingLayer.soil_type === "clay" ? 0.5 : 0.45;
    const blockDesignUpliftKips =
      (designMethod === "LRFD" ? blockUpliftPhi * blockNominalSideKips : blockNominalSideKips / fsUpliftNum) +
      blockUpliftWeightFactor * blockSoilWeightKips;
    const designUpliftKips = Math.min(efficiencyDesignUpliftKips, blockDesignUpliftKips);

    // Group downdrag: min(pileCount * single Dn, block perimeter shear + settling soil block weight)
    const blockDowndragKips =
      unfactoredDowndragKips > 0
        ? blockDowndragPerFtPerimKips * blockPerimeterFt + blockDowndragWeightPerFt2Ksf * blockBaseAreaFt2
        : 0;
    const groupUnfactoredDowndragKips =
      unfactoredDowndragKips > 0 ? Math.min(pileCount * unfactoredDowndragKips, blockDowndragKips) : 0;
    const groupFactoredDowndragKips = groupUnfactoredDowndragKips * downdragLoadFactor;

    groupResult = {
      rows: m,
      cols: n,
      pileCount,
      spacingDiameters: input.group.spacing_diameters,
      spacingFt: roundTo(spacingFt, 3),
      thetaDeg: roundTo(thetaDeg, 3),
      converseLabarreEfficiency: roundTo(etaCL, 4),
      blockWidthFt: roundTo(blockWidthFt, 3),
      blockLengthFt: roundTo(blockLengthFt, 3),
      blockPerimeterFt: roundTo(blockPerimeterFt, 3),
      blockBaseAreaFt2: roundTo(blockBaseAreaFt2, 3),
      blockNominalSideKips: roundTo(blockNominalSideKips, 3),
      blockNominalTipKips: roundTo(blockNominalTipKips, 3),
      blockNominalCapacityKips: roundTo(blockNominalCapacityKips, 3),
      blockPhi,
      blockDesignCompressionKips: roundTo(blockDesignCompressionKips, 3),
      efficiencyDesignCompressionKips: roundTo(efficiencyGeoDesignCompressionKips, 3),
      governingMode,
      designCompressionKips: roundTo(designCompressionKips, 3),
      blockDesignUpliftKips: roundTo(blockDesignUpliftKips, 3),
      efficiencyDesignUpliftKips: roundTo(efficiencyDesignUpliftKips, 3),
      designUpliftKips: roundTo(designUpliftKips, 3),
      unfactoredDowndragKips: roundTo(groupUnfactoredDowndragKips, 3),
      factoredDowndragKips: roundTo(groupFactoredDowndragKips, 3),
    };
  }

  // Governing checks (group when group is provided, otherwise single pile)
  const activeDesignComp = groupResult ? groupResult.designCompressionKips : singleDesignCompressionKips;
  const activeDesignUplift = groupResult ? groupResult.designUpliftKips : singleDesignUpliftKips;
  const activeFactoredDowndrag = groupResult ? groupResult.factoredDowndragKips : factoredDowndragKips;

  const effectiveCompDemand = input.factored_compression_kips + activeFactoredDowndrag;
  const compressionUtilization = activeDesignComp > 0 ? effectiveCompDemand / activeDesignComp : Infinity;
  const compressionPass = compressionUtilization <= 1.0 + 1e-9;

  const demandUpliftKips = input.factored_uplift_kips ?? null;
  const upliftUtilization =
    demandUpliftKips !== null ? (activeDesignUplift > 0 ? demandUpliftKips / activeDesignUplift : Infinity) : null;
  const upliftPass = upliftUtilization !== null ? upliftUtilization <= 1.0 + 1e-9 : null;

  const governingMode: "compression" | "uplift" =
    upliftUtilization !== null && upliftUtilization > compressionUtilization ? "uplift" : "compression";
  const governingUtilization =
    upliftUtilization !== null ? Math.max(compressionUtilization, upliftUtilization) : compressionUtilization;
  const status = governingUtilization > 1.0 + 1e-9 ? "fail" : belowTipReview ? "review" : "pass";

  const primaryCites: CivilCitation[] = [isShaft ? CITE_GEC10 : CITE_GEC12, designMethod === "LRFD" ? CITE_AASHTO_LRFD : CITE_ASD];
  const groupCites: CivilCitation[] = [...primaryCites, CITE_GROUP];

  const issues: DeepFoundationIssue[] = [];
  if (belowTipReview) issues.push({ severity: "warning", message: belowTipReview, cite: primaryCites });
  if (!compressionPass) {
    issues.push({
      severity: "error",
      message: `${groupResult ? `${groupResult.rows}x${groupResult.cols} pile group` : "Single foundation"} axial compression demand (${effectiveCompDemand.toFixed(1)} kips${activeFactoredDowndrag > 0 ? `, including ${activeFactoredDowndrag.toFixed(1)} kips factored downdrag` : ""}) exceeds ${designMethod} design capacity (${activeDesignComp.toFixed(1)} kips), utilization = ${compressionUtilization.toFixed(3)}.`,
      cite: groupResult ? groupCites : primaryCites,
    });
  }
  if (upliftPass === false && demandUpliftKips !== null && upliftUtilization !== null) {
    issues.push({
      severity: "error",
      message: `${groupResult ? `${groupResult.rows}x${groupResult.cols} pile group` : "Single foundation"} uplift demand (${demandUpliftKips.toFixed(1)} kips) exceeds ${designMethod} uplift capacity (${activeDesignUplift.toFixed(1)} kips), utilization = ${upliftUtilization.toFixed(3)}.`,
      cite: groupResult ? groupCites : primaryCites,
    });
  }
  if (unfactoredDowndragKips > 0) {
    issues.push({
      severity: "warning",
      message: `Negative skin friction (downdrag) active: unfactored Dn = ${(groupResult ? groupResult.unfactoredDowndragKips : unfactoredDowndragKips).toFixed(1)} kips (factored = ${activeFactoredDowndrag.toFixed(1)} kips at gamma_DD = ${downdragLoadFactor.toFixed(2)}) added to compression demand; settling layers excluded from positive side resistance.`,
      cite: [CITE_AASHTO_LRFD],
    });
  }
  if (input.group && input.group.spacing_diameters < 2.5) {
    issues.push({
      severity: "warning",
      message: `Pile group center-to-center spacing (${input.group.spacing_diameters.toFixed(2)}D) is below the AASHTO LRFD §10.7.1.2 2.5D recommended minimum.`,
      cite: [CITE_AASHTO_LRFD],
    });
  }
  if (structuralCapGoverns && structuralLimitKips !== null) {
    issues.push({
      severity: "info",
      message: `Structural capacity cap (${structuralLimitKips.toFixed(1)} kips/unit) governs over geotechnical ${designMethod} compression capacity (${geoDesignCompressionKips.toFixed(1)} kips/unit).`,
      cite: primaryCites,
    });
  }

  const assumptions: string[] = [
    "End bearing uses the soil immediately below the tip. Comparison against deeper strata at the same tip stress does not calculate layered punch-through or verify exploration depth.",
    `Atmospheric pressure pa = ${PA_KSF.toFixed(3)} ksf (${PA_PSI.toFixed(3)} psi); water unit weight gamma_w = ${GAMMA_WATER_PCF.toFixed(1)} pcf.`,
    isShaft
      ? `Drilled shaft side resistance follows FHWA GEC-10 §13.3: clay alpha-method with ${topExclusionFt.toFixed(1)} ft top exclusion${bottomExclusionFt > 0 ? ` and ${bottomExclusionFt.toFixed(2)} ft bottom 1B exclusion` : ""}, sand beta-method (cap 4.0 ksf), rock socket Horvath & Kenney (cap 20.0 ksf).`
      : `Driven pile (${input.foundation_type}) side resistance follows FHWA GEC-12: clay API/Tomlinson alpha-method, sand Burland beta-method (cap 2.5 ksf), Meyerhof/Vesic end bearing (cap 100 ksf).`,
    designMethod === "LRFD"
      ? `AASHTO LRFD resistance factors applied per component (phi_s: clay=${factors.phiSideClay}, sand=${factors.phiSideSand}, rock=${factors.phiSideRock}; phi_p: clay=${factors.phiTipClay}, sand=${factors.phiTipSand}, rock=${factors.phiTipRock}; uplift self-weight factor 0.90).`
      : `ASD factors of safety applied: FS_comp = ${fsCompNum.toFixed(2)}, FS_uplift = ${fsUpliftNum.toFixed(2)}, plus full buoyant self-weight in uplift.`,
    "Static axial limit-state resistance only; settlement, lateral p-y load deflection, drivability (WEAP), and liquefaction must be checked separately.",
  ];

  const steps: DeepFoundationStep[] = [
    {
      label: "Section geometry & effective overburden stress",
      detail: `${input.foundation_type}, B = ${input.diameter_or_width_in} in (${geom.widthFt.toFixed(3)} ft), L = ${input.embedment_ft} ft (L/B = ${geom.slendernessLOverB.toFixed(2)}), P = ${geom.perimeterFt.toFixed(3)} ft, Ap = ${geom.tipAreaFt2.toFixed(3)} ft², GWT = ${gwtFt !== null ? `${gwtFt} ft` : "below tip"}, sigma'_v(tip) = ${sigmaVTipKsf.toFixed(3)} ksf, W_buoy = ${geom.buoyantSelfWeightKips.toFixed(2)} kips.`,
      cite: primaryCites,
    },
    {
      label: "Positive side resistance & downdrag integration",
      detail: `${segments.length} homogeneous sub-segment(s): nominal positive Rs = ${nominalPositiveSideKips.toFixed(2)} kips (${designMethod} factored/allowable = ${factoredPositiveSideKips.toFixed(2)} kips); unfactored downdrag Dn = ${unfactoredDowndragKips.toFixed(2)} kips (factored = ${factoredDowndragKips.toFixed(2)} kips).`,
      cite: primaryCites,
    },
    {
      label: "Tip / end bearing resistance",
      detail: `Bearing in ${bearingLayerName}: qp = ${unitTipKsf.toFixed(2)} ksf (${tipMethodNote}), nominal Rp = ${nominalTipKips.toFixed(2)} kips, ${designMethod} factored/allowable = ${factoredTipKips.toFixed(2)} kips.`,
      cite: primaryCites,
    },
    {
      label: "Single-unit axial capacity",
      detail: `Nominal Rn = ${nominalCompressionKips.toFixed(2)} kips; geotechnical ${designMethod} compression = ${geoDesignCompressionKips.toFixed(2)} kips${structuralLimitKips !== null ? `, structural cap = ${structuralLimitKips.toFixed(2)} kips` : ""} -> design compression = ${singleDesignCompressionKips.toFixed(2)} kips; design uplift = ${singleDesignUpliftKips.toFixed(2)} kips.`,
      cite: primaryCites,
    },
    ...(groupResult
      ? [
          {
            label: "Pile group efficiency & block failure check",
            detail: `${groupResult.rows}x${groupResult.cols} (${groupResult.pileCount} piles) at ${groupResult.spacingDiameters}D (${groupResult.spacingFt.toFixed(2)} ft): Converse-Labarre eta_CL = ${groupResult.converseLabarreEfficiency.toFixed(4)} -> ${groupResult.efficiencyDesignCompressionKips.toFixed(1)} kips; Terzaghi-Peck block (${groupResult.blockWidthFt.toFixed(2)} x ${groupResult.blockLengthFt.toFixed(2)} ft) -> ${groupResult.blockDesignCompressionKips.toFixed(1)} kips; governing (${groupResult.governingMode}) = ${groupResult.designCompressionKips.toFixed(1)} kips.`,
            cite: groupCites,
          },
        ]
      : []),
    {
      label: "Governing axial utilization check",
      detail: `Compression: ${effectiveCompDemand.toFixed(2)} / ${activeDesignComp.toFixed(2)} = ${compressionUtilization.toFixed(4)} (${compressionPass ? "PASS" : "FAIL"})${upliftUtilization !== null && demandUpliftKips !== null ? `; Uplift: ${demandUpliftKips.toFixed(2)} / ${activeDesignUplift.toFixed(2)} = ${upliftUtilization.toFixed(4)} (${upliftPass ? "PASS" : "FAIL"})` : ""} -> overall ${status.toUpperCase()} (${governingMode}, u = ${governingUtilization.toFixed(4)}).`,
      cite: groupResult ? groupCites : primaryCites,
    },
  ];

  const values: CalcValue[] = [
    { key: "status", label: "Axial capacity check status", value: status, unit: null, cite: groupResult ? groupCites : primaryCites },
    { key: "governing_mode", label: "Governing load mode", value: governingMode, unit: null, cite: groupResult ? groupCites : primaryCites },
    { key: "governing_utilization", label: "Governing utilization ratio", value: roundTo(governingUtilization, 4), unit: "1", cite: groupResult ? groupCites : primaryCites },
    { key: "compression_utilization", label: "Compression utilization ratio", value: roundTo(compressionUtilization, 4), unit: "1", cite: groupResult ? groupCites : primaryCites },
    { key: "uplift_utilization", label: "Uplift utilization ratio", value: upliftUtilization !== null ? roundTo(upliftUtilization, 4) : null, unit: upliftUtilization !== null ? "1" : null, cite: groupResult ? groupCites : primaryCites },
    { key: "sigma_v_eff_tip_ksf", label: "Effective overburden stress at tip", value: roundTo(sigmaVTipKsf, 4), unit: "ksf", cite: primaryCites },
    { key: "nominal_side_resistance_kips", label: "Single nominal positive side resistance Rs", value: roundTo(nominalPositiveSideKips, 3), unit: "kip", cite: primaryCites },
    { key: "nominal_tip_resistance_kips", label: "Single nominal tip resistance Rp", value: roundTo(nominalTipKips, 3), unit: "kip", cite: primaryCites },
    { key: "nominal_compression_kips", label: "Single nominal axial compression Rn", value: roundTo(nominalCompressionKips, 3), unit: "kip", cite: primaryCites },
    { key: "unit_tip_resistance_ksf", label: "Unit tip bearing resistance qp", value: roundTo(unitTipKsf, 3), unit: "ksf", cite: primaryCites },
    { key: "unfactored_downdrag_kips", label: "Unfactored downdrag dragload Dn", value: roundTo(groupResult ? groupResult.unfactoredDowndragKips : unfactoredDowndragKips, 3), unit: "kip", cite: [CITE_AASHTO_LRFD] },
    { key: "factored_downdrag_kips", label: "Factored downdrag dragload", value: roundTo(activeFactoredDowndrag, 3), unit: "kip", cite: [CITE_AASHTO_LRFD] },
    { key: "buoyant_self_weight_kips", label: "Single buoyant pile/shaft self-weight", value: roundTo(geom.buoyantSelfWeightKips, 3), unit: "kip", cite: primaryCites },
    { key: "single_design_compression_kips", label: `Single ${designMethod} compression capacity`, value: roundTo(singleDesignCompressionKips, 3), unit: "kip", cite: primaryCites },
    { key: "single_design_uplift_kips", label: `Single ${designMethod} uplift capacity`, value: roundTo(singleDesignUpliftKips, 3), unit: "kip", cite: primaryCites },
    { key: "design_compression_kips", label: `Governing ${designMethod} compression capacity`, value: roundTo(activeDesignComp, 3), unit: "kip", cite: groupResult ? groupCites : primaryCites },
    { key: "design_uplift_kips", label: `Governing ${designMethod} uplift capacity`, value: roundTo(activeDesignUplift, 3), unit: "kip", cite: groupResult ? groupCites : primaryCites },
    { key: "effective_compression_demand_kips", label: "Effective compression demand (incl. downdrag)", value: roundTo(effectiveCompDemand, 3), unit: "kip", cite: primaryCites },
    { key: "group_efficiency_cl", label: "Converse-Labarre group efficiency eta_CL", value: groupResult ? groupResult.converseLabarreEfficiency : null, unit: groupResult ? "1" : null, cite: groupCites },
    { key: "group_block_design_compression_kips", label: `Group Terzaghi-Peck block ${designMethod} capacity`, value: groupResult ? groupResult.blockDesignCompressionKips : null, unit: groupResult ? "kip" : null, cite: groupCites },
    { key: "group_efficiency_design_compression_kips", label: `Group efficiency ${designMethod} capacity`, value: groupResult ? groupResult.efficiencyDesignCompressionKips : null, unit: groupResult ? "kip" : null, cite: groupCites },
  ];

  const detail: DeepFoundationPileResult = {
    foundationName: input.foundation_name ?? null,
    basis: input.basis ?? null,
    foundationType: input.foundation_type,
    designMethod,
    status,
    governingMode,
    governingUtilization: roundTo(governingUtilization, 4),
    geometry: {
      diameterOrWidthIn: input.diameter_or_width_in,
      widthFt: roundTo(geom.widthFt, 4),
      embedmentFt: input.embedment_ft,
      perimeterFt: roundTo(geom.perimeterFt, 4),
      tipAreaFt2: roundTo(geom.tipAreaFt2, 4),
      slendernessLOverB: roundTo(geom.slendernessLOverB, 3),
      groundwaterDepthFt: gwtFt,
      topExclusionFt: roundTo(topExclusionFt, 3),
      bottomExclusionFt: roundTo(bottomExclusionFt, 3),
      buoyantSelfWeightKips: roundTo(geom.buoyantSelfWeightKips, 3),
    },
    segments,
    tip,
    single: {
      nominalPositiveSideKips: roundTo(nominalPositiveSideKips, 3),
      nominalTipKips: roundTo(nominalTipKips, 3),
      nominalCompressionKips: roundTo(nominalCompressionKips, 3),
      unfactoredDowndragKips: roundTo(unfactoredDowndragKips, 3),
      downdragLoadFactor,
      factoredDowndragKips: roundTo(factoredDowndragKips, 3),
      geoDesignCompressionKips: roundTo(geoDesignCompressionKips, 3),
      structuralLimitKips,
      structuralCapGoverns,
      designCompressionKips: roundTo(singleDesignCompressionKips, 3),
      designUpliftKips: roundTo(singleDesignUpliftKips, 3),
    },
    group: groupResult,
    checks: {
      demandCompressionKips: input.factored_compression_kips,
      effectiveCompressionDemandKips: roundTo(effectiveCompDemand, 3),
      designCompressionKips: roundTo(activeDesignComp, 3),
      compressionUtilization: roundTo(compressionUtilization, 4),
      compressionPass,
      demandUpliftKips,
      designUpliftKips: roundTo(activeDesignUplift, 3),
      upliftUtilization: upliftUtilization !== null ? roundTo(upliftUtilization, 4) : null,
      upliftPass,
    },
    factors: {
      fsCompression: fsComp,
      fsUplift: fsUplift,
      ...factors,
    },
    assumptions,
  };

  return { values, steps, issues, detail };
}

export const DEEP_FOUNDATION_PILE_CALC = defineCalc({
  id: DEEP_FOUNDATION_PILE_CALC_ID,
  version: DEEP_FOUNDATION_PILE_VERSION,
  domain: "civil",
  title: "Drilled shaft & driven pile axial capacity (FHWA GEC-10/12 & AASHTO LRFD)",
  summary:
    "Static axial compression, uplift, negative skin friction (downdrag), and pile group capacity for drilled shafts and driven piles across 1–10 soil or rock strata using FHWA GEC-10/12 alpha/beta/rock-socket methods, AASHTO LRFD resistance factors or ASD safety factors, Converse-Labarre group efficiency, and Terzaghi-Peck block failure.",
  codeFamily: null,
  needsModel: false,
  input: deepFoundationPileInputSchema,
  example: {
    foundation_name: "DS-1 Bridge Pier Drilled Shaft",
    basis: "FHWA GEC-10 / AASHTO LRFD 9th ed. static axial design (synthetic boring B-1)",
    foundation_type: "drilled_shaft",
    diameter_or_width_in: 36,
    embedment_ft: 45,
    groundwater_depth_ft: 15,
    design_method: "LRFD",
    factored_compression_kips: 360,
    factored_uplift_kips: 120,
    layers: [
      { name: "Stiff Clay", thickness_ft: 25, soil_type: "clay", gamma_pcf: 120, su_psf: 2000 },
      { name: "Dense Sand", thickness_ft: 30, soil_type: "sand", gamma_pcf: 125, phi_deg: 36, n60: 35 },
    ],
  },
  references: DEEP_FOUNDATION_PILE_REFERENCES,
  run: (input) => solveDeepFoundationPile(input),
});
