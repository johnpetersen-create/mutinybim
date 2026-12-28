// SPDX-License-Identifier: Apache-2.0
/**
 * What a drawing prints in capitals, and what it can't. Two things keep the
 * case they were typed in, because capitals would say something else:
 *
 * - Greek letters and the micro sign, which are symbols on a drawing (and the
 *   PDF's standard fonts have no capital for the micro sign).
 * - Unit symbols that mix capitals and small letters, where the case is part of
 *   the quantity: 30 mA is not 30 MA, and 5 mW is not 5 MW. A symbol after a
 *   micro sign keeps all of its letters (`µm`, `µg/m³`).
 *
 * Units written all in small letters (mm, ft, lb, kg) print in capitals, as
 * drawings show them. Nothing here guesses at a unit typed in the wrong case.
 */

// Units whose symbol has a capital. `h`, `p`, `dc` and `ac` are watt-hours, peak, and the two currents.
const CAPITAL_UNIT = "(?:W(?:h|p|dc|ac|th|e)?|VAh|VA[Rr]h?|var|VA|V(?:AC|DC|ac|dc|rms)?|A(?:h|IC|AC|DC|ac|dc|rms)?|Hz|Pa|eV|J|N|F|H|S|C|T|K|L|B(?:A|m|i)?|Bq|Gy|Sv|\u03a9|\u2126)";
const SMALL_UNIT = "(?:mol|min|bar|mho|lm|lx|cd|kg|mg|cm|mm|km|in|hr|m|s|g|l|h)";
const MICRO = "[\u00b5\u03bc]";
/** With a prefix, or with a small letter of its own. Without a prefix `We` and `var` are words, so they aren't here. */
const SYMBOL = `(?:${MICRO}(?:${CAPITAL_UNIT}|${SMALL_UNIT})|[mknpdchMGT]${CAPITAL_UNIT}|Wh|VAh|VArh?|Ah|Hz|Pa|eV|Bq|Gy|Sv)`;
/** `N·m`, `W/(m²·K)`: a capital unit alone starts a compound only before one of these. */
const LEAD = "[WNJAVC](?=[\u00b7\u22c5/]\\(?(?:m|cm|mm|kg)(?![\\p{L}\\p{M}]))";
const POWER = "(?:[\u00b2\u00b3]|\\^?[23](?![0-9]))?";
/** The rest of a compound unit: `kN·m`, `kW/m²`, `mW/(cm²·K)`. */
const REST = `(?:[\u00b7\u22c5*/-]\\(?(?:${SYMBOL}|${CAPITAL_UNIT}|${SMALL_UNIT})${POWER}\\)?(?![\\p{L}\\p{M}]))*`;
const UNIT = new RegExp(`(?<![\\p{L}\\p{M}])(?:${SYMBOL}|${LEAD})(?![\\p{L}\\p{M}])${POWER}${REST}`, "gu");
/** Every unit above has one of these pairs in it, so most text is passed over at once. */
const MAY_HOLD_UNIT = /[mknpdch]var|[a-z][A-Z\u03a9\u2126]|[A-Z][a-z]|[A-Z][\u00b7\u22c5/]\(?[a-z]|[\u00b5\u03bc]/;
const SYMBOL_LETTER = /[\u00b5\u0370-\u03ff\u1f00-\u1fff]/;
const PROTECTED_TEXT = new RegExp(`${UNIT.source}|${SYMBOL_LETTER.source}+`, "gu");

/** Where `text` holds Greek letters, micro signs and unit symbols that print as typed, as start and end offsets. */
export function unitSymbolRanges(text: string): readonly (readonly [number, number])[] {
  if (!MAY_HOLD_UNIT.test(text) && !SYMBOL_LETTER.test(text)) return [];
  return [...text.matchAll(PROTECTED_TEXT)].map((m) => [m.index, m.index + m[0].length] as const);
}

/** Each character of `text` (by code point) as a drawing prints it. One can print as two: `ß` is `SS`. */
export function drawnCharacters(text: string): string[] {
  const units = unitSymbolRanges(text);
  const out: string[] = [];
  let at = 0;
  let k = 0;
  for (const ch of text) {
    while ((units[k]?.[1] ?? Infinity) <= at) k++;
    out.push(at >= (units[k]?.[0] ?? Infinity) ? ch : ch.toUpperCase());
    at += ch.length;
  }
  return out;
}

/**
 * Text as a drawing prints it: in capitals, except the symbols above. The model
 * keeps the words as they were typed. The writers (SVG, PDF, CAD) change them
 * as they draw, and every width measurement (`textWidth`,
 * `estimateTextWidthMm`) measures what prints, so wrapping, fitting and label
 * spacing match it. Doing it twice changes nothing.
 */
export function drawingCaps(text: string): string {
  return drawnCharacters(text).join("");
}

/**
 * Drawing layout is synchronous, like the kernel's pack scope. Deep calls to
 * shared metrics see the same choice as their parent sheet. Writers that await
 * receive the choice on the finished scene instead of keeping this scope open.
 */
let capitals = false;
export function withDrawingCapitals<T>(enabled: boolean, layout: () => T): T {
  const previous = capitals;
  capitals = enabled;
  try {
    const result = layout();
    if (result && typeof result === "object" && "then" in result && typeof result.then === "function") throw new Error("Drawing layout must be synchronous");
    return result;
  } finally {
    capitals = previous;
  }
}

export const measuringCapitals = (): boolean => capitals;
export const drawingText = (text: string): string => capitals ? drawingCaps(text) : text;
export const layoutCharacters = (text: string): readonly string[] => capitals ? drawnCharacters(text) : [...text];
