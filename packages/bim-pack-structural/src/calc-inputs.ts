import type { CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";

/**
 * What the lateral calcs share (#2318): a number taken from a code table, a
 * hazard map or a site study always comes with where it came from
 * (`{ value, source }`), so no table or site value is ever built in; and a
 * value that could not be worked out is reported as null with a "Not checked"
 * warning, never as zero or a pass.
 */

type Output = CalcOutput<unknown>;
export type CalcValueRow = Output["values"][number];
export type CalcCitation = CalcValueRow["cite"][number];
export type CalcStepRow = Output["steps"][number];
export type CalcIssueRow = Output["issues"][number];

/** A number and the table, map, study or report it was read from. The source is required: a bare number is refused. */
export const sourced = (n: z.ZodNumber) =>
  z
    .object({
      value: n,
      /** Where the number came from: "ASCE 7-22 Table 12.2-1, line C.1", "project hazard report, rev B". */
      source: z.string().trim().min(3, "Say where this value came from (a table, a map, a study or a report)").max(200),
    })
    .strict();

export interface Sourced {
  readonly value: number;
  readonly source: string;
}

/**
 * The citation for a value given with the inputs. "code" for a coefficient read
 * from a code table, "design_criteria" for a site or project value.
 */
export function givenCite(symbol: string, given: Sourced, kind: "code" | "design_criteria"): CalcCitation {
  return {
    source: kind,
    code: "Given with the inputs",
    edition: null,
    clause: given.source,
    detail: `${symbol} = ${given.value}`,
    text: `${symbol} = ${given.value}, as given (source: ${given.source})`,
  };
}

/** A value that could not be worked out: null, never zero, and a warning that says what to give. */
export function notChecked(message: string): CalcIssueRow {
  return { severity: "warning", message: `Not checked: ${message}`, cite: [] };
}

/** A calculated value cannot be represented, even with valid finite inputs. */
export class CalcRangeError extends RangeError {
  constructor() {
    super("Result is outside the finite numeric range. Check the input magnitudes and units.");
  }
}

/** The registry turns a thrown range error into a refusal. JSON would silently encode Infinity as null. */
export function roundTo(value: number, places: number): number {
  if (!Number.isFinite(value)) throw new CalcRangeError();
  const scale = 10 ** places;
  const scaled = value * scale;
  return Number.isFinite(scaled) ? Math.round(scaled) / scale : value;
}
