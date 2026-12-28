import { hatchPolygonPrimitives } from "../annotation/survey-primitives";
import type { Pen, Primitive } from "../drawing/sheet";
import type { Vec2 } from "../types";
import type { ChartDash, ChartMark, ChartNamed, ChartStyle, ChartSymbol } from "./definition";

/**
 * Inks that stay apart in black and white: lines by dash then by symbol, fills
 * by grey and hatch. A color is only ever added on top of these, because a
 * permit set prints without it.
 */

const DASH_MM: Record<ChartDash, readonly number[]> = { solid: [], dashed: [3, 1.2], dotted: [0.6, 0.9], dash_dot: [4, 1, 0.6, 1], long_dash: [6, 1.6] };
const DASH_ORDER: readonly ChartDash[] = ["solid", "dashed", "dotted", "dash_dot", "long_dash"];
const SYMBOL_ORDER: readonly ChartSymbol[] = ["circle", "square", "triangle", "diamond", "cross", "plus"];

interface FillInk {
  readonly grey: number;
  readonly hatch?: { readonly angleDeg: number; readonly spacing: number; readonly cross?: boolean };
}
const FILL_ORDER: readonly FillInk[] = [
  { grey: 0.86 },
  { grey: 1, hatch: { angleDeg: 45, spacing: 1.8 } },
  { grey: 0.6 },
  { grey: 1 },
  { grey: 1, hatch: { angleDeg: 45, spacing: 2.2, cross: true } },
  { grey: 0.35 },
  { grey: 1, hatch: { angleDeg: -45, spacing: 1 } },
  { grey: 0.86, hatch: { angleDeg: 0, spacing: 1.8 } },
];

export interface LineInk {
  readonly pen: Pen;
  readonly dash: readonly number[];
  readonly symbol: ChartSymbol | null;
  readonly color?: string;
}

const colorOf = (style: ChartStyle | undefined) => (style?.color ? { color: style.color } : {});

/** One line in the ink a style asks for. */
export function lineInk(style: ChartStyle | undefined): LineInk {
  return { pen: style?.pen ?? "medium", dash: DASH_MM[style?.dash ?? "solid"], symbol: style?.symbol ?? null, ...colorOf(style) };
}

export interface PointInk {
  readonly symbol: ChartSymbol;
  readonly solid: boolean;
  readonly color?: string;
}

export interface AreaInk extends FillInk {
  readonly pen: Pen;
  readonly color?: string;
}

export type SeriesInk = { readonly kind: "line"; readonly ink: LineInk } | { readonly kind: "point"; readonly ink: PointInk } | { readonly kind: "fill"; readonly ink: AreaInk };

interface Styled {
  readonly mark: ChartMark;
  readonly style?: ChartStyle;
  readonly named?: ChartNamed;
}

/** The bare dashes, then every dash with every symbol. Both change from one to the next, because a symbol hides much of a short dash in the legend. */
const LINE_LOOKS = [
  ...DASH_ORDER.map((dash) => ({ dash, symbol: null })),
  ...Array.from({ length: DASH_ORDER.length * SYMBOL_ORDER.length }, (_, i) => ({ dash: DASH_ORDER[i % DASH_ORDER.length] ?? "solid", symbol: SYMBOL_ORDER[i % SYMBOL_ORDER.length] ?? "circle" })),
];
const POINT_LOOKS = [true, false].flatMap((solid) => SYMBOL_ORDER.map((symbol) => ({ symbol, solid })));
const chosen = (style: ChartStyle | undefined) => style?.dash !== undefined || style?.symbol !== undefined || style?.grey !== undefined;
const greyOnly = (grey: number): FillInk => ({ grey });

type Look = { readonly dash: ChartDash; readonly symbol: ChartSymbol | null } | { readonly symbol: ChartSymbol; readonly solid: boolean } | FillInk;

/** Every look a series can have with what a person set on it, the ones it would rather have first. */
function looksFor({ mark, style }: Styled): readonly Look[] {
  if (mark === "line" || mark === "step") return LINE_LOOKS.filter((l) => (style?.dash === undefined || l.dash === style.dash) && (style?.symbol === undefined || l.symbol === style.symbol));
  if (mark === "scatter") return POINT_LOOKS.filter((l) => style?.symbol === undefined || l.symbol === style.symbol);
  return style?.grey === undefined ? FILL_ORDER : [greyOnly(style.grey)];
}

/**
 * An ink for each series that no other series of its kind has, in black and
 * white, whatever order they are listed in. What a person set is kept, and
 * those series choose first; the rest of the look is filled in from what is
 * left. When nothing is left for one, an earlier series moves to another look
 * that suits it. So two in the legend that a person set to the same dash get
 * different symbols; one named at its own end, or not at all, keeps just what
 * was set. Two set the same in full stay alike: that was asked for.
 */
export function seriesInks(series: readonly Styled[]): readonly SeriesInk[] {
  const looks: Look[] = [];
  /** Which series has a look. Null: one that keeps what was set, so it never moves. */
  const holders = new Map<string, number | null>();
  const choices = series.map((s) => looksFor(s).map((look) => ({ look, key: `${s.mark === "step" ? "line" : s.mark === "line" || s.mark === "scatter" ? s.mark : "fill"} ${JSON.stringify(look)}` })));
  const give = (i: number, asked: Set<string>): boolean => {
    const own = choices[i] ?? [];
    const take = ({ look, key }: (typeof own)[number]) => {
      looks[i] = look;
      holders.set(key, i);
      return true;
    };
    const free = own.find((c) => !holders.has(c.key));
    if (free) return take(free);
    for (const c of own) {
      const holder = holders.get(c.key);
      if (asked.has(c.key) || holder === undefined || holder === null) continue;
      asked.add(c.key);
      if (give(holder, asked)) return take(c);
    }
    return false;
  };
  for (const first of [true, false]) {
    series.forEach(({ style, named }, i) => {
      if (chosen(style) !== first) return;
      const plain = choices[i]?.[0];
      const asSet = first && named !== undefined && named !== "legend";
      if (!plain || (!asSet && give(i, new Set()))) return;
      looks[i] = plain.look;
      if (!holders.has(plain.key)) holders.set(plain.key, null);
    });
  }
  return series.map(({ mark, style }, i): SeriesInk => {
    const look = looks[i];
    if (mark === "line" || mark === "step") {
      const { dash, symbol } = look && "dash" in look ? look : { dash: "solid" as const, symbol: null };
      return { kind: "line", ink: lineInk({ ...style, dash, ...(symbol ? { symbol } : {}) }) };
    }
    if (mark === "scatter") {
      const { symbol, solid } = look && "solid" in look ? look : { symbol: "circle" as const, solid: true };
      return { kind: "point", ink: { symbol, solid, ...colorOf(style) } };
    }
    return { kind: "fill", ink: { ...(look && "grey" in look ? look : greyOnly(0.86)), pen: style?.pen ?? "medium", ...colorOf(style) } };
  });
}

/** A closed shape in an area's ink: paper, hatch, outline. */
export function drawArea(out: Primitive[], outline: readonly Vec2[], ink: AreaInk): void {
  const color = ink.color ? { color: ink.color } : {};
  out.push({ kind: "fill", points: outline, grey: ink.grey, ...color });
  if (ink.hatch) for (const p of hatchPolygonPrimitives({ outline, spacingModelMm: ink.hatch.spacing, angleDeg: ink.hatch.angleDeg, ...(ink.hatch.cross ? { crossHatch: true } : {}) })) out.push(p);
  outline.forEach((a, i) => out.push({ kind: "line", a, b: outline[(i + 1) % outline.length] ?? a, pen: ink.pen, ...color }));
}

export function drawSymbol(out: Primitive[], c: Vec2, r: number, ink: PointInk): void {
  const color = ink.color ? { color: ink.color } : {};
  const at = (dx: number, dy: number): Vec2 => ({ x: c.x + dx * r, y: c.y + dy * r });
  const closed = (points: readonly Vec2[]) => {
    out.push({ kind: "fill", points, grey: ink.solid ? 0 : 1, ...(ink.solid ? color : {}) });
    if (!ink.solid) points.forEach((a, i) => out.push({ kind: "line", a, b: points[(i + 1) % points.length] ?? a, pen: "thin", ...color }));
  };
  switch (ink.symbol) {
    case "circle":
      return closed(Array.from({ length: 12 }, (_, i) => at(Math.cos((i * Math.PI) / 6), Math.sin((i * Math.PI) / 6))));
    case "square":
      return closed([at(-0.88, -0.88), at(0.88, -0.88), at(0.88, 0.88), at(-0.88, 0.88)]);
    case "diamond":
      return closed([at(0, -1.25), at(1.25, 0), at(0, 1.25), at(-1.25, 0)]);
    case "triangle":
      return closed([at(0, -1.15), at(1.05, 0.8), at(-1.05, 0.8)]);
    case "cross":
      out.push({ kind: "line", a: at(-1, -1), b: at(1, 1), pen: ink.solid ? "medium" : "thin", ...color }, { kind: "line", a: at(-1, 1), b: at(1, -1), pen: ink.solid ? "medium" : "thin", ...color });
      return;
    case "plus":
      out.push({ kind: "line", a: at(-1.2, 0), b: at(1.2, 0), pen: ink.solid ? "medium" : "thin", ...color }, { kind: "line", a: at(0, -1.2), b: at(0, 1.2), pen: ink.solid ? "medium" : "thin", ...color });
      return;
  }
}

/**
 * A path as solid pieces, its dashes measured along the whole path. A dash
 * given to each short segment would start again at every point, and a dense
 * dashed line would print solid.
 */
export function drawPath(out: Primitive[], path: readonly Vec2[], ink: { readonly pen: Pen; readonly dash: readonly number[]; readonly color?: string; readonly tone?: "halftone" }): void {
  const style = { pen: ink.pen, ...(ink.color ? { color: ink.color } : {}), ...(ink.tone ? { tone: ink.tone } : {}) };
  let part = 0;
  let left = ink.dash[0] ?? Infinity;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    if (!a || !b) continue;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length < 1e-9) continue;
    const at = (d: number): Vec2 => ({ x: a.x + ((b.x - a.x) * d) / length, y: a.y + ((b.y - a.y) * d) / length });
    let done = 0;
    while (done < length - 1e-9) {
      const run = Math.min(left, length - done);
      if (part % 2 === 0) out.push({ kind: "line", a: at(done), b: at(done + run), ...style });
      done += run;
      left -= run;
      if (left <= 1e-9) {
        part = (part + 1) % ink.dash.length;
        left = ink.dash[part] ?? Infinity;
      }
    }
  }
}
