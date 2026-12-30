// SPDX-License-Identifier: Apache-2.0
const FORMULA_START = /^[=+@\t\r\n]/;
const PLAIN_NUMBER = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$|^[+-]?\.\d+$/;

/** Keep formula checks consistent even when a spreadsheet trims leading spaces. */
export function csvRunsAsFormula(text: string): boolean {
  const trimmed = text.trimStart();
  return FORMULA_START.test(text) || FORMULA_START.test(trimmed) || (trimmed.startsWith("-") && !PLAIN_NUMBER.test(trimmed));
}

export const protectedText = (text: string): string => csvRunsAsFormula(text) ? `'${text}` : text;

/** Expand the shortest round-tripping decimal without rounding small measures to zero. */
export function csvNumber(value: number): string {
  if (!Number.isFinite(value)) return "";
  const plain = String(value);
  const e = plain.indexOf("e");
  if (e < 0) return plain;
  const digits = plain.slice(value < 0 ? 1 : 0, e).replace(".", "");
  const point = 1 + Number(plain.slice(e + 1));
  const sign = value < 0 ? "-" : "";
  if (point <= 0) return sign + "0." + "0".repeat(-point) + digits;
  if (point >= digits.length) return sign + digits + "0".repeat(point - digits.length);
  return sign + digits.slice(0, point) + "." + digits.slice(point);
}
