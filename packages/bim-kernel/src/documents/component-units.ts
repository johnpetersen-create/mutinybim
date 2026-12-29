// SPDX-License-Identifier: Apache-2.0
import { convert, UNITS, unitAllowed, type Kind, type UnitCode } from "@permitzip/bim-units";

/** Give catalog bounds and design needs the same physical range and precision. */
export function inUnit(value: number, unit: UnitCode, kind: Kind, target: UnitCode): number {
  if (!unitAllowed(kind, unit)) throw new Error(`The unit ${unit} does not match the catalog quantity ${kind}.`);
  let converted = convert(value, unit, target);
  if (unit !== target) {
    const from = UNITS[unit], to = UNITS[target];
    const scale = from.factor / to.factor;
    const places = Math.round(Math.log10(scale));
    // Shift the decimal exponent for exact powers of ten. Multiplication and
    // even its inverse can move an inclusive boundary by one floating-point step.
    if (from.offset === to.offset && scale === 10 ** places) {
      const [coefficient, exponent] = value.toExponential().split("e");
      converted = Number(`${coefficient}e${Number(exponent) + places}`);
    } else if (Math.abs(converted) >= 1e6) {
      // For other scales, shorten only when the original measurement is recovered exactly.
      const shorter = Number(converted.toPrecision(15));
      if (convert(shorter, target, unit) === value) converted = shorter;
    }
  }
  if (!Number.isFinite(converted) || Math.abs(converted) > 1e12) throw new Error("A catalog quantity is outside the supported numeric range.");
  // At seven integer digits, nine decimal places exceed the 15 reliable
  // digits of a double. Preserve adjacent values instead of rounding them together.
  return Math.abs(converted) >= 1e6 ? converted : Math.round(converted * 1e9) / 1e9;
}
