import { z } from "zod";
import type { Vec2 } from "../types";
import type { Pen, Primitive } from "./sheet";

/**
 * Unified, discipline-neutral sheet table graphics contract shared across
 * Schedules (V1/V2 & Forms), Keynotes (Plan Reference Notes), Legends, and
 * Structured Calc / Tabular Blocks.
 *
 * Every field is optional and backwards-compatible: omitting `graphics` (or any
 * field inside it) preserves each renderer's existing defaults so saved models
 * render identically until explicitly styled.
 */

export const SHEET_TABLE_BORDERS = ["box", "header_only", "none"] as const;
export type SheetTableBorder = (typeof SHEET_TABLE_BORDERS)[number];

export const SHEET_TABLE_DIVIDERS = ["solid", "hairline", "none"] as const;
export type SheetTableDivider = (typeof SHEET_TABLE_DIVIDERS)[number];

export const SHEET_TABLE_HEADER_FILLS = ["none", "light", "solid"] as const;
export type SheetTableHeaderFill = (typeof SHEET_TABLE_HEADER_FILLS)[number];

export const SHEET_TABLE_TITLE_ALIGNS = ["left", "center"] as const;
export type SheetTableTitleAlign = (typeof SHEET_TABLE_TITLE_ALIGNS)[number];

export const KEYNOTE_BADGE_SHAPES = ["box", "hex", "circle", "plain"] as const;
export type KeynoteBadgeShape = (typeof KEYNOTE_BADGE_SHAPES)[number];

export interface SheetTableGraphics {
  /** Outer framing around the table: full box, horizontal rules around title/header only, or none. */
  readonly border?: SheetTableBorder;
  /** Horizontal divider between body rows: medium solid rule, thin hairline, or none. */
  readonly rowDivider?: SheetTableDivider;
  /** Vertical divider between columns: medium solid rule, thin hairline, or none. */
  readonly columnDivider?: SheetTableDivider;
  /** Header/title shading: none (white), light tint, or solid shaded grey band (monochrome-safe). */
  readonly headerFill?: SheetTableHeaderFill;
  /** Alternating subtle shading on even/odd body rows. */
  readonly zebraStripe?: boolean;
  /** Horizontal alignment of the table title text. */
  readonly titleAlign?: SheetTableTitleAlign;
  /** Base body cap height in paper mm. */
  readonly textSizeMm?: number;
  /** Maximum table width in paper mm (word-wraps long descriptions cleanly inside this bound). */
  readonly maxWidthMm?: number;
  /** Multi-column sheet layout where supported (Keynotes, Legends). */
  readonly columns?: 1 | 2;
  /** Cell horizontal padding in paper mm (vertical padding scales proportionally). */
  readonly cellPaddingMm?: number;
}

export const sheetTableGraphicsSchema = z
  .object({
    border: z.enum(SHEET_TABLE_BORDERS).optional(),
    rowDivider: z.enum(SHEET_TABLE_DIVIDERS).optional(),
    columnDivider: z.enum(SHEET_TABLE_DIVIDERS).optional(),
    headerFill: z.enum(SHEET_TABLE_HEADER_FILLS).optional(),
    zebraStripe: z.boolean().optional(),
    titleAlign: z.enum(SHEET_TABLE_TITLE_ALIGNS).optional(),
    textSizeMm: z.number().finite().min(1.2).max(6).optional(),
    maxWidthMm: z.number().finite().min(40).max(900).optional(),
    columns: z.union([z.literal(1), z.literal(2)]).optional(),
    cellPaddingMm: z.number().finite().min(0.4).max(6).optional(),
  })
  .strict();

export const keynoteBadgeShapeSchema = z.enum(KEYNOTE_BADGE_SHAPES);

/** Returns a shallow copy containing only defined fields, or undefined if none are set. */
export function cleanSheetTableGraphics(g: SheetTableGraphics | undefined | null): SheetTableGraphics | undefined {
  if (!g) return undefined;
  const out: {
    border?: SheetTableBorder;
    rowDivider?: SheetTableDivider;
    columnDivider?: SheetTableDivider;
    headerFill?: SheetTableHeaderFill;
    zebraStripe?: boolean;
    titleAlign?: SheetTableTitleAlign;
    textSizeMm?: number;
    maxWidthMm?: number;
    columns?: 1 | 2;
    cellPaddingMm?: number;
  } = {};
  if (g.border !== undefined) out.border = g.border;
  if (g.rowDivider !== undefined) out.rowDivider = g.rowDivider;
  if (g.columnDivider !== undefined) out.columnDivider = g.columnDivider;
  if (g.headerFill !== undefined) out.headerFill = g.headerFill;
  if (g.zebraStripe !== undefined) out.zebraStripe = g.zebraStripe;
  if (g.titleAlign !== undefined) out.titleAlign = g.titleAlign;
  if (g.textSizeMm !== undefined) out.textSizeMm = g.textSizeMm;
  if (g.maxWidthMm !== undefined) out.maxWidthMm = g.maxWidthMm;
  if (g.columns !== undefined) out.columns = g.columns;
  if (g.cellPaddingMm !== undefined) out.cellPaddingMm = g.cellPaddingMm;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Converts a `SheetTableDivider` setting into a drawing pen (or null when hidden). */
export function resolveTableDividerPen(divider: SheetTableDivider): Pen | null {
  switch (divider) {
    case "none":
      return null;
    case "solid":
      return "medium";
    case "hairline":
      return "thin";
  }
}

/**
 * Monochrome-safe grey shading for table title banners and column header bands.
 * Returns null when `fill === "none"`. Keeps black bold ink crisp on both color
 * screens and black-and-white vector PDFs.
 */
export function resolveTableHeaderGrey(fill: SheetTableHeaderFill, band: "title" | "header" | "group" = "header"): number | null {
  if (fill === "none") return null;
  if (fill === "solid") {
    return band === "title" ? 0.8 : band === "group" ? 0.85 : 0.87;
  }
  return band === "title" ? 0.9 : band === "group" ? 0.93 : 0.95;
}

/** Pushes an axis-aligned grey fill rectangle primitive (paper mm). */
export function pushTableFillRect(
  prims: Primitive[],
  x: number,
  y: number,
  w: number,
  h: number,
  grey: number,
  noteId?: string,
): void {
  if (w <= 0 || h <= 0) return;
  prims.push({
    kind: "fill",
    points: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
    grey,
    ...(noteId ? { noteId } : {}),
  });
}

/** Draws the outer frame of a sheet table according to `border`. */
export function pushTableOuterBorder(
  prims: Primitive[],
  x: number,
  y: number,
  w: number,
  h: number,
  border: SheetTableBorder,
  opts: { readonly pen?: Pen; readonly headerBottomY?: number; readonly noteId?: string } = {},
): void {
  if (border === "none") return;
  const pen = opts.pen ?? "medium";
  const owner = opts.noteId ? { noteId: opts.noteId } : {};
  if (border === "box") {
    prims.push({ kind: "rect", at: { x, y }, size: { x: w, y: h }, pen, ...owner });
    return;
  }
  // header_only: crisp top rule and header underline (no left/right side walls or bottom box).
  prims.push({ kind: "line", a: { x, y }, b: { x: x + w, y }, pen, ...owner });
  if (opts.headerBottomY !== undefined && opts.headerBottomY > y) {
    prims.push({ kind: "line", a: { x, y: opts.headerBottomY }, b: { x: x + w, y: opts.headerBottomY }, pen, ...owner });
  }
}

/**
 * Draws a keynote key badge centered at `center` (paper mm), matching the
 * plan's keynote callout symbol: rectangular box, regular hexagon, circle, or
 * plain bold text. Both SVG and vector PDF emit identical geometry from these
 * `Primitive[]` items.
 */
export function pushKeynoteBadgePrimitives(
  prims: Primitive[],
  center: Vec2,
  keyText: string,
  shape: KeynoteBadgeShape,
  opts: { readonly widthMm: number; readonly heightMm: number; readonly textSizeMm: number; readonly noteId?: string },
): void {
  const owner = opts.noteId ? { noteId: opts.noteId } : {};
  const w = Math.max(opts.heightMm, opts.widthMm);
  const h = opts.heightMm;

  if (shape === "box") {
    prims.push({
      kind: "rect",
      at: { x: center.x - w / 2, y: center.y - h / 2 },
      size: { x: w, y: h },
      pen: "thin",
      ...owner,
    });
  } else if (shape === "circle") {
    const r = Math.max(h / 2, Math.min(w / 2, h * 0.65));
    prims.push({
      kind: "circle",
      at: center,
      r,
      pen: "thin",
      ...owner,
    });
  } else if (shape === "hex") {
    const hw = w / 2;
    const hh = h / 2;
    const bevel = Math.min(hh * 0.72, hw * 0.38);
    const pts: Vec2[] = [
      { x: center.x - hw + bevel, y: center.y - hh },
      { x: center.x + hw - bevel, y: center.y - hh },
      { x: center.x + hw, y: center.y },
      { x: center.x + hw - bevel, y: center.y + hh },
      { x: center.x - hw + bevel, y: center.y + hh },
      { x: center.x - hw, y: center.y },
    ];
    for (const [i, a] of pts.entries()) {
      const b = pts[(i + 1) % pts.length];
      if (!b) continue;
      prims.push({
        kind: "line",
        a,
        b,
        pen: "thin",
        ...owner,
      });
    }
  }

  prims.push({
    kind: "text",
    at: center,
    text: keyText,
    size: opts.textSizeMm,
    anchor: "middle",
    vAlign: "middle",
    bold: true,
    ...owner,
  });
}
