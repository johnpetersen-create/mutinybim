import { drawingCaps, withDrawingCapitals } from "./drawing-caps";
import type { StackedRunLayout } from "../drawing/stacked-runs";
import { viewSpotElevationOffsetMm } from "../layout/view-graphics-point";
import { graphicsProfileOf, type GraphicsElevationMark, type GraphicsSymbols } from "../drawing/graphics-profile";
import { elementsOfKind } from "../store";
import { segmentSpansInOutline } from "../geometry";
import { modelLevels, viewModelLevel } from "../levels";
import { z } from "zod";
import { paperTextWidth, readableAngleDeg } from "./text-layout";
import { inlineCenters, inlineCount, inlineGapMm, type InlineCenters } from "./inline-codes";
export { paperTextWidth, readableAngleDeg } from "./text-layout";
import { sizeLabel } from "../routing/rules";
import { segmentAxisLengthMm, segmentAxisMidpoint } from "../routing/geometry";
import { pipeMaterialOf, pipeMaterialShortCode } from "../routing/pipe/material-rows";
import { systemLineCode } from "../routing/service-line-code";
import { insulatedSizeLabel, insulationLabel } from "../routing/run-insulation";
import { detailsLinkedToElement, formatSeeDetailRef, linkedDetailRefForView, type LinkedDetailRef } from "../drawing/detail-staleness";
import { sectionProjector } from "../drawing/projection";
import { modelToShared, siteOf, formatSharedFt } from "../site";
import { lengthLabelText } from "../length-label";
import type { DrawingItem } from "../documents";
import { drawingItemAnchor } from "./drawing-item-anchor";
import { addSource } from "../drawing/primitive-source";
import type { DimensionSpan, Primitive } from "../drawing/sheet";
import { gridArcOf, gridCurveMiddle } from "../datums/grid-curve";
import type { BimElement, ModelSettings, ModelState, Vec2, ViewElement } from "../types";
import { DEFAULT_UNIT_SYSTEM, elevationText, paperLengthText, quantityText, roundedMark, unitSystemOf, type UnitSystem } from "../display-units";
import { isPlaced } from "../placement/types";
import { querySurfaceElevation } from "../placement/terrain-query";
import { organizationOf, resolveTextStyle, type TagLeaderEnd, type TagStyleBox, type TagStyleCategory, type TagStyleUnits } from "../organization/model";
import { fieldProviderRegistry } from "../fields/providers";
import { directClassesOf } from "../registry/recognition";
import { fieldPaths, fieldText, isListedFieldPath, isRelationshipField, isResolvableFieldPath } from "../fields/resolver";
import { fillTemplate, parseFieldTemplate, type TemplateFieldSpan, type TemplatePart } from "../fields/template";
import { drawnTarget, landsOnBody } from "./drawn-target";
import { elbowLeaderPath, elbowLeaderSegments } from "./elbow-leader";
import { kindFieldValue } from "../kinds";
import { openingBottomOffsetMm } from "../hosting/voids";
import { localBounds, paramNamed, partToWorld } from "../parts";
import { placedGeometry } from "../part-placed";
import { drawingHull, outlineRim } from "../view-mapping/outline";
import { addOnAnnotationPoint, addOnRun, addOnTagCategory, addOnTagText, isAddOnRecord } from "./addon-kinds";
import { keepFallbackLine, tagFieldAliases } from "./tag-types";
import { memberCategoryOf } from "./members";
import { outlineAreaMm2, spaceAreaM2, spaceOutlines } from "../spaces/space-geometry";
import { designOccupants } from "../spaces/space-use";
import { ceilingHeightAtPoint, ceilingHeightText } from "../ceilings/read";
import { columnVerticalSpan } from "../placement/top-tie";
import { wallSpan } from "../placement/wall-span";
import { partTagOutline, type PlanOutline } from "../drawing/part-outline";
import { verticalRunDirection } from "../routing/run-direction";
import { parseLinkedElementKey } from "../reference-geometry/index-geometry";
import { areaFloorMm, ownLevel, planPointHeightMm } from "./plan-point-height";
import { linkedAnchorInSection, linkedAnchorItem, linkedAnchorPoint, linkedHeightMm, missingLinkedAnchorWords } from "../reference-geometry/linked-anchors";
import { ELEMENT_ID_MAX_LENGTH } from "../ids";
import { cropIsOn, GRID_MARGIN_MM, viewCrop } from "../view-extents";
import { seenCut } from "../section-cut";
import { AXES_3D, anchor3dInView, anchor3dPointSchema, anchor3dSchema, dimension3d, tagTargetInView3d, type Anchor3d, type Axis3d } from "./view3d-anchors";

/**
 * Associative annotation: dimensions, tags and leaders that live in a view (or
 * on a sheet) as drawing items and resolve their references to the model every
 * time the drawing is built. Nothing here changes the model, and nothing is
 * stored that the model can make stale: a dimension's value and a tag's words
 * are worked out at draw time. Everything that prints is in paper millimetres
 * (annotation scale), so text and symbols are the same size at any view scale.
 *
 * Placement is deterministic and greedy (internal design note):
 * a fixed list of candidate positions, first one that collides with nothing.
 */

// ── Specs (stored on drawing items) ──────────────────────────────────────────

/**
 * `edge_minx`, `edge_maxx`, `edge_miny`, `edge_maxy`: the middle of one side of a point-placed element's plan box
 * (a footing, a pedestal, a column), in the element's own turned axes. A dimension to one follows the footing when it
 * moves, resizes or turns. Elements with no plan box (and lines) have none and read as orphaned.
 */
export const BOX_EDGE_ANCHORS = ["edge_minx", "edge_maxx", "edge_miny", "edge_maxy"] as const;
export const ANCHORS = ["start", "end", "mid", "center", "insertion", "edge_left", "edge_right", ...BOX_EDGE_ANCHORS] as const;
export type AnchorName = (typeof ANCHORS)[number];

/** A point on an element (or on another drawing item in the same view), resolved at draw time. */
export interface AnchorRef {
  readonly elementId: string;
  readonly anchor: AnchorName;
  /** Drawing items: which of its points (default 0). */
  readonly index?: number;
}

export const DIMENSION_KINDS = ["linear", "aligned", "angular", "radial", "diameter", "arc_length", "spot_elevation", "spot_coordinate"] as const;
export type DimensionKind = (typeof DIMENSION_KINDS)[number];

export const DIMENSION_UNITS = ["ft_in", "ft", "in", "mm", "m"] as const;
export const TERMINATORS = ["tick", "arrow", "dot"] as const;

export interface DimensionStyle {
  readonly units: (typeof DIMENSION_UNITS)[number];
  /** Round to this many feet (ft), inches (ft_in, in) or millimetres (mm, m). */
  readonly roundTo: number;
  readonly terminator: (typeof TERMINATORS)[number];
  /** Cap height of the value, paper mm. */
  readonly textSizeMm: number;
  /** Print in `units` on a model of either system: a shop drawing in millimetres in a feet-and-inches model. Absent: units from the other system read as their pair. */
  readonly fixedUnits?: boolean;
}

export const DEFAULT_DIMENSION_STYLE: DimensionStyle = { units: "ft_in", roundTo: 0.125, terminator: "tick", textSizeMm: 2.4 };

/** The default a metric model's dimensions start from: whole millimetres. */
const METRIC_DIMENSION_STYLE: DimensionStyle = { ...DEFAULT_DIMENSION_STYLE, units: "mm", roundTo: 1 };

/**
 * How far a dimension's text is moved by hand from where it prints by itself, paper mm, so it keeps its place at any
 * view scale and follows the dimension when what it measures moves.
 */
export interface DimTextMove {
  /** Along the dimension line: right, or up for a vertical one. */
  readonly along?: number;
  /** Away from the dimension line, on the side the text already sits. Negative crosses the line. */
  readonly off?: number;
}

export interface DimSpec {
  readonly kind: DimensionKind;
  /** Linear only. Measure along the view’s x or y axis, which turns with the view on paper. */
  readonly direction?: "horizontal" | "vertical";
  /** Several points: one string of dimensions end to end, or each from the first. */
  readonly chain?: "continuous" | "baseline";
  /** Per stored point, the reference it follows (null: a free point). */
  readonly refs?: readonly (AnchorRef | null)[];
  /** Paper mm from the first point. Linear: positive goes down for horizontal, left for vertical. Angular: arc radius. */
  readonly offsetMm: number;
  readonly textOverride?: string;
  readonly prefix?: string;
  readonly suffix?: string;
  readonly style?: Partial<DimensionStyle>;
  /**
   * On a locked 3D view: the two model points measured between
   * (`view3d-anchors.ts`). The dimension prints their true distance in the
   * model, never the foreshortened length on paper; its stored points are only
   * where the two last drew.
   */
  readonly anchors3d?: readonly Anchor3d[];
  /** With `anchors3d`: measure only along this model axis (east, north or up) instead of the straight distance. */
  readonly axis3d?: Axis3d;
  /** Text moved by hand, one entry per printed measurement in the order they read (null: that one stays where it prints by itself). A spot's text moves with its second point instead. */
  readonly textMoves?: readonly (DimTextMove | null)[];
  /** An opaque (paper-white) background under the text, hiding the linework behind it. Absent: see-through. */
  readonly mask?: boolean;
}

export const TAG_TEMPLATES = ["auto", "duct_size", "duct_size_insulation", "pipe_size", "pipe_size_insulation", "mark", "air_terminal", "equipment", "fixture", "fields", "gas_pipe", "name_number"] as const;
export type TagTemplate = (typeof TAG_TEMPLATES)[number];


/** Older peers cannot store a free leader tip on a tag or diagram label. */
export const FREE_LEADER_END_FEATURE = "annotation:free_leader_end";

export interface TagSpec {
  readonly elementId: string;
  readonly template: TagTemplate;
  /** template "fields": parameter names, one per line. */
  readonly fields?: readonly string[];
  readonly leader: boolean;
  /** This tag draws (true) or leaves off (false) its leader whatever its style says. Absent: the style decides, else `leader`. */
  readonly leaderOverride?: boolean;
  /** An opaque (paper-white) background under the head, hiding the linework behind its words. Absent: see-through. */
  readonly mask?: boolean;
  readonly textSizeMm?: number;
  /** A named tag style: its lines, text size, leader and box replace the fields above, so editing the style changes every tag that names it. */
  readonly styleId?: string;
  /**
   * The leader's bend (U9): a point in the view frame, like the head, placed by
   * hand; or "auto" for a short level shoulder off the tag, then one bend to
   * the element. Absent: a straight leader, as tags drew before.
   */
  readonly elbow?: Vec2 | "auto";
  /** Explicit normalized parameter (0..1) along a linear host segment where the leader dot attaches. */
  readonly anchorT?: number;
  /** Explicit leader attachment point (view-model mm), snapped onto the host's outer edge: a part's symbol, or an opening in a section or elevation. */
  readonly anchorPoint?: Vec2;
  /** Fixed tip in the head's view frame (mm). Keeps the host and its attachment settings for reset. */
  readonly freeEnd?: Vec2;
  /** When true, appends "SEE DETAIL <num>/<sheet>" from the host's linked detail view and enables click-to-open. */
  readonly showDetailRef?: boolean;
  /** Optional explicit linked detail view id when the host links to more than one detail view. */
  readonly detailViewId?: string;
  /**
   * On a locked 3D view: where on the element the leader lands, as fractions
   * of its body box (`view3d-anchors.ts`). Absent: the edge of the drawn body
   * facing the tag.
   */
  readonly anchor3d?: { readonly x: number; readonly y: number; readonly z: number };
}

export const LEADER_ARROWS = ["arrow", "filled_arrow", "dot", "filled_dot", "tick", "none"] as const;

const vec2 = z.object({ x: z.number().finite(), y: z.number().finite() });
export const anchorRefSchema = z.object({ elementId: z.string().min(1).max(ELEMENT_ID_MAX_LENGTH), anchor: z.enum(ANCHORS), index: z.number().int().min(0).max(49).optional() }).strict();
export const dimensionStyleSchema = z
  .object({ units: z.enum(DIMENSION_UNITS), roundTo: z.number().positive().max(1000), terminator: z.enum(TERMINATORS), textSizeMm: z.number().min(1.5).max(10), fixedUnits: z.boolean() })
  .partial()
  .strict();
export const DIMENSION_MAX_OFFSET_MM = 200;
const DIMENSION_MAX_POINTS = 50;

export function dimensionChainLimitProblem(count: number): string | null {
  return count > DIMENSION_MAX_POINTS
    ? `A chain takes at most ${DIMENSION_MAX_POINTS} points; it has ${count}. Split it into strings of ${DIMENSION_MAX_POINTS} or fewer.`
    : null;
}

const dimTextMoveMm = z.number().finite().min(-DIMENSION_MAX_OFFSET_MM).max(DIMENSION_MAX_OFFSET_MM).optional();
const dimTextMoveSchema = z.object({ along: dimTextMoveMm, off: dimTextMoveMm }).strict();

export const dimSpecSchema = z
  .object({
    kind: z.enum(DIMENSION_KINDS),
    direction: z.enum(["horizontal", "vertical"]).optional(),
    chain: z.enum(["continuous", "baseline"]).optional(),
    refs: z.array(anchorRefSchema.nullable()).max(DIMENSION_MAX_POINTS).readonly().optional(),
    offsetMm: z.number().finite().min(-DIMENSION_MAX_OFFSET_MM).max(DIMENSION_MAX_OFFSET_MM),
    textOverride: z.string().trim().min(1).max(80).optional(),
    prefix: z.string().max(20).optional(),
    suffix: z.string().max(20).optional(),
    style: dimensionStyleSchema.optional(),
    anchors3d: z.array(anchor3dSchema).length(2).readonly().optional(),
    axis3d: z.enum(AXES_3D).optional(),
    textMoves: z.array(dimTextMoveSchema.nullable()).max(DIMENSION_MAX_POINTS - 1).readonly().optional(),
    mask: z.boolean().optional(),
  })
  .strict();

/** Whether a dimension uses what only `DIMENSION_TEXT_FEATURE` peers store. */
export function dimSpecNeedsTextPeers(spec: DimSpec): boolean {
  return spec.mask !== undefined || spec.textMoves !== undefined;
}

/** Why a dimension on this many points can't take the text moves it stores, or null. */
export function dimTextMovesProblem(spec: DimSpec, points: number): string | null {
  const moves = spec.textMoves?.length ?? 0;
  if (moves === 0) return null;
  if (spec.kind === "spot_elevation" || spec.kind === "spot_coordinate") return "A spot dimension's text sits at its second point: move that point instead.";
  const texts = spec.chain ? points - 1 : 1;
  return moves > texts ? `This dimension prints ${texts} measurement${texts === 1 ? "" : "s"}, so it can't place ${moves} texts.` : null;
}
export const tagSpecSchema = z
  .object({
    elementId: z.string().min(1).max(ELEMENT_ID_MAX_LENGTH),
    template: z.enum(TAG_TEMPLATES),
    fields: z.array(z.string().min(1).max(60)).max(6).readonly().optional(),
    leader: z.boolean(),
    leaderOverride: z.boolean().optional(),
    mask: z.boolean().optional(),
    textSizeMm: z.number().min(1.5).max(10).optional(),
    styleId: z.string().min(1).max(ELEMENT_ID_MAX_LENGTH).optional(),
    elbow: z.union([z.literal("auto"), vec2]).optional(),
    anchorT: z.number().finite().min(0).max(1).optional(),
    anchorPoint: vec2.optional(),
    freeEnd: vec2.optional(),
    showDetailRef: z.boolean().optional(),
    detailViewId: z.string().min(1).max(ELEMENT_ID_MAX_LENGTH).optional(),
    anchor3d: anchor3dPointSchema.optional(),
  })
  .strict();

/** Whether a tag spec uses what only `TAGS_MASK_LEADER_FEATURE` peers store. */
export function tagSpecNeedsMaskLeaderPeers(spec: TagSpec): boolean {
  return spec.mask !== undefined || spec.leaderOverride !== undefined || spec.template === "name_number";
}
export const leaderSchema = z.object({ to: vec2, elbow: vec2.optional(), arrow: z.enum(LEADER_ARROWS).optional() }).strict();

/** Fixed angular dimensions have one vertex and two distinct rays. Opposite rays measure 180 degrees. */
export function angularDimensionProblem(spec: Pick<DimSpec, "direction" | "chain">, points: readonly Vec2[]): string | null {
  const [vertex, a, b] = points;
  if (points.length !== 3 || !vertex || !a || !b) return "an angular dimension takes `points: [vertex, onFirstArm, onSecondArm]`.";
  if (spec.chain !== undefined || spec.direction !== undefined) return "an angular dimension has no `chain` or `direction`.";
  const first = sub(a, vertex), second = sub(b, vertex);
  const la = len(first), lb = len(second);
  if (!(la > 1e-6) || !(lb > 1e-6)) return "each arm point of an angular dimension must be away from the vertex.";
  const cross = first.x * second.y - first.y * second.x;
  const dot = first.x * second.x + first.y * second.y;
  if (Math.abs(cross) <= 1e-9 * la * lb && dot > 0) return "the two arms of an angular dimension point the same way, so there is no angle to show.";
  return null;
}

/** How many stored points each dimension kind takes: [min, max]. */
export function dimensionPointRange(spec: Pick<DimSpec, "kind" | "chain">): [number, number] {
  switch (spec.kind) {
    case "linear":
    case "aligned":
      return spec.chain ? [2, DIMENSION_MAX_POINTS] : [2, 2];
    case "angular":
    case "arc_length":
      return [3, 3];
    case "radial":
    case "diameter":
      return [2, 2];
    case "spot_elevation":
    case "spot_coordinate":
      return [2, 2];
  }
}

// ── Resolving references ─────────────────────────────────────────────────────

interface Point3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** The record carries no height, so `z` is `UNELEVATED_Z_MM`. A real height can be the same number. */
  readonly assumedZ?: true;
}

/** Height assumed for records that carry no elevation of their own (columns, an add-on's older runs and units). */
const UNELEVATED_Z_MM = 2743.2;

function planWidthOf(el: BimElement): number {
  if (el.kind === "run_segment") {
    const s = el.size;
    if (s.shape === "rect" || s.shape === "oval") return s.width;
    if (s.shape === "round") return s.diameter;
    if (s.shape === "pipe") return s.nominalMm;
    return s.tradeSizeMm;
  }
  const run = addOnRun(el);
  if (run) return run.widthMm;
  if (el.kind === "wall") return el.thickness;
  return 0;
}

function levelZ(model: Pick<ModelState, "elements">, levelId: string): number {
  const level = model.elements[levelId];
  return level?.kind === "level" ? level.elevationMm : 0;
}

/** An element's centreline by its two ends. Wall height is resolved at the anchor, since a base need not be straight. An arc grid line's run off it: `modelAnchor` puts its middle on the arc. */
function lineOf(model: Pick<ModelState, "elements">, el: BimElement): [Point3, Point3] | null {
  switch (el.kind) {
    case "run_segment": {
      // A route stores both endpoints relative to its own level, even on a sloped leg.
      const datum = levelZ(model, el.levelId);
      return [{ ...el.start, z: datum + el.start.z }, { ...el.end, z: datum + el.end.z }];
    }
    case "wall":
    case "grid":
      return [
        { ...el.start, z: 0 },
        { ...el.end, z: 0 },
      ];
    case "beam": {
      const p = el.placement?.kind === "line" ? el.placement : null;
      const lvlZ = p ? levelZ(model, p.levelId) : (viewModelLevel(model, el.partition?.level)?.elevationMm ?? 0);
      return [
        { ...el.start, z: lvlZ + (p?.startOffsetMm ?? 0) },
        { ...el.end, z: lvlZ + (p?.endOffsetMm ?? 0) },
      ];
    }
    default: {
      void model;
      const run = addOnRun(el);
      return run ? [{ ...run.start, z: UNELEVATED_Z_MM, assumedZ: true }, { ...run.end, z: UNELEVATED_Z_MM, assumedZ: true }] : null;
    }
  }
}

/** A closed outline's area centroid (its box centre when it has no area). */
export function outlineCentroid(outline: readonly Vec2[]): Vec2 | null {
  if (outline.length === 0) return null;
  let a = 0;
  let cx = 0;
  let cy = 0;
  outline.forEach((p, i) => {
    const q = outline[(i + 1) % outline.length] ?? p;
    const cross = p.x * q.y - q.x * p.y;
    a += cross;
    cx += (p.x + q.x) * cross;
    cy += (p.y + q.y) * cross;
  });
  if (Math.abs(a) > 1e-6) return { x: cx / (3 * a), y: cy / (3 * a) };
  const xs = outline.map((p) => p.x);
  const ys = outline.map((p) => p.y);
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
}

/** The outline a room or space tag sits in: the room's, or a space's largest. */
function floorOutlineOf(model: Pick<ModelState, "elements">, el: BimElement): readonly Vec2[] | null {
  if (el.kind === "room") return el.outline;
  if (el.kind !== "space") return null;
  let best: readonly Vec2[] | null = null;
  let bestArea = -1;
  for (const outline of spaceOutlines(model.elements, el)) {
    const area = outlineAreaMm2(outline);
    if (area > bestArea) {
      best = outline;
      bestArea = area;
    }
  }
  return best;
}

/** Vertical `[z0, z1]` span (mm) of a room or space: its floor elevation up to its ceiling height or the next level above. */
function areaElevationSpan(model: Pick<ModelState, "elements">, el: BimElement): { readonly z0: number; readonly z1: number } | null {
  if (el.kind !== "room" && el.kind !== "space") return null;
  let z0 = 0;
  if (el.kind === "space" && el.levelId) {
    z0 = levelZ(model, el.levelId);
  } else {
    const lvl = viewModelLevel(model, el.partition?.level);
    z0 = lvl ? lvl.elevationMm : 0;
  }
  const statedHeight = el.kind === "space" && typeof el.ceilingHeightMm === "number" && el.ceilingHeightMm > 0 ? el.ceilingHeightMm : null;
  if (statedHeight !== null) return { z0, z1: z0 + statedHeight };
  let nextZ: number | null = null;
  for (const lvl of modelLevels(model)) {
    if (lvl.elevationMm > z0 + 100 && (nextZ === null || lvl.elevationMm < nextZ)) nextZ = lvl.elevationMm;
  }
  return { z0, z1: nextZ ?? z0 + 3000 };
}

/**
 * 2D outlines of a room or space in `view`'s own drawing coordinates:
 * - Floor plans & RCPs: its 2D floor polygon(s) in plan mm.
 * - Building sections: exact sliced room rectangles `(u0..u1, z0..z1)` where the section cut passes through the room.
 * - Elevations: projected room rectangles within the view depth `0..depthMm`.
 */
export function hostAreaOutlinesInView(
  model: Pick<ModelState, "elements">,
  view: ViewElement | null | undefined,
  el: BimElement,
): ReadonlyArray<readonly Vec2[]> {
  if (el.kind !== "room" && el.kind !== "space") return [];
  const floorPolys: ReadonlyArray<readonly Vec2[]> = el.kind === "room" ? (el.outline.length >= 3 ? [el.outline] : []) : spaceOutlines(model.elements, el).filter((o) => o.length >= 3);
  if (floorPolys.length === 0) return [];
  const stored = view?.props?.section;
  if (!view || (view.viewType !== "section" && view.viewType !== "elevation") || !stored) return floorPolys;
  const cut = seenCut(stored);
  const span = areaElevationSpan(model, el);
  if (!span) return [];
  const out: Vec2[][] = [];
  for (const poly of floorPolys) {
    const slices = segmentSpansInOutline(poly, cut.start, cut.end).filter(([u0, u1]) => u1 - u0 > 50);
    for (const [u0, u1] of slices) {
      out.push([
        { x: u0, y: span.z0 },
        { x: u1, y: span.z0 },
        { x: u1, y: span.z1 },
        { x: u0, y: span.z1 },
      ]);
    }
    if (slices.length === 0 && view.viewType === "elevation") {
      const dx = cut.end.x - cut.start.x;
      const dy = cut.end.y - cut.start.y;
      const cutLen = Math.hypot(dx, dy);
      if (cutLen < 1e-3) continue;
      const ux = dx / cutLen;
      const uy = dy / cutLen;
      const lx = -uy * cut.direction;
      const ly = ux * cut.direction;
      let minU = Infinity;
      let maxU = -Infinity;
      let minD = Infinity;
      let maxD = -Infinity;
      for (const q of poly) {
        const u = (q.x - cut.start.x) * ux + (q.y - cut.start.y) * uy;
        const d = (q.x - cut.start.x) * lx + (q.y - cut.start.y) * ly;
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (d < minD) minD = d;
        if (d > maxD) maxD = d;
      }
      if (maxD >= -50 && minD <= cut.depthMm + 50) {
        const u0 = Math.max(0, minU);
        const u1 = Math.min(cutLen, maxU);
        if (u1 - u0 > 50) {
          out.push([
            { x: u0, y: span.z0 },
            { x: u1, y: span.z0 },
            { x: u1, y: span.z1 },
            { x: u0, y: span.z1 },
          ]);
        }
      }
    }
  }
  return out;
}

function pointInPoly(pt: Vec2, poly: readonly Vec2[]): boolean {
  let inside = false;
  let b = poly[poly.length - 1];
  if (b === undefined) return false;
  for (const a of poly) {
    const crosses = (a.y > pt.y) !== (b.y > pt.y) && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x;
    if (crosses) inside = !inside;
    b = a;
  }
  return inside;
}

/** True when `pt` lies inside the room or space's area in `view` (plan polygon or section cut rectangle); null when not an area host. */
export function isPointInsideHostArea(model: Pick<ModelState, "elements">, elementId: string, pt: Vec2, view?: ViewElement | null): boolean | null {
  const el = model.elements[elementId];
  if (!el || ("deleted" in el && el.deleted)) return null;
  if (el.kind !== "room" && el.kind !== "space") return null;
  const polys = hostAreaOutlinesInView(model, view, el);
  if (polys.length === 0) return false;
  return polys.some((poly) => poly.length >= 3 && pointInPoly(pt, poly));
}

/** An element's insertion point (3D), when it is placed at one. */
function pointOf(model: Pick<ModelState, "elements">, el: BimElement): Point3 | null {
  switch (el.kind) {
    case "part":
      if (!isPlaced(el)) return null;
      return { ...el.position, z: levelZ(model, el.levelId) + el.offsetMm };
    case "column": {
      const fallback = viewModelLevel(model, el.partition?.level)?.elevationMm ?? 0;
      const span = columnVerticalSpan(model.elements, el, fallback);
      return { ...el.position, z: (span.baseZMm + span.topZMm) / 2 };
    }
    case "component": {
      const lvlZ = el.placement?.kind === "point" ? levelZ(model, el.placement.levelId) : (viewModelLevel(model, el.partition?.level)?.elevationMm ?? 0);
      const off = el.placement?.kind === "point" ? el.placement.offsetMm : 0;
      return { ...el.position, z: lvlZ + off };
    }
    case "opening": {
      const host = model.elements[el.hostId];
      const hostZ =
        host?.kind === "wall" && host.placement?.kind === "line"
          ? levelZ(model, host.placement.levelId)
          : (viewModelLevel(model, host?.partition?.level ?? el.partition?.level)?.elevationMm ?? 0);
      return { ...el.position, z: hostZ + openingBottomOffsetMm(el, model.elements) + el.height / 2 };
    }
    case "run_fitting":
      return { ...el.position, z: levelZ(model, el.levelId) + el.position.z };
    case "slab": {
      // A slab (a deck, a flange) anchors at its outline's centroid, on its top face.
      const at = outlineCentroid(el.placement?.kind === "area" ? el.placement.outline : el.outline);
      if (!at) return null;
      const lvlZ = el.placement?.kind === "area" ? levelZ(model, el.placement.levelId) + el.placement.offsetMm : (viewModelLevel(model, el.partition?.level)?.elevationMm ?? 0);
      return { ...at, z: lvlZ };
    }
    case "room":
    case "space": {
      const outline = floorOutlineOf(model, el);
      const at = outline ? outlineCentroid(outline) : null;
      const span = areaElevationSpan(model, el);
      return at && span ? { ...at, z: (span.z0 + span.z1) / 2 } : null;
    }
    case "ceiling": {
      if (el.outline.length < 3) return null;
      const at = outlineCentroid(el.outline);
      if (!at) return null;
      return { ...at, z: levelZ(model, el.levelId) + ceilingHeightAtPoint(el, at) };
    }
    default: {
      const at = addOnAnnotationPoint(el);
      return at ? { ...at, z: UNELEVATED_Z_MM, assumedZ: true } : null;
    }
  }
}

/** The middle of one side of a point-placed element's plan box, or null when it has none. */
function boxEdgeAnchor(model: Pick<ModelState, "elements">, el: BimElement, anchor: AnchorName): Point3 | null {
  if (el.kind !== "component" && el.kind !== "column") return null;
  const centre = pointOf(model, el);
  if (!centre) return null;
  const turn = ((el.kind === "component" ? el.rotationDeg : el.placement?.kind === "point" ? el.placement.rotationDeg : 0) * Math.PI) / 180;
  const half = anchor === "edge_minx" || anchor === "edge_maxx" ? el.size.x / 2 : el.size.y / 2;
  const local = anchor === "edge_minx" ? { x: -half, y: 0 } : anchor === "edge_maxx" ? { x: half, y: 0 } : anchor === "edge_miny" ? { x: 0, y: -half } : { x: 0, y: half };
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  return { x: centre.x + local.x * c - local.y * s, y: centre.y + local.x * s + local.y * c, z: centre.z };
}

/** A 3D anchor on a model element, or null when the element is gone or has no such point. */
export function modelAnchor(model: Pick<ModelState, "elements">, ref: AnchorRef): Point3 | null {
  const el = model.elements[ref.elementId];
  if (!el || ("deleted" in el && el.deleted)) return null;
  if ((BOX_EDGE_ANCHORS as readonly string[]).includes(ref.anchor)) return boxEdgeAnchor(model, el, ref.anchor);
  if (el.kind === "run_segment" && el.flex && (ref.anchor === "mid" || ref.anchor === "center" || ref.anchor === "insertion")) {
    const mid = segmentAxisMidpoint(el);
    return { ...mid, z: levelZ(model, el.levelId) + mid.z };
  }
  const line = lineOf(model, el);
  if (line) {
    const point = lineAnchor(el, line, ref.anchor);
    // A stepped wall can rise or drop between its ends. Resolve the same station as a spot height.
    return el.kind === "wall" ? { ...point, z: (ownLevel(model, el)?.elevationMm ?? 0) + wallSpan(el, point).base } : point;
  }
  return pointOf(model, el);
}

function lineAnchor(el: BimElement, [a, b]: [Point3, Point3], anchor: AnchorName): Point3 {
  if (anchor === "start") return a;
  if (anchor === "end") return b;
  const arc = el.kind === "grid" ? gridArcOf(el) : null;
  const mid: Point3 = arc ? { ...gridCurveMiddle(arc), z: 0 } : { ...a, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
  if (anchor !== "edge_left" && anchor !== "edge_right") return mid;
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const side = anchor === "edge_left" ? 1 : -1;
  const half = planWidthOf(el) / 2;
  return { ...mid, x: mid.x + (-(b.y - a.y) / len) * half * side, y: mid.y + ((b.x - a.x) / len) * half * side };
}

/**
 * The height (project mm) a spot on a plan or a detail prints for the element it is tied to: a wall's base at that point,
 * a column's base, an opening's sill, a room's floor, a linked element's own height, else its anchor's. Null when that
 * element has no known height. Undefined when only the ground can say: the element is gone, or an add-on's record of it
 * carries no height. In a plan, a room reads what the plan shows at that point instead (`planPointHeightMm`).
 */
export function spotHeightMm(model: Pick<ModelState, "elements">, ref: AnchorRef, at: Vec2): number | null | undefined {
  if (parseLinkedElementKey(ref.elementId)) {
    const linked = linkedAnchorItem(ref.elementId);
    return linked?.kind === "item" ? linkedHeightMm(linked.item) : null;
  }
  const el = model.elements[ref.elementId];
  const anchor = modelAnchor(model, ref);
  if (!el || !anchor || anchor.assumedZ) return undefined;
  if (el.kind === "grid") return null;
  if (el.kind === "room" || el.kind === "space") return areaFloorMm(model, el);
  if (el.kind !== "wall" && el.kind !== "column" && el.kind !== "opening") return anchor.z;
  const host = el.kind === "opening" ? model.elements[el.hostId] : el;
  if (!host) return null;
  const level = ownLevel(model, host);
  if (!level) return null;
  if (el.kind === "wall") return level.elevationMm + wallSpan(el, at).base;
  // An opening's anchor is its middle.
  return el.kind === "column" ? columnVerticalSpan(model.elements, el, level.elevationMm).baseZMm : anchor.z - el.height / 2;
}

/**
 * Can this end follow that point in principle? Room outlines can be incomplete, and a valid
 * target can be outside today's view cut. Drawing items use the actual resolver because
 * center, mid and end ignore the point index while the other anchors require it.
 */
export function canFollowAnchor(model: Pick<ModelState, "elements">, ref: AnchorRef): boolean {
  const el = model.elements[ref.elementId];
  if (!el || ("deleted" in el && el.deleted)) return false;
  if (el.kind === "room" || el.kind === "space") return !(BOX_EDGE_ANCHORS as readonly string[]).includes(ref.anchor);
  if (el.kind === "drawing_item") return anchorInView(model, null, ref) !== null;
  return modelAnchor(model, ref) !== null;
}

/** Where a reference sits in a view's drawing frame (plan x/y, section along-cut/elevation, detail model mm). */
export function anchorInView(model: Pick<ModelState, "elements">, view: ViewElement | null, ref: AnchorRef): Vec2 | null {
  const el = model.elements[ref.elementId];
  if (el?.kind === "drawing_item") {
    if (el.deleted) return null;
    const pts = el.points;
    const target = drawingItemAnchor(el, ref);
    if (target !== "midpoint") return pts[target] ?? null;
    if (pts.length === 0) return null;
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
  }
  const cut = view?.props?.section;
  if ((view?.viewType === "section" || view?.viewType === "elevation") && cut) {
    // Rooms and spaces anchor dead-center inside their actual visible section/elevation cut slice (null when uncut).
    if (el && (el.kind === "room" || el.kind === "space") && !("deleted" in el && el.deleted)) {
      const slices = hostAreaOutlinesInView(model, view, el);
      const [first] = slices;
      if (!first) return null;
      let best = first;
      let bestArea = -1;
      for (const s of slices) {
        const area = outlineAreaMm2(s);
        if (area > bestArea) {
          best = s;
          bestArea = area;
        }
      }
      return outlineCentroid(best);
    }
    const p = modelAnchor(model, ref);
    if (!p) return null;
    const q = sectionProjector(cut.start, cut.end, cut.direction, cut.depthMm).project(p);
    return { x: q.u, y: q.v };
  }
  if (view?.viewType === "three_d" && view.props?.camera3d) {
    // A saved 3D view's frame is its camera's picture plane. An element's middle is its body's centre there.
    if (!el || ("deleted" in el && el.deleted)) return null;
    const body = ref.anchor === "mid" || ref.anchor === "center" || ref.anchor === "insertion" ? anchor3dInView(model as ModelState, view, { elementId: ref.elementId, point: { x: 0.5, y: 0.5, z: 0.5 } }) : null;
    if (body) return body;
    const at = modelAnchor(model, ref);
    return at ? anchor3dInView(model as ModelState, view, { point: at }) : null;
  }
  const p = modelAnchor(model, ref);
  if (!p) return null;
  return { x: p.x, y: p.y };
}

/** A dimension's points in the view frame: each reference where it resolves, else the stored point. Also which are orphaned. */
export function dimensionPoints(model: Pick<ModelState, "elements">, view: ViewElement | null, item: DrawingItem): { points: Vec2[]; orphaned: number[]; missingLinked?: { readonly index: number; readonly sourceLabel: string }[] } {
  if (item.dim?.anchors3d) {
    // On a 3D view the two ends are model points seen through the camera; a lost one keeps where it last drew.
    const now = dimension3d(model as ModelState, view, item);
    if (now) return { points: [...now.points], orphaned: [] };
    const lost = item.dim.anchors3d.flatMap((a, i) => (anchor3dInView(model as ModelState, view, a) ? [] : [i]));
    return { points: [...item.points], orphaned: lost };
  }
  const refs = item.dim?.refs ?? [];
  const orphaned: number[] = [];
  const missingLinked: { index: number; sourceLabel: string }[] = [];
  const points = item.points.map((stored, i) => {
    const ref = refs[i];
    if (!ref) return stored;
    // A linked model's element: followed in plans while its model is loaded; a section keeps the stored point.
    if (parseLinkedElementKey(ref.elementId)) {
      const found = linkedAnchorItem(ref.elementId);
      if (found?.kind === "missing") {
        orphaned.push(i);
        missingLinked.push({ index: i, sourceLabel: found.sourceLabel });
        return stored;
      }
      if (!found) return stored;
      const cut = view?.props?.section;
      if (view?.viewType === "section" || view?.viewType === "elevation") return cut ? linkedAnchorInSection(found.item, ref.anchor, seenCut(cut), stored) : stored;
      return linkedAnchorPoint(found.item, ref.anchor, stored);
    }
    const at = anchorInView(model, view, ref);
    if (!at) orphaned.push(i);
    return at ?? stored;
  });
  return missingLinked.length > 0 ? { points, orphaned, missingLinked } : { points, orphaned };
}

// ── Formatting ───────────────────────────────────────────────────────────────

/** Inches as a whole number and a reduced fraction. After feet, `keepZero` keeps the whole inch: 5'-3/8" is easily misread as 5'-3". */
function fraction(inches: number, step: number, keepZero = false): string {
  const whole = Math.floor(inches + 1e-9);
  const rest = inches - whole;
  if (rest < 1e-6) return String(whole);
  const den = Math.round(1 / step);
  const num = Math.round(rest * den);
  let n = num;
  let d = den;
  while (n % 2 === 0 && d % 2 === 0) {
    n /= 2;
    d /= 2;
  }
  return whole > 0 || keepZero ? `${whole} ${n}/${d}` : `${n}/${d}`;
}

/** A length as a dimension prints it. */
export function formatLength(mm: number, style: DimensionStyle): string {
  const abs = Math.abs(mm);
  switch (style.units) {
    case "ft_in": {
      const step = style.roundTo;
      const inches = Math.round(abs / 25.4 / step) * step;
      const feet = Math.floor(inches / 12 + 1e-9);
      const rest = inches - feet * 12;
      return `${feet}'-${fraction(rest, step, true)}"`;
    }
    case "ft": {
      const ft = abs / 304.8;
      const step = style.roundTo > 0 && style.roundTo <= 1 ? style.roundTo : 0.01;
      const rounded = Math.round(ft / step) * step;
      const decimals = step < 0.05 ? 2 : step < 0.5 ? 1 : 0;
      return `${rounded.toFixed(decimals)}'`;
    }
    case "in": {
      const step = style.roundTo;
      return `${fraction(Math.round(abs / 25.4 / step) * step, step)}"`;
    }
    case "mm":
      // Six places drop what the multiplication leaves behind (0.1 x 3), and no more than any step needs.
      return String(Number((Math.round(abs / style.roundTo) * style.roundTo).toFixed(6)));
    case "m":
      return `${(Math.round(abs / style.roundTo) * style.roundTo / 1000).toFixed(3)}`;
  }
}

/**
 * Dimension units of the other system, as the model's system writes them:
 * a style saved as decimal feet prints metres on a metric model, and
 * millimetres print feet and inches on an imperial one (the same pairing as
 * a schedule column's pinned unit, `unitForProfile`).
 */
const DIMENSION_UNIT_PAIR: Readonly<Record<UnitSystem, Partial<Record<DimensionStyle["units"], DimensionStyle["units"]>>>> = {
  metric: { ft_in: "mm", in: "mm", ft: "m" },
  imperial: { mm: "ft_in", m: "ft" },
};

/** A rounding step can be kept only when both formats measure it in the same unit. */
export function dimensionUnitStyle(units: DimensionStyle["units"], previous?: DimensionStyle): Pick<DimensionStyle, "units" | "roundTo"> {
  const stepUnit = (u: DimensionStyle["units"]) => u === "ft" ? "ft" : u === "mm" || u === "m" ? "mm" : "in";
  if (previous && stepUnit(previous.units) === stepUnit(units)) return { units, roundTo: previous.roundTo };
  const roundTo = units === "ft" ? 0.01 : stepUnit(units) === "mm" ? METRIC_DIMENSION_STYLE.roundTo : DEFAULT_DIMENSION_STYLE.roundTo;
  return { units, roundTo };
}

/** Dimension or tag style units as a model in `system` prints them: units from the other system read as their pair. */
export function unitsInSystem<U extends DimensionStyle["units"]>(units: U, system: UnitSystem): DimensionStyle["units"] {
  return DIMENSION_UNIT_PAIR[system][units] ?? units;
}

/** The dimension units a model in `system` prints: a choice from the other system reads as its pair. */
export function dimensionUnitsOf(system: UnitSystem): readonly DimensionStyle["units"][] {
  return DIMENSION_UNITS.filter((u) => DIMENSION_UNIT_PAIR[system][u] === undefined);
}

/**
 * A dimension's style: its own fields over the default. A style that names no
 * units follows the model's (`units`): whole millimetres on a metric model,
 * feet and inches otherwise. Units the style names from the model's own
 * system win; units from the other system read as their pair, so a model
 * switched to metric prints its dimensions in metric. A style with
 * `fixedUnits` keeps the units it names on either.
 */
export function styleOf(spec: Pick<DimSpec, "style"> | undefined, units: UnitSystem = DEFAULT_UNIT_SYSTEM): DimensionStyle {
  const own = spec?.style ?? {};
  if (own.fixedUnits && own.units !== undefined) return { ...DEFAULT_DIMENSION_STYLE, ...dimensionUnitStyle(own.units), ...own };
  const base = units === "metric" && own.units === undefined ? METRIC_DIMENSION_STYLE : DEFAULT_DIMENSION_STYLE;
  const pair = own.units === undefined ? undefined : DIMENSION_UNIT_PAIR[units][own.units];
  return pair ? { ...base, ...own, ...dimensionUnitStyle(pair) } : { ...base, ...own };
}

// ── Drawing ──────────────────────────────────────────────────────────────────

/** A printed annotation's paper box, for selection, collision and reads. */
export interface AnnotationBox {
  readonly itemId: string;
  readonly min: Vec2;
  readonly max: Vec2;
}

export interface AnnotationDrawContext {
  /** Plan-only displacement of the ink. Model anchors and dimensions stay in place. */
  readonly runLayout?: StackedRunLayout;
  readonly codeCenters?: InlineCenters;
  /** Settings are optional: dimensions and tags whose style names no units print in `settings.unitSystem`. */
  readonly model: Pick<ModelState, "elements"> & { readonly settings?: Partial<ModelSettings> };
  /** The view the item is drawn in (null: a sheet). */
  readonly view: ViewElement | null;
  /** Model (view frame) mm to paper mm. */
  readonly toPaper: (p: Vec2) => Vec2;
  /** View scale (model units per paper unit); 1 on a sheet. */
  readonly scale: number;
  readonly prims: Primitive[];
}

const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const mul = (a: Vec2, k: number): Vec2 => ({ x: a.x * k, y: a.y * k });
const len = (a: Vec2): number => Math.hypot(a.x, a.y);
const unit = (a: Vec2): Vec2 => {
  const l = len(a) || 1;
  return { x: a.x / l, y: a.y / l };
};

function textBox(itemId: string, at: Vec2, text: string, size: number, anchor: "start" | "middle" | "end"): AnnotationBox {
  const w = paperTextWidth(text, size);
  const x0 = anchor === "middle" ? at.x - w / 2 : anchor === "end" ? at.x - w : at.x;
  return { itemId, min: { x: x0, y: at.y - size * 1.1 }, max: { x: x0 + w, y: at.y + size * 0.25 } };
}

function terminator(prims: Primitive[], at: Vec2, along: Vec2, kind: DimensionStyle["terminator"], symbols?: GraphicsSymbols): void {
  const u = unit(along);
  const n = { x: -u.y, y: u.x };
  if (kind === "tick") {
    const d = mul(add(u, n), symbols ? symbols.tickLengthMm / (2 * Math.SQRT2) : 1.1);
    prims.push({ kind: "line", a: sub(at, d), b: add(at, d), pen: "medium" });
  } else if (kind === "arrow") {
    const back = sub(at, mul(u, symbols?.arrowLengthMm ?? 2.4));
    const half = symbols ? symbols.arrowWidthMm / 2 : 0.7;
    prims.push({ kind: "fill", points: [at, add(back, mul(n, half)), sub(back, mul(n, half))], grey: 0 });
  } else {
    const r = 0.55;
    prims.push({ kind: "fill", points: Array.from({ length: 10 }, (_, i) => add(at, { x: r * Math.cos((i * Math.PI) / 5), y: r * Math.sin((i * Math.PI) / 5) })), grey: 0 });
  }
}

function dimText(spec: DimSpec, value: string): string {
  return `${spec.prefix ?? ""}${spec.textOverride ?? value}${spec.suffix ?? ""}`;
}

/** One printed measurement of a dimension on paper: its line, its text's box, and the frame a text move is measured in. */
export interface DimensionPart {
  readonly text: AnnotationBox;
  /** The straight dimension line's two ends (absent for an arc). */
  readonly line?: readonly [Vec2, Vec2];
  /** Unit directions on paper a text move runs along: `along` the line, `off` away from it. Absent: this text doesn't move. */
  readonly frame?: { readonly along: Vec2; readonly off: Vec2 };
}

/** A direction as drawings read: right, or up when it is near vertical (paper y runs down). */
function readingDirection(axis: Vec2): Vec2 {
  const back = Math.abs(axis.x) < 0.3 ? axis.y > 0 : axis.x < 0;
  return back ? mul(axis, -1) : axis;
}

/**
 * Prints one measurement's text: every dimension kind places its words here, so a move by hand and an opaque
 * background work the same on all of them. `line` is the dimension line's direction and `side` points from it to
 * where the text sits by itself (`at`).
 */
function placeDimText(ctx: AnnotationDrawContext, itemId: string, spec: DimSpec, index: number, label: string, size: number, spot: { readonly at: Vec2; readonly anchor: "start" | "middle" | "end"; readonly line: Vec2; readonly side: Vec2; readonly rotate?: number }): Pick<DimensionPart, "text" | "frame"> & { readonly at: Vec2 } {
  const along = readingDirection(unit(spot.line));
  const square = { x: -along.y, y: along.x };
  const off = square.x * spot.side.x + square.y * spot.side.y >= 0 ? square : mul(square, -1);
  const move = spec.textMoves?.[index];
  const at = move ? add(spot.at, add(mul(along, move.along ?? 0), mul(off, move.off ?? 0))) : spot.at;
  ctx.prims.push({ kind: "text", at, text: label, size, anchor: spot.anchor, ...(spot.rotate !== undefined ? { rotate: spot.rotate } : {}), ...(spec.mask ? { mask: true } : {}) });
  if (spot.rotate === undefined) return { at, text: textBox(itemId, at, label, size, spot.anchor), frame: { along, off } };
  const half = mul(along, paperTextWidth(label, size) / 2);
  const corners = [sub(at, half), add(at, half), add(add(at, half), mul(off, size)), add(sub(at, half), mul(off, size))];
  const xs = corners.map((c) => c.x);
  const ys = corners.map((c) => c.y);
  return { at, text: { itemId, min: { x: Math.min(...xs), y: Math.min(...ys) }, max: { x: Math.max(...xs), y: Math.max(...ys) } }, frame: { along, off } };
}

/** What someone set on one measurement's text, for a scene that traces its sources. */
function textSettings(spec: DimSpec, index: number): Pick<DimensionSpan, "moved" | "mask"> {
  const move = spec.textMoves?.[index];
  return { ...(move?.along || move?.off ? { moved: true } : {}), ...(spec.mask ? { mask: true } : {}) };
}

/** Paper mm an extension line starts clear of the point it measures. */
const EXTENSION_GAP_MM = 1.5;

/** The corners of the view's crop on paper, or null when the view cuts nothing (a sheet, a 3D view, crop off). */
function cropOnPaper(ctx: AnnotationDrawContext): readonly Vec2[] | null {
  const view = ctx.view;
  if (!view || view.viewType === "three_d" || !cropIsOn(view)) return null;
  const { min, max } = viewCrop(view);
  const polygon = view.props?.cropPolygon;
  return (polygon && polygon.length >= 3 ? polygon : [min, { x: max.x, y: min.y }, max, { x: min.x, y: max.y }]).map(ctx.toPaper);
}

/**
 * The extension line from a measured point to its place on the dimension line, or null when the two are too close to
 * need one. A point past the crop and the grid margin round it is not on the drawing (a grid line's far end, from a
 * detail of one column), and a line from there would cross the sheet: it starts at the crop's near edge instead, on
 * whichever side of it the dimension line runs. The measurement still reads from the point.
 */
function extensionLine(p: Vec2, q: Vec2, crop: readonly Vec2[] | null, symbols?: GraphicsSymbols): readonly [Vec2, Vec2] | null {
  const past = symbols?.extensionOverrunMm ?? 2;
  const gap = symbols?.extensionGapMm ?? EXTENSION_GAP_MM;
  const length = len(sub(q, p));
  if (length <= gap) return null;
  const u = unit(sub(q, p));
  let edge = 0;
  if (crop) {
    // The nearest corner need not be on this witness line. Extend the ray past the
    // crop even when the dimension line itself lies between the point and the crop.
    const distances = crop.map((c) => (c.x - p.x) * u.x + (c.y - p.y) * u.y);
    const far = Math.max(...distances);
    // A ray alongside the crop can miss it entirely. Keep the projected limit there.
    if (far > GRID_MARGIN_MM) edge = segmentSpansInOutline(crop, p, add(p, mul(u, far)))[0]?.[0] ?? Math.min(...distances);
  }
  if (edge <= GRID_MARGIN_MM) return [add(p, mul(u, gap)), add(q, mul(u, past))];
  return [add(p, mul(u, edge)), add(q, mul(u, edge < length ? past : -past))];
}

/** The point a CAD program would draw this extension line from: the measured one, or, where the line starts at the crop, one short of that start. Both measure the same along the dimension line. */
function extensionFrom(p: Vec2, line: readonly [Vec2, Vec2] | null, gap: number = EXTENSION_GAP_MM): Vec2 {
  if (!line || len(sub(line[0], p)) <= gap + 1e-6) return p;
  return sub(line[0], mul(unit(sub(line[1], line[0])), gap));
}

/** One linear or aligned dimension line between two paper points. `traced` says how its value runs on paper and what stands around it, where paper shows its true length. */
function linearSegment(ctx: AnnotationDrawContext, itemId: string, spec: DimSpec, index: number, pa: Vec2, pb: Vec2, axis: Vec2, offset: number, base: Vec2, label: string, style: DimensionStyle, crop: readonly Vec2[] | null, traced?: Pick<DimensionSpan, "axis" | "around" | "aligned">, symbols?: GraphicsSymbols): DimensionPart {
  const first = ctx.prims.length;
  const n = { x: -axis.y, y: axis.x };
  // The dimension line runs along `axis` through base + n * offset.
  const lineAt = (p: Vec2) => add(base, add(mul(axis, (p.x - base.x) * axis.x + (p.y - base.y) * axis.y), mul(n, offset)));
  const a2 = lineAt(pa);
  const b2 = lineAt(pb);
  const [fromA, fromB] = [extensionLine(pa, a2, crop, symbols), extensionLine(pb, b2, crop, symbols)];
  for (const line of [fromA, fromB]) if (line) ctx.prims.push({ kind: "line", a: line[0], b: line[1], pen: "thin" });
  ctx.prims.push({ kind: "line", a: a2, b: b2, pen: "thin" });
  terminator(ctx.prims, a2, sub(a2, b2), style.terminator, symbols);
  terminator(ctx.prims, b2, sub(b2, a2), style.terminator, symbols);
  const mid = mul(add(a2, b2), 0.5);
  const size = style.textSizeMm;
  const vertical = Math.abs(axis.x) < 0.3;
  const place = (spot: Parameters<typeof placeDimText>[6]): DimensionPart => {
    const words = placeDimText(ctx, itemId, spec, index, label, size, spot);
    if (traced) {
      const [a, b] = [extensionFrom(pa, fromA, symbols?.extensionGapMm), extensionFrom(pb, fromB, symbols?.extensionGapMm)];
      // Two points on one slanted line measure the distance between them. Once either is pulled in to the crop, only the direction does.
      const { aligned, ...along } = traced;
      addSource(ctx.prims, first, { dimension: { a, b, lineAt: b2, ...along, ...(aligned && a === pa && b === pb ? { aligned } : {}), label, textAt: words.at, style, ...textSettings(spec, index) } });
    }
    return { ...words, line: [a2, b2] };
  };
  if (spec.anchors3d && !vertical && Math.abs(axis.y) > 0.1) {
    // A 3D picture's dimension lines run at a slant, where level text would sit across the line:
    // the text runs along the line instead, above it, read from the bottom of the sheet.
    const d = readingDirection(axis);
    const up = { x: d.y, y: -d.x };
    return place({ at: add(mid, mul(up, 1.2)), anchor: "middle", line: axis, side: up, rotate: (Math.atan2(d.y, d.x) * 180) / Math.PI });
  }
  // A value longer than its own segment stays level beside the line, where it can't run into its neighbours in a string.
  if (symbols && !spec.anchors3d && Math.abs(axis.y) > 1e-6 && paperTextWidth(label, size) <= len(sub(b2, a2)) - 1) {
    // A graphics profile aligns lettering with its line, above it as read from the bottom or the right of the sheet.
    const d = readingDirection(axis);
    const up = { x: d.y, y: -d.x };
    return place({ at: add(mid, mul(up, 1.0)), anchor: "middle", line: axis, side: up, rotate: (Math.atan2(d.y, d.x) * 180) / Math.PI });
  }
  // Unidirectional text (always horizontal): above a horizontal or sloped line, beside a vertical one.
  if (!vertical) {
    // A level label needs room for the rise under the uphill half of its width.
    const rise = axis.y !== 0 ? Math.min(Math.abs(a2.y - b2.y), Math.abs(axis.y / axis.x) * paperTextWidth(label, size)) / 2 : 0;
    return place({ at: { x: mid.x, y: mid.y - 1.2 - rise }, anchor: "middle", line: axis, side: { x: 0, y: -1 } });
  }
  const side = n.x * (offset >= 0 ? 1 : -1) >= 0 ? 1 : -1;
  return place({ at: { x: mid.x + side * 1.5, y: mid.y + size / 2 }, anchor: side > 0 ? "start" : "end", line: axis, side: { x: side, y: 0 } });
}

function arcPoints(center: Vec2, r: number, a0: number, a1: number): Vec2[] {
  let sweep = a1 - a0;
  while (sweep <= -Math.PI) sweep += 2 * Math.PI;
  while (sweep > Math.PI) sweep -= 2 * Math.PI;
  const steps = Math.max(6, Math.ceil((Math.abs(sweep) * r) / 1.5));
  return Array.from({ length: steps + 1 }, (_, i) => add(center, { x: r * Math.cos(a0 + (sweep * i) / steps), y: r * Math.sin(a0 + (sweep * i) / steps) }));
}

function linearAxis(spec: DimSpec, p0: Vec2, p1: Vec2): Vec2 {
  return spec.kind === "aligned" ? unit(sub(p1, p0)) : spec.direction === "vertical" ? { x: 0, y: 1 } : { x: 1, y: 0 };
}

/** Paper direction shared by the dimension line, its selection box and its drag handles.
 * A turned view rotates both axes. Vertical offsets follow paper y, which points down. */
export function dimensionPaperAxis(spec: DimSpec, p0: Vec2, p1: Vec2, toPaper: (p: Vec2) => Vec2): Vec2 {
  if (spec.kind !== "linear" || spec.anchors3d) return linearAxis(spec, p0, p1);
  const right = unit(sub(toPaper({ x: 1, y: 0 }), toPaper({ x: 0, y: 0 })));
  return spec.direction === "vertical" ? { x: -right.y, y: right.x } : right;
}

/** Keep the witnesses and their measurement together in view coordinates.
 * Projecting onto paper can reverse an axis, including the baseline origin. */
function chainSpans(spec: DimSpec, points: readonly Vec2[]) {
  const [p0, p1] = points;
  if (!p0 || !p1) return [];
  const axis = linearAxis(spec, p0, p1);
  const sorted = points.map((p, index) => ({ index, along: p.x * axis.x + p.y * axis.y })).sort((a, b) => a.along - b.along);
  return sorted.slice(1).map((to, i) => {
    const from = sorted[spec.chain === "baseline" ? 0 : i] ?? to;
    return { from: from.index, to: to.index, value: to.along - from.along };
  });
}

/** Measured values of a dimension, model mm (or degrees for angular), at this model state. */
export function dimensionValues(model: Pick<ModelState, "elements">, view: ViewElement | null, item: DrawingItem): number[] {
  const spec = item.dim;
  if (!spec) return [];
  if (spec.anchors3d) {
    // True length in the model, whatever the camera makes of it on paper.
    const now = dimension3d(model as ModelState, view, item);
    return now ? [now.valueMm] : [];
  }
  const { points, orphaned } = dimensionPoints(model, view, item);
  const [p0, p1, p2] = points;
  if (!p0 || !p1) return [];
  switch (spec.kind) {
    case "linear":
    case "aligned": {
      if (spec.chain) return chainSpans(spec, points).map((span) => span.value);
      const axis = linearAxis(spec, p0, p1);
      const along = (p: Vec2) => p.x * axis.x + p.y * axis.y;
      return [Math.abs(along(p1) - along(p0))];
    }
    case "angular": {
      if (!p2) return [];
      const a = Math.atan2(p1.y - p0.y, p1.x - p0.x);
      const b = Math.atan2(p2.y - p0.y, p2.x - p0.x);
      let d = Math.abs(b - a);
      if (d > Math.PI) d = 2 * Math.PI - d;
      return [(d * 180) / Math.PI];
    }
    case "radial":
      return [len(sub(p1, p0))];
    case "diameter":
      return [2 * len(sub(p1, p0))];
    case "arc_length": {
      if (!p2) return [];
      const r = len(sub(p1, p0));
      const a = Math.atan2(p1.y - p0.y, p1.x - p0.x);
      const b = Math.atan2(p2.y - p0.y, p2.x - p0.x);
      let d = Math.abs(b - a);
      if (d > Math.PI) d = 2 * Math.PI - d;
      return [r * d];
    }
    case "spot_elevation": {
      const ref = spec.refs?.[0];
      if (view?.viewType === "section" || view?.viewType === "elevation") {
        const tied = ref ? modelAnchor(model, ref) : null;
        // Off that element (a cut moved past its room), the arrow is only where it last pointed.
        if (tied && orphaned.includes(0)) return [];
        // Otherwise the second number of a point here is already the height.
        return [tied && !tied.assumedZ ? tied.z : p0.y];
      }
      const height = ref ? spotHeightMm(model, ref, p0) : undefined;
      const target = ref ? model.elements[ref.elementId] : undefined;
      const room = target?.kind === "room" || target?.kind === "space" ? target : undefined;
      const plan = view?.viewType === "floor_plan" || view?.viewType === "ceiling_plan" ? view : null;
      if (height !== undefined && !(room && plan)) return height === null ? [] : [height];
      // Only a plan's points are places on a floor or the ground.
      if (view?.viewType === "detail") return [];
      const tied = target && !room ? querySurfaceElevation(model.elements, p0.x, p0.y, { elementId: target.id, includeSlope: false }) : null;
      if (tied) return [tied.elevationMm];
      const here = plan ? planPointHeightMm(model, plan, p0, room) : "ground";
      // A record with no height of its own isn't on the floor because it is over it.
      if (here !== "ground") return here === null || (target && !room) ? [] : [here];
      const ground =
        querySurfaceElevation(model.elements, p0.x, p0.y, { filter: (el) => (el as { role?: unknown }).role === "proposed", includeSlope: false })
        ?? querySurfaceElevation(model.elements, p0.x, p0.y, { includeSlope: false });
      return ground ? [ground.elevationMm] : [];
    }
    case "spot_coordinate": {
      if (view?.viewType !== "section" && view?.viewType !== "elevation" && view?.viewType !== "detail") return [p0.x, p0.y];
      // Only a plan's points are places on the ground: elsewhere, where the element it is tied to stands.
      // Off that element (a cut moved past its room), the arrow is only where it last pointed.
      const ref = spec.refs?.[0];
      const at = ref && !orphaned.includes(0) ? modelAnchor(model, ref) : null;
      return at ? [at.x, at.y] : [];
    }
  }
}

/** The words a dimension prints, one per measured segment. A style that names no units prints in the model's (`settings.unitSystem`). */
export function dimensionLabels(model: Pick<ModelState, "elements"> & { readonly settings?: Partial<ModelSettings> }, view: ViewElement | null, item: DrawingItem): string[] {
  const spec = item.dim;
  if (!spec) return [];
  const style = styleOf(spec, unitSystemOf(model));
  const values = dimensionValues(model, view, item);
  switch (spec.kind) {
    case "angular":
      return values.map((v) => dimText(spec, `${Math.round(v * 10) / 10}°`));
    case "radial":
      return values.map((v) => dimText(spec, `R ${formatLength(v, style)}`));
    case "diameter":
      return values.map((v) => dimText(spec, `Ø ${formatLength(v, style)}`));
    case "spot_elevation": {
      // A drawn detail can state a height without a model reference. Keep a hand-edited caption literal.
      if (view?.viewType === "detail" && !spec.refs?.some(Boolean) && !spec.style?.fixedUnits &&
          item.lengthLabel && spec.textOverride === lengthLabelText(item.lengthLabel)) {
        return [dimText({ ...spec, textOverride: lengthLabelText(item.lengthLabel, unitSystemOf(model)) }, "")];
      }
      const offset = view ? viewSpotElevationOffsetMm(model.elements, view) : 0;
      if (values.length === 0 || offset === null) return [dimText(spec, "EL. ?")];
      const v = (values[0] ?? 0) + offset;
      // A rounding the style names is the person's choice. Otherwise it prints as every elevation does.
      const own = spec.style?.roundTo !== undefined && (spec.style.units ?? style.units) === style.units;
      const body = own || (style.units !== "ft_in" && style.units !== "in") ? formatLength(v, style) : inchElevationText(Math.abs(v), style.units);
      if (spec.prefix) {
        const sign = v < -1e-4 ? "-" : "";
        return [dimText(spec, `${sign}${body}`)];
      }
      return [dimText(spec, `EL. ${v < 0 ? "-" : "+"}${body}`)];
    }
    case "spot_coordinate": {
      const [x, y] = values;
      if (x === undefined || y === undefined) return [dimText(spec, "N ?"), dimText(spec, "E ?")];
      const shared = modelToShared(siteOf(model), { x, y, z: 0 });
      return [dimText(spec, `N ${formatSharedFt(shared.northSouth)}`), dimText(spec, `E ${formatSharedFt(shared.eastWest)}`)];
    }
    default: {
      // Only where the dimension didn't name its units: a stated choice stays.
      const short = spec.style?.units === undefined && style.units === "ft_in" && profileSymbols(model, view)?.inchesUnderOneFoot === true;
      const under = (v: number): boolean => short && Math.round(Math.abs(v) / 25.4 / style.roundTo) * style.roundTo < 12;
      return values.map((v) => dimText(spec, formatLength(v, under(v) ? { ...style, units: "in" } : style)));
    }
  }
}

/** The end shapes the view's graphics profile asks for, or undefined. */
function profileSymbols(model: Pick<ModelState, "elements">, view: ViewElement | null | undefined): GraphicsSymbols | undefined {
  return view ? graphicsProfileOf(model, view)?.symbols : undefined;
}

/** Draw a dimension in paper space. Returns the boxes its text occupies. */
export function drawDimension(ctx: AnnotationDrawContext, item: DrawingItem): AnnotationBox[] {
  const prims: Primitive[] = [];
  const boxes = paintDimension({ ...ctx, prims }, item).map((part) => part.text);
  // Masked text goes over the white patch a spot draws and under the dimension's own lines: its background hides what is behind the dimension, never the dimension.
  const layer = (p: Primitive) => (p.kind === "fill" && p.grey === 1 ? 0 : p.kind === "text" && p.mask ? 1 : 2);
  for (const { source, ...prim } of item.dim?.mask ? [0, 1, 2].flatMap((n) => prims.filter((p) => layer(p) === n)) : prims) {
    const at = ctx.prims.push(prim) - 1;
    // Only a scene that traces its sources gives what it takes one. There, say which measurement these lines and words are.
    if (source && ctx.prims[at]?.source) addSource(ctx.prims, at, source);
  }
  return boxes;
}

/** Where a dimension's lines and text print, as `drawDimension` places them, for picking and dragging. */
export function dimensionParts(ctx: Omit<AnnotationDrawContext, "prims">, item: DrawingItem): DimensionPart[] {
  return paintDimension({ ...ctx, prims: [] }, item);
}

function paintDimension(ctx: AnnotationDrawContext, item: DrawingItem): DimensionPart[] {
  const spec = item.dim;
  if (!spec) return [];
  const style = styleOf(spec, unitSystemOf(ctx.model));
  const symbols = profileSymbols(ctx.model, ctx.view);
  const { points, missingLinked } = dimensionPoints(ctx.model, ctx.view, item);
  const paper = points.map(ctx.toPaper);
  const labels = dimensionLabels(ctx.model, ctx.view, item);
  const [p0, p1, p2] = paper;
  if (!p0 || !p1) return [];
  const parts: DimensionPart[] = [];
  const gone = missingLinked?.[0];
  if (gone) {
    // Visible, never silently moved: the linked element it measured to has left its model.
    const at = add(paper[gone.index] ?? p0, { x: 0, y: style.textSizeMm + 2 });
    const words = missingLinkedAnchorWords(gone.sourceLabel);
    ctx.prims.push({ kind: "text", at, text: words, size: style.textSizeMm * 0.8, anchor: "start", bold: true });
    parts.push({ text: textBox(item.id, at, words, style.textSizeMm * 0.8, "start") });
  }
  const first = ctx.prims.length;
  const around = spec.textOverride === undefined ? { around: { before: spec.prefix ?? "", after: spec.suffix ?? "" } } : {};
  switch (spec.kind) {
    case "linear":
    case "aligned": {
      const axis = dimensionPaperAxis(spec, p0, p1, ctx.toPaper);
      const crop = cropOnPaper(ctx);
      const traced = spec.anchors3d ? undefined : { axis, ...around };
      if (!spec.chain) {
        parts.push(linearSegment(ctx, item.id, spec, 0, p0, p1, axis, spec.offsetMm, p0, labels[0] ?? "", style, crop, traced && spec.kind === "aligned" ? { ...traced, aligned: true } : traced, symbols));
        // Measured along one model axis: a thin line ties the second point to the end it was measured to.
        const witness = spec.anchors3d ? dimension3d(ctx.model as ModelState, ctx.view, item)?.witness : undefined;
        if (witness) ctx.prims.push({ kind: "line", a: ctx.toPaper(witness[0]), b: ctx.toPaper(witness[1]), pen: "thin", dash: [1.5, 1] });
        break;
      }
      chainSpans(spec, points).forEach(({ from, to }, i) => {
        const a = paper[from];
        const b = paper[to];
        if (!a || !b) return;
        const offset = spec.chain === "baseline" ? spec.offsetMm + Math.sign(spec.offsetMm || 1) * i * (style.textSizeMm + 4) : spec.offsetMm;
        parts.push(linearSegment(ctx, item.id, spec, i, a, b, axis, offset, p0, labels[i] ?? "", style, crop, traced, symbols));
      });
      break;
    }
    case "angular":
    case "arc_length": {
      if (!p2) break;
      const r = spec.kind === "angular" ? Math.max(4, Math.abs(spec.offsetMm)) : len(sub(p1, p0)) + spec.offsetMm;
      const a0 = Math.atan2(p1.y - p0.y, p1.x - p0.x);
      const a1 = Math.atan2(p2.y - p0.y, p2.x - p0.x);
      const arc = arcPoints(p0, r, a0, a1);
      arc.slice(1).forEach((q, i) => ctx.prims.push({ kind: "line", a: arc[i] ?? q, b: q, pen: "thin" }));
      const s = arc[0];
      const e = arc[arc.length - 1];
      const s1 = arc[1];
      const e1 = arc[arc.length - 2];
      if (s && e && s1 && e1) {
        terminator(ctx.prims, s, sub(s, s1), style.terminator, symbols);
        terminator(ctx.prims, e, sub(e, e1), style.terminator, symbols);
      }
      const mid = arc[Math.floor(arc.length / 2)] ?? p0;
      const label = labels[0] ?? "";
      const out = unit(sub(mid, p0));
      // Clear the tangent even when the longer side of the text faces the arc.
      const reach = Math.abs(out.x) * paperTextWidth(label, style.textSizeMm) / 2 + Math.max(0, out.y) * style.textSizeMm;
      const words = placeDimText(ctx, item.id, spec, 0, label, style.textSizeMm, { at: add(mid, mul(out, Math.max(2 + style.textSizeMm / 2, reach + 1.2))), anchor: "middle", line: { x: -out.y, y: out.x }, side: out });
      parts.push(words);
      if (!spec.anchors3d && r > 0 && len(sub(p1, p0)) > 0 && len(sub(p2, p0)) > 0 && Math.abs(Math.sin(a1 - a0)) > 1e-9) {
        // Only the first ray sets the radius of an arc. Its other endpoint can be anywhere on the second ray.
        const end = spec.kind === "arc_length" ? add(p0, mul(unit(sub(p2, p0)), len(sub(p1, p0)))) : p2;
        addSource(ctx.prims, first, { dimension: { kind: spec.kind, center: p0, rim: p1, end, lineAt: mid, textAt: words.at, label, style, ...around, ...textSettings(spec, 0) } });
      }
      break;
    }
    case "radial":
    case "diameter": {
      const from = spec.kind === "diameter" ? sub(mul(p0, 2), p1) : p0;
      ctx.prims.push({ kind: "line", a: from, b: p1, pen: "thin" });
      terminator(ctx.prims, p1, sub(p1, p0), "arrow", symbols);
      if (spec.kind === "diameter") terminator(ctx.prims, from, sub(from, p0), "arrow", symbols);
      const label = labels[0] ?? "";
      const line = sub(p1, p0);
      const left = p1.x < p0.x;
      const side = { x: left ? -1.5 : 1.5, y: -1 };
      const words = placeDimText(ctx, item.id, spec, 0, label, style.textSizeMm, { at: add(p1, side), anchor: left ? "end" : "start", line, side });
      parts.push({ ...words, line: [from, p1] });
      if (!spec.anchors3d && len(line) > 0) {
        addSource(ctx.prims, first, { dimension: { kind: spec.kind, center: p0, rim: p1, textAt: words.at, label, style, ...around, ...textSettings(spec, 0) } });
      }
      break;
    }
    case "spot_elevation":
    case "spot_coordinate": {
      const mark = spec.kind === "spot_elevation" && ctx.view ? graphicsProfileOf(ctx.model, ctx.view)?.elevationMark : undefined;
      if (mark) {
        parts.push(...paintElevationDatum(ctx, item.id, spec, mark, p0, p1, labels[0] ?? "", spec.style?.textSizeMm ?? mark.textMm));
        break;
      }
      // Target symbol at the point, leader to the text at the second point.
      const s = 1.2;
      ctx.prims.push({ kind: "line", a: { x: p0.x - s, y: p0.y - s * 1.6 }, b: p0, pen: "thin" });
      ctx.prims.push({ kind: "line", a: { x: p0.x + s, y: p0.y - s * 1.6 }, b: p0, pen: "thin" });
      ctx.prims.push({ kind: "line", a: p0, b: p1, pen: "thin" });
      const right = p1.x >= p0.x;
      const width = Math.max(...labels.map((l) => paperTextWidth(l, style.textSizeMm)), 4);
      const pad = 0.6;
      const totalH = labels.length * (style.textSizeMm + 1.2);
      const mx0 = (right ? p1.x : p1.x - width) - pad;
      const mx1 = (right ? p1.x + width : p1.x) + pad;
      const my0 = p1.y - totalH - 0.5;
      const my1 = p1.y - 0.1;
      ctx.prims.push({
        kind: "fill",
        points: [
          { x: mx0, y: my0 },
          { x: mx1, y: my0 },
          { x: mx1, y: my1 },
          { x: mx0, y: my1 },
        ],
        grey: 1,
      });
      ctx.prims.push({ kind: "line", a: p1, b: { x: p1.x + (right ? width : -width), y: p1.y }, pen: "thin" });
      const anchor: "start" | "end" = right ? "start" : "end";
      const rows = labels.map((label, i): Extract<Primitive, { kind: "text" }> => ({ kind: "text", at: { x: p1.x, y: p1.y - 0.8 - i * (style.textSizeMm + 1.2) }, text: label, size: style.textSizeMm, anchor, ...(spec.mask ? { mask: true } : {}) }));
      for (const row of rows) parts.push({ text: textBox(item.id, row.at, row.text, row.size, anchor), line: [p0, p1] });
      // Text with a background reaches lower than it does higher, so the top line goes first and stays off the one below.
      ctx.prims.push(...(spec.mask ? rows.reverse() : rows));
      break;
    }
  }
  return parts;
}

/** Where a stated elevation's words split: a new line the author typed, or else before the elevation itself. */
function datumWords(label: string): readonly [string, string] {
  const lines = label.split("\n");
  if (lines.length > 1) return [lines.slice(0, -1).join(" ").trim(), (lines.at(-1) as string).trim()];
  const at = /\s+(?=(?:EL|ELEV)\b\.?\s*=?\s*[-+]?\d|[-+]?\d+'\s*-)|\s+(?=(?:REF\b|SEE\b))/i.exec(label);
  // "EL. 98'-6\"" alone is all value: its prefix is not a description.
  if (at && !/^\s*(?:EL|ELEV)\b\.?\s*=?$/i.test(label.slice(0, at.index))) return [label.slice(0, at.index), label.slice(at.index + at[0].length)];
  return /^\s*(?:[-+]?\d|EL\b|ELEV\b|REF\b|SEE\b)/i.test(label) ? ["", label] : [label, ""];
}

/**
 * A spot elevation on a profiled view. `point` is what it marks; `toward` picks the side, and how far out the circle
 * stands (never so close that the words don't fit). The line is level with the point. Placed well above or below it
 * (over 4 mm), the datum is drawn there with a leg back to the point, so two close levels can still be read.
 */
function paintElevationDatum(ctx: AnnotationDrawContext, itemId: string, spec: DimSpec, mark: GraphicsElevationMark, point: Vec2, toward: Vec2, label: string, size: number): DimensionPart[] {
  const given = datumWords(label);
  // A computed value prints as the number alone; words the author typed are never changed.
  const value = spec.textOverride === undefined ? given[1].replace(/^EL\. \+?/, "") : given[1];
  const description = spec.textOverride === undefined && spec.prefix ? spec.prefix.trim() : given[0];
  const words = spec.textOverride === undefined && spec.prefix ? value.slice(value.startsWith(spec.prefix) ? spec.prefix.length : 0) : value;
  const dir = toward.x >= point.x ? 1 : -1;
  const r = mark.diameterMm / 2;
  const widest = Math.max(paperTextWidth(description, size), paperTextWidth(words, size));
  const reach = Math.max(Math.abs(toward.x - point.x), mark.clearanceMm + widest + mark.textGapMm + r + 1);
  const y = Math.abs(toward.y - point.y) > 4 ? toward.y : point.y;
  const center = { x: point.x + dir * reach, y };
  const start = { x: point.x + dir * mark.clearanceMm, y };
  if (y !== point.y) ctx.prims.push({ kind: "line", a: point, b: start, pen: "thin" });
  ctx.prims.push({ kind: "line", a: start, b: { x: center.x - dir * r, y }, pen: "thin" });
  ctx.prims.push({ kind: "circle", at: center, r, pen: "thin" });
  // Upper right and lower left (paper y runs down), whichever way the datum faces.
  for (const from of [-90, 90]) {
    const arc = Array.from({ length: 9 }, (_, i) => ((from + (i * 90) / 8) * Math.PI) / 180).map((a) => ({ x: center.x + r * Math.cos(a), y: center.y + r * Math.sin(a) }));
    ctx.prims.push({ kind: "fill", points: [center, ...arc], grey: 0 });
  }
  const x = center.x - dir * (r + mark.textGapMm);
  const rows: readonly (readonly [string, number])[] = [[description, y - mark.lineGapMm], [words, y + mark.lineGapMm + size]];
  return rows.flatMap(([text, baseline]) => {
    if (!text) return [];
    const placed = placeDimText(ctx, itemId, spec, 0, text, size, { at: { x, y: baseline }, anchor: dir > 0 ? "end" : "start", line: { x: 1, y: 0 }, side: { x: 0, y: -1 } });
    return [{ text: placed.text, line: [point, center] as const }];
  });
}

// ── Tags ─────────────────────────────────────────────────────────────────────

/**
 * An element's mark as tags print it: its own `mark`, else the `mark` value a
 * typed element keeps (a beam's or a wall's piece mark), as schedules read it.
 * "" when it has none.
 */
export function elementMarkText(el: BimElement): string {
  if ("mark" in el && typeof el.mark === "string" && el.mark.trim()) return el.mark;
  if (el.kind === "load_point") return "";
  const values = "values" in el ? (el.values as Readonly<Record<string, unknown>> | undefined) : undefined;
  const value = values?.mark;
  return typeof value === "string" ? value.trim() : "";
}

/** Fields every tag can read, in the order a picker lists them; parts add their own parameter names. */
export const TAG_FIELDS = [
  { name: "size", label: "Size" },
  { name: "size_with_insulation", label: "Size with insulation" },
  { name: "material", label: "Material" },
  { name: "material_code", label: "Material code" },
  { name: "insulation", label: "Insulation" },
  { name: "cfm", label: "Airflow (CFM)" },
  { name: "mark", label: "Mark" },
  { name: "type", label: "Type name" },
  { name: "system", label: "System name" },
  { name: "system_code", label: "System code" },
  { name: "direction", label: "Rise/drop direction (UP/DN)" },
  { name: "elevation", label: "Centreline height" },
  { name: "length", label: "Length" },
  { name: "name", label: "Room or space name" },
  { name: "number", label: "Room or space number" },
  { name: "area", label: "Floor area" },
  { name: "occupants", label: "Space occupants" },
] as const;

/**
 * A floor area as a tag prints it: square feet beside imperial lengths, else square metres.
 * A style that names no units follows the model's (`system`): square metres on a metric model, else square feet.
 * Units from the other system read as their pair (`unitsInSystem`).
 */
export function tagAreaText(m2: number, units?: TagStyleUnits, system: UnitSystem = DEFAULT_UNIT_SYSTEM): string {
  const shown = units ? unitsInSystem(units, system) : system === "metric" ? "mm" : "ft_in";
  if (shown === "mm" || shown === "m") return `${Math.round(m2 * 10) / 10} m²`;
  return `${Math.round(m2 * 10.7639)} SF`;
}

/**
 * A length or height as a tag prints it, in the tag style's units. A style that
 * names no units follows the model's (`system`): millimetres on a metric model,
 * as a style set to millimetres prints them (`3810`), else feet and inches.
 * Units from the other system read as their pair (`unitsInSystem`).
 */
export function tagLengthText(mm: number, units?: TagStyleUnits, system: UnitSystem = DEFAULT_UNIT_SYSTEM): string {
  const sign = mm < 0 ? "-" : "";
  const abs = Math.abs(mm);
  switch (units ? unitsInSystem(units, system) : system === "metric" ? "mm" : "ft_in") {
    case "ft_in": {
      const inches = Math.round(abs / 25.4);
      return `${sign}${Math.floor(inches / 12)}'-${inches % 12}"`;
    }
    case "ft":
      return `${sign}${(abs / 304.8).toFixed(1)}'`;
    case "in":
      return `${sign}${Math.round(abs / 25.4)}"`;
    case "mm":
      return `${sign}${Math.round(abs)}`;
    case "m":
      return `${sign}${(abs / 1000).toFixed(2)}`;
  }
}

/** An elevation in feet and inches, or in inches alone: to 1/16", with a ± where that still rounds it. */
function inchElevationText(mm: number, units: "ft_in" | "in"): string {
  return units === "ft_in" ? elevationText(mm) : `${paperLengthText(mm)}${roundedMark(mm)}`;
}

/**
 * An elevation as a tag prints it, in the tag style's units (`tagLengthText`),
 * at the precision someone builds to: 1/16" in inches, 0.01' in decimal feet.
 */
function tagElevationText(mm: number, units: TagStyleUnits | undefined, system: UnitSystem): string {
  const shown = units ? unitsInSystem(units, system) : system === "metric" ? "mm" : "ft_in";
  if (shown === "ft_in" || shown === "in") return inchElevationText(mm, shown);
  return shown === "ft" ? `${(mm / 304.8).toFixed(2)}'` : tagLengthText(mm, units, system);
}

/** How a tag's fields print: lengths and heights in these units (absent: the model's `settings.unitSystem`). */
export interface TagFieldOptions {
  readonly units?: TagStyleUnits;
}

/** One named field of an element as a tag prints it; "" when it has none. Part parameters are read by their own names. */
export function tagFieldValue(model: Pick<ModelState, "elements"> & { readonly settings?: Partial<ModelSettings> }, el: BimElement, name: string, opts: TagFieldOptions = {}): string {
  const system = unitSystemOf(model);
  const feetInches = (mm: number) => tagLengthText(mm, opts.units, system);
  // Field paths shared with schedules and diagrams ("circuit", "panel.name", "pipe.size", "pipe.length_lf") read through the one resolver.
  if (isRelationshipField(name)) {
    // A style's units are the model's system (a style from the other system reads as its pair), so shared fields follow the model.
    const resolved = fieldText(model.elements, el.id, name, { unitSystem: system });
    // A path a pack lists is that pack's to answer: when it has no value, print nothing rather than a raw stored value of the same name (a camber stored in millimetres).
    if (resolved || el.kind === "part" || el.kind === "service_link" || isListedFieldPath(name)) return resolved;
  }
  const mark = elementMarkText(el);
  if (el.kind === "part") {
    const type = model.elements[el.typeId];
    // Instance value, else the type's, else the parameter's default: a part left at a default still tags that value.
    const own = (n: string) => el.values[n] ?? (type?.kind === "part_type" ? (type.definition.typeValues[n] ?? paramNamed(type.definition, n)?.default) : undefined);
    const v = own(name);
    if (v !== undefined) return String(v);
    // A field a pack reads from another of the part's parameters (TAG_FIELD_ALIAS_POINT).
    for (const alias of tagFieldAliases(name)) {
      const a = own(alias);
      if (a !== undefined) return String(a);
    }
    if (name === "type") return type?.kind === "part_type" ? type.definition.typeName : "";
    if (name === "type_mark") return type?.kind === "part_type" ? (type.definition.typeMark ?? "") : "";
    if (name === "mark") return mark || (type?.kind === "part_type" ? (type.definition.typeMark ?? "") : "");
    if (name === "elevation") return tagElevationText(levelZ(model, el.levelId) + el.offsetMm, opts.units, system);
    return "";
  }
  if (el.kind === "room" || el.kind === "space") {
    if (name === "name") return el.name;
    if (name === "number") return el.number;
    if (name === "area") {
      const m2 = el.kind === "room" ? (Number.isFinite(el.areaSqM) && el.areaSqM > 0 ? el.areaSqM : outlineAreaMm2(el.outline) / 1_000_000) : spaceAreaM2(model.elements, el);
      return m2 === null ? "" : tagAreaText(m2, opts.units, system);
    }
    // Spaces only: the shared space-use reader prints the typed count, else the use's default density. Rooms store no occupant count.
    if (name === "occupants") {
      if (el.kind !== "space") return "";
      const occupants = designOccupants(el, spaceAreaM2(model.elements, el));
      return occupants === null ? "" : String(occupants.value);
    }
  }
  if (name === "mark") return mark;
  // Use the same registered type reader as the opening schedule, including after a type swap.
  if (name === "type" && el.kind === "opening") {
    const registry = fieldProviderRegistry();
    for (const id of directClassesOf(registry, model.elements, el)) {
      const read = registry.field(id, "type")?.read;
      if (read) return String(read(el, { elements: model.elements }) ?? "");
    }
  }
  if (name === "type") return "typeName" in el && typeof el.typeName === "string" ? el.typeName : "";
  // A value an add-on-owned kind keeps, by the name its tag field uses (its add-on's row).
  if (isAddOnRecord(el)) {
    const own = kindFieldValue(el, name);
    if (own !== undefined) return String(Math.round(own));
  }
  // Field paths on a run ("pipe.size", "gas.length") read through the field resolver, so a tag and a riser print the same value.
  if ((el.kind === "run_segment" || el.kind === "run_fitting") && name.includes(".")) return fieldText(model.elements, el.id, name);
  if (el.kind === "run_segment") {
    switch (name) {
      case "size":
        return sizeLabel(el.size, system);
      case "size_with_insulation":
        return insulatedSizeLabel(el.size, el.insulation);
      case "material":
        return el.size.shape === "pipe" ? pipeMaterialOf(el.size).label : "";
      case "material_code":
        return el.size.shape === "pipe" ? pipeMaterialShortCode(el.size) : "";
      case "insulation":
        return el.insulation ? insulationLabel(el.insulation) : "";
      case "cfm":
        return el.domain === "duct" ? String(Math.round(el.flow)) : "";
      case "system": {
        const system = model.elements[el.systemId];
        return system?.kind === "mep_system" ? system.name : "";
      }
      case "system_code":
        return systemLineCode(model.elements, el.systemId) ?? "";
      case "direction": {
        const horiz = Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y);
        const dz = Math.abs(el.end.z - el.start.z);
        return horiz < 0.01 && dz >= 1800 ? verticalRunDirection(model.elements, el) : "";
      }
      case "elevation":
        return tagElevationText((el.start.z + el.end.z) / 2, opts.units, system);
      case "length":
        return feetInches(segmentAxisLengthMm(el));
    }
  }
  if (el.kind === "run_fitting") {
    const port = el.ports[0];
    if (name === "size" && port) return sizeLabel(port.size, system);
    if (name === "size_with_insulation" && port) return insulatedSizeLabel(port.size, el.insulation);
    if (name === "material" && port?.size.shape === "pipe") return pipeMaterialOf(port.size).label;
    if (name === "material_code" && port?.size.shape === "pipe") return pipeMaterialShortCode(port.size);
    if (name === "insulation") return el.insulation ? insulationLabel(el.insulation) : "";
  }
  if (name === "size" || name === "size_with_insulation") {
    const own = addOnTagText(el, model.elements, system);
    if (own !== null) return own;
  }
  // The element's own value by its parameter key (a keynote, a firm field).
  const values = "values" in el ? (el.values as Readonly<Record<string, unknown>> | undefined) : undefined;
  const own = values?.[name];
  if (typeof own === "string" || (typeof own === "number" && Number.isFinite(own))) return String(own);
  return "";
}

/** The field names a tag style can use in this model: the common ones, then every part parameter name. */
export function tagFieldNames(model: Pick<ModelState, "elements">): string[] {
  const names = new Set<string>(TAG_FIELDS.map((f) => f.name));
  for (const f of fieldPaths()) names.add(f.path);
  for (const el of elementsOfKind(model.elements, "part_type")) {
    if ("deleted" in el && el.deleted) continue;
    for (const p of [...el.definition.typeParams, ...el.definition.instanceParams]) names.add(p.name);
  }
  return [...names];
}

/** `{field}` placeholders in one style line, in order. */
export function tagTemplateFields(line: string): string[] {
  return [...line.matchAll(/\{([^{}]{1,60})\}/g)].map((m) => (m[1] ?? "").trim());
}

/** How a style's lines print beyond the fields: units for lengths, and words before the first line and after the last. */
export interface TagRenderOptions extends TagFieldOptions {
  readonly prefix?: string;
  readonly suffix?: string;
}

/** A style's lines filled in for one element. A line whose every field is empty is left out. */
export function renderTagStyleLines(model: Pick<ModelState, "elements"> & { readonly settings?: Partial<ModelSettings> }, el: BimElement, lines: readonly string[], opts: TagRenderOptions = {}): string[] {
  return styleLines(model, el, lines, opts);
}

function styleLines(model: Pick<ModelState, "elements"> & { readonly settings?: Partial<ModelSettings> }, el: BimElement, lines: readonly string[], opts: TagRenderOptions = {}, printed?: string[], firstLineOnly = false): string[] {
  const out: string[] = [];
  const spans: TemplateFieldSpan[] | undefined = printed ? [] : undefined;
  for (const line of lines) {
    if (spans) spans.length = 0;
    const kept = keepFallbackLine(line);
    const parsed = parseFieldTemplate(kept.template);
    let text: string;
    if (parsed.ok) {
      const filled = fillTemplate(parsed.parts, (path) => tagFieldValue(model, el, path, opts), spans);
      if (!filled.any && !kept.keep) continue;
      text = filled.text;
    } else {
      let any = tagTemplateFields(line).length === 0;
      let delta = 0;
      text = line.replace(/\{([^{}]{1,60})\}/g, (token: string, raw: string, index: number) => {
        const path = raw.trim();
        const v = tagFieldValue(model, el, path, opts);
        if (v) {
          any = true;
          spans?.push({ path, start: index + delta, end: index + delta + v.length });
        }
        delta += v.length - token.length;
        return v;
      });
      if (!any) continue;
    }
    const trimmed = text.trim();
    if (!trimmed) continue;
    const parts = trimmed.split("\n");
    out.push(...parts);
    // Columns keep only the first rendered line. A partial mark does not identify a schedule row.
    if (printed && spans) {
      const end = firstLineOnly ? text.length - text.trimStart().length + (parts[0]?.length ?? 0) : text.length;
      for (const span of spans) {
        const value = text.slice(span.start, span.end).trim();
        if (value && value === text.slice(span.start, Math.min(span.end, end)).trim()) printed.push(span.path);
      }
    }
  }
  if (out.length > 0 && opts.prefix) out[0] = `${opts.prefix}${out[0]}`;
  if (out.length > 0 && opts.suffix) out[out.length - 1] = `${out[out.length - 1]}${opts.suffix}`;
  return out;
}

/** The kind of element a tag style can be the default for. */
export function tagStyleCategoryOf(model: Pick<ModelState, "elements">, el: BimElement): TagStyleCategory | null {
  if (el.kind === "room" || el.kind === "space") return el.kind;
  if (el.kind === "run_segment" || el.kind === "run_fitting") return el.domain === "pipe" ? "pipe" : "duct";
  if (el.kind === "part") {
    const type = model.elements[el.typeId];
    const cat = type?.kind === "part_type" ? type.definition.category : "generic";
    if (cat === "air_terminal") return "air_terminal";
    if (cat === "plumbing_fixture") return "fixture";
    if (cat === "mechanical_equipment" || cat === "electrical_equipment") return "equipment";
    return "part";
  }
  // Beams, columns, slabs and foundations: a pack's default style or one someone made names them. A mat drawn as a slab is a footing.
  const member = memberCategoryOf(el);
  if (member === "beam" || member === "column" || member === "slab" || member === "footing") return member;
  return addOnTagCategory(el);
}

/**
 * What a style's lines leave unsaid for one element. `omitted` fields have no value and print nothing
 * (their group or line drops, with no gap); `flagged` fields have no value but print their `{path|text}`
 * fallback, so a missing value that matters to review shows on the sheet; `unknown` fields name something
 * no resolver, parameter or value on this model answers, so they can only ever be omitted or flagged.
 */
export interface TagStyleResolution {
  readonly omitted: readonly string[];
  readonly flagged: readonly string[];
  readonly unknown: readonly string[];
}

export function tagStyleResolution(model: Pick<ModelState, "elements"> & { readonly settings?: Partial<ModelSettings> }, el: BimElement, lines: readonly string[], opts: TagFieldOptions = {}): TagStyleResolution {
  const omitted = new Set<string>();
  const flagged = new Set<string>();
  const unknown = new Set<string>();
  let known: ReadonlySet<string> | null = null;
  const values = "values" in el ? (el.values as Readonly<Record<string, unknown>> | undefined) : undefined;
  const isKnown = (path: string): boolean => {
    if (path.includes(".")) return isResolvableFieldPath(path);
    known ??= new Set(tagFieldNames(model));
    return known.has(path) || (values !== undefined && path in values);
  };
  const visit = (parts: readonly TemplatePart[]): void => {
    for (const p of parts) {
      if (p.kind === "group") visit(p.parts);
      if (p.kind !== "field") continue;
      if (!isKnown(p.path)) unknown.add(p.path);
      if (tagFieldValue(model, el, p.path, opts)) continue;
      (p.fallback !== undefined ? flagged : omitted).add(p.path);
    }
  };
  for (const line of lines) {
    const parsed = parseFieldTemplate(keepFallbackLine(line).template);
    if (parsed.ok) visit(parsed.parts);
  }
  return { omitted: [...omitted], flagged: [...flagged], unknown: [...unknown] };
}

/** The style new tags on this element take (the default for its kind), if one is set. */
export function defaultTagStyleFor(model: Pick<ModelState, "elements" | "connections">, el: BimElement): string | null {
  const kind = tagStyleCategoryOf(model, el);
  if (!kind) return null;
  return organizationOf(model).tagStyles.find((s) => s.entry.defaultFor.includes(kind))?.id ?? null;
}

/**
 * True when a tag with no `styleId` takes the model's `defaultFor` tag style for its host: an `auto`
 * tag on any element, or a run's size tag (the placed form of the run's automatic inline label,
 * which already prints in that style). Field lists and other templates keep their own words.
 */
export function tagInheritsDefaultStyle(model: Pick<ModelState, "elements">, spec: TagSpec): boolean {
  if (spec.styleId !== undefined) return false;
  const el = model.elements[spec.elementId];
  if (!el || ("deleted" in el && el.deleted)) return false;
  if (spec.template === "auto") return true;
  return (el.kind === "run_segment" || el.kind === "run_fitting") && spec.template === autoTemplate(model, el);
}

/** Effective style id for a tag: its explicit `styleId`, else the model's `defaultFor` style when the tag uses a default/auto template. */
export function resolvedTagStyleId(model: Pick<ModelState, "elements">, spec: TagSpec): string | null {
  if (spec.styleId) return spec.styleId;
  if (!tagInheritsDefaultStyle(model, spec)) return null;
  const el = model.elements[spec.elementId];
  if (!el || ("deleted" in el && el.deleted)) return null;
  return defaultTagStyleFor({ elements: model.elements, connections: [] }, el);
}

function styleOfTag(model: Pick<ModelState, "elements">, spec: TagSpec) {
  const styleId = resolvedTagStyleId(model, spec);
  if (!styleId) return null;
  return organizationOf({ elements: model.elements, connections: [] }).tagStyleById.get(styleId)?.entry ?? null;
}

/** Whether a tag prints a field: named in its own lines, or in its style's. */
export function tagPrintsField(model: Pick<ModelState, "elements">, spec: TagSpec, field: string): boolean {
  const style = styleOfTag(model, spec);
  if (style) return style.lines.some((line) => tagTemplateFields(line).includes(field));
  return spec.template === "fields" && (spec.fields?.includes(field) ?? false);
}

/** The tag's cap height on paper: its style's Text Type (when named), else its style's size, else its own, else the model's assigned tag Text Type, else 2.4 mm. */
export function tagTextSizeMm(model: Pick<ModelState, "elements">, spec: TagSpec): number {
  const style = styleOfTag(model, spec);
  if (style?.textStyleId) return resolveTextStyle({ elements: model.elements, connections: [] }, "tag", style.textStyleId)?.textSizeMm ?? style.textSizeMm;
  if (style) return style.textSizeMm;
  if (spec.textSizeMm !== undefined) return spec.textSizeMm;
  const host = model.elements[spec.elementId];
  if (host && (host.kind === "room" || host.kind === "space")) {
    return resolveTextStyle({ elements: model.elements, connections: [] }, "space_label")?.textSizeMm ?? 2.5;
  }
  return resolveTextStyle({ elements: model.elements, connections: [] }, "tag")?.textSizeMm ?? 2.4;
}

/** Whether the tag draws a leader: its style decides when it has one. */
export function tagHasLeader(model: Pick<ModelState, "elements">, spec: TagSpec): boolean {
  if (spec.leaderOverride !== undefined) return spec.leaderOverride;
  const style = styleOfTag(model, spec);
  return style ? style.leader : spec.leader;
}

/** The style's name, when the tag names one that exists. */
export function tagStyleName(model: Pick<ModelState, "elements">, spec: TagSpec): string | null {
  return styleOfTag(model, spec)?.name ?? null;
}

/** The linked detail view a tag points at (explicit `detailViewId`, else the host element's first linked detail). */
export function tagLinkedDetail(model: Pick<ModelState, "elements">, spec: Pick<TagSpec, "elementId" | "detailViewId">): LinkedDetailRef | null {
  if (spec.detailViewId) {
    const explicit = linkedDetailRefForView(model.elements, spec.detailViewId, "element");
    if (explicit) return explicit;
  }
  return detailsLinkedToElement(model, spec.elementId)[0] ?? null;
}

/** Suffix for full-storey vertical pipe stacks/risers (>= 1.8 m vertical span) matching plan auto-labels ("HWR DN", "CW UP", "ST UP/DN"). */
function verticalRunTagSuffix(model: Pick<ModelState, "elements">, el: Extract<BimElement, { kind: "run_segment" }>): string {
  if (el.flex) return "";
  const horiz = Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y);
  const dz = Math.abs(el.end.z - el.start.z);
  if (horiz >= 0.01 || dz < 1800) return "";
  const code = systemLineCode(model.elements, el.systemId);
  const dir = verticalRunDirection(model.elements, el);
  return `${code ? ` ${code}` : ""} ${dir}`;
}

function appendDetailRefLine(model: Pick<ModelState, "elements">, spec: TagSpec, lines: string[]): string[] {
  if (!spec.showDetailRef) return lines;
  const ref = tagLinkedDetail(model, spec);
  return ref ? [...lines, formatSeeDetailRef(ref)] : lines;
}

/** Side-by-side compartment texts when the tag's style defines `columns`; null otherwise. */
export function tagColumns(model: Pick<ModelState, "elements"> & { readonly settings?: Partial<ModelSettings> }, spec: TagSpec): string[] | null {
  return renderTagColumns(model, spec);
}

function renderTagColumns(model: Pick<ModelState, "elements"> & { readonly settings?: Partial<ModelSettings> }, spec: TagSpec, printed?: string[]): string[] | null {
  const el = model.elements[spec.elementId];
  if (!el || ("deleted" in el && el.deleted)) return null;
  const style = styleOfTag(model, spec);
  if (!style?.columns || style.columns.length === 0) return null;
  const rendered: string[] = [];
  for (let i = 0; i < style.columns.length; i++) {
    const col = style.columns[i];
    if (col === undefined) throw new Error(`Column ${i + 1} of this tag style is missing. Edit the style and set it again.`);
    const lines = styleLines(model, el, [col], {
      units: style.units,
      ...(i === 0 && style.prefix ? { prefix: style.prefix } : {}),
      ...(i === style.columns.length - 1 && style.suffix ? { suffix: style.suffix } : {}),
    }, printed, true);
    const text = lines[0]?.trim() ?? "";
    if (text) rendered.push(text);
  }
  return rendered.length > 0 ? rendered : null;
}

/**
 * What a tag of this template says about an element, one string per line; null when the element is gone.
 * A ceiling's height prints in the model's units (`settings.unitSystem`): feet and inches when it has none.
 */
export function tagLines(model: Pick<ModelState, "elements"> & { readonly settings?: Partial<ModelSettings> }, spec: TagSpec): string[] | null {
  return renderTagLines(model, spec);
}

function renderTagLines(model: Pick<ModelState, "elements"> & { readonly settings?: Partial<ModelSettings> }, spec: TagSpec, printed?: string[]): string[] | null {
  const el = model.elements[spec.elementId];
  if (!el || ("deleted" in el && el.deleted)) return null;
  const style = styleOfTag(model, spec);
  if (style) {
    const lines = styleLines(model, el, style.lines, { units: style.units, prefix: style.prefix, suffix: style.suffix }, printed);
    if (lines.length > 0) return appendDetailRefLine(model, spec, lines);
    // If a mark-only style (e.g. `tst-mark-clean`) was attached to a space, room, ceiling, or run with no `mark`, fall back to the element's template text instead of printing "?".
  }
  const template = spec.template === "auto" ? autoTemplate(model, el) : spec.template;
  // An add-on kind with no tag category prints its row's tag text under `auto`, instead of a mark it may not carry.
  if (spec.template === "auto" && template === "mark" && addOnTagCategory(el) === null && !elementMarkText(el)) {
    const text = addOnTagText(el, model.elements, unitSystemOf(model));
    if (text) return appendDetailRefLine(model, spec, [text]);
  }
  const partType = el.kind === "part" ? model.elements[el.typeId] : undefined;
  const mark = () => {
    const text = elementMarkText(el) || (partType?.kind === "part_type" ? (partType.definition.typeMark ?? "") : "");
    if (text) printed?.push("mark");
    return text;
  };
  const param = (name: string) => {
    const value = tagFieldValue(model, el, name);
    if (value) printed?.push(name);
    return value;
  };
  const typeName = partType?.kind === "part_type" ? partType.definition.typeName : "typeName" in el && typeof el.typeName === "string" ? el.typeName : "";
  const baseLines = ((): string[] => {
    switch (template) {
      case "duct_size":
      case "pipe_size":
        // A size tag prints like the run's own drawn label, in the model's units.
        if (el.kind === "run_segment") {
          if (el.flex) return [`${sizeLabel(el.size, unitSystemOf(model))} FLEX`];
          return [`${sizeLabel(el.size, unitSystemOf(model))}${verticalRunTagSuffix(model, el)}`];
        }
        return [addOnTagText(el, model.elements, unitSystemOf(model)) ?? (mark() || "?")];
      case "gas_pipe": {
        // A gas segment tag: size and developed length of the piece (`1" 3 LF`); off gas pipe, a size tag.
        const text = el.kind === "run_segment" ? fieldText(model.elements, el.id, "gas.tag") : "";
        if (text) return [text];
        if (el.kind === "run_segment") return [sizeLabel(el.size, unitSystemOf(model))];
        return [mark() || "?"];
      }
      case "duct_size_insulation":
      case "pipe_size_insulation":
        if (el.kind === "run_segment") return [`${insulatedSizeLabel(el.size, el.insulation)}${verticalRunTagSuffix(model, el)}`];
        if (el.kind === "run_fitting" && el.ports[0]) return [insulatedSizeLabel(el.ports[0].size, el.insulation)];
        return [mark() || "?"];
      case "air_terminal": {
        const rawFlow = param("cfm") || param("airflow");
        const flow = Number(rawFlow);
        const text = Number.isFinite(flow) && unitSystemOf(model) === "metric" ? quantityText(model, "flow_air", flow, "cfm") : `${rawFlow} CFM`;
        return [mark() || typeName || "?", ...(rawFlow ? [text] : [])];
      }
      case "equipment":
        return [mark() || typeName || "?"];
      case "fixture":
        return [mark() || typeName || "?"];
      case "mark":
        if (el.kind === "ceiling") return [ceilingHeightText(el, unitSystemOf(model))];
        return [mark() || "?"];
      case "fields":
        return (spec.fields ?? ["mark"]).map((f) => param(f) || "-");
      case "name_number": {
        const lines = [param("name"), param("number")].filter((l) => l !== "");
        return lines.length > 0 ? lines : [mark() || "?"];
      }
      default:
        return [mark() || "?"];
    }
  })();
  return appendDetailRefLine(model, spec, baseLines);
}

/** Follow the same columns, style, template and fallback as the tag head. A rating can equal a mark without being one. */
export function tagPrintsMark(model: ModelState, spec: TagSpec): boolean {
  const printed: string[] = [];
  if (!renderTagColumns(model, spec, printed)) renderTagLines(model, spec, printed);
  return printed.includes("mark");
}

function autoTemplate(model: Pick<ModelState, "elements">, el: BimElement): TagTemplate {
  if (el.kind === "room" || el.kind === "space") return "name_number";
  if (el.kind === "run_segment") return el.domain === "pipe" ? (isGasRun(model, el) ? "gas_pipe" : "pipe_size") : "duct_size";
  if (el.kind === "part") {
    const type = model.elements[el.typeId];
    const cat = type?.kind === "part_type" ? type.definition.category : "generic";
    if (cat === "air_terminal") return "air_terminal";
    if (cat === "plumbing_fixture") return "fixture";
    if (cat === "mechanical_equipment" || cat === "electrical_equipment") return "equipment";
    return "mark";
  }
  const category = addOnTagCategory(el);
  return (category === null ? undefined : CATEGORY_TEMPLATE[category]) ?? "mark";
}

/** The template an add-on record's tag takes by default, by its tag category; any other category tags its mark. */
const CATEGORY_TEMPLATE: Readonly<Partial<Record<TagStyleCategory, TagTemplate>>> = { duct: "duct_size", pipe: "pipe_size", air_terminal: "air_terminal", equipment: "equipment" };

/** The outline round a tag: its style's; without one, a box round marks of equipment and fixtures and none round size tags. */
export function tagShape(model: Pick<ModelState, "elements">, spec: TagSpec): TagStyleBox {
  const style = styleOfTag(model, spec);
  if (style) return style.box;
  const el = model.elements[spec.elementId];
  if (!el) return "box";
  if (el.kind === "ceiling") return "none";
  const t = spec.template === "auto" ? autoTemplate(model, el) : spec.template;
  return t !== "duct_size" && t !== "duct_size_insulation" && t !== "pipe_size" && t !== "pipe_size_insulation" && t !== "gas_pipe" && t !== "name_number" ? "box" : "none";
}

/** How far a tag's words turn on paper (degrees, clockwise): 0, or along its element's run when its style says so. */
export function tagRotationDeg(model: Pick<ModelState, "elements">, view: ViewElement | null, spec: TagSpec, toPaper: (p: Vec2) => Vec2): number {
  if (styleOfTag(model, spec)?.orientation !== "along") return 0;
  const a = anchorInView(model, view, { elementId: spec.elementId, anchor: "start" });
  const b = anchorInView(model, view, { elementId: spec.elementId, anchor: "end" });
  if (!a || !b) return 0;
  const pa = toPaper(a);
  const pb = toPaper(b);
  if (Math.hypot(pb.x - pa.x, pb.y - pa.y) < 1e-6) return 0;
  return readableAngleDeg((Math.atan2(pb.y - pa.y, pb.x - pa.x) * 180) / Math.PI);
}

function leaderEndOf(model: Pick<ModelState, "elements">, spec: TagSpec): TagLeaderEnd {
  return styleOfTag(model, spec)?.leaderEnd ?? "dot";
}

/** A pipe on a gas system: its tags say size and length, as gas plans are tagged. */
export function isGasRun(model: Pick<ModelState, "elements">, el: BimElement): boolean {
  if (el.kind !== "run_segment" || el.domain !== "pipe") return false;
  const system = model.elements[el.systemId];
  return system?.kind === "mep_system" && system.systemKind === "natural_gas";
}

const TAG_PAD_MM = 1;

/** The words' own width and height on paper before any turn (paper mm). */
function tagHeadSize(lines: readonly string[], textSizeMm: number): { w: number; h: number } {
  return { w: Math.max(...lines.map((l) => paperTextWidth(l, textSizeMm)), 3) + TAG_PAD_MM * 2, h: lines.length * (textSizeMm + 1.2) + TAG_PAD_MM };
}

/** Side-by-side column compartment widths, centered text x-offsets, and vertical divider x-offsets (paper mm). */
function tagColumnLayout(columns: readonly string[], textSizeMm: number): { w: number; h: number; centersX: number[]; dividersX: number[] } {
  const widths = columns.map((c) => Math.max(paperTextWidth(c, textSizeMm), 2.5) + TAG_PAD_MM * 2);
  const w = widths.reduce((a, b) => a + b, 0);
  const h = textSizeMm + 1.2 + TAG_PAD_MM;
  const centersX: number[] = [];
  const dividersX: number[] = [];
  let cursor = -w / 2;
  for (const [i, cw] of widths.entries()) {
    centersX.push(cursor + cw / 2);
    cursor += cw;
    if (i < widths.length - 1) dividersX.push(cursor);
  }
  return { w, h, centersX, dividersX };
}

/** A shape's outline round words of size w × h centred on the origin, unturned (paper mm). Empty for `none`. */
export function tagOutline(shape: TagStyleBox, w: number, h: number): Vec2[] {
  const hw = w / 2;
  const hh = h / 2;
  switch (shape) {
    case "none":
      return [];
    case "box":
      return [{ x: -hw, y: -hh }, { x: hw, y: -hh }, { x: hw, y: hh }, { x: -hw, y: hh }];
    case "rounded": {
      const r = Math.min(hh, 1.5);
      const out: Vec2[] = [];
      const corners: Array<[number, number, number]> = [
        [hw - r, -hh + r, -90],
        [hw - r, hh - r, 0],
        [-hw + r, hh - r, 90],
        [-hw + r, -hh + r, 180],
      ];
      for (const [cx, cy, start] of corners) for (let k = 0; k <= 4; k++) {
        const a = ((start + k * 22.5) * Math.PI) / 180;
        out.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
      }
      return out;
    }
    case "circle": {
      const r = Math.hypot(hw, hh);
      return Array.from({ length: 24 }, (_, k) => ({ x: r * Math.cos((k * Math.PI) / 12), y: r * Math.sin((k * Math.PI) / 12) }));
    }
    case "hexagon": {
      const tip = hh * 0.8;
      return [{ x: -hw - tip, y: 0 }, { x: -hw, y: -hh }, { x: hw, y: -hh }, { x: hw + tip, y: 0 }, { x: hw, y: hh }, { x: -hw, y: hh }];
    }
    case "diamond":
      return [{ x: 0, y: -hh * 2 }, { x: hw * 1.5, y: 0 }, { x: 0, y: hh * 2 }, { x: -hw * 1.5, y: 0 }];
    case "pill": {
      // Stadium shape: straight top/bottom edges of width `w` joined by semicircular end caps of radius `hh`.
      // Full width = w + 2 * hh; vertical dividers inside [-hw, +hw] meet the top and bottom borders cleanly.
      const out: Vec2[] = [];
      const steps = 10;
      for (let k = 0; k <= steps; k++) {
        const a = -Math.PI / 2 + (k * Math.PI) / steps;
        out.push({ x: hw + hh * Math.cos(a), y: hh * Math.sin(a) });
      }
      for (let k = 0; k <= steps; k++) {
        const a = Math.PI / 2 + (k * Math.PI) / steps;
        out.push({ x: -hw + hh * Math.cos(a), y: hh * Math.sin(a) });
      }
      return out;
    }
  }
}

function turn(p: Vec2, deg: number): Vec2 {
  if (deg === 0) return p;
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
}

function tagBoxForSize(itemId: string, w: number, h: number, at: Vec2, rotationDeg: number, shape: TagStyleBox): AnnotationBox {
  const outline = tagOutline(shape, w, h);
  const corners = [...tagOutline("box", w, h), ...outline].map((p) => turn(p, rotationDeg));
  const xs = corners.map((p) => p.x);
  const ys = corners.map((p) => p.y);
  return { itemId, min: { x: at.x + Math.min(...xs), y: at.y + Math.min(...ys) }, max: { x: at.x + Math.max(...xs), y: at.y + Math.max(...ys) } };
}

/** A tag head's paper box, centred on `at`: round its outline (when it has one) and turned words, axis-aligned. */
export function tagHeadBox(itemId: string, lines: readonly string[], at: Vec2, textSizeMm: number, rotationDeg = 0, shape: TagStyleBox = "box"): AnnotationBox {
  const { w, h } = tagHeadSize(lines, textSizeMm);
  return tagBoxForSize(itemId, w, h, at, rotationDeg, shape);
}

/** Measure the same words for placement, leader clearance and printing. */
function tagHeadLayout(model: Pick<ModelState, "elements">, spec: TagSpec) {
  const tagStyle = styleOfTag(model, spec);
  const host = model.elements[spec.elementId];
  const isSpaceTag = host?.kind === "room" || host?.kind === "space";
  const textLook = resolveTextStyle(model, isSpaceTag ? "space_label" : "tag", tagStyle?.textStyleId);
  const size = tagTextSizeMm(model, spec);
  const words = (values: string[]) => textLook?.uppercase || isSpaceTag ? values.map((s) => drawingCaps(s)) : values;
  const rawColumns = tagColumns(model, spec);
  const columns = rawColumns ? words(rawColumns) : null;
  const lines = columns ? [] : words(tagLines(model, spec) ?? ["?"]);
  // Grip snapping and placement also measure tags outside a sheet draw.
  return withDrawingCapitals(organizationOf({ elements: model.elements, connections: [] }).printCapitals, () => {
    const colLayout = columns ? tagColumnLayout(columns, size) : null;
    const { w, h } = colLayout ?? tagHeadSize(lines, size);
    return { tagStyle, isSpaceTag, textLook, size, columns, lines, colLayout, w, h };
  });
}

/** A tag's paper box as drawn in a view: its words, style, shape and turn. Null without a head. */
export function tagItemBox(model: Pick<ModelState, "elements">, view: ViewElement | null, item: DrawingItem, toPaper: (p: Vec2) => Vec2): AnnotationBox | null {
  const spec = item.tag;
  const head = item.points[0];
  if (!spec || !head) return null;
  const { w, h } = tagHeadLayout(model, spec);
  const rotation = tagRotationDeg(model, view, spec, toPaper);
  return tagBoxForSize(item.id, w, h, toPaper(head), rotation, tagShape(model, spec));
}

/** Outermost crossing of ray `from -> to` with a part's rendered plan symbol outline (model mm); null when none. */
function symbolRimPoint(outline: readonly PlanOutline[], from: Vec2, to: Vec2): Vec2 | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-6) return null;
  let best = 0;
  for (const o of outline) {
    if (o.kind === "seg") {
      const ex = o.b.x - o.a.x;
      const ey = o.b.y - o.a.y;
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-12) continue;
      const wx = o.a.x - from.x;
      const wy = o.a.y - from.y;
      const t = (wx * ey - wy * ex) / den;
      const u = (wx * dy - wy * dx) / den;
      if (t > best && t <= 1 && u >= -1e-6 && u <= 1 + 1e-6) best = t;
    } else {
      const fx = from.x - o.c.x;
      const fy = from.y - o.c.y;
      const b = 2 * (fx * dx + fy * dy);
      const c = fx * fx + fy * fy - o.r * o.r;
      const disc = b * b - 4 * len2 * c;
      if (disc < 0) continue;
      const root = Math.sqrt(disc);
      const t1 = (-b - root) / (2 * len2);
      const t2 = (-b + root) / (2 * len2);
      if (t1 > best && t1 <= 1) best = t1;
      if (t2 > best && t2 <= 1) best = t2;
    }
  }
  return best > 0 ? { x: from.x + dx * best, y: from.y + dy * best } : null;
}

/**
 * The place a tag points at in the view frame: its element's anchor (its centreline middle, or insertion). In a section
 * or elevation, for a wall, roof, railing or other body, the place nearest `towardModel` where the view shows it; null
 * when the view shows none of it.
 */
export function tagTarget(model: Pick<ModelState, "elements">, view: ViewElement | null, spec: TagSpec, towardModel?: Vec2): Vec2 | null {
  const el = model.elements[spec.elementId];
  if (towardModel && el && landsOnBody(el) && (view?.viewType === "section" || view?.viewType === "elevation")) {
    const shown = drawnTarget(model as ModelState, view, el.id, towardModel);
    if (shown !== undefined) return shown;
  }
  return anchorInView(model, view, { elementId: spec.elementId, anchor: "mid" });
}

/** Normalized [t0, t1] intervals along a single-line run segment occupied by repeating inline system codes (matches `drawSingleLineWithCode`). */
export function inlineCodeGapsOnSegment(
  model: Pick<ModelState, "elements">,
  view: ViewElement | null,
  seg: Extract<BimElement, { kind: "run_segment" }>,
  padPaperMm = 2.0,
  printed?: Pick<AnnotationDrawContext, "codeCenters" | "scale">,
): Array<readonly [number, number]> {
  if (seg.flex || view?.props?.showLineCodes === false) return [];
  const lineCode = systemLineCode(model.elements, seg.systemId);
  if (!lineCode) return [];
  const scale = printed?.scale ?? view?.props?.scale ?? 48;
  const segLen = Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y);
  if (segLen < 1) return [];
  const gapPaper = inlineGapMm(lineCode);
  const layout = printed?.codeCenters ?? inlineCenters(model, view);
  const centers = layout?.get(seg.id);
  // A bare element collection has no plan layout. Only then use the unshifted pitch.
  const count = layout ? centers?.length ?? 0 : inlineCount(segLen / scale, gapPaper);
  const gaps: Array<readonly [number, number]> = [];
  for (let i = 0; i < count; i++) {
    const placed = centers?.[i];
    const centerT = placed?.t ?? (i + 0.5) / count;
    const halfT = (((placed?.gapMm ?? gapPaper) / 2 + padPaperMm) * scale) / segLen;
    gaps.push([Math.max(0, centerT - halfT), Math.min(1, centerT + halfT)]);
  }
  return gaps;
}

/** Shift a normalized segment landing parameter `t` clear of any inline text gap `[t0, t1]`. */
export function avoidInlineCodeT(t: number, gaps: ReadonlyArray<readonly [number, number]>, preferT?: number): number {
  const clamped = Math.max(0.04, Math.min(0.96, t));
  if (gaps.length === 0) return clamped;
  const hit = gaps.find(([g0, g1]) => clamped >= g0 && clamped <= g1);
  if (!hit) return clamped;
  const [g0, g1] = hit;
  const leftOk = g0 >= 0.05 && !gaps.some(([a, b]) => g0 - 1e-4 > a && g0 - 1e-4 < b);
  const rightOk = g1 <= 0.95 && !gaps.some(([a, b]) => g1 + 1e-4 > a && g1 + 1e-4 < b);
  const ref = preferT ?? clamped;
  if (leftOk && rightOk) {
    return Math.abs(g0 - ref) <= Math.abs(g1 - ref) ? g0 : g1;
  }
  if (leftOk) return g0;
  if (rightOk) return g1;
  return clamped;
}

/** The part's drawn cabinet in a section or elevation (drawing-frame millimetres), after its mount. */
function partDrawnOutline(model: Pick<ModelState, "elements">, view: ViewElement, part: Extract<BimElement, { kind: "part" }>): readonly Vec2[] | null {
  const cut = view.props?.section;
  if (!cut) return null;
  const type = model.elements[part.typeId];
  if (type?.kind !== "part_type") return null;
  const box = localBounds(placedGeometry(type, part));
  if (box.max[0] - box.min[0] < 1 && box.max[2] - box.min[2] < 1) return null;
  const level = model.elements[part.levelId];
  const z0 = (level?.kind === "level" ? level.elevationMm : 0) + part.offsetMm;
  const projector = sectionProjector(cut.start, cut.end, cut.direction, cut.depthMm);
  const pts: Vec2[] = [];
  for (const x of [box.min[0], box.max[0]]) {
    for (const y of [box.min[1], box.max[1]]) {
      const w = partToWorld(part, { x, y });
      for (const z of [box.min[2], box.max[2]]) {
        const q = projector.project({ x: w.x, y: w.y, z: z0 + z });
        pts.push({ x: q.u, y: q.v });
      }
    }
  }
  const poly = drawingHull(pts);
  return poly.length >= 3 ? poly : null;
}

/** Nearest point on a part's plan outline (used when dragging a leader dot around a part rim). */
export function snapPointToPartRim(model: Pick<ModelState, "elements">, view: ViewElement, part: Extract<BimElement, { kind: "part" }>, targetModel: Vec2): Vec2 | null {
  const { outline, bounds } = partTagOutline(model, view, part);
  if (!bounds || outline.length === 0) return null;
  const center = { x: (bounds.min.x + bounds.max.x) / 2, y: (bounds.min.y + bounds.max.y) / 2 };
  const dx = targetModel.x - center.x;
  const dy = targetModel.y - center.y;
  const d = Math.hypot(dx, dy);
  const diag = Math.hypot(bounds.max.x - bounds.min.x, bounds.max.y - bounds.min.y) + 50;
  const farTarget = d > 1e-3 ? { x: center.x + (dx / d) * Math.max(d, diag), y: center.y + (dy / d) * Math.max(d, diag) } : { x: center.x + diag, y: center.y };
  return symbolRimPoint(outline, center, farTarget) ?? center;
}

/** The point on an opening's edge nearest one in a section or elevation, or null when its wall is gone. Seen edge on, the opening is a line. */
function openingEdgeInSection(model: Pick<ModelState, "elements">, view: ViewElement, el: Extract<BimElement, { kind: "opening" }>, near: Vec2): Vec2 | null {
  const cut = view.props?.section;
  const host = model.elements[el.hostId];
  const at = pointOf(model, el);
  if (!cut || !at || host?.kind !== "wall") return null;
  const run = Math.hypot(host.end.x - host.start.x, host.end.y - host.start.y) || 1;
  const x = ((host.end.x - host.start.x) / run) * (el.width / 2), y = ((host.end.y - host.start.y) / run) * (el.width / 2);
  const { project } = sectionProjector(cut.start, cut.end, cut.direction, cut.depthMm);
  const a = project({ x: at.x - x, y: at.y - y, z: at.z - el.height / 2 });
  const b = project({ x: at.x + x, y: at.y + y, z: at.z + el.height / 2 });
  const [u0, u1, v0, v1] = [Math.min(a.u, b.u), Math.max(a.u, b.u), Math.min(a.v, b.v), Math.max(a.v, b.v)];
  const p = { x: Math.min(u1, Math.max(u0, near.x)), y: Math.min(v1, Math.max(v0, near.y)) };
  const edges = [{ x: p.x, y: v1 }, { x: p.x, y: v0 }, { x: u0, y: p.y }, { x: u1, y: p.y }];
  return edges.reduce((best, q) => (Math.hypot(q.x - p.x, q.y - p.y) < Math.hypot(best.x - p.x, best.y - p.y) ? q : best));
}

/**
 * Smart leader attachment point in view-model mm:
 * - For a linear run segment: honours explicit `spec.anchorT` (dragged attachment dot), else
 *   auto-offsets default landing points cleanly away from inline system-letter gaps ("CW", "HW", "G").
 * - For a placed part in a plan view: snaps to the outer rim of the rendered plan symbol
 *   (honouring explicit `spec.anchorPoint` when dragged around the rim) so leaders never cross
 *   through a symbol down to its wall-face insertion point.
 * - For a part on a section or elevation: snaps to the drawn body's edge facing the tag,
 *   so a cabinet's leader meets the cabinet rather than the floor under it.
 * - For a wall, roof, railing or other body there: the nearest place that shows (`tagTarget`).
 */
export function tagLeaderTarget(model: Pick<ModelState, "elements">, view: ViewElement | null, spec: TagSpec, towardModel?: Vec2, offset?: Vec2 | null, printed?: Pick<AnnotationDrawContext, "codeCenters" | "scale">): Vec2 | null {
  const origin = tagTarget(model, view, spec, towardModel);
  if (!origin) return null;
  const base = offset ? add(origin, offset) : origin;
  const el = model.elements[spec.elementId];
  if (!el || ("deleted" in el && el.deleted)) return base;

  // Resolve the real host first. A free tip is already in the view, even on a displaced run.
  if (spec.freeEnd) return spec.freeEnd;

  // A saved 3D view: the point the tag names on the body, else the drawn body's edge facing the tag.
  if (view?.viewType === "three_d" && view.props?.camera3d) return tagTargetInView3d(model as ModelState, view, el.id, spec.anchor3d, towardModel) ?? base;

  if (el.kind === "run_segment" && !el.flex) {
    const start = anchorInView(model, view, { elementId: el.id, anchor: "start" });
    const end = anchorInView(model, view, { elementId: el.id, anchor: "end" });
    if (start && end) {
      const a = offset ? add(start, offset) : start;
      const b = offset ? add(end, offset) : end;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len2 = dx * dx + dy * dy;
      if (len2 > 1) {
        if (spec.anchorT !== undefined) {
          const t = Math.max(0, Math.min(1, spec.anchorT));
          return { x: a.x + dx * t, y: a.y + dy * t };
        }
        const rawProj = towardModel ? ((towardModel.x - a.x) * dx + (towardModel.y - a.y) * dy) / len2 : 0.5;
        // Start from projected tag position along the segment interior when within span, else midpoint.
        const initialT = towardModel && rawProj >= 0.08 && rawProj <= 0.92 ? rawProj : 0.5;
        const gaps = inlineCodeGapsOnSegment(model, view, el, 2, printed);
        const clearT = avoidInlineCodeT(initialT, gaps, rawProj);
        return { x: a.x + dx * clearT, y: a.y + dy * clearT };
      }
      // Vertical riser segment viewed in plan (start/end coincide in XY): snap leader to the outer rim of the riser symbol.
      const aim = spec.anchorPoint ?? towardModel;
      if (aim && (!view || view.viewType === "floor_plan" || view.viewType === "ceiling_plan")) {
        const scale = view?.props?.scale ?? 48;
        const symScale = view?.props?.symbolScale ?? 1;
        const minRim = 1.5 * scale * symScale;
        const vx = aim.x - base.x;
        const vy = aim.y - base.y;
        const dist = Math.hypot(vx, vy);
        if (dist > 1e-3) {
          if (el.size.shape === "rect" || el.size.shape === "oval") {
            const hw = Math.max(el.size.width / 2, minRim);
            const hh = Math.max(el.size.height / 2, minRim);
            const tHit = Math.min(Math.abs(vx) > 1e-6 ? hw / Math.abs(vx) : Infinity, Math.abs(vy) > 1e-6 ? hh / Math.abs(vy) : Infinity);
            if (Number.isFinite(tHit)) return { x: base.x + vx * tHit, y: base.y + vy * tHit };
          } else {
            const nominal = "diameter" in el.size ? el.size.diameter : "nominalMm" in el.size ? el.size.nominalMm : el.size.tradeSizeMm;
            const r = Math.max(nominal / 2, minRim);
            return { x: base.x + (vx / dist) * r, y: base.y + (vy / dist) * r };
          }
        }
      }
    }
    return base;
  }

  if (el.kind === "run_fitting") {
    const aim = spec.anchorPoint ?? towardModel;
    if (aim && (!view || view.viewType === "floor_plan" || view.viewType === "ceiling_plan")) {
      const scale = view?.props?.scale ?? 48;
      const symScale = view?.props?.symbolScale ?? 1;
      const r = 1.5 * scale * symScale;
      const vx = aim.x - base.x;
      const vy = aim.y - base.y;
      const dist = Math.hypot(vx, vy);
      if (dist > 1e-3) return { x: base.x + (vx / dist) * r, y: base.y + (vy / dist) * r };
    }
    return base;
  }

  // On a section or elevation the cabinet stands up from the floor. Land the leader on the edge facing the tag.
  if (view && (view.viewType === "section" || view.viewType === "elevation") && el.kind === "part") {
    const outline = partDrawnOutline(model, view, el);
    const aim = spec.anchorPoint ?? towardModel;
    if (outline && aim) {
      const rim = outlineRim(outline, aim);
      if (rim) return rim;
    }
  }

  // An opening's leader lands on its own edge nearest the point named, so a lintel's tag keeps to the head when the opening moves. With no point it goes to the middle.
  if (view && (view.viewType === "section" || view.viewType === "elevation") && el.kind === "opening" && spec.anchorPoint) {
    const edge = openingEdgeInSection(model, view, el, spec.anchorPoint);
    if (edge) return edge;
  }

  if (!view || (view.viewType !== "floor_plan" && view.viewType !== "ceiling_plan")) return base;
  if (el.kind !== "part") return base;
  if (spec.anchorPoint) {
    return snapPointToPartRim(model, view, el, spec.anchorPoint) ?? base;
  }
  if (!towardModel) return base;
  const { outline, bounds } = partTagOutline(model, view, el);
  if (!bounds || outline.length === 0) return base;
  const center = { x: (bounds.min.x + bounds.max.x) / 2, y: (bounds.min.y + bounds.max.y) / 2 };
  return symbolRimPoint(outline, center, towardModel) ?? center;
}

/** Hand-set tips get a square automatic bend in print and in the editor. */
export function tagUsesOrthogonalLeader(spec: TagSpec): boolean {
  return spec.freeEnd !== undefined || spec.anchorT !== undefined || spec.anchorPoint !== undefined;
}

export function drawTag(ctx: AnnotationDrawContext, item: DrawingItem): AnnotationBox[] {
  const spec = item.tag;
  const head = item.points[0];
  if (!spec || !head) return [];
  const { tagStyle, isSpaceTag, textLook, size, columns, lines, colLayout, w, h } = tagHeadLayout(ctx.model, spec);
  const leader = tagHasLeader(ctx.model, spec);
  const at = ctx.toPaper(head);
  const rotation = tagRotationDeg(ctx.model, ctx.view, spec, ctx.toPaper);
  const shape = tagShape(ctx.model, spec);
  const box = tagBoxForSize(item.id, w, h, at, rotation, shape);
  const masked = spec.mask ?? tagStyle?.mask ?? (textLook ? textLook.mask : isSpaceTag);
  // The mask goes down first so the outline and words print over it and the linework drawn before it is hidden.
  if (masked) {
    const under = tagOutline(shape === "none" ? "box" : shape, w, h).map((p) => add(at, turn(p, rotation)));
    ctx.prims.push({ kind: "fill", points: under, grey: 1 });
  }
  if (shape === "box" && rotation === 0) ctx.prims.push({ kind: "rect", at: { x: at.x - w / 2, y: at.y - h / 2 }, size: { x: w, y: h }, pen: "thin" });
  else {
    const outline = tagOutline(shape, w, h).map((p) => add(at, turn(p, rotation)));
    outline.forEach((p, i) => ctx.prims.push({ kind: "line", a: p, b: outline[(i + 1) % outline.length] ?? p, pen: "thin" }));
  }
  if (columns && colLayout) {
    for (const divX of colLayout.dividersX) {
      ctx.prims.push({
        kind: "line",
        a: add(at, turn({ x: divX, y: -h / 2 }, rotation)),
        b: add(at, turn({ x: divX, y: h / 2 }, rotation)),
        pen: "thin",
      });
    }
    const textY = -h / 2 + TAG_PAD_MM / 2 + (size + 1.2) - 0.6;
    columns.forEach((col, i) => {
      const local = { x: colLayout.centersX[i] ?? 0, y: textY };
      ctx.prims.push({
        kind: "text",
        at: add(at, turn(local, rotation)),
        text: col,
        size,
        anchor: "middle",
        ...(rotation !== 0 ? { rotate: rotation } : {}),
        ...(textLook?.bold ? { bold: true } : {}),
        ...(textLook?.italic ? { italic: true } : {}),
        ...(textLook?.fontFamily ? { fontFamily: textLook.fontFamily } : {}),
        ...(textLook?.color ? { color: textLook.color } : {}),
      });
    });
  } else {
    lines.forEach((line, i) => {
      const local = { x: 0, y: -h / 2 + TAG_PAD_MM / 2 + (i + 1) * (size + 1.2) - 0.6 };
      ctx.prims.push({
        kind: "text",
        at: add(at, turn(local, rotation)),
        text: line,
        size,
        anchor: "middle",
        ...(rotation !== 0 ? { rotate: rotation } : {}),
        ...(textLook?.bold ? { bold: true } : {}),
        ...(textLook?.italic ? { italic: true } : {}),
        ...(textLook?.fontFamily ? { fontFamily: textLook.fontFamily } : {}),
        ...(textLook?.color ? { color: textLook.color } : {}),
      });
    });
  }
  const arrow = tagArrowDirection(ctx.model, ctx.view, spec, ctx.toPaper);
  if (arrow) for (const [a, b] of tagArrowSegments(add(at, turn({ x: 0, y: h / 2 + TAG_ARROW_GAP_MM }, rotation)), arrow, Math.min(Math.max(w - TAG_PAD_MM * 2, 6), 12))) ctx.prims.push({ kind: "line", a, b, pen: "thin" });
  if (leader) {
    const toward = spec.elbow !== undefined && spec.elbow !== "auto" ? spec.elbow : head;
    const offset = ctx.runLayout?.offsets.get(spec.elementId) ?? ctx.runLayout?.fittingOffsets.get(spec.elementId);
    const target = tagLeaderTarget(ctx.model, ctx.view, spec, toward, offset, ctx);
    if (target) {
      const to = ctx.toPaper(target);
      if (spec.elbow !== undefined) {
        const useOrtho = tagUsesOrthogonalLeader(spec);
        const path = elbowLeaderPath(box, to, spec.elbow === "auto" ? undefined : ctx.toPaper(spec.elbow), useOrtho ? { orthogonal: true } : undefined);
        if (path) {
          for (const [a, b] of elbowLeaderSegments(path)) ctx.prims.push({ kind: "line", a, b, pen: "thin" });
          const last = path.points[path.points.length - 2] ?? path.points[0] ?? to;
          const tip = path.points[path.points.length - 1] ?? to;
          const end = leaderEndOf(ctx.model, spec);
          if (end !== "none") terminator(ctx.prims, tip, sub(tip, last), end);
        }
      } else {
        const from = straightLeaderStart(box, to);
        if (from) {
          ctx.prims.push({ kind: "line", a: from, b: to, pen: "thin" });
          const end = leaderEndOf(ctx.model, spec);
          if (end !== "none") terminator(ctx.prims, to, sub(to, from), end);
        }
      }
    }
  }
  return [box];
}

/** Paper mm between a tag's words and its arrow below them. */
const TAG_ARROW_GAP_MM = 1.6;

/**
 * Which way (a unit vector on paper) a tag's arrow points along the run it
 * labels: towards the run's lower end for `down_slope`, its higher end for
 * `up_slope`, as the run lies on this view's paper, so a turned plan turns the
 * arrow with it. Null when the style has no arrow, the run is level (within
 * 1 mm end to end) or seen end-on, or the tag isn't on a run.
 */
export function tagArrowDirection(model: Pick<ModelState, "elements">, view: ViewElement | null, spec: TagSpec, toPaper: (p: Vec2) => Vec2): Vec2 | null {
  const kind = styleOfTag(model, spec)?.arrow;
  if (!kind) return null;
  const el = model.elements[spec.elementId];
  if (el?.kind !== "run_segment") return null;
  const dz = el.end.z - el.start.z;
  if (Math.abs(dz) < 1) return null;
  const a = anchorInView(model, view, { elementId: spec.elementId, anchor: "start" });
  const b = anchorInView(model, view, { elementId: spec.elementId, anchor: "end" });
  if (!a || !b) return null;
  const d = sub(toPaper(b), toPaper(a));
  const l = len(d);
  if (l < 1e-6) return null;
  const towardEnd = kind === "down_slope" ? dz < 0 : dz > 0;
  return mul(d, (towardEnd ? 1 : -1) / l);
}

/** An arrow `lengthMm` long centred on `at`, pointing `dir` (unit, paper): the shaft and the two strokes of its head. */
export function tagArrowSegments(at: Vec2, dir: Vec2, lengthMm: number): Array<[Vec2, Vec2]> {
  const tip = add(at, mul(dir, lengthMm / 2));
  const tail = sub(at, mul(dir, lengthMm / 2));
  const n = { x: -dir.y, y: dir.x };
  const head = Math.min(1.8, lengthMm / 3);
  const back = sub(tip, mul(dir, head));
  return [
    [tail, tip],
    [tip, add(back, mul(n, head * 0.45))],
    [tip, sub(back, mul(n, head * 0.45))],
  ];
}

/** A straight leader starts at the box edge and needs more than 1.5 paper mm to print. */
export function straightLeaderStart(box: AnnotationBox, to: Vec2): Vec2 | null {
  const from = edgePoint(box, to);
  return len(sub(to, from)) > 1.5 ? from : null;
}

/** Where a line from a box's centre to `to` leaves the box. */
function edgePoint(box: AnnotationBox, to: Vec2): Vec2 {
  const c = mul(add(box.min, box.max), 0.5);
  const d = sub(to, c);
  const hx = (box.max.x - box.min.x) / 2;
  const hy = (box.max.y - box.min.y) / 2;
  const t = Math.min(Math.abs(d.x) > 1e-9 ? hx / Math.abs(d.x) : Infinity, Math.abs(d.y) > 1e-9 ? hy / Math.abs(d.y) : Infinity, 1);
  return add(c, mul(d, t));
}

// ── Leaders on notes ─────────────────────────────────────────────────────────

/** A leader on paper: from `from` (on the note), through an optional elbow, to `to`, with its arrowhead. */
export function leaderPrims(from: Vec2, to: Vec2, elbow: Vec2 | undefined, arrow: (typeof LEADER_ARROWS)[number] | undefined): Array<[Vec2, Vec2]> {
  const pts = elbow ? [from, elbow, to] : [from, to];
  const segs: Array<[Vec2, Vec2]> = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (a && b) segs.push([a, b]);
  }
  const last = pts[pts.length - 2] ?? from;
  const d = sub(to, last);
  const l = len(d);
  if (l < 1) return segs;
  const u = mul(d, 1 / l);
  const n = { x: -u.y, y: u.x };
  const head = Math.min(2.5, l / 3);
  switch (arrow ?? "arrow") {
    case "arrow":
    case "filled_arrow":
      segs.push([to, add(sub(to, mul(u, head)), mul(n, head * 0.35))], [to, sub(sub(to, mul(u, head)), mul(n, head * 0.35))]);
      break;
    case "tick": {
      const t = mul(add(u, n), 1);
      segs.push([sub(to, t), add(to, t)]);
      break;
    }
    case "dot":
    case "filled_dot": {
      const r = 0.6;
      for (let i = 0; i < 8; i++) {
        const a0 = (i * Math.PI) / 4;
        const a1 = ((i + 1) * Math.PI) / 4;
        segs.push([add(to, { x: r * Math.cos(a0), y: r * Math.sin(a0) }), add(to, { x: r * Math.cos(a1), y: r * Math.sin(a1) })]);
      }
      break;
    }
    case "none":
      break;
  }
  return segs;
}

/** A leader on paper as full drawing primitives, including solid filled NCS arrowheads and dots. */
export function leaderPrimitives(from: Vec2, to: Vec2, elbow: Vec2 | undefined, arrow: (typeof LEADER_ARROWS)[number] | undefined, symbols?: GraphicsSymbols): Primitive[] {
  const kind = arrow ?? "arrow";
  if (kind !== "filled_arrow" && kind !== "filled_dot") {
    return leaderPrims(from, to, elbow, kind).map(([a, b]) => ({ kind: "line", a, b, pen: "thin" }));
  }
  const pts = elbow ? [from, elbow, to] : [from, to];
  const out: Primitive[] = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (a && b) out.push({ kind: "line", a, b, pen: "thin" });
  }
  const last = pts[pts.length - 2] ?? from;
  const d = sub(to, last);
  const l = len(d);
  if (l < 1) return out;
  const u = mul(d, 1 / l);
  const n = { x: -u.y, y: u.x };
  if (kind === "filled_arrow") {
    const head = Math.min(symbols?.arrowLengthMm ?? 2.6, l / 2.5);
    const back = sub(to, mul(u, head));
    const half = head * (symbols ? symbols.arrowWidthMm / symbols.arrowLengthMm / 2 : 0.28);
    out.push({ kind: "fill", points: [to, add(back, mul(n, half)), sub(back, mul(n, half))], grey: 0 });
  } else {
    const r = 0.65;
    out.push({
      kind: "fill",
      points: Array.from({ length: 10 }, (_, i) => add(to, { x: r * Math.cos((i * Math.PI) / 5), y: r * Math.sin((i * Math.PI) / 5) })),
      grey: 0,
    });
  }
  return out;
}
