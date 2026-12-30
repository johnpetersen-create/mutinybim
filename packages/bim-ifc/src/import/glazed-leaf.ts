import type { ReadEntity, StepToken } from "../read";
import { boundsIn, type Frame, type GeometryReader, type ShapeReading } from "./geometry";

/** Unambiguous IfcStyledItem → IfcSurfaceStyle → shading. Unknown styles give no evidence. */
function transparency(geo: GeometryReader, item: ReadEntity | null | undefined): number | null {
  const single = (t: StepToken | undefined) => t?.kind === "list" && t.items.length === 1 ? geo.entity(t.items[0]) : null;
  const style = single(item?.args[1]);
  // IFC4 still allows a presentation style assignment around the surface style.
  const surface = style?.type === "IFCPRESENTATIONSTYLEASSIGNMENT" ? single(style.args[0]) : style;
  if (surface?.type !== "IFCSURFACESTYLE" || surface.args[1]?.kind !== "enum" || surface.args[1].value !== "BOTH") return null;
  const shade = single(surface.args[2]);
  if (shade?.type !== "IFCSURFACESTYLESHADING" && shade?.type !== "IFCSURFACESTYLERENDERING") return null;
  if (geo.entity(shade.args[0])?.type !== "IFCCOLOURRGB") return null;
  const t = shade.args[1];
  if (t?.kind === "null") return 0;
  return t?.kind === "number" && t.value >= 0 && t.value <= 1 ? t.value : null;
}

/** Index only if we actually meet a candidate door. Multiple styles for an item are ambiguous. */
export function stylesByItem(styles: readonly ReadEntity[]): ReadonlyMap<number, ReadEntity | null> {
  const byItem = new Map<number, ReadEntity | null>();
  for (const style of styles) {
    const ref = style.args[0];
    if (ref?.kind === "ref") byItem.set(ref.id, byItem.has(ref.id) ? null : style);
  }
  return byItem;
}

/**
 * One large, transparent pane enclosed by four opaque members. Work in the door's
 * own frame. Require direct upright rectangular solids so each Body item maps to
 * exactly one already-read extrusion. A transom, a handle, or a transparent face
 * over a solid leaf is not evidence for a glazed leaf.
 */
export function hasGlazedLeaf(
  geo: GeometryReader, body: StepToken | undefined, frame: Frame, shape: ShapeReading,
  styles: ReadonlyMap<number, ReadEntity | null>,
): boolean {
  const items = geo.bodyItems(body);
  if (items.length !== shape.extrusions.length || shape.unread || Math.abs(frame.z.z - 1) > 1e-9) return false;
  const eps = 0.01; // mm, for placing touching edges back in the door frame
  type Box = { left: number; right: number; bottom: number; top: number; front: number; back: number };
  let pane: Box | undefined;
  const opaque: Box[] = [];
  for (const [i, item] of items.entries()) {
    if (item.kind !== "ref" || !geo.readsRectangularSolid(item)) return false;
    const alpha = transparency(geo, styles.get(item.id));
    const extrusion = shape.extrusions[i];
    if (alpha === null || !extrusion?.rectangle) return false;
    const { along, base, rectangle } = extrusion;
    const b = boundsIn(frame, base);
    if (!b || Math.hypot(along.x, along.y) > eps || along.z <= eps || b.max.z - b.min.z > eps) return false;
    if (Math.abs(b.max.x - b.min.x - rectangle.x) > eps || Math.abs(b.max.y - b.min.y - rectangle.y) > eps) return false;
    const box = { left: b.min.x, right: b.max.x, bottom: b.min.z, top: b.min.z + along.z, front: b.min.y, back: b.max.y };
    if (alpha === 0) opaque.push(box);
    else if (pane) return false;
    else pane = box;
  }
  const bounds = boundsIn(frame, shape.points);
  if (!pane || !bounds || pane.right - pane.left < (bounds.max.x - bounds.min.x) / 2
    || pane.top - pane.bottom < (bounds.max.z - bounds.min.z) / 2) return false;
  // A large sidelight or transom can also have four touching rails. Accept
  // some variation in the frame but reject a much wider panel to one side.
  const balanced = (a: number, b: number) => Math.max(a, b) <= 2 * Math.min(a, b) + eps;
  if (!balanced(pane.left - bounds.min.x, bounds.max.x - pane.right)
    || !balanced(pane.bottom - bounds.min.z, bounds.max.z - pane.top)) return false;
  let left = false, right = false, bottom = false, top = false;
  for (const f of opaque) {
    if (f.left < pane.right - eps && f.right > pane.left + eps && f.bottom < pane.top - eps && f.top > pane.bottom + eps) return false;
    if (f.front > pane.front + eps || f.back < pane.back - eps) continue;
    if (f.bottom <= pane.bottom + eps && f.top >= pane.top - eps) {
      left ||= Math.abs(f.right - pane.left) <= eps;
      right ||= Math.abs(f.left - pane.right) <= eps;
    }
    if (f.left <= pane.left + eps && f.right >= pane.right - eps) {
      bottom ||= Math.abs(f.top - pane.bottom) <= eps;
      top ||= Math.abs(f.bottom - pane.top) <= eps;
    }
  }
  return left && right && bottom && top;
}
