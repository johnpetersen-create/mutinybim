// SPDX-License-Identifier: Apache-2.0
import { inUnitSystem, type WordSystem } from "../calc-words";
import type { CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { passes, ratio, type CalcIssue, type CalcStep, type CalcValue, type Check } from "../aci-concrete";
import { ASCE7_EDITIONS, combine, LOAD_CASES, loadCombinations, type LoadCase, type LoadCombination } from "../wood-member/load-combinations";
import { citedTo, type NdsEdition } from "../wood-design/nds-cite";
import { ndsRuleFor, type NdsBasis } from "../wood-design/nds-edition";
import { refusedOutput } from "../wood-connection/connection-calc";

/**
 * What the engineering calcs of this folder share: how a result is put
 * together from its checks, and the stated inputs more than one of them asks
 * for. A check over its limit fails whatever else is missing; anything named
 * in `open` keeps the result from passing.
 */

type Citation = CalcValue["cite"][number];
export type WorkedStatus = "passes" | "fails" | "incomplete";

export interface Worked<T> {
  readonly name: string;
  readonly checks: readonly Check[];
  /** What applies and is not worked out here, or isn't stated. */
  readonly open: readonly string[];
  /** What the standard doesn't permit, whatever the strength. */
  readonly barred?: readonly { readonly message: string; readonly cite: readonly Citation[] }[];
  readonly values?: readonly CalcValue[];
  readonly steps?: readonly CalcStep[];
  readonly notes?: readonly string[];
  readonly detail: T;
}

export const needed = (what: string) => ({ error: `State ${what}` });
export const positive = (what: string, max: number) => z.number(needed(what)).finite().positive().max(max);
export const words = (what: string) => z.string(needed(what)).trim().min(3, `State ${what}`).max(300);
export const mark = z.string().trim().min(1).max(80).optional();
export const loadCase = z.enum(LOAD_CASES, { error: `Name the load case: ${LOAD_CASES.join(", ")}` });
export const asce7Schema = z.strictObject({ edition: z.enum(ASCE7_EDITIONS, needed("the ASCE 7 edition: 2016 or 2022")), source_reference: words("where the project's ASCE 7 edition comes from") }, needed("asce7: { edition, source_reference }"));

export const statics = (detail: string): Citation => ({ source: "method", code: "Statics", edition: null, clause: "equilibrium", detail, text: `Statics: ${detail}` });
export const stated = (code: string, detail: string): Citation => ({ source: "design_criteria", code, edition: null, clause: "stated", detail, text: `${code}: ${detail}` });
/** By its 2018 number: `citedTo` turns it to the edition the design runs to. */
export const nds = (clause: string, detail: string): Citation => ({ source: "code", code: "NDS", edition: "2018", clause, detail, text: `NDS 2018 ${clause}, ${detail}` });

export const statusOf = (w: Pick<Worked<unknown>, "checks" | "open" | "barred">): WorkedStatus =>
  w.barred?.length || w.checks.some((c) => !passes(c)) ? "fails" : w.open.length || !w.checks.length ? "incomplete" : "passes";

export const governingOf = (checks: readonly Check[]): Check | null => checks.reduce<Check | null>((a, b) => (a && a.utilisation >= b.utilisation ? a : b), null);

/** The worst of each kind of check over many load combinations. */
export class WorstChecks {
  private readonly rows = new Map<string, Check>();
  add(c: Check): void {
    const had = this.rows.get(c.key);
    if (!had || c.utilisation > had.utilisation) this.rows.set(c.key, c);
  }
  list(): Check[] { return [...this.rows.values()]; }
}

export function workedOutput<T>(w: Worked<T>, notice: string, notChecked: string, units: WordSystem = "imperial"): CalcOutput<T> {
  const detailOf = (c: Check) => units === "metric" ? c.wordsMetric ?? inUnitSystem(c.words, units) : c.words;
  const status = statusOf(w);
  const worst = governingOf(w.checks);
  const every = [...new Map(w.checks.flatMap((c) => c.cite).map((c) => [c.text, c] as const)).values()];
  const cite = every.length ? every : [statics("the free body stated")];
  const v = (key: string, label: string, value: CalcValue["value"], unit: CalcValue["unit"], by: CalcValue["cite"] = cite): CalcValue => ({ key, label, value, unit, cite: by });
  return {
    values: [
      v("status", "Design status", status, null),
      v("passes", "Every check that applies is worked out and within its limit", status === "passes", null),
      ...(w.barred?.length ? [v("not_permitted", "Not permitted, whatever the strength", w.barred.map((b) => b.message).join("; "), null, w.barred.flatMap((b) => b.cite))] : []),
      ...(w.values ?? []),
      ...w.checks.map((c) => v(`utilisation_${c.key}`, `${c.label}: demand ÷ limit`, ratio(c.utilisation), "1", c.cite)),
      ...(worst && status !== "incomplete" ? [v("governing", "Governing check", worst.label, null, worst.cite), v("max_utilisation", "Largest demand ÷ limit", ratio(worst.utilisation), "1", worst.cite)] : []),
    ],
    steps: [...(w.steps ?? []), ...w.checks.map((c): CalcStep => ({ label: c.label, detail: detailOf(c), cite: c.cite }))],
    issues: [
      { severity: "info", message: notice, cite: [] }, { severity: "info", message: notChecked, cite: [] },
      ...(w.notes ?? []).map((message): CalcIssue => ({ severity: "warning", message: `${w.name}: ${message}`, cite: [] })),
      ...(w.barred ?? []).map((b): CalcIssue => ({ severity: "error", message: `${w.name}: ${b.message}`, cite: b.cite })),
      ...w.open.map((m): CalcIssue => ({ severity: "error", message: `${w.name}: not checked. ${m}`, cite: [] })),
      ...w.checks.filter((c) => !passes(c)).map((c): CalcIssue => ({ severity: "error", message: `${w.name}: ${c.label} is over its limit, ${detailOf(c)}`, cite: c.cite })),
    ],
    detail: w.detail,
  };
}

/** Parses, holds the design to an edition this calc implements, and cites that edition. */
export function runToNds<S extends z.ZodType<{ readonly nds: NdsBasis }>, T>(schema: S, raw: unknown, calcId: string, notice: string, notChecked: string, work: (i: z.output<S>) => Worked<T> | string, units: WordSystem = "imperial"): CalcOutput<T | null> {
  const p = schema.safeParse(raw);
  if (!p.success) return refusedOutput(notice, "incomplete", p.error.issues.map((x) => ({ message: `${x.path.join(".") || "input"}: ${x.message}` })));
  const rule = ndsRuleFor(p.data.nds, calcId);
  if (!rule.ok) return refusedOutput(notice, "refused", [{ message: `nds: ${rule.reason}` }]);
  const w = work(p.data);
  if (typeof w === "string") return refusedOutput(notice, "refused", [{ message: w }]);
  const edition: CalcValue = { key: "nds_edition", label: "NDS edition (the project's Code of Record)", value: rule.edition, unit: null, cite: [stated("NDS Code of Record", rule.source)] };
  return citedTo<CalcOutput<T | null>>(rule.edition as NdsEdition, workedOutput({ ...w, values: [edition, ...(w.values ?? [])] }, notice, notChecked, units));
}

export interface CaseLoad { readonly case: LoadCase }
/** The combinations of the cases some load is stated for. */
export const combinationsOf = (method: "ASD" | "LRFD", edition: (typeof ASCE7_EDITIONS)[number], cases: Iterable<LoadCase>): readonly LoadCombination[] => loadCombinations({ method, edition, present: cases });
export { combine };
export const n0 = (v: number): string => Math.round(v).toLocaleString("en-US");
export const n2 = (v: number): string => String(Math.round(v * 100) / 100);
export const n3 = (v: number): string => String(Math.round(v * 1000) / 1000);
