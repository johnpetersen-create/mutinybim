// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { fmt, passes, ratio, round, type CalcValue, type Check } from "../aci-concrete";
import { nds } from "../wood-beam";
import { citedTo } from "../wood-design/nds-cite";
import { ndsBasisSchema, ndsRuleFor } from "../wood-design/nds-edition";
import { refusedOutput } from "./connection-calc";

/**
 * `struct.wood_bearing`: bearing on one wood surface by the NDS, 3.10:
 * across the grain (a stud on a plate, a joist on a wall, a washer under a
 * bolt), along it (a post end) or at an angle between (Eq. 3.10-1). One
 * surface at a time: a joint needs both of its surfaces run.
 */

export const WOOD_BEARING_CALC_ID = "struct.wood_bearing";
export const WOOD_BEARING_VERSION = "1.0.0";

const needed = (what: string) => ({ error: `State ${what}` });
const positive = (what: string, max: number) => z.number(needed(what)).finite().positive().max(max);
const factor = (max: number) => z.number().finite().positive().max(max).optional();

export const woodBearingInputSchema = z.strictObject({
  nds: ndsBasisSchema,
  mark: z.string().trim().min(1).max(80).optional(),
  load_lb: positive("the load on the bearing surface, in pounds", 1_000_000),
  load_source: z.string(needed("where the load comes from")).trim().min(3).max(300),
  /** Net: less any hole, notch or gap. */
  net_area_in2: positive("the net bearing area, in square inches", 5_000),
  /** Along the grain. Needed for the bearing area factor. */
  length_along_grain_in: positive("the bearing's length along the grain, in inches", 120),
  /** 90 across the grain, 0 on the member's end. */
  load_to_grain_deg: z.number(needed("the angle between the load and the grain: 90 across it, 0 on a member's end")).finite().min(0).max(90),
  /** From the member's end to the near edge of the bearing. */
  end_distance_in: z.number().finite().min(0).max(1200).default(0),
  fc_perp_psi: z.number().finite().min(50).max(3000).optional(),
  fc_psi: z.number().finite().min(200).max(6000).optional(),
  design_value_source: z.string(needed("where the design values come from")).trim().min(3).max(300),
  /** On Fc only: not on Fc-perp (Table 4.3.1). */
  load_duration_factor: factor(2),
  size_factor: factor(2),
  service: z.enum(["dry", "wet"], needed("the moisture service: dry or wet")),
  cm_fc_perp: factor(1),
  cm_fc: factor(1),
  /** End to end or on end grain: a metal plate or as stiff an insert between (3.10.1.3). */
  metal_insert: z.boolean().optional(),
}).superRefine((v, ctx) => {
  const bad = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
  if (v.load_to_grain_deg > 0 && v.fc_perp_psi === undefined) bad("fc_perp_psi", "State Fc-perp, across the grain");
  if (v.load_to_grain_deg < 90) {
    if (v.fc_psi === undefined) bad("fc_psi", "State Fc, along the grain");
    if (v.load_duration_factor === undefined) bad("load_duration_factor", "State CD: it applies to Fc");
    if (v.size_factor === undefined) bad("size_factor", "State CF on Fc from the same table (1.0 when the table includes it, or for composite lumber)");
  }
  if (v.service === "wet") for (const k of ["cm_fc_perp", "cm_fc"] as const) if (v[k] === undefined) bad(k, "Wet service needs this CM from the source of the design values");
  if (v.service === "dry" && (v.cm_fc !== undefined || v.cm_fc_perp !== undefined)) bad("service", "Set service to wet to use a wet service factor");
});
export type WoodBearingInput = z.input<typeof woodBearingInputSchema>;

/** Bearing area factor, 3.10.4: bearings under 6 in. long, 3 in. or more from the end. */
export const bearingAreaFactorAt = (lengthIn: number, endIn: number): number => (endIn >= 3 && lengthIn < 6 ? (lengthIn + 0.375) / lengthIn : 1);

/** Eq. 3.10-1, between end grain (0) and across it (90). */
export function bearingAtAngle(fcStar: number, fcPerp: number, deg: number): number {
  const t = (deg * Math.PI) / 180;
  return (fcStar * fcPerp) / (fcStar * Math.sin(t) ** 2 + fcPerp * Math.cos(t) ** 2);
}

export interface WoodBearingResult { readonly stressPsi: number; readonly allowPsi: number; readonly cb: number; readonly insertNeeded: boolean; readonly checks: readonly Check[] }

export function woodBearing(i: z.output<typeof woodBearingInputSchema>): WoodBearingResult {
  const stress = i.load_lb / i.net_area_in2;
  const cb = bearingAreaFactorAt(i.length_along_grain_in, i.end_distance_in);
  const perp = (i.fc_perp_psi ?? 0) * (i.cm_fc_perp ?? 1) * cb;
  const star = (i.fc_psi ?? 0) * (i.load_duration_factor ?? 1) * (i.size_factor ?? 1) * (i.cm_fc ?? 1);
  const deg = i.load_to_grain_deg;
  const allow = deg >= 90 ? perp : deg <= 0 ? star : bearingAtAngle(star, perp, deg);
  const insertNeeded = deg <= 0 && stress > 0.75 * star;
  const checks: Check[] = [
    { key: "bearing", label: deg >= 90 ? "Bearing across the grain" : deg <= 0 ? "Bearing along the grain" : "Bearing at an angle to the grain", utilisation: stress / allow, words: `${fmt(stress, 0)} psi vs ${fmt(allow, 0)} psi`, cite: [nds(deg >= 90 ? "3.10.2" : deg <= 0 ? "3.10.1" : "3.10.3", "bearing stress on the net area")] },
    ...(insertNeeded && i.metal_insert !== true
      ? [{ key: "insert", label: "Bearing without a metal insert", utilisation: stress / (0.75 * star), words: `${fmt(stress, 0)} psi is over 75 percent of Fc*, ${fmt(0.75 * star, 0)} psi, and no metal plate is stated`, cite: [nds("3.10.1.3", "a metal plate or insert over 75 percent of Fc*")] }]
      : []),
  ];
  return { stressPsi: stress, allowPsi: allow, cb, insertNeeded, checks };
}

const NOTICE = "A design aid, not a finding of NDS compliance. It checks one bearing surface: run the other surface of the joint too, and compare the load, area and design values with the project's own calculations.";

export function runWoodBearing(raw: unknown): CalcOutput<WoodBearingResult | null> {
  const p = woodBearingInputSchema.safeParse(raw);
  if (!p.success) return refusedOutput(NOTICE, "incomplete", p.error.issues.map((x) => ({ message: `${x.path.join(".") || "input"}: ${x.message}` })));
  const i = p.data;
  const rule = ndsRuleFor(i.nds, WOOD_BEARING_CALC_ID);
  if (!rule.ok) return refusedOutput(NOTICE, "refused", [{ message: `nds: ${rule.reason}` }]);
  const r = woodBearing(i);
  const failed = r.checks.filter((c) => !passes(c));
  const worst = r.checks.reduce((a, c) => (c.utilisation > a.utilisation ? c : a));
  const src = (code: string, detail: string): CalcValue["cite"][number] => ({ source: "design_criteria", code, edition: null, clause: "stated", detail, text: `${code}: ${detail}` });
  const cites: CalcValue["cite"] = [...r.checks.flatMap((c) => c.cite), src("Stated design values", i.design_value_source)];
  const v = (key: string, label: string, value: CalcValue["value"], unit: CalcValue["unit"], cite = cites): CalcValue => ({ key, label, value, unit, cite });
  return citedTo(rule.edition, {
    values: [
      v("status", "Design status", failed.length ? "fails" : "passes", null),
      v("nds_edition", "NDS edition (the project's Code of Record)", rule.edition, null, [src("NDS Code of Record", rule.source)]),
      v("bearing_stress", "Bearing stress", round(r.stressPsi, 1), "psi"),
      v("bearing_adjusted", "Adjusted bearing design value", round(r.allowPsi, 1), "psi"),
      v("cb", "Bearing area factor Cb", ratio(r.cb), "1", [nds("3.10.4", "bearing area factor")]),
      ...r.checks.map((c) => v(`utilisation_${c.key}`, `${c.label}: demand ÷ limit`, ratio(c.utilisation), "1", c.cite)),
      v("governing", "Governing check", worst.label, null, worst.cite),
      v("max_utilisation", "Largest demand ÷ limit", ratio(worst.utilisation), "1", worst.cite),
      v("passes", "Every check listed here is within its limit", failed.length === 0, null),
    ],
    steps: r.checks.map((c) => ({ label: c.label, detail: `${fmt(i.load_lb, 0)} lb (${i.load_source}) on ${fmt(i.net_area_in2)} in²: ${c.words}`, cite: c.cite })),
    issues: [
      { severity: "info", message: NOTICE, cite: [] },
      ...failed.map((c) => ({ severity: "error" as const, message: `${i.mark ?? "Bearing"}: ${c.label} is over its limit, ${c.words}`, cite: c.cite })),
    ],
    detail: r,
  });
}

export const WOOD_BEARING_EXAMPLE: WoodBearingInput = {
  nds: { edition: "2018", source_reference: "SAMPLE: the project's NDS Code of Record, for the worked example" },
  mark: "Post on sill plate",
  load_lb: 4000,
  load_source: "SAMPLE load",
  net_area_in2: 12.25,
  length_along_grain_in: 3.5,
  load_to_grain_deg: 90,
  end_distance_in: 12,
  fc_perp_psi: 625,
  design_value_source: "SAMPLE numbers, not a real species or grade",
  service: "dry",
};

export const WOOD_BEARING_CALC = defineCalc({
  id: WOOD_BEARING_CALC_ID,
  version: WOOD_BEARING_VERSION,
  domain: "struct",
  title: "Wood bearing (NDS 2018 or 2024, ASD)",
  summary: "Bearing on one wood surface by the NDS, 2018 or 2024: across the grain with the bearing area factor, along it with the metal insert rule, or at an angle between. The engineer states the load, the net area and the design values with their sources. An edition this calc has no rules for is refused.",
  codeFamily: null,
  needsModel: false,
  input: woodBearingInputSchema,
  example: WOOD_BEARING_EXAMPLE,
  run: (input) => runWoodBearing(input),
});
