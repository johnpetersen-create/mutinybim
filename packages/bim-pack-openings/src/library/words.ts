/**
 * Batch 15: how the opening library reads the workbook's own words. Three readings, each taken from how the workbook
 * marks its records, worded here afresh:
 * - a requirement is yes, no or unknown, and a blank is unknown;
 * - a record is held when its status says it is blocked, suspended, stopped, held, not assignable or not for
 *   procurement;
 * - a product field is unresolved when it is blank or names a basis, an allowance, a series, an equivalent or a
 *   later choice instead of one product.
 */

/** A requirement on an opening. A blank, or anything but yes or no, is unknown: never a no. */
export type Tri = "yes" | "no" | "unknown";

export function readTri(v: unknown): Tri {
  if (v === true) return "yes";
  if (v === false) return "no";
  if (typeof v !== "string") return "unknown";
  const t = v.trim().toLowerCase();
  return t === "yes" || t === "no" ? t : "unknown";
}

const HELD = [
  /\b(?:blocked|suspended|hold|stop)\b/i,
  /\bnon[- ]assignable\b/i,
  /\bnot assignable\b/i,
  /\bnon[- ]procurement\b/i,
  /\bnot (?:for )?procurement\b/i,
  /\bdo not procure\b/i,
];

/** A status that keeps a record from being assigned or bought. */
export function isHeld(status: string): boolean {
  return HELD.some((re) => re.test(status));
}

const OPEN_WORDS = /\b(?:tbd|unknown|unresolved|unconfirmed|generic|provisional|allowance|basis|series|equivalent|pending)\b/i;
const OPEN_PHRASES = [/\bby (?:approved|manufacturer|tested|project)\b/i, /\bor approved\b/i, /\bappears\b/i, /\bproject[- ]selected\b/i];

/** A manufacturer, model or finish that doesn't name one product: blank, or a basis, allowance, series or later choice. */
export function isUnresolved(text: string): boolean {
  const t = text.trim();
  return t === "" || OPEN_WORDS.test(t) || OPEN_PHRASES.some((re) => re.test(t));
}

/** Whether `token` stands on its own in `text`: not run into other letters or digits on either side. */
export function hasToken(text: string, token: string): boolean {
  // Positions are only good in the string they were found in: capitals can take more letters ("ﬁ" is one, "FI" two).
  const upper = text.toUpperCase();
  const wanted = token.toUpperCase();
  if (wanted === "") return false;
  const word = /[A-Z0-9]/;
  for (let i = upper.indexOf(wanted); i >= 0; i = upper.indexOf(wanted, i + 1)) {
    const before = upper[i - 1] ?? "";
    const after = upper[i + wanted.length] ?? "";
    if (!word.test(before) && !word.test(after)) return true;
  }
  return false;
}
