import { KIND_UNITS } from "./codes";
import { pointForComma } from "./decimal-comma";
import { UnitError } from "./errors";
import { displayUnit } from "./format";
import { KINDS } from "./kinds";
import { findUnit } from "./lookup";
import { toSI } from "./quantity";
import type { DisplayProfile, Kind, Measure, Quantity, UnitCode } from "./types";
import { UNITS } from "./units";

/**
 * Reads what a person types into a cell or formula: "199 MBH", "1,250.5",
 * "10'-6 1/4\"", "6\"", "1 1/2 in", "12+50.00", "$1,200". A bare number is in
 * the profile's display unit for the kind (or the kind's default unit). A
 * metric profile also reads a decimal comma ("12,5 mm").
 */

const STATION = /^([+-]?)(\d+)\+(\d+(?:\.\d+)?)$/;
// Whole inches end at a space, the inch mark or the end, never inside a number: in 5' 13/16" the inches are 13/16, not 1 and 3/16.
const FEET_INCHES = /^([+-]?)(\d+(?:\.\d+)?)\s*(?:'|ft\.?|feet|foot)\s*(?:-\s*)?(?:(?:(\d+(?:\.\d+)?)(?![\d./]))?\s*(?:(\d+)\/(\d+))?\s*(?:"|in\.?|inch|inches)?)?$/;
const INCHES = /^([+-]?)(?:(\d+(?:\.\d+)?)\s+)?(?:(\d+(?:\.\d+)?)|(\d+)\/(\d+))\s*(?:"|in\.?|inch|inches)$/;
const NUMBER = /^([+-]?)(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)(?:[eE]([+-]?\d+))?(?:\s+(\d+)\/(\d+)|\/(\d+))?\s*(.*)$/;

function refuse(text: string, kind: Kind, hint: string): never {
  throw new UnitError("parse", `"${text}" isn't a ${KINDS[kind].label.toLowerCase()} value. ${hint}`);
}

function fraction(num: string | undefined, den: string | undefined): number {
  if (num === undefined || den === undefined) return 0;
  const d = Number(den);
  if (d === 0) throw new UnitError("parse", "A fraction can't have 0 under the line.");
  return Number(num) / d;
}

function lengthSpecial(text: string, profile: DisplayProfile | undefined): number | null {
  const station = STATION.exec(text);
  if (station) {
    const lengthUnit = profile ? displayUnit("length", profile) : "ft";
    const metric = ["m", "km", "mm", "cm"].includes(lengthUnit);
    const value = Number(station[2]) * (metric ? 1000 : 100) + Number(station[3]);
    const si = toSI(value, metric ? "m" : lengthUnit === "ftUS" ? "ftUS" : "ft");
    return station[1] === "-" ? -si : si;
  }
  const fi = FEET_INCHES.exec(text);
  if (fi) {
    const inches = Number(fi[3] ?? 0) + fraction(fi[4], fi[5]);
    const si = toSI(Number(fi[2]), "ft") + toSI(inches, "in");
    return fi[1] === "-" ? -si : si;
  }
  const inch = INCHES.exec(text);
  if (inch) {
    // Two components denote a mixed fraction, never two whole inch values.
    if (inch[2] !== undefined && inch[3] !== undefined) return null;
    const inches = Number(inch[2] ?? 0) + (inch[3] !== undefined ? Number(inch[3]) : fraction(inch[4], inch[5]));
    const si = toSI(inches, "in");
    return inch[1] === "-" ? -si : si;
  }
  return null;
}

function lengthText(text: string): string {
  return text.includes(",") ? text.replace(/^[+-]?\d{1,3}(?:,\d{3})+(?!\d)/, (whole) => whole.replaceAll(",", "")) : text;
}

/** True if the numeric input would rely on a default unit, including station notation. */
export function isBareMeasure(input: string, kind: Kind): boolean {
  const text = input.trim();
  if (kind === "length" && STATION.test(lengthText(text))) return true;
  const number = NUMBER.exec(text);
  return number !== null && !(number[7] ?? "").trim();
}

/** Parses to coherent SI for `kind`. */
export function parseToSI(input: string, kind: Kind, profile?: DisplayProfile): number {
  let text = input.trim();
  if (text === "") refuse(input, kind, "Type a number.");
  if (profile?.decimal === ",") text = text.replace(/\./g, "").replace(/,/g, ".");
  let forcedUnit: UnitCode | null = null;
  if (kind === "money" && text.startsWith("$")) {
    text = text.slice(1).trim();
    forcedUnit = "USD";
  } else if (kind === "money" && text.startsWith("-$")) {
    text = `-${text.slice(2).trim()}`;
    forcedUnit = "USD";
  }
  // Only ungroup the leading integer. A space can also start a fraction
  // (1 123/128 in), so leave a three-digit numerator with its denominator.
  if (profile?.thousands === " ") {
    text = text.replace(/^[+-]?\d{1,3}(?: \d{3})+(?![\d/])/, (whole) => whole.replaceAll(" ", ""));
  }
  if (kind === "length") {
    // Feet and inches are read before NUMBER gets a chance to handle commas.
    const length = lengthText(text);
    const special = lengthSpecial(length, profile);
    if (special !== null) return special;
  }
  // A profile that doesn't group with commas reads "12,5" as 12.5. "1,250" stays the 1250 it was.
  if (profile && profile.thousands !== ",") text = text.replace(/^[+-]?\d+,\d+(?![\d,.])/, pointForComma);
  const m = NUMBER.exec(text);
  if (!m) refuse(input, kind, "Start with a number, like 12.5 or 1,250.");
  let value = Number((m[2] ?? "").replace(/,/g, ""));
  if (m[3] !== undefined) value *= 10 ** Number(m[3]);
  if (m[4] !== undefined) value += fraction(m[4], m[5]);
  else if (m[6] !== undefined) value = fraction(m[2], m[6]);
  if (m[1] === "-") value = -value;
  if (!Number.isFinite(value)) refuse(input, kind, "The number is too large.");
  const unitText = (m[7] ?? "").trim();
  let unit: UnitCode;
  if (unitText === "") {
    unit = forcedUnit ?? (profile ? displayUnit(kind, profile) : KIND_UNITS[kind][0]);
  } else {
    const found = findUnit(unitText, kind);
    if (!found) {
      const elsewhere = findUnit(unitText);
      if (elsewhere) throw new UnitError("unit_not_in_kind", `${KINDS[kind].label} can't be written in ${UNITS[elsewhere].label.toLowerCase()}.`);
      throw new UnitError("unknown_unit", `"${unitText}" isn't a unit MutinyBIM knows.`);
    }
    unit = found;
  }
  return toSI(value, unit);
}

export function parseQuantity<K extends Kind>(input: string, kind: K, profile?: DisplayProfile): Quantity<K> {
  return parseToSI(input, kind, profile) as Quantity<K>;
}

export function parseMeasure(input: string, kind: Kind, profile?: DisplayProfile): Measure {
  return { kind, value: parseToSI(input, kind, profile) };
}
