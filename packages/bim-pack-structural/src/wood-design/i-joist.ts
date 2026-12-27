// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { CalcOutput } from "@permitzip/bim-pack/runtime";
import { fmt, passes, ratio, round, type CalcIssue, type CalcStep, type CalcValue, type Check } from "../aci-concrete";
import { CD_PERMANENT, nds } from "../wood-beam";

/**
 * A prefabricated wood I-joist as a simply supported floor member, by the
 * 2018 NDS chapter 7: moment, shear and reaction resistances, stiffness and
 * web-hole shear are the maker's, stated by the engineer with the report
 * they come from. Loads are uniform on the top flange, service is dry and
 * the top flange is held along its length; anything else is refused.
 *
 * Deflection takes bending and shear (7.4.5): 5wL⁴/384EI + wL²/K, with K the
 * shear stiffness in pounds defined by that expression. A maker who writes
 * the shear term another way gives a K that has to be converted first.
 */

const needed = (what: string) => ({ error: `State ${what}` });
const n = (what: string, min: number, max: number) => z.number(needed(what)).finite().min(min).max(max);

export const iJoistInputSchema = z.strictObject({
  span_ft: n("the design span, in feet", 1, 60),
  plies: z.literal(1, { error: "A doubled I-joist needs its maker's web fillers and fastening: this checks one joist" }),
  thickness_in: n("the flange width, in inches", 1, 6),
  depth_in: n("the joist depth, in inches", 7, 40),
  bearing_length_in: n("the bearing length at each support, in inches", 0.5, 24),
  dead_plf: n("the dead load in plf, with the joist's own weight", 0, 5_000),
  live_plf: n("the live load in plf (0 for none)", 0, 5_000),
  load_duration_factor: z.number().finite().min(0.9).max(1.6).default(1),
  moment_resistance_ftlb: n("the maker's reference moment resistance Mr, in foot-pounds", 100, 100_000),
  shear_resistance_lb: n("the maker's reference shear resistance Vr, in pounds", 100, 20_000),
  reaction_resistance_lb: n("the maker's reference end reaction Rr, in pounds, at the stated bearing", 100, 20_000),
  /** The bearing length and web stiffeners Rr was published for. */
  reaction_bearing_length_in: n("the bearing length the maker gives Rr for, in inches", 0.5, 24),
  web_stiffeners: z.boolean(needed("whether Rr is the maker's value with web stiffeners, and the joist has them")),
  ei_lb_in2: n("the maker's bending stiffness EI, in lb·in²", 1e6, 1e11),
  shear_stiffness_lb: n("the maker's shear stiffness K, in pounds, for a deflection term of wL²/K", 1e5, 1e9),
  design_value_source: z.string(needed("the maker's evaluation report or literature, its date and the joist's series")).trim().min(3).max(300),
  compression_edge: z.enum(["continuously_braced"], { error: "The compression flange must be held along its whole length: an unbraced I-joist flange is designed as a column from flange properties this calc does not take (7.3.5.3)" }),
  service: z.enum(["dry"], { error: "I-joists are for dry service unless their maker permits more (7.1.4)" }),
  /** Holes in the web, with the maker's reference shear for that hole before CD. A flange is never cut. */
  web_holes: z.array(z.strictObject({
    center_ft: z.number().finite().positive().max(60),
    width_in: z.number().finite().positive().max(36),
    shape: z.enum(["round", "rectangular"]),
    shear_resistance_lb: z.number().finite().positive().max(20_000),
  })).max(3, "Over three holes in a span their effect on deflection needs the maker's analysis (7.4.3)").default([]),
  live_deflection_limit: n("the live-load deflection limit: 360 for L/360", 60, 2000),
  total_deflection_limit: n("the total-load deflection limit: 240 for L/240", 60, 2000),
}).superRefine((v, ctx) => {
  if (v.bearing_length_in < v.reaction_bearing_length_in - 1e-9) ctx.addIssue({ code: "custom", path: ["reaction_bearing_length_in"], message: `The joist has ${v.bearing_length_in} in. of bearing: state the maker's Rr for that length or less` });
  if (v.dead_plf + v.live_plf <= 0) ctx.addIssue({ code: "custom", path: ["dead_plf"], message: "Give the joist some load" });
  v.web_holes.forEach((h, k) => {
    if (h.center_ft - h.width_in / 24 <= 0 || h.center_ft + h.width_in / 24 >= v.span_ft) ctx.addIssue({ code: "custom", path: ["web_holes", k, "center_ft"], message: "The hole is past the end of the span" });
  });
});
export type IJoistParsed = z.output<typeof iJoistInputSchema>;

export interface IJoistResult { readonly momentFtLb: number; readonly reactionLb: number; readonly liveDeflectionIn: number; readonly totalDeflectionIn: number; readonly checks: readonly Check[] }

const CREEP = 1.5;

export function iJoist(i: IJoistParsed): IJoistResult {
  const L = i.span_ft;
  const cases = [
    { name: "D + L", w: i.dead_plf + i.live_plf, live: i.live_plf, cd: i.load_duration_factor },
    ...(i.dead_plf > 0 && i.load_duration_factor > CD_PERMANENT ? [{ name: "D alone", w: i.dead_plf, live: 0, cd: CD_PERMANENT }] : []),
  ];
  // Demand and resistance grow in step with the case, so the case with the most load for its duration governs the full-span checks.
  const worst = cases.reduce((a, c) => (c.w / c.cd > a.w / a.cd ? c : a));
  const moment = (worst.w * L ** 2) / 8;
  const reaction = (worst.w * L) / 2;
  const at = `${worst.name}, CD ${worst.cd}`;
  const lb = (v: number) => `${fmt(v, 0)} lb`;
  const checks: Check[] = [
    { key: "moment", label: "Moment", utilisation: moment / (i.moment_resistance_ftlb * worst.cd), words: `${fmt(moment, 0)} vs ${fmt(i.moment_resistance_ftlb * worst.cd, 0)} lb·ft (${at})`, cite: [nds("7.3.1", "adjusted I-joist resistances")] },
    { key: "shear", label: "Shear", utilisation: reaction / (i.shear_resistance_lb * worst.cd), words: `${lb(reaction)} at the support vs ${lb(i.shear_resistance_lb * worst.cd)} (${at})`, cite: [nds("7.4.7", "I-joist shear with no reduction near the support")] },
    { key: "reaction", label: "End reaction", utilisation: reaction / (i.reaction_resistance_lb * worst.cd), words: `${lb(reaction)} vs ${lb(i.reaction_resistance_lb * worst.cd)} on ${i.reaction_bearing_length_in} in. ${i.web_stiffeners ? "with" : "without"} web stiffeners (${at})`, cite: [nds("7.4.1", "I-joist bearing values")] },
  ];
  i.web_holes.forEach((h, k) => {
    const half = h.shape === "round" ? 0 : h.width_in / 24;
    const near = h.center_ft - half;
    const far = h.center_ft + half;
    // Partial loading changes which duration governs. Apply CD once to
    // the maker's reference shear for this opening, independently of the span.
    const controlling = cases.map(({ name, live, cd }) => {
      const shear = Math.max(
        Math.abs(i.dead_plf * (L / 2 - near)) + (live * (L - near) ** 2) / (2 * L),
        Math.abs(i.dead_plf * (L / 2 - far)) + (live * far ** 2) / (2 * L),
      );
      const limit = h.shear_resistance_lb * cd;
      return { name, cd, shear, limit, utilisation: shear / limit };
    }).reduce((a, b) => a.utilisation > b.utilisation ? a : b);
    const { name, cd, shear, limit, utilisation } = controlling;
    checks.push({
      key: `web_hole_${k + 1}`, label: `Shear at web hole ${k + 1}`, utilisation,
      words: `${lb(shear)} vs ${fmt(limit, 2)} lb (${name}, reference ${fmt(h.shear_resistance_lb, 2)} lb × CD ${cd})`,
      cite: [nds("7.4.3", "critical shear at a web hole under partial span loading"), nds("2.3.2", "load duration")],
    });
  });
  const deflect = (plf: number) => {
    const w = plf / 12;
    const l = L * 12;
    return (5 * w * l ** 4) / (384 * i.ei_lb_in2) + (w * l ** 2) / i.shear_stiffness_lb;
  };
  const live = deflect(i.live_plf);
  const total = CREEP * deflect(i.dead_plf) + live;
  checks.push(
    { key: "live_deflection", label: "Live-load deflection", utilisation: live / ((L * 12) / i.live_deflection_limit), words: `${fmt(live, 3)} in. vs stated L/${i.live_deflection_limit} = ${fmt((L * 12) / i.live_deflection_limit, 3)} in.`, cite: [nds("7.4.5", "bending and shear deflection of an I-joist")] },
    { key: "total_deflection", label: "Total deflection with creep", utilisation: total / ((L * 12) / i.total_deflection_limit), words: `${CREEP} x dead + live = ${fmt(total, 3)} in. vs stated L/${i.total_deflection_limit} = ${fmt((L * 12) / i.total_deflection_limit, 3)} in.`, cite: [nds("3.5.2", "long-term deflection times the creep factor, plus short-term deflection")] },
  );
  return { momentFtLb: ((i.dead_plf + i.live_plf) * L ** 2) / 8, reactionLb: ((i.dead_plf + i.live_plf) * L) / 2, liveDeflectionIn: live, totalDeflectionIn: total, checks };
}

/** The same values, steps and issues struct.wood_beam gives, for the floor member calc to carry. */
export function runIJoist(i: IJoistParsed): CalcOutput<IJoistResult> {
  const r = iJoist(i);
  const failed = r.checks.filter((c) => !passes(c));
  const worst = r.checks.reduce((a, c) => (c.utilisation > a.utilisation ? c : a));
  const source: CalcValue["cite"][number] = { source: "design_criteria", code: "Stated product values", edition: null, clause: "design_value_source", detail: i.design_value_source, text: `Stated product values: ${i.design_value_source}` };
  const v = (key: string, label: string, value: CalcValue["value"], unit: CalcValue["unit"], cite: CalcValue["cite"]): CalcValue => ({ key, label, value, unit, cite });
  const values: CalcValue[] = [
    v("max_moment", "Largest moment, dead plus live", round(r.momentFtLb, 1), "lbf.ft", [nds("7.3.1", "adjusted I-joist resistances")]),
    v("start_reaction", "Reaction at start", round(r.reactionLb, 1), "lbf", [nds("7.4.1", "I-joist bearing values")]),
    v("end_reaction", "Reaction at end", round(r.reactionLb, 1), "lbf", [nds("7.4.1", "I-joist bearing values")]),
    v("live_deflection", "Live-load deflection", round(r.liveDeflectionIn, 3), "in", [nds("7.4.5", "bending and shear deflection of an I-joist"), source]),
    v("total_deflection", "Total deflection with creep", round(r.totalDeflectionIn, 3), "in", [nds("7.4.5", "bending and shear deflection of an I-joist"), source]),
    ...r.checks.map((c) => v(`utilisation_${c.key}`, `${c.label}: demand ÷ limit`, ratio(c.utilisation), "1", [...c.cite, source])),
    v("governing", "Governing check", worst.label, null, worst.cite),
    v("max_utilisation", "Largest demand ÷ limit", ratio(worst.utilisation), "1", worst.cite),
    v("passes", "Every check listed here is within its limit", failed.length === 0, null, [...r.checks.flatMap((c) => c.cite), source]),
  ];
  const steps: CalcStep[] = [
    { label: "Product values", detail: `Mr ${fmt(i.moment_resistance_ftlb, 0)} lb·ft, Vr ${fmt(i.shear_resistance_lb, 0)} lb, Rr ${fmt(i.reaction_resistance_lb, 0)} lb, EI ${fmt(i.ei_lb_in2 / 1e6, 0)} x 10⁶ lb·in², K ${fmt(i.shear_stiffness_lb / 1e6, 2)} x 10⁶ lb, from ${i.design_value_source}. The repetitive member factor is 1.0 (7.3.6)`, cite: [source, nds("7.2", "reference values come from the maker")] },
    ...r.checks.map((c): CalcStep => ({ label: c.label, detail: c.words, cite: c.cite })),
  ];
  const issues: CalcIssue[] = [
    { severity: "warning", message: "Not checked for this I-joist: point loads and loads on the web or bottom flange, bearing walls above (blocking or a rim must carry them past the joist), the bearing it sits on, web stiffener and hanger fastening, holes not stated, and vibration. A flange is never notched or cut.", cite: [nds("7.4", "special design considerations for I-joists")] },
    ...failed.map((c): CalcIssue => ({ severity: "error", message: `${c.label} is over its limit, ${c.words} (${fmt(c.utilisation * 100, 1)}%)`, cite: c.cite })),
  ];
  return { values, steps, issues, detail: r };
}
