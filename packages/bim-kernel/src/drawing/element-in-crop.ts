import { gridArcStretches } from "../annotation/grid-arc-marks";
import { gridArcOf } from "../datums/grid-curve";
import { clipSegmentToPolygon, pointInPolygon } from "./polygon-clip";
import { planProjector, projectSolidFaces, projectSolid, sectionProjector, type ProjectedSolid, type ProjPoint } from "./projection";
import { elementSolid, planPointsOf } from "./solids";
import { ownFloor, viewFloor, visibleViewLevelElements } from "./view-visibility";
import { ceilingInSection, slabSectionCuts, sectionGridOffsets } from "./section-cuts";
import { planRings } from "../placement/plan-rings";
import { effectiveCrop } from "../crop";
import { clipSegment } from "../reference";
import { seenCut } from "../section-cut";
import { viewContentItems } from "../commands/views";
import type { BimElement, ModelState, Vec2, ViewElement } from "../types";

/** Clip model geometry to the view window. A short visible stretch can be far from a run's midpoint. */
export function elementInCrop(model: ModelState, view: ViewElement): (el: BimElement) => boolean | null {
  const vertical = view.viewType === "section" || view.viewType === "elevation";
  const stored = vertical ? view.props?.section : undefined;
  if (vertical && !stored) return () => false;
  const cut = stored && seenCut(stored);
  const projector = cut && sectionProjector(cut.start, cut.end, cut.direction, cut.depthMm);
  const floor = viewFloor(model, view);
  const plan = planProjector(view.viewType === "ceiling_plan");
  const { min, max } = effectiveCrop(model, view, viewContentItems(model, view));
  const polygon = view.props?.cropView !== false ? view.props?.cropPolygon : undefined;
  const segment = (a: Vec2, b: Vec2) => {
    const clipped = clipSegment(a, b, min, max);
    return !!clipped && (!polygon || clipSegmentToPolygon(clipped[0], clipped[1], polygon).length > 0);
  };
  const edges = (points: readonly Vec2[]) => points.some((a, i) => segment(a, points[(i + 1) % points.length] ?? a));
  const corner = polygon?.[0] ?? min;
  const outline = (points: readonly Vec2[]) => edges(points) || pointInPolygon(corner, points);
  const xy = (p: ProjPoint) => ({ x: p.u, y: p.v });
  const shows = (projected: ProjectedSolid) => projected.edges.some(e => segment(xy(e.a), xy(e.b)))
    || projected.centerline.some(e => segment(xy(e.a), xy(e.b)))
    || projected.cuts.some(poly => outline(poly.map(xy)))
    || projected.cutFills.some(poly => outline(poly.map(xy)))
    || projected.faces.some(face => outline(face.poly.map(xy)));
  return (el) => {
    const z = ownFloor(model, el, floor);
    if (!projector || !cut) {
      if (el.kind === "grid") {
        const arc = gridArcOf(el);
        return arc ? gridArcStretches(arc, polygon ?? [min, { x: max.x, y: min.y }, max, { x: min.x, y: max.y }]).length > 0 : segment(el.start, el.end);
      }
      const rings = planRings(el);
      if (rings) {
        return edges(rings.outline) || rings.holes.some(edges)
          || (pointInPolygon(corner, rings.outline) && !rings.holes.some(hole => pointInPolygon(corner, hole)));
      }
      const points = planPointsOf(el);
      if (outline(points)) return true;
      // A crop can intersect a solid without crossing its axis.
      const body = elementSolid(model, el, z);
      // No footprint to test: let each consumer retain its policy for non-geometric records.
      if (!body) return points.length ? false : null;
      return projectSolidFaces(body, plan).some(face => outline(face.poly.map(xy)));
    }
    if (el.kind === "grid") {
      const length = Math.hypot(cut.end.x - cut.start.x, cut.end.y - cut.start.y);
      return sectionGridOffsets(el, cut.start, cut.end, length, min.x, max.x).length > 0;
    }
    if (el.kind === "slab") return slabSectionCuts(el, cut, z).some(outline);
    if (el.kind === "ceiling") {
      const seen = ceilingInSection(model, view, el, z);
      return seen.lines.some(({ a, b }) => segment(a, b)) || seen.bodies.some(shows);
    }
    const solid = elementSolid(model, el, z);
    if (!solid) return false;
    // Projection clips at the actual cut and far plane before the paper window.
    return shows(projectSolid(solid, projector));
  };
}

/**
 * The elements among `ids` a placed view draws: on its levels and in its range, not hidden by a group, phase,
 * category or one-by-one setting (`visibleViewLevelElements`), and inside its crop or cut (`elementInCrop`). A record
 * with no footprint to test counts as not drawn. Sheet keynote lists and the sheets an element is on both ask this.
 */
export function elementsDrawnInView(model: ModelState, view: ViewElement, ids: ReadonlySet<string>): BimElement[] {
  const candidates = visibleViewLevelElements(model, view, ids);
  if (candidates.length === 0) return [];
  const inCrop = elementInCrop(model, view);
  return candidates.filter((el) => inCrop(el) === true);
}
