// SPDX-License-Identifier: Apache-2.0
import type { CalcValue } from "./aci-concrete";

/** The basis of a load, moment or reaction worked out from what the engineer stated, where no code clause gives it. */
export const FROM_STATED_LOADS: CalcValue["cite"] = [{
  source: "method", code: "Elastic structural analysis", edition: null, clause: "equilibrium of the stated loads", detail: "from the loads, lengths and supports the engineer states",
  text: "Elastic structural analysis of the stated loads, lengths and supports",
}];

/** The basis of a check against a strength or limit the engineer types in, such as a connector maker's. */
const AGAINST_A_STATED_VALUE: CalcValue["cite"] = [{
  source: "method", code: "Stated value", edition: null, clause: "comparison with a stated strength or limit", detail: "the engineer states the value and its source",
  text: "Comparison with the strength or limit the engineer states, from the source stated with it",
}];

/** What a result that rests on several checks cites: each clause once, in the order checked. A check with no clause is against a stated value. */
export const citeChecks = (checks: readonly { readonly clause: string }[], cite: (clause: string) => CalcValue["cite"]): CalcValue["cite"] => {
  const cited = [...new Set(checks.map((c) => c.clause))].flatMap(cite);
  return cited.length ? cited : AGAINST_A_STATED_VALUE;
};

/** What a check's demand cites: a movement or a combined ratio is the clause's own, a load or moment comes from the stated loads. */
export const citeDemand = (unit: string, cited: CalcValue["cite"]): CalcValue["cite"] => ((unit === "in" || unit === "1") && cited.length ? cited : FROM_STATED_LOADS);
