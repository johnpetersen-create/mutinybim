import { elementSolid, hull2, meshAabbCorners } from "../drawing/solids";
import type { RunPoint } from "../routing/types";
import type { BimElement, ModelState, Vec2, ViewElement } from "../types";
import { viewMapping, type ViewMapping } from "./mapping";

/**
 * The element's drawn body in a plan, section or elevation, as a convex
 * outline in the drawing frame (millimetres). A modeled part's mesh is
 * included, so the outline is the cabinet you see, not only the leftover
 * curb or intake pieces. Null when the element has no body.
 */
export function elementBodyInView(model: ModelState, view: ViewElement, el: BimElement): readonly Vec2[] | null {
  const mapping = viewMapping(model, view);
  if (mapping.kind !== "plan" && mapping.kind !== "section") return null;
  const body = projectSolidOutline(model, mapping, el);
  if (!body) return null;
  const poly = hull2(body.pts);
  return poly.length >= 3 ? poly : null;
}

/** Projected solid vertices (pieces plus a modeled mesh's bounding box) in the drawing frame. */
export function projectSolidOutline(model: ModelState, mapping: ViewMapping, el: BimElement): { pts: Vec2[]; depth: number; far: number } | null {
  const solid = elementSolid(model, el, mapping.floorMm);
  if (!solid) return null;
  const pts: Vec2[] = [];
  let depth = -Infinity;
  let far = Infinity;
  const push = (q: RunPoint) => {
    const d = mapping.toDrawing(q);
    pts.push({ x: d.u, y: d.v });
    if (d.depth > depth) depth = d.depth;
    if (d.depth < far) far = d.depth;
  };
  for (const piece of solid.pieces) {
    for (const q of piece.r0) push(q);
    for (const q of piece.r1) push(q);
  }
  const positions = solid.mesh?.positions;
  if (positions && positions.length >= 3) {
    for (const q of meshAabbCorners(positions)) push(q);
  }
  if (pts.length === 0) return null;
  return { pts, depth, far };
}
