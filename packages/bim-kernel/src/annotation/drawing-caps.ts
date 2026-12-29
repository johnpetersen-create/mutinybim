// SPDX-License-Identifier: Apache-2.0
/**
 * What a drawing prints in capitals, and what it can't. Three things keep the
 * case they were typed in:
 *
 * - Greek letters and the micro sign, which are symbols on a drawing (and the
 *   PDF's standard fonts have no capital for the micro sign).
 * - IFC GlobalIds. They identify objects in BCF and IFC files and are case-sensitive.
 * - Unit symbols and abbreviations, metric and imperial: mm, kPa, ft, in., lb.
 *   The case can be part of the quantity (30 mA is not 30 MA), and one rule for
 *   all of them is one a reader can learn.
 *
 * Units spelled out (feet, inches) are words, so they print in capitals.
 * Nothing here guesses at a unit typed in the wrong case.
 */

import { unitSymbolRanges } from "@permitzip/bim-units";
import { isIfcGuid } from "../ifc-ids";
export { unitSymbolRanges };

function preservedRanges(text: string): readonly (readonly [number, number])[] {
  const units = unitSymbolRanges(text);
  if (text.length < 22) return units;
  // Check complete tokens so a longer reference cannot protect a 22-character prefix.
  const ids = [...text.matchAll(/[0-9A-Za-z_$]{22,}/g)]
    .filter((match) => isIfcGuid(match[0]))
    .map((match) => [match.index, match.index + match[0].length] as const);
  return ids.length ? [...units, ...ids].sort((a, b) => a[0] - b[0]) : units;
}

// Numbers, marks and already capitalized ASCII labels are unchanged under
// either policy, including any protected identifiers and unit symbols.
const unchangedAscii = (text: string): boolean => !/[a-z\u0080-\uffff]/.test(text);

/** Each character of `text` (by code point) as a drawing prints it. One can print as two: `ß` is `SS`. */
export function drawnCharacters(text: string): string[] {
  const ranges = preservedRanges(text);
  const out: string[] = [];
  let at = 0;
  let k = 0;
  for (const ch of text) {
    while ((ranges[k]?.[1] ?? Infinity) <= at) k++;
    out.push(at >= (ranges[k]?.[0] ?? Infinity) ? ch : ch.toUpperCase());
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
  if (unchangedAscii(text)) return text;
  return drawnCharacters(text).join("");
}

/**
 * Drawing layout is synchronous, like the kernel's pack scope. Deep calls to
 * shared metrics see the same choice as their parent sheet. Writers that await
 * receive the choice on the finished scene instead of keeping this scope open.
 * Outside a scope, such as sizing a schedule before it is placed, text is
 * measured in capitals, because that is how a project prints unless it says not to.
 */
let capitals = true;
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
export const layoutCharacters = (text: string): readonly string[] => capitals && !unchangedAscii(text) ? drawnCharacters(text) : [...text];
