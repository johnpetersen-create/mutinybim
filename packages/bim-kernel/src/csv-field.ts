// SPDX-License-Identifier: Apache-2.0
/** Dependency-free CSV writer for the kernel, schedules and independently bundled grids. */
const FORMULA_START = /^[=+@\t\r\n]/;
const PLAIN_NUMBER = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$|^[+-]?\.\d+$/;

/** Keep formula checks consistent even when a spreadsheet trims leading spaces. */
export function csvRunsAsFormula(text: string): boolean {
  const trimmed = text.trimStart();
  return FORMULA_START.test(text) || FORMULA_START.test(trimmed) || (trimmed.startsWith("-") && !PLAIN_NUMBER.test(trimmed));
}

export const protectedText = (text: string): string => csvRunsAsFormula(text) ? `'${text}` : text;

const NEEDS_QUOTES = /[",\r\n]/;

/** One CSV value: an apostrophe first when it would run as a formula, quoted when RFC 4180 asks. */
export function csvField(text: string, protect = true): string {
  const safe = protect ? protectedText(text) : text;
  return NEEDS_QUOTES.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
