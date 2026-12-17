import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import {
  ASCE7_BASIC_COMBINATIONS,
  GIVEN_LOAD_BASIS,
  EPS_CU,
  ES_PSI,
  LICENSED_REVIEW_NOTICE,
  PHI_COMPRESSION_TIED,
  aci,
  bar,
  barSizeSchema,
  beta1,
  factoredFromService,
  fmt,
  passes,
  phiTied,
  ratio,
  round,
  type CalcIssue,
  type CalcStep,
  type CalcValue,
  type Check,
} from "./aci-concrete";

/**
 * `struct.rc_column`: a short, tied, rectangular reinforced concrete column
 * with bars around its perimeter, ACI 318-19 Chapter 10 with the Chapter 22
 * strengths:
 *
 * - the design axial strength cap φPn,max = 0.65 × 0.80 × Po (22.4.2);
 * - the axial-moment strength by strain compatibility (22.2: plane sections,
 *   0.003 crushing strain, the 0.85 f'c rectangular stress block over β1·c,
 *   elastic-perfectly plastic bars with the concrete they displace taken
 *   out), with φ from the strain in the extreme tension bars (Table 21.2.2);
 *   checked at the eccentricity of the given load: demand ÷ capacity along
 *   the line from the origin through (Mu, Pu);
 * - biaxial bending, when both moments are given, by the Bresler reciprocal
 *   load method (a published approximation, not a code formula);
 * - steel ratio (10.6.1.1), bar count (10.7.3.1), clear spacing (25.2.3),
 *   tie size and spacing (25.7.2);
 * - the slenderness limit below which second-order effects may be ignored
 *   (6.2.5). A slender column is flagged; moment magnification (6.6.4) is
 *   not done.
 */

export const RC_COLUMN_CALC_ID = "struct.rc_column";
export const RC_COLUMN_CALC_VERSION = "1.0.0";

export const rcColumnInputSchema = z
  .object({
    mark: z.string().trim().min(1).max(80).optional(),
    /** Section width (parallel to the axis Mu bends about) and depth (the direction Mu bends across). */
    b_in: z.number().finite().min(8).max(120),
    h_in: z.number().finite().min(8).max(120),
    fc_psi: z.number().finite().min(2500).max(15_000).default(4000),
    fy_psi: z.number().finite().min(40_000).max(80_000).default(60_000),
    bar_size: barSizeSchema,
    /** Bars along each face of length b and each face of length h, corners counted on both. */
    bars_per_b_face: z.number().int().min(2).max(30),
    bars_per_h_face: z.number().int().min(2).max(30),
    /** Clear cover to the ties (1.5 in. for columns not exposed to weather, Table 20.5.1.3.1). */
    cover_in: z.number().finite().min(0.75).max(6).default(1.5),
    tie_size: barSizeSchema.default("#3"),
    tie_spacing_in: z.number().finite().positive().max(48).optional(),
    /** Factored axial load (compression positive); or service D and L to factor. */
    pu_kip: z.number().finite().positive().max(200_000).optional(),
    dead_kip: z.number().finite().min(0).max(100_000).optional(),
    live_kip: z.number().finite().min(0).max(100_000).optional(),
    /** Factored moment bending across the depth h, and (optional) across the width b. */
    mu_kip_ft: z.number().finite().min(0).max(1_000_000).default(0),
    mu_minor_kip_ft: z.number().finite().min(0).max(1_000_000).default(0),
    /** Unsupported length, effective length factor, and whether the frame is braced against sidesway. */
    unsupported_length_ft: z.number().finite().positive().max(200).optional(),
    k: z.number().finite().min(0.5).max(5).default(1),
    sway: z.boolean().default(false),
    /** Ratio of the smaller to the larger end moment, negative in single curvature (6.2.5.1); −1 (single curvature, equal moments) is the conservative default. */
    m1_m2: z.number().finite().min(-1).max(1).default(-1),
    aggregate_in: z.number().finite().positive().max(3).default(0.75),
  })
  .strict()
  .refine((v) => v.pu_kip !== undefined || v.dead_kip !== undefined, { message: "Give the factored axial load pu_kip, or the service dead_kip (and live_kip) to factor.", path: ["pu_kip"] });
export type RcColumnInput = z.input<typeof rcColumnInputSchema>;
type Parsed = z.output<typeof rcColumnInputSchema>;

export const RC_COLUMN_EXAMPLE: RcColumnInput = {
  mark: "C-34",
  b_in: 34,
  h_in: 34,
  fc_psi: 6000,
  bar_size: "#9",
  bars_per_b_face: 4,
  bars_per_h_face: 4,
  tie_size: "#4",
  tie_spacing_in: 16,
  pu_kip: 1400,
  mu_kip_ft: 250,
  unsupported_length_ft: 10.5,
};

interface Layer {
  /** From the compression face (in). */
  readonly depth: number;
  readonly area: number;
}

export interface InteractionPoint {
  readonly label: string;
  /** Neutral axis depth (in); null for pure axial. */
  readonly c: number | null;
  readonly phi: number;
  /** Nominal and design strengths: kip and kip·ft. */
  readonly pn: number;
  readonly mn: number;
  readonly phiPn: number;
  readonly phiMn: number;
  readonly epsT: number | null;
}

export interface AxisCapacity {
  /** e = Mu/Pu (in). */
  readonly eccentricity: number;
  /** Strength on the radial line through (Mu, Pu), capped at φPn,max (kip, kip·ft). */
  readonly phiPn: number;
  readonly phiMn: number;
  /** The same point before the 0.80 cap, for Bresler (kip). */
  readonly phiPnUncapped: number;
  readonly c: number | null;
  readonly phi: number;
  readonly epsT: number | null;
  readonly curve: readonly InteractionPoint[];
}

export interface RcColumnResult {
  readonly mark: string;
  readonly ag: number;
  readonly ast: number;
  readonly rhoG: number;
  readonly barCount: number;
  readonly dPrime: number;
  readonly po: number;
  readonly phiPnMax: number;
  readonly pu: number;
  readonly puBasis: string;
  readonly major: AxisCapacity;
  readonly minor: AxisCapacity | null;
  readonly bresler: { readonly phiPn: number; readonly valid: boolean } | null;
  readonly utilisation: number;
  readonly slenderness: { readonly klu_r: number; readonly limit: number; readonly slender: boolean; readonly governingAxis: "h" | "b" } | null;
  readonly clearSpacing: number;
  readonly minClearSpacing: number;
  /** 25.7.2.2: #3 ties for #10 and smaller bars, #4 or larger for #11 and larger. */
  readonly tieSizeOk: boolean;
  readonly checks: readonly Check[];
  readonly passes: boolean;
}

function layersFor(depth: number, barsOnCompressionFace: number, barsOnSideFace: number, dPrime: number, barArea: number): Layer[] {
  const out: Layer[] = [{ depth: dPrime, area: barsOnCompressionFace * barArea }];
  const inner = barsOnSideFace - 2;
  for (let k = 1; k <= inner; k++) out.push({ depth: dPrime + ((depth - 2 * dPrime) * k) / (inner + 1), area: 2 * barArea });
  out.push({ depth: depth - dPrime, area: barsOnCompressionFace * barArea });
  return out;
}

interface SectionPoint {
  readonly pn: number;
  readonly mn: number;
  readonly epsT: number;
  readonly phi: number;
}

/** 22.2 strain compatibility for neutral axis depth c (in): Pn (lb, compression +) and Mn about the mid-depth (lb·in). */
function sectionAt(c: number, depth: number, width: number, layers: readonly Layer[], fc: number, fy: number): SectionPoint {
  const a = Math.min(beta1(fc) * c, depth);
  const cc = 0.85 * fc * a * width;
  let pn = cc;
  let mn = cc * (depth / 2 - a / 2);
  for (const l of layers) {
    const eps = (EPS_CU * (c - l.depth)) / c;
    let fs = Math.max(-fy, Math.min(fy, ES_PSI * eps));
    if (l.depth < a && fs > 0) fs -= 0.85 * fc;
    const f = l.area * fs;
    pn += f;
    mn += f * (depth / 2 - l.depth);
  }
  const dt = Math.max(...layers.map((l) => l.depth));
  const epsT = (EPS_CU * (dt - c)) / c;
  return { pn, mn, epsT, phi: phiTied(epsT, fy) };
}

function bisect(lo: number, hi: number, f: (x: number) => number): number {
  let fLo = f(lo);
  for (let n = 0; n < 200; n++) {
    const mid = (lo + hi) / 2;
    if (!(mid > lo && mid < hi)) break;
    const fMid = f(mid);
    if (fMid === 0) return mid;
    if (fMid > 0 === fLo > 0) {
      lo = mid;
      fLo = fMid;
    } else hi = mid;
  }
  return (lo + hi) / 2;
}

const toPoint = (label: string, c: number | null, s: { pn: number; mn: number; phi: number; epsT: number | null }): InteractionPoint => ({
  label,
  c: c === null ? null : round(c, 3),
  phi: round(s.phi, 3),
  pn: round(s.pn / 1000, 1),
  mn: round(s.mn / 12000, 1),
  phiPn: round((s.phi * s.pn) / 1000, 1),
  phiMn: round((s.phi * s.mn) / 12000, 1),
  epsT: s.epsT === null ? null : round(s.epsT, 5),
});

/** Strength about one axis at the eccentricity e = Mu/Pu (in). */
function axisCapacity(e: number, depth: number, width: number, layers: readonly Layer[], fc: number, fy: number, po: number, phiPnMax: number): AxisCapacity {
  const at = (c: number) => sectionAt(c, depth, width, layers, fc, fy);
  const cHi = 50 * depth;
  // Pn rises with c; where it crosses zero is pure bending.
  const cZero = bisect(1e-6 * depth, cHi, (c) => at(c).pn);
  const zero = at(cZero);
  const epsTy = fy / ES_PSI;
  const dt = Math.max(...layers.map((l) => l.depth));
  const cBal = (EPS_CU * dt) / (EPS_CU + epsTy);
  const cTc = (EPS_CU * dt) / (EPS_CU + epsTy + 0.003);
  const curve: InteractionPoint[] = [
    toPoint("Pure compression Po", null, { pn: po, mn: 0, phi: PHI_COMPRESSION_TIED, epsT: null }),
    toPoint("Axial cap 0.80 Po", null, { pn: 0.8 * po, mn: 0, phi: PHI_COMPRESSION_TIED, epsT: null }),
    toPoint("Balanced (εt = εty)", cBal, at(cBal)),
    toPoint("Tension-controlled limit (εt = εty + 0.003)", cTc, at(cTc)),
    toPoint("Pure bending", cZero, { ...zero, pn: 0 }),
  ];
  if (e <= 0) return { eccentricity: 0, phiPn: phiPnMax / 1000, phiMn: 0, phiPnUncapped: (PHI_COMPRESSION_TIED * po) / 1000, c: null, phi: PHI_COMPRESSION_TIED, epsT: null, curve };
  // Mn/Pn grows from ~0 (c large) to ∞ (c at pure bending): find c where it equals e.
  const c = bisect(cZero * (1 + 1e-9), cHi, (cc) => {
    const s = at(cc);
    return s.mn - e * s.pn;
  });
  const s = at(c);
  const phiPnRaw = s.phi * s.pn;
  const phiPn = Math.min(phiPnRaw, phiPnMax);
  return { eccentricity: e, phiPn: phiPn / 1000, phiMn: (phiPn * e) / 12000, phiPnUncapped: phiPnRaw / 1000, c, phi: s.phi, epsT: s.epsT, curve };
}

export function rcColumn(i: Parsed): RcColumnResult {
  const fc = i.fc_psi;
  const fy = i.fy_psi;
  const { db, area: ab } = bar(i.bar_size);
  const tie = bar(i.tie_size);
  const dPrime = i.cover_in + tie.db + db / 2;
  const barCount = 2 * (i.bars_per_b_face + i.bars_per_h_face) - 4;
  const ag = i.b_in * i.h_in;
  const ast = barCount * ab;
  const po = 0.85 * fc * (ag - ast) + fy * ast;
  const phiPnMax = PHI_COMPRESSION_TIED * 0.8 * po;
  const factored = factoredFromService(i.dead_kip ?? 0, i.live_kip ?? 0);
  const puKip = i.pu_kip ?? factored.value;
  const pu = puKip * 1000;
  const eMajor = (i.mu_kip_ft * 12000) / pu;
  const eMinor = (i.mu_minor_kip_ft * 12000) / pu;
  const major = axisCapacity(eMajor, i.h_in, i.b_in, layersFor(i.h_in, i.bars_per_b_face, i.bars_per_h_face, dPrime, ab), fc, fy, po, phiPnMax);
  const minorNeeded = i.mu_minor_kip_ft > 0;
  const minor = minorNeeded ? axisCapacity(eMinor, i.b_in, i.h_in, layersFor(i.b_in, i.bars_per_h_face, i.bars_per_b_face, dPrime, ab), fc, fy, po, phiPnMax) : null;
  let bresler: RcColumnResult["bresler"] = null;
  let utilisation = puKip / major.phiPn;
  if (minor && i.mu_kip_ft > 0) {
    const phiPo = (PHI_COMPRESSION_TIED * po) / 1000;
    const recip = 1 / major.phiPnUncapped + 1 / minor.phiPnUncapped - 1 / phiPo;
    const phiPn = recip > 0 ? Math.min(1 / recip, phiPnMax / 1000) : 0;
    bresler = { phiPn, valid: pu >= 0.1 * fc * ag * PHI_COMPRESSION_TIED };
    utilisation = phiPn > 0 ? puKip / phiPn : Infinity;
  } else if (minor) utilisation = puKip / minor.phiPn;

  let slenderness: RcColumnResult["slenderness"] = null;
  if (i.unsupported_length_ft !== undefined) {
    const lu = i.unsupported_length_ft * 12;
    const least = Math.min(i.b_in, i.h_in);
    const klu_r = (i.k * lu) / (0.3 * least);
    const limit = i.sway ? 22 : Math.min(34 + 12 * i.m1_m2, 40);
    slenderness = { klu_r, limit, slender: klu_r > limit, governingAxis: i.b_in <= i.h_in ? "b" : "h" };
  }
  const spacingAlong = (side: number, n: number) => (side - 2 * dPrime) / (n - 1) - db;
  const clearSpacing = Math.min(spacingAlong(i.b_in, i.bars_per_b_face), spacingAlong(i.h_in, i.bars_per_h_face));
  const minClear = Math.max(1.5, 1.5 * db, (4 / 3) * i.aggregate_in);
  const rhoG = ast / ag;
  const largeBars = ["#11", "#14", "#18"].includes(i.bar_size);
  const tieOk = !largeBars || ["#4", "#5", "#6", "#7", "#8", "#9", "#10", "#11", "#14", "#18"].includes(i.tie_size);

  const pmCite = [aci("22.2", "strain compatibility, 0.003 strain, rectangular stress block"), aci("22.4.2.1", "φPn,max = 0.65 × 0.80 Po for tied columns"), aci("21.2.2", "φ from the net tensile strain")];
  const checks: Check[] = [
    {
      key: "axial_flexure",
      label: minor && i.mu_kip_ft > 0 ? "Axial load and biaxial bending" : "Axial load and bending",
      utilisation,
      cite: bresler ? [...pmCite, { source: "method", code: "Bresler reciprocal load method", edition: null, clause: "1/Pn = 1/Pnx + 1/Pny − 1/Po", detail: "biaxial bending approximation", text: "Bresler (1960) reciprocal load method" }] : pmCite,
      words: `Pu ${fmt(puKip, 1)} kip vs φPn ${fmt(bresler ? bresler.phiPn : (minor && !(i.mu_kip_ft > 0) ? minor : major).phiPn, 1)} kip at the load's eccentricity`,
    },
    { key: "steel_ratio_min", label: "Steel ratio at least 1%", utilisation: 0.01 / rhoG, cite: [aci("10.6.1.1", "0.01 Ag ≤ Ast ≤ 0.08 Ag")], words: `ρg ${fmt(rhoG * 100, 2)}% vs 1%` },
    { key: "steel_ratio_max", label: "Steel ratio at most 8%", utilisation: rhoG / 0.08, cite: [aci("10.6.1.1", "0.01 Ag ≤ Ast ≤ 0.08 Ag")], words: `ρg ${fmt(rhoG * 100, 2)}% vs 8% (4% is the practical limit at lap splices)` },
    { key: "bar_spacing", label: "Clear spacing between bars", utilisation: minClear / clearSpacing, cite: [aci("25.2.3", "clear spacing at least 1.5 in., 1.5 db and 4/3 aggregate")], words: `${fmt(clearSpacing, 2)} in. clear vs ${fmt(minClear, 2)} in.` },
  ];
  if (i.tie_spacing_in !== undefined) {
    const maxTie = Math.min(16 * db, 48 * tie.db, Math.min(i.b_in, i.h_in));
    checks.push({ key: "tie_spacing", label: "Tie spacing", utilisation: i.tie_spacing_in / maxTie, cite: [aci("25.7.2.1", "the least of 16 db, 48 tie db and the least column dimension")], words: `${fmt(i.tie_spacing_in, 1)} in. vs ${fmt(maxTie, 1)} in.` });
  }
  return {
    mark: i.mark ?? "Column",
    ag,
    ast,
    rhoG,
    barCount,
    dPrime,
    po: po / 1000,
    phiPnMax: phiPnMax / 1000,
    pu: puKip,
    puBasis: i.pu_kip !== undefined ? "given" : factored.governs,
    major,
    minor,
    bresler,
    utilisation,
    slenderness,
    clearSpacing,
    minClearSpacing: minClear,
    tieSizeOk: tieOk,
    checks,
    passes: checks.every(passes) && tieOk && !(slenderness?.slender ?? false),
  };
}

type Output = CalcOutput<RcColumnResult>;

export function runRcColumn(i: Parsed): Output {
  const r = rcColumn(i);
  const cite = (k: string) => r.checks.find((c) => c.key === k)?.cite ?? [];
  const v = (key: string, label: string, value: CalcValue["value"], unit: CalcValue["unit"], c: CalcValue["cite"] = []): CalcValue => ({ key, label, value, unit, cite: c });
  const pm = cite("axial_flexure");
  const values: CalcValue[] = [
    v("ag", "Gross area", round(r.ag, 1), "in2", cite("steel_ratio_min")),
    v("ast", "Longitudinal steel", round(r.ast, 2), "in2", cite("steel_ratio_min")),
    v("rho_g", "Steel ratio", round(r.rhoG * 100, 2), "%", cite("steel_ratio_min")),
    v("bar_count", "Longitudinal bars", r.barCount, null, [aci("10.7.3.1", "at least four bars in a tied rectangular column")]),
    v("po", "Pure axial strength Po", round(r.po, 1), "kip", [aci("22.4.2.2", "Po = 0.85 f'c (Ag − Ast) + fy Ast")]),
    v("phi_pn_max", "Axial strength cap φPn,max", round(r.phiPnMax, 1), "kip", [aci("22.4.2.1", "0.80 Po for tied columns"), aci("21.2.2", "φ = 0.65 compression-controlled")]),
    v("pu", "Factored axial load", round(r.pu, 1), "kip", i.pu_kip === undefined ? [ASCE7_BASIC_COMBINATIONS] : [GIVEN_LOAD_BASIS]),
    v("mu", "Factored moment across h", i.mu_kip_ft, "kip.ft", [GIVEN_LOAD_BASIS]),
    v("eccentricity", "Eccentricity Mu/Pu", round(r.major.eccentricity, 2), "in", pm),
    v("phi_pn", "Design axial strength at that eccentricity", round(r.bresler ? r.bresler.phiPn : r.major.phiPn, 1), "kip", pm),
    v("phi_mn", "Design moment strength at that eccentricity", round(r.major.phiMn, 1), "kip.ft", pm),
    v("phi", "Strength reduction factor φ", round(r.major.phi, 3), "1", pm),
    v("neutral_axis", "Neutral axis depth c", r.major.c === null ? null : round(r.major.c, 2), "in", pm),
  ];
  if (r.minor) values.push(v("mu_minor", "Factored moment across b", i.mu_minor_kip_ft, "kip.ft", [GIVEN_LOAD_BASIS]), v("phi_pn_minor", "Design axial strength, bending across b alone", round(r.minor.phiPn, 1), "kip", pm));
  if (r.slenderness) values.push(v("klu_r", "Slenderness kℓu/r", round(r.slenderness.klu_r, 1), "1", [aci("6.2.5.1", "limit below which slenderness may be neglected")]), v("klu_r_limit", "Slenderness limit", round(r.slenderness.limit, 1), "1", [aci("6.2.5.1", "limit below which slenderness may be neglected")]));
  for (const c of r.checks) values.push(v(`utilisation_${c.key}`, `${c.label}: demand ÷ capacity`, ratio(c.utilisation), "1", c.cite));
  values.push(v("utilisation", "Axial-flexure demand ÷ capacity", ratio(r.utilisation), "1", pm), v("passes", "Every check passes", r.passes, null, [...new Map(r.checks.flatMap((c) => c.cite).map((c) => [c.text, c] as const)).values()]));

  const m = r.major;
  const steps: CalcStep[] = [
    { label: "Section", detail: `${fmt(i.b_in, 1)} × ${fmt(i.h_in, 1)} in., ${r.barCount} ${i.bar_size} (${i.bars_per_b_face} per b face, ${i.bars_per_h_face} per h face), Ast = ${fmt(r.ast)} in², ρg = ${fmt(r.rhoG * 100, 2)}%; bar centres ${fmt(r.dPrime, 3)} in. from each face`, cite: cite("steel_ratio_min") },
    { label: "Factored load", detail: i.pu_kip !== undefined ? `Pu = ${fmt(r.pu, 1)} kip as given` : `Pu = max(1.4D, 1.2D + 1.6L) = ${fmt(r.pu, 1)} kip (${r.puBasis} governs)`, cite: i.pu_kip === undefined ? [ASCE7_BASIC_COMBINATIONS] : [GIVEN_LOAD_BASIS] },
    { label: "Axial cap", detail: `Po = 0.85·f'c·(Ag − Ast) + fy·Ast = ${fmt(r.po, 1)} kip; φPn,max = 0.65 × 0.80 × Po = ${fmt(r.phiPnMax, 1)} kip`, cite: [aci("22.4.2.2", "Po"), aci("22.4.2.1", "0.80 Po for tied columns")] },
    {
      label: "Strength at the load's eccentricity",
      detail:
        m.c === null
          ? "No moment: the axial cap governs."
          : `e = Mu/Pu = ${fmt(m.eccentricity, 2)} in.; strain compatibility finds c = ${fmt(m.c, 2)} in. where Mn/Pn = e; εt = ${fmt(m.epsT ?? 0, 5)}, φ = ${fmt(m.phi, 3)}; φPn = ${fmt(m.phiPn, 1)} kip${m.phiPnUncapped > m.phiPn + 1e-9 ? ` (capped from ${fmt(m.phiPnUncapped, 1)} kip)` : ""}, φMn = ${fmt(m.phiMn, 1)} kip·ft`,
      cite: pm,
    },
    { label: "Interaction diagram", detail: m.curve.map((p) => `${p.label}: φPn ${fmt(p.phiPn, 0)} kip, φMn ${fmt(p.phiMn, 0)} kip·ft`).join("; "), cite: pm },
  ];
  if (r.bresler && r.minor) steps.push({ label: "Biaxial bending (Bresler)", detail: `1/φPn = 1/${fmt(m.phiPnUncapped, 1)} + 1/${fmt(r.minor.phiPnUncapped, 1)} − 1/φPo → φPn = ${fmt(r.bresler.phiPn, 1)} kip`, cite: pm });
  if (r.slenderness) steps.push({ label: "Slenderness", detail: `kℓu/r = ${fmt(i.k, 2)} × ${fmt((i.unsupported_length_ft ?? 0) * 12, 1)} / (0.3 × ${fmt(Math.min(i.b_in, i.h_in), 1)}) = ${fmt(r.slenderness.klu_r, 1)} against ${fmt(r.slenderness.limit, 1)} (${i.sway ? "sway frame" : `braced, M1/M2 = ${fmt(i.m1_m2, 2)}`})`, cite: [aci("6.2.5.1", "slenderness limits"), aci("6.2.5.2", "r = 0.3 × the dimension for rectangular columns")] });

  const issues: CalcIssue[] = [{ severity: "info", message: LICENSED_REVIEW_NOTICE, cite: [] }];
  for (const c of r.checks) if (!passes(c)) issues.push({ severity: "error", message: `${r.mark}: ${c.label} fails, ${c.words}`, cite: c.cite });
  if (!r.tieSizeOk) issues.push({ severity: "error", message: `${r.mark}: ${i.tie_size} ties are too small for ${i.bar_size} bars; use #4 or larger.`, cite: [aci("25.7.2.2", "#3 ties for #10 and smaller bars, #4 for #11 and larger")] });
  if (r.slenderness?.slender) issues.push({ severity: "error", message: `${r.mark} is slender (kℓu/r ${fmt(r.slenderness.klu_r, 1)} over ${fmt(r.slenderness.limit, 1)}): moment magnification (6.6.4) is needed and this calc does not do it.`, cite: [aci("6.2.5.1", "slenderness limits"), aci("6.6.4", "moment magnification")] });
  if (!r.slenderness) issues.push({ severity: "warning", message: "No unsupported length given: slenderness (6.2.5) is not checked, and the column is taken as short.", cite: [aci("6.2.5", "slenderness")] });
  if (r.bresler && !r.bresler.valid) issues.push({ severity: "warning", message: "The axial load is under 0.1·f'c·Ag: the Bresler method is unreliable there. Check biaxial bending by another method.", cite: [] });
  if (r.rhoG > 0.04) issues.push({ severity: "warning", message: `ρg ${fmt(r.rhoG * 100, 2)}% leaves little room at lap splices; 4% is a practical limit.`, cite: [aci("10.6.1.1", "steel ratio")] });
  issues.push({ severity: "info", message: "Not checked: shear (22.5), lap splices (10.7.5), confinement and seismic detailing (Chapter 18), precast connections and bearing at the column ends, and load combinations beyond dead and live.", cite: [] });
  return { values, steps, issues, detail: r };
}

export const RC_COLUMN_CALC = defineCalc({
  id: RC_COLUMN_CALC_ID,
  version: RC_COLUMN_CALC_VERSION,
  domain: "struct",
  title: "Tied concrete column (ACI 318-19)",
  summary:
    "A short tied rectangular reinforced concrete column to ACI 318-19: the φPn,max axial cap, the axial-moment strength by strain compatibility at the load's eccentricity (Bresler for biaxial bending), steel ratio, bar spacing, ties and a slenderness flag; pass or fail per check.",
  codeFamily: null,
  needsModel: false,
  input: rcColumnInputSchema,
  example: RC_COLUMN_EXAMPLE,
  run: (input) => runRcColumn(input),
});
