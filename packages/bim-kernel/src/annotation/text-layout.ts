import { isDrawingSubject } from "../disciplines/registry";
import { drawingText, layoutCharacters, measuringCapitals } from "./drawing-caps";
import { NOTE_FONT_CODEPOINTS, NOTE_FONT_FACES } from "./font-metrics.generated";
import { numericGlyphFallback } from "./glyph-fallback";
import { DEFAULT_NOTE_SIZE_MM, LINE_BREAK, sameStyle, type NoteAlign, type NoteParagraph, type NoteRun } from "./rich-text";

/**
 * The one text layout engine for notes. The screen (SVG) and the PDF both draw
 * its output, so the line breaks and glyph positions you see are the ones that
 * print. Widths come from the shipped fonts' own advance tables
 * (`font-metrics.generated.ts`); no kerning and no ligatures, in either
 * writer, so a run's printed width is exactly the sum of its advances.
 *
 * The vertical model is CSS's: each run's line height is
 * `em × LINE_HEIGHT × lineSpacing`, split as half-leading above and below the
 * font's ascent and descent, and a line is as tall as its tallest run or the
 * paragraph's own size (the strut). The in-place editor styles its text with
 * the same numbers, so its caret sits on the laid-out glyphs.
 *
 * All lengths are paper mm, relative to the box's top-left corner, unrotated.
 */

/** An angle on paper (degrees, clockwise) turned so words never read upside down or downward: within [-90, 90). */
export function readableAngleDeg(deg: number): number {
  let a = ((deg % 360) + 360) % 360;
  if (a >= 270) a -= 360;
  if (a >= 90) a -= 180;
  return Math.round(a * 100) / 100;
}

export type NoteFace = keyof typeof NOTE_FONT_FACES;

/** Line height as a multiple of the font size (em), before the note's line spacing. */
export const NOTE_LINE_HEIGHT = 1.2;
/** List indent per level, as a multiple of the paragraph's font size. */
export const NOTE_LIST_INDENT_EM = 1.8;
/** Gap between a list marker and the text, as a multiple of the marker's font size. */
const MARKER_GAP_EM = 0.35;
const EPS = 1e-6;

const INDEX: ReadonlyMap<number, number> = new Map(NOTE_FONT_CODEPOINTS.map((cp, i) => [cp, i]));
const QUESTION = INDEX.get(0x3f) ?? 0;
/** Font tables describe fixed fractions of an em. Keep those fractions once per face. */
function fractionsOf(face: NoteFace): readonly number[] {
  const { widths, unitsPerEm } = NOTE_FONT_FACES[face];
  return Array.from(widths, (width) => width / unitsPerEm);
}
const FRACTIONS: Readonly<Record<NoteFace, readonly number[]>> = {
  regular: fractionsOf("regular"),
  bold: fractionsOf("bold"),
  italic: fractionsOf("italic"),
  boldItalic: fractionsOf("boldItalic"),
};
const REGULAR = NOTE_FONT_FACES.regular;
/** Cap height as a fraction of the em, from the regular face; every face of a family sizes from it. */
const CAP_RATIO = REGULAR.capHeight / REGULAR.unitsPerEm;
const ASCENT_RATIO = REGULAR.ascent / REGULAR.unitsPerEm;
const DESCENT_RATIO = -REGULAR.descent / REGULAR.unitsPerEm;

/** How far a line of text of this cap height rises above its baseline (the cap height) and falls below it (the font's descent), paper mm. */
export function glyphVerticalExtents(capHeightMm: number): { readonly capMm: number; readonly descentMm: number } {
  const em = capHeightMm / CAP_RATIO;
  return { capMm: capHeightMm, descentMm: em * DESCENT_RATIO };
}

/** The em (font size) in paper mm for a cap height in paper mm. */
export function emForCapHeight(capHeightMm: number): number {
  return capHeightMm / CAP_RATIO;
}

export function faceOf(run: Pick<NoteRun, "bold" | "italic">): NoteFace {
  return run.bold ? (run.italic ? "boldItalic" : "bold") : run.italic ? "italic" : "regular";
}

/**
 * What a character prints as: itself; a fraction or subscript the note font lacks as plain digits (`7/8`, or `-7/8`
 * after the digit `previous`); anything else it lacks as "?".
 */
export function printable(ch: string, previous = ""): string {
  if (INDEX.has(ch.codePointAt(0) ?? -1)) return ch;
  return numericGlyphFallback(ch, previous) ?? "?";
}

/**
 * Advance of one character in paper mm, of what it prints as after `previous`. `printed` is the character a drawing
 * puts there: its capital (`ß` is two), or itself in a symbol whose case matters (`layoutCharacters`).
 */
export function advance(face: NoteFace, ch: string, em: number, previous = "", printed = drawingText(ch)): number {
  const words = INDEX.has(ch.codePointAt(0) ?? -1) ? printed : numericGlyphFallback(ch, previous) ?? "?";
  return widthOf(face, words) * em;
}

/** The glyphs of `printed` as they stand, as a fraction of the em. */
function widthOf(face: NoteFace, printed: string): number {
  const fractions = FRACTIONS[face];
  let w = 0;
  for (const c of printed) w += fractions[INDEX.get(c.codePointAt(0) ?? -1) ?? QUESTION] ?? 0;
  return w;
}

export function textWidth(face: NoteFace, text: string, em: number): number {
  const printed = layoutCharacters(text);
  let w = 0;
  let previous = "";
  let i = 0;
  for (const ch of text) {
    w += advance(face, ch, em, previous, printed[i++]);
    previous = ch;
  }
  return w;
}

/** Contiguous text in one style at natural spacing, as typed; the writers draw each piece as `pieceWords` says from `x` on `baseline`. */
export interface GlyphPiece {
  readonly text: string;
  /** What prints, where the piece alone doesn't say: a unit symbol split by a style change or a narrow box (`m` then `A`). */
  readonly printed?: readonly string[];
  readonly x: number;
  readonly baseline: number;
  readonly width: number;
  readonly face: NoteFace;
  /** Font size, paper mm. */
  readonly em: number;
  /** "#rrggbb", or null for black. */
  readonly color: string | null;
  /** List number or bullet. */
  readonly marker?: true;
}

/** A piece's words as a drawing prints them. */
export const pieceWords = (piece: Pick<GlyphPiece, "text" | "printed">): string => piece.printed?.join("") ?? piece.text;
/** One entry per original code point, even when one letter prints as two. */
export const pieceCharacters = (piece: Pick<GlyphPiece, "text" | "printed">): readonly string[] => piece.printed ?? [...piece.text];
/** A piece's words, with what prints only where that isn't what the words alone give. */
export const wordsOfPiece = (text: string, printed: readonly string[]): Pick<GlyphPiece, "text" | "printed"> => (printed.join("") === text ? { text } : { text, printed });

/** Underline: a filled bar from x0 to x1, its top at `y`. */
export interface UnderlineBar {
  readonly x0: number;
  readonly x1: number;
  readonly y: number;
  readonly thickness: number;
  readonly color: string | null;
}

export interface LaidOutLine {
  readonly paragraph: number;
  readonly top: number;
  readonly height: number;
  readonly baseline: number;
  /** Where the line's text starts and ends (trailing spaces excluded). */
  readonly left: number;
  /** Only a General Notes or alignment-grouped row includes its marker in mask and leader bounds. */
  readonly markerLeft?: number;
  readonly right: number;
  readonly pieces: readonly GlyphPiece[];
  readonly underlines: readonly UnderlineBar[];
}

export interface NoteLayout {
  readonly width: number;
  /** Box height: the fixed height, or the text's. */
  readonly height: number;
  readonly contentHeight: number;
  /** Lines that fit the box (a fixed-height box drops the rest and says so). */
  readonly lines: readonly LaidOutLine[];
  readonly overflow: boolean;
}

export interface LayoutOptions {
  readonly width: number;
  /** Fixed box height, or null to grow with the text. */
  readonly height: number | null;
  /** The note's text size (cap height, paper mm) for runs without one. */
  readonly size?: number;
  readonly lineSpacing?: number;
  /** Never break a line between a whole number and its fraction. Profiled structural views ask for this. */
  readonly keepMeasures?: boolean;
  /** Shared marker column (paper mm) resolved from the note's view-scoped `alignGroup`, when assigned. */
  readonly alignColumnMm?: number;
}

interface Glyph {
  readonly ch: string;
  readonly printed: string;
  readonly run: number;
  readonly w: number;
}

interface StyledRun {
  readonly face: NoteFace;
  readonly em: number;
  readonly vertical: { readonly above: number; readonly below: number };
  readonly color: string | null;
  readonly underline: boolean;
}

type Token = { readonly kind: "word" | "space"; readonly glyphs: Glyph[]; readonly width: number } | { readonly kind: "break" };

/** Reflow reuses advances when only the box width, alignment or line spacing
 * changes. Keep one entry per live run list. Check the actual text and glyph
 * metrics too, so a mutable editor draft or a capitals change cannot go stale. */
const advances = new WeakMap<readonly NoteRun[], {
  capitals: boolean; text: string[]; styles: readonly StyledRun[]; tokens: Token[];
}>();

function measuredTokens(runs: readonly NoteRun[], styles: readonly StyledRun[]): Token[] {
  const cached = advances.get(runs);
  const capitals = measuringCapitals();
  if (
    cached &&
    cached.capitals === capitals &&
    cached.text.length === runs.length &&
    runs.every((run, i) => cached.text[i] === run.text && cached.styles[i]?.face === styles[i]?.face && cached.styles[i]?.em === styles[i]?.em)
  ) {
    return cached.tokens;
  }
  const tokens = tokenize(runs.map((r, run) => ({ run, text: r.text })), styles);
  advances.set(runs, { capitals, text: runs.map((r) => r.text), styles, tokens });
  return tokens;
}

function tokenize(text: { run: number; text: string }[], styles: readonly StyledRun[]): Token[] {
  const tokens: Token[] = [];
  let current: { kind: "word" | "space"; glyphs: Glyph[]; width: number } | null = null;
  const flush = () => {
    if (current) tokens.push(current);
    current = null;
  };
  // A style change can split a mixed number, or a unit symbol, across runs within the same word.
  const drawn = layoutCharacters(text.map((part) => part.text).join(""));
  let at = 0;
  let previous = "";
  for (const part of text) {
    const style = styles[part.run];
    if (!style) {
      at += [...part.text].length;
      continue;
    }
    for (const raw of part.text) {
      const printed = drawn[at++];
      if (raw === LINE_BREAK) {
        flush();
        tokens.push({ kind: "break" });
        previous = "";
        continue;
      }
      // A character prints as itself, a missing fraction or subscript as plain digits (`15-7/8`), anything else as "?".
      for (const ch of printable(raw === "\t" ? " " : raw, previous)) {
        const kind = ch === " " ? "space" : "word";
        if (!current || current.kind !== kind) {
          flush();
          current = { kind, glyphs: [], width: 0 };
        }
        // Itself, or its place in what the font has no glyph for.
        const as = ch === raw && printed !== undefined ? printed : ch;
        const w = widthOf(style.face, as) * style.em;
        current.glyphs.push({ ch, printed: as, run: part.run, w });
        current.width += w;
      }
      previous = raw;
    }
  }
  flush();
  return tokens;
}

/**
 * A whole number and its fraction (`11 5/8"`) as one word, so a line never breaks between them. Where the two together
 * are wider than the line they are left apart and wrap at the space, which keeps both readable.
 */
function joinMeasures(tokens: readonly Token[], avail: number): Token[] {
  const out: Token[] = [];
  const words = (t: Token) => (t.kind === "break" ? "" : t.glyphs.map((g) => g.ch).join(""));
  for (const token of tokens) {
    const space = out[out.length - 1];
    const whole = out[out.length - 2];
    if (token.kind === "word" && space?.kind === "space" && space.glyphs.length === 1 && whole?.kind === "word" && /\d$/.test(words(whole)) && /^\d+\/\d+(?!\d)/.test(words(token))) {
      const width = whole.width + space.width + token.width;
      if (width <= avail + EPS) {
        out.splice(-2, 2, { kind: "word", glyphs: [...whole.glyphs, ...space.glyphs, ...token.glyphs], width });
        continue;
      }
    }
    out.push(token);
  }
  return out;
}

/** Numbered list markers by level: 1. a. i. then repeat. */
function numberLabel(level: number, n: number): string {
  switch (level % 3) {
    case 1: {
      let s = "";
      let k = n;
      while (k > 0) {
        k -= 1;
        s = String.fromCharCode(97 + (k % 26)) + s;
        k = Math.floor(k / 26);
      }
      return `${s}.`;
    }
    case 2:
      return `${roman(n)}.`;
    default:
      return `${n}.`;
  }
}

function roman(n: number): string {
  const table: Array<[number, string]> = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
  let out = "";
  let k = n;
  for (const [v, s] of table) while (k >= v) {
    out += s;
    k -= v;
  }
  return out;
}

const BULLETS = ["\u2022", "\u2013"] as const;

/** List markers for every paragraph (null when not a list item): counts continue across a list and restart after body text. */
export function listMarkers(paragraphs: readonly NoteParagraph[]): Array<string | null> {
  const counters: number[] = [];
  return paragraphs.map((p) => {
    const list = p.list;
    if (!list) {
      counters.length = 0;
      return null;
    }
    counters.length = Math.min(counters.length, list.level + 1);
    if (list.kind === "bullet") {
      counters[list.level] = 0;
      return BULLETS[list.level % BULLETS.length] ?? "\u2022";
    }
    const next = list.start ?? (counters[list.level] ?? 0) + 1;
    counters[list.level] = next;
    return numberLabel(list.level, next);
  });
}

/** Shared marker pattern for both single-box General Notes sections and view-scoped note alignment groups. */
const NOTE_MARKER_PATTERN = /^((?:[a-z]{1,2}|\d+)[.)]|[•–*-])[ \t]+(?=\S)/i;
const GENERAL_NOTES_HEADING = /(?:^|\s)general\s+notes\s*:?\s*(?:\(.*\))?$/i;

/** Resolved hanging-indent geometry for one marked paragraph (paper mm). */
export interface NoteMarkerColumn {
  /** Measured marker width, paper mm. */
  readonly width: number;
  /** Character length of a typed marker prefix (0 for native list items). */
  readonly length: number;
  /** Character offset where the first body word starts (0 for native list items). */
  readonly body: number;
  /** Paper mm x-coordinate where body text and wrapped continuation lines align. */
  readonly indent: number;
  /** Paper mm x-coordinate where the marker sits flush left (0 for top-level items). */
  readonly markerX: number;
}

interface MeasuredMarker {
  readonly width: number;
  readonly length: number;
  readonly body: number;
}

/**
 * Single source of truth for measuring one paragraph's leading marker (either a native rich-text list marker
 * or a typed marker such as `A.`, `AA.`, `9.`, `10.`, `13.`, `•`, `–`, `*`, `-` with space/tab delimiter and
 * arbitrary mixed run styles). Returns null for headings, plain prose, or center/right-aligned paragraphs.
 */
function measureParagraphMarker(p: NoteParagraph, size: number, listMarker: string | null): MeasuredMarker | null {
  if (p.align && p.align !== "left" && p.align !== "justify") return null;
  if (p.list) {
    const width = textWidth("regular", listMarker ?? "", emForCapHeight(p.runs[0]?.size ?? size));
    return { width, length: 0, body: 0 };
  }
  const text = p.runs.map((r) => r.text).join("");
  const match = NOTE_MARKER_PATTERN.exec(text);
  if (!match?.[1]) return null;
  const length = match[1].length;
  let remaining = length;
  let width = 0;
  for (const run of p.runs) {
    const part = run.text.slice(0, remaining);
    width += textWidth(faceOf(run), part, emForCapHeight(run.size ?? size));
    remaining -= part.length;
    if (!remaining) break;
  }
  return { width, length, body: match[0].length };
}

/**
 * Widest marker column (marker width + gap, paper mm) across all marked paragraphs of one note.
 * Used by `noteAlignGroupColumns` to measure an explicit view-scoped alignment group before `textBlockFor`
 * lays out individual items. Returns 0 when the note contains no marked paragraphs (e.g. a heading box).
 */
export function measureNoteMaxMarkerColumn(paragraphs: readonly NoteParagraph[], size: number, markers = listMarkers(paragraphs)): number {
  const em = emForCapHeight(size);
  let maxColumn = 0;
  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i];
    if (!p) continue;
    const measured = measureParagraphMarker(p, size, markers[i] ?? null);
    if (!measured) continue;
    const col = measured.width + MARKER_GAP_EM * em;
    if (col > maxColumn) maxColumn = col;
  }
  return maxColumn;
}

/**
 * Marker columns for every paragraph of a note, in paper mm.
 *
 * - With `alignColumnMm` (explicit view-scoped `alignGroup`): every marked paragraph aligns to the group's
 *   shared column, while unmarked paragraphs (headings, plain prose) stay untouched.
 * - Without `alignColumnMm` (standalone note): only marked paragraphs inside a General Notes heading section
 *   align, each section measured independently; standalone notes like `"A. Smith"` and ordinary lists stay
 *   unchanged.
 *
 * Both the editor caret overlay and the drawing/SVG/PDF layout call this same function.
 */
export function noteMarkerColumns(
  paragraphs: readonly NoteParagraph[],
  size: number,
  markers = listMarkers(paragraphs),
  alignColumnMm?: number,
): Array<NoteMarkerColumn | null> {
  const em = emForCapHeight(size);
  if (alignColumnMm !== undefined && alignColumnMm > 0) {
    return paragraphs.map((p, i) => {
      const measured = measureParagraphMarker(p, size, markers[i] ?? null);
      if (!measured) return null;
      const base = Math.max(alignColumnMm, measured.width + MARKER_GAP_EM * em);
      const level = p.list?.level ?? 0;
      return { width: measured.width, length: measured.length, body: measured.body, indent: (level + 1) * base, markerX: level * base };
    });
  }
  let section: { width: number } | undefined;
  const rows = paragraphs.map((p, i) => {
    const text = p.runs.map((r) => r.text).join("");
    const match = NOTE_MARKER_PATTERN.exec(text);
    if (!p.list && !match) {
      // Plain paragraphs end the list. Empty spacers preserve its scope.
      const label = text.trim();
      if (label) {
        const title = GENERAL_NOTES_HEADING.exec(label);
        section = title && (!title.index || isDrawingSubject(label.slice(0, title.index)))
          ? { width: textWidth("bold", "WW.", em) }
          : undefined;
      }
      return null;
    }
    if (!section) return null;
    const measured = measureParagraphMarker(p, size, markers[i] ?? null);
    if (!measured) return null;
    section.width = Math.max(section.width, measured.width);
    return { section, ...measured };
  });
  return rows.map((row, i) => {
    if (!row) return null;
    const indent = row.section.width + MARKER_GAP_EM * em;
    const level = paragraphs[i]?.list?.level ?? 0;
    return { width: row.width, length: row.length, body: row.body, indent: (level + 1) * indent, markerX: level * indent };
  });
}

/** Where a paragraph's text starts: list items indent one step per level, plus one for the marker. */
export function paragraphIndent(paragraph: NoteParagraph, noteSize: number): number {
  return paragraph.list ? (paragraph.list.level + 1) * NOTE_LIST_INDENT_EM * emForCapHeight(noteSize) : 0;
}

/** Above and below the baseline for one size, CSS half-leading. */
function extent(em: number, lineSpacing: number): { above: number; below: number } {
  const lh = em * NOTE_LINE_HEIGHT * lineSpacing;
  const half = (lh - em * (ASCENT_RATIO + DESCENT_RATIO)) / 2;
  return { above: em * ASCENT_RATIO + half, below: em * DESCENT_RATIO + half };
}

/**
 * Lay out a note's paragraphs in a box `width` wide. Greedy line breaking at
 * spaces (the spaces at a break hang past the edge, as in the editor); a word
 * wider than the line breaks between characters; Shift+Enter breaks a line.
 */
export function layoutNote(paragraphs: readonly NoteParagraph[], opts: LayoutOptions): NoteLayout {
  const noteSize = opts.size ?? DEFAULT_NOTE_SIZE_MM;
  const spacing = opts.lineSpacing ?? 1;
  const width = opts.width;
  const markers = listMarkers(paragraphs);
  const columns = noteMarkerColumns(paragraphs, noteSize, markers, opts.alignColumnMm);
  let tooNarrow = false;
  const lines: LaidOutLine[] = [];
  const strut = extent(emForCapHeight(noteSize), spacing);
  let y = 0;

  paragraphs.forEach((paragraph, pi) => {
    const styles: StyledRun[] = paragraph.runs.map((r) => {
      const em = emForCapHeight(r.size ?? noteSize);
      return { face: faceOf(r), em, vertical: extent(em, spacing), color: r.color ?? null, underline: Boolean(r.underline) };
    });
    const column = columns[pi];
    const indent = column?.indent ?? paragraphIndent(paragraph, noteSize);
    const avail = Math.max(width - indent, 0);
    const align: NoteAlign = paragraph.align ?? "left";
    const split = measuredTokens(paragraph.runs, styles);
    const first = split[0];
    const prefix = column?.length && first?.kind === "word" && split[1]?.kind === "space" ? first.glyphs : [];
    const body = prefix.length ? split.slice(2) : split;
    const tokens = opts.keepMeasures ? joinMeasures(body, avail) : body;

    // Lines as glyph lists, with whether each ended at a hard break (not justified).
    const built: Array<{ glyphs: Glyph[]; hard: boolean }> = [];
    let line: Glyph[] = [];
    let lineWidth = 0;
    let pending: Glyph[] = [];
    let pendingWidth = 0;
    const commit = (hard: boolean) => {
      if (pending.length > 0) line.push(...pending);
      built.push({ glyphs: line, hard });
      line = [];
      lineWidth = 0;
      pending = [];
      pendingWidth = 0;
    };
    for (const token of tokens) {
      if (token.kind === "break") {
        commit(true);
        continue;
      }
      if (token.kind === "space") {
        pending.push(...token.glyphs);
        pendingWidth += token.width;
        continue;
      }
      if (line.length > 0 && lineWidth + pendingWidth + token.width > avail + EPS) {
        commit(false);
      }
      line.push(...pending);
      lineWidth += pendingWidth;
      pending = [];
      pendingWidth = 0;
      if (lineWidth + token.width <= avail + EPS) {
        line.push(...token.glyphs);
        lineWidth += token.width;
        continue;
      }
      // Longer than the line: break between characters, at least one per line.
      for (const g of token.glyphs) {
        if (line.length > 0 && lineWidth + g.w > avail + EPS) commit(false);
        line.push(g);
        lineWidth += g.w;
      }
    }
    commit(true);

    built.forEach((entry, li) => {
      const markerCount = li === 0 ? prefix.length : 0;
      const glyphs = markerCount ? [...prefix, ...entry.glyphs] : entry.glyphs;
      let end = glyphs.length;
      while (end > 0 && glyphs[end - 1]?.ch === " ") end--;
      let natural = 0;
      let spaces = 0;
      for (const g of glyphs.slice(markerCount, end)) {
        natural += g.w;
        if (g.ch === " ") spaces++;
      }
      const lastOfParagraph = li === built.length - 1 || entry.hard;
      const slack = Math.max(avail - natural, 0);
      const offset = align === "center" ? slack / 2 : align === "right" ? slack : 0;
      const stretch = align === "justify" && !lastOfParagraph && spaces > 0 && natural <= avail ? slack / spaces : 0;

      let above = strut.above;
      let below = strut.below;
      let prevRun = -1;
      for (const { run } of glyphs) {
        if (run !== prevRun) {
          prevRun = run;
          const e = styles[run]?.vertical;
          if (!e) throw new Error("A piece of this note names a text style the note doesn't have.");
          above = Math.max(above, e.above);
          below = Math.max(below, e.below);
        }
      }
      const top = y;
      const baseline = top + above;
      const height = above + below;
      y += height;

      const pieces: GlyphPiece[] = [];
      const underlines: UnderlineBar[] = [];
      const left = indent + offset;
      let x = markerCount ? 0 : left;
      let piece: { text: string; printed: string[]; x: number; width: number; run: number } | null = null;
      const pushPiece = (marker = false) => {
        const s = piece ? styles[piece.run] : undefined;
        if (piece && s && piece.text.length > 0) pieces.push({ ...wordsOfPiece(piece.text, piece.printed), x: piece.x, baseline, width: piece.width, face: s.face, em: s.em, color: s.color, ...(marker ? { marker: true } : {}) });
        piece = null;
      };
      for (let i = 0; i < glyphs.length; i++) {
        if (markerCount && i === markerCount) {
          pushPiece(true);
          x = left;
        }
        const g = glyphs[i];
        if (!g) continue;
        // A justified space ends the piece: the writers place each piece, so stretched gaps stay exact.
        // Keep a measurement editable as its own run, but print consecutive
        // words in one piece when the style stays the same.
        if (piece && piece.run !== g.run) {
          const prior = paragraph.runs[piece.run];
          const next = paragraph.runs[g.run];
          if (prior && next && sameStyle(prior, next)) piece.run = g.run;
        }
        if (!piece || piece.run !== g.run) {
          pushPiece(i < markerCount);
          piece = { text: "", printed: [], x, width: 0, run: g.run };
        }
        piece.text += g.ch;
        piece.printed.push(g.printed);
        piece.width += g.w;
        x += g.w;
        if (g.ch === " " && i < end) {
          if (stretch > 0) {
            pushPiece();
            x += stretch;
          }
        }
      }
      pushPiece();
      const right = left + natural + stretch * spaces;

      // Underlines span each underlined run's printed glyphs (trailing spaces at the edge excluded).
      let cursor = markerCount ? 0 : left;
      if (column && right > width + EPS) tooNarrow = true;
      for (let i = 0; i < glyphs.length; i++) {
        const g = glyphs[i];
        if (!g) continue;
        if (i === markerCount) cursor = left;
        const s = styles[g.run];
        const w = g.w + (g.ch === " " && i < end ? stretch : 0);
        if (s?.underline && i < end) {
          const m = NOTE_FONT_FACES[s.face];
          const thickness = (m.underlineThickness / m.unitsPerEm) * s.em;
          const yTop = baseline - (m.underlinePosition / m.unitsPerEm) * s.em - thickness / 2;
          const last = underlines[underlines.length - 1];
          if (last && Math.abs(last.x1 - cursor) < EPS && Math.abs(last.y - yTop) < EPS && last.color === s.color && Math.abs(last.thickness - thickness) < EPS) {
            underlines[underlines.length - 1] = { ...last, x1: cursor + w };
          } else {
            underlines.push({ x0: cursor, x1: cursor + w, y: yTop, thickness, color: s.color });
          }
        }
        cursor += w;
      }

      const marker = li === 0 ? markers[pi] : null;
      if (marker) {
        const first = paragraph.runs[0];
        const em = emForCapHeight(first?.size ?? noteSize);
        const mw = textWidth("regular", marker, em);
        pieces.unshift({ ...wordsOfPiece(marker, layoutCharacters(marker)), x: column?.markerX ?? (indent - em * MARKER_GAP_EM - mw), baseline, width: mw, face: "regular", em, color: first?.color ?? null, marker: true });
      }
      lines.push({ paragraph: pi, top, height, baseline, left, right, pieces, underlines, ...(column && li === 0 ? { markerLeft: column.markerX } : {}) });
    });
  });

  const contentHeight = y;
  const height = opts.height ?? contentHeight;
  const fitting = opts.height === null ? lines : lines.filter((l) => l.top + l.height <= height + 1e-3);
  return { width, height, contentHeight, lines: fitting, overflow: tooNarrow || fitting.length < lines.length };
}

/** A rendered piece now has one character per printed glyph, including both letters of SS. */
export function printedPiece(piece: GlyphPiece): GlyphPiece {
  const text = pieceWords(piece);
  if (text === piece.text) return piece;
  const { printed: _characters, ...rest } = piece;
  return { ...rest, text };
}

/** Each character's x in a piece (the screen positions every glyph, so the browser never re-spaces a run). */
export function pieceCharX(piece: GlyphPiece): number[] {
  const xs: number[] = [];
  let x = piece.x;
  const printed = pieceCharacters(piece);
  for (const [i, ch] of [...piece.text].entries()) {
    xs.push(x);
    x += advance(piece.face, ch, piece.em, "", printed[i]);
  }
  return xs;
}

/** How far below its anchor a printed text's baseline sits, on paper: nothing, or 0.35 of its height when it is set by its middle. The screen, the PDF and CAD files all place text by this. */
export function baselineDropMm(text: { readonly size: number; readonly vAlign?: "baseline" | "middle" }): number {
  return text.vAlign === "middle" ? text.size * 0.35 : 0;
}

/** Text width on paper (the PDF's Helvetica runs a little wider than the note font's metrics). */
export function paperTextWidth(text: string, capHeightMm: number, bold = false): number {
  return textWidth(bold ? "bold" : "regular", text, emForCapHeight(capHeightMm)) * 1.08;
}
