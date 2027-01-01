// SPDX-License-Identifier: Apache-2.0
import { columnEulerPsi, compressionInteraction, timberBendingFactor } from "./column-interaction";
import { z } from "zod";
import type { Check } from "../aci-concrete";
import { measure, say } from "../calc-words";
import { beamStabilityFactor, effectiveLength } from "../wood-beam";
import { ndsCiter, type NdsEdition } from "../wood-design/nds-cite";
import { ndsBasisSchema } from "../wood-design/nds-edition";
import { bearingAreaFactor, columnStabilityFactor } from "../wood-design/stud-design";
import { sawnValueSetSchema, sclValueSetSchema } from "../wood-design/wood-materials";
import { ASCE7_EDITIONS, combine, LOAD_CASES, loadCombinations, type LoadCase, type LoadCombination } from "./load-combinations";
import { adjustedValues, memberGlulamSchema, memberSourceLine, sectionOf, serviceProblems, serviceShape, tensionServiceProblems, wetTensionFactor, type MemberSection } from "./member-material";

/**
 * `struct.wood_beam_column`: a wood stud, post, or built-up pack of studs that
 * carries axial load together with bending from wind, a side load or an
 * eccentric seat, by the NDS, ASD or LRFD.
 *
 * Compression uses the column stability factor on each axis, with the
 * built-up column rules of 15.3 when plies are free to buckle on their weak
 * axis. Bending with compression uses the general equations of 15.4.1, which
 * become Eq. 3.9-3 and 3.9-4 when nothing is eccentric. Net tension uses
 * 3.9.1: with the tension on the net section, Fb takes every factor but CL
 * (so a glulam's volume factor counts), and on the compression edge every
 * factor but CV. The NDS prints 3.9.1 for one axis of bending. A second axis
 * adds its own share to both, magnified on the compression edge as Eq. 3.9-3
 * magnifies it with no axial load. Every ASCE 7 basic combination is tried with the signs as given.
 */

export const WOOD_BEAM_COLUMN_CALC_ID = "struct.wood_beam_column";
export const WOOD_BEAM_COLUMN_VERSION = "1.2.0";

const needed = (what: string) => ({ error: `State ${what}` });
const positive = (what: string, max: number) => z.number(needed(what)).finite().positive().max(max);
const caseSchema = z.enum(LOAD_CASES, { error: `Name the load case: ${LOAD_CASES.join(", ")}` });

/** How the plies of a pack are fastened, checked against the detailing limits of 15.3.3 or 15.3.4. */
const fasteningSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("nailed"),
    nail_diameter_in: positive("the nail diameter, in inches", 0.5),
    nail_length_in: positive("the nail length, in inches", 12),
    end_distance_in: positive("the end distance, in inches", 24),
    spacing_in: positive("the spacing between nails in a row, in inches", 48),
    rows: z.number().int().min(1).max(6),
    row_spacing_in: positive("the spacing between rows, in inches", 24).optional(),
    edge_distance_in: positive("the edge distance, in inches", 12),
    /** Adjacent nails driven from opposite faces, and staggered as 15.3.3 says. */
    alternate_faces: z.boolean(needed("whether adjacent nails are driven from opposite faces")),
  }),
  z.strictObject({
    kind: z.literal("bolted"),
    bolt_diameter_in: positive("the bolt diameter, in inches", 1.5),
    softwood: z.boolean(needed("whether the lumber is a softwood")),
    end_distance_in: positive("the end distance, in inches", 24),
    spacing_in: positive("the spacing between bolts in a row, in inches", 48),
    rows: z.number().int().min(1).max(6),
    row_spacing_in: positive("the spacing between rows, in inches", 24).optional(),
    edge_distance_in: positive("the edge distance, in inches", 12),
    /** A plate or washer under the head and the nut, and nuts tightened until the plies touch. */
    washers_and_tight: z.boolean(needed("whether there are washers at the head and nut, tightened until the plies touch")),
  }),
], { error: "State how the plies are fastened: nailed or bolted" });

const braceEdge = z.union([z.literal("continuously_braced"), z.strictObject({ unbraced_length_in: positive("the unbraced length", 600) })], needed("how the compression edge is held under bending: \"continuously_braced\" or { unbraced_length_in }"));
const endBearing = z.union([
  z.literal("designed_elsewhere"),
  z.strictObject({
    /** The plate or beam it bears on: its Fc-perp, with the source's own factors except Cb. */
    fc_perp_psi: positive("the Fc-perp of what the member bears on", 5_000),
    source: z.string(needed("the source of that Fc-perp")).trim().min(3).max(300),
    /** Whether the bearing is at least 3 in. from the end of the plate: then Cb applies. */
    clear_of_end: z.boolean(needed("whether the bearing is at least 3 in. from the end of the plate")),
    /** A bearing plate wider than the pack: its size along the plate's grain and across it. */
    bearing_plate: z.strictObject({ along_in: positive("its length along the grain", 48), across_in: positive("its width across the grain", 48) }).optional(),
  }),
], needed("what each end bears on: { fc_perp_psi, source, clear_of_end } or \"designed_elsewhere\""));

const axialLoads = z.array(z.strictObject({ case: caseSchema, lb: z.number(needed("the axial load in pounds")).finite().min(-1_000_000).max(1_000_000), label: z.string().trim().max(120).optional() })).min(1, "Give the member some axial load").max(60);

/**
 * Solid sawn timbers, 5 in. nominal and thicker (NDS Table 4D). Their values
 * are by classification, posts and timbers or beams and stringers, and they
 * take no dimension lumber size factors, so they are a family of their own.
 */
const timberValueSetSchema = sawnValueSetSchema.omit({ family: true, size_factors: true }).extend({ family: z.literal("timber") });
const TIMBER_MIN_IN = 4.5;

/** NDS 3.6.3. Unknown cut locations use net area for stability too. */
export const netSectionShape = {
  /** The wood left at the worst section, where holes or notches take some of it. */
  net_area_in2: z.number().finite().positive().max(1_000).optional(),
  net_section_location: z.enum(["critical", "outside_critical"]).optional(),
};

export const woodBeamColumnInputSchema = z.strictObject({
  mark: z.string().trim().min(1).max(80).optional(),
  nds: ndsBasisSchema,
  method: z.enum(["ASD", "LRFD"], needed("the design method: ASD or LRFD")),
  asce7: z.strictObject({ edition: z.enum(ASCE7_EDITIONS, needed("the ASCE 7 edition: 2016 or 2022")), source_reference: z.string(needed("where the project's ASCE 7 edition comes from")).trim().min(3).max(300) }, needed("asce7: { edition, source_reference }")),
  values: z.discriminatedUnion("family", [sawnValueSetSchema, timberValueSetSchema, sclValueSetSchema, memberGlulamSchema], { error: "State the family: sawn_lumber, timber, lvl, psl, lsl or glulam" }),
  nominal: z.string().trim().max(20).optional(),
  thickness_in: z.number().finite().min(0.75).max(24).optional(),
  depth_in: z.number().finite().min(1.5).max(48).optional(),
  plies: z.number().int().min(1).max(6).default(1),
  /** Between the plates or supports, in inches. */
  length_in: positive("the clear length between supports, in inches", 600),
  ke: z.number(needed("the buckling length coefficient Ke on the strong axis (1.0 for pinned ends)")).finite().min(0.5).max(2.5),
  weak_axis: z.union([z.literal("braced_by_sheathing"), z.strictObject({ unbraced_length_in: positive("the weak-axis unbraced length", 600), ke: z.number().finite().min(0.5).max(2.5) })], needed("how the weak axis is held: \"braced_by_sheathing\" or { unbraced_length_in, ke }")),
  /** Needed for a pack that is free to buckle on its weak axis. */
  fastening: fasteningSchema.optional(),
  /** Down is positive. A load that lifts is negative. */
  axial: axialLoads,
  /** Other stud-width load sets, checked independently under the same side load. */
  axial_windows: z.array(axialLoads).optional(),
  /** Uniform load across the member, bending it on its strong axis: tributary width times pressure. */
  side_load: z.array(z.strictObject({ case: caseSchema, plf: z.number(needed("the side load in plf")).finite().min(-10_000).max(10_000) })).max(20).default([]),
  /** The same on the weak axis: it bends the member across its breadth, taken over the whole length. */
  weak_side_load: z.array(z.strictObject({ case: caseSchema, plf: z.number(needed("the weak-axis side load in plf")).finite().min(-10_000).max(10_000) })).max(20).default([]),
  load_source: z.string(needed("where the loads come from")).trim().min(3).max(300),
  /** Distance from the member's centre to the axial load's line, on each axis. */
  eccentricity_in: z.strictObject({ strong: z.number().finite().min(0).max(24).default(0), weak: z.number().finite().min(0).max(24).default(0) }, needed("the axial load's eccentricity on each axis, { strong: 0, weak: 0 } for a load on the centreline")),
  /** Reference Fb for bending about the weak axis, with the flat use factor its source gives. Needed with weak-axis eccentricity. */
  weak_axis_fb_psi: z.number().finite().positive().max(6_000).optional(),
  /** Glulam only: Emin about the weak axis (Ey min). */
  weak_axis_emin_psi: z.number().finite().positive().max(2_000_000).optional(),
  compression_edge: braceEdge.optional(),
  /** Reference Ft with its size factor, needed where a combination pulls. */
  ft_psi: z.number().finite().positive().max(5_000).optional(),
  /** The wet service factor on Ft. Needed in wet service where Ft is stated. */
  cm_ft: wetTensionFactor,
  ...netSectionShape,
  /** Bow under the side load alone: the limit L over, and the share of the wind the limit is checked at. */
  side_deflection: z.strictObject({ limit: z.number().finite().min(60).max(1_000), wind_share: z.number().finite().min(0.3).max(1), source: z.string().trim().min(3).max(300) }).optional(),
  bears_on: z.strictObject({ top: endBearing, bottom: endBearing }, needed("bears_on: what the top and bottom bear on")),
  ...serviceShape,
}).superRefine((v, ctx) => {
  const bad = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
  if (v.net_section_location !== undefined && v.net_area_in2 === undefined) bad("net_area_in2", "Give the wood area left at the cut when stating its location.");
  const weakPush = v.weak_side_load.some((l) => l.plf !== 0);
  const bends = v.side_load.some((l) => l.plf !== 0) || v.eccentricity_in.strong > 0 || v.eccentricity_in.weak > 0 || weakPush;
  for (const p of [...serviceProblems(v, v.values.family === "timber" ? "sawn_lumber" : v.values.family, ["cm_fc", "cm_e", ...(bends ? ["cm_fb", "cm_fv"] as const : [])]), ...tensionServiceProblems(v)]) bad(p.path, p.message);
  if (bends && v.compression_edge === undefined) bad("compression_edge", "The member bends: state how its compression edge is held, \"continuously_braced\" or { unbraced_length_in }");
  if (v.plies > 1 && v.weak_axis !== "braced_by_sheathing") {
    if (v.plies > 5) bad("plies", "A built-up column has two to five plies (15.3.1)");
    if (!v.fastening) bad("fastening", "A pack free to buckle on its weak axis is a built-up column: state its nailing or bolting (15.3.3, 15.3.4)");
  }
  if (v.eccentricity_in.weak > 0 || weakPush) {
    if (v.weak_axis_fb_psi === undefined) bad("weak_axis_fb_psi", "Weak-axis bending needs the reference Fb about the weak axis");
    if (v.plies > 1) bad(weakPush ? "weak_side_load" : "eccentricity_in", "A pack bent on its weak axis is not one section: this calc does not design it");
  }
  if (v.values.family === "timber") {
    if ((v.thickness_in ?? 0) > (v.depth_in ?? 0)) bad("depth_in", "Orient the greater dimension along the strong-axis depth. Exchange the loads and bracing with the axes.");
    if (v.plies > 1) bad("plies", "A solid timber is one piece: state one ply");
    if (v.incised) bad("incised", "The incising factors this calc carries are for dimension lumber (Table 4.3.8)");
    if (v.repetitive_member) bad("repetitive_member", "The repetitive member factor is for dimension lumber, not timbers");
    if (v.nominal !== undefined) bad("nominal", "State a timber's actual dressed thickness_in and depth_in");
    if (v.thickness_in === undefined || v.depth_in === undefined || Math.min(v.thickness_in, v.depth_in) < TIMBER_MIN_IN) bad("thickness_in", `A timber is at least ${TIMBER_MIN_IN} in. each way, dressed: state thickness_in and depth_in`);
  }
  if (v.values.family === "glulam") {
    if (v.plies > 1) bad("plies", "Glulam is one piece: state one ply");
    if (v.values.fc_psi === undefined) bad("values", "State the glulam set's fc_psi");
    if (v.weak_axis_emin_psi === undefined) bad("weak_axis_emin_psi", "Glulam has its own Emin about the weak axis: state it");
  }
  if (v.axial.every((l) => l.lb === 0) && !bends) bad("axial", "Give the member some load");
});
export type WoodBeamColumnInput = z.input<typeof woodBeamColumnInputSchema>;
export type WoodBeamColumnParsed = z.output<typeof woodBeamColumnInputSchema>;

/** One combination worked through. */
export interface BeamColumnCase {
  readonly name: string;
  readonly clause: string;
  /** Down positive, lb. */
  readonly axialLb: number;
  /** lb·in at mid-height from the side load. */
  readonly momentLbIn: number;
  readonly fc: number;
  readonly fcAllow: number;
  readonly cp: number;
  readonly fb1: number;
  readonly fb1Allow: number;
  /** Weak-axis bending stress including eccentricity, before magnification. */
  readonly fb2: number;
  /** The interaction, compression or tension. */
  readonly interaction: number;
  /** The second interaction (Eq. 3.9-4 or 15.4-2, or the compression edge under tension). */
  readonly stability: number;
  readonly shearLb: number;
}

export interface WoodBeamColumnResult {
  readonly mark: string;
  readonly edition: NdsEdition;
  readonly method: "ASD" | "LRFD";
  readonly section: MemberSection;
  readonly slenderness: { readonly strong: number; readonly weak: number | null };
  readonly kf: number;
  readonly combinations: readonly LoadCombination[];
  readonly cases: readonly BeamColumnCase[];
  readonly checks: readonly Check[];
  readonly open: readonly string[];
  readonly axialByCase: Readonly<Partial<Record<LoadCase, number>>>;
  readonly factors: Readonly<Record<string, number>>;
  readonly source: string;
}

/** What a pack's fastening breaks in 15.3.3 or 15.3.4. */
export function packFasteningProblems(f: z.output<typeof fasteningSchema>, plies: number, thicknessIn: number, depthIn: number): readonly string[] {
  const out: string[] = [];
  const D = f.kind === "nailed" ? f.nail_diameter_in : f.bolt_diameter_in;
  const within = (what: string, value: number, low: number, high: number) => { if (value < low - 1e-9 || value > high + 1e-9) out.push(`${what} is ${value} in.; it must be ${low.toFixed(2)} to ${high.toFixed(2)} in.`); };
  const nailed = f.kind === "nailed";
  within("End distance", f.end_distance_in, (nailed ? 15 : f.softwood ? 7 : 5) * D, (nailed ? 18 : f.softwood ? 8.4 : 6) * D);
  within("Spacing in a row", f.spacing_in, (nailed ? 20 : 4) * D, 6 * thicknessIn);
  within("Edge distance", f.edge_distance_in, (nailed ? 5 : 1.5) * D, (nailed ? 20 : 10) * D);
  if (f.rows > 1) {
    if (f.row_spacing_in === undefined) out.push("State the spacing between rows.");
    else within("Spacing between rows", f.row_spacing_in, (nailed ? 10 : 1.5) * D, (nailed ? 20 : 10) * D);
  }
  if (depthIn > 3 * thicknessIn && f.rows < 2) out.push(`Plies ${depthIn} in. deep and ${thicknessIn} in. thick need two or more rows.`);
  if (f.kind === "nailed") {
    const reach = (plies - 1) * thicknessIn + 0.75 * thicknessIn;
    if (f.nail_length_in < reach - 1e-9) out.push(`Nails are ${f.nail_length_in} in. long; they must go through every ply and three quarters of the last, ${reach.toFixed(2)} in.`);
    if (!f.alternate_faces) out.push("Adjacent nails must be driven from opposite faces.");
  } else if (!f.washers_and_tight) out.push("Bolts need a plate or washer at the head and nut, tightened until the plies touch.");
  return out;
}

export function woodBeamColumn(i: WoodBeamColumnParsed, edition: NdsEdition): { readonly ok: true; readonly result: WoodBeamColumnResult } | { readonly ok: false; readonly missing: readonly string[] } {
  const cite = ndsCiter(edition);
  // A timber takes CF = (12/d)^(1/9) on Fb past 12 in. deep (4.3.6.2) and none on Fc,
  // so it is carried as one sawn size with those factors.
  const timber = i.values.family === "timber" ? { ...i.values, t: i.thickness_in ?? 0, d: i.depth_in ?? 0 } : null;
  const values = i.values.family === "timber"
    ? { ...i.values, family: "sawn_lumber" as const, size_factors: { timber: { fb: timberBendingFactor(i.depth_in ?? 0), fc: 1 } } }
    : i.values;
  const section: MemberSection | string = timber
    ? { nominal: "timber", label: `${timber.t}x${timber.d} timber`, plies: 1, thicknessIn: timber.t, breadthIn: timber.t, depthIn: timber.d, areaIn2: timber.t * timber.d, sxIn3: (timber.t * timber.d ** 2) / 6, ixIn4: (timber.t * timber.d ** 3) / 12, syIn3: (timber.d * timber.t ** 2) / 6 }
    : sectionOf(values as Exclude<typeof i.values, { family: "timber" }>, i);
  if (typeof section === "string") return { ok: false, missing: [`values: ${section}`] };
  if (section.depthIn < section.thicknessIn) return { ok: false, missing: ["depth_in: give the larger dimension as depth_in"] };
  if (i.values.family === "sawn_lumber" && section.thicknessIn >= TIMBER_MIN_IN) return { ok: false, missing: ["values: 5 in. nominal and thicker is a timber with its own design values (Table 4D): state family \"timber\""] };
  const adj = adjustedValues(values as Exclude<typeof i.values, { family: "timber" }>, section, i, i.method);
  if (typeof adj === "string") return { ok: false, missing: [`values: ${adj}`] };
  const fcStarOf = adj.fcStar;
  if (!fcStarOf) return { ok: false, missing: [`values: set ${i.values.id} gives no ${i.values.family === "glulam" ? "Fc" : `size factor CF on Fc for ${section.nominal ?? "this size"}`}: state it, 1.0 where the table already includes it`] };

  const { breadthIn: b, thicknessIn: t, depthIn: d, plies, areaIn2: area } = section;
  if (i.net_area_in2 !== undefined && i.net_area_in2 > area + 1e-6) return { ok: false, missing: [`net_area_in2: ${i.net_area_in2} in² is more than the whole section, ${area.toFixed(2)} in²`] };
  const braced = i.weak_axis === "braced_by_sheathing";
  const builtUp = plies > 1 && !braced;
  if (builtUp && t < 1.5 - 1e-9) return { ok: false, missing: ["thickness_in: each ply of a built-up column is at least 1-1/2 in. thick (15.3.1)"] };
  if (builtUp && i.fastening) {
    const wrong = packFasteningProblems(i.fastening, plies, t, d);
    if (wrong.length > 0) return { ok: false, missing: wrong.map((m) => `fastening: ${m} (${i.fastening?.kind === "bolted" ? "15.3.4" : "15.3.3"})`) };
  }
  const kf = builtUp ? (i.fastening?.kind === "bolted" ? 0.75 : 0.6) : 1;
  const c = values.family === "sawn_lumber" ? 0.8 : 0.9;
  const strong = (i.ke * i.length_in) / d;
  const weakLe = i.weak_axis === "braced_by_sheathing" ? null : i.weak_axis.ke * i.weak_axis.unbraced_length_in;
  const weak = weakLe === null ? null : weakLe / b;
  const eminWeak = i.weak_axis_emin_psi !== undefined && i.values.family === "glulam" ? (adj.emin / i.values.ex_min_psi) * i.weak_axis_emin_psi : adj.emin;
  const fcE1 = columnEulerPsi(adj.emin, strong);
  const fcE2 = weak === null ? Number.POSITIVE_INFINITY : columnEulerPsi(eminWeak, weak);
  const single = weakLe === null ? Number.POSITIVE_INFINITY : columnEulerPsi(eminWeak, weakLe / t);
  const cpOf = (star: number) => {
    const both = Math.min(columnStabilityFactor(fcE1, star, c), weak === null ? 1 : kf * columnStabilityFactor(fcE2, star, c));
    // 15.3.2.2: never less than the plies acting alone.
    return builtUp ? Math.max(both, Math.min(columnStabilityFactor(fcE1, star, c), columnStabilityFactor(single, star, c))) : both;
  };

  const unbraced = i.compression_edge === undefined || i.compression_edge === "continuously_braced" ? null : i.compression_edge.unbraced_length_in;
  const rb = unbraced === null || d <= t ? 0 : Math.sqrt((effectiveLength(unbraced, d, "other") * d) / t ** 2);
  // Lateral buckling is out of plane, so glulam takes its weak-axis Emin here (Ey,min).
  const fbE = rb === 0 ? Number.POSITIVE_INFINITY : (1.2 * eminWeak) / rb ** 2;
  const cv = i.values.family === "glulam" ? Math.min(1, ((21 / (i.length_in / 12)) * (12 / d) * (5.125 / Math.min(b, 10.75))) ** (1 / (i.values.southern_pine ? 20 : 10))) : adj.factors.cv ?? 1;

  const sum = (rows: readonly { readonly case: LoadCase; readonly value: number }[]) => {
    const out: Partial<Record<LoadCase, number>> = {};
    for (const r of rows) out[r.case] = (out[r.case] ?? 0) + r.value;
    return out;
  };
  const axialAt = (rows: typeof i.axial) => sum(rows.map((l) => ({ case: l.case, value: l.lb })));
  const axialByCase = axialAt(i.axial);
  const windows = [axialByCase, ...(i.axial_windows ?? []).map(axialAt)];
  const sideByCase = sum(i.side_load.map((l) => ({ case: l.case, value: l.plf })));
  const weakByCase = sum(i.weak_side_load.map((l) => ({ case: l.case, value: l.plf })));
  const present = [...new Set([...windows.flatMap((w) => Object.keys(w) as LoadCase[]), ...(Object.keys(sideByCase) as LoadCase[]), ...(Object.keys(weakByCase) as LoadCase[])])];
  const combinations = loadCombinations({ method: i.method, edition: i.asce7.edition, present });

  const open: string[] = [];
  const L = i.length_in;
  const netArea = i.net_area_in2 ?? area;
  const bucklingArea = i.net_section_location === "outside_critical" ? area : netArea;
  const negative = adj.fbNeg;
  const check = (k: LoadCombination, axialLb: number): BeamColumnCase => {
    const w = combine(k.factors, sideByCase) / 12;
    const momentLbIn = Math.abs((w * L ** 2) / 8);
    const wWeak = combine(k.factors, weakByCase) / 12;
    // Both shears peak at the middle of the section, so they add as vectors.
    const shearLb = Math.abs((Math.hypot(w, wWeak) * L) / 2);
    const weakSide = Math.abs((wWeak * L ** 2) / 8) / section.syIn3;
    // The stated weak-axis Fb already carries its size and flat use factors.
    const reference = i.values.family === "glulam" ? i.values.fbx_pos_psi : i.values.fb_psi;
    const fb2Allow = i.weak_axis_fb_psi === undefined ? Number.NaN : (i.weak_axis_fb_psi * adj.fbPos(k)) / (reference * (adj.factors.cfFb ?? 1) * Math.max(adj.factors.cv ?? 1, 1));
    const star = fcStarOf(k);
    const cp = cpOf(star);
    const fcAllow = star * cp;
    const fbStar = Math.min(adj.fbPos(k), negative ? negative(k) : adj.fbPos(k));
    const cl = beamStabilityFactor(fbE, fbStar);
    const fb1Allow = fbStar * Math.min(rb === 0 ? 1 : cl, cv, 1);
    const side = momentLbIn / section.sxIn3;
    if (axialLb < 0) {
      const ft = -axialLb / netArea;
      const weak = weakSide + (-axialLb * i.eccentricity_in.weak) / section.syIn3;
      const fb1 = side + (-axialLb * i.eccentricity_in.strong) / section.sxIn3;
      const ftAllow = i.ft_psi === undefined ? Number.NaN : adj.ft(k, i.ft_psi, i.cm_ft);
      // Fb* takes every factor but CL, Fb** every factor but CV. fbStar holds a CV over 1.0 and no smaller one.
      const tensionSide = fbStar * Math.min(cv, 1);
      const compressionSide = (fbStar / Math.max(cv, 1)) * (rb === 0 ? 1 : beamStabilityFactor(fbE, fbStar / Math.max(cv, 1)));
      const roll = 1 - (fb1 / fbE) ** 2;
      const weakShare = weak === 0 ? 0 : roll <= 0 ? 1 + (fb1 / fbE) ** 2 : weak / (fb2Allow * roll);
      const interaction = ft / ftAllow + fb1 / tensionSide + (weak > 0 ? weak / fb2Allow : 0);
      return { name: k.name, clause: k.clause, axialLb, momentLbIn, fc: -ft, fcAllow: -ftAllow, cp: 1, fb1, fb1Allow, fb2: weak, interaction, stability: Math.max(0, (fb1 - ft) / compressionSide) + weakShare, shearLb };
    }
    const fc = axialLb / bucklingArea;
    const ecc1 = (fc * 6 * i.eccentricity_in.strong) / d;
    const ecc2 = (fc * 6 * i.eccentricity_in.weak) / t;
    const fb1 = side + ecc1;
    const { interaction, stability } = compressionInteraction({
      axialRatio: fc / fcAllow, eulerX: fc / fcE1, eulerY: fc / (fcE2 * kf), fbE,
      bendingX: side, bendingY: weakSide, eccentricX: ecc1, eccentricY: ecc2,
      allowableX: fb1Allow, allowableY: fb2Allow,
    });
    return { name: k.name, clause: k.clause, axialLb, momentLbIn, fc, fcAllow, cp, fb1, fb1Allow, fb2: weakSide + ecc2,
      interaction: interaction ?? 1 + Math.max(fc / fcE1, stability), stability, shearLb };
  };
  // Combine the loads in each physical stud-width window first. Highest
  // compression governs buckling, highest tension governs net stress, and
  // least tension can govern compression-edge stability under bending.
  const cases = combinations.flatMap((k) => {
    let push = -Infinity, pull = Infinity, lightPull = -Infinity;
    for (const loads of windows) {
      const force = combine(k.factors, loads);
      if (force >= 0) push = Math.max(push, force);
      else {
        pull = Math.min(pull, force);
        lightPull = Math.max(lightPull, force);
      }
    }
    const demands = new Set([push, pull, lightPull]);
    return [...demands].filter(Number.isFinite).map((force) => check(k, force));
  });

  const psi = (v: number) => measure(v, "psi", 0);
  const checks: Check[] = [];
  const worst = (rows: readonly BeamColumnCase[], of: (r: BeamColumnCase) => number) => rows.reduce<BeamColumnCase | null>((a, r) => (!a || of(r) > of(a) ? r : a), null);
  const byName = new Map(combinations.map((k) => [k.name, k] as const));
  const pushed = cases.filter((r) => r.axialLb >= 0);
  const pulled = cases.filter((r) => r.axialLb < 0);
  const comp = worst(pushed, (r) => r.fc / r.fcAllow);
  if (comp) checks.push({ key: "compression", label: "Compression parallel to grain", utilisation: comp.fc / comp.fcAllow, cite: [cite("3.6.3", "compression stress"), builtUp ? cite("15.3.2", "column stability of a built-up column") : cite("3.7.1", "column stability factor CP")], ...say((w) => w`fc ${psi(comp.fc)} psi vs Fc' ${psi(comp.fcAllow)} psi${bucklingArea < area ? " on the net section" : ""} (${comp.name}, CP ${comp.cp.toFixed(3)}${builtUp ? `, Kf ${kf}` : ""})`) });
  if (netArea < area) {
    // The local Fc* check applies even outside the part most susceptible to buckling.
    const net = worst(pushed, (r) => { const k = byName.get(r.name); return k ? r.axialLb / fcStarOf(k) : 0; });
    const k = net && byName.get(net.name);
    if (net && k && net.axialLb > 0) checks.push({ key: "compression_net", label: "Compression on the net section", utilisation: net.axialLb / netArea / fcStarOf(k), cite: [cite("3.6.3", "compression on the net section where it is reduced")], ...say((w) => w`${psi(net.axialLb / netArea)} psi vs Fc* ${psi(fcStarOf(k))} psi (${net.name})`) });
  }
  const bends = cases.some((r) => r.fb1 > 1e-9 || r.fb2 > 1e-9) || i.eccentricity_in.weak > 0;
  const eccentric = i.eccentricity_in.strong > 0 || i.eccentricity_in.weak > 0;
  if (bends) {
    const both = worst(pushed, (r) => r.interaction);
    if (both) checks.push({ key: "combined", label: "Bending with compression", utilisation: both.interaction, cite: [cite("3.9.2", "bending and axial compression"), ...(eccentric || i.weak_side_load.length > 0 ? [cite("15.4.1", "side loads with eccentricity")] : [])], ...say((w) => w`fc ${psi(both.fc)} of ${psi(both.fcAllow)} psi with fb ${psi(both.fb1)} of ${psi(both.fb1Allow)} psi, magnified (${both.name})`) });
    const stab = worst(pushed, (r) => r.stability);
    if (stab && stab.stability > 0) checks.push({ key: "combined_stability", label: "Weak-axis buckling with bending", utilisation: stab.stability, cite: [cite("3.9.2", "second condition on bending and compression")], ...say(() => `${stab.stability.toFixed(3)} vs 1.0 (${stab.name})`) });
  }
  if (pulled.length > 0) {
    if (i.ft_psi === undefined) open.push(`${Math.round(-Math.min(...pulled.map((r) => r.axialLb)))} lb of net tension under ${pulled.reduce((a, r) => (r.axialLb < a.axialLb ? r : a)).name}: state ft_psi, and design the tie at each end.`);
    else {
      const ten = worst(pulled, (r) => r.interaction);
      if (ten) checks.push({ key: "tension", label: bends ? "Bending with tension" : "Tension parallel to grain", utilisation: ten.interaction, cite: [cite("3.8.1", "tension on the net section"), cite("3.9.1", "bending and axial tension")], ...say((w) => w`ft ${psi(-ten.fc)} of ${psi(-ten.fcAllow)} psi with fb ${psi(ten.fb1)} psi (${ten.name})`) });
      const edge = worst(pulled, (r) => r.stability);
      if (edge && edge.stability > 0) checks.push({ key: "tension_edge", label: "Compression edge under bending with tension", utilisation: edge.stability, cite: [cite("3.9.1", "bending and axial tension")], ...say(() => `${edge.stability.toFixed(3)} vs 1.0 (${edge.name})`) });
    }
  }
  const slender = Math.max(strong, weak ?? 0);
  checks.push({ key: "slenderness", label: "Column slenderness", utilisation: slender / 50, cite: [cite("3.7.1.4", "le/d at most 50")], ...say(() => `le/d ${slender.toFixed(1)} vs 50 (${weak !== null && weak > strong ? "weak axis" : "strong axis"})`) });
  if (rb > 0 && bends) checks.push({ key: "beam_slenderness", label: "Slenderness in bending", utilisation: rb / 50, cite: [cite("3.3.3.7", "slenderness ratio at most 50")], ...say(() => `RB ${rb.toFixed(1)} vs 50`) });
  const shear = worst(cases, (r) => { const k = byName.get(r.name); return k ? r.shearLb / adj.fv(k) : 0; });
  const shearCombo = shear && byName.get(shear.name);
  if (shear && shearCombo && shear.shearLb > 0) {
    const limit = adj.fv(shearCombo);
    checks.push({ key: "shear", label: "Shear from the side load", utilisation: (1.5 * shear.shearLb) / area / limit, cite: [cite("3.4.2", "shear strength of a rectangular member")], ...say((w) => w`fv ${psi((1.5 * shear.shearLb) / area)} psi vs Fv' ${psi(limit)} psi (${shear.name})`) });
  }
  const most = worst(pushed, (r) => r.axialLb);
  if (most && most.axialLb > 0) {
    for (const end of ["top", "bottom"] as const) {
      const on = i.bears_on[end];
      if (on === "designed_elsewhere") continue;
      const [along, across] = on.bearing_plate ? [on.bearing_plate.along_in, on.bearing_plate.across_in] : [b, d];
      const limit = on.fc_perp_psi * (i.method === "LRFD" ? 1.67 * 0.9 : 1) * (adj.factors.ctStrength ?? 1) * bearingAreaFactor(along, on.clear_of_end);
      const stress = most.axialLb / (along * across);
      checks.push({ key: `bearing_${end}`, label: `Bearing at the ${end}`, utilisation: stress / limit, cite: [cite("3.10.2", "bearing perpendicular to grain"), cite("3.10.4", "bearing area factor")], ...say((w) => w`${psi(stress)} psi vs ${psi(limit)} psi (${most.name}; ${on.source})`) });
    }
    const grain = worst(pushed, (r) => { const k = byName.get(r.name); return k ? r.fc / fcStarOf(k) : 0; });
    const k = grain && byName.get(grain.name);
    if (grain && k && grain.fc > 0.75 * fcStarOf(k)) open.push("End-grain bearing is over three quarters of Fc*: it needs a metal plate or strap at each end that spreads the load (3.10.1.3).");
  }
  if (i.side_deflection && i.side_load.length > 0) {
    const sd = i.side_deflection;
    const w = Math.max(...(Object.entries(sideByCase) as [LoadCase, number][]).map(([key, v]) => Math.abs(v) * (key === "W" || key === "Wu" ? sd.wind_share : 1))) / 12;
    const y = (5 * w * L ** 4) / (384 * adj.e * section.ixIn4);
    checks.push({ key: "side_deflection", label: "Bow under the side load", utilisation: y / (L / sd.limit), cite: [cite("3.5.1", "deflection by engineering mechanics")], ...say((q) => q`${measure(y, "in", 3)} in. vs stated L/${sd.limit} = ${measure(L / sd.limit, "in", 3)} in.`) });
  } else if (i.side_load.some((l) => l.plf !== 0)) open.push("The bow under the side load isn't checked: state side_deflection with the limit the wall finish needs.");

  return { ok: true, result: { mark: i.mark ?? "Column", edition, method: i.method, section, slenderness: { strong, weak }, kf, combinations, cases, checks, open, axialByCase, factors: { ...adj.factors, c }, source: memberSourceLine(values as Exclude<typeof i.values, { family: "timber" }>) } };
}
