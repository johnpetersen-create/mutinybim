import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import {
  ALLOWABLE_BEARING_BASIS,
  ASCE7_BASIC_COMBINATIONS,
  GIVEN_LOAD_BASIS,
  WEIGHT_BASIS,
  LICENSED_REVIEW_NOTICE,
  PHI_SHEAR,
  aci,
  bar,
  barSizeSchema,
  concreteMaterialShape,
  developmentLength,
  factoredFromService,
  flexureCapacity,
  fmt,
  minClearSpacing,
  oneWayShearVc,
  passes,
  ratio,
  requiredFlexuralSteel,
  round,
  sizeEffect,
  slabMinSteelRatio,
  type BarSize,
  type CalcIssue,
  type CalcStep,
  type CalcValue,
  type Check,
} from "./aci-concrete";

/**
 * `struct.wall_footing`: a continuous strip footing under a concrete or
 * masonry wall, worked on a 12 in. strip, ACI 318-19 Chapter 13 (one-way
 * shallow foundation) with the Chapter 22 strengths:
 *
 * - service soil pressure (wall load plus footing and soil weight) against
 *   the allowable bearing pressure, an input;
 * - one-way shear d from the critical face (22.5, Table 22.5.5.1 row (c));
 * - transverse flexure at the 13.2.7.1 section (the wall face for concrete,
 *   halfway between the face and the centre for masonry), the steel needed
 *   against the 7.6.1.1 minimum (through 13.3.2.1) and the steel provided;
 * - bar spacing (7.7.2.3, 25.2.1) and straight development (25.4.2);
 * - longitudinal steel against the shrinkage and temperature minimum
 *   (24.4.3.2), when the longitudinal bars are given.
 *
 * Wall load is uniform along the wall and concentric; no moment, no
 * eccentricity, no point loads from piers.
 */

export const WALL_FOOTING_CALC_ID = "struct.wall_footing";
export const WALL_FOOTING_CALC_VERSION = "1.0.0";

export const wallFootingInputSchema = z
  .object({
    mark: z.string().trim().min(1).max(80).optional(),
    width_ft: z.number().finite().positive().max(60),
    thickness_in: z.number().finite().min(8).max(240),
    wall_thickness_in: z.number().finite().positive().max(120),
    wall_type: z.enum(["concrete", "masonry"]).default("concrete"),
    /** Service wall load per foot of wall. Fixed equipment counts as dead load. */
    dead_klf: z.number().finite().min(0).max(1000),
    live_klf: z.number().finite().min(0).max(1000).default(0),
    /** Factored wall load per foot; absent, the larger of 1.4D and 1.2D + 1.6L. */
    pu_klf: z.number().finite().positive().max(2000).optional(),
    allowable_bearing_psf: z.number().finite().positive().max(100_000),
    soil_depth_ft: z.number().finite().min(0).max(50).default(0),
    soil_pcf: z.number().finite().min(0).max(200).default(120),
    concrete_pcf: z.number().finite().min(80).max(160).default(150),
    ...concreteMaterialShape,
    cover_in: z.number().finite().min(1.5).max(12).default(3),
    /** Bottom transverse bars across the footing, and their spacing along the wall. */
    transverse_bars: z.object({ size: barSizeSchema, spacing_in: z.number().finite().min(3).max(48) }).strict(),
    /** Longitudinal bars along the wall (bottom, all of them across the width); absent, not checked. */
    longitudinal_bars: z.object({ size: barSizeSchema, count: z.number().int().min(2).max(200) }).strict().optional(),
    size_effect: z.boolean().default(false),
    aggregate_in: z.number().finite().positive().max(3).default(0.75),
  })
  .strict()
  .refine((v) => v.wall_thickness_in < v.width_ft * 12, { message: "The wall must be narrower than the footing.", path: ["wall_thickness_in"] });
export type WallFootingInput = z.input<typeof wallFootingInputSchema>;
type Parsed = z.output<typeof wallFootingInputSchema>;

export const WALL_FOOTING_EXAMPLE: WallFootingInput = {
  mark: "WF4",
  width_ft: 6,
  thickness_in: 24,
  wall_thickness_in: 10,
  dead_klf: 10,
  live_klf: 4,
  allowable_bearing_psf: 3000,
  transverse_bars: { size: "#6", spacing_in: 10 },
  longitudinal_bars: { size: "#6", count: 8 },
};

export interface WallFootingResult {
  readonly mark: string;
  readonly selfWeight: number;
  readonly soilWeight: number;
  readonly serviceLoad: number;
  readonly bearingPressurePsf: number;
  readonly pu: number;
  readonly puBasis: string;
  readonly quPsi: number;
  readonly d: number;
  readonly cantilever: number;
  readonly vu: number;
  readonly phiVc: number;
  readonly rhoW: number;
  readonly mu: number;
  readonly asRequired: number | null;
  readonly asMin: number;
  readonly asProvided: number;
  readonly phiMn: number;
  readonly epsT: number;
  readonly maxSpacing: number;
  readonly minClear: number;
  readonly ld: number;
  readonly ldAvailable: number;
  readonly longitudinal: { readonly asProvided: number; readonly asMin: number; readonly size: BarSize; readonly count: number } | null;
  readonly checks: readonly Check[];
  readonly passes: boolean;
}

/** The check on a 12 in. strip. Pure; inches, pounds and psi inside. */
export function wallFooting(i: Parsed): WallFootingResult {
  const strip = 12;
  const b = i.width_ft * 12;
  const h = i.thickness_in;
  const fc = i.fc_psi;
  const fy = i.fy_psi;
  const selfWeight = (b * strip * h * i.concrete_pcf) / 1728;
  const soilWeight = ((b - i.wall_thickness_in) * strip * i.soil_depth_ft * 12 * i.soil_pcf) / 1728;
  const serviceLoad = (i.dead_klf + i.live_klf) * 1000 + selfWeight + soilWeight;
  const bearingPressurePsf = (serviceLoad / (b * strip)) * 144;
  const factored = factoredFromService(i.dead_klf, i.live_klf);
  const pu = (i.pu_klf ?? factored.value) * 1000;
  const qu = pu / (b * strip);

  const { db, area: ab } = bar(i.transverse_bars.size);
  const s = i.transverse_bars.spacing_in;
  const d = h - i.cover_in - db / 2;
  const momentFace = i.wall_type === "masonry" ? i.wall_thickness_in / 2 : i.wall_thickness_in;
  const cantilever = (b - momentFace) / 2;
  const shearArm = (b - i.wall_thickness_in) / 2 - d;
  const vu = shearArm > 0 ? qu * strip * shearArm : 0;
  const asProvided = (ab * strip) / s;
  const vc = oneWayShearVc(strip, d, asProvided, fc, i.lambda, i.size_effect ? sizeEffect(d) : 1);
  const mu = (qu * strip * cantilever * cantilever) / 2;
  const asRequired = requiredFlexuralSteel(mu, strip, d, fc, fy);
  const asMin = slabMinSteelRatio(fy) * strip * h;
  const flex = flexureCapacity(asProvided, strip, d, fc, fy);
  const maxSpacing = Math.min(3 * h, 18);
  const minClear = minClearSpacing(db, i.aggregate_in);
  const dev = developmentLength(i.transverse_bars.size, fy, fc, i.lambda, i.cover_in + db / 2, s);
  const ldAvailable = cantilever - i.cover_in;
  const lon = i.longitudinal_bars;
  const longitudinal = lon ? { asProvided: lon.count * bar(lon.size).area, asMin: slabMinSteelRatio(fy) * b * h, size: lon.size, count: lon.count } : null;

  const need = Math.max(asRequired ?? Infinity, asMin);
  const checks: Check[] = [
    { key: "bearing", label: "Soil bearing (service)", utilisation: bearingPressurePsf / i.allowable_bearing_psf, cite: [aci("13.3.1.1", "base area from unfactored loads and the allowable bearing pressure")], words: `q ${fmt(bearingPressurePsf, 0)} psf vs ${fmt(i.allowable_bearing_psf, 0)} psf allowable` },
    { key: "one_way_shear", label: "One-way shear", utilisation: vu / (PHI_SHEAR * vc.vc), cite: [aci("22.5.5.1", "Vc of a member without shear reinforcement, row (c)"), aci("13.2.7.2", "critical section d from the face")], words: `Vu ${fmt(vu / 1000, 2)} kip/ft vs φVc ${fmt((PHI_SHEAR * vc.vc) / 1000, 2)} kip/ft` },
    { key: "flexure", label: "Transverse flexure", utilisation: flex.phiMn > 0 ? mu / flex.phiMn : Infinity, cite: [aci("13.2.7.1", "moment at the wall face (concrete) or halfway to the centre (masonry)"), aci("22.2", "flexural strength")], words: `Mu ${fmt(mu / 12000, 2)} kip·ft/ft vs φMn ${fmt(flex.phiMn / 12000, 2)} kip·ft/ft` },
    { key: "steel", label: "Transverse bottom steel", utilisation: need / asProvided, cite: [aci("13.3.2.1", "one-way footing designed to 7.6.1.1"), aci("7.6.1.1", "minimum steel on the gross section")], words: `As needed ${fmt(need, 3)} in²/ft (strength ${asRequired === null ? "—" : fmt(asRequired, 3)}, minimum ${fmt(asMin, 3)}) vs ${fmt(asProvided, 3)} in²/ft (${i.transverse_bars.size} at ${fmt(s, 1)} in.)` },
    { key: "spacing", label: "Transverse bar spacing", utilisation: Math.max(s / maxSpacing, minClear / (s - db)), cite: [aci("7.7.2.3", "maximum spacing the lesser of 3h and 18 in."), aci("25.2.1", "minimum clear spacing")], words: `${fmt(s, 1)} in. (at most ${fmt(maxSpacing, 1)}), ${fmt(s - db, 2)} in. clear (at least ${fmt(minClear, 2)})` },
    { key: "development", label: "Transverse bar development", utilisation: dev.ld / ldAvailable, cite: [aci("13.2.8.1", "development past the critical section"), aci("25.4.2.4", "straight tension development, Ktr = 0")], words: `ld ${fmt(dev.ld, 1)} in. vs ${fmt(ldAvailable, 1)} in. available` },
    { key: "min_depth", label: "Depth above the bottom bars", utilisation: 6 / d, cite: [aci("13.3.1.2", "at least 6 in. above the bottom reinforcement")], words: `${fmt(d, 2)} in. vs 6 in.` },
  ];
  if (longitudinal) checks.push({ key: "longitudinal", label: "Longitudinal shrinkage and temperature steel", utilisation: longitudinal.asMin / longitudinal.asProvided, cite: [aci("24.4.3.2", "shrinkage and temperature steel on the gross section")], words: `${fmt(longitudinal.asProvided)} in² (${longitudinal.count} ${longitudinal.size}) vs ${fmt(longitudinal.asMin)} in² minimum` });
  return {
    mark: i.mark ?? "Wall footing",
    selfWeight,
    soilWeight,
    serviceLoad,
    bearingPressurePsf,
    pu,
    puBasis: i.pu_klf !== undefined ? "given" : factored.governs,
    quPsi: qu,
    d,
    cantilever,
    vu,
    phiVc: PHI_SHEAR * vc.vc,
    rhoW: vc.rhoW,
    mu,
    asRequired,
    asMin,
    asProvided,
    phiMn: flex.phiMn,
    epsT: flex.epsT,
    maxSpacing,
    minClear,
    ld: dev.ld,
    ldAvailable,
    longitudinal,
    checks,
    passes: checks.every(passes),
  };
}

type Output = CalcOutput<WallFootingResult>;

export function runWallFooting(i: Parsed): Output {
  const r = wallFooting(i);
  const cite = (k: string) => r.checks.find((c) => c.key === k)?.cite ?? [];
  const v = (key: string, label: string, value: CalcValue["value"], unit: CalcValue["unit"], c: CalcValue["cite"] = []): CalcValue => ({ key, label, value, unit, cite: c });
  const loadCite = i.pu_klf === undefined ? [ASCE7_BASIC_COMBINATIONS] : [GIVEN_LOAD_BASIS];
  const values: CalcValue[] = [
    v("self_weight", "Footing self-weight", round(r.selfWeight / 1000, 3), "klf", [WEIGHT_BASIS]),
    v("soil_weight", "Soil over the footing", round(r.soilWeight / 1000, 3), "klf", [WEIGHT_BASIS]),
    v("service_load", "Service load on the soil", round(r.serviceLoad / 1000, 3), "klf", cite("bearing")),
    v("bearing_pressure", "Service soil pressure", round(r.bearingPressurePsf, 0), "psf", cite("bearing")),
    v("allowable_bearing", "Allowable soil pressure", i.allowable_bearing_psf, "psf", [ALLOWABLE_BEARING_BASIS]),
    v("pu", "Factored wall load", round(r.pu / 1000, 2), "klf", loadCite),
    v("qu", "Factored net soil pressure", round(r.quPsi * 144, 0), "psf", [aci("13.2.6.1", "factored loads and the soil reaction they cause"), ...loadCite]),
    v("d", "Effective depth", round(r.d, 2), "in", [aci("20.5.1.3.1", "3 in. cover for concrete cast against earth")]),
    v("vu", "One-way shear demand per foot", round(r.vu / 1000, 2), "kip", cite("one_way_shear")),
    v("phi_vc", "One-way shear strength φVc per foot", round(r.phiVc / 1000, 2), "kip", cite("one_way_shear")),
    v("mu", "Factored moment per foot", round(r.mu / 12000, 2), "kip.ft", cite("flexure")),
    v("phi_mn", "Flexural strength φMn per foot", round(r.phiMn / 12000, 2), "kip.ft", cite("flexure")),
    v("as_required", "Steel for strength per foot", r.asRequired === null ? null : round(r.asRequired, 3), "in2", cite("flexure")),
    v("as_min", "Minimum steel per foot", round(r.asMin, 3), "in2", cite("steel")),
    v("as_provided", "Steel provided per foot", round(r.asProvided, 3), "in2", cite("steel")),
    v("ld", "Development length", round(r.ld, 1), "in", cite("development")),
    v("ld_available", "Length available to develop", round(r.ldAvailable, 1), "in", cite("development")),
  ];
  if (r.longitudinal) values.push(v("as_longitudinal", "Longitudinal steel provided", round(r.longitudinal.asProvided, 2), "in2", cite("longitudinal")), v("as_longitudinal_min", "Longitudinal steel minimum", round(r.longitudinal.asMin, 2), "in2", cite("longitudinal")));
  for (const c of r.checks) values.push(v(`utilisation_${c.key}`, `${c.label}: demand ÷ capacity`, ratio(c.utilisation), "1", c.cite));
  const worst = r.checks.reduce((a, b) => (b.utilisation > a.utilisation ? b : a));
  const allCites = [...new Map(r.checks.flatMap((c) => c.cite).map((c) => [c.text, c] as const)).values()];
  values.push(v("governing", "Governing check", worst.label, null, worst.cite), v("max_utilisation", "Largest demand ÷ capacity", ratio(worst.utilisation), "1", worst.cite), v("passes", "Every check passes", r.passes, null, allCites));

  const steps: CalcStep[] = [
    { label: "Service soil pressure", detail: `Per foot of wall: q = (D + L + footing ${fmt(r.selfWeight / 1000, 3)} + soil ${fmt(r.soilWeight / 1000, 3)} kip) / ${fmt(i.width_ft, 2)} ft = ${fmt(r.bearingPressurePsf, 0)} psf against ${fmt(i.allowable_bearing_psf, 0)} psf (gross)`, cite: cite("bearing") },
    { label: "Factored load", detail: i.pu_klf !== undefined ? `wu = ${fmt(i.pu_klf, 2)} klf as given` : `wu = max(1.4D, 1.2D + 1.6L) = ${fmt(r.pu / 1000, 2)} klf (${r.puBasis} governs); qu = ${fmt(r.quPsi * 144, 0)} psf net`, cite: loadCite },
    { label: "One-way shear", detail: `d = ${fmt(r.d, 2)} in.; at d from the wall face Vu = ${fmt(r.vu / 1000, 2)} kip/ft; ρw = ${fmt(r.rhoW, 5)}; Vc = 8·λs·λ·ρw^(1/3)·√f'c·b·d; φVc = ${fmt(r.phiVc / 1000, 2)} kip/ft`, cite: cite("one_way_shear") },
    { label: "Transverse flexure", detail: `Cantilever ${fmt(r.cantilever, 2)} in.: Mu = ${fmt(r.mu / 12000, 2)} kip·ft/ft; As for strength ${r.asRequired === null ? "—" : fmt(r.asRequired, 3)}, minimum ${fmt(r.asMin, 3)}, provided ${fmt(r.asProvided, 3)} in²/ft; φMn = ${fmt(r.phiMn / 12000, 2)} kip·ft/ft (εt = ${fmt(r.epsT, 4)})`, cite: [...cite("flexure"), ...cite("steel")] },
    { label: "Spacing and development", detail: `${i.transverse_bars.size} at ${fmt(i.transverse_bars.spacing_in, 1)} in. (limit ${fmt(r.maxSpacing, 1)} in.); ld = ${fmt(r.ld, 1)} in. against ${fmt(r.ldAvailable, 1)} in. available`, cite: [...cite("spacing"), ...cite("development")] },
  ];
  if (r.longitudinal) steps.push({ label: "Longitudinal steel", detail: `${r.longitudinal.count} ${r.longitudinal.size} = ${fmt(r.longitudinal.asProvided)} in² against 0.0018 × ${fmt(i.width_ft * 12, 0)} × ${fmt(i.thickness_in, 0)} = ${fmt(r.longitudinal.asMin)} in²`, cite: cite("longitudinal") });

  const issues: CalcIssue[] = [{ severity: "info", message: LICENSED_REVIEW_NOTICE, cite: [] }];
  for (const c of r.checks) if (!passes(c)) issues.push({ severity: "error", message: `${r.mark}: ${c.label} fails, ${c.words} (${Math.round(c.utilisation * 100)}%)`, cite: c.cite });
  if (r.asRequired === null) issues.push({ severity: "error", message: `${r.mark}: the footing is too thin for the transverse moment. Make it thicker.`, cite: cite("flexure") });
  if (!r.longitudinal) issues.push({ severity: "info", message: "Longitudinal bars were not given, so shrinkage and temperature steel (24.4.3.2) is not checked.", cite: [] });
  issues.push({ severity: "info", message: "Not checked: eccentric or moment load, point loads from pilasters or piers, steps in the footing, longitudinal bending over soft spots, dowels, and seismic detailing. Loads combine only dead and live.", cite: [] });
  return { values, steps, issues, detail: r };
}

export const WALL_FOOTING_CALC = defineCalc({
  id: WALL_FOOTING_CALC_ID,
  version: WALL_FOOTING_CALC_VERSION,
  domain: "struct",
  title: "Wall footing (ACI 318-19)",
  summary:
    "A continuous strip footing under a concrete or masonry wall, per foot of wall, to ACI 318-19: service soil pressure against the allowable, one-way shear, transverse flexure with required and minimum steel, bar spacing, development, and longitudinal shrinkage and temperature steel; pass or fail per check.",
  codeFamily: null,
  needsModel: false,
  input: wallFootingInputSchema,
  example: WALL_FOOTING_EXAMPLE,
  run: (input) => runWallFooting(input),
});
