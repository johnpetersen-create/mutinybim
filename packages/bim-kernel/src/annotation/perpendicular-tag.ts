// SPDX-License-Identifier: Apache-2.0
import { resolveViewElement, type DrawingItem } from "../documents";
import { partTagOutline, type PlanOutline } from "../drawing/part-outline";
import { add, distance, dot, perp, pointSegmentDistanceMm, scale, sub, unit } from "../geometry";
import type { ModelState, Vec2 } from "../types";
import { drawingHull } from "../view-mapping/outline";
import { straightLeaderStart, tagHasLeader, tagItemBox, tagLeaderTarget, type TagSpec } from "./annotations";
import { paperMapping } from "./auto-tag";

/** A rectangle may have internal linework. Never infer a face across a gap in the drawn rim. */
function rectangleFaces(outline: readonly PlanOutline[]) {
  const segments = outline.filter(s => s.kind === "seg");
  const corners = drawingHull(segments.flatMap(s => [s.a, s.b]));
  if (corners.length !== 4) return [];
  const faces = corners.map((a, i) => {
    const b = corners[(i + 1) % 4] ?? a;
    return { a, b, normal: perp(unit(sub(a, b))) }; // hull is counter-clockwise
  });
  const same = (a: Vec2, b: Vec2) => distance(a, b) < 1e-6;
  for (const [i, { a, b, normal }] of faces.entries()) {
    const next = faces[(i + 1) % 4];
    if (!next || distance(a, b) < 1e-6 || Math.abs(dot(normal, next.normal)) > 1e-8) return [];
    if (!segments.some(s => (same(a, s.a) && same(b, s.b)) || (same(a, s.b) && same(b, s.a)))) return [];
    if (outline.some(s => s.kind === "circle" && dot(sub(s.c, a), normal) + s.r > 1e-6)) return [];
  }
  return faces;
}

/**
 * Project a plan tag head (model mm) onto the outward normal through the
 * facing edge's midpoint or the existing attachment dot. One ordinary item
 * update, with no permanent constraint. Null if no visible leader fits.
 */
export function perpendicularTagMove(model: ModelState, item: DrawingItem, head: Vec2): { points: Vec2[]; tag: TagSpec } | null {
  const owner = model.elements[item.ownerId];
  const spec = item.tag;
  if (!spec || spec.freeEnd || item.deleted || owner?.kind !== "view" || owner.deleted || (owner.viewType !== "floor_plan" && owner.viewType !== "ceiling_plan")) return null;
  const part = model.elements[spec.elementId];
  if (part?.kind !== "part") return null;
  const view = resolveViewElement(model.elements, owner);
  const { outline } = partTagOutline(model, view, part, "face");
  const faces = rectangleFaces(outline);
  if (!faces.length) return null;
  const hit = tagLeaderTarget(model, view, spec, head);
  if (!hit) return null;
  const face = faces.find(f => pointSegmentDistanceMm(hit, f.a, f.b) < 1e-6 && dot(sub(head, f.a), f.normal) > 0);
  if (!face) return null;
  const tip = spec.anchorPoint ? hit : scale(add(face.a, face.b), 0.5);
  const points = [add(tip, scale(face.normal, dot(sub(head, tip), face.normal)))];
  const { elbow: _bend, ...rest } = spec;
  const straight = { ...rest, leader: true };
  const tag = tagHasLeader(model, straight) ? straight : { ...straight, leaderOverride: true };
  const { toPaper } = paperMapping(view);
  const box = tagItemBox(model, view, { ...item, points, tag }, toPaper);
  return box && straightLeaderStart(box, toPaper(tip)) ? { points, tag } : null;
}
