// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, methodCite, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue } from "@permitzip/bim-calc";
import {
  dewPointFromVaporPressure,
  MAX_PSYCHROMETRIC_TEMP_C,
  MIN_PSYCHROMETRIC_TEMP_C,
  saturationVaporPressurePa,
} from "@permitzip/bim-kernel";
import { CONDENSATION_RISK_CALC_ID, CONDENSATION_RISK_VERSION } from "./condensation-risk-id";
import { CONDENSATION_RISK_REFERENCES } from "./condensation-risk-references";

/**
 * ISO 13788:2012 / ASHRAE Handbook—Fundamentals Ch. 25 steady-state Glaser
 * interstitial condensation, interior surface mold risk, and dew-point profile
 * calculator (`mech.condensation_risk`).
 *
 * Reuses the kernel's Hyland–Wexler `saturationVaporPressurePa` (ASHRAE
 * Fundamentals Ch. 1 Eqs. 5–6 over ice and liquid water, agreeing within
 * 0.05% with ISO 13788 Eq. E.7) and `dewPointFromVaporPressure` so every
 * psychrometric and hygrothermal calculation in MutinyBIM shares one source of
 * truth for saturation vapor pressure.
 */

/** Default interior surface thermal resistance for horizontal heat flow (ISO 6946:2017 Table 7), m²·K/W. */
export const DEFAULT_R_SI_M2K_W = 0.13;
/** Default exterior surface thermal resistance for horizontal heat flow (ISO 6946:2017 Table 7), m²·K/W. */
export const DEFAULT_R_SE_M2K_W = 0.04;
/** Default interior surface equivalent air layer thickness for vapor diffusion (ISO 13788:2012 §6.2), m. */
export const DEFAULT_SD_SI_M = 0;
/** Default exterior surface equivalent air layer thickness for vapor diffusion (ISO 13788:2012 §6.2), m. */
export const DEFAULT_SD_SE_M = 0;
/** Water vapor permeability of still air δ₀ (ISO 13788:2012 §6.4), kg/(m·s·Pa). */
export const VAPOR_PERMEABILITY_STILL_AIR_KG_M_S_PA = 2.0e-10;
/** Critical interior surface relative humidity for mold growth risk (ISO 13788:2012 §5.2), %. */
export const ISO_13788_MOLD_RH_PCT = 80;
/** Conversion factor from kg/(m²·s) to g/(m²·day): 1000 g/kg × 86,400 s/day. */
export const KG_M2_S_TO_G_M2_DAY = 8.64e7;

const CONSISTENCY_REL_TOL = 0.01;
const SD_ABS_TOL_M = 1e-4;
const X_EPS_M = 1e-12;
const HULL_EPS = 1e-12;

const trimmedText = (max: number) => z.string().trim().min(1).max(max);
const tempC = z
  .number()
  .finite()
  .min(MIN_PSYCHROMETRIC_TEMP_C, `Temperature must be >= ${MIN_PSYCHROMETRIC_TEMP_C} °C`)
  .max(MAX_PSYCHROMETRIC_TEMP_C, `Temperature must be <= ${MAX_PSYCHROMETRIC_TEMP_C} °C`);
const rhPct = z
  .number()
  .finite()
  .min(0, "Relative humidity must be between 0% and 100%")
  .max(100, "Relative humidity must be between 0% and 100%");

export const condensationRiskLayerInputSchema = z
  .object({
    name: trimmedText(120).describe("Layer material name (ordered from interior to exterior)."),
    thickness_mm: z.number().finite().positive("Layer thickness must be positive (mm)."),
    thermal_conductivity_w_mk: z
      .number()
      .finite()
      .positive("Thermal conductivity λ must be positive (W/(m·K)).")
      .optional()
      .describe("Thermal conductivity λ in W/(m·K). Provide this or r_value_m2k_w."),
    r_value_m2k_w: z
      .number()
      .finite()
      .positive("Layer thermal resistance R must be positive (m²·K/W).")
      .optional()
      .describe("Explicit layer thermal resistance R = d/λ in m²·K/W. Provide this or thermal_conductivity_w_mk."),
    mu: z
      .number()
      .finite()
      .min(1, "Water vapor diffusion resistance factor μ must be >= 1.")
      .optional()
      .describe("Dimensionless water vapor diffusion resistance factor μ (gives sd = μ·d). Provide this or sd_m."),
    sd_m: z
      .number()
      .finite()
      .nonnegative("Equivalent air layer thickness sd must be >= 0 m.")
      .optional()
      .describe("Explicit equivalent air layer thickness sd in meters (e.g. 50 m for a polyethylene vapor retarder). Provide this or mu."),
    source: trimmedText(300)
      .optional()
      .describe("Material thermal and vapor property citation (e.g. ISO 10456:2007 Table 3 or manufacturer datasheet)."),
  })
  .strict()
  .superRefine((layer, ctx) => {
    const dM = layer.thickness_mm / 1000;
    if (layer.thermal_conductivity_w_mk === undefined && layer.r_value_m2k_w === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["thermal_conductivity_w_mk"],
        message: `Layer "${layer.name}" must provide thermal_conductivity_w_mk or r_value_m2k_w.`,
      });
    } else if (layer.thermal_conductivity_w_mk !== undefined && layer.r_value_m2k_w !== undefined) {
      const expectedR = dM / layer.thermal_conductivity_w_mk;
      const relErr = Math.abs(layer.r_value_m2k_w - expectedR) / Math.max(expectedR, layer.r_value_m2k_w);
      if (relErr > CONSISTENCY_REL_TOL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["r_value_m2k_w"],
          message: `Layer "${layer.name}" has conflicting thermal_conductivity_w_mk (${layer.thermal_conductivity_w_mk} -> R = ${expectedR.toFixed(4)} m²·K/W) and r_value_m2k_w (${layer.r_value_m2k_w} m²·K/W). Provide one or matching values.`,
        });
      }
    }

    if (layer.mu === undefined && layer.sd_m === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["mu"],
        message: `Layer "${layer.name}" must provide mu or sd_m.`,
      });
    } else if (layer.mu !== undefined && layer.sd_m !== undefined) {
      const expectedSd = layer.mu * dM;
      const tol = Math.max(SD_ABS_TOL_M, CONSISTENCY_REL_TOL * Math.max(expectedSd, layer.sd_m));
      if (Math.abs(layer.sd_m - expectedSd) > tol) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["sd_m"],
          message: `Layer "${layer.name}" has conflicting mu (${layer.mu} -> sd = ${expectedSd.toFixed(4)} m) and sd_m (${layer.sd_m} m). Provide one or matching values.`,
        });
      }
    }
  });

export const condensationRiskInputSchema = z
  .object({
    assembly_name: trimmedText(160).optional().describe("Optional wall or roof assembly name for reporting."),
    basis: trimmedText(500).optional().describe("Optional design climate and assembly source basis note."),
    interior_temp_c: tempC.describe("Interior air dry-bulb temperature Ti (°C)."),
    interior_rh_pct: rhPct.describe("Interior air relative humidity φi (0–100%)."),
    exterior_temp_c: tempC.describe("Exterior air dry-bulb temperature Te (°C)."),
    exterior_rh_pct: rhPct.describe("Exterior air relative humidity φe (0–100%)."),
    r_si_m2k_w: z
      .number()
      .finite()
      .positive("Interior surface thermal resistance R_si must be positive (m²·K/W).")
      .optional()
      .describe("Interior surface film thermal resistance R_si in m²·K/W (default 0.13 per ISO 6946 Table 7 horizontal heat flow)."),
    r_se_m2k_w: z
      .number()
      .finite()
      .positive("Exterior surface thermal resistance R_se must be positive (m²·K/W).")
      .optional()
      .describe("Exterior surface film thermal resistance R_se in m²·K/W (default 0.04 per ISO 6946 Table 7 horizontal heat flow)."),
    sd_si_m: z
      .number()
      .finite()
      .nonnegative("Interior surface equivalent air layer thickness sd_si must be >= 0 m.")
      .optional()
      .describe("Interior surface vapor diffusion resistance sd_si in meters (default 0.0 m per ISO 13788 §6.2)."),
    sd_se_m: z
      .number()
      .finite()
      .nonnegative("Exterior surface equivalent air layer thickness sd_se must be >= 0 m.")
      .optional()
      .describe("Exterior surface vapor diffusion resistance sd_se in meters (default 0.0 m per ISO 13788 §6.2)."),
    layers: z
      .array(condensationRiskLayerInputSchema)
      .min(1, "At least one assembly layer is required.")
      .max(20, "At most 20 assembly layers are supported.")
      .describe("Ordered envelope layers from interior (index 0) to exterior."),
    condensation_duration_hours: z
      .number()
      .finite()
      .positive("Condensation duration must be positive (hours).")
      .optional()
      .describe("Optional steady-state condensation period in hours (e.g. 1440 h = 60 winter days) to compute accumulated moisture in g/m²."),
  })
  .strict()
  .superRefine((input, ctx) => {
    const sdSi = input.sd_si_m ?? DEFAULT_SD_SI_M;
    const sdSe = input.sd_se_m ?? DEFAULT_SD_SE_M;
    const totalSd =
      sdSi +
      sdSe +
      input.layers.reduce((sum, layer) => sum + (layer.sd_m ?? (layer.mu ?? 0) * (layer.thickness_mm / 1000)), 0);
    if (!Number.isFinite(totalSd) || totalSd <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["layers"],
        message: "Total assembly vapor diffusion thickness Sd must be strictly positive (> 0 m) for Glaser vapor profile analysis.",
      });
    }
  });

export type CondensationRiskLayerInput = z.input<typeof condensationRiskLayerInputSchema>;
export type CondensationRiskInput = z.input<typeof condensationRiskInputSchema>;
export type ParsedCondensationRiskInput = z.output<typeof condensationRiskInputSchema>;

export type CondensationRiskStatus = "pass" | "mold_risk" | "condensation_risk";

export interface CondensationRiskLayerResult {
  readonly index: number;
  readonly name: string;
  readonly thicknessMm: number;
  readonly thicknessM: number;
  readonly thermalConductivityWMK: number;
  readonly rValueM2KW: number;
  readonly mu: number;
  readonly sdM: number;
  readonly source: string;
  readonly sourceStated: boolean;
}

export interface CondensationRiskInterfaceResult {
  readonly index: number;
  readonly label: string;
  readonly positionMm: number;
  readonly cumulativeRM2KW: number;
  readonly cumulativeSdM: number;
  readonly tempC: number;
  readonly satPressurePa: number;
  readonly linearVaporPressurePa: number;
  readonly vaporPressurePa: number;
  readonly dewPointC: number | null;
  readonly relativeHumidityPct: number;
  readonly exceedsLinearSaturation: boolean;
  readonly condensationActive: boolean;
  readonly condensationRateKgM2S: number;
  readonly condensationRateGM2Day: number;
  readonly accumulatedMoistureGM2: number | null;
}

export interface CondensationPlaneResult {
  readonly interfaceIndex: number;
  readonly label: string;
  readonly positionMm: number;
  readonly cumulativeSdM: number;
  readonly tempC: number;
  readonly satPressurePa: number;
  readonly inflowFluxKgM2S: number;
  readonly outflowFluxKgM2S: number;
  readonly condensationRateKgM2S: number;
  readonly condensationRateGM2Day: number;
  readonly accumulatedMoistureGM2: number | null;
}

export interface CondensationRiskResult {
  readonly assemblyName: string | null;
  readonly basis: string | null;
  readonly status: CondensationRiskStatus;
  readonly boundary: {
    readonly interiorTempC: number;
    readonly interiorRhPct: number;
    readonly interiorSatPressurePa: number;
    readonly interiorVaporPressurePa: number;
    readonly interiorDewPointC: number | null;
    readonly exteriorTempC: number;
    readonly exteriorRhPct: number;
    readonly exteriorSatPressurePa: number;
    readonly exteriorVaporPressurePa: number;
    readonly exteriorDewPointC: number | null;
    readonly rSiM2KW: number;
    readonly rSeM2KW: number;
    readonly rSiSource: string;
    readonly rSeSource: string;
    readonly sdSiM: number;
    readonly sdSeM: number;
    readonly sdSiSource: string;
    readonly sdSeSource: string;
    readonly vaporDriveDirection: "outward" | "inward" | "balanced";
  };
  readonly thermal: {
    readonly totalRM2KW: number;
    readonly uValueWM2K: number;
    readonly heatFluxWM2: number;
    readonly totalThicknessMm: number;
  };
  readonly surface: {
    readonly interiorSurfaceTempC: number;
    readonly interiorSurfaceSatPressurePa: number;
    readonly interiorSurfaceRhPct: number;
    readonly exteriorSurfaceTempC: number;
    readonly exteriorSurfaceSatPressurePa: number;
    readonly exteriorSurfaceRhPct: number;
    readonly temperatureFactorFRsi: number | null;
    readonly surfaceCondensation: boolean;
    readonly moldRisk: boolean;
    readonly moldThresholdRhPct: number;
  };
  readonly vapor: {
    readonly totalSdM: number;
    readonly vaporPermeabilityAirKgMSPa: number;
    readonly interstitialCondensation: boolean;
    readonly totalCondensationRateKgM2S: number;
    readonly totalCondensationRateGM2Day: number;
    readonly condensationDurationHours: number | null;
    readonly accumulatedMoistureGM2: number | null;
  };
  readonly layers: readonly CondensationRiskLayerResult[];
  readonly interfaces: readonly CondensationRiskInterfaceResult[];
  readonly condensationPlanes: readonly CondensationPlaneResult[];
  readonly assumptions: readonly string[];
}

const CITE_THERMAL = [
  methodCite("ISO 6946:2017 §6 & Table 7", "1D series thermal resistance R_T = R_si + Σ(d/λ) + R_se, U = 1/R_T, and linear steady-state interface temperature profile"),
];
const CITE_SATURATION = [
  methodCite("ASHRAE Handbook—Fundamentals Ch. 1 (Eqs. 5–6) / ISO 13788:2012 Eq. E.7", "Hyland–Wexler saturation vapor pressure over liquid water (T >= 0 °C) and ice (T < 0 °C)"),
];
const CITE_SURFACE = [
  methodCite("ISO 13788:2012 §5", "Interior surface temperature factor f_Rsi = (T_si − T_e)/(T_i − T_e), mold risk check at φ_si >= 80%, and surface condensation check at φ_si >= 100%"),
];
const CITE_GLASER = [
  methodCite("ISO 13788:2012 §6 / ASHRAE Handbook—Fundamentals Ch. 25", "Steady-state Glaser vapor pressure profile via lower convex hull in (sd, p) space and condensation flux with δ₀ = 2.0×10⁻¹⁰ kg/(m·s·Pa)"),
];

interface HullPoint {
  readonly x: number;
  readonly y: number;
  /** Interface index that owns this saturation ceiling (-1 for boundary air anchors). */
  readonly interfaceIndex: number;
}

/**
 * Compute the lower convex hull of points strictly increasing in x.
 * Every interior vertex of the returned chain is an active Glaser condensation
 * plane where the physical steady-state vapor pressure touches p_sat and
 * net incoming diffusion flux strictly exceeds outgoing flux.
 */
function glaserLowerConvexHull(points: readonly HullPoint[]): readonly HullPoint[] {
  const hull: HullPoint[] = [];
  for (const pt of points) {
    while (hull.length >= 2) {
      const a = hull[hull.length - 2];
      const b = hull[hull.length - 1];
      if (!a || !b) break;
      const cross = (b.x - a.x) * (pt.y - a.y) - (b.y - a.y) * (pt.x - a.x);
      const scale = Math.max(1, Math.abs(a.y), Math.abs(pt.y));
      if (cross <= HULL_EPS * (pt.x - a.x) * scale) {
        hull.pop();
      } else {
        break;
      }
    }
    hull.push(pt);
  }
  return hull;
}

function interpolateOnHull(hull: readonly HullPoint[], x: number): number {
  const first = hull[0];
  const last = hull[hull.length - 1];
  if (!first || !last) return 0;
  if (x <= first.x + X_EPS_M) return first.y;
  if (x >= last.x - X_EPS_M) return last.y;
  for (let i = 0; i < hull.length - 1; i++) {
    const a = hull[i];
    const b = hull[i + 1];
    if (!a || !b) continue;
    if (x >= a.x - X_EPS_M && x <= b.x + X_EPS_M) {
      const dx = b.x - a.x;
      if (dx <= X_EPS_M) return Math.min(a.y, b.y);
      const t = Math.max(0, Math.min(1, (x - a.x) / dx));
      return a.y + t * (b.y - a.y);
    }
  }
  return last.y;
}

/**
 * Pure ISO 13788 / ASHRAE Ch. 25 Glaser interstitial condensation solver.
 * Shared by both `mech.condensation_risk` (`CALC_POINT`) and the live
 * calculation sheet block (`CALC_SHEET_POINT`) so their results cannot diverge.
 */
export function solveCondensationRisk(input: ParsedCondensationRiskInput): CalcOutput<CondensationRiskResult> {
  const rSi = input.r_si_m2k_w ?? DEFAULT_R_SI_M2K_W;
  const rSe = input.r_se_m2k_w ?? DEFAULT_R_SE_M2K_W;
  const sdSi = input.sd_si_m ?? DEFAULT_SD_SI_M;
  const sdSe = input.sd_se_m ?? DEFAULT_SD_SE_M;

  const rSiSource =
    input.r_si_m2k_w !== undefined
      ? "User-specified interior surface film resistance"
      : "ISO 6946:2017 Table 7 default (horizontal heat flow, R_si = 0.13 m²·K/W)";
  const rSeSource =
    input.r_se_m2k_w !== undefined
      ? "User-specified exterior surface film resistance"
      : "ISO 6946:2017 Table 7 default (horizontal heat flow, R_se = 0.04 m²·K/W)";
  const sdSiSource =
    input.sd_si_m !== undefined
      ? "User-specified interior surface vapor resistance"
      : "ISO 13788:2012 §6.2 default (sd_si = 0.0 m)";
  const sdSeSource =
    input.sd_se_m !== undefined
      ? "User-specified exterior surface vapor resistance"
      : "ISO 13788:2012 §6.2 default (sd_se = 0.0 m)";

  const layers: CondensationRiskLayerResult[] = input.layers.map((layer, idx) => {
    const thicknessM = layer.thickness_mm / 1000;
    const rValueM2KW =
      layer.r_value_m2k_w ??
      (layer.thermal_conductivity_w_mk !== undefined ? thicknessM / layer.thermal_conductivity_w_mk : 0);
    const thermalConductivityWMK = layer.thermal_conductivity_w_mk ?? thicknessM / rValueM2KW;
    const sdM = layer.sd_m ?? (layer.mu ?? 0) * thicknessM;
    const mu = layer.mu ?? sdM / thicknessM;
    const sourceStated = layer.source !== undefined;
    return {
      index: idx + 1,
      name: layer.name,
      thicknessMm: layer.thickness_mm,
      thicknessM,
      thermalConductivityWMK,
      rValueM2KW,
      mu,
      sdM,
      source: layer.source ?? "Not stated (verify against manufacturer datasheet or ISO 10456)",
      sourceStated,
    };
  });

  const totalThicknessMm = layers.reduce((sum, l) => sum + l.thicknessMm, 0);
  const totalRM2KW = rSi + layers.reduce((sum, l) => sum + l.rValueM2KW, 0) + rSe;
  const uValueWM2K = 1 / totalRM2KW;
  const deltaT = input.interior_temp_c - input.exterior_temp_c;
  const heatFluxWM2 = uValueWM2K * deltaT;
  const totalSdM = sdSi + layers.reduce((sum, l) => sum + l.sdM, 0) + sdSe;

  const interiorSatPressurePa = saturationVaporPressurePa(input.interior_temp_c);
  const exteriorSatPressurePa = saturationVaporPressurePa(input.exterior_temp_c);
  const interiorVaporPressurePa = (input.interior_rh_pct / 100) * interiorSatPressurePa;
  const exteriorVaporPressurePa = (input.exterior_rh_pct / 100) * exteriorSatPressurePa;
  const interiorDewPointC = interiorVaporPressurePa > 0 ? dewPointFromVaporPressure(interiorVaporPressurePa) : null;
  const exteriorDewPointC = exteriorVaporPressurePa > 0 ? dewPointFromVaporPressure(exteriorVaporPressurePa) : null;

  const vaporDriveDirection: "outward" | "inward" | "balanced" =
    Math.abs(interiorVaporPressurePa - exteriorVaporPressurePa) <= 1e-6
      ? "balanced"
      : interiorVaporPressurePa > exteriorVaporPressurePa
        ? "outward"
        : "inward";

  // Build thermal and linear vapor pressure profile across interfaces j = 0..N
  interface RawInterface {
    readonly index: number;
    readonly label: string;
    readonly positionMm: number;
    readonly cumulativeRM2KW: number;
    readonly cumulativeSdM: number;
    readonly tempC: number;
    readonly satPressurePa: number;
    readonly linearVaporPressurePa: number;
  }

  const rawInterfaces: RawInterface[] = [];
  let posMm = 0;
  let cumR = rSi;
  let cumSd = sdSi;

  for (let j = 0; j <= layers.length; j++) {
    const prevLayer = j > 0 ? layers[j - 1] : undefined;
    const nextLayer = j < layers.length ? layers[j] : undefined;
    if (prevLayer) {
      posMm += prevLayer.thicknessMm;
      cumR += prevLayer.rValueM2KW;
      cumSd += prevLayer.sdM;
    }
    const label =
      j === 0
        ? "Interior surface"
        : j === layers.length
          ? "Exterior surface"
          : `${prevLayer?.name ?? ""} / ${nextLayer?.name ?? ""}`;
    const tJ = input.interior_temp_c - (cumR / totalRM2KW) * deltaT;
    const pSatJ = saturationVaporPressurePa(tJ);
    const pLinJ = interiorVaporPressurePa + (exteriorVaporPressurePa - interiorVaporPressurePa) * (cumSd / totalSdM);
    rawInterfaces.push({
      index: j,
      label,
      positionMm: posMm,
      cumulativeRM2KW: cumR,
      cumulativeSdM: cumSd,
      tempC: tJ,
      satPressurePa: pSatJ,
      linearVaporPressurePa: pLinJ,
    });
  }

  // Interior surface condensation and mold risk (ISO 13788 §5)
  const interiorSurface = rawInterfaces[0];
  const exteriorSurface = rawInterfaces[rawInterfaces.length - 1];
  if (!interiorSurface || !exteriorSurface) {
    throw new Error("Condensation risk profile requires at least one layer.");
  }
  const interiorSurfaceRhPct = (interiorVaporPressurePa / interiorSurface.satPressurePa) * 100;
  const exteriorSurfaceRhPct = (exteriorVaporPressurePa / exteriorSurface.satPressurePa) * 100;
  const temperatureFactorFRsi = Math.abs(deltaT) > 1e-12 ? (interiorSurface.tempC - input.exterior_temp_c) / deltaT : null;
  const surfaceCondensation = interiorVaporPressurePa >= interiorSurface.satPressurePa * (1 - 1e-12);
  const moldRisk = interiorVaporPressurePa >= (ISO_13788_MOLD_RH_PCT / 100) * interiorSurface.satPressurePa * (1 - 1e-12);

  // Build strictly increasing x ceiling points for the Glaser lower convex hull.
  // Collapse coincident x values (when an internal layer has sd_m = 0) by taking
  // the minimum p_sat ceiling at that x coordinate so Δsd is always strictly > 0.
  let yStart = interiorVaporPressurePa;
  let yEnd = exteriorVaporPressurePa;
  const interiorCeilings: HullPoint[] = [];

  for (const iface of rawInterfaces) {
    if (iface.cumulativeSdM <= X_EPS_M) {
      yStart = Math.min(yStart, iface.satPressurePa);
      continue;
    }
    if (iface.cumulativeSdM >= totalSdM - X_EPS_M) {
      yEnd = Math.min(yEnd, iface.satPressurePa);
      continue;
    }
    const prev = interiorCeilings[interiorCeilings.length - 1];
    if (prev && Math.abs(iface.cumulativeSdM - prev.x) <= X_EPS_M) {
      if (iface.satPressurePa < prev.y) {
        interiorCeilings[interiorCeilings.length - 1] = {
          x: iface.cumulativeSdM,
          y: iface.satPressurePa,
          interfaceIndex: iface.index,
        };
      }
    } else {
      interiorCeilings.push({
        x: iface.cumulativeSdM,
        y: iface.satPressurePa,
        interfaceIndex: iface.index,
      });
    }
  }

  const hullInput: HullPoint[] = [
    { x: 0, y: yStart, interfaceIndex: -1 },
    ...interiorCeilings,
    { x: totalSdM, y: yEnd, interfaceIndex: -1 },
  ];
  const hull = glaserLowerConvexHull(hullInput);

  // Active interstitial condensation planes are strictly interior vertices of the lower hull
  const durationHours = input.condensation_duration_hours ?? null;
  const planeByInterface = new Map<number, CondensationPlaneResult>();
  const condensationPlanes: CondensationPlaneResult[] = [];

  for (let r = 1; r < hull.length - 1; r++) {
    const prev = hull[r - 1];
    const cur = hull[r];
    const next = hull[r + 1];
    if (!prev || !cur || !next) continue;
    const dSdIn = cur.x - prev.x;
    const dSdOut = next.x - cur.x;
    const inflowFluxKgM2S = VAPOR_PERMEABILITY_STILL_AIR_KG_M_S_PA * ((prev.y - cur.y) / dSdIn);
    const outflowFluxKgM2S = VAPOR_PERMEABILITY_STILL_AIR_KG_M_S_PA * ((cur.y - next.y) / dSdOut);
    const condensationRateKgM2S = inflowFluxKgM2S - outflowFluxKgM2S;
    if (condensationRateKgM2S <= 0) continue;
    const condensationRateGM2Day = condensationRateKgM2S * KG_M2_S_TO_G_M2_DAY;
    const accumulatedMoistureGM2 = durationHours !== null ? condensationRateGM2Day * (durationHours / 24) : null;
    const iface = rawInterfaces[cur.interfaceIndex];
    if (!iface) continue;
    const plane: CondensationPlaneResult = {
      interfaceIndex: iface.index,
      label: iface.label,
      positionMm: iface.positionMm,
      cumulativeSdM: iface.cumulativeSdM,
      tempC: iface.tempC,
      satPressurePa: iface.satPressurePa,
      inflowFluxKgM2S,
      outflowFluxKgM2S,
      condensationRateKgM2S,
      condensationRateGM2Day,
      accumulatedMoistureGM2,
    };
    planeByInterface.set(iface.index, plane);
    condensationPlanes.push(plane);
  }

  const interfaces: CondensationRiskInterfaceResult[] = rawInterfaces.map((iface) => {
    const plane = planeByInterface.get(iface.index);
    const vaporPressurePa = plane ? iface.satPressurePa : Math.min(iface.satPressurePa, interpolateOnHull(hull, iface.cumulativeSdM));
    const dewPointC = vaporPressurePa > 0 ? dewPointFromVaporPressure(vaporPressurePa) : null;
    const relativeHumidityPct = (vaporPressurePa / iface.satPressurePa) * 100;
    const exceedsLinearSaturation = iface.linearVaporPressurePa > iface.satPressurePa * (1 + 1e-12);
    return {
      index: iface.index,
      label: iface.label,
      positionMm: iface.positionMm,
      cumulativeRM2KW: iface.cumulativeRM2KW,
      cumulativeSdM: iface.cumulativeSdM,
      tempC: iface.tempC,
      satPressurePa: iface.satPressurePa,
      linearVaporPressurePa: iface.linearVaporPressurePa,
      vaporPressurePa,
      dewPointC,
      relativeHumidityPct,
      exceedsLinearSaturation,
      condensationActive: plane !== undefined,
      condensationRateKgM2S: plane?.condensationRateKgM2S ?? 0,
      condensationRateGM2Day: plane?.condensationRateGM2Day ?? 0,
      accumulatedMoistureGM2: durationHours !== null ? (plane?.accumulatedMoistureGM2 ?? 0) : null,
    };
  });

  const interstitialCondensation = condensationPlanes.length > 0;
  const totalCondensationRateKgM2S = condensationPlanes.reduce((s, p) => s + p.condensationRateKgM2S, 0);
  const totalCondensationRateGM2Day = totalCondensationRateKgM2S * KG_M2_S_TO_G_M2_DAY;
  const accumulatedMoistureGM2 = durationHours !== null ? totalCondensationRateGM2Day * (durationHours / 24) : null;

  const status: CondensationRiskStatus =
    surfaceCondensation || interstitialCondensation
      ? "condensation_risk"
      : moldRisk
        ? "mold_risk"
        : "pass";

  const assumptions: string[] = [
    "Steady-state 1D heat conduction and Fickian vapor diffusion only (ISO 13788 / ASHRAE Fundamentals Ch. 25 Glaser method).",
    "Air leakage (convective vapor transport), capillary liquid suction/redistribution, hygroscopic moisture storage, built-in construction moisture, wind-driven rain, and solar drying are not modeled.",
    "Thermal conductivity λ and vapor diffusion factor μ are treated as constant (independent of moisture content and temperature) across each layer.",
    `Surface film resistances: R_si = ${rSi} m²·K/W (${rSiSource}); R_se = ${rSe} m²·K/W (${rSeSource}).`,
    "When condensation or mold risk is detected, verify drying potential and transient moisture storage with a 1D/2D dynamic hygrothermal model (e.g. WUFI / EN 15026).",
  ];

  const issues: CalcIssue[] = [];
  if (surfaceCondensation) {
    issues.push({
      severity: "error",
      message: `Interior surface condensation predicted: T_si = ${interiorSurface.tempC.toFixed(2)} °C is at or below interior dew point (${interiorDewPointC !== null ? interiorDewPointC.toFixed(2) : "—"} °C), with interior surface RH ${interiorSurfaceRhPct.toFixed(1)}% >= 100%.`,
      cite: CITE_SURFACE,
    });
  } else if (moldRisk) {
    issues.push({
      severity: "warning",
      message: `Interior surface mold risk predicted (ISO 13788 §5.2): interior surface RH ${interiorSurfaceRhPct.toFixed(1)}% >= ${ISO_13788_MOLD_RH_PCT}% at T_si = ${interiorSurface.tempC.toFixed(2)} °C (f_Rsi = ${temperatureFactorFRsi !== null ? temperatureFactorFRsi.toFixed(3) : "—"}).`,
      cite: CITE_SURFACE,
    });
  }
  if (interstitialCondensation) {
    const planeSummary = condensationPlanes
      .map(
        (p) =>
          `interface ${p.interfaceIndex} (${p.label}, T = ${p.tempC.toFixed(2)} °C, rate = ${p.condensationRateGM2Day.toFixed(2)} g/(m²·day))`,
      )
      .join("; ");
    const durationNote =
      accumulatedMoistureGM2 !== null && durationHours !== null
        ? ` Total accumulated moisture over ${durationHours} h: ${accumulatedMoistureGM2.toFixed(1)} g/m².`
        : "";
    issues.push({
      severity: "error",
      message: `Interstitial condensation detected at ${condensationPlanes.length} plane(s): ${planeSummary}.${durationNote} Evaluate vapor control placement or run a transient hygrothermal simulation (WUFI / EN 15026).`,
      cite: CITE_GLASER,
    });
  }
  for (const layer of layers) {
    if (!layer.sourceStated) {
      issues.push({
        severity: "info",
        message: `Layer ${layer.index} ("${layer.name}"): material thermal/vapor property source not stated; verify λ and μ/sd against manufacturer datasheet or ISO 10456.`,
        cite: CITE_THERMAL,
      });
    }
  }

  const steps: CalcStep[] = [
    {
      label: "Thermal resistance and interface temperatures",
      detail: `R_T = ${rSi.toFixed(3)} + ${layers.map((l) => l.rValueM2KW.toFixed(4)).join(" + ")} + ${rSe.toFixed(3)} = ${totalRM2KW.toFixed(4)} m²·K/W; U = ${uValueWM2K.toFixed(4)} W/(m²·K); q = ${heatFluxWM2.toFixed(2)} W/m².`,
      cite: CITE_THERMAL,
    },
    {
      label: "Boundary vapor pressures and dew points",
      detail: `Interior ${input.interior_temp_c} °C / ${input.interior_rh_pct}% RH -> p_i = ${interiorVaporPressurePa.toFixed(1)} Pa (T_dp = ${interiorDewPointC !== null ? interiorDewPointC.toFixed(2) + " °C" : "none"}); exterior ${input.exterior_temp_c} °C / ${input.exterior_rh_pct}% RH -> p_e = ${exteriorVaporPressurePa.toFixed(1)} Pa (T_dp = ${exteriorDewPointC !== null ? exteriorDewPointC.toFixed(2) + " °C" : "none"}); drive: ${vaporDriveDirection}.`,
      cite: CITE_SATURATION,
    },
    {
      label: "Interior surface check (ISO 13788 §5)",
      detail: `T_si = ${interiorSurface.tempC.toFixed(2)} °C, p_sat(T_si) = ${interiorSurface.satPressurePa.toFixed(1)} Pa, φ_si = ${interiorSurfaceRhPct.toFixed(1)}%, f_Rsi = ${temperatureFactorFRsi !== null ? temperatureFactorFRsi.toFixed(4) : "n/a (Ti = Te)"}.`,
      cite: CITE_SURFACE,
    },
    {
      label: "Glaser vapor profile and condensation flux (ISO 13788 §6.4)",
      detail: interstitialCondensation
        ? `Total Sd = ${totalSdM.toFixed(3)} m. Lower convex hull identifies ${condensationPlanes.length} active condensation plane(s), total flux = ${totalCondensationRateGM2Day.toFixed(3)} g/(m²·day)${accumulatedMoistureGM2 !== null && durationHours !== null ? ` (${accumulatedMoistureGM2.toFixed(1)} g/m² over ${durationHours} h)` : ""}.`
        : `Total Sd = ${totalSdM.toFixed(3)} m. Linear vapor pressure remains below saturation at every interior interface (zero interstitial condensation).`,
      cite: CITE_GLASER,
    },
  ];

  const values: CalcValue[] = [
    { key: "status", label: "Condensation risk status", value: status, unit: null, cite: [...CITE_SURFACE, ...CITE_GLASER] },
    { key: "total_r_m2k_w", label: "Total thermal resistance R_T", value: totalRM2KW, unit: "m2.K/W", cite: CITE_THERMAL },
    { key: "u_value_w_m2k", label: "Overall U-value", value: uValueWM2K, unit: "W/m2.K", cite: CITE_THERMAL },
    { key: "heat_flux_w_m2", label: "Steady-state heat flux q", value: heatFluxWM2, unit: "W/m2", cite: CITE_THERMAL },
    { key: "total_sd_m", label: "Total equivalent air layer thickness S_d", value: totalSdM, unit: "m", cite: CITE_GLASER },
    { key: "interior_vapor_pressure_pa", label: "Interior vapor pressure p_i", value: interiorVaporPressurePa, unit: "Pa", cite: CITE_SATURATION },
    { key: "exterior_vapor_pressure_pa", label: "Exterior vapor pressure p_e", value: exteriorVaporPressurePa, unit: "Pa", cite: CITE_SATURATION },
    { key: "interior_dew_point_c", label: "Interior dew-point temperature", value: interiorDewPointC, unit: "degC", cite: CITE_SATURATION },
    { key: "exterior_dew_point_c", label: "Exterior dew-point temperature", value: exteriorDewPointC, unit: "degC", cite: CITE_SATURATION },
    { key: "interior_surface_temp_c", label: "Interior surface temperature T_si", value: interiorSurface.tempC, unit: "degC", cite: CITE_SURFACE },
    { key: "interior_surface_rh_pct", label: "Interior surface relative humidity φ_si", value: interiorSurfaceRhPct, unit: "%", cite: CITE_SURFACE },
    { key: "temperature_factor_f_rsi", label: "Interior surface temperature factor f_Rsi", value: temperatureFactorFRsi, unit: "1", cite: CITE_SURFACE },
    { key: "interior_surface_condensation", label: "Interior surface condensation", value: surfaceCondensation, unit: null, cite: CITE_SURFACE },
    { key: "interior_mold_risk", label: "Interior surface mold risk (φ_si >= 80%)", value: moldRisk, unit: null, cite: CITE_SURFACE },
    { key: "interstitial_condensation", label: "Interstitial condensation detected", value: interstitialCondensation, unit: null, cite: CITE_GLASER },
    { key: "condensation_plane_count", label: "Active condensation planes", value: condensationPlanes.length, unit: "ea", cite: CITE_GLASER },
    { key: "total_condensation_rate_g_m2_day", label: "Total condensation flux (g/(m²·day))", value: totalCondensationRateGM2Day, unit: null, cite: CITE_GLASER },
    { key: "total_condensation_rate_kg_m2_s", label: "Total condensation flux (kg/(m²·s))", value: totalCondensationRateKgM2S, unit: null, cite: CITE_GLASER },
    { key: "accumulated_moisture_g_m2", label: "Accumulated moisture (g/m²)", value: accumulatedMoistureGM2, unit: null, cite: CITE_GLASER },
  ];

  const detail: CondensationRiskResult = {
    assemblyName: input.assembly_name ?? null,
    basis: input.basis ?? null,
    status,
    boundary: {
      interiorTempC: input.interior_temp_c,
      interiorRhPct: input.interior_rh_pct,
      interiorSatPressurePa,
      interiorVaporPressurePa,
      interiorDewPointC,
      exteriorTempC: input.exterior_temp_c,
      exteriorRhPct: input.exterior_rh_pct,
      exteriorSatPressurePa,
      exteriorVaporPressurePa,
      exteriorDewPointC,
      rSiM2KW: rSi,
      rSeM2KW: rSe,
      rSiSource,
      rSeSource,
      sdSiM: sdSi,
      sdSeM: sdSe,
      sdSiSource,
      sdSeSource,
      vaporDriveDirection,
    },
    thermal: {
      totalRM2KW,
      uValueWM2K,
      heatFluxWM2,
      totalThicknessMm,
    },
    surface: {
      interiorSurfaceTempC: interiorSurface.tempC,
      interiorSurfaceSatPressurePa: interiorSurface.satPressurePa,
      interiorSurfaceRhPct,
      exteriorSurfaceTempC: exteriorSurface.tempC,
      exteriorSurfaceSatPressurePa: exteriorSurface.satPressurePa,
      exteriorSurfaceRhPct,
      temperatureFactorFRsi,
      surfaceCondensation,
      moldRisk,
      moldThresholdRhPct: ISO_13788_MOLD_RH_PCT,
    },
    vapor: {
      totalSdM,
      vaporPermeabilityAirKgMSPa: VAPOR_PERMEABILITY_STILL_AIR_KG_M_S_PA,
      interstitialCondensation,
      totalCondensationRateKgM2S,
      totalCondensationRateGM2Day,
      condensationDurationHours: durationHours,
      accumulatedMoistureGM2,
    },
    layers,
    interfaces,
    condensationPlanes,
    assumptions,
  };

  return { values, steps, issues, detail };
}

export const condensationRiskCalc = defineCalc({
  id: CONDENSATION_RISK_CALC_ID,
  version: CONDENSATION_RISK_VERSION,
  domain: "mechanical",
  title: "Interstitial condensation & dew-point profile (ISO 13788 / ASHRAE Glaser)",
  summary:
    "Steady-state 1D Glaser hygrothermal profile across an ordered multi-layer wall or roof assembly: computes interface temperatures, saturation and exact lower-convex-hull vapor pressures, interior surface mold risk (f_Rsi, φ_si >= 80%), interstitial condensation planes, moisture flux g/(m²·day), and seasonal moisture accumulation.",
  codeFamily: null,
  needsModel: false,
  input: condensationRiskInputSchema,
  example: {
    assembly_name: "Insulated timber wall with interior vapor retarder",
    basis: "Cold winter design: 20 °C / 50% RH interior, -10 °C / 80% RH exterior (ISO 6946 horizontal films)",
    interior_temp_c: 20,
    interior_rh_pct: 50,
    exterior_temp_c: -10,
    exterior_rh_pct: 80,
    condensation_duration_hours: 1440,
    layers: [
      { name: "Gypsum board", thickness_mm: 12.5, thermal_conductivity_w_mk: 0.25, mu: 8, source: "ISO 10456:2007 Table 3 — Gypsum plasterboard" },
      { name: "Polyethylene vapor retarder", thickness_mm: 0.2, thermal_conductivity_w_mk: 0.33, sd_m: 50, source: "ISO 10456:2007 Table 3 — PE vapor control layer (sd = 50 m)" },
      { name: "Mineral wool insulation", thickness_mm: 140, thermal_conductivity_w_mk: 0.035, mu: 1, source: "ISO 10456:2007 Table 4 — Mineral wool" },
      { name: "OSB exterior sheathing", thickness_mm: 12, thermal_conductivity_w_mk: 0.13, mu: 50, source: "ISO 10456:2007 Table 3 — Oriented strand board" },
    ],
  },
  references: CONDENSATION_RISK_REFERENCES,
  run(input) {
    return solveCondensationRisk(input);
  },
});

export const CONDENSATION_RISK_CALCS = [condensationRiskCalc] as const;
