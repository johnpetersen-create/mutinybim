// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { passes } from "../aci-concrete";
import { woodBeam, woodBeamInputSchema, type WoodBeamParsed, type WoodBeamResult } from "../wood-beam";
import { sizesOf, sourceLine, woodValueSetSchema, type WoodSize, type WoodValueSet } from "./wood-materials";
import { citedTo, type NdsEdition } from "./nds-cite";
import { ndsBasisSchema, ndsRuleFor } from "./nds-edition";

/**
 * Header design and size selection: one header over one opening, simply
 * supported on its jack studs, checked with `struct.wood_beam` (the NDS
 * allowable stress design) at every candidate size the engineer allows, from
 * the shallowest. The first size within every check is selected; every other
 * size is listed with why it was left out or what it failed.
 *
 * Nothing is assumed. The loads, the load duration factor, the header's own
 * weight (a density, or a statement that the dead load already includes it),
 * the support condition, the bracing of the compression edge, the deflection
 * limits, the ply counts and the design values are all inputs: anything
 * missing makes the design incomplete, and an incomplete design selects
 * nothing.
 */

export const WOOD_HEADER_DESIGN_CALC_ID = "struct.wood_header_design";
export const WOOD_HEADER_DESIGN_VERSION = "1.0.0";

const needed = (what: string) => ({ error: `State ${what}` });
const wetFactor = z.number().finite().positive().max(1).optional();

const pointLoad = z.object({
  dead_lbf: z.number().finite().min(0).max(1_000_000).default(0),
  live_lbf: z.number().finite().min(0).max(1_000_000).default(0),
  /** From the header's start, along the design span. */
  at_ft: z.number().finite().min(0).max(100),
  label: z.string().trim().min(1).max(80).optional(),
}).strict();

export const headerDesignInputSchema = z.object({
  mark: z.string().trim().min(1).max(80).optional(),
  /** The project's NDS Code of Record. The design runs only for an edition it implements (2018 or 2024). */
  nds: ndsBasisSchema,
  /** The opening's rough width: the header's clear span between its jack studs. */
  clear_span_in: z.number(needed("the clear span between the jack studs, in inches")).finite().positive().max(600),
  /** Each end's bearing on its jack studs: their number times their thickness. */
  bearing_length_in: z.number(needed("the bearing length on the jack studs at each end, in inches")).finite().positive().max(24),
  /** The room for the header: from the opening's head to the underside of the top plates. Absent, any depth. */
  max_depth_in: z.number().finite().positive().max(60).optional(),
  /** The widest header the wall takes: its stud depth. Absent, any breadth. */
  max_breadth_in: z.number().finite().positive().max(24).optional(),
  /** The ply counts allowed, for example [2, 3]. */
  plies: z.array(z.number().int().min(1).max(4), needed("the ply counts allowed, for example [2, 3]")).min(1, "State at least one ply count").max(4),
  /** One or more sets of design values; every size each set is made in is a candidate. */
  value_sets: z.array(woodValueSetSchema, needed("at least one set of design values with its source")).min(1, "State at least one set of design values").max(8),
  support: z.literal("simply_supported", { error: "State the support: simply_supported. Continuous, cantilevered and fixed-end headers are not designed here" }),

  dead_plf: z.number(needed("the dead load on the header in plf")).finite().min(0).max(100_000),
  live_plf: z.number(needed("the live, roof live or snow load on the header in plf (0 for none)")).finite().min(0).max(100_000),
  point_loads: z.array(pointLoad).max(20).default([]),
  /** CD for dead plus live, Table 2.3.2: it depends on which live load this is, so it has no default here. */
  load_duration_factor: z.number(needed("the load duration factor CD for dead plus live (NDS Table 2.3.2)")).finite().min(0.9).max(1.6),
  /** The header's own weight: a density to add to the dead load for each size, or a statement that dead_plf already holds it. */
  self_weight: z.union([z.object({ density_pcf: z.number().finite().min(20).max(60) }).strict(), z.literal("included_in_dead")], needed("the header's own weight: { density_pcf } to add it, or \"included_in_dead\"")),

  compression_edge: z.enum(["continuously_braced", "unbraced"], needed("how the header's top edge is held: continuously_braced or unbraced")),
  unbraced_length_ft: z.number().finite().positive().max(100).optional(),
  plies_buckle_as_one: z.boolean().default(false),
  live_deflection_limit: z.number(needed("the live-load deflection limit: 360 for L/360")).finite().min(60).max(2000),
  total_deflection_limit: z.number(needed("the total-load deflection limit: 240 for L/240")).finite().min(60).max(2000),
  creep_factor: z.number().finite().min(1).max(4).optional(),

  wet_service: z.boolean().default(false),
  cm_fb: wetFactor,
  cm_fv: wetFactor,
  cm_fc_perp: wetFactor,
  cm_e: wetFactor,
  sustained_temperature_f: z.number().finite().max(150, "The temperature factors stop at 150 °F").default(100),
  incised: z.boolean().default(false),
}).strict().superRefine((v, ctx) => {
  const ids = v.value_sets.map((s) => s.id);
  const twice = ids.filter((x, n) => ids.indexOf(x) !== n);
  if (twice.length > 0) ctx.addIssue({ code: "custom", path: ["value_sets"], message: `Each set needs its own id: ${[...new Set(twice)].join(", ")} is used twice` });
  if (!(v.dead_plf > 0 || v.live_plf > 0 || v.point_loads.some((p) => p.dead_lbf > 0 || p.live_lbf > 0))) ctx.addIssue({ code: "custom", path: ["dead_plf"], message: "Give the header some load" });
  const spanFt = (v.clear_span_in + v.bearing_length_in) / 12;
  v.point_loads.forEach((p, n) => { if (p.at_ft > spanFt) ctx.addIssue({ code: "custom", path: ["point_loads", n, "at_ft"], message: `This load is past the end of the ${spanFt.toFixed(2)} ft design span` }); });
  if (v.compression_edge === "continuously_braced" && v.unbraced_length_ft !== undefined) ctx.addIssue({ code: "custom", path: ["unbraced_length_ft"], message: "Leave this out when the compression edge is continuously braced" });
});
export type HeaderDesignInput = z.input<typeof headerDesignInputSchema>;
export type HeaderDesignParsed = z.output<typeof headerDesignInputSchema>;

export interface HeaderCheckRow {
  readonly key: string;
  readonly label: string;
  readonly utilisation: number;
  readonly within: boolean;
  readonly words: string;
  readonly clauses: string;
}

export interface HeaderCandidate {
  readonly size: WoodSize;
  readonly breadthIn: number;
  /** passes: within every check. fails: over at least one. excluded: the size does not fit or has no factor for it. invalid: the check refused its inputs. */
  readonly outcome: "passes" | "fails" | "excluded" | "invalid";
  readonly reason: string;
  /** The header's own weight added to the dead load, plf (0 when the dead load already holds it). */
  readonly selfWeightPlf: number;
  readonly checks: readonly HeaderCheckRow[];
  readonly governing: HeaderCheckRow | null;
  /** The larger end reaction under dead plus live, lbf: the load on the jack studs at that end. */
  readonly reactionLb: number | null;
  /** The struct.wood_beam input this size was checked with, for its own calculation sheet. */
  readonly beamInput: WoodBeamParsed | null;
}

export interface HeaderDesignResult {
  readonly mark: string;
  /** selected: one size passes every check. none_passes: every candidate was checked or left out and none passes. incomplete: inputs are missing or invalid, so nothing was checked. */
  readonly status: "selected" | "none_passes" | "incomplete";
  readonly selected: HeaderCandidate | null;
  readonly candidates: readonly HeaderCandidate[];
  readonly designSpanFt: number | null;
  /** Input problems, in words. Empty unless incomplete. */
  readonly missing: readonly string[];
  /** Sizes or sets that could not be candidates (glulam, an unknown nominal size). */
  readonly skipped: readonly string[];
  readonly sources: readonly string[];
  /** The NDS edition the design ran under, and its Code of Record source. Null when nothing ran. */
  readonly nds: { readonly edition: NdsEdition; readonly source: string } | null;
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** The issues of a failed parse, as "where: what" lines. */
export const issuesOf = (error: z.ZodError): string[] => error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`);

function checkRows(r: WoodBeamResult): HeaderCheckRow[] {
  return r.checks.map((c) => ({ key: c.key, label: c.label, utilisation: c.utilisation, within: passes(c), words: c.words, clauses: c.cite.map((x) => x.clause).join(", ") }));
}

/** Design one header. Pure: the same input always gives the same result. */
export function designHeader(input: unknown): HeaderDesignResult {
  const parsed = headerDesignInputSchema.safeParse(input);
  const markOf = (v: unknown) => (typeof v === "object" && v !== null && typeof Reflect.get(v, "mark") === "string" ? String(Reflect.get(v, "mark")) : "Header");
  if (!parsed.success) {
    return { mark: markOf(input), status: "incomplete", selected: null, candidates: [], designSpanFt: null, missing: issuesOf(parsed.error), skipped: [], sources: [], nds: null };
  }
  const i = parsed.data;
  const edition = ndsRuleFor(i.nds, WOOD_HEADER_DESIGN_CALC_ID);
  if (!edition.ok) return { mark: i.mark ?? "Header", status: "incomplete", selected: null, candidates: [], designSpanFt: null, missing: [`nds: ${edition.reason}`], skipped: [], sources: [], nds: null };
  // The clear span plus half the bearing at each end, as struct.wood_beam's design span (NDS 3.2.1).
  const spanFt = (i.clear_span_in + i.bearing_length_in) / 12;
  const skipped: string[] = [];
  const all: { size: WoodSize; set: WoodValueSet }[] = [];
  for (const set of i.value_sets) {
    const made = sizesOf(set, i.plies);
    skipped.push(...made.skipped);
    for (const size of made.sizes) all.push({ size, set });
  }
  all.sort((a, b) => a.size.depthIn - b.size.depthIn || a.size.plies * a.size.thicknessIn - b.size.plies * b.size.thicknessIn);

  const candidates: HeaderCandidate[] = all.map(({ size, set }) => {
    const breadthIn = r3(size.plies * size.thicknessIn);
    const none = { size, breadthIn, selfWeightPlf: 0, checks: [], governing: null, reactionLb: null, beamInput: null };
    if (i.max_depth_in !== undefined && size.depthIn > i.max_depth_in + 1e-6) return { ...none, outcome: "excluded", reason: `${size.depthIn} in. deep: deeper than the ${r3(i.max_depth_in)} in. between the head and the top plates` };
    if (i.max_breadth_in !== undefined && breadthIn > i.max_breadth_in + 1e-6) return { ...none, outcome: "excluded", reason: `${breadthIn} in. wide: wider than the ${r3(i.max_breadth_in)} in. wall` };
    if (set.family === "sawn_lumber" && size.sizeFactorFb === undefined) return { ...none, outcome: "excluded", reason: `set ${set.id} gives no size factor CF on Fb for ${size.nominal}` };
    if (set.family === "glulam") return { ...none, outcome: "excluded", reason: "glulam is not designed here" };
    const selfWeightPlf = i.self_weight === "included_in_dead" ? 0 : (i.self_weight.density_pcf * breadthIn * size.depthIn) / 144;
    const beam = woodBeamInputSchema.safeParse({
      mark: `${i.mark ?? "Header"} ${size.label}`,
      material: set.family === "sawn_lumber" ? "sawn_lumber" : "structural_composite_lumber",
      thickness_in: size.thicknessIn,
      depth_in: size.depthIn,
      plies: size.plies,
      span_ft: spanFt,
      dead_plf: i.dead_plf + selfWeightPlf,
      live_plf: i.live_plf,
      point_loads: i.point_loads,
      load_duration_factor: i.load_duration_factor,
      fb_psi: set.fb_psi, fv_psi: set.fv_psi, fc_perp_psi: set.fc_perp_psi, e_psi: set.e_psi, emin_psi: set.emin_psi,
      design_value_source: sourceLine(set).slice(0, 300),
      ...(set.family === "sawn_lumber" ? { size_factor: size.sizeFactorFb } : { volume_factor: size.volumeFactor }),
      incised: i.incised,
      wet_service: i.wet_service,
      ...(i.cm_fb !== undefined ? { cm_fb: i.cm_fb } : {}), ...(i.cm_fv !== undefined ? { cm_fv: i.cm_fv } : {}),
      ...(i.cm_fc_perp !== undefined ? { cm_fc_perp: i.cm_fc_perp } : {}), ...(i.cm_e !== undefined ? { cm_e: i.cm_e } : {}),
      sustained_temperature_f: i.sustained_temperature_f,
      compression_edge: i.compression_edge,
      ...(i.unbraced_length_ft !== undefined ? { unbraced_length_ft: i.unbraced_length_ft } : {}),
      plies_buckle_as_one: size.plies > 1 && i.plies_buckle_as_one,
      bearing_length_in: i.bearing_length_in,
      // The header ends at the jack studs' outer faces: no bearing area factor.
      bearing_end_distance_in: 0,
      live_deflection_limit: i.live_deflection_limit,
      total_deflection_limit: i.total_deflection_limit,
      ...(i.creep_factor !== undefined ? { creep_factor: i.creep_factor } : {}),
    });
    if (!beam.success) return { ...none, selfWeightPlf, outcome: "invalid", reason: `the wood beam check refused this size: ${issuesOf(beam.error).join("; ")}` };
    const result = woodBeam(beam.data);
    const checks = checkRows(result);
    const governing = checks.reduce((a, c) => (c.utilisation > a.utilisation ? c : a));
    const over = checks.filter((c) => !c.within);
    return {
      size, breadthIn, selfWeightPlf, checks, governing, beamInput: beam.data, reactionLb: Math.max(result.startReactionLb, result.endReactionLb),
      outcome: over.length === 0 ? "passes" : "fails",
      reason: over.length === 0 ? `within every check; ${governing.label.toLowerCase()} governs at ${governing.utilisation.toFixed(3)}` : `over: ${over.map((c) => `${c.label.toLowerCase()} ${c.utilisation.toFixed(3)}`).join(", ")}`,
    };
  });
  const selected = candidates.find((c) => c.outcome === "passes") ?? null;
  return citedTo(edition.edition, {
    mark: i.mark ?? "Header",
    status: selected ? "selected" : "none_passes",
    selected, candidates, designSpanFt: spanFt, missing: [], skipped,
    sources: i.value_sets.map(sourceLine),
    nds: { edition: edition.edition, source: edition.source },
  });
}

/** The framing's header size label for a selected candidate: "2-2x10" for sawn plies; composite lumber has no framing label yet. */
export function framingHeaderSize(c: HeaderCandidate): string | null {
  return c.size.family === "sawn_lumber" && c.size.nominal ? (c.size.plies === 1 ? c.size.nominal : `${c.size.plies}-${c.size.nominal}`) : null;
}
