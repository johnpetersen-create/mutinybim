// SPDX-License-Identifier: Apache-2.0
import { extraUnitOf, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

const MEASURE_KEYS = knownOptionKeys<Measure>({ kind: true, value: true });

const HELPERS = new Map<unknown, string>([["mm", "units.mm(…) for millimeters"], ["in", "units.in(…) for inches"], ["ft", "units.ft(…) for feet"]]);

/** Refuse a unit label on what is known to be a length. */
export function refuseLabel(length: object, what: string): void {
  const unit = extraUnitOf(length);
  if (unit !== undefined) throw new ScriptRunError(`${what} has an extra unit field. Use ${HELPERS.get(unit) ?? "the helper for its unit, such as units.ft(…) for feet"}.`);
  if ("units" in length && length.units !== undefined) throw new ScriptRunError(`Unknown ${what} option "units". Use kind, value.`);
}

/** Refuse a length with a second unit label. A measure is already in SI, so
 * the label would be ignored and the value read at the wrong scale. Anything
 * that isn't a length is left for the caller's own checks. */
export function refuseExtraUnit(value: { readonly kind?: unknown } | number | null | undefined, what: string): void {
  if (!value || (typeof value !== "object" && typeof value !== "function") || !("kind" in value)) return;
  // A reader may rebuild a measure from kind and value before converting it, which would drop the label.
  if (value.kind === "length") refuseLabel(value, what);
}

/** For kit options accepting either a number in the stated unit or an SI
 * measure. Reject a second unit label before it can silently change scale. */
export function lengthOptionIn(value: Measure | number, unit: "mm" | "ft" | "in", what: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${what} must be a finite number.`);
    return value;
  }
  if (value?.kind !== "length") throw new ScriptRunError(`${what} must be a length measure, got ${value?.kind}.`);
  refuseLabel(value, what);
  assertKnownOptions(value, MEASURE_KEYS, what);
  const amount = value.value;
  if (!Number.isFinite(amount)) throw new ScriptRunError(`${what} must be a finite length.`);
  return measureIn({ kind: "length", value: amount }, unit);
}
