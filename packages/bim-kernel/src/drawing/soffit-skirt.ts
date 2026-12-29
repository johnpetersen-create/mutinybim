// SPDX-License-Identifier: Apache-2.0
import { ceilingForm } from "../ceilings/read";
import type { Ceiling } from "../ceilings/types";
import { modelLevels } from "../levels";
import { areaConvexPieces, clipConvexHalfPlane, convexIntersection, isConvexRing, signedPolygonArea } from "../placement/area-pieces";
import { nextStoryLevel } from "../routing/levels-across";
import { surfaceFaceRow } from "../surfaces/faces";
import { structureAboveAt } from "../surfaces/surfaces-at";
import { structureUndersideFlat } from "../surfaces/wall-head-gap";
import type { ModelState, Vec2 } from "../types";
import { soffitSkirtBody, type LayerBody } from "./layer-bodies";
import { planeOf } from "./projection";

/**
 * Close a soffit up to the structure over its middle. Where that structure
 * has a pitch, split the band at facet boundaries so a ridge isn't bridged.
 * Only the top slopes. The board and the skirt's foot stay where drawn.
 */
export function soffitSkirtBodies(model: ModelState | undefined, c: Ceiling, body: LayerBody, fallbackMm?: number): readonly LayerBody[] {
  if (ceilingForm(c) !== "soffit") return [];
  const n = c.outline.length;
  const middle = c.outline.reduce((s, q) => ({ x: s.x + q.x / n, y: s.y + q.y / n }), { x: 0, y: 0 });
  const above = model && structureAboveAt(model, middle, body.z0, undefined, undefined, "exact");
  const top = above?.elevationMm ?? (model && nextStoryLevel(modelLevels(model), body.z0)?.elevationMm) ?? fallbackMm;
  const skirt = top === undefined ? null : soffitSkirtBody(c, body, top);
  if (!skirt) return [];
  if (!model || !above || structureUndersideFlat(model.elements, above.element)) return [skirt];

  const row = surfaceFaceRow(above.element.kind);
  const facets = row?.planarFacets?.(above.element, model.elements);
  if (!row || !facets?.length) return [skirt];
  const band = areaConvexPieces(skirt.outline, skirt.holes);
  const parts: LayerBody[] = [];
  for (const facet of facets) {
    const points = facet.map(p => ({ u: p.x, v: p.y, near: row.faceAt(above.element, model.elements, p)?.underside ?? NaN }));
    const plane = planeOf(points);
    if (!plane || !Number.isFinite(plane.a + plane.b + plane.c)) continue;
    const height = (p: Vec2) => plane.a * p.x + plane.b * p.y + plane.c;
    for (const face of isConvexRing(facet) ? [facet] : areaConvexPieces(facet)) {
      for (const piece of band) {
        const common = convexIntersection(piece, face);
        if (common.length < 3) continue;
        const outline = clipConvexHalfPlane(common, p => height(p) - body.z0);
        if (Math.abs(signedPolygonArea(outline)) < 1e-6) continue;
        // Anchor the tilt on the high side, including for a skirt tapering to zero.
        const at = outline.reduce((a, b) => height(a) > height(b) ? a : b);
        const z1 = height(at);
        if (z1 > body.z0) parts.push({ outline, holes: [], z0: body.z0, z1, topTilt: { at, rise: { x: plane.a, y: plane.b } } });
      }
    }
  }
  return parts;
}
