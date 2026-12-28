import { AttachmentPointType, type MText } from "@node-projects/acad-ts";
import { boxToPaper, layoutNote, pieceWords as printedWords, textWidth, type GlyphPiece, type LaidOutLine, type NoteAlign, type ResolvedNote, type TextBlock, type Vec2 } from "@permitzip/bim-kernel";
import { CAD_LINE_PITCH, CAP_PER_EM, directionOf, maskBehind, mtextPrinted, paragraphAt } from "./cad-text";
import type { CadDrawing, CadFace } from "./cad-drawing";

/** Room added to a note's width, paper mm, so rounding never wraps a line that just fits. */
const WIDTH_SLACK_MM = 0.2;
const ALIGN: Readonly<Record<NoteAlign, string>> = { left: "l", center: "c", right: "r", justify: "j" };
const ATTACH: Readonly<Record<NoteAlign, AttachmentPointType>> = { left: AttachmentPointType.TopLeft, center: AttachmentPointType.TopCenter, right: AttachmentPointType.TopRight, justify: AttachmentPointType.TopLeft };

const round = (v: number) => String(Math.round(v * 1000) / 1000);

type Note = Pick<ResolvedNote, "note" | "size">;

/** A paragraph of the note, or the part of one that a break in it or uneven lines set apart. */
interface Paragraph {
  readonly first: LaidOutLine;
  /** Every line, the first included. */
  readonly lines: LaidOutLine[];
  /** Which of the note's paragraphs it is. */
  readonly index: number;
}

/** Paragraphs that one CAD paragraph object can hold: evenly spaced, with one main text size. */
interface Chunk {
  readonly first: Paragraph;
  readonly paragraphs: Paragraph[];
  readonly em: number;
  pitch: number | null;
}

const isBlank = (line: LaidOutLine) => line.pieces.every((p) => p.text.trim() === "");
const even = (a: number | null, b: number | null) => a === null || b === null || Math.abs(a - b) < 0.02;
const emOf = (lines: readonly LaidOutLine[]) => Math.max(0, ...lines.flatMap((l) => l.pieces.map((q) => q.em)));

const wordsOf = (line: LaidOutLine) => line.pieces.filter((p) => !p.marker).map((p) => p.text).join("");

/**
 * The lines that end at a break and not at the note's width: a Shift+Enter, or a cut through a word too long for the
 * line. The same note laid out with no width to wrap at has only the breaks someone typed, after the same letters.
 */
function brokenLines(lines: readonly LaidOutLine[], note: Note | null): ReadonlySet<LaidOutLine> {
  const typed = note ? layoutNote(note.note.paragraphs, { width: 1e9, height: null, size: note.size }).lines.map((l) => wordsOf(l).length) : [];
  const broken = new Set<LaidOutLine>();
  let at = 0;
  let letters = 0;
  for (const line of lines) {
    const words = wordsOf(line);
    letters += words.length;
    const atTypedBreak = letters >= (typed[at] ?? Infinity);
    if (atTypedBreak) {
      at += 1;
      letters = 0;
    }
    if (atTypedBreak || !/\s$/.test(words)) broken.add(line);
  }
  return broken;
}

function paragraphsOf(lines: readonly LaidOutLine[], note: Note | null): Paragraph[] {
  const broken = brokenLines(lines, note);
  const whole: LaidOutLine[][] = [];
  for (const line of lines) {
    const last = whole.at(-1);
    const before = last?.at(-1);
    if (last && before && before.paragraph === line.paragraph && !broken.has(before)) last.push(line);
    else whole.push([line]);
  }
  // A larger word opens up its line. CAD spaces a paragraph's lines evenly, so then each line stands alone.
  return whole.flatMap((group) => {
    const steps = group.slice(1).map((l, i) => l.baseline - (group[i]?.baseline ?? 0));
    const groups = steps.every((step) => even(step, steps[0] ?? null)) ? [group] : group.map((l) => [l]);
    return groups.flatMap((own) => (own[0] ? [{ index: own[0].paragraph, first: own[0], lines: own }] : []));
  });
}

/** Split a note where its text size or line spacing changes, always between paragraphs. */
function chunksOf(lines: readonly LaidOutLine[], note: Note | null): Chunk[] {
  const chunks: Chunk[] = [];
  let open: Chunk | undefined;
  let previous: LaidOutLine | undefined;
  for (const paragraph of paragraphsOf(lines, note)) {
    const blank = paragraph.lines.every(isBlank);
    const em = emOf(paragraph.lines);
    const second = paragraph.lines[1];
    const inside = second ? second.baseline - paragraph.first.baseline : null;
    const before = previous ? paragraph.first.baseline - previous.baseline : null;
    previous = paragraph.lines.at(-1);
    // An empty paragraph takes its neighbours' size, and only matters between them.
    if (open && (blank || Math.abs(open.em - em) < 1e-6) && even(open.pitch, before) && even(open.pitch ?? before, inside)) {
      open.paragraphs.push(paragraph);
      open.pitch ??= before ?? inside;
    } else {
      open = blank ? undefined : { first: paragraph, paragraphs: [paragraph], em, pitch: inside };
      if (open) chunks.push(open);
    }
  }
  return chunks;
}

const FACE_FLAGS: Readonly<Record<CadFace, string>> = { regular: "b0|i0", bold: "b1|i0", italic: "b0|i1", boldItalic: "b1|i1" };

function pieceWords(piece: GlyphPiece, underlined: boolean, em: number, drawing: CadDrawing): string {
  let words = mtextPrinted(printedWords(piece));
  if (underlined) words = `\\L${words}\\l`;
  const ink = drawing.ink(piece.color);
  // Inline RGB is one number with blue in the high byte.
  const color = ink ? (ink.isTrueColor ? `\\c${ink.r + ink.g * 256 + ink.b * 65536};` : `\\C${ink.index};`) : "";
  const face = piece.face === "regular" ? "" : `\\fArial|${FACE_FLAGS[piece.face]};`;
  const size = Math.abs(piece.em - em) < 1e-6 ? "" : `\\H${round(piece.em / em)}x;`;
  return color || face || size ? `{${color}${face}${size}${words}}` : words;
}

function paragraphWords(paragraph: Paragraph, em: number, align: NoteAlign, drawing: CadDrawing): string {
  const height = em * CAP_PER_EM;
  const marker = paragraph.first.pieces.find((p) => p.marker);
  const starts = paragraph.lines.flatMap((l) => l.pieces.filter((p) => !p.marker && p.text.trim() !== "").map((p) => p.x));
  const textLeft = starts.length > 0 ? Math.min(...starts) : paragraph.first.left;
  // Indents are in text heights after the `x`. A marker hangs back from the text it marks.
  const left = (align === "left" || align === "justify") ? textLeft / height : 0;
  const hang = marker ? (marker.x - textLeft) / height : 0;
  const format = `\\pxq${ALIGN[align]},i${round(hang)},l${round(left)},t${marker ? round(left) : ""};`;
  let words = "";
  for (const line of paragraph.lines) {
    for (const piece of line.pieces) {
      // The bar stops at the last word, and the space a line wraps at runs past it.
      const end = piece.x + textWidth(piece.face, printedWords(piece).trimEnd(), piece.em);
      const underlined = line.underlines.some((u) => u.x0 <= piece.x + 0.01 && u.x1 > piece.x + 0.01 && u.x1 >= end - 0.05);
      words += pieceWords(piece, underlined, em, drawing) + (piece.marker ? "\t" : "");
    }
  }
  return format + words.trimEnd();
}

/**
 * A note as CAD paragraphs: the words flow and re-wrap when a drafter edits them, on the baselines the sheet prints. One
 * object for most notes; where the text size or line spacing changes another starts, because CAD spaces a paragraph's lines evenly.
 */
export function cadNotes(block: TextBlock, note: Note | null, mapPt: (p: Vec2) => Vec2, sizeScale: number, drawing: CadDrawing): MText[] {
  const direction = directionOf(mapPt, block.origin, block.rotation);
  const alignOf = (p: Paragraph) => note?.note.paragraphs[p.index]?.align ?? "left";
  return chunksOf(block.layout.lines, note).map((chunk) => {
    // By Arial's capitals. The notes' own font is as wide at the same font size but has shorter ones, and sizing by those
    // would print every line 4% short.
    const height = chunk.em * CAP_PER_EM;
    const { first } = chunk;
    const align = alignOf(first);
    const width = block.layout.width + WIDTH_SLACK_MM;
    const x = align === "center" ? block.layout.width / 2 : align === "right" ? block.layout.width : 0;
    const top = mapPt(boxToPaper(block, { x, y: first.first.baseline - (emOf([first.first]) || chunk.em) * CAP_PER_EM }));
    const value = chunk.paragraphs.map((p) => paragraphWords(p, chunk.em, alignOf(p), drawing)).join("\\P");
    const text = paragraphAt(value, top, direction, height * sizeScale);
    text.attachmentPoint = ATTACH[align];
    text.rectangleWidth = width * sizeScale;
    text.lineSpacing = Math.min(4, Math.max(0.25, (chunk.pitch ?? height * CAD_LINE_PITCH) / (height * CAD_LINE_PITCH)));
    text.style = drawing.textStyle();
    if (block.mask) maskBehind(text);
    return text;
  });
}
