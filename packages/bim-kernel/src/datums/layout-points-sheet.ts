// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { drawingCaps } from "../annotation/drawing-caps";
import { estimateTextWidthMm } from "../drawing/table-blocks";
import { ELEMENT_ID_MAX_LENGTH } from "../ids";
import type { ViewGraphicsContext, ViewGraphicsRow } from "../layout/view-graphics-point";
import { viewModelLevel } from "../levels";
import type { Vec2 } from "../types";
import { readLayoutPoints, type LayoutPointSelection } from "./layout-points";

/**
 * Live layout point markers on plan views: when a floor or ceiling plan stores
 * `layoutPoints` in its view properties, each selected point (grid intersections,
 * wall corners, wall sleeves, floor sleeves, column centres, parts, ceiling
 * anchors) prints with a crosshair target and its exact point name, read fresh
 * from the model on every revision — the same read as the point exports and
 * coordinate table.
 */

export const LAYOUT_POINTS_HINTS_KEY = "layoutPoints";

const idArray = z.array(z.string().min(1).max(ELEMENT_ID_MAX_LENGTH)).max(1000).readonly();
const planPoint = z.object({ x: z.number().finite(), y: z.number().finite() }).strict();
const planBounds = z.object({ min: planPoint, max: planPoint }).strict();

export const layoutPointsHintsSchema = z
  .object({
    gridIntersections: z.boolean().optional(),
    sleeves: z.boolean().optional(),
    floorSleeves: z.boolean().optional(),
    columnCenters: z.union([z.literal(true), idArray]).optional(),
    wallCorners: idArray.optional(),
    parts: idArray.optional(),
    anchors: z.union([z.literal(true), idArray]).optional(),
    bounds: planBounds.optional(),
    labelSizeMm: z.number().min(1.2).max(4.0).optional(),
  })
  .strict();

export type LayoutPointsViewHints = z.infer<typeof layoutPointsHintsSchema>;

interface PaperBox {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

const TARGET_RADIUS_MM = 1.15;
const CROSS_ARM_MM = 1.85;
const DEFAULT_LABEL_MM = 1.8;
const CLEARANCE_MM = 0.85;
const WINDOW_INSET_MM = 1.5;

function textBox(t: {
  readonly text: string;
  readonly at: Vec2;
  readonly size: number;
  readonly anchor?: "start" | "middle" | "end";
  readonly bold?: boolean;
  readonly rotate?: number;
  readonly vAlign?: "baseline" | "middle";
}): PaperBox {
  const w = estimateTextWidthMm(t.text, t.size, t.bold === true);
  const x0 = t.anchor === "start" || !t.anchor ? 0 : t.anchor === "middle" ? -w / 2 : -w;
  const y0 = t.vAlign === "middle" ? -t.size / 2 : -t.size;
  const corners: readonly Vec2[] = [
    { x: x0, y: y0 },
    { x: x0 + w, y: y0 },
    { x: x0 + w, y: y0 + t.size },
    { x: x0, y: y0 + t.size },
  ];
  const rad = ((t.rotate ?? 0) * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of corners) {
    const x = t.at.x + p.x * c - p.y * s;
    const y = t.at.y + p.x * s + p.y * c;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

function overlaps(a: PaperBox, b: PaperBox, pad: number): boolean {
  return a.minX < b.maxX + pad && b.minX < a.maxX + pad && a.minY < b.maxY + pad && b.minY < a.maxY + pad;
}

function insideWindow(box: PaperBox, win: { readonly min: Vec2; readonly max: Vec2 }): boolean {
  return (
    box.minX >= win.min.x + WINDOW_INSET_MM &&
    box.maxX <= win.max.x - WINDOW_INSET_MM &&
    box.minY >= win.min.y + WINDOW_INSET_MM &&
    box.maxY <= win.max.y - WINDOW_INSET_MM
  );
}

/** Candidate compass offsets (unit direction + text anchor) around a marker, prioritised NE, SE, NW, SW, E, W, N, S. */
const CANDIDATE_DIRS: ReadonlyArray<{ readonly dx: number; readonly dy: number; readonly anchor: "start" | "middle" | "end" }> = [
  { dx: 1, dy: -0.75, anchor: "start" },
  { dx: 1, dy: 0.75, anchor: "start" },
  { dx: -1, dy: -0.75, anchor: "end" },
  { dx: -1, dy: 0.75, anchor: "end" },
  { dx: 1, dy: 0, anchor: "start" },
  { dx: -1, dy: 0, anchor: "end" },
  { dx: 0, dy: -1, anchor: "middle" },
  { dx: 0, dy: 1, anchor: "middle" },
  { dx: 0.5, dy: -1, anchor: "start" },
  { dx: -0.5, dy: -1, anchor: "end" },
  { dx: 0.5, dy: 1, anchor: "start" },
  { dx: -0.5, dy: 1, anchor: "end" },
];

const RADII_MM = [2.4, 4.4, 7.0, 10.5, 15.0, 21.0, 28.0];

/** Draw crosshair targets and collision-free point names for the layout points in `hints`. */
export function drawLayoutPoints(ctx: Pick<ViewGraphicsContext, "model" | "view" | "toPaper" | "window" | "prims">, hints: unknown): number {
  if (ctx.view.viewType !== "floor_plan" && ctx.view.viewType !== "ceiling_plan") return 0;
  const parsed = layoutPointsHintsSchema.safeParse(hints);
  if (!parsed.success) return 0;
  const h = parsed.data;
  const level = viewModelLevel(ctx.model, ctx.view.props?.level, ctx.view.props?.levelElevationMm);
  if (!level) return 0;

  const sel: LayoutPointSelection = {
    levelId: level.id,
    ...(h.gridIntersections ? { gridIntersections: true } : {}),
    ...(h.sleeves ? { sleeves: true } : {}),
    ...(h.floorSleeves ? { floorSleeves: true } : {}),
    ...(h.columnCenters ? { columnCenters: h.columnCenters } : {}),
    ...(h.wallCorners ? { wallCorners: h.wallCorners } : {}),
    ...(h.parts ? { parts: h.parts } : {}),
    ...(h.anchors ? { anchors: h.anchors } : {}),
    ...(h.bounds ? { bounds: h.bounds } : {}),
  };
  const { points } = readLayoutPoints(ctx.model, sel);
  if (points.length === 0) return 0;

  const labelSize = h.labelSizeMm ?? DEFAULT_LABEL_MM;
  const occupied: PaperBox[] = [];
  for (const prim of ctx.prims) {
    if (prim.kind === "text" && prim.text.trim()) {
      occupied.push(textBox({ ...prim, text: drawingCaps(prim.text) }));
    }
  }

  const visible = points
    .map((p) => ({ point: p, at: ctx.toPaper({ x: p.x, y: p.y }) }))
    .filter(({ at }) =>
      at.x >= ctx.window.min.x + TARGET_RADIUS_MM &&
      at.x <= ctx.window.max.x - TARGET_RADIUS_MM &&
      at.y >= ctx.window.min.y + TARGET_RADIUS_MM &&
      at.y <= ctx.window.max.y - TARGET_RADIUS_MM,
    );

  // Reserve marker footprints so labels avoid covering neighbouring targets.
  for (const { at } of visible) {
    occupied.push({
      minX: at.x - TARGET_RADIUS_MM,
      minY: at.y - TARGET_RADIUS_MM,
      maxX: at.x + TARGET_RADIUS_MM,
      maxY: at.y + TARGET_RADIUS_MM,
    });
  }

  let drawn = 0;
  for (const { point, at } of visible) {
    // Crisp black-on-white surveyor crosshair target.
    ctx.prims.push(
      { kind: "circle", at, r: TARGET_RADIUS_MM, pen: "medium" },
      { kind: "line", a: { x: at.x - CROSS_ARM_MM, y: at.y }, b: { x: at.x + CROSS_ARM_MM, y: at.y }, pen: "thin" },
      { kind: "line", a: { x: at.x, y: at.y - CROSS_ARM_MM }, b: { x: at.x, y: at.y + CROSS_ARM_MM }, pen: "thin" },
    );

    const text = point.name.trim();
    const printedText = drawingCaps(text);
    let placed: { at: Vec2; anchor: "start" | "middle" | "end"; box: PaperBox; dist: number } | null = null;
    for (const radius of RADII_MM) {
      for (const dir of CANDIDATE_DIRS) {
        const len = Math.hypot(dir.dx, dir.dy) || 1;
        const ux = dir.dx / len;
        const uy = dir.dy / len;
        const pos: Vec2 = { x: at.x + ux * radius, y: at.y + uy * radius + (dir.dy >= 0 ? labelSize * 0.45 : -labelSize * 0.1) };
        const box = textBox({ text: printedText, at: pos, size: labelSize, anchor: dir.anchor });
        if (!insideWindow(box, ctx.window)) continue;
        if (occupied.some((o) => overlaps(box, o, CLEARANCE_MM))) continue;
        placed = { at: pos, anchor: dir.anchor, box, dist: radius };
        break;
      }
      if (placed) break;
    }

    if (placed) {
      if (placed.dist > 3.5) {
        const midX = placed.anchor === "start" ? placed.box.minX - 0.5 : placed.anchor === "end" ? placed.box.maxX + 0.5 : (placed.box.minX + placed.box.maxX) / 2;
        const midY = (placed.box.minY + placed.box.maxY) / 2;
        const dx = midX - at.x;
        const dy = midY - at.y;
        const d = Math.hypot(dx, dy);
        if (d > TARGET_RADIUS_MM + 0.4) {
          ctx.prims.push({
            kind: "line",
            a: { x: at.x + (dx / d) * TARGET_RADIUS_MM, y: at.y + (dy / d) * TARGET_RADIUS_MM },
            b: { x: midX, y: midY },
            pen: "thin",
          });
        }
      }
      ctx.prims.push({ kind: "text", at: placed.at, text, size: labelSize, anchor: placed.anchor });
      occupied.push(placed.box);
    }
    drawn++;
  }
  return drawn;
}

/** View graphics row that draws live layout point markers and names on a plan view. */
export const LAYOUT_POINTS_VIEW_GRAPHICS: ViewGraphicsRow = {
  id: "layout_points",
  label: "Layout point markers",
  hintsKey: LAYOUT_POINTS_HINTS_KEY,
  order: 62,
  hintsSchema: layoutPointsHintsSchema,
  hintsRefusal(_hints, viewType) {
    if (viewType !== "floor_plan" && viewType !== "ceiling_plan") {
      return "Layout point markers can only be placed on a floor plan or ceiling plan.";
    }
    return null;
  },
  draw(ctx, hints) {
    if (hints === undefined) return;
    drawLayoutPoints(ctx, hints);
  },
};
