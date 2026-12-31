import { lengthLabelText } from "../length-label";
import type { UnitSystem } from "../display-units";
import type { DrawingItem } from "../documents";
import type { GraphicsSymbols } from "../drawing/graphics-profile";
import type { Primitive } from "../drawing/sheet";
import type { Vec2 } from "../types";
import { DEFAULT_NOTE_SIZE_MM, NOTE_LIMITS, paragraphsFromPlain, quantityLabelText, type NoteLeader, type NoteParagraph, type RichTextNote } from "./rich-text";
import { layoutNote, measureNoteMaxMarkerColumn, pieceCharX, printedPiece, type NoteLayout } from "./text-layout";
import { leaderPrimitives, leaderPrims } from "./annotations";

/**
 * A note as it draws: its box's top-left on paper, rotation, and laid-out
 * lines. Sheet scenes carry these (`SheetScene.textBlocks`) beside their line
 * primitives; the SVG writer here and the PDF writer in @permitzip/bim-sheets
 * both draw them from the same layout.
 */
export interface TextBlock {
  readonly itemId: string;
  /** Distinguish authored notes from field tables. Older scenes omit this marker. */
  readonly sourceShape?: "text" | "field_block";
  /** Box top-left, paper mm. */
  readonly origin: Vec2;
  /** Degrees, clockwise on paper, about `origin`. */
  readonly rotation: number;
  readonly layout: NoteLayout;
  /** Opaque paper-white background mask drawn behind the note's text so crossing lines stay broken. */
  readonly mask?: boolean;
  /** The sheet viewport the note was drawn through, on a scene that traces sources (`PrimitiveSource`). */
  readonly viewportId?: string;
}

/** What a note item prints: its rich content, or a one-line note written before notes were rich, as an unwrapped box. */
export interface ResolvedNote {
  readonly note: RichTextNote;
  readonly size: number;
  /** The item's point in the owner's coordinates. */
  readonly anchor: Vec2;
  /**
   * Paper mm from the anchor up to the box's top. Zero for rich notes (the
   * point is the top-left); a one-line note's point was its baseline.
   */
  readonly liftMm: number;
}

/** Content, box and anchor of a note item; null for other drawing items. */
export function resolveNote(item: DrawingItem, units?: UnitSystem): ResolvedNote | null {
  if (item.shape !== "text") return null;
  const at = item.points[0];
  if (!at) return null;
  const size = item.textSize ?? DEFAULT_NOTE_SIZE_MM;
  if (item.note) {
    const note = item.note;
    if (!units || !note.paragraphs.some(p => p.runs.some(r => (r.lengthLabel && r.lengthLabel.units !== units) || (r.quantityLabel && r.quantityLabel.units !== units)))) {
      return { note, size, anchor: at, liftMm: 0 };
    }
    const paragraphs = note.paragraphs.map(p => ({ ...p, runs: p.runs.map(run => {
      const quantity = run.quantityLabel;
      if (quantity && run.text === quantityLabelText(quantity)) {
        return { ...run, text: quantityLabelText(quantity, units), quantityLabel: { ...quantity, units } };
      }
      const label = run.lengthLabel;
      if (!label || run.text !== lengthLabelText(label)) return run;
      return { ...run, text: lengthLabelText(label, units), lengthLabel: { ...label, units } };
    }) }));
    return { note: { ...note, paragraphs }, size, anchor: at, liftMm: 0 };
  }
  // Written before notes were rich: one unwrapped line, as wide as its text, its baseline where it always was.
  // A person's edit takes precedence over the generated wording, including on replay.
  const label = item.lengthLabel;
  const text = label && item.text === lengthLabelText(label) ? lengthLabelText(label, units) : item.text;
  const paragraphs = paragraphsFromPlain(text ?? "");
  const wide = layoutNote(paragraphs, { width: NOTE_LIMITS.maxWidthMm, height: null, size });
  const width = Math.max(NOTE_LIMITS.minWidthMm, Math.ceil(Math.max(...wide.lines.map((l) => l.right), 0) * 100) / 100 + 0.5);
  return {
    note: { space: "paper", box: { width, height: null, rotation: 0 }, paragraphs, lineSpacing: 1 },
    size,
    anchor: at,
    liftMm: wide.lines[0]?.baseline ?? 0,
  };
}

/** The note's box origin on paper, given how the owner's coordinates reach paper. */
export function noteOrigin(resolved: ResolvedNote, toPaper: (p: Vec2) => Vec2): Vec2 {
  const p = toPaper(resolved.anchor);
  return { x: p.x, y: p.y - resolved.liftMm };
}

/** Live draft override for one note item when computing its view's alignment-group columns in the editor. */
export interface NoteAlignDraftOverride {
  readonly paragraphs: readonly NoteParagraph[];
  readonly size: number;
}

/**
 * Resolve explicit view-scoped note alignment groups (`DrawingItem.alignGroup`) for ONE owner (view or sheet)
 * BEFORE `textBlockFor` lays out individual items.
 *
 * - Strictly scoped to `ownerId`: same-named groups in two different views or sheets are measured independently.
 * - Explicit membership only: never infers membership from proximity, matching headings, or prefixes.
 * - Uses the single shared `measureNoteMaxMarkerColumn` primitive so SVG scenes, PDF print output, and the live
 *   editor caret/preview always agree to the exact paper mm.
 */
export function noteAlignGroupColumns(
  items: readonly DrawingItem[],
  ownerId: string,
  units?: UnitSystem,
  overrides?: ReadonlyMap<string, NoteAlignDraftOverride>,
): ReadonlyMap<string, number> {
  const columns = new Map<string, number>();
  for (const item of items) {
    if (item.deleted || item.ownerId !== ownerId || item.shape !== "text" || !item.alignGroup) continue;
    const draft = overrides?.get(item.id);
    let col = 0;
    if (draft) {
      col = measureNoteMaxMarkerColumn(draft.paragraphs, draft.size);
    } else {
      const resolved = resolveNote(item, units);
      if (!resolved) continue;
      col = measureNoteMaxMarkerColumn(resolved.note.paragraphs, resolved.size);
    }
    if (col > 0) {
      const prev = columns.get(item.alignGroup) ?? 0;
      if (col > prev) columns.set(item.alignGroup, col);
    }
  }
  return columns;
}

/** The resolved shared marker column (paper mm) for `item`, or undefined when unassigned or no member has a marker. */
export function noteAlignColumnFor(item: Pick<DrawingItem, "alignGroup">, columns?: ReadonlyMap<string, number>): number | undefined {
  return item.alignGroup ? columns?.get(item.alignGroup) : undefined;
}

/** A note item as it draws on paper; null for other drawing items. */
export function textBlockFor(item: DrawingItem, toPaper: (p: Vec2) => Vec2, units?: UnitSystem, keepMeasures = false, alignColumnMm?: number): TextBlock | null {
  const resolved = resolveNote(item, units);
  if (!resolved) return null;
  return {
    itemId: item.id,
    sourceShape: "text",
    origin: noteOrigin(resolved, toPaper),
    rotation: resolved.note.box.rotation,
    layout: layoutResolved(resolved, keepMeasures, alignColumnMm),
    ...(resolved.note.mask ? { mask: true } : {}),
  };
}

/** Lay out a note's content in its box. */
export function layoutResolved(resolved: Pick<ResolvedNote, "note" | "size">, keepMeasures = false, alignColumnMm?: number): NoteLayout {
  return layoutNote(resolved.note.paragraphs, {
    width: resolved.note.box.width,
    height: resolved.note.box.height,
    size: resolved.size,
    lineSpacing: resolved.note.lineSpacing,
    keepMeasures,
    ...(alignColumnMm !== undefined ? { alignColumnMm } : {}),
  });
}

/** Lay out content the editor is drafting (nothing saved yet). */
export function layoutDraft(paragraphs: readonly NoteParagraph[], note: Pick<RichTextNote, "box" | "lineSpacing">, size: number, keepMeasures = false, alignColumnMm?: number): NoteLayout {
  return layoutNote(paragraphs, {
    width: note.box.width,
    height: note.box.height,
    size,
    lineSpacing: note.lineSpacing,
    keepMeasures,
    ...(alignColumnMm !== undefined ? { alignColumnMm } : {}),
  });
}

function rotate(p: Vec2, deg: number): Vec2 {
  if (deg === 0) return p;
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
}

/** A point in the box's own frame (mm right and down from its top-left) on paper. */
export function boxToPaper(block: Pick<TextBlock, "origin" | "rotation">, local: Vec2): Vec2 {
  const r = rotate(local, block.rotation);
  return { x: block.origin.x + r.x, y: block.origin.y + r.y };
}

/** A paper point in the box's own frame. */
export function paperToBox(block: Pick<TextBlock, "origin" | "rotation">, paper: Vec2): Vec2 {
  return rotate({ x: paper.x - block.origin.x, y: paper.y - block.origin.y }, -block.rotation);
}

/** The box's four corners on paper: top-left, top-right, bottom-right, bottom-left. */
export function textBlockCorners(block: TextBlock): [Vec2, Vec2, Vec2, Vec2] {
  const { width, height } = block.layout;
  return [boxToPaper(block, { x: 0, y: 0 }), boxToPaper(block, { x: width, y: 0 }), boxToPaper(block, { x: width, y: height }), boxToPaper(block, { x: 0, y: height })];
}

/**
 * Compute a clean horizontal shoulder elbow on paper (same level as the first
 * line of `block`, extending horizontally from the edge nearest `to`) so
 * moving a note keeps a crisp CAD leader shoulder automatically.
 */
export function noteAutoShoulderPaper(block: TextBlock, toPaper: Vec2, shoulderMm = 4.5): Vec2 {
  const firstMid = block.layout.lines[0] ? block.layout.lines[0].top + block.layout.lines[0].height / 2 : block.layout.height / 2;
  const localTo = paperToBox(block, toPaper);
  const onRight = localTo.x >= block.layout.width / 2;
  const startLocalX = onRight ? block.layout.width : 0;
  const distX = Math.abs(localTo.x - startLocalX);
  // Keep shoulder proportional if the target is very close so it never overshoots past the arrowhead.
  const run = Math.min(shoulderMm, Math.max(1.5, distX * 0.45));
  return boxToPaper(block, { x: onRight ? block.layout.width + run : -run, y: firstMid });
}

/**
 * Recompute a note's leaders after the note box moves to `movedBlock` on paper:
 * every leader that had a shoulder elbow (or is being dragged with a shoulder)
 * stays dead-level with the note's first line and automatically flips sides if
 * the user drags the note across the leader's arrow tip!
 */
export function noteLeadersAfterMove(
  item: DrawingItem,
  movedBlock: TextBlock,
  toPaper: (p: Vec2) => Vec2,
  toStored: (p: Vec2) => Vec2,
): NoteLeader[] {
  const all = [...(item.note?.leader ? [item.note.leader] : []), ...(item.note?.leaders ?? [])];
  return all.map((l) => {
    if (!l.elbow) return l;
    const toP = toPaper(l.to);
    const nextElbow = noteAutoShoulderPaper(movedBlock, toP);
    return { ...l, elbow: toStored(nextElbow) };
  });
}

/** Where the note's words are, in its own axes: the box around its non-empty lines (the whole box when it has none). */
export function textExtent(block: TextBlock): { readonly left: number; readonly right: number; readonly top: number; readonly bottom: number } {
  const lines = block.layout.lines.filter((l) => l.pieces.some((p) => p.text.trim().length > 0));
  if (lines.length === 0) return { left: 0, right: block.layout.width, top: 0, bottom: block.layout.height };
  return {
    left: Math.min(...lines.map((l) => l.markerLeft ?? l.left)),
    right: Math.max(...lines.map((l) => l.right)),
    top: Math.min(...lines.map((l) => l.top)),
    bottom: Math.max(...lines.map((l) => l.top + l.height)),
  };
}

/** How far past the words a leader starts when it leaves from them rather than the box. */
const WORDS_GAP_MM = 1;

/** Where a leader leaves the box: the line midpoint nearest `toward` when `toward` sits alongside the box, else the first line, on the side nearer `toward`. */
export function leaderStart(block: TextBlock, toward: Vec2, atWords = false): Vec2 {
  const lines = block.layout.lines;
  const firstMid = lines[0] ? lines[0].top + lines[0].height / 2 : block.layout.height / 2;
  const local = paperToBox(block, toward);
  let y = firstMid;
  if (lines.length > 1 && local.y > firstMid && local.y <= block.layout.height + 2.5) {
    let bestDist = Infinity;
    for (const ln of lines) {
      const mid = ln.top + ln.height / 2;
      const d = Math.abs(local.y - mid);
      if (d < bestDist) {
        bestDist = d;
        y = mid;
      }
    }
  }
  if (!atWords) return boxToPaper(block, { x: local.x < block.layout.width / 2 ? 0 : block.layout.width, y });
  // A box can be much wider than its words, and a landing that starts out in the blank reads as belonging to nothing.
  const words = textExtent(block);
  return boxToPaper(block, { x: local.x < (words.left + words.right) / 2 ? words.left - WORDS_GAP_MM : words.right + WORDS_GAP_MM, y });
}

/** Leader from the nearer side of the box (middle of its first line) to `to` on paper, with an open arrowhead. */
export function leaderSegments(block: TextBlock, to: Vec2): Array<[Vec2, Vec2]> {
  const firstMid = block.layout.lines[0] ? block.layout.lines[0].top + block.layout.lines[0].height / 2 : block.layout.height / 2;
  const local = paperToBox(block, to);
  const from = boxToPaper(block, { x: local.x < block.layout.width / 2 ? 0 : block.layout.width, y: firstMid });
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 1) return [];
  const ux = dx / len;
  const uy = dy / len;
  const head = Math.min(2.5, len / 3);
  const wing = (sign: number): Vec2 => ({ x: to.x - head * ux + sign * head * 0.35 * -uy, y: to.y - head * uy + sign * head * 0.35 * ux });
  return [
    [from, to],
    [to, wing(1)],
    [to, wing(-1)],
  ];
}

/** A detail-view note's box corners in model mm at the view's `scale` (model y runs up the paper), plus its leader's target. */
export function noteCornersInModel(item: DrawingItem, scale: number, units?: UnitSystem, alignColumnMm?: number): Vec2[] {
  const resolved = resolveNote(item, units);
  if (!resolved) return [];
  const block: TextBlock = { itemId: item.id, origin: { x: 0, y: -resolved.liftMm }, rotation: resolved.note.box.rotation, layout: layoutResolved(resolved, false, alignColumnMm) };
  const leader = [...(resolved.note.leader ? [resolved.note.leader] : []), ...(resolved.note.leaders ?? [])].flatMap((l) => (l.elbow ? [l.to, l.elbow] : [l.to]));
  return [...textBlockCorners(block).map((c) => ({ x: resolved.anchor.x + c.x * scale, y: resolved.anchor.y - c.y * scale })), ...leader];
}

/**
 * Whether any of a note's words print inside a convex window (paper mm, corners
 * in order). The words, not the box: a box is only as wide as they may wrap.
 */
export function noteWordsIn(block: TextBlock, window: readonly Vec2[]): boolean {
  const words = textBlockMaskRect(block);
  if (!words) return false;
  const { x, y, width, height } = words;
  const box = [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }].map((c) => boxToPaper(block, c));
  // Two convex shapes are apart exactly when a line along an edge of one keeps them apart.
  const apart = (a: readonly Vec2[], b: readonly Vec2[]) => a.some((p, i) => {
    const q = a[(i + 1) % a.length] ?? p;
    const n = { x: q.y - p.y, y: p.x - q.x };
    const along = (pts: readonly Vec2[]) => pts.map((c) => c.x * n.x + c.y * n.y);
    const [da, db] = [along(a), along(b)];
    return Math.max(...da) <= Math.min(...db) + 1e-6 || Math.max(...db) <= Math.min(...da) + 1e-6;
  });
  return !apart(box, window) && !apart(window, box);
}

/** Tight local box around the note's laid-out text lines, with drafting mask padding (paper mm). */
export function textBlockMaskRect(block: TextBlock): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null {
  const nonEmpty = block.layout.lines.filter((l) => l.pieces.some((p) => p.text.trim().length > 0));
  if (nonEmpty.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const l of nonEmpty) {
    minX = Math.min(minX, l.markerLeft ?? l.left);
    if (l.right > maxX) maxX = l.right;
    if (l.top < minY) minY = l.top;
    if (l.top + l.height > maxY) maxY = l.top + l.height;
  }
  const padX = 0.8;
  const padY = 0.55;
  return { x: minX - padX, y: minY - padY, width: Math.max(0.5, maxX - minX) + padX * 2, height: Math.max(0.5, maxY - minY) + padY * 2 };
}

/**
 * A note item drawn on paper: its block and leader linework/primitives, or null when it
 * isn't a note or (with `fits`) its box would print past where notes may go.
 */
export function noteDrawing(
  item: DrawingItem,
  toPaper: (p: Vec2) => Vec2,
  fits?: (corners: readonly Vec2[], block: TextBlock) => boolean,
  units?: UnitSystem,
  routed?: ReadonlyMap<number, readonly Vec2[]>,
  symbols?: GraphicsSymbols,
  keepMeasures = false,
  alignColumnMm?: number,
): { block: TextBlock; leader: Array<[Vec2, Vec2]>; primitives: Primitive[] } | null {
  const block = textBlockFor(item, toPaper, units, keepMeasures, alignColumnMm);
  if (!block) return null;
  if (fits && !fits(textBlockCorners(block), block)) return null;
  const all = [...(item.note?.leader ? [item.note.leader] : []), ...(item.note?.leaders ?? [])];
  const leader: Array<[Vec2, Vec2]> = [];
  const primitives: Primitive[] = [];
  for (const [i, l] of all.entries()) {
    // A leader routed when drawn (`leader-routing.ts`) prints along the path it was given, paper mm.
    const path = routed?.get(i);
    if (path && path.length >= 2) {
      for (const pr of routedLeaderPrimitives(path, l.arrow, symbols)) {
        primitives.push({ ...pr, noteId: item.id });
        if (pr.kind === "line") leader.push([pr.a, pr.b]);
      }
      continue;
    }
    const to = toPaper(l.to);
    const elbow = l.elbow ? toPaper(l.elbow) : undefined;
    // Only the structural graphics profile (`symbols`) moves a landing in to the words.
    const start = leaderStart(block, elbow ?? to, symbols !== undefined && elbow !== undefined);
    leader.push(...(elbow || l.arrow ? leaderPrims(start, to, elbow, l.arrow) : leaderSegments(block, to)));
    const rawPrims = elbow || l.arrow ? leaderPrimitives(start, to, elbow, l.arrow, symbols) : leaderSegments(block, to).map(([a, b]): Primitive => ({ kind: "line", a, b, pen: "thin" }));
    for (const pr of rawPrims) primitives.push({ ...pr, noteId: item.id });
  }
  return { block, leader, primitives };
}

/** A leader drawn along `path` (paper mm, note to tip), with the leader's own terminator on its last leg. */
export function routedLeaderPrimitives(path: readonly Vec2[], arrow: NoteLeader["arrow"], symbols?: GraphicsSymbols): Primitive[] {
  const out: Primitive[] = [];
  for (let i = 1; i < path.length - 1; i++) out.push({ kind: "line", a: path[i - 1] as Vec2, b: path[i] as Vec2, pen: "thin" });
  const from = path[path.length - 2] as Vec2;
  const to = path[path.length - 1] as Vec2;
  out.push(...leaderPrimitives(from, to, undefined, arrow, symbols));
  return out;
}

/** SVG font family names the browser loads from the same files the PDF embeds (see `noteFontFaceCss`). */
export const NOTE_SVG_FONT_FAMILY = "MutinyBIM Notes";
const FACE_ATTRS: Record<string, string> = {
  regular: "",
  bold: ' font-weight="bold"',
  italic: ' font-style="italic"',
  boldItalic: ' font-weight="bold" font-style="italic"',
};

function esc(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const n = (v: number) => (Math.round(v * 1000) / 1000).toString();

/**
 * One note as SVG in paper mm. Every glyph is placed at the x the layout
 * computed, with kerning and ligatures off, so the browser's own text shaping
 * can't move a character away from where the PDF prints it. Spaces go out as
 * no-break spaces: SVG whitespace handling drops or merges ordinary ones,
 * which would shift every following glyph onto its neighbour's x.
 */
export function textBlockToSvg(block: TextBlock, attrs = ""): string {
  const parts: string[] = [];
  const transform = `translate(${n(block.origin.x)} ${n(block.origin.y)})${block.rotation ? ` rotate(${n(block.rotation)})` : ""}`;
  parts.push(`<g transform="${transform}" data-note-id="${esc(block.itemId)}" font-family="'${NOTE_SVG_FONT_FAMILY}', 'Liberation Sans', Arimo, Arial, sans-serif" style="font-kerning:none;font-variant-ligatures:none;font-feature-settings:'kern' 0,'liga' 0;white-space:pre" xml:space="preserve"${attrs}>`);
  if (block.mask) {
    const r = textBlockMaskRect(block);
    if (r) parts.push(`<rect x="${n(r.x)}" y="${n(r.y)}" width="${n(r.width)}" height="${n(r.height)}" fill="#fff" stroke="none"/>`);
  }
  for (const line of block.layout.lines) {
    for (const piece of line.pieces) {
      const p = printedPiece(piece);
      if (p.text.trim().length === 0) continue;
      const xs = pieceCharX(p).map(n).join(" ");
      parts.push(`<text x="${xs}" y="${n(p.baseline)}" font-size="${n(p.em)}"${FACE_ATTRS[p.face] ?? ""}${p.color ? ` fill="${p.color}"` : ""}>${esc(p.text.replace(/ /g, "\u00a0"))}</text>`);
    }
    for (const u of line.underlines) {
      parts.push(`<rect x="${n(u.x0)}" y="${n(u.y)}" width="${n(u.x1 - u.x0)}" height="${n(u.thickness)}"${u.color ? ` fill="${u.color}"` : ""}/>`);
    }
  }
  parts.push("</g>");
  return parts.join("");
}
