// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { fmt, passes, ratio, round, type CalcIssue, type CalcStep, type CalcValue, type Check } from "../aci-concrete";
import { measure, say } from "../calc-words";
import { ndsCiter, type NdsEdition } from "../wood-design/nds-cite";
import { ndsBasisSchema, ndsRuleFor } from "../wood-design/nds-edition";
import { adjustedValues, memberGlulamSchema, memberSourceLine, sectionOf, serviceProblems, serviceShape } from "../wood-member/member-material";
import { sawnValueSetSchema, sclValueSetSchema } from "../wood-design/wood-materials";
import type { LoadCombination } from "../wood-member/load-combinations";
import { refusedOutput } from "./connection-calc";

/**
 * `struct.wood_connected_member`: the wood member at a connection, as NDS
 * 11.1.2 asks for beside the fasteners' own value.
 *
 * - A pull along the grain: the net section (3.1.2, 3.8.1, Appendix E.2), row
 *   tear-out (E.3) and group tear-out (E.4). Appendix E is not mandatory: it is
 *   the one method 11.1.2 names.
 * - Shear in a bending member at the connection that holds it (2018 3.4.3.3,
 *   2024 3.4.4.1), or at a concealed hanger, taken as a notch (3.4.3.2; 3.4.3.1).
 *
 * The fastener's or product's capacity stands beside the member's, never in
 * it, and the worse of the two is the connection's. With either side missing
 * the result is incomplete. The fasteners' own end, edge and row distances
 * are in `struct.wood_connection`, or in the product's source.
 */

export const WOOD_CONNECTED_MEMBER_CALC_ID = "struct.wood_connected_member";
const CALC_ID = WOOD_CONNECTED_MEMBER_CALC_ID;
const needed = (what: string) => ({ error: `State ${what}` });
const inches = (what: string, max: number) => z.number(needed(`${what}, in inches`)).finite().positive().max(max);
const words = (what: string) => z.string(needed(what)).trim().min(3).max(300);

const tension = z.strictObject({
  /** Reference Ft as its source gives it for this size, its size or volume factor included. */
  ft_psi: z.number(needed("the reference Ft for this size, its size or volume factor included")).finite().positive().max(5_000),
  ft_source: words("the source of Ft"),
  cm_ft: z.number().finite().positive().max(1).optional(),
  /** The hole, not the fastener: a bolt hole is larger than its bolt. */
  hole_in: inches("the hole's diameter", 3),
  /** Fasteners in each row along the grain, from one edge to the other. */
  rows: z.array(z.number().int().min(1).max(30)).min(1, "Give the number of fasteners in each row").max(8),
  spacing_in_row_in: inches("the spacing between fasteners in a row", 60).optional(),
  row_spacing_in: inches("the spacing between rows", 24).optional(),
  end_distance_in: inches("the distance from the last fastener to the end the load pulls toward", 120),
  /** Which faces the fasteners go through: the pack's thickness, or its depth. */
  through: z.enum(["thickness", "depth"]).default("thickness"),
  /** Appendix E takes the member's whole thickness: false for a screw or nail that stops inside. */
  goes_through: z.boolean(needed("whether the fasteners go all the way through the member (goes_through)")),
  /** 3.1.3: hardware on one face pulls off the member's centre, which bends it. */
  off_center: z.union([z.literal("none"), z.literal("not_checked"), z.strictObject({ checked_in: words("where the bending from the pull off centre is checked") })], needed("whether the pull is on the member's centre: \"none\", \"not_checked\" or { checked_in }")),
});
const shear = z.strictObject({
  /** `fasteners`: held by bolts, lag screws, split rings or shear plates. `concealed_hanger`: seated on a slot or a concealed hanger. */
  held_by: z.enum(["fasteners", "concealed_hanger"], needed("what holds the member: fasteners or concealed_hanger")),
  /** For bolts and lag screws: the depth less the distance from the unloaded edge to the nearest fastener's centre (its edge for a ring or plate). For a hanger: the depth left. */
  effective_depth_in: inches("the effective depth de at the connection", 48),
  /** From the member's end to the connection. Nearer than five depths the shear is reduced again. */
  from_end_in: z.number(needed("the distance from the member's end to the connection, in inches")).finite().min(0).max(1_200),
});
const demand = z.strictObject({
  name: z.string().trim().min(1).max(120),
  lb: z.number(needed("the load in pounds")).finite().positive().max(1_000_000),
  /** ASD: the load duration factor CD (Table 2.3.2). LRFD: the time effect factor (Table N3). */
  load_factor: z.number(needed("the load duration factor (ASD) or the time effect factor (LRFD)")).finite().min(0.5).max(1.6),
  /** What the fasteners or the product carry under this same load. */
  fastener_lb: z.number().finite().positive().max(1_000_000).optional(),
  source: words("where the load comes from"),
});

export const woodConnectedMemberInputSchema = z.strictObject({
  mark: z.string().trim().min(1).max(80).optional(),
  nds: ndsBasisSchema,
  method: z.enum(["ASD", "LRFD"], needed("the design method: ASD or LRFD")),
  values: z.discriminatedUnion("family", [sawnValueSetSchema, sclValueSetSchema, memberGlulamSchema], { error: "State the family: sawn_lumber, lvl, psl, lsl or glulam" }),
  nominal: z.string().trim().max(20).optional(),
  thickness_in: z.number().finite().min(0.75).max(24).optional(),
  depth_in: z.number().finite().min(1.5).max(48).optional(),
  plies: z.number().int().min(1).max(6).default(1),
  demands: z.array(demand).min(1, "Give the connection a load").max(60),
  /** What the fastener side is: a product and its source, or a struct.wood_connection run. */
  fastener: z.strictObject({ what: words("what the fastener side is"), source: words("the source of its capacity") }).optional(),
  tension: tension.optional(),
  shear: shear.optional(),
  /** 3.8.2: does the connection pull the wood apart across its grain, such as a load hung low on a beam? */
  across_grain: z.union([z.literal("none"), z.literal("unreinforced"), z.strictObject({ reinforced_by: words("the reinforcement and where it is designed") })], needed("whether the connection pulls across the grain: \"none\", \"unreinforced\" or { reinforced_by }")),
  ...serviceShape,
}).superRefine((v, ctx) => {
  const bad = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
  if (Number(v.tension !== undefined) + Number(v.shear !== undefined) !== 1) bad(["tension"], "State one: tension for a pull along the grain, or shear for a bending member held at its connection");
  for (const p of serviceProblems(v, v.values.family, ["cm_fv"])) bad([p.path], p.message);
  const t = v.tension;
  if (t) {
    if (v.wet_service && t.cm_ft === undefined) bad(["tension", "cm_ft"], "Wet service needs the CM on Ft from the source of the design values (1.0 when it gives no reduction)");
    if (!v.wet_service && t.cm_ft !== undefined) bad(["tension", "cm_ft"], "Set wet_service to true to use a wet service factor");
    if (Math.max(...t.rows) > 1 && t.spacing_in_row_in === undefined) bad(["tension", "spacing_in_row_in"], "State the spacing between fasteners in a row");
    if (t.rows.length > 1 && t.row_spacing_in === undefined) bad(["tension", "row_spacing_in"], "State the spacing between rows");
    if (t.row_spacing_in !== undefined && t.row_spacing_in <= t.hole_in) bad(["tension", "row_spacing_in"], "The rows' holes run into each other");
    if (t.spacing_in_row_in !== undefined && t.spacing_in_row_in <= t.hole_in) bad(["tension", "spacing_in_row_in"], "The holes in a row run into each other");
  }
  if (v.method === "LRFD") v.demands.forEach((d, k) => { if (d.load_factor > 1) bad(["demands", k, "load_factor"], "An LRFD time effect factor at a connection is at most 1.0"); });
});
export type WoodConnectedMemberInput = z.input<typeof woodConnectedMemberInputSchema>;
export type WoodConnectedMemberParsed = z.output<typeof woodConnectedMemberInputSchema>;

/** One side of the connection against the loads: its worst. */
export interface ConnectionSide {
  readonly utilisation: number;
  readonly demandLb: number;
  readonly capacityLb: number;
  readonly load: string;
}
export interface ConnectedMemberResult {
  readonly status: "passes" | "fails" | "incomplete";
  readonly sizeLabel: string;
  /** Null while something on that side is open: a part-checked side has no result. */
  readonly member: ConnectionSide | null;
  readonly fastener: ConnectionSide | null;
  /** Which side is the worse; null until both are checked. */
  readonly governs: "member" | "fastener" | null;
  readonly checks: readonly (Check & { readonly wordsMetric: string })[];
  readonly open: readonly string[];
}

/** NDS Tables N1 and N2 for tension: KF 2.70 and phi 0.80, as struct.wood_beam_column uses. */
const LRFD_FT = 2.7 * 0.8;
/** Glulam shear at connections and notches, 5.3.10. */
const CVR = 0.72;

/** Pure: parsed input to both sides of the connection, or what stops it. */
export function woodConnectedMember(i: WoodConnectedMemberParsed, edition: NdsEdition): { readonly ok: true; readonly result: ConnectedMemberResult } | { readonly ok: false; readonly missing: readonly string[] } {
  const cite = ndsCiter(edition);
  const section = sectionOf(i.values, i);
  if (typeof section === "string") return { ok: false, missing: [section] };
  const adj = adjustedValues(i.values, section, i, i.method);
  if (typeof adj === "string") return { ok: false, missing: [adj] };
  const glulam = i.values.family === "glulam";
  const comb = (f: number): LoadCombination => ({ clause: "stated", name: "stated", factors: {}, cd: f, lambda: f });
  const fv = (f: number) => adj.fv(comb(f)) * (glulam ? CVR : 1);
  const open: string[] = [];
  const checks: (Check & { wordsMetric: string })[] = [];
  const lb = (v: number) => measure(v, "lb", 0);
  const inch = (v: number) => measure(v, "in", 2);
  const psi = (v: number) => measure(v, "psi", 0);
  interface Limit { readonly key: string; readonly label: string; readonly lb: (f: number) => number; readonly how: (f: number) => Parameters<typeof say>[0]; readonly cite: Check["cite"] }
  const limits: Limit[] = [];
  const cvr = glulam ? [cite("5.3.10", "shear reduction factor for glulam at a connection")] : [];

  const t = i.tension;
  if (t) {
    const [thick, across] = t.through === "thickness" ? [section.breadthIn, section.depthIn] : [section.depthIn, section.breadthIn];
    const ft = (f: number) => t.ft_psi * f * (i.method === "LRFD" ? LRFD_FT : 1) * (t.cm_ft ?? 1) * (adj.factors.ctStrength ?? 1) * (adj.factors.ci ?? 1);
    const n = t.rows.length;
    const gap = t.row_spacing_in ?? 0;
    // One hole from every row: right for rows in line, and on the safe side where they are staggered (3.1.2.2).
    const net = thick * (across - n * t.hole_in);
    if (across - (n - 1) * gap - t.hole_in <= 0 || net <= 0) return { ok: false, missing: [`${n} row${n === 1 ? "" : "s"} of ${t.hole_in} in. holes do not fit across ${fmt(across)} in. of wood`] };
    limits.push({
      key: "net_section", label: "Member: net section in tension", lb: (f) => ft(f) * net, cite: [cite("3.8.1", "tension parallel to grain on the net section"), cite("3.1.2", "net section area"), cite("E.2", "net section capacity at a connection")],
      how: (f) => (w) => w`Ft' ${psi(ft(f))} psi on ${measure(net, "in²")} in² net`,
    });
    if (t.goes_through) {
      const rowLb = (count: number, f: number) => count * fv(f) * thick * (count > 1 ? Math.min(t.end_distance_in, t.spacing_in_row_in ?? Infinity) : t.end_distance_in);
      const all = (f: number) => t.rows.reduce((s, c) => s + rowLb(c, f), 0);
      const critical = t.rows.some((c) => c > 1) ? Math.min(t.end_distance_in, t.spacing_in_row_in ?? Infinity) : t.end_distance_in;
      limits.push({ key: "row_tear_out", label: "Member: row tear-out", lb: all, cite: [cite("E.3", "row tear-out"), cite("11.1.2", "local stresses at connections"), ...cvr], how: (f) => (w) => w`rows of ${t.rows.join(", ")}, least shear length ${inch(critical)} in., Fv' ${psi(fv(f))} psi on ${inch(thick)} in.` });
      if (n > 1) {
        const group = thick * (n - 1) * (gap - t.hole_in);
        const first = t.rows[0] ?? 0;
        const last = t.rows[n - 1] ?? 0;
        limits.push({ key: "group_tear_out", label: "Member: group tear-out", lb: (f) => (rowLb(first, f) + rowLb(last, f)) / 2 + ft(f) * group, cite: [cite("E.4", "group tear-out"), cite("11.1.2", "local stresses at connections"), ...cvr], how: (f) => (w) => w`half of each outer row and Ft' ${psi(ft(f))} psi on ${measure(group, "in²")} in² between them` });
      }
    } else open.push("The fasteners stop inside the member. Appendix E's tear-out equations take its whole thickness, so row and group tear-out are not checked here: work them out for these fasteners, or have the product's source cover them.");
    if (t.off_center === "not_checked") open.push(`The pull is off the member's centre and the bending it causes is not checked (NDS 3.1.3). Check it, for example with struct.wood_beam_column, and state where in off_center.`);
  }

  const s = i.shear;
  if (s) {
    const d = section.depthIn;
    const de = s.effective_depth_in;
    if (de > d + 1e-6) return { ok: false, missing: [`the effective depth ${fmt(de)} in. is more than the member's ${fmt(d)} in.`] };
    const near = s.held_by === "concealed_hanger" || s.from_end_in < 5 * d;
    const base = s.held_by === "concealed_hanger" ? cite("3.4.3.2", "shear at a notch, which a concealed hanger is taken as") : cite("3.4.3.3", `shear at a connection ${near ? "within" : "at least"} five depths ${near ? "of" : "from"} the end`);
    limits.push({
      key: "connection_shear", label: "Member: shear at the connection", lb: (f) => (2 / 3) * fv(f) * section.breadthIn * de * (near ? (de / d) ** 2 : 1), cite: [base, cite("11.1.2", "members checked at connections"), ...cvr],
      how: (f) => (w) => w`2/3 Fv' b de${near ? " (de/d)^2" : ""}: Fv' ${psi(fv(f))} psi, b ${inch(section.breadthIn)} in., de ${inch(de)} in. of ${inch(d)} in.`,
    });
  }
  if (i.across_grain === "unreinforced") open.push("The connection pulls the wood apart across its grain and nothing holds it together. The NDS gives no design value for that (3.8.2): move the fasteners above the neutral axis, or reinforce it.");

  const worst = (list: readonly ConnectionSide[]) => list.reduce<ConnectionSide | null>((a, x) => (a && a.utilisation >= x.utilisation ? a : x), null);
  const sides: ConnectionSide[] = [];
  for (const l of limits) {
    const rows = i.demands.map((k) => ({ k, cap: l.lb(k.load_factor) }));
    const top = rows.reduce((a, x) => (x.k.lb / x.cap > a.k.lb / a.cap ? x : a));
    sides.push({ utilisation: top.k.lb / top.cap, demandLb: top.k.lb, capacityLb: top.cap, load: top.k.name });
    checks.push({ key: l.key, label: l.label, utilisation: top.k.lb / top.cap, cite: l.cite, ...say((w, metric) => `${w`${lb(top.k.lb)} lb vs ${lb(top.cap)} lb`} (${top.k.name}): ${l.how(top.k.load_factor)(w, metric)}`) });
  }
  const memberOpen = open.length > 0;
  const unpaired = i.demands.filter((k) => k.fastener_lb === undefined);
  if (!i.fastener || unpaired.length) open.push(i.fastener ? `${i.fastener.what} has no capacity for ${unpaired.slice(0, 3).map((k) => k.name).join(", ")}${unpaired.length > 3 ? ` and ${unpaired.length - 3} more` : ""}: the fastener side is not checked.` : "No fastener or product capacity is given: the fastener side is not checked.");
  const fast = i.demands.flatMap((k) => (k.fastener_lb === undefined ? [] : [{ utilisation: k.lb / k.fastener_lb, demandLb: k.lb, capacityLb: k.fastener_lb, load: k.name }]));
  const topFast = worst(fast);
  if (topFast && i.fastener) {
    const what = i.fastener.what;
    checks.push({ key: "fasteners", label: "Fasteners or product", utilisation: topFast.utilisation, cite: [stated(what, i.fastener.source)], ...say((w) => `${w`${lb(topFast.demandLb)} lb vs ${lb(topFast.capacityLb)} lb`} (${topFast.load}): ${what}`) });
  }
  const member = memberOpen ? null : worst(sides);
  const fastener = i.fastener && !unpaired.length ? topFast : null;
  const failed = checks.some((c) => !passes(c));
  return { ok: true, result: {
    status: failed ? "fails" : open.length ? "incomplete" : "passes", sizeLabel: section.label, member, fastener,
    governs: member && fastener ? (member.utilisation >= fastener.utilisation ? "member" : "fastener") : null, checks, open,
  } };
}

type Citation = CalcValue["cite"][number];
const stated = (code: string, detail: string): Citation => ({ source: "design_criteria", code, edition: null, clause: "stated", detail, text: `${code}: ${detail}` });

export const WOOD_CONNECTED_MEMBER_NOTICE = "A design aid, not a finding of NDS compliance. Compare the loads, every stated value and each result with the project's own calculations before relying on it.";
export const WOOD_CONNECTED_MEMBER_NOT_CHECKED =
  "Not checked: the fasteners' own end, edge and row distances (struct.wood_connection, or the product's source), a load at an angle to the grain, rows at uneven spacing, timber rivets, the member away from the connection, steel side plates, and wood cut or drilled for anything else. Appendix E is the NDS's non-mandatory method.";

export function runWoodConnectedMember(raw: unknown): CalcOutput<ConnectedMemberResult | null> {
  const p = woodConnectedMemberInputSchema.safeParse(raw);
  if (!p.success) return refusedOutput(WOOD_CONNECTED_MEMBER_NOTICE, "incomplete", p.error.issues.map((x) => ({ message: `${x.path.join(".") || "input"}: ${x.message}` })));
  const i = p.data;
  const rule = ndsRuleFor(i.nds, CALC_ID);
  if (!rule.ok) return refusedOutput(WOOD_CONNECTED_MEMBER_NOTICE, "refused", [{ message: `nds: ${rule.reason}` }]);
  const o = woodConnectedMember(i, rule.edition);
  if (!o.ok) return refusedOutput(WOOD_CONNECTED_MEMBER_NOTICE, "incomplete", o.missing.map((message) => ({ message })));
  const r = o.result;
  const material = stated("Stated design values", memberSourceLine(i.values));
  const loads = stated("Stated loads", [...new Set(i.demands.map((d) => d.source))].join("; ").slice(0, 300));
  const cites = [...new Map([...r.checks.flatMap((c) => c.cite), material].map((c) => [c.text, c] as const)).values()];
  const v = (key: string, label: string, value: CalcValue["value"], unit: CalcValue["unit"], by: CalcValue["cite"] = cites): CalcValue => ({ key, label, value, unit, cite: by });
  const side = (key: string, label: string, s: ConnectionSide | null) => (s ? [v(`${key}_capacity`, `${label}: capacity for ${s.load}`, round(s.capacityLb, 0), "lbf"), v(`${key}_utilisation`, `${label}: demand ÷ capacity`, ratio(s.utilisation), "1")] : []);
  const worse = r.governs === "member" ? r.member : r.governs === "fastener" ? r.fastener : null;
  const values: CalcValue[] = [
    v("status", "Design status", r.status, null),
    v("nds_edition", "NDS edition (the project's Code of Record)", rule.edition, null, [stated("NDS Code of Record", rule.source)]),
    v("size", "Member", r.sizeLabel, null, [material]),
    ...side("member", "Wood member", r.member),
    ...side("fastener", "Fasteners or product", r.fastener),
    ...r.checks.map((c) => v(`utilisation_${c.key}`, `${c.label}: demand ÷ limit`, ratio(c.utilisation), "1", c.cite)),
    // No single number until both sides are checked: half a connection has no result.
    ...(worse ? [v("governing", "The worse side", r.governs === "member" ? "the wood member" : "the fasteners or product", null), v("max_utilisation", "Largest demand ÷ limit of the two sides", ratio(worse.utilisation), "1")] : []),
    v("passes", "Both sides are checked and within every limit listed", r.status === "passes", null),
  ];
  const steps: CalcStep[] = [
    { label: "Loads", detail: i.demands.map((d) => `${d.name} ${fmt(d.lb, 0)} lb (${i.method === "ASD" ? "CD" : "time effect"} ${fmt(d.load_factor)})`).join("; "), cite: [loads] },
    ...r.checks.map((c): CalcStep => ({ label: c.label, detail: c.words, cite: c.cite })),
  ];
  const name = i.mark ?? "Connection";
  const issues: CalcIssue[] = [
    { severity: "info", message: WOOD_CONNECTED_MEMBER_NOTICE, cite: [] },
    { severity: "info", message: WOOD_CONNECTED_MEMBER_NOT_CHECKED, cite: [] },
    ...r.open.map((m): CalcIssue => ({ severity: "error", message: `${name}: ${m}`, cite: [] })),
    ...r.checks.filter((c) => !passes(c)).map((c): CalcIssue => ({ severity: "error", message: `${name}: ${c.label} is over its limit, ${c.words}`, cite: c.cite })),
  ];
  return { values, steps, issues, detail: r };
}

/** Two 2x6 with three 5/8 in. bolts in a row, sample values. */
export const WOOD_CONNECTED_MEMBER_EXAMPLE: WoodConnectedMemberInput = {
  nds: { edition: "2018", source_reference: "SAMPLE: the project's NDS Code of Record, for the worked example" },
  mark: "Hold-down post",
  method: "ASD",
  values: {
    family: "sawn_lumber", id: "sample-hf", species: "SAMPLE species", grade: "No. 2", fb_psi: 900, fv_psi: 150, fc_psi: 1_350, fc_perp_psi: 405, e_psi: 1_300_000, emin_psi: 470_000, size_factors: { "2x6": { fb: 1.3 } },
    source: { document: "SAMPLE value set", edition: "sample", table: "sample" },
  },
  nominal: "2x6",
  plies: 2,
  tension: { ft_psi: 650, ft_source: "SAMPLE: reference Ft with its size factor", hole_in: 0.6875, rows: [3], spacing_in_row_in: 3, end_distance_in: 7, goes_through: true, off_center: { checked_in: "SAMPLE: post design C-4" } },
  demands: [{ name: "0.6D + 0.6W", lb: 3_000, load_factor: 1.6, fastener_lb: 4_000, source: "SAMPLE load" }],
  fastener: { what: "SAMPLE hold-down", source: "SAMPLE: its report" },
  across_grain: "none",
};

export const WOOD_CONNECTED_MEMBER_CALC = defineCalc({
  id: CALC_ID,
  version: "1.0.0",
  domain: "struct",
  title: "Wood member at a connection (NDS 2018 or 2024)",
  summary:
    "The wood beside the fasteners, by the NDS, 2018 or 2024, ASD or LRFD: the net section, row tear-out and group tear-out for a pull along the grain (Appendix E), or the shear in a bending member at the bolts, lag screws or concealed hanger that hold it. The fastener's or product's stated capacity is shown apart from the member's, and the worse side is the connection's. With either side unchecked the result is incomplete and gives no single ratio.",
  codeFamily: null,
  needsModel: false,
  input: woodConnectedMemberInputSchema,
  example: WOOD_CONNECTED_MEMBER_EXAMPLE,
  run: (input) => runWoodConnectedMember(input),
});
