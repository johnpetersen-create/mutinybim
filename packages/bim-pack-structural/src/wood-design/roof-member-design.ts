// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import type { CalcIssue, CalcValue } from "../aci-concrete";
import { woodBeamInputSchema, type WoodBeamParsed, type WoodBeamResult } from "../wood-beam";
import { runWoodBeam, WOOD_BEAM_EDITION_NOTE, WOOD_BEAM_NOT_CHECKED } from "../wood-beam-calc";
import { citedTo } from "./nds-cite";
import { ndsBasisSchema, ndsRuleFor } from "./nds-edition";

/**
 * `struct.wood_roof_member`: one sawn member of a wood roof (a rafter, tail
 * rafter, trimmer, header or ridge beam piece) checked as a simply supported
 * rectangular beam with struct.wood_beam, under the project's NDS Code of
 * Record.
 *
 * A rafter is sloped. Under gravity loads it is checked as the equivalent
 * beam along its own axis:
 *
 * - span along the slope: L = Lh · √(1 + r²), where Lh is the horizontal
 *   distance between bearing centres and r the slope (rise over run);
 * - load square to the member, per foot of its length: w = wh · cos²θ for a
 *   load stated per foot of horizontal projection (roof live, snow), or
 *   w = ws · cosθ for one stated per foot along the slope (the roof's own
 *   weight), with cosθ = 1 / √(1 + r²). Bending (w L² / 8 = wh Lh² / 8),
 *   shear and deflection square to the member then follow from wood_beam;
 * - bearing: the seat is cut level on the plate, so the vertical reaction
 *   R = wh Lh / 2 bears on the seat's horizontal length s. wood_beam divides
 *   the reaction square to the member (R cosθ) by its bearing length, so it is
 *   given s · cosθ, which gives the same stress R / (b · s). It is compared
 *   with Fc⊥; the seat is loaded at an angle to the grain, where the NDS
 *   allows more (Hankinson), so this is conservative.
 *
 * The axial force along a sloped member is not checked: a rafter framed into
 * a ridge beam carries little, and one on a ridge board is not designed here
 * (it needs ties, which are not framed). A level member (a ridge beam piece,
 * a header) has r = 0 and is an ordinary horizontal beam.
 *
 * The framing gives the geometry (horizontal span, slope, plies, dressed
 * size, seat). The engineer states the loads in plf with their basis and
 * source, the five design values and their source, how the compression edge
 * is held, and the deflection limits. Nothing is defaulted from a code table.
 * The run is refused unless the stated NDS edition is one this calc
 * implements (2018 or 2024).
 */

export const WOOD_ROOF_MEMBER_CALC_ID = "struct.wood_roof_member";
export const WOOD_ROOF_MEMBER_VERSION = "1.0.0";
export const ROOF_DESIGN_ROLES = ["rafter", "tail_rafter", "trimmer", "header", "ridge_beam"] as const;

export const WOOD_ROOF_MEMBER_NOT_CHECKED =
  "Not checked: the axial force along a sloped member, rafters on a ridge board (they need ties, not framed here), hips, valleys and jack rafters, manufactured trusses (designed by their supplier), the overhang past the low seat (its relief is ignored, which is conservative for the span), wind uplift and its connections, unbalanced snow and drifts unless stated, continuous members, hangers, ties and other connections, notches and holes, load combinations beyond dead plus one live or snow load and dead alone.";

const ROOF_ONLY = ["nds", "member_key", "role", "load_source", "load_basis", "horizontal_span_ft", "slope", "bearing_seat_in", "stated_bearing_at", "dead_plf", "live_plf"] as const;

/** The geometry fields the roof framing gives: a design must carry the framing's own values. */
export const ROOF_GEOMETRY_KEYS = ["member_key", "role", "horizontal_span_ft", "slope", "plies", "thickness_in", "depth_in", "bearing_seat_in", "stated_bearing_at"] as const;

const plf = (what: string) => z.number({ error: `State ${what} in plf` }).finite().nonnegative().max(20_000);
const head = z.object({
  nds: ndsBasisSchema,
  member_key: z.string({ error: "State member_key: the roof framing member this design is for" }).trim().min(1).max(120),
  role: z.enum(ROOF_DESIGN_ROLES, { error: `State role: one of ${ROOF_DESIGN_ROLES.join(", ")}` }),
  load_source: z.string({ error: "State load_source: where the dead and live or snow loads come from (the load, spacing and the document)" }).trim().min(3).max(300),
  load_basis: z.enum(["horizontal", "along_slope"], { error: "State load_basis: horizontal (per foot of horizontal projection: roof live, snow) or along_slope (per foot along the member: its own weight)" }),
  horizontal_span_ft: z.number({ error: "State horizontal_span_ft: the horizontal distance between bearing centres, from the framing" }).finite().positive().max(100),
  slope: z.number({ error: "State slope: rise over run, from the framing" }).finite().min(0).max(2),
  bearing_seat_in: z.number({ error: "State bearing_seat_in: the horizontal seat at the shorter bearing, from the framing (or the hanger's)" }).finite().positive().max(48),
  /** The ends that hang, so the engineer's stated seat is used there. */
  stated_bearing_at: z.string().trim().min(1).max(300).optional(),
  dead_plf: plf("dead_plf"),
  live_plf: plf("live_plf: the roof live or snow load"),
});

function splitInput(v: Record<string, unknown>): { readonly head: Record<string, unknown>; readonly beam: Record<string, unknown>; readonly stray: readonly string[] } {
  const h: Record<string, unknown> = {};
  const beam: Record<string, unknown> = {};
  const stray: string[] = [];
  for (const [k, x] of Object.entries(v)) {
    if ((ROOF_ONLY as readonly string[]).includes(k)) h[k] = x;
    else if (k === "span_ft" || k === "bearing_length_in") stray.push(k);
    else beam[k] = x;
  }
  return { head: h, beam, stray };
}

export interface RoofMemberConversion {
  readonly slope: number;
  readonly cos: number;
  readonly spanFt: number;
  readonly deadPlf: number;
  readonly livePlf: number;
  readonly bearingIn: number;
}

/** The sloped member as the equivalent beam along its axis. */
export function roofMemberConversion(h: { readonly slope: number; readonly horizontal_span_ft: number; readonly load_basis: "horizontal" | "along_slope"; readonly dead_plf: number; readonly live_plf: number; readonly bearing_seat_in: number }): RoofMemberConversion {
  const cos = 1 / Math.sqrt(1 + h.slope * h.slope);
  const k = h.load_basis === "horizontal" ? cos * cos : cos;
  const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
  return { slope: h.slope, cos: r4(cos), spanFt: r4(h.horizontal_span_ft / cos), deadPlf: r4(h.dead_plf * k), livePlf: r4(h.live_plf * k), bearingIn: r4(h.bearing_seat_in * cos) };
}

const beamOf = (h: z.infer<typeof head>, beam: Record<string, unknown>) => {
  const c = roofMemberConversion(h);
  return { conversion: c, beam: { ...beam, span_ft: c.spanFt, dead_plf: c.deadPlf, live_plf: c.livePlf, bearing_length_in: c.bearingIn } };
};

export const roofMemberInputSchema = z.record(z.string(), z.unknown()).superRefine((v, ctx) => {
  const { head: h, beam, stray } = splitInput(v);
  for (const k of stray) ctx.addIssue({ code: "custom", path: [k], message: `${k} comes from the framing: state horizontal_span_ft, slope and bearing_seat_in` });
  const a = head.safeParse(h);
  if (!a.success) { for (const issue of a.error.issues) ctx.addIssue({ code: "custom", path: issue.path, message: issue.message }); return; }
  const b = woodBeamInputSchema.safeParse(beamOf(a.data, beam).beam);
  if (!b.success) for (const issue of b.error.issues) ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
});
export type RoofMemberInput = z.input<typeof roofMemberInputSchema>;

export type RoofMemberDesign =
  | { readonly ok: true; readonly role: (typeof ROOF_DESIGN_ROLES)[number]; readonly memberKey: string; readonly loadSource: string; readonly loadBasis: "horizontal" | "along_slope"; readonly statedBearingAt: string | null; readonly nds: { readonly edition: string; readonly source: string }; readonly conversion: RoofMemberConversion; readonly stated: { readonly deadPlf: number; readonly livePlf: number; readonly horizontalSpanFt: number; readonly seatIn: number }; readonly beam: WoodBeamParsed; readonly output: CalcOutput<WoodBeamResult> }
  | { readonly ok: false; readonly missing: readonly string[] };

/** Run a roof member design on its input; refused in words when anything is missing or the NDS edition is not implemented. */
export function designRoofMember(raw: unknown): RoofMemberDesign {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, missing: ["The input must be an object."] };
  const { head: h, beam, stray } = splitInput({ ...raw });
  const a = head.safeParse(h);
  const missing = [...stray.map((k) => `${k}: comes from the framing: state horizontal_span_ft, slope and bearing_seat_in`), ...(a.success ? [] : a.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`))];
  if (!a.success || missing.length) return { ok: false, missing };
  const { conversion, beam: equivalent } = beamOf(a.data, beam);
  const b = woodBeamInputSchema.safeParse(equivalent);
  if (!b.success) return { ok: false, missing: b.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`) };
  if (b.data.point_loads.length) return { ok: false, missing: ["point_loads: not taken on a roof member here; state the loads as plf"] };
  const rule = ndsRuleFor(a.data.nds, WOOD_ROOF_MEMBER_CALC_ID);
  if (!rule.ok) return { ok: false, missing: [`nds: ${rule.reason}`] };
  return {
    ok: true, role: a.data.role, memberKey: a.data.member_key, loadSource: a.data.load_source, loadBasis: a.data.load_basis, statedBearingAt: a.data.stated_bearing_at ?? null,
    nds: { edition: rule.edition, source: rule.source }, conversion,
    stated: { deadPlf: a.data.dead_plf, livePlf: a.data.live_plf, horizontalSpanFt: a.data.horizontal_span_ft, seatIn: a.data.bearing_seat_in },
    beam: b.data, output: citedTo(rule.edition, runWoodBeam(b.data)),
  };
}

export function roofMemberPasses(d: Extract<RoofMemberDesign, { ok: true }>): boolean {
  return d.output.values.find((x) => x.key === "passes")?.value === true;
}

type Citation = CalcValue["cite"][number];
const ndsCite = (n: { readonly edition: string; readonly source: string }): Citation => ({ source: "design_criteria", code: "NDS Code of Record", edition: n.edition, clause: "stated", detail: n.source.slice(0, 300), text: `NDS ${n.edition} Code of Record: ${n.source.slice(0, 300)}` });
const stated = (code: string, detail: string): Citation => ({ source: "design_criteria", code, edition: null, clause: "stated", detail, text: `${code}: ${detail}` });
const mech = stated("Statics", "a simply supported member on a slope under vertical load");

export const WOOD_ROOF_MEMBER_REVIEW =
  "A design aid, not a finding of NDS compliance. It checks one sawn roof member as a simply supported beam to the NDS edition it names, and only what it lists: compare the loads, the design values and every result with the project's own calculations before relying on it. It runs only when the input names NDS 2018 or 2024 as the project's Code of Record, with its source.";

const n3 = (v: number) => String(Math.round(v * 1000) / 1000);

export function runRoofMember(raw: unknown): CalcOutput<WoodBeamResult | null> {
  const d = designRoofMember(raw);
  if (!d.ok) {
    return {
      values: [{ key: "passes", label: "Every check listed is within its limit", value: false, unit: null, cite: [] }, { key: "status", label: "Design status", value: "incomplete", unit: null, cite: [] }],
      steps: [],
      issues: [{ severity: "info", message: WOOD_ROOF_MEMBER_REVIEW, cite: [] }, ...d.missing.map((m): CalcIssue => ({ severity: "error", message: m, cite: [] }))],
      detail: null,
    };
  }
  const o = d.output;
  const c = d.conversion;
  const factor = d.loadBasis === "horizontal" ? "cos²θ" : "cosθ";
  const steps = [
    { label: "Slope", detail: `r = ${n3(c.slope)} (${n3(c.slope * 12)}/12); cosθ = 1/√(1 + r²) = ${n3(c.cos)}`, cite: [mech] },
    { label: "Span along the slope", detail: `L = Lh / cosθ = ${n3(d.stated.horizontalSpanFt)} / ${n3(c.cos)} = ${n3(c.spanFt)} ft`, cite: [mech] },
    { label: "Load square to the member", detail: `w = w × ${factor} (stated ${d.loadBasis === "horizontal" ? "per foot of horizontal projection" : "per foot along the slope"}): dead ${n3(d.stated.deadPlf)} → ${n3(c.deadPlf)} plf, live or snow ${n3(d.stated.livePlf)} → ${n3(c.livePlf)} plf`, cite: [mech] },
    { label: "Seat as a bearing length", detail: `the level seat s = ${n3(d.stated.seatIn)} in.; given to the beam as s × cosθ = ${n3(c.bearingIn)} in., so its reaction square to the member over that length is the vertical reaction over the seat`, cite: [mech] },
  ];
  const extra: CalcValue[] = [
    { key: "status", label: "Design status", value: roofMemberPasses(d) ? "passes" : "fails", unit: null, cite: o.values.find((x) => x.key === "passes")?.cite ?? [ndsCite(d.nds)] },
    { key: "nds_edition", label: "NDS edition (the project's Code of Record)", value: d.nds.edition, unit: null, cite: [ndsCite(d.nds)] },
    { key: "member", label: "Roof framing member", value: `${d.memberKey} (${d.role.replace("_", " ")})`, unit: null, cite: [stated("Roof framing", "geometry from the derived roof framing")] },
    { key: "load_source", label: "Load source", value: d.loadSource, unit: null, cite: [stated("Stated loads", d.loadSource)] },
    ...(d.statedBearingAt ? [{ key: "stated_bearing_at", label: "Seat length stated by the engineer at", value: d.statedBearingAt, unit: null, cite: [stated("Stated bearing", d.statedBearingAt)] }] : []),
    { key: "sloped_span_ft", label: "Span along the slope", value: c.spanFt, unit: "ft", cite: [mech] },
  ];
  return {
    values: [...extra, ...o.values.filter((x) => x.key !== "status")],
    steps: [...steps, ...o.steps],
    issues: [{ severity: "info", message: WOOD_ROOF_MEMBER_REVIEW, cite: [] }, { severity: "info", message: WOOD_ROOF_MEMBER_NOT_CHECKED, cite: [] }, ...o.issues.filter((x) => x.message !== WOOD_BEAM_NOT_CHECKED && x.message !== WOOD_BEAM_EDITION_NOTE)],
    detail: o.detail,
  };
}

export const WOOD_ROOF_MEMBER_EXAMPLE: Record<string, unknown> = {
  nds: { edition: "2018", source_reference: "SAMPLE: the project's NDS Code of Record, for the worked example" },
  member_key: "R5-f0",
  role: "rafter",
  load_source: "SAMPLE: 20 psf roof live on plan and 12 psf dead on plan, at 16 in. spacing",
  load_basis: "horizontal",
  horizontal_span_ft: 11.833,
  slope: 0.5,
  bearing_seat_in: 4,
  dead_plf: 16,
  live_plf: 26.67,
  material: "sawn_lumber",
  thickness_in: 1.5,
  depth_in: 7.25,
  plies: 1,
  fb_psi: 900,
  fv_psi: 180,
  fc_perp_psi: 625,
  e_psi: 1_600_000,
  emin_psi: 580_000,
  design_value_source: "SAMPLE numbers, not a real species or grade",
  size_factor: 1.2,
  repetitive_member: true,
  compression_edge: "continuously_braced",
  live_deflection_limit: 240,
  total_deflection_limit: 180,
};

export const WOOD_ROOF_MEMBER_CALC = defineCalc({
  id: WOOD_ROOF_MEMBER_CALC_ID,
  version: WOOD_ROOF_MEMBER_VERSION,
  domain: "struct",
  title: "Wood roof member (NDS 2018 or 2024, ASD)",
  summary:
    "One sawn member of a wood roof (rafter, tail rafter, trimmer, header or ridge beam piece) as a simply supported rectangular beam with struct.wood_beam: the span along the slope, the load square to the member and the level seat as its bearing, then bending with beam stability, shear, bearing and deflection. The roof framing gives the geometry; the engineer states the loads, their basis and source, the design values and their source, and the limits. Runs only under a confirmed NDS 2018 Code of Record. Axial force, rafters on a ridge board, hips, valleys, jacks and trusses are not designed here. A design aid, not a finding of NDS compliance.",
  codeFamily: null,
  needsModel: false,
  input: roofMemberInputSchema,
  example: WOOD_ROOF_MEMBER_EXAMPLE,
  run: (input) => runRoofMember(input),
});
