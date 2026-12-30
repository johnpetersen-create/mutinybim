// SPDX-License-Identifier: Apache-2.0
/**
 * A break line that stops linework (`break_line_cut`): the lines and regions in its detail group that cross it are not
 * drawn past it. The author names them by grouping them with the break, so nothing else is touched, and their stored
 * geometry never changes. The side that stops is the symbol's +v side (left of its baseline); mirroring swaps it.
 */
import { detailComponent, placeSymbol } from "../annotation/detailing";
import type { DrawingItem } from "../documents";
import type { Vec2 } from "../types";
import { partsWhere, type Segment } from "./material-graphics";
import { clipPolygonToPieces, clipSegmentToPolygon, decomposePolygonConvex, type ConvexClipPiece } from "./polygon-clip";
import type { Primitive } from "./sheet";

export const BREAK_CUT_SYMBOL = "break_line_cut";

/** The shapes a break can stop. Notes, dimensions, tags and components are never cut. */
export const BREAKABLE_SHAPES: ReadonlySet<string> = new Set(["line", "polyline", "arc", "circle", "spline", "region"]);

export interface BreakCut {
  readonly groupId: string;
  /** The zig-zag as drawn, paper mm. */
  readonly zig: readonly Vec2[];
  /** Everything but the part past the zig-zag, as convex pieces and as one outline. */
  readonly keep: readonly Vec2[];
  readonly pieces: readonly ConvexClipPiece[];
}

/** The breaks among a view's items that stop linework. */
export function breakCuts(items: readonly DrawingItem[], toPaper: (p: Vec2) => Vec2): BreakCut[] {
  return items.flatMap((item) => {
    const at = item.points[0];
    const sym = detailComponent(BREAK_CUT_SYMBOL);
    if (item.shape !== "component" || item.component?.symbolId !== BREAK_CUT_SYMBOL || !item.detailGroup || !at || !sym) return [];
    const stroke = sym.prims[0];
    if (stroke?.k !== "line") return [];
    const map = placeSymbol(sym, at, item.component);
    const unit = stroke.pts.map(([u, v]) => ({ u, v }));
    const paper = (u: number, v: number) => toPaper(map([u, v]));
    const zig = unit.map(({ u, v }) => paper(u, v));
    const FAR = 1000;
    // Everything except the strip beyond the zig-zag: a U around it.
    const keep = [paper(-FAR, -FAR), paper(1 + FAR, -FAR), paper(1 + FAR, FAR), paper(1, FAR), ...[...zig].reverse(), paper(0, FAR), paper(-FAR, FAR)];
    return [{ groupId: item.detailGroup, zig, keep, pieces: decomposePolygonConvex(keep) }];
  });
}

const segmentsCross = (a: Segment, b: Segment): boolean => partsWhere(a[0], a[1], [b], () => true).length > 1;

/** The breaks that stop this item: those in its group whose zig-zag its drawn linework crosses. */
export function cutsOfItem(cuts: readonly BreakCut[], item: DrawingItem, drawn: readonly Primitive[]): BreakCut[] {
  if (!item.detailGroup || !BREAKABLE_SHAPES.has(item.shape)) return [];
  const lines = drawn.flatMap((p): Segment[] => (p.kind === "line" ? [[p.a, p.b]] : []));
  return cuts.filter((c) => c.groupId === item.detailGroup && c.zig.slice(1).some((q, i) => lines.some((l) => segmentsCross(l, [c.zig[i] as Vec2, q]))));
}

/** A primitive with the part past the break left out: none, one or several. */
export function cutPrimitive(cut: BreakCut, prim: Primitive): Primitive[] {
  if (prim.kind === "line") return clipSegmentToPolygon(prim.a, prim.b, cut.keep).map(([a, b]) => ({ ...prim, a, b }));
  if (prim.kind === "fill") return clipPolygonToPieces(prim.points, cut.pieces, 0.01).map((points) => ({ ...prim, points }));
  return [prim];
}
