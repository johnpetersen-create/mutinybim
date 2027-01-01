// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { lumberOf, nominalOf } from "../wood-framing/wall-framing-members";
import { temperatureFactors } from "../wood-beam";
import { glulamValueSetSchema, sawnValueSetSchema, sclValueSetSchema, woodValueSourceSchema } from "../wood-design/wood-materials";
import type { DesignMethod, LoadCombination } from "./load-combinations";

/**
 * What a wood member is made of, and the NDS factors that turn its reference
 * values into adjusted ones under either design method. Shared by the bending
 * member and the beam-column designs, so a factor is worked out in one place.
 */

const needed = (what: string) => ({ error: `State ${what}` });
const number = (what: string, min: number, max: number) => z.number(needed(what)).finite().min(min).max(max);

/** A maker's reaction for one bearing length, with or without web stiffeners. */
const reactionRow = z.strictObject({ bearing_in: number("the bearing length the reaction is published for, in inches", 0.5, 24), web_stiffeners: z.boolean(needed("whether the reaction is with web stiffeners")), lb: number("the maker's reference reaction, in pounds", 50, 50_000) });

/** A manufacturer's I-joist: resistances, not stresses. Every number is the maker's. */
export const iJoistValueSetSchema = z.looseObject({
  id: z.string().trim().min(1).max(80),
  family: z.literal("i_joist"),
  manufacturer: z.string(needed("the manufacturer")).trim().min(1).max(200),
  product: z.string(needed("the product series")).trim().min(1).max(200),
  depth_in: number("the joist depth, in inches", 7, 40),
  flange_width_in: number("the flange width, in inches", 1, 6),
  moment_ftlb: number("the maker's reference moment resistance Mr, in foot-pounds", 100, 200_000),
  shear_lb: number("the maker's reference shear resistance Vr, in pounds", 100, 50_000),
  end_reactions: z.array(reactionRow).min(1, "State at least one end reaction Rr with its bearing length").max(20),
  /** Needed for a support between spans or beside an overhang. */
  interior_reactions: z.array(reactionRow).max(20).default([]),
  ei_lb_in2: number("the maker's bending stiffness EI, in lb·in²", 1e6, 1e12),
  /** K in a deflection term of wL²/K for a simple span: the shear stiffness is K/8. */
  shear_stiffness_lb: number("the maker's shear stiffness K, in pounds, for a deflection term of wL²/K", 1e5, 1e10),
  source: woodValueSourceSchema,
});
export type IJoistValueSet = z.output<typeof iJoistValueSetSchema>;

/** Glulam as the member designs need it: the balanced or unbalanced layup's negative bending value too, and its volume factor's species. */
export const memberGlulamSchema = glulamValueSetSchema.extend({
  /** Fbx-, compression zone stressed in tension. Needed where the member bends the other way. */
  fbx_neg_psi: number("Fbx-", 300, 5_000).optional(),
  fc_psi: number("Fc", 300, 5_000).optional(),
  southern_pine: z.boolean(needed("whether the laminations are Southern Pine: the volume factor depends on it")),
});

export const memberValueSetSchema = z.discriminatedUnion("family", [sawnValueSetSchema, sclValueSetSchema, memberGlulamSchema, iJoistValueSetSchema], { error: "State the family: sawn_lumber, lvl, psl, lsl, glulam or i_joist" });
export type MemberValueSet = z.output<typeof memberValueSetSchema>;
export type SolidValueSet = Exclude<MemberValueSet, IJoistValueSet>;

const wetFactor = z.number().finite().positive().max(1).optional();
/** Service conditions, one shape for every member design. */
export const serviceShape = {
  wet_service: z.boolean().default(false),
  cm_fb: wetFactor, cm_fv: wetFactor, cm_fc: wetFactor, cm_fc_perp: wetFactor, cm_e: wetFactor,
  sustained_temperature_f: z.number().finite().max(150, "The temperature factors stop at 150 °F").default(100),
  incised: z.boolean().default(false),
  repetitive_member: z.boolean().default(false),
};
export interface Service {
  readonly wet_service: boolean;
  readonly cm_fb?: number | undefined; readonly cm_fv?: number | undefined; readonly cm_fc?: number | undefined; readonly cm_fc_perp?: number | undefined; readonly cm_e?: number | undefined;
  readonly sustained_temperature_f: number;
  readonly incised: boolean;
  readonly repetitive_member: boolean;
}

/** Problems with the service inputs for this family: a factor that doesn't apply is refused, never dropped. */
export function serviceProblems(s: Service, family: MemberValueSet["family"], needs: readonly ("cm_fb" | "cm_fv" | "cm_fc" | "cm_fc_perp" | "cm_e")[]): { readonly path: string; readonly message: string }[] {
  const out: { path: string; message: string }[] = [];
  for (const k of ["cm_fb", "cm_fv", "cm_fc", "cm_fc_perp", "cm_e"] as const) {
    if (s.wet_service && needs.includes(k) && s[k] === undefined) out.push({ path: k, message: "Wet service needs this CM from the source of the design values (1.0 when it gives no reduction)" });
    if (!s.wet_service && s[k] !== undefined) out.push({ path: k, message: "Set wet_service to true to use a wet service factor" });
  }
  if (s.wet_service && family === "i_joist") out.push({ path: "wet_service", message: "I-joists are for dry service unless their maker permits more (7.1.4)" });
  if (s.incised && family !== "sawn_lumber") out.push({ path: "incised", message: "The incising factors are for sawn dimension lumber" });
  if (s.repetitive_member && (family === "glulam" || family === "i_joist")) out.push({ path: "repetitive_member", message: "The repetitive member factor does not apply to glulam, and is 1.0 for I-joists" });
  return out;
}

/** CM on Ft: Ft is stated beside the value set, so its wet service factor is asked for only where Ft is stated. */
export const wetTensionFactor = wetFactor;
export function tensionServiceProblems(s: { readonly wet_service: boolean; readonly ft_psi?: number | undefined; readonly cm_ft?: number | undefined }): { readonly path: string; readonly message: string }[] {
  if (s.cm_ft !== undefined && !s.wet_service) return [{ path: "cm_ft", message: "Set wet_service to true to use a wet service factor" }];
  if (s.wet_service && s.ft_psi !== undefined && s.cm_ft === undefined) return [{ path: "cm_ft", message: "Wet service needs the CM on Ft from the source of the design values (1.0 when it gives no reduction)" }];
  return [];
}

export interface MemberSection {
  /** "2x10" for sawn lumber; null for a stated product size. */
  readonly nominal: string | null;
  readonly label: string;
  readonly plies: number;
  readonly thicknessIn: number;
  readonly breadthIn: number;
  readonly depthIn: number;
  readonly areaIn2: number;
  readonly sxIn3: number;
  readonly ixIn4: number;
  readonly syIn3: number;
}

export interface SizeInput { readonly nominal?: string | undefined; readonly thickness_in?: number | undefined; readonly depth_in?: number | undefined; readonly plies: number }

/** The section from a nominal sawn size or a stated product size, or why there is none. */
export function sectionOf(set: SolidValueSet, i: SizeInput): MemberSection | string {
  let t: number;
  let d: number;
  let name: string;
  if (set.family === "sawn_lumber") {
    // A size read from the model comes dressed: it must be one a nominal size dresses to.
    const measured = i.thickness_in !== undefined && i.depth_in !== undefined ? nominalOf(i.thickness_in, i.depth_in) : undefined;
    if (measured === null) return `${i.thickness_in} x ${i.depth_in} in. is not the dressed size of a sawn size this library knows (2x3 to 2x12, 3x and 4x)`;
    const nominal = i.nominal ?? measured;
    if (!nominal) return "state the nominal size, for example 2x10";
    if (measured && lumberOf(nominal)?.label !== measured) return `${i.thickness_in} x ${i.depth_in} in. is not a dressed ${nominal}`;
    const lumber = lumberOf(nominal);
    if (!lumber) return `"${nominal}" is not a sawn size this library knows (2x3 to 2x12, 3x and 4x)`;
    [t, d, name] = [Math.round((lumber.thicknessMm / 25.4) * 1000) / 1000, Math.round((lumber.depthMm / 25.4) * 1000) / 1000, lumber.label];
  } else {
    if (i.nominal !== undefined) return "only sawn lumber has a nominal size: give thickness_in and depth_in";
    if (i.thickness_in === undefined || i.depth_in === undefined) return "state the product's thickness_in and depth_in";
    [t, d, name] = [i.thickness_in, i.depth_in, `${i.thickness_in}x${i.depth_in} ${set.family.toUpperCase()}`];
    if (set.family !== "glulam" && !set.thicknesses_in.some((x) => Math.abs(x - t) < 1e-6)) return `${set.product} is stated as made ${set.thicknesses_in.join(", ")} in. thick, not ${t} in.`;
  }
  const b = i.plies * t;
  return { nominal: set.family === "sawn_lumber" ? name : null, label: `${i.plies > 1 ? `${i.plies}-` : ""}${name}`, plies: i.plies, thicknessIn: t, breadthIn: b, depthIn: d, areaIn2: b * d, sxIn3: (b * d ** 2) / 6, ixIn4: (b * d ** 3) / 12, syIn3: (i.plies * (d * t ** 2)) / 6 };
}

/** LRFD format conversion and resistance factors, NDS Tables N1 and N2. */
const LRFD = { ft: 2.7 * 0.8, fb: 2.54 * 0.85, fv: 2.88 * 0.75, fc: 2.4 * 0.9, fcPerp: 1.67 * 0.9, emin: 1.76 * 0.85 } as const;

export interface AdjustedValues {
  /** Fb for tension on the bottom (or the only face stated), every factor but CL and CV at or under 1. */
  readonly fbPos: (c: LoadCombination) => number;
  /** The same with tension on the top; null when the source gives no value for it. */
  readonly fbNeg: ((c: LoadCombination) => number) | null;
  /** Parallel tension with its size factor in the reference value. NDS Table 2.3.3 puts Ft with E. */
  readonly ft: (c: LoadCombination, referencePsi: number, cm?: number) => number;
  readonly fv: (c: LoadCombination) => number;
  /** Fc*: every factor but CP. Null when the source gives no Fc. */
  readonly fcStar: ((c: LoadCombination) => number) | null;
  /** Without Cb. No duration or time effect factor applies. */
  readonly fcPerp: number;
  readonly e: number;
  readonly emin: number;
  /** What the factors were, for the steps. */
  readonly factors: Readonly<Record<string, number>>;
}

/** NDS Tables 4.3.1, 5.3.1 and 8.3.1 for a solid rectangular member, either method. CF and CV come from the stated set. */
export function adjustedValues(set: SolidValueSet, section: MemberSection, s: Service, method: DesignMethod): AdjustedValues | string {
  const ct = temperatureFactors(s.sustained_temperature_f, s.wet_service);
  const ci = s.incised ? 0.8 : 1;
  const ciE = s.incised ? 0.95 : 1;
  const sawn = set.family === "sawn_lumber";
  const cr = s.repetitive_member ? (sawn ? 1.15 : 1.04) : 1;
  let cfFb = 1;
  let cfFc = 1;
  let cv = 1;
  if (set.family === "sawn_lumber") {
    const nominal = section.nominal ?? "";
    const row = set.size_factors[nominal];
    if (row?.fb === undefined) return `set ${set.id} gives no size factor CF on Fb for ${nominal}: state it, 1.0 where the table already includes it`;
    cfFb = row.fb;
    cfFc = row.fc ?? Number.NaN;
  } else if (set.family !== "glulam") {
    const stated = Object.entries(set.volume_factors).find(([depth]) => Math.abs(Number(depth) - section.depthIn) < 1e-6)?.[1];
    if (stated === undefined) return `set ${set.id} gives no volume factor CV for a depth of ${section.depthIn} in.`;
    cv = stated;
  }
  const lrfd = method === "LRFD";
  const time = (c: LoadCombination) => (lrfd ? c.lambda : c.cd);
  const k = (key: keyof typeof LRFD) => (lrfd ? LRFD[key] : 1);
  const ref = set.family === "glulam"
    ? { fb: set.fbx_pos_psi, neg: set.fbx_neg_psi, fv: set.fvx_psi, fc: set.fc_psi, perp: set.fc_perp_x_psi, e: set.ex_psi, emin: set.ex_min_psi }
    : { fb: set.fb_psi, neg: set.fb_psi, fv: set.fv_psi, fc: set.fc_psi, perp: set.fc_perp_psi, e: set.e_psi, emin: set.emin_psi };
  // CV over 1.0 acts with CL, so it is part of Fb*; at 1.0 or less only the smaller of the two counts (5.3.6, 8.3.6.1).
  const bend = (fb: number) => (c: LoadCombination) => fb * time(c) * k("fb") * (s.cm_fb ?? 1) * ct.strength * cfFb * ci * cr * Math.max(cv, 1);
  const fc = ref.fc;
  const cmE = (s.cm_e ?? 1) * ct.e * ciE;
  return {
    fbPos: bend(ref.fb),
    fbNeg: ref.neg === undefined ? null : bend(ref.neg),
    ft: (c, referencePsi, cm = 1) => referencePsi * time(c) * k("ft") * cm * ct.e * ci,
    fv: (c) => ref.fv * time(c) * k("fv") * (s.cm_fv ?? 1) * ct.strength * ci,
    fcStar: fc === undefined || Number.isNaN(cfFc) ? null : (c) => fc * time(c) * k("fc") * (s.cm_fc ?? 1) * ct.strength * cfFc * ci,
    fcPerp: ref.perp * k("fcPerp") * (s.cm_fc_perp ?? 1) * ct.strength,
    e: ref.e * cmE,
    emin: ref.emin * cmE * k("emin"),
    factors: { cfFb, cfFc, cv, cr, ci, ciE, ctStrength: ct.strength, ctE: ct.e, cmFb: s.cm_fb ?? 1, cmFv: s.cm_fv ?? 1, cmFc: s.cm_fc ?? 1, cmFcPerp: s.cm_fc_perp ?? 1, cmE: s.cm_e ?? 1 },
  };
}

/** Where the values come from, on one line. */
export function memberSourceLine(set: MemberValueSet): string {
  const s = set.source;
  const what = set.family === "sawn_lumber" ? `${set.species} ${set.grade}` : set.family === "glulam" ? `${set.combination} ${set.species}${set.manufacturer ? `, ${set.manufacturer}` : ""}` : `${set.manufacturer} ${set.product}`;
  return `${what}: ${s.document}, ${s.edition}, ${s.table}${s.note ? ` (${s.note})` : ""}`;
}
