import { elementLook } from "../categories/element";
import { DEFAULT_PLAN_SCALE } from "../documents";
import { add, roundVec, sub } from "../geometry";
import { modelLevels, viewLevelNames } from "../levels";
import { DOCUMENT_ZONE, partitionOf } from "../partition";
import { clipSegment } from "../reference";
import type { BimElement, ModelState, Vec2, ViewElement } from "../types";
import type { Rect } from "../view-extents";
import { reachesPlanBox } from "./plan-bounds";
import { graphicSegments } from "./plan-graphics";
import { polygonBounds } from "./polygon-clip";
import { projectSolid, type ProjectedSolid, type ProjPoint } from "./projection";
import { ceilingInSection, sectionFrame, slabSectionCuts } from "./section-cuts";
import { elementSolid, planPointsOf } from "./solids";
import { levelElements, organizationDisplay, organizationStanding, ownFloor, solidHeightRange, viewFloor, visibleViewLevelElements } from "./view-visibility";

/** A new view has settings, but no saved rectangle or id yet. */
type View = Pick<ViewElement, "viewType" | "props">;
const FT = 304.8;
const MARGIN_MM = 10 * FT;
/** Allow a long bay between successive grid lines without taking in another building across the site. */
const BAY_MM = 75 * FT;

function union(a: Rect | null, b: Rect): Rect {
  return a ? {
    min: { x: Math.min(a.min.x, b.min.x), y: Math.min(a.min.y, b.min.y) },
    max: { x: Math.max(a.max.x, b.max.x), y: Math.max(a.max.y, b.max.y) },
  } : b;
}

/**
 * Grow from the level's own work, one bay at a time. Each side only moves
 * outwards. Process each neighbour once per side, even on a long run of bays
 * ordered from far to near. O(n log n) for n elements crossing levels.
 */
function includeNeighbours(own: Rect, passing: Rect[]): Rect {
  if (!passing.length) return own;
  const sides = [
    { edge: (r: Rect) => r.max.x, start: (r: Rect) => r.min.x },
    { edge: (r: Rect) => -r.min.x, start: (r: Rect) => -r.max.x },
    { edge: (r: Rect) => r.max.y, start: (r: Rect) => r.min.y },
    { edge: (r: Rect) => -r.min.y, start: (r: Rect) => -r.max.y },
  ];
  const queue = passing.map(rect => ({ rect, remaining: sides.length }));
  const fronts = sides.map(({ edge, start }) => ({ edge, start, waiting: [...queue].sort((a, b) => start(b.rect) - start(a.rect)) }));
  let extent = own;
  let before: Rect;
  do {
    before = extent;
    for (const { edge, start, waiting } of fronts) {
      while (waiting.length) {
        const next = waiting[waiting.length - 1];
        if (!next || start(next.rect) > edge(extent) + BAY_MM) break;
        waiting.pop();
        if (--next.remaining === 0) extent = union(extent, next.rect);
      }
    }
  } while (extent !== before);
  return extent;
}

/** The visible work on this floor, including nearby grids and members spanning levels. On an empty floor the passing work locates the plan. */
export function planContentExtent(model: ModelState, view: View, marginMm = MARGIN_MM): Rect | null {
  const names = viewLevelNames(model, view.props?.level, view.props?.levelElevationMm);
  let own: Rect | null = null;
  const passing: Rect[] = [];
  for (const el of visibleViewLevelElements(model, view)) {
    const partition = partitionOf(el);
    if (partition.zone === DOCUMENT_ZONE || el.kind === "tag") continue;
    const rect = polygonBounds(planPointsOf(el));
    if (!rect) continue;
    if (names && !names.has(partition.level)) passing.push(rect);
    else own = union(own, rect);
  }
  const extent = own ? includeNeighbours(own, passing) : passing.reduce<Rect | null>(union, null);
  if (!extent) return null;
  const margin = { x: marginMm, y: marginMm };
  return { min: roundVec(sub(extent.min, margin)), max: roundVec(add(extent.max, margin)) };
}

/** Level lines a section can show, lowest first. */
export function levelElevationsMm(model: ModelState, view: View): number[] {
  return modelLevels(model).filter(l => elementLook(model, view, l).visible).map(l => l.elevationMm).sort((a, b) => a - b);
}

/**
 * Measure what the section draws between its cut and far clip. Projection
 * handles depth. Clip the result again along the cut so a taller neighbour
 * beyond either end cannot stretch the view.
 */
export function sectionContentHeights(model: ModelState, view: View): { lowMm: number; highMm: number } | null {
  const stored = view.props?.section;
  if (!stored) return null;
  const detail = view.props?.detailLevel ?? "medium";
  const floor = viewFloor(model, view);
  const shown = organizationDisplay(model, view);
  const shows = (el: BimElement) => elementLook(model, view, el).visible && shown(el).visible;
  const { cut, reach, projector, classGraphics, context, graphics, cutLen } = sectionFrame(stored, MARGIN_MM, model, view.props?.scale ?? DEFAULT_PLAN_SCALE, detail, shows);
  const standing = organizationStanding(model, view);
  let lowMm = Infinity;
  let highMm = -Infinity;
  const take = (q: Vec2) => {
    lowMm = Math.min(q.y, lowMm);
    highMm = Math.max(q.y, highMm);
  };
  const min = { x: 0, y: -Infinity };
  const max = { x: cutLen, y: Infinity };
  const line = (a: Vec2, b: Vec2) => {
    const clipped = clipSegment(a, b, min, max);
    if (clipped) clipped.forEach(take);
  };
  const xy = (q: ProjPoint) => ({ x: q.u, y: q.v });
  const measure = (body: ProjectedSolid) => {
    for (const edge of body.edges) line(xy(edge.a), xy(edge.b));
    for (const edge of body.centerline) line(xy(edge.a), xy(edge.b));
    for (const ring of [...body.cuts, ...body.cutOutlines]) {
      ring.forEach((a, i) => line(xy(a), xy(ring[(i + 1) % ring.length] ?? a)));
    }
  };
  for (const el of levelElements(model, view)) {
    const reaches = reachesPlanBox(model, el, reach);
    // Like drawSection, allow the class's graphics to cross the cut even when
    // the owning element is outside it.
    const extra = el.kind === "slab" || el.kind === "ceiling" ? null : classGraphics(el)?.sectionGraphics;
    if (!reaches && !extra) continue;
    const appearance = elementLook(model, view, el);
    if (!appearance.visible || !shown(el).visible) continue;
    const floorMm = ownFloor(model, el, floor);
    if (el.kind === "slab") {
      for (const poly of slabSectionCuts(el, cut, floorMm)) poly.forEach(take);
      continue;
    }
    if (el.kind === "ceiling") {
      const seen = ceilingInSection(model, view, el, floorMm);
      for (const { a, b } of seen.lines) line(a, b);
      seen.bodies.forEach(measure);
      continue;
    }
    const added = extra?.(el, context(floorMm));
    if (added) for (const { graphic } of added) for (const [a, b] of graphicSegments(graphic)) line(a, b);
    if (!reaches) continue;
    const items = graphics(el, floorMm);
    if (items) {
      for (const { graphic } of items) for (const [a, b] of graphicSegments(graphic)) line(a, b);
      continue;
    }
    const solid = elementSolid(model, el, floorMm, "display", standing, appearance.detailLevel ?? detail);
    if (!solid) continue;
    // Skip projection when the body is already inside the measured heights.
    const range = solidHeightRange(solid);
    if (range && range[0] >= lowMm && range[1] <= highMm) continue;
    measure(projectSolid(solid, projector));
  }
  return Number.isFinite(lowMm) ? { lowMm, highMm } : null;
}
