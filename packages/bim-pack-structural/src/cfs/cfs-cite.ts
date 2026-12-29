// SPDX-License-Identifier: Apache-2.0
import type { CalcIssue, CalcValue } from "../aci-concrete";
import { citeChecks } from "../calc-basis";
import type { CfsCheck } from "./cfs-check";
import { cfsStandard } from "./cfs-edition";

/** The standard, edition and clause a check names, as a calc cites it. A clause that begins "S240-15" or "S400-20" is that standard's, any other is S100-16's. */
export const cite = (clause: string): CalcValue["cite"] => {
  if (clause === "-") return [];
  const other = /^(S240|S400|S230)-(\d\d) (.*)$/.exec(clause);
  if (other) return [{ source: "design_criteria", code: `AISI ${other[1]}`, edition: `20${other[2]}`, clause: other[3] ?? "", detail: "", text: clause }];
  return [{ source: "design_criteria", code: "AISI S100", edition: "2016", clause, detail: "", text: `AISI S100-16 (reaffirmed 2020) with S2-20, ${clause}` }];
};

/** What the checks say to compare before relying on them, each once. It changes no result. */
export const cautions = (checks: readonly CfsCheck[]): CalcIssue[] =>
  checks.flatMap((c, i) => (c.caution && checks.findIndex((x) => x.caution === c.caution) === i ? [{ severity: "warning", message: `${c.label}: ${c.caution}`, cite: cite(c.clause) }] : []));

/** The edition a wall's calculation used, with the clauses of that standard its checks rest on. */
export const editionValue = (standard: "S240" | "S400", r: { readonly edition: string; readonly checks: readonly CfsCheck[] }): CalcValue => ({
  key: "edition", label: "Edition", value: cfsStandard(standard, r.edition), unit: null, cite: citeChecks(r.checks, cite).filter((c) => c.code === `AISI ${standard}`),
});
