import { textWidth } from "../annotation/text-layout";
import type { Vec2 } from "../types";
import { STANDARD_SHEET_CAP_RATIO } from "./printed-text";

/**
 * Fit-to-slot for title block values: one rule for the built-in title block
 * (`views.ts`) and every library title block (`title-block.ts`). A value is
 * measured with the shipped Liberation Sans advances (metric-compatible with
 * the Helvetica and Arial the SVG and PDF writers draw), so the scene both
 * writers read already holds the lines and sizes that print. Nothing here
 * depends on the writer: the SVG and the PDF print the same lines at the
 * same size.
 *
 * In order, a value:
 * 1. prints as it always did when it fits its slot on one line at its size;
 * 2. wraps at word boundaries, at its size, when the slot's height has room
 *    for the extra lines;
 * 3. shrinks, in 0.05 mm steps, wrapping again at each size, down to the
 *    legible minimum (`TITLE_BLOCK_MIN_CAP_MM`, the strip's label size);
 * 4. otherwise prints at the minimum, cut short with "…", and is reported
 *    (`fits: false`) so Print Proof can flag a sheet that is not issuable.
 *
 * Deterministic: integer steps, no font loading, no measurement at draw time.
 */

/** The smallest cap height a title block prints a value at, paper mm: the strip's own label size. */
export const TITLE_BLOCK_MIN_CAP_MM = 1.8;
/** Baseline-to-baseline pitch of a wrapped value, as a multiple of its cap height. */
export const TITLE_BLOCK_LINE_PITCH = 1.45;
const STEP_HUNDREDTHS = 5;
const ELLIPSIS = "…";
const EPS = 1e-6;

export interface TitleBlockFitSpec {
  /** Room across the slot, paper mm. */
  readonly widthMm: number;
  /** The value's own cap height, paper mm. */
  readonly capMm: number;
  /**
   * Room down the slot for the value, paper mm: from the first line's cap top
   * to the last line's baseline. Absent: one line only.
   */
  readonly heightMm?: number;
  /** At most this many lines, whatever the height allows. */
  readonly maxLines?: number;
  /** Baseline pitch as a multiple of the cap height (default `TITLE_BLOCK_LINE_PITCH`). */
  readonly pitch?: number;
  /** Smallest cap height (default `TITLE_BLOCK_MIN_CAP_MM`, never above `capMm`). */
  readonly minCapMm?: number;
  readonly bold?: boolean;
  /** The writer's cap height as a share of the em: a scene font's `capHeight`, else the standard sheet font's. */
  readonly capRatio?: number;
}

export interface TitleBlockTextFit {
  /** What prints, one entry per line (empty for an empty value). */
  readonly lines: readonly string[];
  /** Cap height every line prints at, paper mm. */
  readonly size: number;
  /** Baseline pitch at `size`, paper mm. */
  readonly pitchMm: number;
  /** False: even at the minimum size the value does not fit; the last line is cut short with "…". */
  readonly fits: boolean;
  readonly wrapped: boolean;
  readonly shrunk: boolean;
}

/** A title block value the drawer wrapped, shrank or could not fit, as the scene reports it. */
export interface TitleBlockFitRecord {
  /** The field the value prints (`project_name`, `sheet_title`, a custom key) or the slot's own name. */
  readonly field: string;
  /** The whole value, as the sheet holds it (upper-cased where the block prints capitals). */
  readonly text: string;
  readonly lines: readonly string[];
  readonly size: number;
  readonly nominalSize: number;
  readonly minSize: number;
  readonly fits: boolean;
  /** Where the value starts printing (first line's baseline start), paper mm. */
  readonly at: Vec2;
  /** The slot's room across, paper mm. */
  readonly widthMm: number;
}

/** Printed width of `text` at cap height `cap` (paper mm). */
export function titleBlockTextWidthMm(text: string, cap: number, bold = false, capRatio = STANDARD_SHEET_CAP_RATIO): number {
  return textWidth(bold ? "bold" : "regular", text, cap / capRatio);
}

function linesAllowed(spec: TitleBlockFitSpec, size: number, pitch: number): number {
  if (spec.heightMm !== undefined && size > spec.heightMm + EPS) return 0;
  const byHeight = spec.heightMm === undefined ? 1 : Math.max(1, 1 + Math.floor((spec.heightMm - size + EPS) / (pitch * size)));
  return Math.max(1, Math.min(spec.maxLines ?? Infinity, byHeight));
}

/** Greedy word wrap at `size`; null when a word alone is too wide or the lines outnumber `allowed`. */
function wrapAt(words: readonly string[], size: number, spec: TitleBlockFitSpec, allowed: number): string[] | null {
  const width = (s: string) => titleBlockTextWidthMm(s, size, spec.bold, spec.capRatio);
  const room = spec.widthMm + EPS;
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if (width(word) > room) return null;
    const next = line ? `${line} ${word}` : word;
    if (!line || width(next) <= room) line = next;
    else {
      lines.push(line);
      if (lines.length >= allowed) return null;
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines.length <= allowed ? lines : null;
}

/** The longest start of `text` that fits `room` with "…" after it. */
function cutShort(text: string, size: number, spec: TitleBlockFitSpec): string {
  const width = (s: string) => titleBlockTextWidthMm(s, size, spec.bold, spec.capRatio);
  if (width(text) <= spec.widthMm + EPS) return text;
  // Accumulate the advances once, preserving whole code points. Even the
  // overflow marker must fit. The scene still records a slot too narrow for it.
  let used = width(ELLIPSIS);
  if (used > spec.widthMm + EPS) return "";
  let prefix = "";
  for (const ch of text) {
    used += width(ch);
    if (used > spec.widthMm + EPS) break;
    prefix += ch;
  }
  return prefix.trimEnd() + ELLIPSIS;
}

/** Fit one title block value to its slot (see the module comment for the order of attempts). */
export function fitTitleBlockText(text: string, spec: TitleBlockFitSpec): TitleBlockTextFit {
  const pitchK = spec.pitch ?? TITLE_BLOCK_LINE_PITCH;
  const cap = spec.capMm;
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return { lines: [], size: cap, pitchMm: cap * pitchK, fits: true, wrapped: false, shrunk: false };
  const clean = words.join(" ");
  // 1. As it always printed: one line at its own size.
  if (linesAllowed(spec, cap, pitchK) > 0 && titleBlockTextWidthMm(clean, cap, spec.bold, spec.capRatio) <= spec.widthMm + EPS) {
    return { lines: [clean], size: cap, pitchMm: cap * pitchK, fits: true, wrapped: false, shrunk: false };
  }
  // 2–3. Wrap at its size, then shrink step by step (wrapping again at each size).
  const capH = Math.round(cap * 100);
  const minH = Math.min(capH, Math.round((spec.minCapMm ?? TITLE_BLOCK_MIN_CAP_MM) * 100));
  const heights: number[] = [];
  for (let h = capH; h > minH; h -= STEP_HUNDREDTHS) heights.push(h);
  heights.push(minH);
  for (const h of heights) {
    const size = h / 100;
    const lines = wrapAt(words, size, spec, linesAllowed(spec, size, pitchK));
    if (lines) return { lines, size, pitchMm: size * pitchK, fits: true, wrapped: lines.length > 1, shrunk: h < capH };
  }
  // 4. Not even at the minimum: print what fits at the minimum and say so.
  const size = minH / 100;
  const allowed = linesAllowed(spec, size, pitchK);
  if (!allowed) return { lines: [], size, pitchMm: size * pitchK, fits: false, wrapped: false, shrunk: minH < capH };
  const width = (s: string) => titleBlockTextWidthMm(s, size, spec.bold, spec.capRatio);
  const lines: string[] = [];
  let line = "";
  let rest = 0;
  for (; rest < words.length; rest++) {
    const word = words[rest];
    if (word === undefined) break;
    const next = line ? `${line} ${word}` : word;
    if (!line || width(next) <= spec.widthMm + EPS) line = next;
    else {
      if (lines.length + 1 >= allowed) break;
      const shown = cutShort(line, size, spec);
      if (shown) lines.push(shown);
      line = word;
    }
  }
  const tail = rest < words.length ? `${line} ${words.slice(rest).join(" ")}` : line;
  const last = cutShort(tail, size, spec);
  if (last) lines.push(last);
  return { lines, size, pitchMm: size * pitchK, fits: false, wrapped: lines.length > 1, shrunk: minH < capH };
}
