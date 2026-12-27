// SPDX-License-Identifier: Apache-2.0
import { convert, STANDARD_GRAVITY } from "@permitzip/bim-units";
import type { SteelPropertyDef } from "./properties";

/** Half a unit in the third significant digit printed by the shapes catalogue. */
export function halfSourceStep(value: number): number {
  return 0.5 * 10 ** (Math.floor(Math.log10(Math.abs(value))) - 2);
}

/** One comparison for the importer, the reviewer and a reloaded lookup table.
 * Agreement within the source's printing precision never confers verification. */
export function compareSourcePair(def: SteelPropertyDef, customary: string, metric: string) {
  const expected = def.metric
    ? convert(Number(customary), def.unit, def.metric.unit)
    : convert(Number(customary), "plf", "N/m") / STANDARD_GRAVITY;
  const actual = Number(metric) * (def.metric?.scale ?? 1);
  const largest = Math.max(Math.abs(expected), Math.abs(actual));
  // Both columns print three significant digits. For nominal mass per length
  // the metric designation is often rounded to whole kg/m, so use percent.
  const limit = def.metric ? 2.01 : 3.5;
  const unit = def.metric ? 2 * halfSourceStep(largest) : largest / 100;
  const difference = !customary.trim() || !metric.trim() || !Number.isFinite(largest)
    ? Infinity : expected === actual ? 0 : Math.abs(expected - actual) / unit;
  return { expected, difference, limit, agrees: difference <= limit };
}
