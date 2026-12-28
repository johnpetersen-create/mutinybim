import { gridArcLineCrossings, gridArcOf } from "../datums/grid-curve";
import { elementViewCategory } from "../categories/element";
import { ceilingForm, storedCeilingThicknessMm } from "../ceilings/read";
import type { Ceiling } from "../ceilings/types";
import { seenCut, type CutLine } from "../section-cut";
import { add, distance, perp, scale, segmentSpansInOutline, sub, tiltedZ, unit } from "../geometry";
import { kindRowOf } from "../kinds/rows";
import { unitSystemOf } from "../display-units";
import { activeClassRegistry } from "../registry";
import { classGraphicsRowOf } from "../registry/class-plan-graphics-point";
import type { SectionGraphicsContext } from "../registry/kind-row-faces";
import { modelLevels } from "../levels";
import { readSlabEdgeThickenings } from "../placement/slab-edge-thickening";
import { slabTop } from "../placement/slab-top";
import { nextStoryLevel } from "../routing/levels-across";
import { structureAboveAt } from "../surfaces/surfaces-at";
import type { BimElement, ModelState, Vec2, ViewElement } from "../types";
import { ceilingBody, SOFFIT_SKIRT_MM, soffitSkirtBody, type LayerBody } from "./layer-bodies";
import { atDrawingScale, projectSolid, sectionProjector, type ProjectedSolid } from "./projection";
import { layerSolid } from "./solids";

/** The cut in drawing order and the strip it sees. Fitting and drawing use the same axes, reach and add-on graphics. */
export function sectionFrame(stored: CutLine, marginMm: number, model: ModelState, viewScale: number, detail: SectionGraphicsContext["detail"]) {
  const cut = seenCut(stored);
  const axis = unit(sub(cut.end, cut.start));
  const look = scale(perp(axis), cut.direction);
  const far = scale(look, cut.depthMm);
  const strip = [cut.start, cut.end, add(cut.start, far), add(cut.end, far)];
  const reach = {
    minX: Math.min(...strip.map(q => q.x)) - marginMm,
    minY: Math.min(...strip.map(q => q.y)) - marginMm,
    maxX: Math.max(...strip.map(q => q.x)) + marginMm,
    maxY: Math.max(...strip.map(q => q.y)) + marginMm,
  };
  const projector = atDrawingScale(sectionProjector(cut.start, cut.end, cut.direction, cut.depthMm), viewScale, detail);
  const elements = model.elements;
  const unitSystem = unitSystemOf(model);
  const registry = activeClassRegistry();
  const context = (floorMm: number): SectionGraphicsContext => ({
    elements, scale: viewScale, detail, floorMm, cutStart: cut.start, axis, look, depthMm: cut.depthMm, unitSystem,
  });
  // A class adds to the body. A kind can replace it, or return null to project
  // the solid. Fitting and drawing must use the same frame for both.
  const classGraphics = (el: BimElement) => classGraphicsRowOf(el, elements, registry);
  const graphics = (el: BimElement, floorMm: number) => kindRowOf(el.kind)?.sectionGraphics?.(el, context(floorMm));
  return { cut, axis, reach, projector, classGraphics, context, graphics, cutLen: distance(cut.start, cut.end) };
}

/**
 * A flat four-corner cloud hosted in a room, with no thickness of its own: a
 * finish at a height (`building.reviewHostedFinish`). A section draws it as one
 * line where it crosses it, and never makes up a thickness or a face for it.
 */
function isFinishPlane(el: Ceiling): boolean {
  return Boolean(el.spaceId) && el.form === "cloud" && !el.slope && !el.holes?.length && el.outline.length === 4 && storedCeilingThicknessMm(el) === null;
}

/** Where a section crosses the inside of a finish with no thickness: its lines, in the cut's distance/elevation frame. None once its room is gone or on another level. */
function finishCuts(model: ModelState, view: Pick<ViewElement, "viewType" | "props">, el: Ceiling, cut: CutLine): { a: Vec2; b: Vec2 }[] {
  const level = model.elements[el.levelId];
  const host = el.spaceId ? model.elements[el.spaceId] : undefined;
  if (view.viewType !== "section" || level?.kind !== "level" || host?.kind !== "space" || host.levelId !== el.levelId) return [];
  const look = scale(perp(unit(sub(cut.end, cut.start))), cut.direction);
  const sides = el.outline.map((q) => (q.x - cut.start.x) * look.x + (q.y - cut.start.y) * look.y);
  if (!sides.some((s) => s < -1e-6) || !sides.some((s) => s > 1e-6)) return [];
  const y = level.elevationMm + el.heightMm;
  return segmentSpansInOutline(el.outline, cut.start, cut.end).map(([s0, s1]) => ({ a: { x: s0, y }, b: { x: s1, y } }));
}

/** What a section or elevation shows of a ceiling; empty when it shows nothing. */
export interface CeilingInSection {
  /** A finish with no thickness, where the cut crosses it. */
  readonly lines: readonly { readonly a: Vec2; readonly b: Vec2 }[];
  /** Everything else: its board, and a soffit's skirt, cut and seen beyond the cut like any other body. */
  readonly bodies: readonly ProjectedSolid[];
}

/**
 * A ceiling in a section or elevation, for drawing, picking and crop alike.
 * The board is the body 3D views and the mesh export have (`ceilingBody`). A
 * soffit's skirt runs up to the structure over its middle, else to the next
 * storey; with neither, it has none.
 */
export function ceilingInSection(model: ModelState, view: Pick<ViewElement, "viewType" | "props">, el: Ceiling, floorMm: number): CeilingInSection {
  const stored = view.props?.section;
  if (!stored) return { lines: [], bodies: [] };
  const cut = seenCut(stored);
  const projector = sectionProjector(cut.start, cut.end, cut.direction, cut.depthMm);
  // Wholly in front of the cut or past the view depth: skipped before its body is built (a skirt stands half its thickness outside the outline).
  const nears = el.outline.map((q) => projector.project({ ...q, z: 0 }).near);
  if (nears.every((n) => n > SOFFIT_SKIRT_MM) || nears.every((n) => n < projector.nearMin - SOFFIT_SKIRT_MM)) return { lines: [], bodies: [] };
  if (isFinishPlane(el)) return { lines: finishCuts(model, view, el, cut), bodies: [] };
  const level = model.elements[el.levelId];
  const body = ceilingBody(el, level?.kind === "level" ? level.elevationMm : floorMm);
  if (!body) return { lines: [], bodies: [] };
  const category = elementViewCategory(model.elements, el);
  const bodies: ProjectedSolid[] = [];
  for (const part of [body, soffitSkirt(model, el, body)]) {
    const solid = part && layerSolid(el.id, part);
    if (!solid) continue;
    const seen = projectSolid({ ...solid, category }, projector);
    if (seen.faces.length > 0 || seen.edges.length > 0 || seen.cuts.length > 0 || seen.cutFills.length > 0) bodies.push(seen);
  }
  return { lines: [], bodies };
}

function soffitSkirt(model: ModelState, el: Ceiling, body: LayerBody): LayerBody | null {
  if (ceilingForm(el) !== "soffit") return null;
  const n = el.outline.length;
  const middle = el.outline.reduce((s, q) => ({ x: s.x + q.x / n, y: s.y + q.y / n }), { x: 0, y: 0 });
  const top = structureAboveAt(model, middle, body.z0)?.elevationMm ?? nextStoryLevel(modelLevels(model), body.z0)?.elevationMm;
  return top === undefined ? null : soffitSkirtBody(el, body, top);
}

/** Section fills of the floor and its thickened edges, in the cut's distance/elevation frame. */
export function slabSectionCuts(el: Extract<BimElement, { kind: "slab" }>, stored: CutLine, slabFloor: number): Vec2[][] {
  const cut = seenCut(stored);
  const axis = unit(sub(cut.end, cut.start));
  const polygons: Vec2[][] = [];
  // A sloped floor (a ramp) cuts as a sloped band: its top is read from the one plane at each end of the cut.
  const plane = slabTop(el);
  const topAt = (s: number): number => slabFloor + tiltedZ(plane.topMm, plane.tilt, add(cut.start, scale(axis, s)));
  const holes = el.placement?.kind === "area" ? el.placement.holes : undefined;
  for (const [s0, s1] of segmentSpansInOutline(el.outline, cut.start, cut.end, holes)) {
    const t0 = topAt(s0);
    const t1 = topAt(s1);
    polygons.push([{ x: s0, y: t0 - el.thickness }, { x: s1, y: t1 - el.thickness }, { x: s1, y: t1 }, { x: s0, y: t0 }]);
  }
  // Its turned-down edges cut below its underside: where the line crosses a band, a plumb-deep block (a taper narrows toward its bottom).
  for (const r of readSlabEdgeThickenings(el).resolved) {
    const tops = segmentSpansInOutline(r.topPlan, cut.start, cut.end);
    const bottoms = segmentSpansInOutline(r.bottomPlan, cut.start, cut.end);
    tops.forEach(([s0, s1], k) => {
      const [c0, c1] = (bottoms.length === tops.length ? bottoms[k] : undefined) ?? [s0, s1];
      const under = (s: number) => topAt(s) - el.thickness;
      polygons.push([{ x: s0, y: under(s0) }, { x: s1, y: under(s1) }, { x: c1, y: under(c1) - r.thickening.depthMm }, { x: c0, y: under(c0) - r.thickening.depthMm }]);
    });
  }
  return polygons;
}

/** Where segment c→d crosses a→b, as a fraction along a→b, or null. */
export function crossing(a: Vec2, b: Vec2, c: Vec2, d: Vec2): number | null {
  const r = sub(b, a);
  const s = sub(d, c);
  const denom = r.x * s.y - r.y * s.x;
  if (Math.abs(denom) < 1e-9) return null;
  const ac = sub(c, a);
  const t = (ac.x * s.y - ac.y * s.x) / denom;
  const u = (ac.x * r.y - ac.y * r.x) / denom;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}

/** Positions on the finite cut using the same margin as the grid bubbles on paper. */
export function sectionGridOffsets(grid: Extract<BimElement, { kind: "grid" }>, start: Vec2, end: Vec2, length: number, min: number, max: number): number[] {
  const arc = gridArcOf(grid);
  const straight = arc ? null : crossing(start, end, grid.start, grid.end);
  // A curved datum can cross the section twice.
  const fractions = arc ? gridArcLineCrossings(arc, start, end).map(({ s }) => s) : straight === null ? [] : [straight];
  return fractions.filter(t => t >= 0 && t <= 1).map(t => t * length).filter(x => x >= min - 500 && x <= max + 500);
}
