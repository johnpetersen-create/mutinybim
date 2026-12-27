// SPDX-License-Identifier: Apache-2.0
import type { Vec2 } from "../types";

/**
 * A flat pattern: one piece of sheet laid flat, as the shape to cut, the lines
 * to bend on and the words to mark. Any trade that bends sheet can use it. The
 * add-on that knows the piece works out the shape. This writes it down.
 *
 * Lengths are millimetres. X runs along the sheet and Y up it, looking at the
 * face the piece's maker says it is drawn from.
 */
export interface FlatPattern {
  /** The piece mark. It is written on the marking layer. */
  readonly mark: string;
  /** The outside edge, counterclockwise. It closes itself. */
  readonly outline: readonly Vec2[];
  /** Cuts that start at the edge and remove nothing, such as a corner slit. */
  readonly slits: readonly (readonly [Vec2, Vec2])[];
  readonly bends: readonly (readonly [Vec2, Vec2])[];
  /** Printed under the mark, a line each. */
  readonly notes: readonly string[];
  /** The middle of the mark: a point on the sheet with room round it. */
  readonly markAt: Vec2;
  /** The room round it for the mark and notes. */
  readonly markRoom: { readonly width: number; readonly height: number };
}

export type FlatPatternUnit = "mm" | "in";

/** What each layer is for, so a shop can map it to a tool. */
export const FLAT_PATTERN_LAYERS = { cut: "CUT", bend: "BEND", mark: "MARK" } as const;

const PER_MM: Readonly<Record<FlatPatternUnit, number>> = { mm: 1, in: 1 / 25.4 };
/** `$INSUNITS`: 1 inches, 4 millimetres. */
const INSUNITS: Readonly<Record<FlatPatternUnit, number>> = { in: 1, mm: 4 };
/** DXF color numbers: red, blue, green. */
const COLORS = { cut: 1, bend: 5, mark: 3 } as const;
const TEXT_MAX_MM = 25;

/** Largest size at which the lines fit the room. A letter of the CAD standard font is under one height wide. */
function textHeightMm(lines: readonly string[], room: FlatPattern["markRoom"]): number {
  const longest = Math.max(1, ...lines.map((l) => l.length));
  return Math.min(TEXT_MAX_MM, room.width / longest, room.height / (1.6 * lines.length));
}

const rounded = (value: number): number => Math.round(value * 1e6) / 1e6;

/** Ordered cutting and bending geometry at the millimetre DXF precision.
 * A mark and its notes can be assigned after matching manufacturing operations. */
export function flatPatternGeometryKey(pattern: Pick<FlatPattern, "outline" | "slits" | "bends">): string {
  const point = (p: Vec2) => [rounded(p.x), rounded(p.y)];
  const line = ([a, b]: readonly [Vec2, Vec2]) => [point(a), point(b)];
  return JSON.stringify([pattern.outline.map(point), pattern.slits.map(line), pattern.bends.map(line)]);
}

/** The sheet area inside the outline, mm². */
export function flatPatternAreaMm2(pattern: Pick<FlatPattern, "outline">): number {
  const p = pattern.outline;
  let twice = 0;
  for (const [i, a] of p.entries()) {
    const b = p[(i + 1) % p.length] ?? a;
    twice += a.x * b.y - b.x * a.y;
  }
  return Math.abs(twice) / 2;
}

export function flatPatternBounds(pattern: Pick<FlatPattern, "outline">): { readonly min: Vec2; readonly max: Vec2 } {
  const xs = pattern.outline.map((p) => p.x);
  const ys = pattern.outline.map((p) => p.y);
  return { min: { x: Math.min(...xs), y: Math.min(...ys) }, max: { x: Math.max(...xs), y: Math.max(...ys) } };
}

/**
 * The pattern as an ASCII DXF at true size, with its lower left at 0, 0. It is
 * the R12 form, which cutting programs of any age read: one closed polyline for
 * the outline, lines for slits and bends, and text.
 */
export function flatPatternDxf(pattern: FlatPattern, unit: FlatPatternUnit): string {
  const k = PER_MM[unit];
  const { min, max } = flatPatternBounds(pattern);
  const num = (v: number): string => {
    const s = rounded(v).toFixed(6);
    return s === "-0.000000" ? "0.000000" : s;
  };
  const at = (p: Vec2): Vec2 => ({ x: (p.x - min.x) * k, y: (p.y - min.y) * k });
  const out: string[] = [];
  const put = (...pairs: readonly (readonly [number, string | number])[]): void => {
    for (const [code, value] of pairs) out.push(String(code), String(value));
  };
  const xy = (p: Vec2, first = 10): readonly (readonly [number, string])[] => [[first, num(p.x)], [first + 10, num(p.y)], [first + 20, num(0)]];

  put([0, "SECTION"], [2, "HEADER"], [9, "$ACADVER"], [1, "AC1009"], [9, "$INSUNITS"], [70, INSUNITS[unit]]);
  put([9, "$EXTMIN"], ...xy({ x: 0, y: 0 }), [9, "$EXTMAX"], ...xy(at(max)), [0, "ENDSEC"]);
  put([0, "SECTION"], [2, "TABLES"]);
  put([0, "TABLE"], [2, "LTYPE"], [70, 1], [0, "LTYPE"], [2, "CONTINUOUS"], [70, 0], [3, "Solid line"], [72, 65], [73, 0], [40, num(0)], [0, "ENDTAB"]);
  put([0, "TABLE"], [2, "LAYER"], [70, 3]);
  for (const key of ["cut", "bend", "mark"] as const) put([0, "LAYER"], [2, FLAT_PATTERN_LAYERS[key]], [70, 0], [62, COLORS[key]], [6, "CONTINUOUS"]);
  put([0, "ENDTAB"], [0, "ENDSEC"], [0, "SECTION"], [2, "ENTITIES"]);

  const { cut, bend, mark } = FLAT_PATTERN_LAYERS;
  put([0, "POLYLINE"], [8, cut], [66, 1], ...xy({ x: 0, y: 0 }), [70, 1]);
  for (const p of pattern.outline) put([0, "VERTEX"], [8, cut], ...xy(at(p)));
  put([0, "SEQEND"], [8, cut]);
  const line = (layer: string, [a, b]: readonly [Vec2, Vec2]): void => put([0, "LINE"], [8, layer], ...xy(at(a)), ...xy(at(b), 11));
  for (const s of pattern.slits) line(cut, s);
  for (const b of pattern.bends) line(bend, b);

  const lines = [pattern.mark, ...pattern.notes].map((t) => t.replace(/[^\x20-\x7e]/g, "?"));
  const heightMm = textHeightMm(lines, pattern.markRoom);
  for (const [i, text] of lines.entries()) {
    const middle = at({ x: pattern.markAt.x, y: pattern.markAt.y + ((lines.length - 1) / 2 - i) * 1.6 * heightMm });
    // Centered both ways, so the point that places it is the second one.
    put([0, "TEXT"], [8, mark], ...xy(middle), [40, num(heightMm * k)], [1, text], [72, 1], [73, 2], ...xy(middle, 11));
  }
  put([0, "ENDSEC"], [0, "EOF"]);
  return `${out.join("\r\n")}\r\n`;
}
