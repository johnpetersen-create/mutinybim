import { z } from "zod";
import { lengthLabelSchema, lengthLabelText, type LengthLabel } from "../length-label";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { DEFAULT_UNIT_SYSTEM, type UnitSystem } from "../display-units";
import { anchor3dSchema, type Anchor3d } from "./anchor3d";
import { NOTE_FONT_CODEPOINTS } from "./font-metrics.generated";

/**
 * Rich text notes: the structured content of a note on a sheet or in a detail
 * view. Stored in the model as JSON (never HTML), so it syncs, conflicts and
 * undoes like every other document element, and the one layout engine
 * (`./text-layout`) draws it identically on screen and in the PDF.
 *
 * A note is a box: its top-left corner is the drawing item's point (paper mm
 * on a sheet, model mm in a detail view), its width and optional fixed height
 * are paper mm, and it may be rotated about that corner. Inside are
 * paragraphs of runs. Text sizes are cap heights in paper mm, the drafting
 * convention (3/32" = 2.38 mm).
 */

/** Fonts a note may use. Each has regular, bold, italic and bold italic faces shipped with the sheets package. */
export const NOTE_FONT_FAMILIES = ["sans"] as const;
export type NoteFontFamily = (typeof NOTE_FONT_FAMILIES)[number];

export const NOTE_ALIGNMENTS = ["left", "center", "right", "justify"] as const;
export type NoteAlign = (typeof NOTE_ALIGNMENTS)[number];

export const NOTE_LIST_KINDS = ["bullet", "numbered"] as const;
export type NoteListKind = (typeof NOTE_LIST_KINDS)[number];

/** Limits: a big general-notes block fits; anything past these is refused with the reason. */
export const NOTE_LIMITS = {
  maxParagraphs: 400,
  maxRunsPerParagraph: 200,
  maxRuns: 4000,
  maxChars: 20000,
  maxRunChars: 5000,
  minSizeMm: 0.8,
  maxSizeMm: 50,
  minWidthMm: 5,
  maxWidthMm: 1200,
  minHeightMm: 2,
  maxHeightMm: 1200,
  minLineSpacing: 0.8,
  maxLineSpacing: 3,
  maxListLevel: 4,
  maxListStart: 9999,
} as const;

/** Default cap height (3/32") and the sizes the format bar offers. */
export const DEFAULT_NOTE_SIZE_MM = 2.38;
export const NOTE_SIZE_CHOICES: ReadonlyArray<{ readonly mm: number; readonly label: string }> = [
  { mm: 1.59, label: '1/16"' },
  { mm: 2.38, label: '3/32"' },
  { mm: 3.18, label: '1/8"' },
  { mm: 4.76, label: '3/16"' },
  { mm: 6.35, label: '1/4"' },
  { mm: 9.53, label: '3/8"' },
];

/** Store the original SI measurement. Never parse a rounded caption on a unit switch. */
export const quantityLabelSchema = z.object({
  kind: z.enum(["area", "volume"]),
  value: z.number().finite(),
  units: z.enum(["imperial", "metric"]),
}).strict();
type QuantityLabel = z.infer<typeof quantityLabelSchema>;

/** Display surface areas and liquid volumes using the model's unit system. */
export function quantityLabelText(label: QuantityLabel, units: UnitSystem = label.units): string {
  const imperial = units === "imperial";
  if (label.kind === "area") {
    const area = measureIn(label, imperial ? "ft2" : "m2");
    return `${area.toFixed(1)} ${imperial ? "sq ft" : "m²"}`;
  }
  const unit = imperial ? "gal" : "L";
  return `${measureIn(label, unit).toFixed(2)} ${unit}`;
}

export function quantityRun(m: Measure, units: UnitSystem): NoteRun {
  const quantityLabel = quantityLabelSchema.parse({ kind: m.kind, value: m.value, units });
  return { text: quantityLabelText(quantityLabel), quantityLabel };
}

export interface NoteRun {
  /** An authored measurement. A manual edit to its text removes the link. */
  readonly lengthLabel?: LengthLabel;
  readonly quantityLabel?: QuantityLabel;
  readonly text: string;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
  /** Cap height, paper mm. Absent: the note's size. */
  readonly size?: number;
  readonly font?: NoteFontFamily;
  /** "#rrggbb". Absent: black. */
  readonly color?: string;
}

/** Compose a generated note with exact dimensions. Plain strings remain literal, including numbers. */
export function measuredRuns(strings: TemplateStringsArray, ...dimensions: (number | { sizeMm: number })[]): NoteRun[] {
  const runs: NoteRun[] = [];
  strings.forEach((text, i) => {
    if (text) runs.push({ text });
    const value = dimensions[i];
    if (value === undefined) return;
    const lengthLabel: LengthLabel = {
      kind: "length", units: DEFAULT_UNIT_SYSTEM, prefix: "", suffix: "",
      ...(typeof value === "number" ? { mm: value } : { mm: value.sizeMm, format: "size" }),
    };
    runs.push({ text: lengthLabelText(lengthLabel), lengthLabel });
  });
  return runs;
}

export interface NoteList {
  readonly kind: NoteListKind;
  /** 0 = outermost. */
  readonly level: number;
  /** Numbered lists: restart the count here. */
  readonly start?: number;
}

export interface NoteParagraph {
  readonly runs: readonly NoteRun[];
  readonly align?: NoteAlign;
  readonly list?: NoteList;
}

/** Where the note's box sits and how it is sized. Lengths in paper mm; rotation in degrees, clockwise on paper. */
export interface NoteBox {
  readonly width: number;
  /** Fixed height; null grows with the text. */
  readonly height: number | null;
  readonly rotation: number;
}

export const NOTE_LEADER_ARROWS = ["arrow", "filled_arrow", "dot", "filled_dot", "tick", "none"] as const;
export type NoteLeaderArrow = (typeof NOTE_LEADER_ARROWS)[number];

/**
 * What a leader on a 2D view's note is attached to: the same name `DimSpec.refs` uses (`AnchorRef`), with a plain
 * string anchor so a newer server's anchor name never breaks an older page. Resolved by `annotation/anchor-resolution`.
 */
export interface NoteLeaderRef {
  readonly elementId: string;
  readonly anchor: string;
  readonly index?: number;
}

export interface NoteLeader {
  /**
   * Where the arrow points, in the owner's coordinates (paper mm on a sheet, model mm in a view).
   * With `ref`, only where the reference last resolved: a fallback, never the attachment (it is not refreshed when the target moves).
   */
  readonly to: { readonly x: number; readonly y: number };
  /** On a 2D model view or detail: the element or drawing item the arrow follows. Exclusive with `anchor`. */
  readonly ref?: NoteLeaderRef;
  /** A bend on the way, same coordinates (an elbowed leader). */
  readonly elbow?: { readonly x: number; readonly y: number };
  /** Arrowhead; absent: an open arrow. `filled_arrow` / `filled_dot` draw solid NCS terminators. */
  readonly arrow?: NoteLeaderArrow;
  /**
   * On a locked 3D view: the model point the arrow follows (`view3d-anchors.ts`).
   * `to` is then only where it last drew.
   */
  readonly anchor?: Anchor3d;
  /**
   * On a 2D model view or detail: `"auto"` chooses the path when the leader is drawn (straight, or with one or two bends,
   * around the view's other annotation; `annotation/leader-routing.ts`), and `elbow` is ignored. Absent: drawn as stored.
   * The tip is unchanged either way (`to`, or where `ref` resolves).
   */
  readonly route?: "auto";
}

export interface RichTextNote {
  /** paper: on a sheet; model: in a detail view (the box stays paper-sized, like any annotation). */
  readonly space: "paper" | "model";
  readonly box: NoteBox;
  readonly paragraphs: readonly NoteParagraph[];
  /** Multiple of the font's natural line height. */
  readonly lineSpacing: number;
  /** Opaque paper-white background mask behind the note's text so crossing linework stays broken and readable. */
  readonly mask?: boolean;
  readonly leader?: NoteLeader;
  /** More leaders from the same note (one note pointing at several things). */
  readonly leaders?: readonly NoteLeader[];
}

/** Whether a note's mask or leaders use shapes gated behind `DRAFTING_CAD_STANDARDS_FEATURE`. */
export function noteNeedsCadStandards(spec: { readonly mask?: boolean; readonly leaders?: readonly NoteLeader[]; readonly leader?: NoteLeader | null }): boolean {
  if (spec.mask !== undefined) return true;
  const all = [...(spec.leader ? [spec.leader] : []), ...(spec.leaders ?? [])];
  return all.some((l) => l.arrow === "filled_arrow" || l.arrow === "filled_dot");
}

const SUPPORTED: ReadonlySet<number> = new Set(NOTE_FONT_CODEPOINTS);
/** Hard line break inside a paragraph (Shift+Enter). */
export const LINE_BREAK = "\n";

/** Characters the note font cannot print, in order of first appearance (a line break is allowed). */
export function unsupportedCharacters(text: string): string[] {
  const bad: string[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (ch === LINE_BREAK || SUPPORTED.has(cp)) continue;
    if (!bad.includes(ch)) bad.push(ch);
  }
  return bad;
}

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Colour must be #rrggbb");
const sizeMm = z.number().finite().min(NOTE_LIMITS.minSizeMm).max(NOTE_LIMITS.maxSizeMm);

export const noteRunSchema = z
  .object({
    text: z.string().max(NOTE_LIMITS.maxRunChars),
    lengthLabel: lengthLabelSchema.optional(),
    quantityLabel: quantityLabelSchema.optional(),
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
    underline: z.boolean().optional(),
    size: sizeMm.optional(),
    font: z.enum(NOTE_FONT_FAMILIES).optional(),
    color: hexColor.optional(),
  })
  .strict()
  .refine(run => !(run.lengthLabel && run.quantityLabel), "A note run can carry only one measurement.");

export const noteListSchema = z
  .object({
    kind: z.enum(NOTE_LIST_KINDS),
    level: z.number().int().min(0).max(NOTE_LIMITS.maxListLevel),
    start: z.number().int().min(1).max(NOTE_LIMITS.maxListStart).optional(),
  })
  .strict();

export const noteParagraphSchema = z
  .object({
    runs: z.array(noteRunSchema).max(NOTE_LIMITS.maxRunsPerParagraph),
    align: z.enum(NOTE_ALIGNMENTS).optional(),
    list: noteListSchema.optional(),
  })
  .strict();

export const noteParagraphsSchema = z.array(noteParagraphSchema).min(1).max(NOTE_LIMITS.maxParagraphs);

export const noteBoxSchema = z
  .object({
    width: z.number().finite().min(NOTE_LIMITS.minWidthMm).max(NOTE_LIMITS.maxWidthMm),
    height: z.number().finite().min(NOTE_LIMITS.minHeightMm).max(NOTE_LIMITS.maxHeightMm).nullable(),
    rotation: z.number().finite().min(-360).max(360),
  })
  .strict();

const leaderPoint = z.object({ x: z.number().finite(), y: z.number().finite() });
export const noteLeaderRefSchema = z.object({ elementId: z.string().min(1).max(200), anchor: z.string().min(1).max(40), index: z.number().int().min(0).max(49).optional() }).strict();
export const noteLeaderSchema = z.object({ to: leaderPoint, elbow: leaderPoint.optional(), arrow: z.enum(NOTE_LEADER_ARROWS).optional(), anchor: anchor3dSchema.optional(), ref: noteLeaderRefSchema.optional(), route: z.literal("auto").optional() }).strict();

export const lineSpacingSchema = z.number().finite().min(NOTE_LIMITS.minLineSpacing).max(NOTE_LIMITS.maxLineSpacing);

export const richTextNoteSchema = z
  .object({
    space: z.enum(["paper", "model"]),
    box: noteBoxSchema,
    paragraphs: noteParagraphsSchema,
    lineSpacing: lineSpacingSchema,
    mask: z.boolean().optional(),
    leader: noteLeaderSchema.optional(),
    leaders: z.array(noteLeaderSchema).max(8).readonly().optional(),
  })
  .strict();

/** Every character of the note, paragraphs separated by line breaks. */
export function noteText(paragraphs: readonly NoteParagraph[]): string {
  return paragraphs.map((p) => p.runs.map((r) => r.text).join("")).join("\n");
}

/** A short one-line label for lists, undo buttons and refusals. */
export function noteLabel(paragraphs: readonly NoteParagraph[], max = 40): string {
  const flat = noteText(paragraphs).replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * Canonical content: adjacent runs with the same style merged, empty runs
 * dropped (an empty paragraph keeps no runs), false flags and default values
 * removed. Two notes that print the same compare equal after this.
 */
export function normalizeParagraphs(paragraphs: readonly NoteParagraph[]): NoteParagraph[] {
  return paragraphs.map((p) => {
    const runs = normalizeNoteRuns(p.runs);
    const align = p.align && p.align !== "left" ? p.align : undefined;
    const list = p.list ? { kind: p.list.kind, level: p.list.level, ...(p.list.kind === "numbered" && p.list.start !== undefined ? { start: p.list.start } : {}) } : undefined;
    return { runs, ...(align ? { align } : {}), ...(list ? { list } : {}) };
  });
}

/** A measurement stays isolated so editing adjacent words cannot detach it. */
export function normalizeNoteRuns(input: readonly NoteRun[]): NoteRun[] {
  const runs: NoteRun[] = [];
  for (const raw of input) {
    if (raw.text.length === 0) continue;
    const run = cleanRun(raw);
    const last = runs[runs.length - 1];
    if (last && !last.lengthLabel && !last.quantityLabel && !run.lengthLabel && !run.quantityLabel && sameStyle(last, run)) {
      runs[runs.length - 1] = { ...last, text: last.text + run.text };
    } else runs.push(run);
  }
  return runs;
}

function cleanRun(run: NoteRun): NoteRun {
  return {
    text: run.text,
    ...(run.lengthLabel && run.text === lengthLabelText(run.lengthLabel) ? { lengthLabel: run.lengthLabel } : {}),
    ...(run.quantityLabel && run.text === quantityLabelText(run.quantityLabel) ? { quantityLabel: run.quantityLabel } : {}),
    ...(run.bold ? { bold: true } : {}),
    ...(run.italic ? { italic: true } : {}),
    ...(run.underline ? { underline: true } : {}),
    ...(run.size !== undefined ? { size: run.size } : {}),
    ...(run.font && run.font !== "sans" ? { font: run.font } : {}),
    ...(run.color && run.color.toLowerCase() !== "#000000" ? { color: run.color.toLowerCase() } : {}),
  };
}

export function sameStyle(a: NoteRun, b: NoteRun): boolean {
  return Boolean(a.bold) === Boolean(b.bold) && Boolean(a.italic) === Boolean(b.italic) && Boolean(a.underline) === Boolean(b.underline) && a.size === b.size && (a.font ?? "sans") === (b.font ?? "sans") && (a.color ?? "") === (b.color ?? "");
}

/** Why this content can't be a note, or null. Schema limits are checked by the command schema; these are the cross-field ones. */
export function noteContentProblem(paragraphs: readonly NoteParagraph[]): string | null {
  let runs = 0;
  let chars = 0;
  for (const p of paragraphs) {
    runs += p.runs.length;
    for (const r of p.runs) chars += r.text.length;
  }
  if (runs > NOTE_LIMITS.maxRuns) return `The note has ${runs} styled pieces of text; the most is ${NOTE_LIMITS.maxRuns}. Split it into two notes.`;
  if (chars > NOTE_LIMITS.maxChars) return `The note has ${chars} characters; the most is ${NOTE_LIMITS.maxChars}. Split it into two notes.`;
  if (noteText(paragraphs).trim().length === 0) return "A note needs some text.";
  // A tab is a layout delimiter, preserved for editing. The drawing engine
  // places it as a space or measures its advance in a hanging indent.
  const bad = unsupportedCharacters(noteText(paragraphs).replace(/\t/g, " "));
  if (bad.length > 0) {
    const hint = bad.some((ch) => "⁰⁴⁵⁶⁷⁸⁹".includes(ch))
      ? "Write powers with a caret, for example 10^6."
      : "Use plain letters, numbers and drafting symbols (°, ±, ½, Ø, –, •).";
    return `The drawing font can't print ${bad.slice(0, 6).map((c) => `"${c}"`).join(", ")}${bad.length > 6 ? " and more" : ""}. ${hint}`;
  }
  return null;
}

/** One paragraph of plain text in the note's default style (agents and the legacy one-line notes). */
export function paragraphsFromPlain(text: string): NoteParagraph[] {
  return text.split(/\r?\n/).map((line) => ({ runs: line.length ? [{ text: line }] : [] }));
}

export type NoteParagraphInput = z.infer<typeof noteParagraphSchema>;

/** Paragraphs in the (mutable) shape the note commands take. */
export function paragraphsForCommand(paragraphs: readonly NoteParagraph[]): NoteParagraphInput[] {
  return paragraphs.map((p) => ({ runs: p.runs.map((r) => ({ ...r })), ...(p.align ? { align: p.align } : {}), ...(p.list ? { list: { ...p.list } } : {}) }));
}
