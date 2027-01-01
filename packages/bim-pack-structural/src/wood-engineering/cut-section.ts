// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { measure, say, type Words, type WordSystem } from "../calc-words";
import { beamStabilityFactor, effectiveLength } from "../wood-beam";
import { SAMPLE_MEMBER_VALUES as SAMPLE_SAWN_VALUES } from "../wood-member/wood-member-calc";
import { ndsBasisSchema } from "../wood-design/nds-edition";
import { sawnValueSetSchema } from "../wood-design/wood-materials";
import { analyseBeam, BeamAnalysisError, type BeamLoad, type BeamResponse } from "../wood-member/beam-analysis";
import { adjustedValues, memberSourceLine, sectionOf, serviceProblems, serviceShape, type AdjustedValues, type MemberSection } from "../wood-member/member-material";
import type { LoadCase, LoadCombination } from "../wood-member/load-combinations";
import { asce7Schema, combinationsOf, loadCase, mark, n0, n2, n3, nds, needed, positive, runToNds, statics, words, WorstChecks, type Worked } from "./worked";

/**
 * `struct.wood_cut_section`: what a sawn member can still carry where a hole
 * or a notch takes wood out of it.
 *
 * Bending is checked on the net section (3.1.2), about the net section's own
 * neutral axis when the hole is off the middle. Shear at a notch is by the
 * notch equations: tension face, compression face, and a taper cut read as a
 * notch. Notches the standard doesn't permit (4.4.3) fail whatever they carry.
 *
 * The NDS gives no equation for the shear or the splitting beside a hole. The
 * shear there is taken on the net depth, and a hole past the size the IRC
 * lets anyone bore, or never judged against it, leaves the result incomplete:
 * nothing here says the wood won't split.
 *
 * Sawn lumber only. An I-joist or composite lumber takes its maker's rules.
 */

export const WOOD_CUT_SECTION_CALC_ID = "struct.wood_cut_section";
export const WOOD_CUT_SECTION_VERSION = "1.0.1";

const at = (what: string) => z.number(needed(what)).finite().min(0).max(1_200);

const hole = z.strictObject({
  kind: z.literal("hole"), id: z.string().trim().min(1).max(80),
  /** Centre, from the member's start. */
  at_in: at("where the hole's middle is, in inches from the member's start"),
  height_in: positive("the hole's height across the member's depth, in inches", 24),
  length_in: positive("the hole's length along the member, in inches (its diameter for a round one)", 120),
  round: z.boolean(needed("whether the hole is round")),
  from_bottom_in: z.number(needed("the wood left under the hole, in inches")).finite().min(0).max(24),
  /** Against the IRC's own limits for bored holes, by the framing cuts reader or the engineer. */
  prescriptive: z.enum(["within", "over", "not_judged"], needed("whether the hole is within the IRC's limits: within, over or not_judged")),
});
const notch = z.strictObject({
  kind: z.literal("notch"), id: z.string().trim().min(1).max(80),
  edge: z.enum(["top", "bottom"], needed("which edge the notch is cut in: top or bottom")),
  /** `end`: over a support at the member's end, a seat or birdsmouth. */
  place: z.enum(["end", "interior"], needed("whether the notch is at an end, over its support, or interior")),
  at_in: at("where the notch's middle is, in inches from the member's start"),
  depth_in: positive("the notch's depth, in inches", 24),
  length_in: positive("the notch's length along the member, in inches", 240),
  /** An end notch on the compression face: how far it runs past the support's inner edge. */
  past_support_in: z.number().finite().min(0).max(240).optional(),
  /** The notch slopes away instead of stopping square. */
  tapered: z.boolean().default(false),
});
const load = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("uniform"), case: loadCase, plf: z.number(needed("the load in plf")).finite().min(-10_000).max(10_000) }),
  z.strictObject({ kind: z.literal("point"), case: loadCase, lb: z.number(needed("the load in pounds")).finite().min(-1_000_000).max(1_000_000), at_in: at("where the point load is") }),
]);

export const woodCutSectionInputSchema = z.strictObject({
  mark,
  nds: ndsBasisSchema,
  method: z.enum(["ASD", "LRFD"], needed("the design method: ASD or LRFD")),
  asce7: asce7Schema,
  values: sawnValueSetSchema,
  nominal: z.string().trim().max(20).optional(),
  thickness_in: z.number().finite().positive().max(24).optional(),
  depth_in: z.number().finite().positive().max(24).optional(),
  plies: z.number().int().min(1).max(6).default(1),
  length_in: positive("the member's length, in inches", 1_200),
  /** Supports, from the member's start. A support short of an end leaves an overhang. */
  supports_in: z.array(at("where the supports are")).min(2, "State at least two supports").max(8),
  loads: z.array(load).min(1, "Give the member a load").max(60),
  load_source: words("where the loads come from"),
  compression_edge: z.union([z.literal("continuously_braced"), z.strictObject({ unbraced_length_in: positive("the unbraced length", 1_200) })], needed("how the compression edge is held: \"continuously_braced\" or { unbraced_length_in }")),
  cuts: z.array(z.discriminatedUnion("kind", [hole, notch], { error: "Say whether each cut is a hole or a notch" })).min(1, "State the holes and notches").max(40),
  cut_source: words("where the cuts come from"),
  ...serviceShape,
}).superRefine((v, ctx) => {
  for (const p of serviceProblems(v, "sawn_lumber", ["cm_fb", "cm_fv", "cm_e"])) ctx.addIssue({ code: "custom", path: [p.path], message: p.message });
  if (v.supports_in.some((s, i) => s > v.length_in + 1e-6 || (i > 0 && s <= (v.supports_in[i - 1] ?? 0)))) ctx.addIssue({ code: "custom", path: ["supports_in"], message: "Give the supports in order, in inches from the member's own end and on it" });
  v.cuts.forEach((c, i) => {
    if (c.at_in > v.length_in) ctx.addIssue({ code: "custom", path: ["cuts", i, "at_in"], message: `${c.id} is past the member's end` });
    if (c.kind === "notch" && c.place === "end" && c.past_support_in === undefined) ctx.addIssue({ code: "custom", path: ["cuts", i, "past_support_in"], message: `State how far ${c.id} runs past the support's inner edge (0 when it stops there)` });
  });
});
export type WoodCutSectionInput = z.input<typeof woodCutSectionInputSchema>;
export type WoodCutSectionParsed = z.output<typeof woodCutSectionInputSchema>;
type Cut = WoodCutSectionParsed["cuts"][number];

/** What is left of a rectangle b wide and d deep once the bands are gone. */
export interface NetSection { readonly areaIn2: number; readonly inertiaIn4: number; readonly neutralFromBottomIn: number; readonly sTop: number; readonly sBottom: number; readonly solidIn: number }
export function netSectionOf(b: number, d: number, gone: readonly (readonly [number, number])[]): NetSection | null {
  const cuts = gone.map(([a, c]) => [Math.max(0, a), Math.min(d, c)] as const).filter(([a, c]) => c > a).sort((p, q) => p[0] - q[0]);
  const left: [number, number][] = [];
  let y = 0;
  for (const [a, c] of cuts) { if (a > y + 1e-9) left.push([y, a]); y = Math.max(y, c); }
  if (y < d - 1e-9) left.push([y, d]);
  const solid = left.reduce((t, [a, c]) => t + c - a, 0);
  if (!left.length || solid <= 0) return null;
  const mid = left.reduce((t, [a, c]) => t + ((c - a) * (a + c)) / 2, 0) / solid;
  const inertia = left.reduce((t, [a, c]) => t + (b * (c - a) ** 3) / 12 + b * (c - a) * ((a + c) / 2 - mid) ** 2, 0);
  const bottom = (left[0] as [number, number])[0];
  const top = (left[left.length - 1] as [number, number])[1];
  return { areaIn2: b * solid, inertiaIn4: inertia, neutralFromBottomIn: mid, sTop: inertia / (top - mid), sBottom: inertia / (mid - bottom), solidIn: solid };
}

/** Shear a notched rectangle can take, lb: a notch on the tension face, Eq. 3.4-3 (2018). */
export const tensionNotchShear = (fv: number, b: number, d: number, dn: number): number => (2 / 3) * fv * b * dn * (dn / d) ** 2;
/** At an end, on the compression face, Eq. 3.4-5 (2018): `e` from the support's inner edge to the notch's end. */
export const compressionNotchShear = (fv: number, b: number, d: number, dn: number, e: number): number => (2 / 3) * fv * b * (e > dn ? dn : d - ((d - dn) / dn) * e);

export interface CutStrengthRow { readonly id: string; readonly atIn: number; readonly solidIn: number; readonly netSx: number; readonly momentLbIn: number; readonly shearLb: number; readonly governs: string; readonly utilisation: number }
export interface WoodCutSectionResult { readonly section: MemberSection; readonly rows: readonly CutStrengthRow[] }

const extent = (c: Cut): readonly [number, number] => [c.at_in - c.length_in / 2, c.at_in + c.length_in / 2];
const band = (c: Cut, d: number): readonly [number, number] => (c.kind === "hole" ? [c.from_bottom_in, c.from_bottom_in + c.height_in] : c.edge === "bottom" ? [0, c.depth_in] : [d - c.depth_in, d]);

/** Moment and shear by case along the member. */
function responses(i: WoodCutSectionParsed, ei: number): ReadonlyMap<LoadCase, BeamResponse> | string {
  const by = new Map<LoadCase, BeamLoad[]>();
  for (const l of i.loads) {
    const list = by.get(l.case) ?? [];
    list.push(l.kind === "uniform" ? { kind: "line", fromIn: 0, toIn: i.length_in, startPli: l.plf / 12, endPli: l.plf / 12 } : { kind: "point", atIn: l.at_in, lb: l.lb });
    by.set(l.case, list);
  }
  try {
    const solved = analyseBeam({ lengthIn: i.length_in, ei, supports: i.supports_in.map((atIn) => ({ atIn })) }, [...by.values()]);
    return new Map([...by.keys()].flatMap((c, k) => { const r = solved[k]; return r ? [[c, r] as const] : []; }));
  } catch (e) {
    if (e instanceof BeamAnalysisError) return e.message;
    throw e;
  }
}

export function woodCutSection(i: WoodCutSectionParsed): Worked<WoodCutSectionResult> | string {
  const section = sectionOf(i.values, i);
  if (typeof section === "string") return section;
  const adj: AdjustedValues | string = adjustedValues(i.values, section, i, i.method);
  if (typeof adj === "string") return adj;
  const by = responses(i, adj.e * section.ixIn4);
  if (typeof by === "string") return by;
  const combos: readonly LoadCombination[] = combinationsOf(i.method, i.asce7.edition, by.keys());
  const { breadthIn: b, depthIn: d } = section;
  const worst = new WorstChecks();
  const open: string[] = [];
  const barred: { message: string; cite: ReturnType<typeof nds>[] }[] = [];
  const notes: string[] = [];
  const rows: CutStrengthRow[] = [];
  const inch = (v: number) => measure(v, "in", 2);
  const lb = (v: number) => measure(v, "lb", 0);
  const psi = (v: number) => measure(v, "psi", 0);
  const unbraced = i.compression_edge === "continuously_braced" ? 0 : i.compression_edge.unbraced_length_in;

  for (const c of i.cuts) {
    const [from, to] = extent(c);
    // Any other cut that overlaps this one along the member takes wood from the same section.
    const beside = i.cuts.filter((o) => { const [a, z2] = extent(o); return a < to && z2 > from; });
    const net = netSectionOf(b, d, beside.map((o) => band(o, d)));
    if (!net) { barred.push({ message: `${c.id} cuts the member right through`, cite: [nds("3.1.2", "net section")] }); continue; }
    const together = beside.length > 1 ? ` with ${beside.filter((o) => o !== c).map((o) => o.id).join(", ")}` : "";
    const samples = [from, c.at_in, to, ...i.loads.flatMap((l) => (l.kind === "point" && l.at_in > from && l.at_in < to ? [l.at_in] : [])), ...i.supports_in.filter((s) => s > from && s < to)].map((x) => Math.min(Math.max(x, 0), i.length_in));
    let top = { u: 0, m: 0, v: 0, what: "" };
    for (const combo of combos) {
      const sum = (x: number, side: -1 | 1) => [...by].reduce((t, [k, r]) => { const f = combo.factors[k] ?? 0; const s = f ? r.at(x, side) : { m: 0, v: 0 }; return { m: t.m + f * s.m, v: t.v + f * s.v }; }, { m: 0, v: 0 });
      for (const x of samples) for (const side of [-1, 1] as const) {
        if ((x <= 0 && side < 0) || (x >= i.length_in && side > 0)) continue;
        const { m, v } = sum(x, side);
        const seen = (u: number, what: string) => { if (u > top.u) top = { u, m, v, what }; };
        const fbStar = (m >= 0 ? adj.fbPos : adj.fbNeg ?? adj.fbPos)(combo);
        const cl = unbraced ? beamStabilityFactor((1.2 * adj.emin * section.thicknessIn ** 2) / (effectiveLength(unbraced, d, "other") * d), fbStar) : 1;
        // The tension edge gets no CL; the compression edge does.
        const [tension, compression] = m >= 0 ? [net.sBottom, net.sTop] : [net.sTop, net.sBottom];
        const fb = Math.max(Math.abs(m) / tension / fbStar, Math.abs(m) / compression / (fbStar * cl));
        const limit = Math.abs(m) / Math.max(fb, 1e-12);
        if (Math.abs(m) > 1) {
          seen(fb, "bending on the net section");
          worst.add({ key: `bending_${c.id}`, label: `Bending at ${c.id}`, utilisation: fb, cite: [nds("3.1.2", "net section"), nds("3.3", "bending")], ...say((w) => w`${measure(Math.abs(m) / 12_000, "kip·ft", 2)} kip·ft vs ${measure(limit / 12_000, "kip·ft", 2)} kip·ft on ${inch(net.solidIn)} in. of wood left of ${inch(d)} in.${together} (${combo.name}): Fb' ${psi(fbStar)} psi${cl < 1 ? `, CL ${n3(cl)}` : ""}`) });
        }
        const V = Math.abs(v);
        if (V < 1) continue;
        const fv = adj.fv(combo);
        let cap: number;
        let clause: ReturnType<typeof nds>;
        let how: (w: Words) => string;
        const dn = net.solidIn;
        if (c.kind === "hole") {
          [cap, clause, how] = [(2 / 3) * fv * b * dn, nds("3.4.2", "shear, taken on the net depth"), () => "2/3 Fv' b on the wood left above and below the hole"];
        } else {
          // Over a support beside an overhang the top is in tension, so a top notch there isn't on the compression face.
          const tensionFace = c.place === "end" ? c.edge === "bottom" || m < -1e-6 : m >= 0 ? c.edge === "bottom" : c.edge === "top";
          if (tensionFace) [cap, clause, how] = [tensionNotchShear(fv, b, d, dn), nds("3.4.3.2", c.tapered ? "taper cut on the tension face, read as an end notch" : "notch on the tension face"), (w) => w`2/3 Fv' b dn (dn/d)², dn ${inch(dn)} in.`];
          else if (c.place === "end") { const e = c.past_support_in ?? 0; [cap, clause, how] = [compressionNotchShear(fv, b, d, dn, e), nds("3.4.3.2", "end notch on the compression face"), (w) => w`dn ${inch(dn)} in., e ${inch(e)} in.`]; }
          else [cap, clause, how] = [(2 / 3) * fv * b * dn, nds("3.4.3.2", "notch on the compression face"), (w) => w`2/3 Fv' b dn, dn ${inch(dn)} in.`];
        }
        seen(V / cap, "shear");
        worst.add({ key: `shear_${c.id}`, label: `Shear at ${c.id}`, utilisation: V / cap, cite: [clause, nds("3.1.2", "net section")], ...say((w) => w`${lb(V)} lb vs ${lb(cap)} lb (${combo.name}): ${how(w)}`) });
      }
    }
    rows.push({ id: c.id, atIn: c.at_in, solidIn: net.solidIn, netSx: Math.min(net.sTop, net.sBottom), momentLbIn: top.m, shearLb: top.v, governs: top.what, utilisation: top.u });

    if (c.kind === "hole") {
      if (c.prescriptive !== "within") open.push(`${c.id}: ${c.prescriptive === "over" ? "it is past the IRC's limits for a bored hole" : "it was not judged against the IRC's limits for a bored hole"}. The NDS gives no method for splitting beside a hole, so its strength on the net section doesn't settle it.`);
      if (!c.round) open.push(`${c.id}: it is not round. The wood above and below a long or square hole bends on its own, and the NDS gives no method for it.`);
      continue;
    }
    // 4.4.3: what a sawn bending member may be notched, whatever it carries.
    const cite = [nds("4.4.3", "limits on notches in sawn bending members")];
    const most = c.place === "end" ? d / 4 : d / 6;
    if (c.depth_in > most + 1e-6) barred.push({ message: `${c.id} is ${n2(c.depth_in)} in. deep; ${c.place === "end" ? "an end notch may be at most a quarter" : "a notch away from the ends may be at most a sixth"} of the depth, ${n2(most)} in.`, cite });
    if (c.place === "interior") {
      const [s0 = 0, s1 = 0] = i.supports_in;
      if (i.supports_in.length > 2 || s0 > d || i.length_in - s1 > d) barred.push({ message: `${c.id} is away from the ends of a member that is not a single span: the NDS permits one only in the outer thirds of a single span`, cite });
      else if (to > s0 + (s1 - s0) / 3 + 1e-6 && from < s1 - (s1 - s0) / 3 - 1e-6) barred.push({ message: `${c.id} is in the middle third of the span`, cite });
      const tensionSide = rowMoment(rows, c.id) >= 0 ? c.edge === "bottom" : c.edge === "top";
      if (tensionSide && section.thicknessIn >= 3.5 - 1e-6) barred.push({ message: `${c.id} is on the tension side of a piece ${n2(section.thicknessIn)} in. thick: not permitted at 3-1/2 in. or more`, cite });
    }
    if (c.tapered) notes.push(`${c.id} is sloped. It is worked out as a square notch of the same depth; the NDS leaves any gain from the slope to other methods.`);
  }
  if (i.cuts.some((c) => c.kind === "hole")) notes.push("Shear beside a hole is taken on the wood left above and below it. The NDS has no equation for a hole and nothing for the wood splitting there.");
  return {
    name: i.mark ?? section.label, checks: worst.list(), open, barred, notes,
    steps: [
      { label: "Section", detail: `${section.label}, ${n2(b)} x ${n2(d)} in.; ${memberSourceLine(i.values)}`, cite: [nds("Table 4.3.1", "adjustment factors")] },
      { label: "Loads", detail: `${i.loads.map((l) => (l.kind === "uniform" ? `${l.case} ${n2(l.plf)} plf` : `${l.case} ${n0(l.lb)} lb at ${n2(l.at_in)} in.`)).join(", ")} (${i.load_source})`, cite: [statics("shear and moment along the member")] },
      ...rows.map((r) => ({ label: r.id, detail: `${n2(r.atIn)} in. from the start: ${n2(r.solidIn)} in. of wood left, net section modulus ${n2(r.netSx)} in³`, cite: [nds("3.1.2", "net section")] })),
    ],
    detail: { section, rows },
  };
}
const rowMoment = (rows: readonly CutStrengthRow[], id: string): number => rows.find((r) => r.id === id)?.momentLbIn ?? 0;

export const WOOD_CUT_SECTION_NOTICE = "A design aid, not a finding of NDS compliance. Compare the loads, every stated value and each result with the project's own calculations before relying on it.";
export const WOOD_CUT_SECTION_NOT_CHECKED = "Not checked: splitting and the rise in stress beside a hole or in a notch's corner (the NDS gives no method for either), deflection, bearing at the supports, and the uncut member. A notch in glulam or composite lumber, and any hole in an engineered product, is the maker's to allow.";

export const runWoodCutSection = (raw: unknown, units: WordSystem = "imperial"): CalcOutput<WoodCutSectionResult | null> => runToNds(woodCutSectionInputSchema, raw, WOOD_CUT_SECTION_CALC_ID, WOOD_CUT_SECTION_NOTICE, WOOD_CUT_SECTION_NOT_CHECKED, woodCutSection, units);

export const WOOD_CUT_SECTION_EXAMPLE: WoodCutSectionInput = {
  mark: "Joist J7", nds: { edition: "2018", source_reference: "SAMPLE: the project's NDS Code of Record, for the worked example" }, method: "ASD",
  asce7: { edition: "2016", source_reference: "SAMPLE: the project's ASCE 7 Code of Record, for the worked example" },
  values: SAMPLE_SAWN_VALUES, nominal: "2x10", length_in: 168, supports_in: [0, 168],
  loads: [{ kind: "uniform", case: "D", plf: 20 }, { kind: "uniform", case: "L", plf: 53.3 }], load_source: "SAMPLE: 15 psf dead and 40 psf live over 16 in.",
  compression_edge: "continuously_braced", repetitive_member: true, cut_source: "SAMPLE: one drain and one end notch",
  cuts: [
    { kind: "hole", id: "Drain", at_in: 60, height_in: 2.5, length_in: 2.5, round: true, from_bottom_in: 3.375, prescriptive: "within" },
    { kind: "notch", id: "Seat", edge: "bottom", place: "end", at_in: 1.75, depth_in: 1.5, length_in: 3.5, past_support_in: 0 },
  ],
};

export const WOOD_CUT_SECTION_CALC = defineCalc({
  id: WOOD_CUT_SECTION_CALC_ID, version: WOOD_CUT_SECTION_VERSION, domain: "struct",
  title: "Sawn wood member at a hole or notch (NDS 2018 or 2024)",
  summary: "What a sawn joist, stud, rafter or beam can still carry where a hole or notch takes wood out: bending on the net section about its own neutral axis, shear by the notch equations on the tension or compression face, and the limits on where and how deep a notch may be (4.4.3). A hole past the IRC's limits, or not round, leaves it incomplete: the NDS gives no method for splitting. Loads, spans, values and cuts are stated.",
  codeFamily: null, needsModel: false, input: woodCutSectionInputSchema, example: WOOD_CUT_SECTION_EXAMPLE,
  run: (input) => runWoodCutSection(input),
});
