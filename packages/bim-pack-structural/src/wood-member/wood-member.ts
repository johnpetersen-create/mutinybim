// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { CalcOutput } from "@permitzip/bim-pack/runtime";
import type { Check } from "../aci-concrete";
import { measure, say } from "../calc-words";
import { beamStabilityFactor, effectiveLength } from "../wood-beam";
import { ndsCiter, type NdsEdition } from "../wood-design/nds-cite";
import { ndsBasisSchema } from "../wood-design/nds-edition";
import { bearingAreaFactor } from "../wood-design/stud-design";
import { analyseBeam, BeamAnalysisError, largestBetween, type BeamLoad, type BeamResponse } from "./beam-analysis";
import { ASCE7_EDITIONS, LOAD_CASES, loadCombinations, type LoadCase, type LoadCombination } from "./load-combinations";
import { adjustedValues, memberSourceLine, memberValueSetSchema, sectionOf, serviceProblems, serviceShape, type AdjustedValues, type MemberSection } from "./member-material";

/**
 * `struct.wood_member`: a horizontal wood bending member on any number of
 * supports, with overhangs, under signed load cases, by the NDS, allowable
 * stress design or LRFD.
 *
 * Each load belongs to a case. Every ASCE 7 basic combination of the cases
 * present is tried, with floor and roof live load on or off each span and
 * snow full or half on each, whichever is worst at the section being checked:
 * that covers the loaded-span patterns of ASCE 7 4.3.3 and 7.5 and is never
 * less than them. Bending is checked with the bottom in tension and with the
 * top in tension, each with the edge that is then in compression: a roof
 * deck that holds the top edge does nothing for the bottom edge over a
 * support. Supports are checked for bearing and for net uplift.
 *
 * Inches, pounds and psi inside. What can't be checked is refused or listed,
 * never given a number.
 */

export const WOOD_MEMBER_CALC_ID = "struct.wood_member";
export const WOOD_MEMBER_VERSION = "1.3.0";

type Citation = CalcOutput<unknown>["values"][number]["cite"][number];

const needed = (what: string) => ({ error: `State ${what}` });
const feet = (what: string) => z.number(needed(what)).finite().min(0).max(200);
const caseSchema = z.enum(LOAD_CASES, { error: `Name the load case: ${LOAD_CASES.join(", ")}` });
const label = z.string().trim().min(1).max(120).optional();

const reaction = z.number().finite().min(-1_000_000).max(1_000_000);
const loadSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("line"), case: caseSchema, label,
    /** Absent: from the member's start, or to its end. */
    from_ft: feet("where the load starts").optional(), to_ft: feet("where the load ends").optional(),
    /** Down is positive: a load that lifts is negative. */
    plf: z.number(needed("the line load in plf, down positive")).finite().min(-100_000).max(100_000),
    /** A sloping load: its value at the far end. */
    end_plf: z.number().finite().min(-100_000).max(100_000).optional(),
  }),
  z.strictObject({
    kind: z.literal("point"), case: caseSchema, label, at_ft: feet("where the load sits"),
    lb: z.number(needed("the point load in pounds, down positive")).finite().min(-1_000_000).max(1_000_000),
    /** Signed limits from a member bearing here. lb remains the all-spans reaction. */
    reaction_range_lb: z.tuple([reaction, reaction]).optional(),
  }),
], { error: "State the load's kind: line or point" });

const supportSchema = z.strictObject({
  at_ft: feet("where the support is, in feet from the member's start"),
  name: z.string().trim().min(1).max(80).optional(),
  bearing_length_in: z.number(needed("the bearing length along the member, in inches")).finite().positive().max(48),
  /** Absent: the member's full breadth. */
  bearing_width_in: z.number().finite().positive().max(144).optional(),
  /** Spring stiffness of a support that gives (a beam, a long post). Absent: rigid. */
  stiffness_lb_in: z.number().finite().positive().max(1e9).optional(),
  /** What holds the member down here, when something does: the connection and where it is designed. */
  hold_down: z.string().trim().min(3).max(200).optional(),
  /** Web stiffeners in an I-joist at this support. */
  web_stiffeners: z.boolean().optional(),
});

const edge = (which: string) => z.union([
  z.literal("continuously_braced"),
  z.literal("at_supports"),
  z.strictObject({ unbraced_length_ft: z.number().finite().positive().max(200) }),
], needed(`how the ${which} edge is held against moving sideways: "continuously_braced", "at_supports" or { unbraced_length_ft }`));

export const woodMemberInputSchema = z.strictObject({
  mark: z.string().trim().min(1).max(80).optional(),
  nds: ndsBasisSchema,
  method: z.enum(["ASD", "LRFD"], needed("the design method: ASD or LRFD")),
  /** The ASCE 7 edition the loads were worked out to, with its source: the project's Code of Record. */
  asce7: z.strictObject({ edition: z.enum(ASCE7_EDITIONS, needed("the ASCE 7 edition the loads are worked out to: 2016 or 2022")), source_reference: z.string(needed("where the project's ASCE 7 edition comes from")).trim().min(3).max(300) }, needed("asce7: { edition, source_reference }")),
  length_ft: z.number(needed("the member's whole length, in feet, overhangs included")).finite().positive().max(200),
  supports: z.array(supportSchema).min(2, "A member needs at least two supports").max(12),
  values: memberValueSetSchema,
  nominal: z.string().trim().max(20).optional(),
  thickness_in: z.number().finite().min(0.75).max(24).optional(),
  depth_in: z.number().finite().min(1.5).max(60).optional(),
  plies: z.number().int().min(1).max(6).default(1),
  /** Two or more plies: true counts their full width against buckling, false one ply. */
  plies_buckle_as_one: z.boolean().default(false),
  loads: z.array(loadSchema).min(1, "Give the member some load").max(200),
  load_source: z.string(needed("where the loads come from")).trim().min(3).max(300),
  /** The member's own weight: already in the loads, or worked out here. */
  self_weight: z.union([z.literal("in_loads"), z.strictObject({ plf: z.number().finite().positive().max(2_000) }), z.strictObject({ density_pcf: z.number().finite().min(20).max(80) })], needed("the member's own weight: \"in_loads\", { plf } or { density_pcf }")),
  /** False only when the engineer has a reason not to load spans one at a time. */
  pattern_live_load: z.boolean().default(true),
  storage_live_load: z.boolean().default(false),
  top_edge: edge("top"),
  bottom_edge: edge("bottom").optional(),
  /** Glulam's Ey,min. Needed where an edge in compression is held only at intervals: the beam buckles about its weak axis. */
  weak_axis_emin_psi: z.number().finite().min(100_000).max(2_000_000).optional(),
  ...serviceShape,
  /** Leave out load within one depth of a support, as the NDS permits when the member bears on one face and is loaded on the other. */
  shear_near_supports: z.enum(["counted", "left_out"]).default("counted"),
  /** Depth cut from the bottom at an end that bears on a support, in inches. */
  notch_at_start_in: z.number().finite().positive().max(24).optional(),
  notch_at_end_in: z.number().finite().positive().max(24).optional(),
  live_deflection_limit: z.number(needed("the deflection limit for live, roof live or snow load alone: 360 for L/360")).finite().min(60).max(2000),
  total_deflection_limit: z.number(needed("the total deflection limit: 240 for L/240")).finite().min(60).max(2000),
  /** For an overhang, the length the limit divides: its own, or twice it. */
  overhang_length_counts: z.enum(["once", "twice"]).optional(),
  creep_factor: z.number().finite().min(1).max(4).optional(),
  /** Share of the live load that stays on for years (storage, books, a tub), 0 to 1. It creeps with the dead load. Absent: none, except that a storage load asks. */
  sustained_live_fraction: z.number().finite().min(0).max(1).optional(),
}).superRefine((v, ctx) => {
  const bad = (path: readonly (string | number)[], message: string) => ctx.addIssue({ code: "custom", path: [...path], message });
  const at = v.supports.map((s) => s.at_ft);
  at.forEach((x, k) => {
    if (x > v.length_ft + 1e-9) bad(["supports", k, "at_ft"], "This support is past the end of the member");
    if (k > 0 && x - (at[k - 1] ?? 0) < 0.25) bad(["supports", k, "at_ft"], "Give the supports in order along the member, at least 3 in. apart");
  });
  v.loads.forEach((l, k) => {
    const [a, b] = l.kind === "line" ? [l.from_ft ?? 0, l.to_ft ?? v.length_ft] : [l.at_ft, l.at_ft];
    if (l.kind === "point" && l.reaction_range_lb) {
      const [low, high] = l.reaction_range_lb;
      if (l.case !== "L" && l.case !== "Lr" && l.case !== "S") bad(["loads", k, "reaction_range_lb"], "Only live, roof live and snow can have patterned reactions");
      if (low > l.lb || l.lb > high) bad(["loads", k, "reaction_range_lb"], "The reaction range must contain the all-spans load");
    }
    if (b > v.length_ft + 1e-9) bad(["loads", k], "This load is past the end of the member");
    if (l.kind === "line" && !(b > a)) bad(["loads", k, "to_ft"], "The load ends before it starts");
  });
  const overhangs = (at[0] ?? 0) > 1e-9 || (at[at.length - 1] ?? 0) < v.length_ft - 1e-9;
  if (overhangs && v.overhang_length_counts === undefined) bad(["overhang_length_counts"], "State whether an overhang's deflection limit divides its length once or twice (the building code's table says)");
  for (const p of serviceProblems(v, v.values.family, ["cm_fb", "cm_fv", "cm_fc_perp", "cm_e"])) bad([p.path], p.message);
  if (v.sustained_live_fraction && !v.loads.some((l) => l.case === "L")) bad(["sustained_live_fraction"], "There is no live load L for a share of it to be sustained");
  if (v.plies === 1 && v.plies_buckle_as_one) bad(["plies_buckle_as_one"], "This applies only to two or more plies");
  if (v.plies > 1 && v.values.family === "glulam") bad(["plies"], "Glulam is one piece: state one ply");
  if (v.values.family === "i_joist") {
    if (v.plies > 1) bad(["plies"], "A doubled I-joist needs its maker's web fillers and fastening: this checks one joist");
    if (v.method === "LRFD") bad(["method"], "An I-joist's LRFD conversion factors are its maker's: design it by ASD here");
    if (v.top_edge !== "continuously_braced") bad(["top_edge"], "An I-joist's compression flange must be held along its whole length: an unbraced one is designed as a column from flange properties this calc does not take (7.3.5.3)");
    if (v.notch_at_start_in !== undefined || v.notch_at_end_in !== undefined) bad(["notch_at_start_in"], "An I-joist flange is never notched (7.4.4)");
    if (v.shear_near_supports === "left_out") bad(["shear_near_supports"], "An I-joist takes no relief for load near a support (7.4.7)");
    if (typeof v.self_weight === "object" && "density_pcf" in v.self_weight) bad(["self_weight"], "State an I-joist's weight in plf");
    const other = (stated: number | undefined, made: number) => stated !== undefined && Math.abs(stated - made) > 0.02;
    if (v.nominal !== undefined || other(v.thickness_in, v.values.flange_width_in) || other(v.depth_in, v.values.depth_in)) bad(["depth_in"], `An I-joist's size is the product's, ${v.values.flange_width_in} x ${v.values.depth_in} in.: the size given is another one`);
    if (v.sustained_temperature_f > 100) bad(["sustained_temperature_f"], "An I-joist held over 100 °F needs its maker's values");
  }
});
export type WoodMemberInput = z.input<typeof woodMemberInputSchema>;
export type WoodMemberParsed = z.output<typeof woodMemberInputSchema>;

/** A worst value: where, under what, and which spans carry the patterned load. */
export interface MemberExtreme {
  readonly value: number;
  readonly xFt: number;
  readonly combination: string;
  readonly clause: string;
  /** "L on spans 1, 3": which spans the patterned loads are on. Empty when nothing is patterned. */
  readonly pattern: string;
  readonly limit: number;
  readonly utilisation: number;
}

export interface MemberSpanResult {
  readonly name: string;
  readonly overhang: boolean;
  readonly fromFt: number;
  readonly toFt: number;
  /** lb·in, bottom in tension. */
  readonly positive: MemberExtreme | null;
  /** lb·in, top in tension; its size, not its sign. */
  readonly negative: MemberExtreme | null;
  readonly shear: MemberExtreme;
  readonly liveDeflection: MemberExtreme;
  readonly totalDeflection: MemberExtreme;
}

export interface MemberSupportResult {
  readonly name: string;
  readonly atFt: number;
  /** Largest reaction up on the member (down on the support), lb. */
  readonly down: MemberExtreme;
  /** Net uplift, lb, as a positive number; null when the support is never pulled. */
  readonly uplift: { readonly lb: number; readonly combination: string; readonly pattern: string } | null;
  readonly holdDown: string | null;
  /** Unfactored reaction from each case, all of it acting, signed. */
  readonly byCase: Readonly<Partial<Record<LoadCase, number>>>;
}

export interface WoodMemberResult {
  readonly mark: string;
  readonly edition: NdsEdition;
  readonly method: "ASD" | "LRFD";
  readonly section: MemberSection | null;
  readonly sizeLabel: string;
  readonly selfWeightPlf: number;
  readonly combinations: readonly LoadCombination[];
  readonly spans: readonly MemberSpanResult[];
  readonly supports: readonly MemberSupportResult[];
  readonly checks: readonly Check[];
  /** What stops the design being finished: uplift nothing holds, a value nobody stated. */
  readonly open: readonly string[];
  /** Largest vertical imbalance of any case, lb. */
  readonly residualLb: number;
  readonly factors: Readonly<Record<string, number>>;
  readonly source: string;
  /** Moment and shear envelopes for drawing: feet, lb·ft, lb. */
  readonly envelope: readonly { readonly xFt: number; readonly mMax: number; readonly mMin: number; readonly vMax: number; readonly vMin: number }[];
}

interface Unit {
  readonly case: LoadCase;
  /** The span it loads, when its case is patterned. */
  readonly span: number | null;
  /** Share of it that may be absent: 1 for live load, a half for snow. */
  readonly optional: number;
  readonly loads: readonly BeamLoad[];
  readonly response: BeamResponse;
  /** Fraction of a reaction increment present with every upstream span loaded. */
  readonly fullShare?: number;
}
type Active = readonly (readonly [number, Unit])[];

const PATTERNED: Readonly<Partial<Record<LoadCase, number>>> = { L: 1, Lr: 1, S: 0.5 };
const RB_MAX = 50;

/** Design a member from parsed inputs, or the reasons it can't be. */
export function woodMember(i: WoodMemberParsed, edition: NdsEdition): { readonly ok: true; readonly result: WoodMemberResult } | { readonly ok: false; readonly missing: readonly string[] } {
  const cite = ndsCiter(edition);
  const L = i.length_ft * 12;
  const joist = i.values.family === "i_joist" ? i.values : null;
  let section: MemberSection | null = null;
  let adj: AdjustedValues | null = null;
  if (i.values.family !== "i_joist") {
    const s = sectionOf(i.values, i);
    if (typeof s === "string") return { ok: false, missing: [`values: ${s}`] };
    if (s.depthIn < s.thicknessIn) return { ok: false, missing: ["depth_in: this design is for loads on the narrow face. A member laid flat needs the flat use factor"] };
    if (i.values.family === "sawn_lumber" && s.thicknessIn >= 4.5) return { ok: false, missing: ["values: timbers 5 in. nominal and thicker use struct.wood_beam"] };
    const a = adjustedValues(i.values, s, i, i.method);
    if (typeof a === "string") return { ok: false, missing: [`values: ${a}`] };
    section = s;
    adj = a;
  }
  const depth = joist ? joist.depth_in : section?.depthIn ?? 0;
  const breadth = joist ? joist.flange_width_in : section?.breadthIn ?? 0;
  const ei = joist ? joist.ei_lb_in2 : (adj?.e ?? 0) * (section?.ixIn4 ?? 0);

  const supports = i.supports.map((s) => ({ ...s, x: Math.min(L, s.at_ft * 12) }));
  const names = supports.map((s, k) => s.name ?? `Support ${k + 1}`);
  const xs = supports.map((s) => s.x);
  const spans: { from: number; to: number; overhang: boolean; name: string }[] = [];
  const first = xs[0] ?? 0;
  const last = xs[xs.length - 1] ?? L;
  if (first > 1e-6) spans.push({ from: 0, to: first, overhang: true, name: "Start overhang" });
  xs.slice(1).forEach((x, k) => spans.push({ from: xs[k] ?? 0, to: x, overhang: false, name: xs.length === 2 ? "Span" : `Span ${k + 1}` }));
  if (last < L - 1e-6) spans.push({ from: last, to: L, overhang: true, name: "End overhang" });
  const spanOf = (x: number) => { const k = spans.findIndex((s) => x <= s.to + 1e-6); return k < 0 ? spans.length - 1 : k; };

  const selfWeightPlf = i.self_weight === "in_loads" ? 0 : "plf" in i.self_weight ? i.self_weight.plf : (i.self_weight.density_pcf * (section?.areaIn2 ?? 0)) / 144;
  const sets = new Map<string, { case: LoadCase; span: number | null; optional: number; loads: BeamLoad[]; fullShare?: number }>();
  const increments = new Map<string, { case: LoadCase; atIn: number; full: number; range: number }>();
  const put = (c: LoadCase, span: number | null, l: BeamLoad) => {
    const key = `${c}:${span ?? "all"}`;
    const s = sets.get(key) ?? { case: c, span, optional: span === null ? 0 : PATTERNED[c] ?? 0, loads: [] };
    s.loads.push(l);
    sets.set(key, s);
  };
  if (selfWeightPlf > 0) put("D", null, { kind: "line", fromIn: 0, toIn: L, startPli: selfWeightPlf / 12, endPli: selfWeightPlf / 12 });
  for (const l of i.loads) {
    const patterned = i.pattern_live_load && PATTERNED[l.case] !== undefined;
    if (l.kind === "point") {
      const atIn = Math.min(L, l.at_ft * 12);
      if (patterned && l.reaction_range_lb) {
        // A bearing above can lift while another on this very same span
        // pushes down. Start at the lower bound and let each influence
        // choose the entire increment or none. The transfer already
        // computed partial snow, so don't halve the increment again.
        const [lo, hi] = l.reaction_range_lb;
        if (lo !== 0) put(l.case, null, { kind: "point", atIn, lb: lo });
        if (hi > lo) {
          const key = `reaction:${l.case}:${atIn}`;
          const row = increments.get(key) ?? { case: l.case, atIn, full: 0, range: 0 };
          row.full += l.lb - lo;
          row.range += hi - lo;
          increments.set(key, row);
        }
      } else if (l.lb !== 0) put(l.case, patterned ? spanOf(atIn) : null, { kind: "point", atIn, lb: l.lb });
      continue;
    }
    const [a, b] = [(l.from_ft ?? 0) * 12, Math.min(L, (l.to_ft ?? i.length_ft) * 12)];
    const [wa, wb] = [l.plf / 12, (l.end_plf ?? l.plf) / 12];
    if (wa === 0 && wb === 0) continue;
    const w = (x: number) => wa + ((wb - wa) * (x - a)) / (b - a);
    if (!patterned) { put(l.case, null, { kind: "line", fromIn: a, toIn: b, startPli: wa, endPli: wb }); continue; }
    spans.forEach((s, k) => {
      const [p, q] = [Math.max(a, s.from), Math.min(b, s.to)];
      if (q - p > 1e-6) put(l.case, k, { kind: "line", fromIn: p, toIn: q, startPli: w(p), endPli: w(q) });
    });
  }
  // Loads at the same station have the same unit response. Keep the fraction
  // needed for all-span reporting apart from the bounds used for design.
  for (const [key, row] of increments) {
    sets.set(key, { case: row.case, span: null, optional: 1, fullShare: row.full / row.range, loads: [{ kind: "point", atIn: row.atIn, lb: row.range }] });
  }
  if (sets.size === 0) return { ok: false, missing: ["loads: give the member some load"] };
  const setList = [...sets.values()];
  let units: Unit[];
  try {
    const responses = analyseBeam({ lengthIn: L, ei, ...(joist ? { ga: joist.shear_stiffness_lb / 8 } : {}), supports: supports.map((s) => ({ atIn: s.x, ...(s.stiffness_lb_in !== undefined ? { stiffness: s.stiffness_lb_in } : {}) })) }, setList.map((s) => s.loads));
    units = setList.map((s, k) => ({ ...s, response: responses[k] as BeamResponse }));
  } catch (e) {
    if (e instanceof BeamAnalysisError) return { ok: false, missing: [`supports: ${e.message}`] };
    throw e;
  }

  const present = [...new Set(units.map((u) => u.case))];
  const combinations = loadCombinations({ method: i.method, edition: i.asce7.edition, present, storageLive: i.storage_live_load });

  /** The worst of a linear effect under one combination, in one direction, with the patterned loads placed for it. */
  const worstOf = (factors: LoadCombination["factors"], effect: (u: Unit) => number, sign: 1 | -1, fixedLive = 0): { value: number; active: Active } => {
    let value = 0;
    const active: [number, Unit][] = [];
    for (const u of units) {
      const f = factors[u.case];
      if (!f) continue;
      const response = effect(u);
      // Only the transient load can be patterned. A sustained reaction from above
      // acts at its signed all-spans value, which can lie between its extremes.
      const fixed = u.case === "L" ? fixedLive : 0;
      const share = sign * f * response >= 0 ? 1 : 1 - u.optional;
      const factor = fixed * (u.fullShare ?? 1) + (f - fixed) * share;
      if (factor === 0) continue;
      value += factor * response;
      active.push([factor, u]);
    }
    return { value, active };
  };
  const patternWords = (active: Active): string => {
    const by = new Map<LoadCase, number[]>();
    for (const [f, u] of active) {
      if (u.span === null || spans.length < 2) continue;
      const full = units.some((x) => x.case === u.case && active.some(([g, y]) => y === x && Math.abs(g) > Math.abs(f) + 1e-9));
      if (!full) by.set(u.case, [...(by.get(u.case) ?? []), u.span]);
    }
    return [...by].flatMap(([c, ks]) => {
      const all = units.filter((u) => u.case === c).length;
      return ks.length === all ? [] : [`${c}${c === "S" ? " full" : ""} on ${ks.map((k) => (spans[k]?.name ?? "").toLowerCase()).join(", ")}`];
    }).join("; ");
  };

  /** Shear of a unit at x with load near the supports left out where the engineer says so. */
  const zones = i.shear_near_supports === "left_out" ? supports.flatMap((s) => ([-1, 1] as const).flatMap((side) => {
    const face = s.x + side * (s.bearing_length_in / 2);
    const out = face + side * depth;
    const span = spans.find((p) => out > p.from + 1e-6 && out < p.to - 1e-6 && (side === 1 ? Math.abs(p.from - s.x) < 1e-6 : Math.abs(p.to - s.x) < 1e-6));
    return span ? [{ side, face, out, lo: Math.min(s.x, out), hi: Math.max(s.x, out) }] : [];
  })) : [];
  const shearOf = (u: Unit, x: number, side: -1 | 1): number => {
    const z0 = zones.find((q) => x >= q.lo - 1e-6 && x <= q.hi + 1e-6 && (x > q.lo + 1e-6 || side === 1) && (x < q.hi - 1e-6 || side === -1));
    if (!z0) return u.response.at(x, side).v;
    const kept = u.loads.reduce((sum, l) => (l.kind === "point" && (l.atIn - z0.face) * z0.side >= 0 && (z0.out - l.atIn) * z0.side > 1e-6 ? sum + (l.lb * Math.abs(l.atIn - z0.face)) / depth : sum), 0);
    return u.response.at(z0.out, z0.side === 1 ? -1 : 1).v + z0.side * kept;
  };

  /** Search a span for the largest demand over its limit, then close in on the exact place under the loads found. */
  const search = (span: { from: number; to: number }, combos: readonly LoadCombination[], effect: (u: Unit, x: number, side: -1 | 1) => number, signs: readonly (1 | -1)[], limitOf: (c: LoadCombination, x: number) => number, fixedLive = 0): MemberExtreme => {
    const grid = 36;
    let best: { r: number; c: LoadCombination; sign: 1 | -1; x: number; side: -1 | 1; active: Active; value: number } | null = null;
    const h = (span.to - span.from) / grid;
    const points = [...new Set([...Array.from({ length: grid + 1 }, (_, k) => span.from + k * h), ...units.flatMap((u) => u.loads.flatMap((l) => (l.kind === "point" ? [l.atIn] : l.kind === "line" ? [l.fromIn, l.toIn] : []))).filter((x) => x > span.from && x < span.to), ...zones.map((q) => q.out).filter((x) => x > span.from && x < span.to)])];
    for (const x of points) {
      for (const side of [-1, 1] as const) {
        if ((x <= span.from + 1e-6 && side === -1) || (x >= span.to - 1e-6 && side === 1)) continue;
        const at = new Map(units.map((u) => [u, effect(u, x, side)] as const));
        for (const c of combos) for (const sign of signs) {
          const w = worstOf(c.factors, (u) => at.get(u) ?? 0, sign, fixedLive);
          const r = (sign * w.value) / limitOf(c, x);
          if (!best || r > best.r + 1e-12) best = { r, c, sign, x, side, active: w.active, value: w.value };
        }
      }
    }
    if (!best) throw new BeamAnalysisError("No combination to check");
    const b = best;
    const value = (x: number) => (b.sign * b.active.reduce((s, [f, u]) => s + f * effect(u, x, b.side), 0)) / limitOf(b.c, x);
    const near = largestBetween(value, Math.max(span.from, b.x - h), Math.min(span.to, b.x + h), 8);
    const x = near.value > b.r ? near.x : b.x;
    const limit = limitOf(b.c, x);
    const r = Math.max(near.value, b.r);
    return { value: Math.max(0, r) * limit, xFt: x / 12, combination: b.c.name, clause: b.c.clause, pattern: patternWords(b.active), limit, utilisation: Math.max(0, r) };
  };

  const open: string[] = [];
  const checks: Check[] = [];
  const psi = (v: number) => measure(v, "psi", 0);
  const inch = (v: number) => measure(v, "in", 3);
  const lb = (v: number) => measure(v, "lb", 0);
  const under = (e: { combination: string; pattern: string }) => `${e.combination}${e.pattern ? `, ${e.pattern}` : ""}`;

  /* Bending. */
  const buckling = i.plies_buckle_as_one ? breadth : section?.thicknessIn ?? breadth;
  const clOf = (edgeInput: WoodMemberParsed["top_edge"], spanIn: number) => {
    if (joist || !adj || edgeInput === "continuously_braced" || depth <= buckling) return { rb: 0, cl: () => 1, noEmin: false };
    const lu = edgeInput === "at_supports" ? spanIn : Math.min(spanIn, edgeInput.unbraced_length_ft * 12);
    const rb = Math.sqrt((effectiveLength(lu, depth, "other") * depth) / buckling ** 2);
    // Lateral buckling is out of plane, so glulam takes its weak-axis Emin (Ey,min), with the same factors as Ex,min.
    const weak = i.values.family === "glulam" ? i.weak_axis_emin_psi : undefined;
    const noEmin = i.values.family === "glulam" && weak === undefined;
    const emin = i.values.family === "glulam" && weak !== undefined ? (adj.emin / i.values.ex_min_psi) * weak : adj.emin;
    const fbE = (1.2 * emin) / rb ** 2;
    return { rb, cl: (fbStar: number) => beamStabilityFactor(fbE, fbStar), noEmin };
  };
  const glulam = i.values.family === "glulam" ? i.values : null;
  const cvOf = (lengthIn: number) => (glulam ? Math.min(1, ((21 / (lengthIn / 12)) * (12 / depth) * (5.125 / Math.min(breadth, 10.75))) ** (1 / (glulam.southern_pine ? 20 : 10))) : adj?.factors.cv ?? 1);
  let worstRb = 0;
  // The edges in compression whose buckling can't be worked out for want of Ey,min.
  const noEmin = new Set<"top" | "bottom">();
  const spanResults: MemberSpanResult[] = [];
  const creep = i.creep_factor ?? (i.wet_service ? 2 : 1.5);
  const gravity = loadCombinations({ method: "ASD", edition: i.asce7.edition, present: present.filter((c) => c !== "W" && c !== "Wu" && c !== "Ev" && c !== "Eh") });
  const liveCombos: LoadCombination[] = gravity.flatMap((c) => {
    const { D: _d, ...rest } = c.factors;
    return Object.keys(rest).length === 1 ? [{ ...c, name: c.name.replace("D + ", ""), factors: rest }] : [];
  });
  // Long-term load is the dead load and the live load that stays (3.5.2). That share is on in every combination, times the creep factor.
  const sustained = present.includes("L") ? i.sustained_live_fraction ?? 0 : 0;
  const totalCombos = gravity.map((c) => {
    if (sustained === 0) return { ...c, name: c.name.replace(/^D/, `${creep}D`), factors: { ...c.factors, D: creep } };
    const factors: LoadCombination["factors"] = { ...c.factors, D: creep, L: Math.max(c.factors.L ?? 0, sustained) + (creep - 1) * sustained };
    return { ...c, factors, name: Object.entries(factors).map(([k, f]) => `${f === 1 ? "" : Math.round(f * 1000) / 1000}${k}`).join(" + ") };
  });

  spans.forEach((s, k) => {
    const length = s.to - s.from;
    const moment = (u: Unit, x: number, side: -1 | 1) => u.response.at(x, side).m;
    const top = clOf(i.top_edge, length);
    const bottom = clOf(i.bottom_edge ?? "at_supports", length);
    // The longest a stretch of one sign can be: a span for sagging, the spans either side of a support for hogging. A longer length never raises CV.
    const around = [spans[k - 1], s, spans[k + 1]].reduce((m, p) => Math.max(m, p && p !== s ? p.to - p.from + length : length), length);
    const limit = (sign: 1 | -1): ((c: LoadCombination) => number) => {
      if (joist) return (c) => joist.moment_ftlb * 12 * c.cd;
      const star = sign === 1 ? adj?.fbPos : adj?.fbNeg ?? adj?.fbPos;
      const cv = cvOf(sign === 1 ? length : around);
      const { cl } = sign === 1 ? top : bottom;
      return (c) => { const f = star?.(c) ?? 0; return f * Math.min(cl(f), cv, 1) * (section?.sxIn3 ?? 0); };
    };
    const [pos, neg] = ([1, -1] as const).map((sign) => { const e = search(s, combinations, moment, [sign], limit(sign)); return e.value > 1e-3 ? e : null; }) as [MemberExtreme | null, MemberExtreme | null];
    if (pos) worstRb = Math.max(worstRb, top.rb);
    if (neg) worstRb = Math.max(worstRb, bottom.rb);
    if (pos && top.noEmin) noEmin.add("top");
    if (neg && bottom.noEmin) noEmin.add("bottom");
    const shear = search(s, combinations, shearOf, [1, -1], (c) => (joist ? joist.shear_lb * c.cd : ((adj?.fv(c) ?? 0) * (section?.areaIn2 ?? 0)) / 1.5));
    const chord = (u: Unit, x: number) => {
      const y = (z0: number) => u.response.at(z0).y;
      if (s.overhang) return y(x) - y(s.to === L && k > 0 ? s.from : s.to);
      const t = (x - s.from) / length;
      return y(x) - (1 - t) * y(s.from) - t * y(s.to);
    };
    const reach = s.overhang && i.overhang_length_counts === "twice" ? 2 * length : length;
    const none: MemberExtreme = { value: 0, xFt: s.from / 12, combination: "none", clause: "", pattern: "", limit: reach / i.live_deflection_limit, utilisation: 0 };
    spanResults.push({
      name: s.name, overhang: s.overhang, fromFt: s.from / 12, toFt: s.to / 12, positive: pos, negative: neg, shear,
      liveDeflection: liveCombos.length > 0 ? search(s, liveCombos, chord, [1, -1], () => reach / i.live_deflection_limit) : none,
      totalDeflection: totalCombos.length > 0 ? search(s, totalCombos, chord, [1, -1], () => reach / i.total_deflection_limit, creep * sustained) : { ...none, limit: reach / i.total_deflection_limit },
    });
  });
  const worstSpan = (pick: (s: MemberSpanResult) => MemberExtreme | null) => spanResults.reduce<{ s: MemberSpanResult; e: MemberExtreme } | null>((a, s) => { const e = pick(s); return e && (!a || e.utilisation > a.e.utilisation) ? { s, e } : a; }, null);
  const at = (w: { s: MemberSpanResult; e: MemberExtreme }) => ({ where: w.s.name.toLowerCase(), x: measure(w.e.xFt, "ft", 2) });
  const sx = section?.sxIn3 ?? 1;
  const momentWords = (w: { s: MemberSpanResult; e: MemberExtreme }) => {
    const p = at(w);
    return joist
      ? say((t) => t`${measure(w.e.value / 12_000, "kip·ft", 2)} kip·ft vs ${measure(w.e.limit / 12_000, "kip·ft", 2)} kip·ft in ${p.where} at ${p.x} ft (${under(w.e)})`)
      : say((t) => t`fb ${psi(w.e.value / sx)} psi vs Fb' ${psi(w.e.limit / sx)} psi in ${p.where} at ${p.x} ft (${under(w.e)})`);
  };
  const bendCite = joist ? cite("7.3.1", "adjusted I-joist resistances") : cite("3.3.1", "bending stress within the adjusted bending design value");
  const posW = worstSpan((s) => s.positive);
  const negW = worstSpan((s) => s.negative);
  for (const edgeName of noEmin) open.push(`The ${edgeName} edge is in compression and held only at intervals. State weak_axis_emin_psi, the glulam's Ey,min: the bending check on that edge is left out without it.`);
  if (posW && !noEmin.has("top")) checks.push({ key: "bending_positive", label: "Bending, bottom in tension", utilisation: posW.e.utilisation, cite: [bendCite], ...momentWords(posW) });
  if (negW) {
    if (joist && i.bottom_edge !== "continuously_braced") open.push("The bottom flange is in compression over a support or beside an overhang. An I-joist's compression flange must be held along its length there: state bottom_edge \"continuously_braced\" once something holds it, or design the flange by the maker's method.");
    if (!joist && i.bottom_edge === undefined) open.push("The top is in tension somewhere (over a support, in an overhang, or under uplift), so the bottom edge can buckle. State bottom_edge. The checks here take it as held only at the supports.");
    if (glulam && !adj?.fbNeg) open.push("The top is in tension somewhere and the glulam set gives no Fbx-. State fbx_neg_psi from the layup's source: Fbx+ does not apply with the tension laminations on the wrong face.");
    else if (!noEmin.has("bottom")) checks.push({ key: "bending_negative", label: "Bending, top in tension", utilisation: negW.e.utilisation, cite: [bendCite], ...momentWords(negW) });
  }
  if (worstRb > 0) checks.push({ key: "slenderness", label: "Beam slenderness", utilisation: worstRb / RB_MAX, cite: [cite("3.3.3.7", "slenderness ratio at most 50")], ...say(() => `RB ${worstRb.toFixed(1)} vs ${RB_MAX}`) });

  /* Shear. */
  const shearW = worstSpan((s) => s.shear);
  if (shearW) {
    const p = at(shearW);
    checks.push({
      key: "shear", label: "Shear parallel to grain", utilisation: shearW.e.utilisation,
      cite: joist ? [cite("7.4.7", "I-joist shear with no reduction near the support")] : [cite("3.4.2", "shear strength of a rectangular member"), ...(zones.length > 0 ? [cite("3.4.3.1", "load near a support left out of the shear")] : [])],
      ...say((t) => t`V ${lb(shearW.e.value)} lb vs ${lb(shearW.e.limit)} lb in ${p.where} at ${p.x} ft (${under(shearW.e)})`),
    });
  }
  for (const [notch, end] of [[i.notch_at_start_in, 0], [i.notch_at_end_in, L]] as const) {
    if (notch === undefined || !section || !adj) continue;
    const word = end === 0 ? "start" : "end";
    const k = end === 0 ? 0 : supports.length - 1;
    if (Math.abs((supports[k]?.x ?? -1) - end) > (supports[k]?.bearing_length_in ?? 0)) { open.push(`The notch at the ${word} is not over a support: a tension-face notch is allowed only at an end that bears.`); continue; }
    const most = i.values.family === "sawn_lumber" ? depth / 4 : i.values.family === "glulam" ? Math.min(depth / 10, 3) : depth / 10;
    const clause = i.values.family === "sawn_lumber" ? "4.4.3" : i.values.family === "glulam" ? "5.4.5" : "8.4.1";
    checks.push({ key: `notch_depth_${word}`, label: `Notch depth at the ${word}`, utilisation: notch / most, cite: [cite(clause, "how deep an end notch on the tension face may be")], ...say((t) => t`${inch(notch)} in. vs ${inch(most)} in.`) });
    const dn = depth - notch;
    if (dn <= 0) continue;
    const a = adj;
    const area = section.breadthIn * dn;
    // Glulam loses shear strength at a notch: Cvr, 5.3.10.
    const cvr = i.values.family === "glulam" ? 0.72 : 1;
    // The shear beside the support, on its span side: past a support set in from the end there is only the stub's own load.
    const seat = supports[k]?.x ?? end;
    const e = search(end === 0 ? { from: seat, to: seat + 1e-3 } : { from: seat - 1e-3, to: seat }, combinations, (u, x, side) => u.response.at(x, side).v, [1, -1], (c) => (a.fv(c) * cvr * area * (dn / depth) ** 2) / 1.5);
    checks.push({ key: `notch_shear_${word}`, label: `Shear at the notch, ${word}`, utilisation: e.utilisation, cite: [cite("3.4.3.2", "shear strength at an end notch on the tension face"), ...(cvr < 1 ? [cite("5.3.10", "shear reduction factor for glulam at a notch")] : [])], ...say((t) => t`V ${lb(e.value)} lb vs ${lb(e.limit)} lb on ${inch(dn)} in. left of ${inch(depth)} in. (${under(e)})`) });
  }

  /* Supports. */
  const supportResults: MemberSupportResult[] = supports.map((s, k) => {
    const interior = k > 0 && k < supports.length - 1 || (k === 0 && first > s.bearing_length_in / 2 + 1e-6) || (k === supports.length - 1 && L - last > s.bearing_length_in / 2 + 1e-6);
    const reaction = (u: Unit) => u.response.reactions[k] ?? 0;
    let limitOf: (c: LoadCombination) => number;
    if (joist) {
      const rows = (interior ? joist.interior_reactions : joist.end_reactions).filter((r) => r.bearing_in <= s.bearing_length_in + 1e-9 && (!r.web_stiffeners || s.web_stiffeners === true));
      const row = rows.reduce<(typeof rows)[number] | null>((a, r) => (!a || r.lb > a.lb ? r : a), null);
      if (!row) open.push(`${names[k]}: the maker's values give no ${interior ? "interior" : "end"} reaction for ${s.bearing_length_in} in. of bearing${s.web_stiffeners ? "" : " without web stiffeners"}. State one, or lengthen the bearing.`);
      limitOf = (c) => (row ? row.lb * c.cd : Number.NaN);
    } else {
      const lbIn = s.bearing_length_in;
      const clear = Math.min(s.x, L - s.x) - lbIn / 2 >= 3 - 1e-9;
      const area = Math.min(s.bearing_width_in ?? breadth, breadth) * lbIn;
      limitOf = () => (adj?.fcPerp ?? 0) * bearingAreaFactor(lbIn, clear) * area;
    }
    let down: MemberExtreme | null = null;
    let uplift: MemberSupportResult["uplift"] = null;
    for (const c of combinations) {
      const most = worstOf(c.factors, reaction, 1);
      const least = worstOf(c.factors, reaction, -1);
      const limit = limitOf(c);
      const u = most.value / limit;
      if (!down || u > down.utilisation) down = { value: Math.max(0, most.value), xFt: s.x / 12, combination: c.name, clause: c.clause, pattern: patternWords(most.active), limit, utilisation: Math.max(0, u) };
      if (least.value < -0.5 && (!uplift || -least.value > uplift.lb)) uplift = { lb: -least.value, combination: c.name, pattern: patternWords(least.active) };
    }
    const byCase: Partial<Record<LoadCase, number>> = {};
    for (const u of units) byCase[u.case] = (byCase[u.case] ?? 0) + reaction(u) * (u.fullShare ?? 1);
    if (uplift && !s.hold_down) open.push(`${names[k]} is pulled up ${Math.round(uplift.lb)} lb under ${under(uplift)}, and nothing is stated to hold it. State hold_down with the connection that takes it.`);
    return { name: names[k] ?? "", atFt: s.x / 12, down: down as MemberExtreme, uplift, holdDown: s.hold_down ?? null, byCase };
  });
  const bearingW = supportResults.filter((s) => Number.isFinite(s.down.limit)).reduce<MemberSupportResult | null>((a, s) => (!a || s.down.utilisation > a.down.utilisation ? s : a), null);
  if (bearingW) checks.push({
    key: "bearing", label: joist ? "Reaction" : "Bearing perpendicular to grain", utilisation: bearingW.down.utilisation,
    cite: joist ? [cite("7.4.1", "I-joist bearing values")] : [cite("3.10.2", "bearing on the net area at a support"), cite("3.10.4", "bearing area factor")],
    ...say((t) => t`${lb(bearingW.down.value)} lb vs ${lb(bearingW.down.limit)} lb at ${bearingW.name} (${under(bearingW.down)})`),
  });

  /* Deflection. */
  const deflection = (key: string, name: string, pick: (s: MemberSpanResult) => MemberExtreme, limit: number, clause: string, detail: string) => {
    const w = worstSpan(pick);
    if (!w || w.e.combination === "none") return;
    const p = at(w);
    // Script readback and the printed table carry the check words, not the citation detail.
    const basis = key === "total_deflection" && present.includes("L")
      ? i.storage_live_load && i.sustained_live_fraction === undefined
        ? "; storage share unknown, 0% used"
        : `; ${Math.round(sustained * 1000) / 10}% of live load sustained`
      : "";
    checks.push({ key, label: name, utilisation: w.e.utilisation, cite: [cite(clause, detail)], ...say((t) => t`${inch(w.e.value)} in. vs stated L/${limit} = ${inch(w.e.limit)} in. in ${p.where} at ${p.x} ft (${under(w.e)})${basis}`) });
  };
  deflection("live_deflection", "Deflection under one live, roof live or snow load", (s) => s.liveDeflection, i.live_deflection_limit, joist ? "7.4.5" : "3.5.1", joist ? "bending and shear deflection of an I-joist" : "deflection by engineering mechanics");
  deflection("total_deflection", "Total deflection with creep", (s) => s.totalDeflection, i.total_deflection_limit, "3.5.2", `long-term deflection times the creep factor, plus short-term deflection${present.includes("L") ? `; ${sustained ? `${Math.round(sustained * 1000) / 10}% of` : "none of"} the live load is taken as long-term` : ""}`);
  if (i.storage_live_load && present.includes("L") && i.sustained_live_fraction === undefined) open.push("The live load is storage, and how much of it stays on for years isn't stated. State sustained_live_fraction (0 to 1): that share creeps with the dead load. The total deflection here counts none of it.");

  const totalOf = (l: BeamLoad) => (l.kind === "point" ? l.lb : l.kind === "line" ? ((l.startPli + l.endPli) / 2) * (l.toIn - l.fromIn) : 0);
  const residualLb = units.reduce((m, u) => Math.max(m, Math.abs(u.loads.reduce((s, l) => s + totalOf(l), 0) - u.response.reactions.reduce((s, r) => s + r, 0))), 0);

  const envelope = spans.flatMap((s) => Array.from({ length: 25 }, (_, q) => {
    const x = s.from + ((s.to - s.from) * q) / 24;
    const side = q === 24 ? -1 : 1;
    let [mMax, mMin, vMax, vMin] = [0, 0, 0, 0];
    for (const c of combinations) {
      mMax = Math.max(mMax, worstOf(c.factors, (u) => u.response.at(x, side).m, 1).value);
      mMin = Math.min(mMin, worstOf(c.factors, (u) => u.response.at(x, side).m, -1).value);
      vMax = Math.max(vMax, worstOf(c.factors, (u) => u.response.at(x, side).v, 1).value);
      vMin = Math.min(vMin, worstOf(c.factors, (u) => u.response.at(x, side).v, -1).value);
    }
    return { xFt: x / 12, mMax: mMax / 12, mMin: mMin / 12, vMax, vMin };
  }));

  return {
    ok: true,
    result: {
      mark: i.mark ?? "Wood member", edition, method: i.method, section, sizeLabel: section?.label ?? `${joist?.product ?? ""} ${depth} in. I-joist`, selfWeightPlf, combinations,
      spans: spanResults, supports: supportResults, checks, open, residualLb, factors: { ...(adj?.factors ?? {}), kcr: creep }, source: memberSourceLine(i.values), envelope,
    },
  };
}

export type { Citation as MemberCitation };
