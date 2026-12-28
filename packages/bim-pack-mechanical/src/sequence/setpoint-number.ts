// SPDX-License-Identifier: Apache-2.0

/**
 * The one reader for a number typed into a setpoint. Commas count only between
 * groups of three digits. "5,,5" and "5,5" could each be 5, 5.5 or 55, so they
 * are refused with the reason and never read as one of them.
 */

const PLAIN = /^[+-]?(?:[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)$/;
const DIGITS = /^[+-]?[\d.,]*\d[\d.,]*/;

/** "55.5" or "1,200" as a number, or null. */
export const plainNumber = (text: string): number | null => (PLAIN.test(text.trim()) ? Number(text.replace(/,/g, "")) : null);

/** Why the number a setpoint starts with can't be used, in words. Null when it can, or when the text starts with no number. */
export function numberProblem(text: string): string | null {
  const digits = DIGITS.exec(text.trim())?.[0];
  return digits === undefined || PLAIN.test(digits)
    ? null
    : `is "${text.trim()}", which can't be read as a number: commas only group thousands, as in 1,200.5`;
}

/** "1,100", "1100 ppm" or "700 CFM" as a number of zero or more. Text is why it can't be read. */
export function setpointIn(text: string, unit: "ppm" | "CFM"): number | string {
  const n = plainNumber(text.trim().replace(new RegExp(`\\s*${unit}$`, "i"), ""));
  return n !== null && n >= 0 ? n : (numberProblem(text) ?? `is "${text.trim()}", which can't be read as ${unit}`);
}
