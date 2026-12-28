import { unitSystemOf } from "../display-units";
import { compareGateRecords, type GateSummary } from "../lifecycle/gate-compare";
import type { GateLineChange } from "../lifecycle/freeze";
import type { PackRefusal } from "../packs/points";
import { quantityAmountWords } from "../qto/delta";
import type { MeasureDef } from "../qto/types";
import type { ElementId, ModelState } from "../types";
import type { CalcSheetBuildRequest, CalcSheetTemplateRow } from "./point";
import { quantityMeasureWord } from "./quantity-change";
import type { CalcSheetSpec } from "./types";

/**
 * Two frozen gates compared, as a live calculation block (#2261, Showcase
 * G-963): the design record against the as-built, quantity by quantity. The
 * block stores only the two gate ids; each time the sheet draws or prints it
 * reads both gate records again and compares their totals with the kernel's
 * `compareGates`, as `cost.compareGates` does in a script. A gate is never
 * rewritten, so the lines change only when a gate is removed or undone, or
 * its record no longer matches the digest it was frozen with; the block then
 * says why it can't compare.
 *
 * Quantities only: a gate stores no money, and a sheet prices nothing. A
 * script prices both gates with its own book (`cost.compareGates` with
 * `price`).
 *
 * The kernel's own template (every trade's), so it needs no add-on. Placed by
 * scripts with `cost.gateComparisonBlock` and `documents.placeCalcBlock`.
 */

export const GATE_COMPARISON_SHEET_ID = "kernel.gate_comparison";

/** What a gate comparison block compares: two gate record ids. */
export interface GateComparisonInput {
  /** The earlier gate (the design record). */
  readonly from: string;
  /** The later gate (the as-built). */
  readonly to: string;
}

/** A block's flat options for `input`. */
export function gateComparisonSheetOptions(input: GateComparisonInput): Readonly<Record<string, string>> {
  return { from: input.from, to: input.to };
}

/** The input back from a block's options, or the reason in words. */
export function gateComparisonInputFromOptions(options: Readonly<Record<string, unknown>> | undefined): GateComparisonInput | PackRefusal {
  const o = options ?? {};
  const text = (key: string) => (typeof o[key] === "string" ? (o[key] as string).trim() : "");
  const from = text("from");
  const to = text("to");
  if (from === "" || to === "") return { refused: "A gate comparison block names the two gates it compares (options from and to, gate record ids)." };
  if (from === to) return { refused: `A gate comparison block names two different gates; both are ${from}.` };
  return { from, to };
}

const KIND_BY_UNIT: Readonly<Record<string, string>> = { m: "length", m2: "area", m3: "volume", kg: "mass" };

/** The measure a gate line counts in, enough to print its amounts ("42 ft", "3 ea"). */
function measureOf(line: Pick<GateLineChange, "measure" | "unit">): MeasureDef {
  const kind = line.measure === "qto.count" || line.unit === "ea" ? "count" : (KIND_BY_UNIT[line.unit] ?? line.unit);
  return { key: line.measure, kind, unit: line.unit, from: line.measure };
}

function changeWords(def: MeasureDef, delta: number, display: "us" | "metric"): string {
  if (delta === 0) return "no change in total";
  return `${delta > 0 ? "+" : "-"}${quantityAmountWords(def, Math.abs(delta), display)}`;
}

function gateWords(g: GateSummary): string {
  return `${g.label} (${g.id}, revision ${g.revision}, lineage ${g.lineageId}, frozen ${g.frozenAt.slice(0, 10)} by ${g.frozenBy})`;
}

/** The sheet the block draws for `input` on `model` (exported for tests and the Showcase). */
export function gateComparisonSheetSpec(model: Pick<ModelState, "elements" | "settings">, input: GateComparisonInput): CalcSheetSpec | PackRefusal {
  const display = unitSystemOf(model) === "metric" ? "metric" : "us";
  const cmp = compareGateRecords(model.elements, input.from, input.to);
  if ("refused" in cmp) return cmp;
  const reads = [input.from, input.to] as ElementId[];
  const headers = ["Group", "Measure", "Before", "After", "Change", "Bases that moved"];
  const rows = cmp.lines.map((l) => {
    const def = measureOf(l);
    const moved = l.byBasis.filter((b) => b.before !== b.after).map((b) => `${b.basis.replace(/_/g, " ")} ${changeWords(def, b.after - b.before, display)}`);
    return [l.label, quantityMeasureWord(l.measure), quantityAmountWords(def, l.before, display), quantityAmountWords(def, l.after, display), changeWords(def, l.delta, display), moved.join("; ") || "—"];
  });
  const basis = [
    `from ${gateWords(cmp.from)}`,
    `to ${gateWords(cmp.to)}`,
    cmp.sameLineage ? "same recorded lineage" : "different recorded lineages",
    "quantities only: no gate stores money",
  ].join("; ");
  return {
    template: GATE_COMPARISON_SHEET_ID,
    title: `Quantities from ${cmp.from.label} to ${cmp.to.label}`,
    inputs: [{ key: "lines", label: "Lines that differ", unit: "1", bind: { from: "typed", value: cmp.lines.length }, basis }],
    lookups: [], steps: [], checks: [], citations: [],
    sections: [{ title: "Gate quantities compared", headers, rows: rows.length > 0 ? rows : [["No quantity differs", "—", "—", "—", "—", "—"]] }],
    result: { key: "lines", label: "Lines that differ" },
    reads,
  };
}

export const GATE_COMPARISON_SHEET: CalcSheetTemplateRow = {
  id: GATE_COMPARISON_SHEET_ID,
  label: "Gate quantities compared",
  discipline: "general",
  // Even a refused comparison must refresh when either gate is restored.
  additionalReads: (_model, { options }) => {
    const input = gateComparisonInputFromOptions(options);
    return (el) => !("refused" in input) && (el.id === input.from || el.id === input.to);
  },
  build(model: ModelState, request: CalcSheetBuildRequest) {
    const input = gateComparisonInputFromOptions(request.options);
    if ("refused" in input) return input;
    return gateComparisonSheetSpec(model, input);
  },
};
