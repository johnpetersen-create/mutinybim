import { areaConvexPieces, paperTextWidth, pointInOutline, segmentSpansInOutline, type PlanGraphic, type Vec2 } from "@permitzip/bim-kernel";

/** The arrow of a mark on a roomy slope, mm, and how far ahead of its text it starts. */
const ARROW_MM = 1200;
const TEXT_GAP_MM = 380;
const HEAD_MM = 220;
const HEAD_HALF_MM = 130;
/** The shortest a cramped arrow is drawn: twice its head. */
const SHORTEST_ARROW_MM = 2 * HEAD_MM;
/** Clear space round a mark that had to give way, mm on paper. */
const CLEAR_PAPER_MM = 1;
/** Places tried across a slope, each way. */
const GRID = 9;

export interface SlopeMark {
  readonly text: string;
  /** Text height on paper, mm. */
  readonly heightMm: number;
  /** Where the text goes when it is clear there: the middle of its baseline. */
  readonly at: Vec2;
  /** The way the slope rises. */
  readonly directionDeg: number;
  /** The arrow asked for; a cramped slope takes a shorter one. Absent: 1200 mm. */
  readonly arrowMm?: number;
  /** What to draw when the arrow doesn't fit beside a text that is clear where it was asked for, or nothing fits at all: both as asked, or the text alone. */
  readonly cramped: "as asked" | "text only";
}

interface Placed {
  /** The middle of the text's baseline. */
  readonly text: Vec2;
  /** The text runs up the page. Absent: across it. */
  readonly turned?: boolean;
  readonly tail: Vec2;
  readonly arrowMm: number;
}

/** The corners of a mark's text and of its arrow, grown by `gap`. */
interface Shapes {
  readonly text: readonly Vec2[];
  readonly arrow: readonly Vec2[];
}

/** Whether two convex shapes overlap: one's edge runs through the other, or one holds the other. */
function overlap(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  return b.some((p, i) => pointInOutline(p, a) || segmentSpansInOutline(a, p, b[(i + 1) % b.length] ?? p).length > 0) || a.some((p) => pointInOutline(p, b));
}

/** Whether a shape lies on the slope, clear of its edges and of what covers it. */
function onSlope(shape: readonly Vec2[], outline: readonly Vec2[], covered: readonly (readonly Vec2[])[]): boolean {
  const crossed = outline.some((p, i) => segmentSpansInOutline(shape, p, outline[(i + 1) % outline.length] ?? p).length > 0);
  return !crossed && shape.every((p) => pointInOutline(p, outline)) && !covered.some((ring) => overlap(shape, ring));
}

/**
 * A roof slope's mark on a plan: its pitch, and an arrow pointing up the slope. The mark sits on the slope it
 * describes, clear of the slope's edges (eaves, ridge, hips and valleys), of what is `covered` (openings, and roofs
 * above it), and of itself.
 *
 * A mark that is clear where it was asked for stays there. One that isn't gives way as little as it can: first the
 * arrow moves or shortens with the text where it is, then the whole mark moves to the nearest place it fits, then the
 * text turns to run along a strip too narrow for it, and last the pitch stands without its arrow.
 */
export function slopeMark(mark: SlopeMark, outline: readonly Vec2[], covered: readonly (readonly Vec2[])[], scale: number): PlanGraphic[] {
  const angle = (mark.directionDeg * Math.PI) / 180;
  const up = { x: Math.cos(angle), y: Math.sin(angle) };
  const across = { x: -up.y, y: up.x };
  const along = (p: Vec2, mm: number, side = 0): Vec2 => ({ x: p.x + up.x * mm + across.x * side, y: p.y + up.y * mm + across.y * side });
  const halfText = (paperTextWidth(mark.text, mark.heightMm) * scale) / 2;
  const tall = mark.heightMm * scale;
  const arrowMm = mark.arrowMm ?? ARROW_MM;
  const clear = CLEAR_PAPER_MM * scale;

  const textBox = (t: Vec2, gap: number, turned = false): Vec2[] => {
    const [x0, x1, y0, y1] = turned ? [t.x - tall, t.x, t.y - halfText, t.y + halfText] : [t.x - halfText, t.x + halfText, t.y, t.y + tall];
    return [{ x: x0 - gap, y: y0 - gap }, { x: x1 + gap, y: y0 - gap }, { x: x1 + gap, y: y1 + gap }, { x: x0 - gap, y: y1 + gap }];
  };
  const shapes = (p: Placed, gap: number): Shapes => {
    const half = HEAD_HALF_MM + gap;
    return {
      text: textBox(p.text, gap, p.turned),
      arrow: gap === 0
        ? [p.tail, along(p.tail, p.arrowMm - HEAD_MM, -half), along(p.tail, p.arrowMm), along(p.tail, p.arrowMm - HEAD_MM, half)]
        : [along(p.tail, -gap, -half), along(p.tail, p.arrowMm + gap, -half), along(p.tail, p.arrowMm + gap, half), along(p.tail, -gap, half)],
    };
  };
  const fits = (p: Placed, gap: number): boolean => {
    const s = shapes(p, gap);
    return onSlope(s.text, outline, covered) && onSlope(s.arrow, outline, covered) && !overlap(textBox(p.text, 0, p.turned), s.arrow);
  };
  const draw = (p: Placed): PlanGraphic[] => {
    const tip = along(p.tail, p.arrowMm);
    return [
      { form: "line", a: p.tail, b: tip, pen: "thin" },
      { form: "line", a: along(tip, -HEAD_MM, HEAD_HALF_MM), b: tip, pen: "thin" },
      { form: "line", a: along(tip, -HEAD_MM, -HEAD_HALF_MM), b: tip, pen: "thin" },
      words(p.text, p.turned),
    ];
  };
  const words = (at: Vec2, turned = false): PlanGraphic => ({ form: "text", at, text: mark.text, heightMm: mark.heightMm, rotationDeg: turned ? 90 : 0, anchor: "middle" });

  const asked: Placed = { text: mark.at, tail: along(mark.at, TEXT_GAP_MM), arrowMm };
  if (fits(asked, 0)) return draw(asked);

  const lengths = [1, 0.75, 0.5].map((part) => part * arrowMm).filter((mm) => mm === arrowMm || mm >= SHORTEST_ARROW_MM);
  /** The arrow ahead of the text, then beside it, with the text's baseline at `at`. */
  const layouts = (at: Vec2, mm: number, turned = false): Placed[] => {
    const [halfX, halfY] = turned ? [tall / 2, halfText] : [halfText, tall / 2];
    const middle = turned ? { x: at.x - tall / 2, y: at.y } : { x: at.x, y: at.y + tall / 2 };
    const reach = (d: Vec2) => halfX * Math.abs(d.x) + halfY * Math.abs(d.y);
    // Far enough ahead that the arrow starts past the text, whichever way it points.
    const ahead: Placed = turned
      ? { text: at, turned, tail: along(middle, reach(up) + 2 * clear), arrowMm: mm }
      : { text: at, tail: along(at, Math.max(TEXT_GAP_MM, halfText * Math.abs(up.x) + tall * Math.max(0, up.y) + 2 * clear)), arrowMm: mm };
    const beside = reach(across) + HEAD_HALF_MM + 1.01 * clear;
    return [ahead, ...[beside, -beside].map((side): Placed => ({ text: at, turned, tail: along(middle, -mm / 2, side), arrowMm: mm }))];
  };

  for (const mm of lengths) for (const p of layouts(mark.at, mm)) if (fits(p, clear)) return draw(p);
  if (mark.cramped === "text only" && onSlope(textBox(mark.at, 0), outline, covered)) return [words(mark.at)];

  const places = markPlaces(outline, covered, mark.at);
  /** What moves a shape's middle to each place in turn. */
  const moves = (shape: readonly Vec2[]): ((p: Vec2) => Vec2)[] => {
    const box = boundsOf(shape);
    return places.map((to) => (p) => ({ x: p.x + to.x - (box.x0 + box.x1) / 2, y: p.y + to.y - (box.y0 + box.y1) / 2 }));
  };
  for (const turned of [false, true]) for (const mm of lengths) for (const p of layouts(mark.at, mm, turned)) {
    const s = shapes(p, clear);
    for (const move of moves([...s.text, ...s.arrow])) {
      const moved = { ...p, text: move(p.text), tail: move(p.tail) };
      if (fits(moved, clear)) return draw(moved);
    }
  }
  for (const turned of [false, true]) for (const move of moves(textBox(mark.at, clear, turned))) {
    if (onSlope(textBox(move(mark.at), clear, turned), outline, covered)) return [words(move(mark.at), turned)];
  }
  return mark.cramped === "text only" ? [words(mark.at)] : draw(asked);
}

function boundsOf(shape: readonly Vec2[]) {
  const xs = shape.map((p) => p.x), ys = shape.map((p) => p.y);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

/** Where a mark can be tried on a slope, nearest `from` first: a grid across it, and the middle of each piece of it that shows. */
function markPlaces(outline: readonly Vec2[], covered: readonly (readonly Vec2[])[], from: Vec2): readonly Vec2[] {
  const { x0, x1, y0, y1 } = boundsOf(outline);
  const step = (a: number, b: number, i: number) => a + ((b - a) * (i + 1)) / (GRID + 1);
  const grid = Array.from({ length: GRID * GRID }, (_, i) => ({ x: step(x0, x1, i % GRID), y: step(y0, y1, Math.floor(i / GRID)) }));
  const pieces = areaConvexPieces(outline, covered).map((piece) => {
    const b = boundsOf(piece);
    return { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 };
  });
  const away = (p: Vec2) => Math.hypot(p.x - from.x, p.y - from.y);
  return [...pieces, ...grid].sort((a, b) => away(a) - away(b));
}
