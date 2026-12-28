// SPDX-License-Identifier: Apache-2.0
import type { CalcValue } from "../aci-concrete";

/** The standard and clause a check names, as a calc cites it. A clause that begins "S240-15" or "S400-15" is that standard's, any other is S100-16's. */
export const cite = (clause: string): CalcValue["cite"] => {
  if (clause === "-") return [];
  const other = /^(S400|S230)-(\d\d) (.*)$/.exec(clause);
  if (other) return [{ source: "design_criteria", code: `AISI ${other[1]}`, edition: `20${other[2]}`, clause: other[3] ?? "", detail: "", text: clause }];
  const s240 = clause.startsWith("S240");
  return [{ source: "design_criteria", code: s240 ? "AISI S240" : "AISI S100", edition: s240 ? "2015" : "2016", clause: clause.replace(/^S240-15 /, ""), detail: "", text: s240 ? clause : `AISI S100-16 (reaffirmed 2020) with S2-20, ${clause}` }];
};
