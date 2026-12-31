// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";

type CalcValue = CalcOutput<unknown>["values"][number];
type CalcStep = CalcOutput<unknown>["steps"][number];
type CalcIssue = CalcOutput<unknown>["issues"][number];
import { z } from "zod";
import type { CivilCitation } from "./citations";
import { GRAVITY_FPS2 } from "./hec22";
import { WEIR_ORIFICE_SPILLWAY_CALC_ID, WEIR_ORIFICE_SPILLWAY_VERSION } from "./weir-orifice-spillway-id";
import { WEIR_ORIFICE_SPILLWAY_REFERENCES } from "./weir-orifice-spillway-references";

/**
 * USBR Design of Small Dams / FHWA HDS-4 / FHWA HEC-22 hydraulic weir, orifice,
 * and multi-stage outlet spillway rating curve calculator
 * (`civil.weir_orifice_spillway`).
 *
 * Supports 1–6 outlet stages on a single riser, dam, or detention basin:
 * - `sharp_crested_rect`: Francis rectangular weir with 0, 1, or 2 end
 *   contractions (`L_eff = max(0, L - 0.1·n·H)`, `Q = Cw·L_eff·H^1.5`).
 * - `broad_crested`: Broad-crested spillway (`Q = Cw·L·H^1.5`).
 * - `v_notch`: Triangular V-notch weir (`Q = Cv·tan(θ/2)·H^2.5`).
 * - `cipolletti`: Trapezoidal Cipolletti weir (`Q = 3.367·L·H^1.5`).
 * - `ogee_spillway`: USBR ogee crest (`Q = Co·L·H^1.5`, with USBR head-ratio
 *   adjustment `C = C0·(H/Hd)^0.12` clamped to `[0.78·C0, 1.08·C0]` when
 *   `design_head_ft` is provided).
 * - `orifice_circular` / `orifice_rect`: Submerged or free orifice
 *   (`Q = Cd·A·√(2·g·H_eff)`) with a partial-flow weir approximation when
 *   water surface elevation is below the orifice crown. With tailwater, the two
 *   ratings may differ there. Reject an inverse solution in a discharge gap.
 * - Optional tailwater submergence via the Villemonte (1947) equation for weirs
 *   and net effective head (`WSE - TW`) for submerged orifices.
 */

export const USBR_SMALL_DAMS_CITATION: CivilCitation = {
  source: "method",
  code: "USBR Design of Small Dams",
  edition: "3rd ed. (1987)",
  clause: "Chapter 9 (Spillways) & Water Measurement Manual",
  detail: "Ogee crest discharge Q = C·L·H^1.5 with head-ratio adjustment C/C0 = (H/Hd)^0.12, broad-crested and sharp-crested weirs, Cipolletti weir, and V-notch equations",
  text: "USBR Design of Small Dams (3rd ed.) Chapter 9 — Spillway & Weir Discharge Equations",
};

export const FHWA_HDS4_WEIR_CITATION: CivilCitation = {
  source: "method",
  code: "FHWA HDS-4, Introduction to Highway Hydraulics",
  edition: "4th ed. (2008)",
  clause: "Chapter 4 & Chapter 5 (Weirs and Orifices)",
  detail: "Francis sharp-crested rectangular weir with end contractions L_eff = L - 0.1·n·H, broad-crested weir, V-notch weir, and submerged/free orifice discharge",
  text: "FHWA HDS-4 (2008) — Weir and Orifice Hydraulics",
};

export const FHWA_HEC22_ORIFICE_CITATION: CivilCitation = {
  source: "method",
  code: "FHWA HEC-22, Urban Drainage Design Manual",
  edition: "4th ed.",
  clause: "Chapter 8 (Multi-Stage Outlet Structures & Orifice/Weir Flow)",
  detail: "Multi-stage detention outlet rating curves combining orifice Q = Cd·A·√(2gH) with partial-flow weir transition and crest weirs",
  text: "FHWA HEC-22 Chapter 8 — Multi-Stage Outlet Structures & Freeboard Rating",
};

export const VILLEMONTE_SUBMERGENCE_CITATION: CivilCitation = {
  source: "method",
  code: "Villemonte (1947) Submerged Weir Discharge",
  edition: "Engineering News-Record, Vol. 139, No. 26",
  clause: "Equation Ks = (1 - (H2/H1)^n)^0.385",
  detail: "Tailwater submergence reduction factor Ks for sharp-crested, broad-crested, ogee, Cipolletti (n = 1.5), and V-notch (n = 2.5) weirs",
  text: "Villemonte (1947) submerged weir reduction Ks = (1 - (H2/H1)^n)^0.385",
};

export const WEIR_ORIFICE_STAGE_TYPES = [
  "sharp_crested_rect",
  "broad_crested",
  "v_notch",
  "cipolletti",
  "ogee_spillway",
  "orifice_circular",
  "orifice_rect",
] as const;

export type WeirOrificeStageType = (typeof WEIR_ORIFICE_STAGE_TYPES)[number];

export type ControllingRegime = "orifice_controlled" | "weir_controlled" | "submerged" | "no_flow";

export type StageFlowMode =
  | "inactive"
  | "free_weir"
  | "submerged_weir"
  | "free_orifice"
  | "submerged_orifice"
  | "partial_orifice_weir"
  | "submerged_partial_orifice";

export const DEFAULT_SHARP_RECT_CW = 3.33;
export const DEFAULT_BROAD_CRESTED_CW = 2.85;
export const DEFAULT_V_NOTCH_CV = 2.5;
export const DEFAULT_V_NOTCH_ANGLE_DEG = 90;
export const DEFAULT_CIPOLLETTI_CW = 3.367;
export const DEFAULT_OGEE_CO = 3.9;
export const DEFAULT_ORIFICE_CD = 0.6;
export const DEFAULT_SPILLWAY_MIN_FREEBOARD_FT = 1.0;
export const DEFAULT_SPILLWAY_RATING_STEPS = 8;

const OGEE_CLAMP_MIN_RATIO = 0.78;
const OGEE_CLAMP_MAX_RATIO = 1.08;
const BISECTION_ITERATIONS = 80;
const EPS = 1e-9;

const trimmedText = (max: number) => z.string().trim().min(1).max(max);

export const weirOrificeStageInputSchema = z
  .object({
    id: trimmedText(40).describe("Unique stage identifier (e.g. 'low-orifice', 'main-weir')."),
    label: trimmedText(80).optional().describe("Optional display label for schedules and sheet tables."),
    type: z.enum(WEIR_ORIFICE_STAGE_TYPES).describe("Outlet hydraulic element type."),
    invert_el_ft: z.number().finite().describe("Weir crest or orifice invert elevation in feet."),
    crest_length_ft: z
      .number()
      .finite()
      .positive("Weir crest length must be positive (ft).")
      .optional()
      .describe("Weir crest length L in feet (required for sharp_crested_rect, broad_crested, cipolletti, ogee_spillway)."),
    cw: z
      .number()
      .finite()
      .positive("Weir discharge coefficient Cw must be positive.")
      .optional()
      .describe("Weir coefficient Cw (defaults: 3.33 sharp_crested_rect, 2.85 broad_crested, 3.367 cipolletti)."),
    n_contractions: z
      .union([z.literal(0), z.literal(1), z.literal(2)])
      .optional()
      .describe("Number of Francis end contractions (0, 1, or 2; default 0) for sharp_crested_rect."),
    notch_angle_deg: z
      .number()
      .finite()
      .gt(0, "V-notch angle must be > 0 degrees.")
      .lt(180, "V-notch angle must be < 180 degrees.")
      .optional()
      .describe("V-notch apex angle θ in degrees (default 90°) for v_notch."),
    cv: z
      .number()
      .finite()
      .positive("V-notch discharge coefficient Cv must be positive.")
      .optional()
      .describe("V-notch coefficient Cv in Q = Cv·tan(θ/2)·H^2.5 (default 2.50)."),
    co: z
      .number()
      .finite()
      .positive("Ogee discharge coefficient Co must be positive.")
      .optional()
      .describe("USBR ogee crest coefficient Co at design head Hd (default 3.90)."),
    design_head_ft: z
      .number()
      .finite()
      .positive("Ogee design head Hd must be positive (ft).")
      .optional()
      .describe("USBR ogee design head Hd in feet; enables C = Co·(H/Hd)^0.12 head-ratio adjustment."),
    diameter_ft: z
      .number()
      .finite()
      .positive("Circular orifice diameter must be positive (ft).")
      .optional()
      .describe("Circular orifice diameter D in feet (required for orifice_circular)."),
    width_ft: z
      .number()
      .finite()
      .positive("Rectangular orifice width must be positive (ft).")
      .optional()
      .describe("Rectangular orifice width W in feet (required for orifice_rect)."),
    height_ft: z
      .number()
      .finite()
      .positive("Rectangular orifice height must be positive (ft).")
      .optional()
      .describe("Rectangular orifice height H in feet (required for orifice_rect)."),
    cd: z
      .number()
      .finite()
      .positive("Orifice discharge coefficient Cd must be positive.")
      .optional()
      .describe("Orifice discharge coefficient Cd (default 0.60) for orifice_circular or orifice_rect."),
  })
  .strict()
  .superRefine((stage, ctx) => {
    const requireField = (ok: boolean, path: string, msg: string) => {
      if (!ok) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message: `Stage "${stage.id}" (${stage.type}): ${msg}` });
      }
    };
    switch (stage.type) {
      case "sharp_crested_rect":
      case "broad_crested":
      case "cipolletti":
      case "ogee_spillway":
        requireField(stage.crest_length_ft !== undefined, "crest_length_ft", "requires crest_length_ft.");
        break;
      case "v_notch":
        break;
      case "orifice_circular":
        requireField(stage.diameter_ft !== undefined, "diameter_ft", "requires diameter_ft.");
        break;
      case "orifice_rect":
        requireField(stage.width_ft !== undefined, "width_ft", "requires width_ft.");
        requireField(stage.height_ft !== undefined, "height_ft", "requires height_ft.");
        break;
    }
  });

export const weirOrificeSpillwayInputSchema = z
  .object({
    structure_name: trimmedText(120).optional().describe("Optional outlet structure or basin name."),
    basis: trimmedText(300).optional().describe("Optional hydrology / design storm basis note."),
    design_inflow_cfs: z.number().finite().nonnegative("Design inflow must be >= 0 cfs.").describe("Design storm peak inflow Q_design in cfs."),
    top_of_dam_el_ft: z.number().finite().describe("Top of dam / embankment / basin berm elevation in feet."),
    min_freeboard_ft: z
      .number()
      .finite()
      .nonnegative("Minimum freeboard must be >= 0 ft.")
      .optional()
      .describe("Required minimum freeboard below top of dam in feet (default 1.0 ft)."),
    design_wse_ft: z
      .number()
      .finite()
      .optional()
      .describe("Optional fixed design water surface elevation in feet. When omitted, bisection must balance Q_total(WSE) with design_inflow_cfs."),
    tailwater_el_ft: z
      .number()
      .finite()
      .optional()
      .describe("Optional downstream tailwater elevation in feet for Villemonte weir submergence and submerged orifice head."),
    rating_steps: z
      .number()
      .int("rating_steps must be an integer.")
      .min(2, "rating_steps must be between 2 and 50.")
      .max(50, "rating_steps must be between 2 and 50.")
      .optional()
      .describe("Number of elevation points in the output rating curve from lowest invert to top_of_dam_el_ft (default 8)."),
    stages: z
      .array(weirOrificeStageInputSchema)
      .min(1, "Provide at least 1 outlet stage.")
      .max(6, "At most 6 outlet stages are supported on one structure.")
      .describe("1 to 6 outlet stages on the riser, dam, or basin."),
  })
  .strict()
  .superRefine((data, ctx) => {
    const seen = new Set<string>();
    let minInvert = Infinity;
    for (let i = 0; i < data.stages.length; i++) {
      const s = data.stages[i];
      if (!s) continue;
      if (seen.has(s.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["stages", i, "id"],
          message: `Duplicate stage id "${s.id}". Every stage must have a unique id.`,
        });
      }
      seen.add(s.id);
      if (s.invert_el_ft < minInvert) minInvert = s.invert_el_ft;
      if (s.invert_el_ft >= data.top_of_dam_el_ft) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["stages", i, "invert_el_ft"],
          message: `Stage "${s.id}" invert_el_ft (${s.invert_el_ft} ft) must be strictly below top_of_dam_el_ft (${data.top_of_dam_el_ft} ft).`,
        });
      }
    }
    if (minInvert >= data.top_of_dam_el_ft) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["top_of_dam_el_ft"],
        message: "top_of_dam_el_ft must be higher than the lowest outlet stage invert.",
      });
    }
  });

export type WeirOrificeStageInput = z.output<typeof weirOrificeStageInputSchema>;
export type WeirOrificeSpillwayInput = z.output<typeof weirOrificeSpillwayInputSchema>;

export interface WeirOrificeStageResult {
  readonly id: string;
  readonly label: string;
  readonly type: WeirOrificeStageType;
  readonly invertElFt: number;
  readonly active: boolean;
  readonly flowMode: StageFlowMode;
  /** Upstream head above crest (weirs) or depth above invert (orifices), in ft. */
  readonly headFt: number;
  /** Effective hydraulic head driving discharge (equals headFt for free weirs; centroid or net TW head for orifices), in ft. */
  readonly effectiveHeadFt: number;
  /** Villemonte Ks (weirs) or √(H_eff / H_free) (orifices); 1.0 when unsubmerged. */
  readonly submergenceFactor: number;
  /** Effective discharge coefficient (Cw, Cv, Co, or Cd) applied at this WSE. */
  readonly effectiveCoeff: number;
  /** Effective crest length L_eff (ft) for linear weirs; null for V-notch and orifices. */
  readonly effectiveLengthFt: number | null;
  /** Full opening area (ft²) for orifices; null for weirs. */
  readonly areaFt2: number | null;
  readonly dischargeCfs: number;
  readonly sharePct: number;
  /** Mean flow velocity through wetted orifice area (ft/s); null for weirs or inactive orifices. */
  readonly velocityFps: number | null;
}

export interface RatingCurvePoint {
  readonly wseFt: number;
  readonly freeboardFt: number;
  readonly totalQCfs: number;
  readonly stageQCfs: Readonly<Record<string, number>>;
}

export interface WeirOrificeSpillwayDetail {
  readonly status: "pass" | "fail";
  readonly structureName: string;
  readonly basis: string | null;
  readonly designInflowCfs: number;
  readonly topOfDamElFt: number;
  readonly minFreeboardFt: number;
  readonly allowableWseFt: number;
  readonly tailwaterElFt: number | null;
  readonly designWseSolved: boolean;
  readonly designWseFt: number;
  readonly totalDischargeAtDesignWseCfs: number;
  readonly maxCapacityCfs: number;
  readonly topOfDamCapacityCfs: number;
  readonly providedFreeboardFt: number;
  readonly freeboardMet: boolean;
  readonly overtopping: boolean;
  readonly utilization: number | null;
  readonly controllingRegime: ControllingRegime;
  readonly stages: readonly WeirOrificeStageResult[];
  readonly ratingCurve: readonly RatingCurvePoint[];
}

function roundTo(v: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
}

/** Villemonte (1947) submergence factor Ks = (1 - (H2 / H1)^n)^0.385. */
export function villemonteFactor(h1Ft: number, h2Ft: number, exponent: 1.5 | 2.5): number {
  if (h1Ft <= 0) return 1;
  if (h2Ft <= 0) return 1;
  if (h2Ft >= h1Ft) return 0;
  const ratio = h2Ft / h1Ft;
  return Math.pow(Math.max(0, 1 - Math.pow(ratio, exponent)), 0.385);
}

/** Circular segment wetted area (ft²) for depth y in [0, D]. */
function circularWettedAreaFt2(diameterFt: number, depthFt: number): number {
  const r = diameterFt / 2;
  if (depthFt <= 0) return 0;
  if (depthFt >= diameterFt) return Math.PI * r * r;
  const arg = Math.max(-1, Math.min(1, (r - depthFt) / r));
  return r * r * Math.acos(arg) - (r - depthFt) * Math.sqrt(Math.max(0, 2 * r * depthFt - depthFt * depthFt));
}

/** Evaluate a single outlet stage at a given water surface elevation and optional tailwater. */
export function evaluateOutletStage(
  stage: WeirOrificeStageInput,
  wseFt: number,
  tailwaterElFt?: number,
): Omit<WeirOrificeStageResult, "sharePct"> {
  const label = stage.label ?? stage.id;

  if (stage.type === "orifice_circular" || stage.type === "orifice_rect") {
    const openingHeightFt = stage.type === "orifice_circular" ? (stage.diameter_ft ?? 0) : (stage.height_ft ?? 0);
    const fullAreaFt2 =
      stage.type === "orifice_circular"
        ? (Math.PI * openingHeightFt * openingHeightFt) / 4
        : (stage.width_ft ?? 0) * openingHeightFt;
    const cd = stage.cd ?? DEFAULT_ORIFICE_CD;
    const depthFt = wseFt - stage.invert_el_ft;

    if (depthFt <= 0) {
      return {
        id: stage.id,
        label,
        type: stage.type,
        invertElFt: stage.invert_el_ft,
        active: false,
        flowMode: "inactive",
        headFt: 0,
        effectiveHeadFt: 0,
        submergenceFactor: 1,
        effectiveCoeff: cd,
        effectiveLengthFt: null,
        areaFt2: fullAreaFt2,
        dischargeCfs: 0,
        velocityFps: null,
      };
    }

    const centroidElFt = stage.invert_el_ft + openingHeightFt / 2;
    if (depthFt >= openingHeightFt) {
      // Full orifice flow: Q = Cd * A * sqrt(2 * g * H_eff)
      const freeHeadFt = wseFt - centroidElFt;
      const submerged = tailwaterElFt !== undefined && tailwaterElFt > centroidElFt;
      const effectiveHeadFt = submerged ? Math.max(0, wseFt - tailwaterElFt) : freeHeadFt;
      const submergenceFactor = submerged && freeHeadFt > 0 ? Math.sqrt(effectiveHeadFt / freeHeadFt) : 1;
      const dischargeCfs = effectiveHeadFt > 0 ? cd * fullAreaFt2 * Math.sqrt(2 * GRAVITY_FPS2 * effectiveHeadFt) : 0;
      const velocityFps = fullAreaFt2 > 0 ? dischargeCfs / fullAreaFt2 : 0;
      return {
        id: stage.id,
        label,
        type: stage.type,
        invertElFt: stage.invert_el_ft,
        active: dischargeCfs > 0,
        flowMode: submerged ? "submerged_orifice" : "free_orifice",
        headFt: depthFt,
        effectiveHeadFt,
        submergenceFactor,
        effectiveCoeff: cd,
        effectiveLengthFt: null,
        areaFt2: fullAreaFt2,
        dischargeCfs,
        velocityFps,
      };
    }

    // Partial-flow weir transition (0 < depthFt < openingHeightFt), continuous at the crown for free outfall
    const qCrownFree = cd * fullAreaFt2 * Math.sqrt(GRAVITY_FPS2 * openingHeightFt);
    const qPartialFree = qCrownFree * Math.pow(depthFt / openingHeightFt, 1.5);
    const wettedAreaFt2 =
      stage.type === "orifice_circular"
        ? circularWettedAreaFt2(openingHeightFt, depthFt)
        : (stage.width_ft ?? 0) * depthFt;
    const h2Ft = tailwaterElFt !== undefined ? tailwaterElFt - stage.invert_el_ft : -1;
    const submerged = h2Ft > 0;
    let dischargeCfs: number;
    let submergenceFactor: number;
    if (submerged) {
      const ksVillemonte = villemonteFactor(depthFt, h2Ft, 1.5);
      const qVillemonte = ksVillemonte * qPartialFree;
      // Cap at submerged orifice bound over wetted area so Q(WSE) remains monotonic across the crown
      const netHeadFt = Math.max(0, wseFt - (tailwaterElFt ?? wseFt));
      const qSubmergedBound = cd * wettedAreaFt2 * Math.sqrt(2 * GRAVITY_FPS2 * netHeadFt);
      dischargeCfs = Math.min(qVillemonte, qSubmergedBound);
      submergenceFactor = qPartialFree > 0 ? dischargeCfs / qPartialFree : 0;
    } else {
      dischargeCfs = qPartialFree;
      submergenceFactor = 1;
    }
    const velocityFps = wettedAreaFt2 > EPS ? dischargeCfs / wettedAreaFt2 : 0;
    return {
      id: stage.id,
      label,
      type: stage.type,
      invertElFt: stage.invert_el_ft,
      active: dischargeCfs > 0,
      flowMode: submerged ? "submerged_partial_orifice" : "partial_orifice_weir",
      headFt: depthFt,
      effectiveHeadFt: submerged ? Math.max(0, wseFt - (tailwaterElFt ?? wseFt)) : depthFt,
      submergenceFactor,
      effectiveCoeff: cd,
      effectiveLengthFt: null,
      areaFt2: fullAreaFt2,
      dischargeCfs,
      velocityFps,
    };
  }

  // Weir stages
  const h1Ft = wseFt - stage.invert_el_ft;
  if (h1Ft <= 0) {
    const defaultCoeff =
      stage.type === "sharp_crested_rect"
        ? (stage.cw ?? DEFAULT_SHARP_RECT_CW)
        : stage.type === "broad_crested"
          ? (stage.cw ?? DEFAULT_BROAD_CRESTED_CW)
          : stage.type === "v_notch"
            ? (stage.cv ?? DEFAULT_V_NOTCH_CV)
            : stage.type === "cipolletti"
              ? (stage.cw ?? DEFAULT_CIPOLLETTI_CW)
              : (stage.co ?? DEFAULT_OGEE_CO);
    return {
      id: stage.id,
      label,
      type: stage.type,
      invertElFt: stage.invert_el_ft,
      active: false,
      flowMode: "inactive",
      headFt: 0,
      effectiveHeadFt: 0,
      submergenceFactor: 1,
      effectiveCoeff: defaultCoeff,
      effectiveLengthFt: stage.type === "v_notch" ? null : (stage.crest_length_ft ?? null),
      areaFt2: null,
      dischargeCfs: 0,
      velocityFps: null,
    };
  }

  let qFree = 0;
  let effectiveCoeff = 0;
  let effectiveLengthFt: number | null = null;
  let exponent: 1.5 | 2.5 = 1.5;

  switch (stage.type) {
    case "sharp_crested_rect": {
      const cw = stage.cw ?? DEFAULT_SHARP_RECT_CW;
      const nContractions = stage.n_contractions ?? 0;
      const l = stage.crest_length_ft ?? 0;
      const lEff = Math.max(0, l - 0.1 * nContractions * h1Ft);
      effectiveCoeff = cw;
      effectiveLengthFt = lEff;
      qFree = cw * lEff * Math.pow(h1Ft, 1.5);
      break;
    }
    case "broad_crested": {
      const cw = stage.cw ?? DEFAULT_BROAD_CRESTED_CW;
      const l = stage.crest_length_ft ?? 0;
      effectiveCoeff = cw;
      effectiveLengthFt = l;
      qFree = cw * l * Math.pow(h1Ft, 1.5);
      break;
    }
    case "v_notch": {
      const cv = stage.cv ?? DEFAULT_V_NOTCH_CV;
      const angleDeg = stage.notch_angle_deg ?? DEFAULT_V_NOTCH_ANGLE_DEG;
      const halfRad = ((angleDeg / 2) * Math.PI) / 180;
      effectiveCoeff = cv;
      effectiveLengthFt = null;
      exponent = 2.5;
      qFree = cv * Math.tan(halfRad) * Math.pow(h1Ft, 2.5);
      break;
    }
    case "cipolletti": {
      const cw = stage.cw ?? DEFAULT_CIPOLLETTI_CW;
      const l = stage.crest_length_ft ?? 0;
      effectiveCoeff = cw;
      effectiveLengthFt = l;
      qFree = cw * l * Math.pow(h1Ft, 1.5);
      break;
    }
    case "ogee_spillway": {
      const co = stage.co ?? DEFAULT_OGEE_CO;
      const l = stage.crest_length_ft ?? 0;
      const cEff =
        stage.design_head_ft !== undefined
          ? Math.min(co * OGEE_CLAMP_MAX_RATIO, Math.max(co * OGEE_CLAMP_MIN_RATIO, co * Math.pow(h1Ft / stage.design_head_ft, 0.12)))
          : co;
      effectiveCoeff = cEff;
      effectiveLengthFt = l;
      qFree = cEff * l * Math.pow(h1Ft, 1.5);
      break;
    }
  }

  const h2Ft = tailwaterElFt !== undefined ? tailwaterElFt - stage.invert_el_ft : -1;
  const submerged = h2Ft > 0;
  const ks = submerged ? villemonteFactor(h1Ft, h2Ft, exponent) : 1;
  const dischargeCfs = ks * qFree;

  return {
    id: stage.id,
    label,
    type: stage.type,
    invertElFt: stage.invert_el_ft,
    active: dischargeCfs > 0,
    flowMode: submerged ? "submerged_weir" : "free_weir",
    headFt: h1Ft,
    effectiveHeadFt: h1Ft,
    submergenceFactor: ks,
    effectiveCoeff,
    effectiveLengthFt,
    areaFt2: null,
    dischargeCfs,
    velocityFps: null,
  };
}

/** Total discharge across all stages at water surface elevation `wseFt`. */
export function totalOutletDischarge(
  stages: readonly WeirOrificeStageInput[],
  wseFt: number,
  tailwaterElFt?: number,
): number {
  let sum = 0;
  for (const s of stages) sum += evaluateOutletStage(s, wseFt, tailwaterElFt).dischargeCfs;
  return sum;
}

/**
 * Solve water surface elevation for target discharge `targetQCfs` by bisection
 * from `minInvertFt`. The caller verifies the residual at the trial elevation.
 */
function solveDesignWseFt(
  stages: readonly WeirOrificeStageInput[],
  targetQCfs: number,
  minInvertFt: number,
  topOfDamElFt: number,
  tailwaterElFt?: number,
): { readonly wseFt: number; readonly bracketed: boolean } {
  if (targetQCfs <= 0) return { wseFt: minInvertFt, bracketed: true };

  // Start lower bound at minInvertFt (or tailwater if tailwater drowns lowest invert)
  let lo = minInvertFt;
  const baseSpan = Math.max(1, topOfDamElFt - minInvertFt);
  let hi = topOfDamElFt;

  // First check whether target is reached within [lo, topOfDamElFt] by scanning
  // so contracted rectangular weirs (whose Francis formula can peak at extreme H > 3L)
  // always bracket the physically meaningful first crossing.
  const scanSteps = 64;
  let foundHi: number | null = null;
  let bestWse = lo;
  let bestQ = totalOutletDischarge(stages, lo, tailwaterElFt);

  for (let i = 1; i <= scanSteps; i++) {
    const w = lo + (i / scanSteps) * (hi - lo);
    const q = totalOutletDischarge(stages, w, tailwaterElFt);
    if (q > bestQ) {
      bestQ = q;
      bestWse = w;
    }
    if (q >= targetQCfs) {
      lo = lo + ((i - 1) / scanSteps) * (hi - lo);
      foundHi = w;
      break;
    }
  }

  // If inflow exceeds top-of-dam capacity, expand above top of dam
  if (foundHi === null) {
    let prevW = hi;
    let prevQ = totalOutletDischarge(stages, prevW, tailwaterElFt);
    let step = baseSpan;
    for (let expand = 0; expand < 20; expand++) {
      const nextW = prevW + step;
      const nextQ = totalOutletDischarge(stages, nextW, tailwaterElFt);
      if (nextQ > bestQ) {
        bestQ = nextQ;
        bestWse = nextW;
      }
      if (nextQ >= targetQCfs) {
        lo = prevW;
        foundHi = nextW;
        break;
      }
      // Stop expanding if Francis contraction collapse prevents further Q growth
      if (nextQ <= prevQ + EPS && nextW > topOfDamElFt + 10 * baseSpan) {
        return { wseFt: bestWse, bracketed: false };
      }
      prevW = nextW;
      prevQ = nextQ;
      step *= 2;
    }
  }

  if (foundHi === null) {
    return { wseFt: bestWse, bracketed: false };
  }

  let hiBound = foundHi;
  for (let iter = 0; iter < BISECTION_ITERATIONS; iter++) {
    const mid = (lo + hiBound) / 2;
    const qMid = totalOutletDischarge(stages, mid, tailwaterElFt);
    if (qMid < targetQCfs) lo = mid;
    else hiBound = mid;
  }
  return { wseFt: (lo + hiBound) / 2, bracketed: true };
}

function classifyRegime(stages: readonly WeirOrificeStageResult[], totalQCfs: number): ControllingRegime {
  if (totalQCfs <= EPS) return "no_flow";
  let submergedQ = 0;
  let orificeQ = 0;
  let weirQ = 0;
  for (const s of stages) {
    if (!s.active) continue;
    if (s.submergenceFactor < 1 - 1e-4) submergedQ += s.dischargeCfs;
    if (s.flowMode === "free_orifice" || s.flowMode === "submerged_orifice") {
      orificeQ += s.dischargeCfs;
    } else {
      weirQ += s.dischargeCfs;
    }
  }
  if (submergedQ > 0.5 * totalQCfs) return "submerged";
  return orificeQ >= weirQ ? "orifice_controlled" : "weir_controlled";
}

function formatStageTypeLabel(type: WeirOrificeStageType): string {
  switch (type) {
    case "sharp_crested_rect":
      return "Sharp-crested rectangular weir";
    case "broad_crested":
      return "Broad-crested weir";
    case "v_notch":
      return "V-notch triangular weir";
    case "cipolletti":
      return "Cipolletti trapezoidal weir";
    case "ogee_spillway":
      return "USBR ogee spillway";
    case "orifice_circular":
      return "Circular orifice";
    case "orifice_rect":
      return "Rectangular orifice";
  }
}

export function solveWeirOrificeSpillway(
  input: WeirOrificeSpillwayInput,
): CalcOutput<WeirOrificeSpillwayDetail> {
  const minFreeboardFt = input.min_freeboard_ft ?? DEFAULT_SPILLWAY_MIN_FREEBOARD_FT;
  const ratingSteps = input.rating_steps ?? DEFAULT_SPILLWAY_RATING_STEPS;
  const structureName = input.structure_name ?? "Multi-Stage Outlet Spillway";
  const basis = input.basis ?? null;
  const tailwaterElFt = input.tailwater_el_ft;
  const minInvertFt = Math.min(...input.stages.map((s) => s.invert_el_ft));
  const allowableWseFt = input.top_of_dam_el_ft - minFreeboardFt;

  const maxCapacityCfs = allowableWseFt > minInvertFt ? totalOutletDischarge(input.stages, allowableWseFt, tailwaterElFt) : 0;
  const topOfDamCapacityCfs = totalOutletDischarge(input.stages, input.top_of_dam_el_ft, tailwaterElFt);

  const specified = input.design_wse_ft !== undefined;
  let designWseFt: number;
  let bracketed = true;
  if (input.design_wse_ft !== undefined) {
    designWseFt = input.design_wse_ft;
  } else {
    const solved = solveDesignWseFt(input.stages, input.design_inflow_cfs, minInvertFt, input.top_of_dam_el_ft, tailwaterElFt);
    designWseFt = solved.wseFt;
    bracketed = solved.bracketed;
  }

  const rawStages = input.stages.map((s) => evaluateOutletStage(s, designWseFt, tailwaterElFt));
  const totalDischargeAtDesignWseCfs = rawStages.reduce((sum, s) => sum + s.dischargeCfs, 0);
  const stages: WeirOrificeStageResult[] = rawStages.map((s) => ({
    ...s,
    sharePct: totalDischargeAtDesignWseCfs > EPS ? (s.dischargeCfs / totalDischargeAtDesignWseCfs) * 100 : 0,
  }));

  // When tailwater covers part of an opening, the two discharge equations
  // can jump at its crown. A narrow elevation bracket alone does not prove
  // equilibrium. A user-supplied elevation instead asks how much can pass.
  const flowTolerance = Math.min(1e-4, input.design_inflow_cfs * 1e-6);
  const balanced = Math.abs(totalDischargeAtDesignWseCfs - input.design_inflow_cfs) <= flowTolerance;
  const designWseSolved = !specified && bracketed && balanced;
  const unresolved = !specified && !designWseSolved;
  const providedFreeboardFt = input.top_of_dam_el_ft - designWseFt;
  const overtopping = designWseFt > input.top_of_dam_el_ft + 1e-6;
  const freeboardMet = !unresolved && providedFreeboardFt >= minFreeboardFt - 1e-6 && !overtopping;
  const dischargeMet = !unresolved && totalDischargeAtDesignWseCfs >= input.design_inflow_cfs - flowTolerance;
  const capacityMet = maxCapacityCfs >= input.design_inflow_cfs - flowTolerance;
  const status: "pass" | "fail" = freeboardMet && dischargeMet && capacityMet ? "pass" : "fail";
  const utilization =
    maxCapacityCfs > EPS ? input.design_inflow_cfs / maxCapacityCfs : input.design_inflow_cfs <= EPS ? 0 : null;
  const controllingRegime = classifyRegime(stages, totalDischargeAtDesignWseCfs);

  // Build rating curve from lowest invert to top_of_dam_el_ft
  const ratingCurve: RatingCurvePoint[] = [];
  for (let i = 0; i < ratingSteps; i++) {
    const frac = i / (ratingSteps - 1);
    const wseFt = minInvertFt + frac * (input.top_of_dam_el_ft - minInvertFt);
    const stageQCfs: Record<string, number> = {};
    let totalQCfs = 0;
    for (const s of input.stages) {
      const q = evaluateOutletStage(s, wseFt, tailwaterElFt).dischargeCfs;
      stageQCfs[s.id] = roundTo(q, 4);
      totalQCfs += q;
    }
    ratingCurve.push({
      wseFt: roundTo(wseFt, 4),
      freeboardFt: roundTo(input.top_of_dam_el_ft - wseFt, 4),
      totalQCfs: roundTo(totalQCfs, 4),
      stageQCfs,
    });
  }

  // Citations active for this configuration
  const hasWeir = input.stages.some((s) => s.type !== "orifice_circular" && s.type !== "orifice_rect");
  const hasOrifice = input.stages.some((s) => s.type === "orifice_circular" || s.type === "orifice_rect");
  const hasOgee = input.stages.some((s) => s.type === "ogee_spillway");
  const hasSubmergence = stages.some((s) => s.active && s.submergenceFactor < 1 - 1e-4);

  const primaryCites: CivilCitation[] = [
    ...(hasOgee || hasWeir ? [USBR_SMALL_DAMS_CITATION] : []),
    FHWA_HDS4_WEIR_CITATION,
    ...(hasOrifice || input.stages.length > 1 ? [FHWA_HEC22_ORIFICE_CITATION] : []),
    ...(hasSubmergence ? [VILLEMONTE_SUBMERGENCE_CITATION] : []),
  ];

  const issues: CalcIssue[] = [];
  if (!bracketed) {
    issues.push({
      severity: "error",
      message: `Outlet structure cannot pass ${input.design_inflow_cfs.toFixed(2)} cfs at any head without contraction collapse; max attainable discharge is ${totalDischargeAtDesignWseCfs.toFixed(2)} cfs.`,
      cite: primaryCites,
    });
  } else if (unresolved) {
    issues.push({
      severity: "error",
      message: `No flow balance at the rating transition. At ${designWseFt.toFixed(4)} ft, outflow is ${totalDischargeAtDesignWseCfs.toPrecision(6)} cfs for ${input.design_inflow_cfs.toPrecision(6)} cfs inflow. Review the stage rating and tailwater before using this elevation.`,
      cite: primaryCites,
    });
  } else if (overtopping) {
    issues.push({
      severity: "error",
      message: `Design WSE (${designWseFt.toFixed(2)} ft) overtops top of dam (${input.top_of_dam_el_ft.toFixed(2)} ft) by ${(designWseFt - input.top_of_dam_el_ft).toFixed(2)} ft; top-of-dam capacity is ${topOfDamCapacityCfs.toFixed(2)} cfs vs ${input.design_inflow_cfs.toFixed(2)} cfs inflow.`,
      cite: [FHWA_HEC22_ORIFICE_CITATION, USBR_SMALL_DAMS_CITATION],
    });
  } else if (!freeboardMet) {
    issues.push({
      severity: "error",
      message: `Provided freeboard (${providedFreeboardFt.toFixed(2)} ft at WSE ${designWseFt.toFixed(2)} ft) is less than required ${minFreeboardFt.toFixed(2)} ft minimum; allowable capacity at ${allowableWseFt.toFixed(2)} ft is ${maxCapacityCfs.toFixed(2)} cfs vs ${input.design_inflow_cfs.toFixed(2)} cfs inflow.`,
      cite: [FHWA_HEC22_ORIFICE_CITATION, USBR_SMALL_DAMS_CITATION],
    });
  } else if (!dischargeMet) {
    issues.push({
      severity: "error",
      message: `Discharge at specified design WSE ${designWseFt.toFixed(2)} ft (${totalDischargeAtDesignWseCfs.toFixed(2)} cfs) is less than design inflow (${input.design_inflow_cfs.toFixed(2)} cfs).`,
      cite: primaryCites,
    });
  }

  // Hydraulic guideline advisories
  for (let i = 0; i < input.stages.length; i++) {
    const inp = input.stages[i];
    const res = stages[i];
    if (!inp || !res || !res.active) continue;

    if (
      inp.type === "sharp_crested_rect" &&
      (inp.n_contractions ?? 0) > 0 &&
      inp.crest_length_ft !== undefined &&
      res.headFt > inp.crest_length_ft / 3
    ) {
      issues.push({
        severity: "warning",
        message: `Stage "${inp.id}": head H = ${res.headFt.toFixed(2)} ft exceeds Francis end-contraction guideline L/3 = ${(inp.crest_length_ft / 3).toFixed(2)} ft.`,
        cite: [FHWA_HDS4_WEIR_CITATION],
      });
    }
    if (
      inp.type === "ogee_spillway" &&
      inp.design_head_ft !== undefined &&
      res.headFt > 1.33 * inp.design_head_ft
    ) {
      issues.push({
        severity: "warning",
        message: `Stage "${inp.id}": head ratio H/Hd = ${(res.headFt / inp.design_head_ft).toFixed(2)} exceeds 1.33; check for subatmospheric crest pressures and cavitation per USBR Design of Small Dams Ch. 9.`,
        cite: [USBR_SMALL_DAMS_CITATION],
      });
    }
    if (res.submergenceFactor < 0.99) {
      issues.push({
        severity: res.submergenceFactor < 0.75 ? "warning" : "info",
        message: `Stage "${inp.id}" is submerged by tailwater (${tailwaterElFt?.toFixed(2)} ft): reduction factor Ks = ${res.submergenceFactor.toFixed(3)} (${((1 - res.submergenceFactor) * 100).toFixed(1)}% discharge reduction).`,
        cite: res.flowMode === "submerged_orifice" ? [FHWA_HEC22_ORIFICE_CITATION] : [VILLEMONTE_SUBMERGENCE_CITATION],
      });
    }
  }

  const activeStageCount = stages.filter((s) => s.active).length;

  const steps: CalcStep[] = [
    {
      label: "Allowable headwater & spillway capacity",
      detail: `Top of dam = ${input.top_of_dam_el_ft.toFixed(2)} ft, min freeboard = ${minFreeboardFt.toFixed(2)} ft -> max allowable WSE = ${allowableWseFt.toFixed(2)} ft. Capacity at allowable WSE = ${maxCapacityCfs.toFixed(2)} cfs (top-of-dam capacity = ${topOfDamCapacityCfs.toFixed(2)} cfs)${tailwaterElFt !== undefined ? ` with tailwater at ${tailwaterElFt.toFixed(2)} ft` : " under free discharge"}.`,
      cite: primaryCites,
    },
    {
      label: unresolved ? "Unresolved design WSE" : designWseSolved ? "Solved design WSE (bisection)" : "Evaluated specified design WSE",
      detail: `${unresolved ? "Unresolved trial" : designWseSolved ? "Bisection solved" : "Evaluated"} design WSE = ${designWseFt.toFixed(4)} ft for Q_design = ${input.design_inflow_cfs.toFixed(2)} cfs -> Q_total = ${totalDischargeAtDesignWseCfs.toFixed(2)} cfs across ${activeStageCount}/${stages.length} active stage(s); controlling regime: ${controllingRegime}.`,
      cite: primaryCites,
    },
    ...stages.map((s): CalcStep => ({
      label: `Stage ${s.id} (${formatStageTypeLabel(s.type)})`,
      detail: s.active
        ? `Invert ${s.invertElFt.toFixed(2)} ft, mode ${s.flowMode}, H = ${s.headFt.toFixed(3)} ft${s.effectiveLengthFt !== null ? `, L_eff = ${s.effectiveLengthFt.toFixed(3)} ft` : ""}${s.submergenceFactor < 1 - 1e-4 ? `, Ks = ${s.submergenceFactor.toFixed(3)}` : ""}, coeff = ${s.effectiveCoeff.toFixed(3)} -> Q = ${s.dischargeCfs.toFixed(3)} cfs (${s.sharePct.toFixed(1)}%)${s.velocityFps !== null ? `, V = ${s.velocityFps.toFixed(2)} ft/s` : ""}.`
        : `Invert ${s.invertElFt.toFixed(2)} ft is at or above design WSE (${designWseFt.toFixed(2)} ft) -> inactive (0 cfs).`,
      cite:
        s.type === "orifice_circular" || s.type === "orifice_rect"
          ? [FHWA_HEC22_ORIFICE_CITATION, FHWA_HDS4_WEIR_CITATION]
          : s.submergenceFactor < 1 - 1e-4
            ? [USBR_SMALL_DAMS_CITATION, VILLEMONTE_SUBMERGENCE_CITATION]
            : [USBR_SMALL_DAMS_CITATION, FHWA_HDS4_WEIR_CITATION],
    })),
    {
      label: "Freeboard & adequacy verdict",
      detail: unresolved ? "No equilibrium water level. Resolve the outlet rating before checking freeboard." : `Provided freeboard = ${providedFreeboardFt.toFixed(3)} ft vs required ${minFreeboardFt.toFixed(2)} ft; utilization = ${utilization !== null ? utilization.toFixed(4) : "n/a"} -> ${status.toUpperCase()}.`,
      cite: [FHWA_HEC22_ORIFICE_CITATION, USBR_SMALL_DAMS_CITATION],
    },
  ];

  const values: CalcValue[] = [
    { key: "status", label: "Spillway freeboard status", value: status, unit: null, cite: primaryCites },
    { key: "design_inflow_cfs", label: "Design peak inflow", value: input.design_inflow_cfs, unit: "cfs", cite: primaryCites },
    { key: "design_wse_ft", label: "Design water surface elevation", value: unresolved ? null : roundTo(designWseFt, 4), unit: "ft", cite: primaryCites },
    { key: "total_discharge_at_design_wse_cfs", label: "Total discharge at design WSE", value: unresolved ? null : roundTo(totalDischargeAtDesignWseCfs, 4), unit: "cfs", cite: primaryCites },
    { key: "max_capacity_cfs", label: "Max allowable capacity (with freeboard)", value: roundTo(maxCapacityCfs, 4), unit: "cfs", cite: primaryCites },
    { key: "top_of_dam_capacity_cfs", label: "Top-of-dam capacity (zero freeboard)", value: roundTo(topOfDamCapacityCfs, 4), unit: "cfs", cite: primaryCites },
    { key: "provided_freeboard_ft", label: "Provided freeboard", value: unresolved ? null : roundTo(providedFreeboardFt, 4), unit: "ft", cite: [FHWA_HEC22_ORIFICE_CITATION, USBR_SMALL_DAMS_CITATION] },
    { key: "min_freeboard_ft", label: "Minimum required freeboard", value: minFreeboardFt, unit: "ft", cite: [FHWA_HEC22_ORIFICE_CITATION] },
    { key: "freeboard_met", label: "Freeboard requirement met", value: freeboardMet, unit: null, cite: [FHWA_HEC22_ORIFICE_CITATION] },
    { key: "overtopping", label: "Dam overtopping", value: overtopping, unit: null, cite: [USBR_SMALL_DAMS_CITATION] },
    { key: "utilization", label: "Allowable capacity utilization", value: utilization !== null ? roundTo(utilization, 4) : null, unit: "1", cite: primaryCites },
    { key: "controlling_regime", label: "Controlling hydraulic regime", value: controllingRegime, unit: null, cite: primaryCites },
    { key: "active_stage_count", label: "Active outlet stages at design WSE", value: activeStageCount, unit: "ea", cite: [FHWA_HEC22_ORIFICE_CITATION] },
    { key: "stage_count", label: "Total outlet stages", value: stages.length, unit: "ea", cite: [FHWA_HEC22_ORIFICE_CITATION] },
  ];

  return {
    values,
    steps,
    issues,
    detail: {
      status,
      structureName,
      basis,
      designInflowCfs: input.design_inflow_cfs,
      topOfDamElFt: input.top_of_dam_el_ft,
      minFreeboardFt,
      allowableWseFt,
      tailwaterElFt: tailwaterElFt ?? null,
      designWseSolved,
      designWseFt: roundTo(designWseFt, 4),
      totalDischargeAtDesignWseCfs: roundTo(totalDischargeAtDesignWseCfs, 4),
      maxCapacityCfs: roundTo(maxCapacityCfs, 4),
      topOfDamCapacityCfs: roundTo(topOfDamCapacityCfs, 4),
      providedFreeboardFt: roundTo(providedFreeboardFt, 4),
      freeboardMet,
      overtopping,
      utilization: utilization !== null ? roundTo(utilization, 4) : null,
      controllingRegime,
      stages,
      ratingCurve,
    },
  };
}

export const WEIR_ORIFICE_SPILLWAY_EXAMPLE: z.input<typeof weirOrificeSpillwayInputSchema> = {
  structure_name: "Detention Basin Multi-Stage Riser",
  basis: "FHWA HEC-22 / USBR 2-stage detention riser check (45 cfs design storm)",
  design_inflow_cfs: 45,
  top_of_dam_el_ft: 106.0,
  min_freeboard_ft: 1.0,
  rating_steps: 8,
  stages: [
    {
      id: "low-orifice",
      label: "12-in Low-Flow Orifice",
      type: "orifice_circular",
      invert_el_ft: 100.0,
      diameter_ft: 1.0,
      cd: 0.6,
    },
    {
      id: "main-weir",
      label: "8-ft Sharp-Crested Riser Weir",
      type: "sharp_crested_rect",
      invert_el_ft: 103.0,
      crest_length_ft: 8.0,
      cw: 3.33,
      n_contractions: 2,
    },
  ],
};

export const WEIR_ORIFICE_SPILLWAY_CALC = defineCalc({
  id: WEIR_ORIFICE_SPILLWAY_CALC_ID,
  version: WEIR_ORIFICE_SPILLWAY_VERSION,
  domain: "civil",
  title: "Hydraulic Weir, Orifice & Multi-Stage Outlet Spillway Rating Curve (USBR / FHWA HDS-4)",
  summary:
    "Multi-stage (1–6) outlet rating curve and freeboard check for sharp-crested rectangular (Francis), broad-crested, V-notch, Cipolletti, and USBR ogee weirs plus circular/rectangular orifices with partial-flow weir transition and optional Villemonte tailwater submergence.",
  codeFamily: null,
  needsModel: false,
  input: weirOrificeSpillwayInputSchema,
  example: WEIR_ORIFICE_SPILLWAY_EXAMPLE,
  references: WEIR_ORIFICE_SPILLWAY_REFERENCES,
  run: (input) => solveWeirOrificeSpillway(input),
});
