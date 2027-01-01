// SPDX-License-Identifier: Apache-2.0
import { defineCalc, round, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { z } from "zod";
import { GROUND_GRID_IEEE80_CALC_ID, GROUND_GRID_IEEE80_CALC_VERSION } from "./ground-grid-ieee80-id";
import { GROUND_GRID_IEEE80_REFERENCES } from "./ground-grid-ieee80-references";

/**
 * `electrical.ground_grid_ieee80`: IEEE Std 80-2013 AC substation and commercial
 * grounding grid resistance (Sverak Eq. 57), ground potential rise (GPR),
 * surface layer derating (Eq. 27), tolerable touch/step voltages (Eq. 29-34),
 * Onderdonk conductor thermal sizing (Eq. 37 / Table 1), and mesh/step voltage
 * safety verification (Section 16.5, Eq. 85-97).
 */

export { GROUND_GRID_IEEE80_CALC_ID, GROUND_GRID_IEEE80_CALC_VERSION } from "./ground-grid-ieee80-id";

export type GroundGridBodyWeight = "50kg" | "70kg";
export type GroundGridConductorMaterial = "copper_annealed" | "copper_clad_steel_40" | "copper_clad_steel_30";
export type GroundGridStatus = "PASS" | "FAIL";

export interface GroundGridMaterialConstants {
  readonly label: string;
  readonly alphaR: number;
  readonly koC: number;
  readonly tmC: number;
  readonly rhoRUohmCm: number;
  readonly tcapJPerCm3C: number;
}

/** IEEE Std 80-2013 Table 1 conductor material thermal constants (at Tr = 20°C). */
export const IEEE80_MATERIAL_TABLE: Readonly<Record<GroundGridConductorMaterial, GroundGridMaterialConstants>> = {
  copper_annealed: {
    label: "Copper, annealed soft-drawn (100% IACS)",
    alphaR: 0.00393,
    koC: 234,
    tmC: 1083,
    rhoRUohmCm: 1.72,
    tcapJPerCm3C: 3.42,
  },
  copper_clad_steel_40: {
    label: "Copper-clad steel wire (40% IACS)",
    alphaR: 0.00378,
    koC: 245,
    tmC: 1084,
    rhoRUohmCm: 4.4,
    tcapJPerCm3C: 3.85,
  },
  copper_clad_steel_30: {
    label: "Copper-clad steel wire (30% IACS)",
    alphaR: 0.00378,
    koC: 245,
    tmC: 1084,
    rhoRUohmCm: 5.86,
    tcapJPerCm3C: 3.85,
  },
};

const BODY_WEIGHT_K: Readonly<Record<GroundGridBodyWeight, number>> = {
  "50kg": 0.116,
  "70kg": 0.157,
};

export const GROUND_GRID_INPUTS_NOTE =
  "Inputs taken as given: soil and surface-layer resistivities, grid geometry, fault current, current division factor Sf, decrement factor Df (or X/R), fault duration tf, and conductor properties are supplied by the engineer; verify soil measurements (IEEE Std 81) and system fault studies before issue.";

export const GROUND_GRID_SCOPE_NOTE =
  "Uniform single-layer soil model and rectangular grounding grid with optional perimeter/corner ground rods per IEEE Std 80-2013 (0.25 m <= h <= 2.5 m). Outside this check: multi-layer soil models, irregular L/T/U grid shapes, transferred potentials to metallic fences/pipes/communications (Section 17.3), seasonal soil freezing/drying, and mechanical/corrosion allowance.";

function ieee80(clause: string, detail?: string): Citation {
  return {
    source: "method",
    code: "IEEE Std 80",
    edition: "2013",
    clause,
    ...(detail !== undefined ? { detail } : {}),
    text: detail ? `IEEE Std 80-2013 ${clause} (${detail})` : `IEEE Std 80-2013 ${clause}`,
  };
}

const CITE_CS = ieee80("Eq. 27", "surface layer derating factor Cs");
const CITE_ETOUCH = ieee80("§8.3, Eq. 29–34", "tolerable touch and step voltage");
const CITE_ONDERDONK = ieee80("§11.3.1.1, Eq. 37 & Table 1", "minimum conductor area for thermal fault duty");
const CITE_SVERAK = ieee80("§14.2, Eq. 57", "Sverak grid resistance Rg");
const CITE_DECREMENT = ieee80("§15.10, Eq. 79–80", "decrement factor Df and maximum grid current Ig");
const CITE_GPR = ieee80("§14.1, §17.3", "ground potential rise GPR = Ig × Rg");
const CITE_KM = ieee80("§16.5.1, Eq. 85–93", "mesh voltage Em, geometric factor Km, irregularity factor Ki, effective length Lm");
const CITE_KS = ieee80("§16.5.2, Eq. 95–97", "step voltage Es, geometric factor Ks, effective length Ls");
const CITE_GEOM = ieee80("§16.5.1", "rectangular grid geometry and conductor lengths");

export const groundGridIeee80InputSchema = z
  .object({
    mark: z.string().trim().min(1).max(80).optional().describe("Optional grid tag or substation identifier."),
    lx_m: z.number().finite().min(0.5).max(2000).describe("Grid length along X (m)."),
    ly_m: z.number().finite().min(0.5).max(2000).describe("Grid width along Y (m)."),
    d_m: z.number().finite().min(0.25).max(500).describe("Spacing between parallel grid conductors D (m)."),
    h_m: z.number().finite().min(0.25).max(2.5).describe("Grid burial depth h (m); IEEE 80-2013 validity 0.25 <= h <= 2.5 m."),
    n_rods: z.number().int().min(0).max(1000).default(0).describe("Number of perimeter/corner ground rods (>= 0)."),
    lr_m: z.number().finite().min(0).max(50).default(0).describe("Individual ground rod length Lr (m)."),
    rho_ohm_m: z.number().finite().min(1).max(100_000).describe("Uniform soil resistivity rho (ohm-m)."),
    rho_s_ohm_m: z.number().finite().min(1).max(100_000).optional().describe("Surface layer (crushed rock/asphalt) resistivity rho_s (ohm-m); defaults to rho_ohm_m."),
    hs_m: z.number().finite().min(0).max(2.0).default(0).describe("Surface layer thickness hs (m); 0 when no surface layer is installed."),
    if_a: z.number().finite().positive().max(500_000).describe("Symmetrical RMS fault current If (A)."),
    sf: z.number().finite().gt(0).max(1).default(1.0).describe("Fault current division factor Sf (0 < Sf <= 1, default 1.0)."),
    df: z.number().finite().min(1.0).max(2.0).optional().describe("Decrement factor Df (>= 1.0). Omit to compute from xr_ratio or default to 1.0."),
    xr_ratio: z.number().finite().min(0).max(200).optional().describe("System X/R ratio at fault bus for computing Df per IEEE 80 §15.10."),
    freq_hz: z.union([z.literal(50), z.literal(60)]).default(60).describe("System frequency (50 or 60 Hz) used with xr_ratio (default 60)."),
    tf_s: z.number().finite().min(0.03).max(3.0).describe("Fault clearing / shock duration tf (s); Dalziel validity 0.03 <= tf <= 3.0 s."),
    cp: z.number().finite().min(0.5).max(3.0).default(1.0).describe("Corrective projection factor Cp for future system growth (default 1.0)."),
    body_weight: z.enum(["50kg", "70kg"]).default("50kg").describe('Body weight basis ("50kg" -> k = 0.116; "70kg" -> k = 0.157).'),
    conductor_material: z.enum(["copper_annealed", "copper_clad_steel_40", "copper_clad_steel_30"]).default("copper_annealed").describe("Grid conductor material per IEEE 80-2013 Table 1."),
    d_cond_mm: z.number().finite().min(1.0).max(100).optional().describe("Conductor diameter d (mm). Optional if cond_area_mm2 is provided."),
    cond_area_mm2: z.number().finite().min(1.0).max(5000).optional().describe("Conductor cross-sectional area (mm²). Optional if d_cond_mm is provided."),
    ta_c: z.number().finite().min(-40).max(100).default(40).describe("Ambient temperature Ta (°C, default 40°C)."),
  })
  .strict()
  .superRefine((i, ctx) => {
    if (i.d_m > Math.min(i.lx_m, i.ly_m)) {
      ctx.addIssue({
        code: "custom",
        path: ["d_m"],
        message: `Conductor spacing d_m (${i.d_m} m) cannot exceed the shorter grid dimension min(lx_m, ly_m) = ${Math.min(i.lx_m, i.ly_m)} m.`,
      });
    }
    if (i.n_rods > 0 && i.lr_m <= 0) {
      ctx.addIssue({
        code: "custom",
        path: ["lr_m"],
        message: "Provide a positive rod length lr_m (m) when n_rods > 0.",
      });
    }
    if (i.n_rods === 0 && i.lr_m > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["n_rods"],
        message: "Set n_rods > 0 when a non-zero rod length lr_m is given, or set lr_m = 0.",
      });
    }
    if (i.df !== undefined && i.xr_ratio !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["df"],
        message: "Provide either decrement factor df or xr_ratio, not both.",
      });
    }
    if (i.d_cond_mm === undefined && i.cond_area_mm2 === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["cond_area_mm2"],
        message: "Provide conductor size via cond_area_mm2 (mm²) or d_cond_mm (mm).",
      });
    }
    const dCondMm = i.d_cond_mm ?? (i.cond_area_mm2 !== undefined ? 2 * Math.sqrt(i.cond_area_mm2 / Math.PI) : 0);
    const dCondM = dCondMm / 1000;
    if (dCondM >= 0.25 * i.h_m) {
      const limitM = round(0.25 * i.h_m, 4);
      ctx.addIssue({
        code: "custom",
        path: ["d_cond_mm"],
        message: `Conductor diameter (${round(dCondM, 4)} m) must be less than 0.25 × h_m (${limitM} m) per IEEE 80-2013 §16.5.1.`,
      });
    }
    if (dCondM >= i.d_m) {
      ctx.addIssue({
        code: "custom",
        path: ["d_cond_mm"],
        message: `Conductor diameter (${round(dCondM, 4)} m) must be smaller than conductor spacing d_m (${i.d_m} m).`,
      });
    }
  });

export type GroundGridIeee80Input = z.input<typeof groundGridIeee80InputSchema>;
export type GroundGridIeee80ParsedInput = z.output<typeof groundGridIeee80InputSchema>;

export interface GroundGridIeee80Result {
  readonly mark: string | null;
  readonly status: GroundGridStatus;
  readonly failedChecks: readonly string[];
  readonly advisories: readonly string[];
  readonly lxM: number;
  readonly lyM: number;
  readonly dM: number;
  readonly hM: number;
  readonly areaM2: number;
  readonly perimeterM: number;
  readonly nxConductors: number;
  readonly nyConductors: number;
  readonly lcM: number;
  readonly nRods: number;
  readonly lrSingleM: number;
  readonly lrTotalM: number;
  readonly ltM: number;
  readonly rhoOhmM: number;
  readonly rhoSOhmM: number;
  readonly effectiveSurfaceRhoOhmM: number;
  readonly hsM: number;
  readonly cs: number;
  readonly bodyWeight: GroundGridBodyWeight;
  readonly kBody: number;
  readonly tfS: number;
  readonly etouchV: number;
  readonly estepV: number;
  readonly ifA: number;
  readonly sf: number;
  readonly cp: number;
  readonly df: number;
  readonly dfSource: "given" | "xr_ratio" | "default";
  readonly xrRatio: number | null;
  readonly freqHz: 50 | 60;
  readonly taOffsetS: number | null;
  readonly igA: number;
  readonly conductorMaterial: GroundGridConductorMaterial;
  readonly conductorMaterialLabel: string;
  readonly taC: number;
  readonly dCondMm: number;
  readonly condAreaMm2: number;
  readonly amm2Min: number;
  readonly conductorUtilization: number;
  readonly conductorOk: boolean;
  readonly rgOhm: number;
  readonly gprV: number;
  readonly na: number;
  readonly nb: number;
  readonly nc: number;
  readonly nd: number;
  readonly nEffective: number;
  readonly kii: number;
  readonly kh: number;
  readonly km: number;
  readonly ki: number;
  readonly lmM: number;
  readonly emV: number;
  readonly touchUtilization: number;
  readonly touchOk: boolean;
  readonly ks: number;
  readonly lsM: number;
  readonly esV: number;
  readonly stepUtilization: number;
  readonly stepOk: boolean;
  readonly gprExceedsEtouch: boolean;
  readonly rgExceeds5Ohm: boolean;
}

/** Pure IEEE Std 80-2013 calculation engine shared by ctx.calc and the live sheet block. */
export function computeGroundGridIeee80(raw: GroundGridIeee80Input): GroundGridIeee80Result {
  const i = groundGridIeee80InputSchema.parse(raw);

  // 1. Rectangular grid geometry
  const areaM2 = i.lx_m * i.ly_m;
  const perimeterM = 2 * (i.lx_m + i.ly_m);
  // Conductors spaced along X (each of length ly_m) and spaced along Y (each of length lx_m).
  const nxConductors = Math.max(2, Math.ceil(i.lx_m / i.d_m - 1e-9) + 1);
  const nyConductors = Math.max(2, Math.ceil(i.ly_m / i.d_m - 1e-9) + 1);
  const lcM = nyConductors * i.lx_m + nxConductors * i.ly_m;
  const lrTotalM = i.n_rods * i.lr_m;
  const ltM = lcM + lrTotalM;

  // 2. Surface layer derating factor Cs (IEEE 80-2013 Eq. 27)
  const rhoSOhmM = i.rho_s_ohm_m ?? i.rho_ohm_m;
  const hasSurfaceLayer = i.hs_m > 0;
  const effectiveSurfaceRhoOhmM = hasSurfaceLayer ? rhoSOhmM : i.rho_ohm_m;
  const cs = !hasSurfaceLayer || rhoSOhmM === i.rho_ohm_m
    ? 1.0
    : 1 - (0.09 * (1 - i.rho_ohm_m / rhoSOhmM)) / (2 * i.hs_m + 0.09);

  // 3. Tolerable touch and step voltages (IEEE 80-2013 Eq. 29-34)
  const kBody = BODY_WEIGHT_K[i.body_weight];
  const sqrtTf = Math.sqrt(i.tf_s);
  const etouchV = ((1000 + 1.5 * cs * effectiveSurfaceRhoOhmM) * kBody) / sqrtTf;
  const estepV = ((1000 + 6.0 * cs * effectiveSurfaceRhoOhmM) * kBody) / sqrtTf;

  // 4. Decrement factor Df (IEEE 80-2013 §15.10, Eq. 79-80) and maximum grid current Ig
  let df: number;
  let dfSource: "given" | "xr_ratio" | "default";
  let taOffsetS: number | null = null;
  if (i.df !== undefined) {
    df = i.df;
    dfSource = "given";
  } else if (i.xr_ratio !== undefined) {
    dfSource = "xr_ratio";
    taOffsetS = i.xr_ratio / (2 * Math.PI * i.freq_hz);
    df = taOffsetS === 0
      ? 1.0
      : Math.sqrt(1 + (taOffsetS / i.tf_s) * (1 - Math.exp((-2 * i.tf_s) / taOffsetS)));
  } else {
    df = 1.0;
    dfSource = "default";
  }
  const igA = df * i.sf * i.cp * i.if_a;

  // 5. Minimum conductor cross-sectional area (IEEE 80-2013 Eq. 37 / Table 1)
  const mat = IEEE80_MATERIAL_TABLE[i.conductor_material];
  const condAreaMm2 = i.cond_area_mm2 ?? Math.PI * Math.pow((i.d_cond_mm as number) / 2, 2);
  const dCondMm = i.d_cond_mm ?? 2 * Math.sqrt(condAreaMm2 / Math.PI);
  const iCondKa = (i.if_a * df) / 1000;
  const onderdonkDenom = Math.sqrt(
    ((mat.tcapJPerCm3C * 1e-4) / (i.tf_s * mat.alphaR * mat.rhoRUohmCm)) *
      Math.log((mat.koC + mat.tmC) / (mat.koC + i.ta_c)),
  );
  const amm2Min = iCondKa / onderdonkDenom;
  const conductorUtilization = amm2Min / condAreaMm2;
  const conductorOk = condAreaMm2 >= amm2Min;

  // 6. Grid resistance Rg (Sverak Eq. 57) and Ground Potential Rise (GPR)
  const rgOhm =
    i.rho_ohm_m *
    (1 / ltM + (1 / Math.sqrt(20 * areaM2)) * (1 + 1 / (1 + i.h_m * Math.sqrt(20 / areaM2))));
  const gprV = igA * rgOhm;

  // 7. Mesh voltage Em and Step voltage Es (IEEE 80-2013 §16.5, Eq. 85-97)
  const na = (2 * lcM) / perimeterM;
  const nb = Math.sqrt(perimeterM / (4 * Math.sqrt(areaM2)));
  const nc = 1.0;
  const nd = 1.0;
  const nEffective = na * nb * nc * nd;

  const hasRods = i.n_rods > 0;
  const kii = hasRods ? 1.0 : 1 / Math.pow(2 * nEffective, 2 / nEffective);
  const kh = Math.sqrt(1 + i.h_m); // h0 = 1.0 m
  const dCondM = dCondMm / 1000;

  const kmLogArg =
    (i.d_m * i.d_m) / (16 * i.h_m * dCondM) +
    ((i.d_m + 2 * i.h_m) * (i.d_m + 2 * i.h_m)) / (8 * i.d_m * dCondM) -
    i.h_m / (4 * dCondM);
  const km =
    (1 / (2 * Math.PI)) *
    (Math.log(kmLogArg) + (kii / kh) * Math.log(8 / (Math.PI * (2 * nEffective - 1))));

  const ki = 0.644 + 0.148 * nEffective;

  const lmM = hasRods
    ? lcM + (1.55 + 1.22 * (i.lr_m / Math.sqrt(i.lx_m * i.lx_m + i.ly_m * i.ly_m))) * lrTotalM
    : lcM;
  const emV = (i.rho_ohm_m * km * ki * igA) / lmM;

  const ks =
    (1 / Math.PI) *
    (1 / (2 * i.h_m) + 1 / (i.d_m + i.h_m) + (1 / i.d_m) * (1 - Math.pow(0.5, nEffective - 2)));
  const lsM = 0.75 * lcM + 0.85 * lrTotalM;
  const esV = (i.rho_ohm_m * ks * ki * igA) / lsM;

  // 8. Compliance checks and advisories
  const touchUtilization = emV / etouchV;
  const stepUtilization = esV / estepV;
  const touchOk = emV <= etouchV;
  const stepOk = esV <= estepV;

  const failedChecks: string[] = [];
  if (!touchOk) failedChecks.push("mesh_touch_voltage");
  if (!stepOk) failedChecks.push("step_voltage");
  if (!conductorOk) failedChecks.push("conductor_thermal_size");

  const gprExceedsEtouch = gprV > etouchV;
  const rgExceeds5Ohm = rgOhm > 5.0;

  const advisories: string[] = [];
  if (gprExceedsEtouch) {
    advisories.push(
      `GPR (${round(gprV, 1)} V) exceeds tolerable touch voltage Etouch (${round(etouchV, 1)} V): evaluate transferred potential hazards on metallic fences, pipes, rails, and communication circuits (IEEE 80 §17.3).`,
    );
  }
  if (rgExceeds5Ohm) {
    advisories.push(
      `Grid resistance Rg (${round(rgOhm, 3)} ohm) exceeds 5.0 ohm typical substation/commercial target; consider expanding grid area, adding deep ground rods, or soil treatment.`,
    );
  }
  if (nEffective > 25) {
    advisories.push(
      `Effective parallel conductor count n = ${round(nEffective, 2)} exceeds 25 (IEEE 80 §16.5.1 empirical calibration range); verify with detailed computer modeling.`,
    );
  }
  if (!hasSurfaceLayer && i.rho_s_ohm_m !== undefined && i.rho_s_ohm_m !== i.rho_ohm_m) {
    advisories.push(
      `Surface thickness hs_m = 0 m: no surface layer is installed, so native soil resistivity rho = ${i.rho_ohm_m} ohm-m governs tolerable voltages with Cs = 1.0 (rho_s_ohm_m = ${i.rho_s_ohm_m} ohm-m is inactive).`,
    );
  }

  return {
    mark: i.mark ?? null,
    status: failedChecks.length === 0 ? "PASS" : "FAIL",
    failedChecks,
    advisories,
    lxM: i.lx_m,
    lyM: i.ly_m,
    dM: i.d_m,
    hM: i.h_m,
    areaM2,
    perimeterM,
    nxConductors,
    nyConductors,
    lcM,
    nRods: i.n_rods,
    lrSingleM: i.lr_m,
    lrTotalM,
    ltM,
    rhoOhmM: i.rho_ohm_m,
    rhoSOhmM,
    effectiveSurfaceRhoOhmM,
    hsM: i.hs_m,
    cs,
    bodyWeight: i.body_weight,
    kBody,
    tfS: i.tf_s,
    etouchV,
    estepV,
    ifA: i.if_a,
    sf: i.sf,
    cp: i.cp,
    df,
    dfSource,
    xrRatio: i.xr_ratio ?? null,
    freqHz: i.freq_hz,
    taOffsetS,
    igA,
    conductorMaterial: i.conductor_material,
    conductorMaterialLabel: mat.label,
    taC: i.ta_c,
    dCondMm,
    condAreaMm2,
    amm2Min,
    conductorUtilization,
    conductorOk,
    rgOhm,
    gprV,
    na,
    nb,
    nc,
    nd,
    nEffective,
    kii,
    kh,
    km,
    ki,
    lmM,
    emV,
    touchUtilization,
    touchOk,
    ks,
    lsM,
    esV,
    stepUtilization,
    stepOk,
    gprExceedsEtouch,
    rgExceeds5Ohm,
  };
}

export function runGroundGridIeee80(raw: GroundGridIeee80Input): CalcOutput<GroundGridIeee80Result> {
  const r = computeGroundGridIeee80(raw);

  const values: CalcValue[] = [
    { key: "grid_area_m2", label: "Grid area A", value: round(r.areaM2, 2), unit: "m2", cite: [CITE_GEOM] },
    { key: "lc_m", label: "Total grid conductor length Lc", value: round(r.lcM, 2), unit: "m", cite: [CITE_GEOM] },
    { key: "lr_total_m", label: "Total ground rod length Lr", value: round(r.lrTotalM, 2), unit: "m", cite: [CITE_GEOM] },
    { key: "lt_m", label: "Total buried length Lt = Lc + Lr", value: round(r.ltM, 2), unit: "m", cite: [CITE_SVERAK] },
    { key: "cs", label: "Surface layer derating factor Cs", value: round(r.cs, 4), unit: "1", cite: [CITE_CS] },
    { key: "etouch_v", label: `Tolerable touch voltage Etouch (${r.bodyWeight})`, value: round(r.etouchV, 2), unit: "V", cite: [CITE_ETOUCH, CITE_CS] },
    { key: "estep_v", label: `Tolerable step voltage Estep (${r.bodyWeight})`, value: round(r.estepV, 2), unit: "V", cite: [CITE_ETOUCH, CITE_CS] },
    { key: "df", label: "Decrement factor Df", value: round(r.df, 4), unit: "1", cite: [CITE_DECREMENT] },
    { key: "ig_a", label: "Maximum grid current Ig", value: round(r.igA, 2), unit: "A", cite: [CITE_DECREMENT] },
    { key: "amm2_min", label: "Minimum conductor area (Onderdonk)", value: round(r.amm2Min, 2), unit: "mm2", cite: [CITE_ONDERDONK] },
    { key: "cond_area_mm2", label: "Provided conductor area", value: round(r.condAreaMm2, 2), unit: "mm2", cite: [CITE_ONDERDONK] },
    { key: "conductor_ok", label: "Conductor thermal sizing check", value: r.conductorOk ? "PASS" : "FAIL", unit: null, cite: [CITE_ONDERDONK] },
    { key: "rg_ohm", label: "Grid resistance Rg (Sverak)", value: round(r.rgOhm, 4), unit: "ohm", cite: [CITE_SVERAK] },
    { key: "gpr_v", label: "Ground potential rise GPR", value: round(r.gprV, 2), unit: "V", cite: [CITE_GPR, CITE_SVERAK] },
    { key: "n_effective", label: "Effective parallel conductor count n", value: round(r.nEffective, 4), unit: "1", cite: [CITE_KM] },
    { key: "km", label: "Mesh geometric factor Km", value: round(r.km, 4), unit: "1", cite: [CITE_KM] },
    { key: "ki", label: "Irregularity factor Ki", value: round(r.ki, 4), unit: "1", cite: [CITE_KM] },
    { key: "lm_m", label: "Effective buried length for mesh Lm", value: round(r.lmM, 2), unit: "m", cite: [CITE_KM] },
    { key: "em_v", label: "Computed mesh (touch) voltage Em", value: round(r.emV, 2), unit: "V", cite: [CITE_KM] },
    { key: "touch_utilization", label: "Touch voltage utilization Em / Etouch", value: round(r.touchUtilization, 4), unit: "ratio", cite: [CITE_KM, CITE_ETOUCH] },
    { key: "ks", label: "Step geometric factor Ks", value: round(r.ks, 4), unit: "1", cite: [CITE_KS] },
    { key: "ls_m", label: "Effective buried length for step Ls", value: round(r.lsM, 2), unit: "m", cite: [CITE_KS] },
    { key: "es_v", label: "Computed step voltage Es", value: round(r.esV, 2), unit: "V", cite: [CITE_KS] },
    { key: "step_utilization", label: "Step voltage utilization Es / Estep", value: round(r.stepUtilization, 4), unit: "ratio", cite: [CITE_KS, CITE_ETOUCH] },
    { key: "status", label: "Overall grounding grid safety status", value: r.status, unit: null, cite: [CITE_ETOUCH, CITE_ONDERDONK, CITE_KM, CITE_KS] },
  ];

  const dfNote =
    r.dfSource === "xr_ratio"
      ? `X/R = ${r.xrRatio} at ${r.freqHz} Hz -> Ta = ${round(r.taOffsetS ?? 0, 5)} s -> Df = ${round(r.df, 4)}`
      : r.dfSource === "given"
        ? `given Df = ${round(r.df, 4)}`
        : "default Df = 1.0";

  const steps: CalcStep[] = [
    {
      label: "Grid geometry",
      detail: `${r.lxM} m x ${r.lyM} m (A = ${round(r.areaM2, 2)} m², Lp = ${round(r.perimeterM, 2)} m), D = ${r.dM} m (${r.nyConductors} x ${r.lxM} m + ${r.nxConductors} x ${r.lyM} m -> Lc = ${round(r.lcM, 2)} m), h = ${r.hM} m, ${r.nRods} rods x ${r.lrSingleM} m (Lr = ${round(r.lrTotalM, 2)} m) -> Lt = ${round(r.ltM, 2)} m`,
      cite: [CITE_GEOM],
    },
    {
      label: "Surface layer derating & tolerable voltages",
      detail: `rho = ${r.rhoOhmM} ohm-m, rho_s = ${r.effectiveSurfaceRhoOhmM} ohm-m, hs = ${r.hsM} m -> Cs = ${round(r.cs, 4)}; ${r.bodyWeight} (k = ${r.kBody}), tf = ${r.tfS} s -> Etouch = ${round(r.etouchV, 2)} V, Estep = ${round(r.estepV, 2)} V`,
      cite: [CITE_CS, CITE_ETOUCH],
    },
    {
      label: "Maximum grid current & conductor thermal size",
      detail: `If = ${r.ifA} A, Sf = ${r.sf}, Cp = ${r.cp}, ${dfNote} -> Ig = ${round(r.igA, 2)} A; ${r.conductorMaterialLabel} at Ta = ${r.taC}°C for If x Df = ${round(r.ifA * r.df, 1)} A, tf = ${r.tfS} s -> Amin = ${round(r.amm2Min, 2)} mm2 vs provided ${round(r.condAreaMm2, 2)} mm2 (d = ${round(r.dCondMm / 1000, 4)} m) -> ${r.conductorOk ? "PASS" : "FAIL"}`,
      cite: [CITE_DECREMENT, CITE_ONDERDONK],
    },
    {
      label: "Grid resistance & GPR (Sverak)",
      detail: `Rg = ${round(r.rgOhm, 4)} ohm; GPR = Ig x Rg = ${round(r.igA, 2)} A x ${round(r.rgOhm, 4)} ohm = ${round(r.gprV, 2)} V`,
      cite: [CITE_SVERAK, CITE_GPR],
    },
    {
      label: "Mesh (touch) voltage",
      detail: `na = ${round(r.na, 4)}, nb = ${round(r.nb, 4)}, n = ${round(r.nEffective, 4)}, Kii = ${round(r.kii, 4)}, Kh = ${round(r.kh, 4)}, Km = ${round(r.km, 4)}, Ki = ${round(r.ki, 4)}, Lm = ${round(r.lmM, 2)} m -> Em = ${round(r.emV, 2)} V vs Etouch = ${round(r.etouchV, 2)} V (ratio ${round(r.touchUtilization, 4)}) -> ${r.touchOk ? "PASS" : "FAIL"}`,
      cite: [CITE_KM],
    },
    {
      label: "Step voltage",
      detail: `Ks = ${round(r.ks, 4)}, Ki = ${round(r.ki, 4)}, Ls = ${round(r.lsM, 2)} m -> Es = ${round(r.esV, 2)} V vs Estep = ${round(r.estepV, 2)} V (ratio ${round(r.stepUtilization, 4)}) -> ${r.stepOk ? "PASS" : "FAIL"}`,
      cite: [CITE_KS],
    },
  ];

  const issues: CalcIssue[] = [];
  if (!r.touchOk) {
    issues.push({
      severity: "error",
      message: `Mesh (touch) voltage FAIL: computed Em = ${round(r.emV, 2)} V exceeds tolerable Etouch = ${round(r.etouchV, 2)} V (utilization = ${round(r.touchUtilization, 3)}).`,
      cite: [CITE_KM, CITE_ETOUCH],
    });
  }
  if (!r.stepOk) {
    issues.push({
      severity: "error",
      message: `Step voltage FAIL: computed Es = ${round(r.esV, 2)} V exceeds tolerable Estep = ${round(r.estepV, 2)} V (utilization = ${round(r.stepUtilization, 3)}).`,
      cite: [CITE_KS, CITE_ETOUCH],
    });
  }
  if (!r.conductorOk) {
    issues.push({
      severity: "error",
      message: `Conductor thermal sizing FAIL: provided area ${round(r.condAreaMm2, 2)} mm2 is below IEEE 80 Table 1 / Eq. 37 minimum ${round(r.amm2Min, 2)} mm2 for ${round(r.ifA * r.df, 1)} A over ${r.tfS} s.`,
      cite: [CITE_ONDERDONK],
    });
  }
  for (const adv of r.advisories) {
    issues.push({
      severity: "warning",
      message: adv,
      cite: adv.startsWith("GPR") ? [CITE_GPR] : adv.startsWith("Grid resistance") ? [CITE_SVERAK] : [CITE_KM],
    });
  }
  issues.push({ severity: "info", message: GROUND_GRID_SCOPE_NOTE, cite: [CITE_SVERAK, CITE_KM] });
  issues.push({ severity: "info", message: GROUND_GRID_INPUTS_NOTE, cite: [] });

  return { values, steps, issues, detail: r };
}

export const GROUND_GRID_IEEE80_EXAMPLE: GroundGridIeee80Input = {
  mark: "SUB-MAT-1",
  lx_m: 20,
  ly_m: 15,
  d_m: 2.5,
  h_m: 0.6,
  n_rods: 8,
  lr_m: 3.0,
  rho_ohm_m: 100,
  rho_s_ohm_m: 3000,
  hs_m: 0.15,
  if_a: 2500,
  sf: 0.7,
  xr_ratio: 15,
  freq_hz: 60,
  tf_s: 0.5,
  cp: 1.0,
  body_weight: "50kg",
  conductor_material: "copper_annealed",
  cond_area_mm2: 107.2,
  d_cond_mm: 13.4,
  ta_c: 40,
};

export const GROUND_GRID_IEEE80_CALC = defineCalc({
  id: GROUND_GRID_IEEE80_CALC_ID,
  version: GROUND_GRID_IEEE80_CALC_VERSION,
  domain: "electrical",
  title: "Substation and commercial grounding grid safety (IEEE Std 80-2013)",
  summary:
    "IEEE Std 80-2013 AC grounding grid design: surface layer derating Cs (Eq. 27), tolerable touch/step voltages (Eq. 29–34 for 50 kg / 70 kg), Onderdonk conductor thermal sizing (Eq. 37 / Table 1), Sverak grid resistance Rg (Eq. 57), ground potential rise GPR, and mesh (Em) and step (Es) voltages (§16.5, Eq. 85–97) with transferred potential and Rg > 5 ohm advisories.",
  codeFamily: null,
  needsModel: false,
  input: groundGridIeee80InputSchema,
  example: GROUND_GRID_IEEE80_EXAMPLE,
  references: GROUND_GRID_IEEE80_REFERENCES,
  run: (input) => runGroundGridIeee80(input),
});
