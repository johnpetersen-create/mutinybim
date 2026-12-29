import { drawingCaps } from "../annotation/drawing-caps";
import { measureOneLineText, ONE_LINE_TEXT_MM, oneLineItemsExtent, oneLineTextHeight, type OneLineItem, type OneLineLayout, type OneLineTextLine } from "../layout/one-line";
import { elementsOfKind } from "../store";
import type { BimElement, Vec2 } from "../types";
import { diagramContinuationMark } from "./pagination";
import type { DiagramNode } from "./graph";

/**
 * A riser diagram from any diagram graph: the building's levels as
 * horizontal bands, top floor at the top; each node a box on its own level in
 * its own column (columns in tree order, so a source sits left of what it
 * feeds); each link an orthogonal line from the source's box down (or up) to
 * what it serves, with the link's label beside its own end, clear of the lines.
 * A box is as tall as its name, and a level as tall as what stands on it. With
 * `maxWidthMm` the columns tighten, then wrap onto rows joined by lettered marks.
 * Trade-neutral: any diagram kind without a layout of its own draws through it.
 */

type Elements = Readonly<Record<string, BimElement>>;

export interface RiserLevel {
  readonly id: string;
  readonly name: string;
  readonly elevationMm: number;
}

/** How far apart the columns stand, and how wide each box is. */
interface RiserSpacing {
  readonly column: number;
  readonly box: number;
}
const STANDARD: RiserSpacing = { column: 46, box: 34 };
const COMPACT: RiserSpacing = { column: 37, box: 29 };
/** The least height of a level, of a box, and of the space under a box. */
const ROW = 52;
const BOX_H = 11;
const UNDER_BOX = 12;
const LEFT = 34;
/** From a box's top to its name. */
const NAME_TOP = 3;
/** Where a feed meets a box, from its left side; what a box feeds leaves near its right side, so a label fits between. */
const RISE_X = 6;
const DROP_X = 5;
/** Between text and the line or box beside it. */
const GAP = 1.2;
/** Between the lines of two sources that run along the same level. */
const LANE = 3;
const FEED_MARK_H = 5;
/** A lettered mark where a line wraps. */
const CONT_W = 6;
const CONT_H = 5;
const BAND_GAP = 10;

export interface RiserLayoutOptions {
  /** Tight columns. Absent with `maxWidthMm`: only when the drawing would not fit. */
  readonly compact?: boolean;
  /** The widest the drawing may be, mm. */
  readonly maxWidthMm?: number;
  /** Room to leave under a node's name, mm (its warnings, printed inside the box). */
  readonly underNameMm?: (nodeId: string, nameWidthMm: number) => number;
}

const round = (p: Vec2): Vec2 => ({ x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100 });

/** The model's levels, highest first, plus a row for equipment on no known level. */
export function riserLevels(elements: Elements): RiserLevel[] {
  const out: RiserLevel[] = [];
  for (const el of elementsOfKind(elements, "level")) out.push({ id: el.id, name: el.name, elevationMm: el.elevationMm });
  return out.sort((a, b) => b.elevationMm - a.elevationMm || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The tightest spacing needed for `count` columns, and how many of them fit on one row. */
function fitColumns(count: number, opts: RiserLayoutOptions): { readonly spacing: RiserSpacing; readonly perRow: number } {
  const max = opts.maxWidthMm !== undefined && Number.isFinite(opts.maxWidthMm) && opts.maxWidthMm > 0 ? opts.maxWidthMm : undefined;
  const fits = (s: RiserSpacing) => max === undefined || LEFT + Math.max(1, count) * s.column <= max;
  const spacing = opts.compact === true || (opts.compact === undefined && !fits(STANDARD)) ? COMPACT : STANDARD;
  return { spacing, perRow: max === undefined || fits(spacing) ? Math.max(1, count) : Math.max(1, Math.floor((max - LEFT) / spacing.column)) };
}

/** Where a node stands, and what prints on and beside its box. */
interface Placed {
  readonly node: DiagramNode;
  readonly depth: number;
  readonly parent: Placed | null;
  /** The row of columns it is on (0: the first), and its level's place from the top. */
  readonly band: number;
  readonly level: number;
  readonly x: number;
  readonly boxH: number;
  readonly name: readonly OneLineTextLine[];
  /** Its ratings, over the box. */
  readonly more: { readonly lines: readonly OneLineTextLine[]; readonly x: number; readonly width: number; readonly height: number } | null;
  /** Its feed's label, beside the line where it meets the box. */
  readonly label: { readonly lines: readonly OneLineTextLine[]; readonly width: number; readonly textH: number; readonly height: number; readonly markWidth: number; readonly wrappedMark: readonly OneLineTextLine[] | null } | null;
  /** Its feed comes down onto the top of its box (its source is on a level above). */
  readonly fromAbove: boolean;
  /** Where the line to what it feeds leaves its box. */
  readonly dropX: number;
}

/** One level on one row of columns: its floor line, the bottom of its boxes, and the line each source runs along it. */
interface LevelBand {
  readonly floorY: number;
  readonly boxY: number;
  readonly laneY: ReadonlyMap<string, number>;
}

const feedMarkWidth = (mark: string) => Math.max(12, mark.length * ONE_LINE_TEXT_MM * 0.8 + 5);
const fromWords = (source: DiagramNode) => measureOneLineText([{ text: `FROM ${drawingCaps(source.name)}` }], LEFT - 4);

/** Lay out a riser; the same graph, levels and options give the same items. */
export function layoutRiser(roots: readonly DiagramNode[], levels: readonly RiserLevel[], opts: RiserLayoutOptions = {}): OneLineLayout {
  const items: OneLineItem[] = [];
  const nodes: Array<{ id: string; kind: DiagramNode["kind"]; name: string; center: Vec2; depth: number }> = [];
  const ranges: Record<string, readonly [number, number]> = {};
  const entries: Record<string, Vec2> = {};
  const fedBy = (n: DiagramNode): readonly DiagramNode[] => (n.emergency ? [n.emergency, ...n.children] : n.children);
  const countOf = (n: DiagramNode): number => fedBy(n).reduce((sum, c) => sum + countOf(c), 1);
  const { spacing, perRow } = fitColumns(roots.reduce((sum, r) => sum + countOf(r), 0), opts);
  const { column, box } = spacing;
  const levelOf = new Map(levels.map((l, i) => [l.id, i]));

  // Where every node stands, in tree order, and the size of its text as the sheet prints it.
  const placed: Placed[] = [];
  const walk = (n: DiagramNode, depth: number, parent: Placed | null) => {
    const index = placed.length;
    const band = Math.floor(index / perRow);
    const level = (n.levelId !== null ? levelOf.get(n.levelId) : undefined) ?? levels.length;
    const x = LEFT + (index % perRow) * column;
    const feeds = fedBy(n).length > 0;
    const markW = n.feed?.typeMark ? feedMarkWidth(n.feed.typeMark) : 0;
    const dropX = x + Math.min(box - GAP, Math.max(box - DROP_X, RISE_X + markW + GAP * 2));
    const fromAbove = parent !== null && parent.band === band && level > parent.level;
    const name = measureOneLineText(n.lines.length > 0 ? n.lines.slice(0, 1) : [{ text: drawingCaps(n.name), bold: true }], box - 2);
    const moreX = fromAbove ? x + RISE_X + GAP : x;
    const moreW = x + column - 4 - moreX;
    const more = measureOneLineText(n.lines.slice(1), moreW);
    const labelW = (feeds && !fromAbove ? dropX - GAP : x + column - 2) - (x + RISE_X + GAP);
    const details: OneLineTextLine[] = [n.feed?.deviceLabel, n.feed?.label].flatMap((t) => (t ? [{ text: drawingCaps(t) }] : []));
    if (n.feed?.load) details.push({ text: n.feed.load });
    const label = parent ? measureOneLineText(details, labelW) : [];
    // A wide identifier cannot fit in a single-line oval. Keep the mark's own
    // drag key, wrap it at full size and reserve the extra rows above the line.
    const wrappedMark = n.feed?.typeMark && markW > labelW ? measureOneLineText([{ text: drawingCaps(n.feed.typeMark), bold: true }], labelW) : null;
    const markH = wrappedMark ? oneLineTextHeight(wrappedMark, labelW) : FEED_MARK_H;
    const textH = oneLineTextHeight(label, labelW);
    const p: Placed = {
      node: n,
      depth,
      parent,
      band,
      level,
      x,
      boxH: Math.max(BOX_H, NAME_TOP + oneLineTextHeight(name, box - 2) + (opts.underNameMm?.(n.id, box - 2) ?? 0) + GAP),
      name,
      more: more.length > 0 ? { lines: more, x: moreX, width: moreW, height: oneLineTextHeight(more, moreW) } : null,
      label: parent && (label.length > 0 || markW > 0) ? { lines: label, width: labelW, textH, markWidth: markW, wrappedMark, height: textH + (markW > 0 ? markH + GAP : 0) } : null,
      fromAbove,
      dropX,
    };
    placed.push(p);
    for (const c of fedBy(n)) walk(c, depth + 1, p);
  };
  for (const r of roots) walk(r, 0, null);
  const byId = new Map(placed.map((p) => [p.node.id, p]));
  const width = LEFT + Math.min(perRow, Math.max(1, placed.length)) * column;

  // A source whose line carries on to a later row of columns gets one letter, wherever that line shows.
  const letters = new Map<string, string>();
  for (const p of placed) if (p.parent && p.parent.band !== p.band && !letters.has(p.parent.node.id)) letters.set(p.parent.node.id, diagramContinuationMark(letters.size));

  // Each level is as tall as what stands on it: the lines along it, the labels over them, the boxes and their ratings.
  const levelRows = [...levels.map((l) => l.name), ...(placed.some((p) => p.level === levels.length) ? ["No level"] : [])].map((name) => measureOneLineText([{ text: name.toUpperCase(), bold: true }], LEFT - 4));
  const bands: Array<ReadonlyMap<number, LevelBand>> = [];
  let y = 0;
  for (let b = 0; b === 0 || b * perRow < placed.length; b++) {
    if (b > 0) y -= BAND_GAP;
    const here = placed.slice(b * perRow, (b + 1) * perRow);
    const used = here.map((p) => p.level);
    // The first row shows the whole building; a row it wraps onto, the levels its own equipment spans.
    const [top, bottom] = b === 0 ? [0, levelRows.length - 1] : [Math.min(...used), Math.max(...used)];
    const rows = new Map<number, LevelBand>();
    for (let l = top; l <= bottom; l++) {
      const on = here.filter((p) => p.level === l);
      const arriving = [...new Map(on.flatMap((p) => (p.parent && p.parent.band !== b ? [[p.parent.node.id, p.parent.node] as const] : []))).values()];
      const lanes = [...on.filter((p) => fedBy(p.node).length > 0).map((p) => p.node.id), ...arriving.map((n) => n.id)];
      const wordsH = Math.max(0, ...arriving.map((n) => oneLineTextHeight(fromWords(n), LEFT - 4)));
      const pitch = lanes.some((id) => letters.has(id)) ? Math.max(CONT_H + 1, wordsH + 1) : LANE;
      // The words beside a letter stand over the level's name.
      const lowest = arriving.length > 0 ? oneLineTextHeight(levelRows[l] ?? [], LEFT - 4) + 2 + Math.max(CONT_H, wordsH) / 2 : LANE;
      const labels = Math.max(0, ...on.map((p) => (p.fromAbove ? 0 : (p.label?.height ?? 0))));
      const under = Math.max(UNDER_BOX, (lanes.length > 0 ? lowest + (lanes.length - 1) * pitch : 0) + GAP * 2 + labels);
      const over = Math.max(0, ...on.map((p) => p.boxH + (p.more ? p.more.height + 1 : 0) + (p.fromAbove && p.label ? p.label.height + 1 : 0)));
      y -= Math.max(ROW, under + over + 4);
      const boxY = y + under;
      rows.set(l, { floorY: y, boxY, laneY: new Map(lanes.map((id, i) => [id, boxY - GAP * 2 - labels - i * pitch])) });
    }
    bands.push(rows);
  }
  const levelAt = (band: number, level: number): LevelBand => bands[band]?.get(level) ?? { floorY: 0, boxY: 0, laneY: new Map() };
  const contCenter = { from: LEFT - 0.5, on: width - 1 - CONT_W / 2 };

  // Each node's own box (name inside, ratings above it) and the line from its source (under the boxes).
  const drawNode = (p: Placed) => {
    const n = p.node;
    const { boxY, laneY } = levelAt(p.band, p.level);
    const min = { x: p.x, y: boxY };
    const max = { x: p.x + box, y: boxY + p.boxH };
    const dashed = n.placeholder ? { dashed: true } : {};
    items.push({ shape: "polyline", points: [min, { x: max.x, y: min.y }, max, { x: min.x, y: max.y }, min].map(round), weight: "medium", nodeId: n.id, ...dashed });
    items.push({ shape: "text", at: round({ x: min.x + 1, y: max.y - NAME_TOP }), widthMm: box - 2, lines: p.name, nodeId: n.id, role: "equipment", align: "center" });
    if (p.more) items.push({ shape: "text", at: round({ x: p.more.x, y: max.y + 1 + p.more.height }), widthMm: p.more.width, lines: p.more.lines, nodeId: n.id, role: "note" });
    nodes.push({ id: n.id, kind: n.kind, name: n.name, center: round({ x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 }), depth: p.depth });

    const letter = letters.get(n.id);
    if (letter !== undefined) {
      // The line carries on below: it ends on a letter here, and starts from the same letter on each level it goes on to.
      const nodeId = `${n.id}#cont`;
      const mark = (x: number, atY: number) => items.push({ shape: "oval", center: round({ x, y: atY }), text: letter, widthMm: CONT_W, heightMm: CONT_H, nodeId });
      const out = laneY.get(n.id) ?? boxY;
      items.push({ shape: "polyline", points: [{ x: p.dropX, y: min.y }, { x: p.dropX, y: out }, { x: contCenter.on - CONT_W / 2, y: out }].map(round), weight: "medium", nodeId });
      mark(contCenter.on, out);
      const words = fromWords(n);
      bands.slice(p.band + 1).forEach((rows) => {
        for (const row of rows.values()) {
          const at = row.laneY.get(n.id);
          if (at === undefined) continue;
          mark(contCenter.from, at);
          items.push({ shape: "text", at: round({ x: 0, y: at + oneLineTextHeight(words, LEFT - 4) / 2 }), widthMm: LEFT - 4, lines: words, nodeId, role: "note" });
        }
      });
    }

    if (!p.parent) return;
    // Down from the source (or on from its letter), along under the boxes, then up or down into what it serves at its own column.
    const cx = p.x + RISE_X;
    const wrapped = p.parent.band !== p.band;
    const source = levelAt(p.parent.band, p.parent.level);
    const runY = (wrapped ? laneY : source.laneY).get(p.parent.node.id) ?? boxY;
    const start = wrapped ? { x: contCenter.from + CONT_W / 2, y: runY } : { x: p.parent.dropX, y: source.boxY };
    entries[n.id] = round(start);
    const feedId = `${n.id}#feed`;
    items.push({ shape: "polyline", points: [start, ...(wrapped ? [] : [{ x: start.x, y: runY }]), { x: cx, y: runY }, { x: cx, y: p.fromAbove ? max.y : min.y }].map(round), weight: "medium", nodeId: feedId, ...dashed });
    if (!p.label) return;
    // Beside the end of the line, between the box and every line along the level (over the ratings when it comes from above).
    const labelTop = p.fromAbove ? max.y + (p.more ? p.more.height + 1 : 0) + 1 + p.label.height : min.y - GAP;
    if (p.label.lines.length > 0) items.push({ shape: "text", at: round({ x: cx + GAP, y: labelTop }), widthMm: p.label.width, lines: p.label.lines, nodeId: feedId, role: "device" });
    if (p.label.wrappedMark) {
      items.push({ shape: "text", at: round({ x: cx + GAP, y: labelTop - p.label.textH }), widthMm: p.label.width, lines: p.label.wrappedMark, nodeId: feedId, role: "mark" });
    } else if (n.feed?.typeMark) {
      const w = p.label.markWidth;
      items.push({ shape: "oval", center: round({ x: cx + GAP + w / 2, y: labelTop - p.label.textH - FEED_MARK_H / 2 }), text: drawingCaps(n.feed.typeMark), widthMm: w, heightMm: FEED_MARK_H, nodeId: feedId });
    }
  };

  const drawTree = (n: DiagramNode) => {
    const start = items.length;
    const p = byId.get(n.id);
    if (p) drawNode(p);
    for (const c of fedBy(n)) drawTree(c);
    ranges[n.id] = [start, items.length];
  };
  for (const r of roots) drawTree(r);

  // Levels last so they never hide a box: a floor line and the level's name at the left.
  for (const rows of bands) {
    for (const [l, { floorY }] of rows) {
      const name = levelRows[l] ?? [];
      items.push({ shape: "line", points: [round({ x: 0, y: floorY }), round({ x: width, y: floorY })], weight: "thin", nodeId: "levels" });
      items.push({ shape: "text", at: round({ x: 0, y: floorY + oneLineTextHeight(name, LEFT - 4) + 1 }), widthMm: LEFT - 4, lines: name, nodeId: "levels", role: "note" });
    }
  }
  return { items, extent: oneLineItemsExtent(items), nodes, ranges, entries };
}
