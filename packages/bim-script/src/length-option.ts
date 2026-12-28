// SPDX-License-Identifier: Apache-2.0
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

const MEASURE_KEYS = knownOptionKeys<Measure>({ kind: true, value: true });

/** For kit options accepting either a number in the stated unit or an SI
 * measure. Reject a second unit label before it can silently change scale. */
export function lengthOptionIn(value: Measure | number, unit: "mm" | "ft" | "in", what: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${what} must be a finite number.`);
    return value;
  }
  if (value?.kind !== "length") throw new ScriptRunError(`${what} must be a length measure, got ${value?.kind}.`);
  if ("unit" in value) throw new ScriptRunError(`${what} has an extra unit field. Use units.mm(…) for millimeters or pass a number in ${unit}.`);
  assertKnownOptions(value, MEASURE_KEYS, what);
  const amount = value.value;
  if (!Number.isFinite(amount)) throw new ScriptRunError(`${what} must be a finite length.`);
  return measureIn({ kind: "length", value: amount }, unit);
}
