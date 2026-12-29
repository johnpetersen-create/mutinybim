// SPDX-License-Identifier: Apache-2.0
import { VOLUME_FLOW_SPELLINGS } from "./units";
// Units whose symbol has a capital. `h`, `p`, `dc` and `ac` are watt-hours, peak, and the two currents.
const CAPITAL_UNIT = "(?:W(?:h|p|dc|ac|th|e)?|VAh|VA[Rr]h?|var|VA|V(?:AC|DC|ac|dc|rms)?|A(?:h|IC|AC|DC|ac|dc|rms)?|Hz|Pa|eV|J|N|F|H|S|C|T|K|L|B(?:A|m|i)?|Bq|Gy|Sv|\u03a9|\u2126)";
const MICRO = "[\u00b5\u03bc]";
/** Small letters that spell no word, so they are units wherever they stand. */
const METRIC = "[nmcdk]m|[mk]g|[nm]s|ml|lpm|k?l[mx]|[mk]?mol|mbar|kcal|kgf|m(?=[\u207b\u00b9\u00b2\u00b3\u2074])";
const IMPERIAL = `(?:sq|cu)\\.?[ \u00a0\u202f](?:ft|in|yd)|ftUS|k?ft|yd|lbs?|lbf|oz|kips?|plf|klf|pli|ps[if][gad]?|ks[if]|pc[fi]|${VOLUME_FLOW_SPELLINGS}|cfs|gp[mdhf]|fp[ms]|mph|rpm|pp[mb]|sf|[Gg]al|b?hp|hr|k?cmil|[kM]?Btuh?|MMBtuh?|in(?=[\u00b2\u00b3\u2074]|\\^?[2-4](?![0-9]))`;
const SMALL = `(?:${METRIC}|${IMPERIAL})`;
/** With a prefix, or with a small letter of its own. Without a prefix `We` and `var` are words, so they aren't here. */
const SYMBOL = `(?:${MICRO}(?:${CAPITAL_UNIT}|mHg|[mgsl]|mol|bar|mho)|[mknpdchMGT]${CAPITAL_UNIT}|k?N-?m|Wh|VAh|VArh?|Ah|Hz|Pa|eV|Bq|Gy|Sv|${SMALL})`;
/** Symbols that are also letters or words. They are units only after a number, or joined to another unit. */
const LOOSE = "(?:in|min|sec|yr|rad|bar|mho|mils?|tons?|deg|cd|ha|ac|cf|cy|lf|fc|ga|gr|[lmsghdk])";
const END = "(?![\\p{L}\\p{M}_])";
/** A single letter leads a compound such as `N·m`, `W/(m²·K)`, `L/s` or `m/s` only before another unit. */
const LEAD = `[WNJAVCLhm](?=[\u00b7\u22c5/]\\(?(?:${SMALL}|min|[msh])${END})`;
/** A number (`5`, `1,219`, `3 1/2`, `24x12`), but not the end of a name such as `S-623`. */
const NUMBER = "(?<=(?<!(?<!\\d)[\\p{L}#](?<!ft)-?)(?<![\\d.,])[\\d\u00bc-\u00be\u2150-\u215e][\\d.,\u00bc-\u00be\u2150-\u215e]*";
const SPACE = "[ \u00a0\u202f]";
/** `2 in the` and `1 in 16` are words. `10d` is a nail, and `3g` is as likely to be a mark. */
const AFTER_NUMBER = `${NUMBER}${SPACE})(?!in${SPACE}(?:\\d|(?:the|an?|all|any|each|every|its|one|this|that|these|those|both|total|use|place|model|order|scope)${END}))${LOOSE}|${NUMBER}\\+${SPACE})fc|${NUMBER}-?)(?:in|m|d|k)`;
/** A heading's unit, `Width (in)` or `Width, in.`, and cells holding only a unit, including in a pasted CSV. */
const HEADING = "(?<=,[\\d.]*,)(?:in|min|sec|m|s|h)(?=,)|(?<=[\\p{L}\\d.] \\()(?:in|min|sec|m|s|h)(?=\\.?\\))|(?<=[\\p{L}\\d.], )in(?=\\.?$)|(?<=^\\s*)(?:in|min|sec|m|s|h)(?=\\.?\\s*$)";
const POWER = "(?:\u207b?[\u00b9\u00b2\u00b3\u2074]|\\^?[2-4](?![0-9]))?";
/** The rest of a compound unit: `kN·m`, `mW/(cm²·K)`, `kip-ft`, `h·ft²·°F/Btu`. */
const REST = `(?:[\u00b7\u22c5*/-]\\(?(?:${SYMBOL}|${CAPITAL_UNIT}|${LOOSE}|\u00b0[FC])${END}${POWER}\\)?${END})*`;
/** Match the whole gauge unit before checking the final letter boundary:
 * neither mmHg nor inHg has a word break before the fluid. */
const GAUGE = `(?:mm|cm|in|ft|")\\.?${SPACE}?(?:Hg|[Ww]\\.?[GgCc]\\.?|H[2\u2082]O)`;
// Only a lowercase ASCII letter can start any of the context-dependent
// spellings. Test that first so a long run of digits or padding isn't
// rescanned backwards from every position in it.
const CONTEXT_UNIT = `(?=[a-z])(?:${AFTER_NUMBER}|${HEADING})`;
const UNIT = new RegExp(`(?<![\\p{L}\\p{M}_])(?:${GAUGE}|${SYMBOL}|${LEAD}|${CONTEXT_UNIT})${END}${POWER}${REST}`, "gu");
const SMALL_LETTER = /\p{Ll}/u;
const SYMBOL_LETTER = /[\u00b5\u0370-\u03ff\u1f00-\u1fff]/;
const PROTECTED_TEXT = new RegExp(`${UNIT.source}|${SYMBOL_LETTER.source}+`, "gu");

/** Where `text` holds Greek letters, micro signs and unit symbols that print as typed, as start and end offsets. */
export function unitSymbolRanges(text: string): readonly (readonly [number, number])[] {
  if (!SMALL_LETTER.test(text) && !SYMBOL_LETTER.test(text)) return [];
  return [...text.matchAll(PROTECTED_TEXT)].map((m) => [m.index, m.index + m[0].length] as const);
}
