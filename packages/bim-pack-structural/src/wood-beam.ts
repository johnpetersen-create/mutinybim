// SPDX-License-Identifier: Apache-2.0
import type { CalcOutput } from "@permitzip/bim-pack/runtime";
import { qty, to } from "@permitzip/bim-units";
import { z } from "zod";
import type { Check } from "./aci-concrete";
import { measure, say } from "./calc-words";
import { simpleBeamWithShear, type PointLoad } from "./simple-beam";
import { ndsBasisSchema, ndsRuleFor } from "./wood-design/nds-edition";

/**
 * `struct.wood_beam`: allowable stress design of a simply supported,
 * horizontal, rectangular wood bending member loaded on its narrow face. The
 * member is sawn lumber (one or more plies), structural composite lumber
 * (LVL, PSL, LSL) or glued laminated timber (bent about its x axis). Moment, shear, reactions and deflection come from
 * `simpleBeam`. The National Design Specification (NDS) checks, 2018 unless the
 * input names the project's 2024 Code of Record, are:
 *
 * - bending, with the beam stability factor (3.3);
 * - shear parallel to grain, on the full shear at the support (3.4.2);
 * - bearing perpendicular to grain at the larger reaction (3.10.2);
 * - live deflection, and total deflection with creep (3.5), against limits
 *   the engineer states.
 *
 * Reference design values are always inputs with a stated source: there is no
 * built-in species, grade or product table. Clauses are cited in our own
 * words. Everything inside works in inches, pounds and psi.
 */

export const WOOD_BEAM_CALC_ID = "struct.wood_beam";
export const WOOD_BEAM_CALC_VERSION = "1.0.0";

type Citation = CalcOutput<unknown>["values"][number]["cite"][number];

/** One 2018 NDS clause, in our own words. */
export const nds = (clause: string, detail: string): Citation => ({ source: "code", code: "NDS", edition: "2018", clause, detail, text: `NDS 2018 ${clause}, ${detail}` });

/** Net thickness from which sawn lumber counts as a timber: 5 in. nominal, dressed to 4 1/2 in. */
const TIMBER_MIN_IN = 4.5;
/** The permanent load duration factor, Table 2.3.2, for dead load acting alone. */
export const CD_PERMANENT = 0.9;
const RB_MAX = 50;

const needed = (what: string) => ({ error: `State ${what}` });
const designValue = (symbol: string, what: string, min: number, max: number) =>
  z.number(needed(`${symbol}, ${what}, in psi. This calc has no built-in design values`)).finite().min(min, `${symbol} is in psi: this looks too small`).max(max, `${symbol} is in psi: this looks too large`);
const wetFactor = z.number().finite().positive().max(1).optional();

const pointLoadSchema = z
  .object({
    dead_lbf: z.number().finite().min(0).max(1_000_000).default(0),
    live_lbf: z.number().finite().min(0).max(1_000_000).default(0),
    at_ft: z.number().finite().min(0).max(100),
    label: z.string().trim().min(1).max(80).optional(),
  })
  .strict();

export const woodBeamInputSchema = z
  .object({
    mark: z.string().trim().min(1).max(80).optional(),
    /** The project's NDS Code of Record, 2018 or 2024. Absent: 2018, with a note that no edition was given. */
    nds: ndsBasisSchema.optional(),
    material: z.enum(["sawn_lumber", "structural_composite_lumber", "glued_laminated_timber"], needed("the material: sawn_lumber, structural_composite_lumber or glued_laminated_timber")),
    /** Actual (dressed) thickness of one ply, not nominal. */
    thickness_in: z.number(needed("the actual thickness of one ply, in inches")).finite().min(0.75).max(24),
    /** Actual (dressed) depth. */
    depth_in: z.number(needed("the actual depth, in inches")).finite().min(1.5).max(60),
    plies: z.number().int().min(1).max(6).default(1),
    /** Design span: the clear span plus half the needed bearing at each end (3.2.1). */
    span_ft: z.number(needed("the design span, in feet")).finite().positive().max(100),

    /** Dead load, the member's own weight included. */
    dead_plf: z.number(needed("the dead load in plf, with the member's own weight")).finite().min(0).max(100_000),
    /** The one shorter-term gravity load on the member: floor live, roof live or snow. */
    live_plf: z.number(needed("the live, roof live or snow load in plf (0 for none)")).finite().min(0).max(100_000),
    point_loads: z.array(pointLoadSchema).max(20).default([]),
    /** CD for dead plus live, Table 2.3.2. Dead load alone is always checked too, at 0.9. */
    load_duration_factor: z.number().finite().min(0.9).max(1.6).default(1),

    fb_psi: designValue("Fb", "the reference bending design value", 100, 10_000),
    fv_psi: designValue("Fv", "the reference shear design value parallel to grain", 20, 1_000),
    fc_perp_psi: designValue("Fc-perp", "the reference compression design value perpendicular to grain", 50, 3_000),
    e_psi: designValue("E", "the reference modulus of elasticity", 300_000, 4_000_000),
    emin_psi: designValue("Emin", "the reference modulus of elasticity for beam stability", 100_000, 2_000_000),
    /** Where the five values come from: the table, edition, species and grade, or the product's evaluation report. */
    design_value_source: z.string(needed("where the design values come from: the table and edition with species and grade, or the product's evaluation report")).trim().min(3).max(300),

    /** CF from the lumber's design value table. Needed for sawn lumber under 5 in. nominal; worked out for thicker timbers. */
    size_factor: z.number().finite().min(0.4).max(2).optional(),
    /** CV from the manufacturer. Needed for structural composite lumber. */
    volume_factor: z.number().finite().min(0.4).max(1.5).optional(),
    /** Glulam only: Southern Pine laminations take a gentler volume factor (5.3.6). Fb is Fbx+, for the tension face down. */
    southern_pine: z.boolean().optional(),
    /** Three or more members side by side, at most 24 in. apart, joined by a load distributing deck. */
    repetitive_member: z.boolean().default(false),
    /** Incised to the pattern limits of 4.3.8 (dimension lumber only). */
    incised: z.boolean().default(false),
    wet_service: z.boolean().default(false),
    /** CM for each value, from the source of the design values. Needed in wet service. */
    cm_fb: wetFactor,
    cm_fv: wetFactor,
    cm_fc_perp: wetFactor,
    cm_e: wetFactor,
    /** Highest temperature the member is held at. Up to 100 needs no reduction. */
    sustained_temperature_f: z.number().finite().max(150, "The temperature factors stop at 150 °F").default(100),

    /** Whether the compression (top) edge is held in line along its whole length, with the ends kept from rotating. */
    compression_edge: z.enum(["continuously_braced", "unbraced"], needed("how the compression edge is held: continuously_braced or unbraced")),
    /** Distance between points that hold the compression edge; absent, the whole span. */
    unbraced_length_ft: z.number().finite().positive().max(100).optional(),
    /** Only for two or more plies: true counts their full width against buckling, false (the default) counts one ply. */
    plies_buckle_as_one: z.boolean().default(false),

    bearing_length_in: z.number(needed("the bearing length at each support, in inches")).finite().positive().max(48),
    /** Breadth in bearing; absent, the member's full breadth. */
    bearing_width_in: z.number().finite().positive().max(144).optional(),
    /** From the member's end to the near edge of the bearing. The bearing area factor needs at least 3 in. */
    bearing_end_distance_in: z.number().finite().min(0).max(120).default(0),

    /** 360 means L/360. */
    live_deflection_limit: z.number(needed("the live-load deflection limit: 360 for L/360")).finite().min(60).max(2000),
    /** 240 means L/240, on total deflection with creep. */
    total_deflection_limit: z.number(needed("the total-load deflection limit: 240 for L/240")).finite().min(60).max(2000),
    /** Kcr on the dead-load deflection. Absent: 1.5 dry, 2.0 wet. Use 2.0 for lumber installed unseasoned. */
    creep_factor: z.number().finite().min(1).max(4).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const bad = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    const sawn = v.material === "sawn_lumber";
    const timber = sawn && v.thickness_in >= TIMBER_MIN_IN;
    const rule = v.nds ? ndsRuleFor(v.nds, WOOD_BEAM_CALC_ID) : null;
    if (rule && !rule.ok) bad("nds", rule.reason);
    if (v.depth_in < v.thickness_in) bad("depth_in", "This check is for loads on the narrow face. A member laid flat needs the flat use factor, which is not covered");
    if (v.emin_psi >= v.e_psi) bad("emin_psi", "Emin must be less than E. Check that they are not swapped");
    if (sawn && !timber && v.size_factor === undefined) bad("size_factor", "State CF from the same table as Fb (1.0 when the table already includes it)");
    if (timber && v.size_factor !== undefined) bad("size_factor", "Leave CF out for a timber 5 in. nominal or thicker: it is worked out from the depth");
    const glulam = v.material === "glued_laminated_timber";
    if (glulam) {
      if (v.southern_pine === undefined) bad("southern_pine", "State whether the laminations are Southern Pine: the volume factor depends on it (5.3.6)");
      if (v.size_factor !== undefined) bad("size_factor", "Glulam takes a volume factor, worked out from its size, not a size factor");
      if (v.volume_factor !== undefined) bad("volume_factor", "Leave CV out for glulam: it is worked out from the width, depth and span (5.3.6)");
      if (v.repetitive_member) bad("repetitive_member", "The repetitive member factor does not apply to glulam (Table 5.3.1)");
    } else if (v.southern_pine !== undefined) bad("southern_pine", "This is for glulam only");
    if (!sawn && !glulam && v.size_factor !== undefined) bad("size_factor", "Structural composite lumber takes the manufacturer's volume factor (volume_factor), not a size factor");
    if (!sawn && !glulam && v.volume_factor === undefined) bad("volume_factor", "State CV from the manufacturer's literature or evaluation report for this depth");
    if (sawn && v.volume_factor !== undefined) bad("volume_factor", "Sawn lumber takes a size factor (size_factor), not a volume factor");
    if (timber && v.repetitive_member) bad("repetitive_member", "The repetitive member factor does not apply to timbers 5 in. nominal or thicker");
    if (v.incised && (!sawn || timber)) bad("incised", "The incising factors here are for dimension lumber, 2 to 4 in. nominal thick");
    for (const key of ["cm_fb", "cm_fv", "cm_fc_perp", "cm_e"] as const) {
      if (v.wet_service && v[key] === undefined) bad(key, "Wet service needs this CM from the source of the design values (1.0 when it gives no reduction)");
      if (!v.wet_service && v[key] !== undefined) bad(key, "Set wet_service to true to use a wet service factor");
    }
    if (v.compression_edge === "continuously_braced" && v.unbraced_length_ft !== undefined) bad("unbraced_length_ft", "Leave this out when the compression edge is continuously braced");
    if (v.unbraced_length_ft !== undefined && v.unbraced_length_ft > v.span_ft) bad("unbraced_length_ft", "The unbraced length cannot be longer than the span");
    if (v.plies === 1 && v.plies_buckle_as_one) bad("plies_buckle_as_one", "This applies only to two or more plies");
    if (v.bearing_width_in !== undefined && v.bearing_width_in > v.plies * v.thickness_in) bad("bearing_width_in", "The bearing cannot be wider than the member");
    v.point_loads.forEach((p, n) => { if (p.at_ft > v.span_ft) ctx.addIssue({ code: "custom", path: ["point_loads", n, "at_ft"], message: "This load is past the end of the span" }); });
    if (!(v.dead_plf > 0 || v.live_plf > 0 || v.point_loads.some((p) => p.dead_lbf > 0 || p.live_lbf > 0))) bad("dead_plf", "Give the member some load");
  });
export type WoodBeamInput = z.input<typeof woodBeamInputSchema>;
export type WoodBeamParsed = z.output<typeof woodBeamInputSchema>;

/** Temperature factors, Table 2.3.3: one for E and Emin, one for Fb, Fv and Fc-perp. */
export function temperatureFactors(temperatureF: number, wet: boolean): { readonly e: number; readonly strength: number } {
  if (temperatureF <= 100) return { e: 1, strength: 1 };
  if (temperatureF <= 125) return { e: 0.9, strength: wet ? 0.7 : 0.8 };
  return { e: 0.9, strength: wet ? 0.5 : 0.7 };
}

export type StabilityLoading = "uniform" | "center_point" | "other";

/** Effective length for beam stability of a single span, Table 3.3.3; `other` is its footnote for loadings it does not list. Any one length unit. */
export function effectiveLength(lu: number, d: number, loading: StabilityLoading): number {
  const slender = lu / d;
  if (loading === "center_point") return slender < 7 ? 1.8 * lu : 1.37 * lu + 3 * d;
  if (slender < 7) return 2.06 * lu;
  return loading === "uniform" || slender <= 14.3 ? 1.63 * lu + 3 * d : 1.84 * lu;
}

/** Beam stability factor, Eq. 3.3-6. */
export function beamStabilityFactor(fbE: number, fbStar: number): number {
  const f = fbE / fbStar;
  const half = (1 + f) / 1.9;
  return half - Math.sqrt(half * half - f / 0.95);
}

export interface WoodBeamCase {
  readonly name: "D + L" | "D alone";
  readonly cd: number;
  readonly momentLbIn: number;
  readonly shearLb: number;
  readonly fb: number;
  /** Fb with every factor except CL (and CV when it is 1.0 or less). */
  readonly fbStar: number;
  readonly cl: number;
  readonly fbAllow: number;
  readonly fv: number;
  readonly fvAllow: number;
}

export interface WoodBeamStability {
  readonly breadthIn: number;
  readonly luIn: number;
  readonly leIn: number;
  readonly loading: StabilityLoading;
  readonly rb: number;
  readonly fbE: number;
}

export interface WoodBeamResult {
  readonly mark: string;
  readonly breadthIn: number;
  readonly areaIn2: number;
  readonly sectionModulusIn3: number;
  readonly inertiaIn4: number;
  readonly factors: { readonly cmFb: number; readonly cmFv: number; readonly cmFcPerp: number; readonly cmE: number; readonly ctStrength: number; readonly ctE: number; readonly cf: number; readonly cv: number; readonly ciStrength: number; readonly ciE: number; readonly cr: number; readonly cb: number; readonly kcr: number };
  /** Null when the compression edge is braced or the member is no deeper than it is wide: CL = 1. */
  readonly stability: WoodBeamStability | null;
  readonly cases: readonly WoodBeamCase[];
  readonly bending: WoodBeamCase;
  readonly shear: WoodBeamCase;
  readonly startReactionLb: number;
  readonly endReactionLb: number;
  readonly fcPerp: number;
  readonly fcPerpAllow: number;
  readonly eAdjusted: number;
  readonly eminAdjusted: number;
  readonly liveDeflectionIn: number;
  readonly liveLimitIn: number;
  readonly totalDeflectionIn: number;
  readonly totalLimitIn: number;
  readonly checks: readonly Check[];
}

/** Glulam volume factor, Eq. 5.3-1. A simple span has its points of zero moment at its ends, so the length is the span. */
export function glulamVolumeFactor(spanFt: number, depthIn: number, widthIn: number, southernPine: boolean): number {
  return Math.min(1, ((21 / spanFt) * (12 / depthIn) * (5.125 / widthIn)) ** (1 / (southernPine ? 20 : 10)));
}

/** The checks on parsed inputs. Pure. */
export function woodBeam(i: WoodBeamParsed): WoodBeamResult {
  const sawn = i.material === "sawn_lumber";
  const timber = sawn && i.thickness_in >= TIMBER_MIN_IN;
  const b = i.plies * i.thickness_in;
  const d = i.depth_in;
  const area = b * d;
  const s = (b * d * d) / 6;
  const inertia = (b * d ** 3) / 12;
  const spanIn = i.span_ft * 12;

  const ct = temperatureFactors(i.sustained_temperature_f, i.wet_service);
  const lb = i.bearing_length_in;
  const factors = {
    cmFb: i.cm_fb ?? 1,
    cmFv: i.cm_fv ?? 1,
    cmFcPerp: i.cm_fc_perp ?? 1,
    cmE: i.cm_e ?? 1,
    ctStrength: ct.strength,
    ctE: ct.e,
    cf: timber ? (d > 12 ? Math.min((12 / d) ** (1 / 9), 1) : 1) : i.size_factor ?? 1,
    cv: i.material === "glued_laminated_timber" ? glulamVolumeFactor(i.span_ft, d, Math.min(i.thickness_in, 10.75), i.southern_pine === true) : i.volume_factor ?? 1,
    ciStrength: i.incised ? 0.8 : 1,
    ciE: i.incised ? 0.95 : 1,
    cr: i.repetitive_member ? (sawn ? 1.15 : 1.04) : 1,
    cb: i.bearing_end_distance_in >= 3 && lb < 6 ? (lb + 0.375) / lb : 1,
    kcr: i.creep_factor ?? (i.wet_service ? 2 : 1.5),
  };
  const f = factors;
  const eAdjusted = i.e_psi * f.cmE * f.ctE * f.ciE;
  const eminAdjusted = i.emin_psi * f.cmE * f.ctE * f.ciE;

  /** The shared simple beam under kDead × dead + kLive × live. */
  const beamUnder = (kDead: number, kLive: number) => {
    const pointLoads: PointLoad[] = i.point_loads.map((p) => ({ load: qty("force", kDead * p.dead_lbf + kLive * p.live_lbf, "lbf"), at: qty("length", p.at_ft, "ft") }));
    const { result, maxShear } = simpleBeamWithShear({
      span: qty("length", i.span_ft, "ft"),
      uniform: qty("line_load", kDead * i.dead_plf + kLive * i.live_plf, "plf"),
      pointLoads,
      elasticModulus: qty("stress", eAdjusted, "psi"),
      momentOfInertia: qty("second_moment_of_area", inertia, "in4"),
    });
    return {
      momentLbIn: to(result.maxMoment, "lbf.ft") * 12,
      shearLb: to(maxShear, "lbf"),
      startLb: to(result.startReaction, "lbf"),
      endLb: to(result.endReaction, "lbf"),
      deflectionIn: result.maxDeflection === undefined ? 0 : to(result.maxDeflection, "in"),
    };
  };
  const total = beamUnder(1, 1);
  const deadOnly = beamUnder(1, 0);

  let stability: WoodBeamStability | null = null;
  const breadthIn = i.plies_buckle_as_one ? b : i.thickness_in;
  if (i.compression_edge === "unbraced" && d > breadthIn) {
    const luIn = (i.unbraced_length_ft ?? i.span_ft) * 12;
    const wholeSpan = luIn >= spanIn - 1e-6;
    const points = i.point_loads.filter((p) => p.dead_lbf + p.live_lbf > 0);
    const noUniform = i.dead_plf + i.live_plf === 0;
    const only = points.length === 1 ? points[0] : undefined;
    // The table's own rows are for one loading over one unbraced span. Anything else takes its footnote, which is never shorter.
    const loading: StabilityLoading = wholeSpan && points.length === 0 ? "uniform" : wholeSpan && noUniform && only && Math.abs(only.at_ft - i.span_ft / 2) <= 0.01 * i.span_ft ? "center_point" : "other";
    const leIn = effectiveLength(luIn, d, loading);
    const rb = Math.sqrt((leIn * d) / breadthIn ** 2);
    stability = { breadthIn, luIn, leIn, loading, rb, fbE: (1.2 * eminAdjusted) / rb ** 2 };
  }

  const caseOf = (name: WoodBeamCase["name"], cd: number, load: typeof total): WoodBeamCase => {
    // CV above 1.0 acts together with CL, so it is part of Fb*; at 1.0 or less only the smaller of the two counts (5.3.6, 8.3.6.1).
    const fbStar = i.fb_psi * cd * f.cmFb * f.ctStrength * f.cf * f.ciStrength * f.cr * Math.max(f.cv, 1);
    const cl = stability ? beamStabilityFactor(stability.fbE, fbStar) : 1;
    return {
      name, cd, fbStar, cl,
      momentLbIn: load.momentLbIn,
      shearLb: load.shearLb,
      fb: load.momentLbIn / s,
      fbAllow: fbStar * Math.min(cl, f.cv, 1),
      fv: (1.5 * load.shearLb) / area,
      fvAllow: i.fv_psi * cd * f.cmFv * f.ctStrength * f.ciStrength,
    };
  };
  const cases = [
    caseOf("D + L", i.load_duration_factor, total),
    // Dead load alone lasts longest and is allowed the least stress (2.3.2.2).
    ...(deadOnly.momentLbIn > 0 && i.load_duration_factor > CD_PERMANENT ? [caseOf("D alone", CD_PERMANENT, deadOnly)] : []),
  ];
  const worst = (use: (c: WoodBeamCase) => number) => cases.reduce((a, c) => (use(c) > use(a) ? c : a));
  const bending = worst((c) => c.fb / c.fbAllow);
  const shear = worst((c) => c.fv / c.fvAllow);

  const reaction = Math.max(total.startLb, total.endLb);
  const bearingWidth = i.bearing_width_in ?? b;
  const fcPerp = reaction / (bearingWidth * lb);
  const fcPerpAllow = i.fc_perp_psi * f.cmFcPerp * f.ctStrength * f.cb;
  const liveDeflectionIn = beamUnder(0, 1).deflectionIn;
  const totalDeflectionIn = beamUnder(f.kcr, 1).deflectionIn;
  const liveLimitIn = spanIn / i.live_deflection_limit;
  const totalLimitIn = spanIn / i.total_deflection_limit;

  const psi = (v: number) => measure(v, "psi", 0);
  const deflection = (v: number) => measure(v, "in", 3);
  const checks: Check[] = [
    { key: "bending", label: "Bending", utilisation: bending.fb / bending.fbAllow, cite: [nds("3.3.1", "bending stress within the adjusted bending design value")], ...say((w) => w`fb ${psi(bending.fb)} psi vs Fb' ${psi(bending.fbAllow)} psi (${bending.name}, CD ${bending.cd})`) },
    { key: "shear", label: "Shear parallel to grain", utilisation: shear.fv / shear.fvAllow, cite: [nds("3.4.2", "shear stress of a rectangular member, 3V/2bd")], ...say((w) => w`fv ${psi(shear.fv)} psi vs Fv' ${psi(shear.fvAllow)} psi (${shear.name}, CD ${shear.cd})`) },
    { key: "bearing", label: "Bearing perpendicular to grain", utilisation: fcPerp / fcPerpAllow, cite: [nds("3.10.2", "bearing stress at the support on the net bearing area")], ...say((w) => w`fc-perp ${psi(fcPerp)} psi vs Fc-perp' ${psi(fcPerpAllow)} psi at the larger reaction`) },
    { key: "live_deflection", label: "Live-load deflection", utilisation: liveDeflectionIn / liveLimitIn, cite: [nds("3.5.1", "deflection by engineering mechanics")], ...say((w) => w`${deflection(liveDeflectionIn)} in. vs stated L/${i.live_deflection_limit} = ${deflection(liveLimitIn)} in.`) },
    { key: "total_deflection", label: "Total deflection with creep", utilisation: totalDeflectionIn / totalLimitIn, cite: [nds("3.5.2", "long-term deflection times the creep factor, plus short-term deflection")], ...say((w) => w`${f.kcr} x dead + live = ${deflection(totalDeflectionIn)} in. vs stated L/${i.total_deflection_limit} = ${deflection(totalLimitIn)} in.`) },
  ];
  if (stability) {
    const { rb } = stability;
    checks.splice(1, 0, { key: "slenderness", label: "Beam slenderness", utilisation: rb / RB_MAX, cite: [nds("3.3.3.7", "slenderness ratio at most 50")], ...say(() => `RB ${rb.toFixed(1)} vs ${RB_MAX}`) });
  }

  return {
    mark: i.mark ?? "Wood beam",
    breadthIn: b, areaIn2: area, sectionModulusIn3: s, inertiaIn4: inertia,
    factors, stability, cases, bending, shear,
    startReactionLb: total.startLb, endReactionLb: total.endLb,
    fcPerp, fcPerpAllow, eAdjusted, eminAdjusted, liveDeflectionIn, liveLimitIn, totalDeflectionIn, totalLimitIn,
    checks,
  };
}
