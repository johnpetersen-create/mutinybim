import { forEachRingEdge } from "../placement/area-pieces";
import { keepDrawnFaces } from "./section-covered";
import { placedTagFilter } from "../annotation/keynotes";
import { annotationWindow, inAnnotationWindow, type AnnotationWindow } from "./annotation-window";
import { ceilingInSection, sectionFrame, slabSectionCuts, crossing, sectionGridOffsets } from "./section-cuts";
import { disciplineTone, elementHeightRange, viewElementDisplay, organizationDisplay, organizationStanding, levelElements, viewFloor, ownFloor, otherLevelReach, otherLevelFloors, drawnOffTheirLevel, screenedFloorUnderlay, STOREY_REACH_MM, planAutoTopLimit, leftOutOfDisciplineView, visibleViewLevelElements, planViewRangeExcludes, planHeightRangeExcludes, planCutLeavesOut, planCutHeightMm, planAutoTopLimitForLevels, planReachRange, otherLevelElementsInRange, planTagDrawn } from "./view-visibility";
export { elementInkIn, type ElementInk, type ElementInkRule, disciplineTone, viewElementDisplay, leftOutOfDisciplineView, viewLevelElements, visibleViewLevelElements, planHeightRange, planViewRangeExcludes, planCutLeavesOut, planAutoTopLimitForLevels, planReachRange, otherLevelElementsInRange, planTagDrawn } from "./view-visibility";
import { elevationText, lengthText, paperSizeText, pitchText, unitSystemOf, type UnitSystem } from "../display-units";
import { activeCategoryRegistry, isRepetitiveDevicePartCategory, type CategoryRegistry } from "../categories/registry";
import { activePackSet, modelInForce, withDefaultModelStatePacks, withModelInForce, withModelStatePacks } from "../packs/scope";
import type { PackSet } from "../packs/set";
import { registerRevisionCarry } from "../revision-carry";
import { disciplineCovers, disciplineListCovers } from "../disciplines/registry";
import { drawnDisciplinesOf } from "../import/imported-disciplines";
import { memberCategoryOf } from "../annotation/members";
import { linkedAnchorModelsOf, withLinkedReferenceModels } from "../reference-geometry/linked-anchors";
import { siteImageryCorners, siteOf } from "../site";
import { OVERHANG_TOLERANCE_MM, frameOverhang, sheetDrawingArea, type ViewportOverhang } from "../layout/sheet-layout";
import { viewRotationDeg } from "./north";
import { drawTitleBlock } from "./title-block";
import { columnSectionHolePlan, columnSectionPlan } from "../elements/member-section";
import { TITLE_BLOCK_MIN_CAP_MM, fitTitleBlockText, type TitleBlockFitRecord } from "./title-block-fit";
import { withSheetFieldValues } from "../project-parameters";
import { documentIndex, viewContentItems, viewportAnchorSize } from "../commands/views";
import { TEXT_WIDTH_PER_CHAR, effectiveCrop, rectCenter, viewWindow, windowPaperSize, type Rect } from "../crop";
import {
  DEFAULT_RCP_CUT_HEIGHT_MM,
  DEFAULT_DETAIL_SCALE,
  DEFAULT_PLAN_SCALE,
  profileStationStyle,
  resolveViewElement,
  resolveViewProps,
  sheetPaperSize,
  type CutFill,
  type CutPattern,
  type DetailLevel,
  type DrawingItem,
  type ViewCategory,
  type Viewport,
  type VisualStyle,
  fillsFaces,
} from "../documents";
import { add, length, perp, rotatePlanVector, scale, segmentSpansInOutline, sub, unit } from "../geometry";
import { modelLevels, viewFloorMm, viewLevelNames, viewModelLevel } from "../levels";
import { allUnderlays, spacesOnLevel } from "../spaces/space-index";
import { outlineAreaMm2, spaceOutlines } from "../spaces/space-geometry";
import type { Space } from "../spaces/types";
import { distanceToOutline } from "../propose/perimeter";
import { underlayMatchesPlanView, underlayMatchesSectionView, underlayWorldGeometry } from "../spaces/underlay-plane";
import { resolveUnderlayVectors, UNDERLAY_VECTORS_KIND } from "../spaces/underlay-vectors";
import { anchorOf } from "../model";
import { noteAlignColumnFor, noteAlignGroupColumns, noteDrawing, noteWordsIn, textBlockCorners, textBlockFor, type TextBlock } from "../annotation/text-note";
import { textMaskReach } from "./printed-text";
import { registerPlanCenters, type InlineCenters } from "../annotation/inline-codes";
import { runLineCode } from "../routing/service-line-code";
import { evaluateChart } from "../charts/evaluate";
import type { ChartReads } from "../charts/contract";
import { chartReadsChange, chartViewPrimitives } from "../charts/view";
import { figureFrame, figurePrimitives, type SheetImage } from "../annotation/figures";
import { layoutMarkupLabels, markupBounds, markupTouchesPolygon, markupToPrimitives, projectMarkupToPaper, type MarkupLabel } from "../annotation/markups";
import { DOCUMENT_ZONE, GLOBAL_LEVEL, partitionOf } from "../partition";
import { drawingCaps, withDrawingCapitals } from "../annotation/drawing-caps";
import { organizationOf, displayContextOf, resolveTextStyle, type DisplayResolver } from "../organization/model";
import type { PhaseStanding } from "../organization/standing";
import { clipSegment } from "../reference";
import { applyReferenceDisplayForView, resolveReferenceDisplay } from "../reference-display";
import { elementsOfKind, readonlyElementValues } from "../store";
import { resolveGraphicStyle, sectionStyleLookup, sheetGraphicStyleUse, type ResolvedGraphicStyle } from "./graphic-style";
import { DEFAULT_PARTITION, type BimElement, type ElementId, type Level, type ModelState, type Sheet, type Vec2, type ViewElement } from "../types";
import { facesInSight, paintOrder } from "./paint-order";
import { joinConvexPieces } from "../placement/join-pieces";
import { FaceIndex, atDrawingScale, isoProjector, planProjector, projectSolid, projectSolidFaces, splitHidden, type Face, type ProjEdge, type ProjectedSolid, type Projector, type ProjPoint } from "./projection";
import { CutBodies, drawnByMark, drawsEdges, embeddedCut, embeddedShown, markBoxes, outlineEdges, type EmbeddedCut, type EmbeddedShown, type Stretch } from "./embedded";
import { dashOf, fillHexToGrey, graphicSegments, penOf, planGraphicsContext, planGraphicsOf, planKeyOf } from "./plan-graphics";
import { isProjectAssetRecord, resolveElementFaceMaterials, resolveElementMaterial } from "../materials";
import { kindRowOf, storedField } from "../kinds";
import { activeClassRegistry } from "../registry";
import { classSolidsFace, hasClassSolids } from "../kinds/class-solids-point";
import { classPlanKeyDiscipline } from "../registry/class-plan-graphics-point";
import { isKernelElementKind } from "../registry/element-kinds";
import type { PlanGraphic, PlanGraphicsContext, SectionGraphic } from "../registry/kind-row-faces";
import {
  drawReferenceLayers,
  feetInches,
  type Pen,
  type Primitive,
  type PrimitiveSource,
  type SheetClipRegion,
  type SheetItemBox,
  type SheetReference,
  type SheetScene,
  type TagPlacement,
  type Tone,
} from "./sheet";
import { addSource } from "./primitive-source";
import { DEFAULT_PLAN_CROSSING_GAP_MM, breakPlanLineCrossings } from "./plan-crossings";
import { buildStackedRunCalloutLines, computePlanRunLayout, type StackedRunGroup, type StackedRunLayout } from "./stacked-runs";
import { expandStructuredTableBlocks, type SheetObstacleRect } from "./table-blocks";
import { renderLegendBlockPrimitives } from "./legend-block";
import { renderKeynotesBlockPrimitives } from "./keynote-block";
import { renderSpecSheetBlock, renderSpecSheetBlockPrimitives } from "./spec-sheet";
import type { SheetTableGraphics } from "./table-graphics";
import { drawProfileView } from "./profile-view";

export * from "./plan-crossings";
export * from "./table-blocks";
export * from "./legend-block";
export * from "./table-graphics";
export * from "./keynote-block";
import { loadPointPosition, loadPointsOnHost } from "../load-points/model";
import { scheduleReadKinds } from "../schedules/rows";
import { formScheduleRow } from "../schedules/forms/evaluate";
import { completeModel } from "../schedules/forms/support";
import { drawScheduleViewport, scheduleSectionOf } from "../schedules/sections";
import { drawScheduleView } from "../schedules/view";
import { defaultTagStyleFor, dimensionPoints, paperTextWidth, drawDimension, drawTag, tagColumns, tagHasLeader, tagItemBox, tagLines, type AnnotationDrawContext } from "../annotation/annotations";
import { annotation3dState, noteIn3dView } from "../annotation/view3d-anchors";
import { annotationReads, leadersOf, noteIn2dView, noteReferenceProblems } from "../annotation/anchor-resolution";
import { obstaclesFromScene, reportLeaderRoute, routeLeader } from "../annotation/leader-routing";
import { sheetAnnotationReferenceProblems } from "./annotation-ref-check";
import { BREAKABLE_SHAPES, breakCuts, cutPrimitive, cutsOfItem } from "./break-cuts";
import type { EarthContacts } from "./material-graphics";
import { graphicsProfileOf, profiledPrimitive, sheetGraphicsProfileProblems, type GraphicsProfile } from "./graphics-profile";
import { PATTERN_DASH, categoryOf, drawDetailItem, hatchSegments, inkDrawingLines, itemPath, type HatchPattern } from "../annotation/detailing";
import { INSTALL_STATUS_HATCHES, installStatusClassMap } from "../construction/install-status-filter";
import { isPlannedDate } from "../construction/stage-dates";
import { isAnnotationShape, styledItemPlan, type StyledItemPlan } from "./graphic-style-items";
import type { RoomLabelFormat, SheetRevision } from "../documents";
import type { RunFitting, RunPoint } from "../routing/types";
import { paddedLabelBox, PageExtent, resolvePartPlan } from "./part-outline";
import { type HandPlacedLabels, type MovedLabelSpot, PartLabelIndex, autoPartMark, drawPartClearancesBatch, drawPartSymbol, drawRiseDropSymbol, drawRunFitting, drawRunSegment, drawsCentreline, isSingleLineRun, partPlanOutline, type BatchedClearanceZone, type PartLabelBox, type RiseDropSymbolOptions, type TextDrawStyle, type UnresolvedPartMark } from "./runs";
import { boxAround, boxCorners, halfInModel, pageAxes, pageBoxInWindow, pageCornersInModel, pageIsSquare, UNTURNED, type PageAxes } from "./page-axes";
import { partClearances } from "../spatial";
import { clearanceLabel, type PlacedClearance } from "../part-model/clearance";
import { partGeometryEpoch } from "../part-model/mesh-provider";
import { marksSupports } from "../parts";
import { textUnderColour } from "./text-over-colour";
import { flexPlanPoints, flexPoints } from "../routing/flex";
import { isPlumbRiserSegment } from "../routing/geometry";
import { collectRiserSpine } from "../routing/run-direction";
import { INSULATION_DASH, insulationSectionCuts } from "./insulation";
import { draftingItemShown, insulationHiddenInView } from "../view-categories";
export { draftingItemShown } from "../view-categories";
import { elementCategoryChain, elementIsEmbedded, elementLook, elementViewCategory, fullInkById, halftoneById, hatchedById, hiddenById } from "../categories/element";
import { draftingCategoryId } from "../categories/registry";
import { DEFAULT_LOOK, categoryLook, hasCategoryOverrides, lookTone, resolveChain, type CategoryLook } from "../categories/resolve";
import { SYSTEM_LINE_PATTERNS, SYSTEM_PATTERN_DASH } from "../routing/system-graphics";
import { layerJointPoint, layerJointsOf } from "../joins/layer-joints";
import { lineJoinsOf } from "../joins/solve";
import { BUILDING_ROLE, drawnSolid, elementSolid, hasSolidBody, hull2, kindHasBody, planPointsOf, solidInFinishes, viewSolid3d, type ElementSolid, type SolidRole } from "./solids";
import { readableSlab, slabSlopeGradient } from "../placement/slab-top";
import { readSlabEdgeThickenings } from "../placement/slab-edge-thickening";
import { planBoxesMeet, planBoxOf, solidInPlanBox, reachesPlanBox, type PlanBox } from "./plan-bounds";
import { cameraProjector, projectSolidInBox } from "./view3d-drawing";
import { SurfaceInks, type FaceInk } from "./surface-ink";
import { boxAabb, boxAtEveryHeight, boxKeepPlanes, boxOverRect, defaultCamera, elementFloorMm, viewCropBox3d } from "../view3d";
import type { LinkedSurfaceSource } from "../surfaces/surfaces-at";
import { linkedContextSolids } from "./linked-3d";
import { replacedGlobalIds } from "../import/replaced-links";
import { importSourceOf } from "../import/source-of";
import { drawViewGraphics } from "../layout/view-graphics-point";
import { GRID_HEAD_STUB_MM, gridHeadKey, layoutGridHeads, sectionGridHeadXs, type GridHeadLayout, type GridHeadInput } from "../annotation/grid-heads";
import { drawCallout, drawElevationMark, drawSectionMark, GRID_BUBBLE_RADIUS_MM, gridBubbleEndpoints, planMarkTest, planReferenceClip, planReferenceViews, referencingSheet, viewTitleInk } from "../annotation/callouts";
import { clipPolygonToConvex, clipPolygonToPieces, clipSegmentToPolygon, pointInPolygon } from "./polygon-clip";
import { modelFills, proofViewports, withoutHiddenLines, type ProofViewports, type ProofViewport } from "./proof-viewports";
import { cutHatchLines, cutRegionsOf, type CutRegion } from "./cut-materials";
import { GRID_LINE_DASH, gridArcMarks } from "../annotation/grid-arc-marks";
import { gridArcOf } from "../datums/grid-curve";
import { inkGreyTextOnFills } from "./text-ground";
import { typicalCopiesOf } from "../organization/typicals";
import { fieldBlockTextBlockWithRecords, type FrozenBlocks } from "../blocks/sheet-block";
import { BLOCK_DEPENDENCY_POINT, type BlockDependencyDef } from "../blocks/dependency-point";
import { calcSheetTemplate } from "../calc-sheets/point";
import { renderFieldBlockWithRecords } from "../blocks/render";
import { renderTableBlockWithRecords } from "../blocks/table-block";
import { recordSetPlanWithHash, recordSetChangesWithHash, renderRecordSetTableWithHash } from "./record-set";
import { printSceneHash } from "./print-hash";
import type { ContentDigest } from "../authorship/canonical";
import { hostIdOf } from "../qto/hosted";
import type { PartInstance } from "../types";
import type { Ceiling } from "../ceilings/types";
import { ceilingForm, ceilingGrid, ceilingHeightText, ceilingSlope, isOpenToStructure, TILE_2FT_MM, TILE_4FT_MM } from "../ceilings";
import { openingDirection, openingSillMm } from "../hosting/rows";

/**
 * Drawing views and sheets from the model's view, sheet, viewport and drawing
 * elements. Plans draw what is on their level inside the crop region; sections
 * cut walls, slabs and ducts along the cut line; 3D views draw an isometric
 * outline; detail views draw their own drawing-only linework. Sheets draw each
 * viewport at its scale plus the sheet's notes, lines, rectangles, clouds and
 * title block. The scene graph is the same one the SVG and PDF writers use.
 */

const FT = 304.8;

/** Linked-model linework per view id (cut on the server from the linked IFC at the view's level and cut height). */
export type ViewBackgrounds = Readonly<Record<string, readonly SheetReference[]>>;

export interface SheetDrawOptions {
  /** The project's name, printed as PROJECT unless the sheet's own `project_name` field says otherwise. */
  readonly projectName: string;
  /** The project's number, printed as PROJECT NO. unless the sheet's own `project_number` field says otherwise. */
  readonly projectNumber?: string;
  /** The firm named at the head of the title block, unless the sheet's own `firm_name` field says otherwise. */
  readonly firmName?: string;
  readonly backgrounds?: ViewBackgrounds;
  /**
   * Linked models (the host's linked index, `LinkedSurfaceSource`) drawn as
   * halftone context in saved 3D views (`linked-3d.ts`), within each view's
   * crop box and as each view's linked-model display allows. Absent: none.
   */
  readonly linked3d?: readonly LinkedSurfaceSource[];
  /** Issued copies: block id → the rendered value frozen at issue. Absent: live. */
  readonly frozenBlocks?: FrozenBlocks;
  /** A library title block's project address, state (picks the firm's registration number), owner and consultants by role, and seal statement; the sheet's own fields win. */
  readonly projectAddress?: string;
  readonly projectState?: string;
  readonly consultants?: Readonly<Record<string, string>>;
  readonly sealStatement?: string;
  /** Draw sheet review markups on top of the sheet (default false so issued permit prints stay clean; true for check sets & agent review images). */
  readonly includeMarkups?: boolean;
  /** Include resolved/cleared review markups when `includeMarkups` is true (default false). */
  readonly includeResolvedMarkups?: boolean;
  /** Say what each primitive draws (`PrimitiveSource`), for a writer that keeps layers, dimensions and viewports. Such a scene is built fresh, never cached. */
  readonly traceSources?: boolean;
}

/** Where a view sits on paper: the frame centre and size, the scale, and the model point at the centre. */
export interface ViewFrame {
  readonly center: Vec2;
  readonly size: Vec2;
  readonly scale: number;
  /** In the view's own drawing frame: plan x/y, section along-cut/elevation, 3D isometric u/v. */
  readonly modelCenter: Vec2;
  /** Degrees counter-clockwise the drawing turns about `modelCenter` (true-north plans). Absent: 0. */
  readonly rotationDeg?: number;
  /** Paper size of the unturned window, when it differs from `size` (a turned plan's frame is the turned window's bounds). */
  readonly windowSize?: Vec2;
  /** Paper-mm adjustment for an unpositioned title when the frame overhangs the sheet. */
  readonly defaultTitleOffsetMm?: Vec2;
  /** The viewport whose section of a split schedule this frame holds. Its size is zero while no rows reach it. Absent: the whole view. */
  readonly scheduleViewportId?: string;
}

function turn(v: Vec2, deg: number): Vec2 {
  if (!deg) return v;
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return { x: v.x * c - v.y * s, y: v.x * s + v.y * c };
}

/** A frame for a window at a scale, turned by `rotationDeg`: the frame on paper bounds the turned window. */
export function turnedFrame(center: Vec2, window: Rect, scale: number, rotationDeg: number): ViewFrame {
  const size = windowPaperSize(window, scale);
  const modelCenter = rectCenter(window);
  if (!rotationDeg) return { center, size, scale, modelCenter };
  const a = (rotationDeg * Math.PI) / 180;
  const c = Math.abs(Math.cos(a));
  const s = Math.abs(Math.sin(a));
  return { center, size: { x: size.x * c + size.y * s, y: size.x * s + size.y * c }, scale, modelCenter, rotationDeg, windowSize: size };
}

export function viewScale(view: ViewElement): number {
  if (view.viewType === "profile") return view.props?.profile?.horizontalScale ?? view.props?.scale ?? 600;
  if (view.viewType === "chart") return 1;
  return view.props?.scale ?? (view.viewType === "detail" ? DEFAULT_DETAIL_SCALE : DEFAULT_PLAN_SCALE);
}

/** What the view shows (crop box, or all content with crop off) and its window in the view's drawing frame. */
export function viewCropAndWindow(model: ModelState, view: ViewElement): { crop: Rect; window: Rect } {
  const crop = effectiveCrop(model, view, viewContentItems(model, view));
  return { crop, window: viewWindow(view, crop, model) };
}

/** The view's model window centre in its own drawing frame. */
export function viewModelCenter(model: ModelState, view: ViewElement): Vec2 {
  return rectCenter(viewCropAndWindow(model, view).window);
}

export function modelToPaper(frame: ViewFrame, p: Vec2): Vec2 {
  const d = turn({ x: p.x - frame.modelCenter.x, y: p.y - frame.modelCenter.y }, frame.rotationDeg ?? 0);
  return { x: frame.center.x + d.x / frame.scale, y: frame.center.y - d.y / frame.scale };
}

export function paperToModel(frame: ViewFrame, p: Vec2): Vec2 {
  const d = turn({ x: (p.x - frame.center.x) * frame.scale, y: -(p.y - frame.center.y) * frame.scale }, -(frame.rotationDeg ?? 0));
  return { x: frame.modelCenter.x + d.x, y: frame.modelCenter.y + d.y };
}


interface Painter extends AnnotationWindow {
  readonly missingPlanParts?: string[];
  readonly prims: Primitive[];
  /** Filled surfaces and poche, printed under the view's linework. */
  readonly fills: Primitive[];
  readonly tags: TagPlacement[];
  /** Model window in the view's drawing frame: linework is clipped to it. */
  readonly min: Vec2;
  readonly max: Vec2;
  /** The plan crop (3D views filter what they draw by it). */
  readonly crop: Rect;
  readonly scale: number;
  readonly toPaper: (p: Vec2) => Vec2;
  /** The axes its words are upright on. */
  readonly page: PageAxes;
  /** Notes drawn in this view, laid out (they print through the text writers, not as primitives). */
  readonly blocks: TextBlock[];
  /** Reuse the displayed runs for the annotation pass at this viewport scale. */
  runLayout?: StackedRunLayout;
  codeCenters?: InlineCenters;
  /** Dash for the element being drawn (demolished, by the view's phase filter); undefined draws solid. */
  dash: readonly number[] | undefined;
  /** Set when a view had too many crossing faces to put in order (`PaintOrder.limited`). */
  facesUnordered?: true;
  /** Primitives intentionally drawn into the annotation margin past the model crop box (e.g. grid bubbles). */
  readonly unclipped?: Set<Primitive>;
  /** What is being drawn now, when the scene traces its sources. */
  readonly trace?: SourceTrace;
  /** Leave out every line that would have to be tested for what hides it (`withoutHiddenLines`). */
  readonly noHiddenLines?: boolean;
}

/** What the painter is drawing now. Its lists put it on every primitive they take. */
interface SourceTrace {
  now?: PrimitiveSource;
}

/**
 * A list that adds what is being drawn to each primitive it takes. Drawing code across the kernel appends to a plain
 * array, and a dimension reads its source back as it draws, so the source goes on at `push`. The caller's object is
 * left alone: to remember a primitive by identity (`unclipped`), read it back from the list.
 */
function tracedList(trace: SourceTrace): Primitive[] {
  const list: Primitive[] = [];
  list.push = (...items) => {
    for (const item of items) list[list.length] = trace.now && !item.source ? { ...item, source: trace.now } : item;
    return list.length;
  };
  return list;
}

/** Say what the next primitives draw: a model element, a placed annotation, or neither. */
function drawing(p: Painter, source?: PrimitiveSource): void {
  if (p.trace) p.trace.now = source;
}

function drawingWindow(frame: ViewFrame, view: ViewElement) {
  const window = frame.windowSize ?? frame.size;
  const half = { x: (window.x * frame.scale) / 2, y: (window.y * frame.scale) / 2 };
  const min = sub(frame.modelCenter, half);
  const max = add(frame.modelCenter, half);
  return { min, max, ...annotationWindow(view, { min, max }, frame.scale), toPaper: (p: Vec2) => modelToPaper(frame, p) };
}

function painter(prims: Primitive[], fills: Primitive[], tags: TagPlacement[], frame: ViewFrame, view: ViewElement, crop: Rect, blocks: TextBlock[], unclipped?: Set<Primitive>, trace?: SourceTrace): Painter {
  return {
    prims,
    fills,
    tags,
    ...drawingWindow(frame, view),
    crop,
    scale: frame.scale,
    page: pageAxes(frame.rotationDeg),
    blocks,
    dash: undefined,
    ...(unclipped ? { unclipped } : {}),
    ...(trace ? { trace } : {}),
  };
}

interface RunLineMeta {
  readonly group: string;
  readonly elevationMm: number;
}

/** Draw the grade arrow within a continuous strip of floor material. */
function drawSlabSlopeArrow(p: Painter, outline: readonly Vec2[], gradient: Vec2, tone: Tone, holes?: readonly (readonly Vec2[])[]): void {
  const rise = Math.hypot(gradient.x, gradient.y);
  if (!(rise > 0)) return;
  const u = { x: gradient.x / rise, y: gradient.y / rise };
  const n = { x: -u.y, y: u.x };
  const center = centroidOf(outline);
  let lo = Infinity;
  let hi = -Infinity;
  for (const q of outline) {
    const s = (q.x - center.x) * u.x + (q.y - center.y) * u.y;
    if (s < lo) lo = s;
    if (s > hi) hi = s;
  }
  const start = add(center, scale(u, lo));
  const end = add(center, scale(u, hi));
  let offset = 0, span = 0;
  for (const [s0, s1] of segmentSpansInOutline(outline, start, end, holes)) {
    if (s1 - s0 > span) {
      offset = s0;
      span = s1 - s0;
    }
  }
  if (!span) return;
  // On a long ramp leave the midpoint clear for a cross-section marker.
  const c = add(start, scale(u, offset + span / (span > 80 * p.scale ? 3 : 2)));
  const half = Math.min(12 * p.scale, span * 0.4);
  const tail = { x: c.x - u.x * half, y: c.y - u.y * half };
  const tip = { x: c.x + u.x * half, y: c.y + u.y * half };
  const head = Math.min(2 * p.scale, half / 2);
  lineIn(p, tail, tip, "thin", tone);
  lineIn(p, { x: tip.x - u.x * head + n.x * head * 0.5, y: tip.y - u.y * head + n.y * head * 0.5 }, tip, "thin", tone);
  lineIn(p, { x: tip.x - u.x * head - n.x * head * 0.5, y: tip.y - u.y * head - n.y * head * 0.5 }, tip, "thin", tone);
  const label = { x: c.x + n.x * 2.5 * p.scale, y: c.y + n.y * 2.5 * p.scale };
  textIn(p, label, `UP ${(Math.round(rise * 1000) / 10).toFixed(1)}%`, 2.5, "middle", tone, { mask: true });
}

function lineIn(p: Painter, a: Vec2, b: Vec2, pen: Pen, tone: Tone, explicitDash?: readonly number[], runMeta?: RunLineMeta, color?: string): void {
  const dash = explicitDash ?? p.dash;
  const clipped = clipSegment(a, b, p.min, p.max);
  if (!clipped) return;
  const run = runMeta ? { runGroup: runMeta.group, runElevationMm: runMeta.elevationMm } : undefined;
  // An add-on can colour its plan strokes without making them routed lines.
  const meta = color ? { ...(run ?? { authoredInk: true }), color } : run;
  if (p.clipPoly) {
    for (const seg of clipSegmentToPolygon(clipped[0], clipped[1], p.clipPoly)) {
      const prim: Primitive = { kind: "line", a: p.toPaper(seg[0]), b: p.toPaper(seg[1]), pen, ...(tone !== "ink" ? { tone } : {}), ...(dash ? { dash } : {}), ...meta };
      p.prims.push(prim);
    }
    return;
  }
  const prim: Primitive = { kind: "line", a: p.toPaper(clipped[0]), b: p.toPaper(clipped[1]), pen, ...(tone !== "ink" ? { tone } : {}), ...(dash ? { dash } : {}), ...meta };
  p.prims.push(prim);
}

function circleIn(p: Painter, center: Vec2, radius: number, pen: Pen, tone: Tone, explicitDash?: readonly number[]): void {
  if (radius <= 0) return;
  if (center.x + radius < p.min.x || center.x - radius > p.max.x || center.y + radius < p.min.y || center.y - radius > p.max.y) return;
  const dash = explicitDash ?? p.dash;
  // When the circle straddles the crop boundary (or when a polygonal crop is active), clip as fine segments so nothing extends past the crop.
  if (p.clipPoly || center.x - radius < p.min.x || center.x + radius > p.max.x || center.y - radius < p.min.y || center.y + radius > p.max.y) {
    const steps = 28;
    for (let i = 0; i < steps; i++) {
      const a0 = (i / steps) * Math.PI * 2;
      const a1 = ((i + 1) / steps) * Math.PI * 2;
      lineIn(p, { x: center.x + radius * Math.cos(a0), y: center.y + radius * Math.sin(a0) }, { x: center.x + radius * Math.cos(a1), y: center.y + radius * Math.sin(a1) }, pen, tone, dash);
    }
    return;
  }
  p.prims.push({ kind: "circle", at: p.toPaper(center), r: radius / p.scale, pen, ...(tone !== "ink" ? { tone } : {}), ...(dash ? { dash } : {}) });
}

/** Use the same clipped bubble geometry for drawing a grid and reserving its labels. */
function planGridBubbles(view: ViewElement, p: Painter, el: Extract<BimElement, { kind: "grid" }>) {
  if (gridArcOf(el)) return null;
  if (p.clipPoly && clipSegmentToPolygon(el.start, el.end, p.clipPoly).length === 0) return null;
  return gridBubbleEndpoints(el.start, el.end, p.scale, p.min, p.max, p.toPaper, view.props?.gridHeadOffsetsMm?.[el.id]);
}

/** The annotation margin can hold a mark, but it must not pull an off-sheet part into the plan. */
function partAnchorVisible(p: Painter, at: Vec2): boolean {
  return at.x >= p.min.x && at.x <= p.max.x && at.y >= p.min.y && at.y <= p.max.y &&
    (!p.clipPoly || pointInPolygon(at, p.clipPoly, 1e-3));
}

function inside(p: Painter, at: Vec2): boolean {
  return inAnnotationWindow(p, at);
}

/** Whether all of a box on the page lies where notes may sit, clear of every edge of the window and of the crop polygon. */
function pageBoxFits(p: Painter, box: Rect): boolean {
  const { page, clipPoly } = p;
  if (!pageCornersInModel(page, box).every((q) => inside(p, q))) return false;
  if (!clipPoly) return true;
  // A notch can cut in between the corners.
  const reach = Math.max(p.annotationCropReach, 1e-3);
  const min = { x: box.min.x + reach, y: box.min.y + reach };
  const max = { x: box.max.x - reach, y: box.max.y - reach };
  return min.x >= max.x || min.y >= max.y || !clipPoly.some((q, i) => clipSegment(page.to(clipPoly.at(i - 1) ?? q), page.to(q), min, max));
}

/** The whole printed text (not just where it starts) lies where notes may sit, so nothing prints past the crop. `rotationDeg`: turned about its anchor, counter-clockwise on the page. */
function textFits(p: Painter, at: Vec2, text: string, size: number, anchor: "start" | "middle" | "end", measuredWidth = 0, rotationDeg = 0): boolean {
  const w = Math.max(measuredWidth, text.length * size * TEXT_WIDTH_PER_CHAR * p.scale);
  const { x, y } = p.page.to(at);
  const x0 = anchor === "start" ? x : anchor === "middle" ? x - w / 2 : x - w;
  const box = { min: { x: x0, y }, max: { x: x0 + w, y: y + size * p.scale } };
  const turned = (q: Vec2) => add({ x, y }, rotatePlanVector(sub(q, { x, y }), rotationDeg));
  const inWindow = (b: Rect) => pageBoxInWindow(p.page, b, p.noteMin, p.noteMax);
  if (!(rotationDeg ? boxCorners(box).map(turned).every((q) => inWindow({ min: q, max: q })) : inWindow(box))) return false;
  if (p.clipPoly) {
    const tol = p.annotationCropReach > 0 ? p.annotationCropReach : 1e-3;
    if (!pointInPolygon(p.page.from(turned({ x: x0 + w / 2, y: y + (size * p.scale) / 2 })), p.clipPoly, tol)) return false;
  }
  return true;
}

const around = (c: Vec2, hx: number, hy: number): Rect => ({ min: { x: c.x - hx, y: c.y - hy }, max: { x: c.x + hx, y: c.y + hy } });

/** How far to move a box on the page, in the model, to bring it whole into the window: nothing when it is already in. */
function shiftIntoWindow(p: Painter, box: Rect): Vec2 {
  const { min, max } = boxAround(pageCornersInModel(p.page, box));
  const shift = (lo: number, hi: number, from: number, to: number) => (lo < from ? from - lo + 0.01 : hi > to ? to - hi - 0.01 : 0);
  return { x: shift(min.x, max.x, p.noteMin.x, p.noteMax.x), y: shift(min.y, max.y, p.noteMin.y, p.noteMax.y) };
}

/** Keep the entire line break, including the air around the lettering, clear of junctions. */
function inlineCodeBox(p: Painter, at: Vec2, size: number, modelAngleDeg: number, gapMm: number, snug: boolean): PartLabelBox | undefined {
  const box = codeBox(p, at, size, modelAngleDeg, gapMm, snug);
  return pageBoxFits(p, box) ? { ...box, words: true } : undefined;
}

function codeBox(p: Painter, at: Vec2, size: number, modelAngleDeg: number, gapMm: number, snug: boolean): Rect {
  const halfW = (gapMm * p.scale) / 2;
  // The centered mask covers capitals and descenders, plus its vertical margins.
  const { above, below } = textMaskReach(size);
  const halfH = (snug ? size + above + below : size) * p.scale / 2;
  const pad = snug ? 0 : p.scale * 0.8;
  const onPage = halfInModel(pageAxes(modelAngleDeg + p.page.turnDeg), halfW, halfH);
  return around(p.page.to(at), onPage.x + pad, onPage.y + pad);
}

/** Printed labels and interactive hits must make the same choices, regardless of run order. */
function planRunLabels(p: Painter, taken: PartLabelIndex, runLines: Pick<PartLabelIndex, "overlaps">, layout: StackedRunLayout, centers: InlineCenters) {
  const codes = new PartLabelIndex(p.scale, p.page.turnDeg);
  const boxes: PartLabelBox[] = [];
  const sizes: ((codes: PartLabelIndex) => void)[] = [];
  return {
    reserve(seg: LabelRun, at: Vec2, _text: string, size: number, angle: number, gapMm: number, snug: boolean, force = false): boolean {
      const box = inlineCodeBox(p, at, size, angle, gapMm, snug);
      if (!box || (!force && (codes.overlaps(box) || taken.overlaps(box) || runLines.overlaps(box, seg.id)))) return false;
      const offset = layout.offsets.get(seg.id);
      const point = offset ? sub(at, offset) : at;
      const dx = seg.end.x - seg.start.x, dy = seg.end.y - seg.start.y;
      const t = ((point.x - seg.start.x) * dx + (point.y - seg.start.y) * dy) / (dx * dx + dy * dy);
      const prior = centers.get(seg.id);
      if (prior) prior.push({ t, gapMm });
      else centers.set(seg.id, [{ t, gapMm }]);
      boxes.push(box);
      codes.add(box);
      return true;
    },
    /** The labels a person moved, which print over what is there. `print` puts a code beside its line on the drawing. */
    byHand(print?: (at: Vec2, text: string, size: number, angle: number) => void, placed?: HandPlacedLabels["placed"]): HandPlacedLabels {
      return {
        inCrop: (at) => inside(p, at),
        up: (u) => {
          const d = p.page.to(u);
          // Lettering reads left to right, or bottom to top where the pipe is upright on the page.
          const forward = d.x > 1e-6 || (Math.abs(d.x) <= 1e-6 && d.y > 0) ? 1 : -1;
          return p.page.from({ x: -d.y * forward, y: d.x * forward });
        },
        codeBeside(at, text, size, angle, gapMm) {
          if (!inside(p, at)) return null;
          const spot = add(at, shiftIntoWindow(p, codeBox(p, at, size, angle, gapMm, true)));
          const box = inlineCodeBox(p, spot, size, angle, gapMm, true);
          if (!box) return null;
          boxes.push(box);
          codes.add(box);
          print?.(spot, text, size, angle);
          return spot;
        },
        sizeSpot(at, text, size) {
          if (textFits(p, at, text, size, "middle")) return at;
          if (!inside(p, at)) return null;
          const w = (text.length * size * TEXT_WIDTH_PER_CHAR * p.scale) / 2;
          const { x, y } = p.page.to(at);
          const spot = add(at, shiftIntoWindow(p, { min: { x: x - w, y }, max: { x: x + w, y: y + size * p.scale } }));
          return textFits(p, spot, text, size, "middle") ? spot : null;
        },
        ...(placed ? { placed } : {}),
      };
    },
    defer(place: (codes: PartLabelIndex) => void) { sizes.push(place); },
    finish() {
      // Sizes can fall back to an inline code in a crowded view. Only after that
      // decision do codes join the other printed words that part marks avoid.
      for (const place of sizes) place(codes);
      for (const box of boxes) taken.add(box);
    },
  };
}

function textIn(p: Painter, at: Vec2, text: string, size: number, anchor: "start" | "middle" | "end", tone: Tone, boldOrStyle: boolean | TextDrawStyle = false): void {
  if (!textFits(p, at, text, size, anchor)) return;
  const st: TextDrawStyle = typeof boldOrStyle === "boolean" ? { bold: boldOrStyle } : boldOrStyle;
  p.prims.push({
    kind: "text",
    at: p.toPaper(at),
    text,
    size,
    anchor,
    ...(st.bold ? { bold: true } : {}),
    ...(st.italic ? { italic: true } : {}),
    ...(st.fontFamily ? { fontFamily: st.fontFamily } : {}),
    ...(st.mask ? { mask: true } : {}),
    ...(st.color ? { color: st.color } : {}),
    ...(st.rotationDeg ? { rotate: -st.rotationDeg } : {}),
    ...(tone !== "ink" ? { tone } : {}),
  });
}

function polygonIn(p: Painter, points: readonly Vec2[], pen: Pen, tone: Tone, dash?: readonly number[]): void {
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    if (a && b) lineIn(p, a, b, pen, tone, dash);
  }
}

/** The view (Categories shown, Visibility/Graphics) switched this element's category off. */
function hidden(model: ModelState, view: ViewElement, el: BimElement): boolean {
  return !elementLook(model, view, el).visible;
}

/** The dash a category override's line pattern gives; undefined keeps the drawing's linework. */
function patternDash(look: CategoryLook): readonly number[] | undefined {
  const pattern = SYSTEM_LINE_PATTERNS.find((x) => x === look.pattern);
  return pattern === undefined ? undefined : SYSTEM_PATTERN_DASH[pattern];
}

/** Dash for elements a view's phase filter draws dashed (demolished, by default), paper mm. */
export const PHASE_DASH: readonly number[] = [2.5, 1.5];

/**
 * A plan drawn for one discipline prints another discipline's members (beams,
 * columns, walls, slabs, footings: the members auto-tag tags by mark) as
 * halftone reference, without their automatic labels: another discipline's
 * plan over the framing shows the beams, not their sizes. The view asks for them
 * in `referenceLabels` (the member's discipline, a parent, or `all`). Where that
 * isn't set, a discipline named in `showReferenceDisciplines` prints its labels
 * too; its `all` asks for every trade's geometry, not every trade's labels. A
 * category override that sets the member's tone also prints them (it is then the
 * view's own work). Rooms, openings, equipment and runs keep their labels.
 */
export function referenceMemberLabelHidden(model: Pick<ModelState, "elements">, view: Pick<ViewElement, "props">, el: BimElement, look: Pick<CategoryLook, "halftone"> = elementLook(model, view, el)): boolean {
  const discipline = view.props?.discipline;
  if (!discipline || look.halftone !== null || memberCategoryOf(el) === null) return false;
  const own = (el.partition ?? DEFAULT_PARTITION).discipline;
  if (disciplineCovers(discipline, own)) return false;
  const asked = view.props?.referenceLabels ?? (view.props?.showReferenceDisciplines ?? []).filter((d) => d !== "all");
  return !disciplineListCovers(asked, own);
}

/** Whether a plan leaves a member's key off as another discipline's (`referenceMemberLabelHidden`); a key that is the plan's own discipline's to state always prints. */
export function planKeyHidden(model: Pick<ModelState, "elements">, view: Pick<ViewElement, "props">, el: BimElement, look?: Pick<CategoryLook, "halftone">): boolean {
  const states = classPlanKeyDiscipline(el, model.elements, activeClassRegistry());
  return !(states !== null && states === view.props?.discipline) && referenceMemberLabelHidden(model, view, el, look);
}

/** An element's tone: its category's halftone where the view sets one, otherwise by the view's discipline. */
function toneFor(model: ModelState, view: ViewElement, el: BimElement): Tone {
  return lookTone(elementLook(model, view, el), disciplineTone(model.elements, view, el));
}

/**
 * Resolved upper cut limit above a plan's level (mm) for linked-model background
 * cuts (`cutIfcPlan`). Uses the exact same `viewTopRef` + `planAutoTopLimit`
 * rule as native plans:
 * - `"unlimited"` -> `undefined` (no upper clip)
 * - `"level_above"` -> `(nextStoryOrRoof - floorMm) + (viewTopMm ?? 0)`
 * - `"associated_level"` (or explicit `viewTopMm` without `viewTopRef`) -> `viewTopMm`
 * - Both unset (`Auto`) -> `nextStoryOrRoof - floorMm` (stops cleanly at the story above)
 */
export function planBackgroundTopAboveLevelMm(
  view: Pick<ViewElement, "viewType" | "props">,
  levels: readonly Level[],
): number | undefined {
  const isPlan = view.viewType === "floor_plan" || view.viewType === "ceiling_plan";
  const props = view.props ?? {};
  if (!isPlan || !props.level) return undefined;
  if (props.viewTopRef === "unlimited") return undefined;
  const own = levels.find((l) => l.name === props.level);
  const floorMm = own?.elevationMm ?? props.levelElevationMm ?? 0;
  if (props.viewTopRef === "level_above") {
    const auto = planAutoTopLimitForLevels(levels, floorMm);
    return Math.max(0, auto.elevationMm - floorMm + (props.viewTopMm ?? 0));
  }
  if (props.viewTopMm !== undefined) return Math.max(0, props.viewTopMm);
  if (levels.length === 0) return undefined;
  const auto = planAutoTopLimitForLevels(levels, floorMm);
  return Math.max(0, auto.elevationMm - floorMm);
}

/** Human-readable description of a plan's automatic top limit when `viewTopMm` is unset. */
export function planAutoTopDescription(
  model: ModelState,
  view: Pick<ViewElement, "viewType" | "props">,
): string | null {
  const isPlan = view.viewType === "floor_plan" || view.viewType === "ceiling_plan";
  if (!isPlan || !view.props?.level) return null;
  const floor = viewFloorMm(model, view.props.level, view.props.levelElevationMm) ?? 0;
  const auto = planAutoTopLimit(model, floor);
  const delta = auto.elevationMm - floor;
  const units = unitSystemOf(model);
  const reach = units === "metric" ? lengthText(delta, units) : `${Math.round((delta / 304.8) * 10) / 10} ft`;
  return auto.levelName ? `Auto (to ${auto.levelName}, ${reach})` : `Auto (${reach})`;
}

/** What a plan draws: its level's elements, then other levels' work within its height range. */
export function planElements(model: ModelState, view: ViewElement): BimElement[] {
  const others = otherLevelElementsInRange(model, view);
  const own = levelElements(model, view);
  return others.length === 0 ? own : [...own, ...others];
}

/** `PlanGraphicsContext.cutHeightMmOf` for a plan, the same for the printed plan and the live one. */
export function planCutHeights(model: ModelState, view: Pick<ViewElement, "viewType" | "props">): Pick<PlanGraphicsContext, "cutHeightMmOf"> {
  // The default RCP projection looks up from 9 ft. Applying that height to
  // background geometry would fill in ordinary doors and windows. Keep
  // the host's standard plan cut unless the view or template changes the
  // projection. New views persist the default, while old views can omit it.
  if (view.viewType === "ceiling_plan" && planCutHeightMm(view) === DEFAULT_RCP_CUT_HEIGHT_MM) return {};
  const floor = viewFloor(model, view);
  const cutZ = floor + planCutHeightMm(view);
  return { cutHeightMmOf: (el) => cutZ - ownFloor(model, el, floor) };
}

/** What a plan's symbols and keys are asked for, exactly as the plan draws them. */
export function graphicsForPlan(model: ModelState, rawView: Pick<ViewElement, "viewType" | "props"> & { readonly id?: string },
  scale: number, detail: DetailLevel, levelId: string | undefined, hidden?: (id: string) => boolean) {
  const { props } = resolveViewProps(model.elements, rawView);
  const view = { ...rawView, props };
  const items = view.id ? documentIndex(model).itemsByOwner.get(view.id) : undefined;
  const placedSymbols = items?.filter((item) => item.shape === "component" && item.points[0] && !hidden?.(item.id) && draftingItemShown(view, item)) ?? [];
  const ctx = planGraphicsContext(model, {
    scale, levelId: levelId ?? view.props?.level ?? "", detail, drawing: "view", lookingUp: view.viewType === "ceiling_plan",
    ...(props.discipline ? { discipline: props.discipline } : {}), ...(view.id ? { viewId: view.id } : {}),
    standing: organizationStanding(model, view),
  });
  return { ...ctx, ...planCutHeights(model, view), viewHints: props, placedSymbols };
}

function planProbePainter(model: ModelState, view: ViewElement): Painter {
  const { crop, window } = viewCropAndWindow(model, view);
  const frame = turnedFrame({ x: 0, y: 0 }, window, viewScale(view), viewRotationDeg(siteOf(model), view));
  return painter([], [], [], frame, view, crop, []);
}

/** Registered physical linework can print without a solid. Probe the plan's own visibility,
 * graphics and clipping, stopping at the first stroke. Text and annotations alone don't count. */
export function planHasModelLinework(model: ModelState, rawView: ViewElement, include: (el: BimElement) => boolean): boolean {
  if (rawView.viewType !== "floor_plan" && rawView.viewType !== "ceiling_plan") return false;
  const view = resolveViewElement(model.elements, rawView);
  const { elements, shows } = planVisibility(model, view);
  const p = planProbePainter(model, view);
  const ctx = graphicsForPlan(model, view, p.scale, displayOf(model, view).detail, viewModelLevel(model, view.props?.level)?.id);
  for (const el of elements) {
    if (!include(el) || kindRowOf(el.kind)?.nature !== "physical" || !shows(el)) continue;
    const detail = elementLook(model, view, el).detailLevel;
    const graphics = planGraphicsOf(el, detail ? { ...ctx, detail } : ctx);
    if (!graphics) continue;
    for (const g of graphics) {
      for (const [a, b] of graphicSegments(g)) {
        lineIn(p, a, b, "thin", "ink");
        if (p.prims.length > 0) return true;
      }
    }
  }
  return false;
}

/**
 * Notes a plan, section or elevation owns and shows, but that stand wholly
 * outside its crop, so they print nowhere. The same test the drawing makes.
 */
export function notesOutsideCrop(model: ModelState, rawView: ViewElement): readonly DrawingItem[] {
  if (rawView.viewType !== "floor_plan" && rawView.viewType !== "ceiling_plan" && rawView.viewType !== "section" && rawView.viewType !== "elevation") return [];
  const notes = (documentIndex(model).itemsByOwner.get(rawView.id) ?? []).filter((item) => item.shape === "text" && !item.deleted);
  if (notes.length === 0) return [];
  const view = resolveViewElement(model.elements, rawView);
  if (view.props?.cropView === false || view.props?.annotationCrop === false) return [];
  const p = planProbePainter(model, view);
  const ring = boxCorners({ min: p.noteMin, max: p.noteMax }).map(p.toPaper);
  const units = unitSystemOf(model);
  const alignColumns = noteAlignGroupColumns(notes, rawView.id, units);
  return notes.filter((item) => {
    if (!draftingItemShown(view, item)) return false;
    const block = textBlockFor(noteIn2dView(model, view, item), p.toPaper, units, false, noteAlignColumnFor(item, alignColumns));
    return block !== null && block.layout.lines.some((l) => l.pieces.some((piece) => piece.text.trim() !== "")) && !noteWordsIn(block, ring);
  });
}

/** Placed parts that actually draw in a plan view (matching discipline, category/element visibility, view range, and organization filters), by the model's own add-ons. */
export function visiblePlanParts(model: ModelState, rawView: ViewElement): Map<string, PartInstance> {
  return withDefaultModelStatePacks(model, () => {
    const { elements, shows } = planVisibility(model, rawView);
    const shown = new Map<string, PartInstance>();
    for (const el of elements) if (el.kind === "part" && el.planned === undefined && shows(el)) shown.set(el.id, el);
    return shown;
  });
}

/** A plan's elements, already listed by the caller: its own level's, and those reaching into it from other levels. */
interface PlanLists {
  readonly own: readonly BimElement[];
  readonly others: readonly BimElement[];
}

/** The elements a plan may draw, and whether it draws one (discipline, category, view range and organization filters). */
function planVisibility(model: ModelState, rawView: ViewElement, listed?: PlanLists): { readonly elements: readonly BimElement[]; readonly shows: (el: BimElement) => boolean } {
  const view = resolveViewElement(model.elements, rawView);
  if (view.viewType !== "floor_plan" && view.viewType !== "ceiling_plan") return { elements: [], shows: () => false };
  const shownAs = organizationDisplay(model, view);
  const outsideRange = planViewRangeExcludes(model, view);
  const aboveCut = planCutLeavesOut(model, view);
  const others = listed?.others ?? otherLevelReach(model, view).map((x) => x.el);
  const reached = new Set(others.map((el) => el.id));
  const own = listed?.own ?? levelElements(model, view);
  return {
    elements: others.length > 0 ? [...own, ...others] : own,
    shows: (el) =>
      !leftOutOfDisciplineView(view, el, model.elements) && elementLook(model, view, el).visible && !(reached.has(el.id) ? aboveCut?.(el) : outsideRange?.(el)) && shownAs(el).visible,
  };
}

/** Resolve phase, group, category and discipline tone once per plan traversal. */
export function planToneResolver(model: ModelState, view: ViewElement): (el: BimElement) => "ink" | "halftone" {
  const shownAs = organizationDisplay(model, view);
  return el => planElementTone(model, view, el, elementLook(model, view, el), shownAs(el).halftone);
}

function planElementTone(model: ModelState, view: ViewElement, el: BimElement, look: ReturnType<typeof elementLook>, halftone: boolean): "ink" | "halftone" {
  return halftone ? "halftone" : lookTone(look, disciplineTone(model.elements, view, el));
}

/** Margin around the window for the quick reject, so ducts and labels straddling the crop edge still draw (and clip). */
const REJECT_MARGIN_MM = 10 * FT;

const withRejectMargin = (b: PlanBox): PlanBox => ({ minX: b.minX - REJECT_MARGIN_MM, minY: b.minY - REJECT_MARGIN_MM, maxX: b.maxX + REJECT_MARGIN_MM, maxY: b.maxY + REJECT_MARGIN_MM });

/** Cheap test before drawing: can any part of this element fall inside the window? One with no place in plan is left to its own drawing. */
function nearWindow(model: ModelState, p: Pick<Painter, "min" | "max">): (el: BimElement) => boolean {
  const reach = withRejectMargin({ minX: p.min.x, minY: p.min.y, maxX: p.max.x, maxY: p.max.y });
  return (el) => reachesPlanBox(model, el, reach) !== false;
}

// ── Display settings ─────────────────────────────────────────────────────────

/** Pattern and paper-space spacing for a hatched element face or cut. */
interface ElementHatchSpec {
  readonly pattern: HatchPattern;
  readonly spacingMm: number;
}

/** What a view's display settings resolve to, with defaults applied. */
interface Display {
  readonly style: VisualStyle;
  readonly detail: DetailLevel;
  readonly cutPattern: CutPattern;
  readonly cutFill: CutFill;
  /** Hidden edges of this category draw dashed (otherwise they are removed). */
  dashed(category: ViewCategory | null): boolean;
  /** The pen for a category (and, with an owner, that element's own category line), where cut or seen beyond. */
  pen(category: ViewCategory | null, kind: "cut" | "projection", fallback: Pen, owner?: string): Pen;
  /** The element look for an owner drawn as a solid of `category` (sections and 3D). */
  lookOf(owner: string, category: ViewCategory | null): CategoryLook;
  /** What each face is filled with; null in a style that fills none. */
  readonly inks: SurfaceInks | null;
  /** Hatch pattern for an element's seen faces or cuts (`installStatusFilter` or `hatchedElementIds`); null when the view hatches none. */
  readonly hatchOf: ((owner: string) => ElementHatchSpec | null) | null;
  /** Remember an element drawn as a solid, so its own category overrides reach its pens. */
  note(el: BimElement): void;
}

const DEFAULT_FACE_HATCH: ElementHatchSpec = { pattern: "diagonal", spacingMm: 3 };

function displayOf(model: ModelState, view: ViewElement): Display {
  const props = view.props ?? {};
  const all = props.showHiddenLines === true;
  const some = new Set<ViewCategory>(props.hiddenLineCategories ?? []);
  // Without per-category overrides, a solid's look is its drawing category's (the older fields), exactly as before.
  const overrides = hasCategoryOverrides(view);
  const owners = new Map<string, BimElement>();
  const lookOf = (owner: string, category: ViewCategory | null): CategoryLook => {
    const el = overrides ? owners.get(owner) : undefined;
    if (!el) return category === null ? DEFAULT_LOOK : categoryLook(view, category);
    const chain = elementCategoryChain(model.elements, el);
    return resolveChain(view, category === null || chain.includes(category) ? chain : [...chain, category]);
  };
  const statusFilter = props.installStatusFilter;
  const statusClasses =
    statusFilter && statusFilter.hatch !== false && isPlannedDate(statusFilter.on)
      ? installStatusClassMap(model.elements, statusFilter.on)
      : null;
  const hasExplicitHatch = Boolean(props.hatchedElementIds?.length);
  const hatchOf: ((owner: string) => ElementHatchSpec | null) | null =
    statusClasses || hasExplicitHatch
      ? (owner) => {
          const cls = statusClasses?.get(owner);
          if (cls !== undefined) return INSTALL_STATUS_HATCHES[cls];
          return hasExplicitHatch && hatchedById(props, owner) ? DEFAULT_FACE_HATCH : null;
        }
      : null;
  return {
    style: props.visualStyle ?? "hidden_line",
    detail: props.detailLevel ?? "medium",
    cutPattern: props.cutPattern ?? "cross",
    inks: fillsFaces(props.visualStyle ?? "hidden_line") ? new SurfaceInks(model, props.surfaceColors === "gray", props.visualStyle === "realistic") : null,
    cutFill: props.cutFill ?? "solid",
    hatchOf,
    dashed: (c) => all || (c !== null && some.has(c)),
    pen: (c, kind, fallback, owner) => (owner !== undefined ? lookOf(owner, c) : c ? categoryLook(view, c) : DEFAULT_LOOK).lineWeights[kind] ?? fallback,
    lookOf,
    note: (el) => {
      if (overrides) owners.set(el.id, el);
    },
  };
}

/** The detail level a view draws one element at: its category's own, else the view's. */
function detailFor(model: ModelState, view: ViewElement, el: BimElement, display: Display): DetailLevel {
  return elementLook(model, view, el).detailLevel ?? display.detail;
}

/** Dash for hidden edges, paper mm. */
export const HIDDEN_DASH: readonly number[] = [1.5, 1];
const hidesEdges = (s: VisualStyle) => s !== "wireframe";

/** What a cut building body is filled with. */
const CUT_GREY = 0.76;
/** An embedded body's cut: near black, so it stands out in the fill round it. */
const EMBEDDED_GREY = 0.15;

/** Clip a polygon to the painter's window (Sutherland–Hodgman); empty when it falls outside. */
function clipPolyToWindow(poly: readonly Vec2[], min: Vec2, max: Vec2): Vec2[] {
  let out = [...poly];
  const edges: Array<[(q: Vec2) => number, number]> = [
    [(q) => q.x - min.x, 0],
    [(q) => max.x - q.x, 0],
    [(q) => q.y - min.y, 0],
    [(q) => max.y - q.y, 0],
  ];
  for (const [d] of edges) {
    if (out.length === 0) break;
    const next: Vec2[] = [];
    for (let i = 0; i < out.length; i++) {
      const a = out[i] as Vec2;
      const b = out[(i + 1) % out.length] as Vec2;
      const da = d(a);
      const db = d(b);
      if (da >= 0) next.push(a);
      if ((da >= 0) !== (db >= 0)) {
        const t = da / (da - db);
        next.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    }
    out = next;
  }
  return out;
}

function clipFillToPainter(p: Painter, poly: readonly Vec2[]): Vec2[][] {
  const rectClipped = clipPolyToWindow(poly, p.min, p.max);
  if (rectClipped.length < 3) return [];
  if (!p.clipPieces) return [rectClipped];
  // Tiny sub-pixel overlap on internal partition diagonals only (0.04 paper mm) prevents anti-aliasing hairline seams while outer crop edges stay exact.
  return clipPolygonToPieces(rectClipped, p.clipPieces, 0.04 * p.scale);
}

function fillIn(p: Painter, poly: readonly Vec2[], ink: FaceInk, tone: Tone): void {
  for (const piece of clipFillToPainter(p, poly)) {
    p.fills.push({ kind: "fill", points: piece.map((q) => p.toPaper(q)), ...ink, ...(tone !== "ink" ? { tone } : {}) });
  }
}

/** The point of a solid nearest the viewer, as the projector's `near`; minus infinity for a solid with no points. */
function solidNearest(solid: ElementSolid, proj: Projector): number {
  let nearest = -Infinity;
  for (const piece of solid.pieces) {
    for (const q of piece.r0) nearest = Math.max(nearest, proj.project(q).near);
    for (const q of piece.r1) nearest = Math.max(nearest, proj.project(q).near);
  }
  const positions = solid.mesh?.positions;
  if (positions) for (let i = 0; i + 2 < positions.length; i += 3) nearest = Math.max(nearest, proj.project({ x: positions[i] ?? 0, y: positions[i + 1] ?? 0, z: positions[i + 2] ?? 0 }).near);
  return nearest;
}

/** A solid as a drawing in this style sees it. One that fills faces takes them from the solid in its own finishes; lines and cuts stay the whole body's. */
function projectShown(display: Display, solid: ElementSolid, project: (solid: ElementSolid) => ProjectedSolid, whole: ProjectedSolid = project(solid)): ProjectedSolid {
  return display.inks && solid.painted ? { ...whole, faces: project(solidInFinishes(solid)).faces } : whole;
}

/** Front faces filled so that nearer surfaces cover farther ones (`paint-order.ts`), each in its own surface's color. */
function fillFaces(p: Painter, faces: readonly Face[], inkOf: (face: Face, tone: Tone) => FaceInk, toneOf: (owner: string) => Tone): void {
  const { painted, limited } = paintOrder(faces, p.scale);
  if (limited) p.facesUnordered = true;
  for (const { face, outline } of painted) {
    drawing(p, { elementId: face.owner });
    const tone = toneOf(face.owner);
    fillIn(p, outline, inkOf(face, tone), tone);
  }
  drawing(p);
}

// ── Plans ────────────────────────────────────────────────────────────────────

/** One element's linework pen: (a, b, pen, dash). */
type PlanLine = (a: Vec2, b: Vec2, pen: Pen, dash?: number[], color?: string) => void;

/** A model element's linework, held until hidden lines are resolved. */
interface PendingLine {
  /** A rise symbol belongs to the fitting but prints at the top of its vertical leg. */
  readonly riseNear?: number;
  readonly a: Vec2;
  readonly b: Vec2;
  readonly pen: Pen;
  readonly tone: Tone;
  readonly dash?: readonly number[];
  readonly owner: string;
  /** A load point draws at the host's depth, but its strokes belong to the marker. */
  readonly markerId?: string;
  readonly category: ViewCategory | null;
  readonly runMeta?: RunLineMeta;
  /** The record's own ink (`PlanGraphic.colour`). */
  readonly color?: string;
}


function circleAt(c: Vec2, r: number, line: (a: Vec2, b: Vec2, pen: Pen) => void, pen: Pen): void {
  const n = 16;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const b = ((i + 1) / n) * Math.PI * 2;
    line({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) }, { x: c.x + r * Math.cos(b), y: c.y + r * Math.sin(b) }, pen);
  }
}

/**
 * A load point on a run element's open end: a small circle at the end and its designator beside it (the "nub").
 * The view hides one like any other element: by id (`hiddenElementIds`), by its view category (`hiddenCategories: ["load_point"]`
 * or `categoryOverrides.load_point`), or by its class (`categoryOverrides["mep.load_point"]`), on the view or its template (#1119).
 */
function* planLoadPoints(model: ModelState, view: ViewElement, hostId: string, shownAs: DisplayResolver, scaleMm: number) {
  for (const lp of loadPointsOnHost(model.elements, hostId)) {
    const look = elementLook(model, view, lp);
    const shown = shownAs(lp);
    if (!look.visible || !shown.visible) continue;
    const at = loadPointPosition(model.elements, lp);
    if (!at) continue;
    const c = { x: at.point.x, y: at.point.y };
    const r = 1.2 * scaleMm;
    const name = lp.mark || lp.connectionType;
    const d = Math.hypot(at.direction.x, at.direction.y) > 0.1 ? unit({ x: at.direction.x, y: at.direction.y }) : { x: 1, y: 0 };
    const label = name ? { text: name, size: 2, at: add(c, scale(d, r + (1 + 0.6 * name.length) * scaleMm)) } : null;
    yield { lp, look, shown, c, r, label };
  }
}

function drawLoadPoints(
  model: ModelState, view: ViewElement, hostId: string, p: Painter, pending: PendingLine[],
  shownAs: ReturnType<typeof organizationDisplay>, hostTone: Tone, scaleMm: number,
): void {
  for (const { lp, look, shown, c, r, label } of planLoadPoints(model, view, hostId, shownAs, scaleMm)) {
    const tone = hostTone === "screened" ? hostTone : shown.halftone ? "halftone" : lookTone(look, hostTone);
    const dash = shown.dashed ? PHASE_DASH : patternDash(look);
    const ink = look.colour ? { color: look.colour } : {};
    const category = elementViewCategory(model.elements, lp);
    // Keep the host for hidden-line clipping, so its own pipe cannot obscure the circle.
    circleAt(c, r, (a, b, pen) => {
      pending.push({ a, b, pen, tone, dash, owner: hostId, markerId: lp.id, category, ...ink });
    }, look.lineWeights.projection ?? "medium");
    if (label) {
      drawing(p, { elementId: lp.id });
      textIn(p, label.at, label.text, label.size, "middle", tone, ink);
    }
  }
}

function planGridHeads(
  model: ModelState,
  view: ViewElement,
  p: Painter,
  shownAs: (el: BimElement) => { readonly visible: boolean },
  candidates: readonly BimElement[],
): GridHeadLayout {
  // Where each grid bubble prints: straight, or jogged sideways when neighbours would overlap it.
  const gridHeadInputs: GridHeadInput[] = [];
  const near = nearWindow(model, p);
  for (const el of candidates) {
    if (el.kind !== "grid" || !near(el) || !elementLook(model, view, el).visible || !shownAs(el).visible) continue;
    const geo = planGridBubbles(view, p, el);
    if (geo) gridHeadInputs.push({ id: el.id, label: el.label, geo });
  }
  return layoutGridHeads(gridHeadInputs, view.props?.gridHeads);
}

/**
 * Two open ends at different heights can project to one point. Keep their
 * circles on the hosts and stack only the names that would cover one another.
 * Work on the visible designators in paper space, as for opening marks.
 */
function separateLoadNames(p: Painter, frame: ViewFrame, indices: number[], taken: PartLabelIndex, pending: readonly PendingLine[]): void {
  if (indices.length < 2) return;
  const placed = new PartLabelIndex(frame.scale, frame.rotationDeg);
  const names = indices.flatMap(index => {
    const mark = p.prims[index];
    if (mark?.kind !== "text") return [];
    const half = Math.max(paperTextWidth(mark.text, mark.size), mark.text.length * mark.size * 0.6) / 2 + 0.3;
    const boxAt = (at: Vec2) => paperBoxOnPage(frame, p.page, {
      min: { x: at.x - half, y: at.y - mark.size },
      max: { x: at.x + half, y: at.y + mark.size * 0.25 },
    });
    return [{ index, mark, boxAt }];
  });
  // Give each clear name its original row before moving any neighbour.
  // Stable ordering keeps a redraw independent of the hosts' insertion order.
  names.sort((a, b) => compareCodeUnits(a.mark.text, b.mark.text) || a.mark.at.y - b.mark.at.y || a.mark.at.x - b.mark.at.x);
  const crowded = names.filter(({ mark, boxAt }) => {
    const box = boxAt(mark.at);
    if (placed.overlaps(box)) return true;
    placed.add(box);
    return false;
  });
  if (!crowded.length) return;
  // In a turned plan the first spare row can fall directly on the host's
  // marker. Keep the printed strokes clear, including the adjacent pipe.
  for (const line of pending) {
    if (line.markerId || line.runMeta) placed.addSegment(p.page.to(line.a), p.page.to(line.b));
  }
  for (const { index, mark, boxAt } of crowded) {
    const pitch = mark.size * 1.25 + 1;
    for (const row of [-1, 1, -2, 2, -3, 3, -4, 4]) {
      const at = { x: mark.at.x, y: mark.at.y + row * pitch };
      const box = boxAt(at);
      if (!pageBoxFits(p, box) || placed.overlaps(box) || taken.overlaps(box)) continue;
      p.prims[index] = { ...mark, at };
      placed.add(box);
      break;
    }
  }
}

function seedPartLabelObstacles(
  model: ModelState,
  view: ViewElement,
  p: Painter,
  frame: ViewFrame,
  display: Display,
  shownAs: (el: BimElement) => { readonly visible: boolean },
  candidates: readonly BimElement[],
  takenPartBoxes: PartLabelIndex,
  symScale: number,
  onPart?: (el: PartInstance, look: CategoryLook) => void,
  gridHeads: GridHeadLayout = planGridHeads(model, view, p, shownAs, candidates),
): void {
  const near = nearWindow(model, p);
  const wallPad = 0.6 * frame.scale;
  const partPad = 0.45 * frame.scale;
  const roomsVisible = automaticSpaceLabelsShown(view);
  const seededSpaces = new Set<string>();
  const ceilingLabels = generatedTagsShown(view);
  const items = documentIndex(model).itemsByOwner.get(view.id) ?? [];
  const viewTags = items.filter((i) => i.tag && !i.deleted && i.points[0]);
  const taggedHere = new Set(viewTags.flatMap((i) => (i.tag ? [i.tag.elementId] : [])));
  const { page } = takenPartBoxes;
  const seedLabel = (el: Extract<BimElement, { kind: "room" | "space" }>, c: Vec2 | null) => {
    if (!c || !inside(p, c)) return;
    // Reserve each line where it prints, including on rotated plans.
    for (const { text, at: modelAt, sizeMm } of spaceLabelLines(model, el, c, frame.scale, page.turnDeg, view.props?.roomLabelFormat)) {
      const at = page.to(modelAt);
      const halfW = (paperTextWidth(text, sizeMm) / 2 + 0.5) * frame.scale;
      takenPartBoxes.add({ min: { x: at.x - halfW, y: at.y - 0.5 * frame.scale }, max: { x: at.x + halfW, y: at.y + (sizeMm + 0.5) * frame.scale }, words: true });
    }
  };
  const seedSpace = (el: Extract<BimElement, { kind: "space" }>) => {
    seededSpaces.add(el.id);
    if (taggedHere.has(el.id) || leftOutOfDisciplineView(view, el, model.elements) || hidden(model, view, el) || !shownAs(el).visible) return;
    seedLabel(el, spaceLabelAnchorInView(model, view, el));
  };
  for (const el of candidates) {
    if (!near(el) || leftOutOfDisciplineView(view, el, model.elements)) continue;
    if (el.kind === "grid") {
      if (!elementLook(model, view, el).visible || !shownAs(el).visible) continue;
      const arc = gridArcOf(el);
      const geo = arc ? null : planGridBubbles(view, p, el);
      const bubbles = arc ? gridArcMarks(arc, p).flatMap((m) => m.bubbles) : [];
      if (geo) {
        bubbles.push(gridHeads.heads.get(gridHeadKey(el.id, "a"))?.center ?? geo.bubbleA);
        if (geo.hasBubbleB) bubbles.push(gridHeads.heads.get(gridHeadKey(el.id, "b"))?.center ?? geo.bubbleB);
      }
      const r = (geo?.radius ?? GRID_BUBBLE_RADIUS_MM) * frame.scale;
      for (const bubble of bubbles) {
        takenPartBoxes.add({ ...around(page.to(paperToModel(frame, bubble)), r, r), words: true });
      }
    } else if (el.kind === "wall") {
      const half = el.thickness / 2 + wallPad;
      const wall = new PageExtent(page);
      wall.grow(el.start);
      wall.grow(el.end);
      const box = wall.box();
      if (box) takenPartBoxes.add(paddedLabelBox(box, half));
    } else if (el.kind === "part") {
      const look = elementLook(model, view, el);
      if (!look.visible || !shownAs(el).visible) continue;
      // For unmarked paper-only symbols (e.g. hundreds of small schematic devices), use a conservative paper-space bound to avoid a redundant full resolve pass; compute exact bounds for marked or model-sized parts.
      const t = model.elements[el.typeId];
      const sym = t?.kind === "part_type" ? t.definition.symbol : undefined;
      const displayMark = autoPartMark(model, el, view.props?.typeMarkFallback);
      const paperOnly = !displayMark && sym !== undefined && sym.length > 0 && sym.every((s) => s.units === "paper");
      if (paperOnly) {
        const r = 5.0 * symScale * frame.scale + partPad;
        takenPartBoxes.add(around(page.to(el.position), r, r));
      } else {
        const b = partPlanOutline(model, el, { detail: look.detailLevel ?? display.detail, scale: frame.scale, symbolScale: symScale, planSymbol: look.planSymbol, page }).bounds;
        if (b) takenPartBoxes.add(paddedLabelBox(b, partPad));
      }
      onPart?.(el, look);
    } else if (el.kind === "room" && roomsVisible) {
      if (!shownAs(el).visible || el.outline.length < 3) continue;
      if (!taggedHere.has(el.id)) seedLabel(el, centroidOf(el.outline));
    } else if (el.kind === "space" && roomsVisible) {
      seedSpace(el);
    } else if (el.kind === "ceiling" && view.viewType === "ceiling_plan" && el.outline.length >= 3 && shownAs(el).visible) {
      if (!inside(p, centroidOf(el.outline))) continue;
      for (const box of ceilingWordsOnPage(model, el, frame, page, ceilingLabels && !taggedHere.has(el.id))) takenPartBoxes.add({ ...box, words: true });
    }
  }
  // A space belongs to every level by its partition ("*"), so the level's elements leave it out: take the
  // level's own spaces from the space index, as the plan does when it prints their names and numbers.
  const level = roomsVisible ? viewModelLevel(model, view.props?.level, view.props?.levelElevationMm) : null;
  if (level) for (const space of spacesOnLevel(model.elements, level.id)) if (!seededSpaces.has(space.id) && near(space)) seedSpace(space);
  // The view's placed tags print too: an automatic mark keeps off them as it keeps off another mark. A terminal
  // tagged by auto-tag keeps its tag while the in-line part up its run keeps its automatic mark.
  const prints = placedTagFilter(model, view, p);
  for (const item of viewTags) {
    if (!prints(item)) continue;
    const box = tagItemBox(model, view, item, p.toPaper);
    if (!box) continue;
    takenPartBoxes.add({ ...paperBoxOnPage(frame, page, box), words: true });
  }
  const units = unitSystemOf(model);
  const alignColumns = noteAlignGroupColumns(items, view.id, units);
  for (const item of items) {
    if (item.shape !== "text" || item.deleted || !prints(item)) continue;
    const block = textBlockFor(item, p.toPaper, units, false, noteAlignColumnFor(item, alignColumns));
    if (!block) continue;
    const box = paperBoxOnPage(frame, page, boxAround(textBlockCorners(block)));
    if (view.props?.annotationCrop === false || pageBoxFits(p, box)) takenPartBoxes.add({ ...box, words: true });
  }
}

/**
 * Automatic plan labels follow the master Tags switches (Visibility / Graphics
 * `tags` and Drafting categories `drafting:tags`) plus their granular view
 * category (`run_labels`, `part_marks`, `space_labels`, `opening_tags`).
 * Placed explicit tags follow Drafting categories `drafting:tags` on their own.
 * Callouts are a separate drafting category.
 */
function generatedTagsShown(view: Pick<ViewElement, "props">): boolean {
  return categoryLook(view, "tags").visible && categoryLook(view, draftingCategoryId("tags")).visible;
}

/** Whether a plan prints each door's and window's own mark where no placed tag labels it (the `opening_tags` switch under the Tags switches). */
export function openingMarksShown(view: Pick<ViewElement, "props">): boolean {
  return generatedTagsShown(view) && categoryLook(view, "opening_tags").visible;
}

/** A move right and up on the page (paper mm) as the model distance that prints it, on a plan at `scale` turned `turnDeg`. */
export const paperMoveInModel = (move: Vec2, scale: number, turnDeg: number): Vec2 => pageAxes(turnDeg).from({ x: move.x * scale, y: move.y * scale });

/**
 * Whether a plan prints the labels it makes itself, the same for the printed and the live plan: not with the view's tags
 * off, and not on an element this view already tags (a tag on another view says nothing here).
 */
export function planGeneratedLabels(model: Pick<ModelState, "elements">, view: Pick<ViewElement, "props">, taggedHere: ReadonlySet<string>) {
  const tagsShown = generatedTagsShown(view);
  const openingTagsShown = openingMarksShown(view);
  return {
    /** A label among an element's plan graphics. */
    label: (el: BimElement, look?: Pick<CategoryLook, "halftone">): boolean => {
      const isOpening = el.kind === "opening" || elementViewCategory(model.elements, el) === "doors_windows";
      if (view.props?.openingMarks?.[el.id]?.hidden) return false;
      return (isOpening ? openingTagsShown : tagsShown) && !taggedHere.has(el.id) && !referenceMemberLabelHidden(model, view, el, look);
    },
    /** An element's plan key, with its leader and box. */
    key: (el: BimElement, look?: Pick<CategoryLook, "halftone">): boolean => tagsShown && !taggedHere.has(el.id) && !planKeyHidden(model, view, el, look),
  };
}

/** The elements a view's own tags name. */
export const taggedInView = (model: ModelState, viewId: string): ReadonlySet<string> =>
  new Set((documentIndex(model).itemsByOwner.get(viewId as ElementId) ?? []).flatMap((i) => (i.tag && !i.deleted ? [i.tag.elementId] : [])));

function runLabelsShown(view: ViewElement): boolean {
  return generatedTagsShown(view) && categoryLook(view, "run_labels").visible;
}

function partMarksShown(view: ViewElement): boolean {
  return generatedTagsShown(view) && categoryLook(view, "part_marks").visible;
}

/**
 * Which parts the view marks on its own (`partMarkFilter`). An imported object stored under "general" also counts under the
 * disciplines that draw its IFC class in ink; once it is given a discipline, only that one counts. One its file never
 * identified is in ink on every plan but is no one discipline's, so only "general" (or "all") marks it, as a legend doesn't list it.
 */
function partMarkedIn(model: ModelState, view: ViewElement): (part: PartInstance) => boolean {
  const { disciplines, categories } = view.props?.partMarkFilter ?? {};
  if (!disciplines && !categories) return () => true;
  return (part) =>
    (!disciplines || drawnDisciplinesOf(model.elements, part).some((own) => disciplineListCovers(disciplines, own))) &&
    (!categories || elementCategoryChain(model.elements, part).some((id) => categories.includes(id)));
}

function spaceLabelsShown(view: ViewElement): boolean {
  return generatedTagsShown(view) && categoryLook(view, "space_labels").visible;
}

/** Whether a plan prints its rooms' and spaces' automatic name and number labels (Rooms shown, space labels and tags on). */
export function automaticSpaceLabelsShown(view: ViewElement): boolean {
  return categoryLook(view, "rooms").visible && spaceLabelsShown(view);
}

function runInsulationHidden(view: Pick<ViewElement, "props">): boolean {
  return insulationHiddenInView(view);
}

function explicitTagsHidden(view: ViewElement): boolean {
  return !categoryLook(view, "explicit_tags").visible;
}

/** Format an automatic run label with the model's default `TagStyle` for this run kind when one is configured. */
function autoRunLabel(model: ModelState, el: Extract<BimElement, { kind: "run_segment" }>): string | undefined {
  const styleId = defaultTagStyleFor(model, el);
  if (!styleId) return undefined;
  const spec = { elementId: el.id, template: el.domain === "pipe" ? ("pipe_size" as const) : ("auto" as const), styleId, leader: false };
  const cols = tagColumns(model, spec);
  const lines = cols ?? tagLines(model, spec);
  if (!lines || lines.length === 0) return undefined;
  const joined = lines.join(" ").trim();
  return joined || undefined;
}

/**
 * Draw calibrated, visible vector underlays (`drawing_underlay` with `vectors`)
 * matching `filter` into `p`, projected through `toView2d` (XY for plans,
 * section `(u, v)` for sections/elevations). O(1) no-op when the model has no
 * underlays.
 */
function drawVectorUnderlays(
  model: ModelState,
  p: Painter,
  mode: "background" | "foreground",
  matches: (u: Extract<BimElement, { kind: "drawing_underlay" }>) => boolean,
  toView2d: (pt: { readonly x: number; readonly y: number; readonly z: number }) => Vec2,
): void {
  const underlays = allUnderlays(model.elements);
  if (underlays.length === 0) return;
  for (const u of underlays) {
    if ((u.displayMode ?? "background") !== mode) continue;
    if (!matches(u)) continue;
    const resolved = resolveUnderlayVectors(model.elements, u);
    if (resolved.status === "missing") {
      // Never draw a missing vector record as an empty sheet: report it visibly in words.
      const center = { x: (p.min.x + p.max.x) / 2, y: (p.min.y + p.max.y) / 2 };
      p.prims.push({
        kind: "text",
        at: p.toPaper(center),
        text: `Missing linked drawing linework: ${u.source.name}`,
        size: 3,
        anchor: "middle",
        tone: "ink",
      });
      continue;
    }
    const geom = underlayWorldGeometry(model.elements, u);
    if (!geom) continue;
    const colorMode = u.colorMode ?? "halftone";
    const opacity = u.opacityPct ?? 50;
    const tone: Tone = colorMode === "monochrome" ? (opacity < 70 ? "halftone" : "ink") : colorMode === "preserve" ? (opacity < 55 ? "screened" : "ink") : opacity < 55 ? "screened" : "halftone";
    const preserveColor = colorMode === "preserve";
    for (const seg of geom.segments) {
      const a = toView2d(seg.a);
      const b = toView2d(seg.b);
      const clipped = clipSegment(a, b, p.min, p.max);
      if (!clipped) continue;
      const color = preserveColor && seg.color ? seg.color : undefined;
      if (p.clipPoly) {
        for (const piece of clipSegmentToPolygon(clipped[0], clipped[1], p.clipPoly)) {
          p.prims.push({
            kind: "line",
            a: p.toPaper(piece[0]),
            b: p.toPaper(piece[1]),
            pen: "thin",
            ...(tone !== "ink" ? { tone } : {}),
            ...(color ? { color } : {}),
          });
        }
      } else {
        p.prims.push({
          kind: "line",
          a: p.toPaper(clipped[0]),
          b: p.toPaper(clipped[1]),
          pen: "thin",
          ...(tone !== "ink" ? { tone } : {}),
          ...(color ? { color } : {}),
        });
      }
    }
    for (const t of geom.texts) {
      const at = toView2d(t.at);
      const paperSize = Math.max(1.2, Math.min(8, t.heightMm / p.scale));
      if (!inside(p, at)) continue;
      const color = preserveColor && t.color ? t.color : undefined;
      p.prims.push({
        kind: "text",
        at: p.toPaper(at),
        text: t.text,
        size: paperSize,
        anchor: "start",
        ...(tone !== "ink" ? { tone } : {}),
        ...(t.rotationDeg ? { rotate: -t.rotationDeg } : {}),
        ...(color ? { color } : {}),
      });
    }
  }
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortUnresolvedPartMarks(marks: UnresolvedPartMark[]): UnresolvedPartMark[] {
  return marks.sort((a, b) =>
    compareCodeUnits(a.partId, b.partId)
    || compareCodeUnits(a.viewId ?? "", b.viewId ?? "")
    || compareCodeUnits(a.text, b.text));
}

function drawPlan(
  model: ModelState,
  view: ViewElement,
  p: Painter,
  frame: ViewFrame,
  display: Display,
  shownParts: Map<string, PartInstance>,
  takenPartBoxes: PartLabelIndex,
  planJunctions?: Vec2[],
  assumeTagged?: ReadonlySet<string>,
  unresolvedMarks?: UnresolvedPartMark[],
): number {
  const ceiling = view.viewType === "ceiling_plan";
  const tagsShown = generatedTagsShown(view);
  const runsLabeled = runLabelsShown(view);
  const marksShown = partMarksShown(view);
  const marked = partMarkedIn(model, view);
  const spacesLabeled = spaceLabelsShown(view);
  const openingTagsShown = openingMarksShown(view);
  // An element tagged in this view shows its tag, not the plan's own size label as well.
  const taggedHere = new Set((documentIndex(model).itemsByOwner.get(view.id) ?? []).flatMap((i) => (i.tag && !i.deleted ? [i.tag.elementId] : [])));
  // Auto-tag asks how the plan prints once these carry tags: their own labels give way.
  if (assumeTagged) for (const id of assumeTagged) taggedHere.add(id);
  const generated = planGeneratedLabels(model, view, taggedHere);
  const pending: PendingLine[] = [];
  const rises: Array<(index: FaceIndex, top: ReadonlyMap<string, number>) => void> = [];
  // A top tap can start with a smaller neck. Its transition and the vertical
  // piece above it are the same rise, but a horizontal turn or branch is not.
  const riseTops = new Map<string, number>();
  const riseTop = (id: string, top: ReadonlyMap<string, number>) => {
    const known = riseTops.get(id);
    if (known !== undefined) return known;
    const leg = model.elements[id];
    if (leg?.kind !== "run_segment" || !leg.links.start || !leg.links.end || !isPlumbRiserSegment(leg)) return top.get(id);
    const { segments, inline } = collectRiserSpine(model.elements, leg);
    let nearest = -Infinity;
    for (const piece of segments.keys()) nearest = Math.max(nearest, top.get(piece) ?? -Infinity);
    for (const fitting of inline) nearest = Math.max(nearest, top.get(fitting) ?? -Infinity);
    if (nearest === -Infinity) return undefined;
    for (const piece of segments.keys()) riseTops.set(piece, nearest);
    return nearest;
  };
  const pendingInline: { at: Vec2; text: string; size: number; tone: Tone; paperDeg: number; owner: string }[] = [];
  const pendingRunLabels: { at: Vec2; text: string; size: number; anchor: "start" | "middle" | "end"; tone: Tone; style?: TextDrawStyle; owner: string }[] = [];
  const bodies: BimElement[] = [];
  /** Where in `p.prims` the opening marks sit, so one under a run can move beside it. */
  const openingMarks: number[] = [];
  const floor = viewFloor(model, view);
  const shownAs = organizationDisplay(model, view);
  const outsideRange = planHeightRangeExcludes(model, view);
  const aboveCut = planCutLeavesOut(model, view);
  const resolvedLevel = viewModelLevel(model, view.props?.level);
  const planRange = planReachRange(model, view) ?? { lowMm: floor - 1, highMm: floor + 3500 };
  const matchesPlanUnderlay = (u: Extract<BimElement, { kind: "drawing_underlay" }>) =>
    !hidden(model, view, u) && underlayMatchesPlanView(model.elements, u, view, resolvedLevel?.id, floor, planRange.lowMm, planRange.highMm);
  const planPt = (pt: { readonly x: number; readonly y: number; readonly z: number }): Vec2 => ({ x: pt.x, y: pt.y });
  drawVectorUnderlays(model, p, "background", matchesPlanUnderlay, planPt);
  const drawPlanForegroundUnderlays = () => drawVectorUnderlays(model, p, "foreground", matchesPlanUnderlay, planPt);
  const graphicsCtx = graphicsForPlan(model, view, frame.scale, display.detail, resolvedLevel?.id);
  // Other levels' work in this plan's height range, with the floor each stands on (already tested against the range).
  const reached = new Map<string, number>();
  const others: BimElement[] = [];
  for (const x of otherLevelReach(model, view)) {
    reached.set(x.el.id, x.floorMm);
    others.push(x.el);
  }
  const own = levelElements(model, view);
  const cover = marksShown || automaticSpaceLabelsShown(view) ? labelCoverIn(model, view, { own, others }) : undefined;
  const coveringRuns = marksShown ? cover?.coveringRuns() : undefined;
  const roomNames = runLabelsShown(view) ? cover?.names() : undefined;
  const symScale = view.props?.symbolScale ?? 1;
  const deferredParts: { resolved?: ReturnType<typeof resolvePartPlan>; readonly el: PartInstance; readonly tone: Tone; readonly planSymbol: boolean | null; readonly detail: DetailLevel; readonly projectionPen: (pen: Pen) => Pen; readonly elementDash: readonly number[] | undefined }[] = [];
  const isBackgroundPart = (dp: (typeof deferredParts)[number], topZ: number | undefined, maxRunNear: number): boolean => {
    const { el } = dp;
    const wallHost = el.host?.kind === "wall_face" || el.host?.kind === "linked_wall_face";
    if (topZ !== undefined && Number.isFinite(maxRunNear)) {
      if (topZ >= maxRunNear - 1) return false;
      // A wall device's paper symbol is an annotation at the finish face.
      // Paint it above the run masks, even when its physical box is below
      // the run. Projected bodies still obey physical depth.
      if (wallHost) {
        dp.resolved = resolvePartPlan(model, el, dp.planSymbol, dp.detail, frame.scale, symScale);
        if (dp.resolved?.planDisplay === "symbol" && dp.resolved.symbols.some(s => s.units === "paper" || s.minPaperMm)) return false;
      }
      return true;
    }
    return !wallHost && (el.offsetMm ?? 0) < 2000 && (topZ === undefined || topZ < floor + 2200);
  };
  const onMarkUnresolved = unresolvedMarks
    ? (m: UnresolvedPartMark) => { unresolvedMarks.push({ ...m, viewId: view.id }); }
    : undefined;
  // Keep the visible strokes of a higher service in front of a lower part's white mask.
  // The same mask can cover lower lines. Preserve those, the symbol outline and labels.
  const services = new Map<number, BimElement>();
  const visibleLine = (l: PendingLine, a: Vec2, b: Vec2) => {
    const start = p.prims.length;
    lineIn(p, a, b, l.pen, l.tone, l.dash, l.runMeta, l.color);
    if (ceiling || !deferredParts.length || l.markerId || fillsFaces(display.style)) return;
    const el = model.elements[l.owner];
    if (el?.kind !== "run_segment" && el?.kind !== "run_fitting") return;
    for (let i = start; i < p.prims.length; i++) services.set(i, el);
  };
  let serviceInk: PartLabelIndex | undefined;
  const afterMask = new Map<number, number>();
  const heights = new Map<string, [number, number] | null>();
  const heightOf = (el: BimElement) => {
    if (!heights.has(el.id)) heights.set(el.id, elementHeightRange(model, el, reached.get(el.id) ?? floor));
    return heights.get(el.id);
  };
  const checkMask = (dp: (typeof deferredParts)[number], polygon: readonly Vec2[]) => {
    // Use the plotted positions after offsets, crop and occlusion. Build the index only
    // if an opaque symbol actually needs it and resolve heights only at a crossing.
    if (!serviceInk) {
      serviceInk = new PartLabelIndex(frame.scale);
      for (const i of services.keys()) {
        const line = p.prims[i];
        if (line?.kind === "line") serviceInk.addSegment(paperToModel(frame, line.a), paperToModel(frame, line.b), i);
      }
    }
    const mask = p.prims.length - 1;
    serviceInk.visitStrokes(boundsOfPoints(polygon), (i, a, b) => {
      const run = services.get(i);
      if (!run || afterMask.get(i) === mask || !clipSegmentToPolygon(a, b, polygon).length) return;
      const bottom = heightOf(run)?.[0];
      const top = heightOf(dp.el)?.[1];
      if (bottom !== undefined && top !== undefined && isBackgroundPart(dp, top, bottom)) afterMask.set(i, mask);
    });
  };
  const drawPartList = (list: typeof deferredParts, occlude?: { readonly index: FaceIndex; readonly top: ReadonlyMap<string, number> }): number => {
    const startIdx = list.length > 0 ? p.prims.length : -1;
    const batchedClearances: BatchedClearanceZone[] = [];
    for (const dp of list) {
      drawing(p, { elementId: dp.el.id });
      const near = occlude ? occlude.top.get(dp.el.id) : undefined;
      const hasOcclude = occlude !== undefined && near !== undefined;
      let partLine: (a: Vec2, b: Vec2, pen: Pen, dash?: number[]) => void;
      let partCircle: (c: Vec2, r: number, pen: Pen) => void;
      if (hasOcclude) {
        const showHidden = display.dashed(elementViewCategory(model.elements, dp.el));
        const ignoreSelf = (f: Face) => f.owner === dp.el.id;
        partLine = (a, b, pen, dash) => {
          if (p.noHiddenLines) return;
          const split = splitHidden({ u: a.x, v: a.y, near }, { u: b.x, v: b.y, near }, occlude.index, () => near, ignoreSelf);
          for (const [q0, q1] of split.visible) lineIn(p, { x: q0.u, y: q0.v }, { x: q1.u, y: q1.v }, dp.projectionPen(pen), dp.tone, dash ?? dp.elementDash);
          if (showHidden) {
            for (const [q0, q1] of split.hidden) lineIn(p, { x: q0.u, y: q0.v }, { x: q1.u, y: q1.v }, "thin", dp.tone, HIDDEN_DASH);
          }
        };
        partCircle = (c, r, pen) => {
          const steps = 24;
          for (let i = 0; i < steps; i++) {
            const a0 = (i / steps) * Math.PI * 2;
            const a1 = ((i + 1) / steps) * Math.PI * 2;
            partLine({ x: c.x + r * Math.cos(a0), y: c.y + r * Math.sin(a0) }, { x: c.x + r * Math.cos(a1), y: c.y + r * Math.sin(a1) }, pen);
          }
        };
      } else {
        partLine = (a, b, pen, dash) => lineIn(p, a, b, dp.projectionPen(pen), dp.tone, dash ?? dp.elementDash);
        partCircle = (c, r, pen) => circleIn(p, c, r, dp.projectionPen(pen), dp.tone, dp.elementDash);
      }
      const partText = (at: Vec2, text: string, size: number, anchor?: "start" | "middle" | "end", style?: TextDrawStyle) =>
        textIn(p, at, text, size, anchor ?? "middle", dp.tone, style);
      const partType = model.elements[dp.el.typeId];
      const isRepetitiveDevice = partType?.kind === "part_type" && isRepetitiveDevicePartCategory(partType.definition.category);
      const showPartMark = marksShown && partAnchorVisible(p, dp.el.position) && !taggedHere.has(dp.el.id) && !(view.props?.hideDeviceMarks === true && isRepetitiveDevice) && marked(dp.el);
      drawPartSymbol(
        model,
        dp.el,
        partLine,
        partText,
        dp.planSymbol,
        dp.detail,
        {
          scale: frame.scale,
          symbolScale: symScale,
          resolvedPlan: dp.resolved,
          noHiddenLines: p.noHiddenLines,
          missingPlanParts: p.missingPlanParts,
          showMark: showPartMark,
          typeMarkFallback: view.props?.typeMarkFallback,
          markFits: (at, text, size, width) => textFits(p, at, text, size, "middle", width),
          onMarkUnresolved,
          fill: (pts, grey) => {
            for (const piece of clipFillToPainter(p, pts)) {
              p.prims.push({ kind: "fill", points: piece.map(p.toPaper), grey, ...(dp.tone !== "ink" ? { tone: dp.tone } : {}) });
              if (grey === 1 && services.size) checkMask(dp, piece);
            }
          },
          circle: partCircle,
          takenBoxes: takenPartBoxes,
          ...(coveringRuns ? { coveringRuns } : {}),
          ...(runLines ? { runLines } : {}),
          skipClearances: true,
        },
      );
      if (view.props?.showClearanceOutlines === false) continue;
      const clearanceTone = dp.tone === "screened" ? "screened" : "halftone";
      const clearanceLine: BatchedClearanceZone["line"] = (a, b, pen, dash) => lineIn(p, a, b, pen, clearanceTone, dash);
      const showClearanceLabels = view.props?.showClearanceLabels !== false;
      const clearanceText: BatchedClearanceZone["text"] = showClearanceLabels
        ? (at, text, size, anchor, style) => textIn(p, at, text, size, anchor ?? "middle", clearanceTone, style)
        : () => {};
      for (const z of partClearances(model, dp.el)) {
        batchedClearances.push({ name: clearanceLabel(z), corners: z.corners, line: clearanceLine, text: clearanceText });
      }
    }
    drawing(p);
    if (batchedClearances.length > 0) drawPartClearancesBatch(batchedClearances, frame.scale, takenPartBoxes, coveringRuns);
    return startIdx;
  };
  const foregroundParts = (start: number, list: typeof deferredParts): number => {
    const first = drawPartList(list);
    if (!afterMask.size) return first;
    // Move each stroke once, just after the last lower mask it crosses. Keep its source.
    const at = new Map<number, Primitive[]>();
    let next = start;
    let firstPart = first;
    for (let i = start; i < p.prims.length; i++) {
      if (i === first) firstPart = next;
      const item = p.prims[i];
      if (!item) continue;
      const target = afterMask.get(i);
      if (target !== undefined) {
        const group = at.get(target) ?? [];
        group.push(item);
        at.set(target, group);
      } else {
        p.prims[next++] = item;
        const group = at.get(i);
        if (group) for (const stroke of group) p.prims[next++] = stroke;
      }
    }
    return firstPart;
  };
  const flushParts = (): number => drawPartList(deferredParts);
  // Filter to the view window first and bucket by architectural draw layer in O(N) without sorting off-screen elements:
  // 0: slabs & ceilings, 1: walls & columns (poché masks slab/ceiling centerlines), 2: openings, 3: everything else, 4: grids.
  const layerBuckets: [BimElement[], BimElement[], BimElement[], BimElement[], BimElement[]] = [[], [], [], [], []];
  const near = nearWindow(model, p);
  const floorUnderlay = ceiling && view.props?.showFloorUnderlay === true;
  const underlayParts = floorUnderlay ? new Set<string>() : undefined;
  const pushLayered = (list: readonly BimElement[]) => {
    for (const stored of list) {
      const el = stored.kind === "slab" ? readableSlab(stored, "drawing") : stored;
      if (!el) continue;
      // Looking down, what is above the cut isn't there: no lines, no mark, and nothing hidden under it.
      if (!near(el) || (!ceiling && aboveCut?.(el))) continue;
      const range = planLayoutRange(model, view, el, reached, outsideRange, floor);
      if (range === "hidden") continue;
      if (range === "screened") underlayParts?.add(el.id);
      const k = el.kind;
      const bucket = k === "slab" || k === "ceiling" ? 0 : k === "wall" || k === "column" ? 1 : k === "opening" ? 2 : k === "grid" ? 4 : 3;
      layerBuckets[bucket].push(el);
    }
  };
  pushLayered(own);
  if (others.length > 0) pushLayered(others);
  const candidates =
    layerBuckets[0].length + layerBuckets[1].length + layerBuckets[2].length + layerBuckets[4].length === 0
      ? layerBuckets[3]
      : [...layerBuckets[0], ...layerBuckets[1], ...layerBuckets[2], ...layerBuckets[3], ...layerBuckets[4]];
  const gridHeads = planGridHeads(model, view, p, shownAs, candidates);
  // Inline codes still print when automatic sizes and part marks are switched off.
  const hasPartLabels = candidates.some((el) => {
    if (el.kind === "run_segment") return view.props?.showLineCodes !== false && !!runLineCode(model.elements, el);
    if (el.kind !== "part") return false;
    const t = model.elements[el.typeId];
    const displayMark = autoPartMark(model, el, view.props?.typeMarkFallback);
    if (marksShown && Boolean(displayMark) && !taggedHere.has(el.id) && marked(el)) return true;
    return view.props?.showClearanceOutlines !== false && t?.kind === "part_type" && (t.definition.clearances?.length ?? 0) > 0;
  });
  if (hasPartLabels) {
    seedPartLabelObstacles(model, view, p, frame, display, shownAs, candidates, takenPartBoxes, symScale, undefined, gridHeads);
  }
  // Pre-compute 2D plan-only visual offsets for vertically stacked single-line runs
  // (keeps 3D geometry strictly as-installed while keeping overlapping lines legible on plans;
  // crossing breaks are applied uniformly on paper-space single-line primitives in `drawViewBody`).
  const runLayout = computeViewRunLayout(model, view, frame, display, shownAs, candidates, ceiling, floor, reached);
  p.runLayout = runLayout;
  const runLines = planLineObstacles(model, view, p, frame, display, shownAs, candidates, runLayout);
  p.codeCenters = new Map();
  const labels = planRunLabels(p, takenPartBoxes, runLines, runLayout, p.codeCenters);
  const runOffsets = runLayout.offsets;
  const callouts = stackedCallouts(model, p, view, runLayout.groups);
  const fittingOffsetOf = (f: RunFitting): Vec2 | undefined => runLayout.fittingOffsets.get(f.id);
  const cutZ = floor + planCutHeightMm(view);
  const rcpBottomZ =
    ceiling && view.props?.viewBottomMm !== undefined
      ? floor + view.props.viewBottomMm - (view.props.viewDepthMm ?? 0)
      : null;
  const planKeys: { readonly el: BimElement; readonly key: readonly PlanGraphic[] }[] = [];
  const loadNames: number[] = [];
  for (const el of candidates) {
    drawing(p, { elementId: el.id });
    if (leftOutOfDisciplineView(view, el, model.elements)) continue;
    const look = elementLook(model, view, el);
    if (!look.visible) continue;
    // Runs and parts passed the range test before label layout.
    let excluded = el.kind !== "run_segment" && el.kind !== "part" && !reached.has(el.id) && outsideRange?.(el) === true;
    let isUnderlayBelow = underlayParts?.has(el.id) ?? false;
    if (ceiling && !reached.has(el.id) && el.kind === "opening") {
      const sill = openingSillMm(el, model.elements);
      const topZ = ownFloor(model, el, floor) + sill + el.height;
      if (rcpBottomZ !== null && topZ < rcpBottomZ - 1) {
        excluded = true;
        if (floorUnderlay && topZ >= floor - 10) isUnderlayBelow = true;
      } else if (floorUnderlay && excluded && topZ <= cutZ + 1 && topZ >= floor - 10) {
        isUnderlayBelow = true;
      }
    }
    if (excluded && !isUnderlayBelow) continue;
    const shown = shownAs(el);
    if (!shown.visible) continue;
    const baseTone = planElementTone(model, view, el, look, shown.halftone);
    const fullInk = fullInkById(view.props, el.id);
    const tone: Tone = isUnderlayBelow && !fullInk ? "screened" : baseTone;
    p.dash = shown.dashed ? PHASE_DASH : patternDash(look);
    const category = elementViewCategory(model.elements, el);
    const projectionPen = (pen: Pen): Pen => look.lineWeights.projection ?? pen;
    const elementDash = p.dash;
    const body = kindHasBody(el.kind);
    const lineToned = (lineTone: Tone, runMeta?: RunLineMeta): PlanLine => {
      const direct = (a: Vec2, b: Vec2, pen: Pen, dash?: number[], color?: string) => lineIn(p, a, b, projectionPen(pen), lineTone, dash, runMeta, color);
      const held = (a: Vec2, b: Vec2, pen: Pen, dash?: number[], color?: string) => {
        const d = dash ?? elementDash;
        pending.push({ a, b, pen: projectionPen(pen), tone: lineTone, ...(d ? { dash: d } : {}), owner: el.id, category, ...(runMeta ? { runMeta } : {}), ...(color ? { color } : {}) });
      };
      const drawn = body ? held : direct;
      return (a, b, pen, dash, color) => (dash !== INSULATION_DASH ? drawn(a, b, pen, dash, color) : runInsulationHidden(view) ? undefined : (body ? pending.push({ a, b, pen: display.pen("insulation", "projection", pen), tone: lineTone, dash, owner: el.id, category }) : lineIn(p, a, b, display.pen("insulation", "projection", pen), lineTone, dash)));
    };
    // Looking up, the runs below the ceiling print screened.
    const line = lineToned(ceiling && el.kind === "run_segment" && !fullInk ? "halftone" : tone);
    const riseSymbol = (el.kind === "run_fitting" || el.kind === "run_segment") && !ceiling && hidesEdges(display.style) ? (symbol: RiseDropSymbolOptions, legId?: string) => {
      // Print Proof omits strokes, but an exposed round rim is a circle.
      if (p.noHiddenLines && symbol.shape !== "round") return;
      rises.push((index, top) => {
        const legTop = legId ? riseTop(legId, top) : undefined;
        const riseNear = Math.max(top.get(el.id) ?? legTop ?? Infinity, legTop ?? -Infinity);
        // Keep a vector rim unless a nearer face may clip it. In that case send
        // the rim through the same hidden-line splitter as the interior strokes.
        const { center: c, radius: r } = symbol;
        let clipped = false;
        if (symbol.shape === "round") {
          index.over({ minU: c.x - r, minV: c.y - r, maxU: c.x + r, maxV: c.y + r }, riseNear, face => {
            clipped = (top.get(face.owner) ?? -Infinity) > riseNear;
            return clipped;
          });
        }
        if (clipped && p.noHiddenLines) return;
        drawing(p, { elementId: el.id });
        drawRiseDropSymbol({
          ...symbol,
          circle: clipped ? undefined : (at, radius, pen) => circleIn(p, at, radius, projectionPen(pen), tone, elementDash),
          line: (a, b, pen) => {
            if (!p.noHiddenLines) pending.push({ a, b, pen: projectionPen(pen), tone, dash: elementDash, owner: el.id, category, riseNear });
          },
        });
      });
    } : undefined;
    const elGraphicsCtx = look.detailLevel ? { ...graphicsCtx, detail: look.detailLevel } : graphicsCtx;
    if (!isUnderlayBelow && !aboveCut?.(el) && generated.key(el, look)) {
      const key = planKeyOf(el, elGraphicsCtx);
      if (key && key.length > 0) planKeys.push({ el, key });
    }
    const graphics = planGraphicsOf(el, elGraphicsCtx);
    const needsBody = body || display.hatchOf?.(el.id) != null;
    if (graphics) {
      // If a pack-contributed kind explicitly returns no plan graphics for this view's discipline
      // (e.g. a site grading TIN on an MEP/arch plan), skip it completely so its 3D solid never
      // acts as an invisible hidden-line occluder erasing under-slab or underground runs!
      if (graphics.length === 0) continue;
      if (needsBody) bodies.push(el);
      // Looking up, a roof overhead has no linework, but its body still hides what stands on it.
      if (aboveCut?.(el)) continue;
      drawPlanGraphics(p, el, graphics, { line, screened: lineToned("halftone") }, tone, generated.label(el, look), look.lineWeights.cut ?? (el.kind === "wall" ? "medium" : "heavy"), el.kind === "opening" ? view.props?.openingMarks?.[el.id]?.move : undefined);
      continue;
    }
    if (needsBody) bodies.push(el);
    if (aboveCut?.(el)) continue;
    if (ownerNotLoaded(el)) {
      drawStoredOutline(el, lineToned("halftone"));
      continue;
    }
    switch (el.kind) {
      case "wall": {
        const n = perp(unit(sub(el.end, el.start)));
        const half = el.thickness / 2;
        const wallPen = look.lineWeights.cut ?? "heavy";
        lineIn(p, add(el.start, scale(n, half)), add(el.end, scale(n, half)), wallPen, tone);
        lineIn(p, add(el.start, scale(n, -half)), add(el.end, scale(n, -half)), wallPen, tone);
        lineIn(p, add(el.start, scale(n, half)), add(el.start, scale(n, -half)), wallPen, tone);
        lineIn(p, add(el.end, scale(n, half)), add(el.end, scale(n, -half)), wallPen, tone);
        break;
      }
      case "opening": {
        const own = view.props?.openingMarks?.[el.id];
        if (openingTagsShown && !own?.hidden && !taggedHere.has(el.id)) {
          const from = p.prims.length;
          textIn(p, movedOnPaper(p, el.position, own?.move), el.mark, 2, "middle", tone);
          // One a person moved stays where they put it.
          if (!own?.move) for (let i = from; i < p.prims.length; i++) openingMarks.push(i);
        }
        const jamb = scale(openingDirection(el, model.elements), el.width / 2);
        lineIn(p, sub(el.position, jamb), add(el.position, jamb), "thin", tone);
        break;
      }
      case "room": {
        if (spacesLabeled && !taggedHere.has(el.id)) {
          const rs = resolveTextStyle(model, "space_label");
          const styleObj = rs
            ? { bold: rs.bold, italic: rs.italic, fontFamily: rs.fontFamily, mask: rs.mask ?? true, color: rs.color }
            : { mask: true };
          for (const line of spaceLabelLines(model, el, centroidOf(el.outline), p.scale, p.page.turnDeg, view.props?.roomLabelFormat)) textIn(p, line.at, line.text, line.sizeMm, "middle", tone, styleObj);
        }
        break;
      }
      case "slab": {
        if (el.outline.length >= 3) {
          polygonIn(p, el.outline, "thin", tone, p.dash);
          if (el.placement?.kind === "area" && el.placement.holes) {
            for (const hole of el.placement.holes) {
              if (hole.length >= 3) polygonIn(p, hole, "thin", tone, p.dash);
            }
          }
          // A slab whose top face is water (a pool, pond or fountain basin at its water line) draws the water symbol inside its outline.
          if (resolveElementFaceMaterials(model, el).top?.surfaceHatch === "water") {
            drawWaterSurfaceHatch(p, el.outline, el.placement?.kind === "area" ? el.placement.holes : undefined, tone);
          }
          const gradient = slabSlopeGradient(el);
          if (gradient) drawSlabSlopeArrow(p, el.outline, gradient, tone, el.placement?.kind === "area" ? el.placement.holes : undefined);
          // A turned-down or thickened edge is below the slab, so it draws hidden: its inner side and ends dashed (a taper's bottom too), the outer face being the slab's own edge.
          for (const r of readSlabEdgeThickenings(el).resolved) {
            const side = (pick: (s: (typeof r.segments)[number]) => readonly [Vec2, Vec2]) => r.segments.forEach((s) => lineIn(p, pick(s)[0], pick(s)[1], "thin", tone, HIDDEN_DASH));
            side((s) => [s.innerTopA, s.innerTopB]);
            if (r.thickening.profile === "tapered") side((s) => [s.innerBotA, s.innerBotB]);
            const first = r.segments[0];
            const last = r.segments[r.segments.length - 1];
            if (!first || !last) throw new Error(`Edge thickening ${r.thickening.id} on slab ${el.id} follows no edge, so its ends can't be drawn.`);
            lineIn(p, first.outerA, first.innerTopA, "thin", tone, HIDDEN_DASH);
            lineIn(p, last.outerB, last.innerTopB, "thin", tone, HIDDEN_DASH);
          }
        }
        break;
      }
      case "grid": {
        // Revit/AIA structural grid: chain-dash line extending past the crop box into the annotation margin with circular white-masked grid bubble.
        const pushGrid = (prim: Primitive) => {
          const from = p.prims.length;
          p.prims.push(prim);
          markAnnotationUnclipped(p, from);
        };
        const drawBubble = (c: Vec2) => {
          const ring: Vec2[] = [];
          for (let i = 0; i < 24; i++) {
            const ang = (i / 24) * Math.PI * 2;
            ring.push({ x: c.x + GRID_BUBBLE_RADIUS_MM * Math.cos(ang), y: c.y + GRID_BUBBLE_RADIUS_MM * Math.sin(ang) });
          }
          pushGrid({ kind: "fill", points: ring, grey: 1 });
          pushGrid({ kind: "circle", at: c, r: GRID_BUBBLE_RADIUS_MM, pen: "thin", tone });
          pushGrid({ kind: "text", at: { x: c.x, y: c.y + 1.05 }, text: el.label, size: 2.8, anchor: "middle", bold: true, tone });
        };
        const gridTone = tone === "ink" ? "halftone" : tone;
        const arc = gridArcOf(el);
        if (arc) {
          for (const mark of gridArcMarks(arc, p)) {
            if (mark.circle) pushGrid({ kind: "circle", ...mark.circle, pen: "thin", tone: gridTone, dash: GRID_LINE_DASH });
            for (const [a, b] of mark.strokes) pushGrid({ kind: "line", a, b, pen: "thin", tone: gridTone });
            for (const c of mark.bubbles) drawBubble(c);
          }
          break;
        }
        const geo = planGridBubbles(view, p, el);
        if (!geo) break;
        const headA = gridHeads.heads.get(gridHeadKey(el.id, "a"));
        const headB = gridHeads.heads.get(gridHeadKey(el.id, "b"));
        pushGrid({ kind: "line", a: headA?.shaft ?? geo.shaft.a, b: headB?.shaft ?? geo.shaft.b, pen: "thin", tone: gridTone, dash: GRID_LINE_DASH });
        // A jogged head leaves the grid line with a slanted leader, then a short straight stub into the bubble.
        const jogLeader = (head: typeof headA) => {
          if (!head || head.lateral === 0) return;
          if (!head.elbow) {
            // Preserve a paired offset's single leader. Its end is masked by the ring.
            pushGrid({ kind: "line", a: head.shaft, b: head.center, pen: "thin", tone: gridTone });
            return;
          }
          const stubEnd = { x: head.elbow.x + head.out.x * GRID_HEAD_STUB_MM, y: head.elbow.y + head.out.y * GRID_HEAD_STUB_MM };
          const pen = { pen: "thin" as const, tone: tone === "ink" ? ("halftone" as const) : tone };
          pushGrid({ kind: "line", a: head.anchor, b: head.elbow, ...pen });
          pushGrid({ kind: "line", a: head.elbow, b: stubEnd, ...pen });
        };
        jogLeader(headA);
        jogLeader(headB);
        drawBubble(headA?.center ?? geo.bubbleA);
        if (geo.hasBubbleB) drawBubble(headB?.center ?? geo.bubbleB);
        break;
      }
      case "column": {
        const hx = el.size.x / 2;
        const hy = el.size.y / 2;
        const c = el.position;
        const rad = el.placement?.kind === "point" && el.placement.rotationDeg ? (el.placement.rotationDeg * Math.PI) / 180 : 0;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const corner = (dx: number, dy: number): Vec2 => ({ x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos });
        // A column with its own section (an imported I or H) is cut as that outline.
        polygonIn(p, columnSectionPlan(el) ?? [corner(-hx, -hy), corner(hx, -hy), corner(hx, hy), corner(-hx, hy)], look.lineWeights.cut ?? "heavy", tone);
        // A hollow column is cut with its void's outline too.
        const voidPlan = columnSectionHolePlan(el);
        if (voidPlan) polygonIn(p, voidPlan, look.lineWeights.cut ?? "heavy", tone);
        break;
      }
      case "beam": {
        lineIn(p, el.start, el.end, look.lineWeights.projection ?? "medium", tone, p.dash);
        break;
      }
      case "tag": {
        if (explicitTagsHidden(view)) break;
        if (view.props?.annotationCrop === false || inside(p, el.position)) {
          const startIdx = p.prims.length;
          p.tags.push({ elementId: el.targetId, ref: "insertion", text: el.text, at: p.toPaper(el.position) });
          textIn(p, el.position, el.text, 2.5, "start", tone);
          markAnnotationUnclipped(p, startIdx);
        }
        break;
      }
      case "dimension": {
        const a = model.elements[el.aId];
        const b = model.elements[el.bId];
        const pa = a ? anchorOf(a) : null;
        const pb = b ? anchorOf(b) : null;
        if (pa && pb) {
          const startIdx = p.prims.length;
          drawLinearDimension(p, pa, pb, el.offset, tone, unitSystemOf(model));
          if (view.props?.annotationCrop !== undefined) markAnnotationUnclipped(p, startIdx);
        }
        break;
      }
      case "run_segment": {
        const suppressIndividualLabel = callouts.runIds.has(el.id);
        const runLabelText = runsLabeled && !suppressIndividualLabel && !taggedHere.has(el.id) ? autoRunLabel(model, el) : undefined;
        const label = runsLabeled && !suppressIndividualLabel && !taggedHere.has(el.id)
          ? (at: Vec2, text: string, size: number, anchor?: "start" | "middle" | "end", style?: TextDrawStyle) => {
              if (!inside(p, at)) return;
              p.tags.push({ elementId: el.id, ref: "centerline_mid", text, at: p.toPaper(at) });
              pendingRunLabels.push({ at, text, size, anchor: anchor ?? "middle", tone, style: style ?? { mask: true }, owner: el.id });
            }
          : null;
        const effectiveDetail = look.detailLevel ?? display.detail;
        const showCodes = view.props?.showLineCodes !== false;
        const lineCode = showCodes ? runLineCode(model.elements, el) : undefined;
        const frameRot = frame.rotationDeg ?? 0;
        const printCode = (at: Vec2, text: string, size: number, rotationDeg: number): void => {
          let paperDeg = rotationDeg + frameRot;
          while (paperDeg > 90) paperDeg -= 180;
          while (paperDeg <= -90) paperDeg += 180;
          if (body) {
            pendingInline.push({ at, text, size, tone, paperDeg, owner: el.id });
          } else {
            p.prims.push({ kind: "text", at: p.toPaper(at), text, size, anchor: "middle", vAlign: "middle", mask: true, ...(tone !== "ink" ? { tone } : {}), ...(paperDeg ? { rotate: -paperDeg } : {}) });
          }
        };
        const inlineText = lineCode
          ? (at: Vec2, text: string, size: number, rotationDeg: number, gapMm: number, snug: boolean, force?: boolean): boolean => {
              if (!labels.reserve(el, at, text, size, rotationDeg, gapMm, snug, force)) return false;
              printCode(at, text, size, rotationDeg);
              return true;
            }
          : undefined;
        const fittingIsSingleLine = (f: RunFitting): boolean => {
          const fLook = elementLook(model, view, f);
          const fDetail = fLook.detailLevel ?? display.detail;
          return isSingleLineRun(f.domain, f.ports[0]?.size ?? el.size, fDetail, fLook.singleLineBelowMm);
        };
        const displayOffset = runOffsets.get(el.id);
        const endOffs = runLayout.endpointOffsets.get(el.id);
        const isSingleHorizontal = !el.flex && Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y) >= 0.01 && isSingleLineRun(el.domain, el.size, effectiveDetail, look.singleLineBelowMm);
        if (planJunctions && Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y) < 0.01) {
          planJunctions.push(p.toPaper(displayOffset ? add({ x: el.start.x, y: el.start.y }, displayOffset) : { x: el.start.x, y: el.start.y }));
        }
        const segLine = isSingleHorizontal
          ? lineToned(ceiling && !fullInk ? "halftone" : tone, { group: el.systemId, elevationMm: (reached.get(el.id) ?? floor) + (el.start.z + el.end.z) / 2 })
          : line;
        drawRunSegment(model, el, segLine, label, frame.scale, {
          detail: effectiveDetail,
          singleLineBelowMm: look.singleLineBelowMm,
          ...(lineCode ? { lineCode, inlineText } : {}),
          singleLinePen: el.domain === "duct" ? "wide" : "medium",
          clipBounds: { min: p.min, max: p.max },
          fittingHidden: f => hiddenById(view.props, f.id),
          fittingIsSingleLine,
          riseSymbol,
          circle: (c, r, pen) => circleIn(p, c, r, projectionPen(pen), tone),
          ...(displayOffset ? { displayOffset } : {}),
          ...(endOffs?.start ? { startDisplayOffset: endOffs.start } : {}),
          ...(endOffs?.end ? { endDisplayOffset: endOffs.end } : {}),
          ...(runLabelText ? { labelText: runLabelText } : {}),
          ...(view.props?.runLabelMoves?.[el.id] ? { labelMove: view.props.runLabelMoves[el.id], handPlaced: labels.byHand(printCode) } : {}),
          showInsulation: !runInsulationHidden(view),
          deferLabel: labels.defer,
          ...(roomNames ? { roomNames } : {}),
          takenBoxes: takenPartBoxes,
          symbolScale: symScale,
        });
        break;
      }
      case "run_fitting": {
        const effectiveDetail = look.detailLevel ?? display.detail;
        const displayOffset = fittingOffsetOf(el);
        if (planJunctions) {
          planJunctions.push(p.toPaper(displayOffset ? add(el.position, displayOffset) : el.position));
        }
        drawRunFitting(model, el, line, effectiveDetail === "fine", frame.scale, {
          detail: effectiveDetail,
          singleLineBelowMm: look.singleLineBelowMm,
          singleLinePen: el.domain === "duct" ? "wide" : "medium",
          riseSymbol,
          circle: (c, r, pen) => circleIn(p, c, r, projectionPen(pen), tone),
          ...(displayOffset ? { displayOffset } : {}),
          showInsulation: !runInsulationHidden(view),
          symbolScale: symScale,
        });
        break;
      }
      case "part":
        if (el.planned !== undefined) break;
        deferredParts.push({ el, tone, planSymbol: look.planSymbol, detail: look.detailLevel ?? display.detail, projectionPen, elementDash });
        shownParts.set(el.id, el);
        break;
      case "ceiling":
        // Looking up: a ceiling draws in a ceiling plan only (a floor plan's cut is below it).
        if (ceiling) drawCeilingOnPlan(p, frame, el, look.lineWeights.projection ?? "medium", tone, model, tagsShown && !taggedHere.has(el.id));
        else if (body && !fillsFaces(display.style)) bodies.pop();
        break;
      default:
        // Nothing draws for this kind (insulation between rafters), so in a line drawing it must not hide
        // what does: runs below it lost their outlines. A shaded plan still paints its faces.
        if (body && !fillsFaces(display.style)) bodies.pop();
        break;
    }
    if (el.kind === "run_segment" || el.kind === "run_fitting") {
      const from = p.prims.length;
      drawLoadPoints(model, view, el.id, p, pending, shownAs, tone, frame.scale);
      for (let i = from; i < p.prims.length; i++) loadNames.push(i);
    }
  }
  drawing(p);
  // Later segments can cross either candidate side of an earlier run.
  labels.finish();
  separateLoadNames(p, frame, loadNames, takenPartBoxes, pending);
  p.dash = undefined;
  drawSpaceLabels(model, view, p, shownAs, taggedHere);

  // Hidden lines: element bodies seen from above (below for a ceiling plan).
  const style = display.style;
  const emitInline = (t: { at: Vec2; text: string; size: number; tone: Tone; paperDeg: number; owner: string }) => {
    drawing(p, { elementId: t.owner });
    p.prims.push({ kind: "text", at: p.toPaper(t.at), text: t.text, size: t.size, anchor: "middle", vAlign: "middle", mask: true, ...(t.tone !== "ink" ? { tone: t.tone } : {}), ...(t.paperDeg ? { rotate: -t.paperDeg } : {}) });
  };
  // Keys print last and in full ink: their leaders and boxes sit over the linework, whatever hides or screens the record itself.
  const emitPlanKeys = () => {
    const ink: PlanLine = (a, b, pen, dash, color) => lineIn(p, a, b, pen, "ink", dash, undefined, color);
    for (const k of planKeys) {
      drawing(p, { elementId: k.el.id });
      drawPlanGraphics(p, k.el, k.key, { line: ink, screened: ink }, "ink", true, "heavy");
    }
    drawing(p);
  };
  const emitRunLabels = () => {
    emitPlanKeys();
    for (const rl of pendingRunLabels) {
      drawing(p, { elementId: rl.owner });
      textIn(p, rl.at, rl.text, rl.size, rl.anchor, rl.tone, rl.style);
    }
    drawing(p);
    if (callouts.fitting.length > 0) {
      // Seed explicit placed tags and run sizes into `takenPartBoxes` so stacked callout frames never collide with them.
      for (const item of documentIndex(model).itemsByOwner.get(view.id) ?? []) {
        if (!item.tag || item.deleted || !item.points[0] || hiddenById(view.props, item.id)) continue;
        takenPartBoxes.add(around(p.page.to(item.points[0]), 7 * frame.scale, 2.6 * frame.scale));
      }
      for (const rl of pendingRunLabels) {
        const hw = (rl.text.length * 0.36 * rl.size + 1.0) * frame.scale;
        const hh = (rl.size * 0.7 + 0.7) * frame.scale;
        takenPartBoxes.add(around(p.page.to(rl.at), hw, hh));
      }
      drawStackedRunCallouts(model, p, frame.scale, callouts.fitting, takenPartBoxes, ceiling ? "halftone" : "ink");
    }
  };
  if (!hidesEdges(style) && !fillsFaces(style)) {
    const start = p.prims.length;
    for (const l of pending) {
      drawing(p, { elementId: l.markerId ?? l.owner });
      visibleLine(l, l.a, l.b);
    }
    for (const t of pendingInline) emitInline(t);
    drawing(p);
    const idx = foregroundParts(start, deferredParts);
    emitRunLabels();
    return idx;
  }
  // Only what the lines hide behind each other is worked out below: an inline label is still kept or dropped by what covers it.
  if (p.noHiddenLines) pending.length = 0;
  // Check double-line overhead runs up front: when a hidden-line plan has no shaded fills,
  // no pending edges/inline labels to occlude, and no double-line runs to mask against,
  // projecting 3D occlusion faces for every body produces nothing and can be skipped cleanly.
  const maskedRunOwners = new Set<string>();
  if (hidesEdges(style) && !ceiling) {
    for (const el of bodies) {
      if (el.kind === "run_segment" || el.kind === "run_fitting") {
        const size = el.kind === "run_segment" ? el.size : el.ports[0]?.size;
        if (!size || (size.shape !== "rect" && size.shape !== "round" && size.shape !== "oval")) continue;
        const elLook = elementLook(model, view, el);
        const effDetail = elLook.detailLevel ?? display.detail;
        if (!isSingleLineRun(el.domain, size, effDetail, elLook.singleLineBelowMm)) {
          maskedRunOwners.add(el.id);
        }
      }
    }
  }
  if (!fillsFaces(style) && pending.length === 0 && pendingInline.length === 0 && rises.length === 0 && maskedRunOwners.size === 0 && !display.hatchOf) {
    const idx = flushParts();
    emitRunLabels();
    drawPlanForegroundUnderlays();
    return idx;
  }
  // The view range's rule for what hides what. A plan cuts the building at its cut plane and looks one way
  // from it: down for a floor plan, up for a ceiling plan. A body of the building itself (a roof, a stair,
  // any kind whose solid has the building role) hides only with what it has on the seen side of that plane:
  // wholly beyond the cut it hides nothing, and cut by it, it hides with what is left and its section there.
  // Services and equipment are never cut by a plan: it shows them whole through its range, so they hide whole.
  const projector = planProjector(ceiling);
  const cutProjector = planProjector(ceiling, cutZ);
  const index = new FaceIndex();
  const top = new Map<string, number>();
  const solids = new Map<string, ElementSolid>();
  const tones = new Map<string, Tone>();
  const faces: Face[] = [];
  const inks = display.inks?.through(projector, (o) => solids.get(o));
  for (const el of bodies) {
    const solid = elementSolid(model, el, reached.get(el.id) ?? floor, "display", graphicsCtx.standing, detailFor(model, view, el, display));
    if (!solid) continue;
    const cutAway = solid.role === BUILDING_ROLE;
    // Only surface ink looks the full solid up again. Let hidden-line plans
    // release each mesh as soon as its projected faces and height are known.
    if (inks) solids.set(el.id, solid);
    const projectedFaces = projectSolidFaces(inks ? solidInFinishes(solid) : solid, cutAway ? cutProjector : projector);
    if (projectedFaces.length === 0) {
      // Wholly beyond the cut: it hides nothing. Its own linework keeps its own height, so services above it still hide it.
      const own = cutAway ? solidNearest(solid, projector) : -Infinity;
      if (Number.isFinite(own)) top.set(el.id, own);
      continue;
    }
    let nearest = -Infinity;
    const isHatched = display.hatchOf?.(el.id) !== null && display.hatchOf !== null;
    for (const f of projectedFaces) {
      if (!inks?.seeThrough(f)) index.add(f);
      // The index keeps every occluder. Only fills, run masks and hatched faces need a second list.
      if (inks || maskedRunOwners.has(f.owner) || isHatched) faces.push(f);
      for (const q of f.poly) nearest = Math.max(nearest, q.near);
    }
    top.set(el.id, nearest);
    if (inks || isHatched) tones.set(el.id, shownAs(el).halftone ? "halftone" : toneFor(model, view, el));
  }
  if (inks) fillFaces(p, facesInSight(faces, inks.seeThrough), inks.ink, (o) => tones.get(o) ?? "ink");
  if (!drawsEdges(style)) {
    if (display.hatchOf && !p.noHiddenLines) drawFaceHatch(p, faces, display.hatchOf, index, (o) => tones.get(o) ?? "ink", projector);
    const idx = flushParts();
    emitRunLabels();
    drawPlanForegroundUnderlays();
    return idx;
  }
  // In hidden-line plan mode (not ceiling plans) with double-line overhead runs, draw lower floor-level parts first
  // (geometrically clipped against overhead runs via splitHidden) so background linework never bleeds through.
  // When there are no double-line overhead runs, keep the normal deferred-part draw order.
  let maxRunNear = -Infinity;
  for (const id of maskedRunOwners) {
    const rn = top.get(id);
    if (rn !== undefined && rn > maxRunNear) maxRunNear = rn;
  }
  const bgParts: typeof deferredParts = [];
  const fgParts = maskedRunOwners.size > 0 ? [] : deferredParts;
  if (maskedRunOwners.size > 0) {
    for (const dp of deferredParts) {
      (isBackgroundPart(dp, top.get(dp.el.id), maxRunNear) ? bgParts : fgParts).push(dp);
    }
  }
  const bgStart = bgParts.length > 0 ? drawPartList(bgParts, { index, top }) : -1;
  // In hidden-line floor plans, opaque white interior masks for double-line overhead runs & fittings
  // paint inline over walls, cut poché, room labels, grids, and lower furniture before the run's own ink outlines draw on top.
  if (hidesEdges(style) && !fillsFaces(style) && !ceiling && maskedRunOwners.size > 0) {
    const masks: ModelBox[] = [];
    for (const f of faces) {
      const poly = f.poly.map((q) => ({ x: q.u, y: q.v }));
      for (const piece of clipFillToPainter(p, poly)) {
        const points = piece.map((q) => p.toPaper(q));
        drawing(p, { elementId: f.owner });
        p.prims.push({ kind: "fill", points, grey: 1 });
        if (openingMarks.length > 0) masks.push(boundsOfPoints(points));
      }
    }
    for (const i of openingMarks) {
      const mark = p.prims[i];
      if (mark?.kind === "text") p.prims[i] = markBesideMasks(mark, masks);
    }
  }
  if (display.hatchOf && hidesEdges(style) && !p.noHiddenLines) {
    drawFaceHatch(p, faces, display.hatchOf, index, (o) => tones.get(o) ?? "ink", projector);
  }
  const beforeRuns = p.prims.length;
  // Run masks must be painted before the rim and interior of a rise.
  for (const rise of rises) rise(index, top);
  // Exact local 3D depth along curved/sloped flex runs so a drop collar below an overhead main never pokes above that main.
  const flexNearAt = (el: Extract<BimElement, { kind: "run_segment" }>, u: number, v: number): number => {
    const pts = flexPoints(el);
    const elFloor = reached.get(el.id) ?? floor;
    const r = (el.size.shape === "round" ? el.size.diameter : 200) / 2;
    let bestZ = el.end.z;
    let bestD2 = Infinity;
    let p0: RunPoint | undefined;
    for (const p1 of pts) {
      if (p0 === undefined) {
        p0 = p1;
        continue;
      }
      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 1e-6 ? Math.max(0, Math.min(1, ((u - p0.x) * dx + (v - p0.y) * dy) / len2)) : 0;
      const qx = p0.x + dx * t;
      const qy = p0.y + dy * t;
      const d2 = (u - qx) * (u - qx) + (v - qy) * (v - qy);
      if (d2 < bestD2) {
        bestD2 = d2;
        bestZ = p0.z + (p1.z - p0.z) * t;
      }
      p0 = p1;
    }
    const worldZ = elFloor + bestZ + (ceiling ? -r : r);
    return ceiling ? -worldZ : worldZ;
  };
  const singleLineRunOwners = new Set<string>();
  for (const l of pending) {
    if (l.runMeta) singleLineRunOwners.add(l.owner);
  }
  for (const l of pending) {
    drawing(p, { elementId: l.markerId ?? l.owner });
    if (!hidesEdges(style)) {
      visibleLine(l, l.a, l.b);
      continue;
    }
    const ownerEl = model.elements[l.owner];
    const fallbackNear = ownerEl?.kind === "opening" ? floor + ownerEl.height : Infinity;
    const near = l.riseNear ?? top.get(l.owner) ?? fallbackNear;
    const isFlexRun = ownerEl?.kind === "run_segment" && Boolean(ownerEl.flex);
    const near0 = isFlexRun ? flexNearAt(ownerEl, l.a.x, l.a.y) : near;
    const near1 = isFlexRun ? flexNearAt(ownerEl, l.b.x, l.b.y) : near;
    const edgeNear = isFlexRun ? (t: number) => near0 + (near1 - near0) * t : () => near;
    // Single-line schematic runs cross each other via crisp 2.2 mm drafting breaks in `breakPlanLineCrossings`,
    // not sub-millimetre 3D pipe-OD micro-clips (which visually close up under stroke linecaps).
    const ignoreFace = l.runMeta
      ? (f: Face) => f.owner === l.owner || singleLineRunOwners.has(f.owner)
      : (f: Face) => f.owner === l.owner;
    const split = splitHidden({ u: l.a.x, v: l.a.y, near: near0 }, { u: l.b.x, v: l.b.y, near: near1 }, index, edgeNear, ignoreFace);
    for (const [a, b] of split.visible) visibleLine(l, { x: a.u, y: a.v }, { x: b.u, y: b.v });
    if (display.dashed(l.category)) for (const [a, b] of split.hidden) lineIn(p, { x: a.u, y: a.v }, { x: b.u, y: b.v }, "thin", l.tone, HIDDEN_DASH, undefined, l.color);
  }
  for (const t of pendingInline) {
    if (!hidesEdges(style)) {
      emitInline(t);
      continue;
    }
    const near = top.get(t.owner) ?? Infinity;
    const vis = splitHidden({ u: t.at.x - 0.5, v: t.at.y, near }, { u: t.at.x + 0.5, v: t.at.y, near }, index, () => near);
    if (vis.visible.length > 0) emitInline(t);
  }
  drawing(p);
  const fgStart = foregroundParts(beforeRuns, fgParts);
  emitRunLabels();
  drawPlanForegroundUnderlays();
  return bgStart >= 0 ? bgStart : fgStart;
}

/**
 * One record's plan graphics (its kind row's `planGraphics`): seen linework
 * through the element's own line (projection weight, hidden-line hold, phase
 * dash), cut linework at the view's cut weight, boxes, texts, and each
 * labelled tag place as a tag when the view shows the record's own label.
 */
function drawPlanGraphics(
  p: Painter,
  el: BimElement,
  graphics: readonly PlanGraphic[],
  lines: { readonly line: PlanLine; readonly screened: PlanLine },
  tone: Tone,
  showLabel: boolean,
  cutPen: Pen,
  labelMove?: Vec2,
): void {
  for (const g of graphics) {
    switch (g.form) {
      case "line":
      case "polyline":
      case "arc":
      case "rect": {
        const dash = g.form === "rect" ? undefined : dashOf(g.dash);
        const screened = (g.form === "line" || g.form === "polyline") && g.tone === "halftone";
        const line = screened ? lines.screened : lines.line;
        if (g.form === "polyline" && g.closed && g.fill && g.points.length >= 3) {
          const grey = fillHexToGrey(g.fill);
          const pieces = clipFillToPainter(p, g.points);
          if (pieces.length > 0) {
            // Paint wall cut poché & white masks inline into `p.prims` so walls always mask underlying slab/ceiling centerlines cleanly.
            if (grey >= 0.995 || el.kind === "wall") {
              for (const piece of pieces) {
                p.prims.push({ kind: "fill", points: piece.map((q) => p.toPaper(q)), grey, ...(grey < 0.995 && (screened ? "halftone" : tone) !== "ink" ? { tone: screened ? "halftone" : tone } : {}) });
              }
            } else {
              fillIn(p, g.points, { grey }, screened ? "halftone" : tone);
            }
          }
        }
        for (const [a, b] of graphicSegments(g)) {
          const color = g.form === "line" || g.form === "polyline" ? g.colour : undefined;
          if (g.pen === "cut") lineIn(p, a, b, cutPen, screened ? "halftone" : tone, dash, undefined, color);
          else line(a, b, penOf(g.pen), dash, color);
        }
        break;
      }
      case "text":
        placedTextIn(p, g.at, g.text, g.heightMm, g.anchor ?? "start", tone, g.bold === true, g.rotationDeg, g.paperOffsetMm);
        break;
      case "tag_place": {
        const at = movedOnPaper(p, g.at, labelMove);
        if (g.text === undefined || !showLabel || !inside(p, at)) break;
        p.tags.push({ elementId: el.id, ref: g.ref ?? "insertion", text: g.text, at: p.toPaper(at) });
        placedTextIn(p, at, g.text, g.heightMm ?? 2.5, g.anchor ?? "start", tone, g.bold === true, g.rotationDeg, undefined);
        break;
      }
    }
  }
}

/** `textIn`, turned by `rotationDeg` (counter-clockwise in the model) and nudged on paper by `paperOffset`. */
const movedOnPaper = (p: Pick<Painter, "scale" | "page">, at: Vec2, move: Vec2 | undefined): Vec2 => (move ? add(at, paperMoveInModel(move, p.scale, p.page.turnDeg)) : at);

function placedTextIn(p: Painter, at: Vec2, text: string, size: number, anchor: "start" | "middle" | "end", tone: Tone, bold: boolean, rotationDeg: number, paperOffset: Vec2 | undefined): void {
  if (!rotationDeg && !paperOffset) {
    textIn(p, at, text, size, anchor, tone, bold);
    return;
  }
  if (!textFits(p, at, text, size, anchor, 0, rotationDeg)) return;
  const placed = p.toPaper(at);
  const paperAt = paperOffset ? { x: placed.x + paperOffset.x, y: placed.y + paperOffset.y } : placed;
  p.prims.push({ kind: "text", at: paperAt, text, size, anchor, ...(bold ? { bold } : {}), ...(tone !== "ink" ? { tone } : {}), ...(rotationDeg ? { rotate: -rotationDeg } : {}) });
}

/** A record of an add-on that isn't loaded here: its kind is no kernel kind and no row in force names it. */
function ownerNotLoaded(el: BimElement): boolean {
  return !isKernelElementKind(el.kind) && kindRowOf(el.kind) === undefined;
}

const isPoint = (v: unknown): v is Vec2 => typeof v === "object" && v !== null && typeof Reflect.get(v, "x") === "number" && typeof Reflect.get(v, "y") === "number";

const UNLOADED_MARK_HALF_MM = 150;

/**
 * What a plan keeps of a record whose add-on isn't loaded: its stored
 * outline, screened, from the fields every placed record keeps (a run's
 * `start` and `end`, a box's `position` and `size`, a point's `position`, an
 * `outline`). Nothing is read from the add-on's own values.
 */
function drawStoredOutline(el: BimElement, line: PlanLine): void {
  const start = storedField(el, "start");
  const end = storedField(el, "end");
  if (isPoint(start) && isPoint(end)) {
    line(start, end, "medium");
    return;
  }
  const outline = storedField(el, "outline");
  if (Array.isArray(outline) && outline.length >= 3 && outline.every(isPoint)) {
    for (const [a, b] of graphicSegments({ form: "polyline", points: outline, closed: true, pen: "thin" })) line(a, b, "thin");
    return;
  }
  const position = storedField(el, "position");
  if (!isPoint(position)) return;
  const size = storedField(el, "size");
  const box = isPoint(size) ? size : { x: 2 * UNLOADED_MARK_HALF_MM, y: 2 * UNLOADED_MARK_HALF_MM };
  for (const [a, b] of graphicSegments({ form: "rect", center: position, size: box, pen: "thin" })) line(a, b, "thin");
}

/** Typicals' copies (their parts, in place) and the plan's view graphics: under-parts runs behind parts, over-parts annotations above them. */
function drawPlanConnections(
  model: ModelState,
  view: ViewElement,
  p: Painter,
  display: Display,
  shownParts: Map<string, PartInstance>,
  takenPartBoxes: PartLabelIndex,
  firstPartIdx: number,
): void {
  const marksShown = partMarksShown(view);
  const marked = partMarkedIn(model, view);
  const symScale = view.props?.symbolScale ?? 1;
  for (const copy of typicalCopiesOf(model, shownParts.values())) {
    const look = elementLook(model, view, copy);
    const tone = lookTone(look, disciplineTone(model.elements, view, copy));
    drawing(p, { elementId: copy.id });
    drawPartSymbol(model, copy, (a, b, pen) => lineIn(p, a, b, pen, tone), (at, text, size, anchor, style) => textIn(p, at, text, size, anchor ?? "middle", tone, style), look.planSymbol, display.detail, {
      scale: p.scale,
      symbolScale: symScale,
      showMark: marksShown && marked(copy),
      typeMarkFallback: view.props?.typeMarkFallback,
      fill: (pts, grey) => {
        for (const piece of clipFillToPainter(p, pts)) {
          p.prims.push({ kind: "fill", points: piece.map(p.toPaper), grey, ...(tone !== "ink" ? { tone } : {}) });
        }
      },
      circle: (c, r, pen) => circleIn(p, c, r, pen, tone),
      takenBoxes: takenPartBoxes,
    });
  }
  drawing(p);
  const window = boxAround(boxCorners(p).map(p.toPaper));
  const underPrims: Primitive[] = [];
  drawViewGraphics({ model, view, shown: shownParts, toPaper: p.toPaper, scale: p.scale, detail: display.detail, window, prims: underPrims }, "under_parts");
  if (underPrims.length > 0) {
    let insertAt = firstPartIdx >= 0 ? firstPartIdx : p.prims.length;
    // Colour goes under words: text a zone or run colour would paint over prints on top of it instead,
    // unless an opaque mask already hides that text.
    const covered = textUnderColour(p.prims, insertAt, underPrims);
    if (covered.size > 0) {
      const before = p.prims.slice(0, insertAt).filter((q) => !covered.has(q));
      const rest = p.prims.slice(insertAt).filter((q) => !covered.has(q));
      insertAt = before.length;
      p.prims.length = 0;
      for (const q of before) p.prims.push(q);
      for (const q of rest) p.prims.push(q);
      underPrims.push(...covered);
    }
    if (insertAt >= p.prims.length) {
      for (const q of underPrims) p.prims.push(q);
    } else {
      const tail = p.prims.slice(insertAt);
      p.prims.length = insertAt;
      for (const q of underPrims) p.prims.push(q);
      for (const q of tail) p.prims.push(q);
    }
  }
  drawViewGraphics({ model, view, shown: shownParts, toPaper: p.toPaper, scale: p.scale, detail: display.detail, window, prims: p.prims }, "over_parts");
}

/**
 * A ceiling in a ceiling plan: its outline and openings, and at the middle its
 * height (`ceilingHeightText`). A sloped plane adds, under that, an arrow up
 * its slope and under the arrow the rise ("UP 3 IN 12"). A
 * cloud and exposed structure draw dashed: they are not a closed lid.
 */
function drawCeilingOnPlan(p: Painter, frame: ViewFrame, c: Ceiling, pen: Pen, tone: Tone, model?: ModelState, showLabel = true): void {
  if (c.outline.length < 3) return;
  const form = isOpenToStructure(c) ? "open_to_structure" : ceilingForm(c);
  const dash = form === "cloud" || form === "open_to_structure" ? [3, 1.5] : undefined;
  polygonIn(p, c.outline, pen, tone, dash ?? p.dash);
  for (const hole of c.holes ?? []) if (hole.length >= 3) polygonIn(p, hole, "thin", tone);
  // Real-scale ACT ceiling tile grid on flat or cloud ceilings (explicit `c.grid` with origin/rotation, else exact 2'×4' = 1219.2×609.6 mm or 2'×2' = 609.6×609.6 mm from material hatch).
  if (form === "flat" || (form === "cloud" && c.grid)) {
    const explicit = ceilingGrid(c);
    const mat = model ? resolveElementMaterial(model, c) : null;
    // A finish without a surface pattern is plain. Only an unresolved ceiling needs the default grid.
    const hatch = mat ? mat.surfaceHatch : "grid_600x1200";
    const resolved = explicit
      ?? (hatch === "grid_600"
        ? { spacingXMm: TILE_2FT_MM, spacingYMm: TILE_2FT_MM, origin: { x: 0, y: 0 }, rotationDeg: 0 }
        : hatch === "grid_600x1200"
          ? { spacingXMm: TILE_4FT_MM, spacingYMm: TILE_2FT_MM, origin: { x: 0, y: 0 }, rotationDeg: 0 }
          : null);
    if (resolved) {
      const { spacingXMm: stepX, spacingYMm: stepY, origin, rotationDeg } = resolved;
      const rad = (rotationDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const toLocal = (q: Vec2): Vec2 => {
        const dx = q.x - origin.x;
        const dy = q.y - origin.y;
        return { x: dx * cos + dy * sin, y: -dx * sin + dy * cos };
      };
      const toWorld = (q: Vec2): Vec2 => ({
        x: origin.x + q.x * cos - q.y * sin,
        y: origin.y + q.x * sin + q.y * cos,
      });
      const localPoly = c.outline.map(toLocal);
      const localHoles = (c.holes ?? []).map((h) => h.map(toLocal));
      const xs = localPoly.map((q) => q.x);
      const ys = localPoly.map((q) => q.y);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      const maxLines = 120;
      if ((maxX - minX) / stepX <= maxLines && (maxY - minY) / stepY <= maxLines) {
        const gridTone: Tone = tone === "ink" ? "halftone" : "screened";
        const drawClippedLocal = (a: Vec2, b: Vec2): void => {
          const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
          if (!pointInPoly2D(mid, localPoly)) return;
          for (const h of localHoles) if (h.length >= 3 && pointInPoly2D(mid, h)) return;
          lineIn(p, toWorld(a), toWorld(b), "thin", gridTone);
        };
        for (let x = Math.ceil(minX / stepX) * stepX; x < maxX - 1e-3; x += stepX) {
          for (const [from, to] of crossingPairs(polyScanIntersections(localPoly, "x", x))) drawClippedLocal({ x, y: from }, { x, y: to });
        }
        for (let y = Math.ceil(minY / stepY) * stepY; y < maxY - 1e-3; y += stepY) {
          for (const [from, to] of crossingPairs(polyScanIntersections(localPoly, "y", y))) drawClippedLocal({ x: from, y }, { x: to, y });
        }
      }
    }
  }
  const mid = centroidOf(c.outline);
  if (showLabel) textIn(p, mid, ceilingHeightText(c, model ? unitSystemOf(model) : "imperial"), CEILING_TEXT_MM, "middle", tone, { mask: true });
  const mark = ceilingSlopeMark(c, frame, model ? unitSystemOf(model) : "imperial");
  if (!mark) return;
  for (const [a, b] of mark.lines) lineIn(p, paperToModel(frame, a), paperToModel(frame, b), "thin", tone);
  textIn(p, paperToModel(frame, mark.riseAt), mark.rise, SLOPE_TEXT_MM, "middle", tone);
}

const CEILING_TEXT_MM = 2.5;
const SLOPE_ARROW_MM = 12;
/** Between the height and the slope arrow, and the arrow and its rise: the arrowhead reaches 1 mm to each side. */
const SLOPE_ARROW_GAP_MM = 2;
const SLOPE_TEXT_MM = 2;

/** A sloped ceiling's arrow, pointing up its slope, and its rise, on paper: down the sheet from the height, whichever way the plan is turned. `box` holds both. */
function ceilingSlopeMark(c: Ceiling, frame: ViewFrame, units: UnitSystem): { readonly lines: readonly (readonly [Vec2, Vec2])[]; readonly rise: string; readonly riseAt: Vec2; readonly box: Rect } | null {
  const slope = ceilingSlope(c);
  if (!slope) return null;
  const at = modelToPaper(frame, centroidOf(c.outline));
  const a = ((slope.directionDeg + (frame.rotationDeg ?? 0)) * Math.PI) / 180;
  const dir = { x: Math.cos(a), y: -Math.sin(a) };
  const half = (Math.abs(dir.y) * SLOPE_ARROW_MM) / 2;
  const centre = { x: at.x, y: at.y + SLOPE_ARROW_GAP_MM + half };
  const from = sub(centre, scale(dir, SLOPE_ARROW_MM / 2));
  const to = add(centre, scale(dir, SLOPE_ARROW_MM / 2));
  const back = sub(to, scale(dir, 1.5));
  const rise = `${slope.pitch > 0 ? "UP" : "DOWN"} ${drawingCaps(pitchText(Math.abs(slope.pitch), units))}`;
  const riseAt = { x: at.x, y: at.y + 2 * SLOPE_ARROW_GAP_MM + 2 * half + SLOPE_TEXT_MM };
  const halfW = Math.max((Math.abs(dir.x) * SLOPE_ARROW_MM) / 2 + 1, paperTextWidth(rise, SLOPE_TEXT_MM) / 2 + 0.5);
  return {
    lines: [[from, to], [to, add(back, perp(dir))], [to, sub(back, perp(dir))]],
    rise,
    riseAt,
    box: { min: { x: at.x - halfW, y: at.y + SLOPE_ARROW_GAP_MM - 1 }, max: { x: at.x + halfW, y: riseAt.y + 0.5 } },
  };
}

/** A rectangle on paper (y down) on the axes part marks and run labels are placed on. */
function paperBoxOnPage(frame: ViewFrame, page: PageAxes, box: Rect): Rect {
  const a = page.to(paperToModel(frame, { x: box.min.x, y: box.max.y }));
  const b = page.to(paperToModel(frame, { x: box.max.x, y: box.min.y }));
  return { min: a, max: b };
}

/**
 * What a reflected ceiling plan prints at a ceiling's middle, boxed on the page: its height, on the baseline,
 * and a slope's arrow and rise under it. A tag stands in for the height only (`height` false). `pad` is the
 * paper room left around it; 0 is its ink alone.
 */
function ceilingWordsOnPage(model: ModelState, c: Ceiling, frame: ViewFrame, page: PageAxes, height: boolean, pad = 0.5): Rect[] {
  const boxes: Rect[] = [];
  if (height) {
    const { x, y } = modelToPaper(frame, centroidOf(c.outline));
    const halfW = paperTextWidth(ceilingHeightText(c, unitSystemOf(model)), CEILING_TEXT_MM) / 2 + pad;
    boxes.push(paperBoxOnPage(frame, page, { min: { x: x - halfW, y: y - (pad ? 3 : CEILING_TEXT_MM * 0.72) }, max: { x: x + halfW, y: y + pad } }));
  }
  const mark = ceilingSlopeMark(c, frame, unitSystemOf(model));
  if (mark) boxes.push(paperBoxOnPage(frame, page, mark.box));
  return boxes;
}

/** Paper spacing of the water symbol: rows 3 mm apart, 3 mm dashes every 9 mm, alternate rows offset half a step. */
const WATER_HATCH_ROW_PAPER_MM = 3;
const WATER_HATCH_DASH_PAPER_MM = 3;
const WATER_HATCH_STEP_PAPER_MM = 9;
/** A water surface larger than this many dashes on paper draws none (a site plan at small scale reads its outline alone). */
const WATER_HATCH_MAX_DASHES = 1500;

/**
 * The drafting symbol for open water: staggered short horizontal dashes,
 * screened, inside an outline and outside its holes. Spaced on paper so it
 * reads the same at every scale.
 */
export function waterHatchSegments(outline: readonly Vec2[], holes: readonly (readonly Vec2[])[] | undefined, modelMmPerPaperMm: number): Array<readonly [Vec2, Vec2]> {
  const out: Array<readonly [Vec2, Vec2]> = [];
  if (outline.length < 3 || !(modelMmPerPaperMm > 0)) return out;
  const row = WATER_HATCH_ROW_PAPER_MM * modelMmPerPaperMm;
  const dash = WATER_HATCH_DASH_PAPER_MM * modelMmPerPaperMm;
  const step = WATER_HATCH_STEP_PAPER_MM * modelMmPerPaperMm;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const q of outline) {
    if (q.x < minX) minX = q.x;
    if (q.x > maxX) maxX = q.x;
    if (q.y < minY) minY = q.y;
    if (q.y > maxY) maxY = q.y;
  }
  if (((maxY - minY) / row) * ((maxX - minX) / step) > WATER_HATCH_MAX_DASHES * 2) return out;
  // Bound scans as well as output, even for extremely narrow outlines.
  if ((maxY - minY) / row > WATER_HATCH_MAX_DASHES * 2) return out;
  for (let k = Math.ceil(minY / row); k * row < maxY - 1e-3; k++) {
    const y = k * row;
    const shift = (((k % 2) + 2) % 2) * (step / 2);
    // Clip the entire row before placing dashes. Even a hole narrower than a dash stays clear.
    for (const [start, end] of segmentSpansInOutline(outline, { x: minX, y }, { x: maxX, y }, holes)) {
      const lo = minX + start;
      const hi = minX + end;
      for (let x = Math.floor((lo - shift) / step) * step + shift; x < hi; x += step) {
        const a = Math.max(x, lo);
        const b = Math.min(x + dash, hi);
        if (b - a < dash * 0.25) continue;
        if (out.length >= WATER_HATCH_MAX_DASHES) return [];
        out.push([{ x: a, y }, { x: b, y }]);
      }
    }
  }
  return out;
}

function drawWaterSurfaceHatch(p: Painter, outline: readonly Vec2[], holes: readonly (readonly Vec2[])[] | undefined, tone: Tone): void {
  const hatchTone: Tone = tone === "ink" ? "halftone" : "screened";
  for (const [a, b] of waterHatchSegments(outline, holes, p.scale)) lineIn(p, a, b, "thin", hatchTone);
}

/**
 * A body of water cut in section: its outline thin, its top (the water line)
 * a medium line, and the water-level symbol on it: an open triangle pointing
 * down to the line, with two short lines under it.
 */
function drawWaterSectionCut(p: Painter, poly: readonly Vec2[], tone: Tone): void {
  // segmentSpans cuts are [bottom-left, bottom-right, top-right, top-left].
  const right = poly[2];
  const left = poly[3];
  if (!right || !left) return;
  polygonIn(p, poly, "thin", tone === "ink" ? "halftone" : tone);
  lineIn(p, left, right, "medium", tone);
  const width = Math.abs(right.x - left.x);
  const k = p.scale;
  if (width < 8 * k) return;
  const at = { x: left.x + Math.min(width / 4, 20 * k), y: left.y + ((right.y - left.y) * Math.min(width / 4, 20 * k)) / width };
  const h = 1.6 * k;
  lineIn(p, { x: at.x - h * 0.7, y: at.y + h }, { x: at.x + h * 0.7, y: at.y + h }, "thin", tone);
  lineIn(p, { x: at.x - h * 0.7, y: at.y + h }, at, "thin", tone);
  lineIn(p, { x: at.x + h * 0.7, y: at.y + h }, at, "thin", tone);
  lineIn(p, { x: at.x - 1.2 * k, y: at.y - 0.6 * k }, { x: at.x + 1.2 * k, y: at.y - 0.6 * k }, "thin", tone);
  lineIn(p, { x: at.x - 0.6 * k, y: at.y - 1.2 * k }, { x: at.x + 0.6 * k, y: at.y - 1.2 * k }, "thin", tone);
}

function pointInPoly2D(pt: Vec2, poly: readonly Vec2[]): boolean {
  let inside = false;
  let b = poly[poly.length - 1];
  if (b === undefined) return false;
  for (const a of poly) {
    if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    b = a;
  }
  return inside;
}

function polyScanIntersections(poly: readonly Vec2[], axis: "x" | "y", coord: number): number[] {
  const hits: number[] = [];
  let b = poly[poly.length - 1];
  if (b === undefined) return hits;
  for (const a of poly) {
    const c0 = axis === "x" ? a.x : a.y;
    const c1 = axis === "x" ? b.x : b.y;
    if ((c0 <= coord && c1 > coord) || (c1 <= coord && c0 > coord)) {
      const t = (coord - c0) / (c1 - c0);
      const v0 = axis === "x" ? a.y : a.x;
      const v1 = axis === "x" ? b.y : b.x;
      hits.push(v0 + t * (v1 - v0));
    }
    b = a;
  }
  hits.sort((a, b) => a - b);
  return hits;
}

/** The stretches inside an outline along a scan line: from each odd crossing to the next. */
function crossingPairs(crossings: readonly number[]): [number, number][] {
  const pairs: [number, number][] = [];
  let from: number | undefined;
  for (const at of crossings) {
    if (from === undefined) from = at;
    else {
      pairs.push([from, at]);
      from = undefined;
    }
  }
  return pairs;
}

/** Drawing, label obstacles, picking and Print Proof must agree on the same
 * component of a multi-room space and the same point inside that component. */
export function spaceLabelAnchor(model: ModelState, space: Space): Vec2 | null {
  let outline: readonly Vec2[] = [];
  let largest = 0;
  for (const ring of spaceOutlines(model.elements, space)) {
    const area = outlineAreaMm2(ring);
    if (area > largest) {
      largest = area;
      outline = ring;
    }
  }
  if (outline.length < 3) return null;
  const center = centroidOf(outline);
  if (pointInPoly2D(center, outline) && distanceToOutline(center, outline) > 1e-6) return center;

  // A concave outline can put the vertex average outside or on an edge.
  // Cut halfway across the tallest gap between vertex heights, avoiding
  // vertices and horizontal edges. Each crossing pair encloses an interior
  // span. Pick the widest one, breaking ties from left to right.
  const heights = outline.map(({ y }) => y).sort((a, b) => a - b);
  let gap = 0;
  let scanY = 0;
  let below: number | undefined;
  for (const height of heights) {
    const delta: number = below === undefined ? 0 : height - below;
    below = height;
    if (delta <= gap) continue;
    gap = delta;
    scanY = height - delta / 2;
  }
  let widest = 0;
  let result: Vec2 | null = null;
  for (const [from, to] of crossingPairs(polyScanIntersections(outline, "y", scanY))) {
    const width = to - from;
    if (width <= widest) continue;
    widest = width;
    result = { x: to - width / 2, y: scanY };
  }
  return result;
}

type ModelBox = { readonly min: Vec2; readonly max: Vec2 };
type ViewportPrintBox = ModelBox & { readonly part: "frame" | "title" | "north arrow" };

function boundsOfPoints(points: readonly Vec2[]): ModelBox {
  const min = { x: Infinity, y: Infinity };
  const max = { x: -Infinity, y: -Infinity };
  for (const q of points) {
    min.x = Math.min(min.x, q.x);
    min.y = Math.min(min.y, q.y);
    max.x = Math.max(max.x, q.x);
    max.y = Math.max(max.y, q.y);
  }
  return { min, max };
}

const grown = (b: ModelBox, x: number, y: number): ModelBox => ({ min: { x: b.min.x - x, y: b.min.y - y }, max: { x: b.max.x + x, y: b.max.y + y } });

const boxesMeet = (a: ModelBox, b: ModelBox) => a.min.x < b.max.x && a.max.x > b.min.x && a.min.y < b.max.y && a.max.y > b.min.y;

/** An opening's mark, moved just past a run that runs through the opening and would print over it. Paper mm. */
function markBesideMasks(mark: Extract<Primitive, { kind: "text" }>, masks: readonly ModelBox[]): Primitive {
  const halfW = paperTextWidth(mark.text, mark.size) / 2 + 0.5;
  const boxAt = (x: number): ModelBox => ({ min: { x: x - halfW, y: mark.at.y - mark.size }, max: { x: x + halfW, y: mark.at.y + 0.3 } });
  const over = masks.filter((b) => boxesMeet(boxAt(mark.at.x), b));
  if (over.length === 0) return mark;
  const right = Math.max(...over.map((b) => b.max.x)) + halfW + 0.5;
  const left = Math.min(...over.map((b) => b.min.x)) - halfW - 0.5;
  const x = [right, left].find((at) => !masks.some((b) => boxesMeet(boxAt(at), b)));
  return x === undefined ? mark : { ...mark, at: { x, y: mark.at.y } };
}

type LabelRun = Extract<BimElement, { kind: "run_segment" }>;

/** What can print over a space label in one view. Each element is looked at only once a label is near it. */
interface LabelCover {
  readonly anchors: Map<string, Vec2 | null>;
  /** What hides a label inside `area`: filled symbols of the parts in `room`, and double-line runs, which mask what is under them. */
  filled(room: ModelBox, area: ModelBox): ModelBox[];
  /** Where else not to print in `room`: open outlines, with space for each part's own mark, clearance labels, and the names of drawn rooms. */
  taken(room: ModelBox): ModelBox[];
  /** On the page: the ink a ceiling plan prints on its ceilings, which a label's white mask would cover. */
  ceilingWords(): readonly ModelBox[];
  /** Where the plan prints its spaces' names and numbers, or undefined when it prints none. */
  names(): PartLabelIndex | undefined;
  /** Every double-line run that masks what is under it, or undefined when the plan has none. */
  coveringRuns(): PartLabelIndex | undefined;
}

const labelCovers = new WeakMap<ModelState["elements"], WeakMap<ViewElement, LabelCover>>();

function labelCoverIn(model: ModelState, view: ViewElement, listed?: PlanLists): LabelCover {
  let byView = labelCovers.get(model.elements);
  if (!byView) labelCovers.set(model.elements, (byView = new WeakMap()));
  const cached = byView.get(view);
  if (cached) return cached;

  const paperScale = viewScale(view);
  const page = pageAxes(viewRotationDeg(siteOf(model), view));
  // Only its scale and turn matter: ceiling words are measured on it and turned back.
  const frame = turnedFrame({ x: 0, y: 0 }, { min: { x: 0, y: 0 }, max: { x: 0, y: 0 } }, paperScale, page.turnDeg);
  const heights = generatedTagsShown(view);
  const tagged = new Set((documentIndex(model).itemsByOwner.get(view.id) ?? []).flatMap((i) => (i.tag && !i.deleted && i.points[0] ? [i.tag.elementId] : [])));
  const symbolScale = view.props?.symbolScale ?? 1;
  const display = displayOf(model, view);
  // Runs cover what is under them only where the plan masks them (hidden-line floor plans).
  const runsMask = hidesEdges(display.style) && !fillsFaces(display.style) && view.viewType !== "ceiling_plan";
  const marks = partMarksShown(view);
  const visibility = planVisibility(model, view, listed);
  const parts: PartInstance[] = [];
  const runs: Array<{ el: LabelRun; path: readonly Vec2[]; width: number; bounds: ModelBox }> = [];
  const rooms: Array<Extract<BimElement, { kind: "room" }>> = [];
  const ceilings: Ceiling[] = [];
  for (const el of visibility.elements) {
    if (el.kind === "part") {
      if (el.planned === undefined) parts.push(el);
    } else if (el.kind === "room") {
      if (el.outline.length >= 3) rooms.push(el);
    } else if (el.kind === "ceiling") {
      if (view.viewType === "ceiling_plan" && el.outline.length >= 3) ceilings.push(el);
    } else if (runsMask && el.kind === "run_segment" && (el.size.shape === "rect" || el.size.shape === "round" || el.size.shape === "oval")) {
      const width = el.size.shape === "round" ? el.size.diameter : el.size.width;
      const path = el.flex ? flexPlanPoints(el) : [el.start, el.end];
      runs.push({ el, path, width, bounds: grown(boundsOfPoints(path), width / 2, width / 2) });
    }
  }

  const shown = new Map<string, boolean>();
  const shows = (el: BimElement): boolean => {
    let is = shown.get(el.id);
    if (is === undefined) shown.set(el.id, (is = visibility.shows(el)));
    return is;
  };
  const partsIn = (room: ModelBox) =>
    parts.filter((el) => el.position.x >= room.min.x && el.position.x <= room.max.x && el.position.y >= room.min.y && el.position.y <= room.max.y && shows(el));
  const noop = () => {};
  const fills = new Map<string, ModelBox[]>();
  const fillsOf = (part: PartInstance): ModelBox[] => {
    const known = fills.get(part.id);
    if (known) return known;
    const boxes: ModelBox[] = [];
    const look = elementLook(model, view, part);
    drawPartSymbol(model, part, noop, noop, look.planSymbol, look.detailLevel ?? display.detail, {
      scale: paperScale,
      symbolScale,
      showMark: false,
      fill: (points) => void boxes.push(boundsOfPoints(points)),
      circle: noop,
      skipClearances: true,
    });
    fills.set(part.id, boxes);
    return boxes;
  };

  const boxesOf = ({ el, path, width }: (typeof runs)[number], axes = UNTURNED): ModelBox[] => {
    if (!shows(el)) return [];
    const look = elementLook(model, view, el);
    if (isSingleLineRun(el.domain, el.size, look.detailLevel ?? display.detail, look.singleLineBelowMm)) return [];
    // Boxes along the run, so a diagonal one does not block its whole bounding box.
    const boxes: ModelBox[] = [];
    for (const [k, to] of path.entries()) {
      const from = path[k - 1];
      if (from === undefined) continue;
      const along = sub(to, from);
      const pieces = Math.max(1, Math.min(200, Math.ceil(length(along) / width)));
      for (let i = 0; i <= pieces; i++) boxes.push(around(axes.to(add(from, scale(along, i / pieces))), width / 2, width / 2));
    }
    return boxes;
  };
  let covering: PartLabelIndex | null | undefined;
  let names: PartLabelIndex | null | undefined;

  let ceilingWords: readonly ModelBox[] | undefined;

  const cover: LabelCover = {
    anchors: new Map(),
    ceilingWords: () => (ceilingWords ??= ceilings.filter(shows).flatMap((el) => ceilingWordsOnPage(model, el, frame, page, heights && !tagged.has(el.id), 0))),
    names: () => {
      if (names === undefined) {
        names = null;
        const level = viewModelLevel(model, view.props?.level, view.props?.levelElevationMm);
        for (const space of level && automaticSpaceLabelsShown(view) ? spacesOnLevel(model.elements, level.id) : []) {
          if (leftOutOfDisciplineView(view, space) || !shows(space)) continue;
          const anchor = spaceLabelAnchorInView(model, view, space);
          if (!anchor) continue;
          names ??= new PartLabelIndex(paperScale, page.turnDeg);
          for (const { text, at: modelAt, sizeMm } of spaceLabelLines(model, space, anchor, paperScale, page.turnDeg, view.props?.roomLabelFormat)) {
            const at = page.to(modelAt);
            const halfW = (paperTextWidth(text, sizeMm) / 2) * paperScale;
            names.add({ min: { x: at.x - halfW, y: at.y }, max: { x: at.x + halfW, y: at.y + sizeMm * paperScale } });
          }
        }
      }
      return names ?? undefined;
    },
    coveringRuns: () => {
      if (covering === undefined) {
        const boxes = runs.flatMap((run) => boxesOf(run, page));
        covering = boxes.length > 0 ? new PartLabelIndex(paperScale, page.turnDeg) : null;
        for (const b of boxes) covering?.add(b);
      }
      return covering ?? undefined;
    },
    filled: (room, area) => {
      const boxes = partsIn(room).flatMap(fillsOf);
      for (const run of runs) if (boxesMeet(run.bounds, area)) boxes.push(...boxesOf(run));
      return boxes.filter((b) => boxesMeet(b, area));
    },
    taken: (room) => {
      const boxes: ModelBox[] = [];
      // A mark prints beside its part: leave one line of text around it.
      const line = marks ? 4.5 * paperScale : 0;
      const beside = halfInModel(page, line * 0.25, line);
      for (const part of partsIn(room)) {
        const look = elementLook(model, view, part);
        const outline = partPlanOutline(model, part, { detail: look.detailLevel ?? display.detail, scale: paperScale, symbolScale, planSymbol: look.planSymbol }).bounds;
        for (const b of outline ? [outline] : fillsOf(part)) boxes.push(grown(b, beside.x, beside.y));
        if (view.props?.showClearanceOutlines === false || view.props?.showClearanceLabels === false) continue;
        for (const z of partClearances(model, part)) {
          const half = halfInModel(page, clearanceLabel(z).length * 0.45 * paperScale, 1.5 * paperScale);
          boxes.push(around(centroidOf(z.corners), half.x, half.y));
        }
      }
      for (const el of rooms) {
        if (tagged.has(el.id) || !shows(el)) continue;
        for (const line of spaceLabelLines(model, el, centroidOf(el.outline), paperScale, page.turnDeg, view.props?.roomLabelFormat)) {
          const half = halfInModel(page, (paperTextWidth(line.text, line.sizeMm) / 2 + 0.5) * paperScale, (line.sizeMm / 2 + 0.5) * paperScale);
          const center = add(line.at, page.from({ x: 0, y: line.sizeMm * paperScale / 2 }));
          const box = around(center, half.x, half.y);
          if (boxesMeet(box, room)) boxes.push(box);
        }
      }
      return boxes;
    },
  };
  byView.set(view, cover);
  return cover;
}

/** Steps out from a label's middle, nearest first. Past 40 the name would no longer read as the middle of the room. */
const LABEL_STEPS: ReadonlyArray<Vec2> = (() => {
  const steps: Vec2[] = [];
  for (let x = -40; x <= 40; x++) for (let y = -40; y <= 40; y++) steps.push({ x, y });
  return steps.sort((a, b) => a.x * a.x + a.y * a.y - b.x * b.x - b.y * b.y || b.y - a.y || a.x - b.x);
})();

/**
 * Where a plan view prints a space's label: the middle of the space, or the
 * nearest clear spot in it when a filled symbol or a double-line run
 * would cover the words. Those draw after labels, so a light at the middle of a
 * room hid its name. With no clear spot, the one covered least.
 */
export function spaceLabelAnchorInView(model: ModelState, view: ViewElement, space: Space): Vec2 | null {
  const cover = labelCoverIn(model, view);
  const known = cover.anchors.get(space.id);
  if (known !== undefined) return known;
  const anchor = clearSpaceLabelAnchor(model, view, space, cover);
  cover.anchors.set(space.id, anchor);
  return anchor;
}

function clearSpaceLabelAnchor(model: ModelState, view: ViewElement, space: Space, cover: LabelCover): Vec2 | null {
  const center = spaceLabelAnchor(model, space);
  if (!center) return null;
  const paperScale = viewScale(view);
  const page = pageAxes(viewRotationDeg(siteOf(model), view));
  const lines = spaceLabelLines(model, space, center, paperScale, page.turnDeg, view.props?.roomLabelFormat);
  const [firstLine] = lines;
  if (!firstLine) return center;
  const size = firstLine.sizeMm;
  const bold = resolveTextStyle(model, "space_label")?.bold === true;
  const halfW = (Math.max(...lines.map((l) => paperTextWidth(l.text, size, bold))) / 2 + 0.8) * paperScale;
  const halfH = ((lines.length * (size + 1.2)) / 2 + 0.4) * paperScale;
  // Words stay level on paper: what they take up along the model's axes, which the room and what is in it are on.
  const half = halfInModel(page, halfW, halfH);
  // Text sits on its baseline, which puts its middle further up the page than the anchor.
  const up = page.from({ x: 0, y: (size / 2) * paperScale });
  const boxAt = (c: Vec2): ModelBox => around(add(c, up), half.x, half.y);

  const ring = spaceOutlines(model.elements, space).find((r) => pointInPoly2D(center, r));
  if (!ring) return center;
  const room = boundsOfPoints(ring);
  const home = boxAt(center);
  if (cover.filled(room, home).length === 0) return center;

  const filled = cover.filled(room, room);
  const avoid = [...filled, ...cover.taken(room)];
  const step = size * paperScale;
  // Four inside corners can still straddle a narrow notch. Check that no
  // outline segment enters the label box, starting from an interior anchor.
  const edges: { a: Vec2; b: Vec2; bounds: ModelBox }[] = [];
  forEachRingEdge(ring, (a, b) => edges.push({ a, b, bounds: boundsOfPoints([a, b]) }));
  const within = (q: Vec2) => q.x >= room.min.x && q.x <= room.max.x && q.y >= room.min.y && q.y <= room.max.y;
  const coveredArea = (box: ModelBox) => {
    let area = 0;
    for (const b of filled)
      if (boxesMeet(box, b)) area += (Math.min(box.max.x, b.max.x) - Math.max(box.min.x, b.min.x)) * (Math.min(box.max.y, b.max.y) - Math.max(box.min.y, b.min.y));
    return area;
  };
  // Only what each line's mask would cover, so a name with only little room beside a height stays where it is.
  const ceilingWords = cover.ceilingWords();
  const masks = lines.map((l): ModelBox => {
    const at = page.to(l.at);
    // The white box `sceneToSvg` paints behind masked text, or the letters where they run wider.
    const w = Math.max(Math.max(size * 0.65, l.text.length * size * 0.64) / 2 + Math.max(0.45, size * 0.22), paperTextWidth(l.text, size, bold) / 2) * paperScale;
    const pad = Math.max(0.32, size * 0.16);
    return { min: { x: at.x - w, y: at.y - (size * 0.24 + pad) * paperScale }, max: { x: at.x + w, y: at.y + (size + pad) * paperScale } };
  });
  const hidesCeiling = (c: Vec2) => {
    if (ceilingWords.length === 0) return false;
    const at = page.to(sub(c, center));
    return masks.some((m) => ceilingWords.some((b) => boxesMeet({ min: add(m.min, at), max: add(m.max, at) }, b)));
  };
  // Best first: clear of every symbol and its labels; clear of what would hide the name, then also hiding a ceiling's height; covered least.
  let visible: Vec2 | undefined;
  let hiding: Vec2 | undefined;
  let least: { at: Vec2; area: number } | undefined;
  // For a room too small for its name at this scale: anywhere inside it.
  let squeezed = { at: center, area: coveredArea(home) };
  for (const s of LABEL_STEPS) {
    const at = add(center, page.from(scale(s, step)));
    if (!within(at)) continue;
    const box = boxAt(at);
    if (!pointInPoly2D(at, ring)) continue;
    if (!within(box.min) || !within(box.max) || edges.some(({ a, b, bounds }) => boxesMeet(box, bounds) && clipSegment(a, b, box.min, box.max))) {
      if (least || visible || hiding) continue;
      const area = coveredArea(box);
      if (area < squeezed.area * 0.999 && distanceToOutline(at, ring) > 1e-6) squeezed = { at, area };
      continue;
    }
    const hides = hidesCeiling(at);
    if (!hides && !avoid.some((b) => boxesMeet(box, b))) return at;
    if (visible) continue;
    const area = coveredArea(box);
    if (area === 0 && hides) hiding ??= at;
    else if (area === 0) visible = at;
    else if (!least || area < least.area * 0.999) least = { at, area };
  }
  return visible ?? hiding ?? least?.at ?? squeezed.at;
}

/** What a format prints of a name and a number, a blank one left out. A format asking for one of them never prints the other in its place. */
function roomLabelParts({ name, number }: { readonly name: string; readonly number: string }, format: RoomLabelFormat): readonly string[] {
  const parts = [...(format === "number_only" ? [] : [name.trim()]), ...(format === "name_only" ? [] : [number.trim()])].filter((x) => x !== "");
  return format === "one_line" && parts.length > 0 ? [parts.join(" ")] : parts;
}

/** Printed lines and model-space anchor points for a room's or space's default label, in the view's `format`, on a plan turned by `turnDeg`; shared by drawing and Print Proof. */
export function spaceLabelLines(
  model: ModelState,
  space: { readonly name: string; readonly number: string },
  center: Vec2,
  scale: number,
  turnDeg = 0,
  format: RoomLabelFormat = "two_lines",
): ReadonlyArray<{ readonly text: string; readonly at: Vec2; readonly sizeMm: number }> {
  const rs = resolveTextStyle(model, "space_label");
  const sz = rs?.textSizeMm ?? 2.5;
  const fmt = (s: string) => (rs ? (rs.uppercase ? drawingCaps(s) : s) : drawingCaps(s));
  const lines = roomLabelParts(space, format).map(fmt);
  const stepWorld = (sz + 1.2) * scale;
  const page = pageAxes(turnDeg);
  return lines.map((text, i) => ({ text, at: add(center, page.from({ x: 0, y: ((lines.length - 1) / 2 - i) * stepWorld })), sizeMm: sz }));
}

function drawSpaceLabels(model: ModelState, view: ViewElement, p: Painter, shownAs: DisplayResolver, taggedHere: ReadonlySet<string>): void {
  const level = viewModelLevel(model, view.props?.level, view.props?.levelElevationMm);
  if (!level || !categoryLook(view, "rooms").visible || !spaceLabelsShown(view)) return;
  for (const space of spacesOnLevel(model.elements, level.id)) {
    if (taggedHere.has(space.id) || leftOutOfDisciplineView(view, space) || hidden(model, view, space)) continue;
    // Spaces print under the view's Rooms category (its show / hide and halftone).
    const look = categoryLook(view, "rooms");
    const shown = shownAs(space);
    if (!look.visible || !shown.visible) continue;
    const anchor = spaceLabelAnchorInView(model, view, space);
    if (!anchor) continue;
    const rs = resolveTextStyle(model, "space_label");
    const positioned = spaceLabelLines(model, space, anchor, p.scale, p.page.turnDeg, view.props?.roomLabelFormat);
    if (positioned.length === 0) continue;
    const spaceTone = planElementTone(model, view, space, look, shown.halftone);
    const styleObj = rs
      ? { bold: rs.bold, italic: rs.italic, fontFamily: rs.fontFamily, mask: rs.mask ?? true, color: rs.color }
      : { mask: true };
    for (const line of positioned) {
      textIn(p, line.at, line.text, line.sizeMm, "middle", spaceTone, styleObj);
    }
  }
}

function centroidOf(points: readonly Vec2[]): Vec2 {
  if (points.length === 0) return { x: 0, y: 0 };
  return scale(points.reduce((acc, q) => add(acc, q), { x: 0, y: 0 }), 1 / points.length);
}

/**
 * Aligned dimension between two model points, offset to the left of a→b by `offset` model mm.
 * Its text is in the model's units: millimetres in a metric model, feet and inches to 1/2" otherwise.
 */
function drawLinearDimension(p: Painter, a: Vec2, b: Vec2, offset: number, tone: Tone, units: UnitSystem): void {
  const d = sub(b, a);
  const len = length(d);
  if (len === 0) return;
  const u = scale(d, 1 / len);
  const n = perp(u);
  const a2 = add(a, scale(n, offset));
  const b2 = add(b, scale(n, offset));
  lineIn(p, a, add(a2, scale(n, Math.sign(offset) * 100)), "thin", tone);
  lineIn(p, b, add(b2, scale(n, Math.sign(offset) * 100)), "thin", tone);
  lineIn(p, a2, b2, "thin", tone);
  const tick = scale(add(u, n), 75);
  lineIn(p, sub(a2, tick), add(a2, tick), "medium", tone);
  lineIn(p, sub(b2, tick), add(b2, tick), "medium", tone);
  const mid = scale(add(a2, b2), 0.5);
  textIn(p, add(mid, scale(n, 60)), units === "metric" ? lengthText(len, units) : feetInches(len), 2.5, "middle", tone);
}

// ── Sections ─────────────────────────────────────────────────────────────────

/**
 * A section: an orthographic view square to the cut line, kept from the cut
 * plane to the far clip depth. Frame: u = distance along the cut from the end
 * at the viewer's left, v = elevation. Elements the plane passes through draw their cut
 * shape (computed by intersecting the solid's edges with the plane) with the
 * heavy cut pen and poche; everything beyond draws its edges with the lighter
 * projection pen, hidden where nearer surfaces cover them. Levels draw as
 * datum lines with their elevations. A part whose type marks its supports
 * (`support: true`) also draws its clearance zones, so the reader sees that
 * they start at the housing and not at the top of its wires.
 */
function drawSection(model: ModelState, view: ViewElement, p: Painter, display: Display): void {
  const stored = view.props?.section;
  if (!stored) return;
  const floor = viewFloor(model, view);
  const shownAs = organizationDisplay(model, view);
  const { cut, axis, reach, projector, classGraphics, context, graphics, cutLen } = sectionFrame(stored, REJECT_MARGIN_MM, model, p.scale, display.detail, (el) => !hidden(model, view, el) && shownAs(el).visible);

  const levelHeads = drawLevelLines(model, view, p, floor);
  drawSectionGridLines(model, view, p, cut.start, cut.end, cutLen, shownAs);
  const matchesSectionUnderlay = (u: Extract<BimElement, { kind: "drawing_underlay" }>) =>
    !hidden(model, view, u) && underlayMatchesSectionView(model.elements, u, view, cut.start, cut.end, cut.direction, cut.depthMm);
  const sectionPt = (pt: { readonly x: number; readonly y: number; readonly z: number }): Vec2 => {
    const pr = projector.project(pt);
    return { x: pr.u, y: pr.v };
  };
  const styleOf = sectionStyleLookup(model, view);
  const underlayStart = p.prims.length;
  drawVectorUnderlays(model, p, "background", matchesSectionUnderlay, sectionPt);
  const underlayEnd = p.prims.length;
  const fillsStart = p.fills.length;

  const projected: ProjectedSolid[] = [];
  const tones = new Map<string, Tone>();
  const dashed = new Set<string>();
  // Ceilings draw first, so a wall or beam a board runs into keeps its own cut on top.
  const ceilings: ProjectedSolid[] = [];
  const finishCuts: Array<{ el: Ceiling; a: Vec2; b: Vec2; tone: Tone; dashed: boolean }> = [];
  const slabCuts: BuildingCut[] = [];
  // Water bodies (a slab of water at its water line) cut as water: no poché, a water line and its symbol.
  const waterCuts: BuildingCut[] = [];
  const insulationCuts: Array<{ poly: Vec2[]; tone: Tone }> = [];
  const customSections: Array<{ el: BimElement; items: readonly SectionGraphic[]; tone: Tone }> = [];
  const insideCuts: typeof customSections = [];
  /** Where the cut crosses each wall's layer joints, as distances along the cut. */
  const layerCuts = new Map<string, readonly number[]>();
  const clearances: SectionClearance[] = [];
  const supportTypes = new Map<string, boolean>();
  const marksSupportsCached = (typeId: string): boolean => {
    let marked = supportTypes.get(typeId);
    if (marked === undefined) {
      const type = model.elements[typeId];
      marked = type?.kind === "part_type" && marksSupports(type.definition);
      supportTypes.set(typeId, marked);
    }
    return marked;
  };
  const standing = organizationStanding(model, view);
  const cutMaterials = new Map<string, readonly CutRegion[]>();
  // What the cut goes through, and the embedded bodies that may be inside it (`drawing/embedded.ts`).
  const cutBodies = new CutBodies(projector);
  const embeddable = new Map<ProjectedSolid, EmbeddedShown>();
  const cutLine = { start: cut.start, axis, from: p.min.x, to: p.max.x };
  const materialsOf = (el: BimElement): readonly CutRegion[] =>
    display.cutFill === "material" ? cutRegionsOf(model.elements, el, cutLine, { detail: detailFor(model, view, el, display), scale: p.scale, standing }) : [];
  for (const el of levelElements(model, view)) {
    if (hidden(model, view, el)) continue;
    const shown = shownAs(el);
    if (!shown.visible) continue;
    if (el.kind === "ceiling") {
      const seen = ceilingInSection(model, view, el, ownFloor(model, el, floor));
      if (seen.lines.length === 0 && seen.bodies.length === 0) continue;
      const tone = shown.halftone ? "halftone" : toneFor(model, view, el);
      display.note(el);
      for (const { a, b } of seen.lines) finishCuts.push({ el, a, b, tone, dashed: shown.dashed });
      ceilings.push(...seen.bodies);
      cutMaterials.set(el.id, materialsOf(el));
      tones.set(el.id, tone);
      if (shown.dashed) dashed.add(el.id);
      continue;
    }
    // Cut a custom slab body (such as a fluted deck) once. Its provider can
    // decline a profile or opening, leaving the usual slab cut in force.
    const slabSolid = el.kind === "slab" && hasClassSolids() && classSolidsFace(el, model.elements, activeClassRegistry()) && reachesPlanBox(model, el, reach)
      ? elementSolid(model, el, ownFloor(model, el, floor), "display", standing, detailFor(model, view, el, display))
      : null;
    if (el.kind === "slab" && !slabSolid) {
      const into: BuildingCut[] = resolveElementMaterial(model, el)?.pattern === "water" ? waterCuts : slabCuts;
      const polys = slabSectionCuts(el, cut, ownFloor(model, el, floor));
      const materials = polys.length > 0 ? materialsOf(el) : [];
      for (const poly of polys) {
        into.push({ owner: el.id, poly, tone: shown.halftone ? "halftone" : toneFor(model, view, el), materials });
      }
      if (into === slabCuts && polys.length > 0) cutBodies.add(el.id, polys, () => viewSolid3d(model, el, ownFloor(model, el, floor), standing));
      continue;
    }
    const row = classGraphics(el);
    const added = row?.sectionGraphics?.(el, context(ownFloor(model, el, floor)));
    if (added?.length) {
      customSections.push({ el, items: added, tone: shown.halftone ? "halftone" : toneFor(model, view, el) });
      display.note(el);
    }
    // Before the reach test: a zone can stand in the strip when its part doesn't.
    if (el.kind === "part" && view.props?.showClearanceOutlines !== false && marksSupportsCached(el.typeId)) {
      for (const zone of partClearances(model, el)) {
        const seen = clearanceInSection(zone, projector, cutLen);
        if (seen) clearances.push({ ...seen, tone: toneFor(model, view, el) === "screened" ? "screened" : "halftone" });
      }
    }
    if (!reachesPlanBox(model, el, reach)) continue;
    const floorMm = ownFloor(model, el, floor);
    const items = graphics(el, floorMm);
    if (items) {
      customSections.push({ el, items, tone: shown.halftone ? "halftone" : toneFor(model, view, el) });
      display.note(el);
      continue;
    }
    const solid = slabSolid ?? elementSolid(model, el, floorMm, "display", standing, detailFor(model, view, el, display));
    if (!solid) continue;
    const cutBody = projectSolid(solid, projector);
    // A body divided round its openings is cut as its pieces, joined where they meet, and seen beyond the cut as whole plates.
    const proj = solid.divided ? { ...projectSolid(drawnSolid(solid), projector), cuts: wholeCuts(cutBody.cuts), cutFills: cutBody.cutFills } : projectShown(display, solid, (s) => projectSolid(s, projector), cutBody);
    if (proj.faces.length === 0 && proj.cuts.length === 0 && proj.cutFills.length === 0 && proj.edges.length === 0 && proj.centerline.length === 0) continue;
    display.note(el);
    projected.push(proj);
    const embedded = elementIsEmbedded(model.elements, el) ? embeddedShown(view.props ?? {}, p.scale, detailFor(model, view, el, display)) : "none";
    if (embedded !== "none") embeddable.set(proj, embedded);
    if (proj.cuts.length > 0 || proj.cutFills.length > 0) {
      if (solid.role === BUILDING_ROLE) {
        cutMaterials.set(el.id, materialsOf(el));
        if (embedded === "none") cutBodies.add(el.id, [...cutBody.cuts, ...cutBody.cutFills].map((shape) => shape.map((q) => ({ x: q.u, y: q.v }))), () => solid);
      }
      const details = row?.cutGraphics?.(el, { ...context(floorMm), detail: detailFor(model, view, el, display) });
      if (details?.length) insideCuts.push({ el, items: details, tone: shown.halftone ? "halftone" : toneFor(model, view, el) });
    }
    if (el.kind === "wall" && proj.cuts.length > 0) {
      const detail = detailFor(model, view, el, display);
      layerCuts.set(el.id, layerJointsAcross(model, el, { detail, scale: p.scale, standing }, cut.start, cut.end));
    }
    tones.set(el.id, shown.halftone ? "halftone" : toneFor(model, view, el));
    if (shown.dashed) dashed.add(el.id);
    if (!runInsulationHidden(view)) for (const poly of insulationSectionCuts(model, el, projector)) insulationCuts.push({ poly, tone: tones.get(el.id) ?? "ink" });
  }
  const styledDrawn = drawProjected(p, [...ceilings, ...projected], tones, display, projector, slabCuts, dashed, true, (pa, occluderIndex) => {
    for (const cs of customSections) {
      drawing(pa, { elementId: cs.el.id });
      drawCustomSectionGraphics(pa, cs.el, cs.items, cs.tone, display, occluderIndex);
    }
    drawing(pa);
    if (occluderIndex) keepDrawnFaces(model, view, occluderIndex);
    drawSectionClearances(pa, clearances, view.props?.showClearanceLabels !== false, occluderIndex);
  }, [], cutMaterials, embeddable.size > 0 ? embeddedInSection(embeddable, cutBodies, insideCuts.flatMap((c) => c.items)) : undefined, styleOf);
  // Styled fills are opaque, so a background underlay's lines go beneath them (ahead of the styled fills in the fills
  // layer). A section that drew no styled cut keeps its underlay exactly where it always drew.
  if (styledDrawn > 0 && underlayEnd > underlayStart) {
    const lines = p.prims.slice(underlayStart, underlayEnd).filter((q) => q.kind === "line");
    if (lines.length > 0) {
      const moved = new Set<Primitive>(lines);
      p.prims.splice(underlayStart, underlayEnd - underlayStart, ...p.prims.slice(underlayStart, underlayEnd).filter((q) => !moved.has(q)));
      p.fills.splice(fillsStart, 0, ...lines);
    }
  }
  drawLayerCuts(p, projected, layerCuts, tones, dashed);
  // Fills in the cut belong with their linework, over the body’s own fill.
  if (insideCuts.length) {
    const over: Painter = { ...p, fills: p.prims };
    for (const { el, items, tone } of insideCuts) {
      drawing(over, { elementId: el.id });
      drawCustomSectionGraphics(over, el, items, tone, display);
    }
    drawing(over);
  }
  for (const w of waterCuts) {
    drawing(p, { elementId: w.owner });
    drawWaterSectionCut(p, w.poly, w.tone);
  }
  // After the water, so a finish's wide cut line is never crossed by water linework.
  for (const { el, a, b, tone, dashed } of finishCuts) {
    const category = elementViewCategory(model.elements, el);
    drawing(p, { elementId: el.id });
    lineIn(p, a, b, display.pen(category, "cut", "wide", el.id), tone, dashed ? PHASE_DASH : patternDash(display.lookOf(el.id, category)));
  }
  drawing(p);
  for (const { poly, tone } of insulationCuts) poly.forEach((q, i) => lineIn(p, q, poly[(i + 1) % poly.length] ?? q, "thin", tone, INSULATION_DASH));
  drawVectorUnderlays(model, p, "foreground", matchesSectionUnderlay, sectionPt);
  // Keep the datum lines behind solids and their masked labels legible above them.
  for (const head of levelHeads) p.prims.push(head);
}

/** The embedded bodies a section draws inside what it cuts. */
interface EmbeddedInSection {
  readonly cuts: ReadonlyMap<string, EmbeddedCut>;
  /** What the view outlines past the cut, and the cut bodies it is inside. Absent: nothing. */
  readonly beyond?: { readonly owners: ReadonlySet<string>; readonly bodies: CutBodies };
}

/** Which bodies are inside the cut ones. A body the cut one's own class draws as a mark (`cutGraphics`) is left to that mark. */
function embeddedInSection(embeddable: ReadonlyMap<ProjectedSolid, EmbeddedShown>, bodies: CutBodies, drawn: readonly SectionGraphic[]): EmbeddedInSection {
  const marks = markBoxes(drawn);
  const cuts = new Map<string, EmbeddedCut>();
  const owners = new Set<string>();
  for (const [x, shown] of embeddable) {
    const cut = x.cuts.length > 0 || x.cutFills.length > 0 ? embeddedCut(x, bodies, marks) : null;
    if (cut) cuts.set(x.solid.owner, cut);
    if (shown === "beyond" && !drawnByMark(x.edges.flatMap((e) => [e.a, e.b]), marks)) owners.add(x.solid.owner);
  }
  return owners.size > 0 && bodies.owners.size > 0 ? { cuts, beyond: { owners, bodies } } : { cuts };
}

/** A clearance zone as a section sees it: a box in section coordinates, and how near its face is to the cut plane. */
interface SectionClearance {
  readonly name: string;
  readonly corners: BatchedClearanceZone["corners"];
  readonly near: number;
  readonly tone: Tone;
}

/** The zone's outline in a section, or null when it is in front of the cut, past the far clip or off either end. */
function clearanceInSection(zone: PlacedClearance, projector: Projector, cutLen: number): Omit<SectionClearance, "tone"> | null {
  const seen = zone.corners.map((c) => projector.project({ x: c.x, y: c.y, z: zone.bottomMm }));
  // A rotated footprint may have its widest points outside the section strip.
  const lo = projector.nearMin;
  const hi = projector.nearMax;
  const footprint = clipPolygonToConvex(seen.map((q) => ({ x: q.u, y: q.near })), [
    { x: 0, y: lo }, { x: cutLen, y: lo }, { x: cutLen, y: hi }, { x: 0, y: hi },
  ]);
  if (footprint.length < 3) return null;
  const u0 = Math.min(...footprint.map((q) => q.x));
  const u1 = Math.max(...footprint.map((q) => q.x));
  const nearest = Math.max(...footprint.map((q) => q.y));
  if (u1 <= u0 || nearest <= Math.min(...footprint.map((q) => q.y))) return null;
  return {
    name: clearanceLabel(zone),
    corners: [{ x: u0, y: zone.bottomMm }, { x: u1, y: zone.bottomMm }, { x: u1, y: zone.topMm }, { x: u0, y: zone.topMm }],
    near: nearest,
  };
}

/** Clearance zones in a section, dashed as in plan and hidden behind nearer solids. Zones at one depth with one name join into one outline. */
function drawSectionClearances(p: Painter, zones: readonly SectionClearance[], labels: boolean, occluderIndex: FaceIndex | null): void {
  const byDepth = new Map<number, BatchedClearanceZone[]>();
  for (const { name, corners, near, tone } of zones) {
    const visible = (a: Vec2, b: Vec2): Array<readonly [Vec2, Vec2]> =>
      occluderIndex
        ? splitHidden({ u: a.x, v: a.y, near }, { u: b.x, v: b.y, near }, occluderIndex).visible.map(([q0, q1]) => [{ x: q0.u, y: q0.v }, { x: q1.u, y: q1.v }] as const)
        : [[a, b]];
    const zone: BatchedClearanceZone = {
      name,
      corners,
      line: (a, b, pen, dash) => {
        if (p.noHiddenLines) return;
        for (const [q0, q1] of visible(a, b)) lineIn(p, q0, q1, pen, tone, dash);
      },
      text: (at, text, size, anchor, style) => {
        if (labels && visible({ x: at.x - 1, y: at.y }, { x: at.x + 1, y: at.y }).length > 0) textIn(p, at, text, size, anchor ?? "middle", tone, style);
      },
    };
    const key = Math.round(near);
    const list = byDepth.get(key);
    if (list) list.push(zone);
    else byDepth.set(key, [zone]);
  }
  for (const list of byDepth.values()) drawPartClearancesBatch(list, p.scale);
}

/** The cuts of a body's pieces, joined where they meet. All of them lie in the cut plane, so they share its nearness. */
function wholeCuts(cuts: ProjectedSolid["cuts"]): ProjectedSolid["cuts"] {
  const near = cuts[0]?.[0]?.near ?? 0;
  return joinConvexPieces(cuts.map((cut) => cut.map(({ u, v }) => ({ x: u, y: v })))).map((ring) => ring.map(({ x, y }) => ({ u: x, v: y, near })));
}

/** Distances along a section's cut where it crosses the joints between a wall's material layers. None when the cut runs along the wall. */
function layerJointsAcross(model: ModelState, wall: BimElement, at: { readonly detail: DetailLevel; readonly scale: number; readonly standing: PhaseStanding }, cutStart: Vec2, cutEnd: Vec2): readonly number[] {
  const joints = layerJointsOf(model.elements, wall, at);
  if (joints.length === 0) return [];
  const j = lineJoinsOf(model.elements, wall.id, undefined, at.standing);
  if (!j) return [];
  const cutLen = length(sub(cutEnd, cutStart));
  return joints.flatMap((joint) => {
    const t = crossing(cutStart, cutEnd, layerJointPoint(j, joint.from, joint.offsetMm), layerJointPoint(j, joint.to, joint.offsetMm));
    return t === null ? [] : [t * cutLen];
  });
}

/** The joints between material layers in each cut wall, over its poché: plumb lines clipped to the cut shape, so openings stay clear. */
function drawLayerCuts(p: Painter, projected: readonly ProjectedSolid[], layerCuts: ReadonlyMap<string, readonly number[]>, tones: ReadonlyMap<string, Tone>, dashed: ReadonlySet<string>): void {
  for (const x of projected) {
    const crossings = layerCuts.get(x.solid.owner);
    if (!crossings || crossings.length === 0) continue;
    drawing(p, { elementId: x.solid.owner });
    const dash = dashed.has(x.solid.owner) ? PHASE_DASH : undefined;
    for (const poly of x.cuts) {
      const ring = hull2(poly.map((q) => ({ x: q.u, y: q.v })));
      if (ring.length < 3) continue;
      const lo = Math.min(...ring.map((q) => q.y));
      const hi = Math.max(...ring.map((q) => q.y));
      for (const u of crossings) {
        const line = clipToConvex({ x: u, y: lo }, { x: u, y: hi }, ring);
        if (line) lineIn(p, line[0], line[1], "thin", tones.get(x.solid.owner) ?? "ink", dash);
      }
    }
  }
}

/**
 * What a section binds to a style but draws another way, in words: a ceiling finish, water, or an element whose kind
 * draws its own section graphics. The style would be ignored for it, so printing the sheet is refused until it isn't bound.
 */
export function sectionStyleGaps(model: ModelState, view: ViewElement): string[] {
  const styleOf = sectionStyleLookup(model, view);
  const cut = view.props?.section;
  if (!styleOf || !cut) return [];
  const floor = viewFloor(model, view);
  const axis = unit(sub(cut.end, cut.start));
  const look = scale(perp(axis), cut.direction);
  const shownAs = organizationDisplay(model, view);
  const gaps: string[] = [];
  for (const el of levelElements(model, view)) {
    if (hidden(model, view, el) || !shownAs(el).visible) continue;
    const resolved = styleOf(el.id);
    if (!resolved) continue;
    let reason: string | null = null;
    if (el.kind === "ceiling") reason = "a ceiling finish";
    else if (el.kind === "slab" && resolveElementMaterial(model, el)?.pattern === "water") reason = "water";
    else {
      const row = kindRowOf(el.kind);
      if (row?.sectionGraphics) {
        const items = row.sectionGraphics(el, { elements: model.elements, scale: 1, detail: "medium", floorMm: ownFloor(model, el, floor), cutStart: cut.start, axis, look, depthMm: cut.depthMm });
        if (items !== null) reason = "its own section graphics";
      }
    }
    if (reason) gaps.push(`${el.id} is bound to style ${resolved.styleId} but this section draws it as ${reason}, which doesn't read styles yet.`);
  }
  return gaps;
}

/**
 * The faces of the elements a view hatches (`installStatusFilter` or `hatchedElementIds`),
 * crossed with monochrome drafting hatches (`hatchSegments`) at paper size, so progress or
 * selected parts read on a black and white print where colour or a grey would not. Each
 * stroke lies on its face and is hidden where a nearer face covers it, as an edge is; only the face itself is ignored.
 */
function drawFaceHatch(p: Painter, faces: readonly Face[], hatchOf: (owner: string) => ElementHatchSpec | null, index: FaceIndex, toneOf: (owner: string) => Tone, projector: Projector): void {
  const saved = p.dash;
  p.dash = undefined;
  for (const face of faces) {
    const spec = hatchOf(face.owner);
    if (!spec) continue;
    drawing(p, { elementId: face.owner });
    const tone = toneOf(face.owner);
    const onFace = (q: Vec2): ProjPoint => {
      const u = q.x * p.scale;
      const v = q.y * p.scale;
      return { u, v, near: face.a * u + face.b * v + face.c };
    };
    const ring = face.poly.map((q) => ({ x: q.u / p.scale, y: q.v / p.scale }));
    for (const [a, b, dash] of hatchSegments(ring, spec.pattern, spec.spacingMm)) {
      const split = splitHidden(onFace(a), onFace(b), index, undefined, (f) => f === face, projector.minEdgeMm);
      for (const [q0, q1] of split.visible) lineIn(p, { x: q0.u, y: q0.v }, { x: q1.u, y: q1.v }, "thin", tone, dash);
    }
  }
  drawing(p);
  p.dash = saved;
}

/**
 * Draw projected solids with the view's display settings: fills (shaded),
 * edges with hidden-line removal, cut shapes with poche, and single-line duct
 * and pipe at coarse detail.
 */
function drawProjected(p: Painter, projected: readonly ProjectedSolid[], tones: ReadonlyMap<string, Tone>, display: Display, projector: Projector, extraCuts: readonly BuildingCut[] = [], dashed: ReadonlySet<string> = NONE_DASHED, schematic2d = false, afterElevation?: (p: Painter, occluderIndex: FaceIndex | null) => void, context: readonly ProjectedSolid[] = [], cutMaterials?: ReadonlyMap<string, readonly CutRegion[]>, embedded?: EmbeddedInSection, styleOf?: (owner: string) => ResolvedGraphicStyle | null): number {
  const style = display.style;
  const toneOf = (owner: string) => tones.get(owner) ?? "ink";
  const solidOf = new Map<string, ElementSolid>(projected.map((x) => [x.solid.owner, x.solid]));
  const singleLine = (s: ElementSolid) => {
    // Only collapse to centrelines in 2D orthographic sections/elevations with visible edges and actual centerline geometry (never in shaded or 3D views, and never for portless/accessory parts without centerlines).
    if (!schematic2d || !drawsEdges(style)) return false;
    const look = display.lookOf(s.owner, s.category);
    return drawsCentreline(s, look, look.detailLevel ?? display.detail);
  };
  const index = new FaceIndex();
  const beyond = embedded?.beyond;
  // What hides an embedded body where it is inside the cut ones: everything but those.
  const within = beyond ? new FaceIndex() : null;
  const inside: Array<{ readonly edge: ProjEdge; readonly at: Stretch; readonly pen: Pen; readonly tone: Tone; readonly category: ViewCategory | null; readonly dash: readonly number[] | undefined }> = [];
  const allFaces: Face[] = [];
  const cutPlane = Number.isFinite(projector.nearMax) ? projector.nearMax : null;
  for (const x of projected) {
    if (singleLine(x.solid)) continue;
    for (const f of x.faces) allFaces.push(f);
    // A cut face is the nearest surface there is: it hides everything behind it.
    if (cutPlane !== null) {
      for (const poly of [...x.cuts, ...x.cutFills]) {
        const face = cutFace(x.solid.owner, poly.map((q) => ({ x: q.u, y: q.v })), cutPlane);
        if (face) index.add(face);
        if (face && !beyond?.bodies.owners.has(x.solid.owner)) within?.add(face);
      }
    }
  }
  // What is behind glass shows through it, so in a style that fills, glass hides no face and no line.
  const inks = display.inks?.through(projector, (o) => solidOf.get(o));
  const faces = facesInSight(allFaces, inks?.seeThrough);
  const hidingFaces = inks ? faces.filter((f) => !inks.seeThrough(f)) : faces;
  for (const f of hidingFaces) index.add(f);
  if (within && beyond) for (const f of hidingFaces) if (!beyond.bodies.owners.has(f.owner)) within.add(f);
  // Linked-model context (`linked-3d.ts`): hidden by the view's own faces and by itself, never hiding the work.
  let contextIndex: FaceIndex | null = null;
  if (context.length > 0) {
    contextIndex = new FaceIndex();
    const contextFaces = facesInSight(context.flatMap((x) => x.faces));
    for (const f of hidingFaces) contextIndex.add(f);
    for (const f of contextFaces) contextIndex.add(f);
    // Under the work: the view's own fills paint over the context's.
    if (inks) fillFaces(p, contextFaces, inks.ink, () => "halftone");
  }
  if (inks) fillFaces(p, faces, inks.ink, toneOf);

  const drawEdge = (a: { u: number; v: number; near: number }, b: { u: number; v: number; near: number }, pen: Pen, tone: Tone, category: ViewCategory | null, edge?: ProjEdge, behind = index) => {
    if (!hidesEdges(style)) {
      lineIn(p, { x: a.u, y: a.v }, { x: b.u, y: b.v }, pen, tone);
      return;
    }
    // A back edge of a closed convex piece is hidden by that piece itself; a front edge never is.
    if (edge?.facing === "back") {
      if (display.dashed(category)) lineIn(p, { x: a.u, y: a.v }, { x: b.u, y: b.v }, "thin", tone, HIDDEN_DASH);
      return;
    }
    const split = splitHidden(a, b, behind, undefined, edge?.facing === "front" ? (f) => f.owner === edge.owner && f.piece === edge.piece : undefined, projector.minEdgeMm);
    for (const [q0, q1] of split.visible) lineIn(p, { x: q0.u, y: q0.v }, { x: q1.u, y: q1.v }, pen, tone);
    if (display.dashed(category)) for (const [q0, q1] of split.hidden) lineIn(p, { x: q0.u, y: q0.v }, { x: q1.u, y: q1.v }, "thin", tone, HIDDEN_DASH);
  };

  if (drawsEdges(style) && !p.noHiddenLines) {
    for (const x of projected) {
      const s = x.solid;
      const tone = toneOf(s.owner);
      drawing(p, { elementId: s.owner });
      p.dash = dashed.has(s.owner) ? PHASE_DASH : patternDash(display.lookOf(s.owner, s.category));
      if (singleLine(s)) {
        const pen = display.pen(s.category, "projection", "medium", s.owner);
        for (const e of x.centerline) drawEdge(e.a, e.b, pen, tone, s.category);
        continue;
      }
      const pen = display.pen(s.category, "projection", stylePenOf(styleOf?.(s.owner)?.style.projectionPen) ?? (s.role === "architecture" ? "thin" : "medium"), s.owner);
      if (beyond?.owners.has(s.owner)) {
        for (const e of outlineEdges(s, projector)) {
          const parted = beyond.bodies.split(e.a, e.b);
          for (const [a, b] of parted.outside) drawEdge(a, b, pen, tone, s.category, e);
          for (const at of parted.inside) inside.push({ edge: e, at, pen, tone, category: s.category, dash: p.dash });
        }
        continue;
      }
      for (const e of x.edges) drawEdge(e.a, e.b, pen, tone, s.category, e);
    }
  }

  drawing(p);
  // Every face in sight is hatched, glass too (it hides nothing, but it shows); only the hiding ones cover the strokes.
  if (display.hatchOf && hidesEdges(style) && !p.noHiddenLines) drawFaceHatch(p, faces, display.hatchOf, index, toneOf, projector);
  if (contextIndex && drawsEdges(style) && !p.noHiddenLines) {
    const ci = contextIndex;
    p.dash = undefined;
    for (const x of context) {
      const pen = display.pen(x.solid.category, "projection", "thin", x.solid.owner);
      for (const e of x.edges) {
        if (!hidesEdges(style)) {
          lineIn(p, { x: e.a.u, y: e.a.v }, { x: e.b.u, y: e.b.v }, pen, "halftone");
          continue;
        }
        if (e.facing === "back") continue;
        const split = splitHidden(e.a, e.b, ci, undefined, e.facing === "front" ? (f) => f.owner === e.owner && f.piece === e.piece : undefined, projector.minEdgeMm);
        for (const [q0, q1] of split.visible) lineIn(p, { x: q0.u, y: q0.v }, { x: q1.u, y: q1.v }, pen, "halftone");
      }
      // Where the crop box cuts through it: its outline, light.
      for (const poly of x.cuts) {
        const ring = hull2(poly.map((q) => ({ x: q.u, y: q.v })));
        if (ring.length >= 3) polygonIn(p, ring, pen, "halftone");
      }
    }
  }

  if (afterElevation) afterElevation(p, hidesEdges(style) ? index : null);

  // Cut shapes last, over everything beyond.
  // Two-pass Revit merged cut poché: stroke every building cut silhouette (walls, roofs, floor slabs) first,
  // then fill all building cut interiors with unified solid poché grey so wall↔slab and wall↔roof internal seams vanish seamlessly.
  const archCutFills: BuildingCut[] = [];
  // Cuts whose style sets a fill: drawn after the shared poche (under the linework, so no outline is covered).
  const styledCuts: StyledCut[] = [];
  for (const whole of projected) {
    const x = embedded?.cuts.get(whole.solid.owner)?.rest ?? whole;
    const s = x.solid;
    const tone = toneOf(s.owner);
    drawing(p, { elementId: s.owner });
    p.dash = dashed.has(s.owner) ? PHASE_DASH : undefined;
    if (singleLine(s)) {
      // Single-line duct or pipe cut: a circle with a cross at the centreline.
      const r = Math.max(1.2 * p.scale, Math.min((s.sizeMm ?? 0) / 2, 3 * p.scale));
      for (const c of x.centerCuts) {
        const at = { x: c.u, y: c.v };
        const ring: Vec2[] = [];
        for (let i = 0; i < 16; i++) ring.push({ x: at.x + r * Math.cos((i / 16) * Math.PI * 2), y: at.y + r * Math.sin((i / 16) * Math.PI * 2) });
        polygonIn(p, ring, display.pen(s.category, "cut", "wide", s.owner), tone);
        lineIn(p, { x: at.x - r, y: at.y }, { x: at.x + r, y: at.y }, "thin", tone);
        lineIn(p, { x: at.x, y: at.y - r }, { x: at.x, y: at.y + r }, "thin", tone);
      }
      continue;
    }
    const gs = styleOf?.(s.owner)?.style;
    if (gs?.fill !== undefined) {
      const resolved = styleOf?.(s.owner);
      if (resolved) styledCuts.push(styledCutOf(s.owner, resolved, display.pen(s.category, "cut", stylePenOf(gs.cutPen) ?? "heavy", s.owner), tone, x));
      continue;
    }
    if (s.role === "architecture") {
      const materials = cutMaterials?.get(s.owner);
      const cutPen = display.pen(s.category, "cut", stylePenOf(gs?.cutPen) ?? "heavy", s.owner);
      for (const poly of x.cuts) {
        const ring = hull2(poly.map((q) => ({ x: q.u, y: q.v })));
        if (ring.length < 3) continue;
        if (!x.cutEdges) polygonIn(p, ring, cutPen, tone);
        archCutFills.push({ owner: s.owner, poly: ring, tone, materials });
      }
      for (const { a, b } of x.cutEdges ?? []) lineIn(p, { x: a.u, y: a.v }, { x: b.u, y: b.v }, cutPen, tone);
      for (const poly of x.cutFills) {
        const ring = hull2(poly.map((q) => ({ x: q.u, y: q.v })));
        if (ring.length >= 3) archCutFills.push({ owner: s.owner, poly: ring, tone, materials });
      }
      for (const loop of x.cutOutlines) polygonIn(p, loop.map((q) => ({ x: q.u, y: q.v })), cutPen, tone);
      continue;
    }
    for (const poly of x.cuts) drawCutShape(p, poly.map((q) => ({ x: q.u, y: q.v })), s, tone, display, true, stylePenOf(gs?.cutPen));
    // A mesh cut: poche the strips on one shared hatch grid (or one cross over the whole cut), then stroke only the true outlines.
    if (x.cutFills.length > 0 && display.cutPattern === "cross") {
      const pts = x.cutOutlines.flat();
      const lo = { x: Math.min(...pts.map((q) => q.u)), y: Math.min(...pts.map((q) => q.v)) };
      const hi = { x: Math.max(...pts.map((q) => q.u)), y: Math.max(...pts.map((q) => q.v)) };
      for (const poly of x.cutFills) {
        const strip = hull2(poly.map((q) => ({ x: q.u, y: q.v })));
        for (const [a, b] of [[lo, hi], [{ x: lo.x, y: hi.y }, { x: hi.x, y: lo.y }]] as const) {
          const c = clipToConvex(a, b, strip);
          if (c) lineIn(p, c[0], c[1], "thin", tone);
        }
      }
    } else {
      for (const poly of x.cutFills) drawCutShape(p, poly.map((q) => ({ x: q.u, y: q.v })), s, tone, display, false, stylePenOf(gs?.cutPen));
    }
    for (const loop of x.cutOutlines) polygonIn(p, loop.map((q) => ({ x: q.u, y: q.v })), display.pen(s.category, "cut", stylePenOf(gs?.cutPen) ?? "wide", s.owner), tone);
  }
  p.dash = undefined;
  for (const c of extraCuts) {
    drawing(p, { elementId: c.owner });
    const resolved = styleOf?.(c.owner);
    if (resolved?.style.fill !== undefined) {
      styledCuts.push(styledCutOf(c.owner, resolved, display.pen("structure", "cut", stylePenOf(resolved.style.cutPen) ?? "heavy", c.owner), c.tone, { cuts: [c.poly.map((q) => ({ u: q.x, v: q.y, near: 0 }))], cutFills: [], cutOutlines: [] }));
      continue;
    }
    polygonIn(p, c.poly, stylePenOf(resolved?.style.cutPen) ? display.pen("structure", "cut", stylePenOf(resolved?.style.cutPen) ?? "heavy", c.owner) : display.pen("structure", "cut", "heavy"), c.tone);
    archCutFills.push(c);
  }
  // Pass 2: unified building cut poché fill over internal seam lines (preserves crisp outer heavy contours).
  for (const f of archCutFills) {
    drawing(p, { elementId: f.owner });
    const statusHatch = display.hatchOf?.(f.owner) ?? null;
    if (statusHatch && !p.noHiddenLines) {
      pocheIn(p, f.poly, 0.94, f.tone);
      const ring = clipPolyToWindow(hull2(f.poly), p.min, p.max).map((q) => ({ x: q.x / p.scale, y: q.y / p.scale }));
      for (const [a, b, dash] of hatchSegments(ring, statusHatch.pattern, statusHatch.spacingMm)) {
        lineIn(p, { x: a.x * p.scale, y: a.y * p.scale }, { x: b.x * p.scale, y: b.y * p.scale }, "thin", f.tone, dash);
      }
    } else {
      pocheIn(p, f.poly, CUT_GREY, f.tone);
      if (f.materials && f.materials.length > 0) drawCutMaterials(p, f.poly, f.materials, f.tone);
    }
  }
  drawStyledCuts(p, styledCuts);
  // What is inside the cut bodies, over their fill: outlines past the cut first, then the cut itself.
  if (within) {
    for (const { edge, at: [a, b], pen, tone, category, dash } of inside) {
      drawing(p, { elementId: edge.owner });
      p.dash = dash;
      drawEdge(a, b, pen, tone, category, edge, within);
    }
  }
  for (const [owner, { solid }] of embedded?.cuts ?? []) {
    drawing(p, { elementId: owner });
    p.dash = dashed.has(owner) ? PHASE_DASH : undefined;
    const tone = toneOf(owner);
    const ringOf = (shape: readonly ProjPoint[]) => shape.map((q) => ({ x: q.u, y: q.v }));
    for (const shape of [...solid.cuts, ...solid.cutFills]) pocheIn(p, hull2(ringOf(shape)), EMBEDDED_GREY, tone);
    for (const shape of solid.cuts) polygonIn(p, hull2(ringOf(shape)), "thin", tone);
    for (const loop of solid.cutOutlines) polygonIn(p, ringOf(loop), "thin", tone);
  }
  p.dash = undefined;
  drawing(p);
  return styledCuts.length;
}

/** One cut of a wall, slab, roof or structure, and what its parts are made of where the view fills cuts by material. */
interface BuildingCut {
  readonly owner: string;
  readonly poly: Vec2[];
  readonly tone: Tone;
  readonly materials?: readonly CutRegion[] | undefined;
}

/** A cut fill over the linework beyond it. */
function pocheIn(p: Painter, poly: readonly Vec2[], grey: number, tone: Tone): void {
  for (const piece of clipFillToPainter(p, poly)) {
    p.prims.push({ kind: "fill", points: piece.map((q) => p.toPaper(q)), grey, ...(tone !== "ink" ? { tone } : {}) });
  }
}

/** Each material's shade and pattern over a cut's plain fill, and the joints of a slab's or roof's layers (a wall's are `drawLayerCuts`). */
function drawCutMaterials(p: Painter, poly: readonly Vec2[], regions: readonly CutRegion[], tone: Tone): void {
  const body = clipPolyToWindow(hull2(poly), p.min, p.max);
  if (body.length < 3) return;
  const joints: Array<readonly [Vec2, Vec2]> = [];
  for (const region of regions) {
    const ring = region.area ? clipPolygonToConvex(body, region.area) : body;
    // A region that only touches the body clips to a sliver along its edge.
    if (ring.length < 3 || outlineAreaMm2(ring) < 1) continue;
    pocheIn(p, ring, region.look.grey, tone);
    for (const [a, b, dash] of cutHatchLines(ring, region, p.scale)) lineIn(p, a, b, "thin", tone, dash);
    const joint = region.joint && clipToConvex(region.joint[0], region.joint[1], body);
    if (joint) joints.push(joint);
  }
  for (const [a, b] of joints) lineIn(p, a, b, "thin", tone);
}

/** One element's cut as the section draws it under a graphic style that sets a fill. */
interface StyledCut {
  readonly owner: string;
  readonly styleId: string;
  readonly fill: NonNullable<ResolvedGraphicStyle["style"]["fill"]>;
  readonly hatch?: NonNullable<ResolvedGraphicStyle["style"]["hatch"]>;
  readonly hatchSpacingMm?: number;
  readonly grey?: number;
  readonly pen: Pen;
  readonly tone: Tone;
  /** Convex pieces filled, in the view's drawing frame. */
  readonly pieces: readonly (readonly Vec2[])[];
  /** The element's outline where it is cut as polygons. */
  readonly edges: readonly (readonly [Vec2, Vec2])[];
  /** True outlines of a mesh cut. */
  readonly loops: readonly (readonly Vec2[])[];
}

type CutPoint = { readonly u: number; readonly v: number };
type CutLines = {
  readonly cuts: readonly (readonly CutPoint[])[];
  /** The outline of `cuts`, where they are pieces that meet inside the element. */
  readonly cutEdges?: readonly { readonly a: CutPoint; readonly b: CutPoint }[];
  readonly cutFills: readonly (readonly CutPoint[])[];
  readonly cutOutlines: readonly (readonly CutPoint[])[];
};

function styledCutOf(owner: string, resolved: ResolvedGraphicStyle, pen: Pen, tone: Tone, cut: CutLines): StyledCut {
  const { cuts, cutEdges, cutFills, cutOutlines } = cut;
  const at = (q: CutPoint): Vec2 => ({ x: q.u, y: q.v });
  const hull = (poly: readonly CutPoint[]) => hull2(poly.map(at));
  const rings = cuts.map(hull).filter((r) => r.length >= 3);
  const pieces = [...rings, ...cutFills.map(hull).filter((r) => r.length >= 3)];
  const st = resolved.style;
  return {
    owner,
    styleId: resolved.styleId,
    fill: st.fill as StyledCut["fill"],
    ...(st.hatch ? { hatch: st.hatch } : {}),
    ...(st.hatchSpacingMm !== undefined ? { hatchSpacingMm: st.hatchSpacingMm } : {}),
    ...(st.grey !== undefined ? { grey: st.grey } : {}),
    pen,
    tone,
    pieces,
    edges: cutEdges ? cutEdges.map(({ a, b }) => [at(a), at(b)] as const) : rings.flatMap((ring) => ring.map((a, i) => [a, ring[(i + 1) % ring.length] as Vec2] as const)),
    loops: cutOutlines.map((l) => l.map(at)),
  };
}

const PENS: ReadonlySet<string> = new Set(['thin', 'medium', 'wide', 'heavy']);
/** A style's pen name as a pen; a name the section can't draw never reaches here (printing refuses it), so it reads as unset. */
const stylePenOf = (name: string | undefined): Pen | undefined => (name !== undefined && PENS.has(name) ? (name as Pen) : undefined);

const EDGE_EPS_MM = 0.05;

/**
 * Every element's own cut edges. Two elements that share an edge each keep it: a style says how a cut is drawn, not that
 * the pieces are one construction, so the wall/footing interface stays. The same stretch drawn twice in one pen and tone
 * (two coincident outlines) is printed once.
 */
function styledOutlineSegments(cuts: readonly StyledCut[]) {
  const out: Array<{ owner: string; a: Vec2; b: Vec2; pen: Pen; tone: Tone }> = [];
  const q = (v: number) => Math.round(v / EDGE_EPS_MM);
  const seen = new Set<string>();
  for (const c of cuts) {
    for (const [a, b] of c.edges) {
      if (length(sub(b, a)) < EDGE_EPS_MM) continue;
      const ka = `${q(a.x)},${q(a.y)}`;
      const kb = `${q(b.x)},${q(b.y)}`;
      const key = `${ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`}|${c.pen}|${c.tone}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ owner: c.owner, a, b, pen: c.pen, tone: c.tone });
    }
  }
  return out;
}

/**
 * Fills first, under all linework (so no outline, styled or not, is ever covered), then the hatch, then each outline.
 * `transparent` draws no fill; `opaque` white; `hatch` white with the pattern's lines; `solid` grey.
 */
function drawStyledCuts(p: Painter, cuts: readonly StyledCut[]): void {
  if (cuts.length === 0) return;
  for (const c of cuts) {
    if (c.fill === "transparent") continue;
    drawing(p, { elementId: c.owner });
    for (const piece of c.pieces) {
      for (const clipped of clipFillToPainter(p, piece)) {
        const paper = clipped.map((q) => p.toPaper(q));
        const tone = c.tone !== "ink" ? { tone: c.tone } : {};
        if (c.fill === "solid") p.fills.push({ kind: "fill", points: paper, grey: c.grey ?? CUT_GREY, ...tone });
        else p.fills.push({ kind: "fill", points: paper, grey: 1 });
        if (c.fill === "hatch" && c.hatch) {
          for (const [a, b, d] of hatchSegments(paper, c.hatch as Parameters<typeof hatchSegments>[1], c.hatchSpacingMm)) p.prims.push({ kind: "line", a, b, pen: "thin", ...(d ? { dash: d } : {}), ...tone });
        }
      }
    }
  }
  for (const sg of styledOutlineSegments(cuts)) {
    drawing(p, { elementId: sg.owner });
    lineIn(p, sg.a, sg.b, sg.pen, sg.tone);
  }
  for (const c of cuts) {
    drawing(p, { elementId: c.owner });
    for (const loop of c.loops) polygonIn(p, loop, c.pen, c.tone);
  }
}

const NONE_DASHED: ReadonlySet<string> = new Set();

/** A cut polygon as an occluding face at the cut plane. */
function cutFace(owner: string, poly: readonly Vec2[], near: number): Face | null {
  const ccw = hull2(poly);
  if (ccw.length < 3) return null;
  return {
    owner,
    piece: -1,
    poly: ccw.map((q) => ({ u: q.x, v: q.y, near })),
    a: 0,
    b: 0,
    c: near,
    minU: Math.min(...ccw.map((q) => q.x)),
    minV: Math.min(...ccw.map((q) => q.y)),
    maxU: Math.max(...ccw.map((q) => q.x)),
    maxV: Math.max(...ccw.map((q) => q.y)),
    light: 1,
  };
}

/** Segment a→b clipped to a convex polygon (counter-clockwise), or null. */
function clipToConvex(a: Vec2, b: Vec2, poly: readonly Vec2[]): [Vec2, Vec2] | null {
  let t0 = 0;
  let t1 = 1;
  const d = sub(b, a);
  for (let i = 0; i < poly.length; i++) {
    const p0 = poly[i] as Vec2;
    const p1 = poly[(i + 1) % poly.length] as Vec2;
    const e = sub(p1, p0);
    const g0 = e.x * (a.y - p0.y) - e.y * (a.x - p0.x);
    const gd = e.x * d.y - e.y * d.x;
    if (Math.abs(gd) < 1e-12) {
      if (g0 < 0) return null;
      continue;
    }
    const t = -g0 / gd;
    if (gd > 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t1 - t0 < 1e-9) return null;
  }
  return [add(a, scale(d, t0)), add(a, scale(d, t1))];
}

/** A cut shape: heavy outline, then poche — duct and pipe by the view's cut pattern, walls and structure solid grey. */
function drawCutShape(p: Painter, polyIn: readonly Vec2[], s: ElementSolid, tone: Tone, display: Display, outline = true, cutPen?: Pen): void {
  const poly = hull2(polyIn);
  if (poly.length < 3) return;
  const xs = poly.map((q) => q.x);
  const ys = poly.map((q) => q.y);
  const lo = { x: Math.min(...xs), y: Math.min(...ys) };
  const hi = { x: Math.max(...xs), y: Math.max(...ys) };
  if (s.role === "architecture") {
    fillIn(p, poly, { grey: CUT_GREY }, tone);
  } else if (display.cutPattern === "solid") {
    fillIn(p, poly, { grey: 0.15 }, tone);
  } else if (display.cutPattern === "cross") {
    for (const [a, b] of [[lo, hi], [{ x: lo.x, y: hi.y }, { x: hi.x, y: lo.y }]] as const) {
      const c = clipToConvex(a, b, poly);
      if (c) lineIn(p, c[0], c[1], "thin", tone);
    }
  } else {
    const step = 1.5 * p.scale;
    // 45° lines x - y = k across the shape's box. Strips of one cut share a grid so their lines meet.
    const k0 = outline ? lo.x - hi.y + step / 2 : Math.ceil((lo.x - hi.y) / step) * step;
    for (let k = k0; k < hi.x - lo.y; k += step) {
      const c = clipToConvex({ x: lo.x - 1, y: lo.x - 1 - k }, { x: hi.x + 1, y: hi.x + 1 - k }, poly);
      if (c) lineIn(p, c[0], c[1], "thin", tone);
    }
  }
  if (outline) polygonIn(p, poly, display.pen(s.category, "cut", cutPen ?? (s.role === "architecture" ? "heavy" : "wide"), s.owner), tone);
}

/** Level datum lines across a section with Revit circular target heads in the right margin (supports per-view drag extensions). A level the view hides draws nothing. */
function drawLevelLines(model: ModelState, view: ViewElement, p: Painter, floor: number): Primitive[] {
  const heads: Primitive[] = [];
  const startLen = p.prims.length;
  const units = unitSystemOf(model);
  const all = modelLevels(model);
  const levels = all.filter((l) => !hidden(model, view, l)).map((l) => ({ name: l.name, elevationMm: l.elevationMm }));
  // The view's own floor stands in only where the model has no level for it, never for a level the view hides.
  const own = view.props?.level;
  if (own ? !all.some((l) => Math.abs(l.elevationMm - floor) < 5) : all.length === 0) levels.push({ name: own ?? "LEVEL", elevationMm: floor });
  const leftExt = (view.props?.levelLeftExtMm ?? 0) * p.scale;
  const rightExt = (view.props?.levelRightExtMm ?? 0) * p.scale;
  const xL = p.min.x - leftExt;
  // Default target sits cleanly inside the right margin (22 mm paper inset when unextended, or extends past crop when user drags it out).
  const xR = view.props?.levelRightExtMm !== undefined ? p.max.x + rightExt : Math.max(p.min.x + 25 * p.scale, p.max.x - 24 * p.scale);
  // Level lines stay at true elevation. When the heads would overlap at
  // this scale, jog the ends in the margin, preserving top-to-bottom order.
  const shown = levels.filter((l) => l.elevationMm >= p.min.y - 500 && l.elevationMm <= p.max.y + 500);
  const positions = shown.map((l) => ({ level: l, y: p.toPaper({ x: xR, y: l.elevationMm }).y })).sort((a, b) => a.y - b.y);
  const headY = new Map<typeof levels[number], number>();
  const gap = 7.5; // 6.8 mm text mask plus daylight between heads
  const top = p.toPaper(p.max).y + gap / 2;
  const bottom = p.toPaper(p.min).y - gap / 2;
  const crowded = positions.some((v, i) => {
    const above = positions[i - 1];
    return above !== undefined && v.y - above.y < gap;
  });
  if (crowded && bottom - top >= (shown.length - 1) * gap) {
    let next = bottom;
    for (const [i, { level, y }] of [...positions.entries()].reverse()) {
      const placed = Math.max(top + gap * i, Math.min(next, y));
      headY.set(level, placed);
      next = placed - gap;
    }
  }
  for (const l of shown) {
    const pL = p.toPaper({ x: xL, y: l.elevationMm });
    const pR = p.toPaper({ x: xR, y: l.elevationMm });
    const y = headY.get(l) ?? pR.y;
    const end = headY.size ? { x: pR.x - 7, y: pR.y } : pR;
    p.prims.push({ kind: "line", a: pL, b: end, pen: "thin", tone: "halftone", dash: [8, 2, 1.5, 2] });
    if (headY.size) heads.push({ kind: "line", a: end, b: { x: pR.x, y }, pen: "thin" });
    // Revit/NCS circular elevation target head at right margin
    const r = 2.6;
    const c = { x: pR.x + r, y };
    const ring: Vec2[] = [];
    for (let i = 0; i < 20; i++) {
      const ang = (i / 20) * Math.PI * 2;
      ring.push({ x: c.x + r * Math.cos(ang), y: c.y + r * Math.sin(ang) });
    }
    heads.push({ kind: "fill", points: ring, grey: 1 });
    forEachRingEdge(ring, (a, b) => heads.push({ kind: "line", a, b, pen: "thin" }));
    // Alternating black target quadrants (Revit level symbol)
    const quad = (a0: number, a1: number): Vec2[] => {
      const pts: Vec2[] = [c];
      for (let k = 0; k <= 6; k++) {
        const ang = a0 + ((a1 - a0) * k) / 6;
        pts.push({ x: c.x + r * Math.cos(ang), y: c.y + r * Math.sin(ang) });
      }
      return pts;
    };
    heads.push({ kind: "fill", points: quad(0, Math.PI / 2), grey: 0 });
    heads.push({ kind: "fill", points: quad(Math.PI, (3 * Math.PI) / 2), grey: 0 });
    heads.push({ kind: "line", a: { x: c.x - r * 1.35, y: c.y }, b: { x: c.x + r * 1.35, y: c.y }, pen: "thin" });
    heads.push({ kind: "line", a: { x: c.x, y: c.y - r * 1.35 }, b: { x: c.x, y: c.y + r * 1.35 }, pen: "thin" });
    const nameStr = drawingCaps(l.name);
    const elevStr = `EL. ${elevationText(l.elevationMm, units)}`;
    // Crisp white-masked callout sitting cleanly beside the right datum target
    const tx = c.x + r + 1.8;
    const estW = Math.max(nameStr.length, elevStr.length) * 1.55 + 1.5;
    heads.push({
      kind: "fill",
      points: [
        { x: tx - 0.6, y: c.y - 3.6 },
        { x: tx + estW, y: c.y - 3.6 },
        { x: tx + estW, y: c.y + 3.2 },
        { x: tx - 0.6, y: c.y + 3.2 },
      ],
      grey: 1,
    });
    heads.push({ kind: "text", at: { x: tx, y: c.y - 0.9 }, text: nameStr, size: 2.2, anchor: "start", bold: true });
    heads.push({ kind: "text", at: { x: tx, y: c.y + 2.3 }, text: elevStr, size: 1.9, anchor: "start" });
  }
  if (p.unclipped) {
    for (const prim of p.prims.slice(startLen)) p.unclipped.add(prim);
    for (const head of heads) p.unclipped.add(head);
  }
  return heads;
}

/** Structural column grids crossing a building section cut plane, drawn with vertical centerlines & circular Revit bubbles above the roofline. */
function drawSectionGridLines(model: ModelState, view: ViewElement, p: Painter, cutStart: Vec2, cutEnd: Vec2, cutLen: number, shownAs: DisplayResolver): void {
  const grids = elementsOfKind(model.elements, "grid");
  if (grids.length === 0) return;
  const r = 3.8;
  const yBot = p.min.y + 1.5 * p.scale;
  const yTop = p.max.y - (r * 2 + 1.2) * p.scale;
  const crossings = [];
  for (const g of grids) {
    if (hidden(model, view, g) || !shownAs(g).visible) continue;
    for (const u of sectionGridOffsets(g, cutStart, cutEnd, cutLen, p.min.x, p.max.x)) {
      const top = p.toPaper({ x: u, y: yTop });
      crossings.push({ id: g.id, label: g.label, x: top.x, top, bottom: p.toPaper({ x: u, y: yBot }) });
    }
  }
  const heads = sectionGridHeadXs(crossings, r, p.toPaper(p.min).x, p.toPaper(p.max).x);
  crossings.forEach((g, i) => {
    drawing(p, { elementId: g.id });
    const x = heads[i] ?? g.x;
    // Start all jogs at the same height to keep adjacent leaders from crossing.
    const room = Math.max(0, g.bottom.y - g.top.y);
    const jog = x === g.x ? 0 : Math.min(8, room / 2);
    const shoulder = { x: g.x, y: g.top.y + jog };
    p.prims.push({ kind: "line", a: g.bottom, b: shoulder, pen: "thin", tone: "halftone", dash: [6, 1.5, 1, 1.5] });
    if (jog) {
      const elbow = { x, y: g.top.y + Math.min(jog / 2, GRID_HEAD_STUB_MM) };
      p.prims.push({ kind: "line", a: shoulder, b: elbow, pen: "thin" }, { kind: "line", a: elbow, b: { x, y: g.top.y }, pen: "thin" });
    }
    const c = { x, y: g.top.y - r };
    const ring: Vec2[] = [];
    for (let i = 0; i < 24; i++) {
      const ang = (i / 24) * Math.PI * 2;
      ring.push({ x: c.x + r * Math.cos(ang), y: c.y + r * Math.sin(ang) });
    }
    p.prims.push({ kind: "fill", points: ring, grey: 1 });
    forEachRingEdge(ring, (a, b) => p.prims.push({ kind: "line", a, b, pen: "thin" }));
    p.prims.push({ kind: "text", at: { x: c.x, y: c.y + 1.0 }, text: g.label, size: 2.6, anchor: "middle", bold: true });
  });
  drawing(p);
}

/** Paint pack-provided `KindRow.sectionGraphics` back-to-front by `depthMm`, occluding edges and fills behind nearer solids when hidden-line removal is on. */
function drawCustomSectionGraphics(p: Painter, el: BimElement, items: readonly SectionGraphic[], tone: Tone, display: Display, occluderIndex: FaceIndex | null = null): void {
  const ordered = items.map((item, idx) => ({ item, idx })).sort((a, b) => (b.item.depthMm ?? 0) - (a.item.depthMm ?? 0) || a.idx - b.idx);
  const cutPen = display.pen("structure", "cut", "heavy", el.id);
  if (!occluderIndex) {
    const line = (a: Vec2, b: Vec2, pen: Pen, dash?: readonly number[]) => lineIn(p, a, b, pen, tone, dash);
    const screened = (a: Vec2, b: Vec2, pen: Pen, dash?: readonly number[]) => lineIn(p, a, b, pen, "halftone", dash);
    drawPlanGraphics(p, el, ordered.map((x) => x.item.graphic), { line, screened }, tone, false, cutPen);
    return;
  }
  const emitOccluded = (a: Vec2, b: Vec2, near: number, pen: Pen, lineTone: Tone, dash?: readonly number[]) => {
    if (p.noHiddenLines) return;
    const split = splitHidden({ u: a.x, v: a.y, near }, { u: b.x, v: b.y, near }, occluderIndex);
    for (const [q0, q1] of split.visible) lineIn(p, { x: q0.u, y: q0.v }, { x: q1.u, y: q1.v }, pen, lineTone, dash);
  };
  const pointVisible = (pt: Vec2, near: number): boolean => {
    const probe = splitHidden({ u: pt.x - 1, v: pt.y, near }, { u: pt.x + 1, v: pt.y, near }, occluderIndex);
    return probe.visible.length > 0;
  };
  for (const { item } of ordered) {
    const g = item.graphic;
    const near = -(item.depthMm ?? 0);
    // If a filled mask polygon's centroid is behind a solid wall/slab, drop the fill so hidden stairs never punch white holes in exterior elevations.
    const maskedG =
      g.form === "polyline" && g.closed && g.fill && g.points.length >= 3 && !pointVisible(centroidOf(g.points), near)
        ? { ...g, fill: undefined }
        : g;
    const line = (a: Vec2, b: Vec2, pen: Pen, dash?: readonly number[]) => emitOccluded(a, b, near, pen, tone, dash);
    const screened = (a: Vec2, b: Vec2, pen: Pen, dash?: readonly number[]) => emitOccluded(a, b, near, pen, "halftone", dash);
    drawPlanGraphics(p, el, [maskedG], { line, screened }, tone, false, cutPen);
  }
}

// ── 3D (isometric) ───────────────────────────────────────────────────────────

/** With no discipline chosen, keep the traditional light building backdrop.
 * Once a discipline is chosen its own work uses the same tone as the live view. */
function projectedTone(model: ModelState, view: ViewElement, el: BimElement, role: SolidRole, halftone: boolean): Tone {
  if (halftone || (role === BUILDING_ROLE && !view.props?.discipline && !fullInkById(view.props, el.id))) return "halftone";
  return toneFor(model, view, el);
}

/** The 3D view as an isometric drawing: elements inside the plan crop, with the view's visual style and hidden lines. */
function drawIso(model: ModelState, view: ViewElement, p: Painter, display: Display): void {
  const inCrop = (q: Vec2) => q.x >= p.crop.min.x && q.x <= p.crop.max.x && q.y >= p.crop.min.y && q.y <= p.crop.max.y;
  const crop: PlanBox = { minX: p.crop.min.x, minY: p.crop.min.y, maxX: p.crop.max.x, maxY: p.crop.max.y };
  const floor = viewFloor(model, view);
  const projector = atDrawingScale(isoProjector(), p.scale, display.detail);
  // The isometric window is laid out with the level at z = 0.
  const lowered: Projector = { ...projector, project: (q) => projector.project({ x: q.x, y: q.y, z: q.z - floor }) };
  const projected: ProjectedSolid[] = [];
  const tones = new Map<string, Tone>();
  const dashed = new Set<string>();
  const shownAs = organizationDisplay(model, view);
  const standing = organizationStanding(model, view);
  for (const el of levelElements(model, view)) {
    if (hidden(model, view, el)) continue;
    const shown = shownAs(el);
    if (!shown.visible) continue;
    // A placement point or path can miss a cornered body, or pass through the gap beside an offset profile.
    // Keep native runs and areas on their existing end/corner policy.
    const byBody = !isKernelElementKind(el.kind) && kindRowOf(el.kind)?.solid !== undefined &&
      ("position" in el || ("start" in el && "end" in el));
    if (byBody || "position" in el ? !reachesPlanBox(model, el, crop) : !planPointsOf(el).some(inCrop)) continue;
    // Floors and ceilings draw whole and hide what is under or over them.
    const solid = viewSolid3d(model, el, ownFloor(model, el, floor), standing, detailFor(model, view, el, display));
    if (!solid || (byBody && !solidInPlanBox(solid, crop))) continue;
    projected.push(projectShown(display, solid, (s) => projectSolid(s, lowered)));
    display.note(el);
    tones.set(el.id, projectedTone(model, view, el, solid.role, shown.halftone));
    if (shown.dashed) dashed.add(el.id);
  }
  drawProjected(p, projected, tones, display, lowered, [], dashed);
}

/**
 * A partition identifies the storey an element is filed under. Its floor
 * cannot bound the body of a tall wall, a buried pipe or a suspended slab.
 * Respect an explicit level filter and reject distant elements in plan,
 * leaving height to the solid clip in `solidKeptIn3d`.
 */
function camera3dCandidate(model: ModelState, view: ViewElement, bounds: ReturnType<typeof boxAabb>): (el: BimElement) => boolean {
  const levels = viewLevelNames(model, view.props?.level, view.props?.levelElevationMm);
  // A missing plan footprint says nothing about a pack's 3D body.
  const near = nearWindow(model, bounds);
  return (el) => {
    const partition = partitionOf(el);
    return partition.zone !== DOCUMENT_ZONE && (!levels || levels.has(partition.level)) && near(el);
  };
}

/**
 * An element's solid and what of it a 3D crop box keeps, or null when it has
 * no body or none of it is inside the box. Each element stands on its own
 * level's floor, resolved the way the fit (`elementsAabb`) resolves it. A
 * partition can hold elements measured from different levels (a run filed
 * under the storey it sits in, with heights from the level below), so the
 * partition's name is not a key for the floor. Floor slabs and ceilings are
 * solids here too (`viewSolid3d`), so they draw and hide what is behind them.
 */
function solidKeptIn3d(model: ModelState, el: BimElement, projector: Projector, planes: ReturnType<typeof boxKeepPlanes>, standing: PhaseStanding, detail?: DetailLevel, display?: Display): { solid: ElementSolid; proj: ProjectedSolid } | null {
  const solid = viewSolid3d(model, el, elementFloorMm(model, el), standing, detail);
  if (!solid) return null;
  const project = (s: ElementSolid) => projectSolidInBox(s, projector, planes);
  const proj = display ? projectShown(display, solid, project) : project(solid);
  return proj.faces.length === 0 && proj.edges.length === 0 && proj.centerline.length === 0 ? null : { solid, proj };
}

/**
 * Whether a saved 3D view draws an element: on a level the view shows, not
 * hidden or filtered out, and some of its body inside the crop box. The same
 * tests `drawCamera3d` makes, for a check that asks about a few elements
 * (`annotation-lost-anchor`) without drawing the view.
 */
export function view3dShows(model: ModelState, view: ViewElement): (el: BimElement) => boolean {
  const camera = view.props?.camera3d;
  if (view.viewType !== "three_d" || !camera) return () => false;
  const own = viewCropBox3d(model, view);
  const box = view.props?.cropView !== false && own ? own : boxOverRect(viewCropAndWindow(model, view).crop, own);
  const planes = boxKeepPlanes(box);
  const candidate = camera3dCandidate(model, view, boxAabb(box));
  const projector = cameraProjector(camera);
  const drawnAs = viewElementDisplay(model, displayContextOf(view), view);
  const standing = organizationStanding(model, view);
  const display = displayOf(model, view);
  return ({ id }) => {
    const el = model.elements[id];
    return !!el && candidate(el) && drawnAs(el).visible
      && solidKeptIn3d(model, el, projector, planes, standing, detailFor(model, view, el, display)) !== null;
  };
}

/**
 * Whether the box a 3D view crops to keeps any of an element, by the solid the
 * view prints (`solidKeptIn3d`). Null when the view doesn't crop, so it keeps
 * all of them. A view with only a plan crop keeps every height of it. What has
 * no solid (a room) is kept where its outline and its storey reach the box.
 */
export function view3dKeeps(model: ModelState, view: ViewElement): ((el: BimElement) => boolean) | null {
  if (view.viewType !== "three_d" || view.props?.cropView === false) return null;
  const own = view.props?.cropBox3d;
  const box = own ?? boxAtEveryHeight({ min: view.cropMin, max: view.cropMax });
  const planes = boxKeepPlanes(box);
  const { min, max } = boxAabb(box);
  const inPlan: PlanBox = { minX: min.x, minY: min.y, maxX: max.x, maxY: max.y };
  const reach = withRejectMargin(inPlan);
  const projector = cameraProjector(view.props?.camera3d ?? defaultCamera(box));
  const standing = organizationStanding(model, view);
  return (el) => {
    if (reachesPlanBox(model, el, reach) === false) return false;
    const at = planPointsOf(el);
    if (!own && at.some((q) => planBoxesMeet(planBoxOf([q]), inPlan))) return true;
    const floor = elementFloorMm(model, el);
    if (viewSolid3d(model, el, floor, standing)) return solidKeptIn3d(model, el, projector, planes, standing) !== null;
    if (own && (floor > max.z || floor + STOREY_REACH_MM < min.z)) return false;
    const outline = el.kind === "space" ? spaceOutlines(model.elements, el).flat() : at;
    return outline.length === 0 || planBoxesMeet(planBoxOf(outline), inPlan);
  };
}

/** The elements a saved 3D view draws (`view3dShows`), in the model's order. */
export function view3dShownElements(model: ModelState, view: ViewElement): BimElement[] {
  if (view.viewType !== "three_d" || !view.props?.camera3d) return [];
  return readonlyElementValues(model.elements).filter(view3dShows(model, view));
}

/**
 * A saved 3D view as it prints: parallel projection from its camera (a
 * perspective camera prints orthographic from the same direction), everything
 * clipped to its 3D crop box with the cuts capped, then the view's visual
 * style and hidden lines. With crop off it shows the content's plan extent at
 * the box's heights. Each element stands on its own level's floor.
 */
function drawCamera3d(model: ModelState, view: ViewElement, p: Painter, display: Display, linked3d: readonly LinkedSurfaceSource[] = []): ReadonlyMap<string, ElementSolid> {
  const drawn = new Map<string, ElementSolid>();
  const camera = view.props?.camera3d;
  if (!camera) return drawn;
  const own = viewCropBox3d(model, view);
  const box = view.props?.cropView !== false && own ? own : boxOverRect(p.crop, own);
  const planes = boxKeepPlanes(box);
  const bounds = boxAabb(box);
  const candidate = camera3dCandidate(model, view, bounds);
  const projector = atDrawingScale(cameraProjector(camera), p.scale, display.detail);
  const projected: ProjectedSolid[] = [];
  const tones = new Map<string, Tone>();
  const dashed = new Set<string>();
  const shownAs = organizationDisplay(model, view);
  const standing = organizationStanding(model, view);
  for (const el of readonlyElementValues(model.elements)) {
    if (!candidate(el) || hidden(model, view, el)) continue;
    const shown = shownAs(el);
    if (!shown.visible) continue;
    const kept = solidKeptIn3d(model, el, projector, planes, standing, detailFor(model, view, el, display), display);
    if (!kept) continue;
    const { solid, proj } = kept;
    projected.push(proj);
    drawn.set(el.id, solid);
    display.note(el);
    tones.set(el.id, projectedTone(model, view, el, solid.role, shown.halftone));
    if (shown.dashed) dashed.add(el.id);
  }
  const context: ProjectedSolid[] = [];
  // Any body of ours counts, drawn in this view or not: a view that hides ours must not bring its linked copy back.
  // Only for copies that reach this picture, so a small view doesn't build the body of everything converted.
  const replaced = (copies: ReadonlySet<string>) => replacedGlobalIds(model, (el) => {
    const tie = importSourceOf(el);
    if (!tie || !(copies.has(tie.globalId) || tie.partGlobalIds.some((id) => copies.has(id)))) return false;
    return hasSolidBody(drawn.get(el.id)) || hasSolidBody(viewSolid3d(model, el, elementFloorMm(model, el)));
  });
  for (const solid of linkedContextSolids(linked3d, view, bounds, replaced)) {
    const proj = projectSolidInBox(solid, projector, planes);
    if (proj.faces.length > 0 || proj.edges.length > 0) context.push(proj);
  }
  drawProjected(p, projected, tones, display, projector, [], dashed, false, undefined, context);
  return drawn;
}

/** Masked dimensions paint last in both flat and locked 3D views. Preserve the order within each group. */
function draftingOrder(items: readonly DrawingItem[]): readonly DrawingItem[] {
  const masked = items.filter((item) => item.dim?.mask);
  return masked.length ? [...items.filter((item) => !item.dim?.mask), ...masked] : items;
}

/**
 * A saved 3D view's own notes, tags and dimensions, over its model
 * (`annotation/view3d-anchors.ts`). Their text sits where it was placed in
 * the camera's picture; what they point at is found in the model each time,
 * through the same camera the model was just drawn with. One whose element is
 * gone or not drawn here, or a dimension that no longer reads true, is left
 * off (the `annotation-lost-anchor` check reports it). Text placed outside
 * the view's window is left off, and lines are cut at the window with the
 * model's own.
 */
function drawView3dAnnotations(p: Painter, model: ModelState, view: ViewElement, drawn: ReadonlyMap<string, ElementSolid>): void {
  const items = documentIndex(model).itemsByOwner.get(view.id) ?? [];
  if (items.length === 0) return;
  const ctx: AnnotationDrawContext = { model, view, toPaper: p.toPaper, scale: p.scale, prims: p.prims };
  const solids = (el: BimElement) => drawn.get(el.id) ?? null;
  const cropped = view.props?.cropView !== false;
  const units = unitSystemOf(model);
  const alignColumns = noteAlignGroupColumns(items, view.id, units);
  for (const item of draftingOrder(items)) {
    const head = item.points[0];
    if (!head) continue;
    if (!categoryLook(view, draftingCategoryId(categoryOf(item))).visible) continue;
    if (item.shape === "tag" && (explicitTagsHidden(view) || hiddenById(view.props, item.id))) continue;
    if (annotation3dState(model, view, item, (el) => drawn.has(el.id), solids).state !== "ok") continue;
    drawing(p, { item: item.shape });
    if (item.shape === "dimension" && item.dim?.anchors3d) {
      const { points } = dimensionPoints(model, view, item);
      const [a, b] = points;
      if (!a || !b || (cropped && !inside(p, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }))) continue;
      drawViewDimension(ctx, item);
    } else if (item.shape === "tag" && item.tag) {
      if (cropped && !inside(p, head)) continue;
      drawTag(ctx, item);
    } else if (item.shape === "text") {
      if (cropped && !inside(p, head)) continue;
      const drawnNote = noteDrawing(noteIn3dView(model, view, item, solids), p.toPaper, undefined, units, undefined, undefined, false, noteAlignColumnFor(item, alignColumns));
      if (!drawnNote) continue;
      p.blocks.push(drawnNote.block);
      for (const pr of drawnNote.primitives) p.prims.push(pr);
    }
  }
  drawing(p);
}

/** The mark a working view draws at a note leader whose reference no longer resolves: a red ring with a cross, at the last place it pointed. */
export const UNRESOLVED_LEADER_COLOR = "#d32f2f";
function unresolvedLeaderMark(at: Vec2, noteId: string): Primitive[] {
  const r = 2.2;
  const style = { pen: "medium" as const, color: UNRESOLVED_LEADER_COLOR, noteId };
  return [
    { kind: "circle", at, r, ...style },
    { kind: "line", a: { x: at.x - r * 0.7, y: at.y - r * 0.7 }, b: { x: at.x + r * 0.7, y: at.y + r * 0.7 }, ...style },
    { kind: "line", a: { x: at.x - r * 0.7, y: at.y + r * 0.7 }, b: { x: at.x + r * 0.7, y: at.y - r * 0.7 }, ...style },
  ];
}

// ── Detail views (drawing-only) ──────────────────────────────────────────────

/**
 * The elements a plan draws, for its placed tags: a tag on an element the plan doesn't draw (another discipline's run
 * left out, a category the view hides, a member outside its view range, work on a level it doesn't reach) is not drawn
 * either, the way an element's own labels leave with it. Elements are drawn or not by `visibleViewLevelElements`, which
 * is asked about the tagged ones only: it shapes a part to learn its height, and a level can hold thousands of others.
 */
function tagHostsDrawn(model: ModelState, view: ViewElement, items: readonly DrawingItem[]): ReadonlySet<string> {
  const tagged = new Set(items.flatMap((item) => (item.shape === "tag" && item.tag ? [item.tag.elementId] : [])));
  return new Set(tagged.size > 0 ? visibleViewLevelElements(model, view, tagged).map((e) => e.id) : []);
}

/** Explicit annotation uses its own margin at the plan's scale, independent of the host's footprint. */
export function planTagAnnotationFilter(model: ModelState, view: ViewElement): (item: DrawingItem) => boolean {
  return placedTagFilter(model, view, planProbePainter(model, view));
}

type StyledPass = "fill" | "body" | "outline" | "annotation";

/** The styled items of a detail, by item id, or null when none names a style that resolves (the detail then draws as it always did). */
function styledItemPlans(model: ModelState, view: ViewElement, items: readonly DrawingItem[]): Map<string, StyledItemPlan> | null {
  let plans: Map<string, StyledItemPlan> | null = null;
  for (const item of items) {
    if (item.styleRef === undefined) continue;
    const resolved = resolveGraphicStyle(model, view, item.id, { styleRef: item.styleRef });
    const plan = resolved ? styledItemPlan(item, resolved.style) : null;
    if (plan) (plans ??= new Map()).set(item.id, plan);
  }
  return plans;
}

/** Notes with automatically routed leaders drawn so far in the current `drawItemsInModel` pass. */
interface PendingRoute {
  readonly item: DrawingItem;
  readonly block: TextBlock;
  /** Where the note's leader primitives sit in the painter, and how many. */
  readonly start: number;
  readonly count: number;
  halftone: boolean;
}
let pendingRoutes: PendingRoute[] | null = null;

/** Leaders the view routes: the automatic ones, and on a profiled view any with no elbow placed, which would draw straight. */
const routesLeader = (l: { readonly route?: string; readonly elbow?: unknown }, profile: unknown): boolean => l.route === "auto" || (profile !== null && l.elbow === undefined);

function drawItemsInModel(p: Painter, items: readonly DrawingItem[], model: ModelState, view: ViewElement, hostsDrawn: ReadonlySet<string> | null = null): void {
  const outerRoutes = pendingRoutes;
  const routes: PendingRoute[] = [];
  pendingRoutes = routes;
  const alignColumns = noteAlignGroupColumns(items, view.id, unitSystemOf(model));
  try {
    drawItemsInModelBody(p, items, model, view, hostsDrawn, alignColumns);
  } finally {
    pendingRoutes = outerRoutes;
  }
  if (routes.length > 0) routeViewLeaders(p, model, view, routes, alignColumns);
}

/**
 * Phase 5B-3: route the view's automatic leaders once everything else in it is drawn, so each sees the notes, leaders,
 * dimensions and linework around it. Notes go in id order and each routed leader becomes an obstacle for the next, so the
 * result does not depend on drawing order. Only the leader primitives of those notes are replaced; nothing else moves.
 */
function routeViewLeaders(p: Painter, model: ModelState, view: ViewElement, routes: PendingRoute[], alignColumns?: ReadonlyMap<string, number>): void {
  const profile = graphicsProfileOf(model, view);
  const skip = new Set<number>();
  for (const r of routes) for (let i = r.start; i < r.start + r.count; i++) skip.add(i);
  const shapes = new Map<string, string>();
  const ownerShape = (id: string): string | null => {
    if (!shapes.has(id)) {
      const el = model.elements[id];
      shapes.set(id, el?.kind === "drawing_item" ? el.shape : "");
    }
    return shapes.get(id) || null;
  };
  // A note can have leaders of both kinds. The ones placed by hand stay where they are drawn, so they are in the way like any other.
  const placed = routes.flatMap((r) => {
    const byHand = leadersOf(r.item.note).filter((l) => !routesLeader(l, profile));
    if (!r.item.note || byHand.length === 0) return [];
    const { leader: _leader, ...note } = r.item.note;
    return noteDrawing({ ...r.item, note: { ...note, leaders: byHand } }, p.toPaper, undefined, unitSystemOf(model), undefined, profile?.symbols, profile !== null, noteAlignColumnFor(r.item, alignColumns))?.primitives ?? [];
  });
  const obstacles = obstaclesFromScene([...p.prims, ...placed], p.blocks, ownerShape, (i) => skip.has(i));
  const replaced = new Map<PendingRoute, Primitive[]>();
  for (const r of [...routes].sort((a, b) => (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0))) {
    const paths = new Map<number, readonly Vec2[]>();
    for (const [i, l] of leadersOf(r.item.note).entries()) {
      const tip = p.toPaper(l.to);
      if (!routesLeader(l, profile)) continue;
      // A profiled view's leaders turn: a level landing off the words, then an angled leg.
      const route = routeLeader(r.block, tip, obstacles, undefined, profile !== null);
      paths.set(i, route.path);
      for (let k = 1; k < route.path.length; k++) obstacles.addSegment({ seg: { a: route.path[k - 1] as Vec2, b: route.path[k] as Vec2 }, kind: "leader", owner: r.item.id });
      reportLeaderRoute({ ...route, viewId: view.id, itemId: r.item.id, leader: i, tip: { x: Math.round(tip.x * 1000) / 1000, y: Math.round(tip.y * 1000) / 1000 } });
    }
    const drawn = noteDrawing(r.item, p.toPaper, undefined, unitSystemOf(model), paths, profile?.symbols, profile !== null, noteAlignColumnFor(r.item, alignColumns));
    if (!drawn) continue;
    replaced.set(r, drawn.primitives.map((prim) => {
      const sized = profile ? profiledPrimitive(model, profile, r.item, prim) : prim;
      return r.halftone && !(sized.kind === "fill" && sized.grey >= 0.99) ? halftoned(sized) : sized;
    }));
  }
  for (const r of [...routes].sort((a, b) => b.start - a.start)) {
    const next = replaced.get(r);
    if (!next) continue;
    const wasUnclipped = r.count > 0 && p.unclipped?.has(p.prims[r.start] as Primitive) === true;
    // Replacing the routed lines bypasses tracedList.push. Keep the same annotation source for CAD.
    if (p.trace) addSource(next, 0, { item: r.item.shape });
    p.prims.splice(r.start, r.count, ...next);
    if (wasUnclipped) for (const prim of next) p.unclipped?.add(prim);
  }
}

function drawItemsInModelBody(p: Painter, items: readonly DrawingItem[], model: ModelState, view: ViewElement, hostsDrawn: ReadonlySet<string> | null, alignColumns?: ReadonlyMap<string, number>): void {
  const ctx: AnnotationDrawContext = { model, view, toPaper: p.toPaper, scale: p.scale, prims: p.prims, runLayout: p.runLayout, codeCenters: p.codeCenters };
  // Detailing linework clips to the view's window on paper, like the model's own.
  const window = boxAround(boxCorners(p).map(p.toPaper));
  const tagPrints = placedTagFilter(model, view, p);
  const profile = graphicsProfileOf(model, view);
  const contacts = profile?.materials?.earth && items.some((i) => i.fill?.pattern === "earth") ? earthContacts(items.filter((i) => draftingItemShown(view, i)), p.toPaper) : undefined;
  const cuts = breakCuts(items.filter((i) => draftingItemShown(view, i)), p.toPaper);
  const aboveCut = hostsDrawn ? planCutLeavesOut(model, view) : null;
  // A tag on an element hidden by id, or left out by the view's Show only, still takes the tone the view gives its category.
  const shown = view.props?.hiddenElementIds?.length || view.props?.showOnlyDisciplines ? { ...view, props: { ...view.props, hiddenElementIds: [], showOnlyDisciplines: undefined } } : view;
  // Scripted details only: items that name a graphic style draw through the same item painter with the style's pens,
  // fill and pattern laid under the item's own choices. A detail with none draws in authored order, as always.
  const plans = view.viewType === "detail" ? styledItemPlans(model, view, items) : null;
  const passes: ReadonlyArray<StyledPass | null> = plans ? ["fill", "body", "outline", "annotation"] : [null];
  for (const pass of passes) for (const item of draftingOrder(items)) {
    const [a, b] = item.points;
    if (!a) continue;
    const plan = plans?.get(item.id);
    let drawn = item;
    if (pass !== null) {
      if (plan) {
        const part = pass === "fill" ? plan.fill : pass === "body" ? plan.line : pass === "outline" ? plan.outline : undefined;
        if (!part) continue;
        drawn = part;
      } else if (pass === "fill" || pass === "outline" || isAnnotationShape(item.shape) !== (pass === "annotation")) continue;
    }
    // An item hidden by its own id is off this view, whatever its shape.
    if (hiddenById(view.props, item.id)) continue;
    if (item.shape === "component" && !draftingItemShown(view, item)) continue;
    const look = categoryLook(view, draftingCategoryId(categoryOf(item)));
    if (!look.visible) continue;
    // A tag on a beam, column or component that this plan doesn't draw, or on a roof above its cut, stays off it. Other hosts (rooms, spaces, runs) and tags with no element keep their old drawing.
    if (hostsDrawn && item.shape === "tag" && item.tag) {
      const tagged = model.elements[item.tag.elementId];
      if (!planTagDrawn(tagged, hostsDrawn, aboveCut)) continue;
    }
    if (item.shape === "tag" && !tagPrints(item)) continue;
    const from = p.prims.length;
    drawing(p, { item: item.shape });
    drawItemInModel(p, drawn, a, b, ctx, window, model, profile, contacts, noteAlignColumnFor(drawn, alignColumns));
    drawing(p);
    const stopped = cutsOfItem(cuts, item, p.prims.slice(from));
    if (stopped.length > 0) replaceFrom(p, from, stopped.reduce((all, cut) => all.flatMap((prim) => cutPrimitive(cut, prim)), p.prims.slice(from)));
    // The stored item decides the width, not the plan a style drew it through.
    if (profile) {
      for (let i = from; i < p.prims.length; i++) {
        const prim = p.prims[i];
        if (prim) p.prims[i] = keepUnclipped(p, prim, profiledPrimitive(model, profile, item, prim));
      }
    }
    let makeHalftone = look.halftone === true || halftoneById(view.props, item.id);
    // Preserve host-category / discipline halftone when a room/space or underlay element is tagged (so moving a halftoned room label stays halftoned).
    if (fullInkById(view.props, item.id)) makeHalftone = false;
    else if (!makeHalftone && item.shape === "tag" && item.tag) {
      const host = model.elements[item.tag.elementId];
      if (host) {
        if (host.kind === "space" || host.kind === "room") {
          const roomLook = categoryLook(view, "rooms");
          if (!fullInkById(view.props, host.id) && (roomLook.halftone === true || disciplineTone(model.elements, view, host) === "halftone")) makeHalftone = true;
        } else if (toneFor(model, shown, host) === "halftone") {
          makeHalftone = true;
        }
      }
    }
    if (makeHalftone && item.shape === "text") {
      const pending = pendingRoutes?.[pendingRoutes.length - 1];
      if (pending && pending.item.id === item.id) pending.halftone = true;
    }
    if (!makeHalftone) continue;
    for (let i = from; i < p.prims.length; i++) {
      const prim = p.prims[i];
      if (prim && !(prim.kind === "fill" && prim.grey >= 0.99)) {
        const wasUnclipped = p.unclipped?.has(prim) === true;
        const next = halftoned(prim);
        p.prims[i] = next;
        if (wasUnclipped) p.unclipped?.add(next);
      }
    }
  }
}

/** Associate all parts of the dimension with its drawing item and return the first appended index. */
function drawViewDimension(ctx: AnnotationDrawContext, item: DrawingItem): number {
  const startIdx = ctx.prims.length;
  drawDimension(ctx, item);
  for (const [i, prim] of ctx.prims.slice(startIdx).entries()) {
    ctx.prims[startIdx + i] = prim.kind === "text" && prim.mask
      ? { ...prim, noteId: item.id, aboveNotes: true }
      : { ...prim, noteId: item.id };
  }
  return startIdx;
}

/** Mark primitives appended since `from` as annotation primitives exempt from the model crop clip path. */
function markAnnotationUnclipped(p: Painter, from: number): void {
  if (!p.unclipped) return;
  for (let i = from; i < p.prims.length; i++) {
    const prim = p.prims[i];
    if (prim) p.unclipped.add(prim);
  }
}

/** A drafting item's primitives in a halftoned category. */
function halftoned(prim: Primitive): Primitive {
  return prim.kind === "line" || prim.kind === "circle" || prim.kind === "fill" || prim.kind === "text" ? { ...prim, tone: "halftone" } : prim;
}

/** A replaced annotation primitive stays exempt from the model crop. */
function keepUnclipped(p: Painter, before: Primitive, after: Primitive): Primitive {
  if (before !== after && p.unclipped?.has(before)) p.unclipped.add(after);
  return after;
}

/** The drawn lines and solid shapes of a view's items, on paper: what its earth regions can touch. */
function earthContacts(items: readonly DrawingItem[], toPaper: (p: Vec2) => Vec2): EarthContacts {
  const lines: Array<[Vec2, Vec2]> = [];
  const solids: Vec2[][] = [];
  for (const item of items) {
    if (!BREAKABLE_SHAPES.has(item.shape) || item.fill?.pattern === "earth" || item.fill?.masking) continue;
    // Centre, hidden and other broken lines are not faces the ground bears on.
    if (item.shape !== "region" && item.lineStyle?.pattern && item.lineStyle.pattern !== "solid") continue;
    const path = (itemPath(item) ?? item.points).map(toPaper);
    for (let i = 1; i < path.length; i++) lines.push([path[i - 1] as Vec2, path[i] as Vec2]);
    if (item.shape === "region") solids.push(path.slice(0, -1));
  }
  return { lines, solids };
}

/** Puts `next` in place of everything drawn from `from`, keeping what was exempt from the model crop. */
function replaceFrom(p: Painter, from: number, next: readonly Primitive[]): void {
  const exempt = p.unclipped !== undefined && p.prims.slice(from).some((prim) => p.unclipped?.has(prim));
  p.prims.splice(from, p.prims.length - from, ...next);
  if (exempt) for (const prim of next) p.unclipped?.add(prim);
}

function drawItemInModel(p: Painter, item: DrawingItem, a: Vec2, b: Vec2 | undefined, ctx: AnnotationDrawContext, window: { min: Vec2; max: Vec2 }, model: ModelState, profile: GraphicsProfile | null = null, contacts?: EarthContacts, alignColumnMm?: number): void {
  const drawnDetail: Primitive[] = [];
  if (drawDetailItem({ unitSystem: unitSystemOf(model), toPaper: p.toPaper, scale: p.scale, prims: drawnDetail, ...(profile ? { patternMm: profile.patternMm, materials: profile.materials, ...(contacts ? { contacts } : {}) } : {}) }, item)) {
    if (item.shape !== "region") inkDrawingLines(drawnDetail, 0, item.lineStyle);
    for (const prim of drawnDetail) {
      if (prim.kind === "line") {
        const clipped = clipSegment(prim.a, prim.b, window.min, window.max);
        if (clipped) p.prims.push({ ...prim, a: clipped[0], b: clipped[1] });
      } else if (prim.kind === "fill") {
        const clipped = clipPolyToWindow(prim.points, window.min, window.max);
        if (clipped.length >= 3) p.prims.push({ ...prim, points: clipped });
      } else if (prim.kind === "circle") {
        if (prim.at.x + prim.r >= window.min.x && prim.at.x - prim.r <= window.max.x && prim.at.y + prim.r >= window.min.y && prim.at.y - prim.r <= window.max.y) {
          p.prims.push(prim);
        }
      } else if (prim.kind === "rect") {
        if (prim.at.x + prim.size.x >= window.min.x && prim.at.x <= window.max.x && prim.at.y + prim.size.y >= window.min.y && prim.at.y <= window.max.y) {
          p.prims.push(prim);
        }
      } else if (prim.kind === "text") {
        if (prim.at.x >= window.min.x && prim.at.x <= window.max.x && prim.at.y >= window.min.y && prim.at.y <= window.max.y) {
          p.prims.push(prim);
        }
      } else {
        p.prims.push(prim);
      }
    }
    return;
  }
  if (item.shape === "dimension" && item.dim) {
    const startIdx = drawViewDimension(ctx, item);
    markAnnotationUnclipped(p, startIdx);
    return;
  }
  const annotCrop = ctx.view?.props?.annotationCrop;
  const cropEnabled = ctx.view?.props?.cropView !== false;
  switch (item.shape) {
    case "text": {
      // Plans and sections print a note whole when any of its words are inside the annotation crop window. Its box is
      // only where the words may wrap: a wide one run past the crop used to take the whole note off the sheet unsaid.
      // When annotationCrop is explicitly false, explicit annotations are not cropped by noteMin/noteMax.
      // Detail views keep notes whose box or leader target intersects the view window so callouts beside tight geometry crops never vanish on exit.
      const ring = boxCorners({ min: p.noteMin, max: p.noteMax }).map(p.toPaper);
      const { min: lo, max: hi } = boxAround(ring);
      // On a plan turned off square the window is a turned rectangle on paper, not the box around it.
      const inBox = (pt: Vec2) => pt.x >= lo.x - 1e-6 && pt.x <= hi.x + 1e-6 && pt.y >= lo.y - 1e-6 && pt.y <= hi.y + 1e-6 && (pageIsSquare(p.page) || pointInPolygon(pt, ring, 1e-6));
      // A leader that follows something ends where it resolves now; one that can't says so in the working view.
      const followed = noteIn2dView(model, ctx.view ?? null, item);
      const fits =
        !cropEnabled || annotCrop === false
          ? () => true
          : ctx.view?.viewType === "detail"
            ? (corners: readonly Vec2[]) => {
                let minX = Infinity;
                let minY = Infinity;
                let maxX = -Infinity;
                let maxY = -Infinity;
                for (const c of corners) {
                  if (c.x < minX) minX = c.x;
                  if (c.y < minY) minY = c.y;
                  if (c.x > maxX) maxX = c.x;
                  if (c.y > maxY) maxY = c.y;
                }
                if (maxX >= lo.x - 1e-6 && minX <= hi.x + 1e-6 && maxY >= lo.y - 1e-6 && minY <= hi.y + 1e-6) return true;
                const leaders = [...(followed.note?.leader ? [followed.note.leader] : []), ...(followed.note?.leaders ?? [])];
                return leaders.some((l) => inBox(p.toPaper(l.to)) || (l.elbow !== undefined && inBox(p.toPaper(l.elbow))));
              }
            : (_corners: readonly Vec2[], block: TextBlock) => noteWordsIn(block, ring);
      const startIdx = p.prims.length;
      const drawn = noteDrawing(followed, p.toPaper, fits, unitSystemOf(model), undefined, profile?.symbols, Boolean(profile), alignColumnMm);
      if (!drawn) break;
      p.blocks.push(drawn.block);
      for (const pr of drawn.primitives) p.prims.push(pr);
      // Leaders routed when drawn are drawn straight for now and replaced once the whole view is drawn (`routeViewLeaders`).
      if (pendingRoutes && leadersOf(followed.note).some((l) => routesLeader(l, ctx.view ? graphicsProfileOf(model, ctx.view) : null))) pendingRoutes.push({ item: followed, block: drawn.block, start: startIdx, count: drawn.primitives.length, halftone: false });
      if (followed !== item) for (const problem of noteReferenceProblems(model, ctx.view ?? null, item)) p.prims.push(...unresolvedLeaderMark(p.toPaper(problem.fallback), item.id));
      markAnnotationUnclipped(p, startIdx);
      break;
    }
    case "line":
    case "rect": {
      if (!b) break;
      const from = p.prims.length;
      const { weight = "medium", tone = "ink", pattern } = item.lineStyle ?? {};
      const dash = pattern ? PATTERN_DASH[pattern] : undefined;
      if (item.shape === "line") lineIn(p, a, b, weight, tone, dash);
      else polygonIn(p, [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }], weight, tone, dash);
      inkDrawingLines(p.prims, from, item.lineStyle);
      break;
    }
    case "dimension":
      if (b) {
        const startIdx = p.prims.length;
        drawLinearDimension(p, a, b, 300, "ink", unitSystemOf(model));
        markAnnotationUnclipped(p, startIdx);
      }
      break;
    case "cloud":
      if (b) {
        for (const seg of revisionCloud(p.toPaper(a), p.toPaper(b))) {
          const clipped = clipSegment(seg[0], seg[1], window.min, window.max);
          if (clipped) p.prims.push({ kind: "line", a: clipped[0], b: clipped[1], pen: "medium" });
        }
      }
      break;
    case "tag": {
      const startIdx = p.prims.length;
      drawTag(ctx, item);
      markAnnotationUnclipped(p, startIdx);
      break;
    }
    case "callout": {
      const startIdx = p.prims.length;
      drawCallout(model, item, p.toPaper, p.prims);
      markAnnotationUnclipped(p, startIdx);
      break;
    }
  }
}

// ── Viewports and sheets ─────────────────────────────────────────────────────

/** True when a paper-space primitive extends outside `region`'s rectangular bounds (so hard SVG/PDF clipping is needed). */
function primitiveExceedsRegion(prim: Primitive, region: SheetClipRegion): boolean {
  const eps = 0.05;
  const x0 = region.min.x - eps;
  const y0 = region.min.y - eps;
  const x1 = region.max.x + eps;
  const y1 = region.max.y + eps;
  const outPt = (q: Vec2): boolean => q.x < x0 || q.x > x1 || q.y < y0 || q.y > y1;
  switch (prim.kind) {
    case "line":
      return outPt(prim.a) || outPt(prim.b);
    case "circle":
      return prim.at.x - prim.r < x0 || prim.at.x + prim.r > x1 || prim.at.y - prim.r < y0 || prim.at.y + prim.r > y1;
    case "fill":
    case "stroke":
      return prim.points.some(outPt);
    case "rect":
      return prim.at.x < x0 || prim.at.x + prim.size.x > x1 || prim.at.y < y0 || prim.at.y + prim.size.y > y1;
    case "text":
      return false;
  }
}

/**
 * Draw one view into a frame on paper. Linked-model backgrounds (a plan cut
 * or a section cut of the linked IFC, in the view's drawing frame) print
 * first, screened unless the view turns halftone off; then fills and poche;
 * then the view's linework and annotations.
 */
function modelClipRegionFor(p: Pick<Painter, "min" | "max" | "toPaper" | "clipPoly">, frame: ViewFrame): SheetClipRegion {
  if (p.clipPoly && p.clipPoly.length >= 3) {
    const polygon = p.clipPoly.map(p.toPaper);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const q of polygon) {
      if (q.x < minX) minX = q.x;
      if (q.y < minY) minY = q.y;
      if (q.x > maxX) maxX = q.x;
      if (q.y > maxY) maxY = q.y;
    }
    return { min: { x: minX, y: minY }, max: { x: maxX, y: maxY }, polygon };
  }
  if (frame.rotationDeg) {
    const corners = [p.min, { x: p.max.x, y: p.min.y }, p.max, { x: p.min.x, y: p.max.y }].map(p.toPaper);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const q of corners) {
      if (q.x < minX) minX = q.x;
      if (q.y < minY) minY = q.y;
      if (q.x > maxX) maxX = q.x;
      if (q.y > maxY) maxY = q.y;
    }
    return { min: { x: minX, y: minY }, max: { x: maxX, y: maxY }, polygon: corners };
  }
  const c0 = p.toPaper(p.min);
  const c1 = p.toPaper(p.max);
  return {
    min: { x: Math.min(c0.x, c1.x), y: Math.min(c0.y, c1.y) },
    max: { x: Math.max(c0.x, c1.x), y: Math.max(c0.y, c1.y) },
  };
}

/** What drawing a view found out about it. */
export interface DrawnView {
  readonly [modelFills]?: readonly Primitive[];
  /** Too many of its faces cross to put them in order, so a farther surface may cover a nearer one. */
  readonly facesUnordered: boolean;
}

export function drawView(
  prims: Primitive[],
  tags: TagPlacement[],
  model: ModelState,
  rawView: ViewElement,
  frame: ViewFrame,
  backgrounds: readonly SheetReference[] = [],
  blocks: TextBlock[] = [],
  clipRegions?: Record<string, SheetClipRegion>,
  linked3d: readonly LinkedSurfaceSource[] = [],
  images?: SheetImage[],
  unresolvedMarks?: UnresolvedPartMark[],
  noHiddenLines = false,
  traceSources = false,
  missingPlanParts?: string[],
): DrawnView {
  const view = resolveViewElement(model.elements, rawView);
  // A print carries the linked elements its dimensions name: they resolve from those, not only the page's loaded links.
  return withLinkedReferenceModels(linkedAnchorModelsOf(backgrounds), () => drawViewBody(prims, tags, model, view, frame, backgrounds, blocks, clipRegions, linked3d, images, unresolvedMarks, noHiddenLines, traceSources, missingPlanParts));
}

/** Paper mm the site imagery credit line sits in from the crop's lower-left corner. */
const SITE_IMAGERY_CREDIT_INSET_MM = 1.5;
/** Default screening of a plan's site aerial (`ViewSiteImagery.opacityPct`). */
const SITE_IMAGERY_DEFAULT_OPACITY_PCT = 60;

function imageMimeOf(uri: string): SheetImage["mime"] {
  const mime = /^data:(image\/[a-z+]+)[;,]/i.exec(uri)?.[1];
  if (mime !== undefined) return mime.toLowerCase() === "image/png" ? "image/png" : "image/jpeg";
  return /\.png(?:$|[?#])/i.test(uri) ? "image/png" : "image/jpeg";
}

/**
 * A floor plan that switches on `siteImagery` draws the site's aerial under
 * its linework: placed by the drape's plan corners, turned with the view,
 * cut to the view's crop, screened by its opacity and, as a halftone, greyed.
 * The picture's credit prints at the crop's lower-left, as a site plan's does.
 */
function drawSiteImagery(model: ModelState, view: ViewElement, p: Painter, frame: ViewFrame, images: SheetImage[]): void {
  const shown = view.props?.siteImagery;
  if (!shown?.show) return;
  const drape = siteOf(model).visualContext?.imageryDrape;
  if (!drape) return;
  const b = drape.boundsMm;
  if (!(b.maxX > b.minX && b.maxY > b.minY)) return;
  const corners = siteImageryCorners(drape);
  const tl = p.toPaper(corners.tl);
  const tr = p.toPaper(corners.tr);
  const bl = p.toPaper(corners.bl);
  const br = p.toPaper(corners.br);
  const region = modelClipRegionFor(p, frame);
  const clip = region.polygon ?? [region.min, { x: region.max.x, y: region.min.y }, region.max, { x: region.min.x, y: region.max.y }];
  const xs = [tl.x, tr.x, bl.x, br.x];
  const ys = [tl.y, tr.y, bl.y, br.y];
  const at = { x: Math.min(...xs), y: Math.min(...ys) };
  const size = { x: Math.max(...xs) - at.x, y: Math.max(...ys) - at.y };
  // Off the crop entirely: nothing to draw.
  if (at.x > region.max.x || at.y > region.max.y || at.x + size.x < region.min.x || at.y + size.y < region.min.y) return;
  const opacity = Math.max(0.1, Math.min(1, ((shown.opacityPct ?? SITE_IMAGERY_DEFAULT_OPACITY_PCT) / 100) * (drape.opacity ?? 1)));
  const square = Math.abs(tl.y - tr.y) < 1e-6 && Math.abs(tl.x - bl.x) < 1e-6 && tr.x > tl.x && bl.y > tl.y;
  images.push({
    itemId: `site-imagery:${view.id}`,
    fileId: `site-imagery:${view.id}`,
    name: drape.attribution ?? "Site aerial",
    mime: imageMimeOf(drape.uri),
    uri: drape.uri,
    at,
    size,
    ...(square ? {} : { corners: { tl, tr, bl } }),
    clip,
    ...(opacity < 0.999 ? { opacity: Math.round(opacity * 1000) / 1000 } : {}),
    ...(shown.halftone ? { grayscale: true } : {}),
  });
  const credit = [drape.attribution, drape.capturedOn && !drape.attribution?.includes(drape.capturedOn) ? drape.capturedOn : undefined].filter(Boolean).join(", ");
  if (credit) {
    p.prims.push({
      kind: "text",
      at: { x: region.min.x + SITE_IMAGERY_CREDIT_INSET_MM, y: region.max.y - SITE_IMAGERY_CREDIT_INSET_MM },
      text: `Imagery: ${credit}`,
      size: 1.6,
      anchor: "start",
      // Paper-white behind it so the credit reads over a dark photo.
      mask: true,
    });
  }
}

function drawViewBody(
  prims: Primitive[],
  tags: TagPlacement[],
  model: ModelState,
  view: ViewElement,
  frame: ViewFrame,
  backgrounds: readonly SheetReference[],
  blocks: TextBlock[],
  clipRegions?: Record<string, SheetClipRegion>,
  linked3d: readonly LinkedSurfaceSource[] = [],
  images?: SheetImage[],
  unresolvedMarks?: UnresolvedPartMark[],
  noHiddenLines = false,
  traceSources = false,
  missingPlanParts?: string[],
): DrawnView {
  const trace: SourceTrace | undefined = traceSources ? {} : undefined;
  const body: Primitive[] = trace ? tracedList(trace) : [];
  const fills: Primitive[] = trace ? tracedList(trace) : [];
  const planJunctions: Vec2[] = [];
  const unclipped = new Set<Primitive>();
  const p: Painter = { ...painter(body, fills, tags, frame, view, viewCropAndWindow(model, view).crop, blocks, unclipped, trace), noHiddenLines, missingPlanParts };
  const display = displayOf(model, view);
  const shouldClipModel =
    clipRegions !== undefined &&
    view.props?.cropView !== false &&
    (view.viewType === "floor_plan" ||
      view.viewType === "ceiling_plan" ||
      view.viewType === "section" ||
      view.viewType === "elevation" ||
      view.viewType === "three_d" ||
      (view.viewType === "detail" && !view.props?.diagram));
  const clipId = shouldClipModel ? `vp-${Object.keys(clipRegions).length + 1}` : undefined;
  const clipRegion = clipId ? modelClipRegionFor(p, frame) : undefined;
  const refStart = prims.length;
  if (view.viewType === "floor_plan" || view.viewType === "ceiling_plan" || view.viewType === "section" || view.viewType === "elevation") {
    const refs = backgrounds.flatMap((r) => applyReferenceDisplayForView(r, resolveReferenceDisplay(view.props?.references?.[r.plan.id], "drawing", "architecture"), view));
    if (refs.length > 0) drawReferenceLayers(prims, refs, p.min, p.max, p.toPaper);
  }
  const refEnd = prims.length;
  let modelBodyEnd = 0;
  switch (view.viewType) {
    case "floor_plan":
    case "ceiling_plan": {
      if (images && view.viewType === "floor_plan") drawSiteImagery(model, view, p, frame, images);
      const shownParts = new Map<string, PartInstance>();
      const takenPartBoxes = new PartLabelIndex(frame.scale, frame.rotationDeg);
      const firstPartIdx = drawPlan(model, view, p, frame, display, shownParts, takenPartBoxes, planJunctions, undefined, unresolvedMarks);
      drawPlanConnections(model, view, p, display, shownParts, takenPartBoxes, firstPartIdx);
      modelBodyEnd = body.length;
      const { bounds: clipBounds, annotationPad } = planReferenceClip(view, p, frame.scale);
      const marksStart = p.prims.length;
      for (const refView of planReferenceViews(model, view)) {
        if (refView.viewType === "elevation") drawElevationMark(model, refView, p.toPaper, p.prims, clipBounds);
        else drawSectionMark(model, refView, p.toPaper, p.prims, clipBounds);
      }
      if (annotationPad > 0 || view.props?.annotationCrop === false) {
        markAnnotationUnclipped(p, marksStart);
      }
      break;
    }
    case "section":
    case "elevation":
      drawSection(model, view, p, display);
      modelBodyEnd = body.length;
      break;
    case "three_d":
      // A saved 3D view's own notes, tags and dimensions print with it, cut at its window like its model.
      if (view.props?.camera3d) drawView3dAnnotations(p, model, view, drawCamera3d(model, view, p, display, linked3d));
      else drawIso(model, view, p, display);
      modelBodyEnd = body.length;
      break;
    case "detail":
      drawItemsInModel(p, viewContentItems(model, view), model, view);
      modelBodyEnd = body.length;
      break;
    case "schedule":
      {
        const topLeft = { x: frame.center.x - frame.size.x / 2, y: frame.center.y - frame.size.y / 2 };
        if (frame.scheduleViewportId) drawScheduleViewport(body, model, view, frame.scheduleViewportId, topLeft);
        else drawScheduleView(body, model, view.props, topLeft);
      }
      modelBodyEnd = body.length;
      break;
    case "chart":
      for (const prim of chartViewPrimitives(model, view, { x: frame.center.x - frame.size.x / 2, y: frame.center.y - frame.size.y / 2 }, frame.size)) body.push(prim);
      modelBodyEnd = body.length;
      break;
    case "profile":
      if (view.props?.profile) body.push(...drawProfileView({ ...view.props.profile, stationStyle: profileStationStyle(unitSystemOf(model)) }, frame));
      modelBodyEnd = body.length;
      break;
  }
  // Plans, sections and elevations carry their own notes, dimensions and tags, drawn over the model at paper size.
  if (view.viewType === "floor_plan" || view.viewType === "ceiling_plan" || view.viewType === "section" || view.viewType === "elevation") {
    const items = documentIndex(model).itemsByOwner.get(view.id) ?? [];
    if (items.length > 0) drawItemsInModel(p, items, model, view, view.viewType === "floor_plan" || view.viewType === "ceiling_plan" ? tagHostsDrawn(model, view, items) : null);
  }
  if (clipId && clipRegions && clipRegion) {
    let needsClip = Boolean(clipRegion.polygon);
    if (!needsClip) {
      for (let i = refStart; i < refEnd && !needsClip; i++) {
        const prim = prims[i];
        if (prim && primitiveExceedsRegion(prim, clipRegion)) needsClip = true;
      }
      for (let i = 0; i < fills.length && !needsClip; i++) {
        const fill = fills[i];
        if (fill && !unclipped.has(fill) && primitiveExceedsRegion(fill, clipRegion)) needsClip = true;
      }
      for (let i = 0; i < modelBodyEnd && !needsClip; i++) {
        const prim = body[i];
        if (prim && !unclipped.has(prim) && prim.kind !== "text" && primitiveExceedsRegion(prim, clipRegion)) needsClip = true;
      }
    }
    if (needsClip) {
      clipRegions[clipId] = clipRegion;
      for (let i = refStart; i < refEnd; i++) {
        const prim = prims[i];
        if (prim) prims[i] = { ...prim, clipId };
      }
      for (let i = 0; i < fills.length; i++) {
        const fill = fills[i];
        if (fill && !unclipped.has(fill)) fills[i] = { ...fill, clipId };
      }
      for (let i = 0; i < modelBodyEnd; i++) {
        const prim = body[i];
        if (prim && !unclipped.has(prim) && prim.kind !== "text") body[i] = { ...prim, clipId };
      }
    }
  }
  const finalBody =
    view.viewType === "floor_plan" || view.viewType === "ceiling_plan"
      ? breakPlanLineCrossings(body, DEFAULT_PLAN_CROSSING_GAP_MM, { junctions: planJunctions })
      : body;
  for (const f of fills) prims.push(f);
  for (const b of finalBody) prims.push(b);
  return {
    facesUnordered: p.facesUnordered === true,
    ...(view.viewType === "three_d" && fills.length ? { [modelFills]: fills } : {}),
  };
}

/** A viewport's frame: the view's crop window at the viewport's scale, centred where the viewport sits. */
export function frameForViewport(model: ModelState, vp: Viewport, view: ViewElement): ViewFrame {
  const section = scheduleSectionOf(model, view, vp.id);
  if (section) {
    // A section grows down from its top-left corner as rows reach it, and is nothing at all when none do.
    const size = section.paper?.table.size ?? { x: 0, y: 0 };
    return frameOnPaper(model, vp, { ...contentFrame(vp, vp.size, { min: { x: 0, y: 0 }, max: size }, true), scheduleViewportId: vp.id });
  }
  const { window } = viewCropAndWindow(model, view);
  const frame: ViewFrame =
    view.viewType === "schedule" || view.viewType === "chart" || view.props?.diagram
      ? contentFrame(vp, viewportAnchorSize(vp, view), window, view.viewType !== "detail")
      : turnedFrame(vp.center, window, vp.scale, viewRotationDeg(siteOf(model), view));
  return frameOnPaper(model, vp, frame);
}

/** A schedule's, chart's or live diagram's frame: it grows down and right from where its top-left corner sits. */
function contentFrame(vp: Viewport, anchor: Vec2, window: Rect, fromCorner: boolean): ViewFrame {
  // Rows (or equipment) added since it was placed grow it down and right from where its top-left corner sits.
  const size = { x: window.max.x - window.min.x, y: window.max.y - window.min.y };
  const topLeft = { x: vp.center.x - anchor.x / 2, y: vp.center.y - anchor.y / 2 };
  const modelCenter = fromCorner ? { x: size.x / 2, y: -size.y / 2 } : { x: (window.min.x + window.max.x) / 2, y: (window.min.y + window.max.y) / 2 };
  return { center: { x: topLeft.x + size.x / 2, y: topLeft.y + size.y / 2 }, size, scale: 1, modelCenter };
}

/**
 * A frame that misses the paper entirely draws nothing, so the sheet exports
 * blank (finding f668fe10: a live diagram placed at 120 x 96 in on a 36 x 24
 * in sheet whose content later shrank, leaving its top-left anchor far off the
 * paper). Pull such a frame back until it shows — the drawing moves with it —
 * and let the sheet lint flag the viewport for repair. A frame that overlaps
 * the paper even partly stays exactly where it was placed.
 */
function frameOnPaper(model: ModelState, vp: Viewport, frame: ViewFrame): ViewFrame {
  const sheet = model.elements[vp.sheetId];
  if (sheet?.kind !== "sheet") return frame;
  const paper = sheetPaper(sheet);
  const axis = (center: number, span: number, spanOfPaper: number): number => {
    if (center + span / 2 > 0 && center - span / 2 < spanOfPaper) return center;
    const lo = Math.min(span / 2, spanOfPaper - span / 2);
    const hi = Math.max(span / 2, spanOfPaper - span / 2);
    return Math.min(Math.max(center, lo), hi);
  };
  const center = { x: axis(frame.center.x, frame.size.x, paper.x), y: axis(frame.center.y, frame.size.y, paper.y) };
  // A fitted plan's blank margin can run off the left edge while all the
  // geometry fits. Keep its title readable without moving the drawing or
  // suppressing the frame overhang warning. Authored offsets take precedence.
  const left = center.x - frame.size.x / 2;
  if (left < 0) return { ...frame, center, defaultTitleOffsetMm: { x: sheetDrawingArea(sheet).min.x - left, y: 0 } };
  return center.x === frame.center.x && center.y === frame.center.y ? frame : { ...frame, center };
}

/** Paper size for a sheet's title block. */
export function sheetPaper(sheet: Sheet): Vec2 {
  return sheetPaperSize(sheet);
}

/** Viewports on a sheet in the order the sheet lists their views. That order numbers the views, so sections of one split schedule share a number. */
export function sheetViewports(model: ModelState, sheet: Sheet): Array<{ viewport: Viewport; view: ViewElement; number: number }> {
  const vps = documentIndex(model).viewportsBySheet.get(sheet.id) ?? [];
  const out: Array<{ viewport: Viewport; view: ViewElement; number: number }> = [];
  for (const vp of vps) {
    const view = model.elements[vp.viewId];
    if (view?.kind === "view" && !view.deleted) out.push({ viewport: vp, view, number: 0 });
  }
  out.sort((a, b) => sheet.viewIds.indexOf(a.view.id) - sheet.viewIds.indexOf(b.view.id)
    || (a.view.id === b.view.id ? (a.viewport.scheduleSection?.order ?? 0) - (b.viewport.scheduleSection?.order ?? 0) : 0));
  let number = 0;
  let last: string | undefined;
  return out.map((entry) => {
    if (entry.view.id !== last) number++;
    last = entry.view.id;
    return { ...entry, number };
  });
}

/** Measure the very same ink we send to the sheet. Keep moved annotations
 * separate so blank space between a title, arrow and frame stays usable.
 * The first box is always the frame. Schedules carry their own header. */
export function viewportPrintBoxes(model: ModelState, viewport: Viewport, view: ViewElement, number: number, frame: ViewFrame, prims: Primitive[] = []): readonly [ViewportPrintBox, ...ViewportPrintBox[]] {
  const boxes: [ViewportPrintBox, ...ViewportPrintBox[]] = [{ ...grown({ min: frame.center, max: frame.center }, frame.size.x / 2, frame.size.y / 2), part: "frame" }];
  if (view.viewType === "schedule") return boxes;
  boxes.push(...viewTitleInk(model, viewport, view, number, frame, prims));
  return boxes;
}

/** Viewports on a sheet whose printed frame runs past its drawing area (a live diagram or schedule that grew, a frame too big for the sheet), in sheet order. */
export function sheetViewportOverhangs(model: ModelState, sheetId: string): ViewportOverhang[] {
  const sheet = model.elements[sheetId];
  if (sheet?.kind !== "sheet" || sheet.deleted) return [];
  const out: ViewportOverhang[] = [];
  for (const { viewport, view, number } of sheetViewports(model, sheet)) {
    const frame = frameForViewport(model, viewport, view);
    const boxes = viewportPrintBoxes(model, viewport, view, number, frame);
    // Match the stored frame dimensions exactly. If only annotations run
    // over the border, identify the one to move at its own paper position.
    const units = unitSystemOf(model);
    for (const { part, min, max } of boxes) {
      const size = part === "frame" ? frame.size : { x: max.x - min.x, y: max.y - min.y };
      const found = frameOverhang(sheet, view, viewport.id, min, size, units);
      if (!found) continue;
      out.push(part === "frame" ? found : {
        ...found,
        at: { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 },
        message: `The ${part} for viewport "${view.name}" on sheet ${sheet.number} runs past the drawing area. Move the ${part} inside the border and clear of the title block.`,
      });
      break;
    }
  }
  return out;
}

/** Keep the first collision as the proof marker (frames first). Count the full
 * shared area once, even where moved annotations overlap their own frame. */
export function printedIntersection(left: readonly ModelBox[], right: readonly ModelBox[], toleranceMm = OVERHANG_TOLERANCE_MM): (ModelBox & { readonly areaMm2: number }) | null {
  const hits: ModelBox[] = [];
  for (const a of left) {
    for (const b of right) {
      const min = { x: Math.max(a.min.x, b.min.x), y: Math.max(a.min.y, b.min.y) };
      const max = { x: Math.min(a.max.x, b.max.x), y: Math.min(a.max.y, b.max.y) };
      if (max.x > min.x + toleranceMm && max.y > min.y + toleranceMm) hits.push({ min, max });
    }
  }
  const first = hits[0];
  if (!first) return null;
  if (hits.length === 1) return { ...first, areaMm2: (first.max.x - first.min.x) * (first.max.y - first.min.y) };
  // At most nine intersections for two frame/title/arrow groups. In each
  // vertical strip the covered y intervals are constant, so merge them once.
  const edges = [...new Set(hits.flatMap(({ min, max }) => [min.x, max.x]))].sort((a, b) => a - b);
  hits.sort((a, b) => a.min.y - b.min.y);
  let areaMm2 = 0;
  for (const [i, x] of edges.entries()) {
    const next = edges[i + 1];
    if (next === undefined) break;
    let bottom = -Infinity;
    for (const { min, max } of hits) {
      if (min.x > x || max.x < next || max.y <= bottom) continue;
      areaMm2 += (next - x) * (max.y - Math.max(min.y, bottom));
      bottom = max.y;
    }
  }
  return { ...first, areaMm2 };
}

/** Two viewports on one sheet whose printed frames overlap: what one prints lands on the other. */
export interface ViewportOverlap {
  readonly sheetId: string;
  readonly viewportIds: readonly [string, string];
  readonly viewIds: readonly [string, string];
  /** The shared rectangle, paper mm. */
  readonly box: { readonly min: Vec2; readonly max: Vec2 };
  readonly message: string;
}

/**
 * Viewports on a sheet whose printed frames overlap by more than the drawing-area tolerance both ways (in sheet
 * order). A frame is what prints: a schedule's includes its title, headings, rows, group and grand totals and its
 * footer notes, as it grows from its top-left corner. Pairwise over one sheet's viewports.
 */
export function sheetViewportOverlaps(model: ModelState, sheetId: string): ViewportOverlap[] {
  const sheet = model.elements[sheetId];
  if (sheet?.kind !== "sheet" || sheet.deleted) return [];
  const units = unitSystemOf(model);
  const boxes = sheetViewports(model, sheet).map(({ viewport, view, number }) => ({
    viewport, view, printed: viewportPrintBoxes(model, viewport, view, number, frameForViewport(model, viewport, view)),
  }));
  const out: ViewportOverlap[] = [];
  for (const [i, a] of boxes.entries()) {
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j];
      if (b === undefined) continue;
      const shared = printedIntersection(a.printed, b.printed);
      if (!shared) continue;
      const { min, max } = shared;
      out.push({
        sheetId,
        viewportIds: [a.viewport.id, b.viewport.id],
        viewIds: [a.view.id, b.view.id],
        box: { min, max },
        message: `Viewports "${a.view.name}" and "${b.view.name}" on sheet ${sheet.number} overlap by ${paperSizeText(max.x - min.x, max.y - min.y, units)}, so what one prints lands on the other. Move one of them, or resize it.`,
      });
    }
  }
  return out;
}

const isPlanType = (view: ViewElement): boolean => view.viewType === "floor_plan" || view.viewType === "ceiling_plan";
const isCutType = (view: ViewElement): boolean => view.viewType === "section" || view.viewType === "elevation";

/**
 * What a printed sheet depends on: the sheet, its viewports, its views and
 * their drawing items, what their tags, dimensions and note leaders read, and the model
 * elements on the levels its views show or can draw work from (every model
 * element when a placed view has no level, or a project-wide calculation
 * block is on it). Print and issue check
 * only these for unsaved edits.
 */
export function sheetDependsOn(
  model: ModelState,
  sheetId: string,
  opts?: { readonly includeMarkups?: boolean },
): (elementId: string, el: BimElement | undefined) => boolean {
  const rule = sheetRule(model, sheetId, opts);
  return (elementId, el) => rule(elementId, el, model.elements);
}

type Elements = ModelState["elements"];

/** `sheetDependsOn` to keep across revisions: it holds nothing of the model it was made from, and is told the elements it is asked about. */
type SheetRule = (elementId: string, el: BimElement | undefined, elements: Elements) => boolean;

function sheetRule(model: ModelState, sheetId: string, opts?: { readonly includeMarkups?: boolean }): SheetRule {
  const reads = sheetReads(model, sheetId, opts?.includeMarkups ?? true);
  return reads ? ruleFrom(reads) : NEVER;
}

const NEVER: SheetRule = () => false;

/** What a sheet is drawn from, as `sheetReads` found it. Records and ids only: a function made there would hold the model. */
interface SheetReads {
  readonly includeMarkups: boolean;
  /** Something on the sheet can read any record and doesn't say which. */
  readonly anything: boolean;
  readonly wholeSnapshot: boolean;
  readonly owned: ReadonlySet<string>;
  readonly levels: ReadonlySet<string>;
  readonly levelIds: ReadonlySet<string>;
  readonly allLevels: boolean;
  readonly allDisciplines: boolean;
  readonly drawnPlanViews: readonly ViewElement[];
  readonly offLevel: ((el: BimElement) => boolean) | undefined;
  /** A schedule here lists the sheets (a drawing index): any sheet's number or name reprints this one. */
  readonly sheetList: boolean;
  /** A section here fills cuts by material: a material, layer set or type edit redraws it, whatever level it names. */
  readonly cutMaterials: boolean;
  readonly charts: readonly ChartReads[];
  /** Whether a block on this sheet would read an element it did not list (it was not in the model when it was drawn). */
  readonly newReads: readonly BlockCouldRead[];
  /** The same for a calculation block, as its template says. */
  readonly calcReads: readonly ((el: BimElement) => boolean)[];
  /** What the blocks and tags on this sheet listed. Something new hosted on one of them (an opening in a framed wall) changes what they read. */
  readonly hosts: ReadonlySet<string>;
  /** Kinds the tags here went through every record of. */
  readonly kinds: ReadonlySet<string>;
  /** Callouts read the sheet their view is on: moving that view or renumbering its sheet reprints this one. */
  readonly referenced: ReadonlySet<string>;
  /** Views a linked drawing shown here is hosted on. */
  readonly hostViews: ReadonlySet<string>;
  /** A plan marks the sections cut through it, and a section's title names the sheet of a plan that marks it. */
  readonly plans: readonly ViewElement[];
  readonly cuts: readonly ViewElement[];
  readonly marks: (plan: ViewElement, cut: ViewElement) => boolean;
  /** Plans whose sheet a section's title here would name, once they are on one. */
  readonly couldName: ReadonlySet<string>;
  /** Schedules here: how one is split anywhere decides which rows print here. */
  readonly schedules: ReadonlySet<string>;
  /** Other sheets a schedule here is split across. Their title blocks set how much of it fits there. */
  readonly sectionSheets: ReadonlySet<string>;
}

interface BlockCouldRead {
  readonly row: BlockDependencyDef;
  readonly subjectId: ElementId;
  readonly options: { readonly calc: string } | undefined;
}

function sheetReads(model: ModelState, sheetId: string, includeMarkups: boolean): SheetReads | null {
  const sheet = model.elements[sheetId];
  if (!sheet || sheet.kind !== "sheet") return null;
  const index = documentIndex(model);
  const owned = new Set<string>([sheet.id]);
  const levels = new Set<string>();
  const drawnPlanViews: ViewElement[] = [];
  let allLevels = false;
  let allDisciplines = false;
  let sheetList = false;
  let offLevel: ((el: BimElement) => boolean) | undefined;
  const newReads: BlockCouldRead[] = [];
  const calcReads: ((el: BimElement) => boolean)[] = [];
  const blockReads = new Set<string>();
  const blockRows = activePackSet().items(BLOCK_DEPENDENCY_POINT);
  let cutMaterials = false;
  const charts: ChartReads[] = [];
  const referenced = new Set<string>();
  const plans: ViewElement[] = [];
  const cuts: ViewElement[] = [];
  const hostViews = new Set<string>();
  const readKinds = new Set<string>();
  const schedules = new Set<string>();
  const sectionSheets = new Set<string>();
  let anything = false;
  let wholeSnapshot = false;
  for (const { viewport, view } of sheetViewports(model, sheet)) {
    owned.add(viewport.id);
    owned.add(view.id);
    const items = index.itemsByOwner.get(view.id) ?? [];
    for (const item of items) {
      owned.add(item.id);
      if (item.callout) referenced.add(item.callout.viewId);
    }
    const read = annotationReads(model, view, items);
    for (const id of read.ids) owned.add(id);
    for (const kind of read.kinds) readKinds.add(kind);
    for (const host of read.hosts ?? []) blockReads.add(host);
    anything ||= read.all;
    if (isPlanType(view)) plans.push(view);
    if (isCutType(view)) cuts.push(view);
    for (const refView of planReferenceViews(model, view)) referenced.add(refView.id);
    const backRef = referencingSheet(model, view);
    if (backRef) referenced.add(backRef.sourceViewId);
    // Track any incoming callout targeting this view so adding, deleting, or retargeting it invalidates the title bubble.
    for (const items of index.itemsByOwner.values()) {
      for (const item of items) {
        if (!item.deleted && item.shape === "callout" && item.callout?.viewId === view.id) {
          owned.add(item.id);
          referenced.add(item.ownerId);
        }
      }
    }
    if (view.props?.diagram) {
      // A live diagram is drawn from the whole model's connection graph.
      allLevels = true;
      allDisciplines = true;
      continue;
    }
    if (view.viewType === "detail" || view.viewType === "profile") continue;
    if (view.viewType === "chart") {
      if (view.props?.chart) charts.push(evaluateChart(model, view.props.chart).reads);
      continue;
    }
    if (view.viewType === "schedule") {
      const layout = view.props?.scheduleV2?.presentation;
      const formKind = view.props?.formSchedule?.kind ?? (layout?.kind === "form" ? layout.form?.kind ?? layout.template : undefined);
      if (formKind && formScheduleRow(formKind)?.requiresWholeModel) {
        anything = true;
        wholeSnapshot = true;
      }
      schedules.add(view.id);
      for (const section of index.placementsByView.get(view.id) ?? []) {
        owned.add(section.id);
        if (section.sheetId !== sheet.id) sectionSheets.add(section.sheetId);
      }
      // A schedule lists elements on every level (or every sheet).
      if (view.props?.schedule?.category === "sheet_list") sheetList = true;
      else {
        allLevels = true;
        allDisciplines = true;
        const def = view.props?.scheduleV2;
        if (def?.presentation.kind === "list" && withDefaultModelStatePacks(model, () => scheduleReadKinds(model, def, view.props)).includes("sheet")) sheetList = true;
      }
      continue;
    }
    const resolvedPlacedView = resolveViewElement(model.elements, view);
    if (resolvedPlacedView.props?.installStatusFilter) {
      readKinds.add("construction_stage");
    }
    if (view.viewType === "floor_plan" || view.viewType === "ceiling_plan") {
      const drawnView = resolvedPlacedView;
      offLevel ??= withDefaultModelStatePacks(model, drawnOffTheirLevel);
      for (const name of otherLevelFloors(model, view).keys()) levels.add(name);
      if (drawnView.props?.discipline) drawnPlanViews.push(drawnView);
      else allDisciplines = true;
    } else {
      allDisciplines = true;
      if (resolveViewElement(model.elements, view).props?.cutFill === "material") cutMaterials = true;
      // A linked drawing hosted on another view's cut also shows in a view that lies along it.
      for (const { placement } of elementsOfKind(model.elements, "drawing_underlay")) if (placement?.kind === "view_plane") hostViews.add(placement.viewId);
    }
    const names = viewLevelNames(model, view.props?.level, view.props?.levelElevationMm);
    if (names) for (const n of names) levels.add(n);
    else allLevels = true;
  }
  for (const item of index.itemsByOwner.get(sheet.id) ?? []) {
    owned.add(item.id);
    // A chart figure's kind can read any record and doesn't say which.
    if (item.shape === "figure" && item.figure?.kind === "chart") anything = true;
    // A block reads the distribution it summarises (its subtree only, never the model); a live legend reads the whole model.
    if (item.shape === "field_block" && item.block) {
      const calc = item.block.calc;
      const template = calc && calcSheetTemplate(calc.template);
      const additional = template?.additionalReads?.(model, { subjectId: item.block.subjectId, options: calc?.options });
      if (additional) calcReads.push(additional);
      if (item.block.table?.kind === "legend" || (calc && item.block.subjectId === undefined && !additional)) {
        allLevels = true;
        allDisciplines = true;
      }
      if (template?.readsWholeModel === true) anything = true;
      // A record set check prints how other sheets print now, which can read any record.
      if (item.block.table?.kind === "record_set") {
        // Every change already invalidates it. Avoid reprinting each page
        // a second time merely to collect a subset of those dependencies.
        anything = true;
        continue;
      }
      for (const id of renderFieldBlock(model, item.block).dependsOn) {
        owned.add(id);
        blockReads.add(id);
      }
      // An element that joins what the block reads has no id to list yet: the block's own dependency rows say.
      const subjectId = item.block.subjectId;
      const options = calc && { calc: calc.template };
      if (subjectId !== undefined) {
        owned.add(subjectId);
        for (const row of blockRows) if (row.couldRead) newReads.push({ row, subjectId, options });
      }
    }
  }
  if (includeMarkups) {
    for (const m of index.markupsBySheet.get(sheet.id) ?? []) owned.add(m.id);
  }
  const marks = planMarkTest(model);
  const couldName = new Set<string>();
  for (const cut of cuts) {
    const named = cut.props?.section?.referencingViewId;
    if (named) couldName.add(named);
    for (const v of index.views) if (isPlanType(v) && marks(v, cut)) couldName.add(v.id);
  }
  for (const plan of plans) {
    if (resolveViewElement(model.elements, plan).props?.hideUnplacedMarks !== true) continue;
    for (const v of index.views) if (isCutType(v) && marks(plan, v)) couldName.add(v.id);
  }
  const levelIds = new Set<string>(modelLevels(model).filter((l) => levels.has(l.name)).map((l) => l.id));
  return {
    includeMarkups, anything, wholeSnapshot, owned, levels, levelIds, allLevels, allDisciplines, drawnPlanViews, offLevel, sheetList, cutMaterials, charts,
    newReads, calcReads, hosts: blockReads, kinds: readKinds, referenced, hostViews, plans, cuts, marks, couldName, schedules, sectionSheets,
  };
}

/** The rule for what a sheet reads. On its own, so that it holds what it is given and not the model that came from. */
function ruleFrom(reads: SheetReads): SheetRule {
  const { includeMarkups, owned, levels, levelIds, drawnPlanViews, offLevel, referenced, plans, cuts, marks } = reads;
  const charts = reads.charts.map(chartReadsChange);
  const onShownLevel = (el: BimElement): boolean => {
    const { level } = partitionOf(el);
    if (levels.has(level) || offLevel?.(el)) return true;
    // A room is stored under no level and names its own. A zone or a riser names none, so it can be on any.
    if (level !== GLOBAL_LEVEL) return false;
    const own = storedField(el, "levelId");
    return typeof own === "string" ? levelIds.has(own) : levels.size > 0 && kindRowOf(el.kind)?.nature !== "record";
  };
  return (elementId, el, elements) => {
    if (!includeMarkups && el?.kind === "drawing_item" && el.shape === "markup") return false;
    if (reads.anything || owned.has(elementId) || charts.some((reaches) => reaches(elementId, el))) return true;
    if (!el) return false;
    if (reads.kinds.has(el.kind)) return true;
    if (reads.hosts.has(hostIdOf(el) ?? "") || reads.calcReads.some((could) => could(el))) return true;
    // The subject is one of `owned`, so while this rule is kept the elements it is asked about have the same one.
    if (reads.newReads.some(({ row, subjectId, options }) => row.couldRead?.(elements, subjectId, el, options))) return true;
    // Something new drawn on this sheet or in one of its views, or an incoming callout pointing at one of its views.
    if (el.kind === "drawing_item") return owned.has(el.ownerId) || (el.shape === "callout" && !!el.callout?.viewId && owned.has(el.callout.viewId));
    if (el.kind === "viewport") return owned.has(el.sheetId) || referenced.has(el.viewId) || reads.couldName.has(el.viewId) || reads.schedules.has(el.viewId);
    if (el.kind === "sheet") return reads.sheetList || reads.sectionSheets.has(elementId) || referenced.size > 0 || reads.couldName.size > 0;
    if (el.kind === "view") {
      if (referenced.has(elementId) || reads.hostViews.has(elementId)) return true;
      return isCutType(el) ? plans.some((plan) => marks(plan, el)) : isPlanType(el) && cuts.some((cut) => marks(el, cut));
    }
    // Circuit lines and home-run tags draw from links; typicals' copies from their group; vector underlays from CAD/PDF links.
    if (el.kind === "service_link" || el.kind === "organization" || el.kind === "drawing_underlay" || String(el.kind) === UNDERLAY_VECTORS_KIND) return true;
    // A plan's site aerial and its turn to true north come from the site element.
    if (el.kind === "site") return true;
    // Materials and layer sets are on every level, so the level test below would leave out an edit still being saved.
    if (reads.cutMaterials && (el.kind === "element_type" || isProjectAssetRecord(el))) return true;
    if (!reads.allLevels && !onShownLevel(el)) return false;
    // Another discipline's runs are skipped by `leftOutOfDisciplineView`, so editing them
    // must not invalidate this sheet's cached scene or trigger PrintedPdfLayer rebuilds.
    if (
      !reads.allDisciplines &&
      drawnPlanViews.length > 0 &&
      (el.kind === "run_segment" || el.kind === "run_fitting") &&
      drawnPlanViews.every((v) => leftOutOfDisciplineView(v, el, elements))
    ) {
      return false;
    }
    return true;
  };
}

// ── Printable sheet base-scene cache (carried across non-printing / unrelated revisions) ──

// A refreshed link can keep its model and link IDs while every bound changes.
// Key by the immutable source snapshot without keeping its geometry alive.
const linked3dKeys = new WeakMap<readonly LinkedSurfaceSource[], symbol>();
function linked3dKey(sources: readonly LinkedSurfaceSource[] | undefined): symbol | undefined {
  if (!sources?.length) return undefined;
  let key = linked3dKeys.get(sources);
  if (!key) {
    key = Symbol();
    linked3dKeys.set(sources, key);
  }
  return key;
}

/** What only Print Proof asks of a sheet's drawing. */
interface ProofDrawOptions {
  readonly [proofViewports]?: ProofViewports;
  readonly [withoutHiddenLines]?: boolean;
}

interface SheetBaseCacheEntry {
  /** Drawn `withoutHiddenLines`: only for a caller that asked for that. */
  readonly noHiddenLines: boolean;
  readonly linked3dKey: symbol | undefined;
  readonly sheetId: string;
  readonly modelId: string;
  /** Drawn from a whole model. A partial read keeps scenes of its own: neither is ever shown for the other. */
  readonly complete: boolean;
  readonly projectName: string;
  readonly projectNumber: string | undefined;
  readonly firmName: string | undefined;
  readonly backgrounds: ViewBackgrounds | undefined;
  readonly frozenBlocks: FrozenBlocks | undefined;
  connections: ModelState["connections"];
  readonly settings: ModelState["settings"];
  readonly categories: CategoryRegistry;
  readonly packs: PackSet;
  /** Which imported shapes were loaded when it was drawn: a file can arrive with no change to the model. */
  readonly importedBodies: string;
  readonly dependsOn: SheetRule;
  /** A receipt can change even on a revision-only update. Do not retain the model. */
  readonly wholeSnapshot: WeakSet<ModelState> | undefined;
  readonly scene: SheetScene;
}

/** Max cached printable base scenes kept per revision map (LRU) and option variants per sheet. */
const MAX_SHEET_BASE_SHEETS = 8;
const MAX_SHEET_BASE_VARIANTS = 2;

const sheetBaseCache = new WeakMap<Readonly<Record<string, BimElement>>, Map<string, SheetBaseCacheEntry[]>>();
let sheetBaseBuildCount = 0;
let sheetBaseHitCount = 0;

/** Diagnostic counters for `buildSheetBaseScene` (used by tests and the performance gate). */
export function sheetBaseSceneStats(): { readonly builds: number; readonly hits: number } {
  return { builds: sheetBaseBuildCount, hits: sheetBaseHitCount };
}

function isNonPrintingMarkupRecord(el: BimElement | undefined): boolean {
  return el === undefined || (el.kind === "drawing_item" && el.shape === "markup");
}

const GLOBAL_SHEET_REBUILD_KINDS: ReadonlySet<string> = new Set([
  "level",
  "part_type",
  "element_type",
  "mep_system",
  "site",
  "organization",
  "service_link",
  "drawing_underlay",
  UNDERLAY_VECTORS_KIND,
  "view_template",
  // Project materials and layer sets: a wall's poché and the joints between its layers.
  "service_catalog",
]);

function connectionTouchesSheet(
  c: ModelState["connections"][number],
  elements: Readonly<Record<string, BimElement>>,
  dependsOn: SheetRule,
): boolean {
  if (!c?.a || !c.b) return true;
  return dependsOn(c.a.elementId, elements[c.a.elementId], elements) || dependsOn(c.b.elementId, elements[c.b.elementId], elements);
}

/**
 * True when every connection added or removed between `prev` and `next` touches
 * only elements outside this sheet's dependency set (e.g. another level or
 * another discipline's excluded runs). Prevents unrelated routing edits from
 * busting cached sheet base scenes and PrintedPdfLayer bitmaps.
 */
function connectionsUnchangedForSheet(
  prev: ModelState["connections"],
  next: ModelState["connections"],
  elements: Readonly<Record<string, BimElement>>,
  dependsOn: SheetRule,
): boolean {
  if (prev === next) return true;
  if (next.length >= prev.length) {
    let prefixSame = true;
    for (let i = 0; i < prev.length; i++) {
      if (prev[i] !== next[i]) {
        prefixSame = false;
        break;
      }
    }
    if (prefixSame) {
      for (let i = prev.length; i < next.length; i++) {
        const c = next[i];
        if (c !== undefined && connectionTouchesSheet(c, elements, dependsOn)) return false;
      }
      return true;
    }
  }
  const prevSet = new Set(prev);
  const nextSet = new Set(next);
  for (const c of prev) {
    if (!nextSet.has(c) && connectionTouchesSheet(c, elements, dependsOn)) return false;
  }
  for (const c of next) {
    if (!prevSet.has(c) && connectionTouchesSheet(c, elements, dependsOn)) return false;
  }
  return true;
}

function backgroundsEqual(a: ViewBackgrounds | undefined, b: ViewBackgrounds | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

/** A converted element, or something hosted in one: a window can take a wall's whole body away. */
function decidesLinkedCopy(el: BimElement, elements: Elements): boolean {
  if (importSourceOf(el)) return true;
  const host = elements[hostIdOf(el) ?? ""];
  return !!host && importSourceOf(host) !== null;
}

registerRevisionCarry("drawing.sheet-base-scene", (from, to, changedIds) => {
  const prev = sheetBaseCache.get(from);
  if (!prev || prev.size === 0 || sheetBaseCache.has(to)) return;
  if (changedIds.length === 0) {
    sheetBaseCache.set(to, new Map(prev));
    return;
  }
  // Fast path: edits touching only non-printing review markups never invalidate any printable sheet base scene.
  let markupsOnly = true;
  for (const id of changedIds) {
    if (!isNonPrintingMarkupRecord(from[id]) || !isNonPrintingMarkupRecord(to[id])) {
      markupsOnly = false;
      break;
    }
  }
  if (markupsOnly) {
    sheetBaseCache.set(to, new Map(prev));
    return;
  }
  // If any global/model-wide record changed, drop cached sheet base scenes conservatively.
  for (const id of changedIds) {
    const a = from[id];
    const b = to[id];
    if ((a && GLOBAL_SHEET_REBUILD_KINDS.has(a.kind)) || (b && GLOBAL_SHEET_REBUILD_KINDS.has(b.kind))) {
      return;
    }
  }
  const carried = new Map<string, SheetBaseCacheEntry[]>();
  for (const [sheetId, entries] of prev) {
    const kept: SheetBaseCacheEntry[] = [];
    for (const entry of entries) {
      let dirty = false;
      for (const id of changedIds) {
        const [a, b] = [from[id], to[id]];
        // Ask only about the sides that exist: a new element was nothing before, and a removed one is judged by what it was.
        // A converted element decides whether its linked copy prints in a 3D view, whatever level or discipline the view shows.
        if ((a && entry.dependsOn(id, a, from)) || (b && entry.dependsOn(id, b, to)) || (entry.linked3dKey && ((a && decidesLinkedCopy(a, from)) || (b && decidesLinkedCopy(b, to))))) {
          dirty = true;
          break;
        }
      }
      if (!dirty) kept.push(entry);
    }
    if (kept.length > 0) carried.set(sheetId, kept);
  }
  if (carried.size > 0) sheetBaseCache.set(to, carried);
});

/** Collect review markup overlay primitives for one sheet, independent of printable CAD/BIM linework. */
export function sheetMarkupPrimitives(
  model: ModelState,
  sheetId: string,
  opts: { readonly includeResolved?: boolean; readonly base?: SheetScene } = {},
): Primitive[] {
  const out: Primitive[] = [];
  const items = documentIndex(model).markupsBySheet.get(sheetId) ?? [];
  if (items.length === 0) return out;
  const sheet = model.elements[sheetId];
  // One label layout for the whole sheet, so every writer of this scene prints the same note in the same place.
  const labelByItem = new Map<string, MarkupLabel>();
  if (sheet?.kind === "sheet") {
    for (const label of layoutMarkupLabels(items, sheetPaper(sheet), opts)) {
      const anchor = label.markupIds?.[0];
      if (anchor) labelByItem.set(anchor, label);
    }
  }
  for (const item of items) {
    out.push(...markupToPrimitives(item, { includeResolved: opts.includeResolved, label: labelByItem.get(item.id) }));
  }
  return out;
}

function buildPrintableSheetSceneUncached(model: ModelState, sheetId: string, opts: SheetDrawOptions & ProofDrawOptions): SheetScene {
  const stored = model.elements[sheetId];
  if (!stored || stored.kind !== "sheet" || stored.deleted) throw new Error(`Sheet ${sheetId} does not exist`);
  // The title block prints the project's facts where the sheet states none (`project-parameters.ts`).
  const sheet = withSheetFieldValues(model, stored);
  const paper = sheetPaper(sheet);
  const prims: Primitive[] = [];
  const tags: TagPlacement[] = [];
  const blocks: TextBlock[] = [];
  /** Pictures: plan site aerials (drawn with their viewports), then pictures placed on the sheet. */
  const images: SheetImage[] = [];
  const row = sheet.props?.titleBlockRow;
  // A library title block draws its own border (binding margin on the left) with its strip.
  if (!row) prims.push({ kind: "rect", at: { x: 12.7, y: 12.7 }, size: { x: paper.x - 25.4, y: paper.y - 25.4 }, pen: "heavy" });

  // A model binding can change the pack set inside the sheet builder. Only
  // share a draw with proof when its standalone draw uses the same set.
  const collect = opts[proofViewports]?.packs === activePackSet() ? opts[proofViewports] : undefined;
  const viewportObstacles: SheetObstacleRect[] = [];
  const clipRegions: Record<string, SheetClipRegion> = {};
  const unresolvedPartMarks: UnresolvedPartMark[] = [];
  const missingPlanParts: string[] = [];
  for (const { viewport, view, number } of sheetViewports(model, sheet)) {
    const frame = frameForViewport(model, viewport, view);
    const firstPrim = prims.length;
    const firstTag = tags.length;
    const firstBlock = blocks.length;
    const firstImage = images.length;
    const drawn = drawView(prims, tags, model, view, frame, opts.backgrounds?.[view.id] ?? [], blocks, clipRegions, opts.linked3d ?? [], images, unresolvedPartMarks, opts[withoutHiddenLines], opts.traceSources, missingPlanParts);
    if (opts.traceSources) {
      addSource(prims, firstPrim, { viewportId: viewport.id });
      blocks.push(...blocks.splice(firstBlock).map((b) => ({ ...b, viewportId: viewport.id })));
      images.push(...images.splice(firstImage).map((image) => ({ ...image, viewportId: viewport.id })));
    }
    // Capture just this view, before titles and structured table expansion.
    // Clipping linework doesn't change labels. Leave clipped text and views
    // with imagery to proof's standalone draw, which has neither output.
    if (collect && images.length === firstImage) {
      const texts: ProofViewport["texts"] = [];
      for (let i = firstPrim; i < prims.length; i++) {
        const prim = prims[i];
        if (prim?.kind === "text") texts.push(prim);
      }
      if (!texts.some(t => t.clipId)) collect.set(viewport, { ...drawn, frame, texts, tags: tags.slice(firstTag), blocks: blocks.slice(firstBlock) });
    }
    for (const { min, max } of viewportPrintBoxes(model, viewport, view, number, frame, prims)) {
      viewportObstacles.push({ minX: min.x, minY: min.y, maxX: max.x, maxY: max.y });
    }
  }

  const itemBounds: Record<string, SheetItemBox> = {};
  const graphicsByItemId: Record<string, SheetTableGraphics> = {};
  const docIndex = documentIndex(model);
  const sheetItems = docIndex.itemsByOwner.get(sheet.id) ?? [];
  for (const it of sheetItems) {
    if (it.shape === "field_block" && it.block?.graphics) {
      graphicsByItemId[it.id] = it.block.graphics;
    }
  }
  if (opts.traceSources) {
    for (const item of sheetItems) {
      const from = prims.length;
      drawSheetItems(prims, [item], blocks, model, images, paper, itemBounds, viewportObstacles, opts.frozenBlocks);
      addSource(prims, from, { item: item.shape });
    }
  } else drawSheetItems(prims, sheetItems, blocks, model, images, paper, itemBounds, viewportObstacles, opts.frozenBlocks);

  // Expand pipe-delimited calculation/tabular blocks into crisp bordered tables in the shared scene so browser SVG and PDF export match 1-to-1.
  const expanded = expandStructuredTableBlocks(
    {
      paper,
      revision: model.revision,
      primitives: prims,
      tags,
      dimensions: [],
      details: [],
      schedule: [],
      textBlocks: blocks,
      ...(Object.keys(itemBounds).length > 0 ? { itemBounds } : {}),
    },
    { preserveHeaderCase: unitSystemOf(model) === "metric", obstacles: viewportObstacles, ...(opts.traceSources ? { traceSources: true } : {}), ...(Object.keys(graphicsByItemId).length > 0 ? { graphicsByItemId } : {}) },
  );
  const finalPrims: Primitive[] = [...expanded.primitives];
  const finalBlocks: readonly TextBlock[] = expanded.textBlocks ?? [];
  const finalBounds = expanded.itemBounds;

  if (unresolvedPartMarks.length > 0) sortUnresolvedPartMarks(unresolvedPartMarks);
  if (row) {
    const drawn = drawTitleBlock(model, sheet, row.definition, opts);
    finalPrims.push(...drawn.primitives);
    images.push(...drawn.images);
    return {
      paper,
      revision: model.revision,
      primitives: finalPrims,
      tags,
      dimensions: [],
      details: [],
      schedule: [],
      textBlocks: finalBlocks,
      ...(images.length > 0 ? { images } : {}),
      fonts: drawn.fonts,
      ...(drawn.codeSlot ? { codeSlot: drawn.codeSlot } : {}),
      ...(drawn.fits.length > 0 ? { titleBlockFits: drawn.fits } : {}),
      ...(unresolvedPartMarks.length > 0 ? { unresolvedPartMarks } : {}),
      ...(missingPlanParts.length > 0 ? { missingPlanParts } : {}),
      ...(finalBounds && Object.keys(finalBounds).length > 0 ? { itemBounds: finalBounds } : {}),
      ...(Object.keys(clipRegions).length > 0 ? { clipRegions } : {}),
      crossingsBroken: true,
    };
  }
  const titleBlockFits = drawTitleBlockFor(finalPrims, sheet, paper, opts);
  return {
    paper,
    revision: model.revision,
    primitives: finalPrims,
    tags,
    dimensions: [],
    details: [],
    schedule: [],
    textBlocks: finalBlocks,
    ...(images.length > 0 ? { images } : {}),
    ...(titleBlockFits.length > 0 ? { titleBlockFits } : {}),
    ...(unresolvedPartMarks.length > 0 ? { unresolvedPartMarks } : {}),
    ...(missingPlanParts.length > 0 ? { missingPlanParts } : {}),
    ...(finalBounds && Object.keys(finalBounds).length > 0 ? { itemBounds: finalBounds } : {}),
    ...(Object.keys(clipRegions).length > 0 ? { clipRegions } : {}),
    crossingsBroken: true,
  };
}

/**
 * The printable sheet scene without non-printing review markups, cached per
 * element record and carried across revisions that touch only markups or
 * elements this sheet does not depend on. Keeps stable object identity across
 * markup edits so screen SVG and `PrintedPdfLayer` never rebuild on pen strokes.
 */
export function buildSheetBaseScene(
  model: ModelState,
  sheetId: string,
  opts: Omit<SheetDrawOptions, "includeMarkups" | "includeResolvedMarkups"> & ProofDrawOptions,
): SheetScene {
  // Resolve model-specific fields before choosing the sheet cache key.
  const capitals = organizationOf(model).printCapitals;
  // Check the same add-ons that supplied the actual strokes, even when the caller is viewing another model.
  const { scene, graphicsProfileProblems } = withModelStatePacks(model, () => ({
    scene: withDrawingCapitals(capitals, () => buildSheetBaseSceneInScope(model, sheetId, opts, capitals)),
    graphicsProfileProblems: sheetGraphicsProfileProblems(model, sheetId),
  }));
  // Only when something on the sheet names a style, so every other scene (and its hash) is untouched.
  const graphicStyleUse = sheetGraphicStyleUse(model, sheetId, (view) => sectionStyleGaps(model, view));
  const annotationRefProblems = sheetAnnotationReferenceProblems(model, sheetId);
  const withStyle = graphicStyleUse ? { ...scene, graphicStyleUse } : scene;
  const checked = annotationRefProblems ? { ...withStyle, annotationRefProblems } : withStyle;
  return graphicsProfileProblems ? { ...checked, graphicsProfileProblems } : checked;
}

function buildSheetBaseSceneInScope(
  model: ModelState,
  sheetId: string,
  opts: Omit<SheetDrawOptions, "includeMarkups" | "includeResolvedMarkups"> & ProofDrawOptions,
  capitals: boolean,
): SheetScene {
  const stored = model.elements[sheetId];
  if (!stored || stored.kind !== "sheet" || stored.deleted) throw new Error(`Sheet ${sheetId} does not exist`);
  if (opts.traceSources) {
    const traced = buildPrintableSheetSceneUncached(model, sheetId, { ...opts, includeMarkups: false });
    return { ...traced, ...(capitals ? { printCapitals: true } : {}), primitives: inkGreyTextOnFills(traced.primitives) };
  }
  const complete = completeModel(model);
  const categories = activeCategoryRegistry();
  const packs = activePackSet();
  const importedBodies = partGeometryEpoch();
  const sourceKey = linked3dKey(opts.linked3d);
  let perSheet = sheetBaseCache.get(model.elements);
  const existing = perSheet?.get(sheetId);
  if (existing && perSheet) {
    for (const e of existing) {
      if (
        (!e.noHiddenLines || opts[withoutHiddenLines]) &&
        e.modelId === model.modelId &&
        e.complete === complete &&
        (!e.wholeSnapshot || e.wholeSnapshot.has(model)) &&
        !!e.scene.printCapitals === capitals &&
        e.projectName === opts.projectName &&
        e.projectNumber === opts.projectNumber &&
        e.firmName === opts.firmName &&
        e.settings === model.settings &&
        e.categories === categories &&
        e.packs === packs &&
        e.importedBodies === importedBodies &&
        e.frozenBlocks === opts.frozenBlocks &&
        e.linked3dKey === sourceKey &&
        backgroundsEqual(e.backgrounds, opts.backgrounds) &&
        connectionsUnchangedForSheet(e.connections, model.connections, model.elements, e.dependsOn)
      ) {
        // Fast-forward connections ref so subsequent hits stay O(1).
        e.connections = model.connections;
        // Refresh LRU position so active sheets stay cached while older ones evict.
        perSheet.delete(sheetId);
        perSheet.set(sheetId, existing);
        sheetBaseHitCount += 1;
        return e.scene;
      }
    }
  }
  sheetBaseBuildCount += 1;
  const printable = buildPrintableSheetSceneUncached(model, sheetId, { ...opts, includeMarkups: false });
  const scene = { ...printable, ...(capitals ? { printCapitals: true } : {}), primitives: inkGreyTextOnFills(printable.primitives) };
  const reads = sheetReads(model,sheetId,false);
  const entry: SheetBaseCacheEntry = {
    noHiddenLines: opts[withoutHiddenLines] === true,
    linked3dKey: sourceKey,
    sheetId,
    modelId: model.modelId,
    complete,
    projectName: opts.projectName,
    projectNumber: opts.projectNumber,
    firmName: opts.firmName,
    backgrounds: opts.backgrounds,
    frozenBlocks: opts.frozenBlocks,
    connections: model.connections,
    settings: model.settings,
    categories,
    packs,
    importedBodies,
    dependsOn: reads ? ruleFrom(reads) : NEVER,
    wholeSnapshot: reads?.wholeSnapshot ? new WeakSet([model]) : undefined,
    scene,
  };
  if (!perSheet) {
    perSheet = new Map();
    sheetBaseCache.set(model.elements, perSheet);
  }
  // One drawn without hidden lines gives way to the next: it never takes a finished drawing's place.
  const bucket = (perSheet.get(sheetId) ?? []).filter((e) => !e.noHiddenLines);
  const nextBucket =
    bucket.length >= MAX_SHEET_BASE_VARIANTS
      ? [...bucket.slice(-(MAX_SHEET_BASE_VARIANTS - 1)), entry]
      : [...bucket, entry];
  perSheet.delete(sheetId);
  perSheet.set(sheetId, nextBucket);
  while (perSheet.size > MAX_SHEET_BASE_SHEETS) {
    const oldest = perSheet.keys().next();
    if (oldest.done) break;
    perSheet.delete(oldest.value);
  }
  return scene;
}

/** The sheet as drawn and printed: border, viewports at scale with titles, sheet notes and linework, title block, plus optional review markups. */
export function buildSheetSceneFor(model: ModelState, sheetId: string, opts: SheetDrawOptions & ProofDrawOptions): SheetScene {
  const base = buildSheetBaseScene(model, sheetId, opts);
  if (!opts.includeMarkups) {
    return base.revision === model.revision ? base : { ...base, revision: model.revision };
  }
  const markupPrims = withDrawingCapitals(!!base.printCapitals, () => sheetMarkupPrimitives(model, sheetId, { includeResolved: opts.includeResolvedMarkups, base }));
  if (markupPrims.length === 0) {
    return base.revision === model.revision ? base : { ...base, revision: model.revision };
  }
  return {
    ...base,
    revision: model.revision,
    primitives: [...base.primitives, ...markupPrims],
  };
}

/** One viewport that a sheet markup overlaps, with the markup's paper points mapped into that view's model coordinates (mm). */
export interface MarkupViewportHit {
  readonly viewportId: string;
  readonly viewId: string;
  readonly viewName: string;
  readonly viewType: ViewElement["viewType"];
  readonly scale: number;
  readonly level?: string;
  readonly modelBoundsMm: { readonly min: Vec2; readonly max: Vec2 };
  readonly modelPointsMm: readonly Vec2[];
}

// Resolve live frames and decompose each crop once for a sheet full of review strokes.
const markupFrames = new WeakMap<ModelState, Map<Viewport, { packs: PackSet; frame: ViewFrame; region: SheetClipRegion; outline: readonly Vec2[] }>>();

function markupFrame(model: ModelState, viewport: Viewport, view: ViewElement) {
  let frames = markupFrames.get(model);
  if (!frames) {
    frames = new Map();
    markupFrames.set(model, frames);
  }
  const packs = activePackSet();
  const cached = frames.get(viewport);
  if (cached?.packs === packs) return cached;
  const frame = frameForViewport(model, viewport, view);
  const region = modelClipRegionFor(drawingWindow(frame, resolveViewElement(model.elements, view)), frame);
  const { min, max } = region;
  const outline = region.polygon ?? [min, { x: max.x, y: min.y }, max, { x: min.x, y: max.y }];
  const result = { packs, frame, region, outline };
  frames.set(viewport, result);
  return result;
}

/**
 * Resolve which placed viewports on `sheetId` a markup stroke sits over and map
 * its paper-mm points into each viewport's model coordinates (mm), so agents
 * get the original stroke vertices mapped to model millimetres.
 */
export function markupViewportContext(model: ModelState, sheetId: string, item: Pick<DrawingItem, "points" | "markup">, omitted?: ReadonlySet<string>): MarkupViewportHit[] {
  const sheet = model.elements[sheetId];
  if (!sheet || sheet.kind !== "sheet" || sheet.deleted) return [];
  const bounds = markupBounds(item);
  if (!bounds) return [];
  const hits: MarkupViewportHit[] = [];
  for (const { viewport, view } of sheetViewports(model, sheet)) {
    if (omitted?.has(viewport.id)) continue;
    const { frame, region, outline } = markupFrame(model, viewport, view);
    const { min, max } = region;
    if (bounds.max.x < min.x || bounds.min.x > max.x || bounds.max.y < min.y || bounds.min.y > max.y) continue;
    if (!markupTouchesPolygon(item, outline)) continue;
    const modelPointsMm = item.points.map((p) => paperToModel(frame, p));
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const q of modelPointsMm) {
      if (q.x < minX) minX = q.x;
      if (q.y < minY) minY = q.y;
      if (q.x > maxX) maxX = q.x;
      if (q.y > maxY) maxY = q.y;
    }
    hits.push({
      viewportId: viewport.id,
      viewId: view.id,
      viewName: view.name,
      viewType: view.viewType,
      scale: frame.scale,
      ...(view.props?.level ? { level: view.props.level } : {}),
      modelBoundsMm: { min: { x: Math.round(minX), y: Math.round(minY) }, max: { x: Math.round(maxX), y: Math.round(maxY) } },
      modelPointsMm: modelPointsMm.map((q) => ({ x: Math.round(q.x), y: Math.round(q.y) })),
    });
  }
  return hits;
}

/**
 * The words a plan prints on its own (equipment marks, clearance and working
 * space names, member sizes, run sizes, room names, grid bubbles), as drawn,
 * without the view's placed notes, dimensions and tags. Paper mm in the view's
 * own unturned frame (model x / scale, -y / scale), the frame auto-tag plans
 * in. `assumeTagged`: elements about to carry a tag here, whose own label the
 * plan then leaves out. Empty for any view but a plan.
 */
export function planPrintedText(model: ModelState, rawView: ViewElement, assumeTagged?: ReadonlySet<string>): Extract<Primitive, { kind: "text" }>[] {
  const view = resolveViewElement(model.elements, rawView);
  if (view.viewType !== "floor_plan" && view.viewType !== "ceiling_plan") return [];
  const s = viewScale(view);
  const { crop, window } = viewCropAndWindow(model, view);
  const modelCenter = rectCenter(window);
  // Centred so that modelToPaper(q) is exactly (q.x / s, -q.y / s) when the plan isn't turned.
  const frame = turnedFrame({ x: modelCenter.x / s, y: -modelCenter.y / s }, window, s, viewRotationDeg(siteOf(model), view));
  const body: Primitive[] = [];
  const fills: Primitive[] = [];
  const p = painter(body, fills, [], frame, view, crop, []);
  const display = displayOf(model, view);
  const shownParts = new Map<string, PartInstance>();
  const takenPartBoxes = new PartLabelIndex(s, frame.rotationDeg);
  const firstPartIdx = drawPlan(model, view, p, frame, display, shownParts, takenPartBoxes, undefined, assumeTagged);
  drawPlanConnections(model, view, p, display, shownParts, takenPartBoxes, firstPartIdx);
  const printed = body.filter((prim): prim is Extract<Primitive, { kind: "text" }> => prim.kind === "text" && prim.text.trim() !== "");
  const turnDeg = frame.rotationDeg;
  if (!turnDeg) return printed;
  // A turned plan lays its words out on the page: give the places it chose. Only a run's service code turns with the plan.
  return printed.map((t) => {
    const q = paperToModel(frame, t.at);
    return { ...t, at: { x: q.x / s, y: -q.y / s }, ...(t.vAlign === "middle" ? { rotate: (t.rotate ?? 0) + turnDeg } : {}) };
  });
}

/** Collect review markup overlay primitives for one 2D model view, projecting stored model-mm points through `frame`. */
export function viewMarkupPrimitives(
  model: ModelState,
  viewId: string,
  frame: ViewFrame,
  paper: Vec2,
  opts: { readonly includeResolved?: boolean; readonly base?: SheetScene } = {},
): Primitive[] {
  const out: Primitive[] = [];
  const rawItems = documentIndex(model).markupsBySheet.get(viewId) ?? [];
  if (rawItems.length === 0) return out;
  const toPaper = (p: Vec2) => modelToPaper(frame, p);
  const projected = rawItems.map((item) => projectMarkupToPaper(item, toPaper));
  const labelByItem = new Map<string, MarkupLabel>();
  for (const label of layoutMarkupLabels(projected, paper, opts)) {
    const anchor = label.markupIds?.[0];
    if (anchor) labelByItem.set(anchor, label);
  }
  for (const item of projected) {
    out.push(...markupToPrimitives(item, { includeResolved: opts.includeResolved, label: labelByItem.get(item.id) }));
  }
  return out;
}

/**
 * One view on its own, framed with a small margin (the detail editor and view
 * previews). `opts.linked3d`: linked models drawn as context in a saved 3D view.
 * `opts.includeMarkups`: draw non-printing review markups owned by this view (default false).
 */
export function buildViewScene(
  model: ModelState,
  viewId: string,
  backgrounds: readonly SheetReference[] = [],
  opts: {
    readonly linked3d?: readonly LinkedSurfaceSource[];
    readonly traceSources?: boolean;
    readonly includeMarkups?: boolean;
    readonly includeResolvedMarkups?: boolean;
  } = {},
): { scene: SheetScene; frame: ViewFrame } {
  if (model.modelId && model.modelId !== modelInForce()) return withModelInForce(model.modelId, () => buildViewScene(model, viewId, backgrounds, opts));
  // The model's own add-ons draw it, as they do on a sheet: an add-on's live diagram would come out blank without them.
  const capitals = organizationOf(model).printCapitals;
  const result = withDrawingCapitals(capitals, () => withDefaultModelStatePacks(model, () => buildViewSceneInScope(model, viewId, backgrounds, opts)));
  return capitals ? { ...result, scene: { ...result.scene, printCapitals: true } } : result;
}

function buildViewSceneInScope(
  model: ModelState,
  viewId: string,
  backgrounds: readonly SheetReference[],
  opts: {
    readonly linked3d?: readonly LinkedSurfaceSource[];
    readonly traceSources?: boolean;
    readonly includeMarkups?: boolean;
    readonly includeResolvedMarkups?: boolean;
  },
): { scene: SheetScene; frame: ViewFrame } {
  const rawView = model.elements[viewId];
  if (!rawView || rawView.kind !== "view" || rawView.deleted) throw new Error(`View ${viewId} does not exist`);
  const view = resolveViewElement(model.elements, rawView);
  const s = viewScale(view);
  const { window } = viewCropAndWindow(model, view);
  const turned = turnedFrame({ x: 0, y: 0 }, window, s, viewRotationDeg(siteOf(model), view));
  const margin = 10;
  const paper = { x: turned.size.x + margin * 2, y: turned.size.y + margin * 2 };
  const frame: ViewFrame = { ...turned, center: { x: paper.x / 2, y: paper.y / 2 } };
  const prims: Primitive[] = [];
  const tags: TagPlacement[] = [];
  const blocks: TextBlock[] = [];
  const clipRegions: Record<string, SheetClipRegion> = {};
  const images: SheetImage[] = [];
  const unresolvedPartMarks: UnresolvedPartMark[] = [];
  const missingPlanParts: string[] = [];
  drawView(prims, tags, model, view, frame, backgrounds, blocks, clipRegions, opts.linked3d ?? [], images, unresolvedPartMarks, false, opts.traceSources, missingPlanParts);
  if (unresolvedPartMarks.length > 0) sortUnresolvedPartMarks(unresolvedPartMarks);
  const broken = view.viewType === "floor_plan" || view.viewType === "ceiling_plan";
  const baseScene: SheetScene = {
    paper,
    revision: model.revision,
    primitives: inkGreyTextOnFills(prims),
    tags,
    dimensions: [],
    details: [],
    schedule: [],
    textBlocks: blocks,
    ...(images.length > 0 ? { images } : {}),
    ...(unresolvedPartMarks.length > 0 ? { unresolvedPartMarks } : {}),
    ...(missingPlanParts.length > 0 ? { missingPlanParts } : {}),
    ...(Object.keys(clipRegions).length > 0 ? { clipRegions } : {}),
    ...(broken ? { crossingsBroken: true } : {}),
  };
  if (opts.includeMarkups) {
    const markupPrims = viewMarkupPrimitives(model, viewId, frame, paper, {
      includeResolved: opts.includeResolvedMarkups,
      base: baseScene,
    });
    if (markupPrims.length > 0) {
      return { scene: { ...baseScene, primitives: [...baseScene.primitives, ...markupPrims] }, frame };
    }
  }
  return { scene: baseScene, frame };
}

function drawSheetItems(
  prims: Primitive[],
  items: readonly DrawingItem[],
  blocks: TextBlock[],
  model: ModelState,
  images: SheetImage[],
  paper: Vec2,
  itemBounds: Record<string, SheetItemBox>,
  obstacles: readonly SheetObstacleRect[],
  frozen?: FrozenBlocks,
): void {
  const titleStripMm = paper.x >= 500 ? 118 : 25;
  const sheetMaxRightX = paper.x - titleStripMm;
  const units = unitSystemOf(model);
  const sheetOwnerId = items[0]?.ownerId;
  const alignColumns = sheetOwnerId ? noteAlignGroupColumns(items, sheetOwnerId, units) : undefined;
  for (const item of items) {
    const [a, b] = item.points;
    if (!a) continue;
    const from = prims.length;
    if (drawDetailItem({ unitSystem: units, toPaper: (q) => q, scale: 1, prims }, item)) {
      if (item.shape !== "region") inkDrawingLines(prims, from, item.lineStyle);
      continue;
    }
    const pen = item.lineStyle?.weight ?? "medium";
    const dash = item.lineStyle?.pattern ? PATTERN_DASH[item.lineStyle.pattern] : undefined;
    switch (item.shape) {
      case "text": {
        const drawn = noteDrawing(item, (q) => q, undefined, units, undefined, undefined, false, noteAlignColumnFor(item, alignColumns));
        if (!drawn) break;
        blocks.push(drawn.block);
        for (const pr of drawn.primitives) prims.push(pr);
        break;
      }
      case "line":
        if (b) prims.push({ kind: "line", a, b, pen, ...(dash ? { dash } : {}) });
        inkDrawingLines(prims, from, item.lineStyle);
        break;
      case "rect":
        if (b) prims.push({ kind: "rect", at: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) }, size: { x: Math.abs(b.x - a.x), y: Math.abs(b.y - a.y) }, pen });
        inkDrawingLines(prims, from, item.lineStyle);
        break;
      case "cloud":
        if (b) for (const seg of revisionCloud(a, b)) prims.push({ kind: "line", a: seg[0], b: seg[1], pen: "medium" });
        break;
      case "dimension":
        break;
      case "figure": {
        const frame = figureFrame(item.points);
        if (!frame || !item.figure) break;
        if (item.figure.kind === "chart") prims.push(...figurePrimitives(model, item.figure, frame.min, frame.max));
        else if (item.figure.kind === "pdf") {
          const pdf = item.figure.pdf;
          images.push({
            itemId: item.id, fileId: pdf.fileId ?? `inline:${item.id}`, name: pdf.name,
            mime: "application/pdf", pdf, at: frame.min,
            size: { x: frame.max.x - frame.min.x, y: frame.max.y - frame.min.y },
          });
        } else {
          const image = item.figure.image;
          // A picture kept in the model prints from its own bytes; a workspace picture from the host's file.
          images.push({
            itemId: item.id,
            fileId: image.fileId ?? `inline:${item.id}`,
            name: image.name,
            mime: image.mime,
            ...(image.uri !== undefined && image.fileId === undefined ? { uri: image.uri } : {}),
            at: frame.min,
            size: { x: frame.max.x - frame.min.x, y: frame.max.y - frame.min.y },
          });
        }
        break;
      }
      case "field_block": {
        if (item.block?.table?.kind === "legend" && !frozen?.[item.id]) {
          let maxRightXMm = sheetMaxRightX;
          for (const obs of obstacles) {
            if (obs.minX > a.x + 120 && obs.minY < a.y + 260 && obs.maxY > a.y - 5) {
              maxRightXMm = Math.min(maxRightXMm, obs.minX - 6);
            }
          }
          const rendered = renderLegendBlockPrimitives(model, item, item.block.table, { maxRightXMm });
          prims.push(...rendered.primitives);
          itemBounds[item.id] = { x: a.x, y: a.y, w: rendered.widthMm, h: rendered.heightMm };
          break;
        }
        if (item.block?.table?.kind === "keynotes") {
          let maxRightXMm = sheetMaxRightX;
          for (const obs of obstacles) {
            if (obs.minX > a.x + 70 && obs.minY < a.y + 260 && obs.maxY > a.y - 5) {
              maxRightXMm = Math.min(maxRightXMm, obs.minX - 6);
            }
          }
          const frozenEntry = frozen?.[item.id];
          const rendered = renderKeynotesBlockPrimitives(model, item, item.block.table, {
            maxRightXMm,
            ...(frozenEntry ? { frozenText: frozenEntry.text } : {}),
          });
          prims.push(...rendered.primitives);
          itemBounds[item.id] = { x: a.x, y: a.y, w: rendered.widthMm, h: rendered.heightMm };
          break;
        }
        // A snapshot stores text only. Keep the structured layout when its
        // content still matches, otherwise draw the issued wording below.
        const issuedSpec = frozen?.[item.id];
        if (item.block?.table?.kind === "spec_sheet" && (!issuedSpec || issuedSpec.text === renderSpecSheetBlock(item.block.table).text)) {
          let maxRightXMm = sheetMaxRightX;
          const specMaxY = a.y + (item.block.table.maxHeightMm ?? 260);
          for (const obs of obstacles) {
            if (obs.minX > a.x + 80 && obs.minY < specMaxY && obs.maxY > a.y - 5) {
              maxRightXMm = Math.min(maxRightXMm, obs.minX - 6);
            }
          }
          const rendered = renderSpecSheetBlockPrimitives(item, item.block.table, {
            maxRightXMm,
            ...(item.textSize !== undefined ? { textSizeMm: item.textSize } : {}),
          });
          prims.push(...rendered.primitives);
          itemBounds[item.id] = { x: a.x, y: a.y, w: rendered.widthMm, h: rendered.heightMm };
          break;
        }
        const block = fieldBlockTextBlock(model, item, frozen ? { frozen } : {});
        if (block) {
          blocks.push(block);
          itemBounds[item.id] = { x: block.origin.x, y: block.origin.y, w: block.layout.width, h: Math.max(block.layout.height, 4) };
        }
        break;
      }
    }
  }
}

/** A revision cloud around a rectangle: outward scallops of about 6 mm, each drawn as short chords. */
export function revisionCloud(a: Vec2, b: Vec2): Array<[Vec2, Vec2]> {
  const x0 = Math.min(a.x, b.x);
  const x1 = Math.max(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const y1 = Math.max(a.y, b.y);
  const corners: Vec2[] = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  const out: Array<[Vec2, Vec2]> = [];
  for (let i = 0; i < 4; i++) {
    const s = corners[i];
    const e = corners[(i + 1) % 4];
    if (!s || !e) continue;
    const edge = sub(e, s);
    const len = length(edge);
    const count = Math.max(1, Math.round(len / 6));
    const u = scale(edge, 1 / len);
    const outward = { x: u.y, y: -u.x };
    const step = len / count;
    for (let k = 0; k < count; k++) {
      const c = add(s, scale(u, step * (k + 0.5)));
      const r = step / 2;
      let prev: Vec2 | null = null;
      for (let j = 0; j <= 8; j++) {
        const t = Math.PI * (j / 8);
        const q = add(add(c, scale(u, -r * Math.cos(t))), scale(outward, r * Math.sin(t)));
        if (prev) out.push([prev, q]);
        prev = q;
      }
    }
  }
  return out;
}

const FIELD_ORDER = ["contract_number", "client", "address", "drawn_by", "checked_by", "date", "status"] as const;
const FIELD_LABEL: Record<string, string> = {
  contract_number: "CONTRACT NO.",
  client: "CLIENT",
  address: "PROJECT ADDRESS",
  drawn_by: "DRAWN BY",
  checked_by: "CHECKED BY",
  date: "DATE",
  status: "STATUS",
};

const REVISION_ROW_MM = 5;

/** The title block's revision (issue) table, bottom edge at `bottomY`, newest row on top. Returns its top edge (bottomY when empty). */
function drawRevisionTable(prims: Primitive[], revisions: readonly SheetRevision[], x: number, w: number, bottomY: number, small: boolean): number {
  if (revisions.length === 0) return bottomY;
  const rows = [...revisions].reverse();
  const top = bottomY - REVISION_ROW_MM * (rows.length + 2);
  const noW = small ? 8 : 10;
  const dateW = small ? 16 : 20;
  prims.push({ kind: "line", a: { x, y: top }, b: { x: x + w, y: top }, pen: "medium" });
  prims.push({ kind: "text", at: { x: x + 3, y: top + 3.6 }, text: "REVISIONS", size: 1.8, anchor: "start", bold: true });
  const header = top + REVISION_ROW_MM;
  const cells = (y: number, no: string, date: string, desc: string, bold: boolean) => {
    prims.push({ kind: "line", a: { x, y }, b: { x: x + w, y }, pen: "thin" });
    const base = y + REVISION_ROW_MM - 1.4;
    prims.push({ kind: "text", at: { x: x + noW / 2, y: base }, text: no, size: 1.8, anchor: "middle", bold });
    prims.push({ kind: "text", at: { x: x + noW + 1.5, y: base }, text: date, size: 1.8, anchor: "start", bold });
    const room = Math.floor((w - noW - dateW - 3) / (1.8 * TEXT_WIDTH_PER_CHAR));
    prims.push({ kind: "text", at: { x: x + noW + dateW + 1.5, y: base }, text: desc.length > room ? `${desc.slice(0, Math.max(1, room - 1))}…` : desc, size: 1.8, anchor: "start", bold });
  };
  cells(header, "NO.", "DATE", "DESCRIPTION", true);
  rows.forEach((r, i) => cells(header + REVISION_ROW_MM * (i + 1), r.number, r.date, drawingCaps(r.description), false));
  prims.push({ kind: "line", a: { x: x + noW, y: header }, b: { x: x + noW, y: bottomY }, pen: "thin" });
  prims.push({ kind: "line", a: { x: x + noW + dateW, y: header }, b: { x: x + noW + dateW, y: bottomY }, pen: "thin" });
  prims.push({ kind: "line", a: { x, y: bottomY }, b: { x: x + w, y: bottomY }, pen: "medium" });
  return top;
}

/** Title-block fields with a fixed slot of their own (never repeated in the extra rows). */
const FIXED_FIELDS: ReadonlySet<string> = new Set(["firm_name", "project_name", "project_number"]);

/** What a sheet's title block prints in its fixed slots: the sheet's own fields, else the project's (blank when neither says). */
export function titleBlockValues(sheet: Pick<Sheet, "props">, opts: Pick<SheetDrawOptions, "projectName" | "projectNumber" | "firmName">): { readonly firm: string; readonly project: string; readonly projectNumber: string } {
  const fields = sheet.props?.fields ?? {};
  const own = (key: string, fallback: string | undefined) => drawingCaps(fields[key]?.trim() || fallback?.trim() || "");
  return { firm: own("firm_name", opts.firmName), project: own("project_name", opts.projectName), projectNumber: own("project_number", opts.projectNumber) };
}

/** Height of the title block's sheet-number box, from the border up (mm). */
const SHEET_NUMBER_BOX_MM = 45;
/** The sheet number's cap height above its baseline (baseline 14 mm above the border, text 10 or 14 mm) stays under this (mm above the border). */
const SHEET_NUMBER_TOP_MM = 26;

/**
 * The clear slot for an issued sheet's Verify code (mm, y down): the upper
 * right of the title block's sheet-number box, right of the "SHEET NUMBER"
 * label, above the number and below the box's top line. Inside the border, so
 * a printer's unprintable edge never clips it.
 */
export function titleBlockCodeSlot(paper: Vec2): { readonly left: number; readonly right: number; readonly top: number; readonly bottom: number } {
  const w = paper.x < 600 ? 70 : 100;
  const bottom = paper.y - 12.7;
  return { left: paper.x - 12.7 - w / 2, right: paper.x - 12.7 - 2, top: bottom - SHEET_NUMBER_BOX_MM + 1, bottom: bottom - SHEET_NUMBER_TOP_MM };
}

export interface AutoPartMarkHit {
  readonly partId: string;
  readonly text: string;
  /** Center of the auto-placed mark on paper, mm. */
  readonly at: Vec2;
  /** Paper bounding box of the auto-placed mark, mm. */
  readonly box: { readonly min: Vec2; readonly max: Vec2 };
  /** Paper point of the host element's origin/anchor, mm. */
  readonly partAt: Vec2;
  /** Tag template to promote into on drag (default `"mark"` for parts/ceilings, `"pipe_size"` for pipe runs, `"auto"` for other runs/rooms/spaces). */
  readonly template?: "mark" | "auto" | "pipe_size";
  /** Whether pulling far from `partAt` should auto-attach a leader (false for room/space/ceiling labels). */
  readonly allowLeader?: boolean;
}

/** Printed marks and their pick targets reserve space for the same parts.
 * Other levels have already passed the range test on their own floor. */
function planLayoutRange(
  model: ModelState, view: ViewElement, el: BimElement, reached: ReadonlyMap<string, number>,
  outsideRange: ReturnType<typeof planHeightRangeExcludes>, floor: number,
): "visible" | "screened" | "hidden" {
  if (el.kind !== "part" && el.kind !== "run_segment") return "visible";
  if (reached.has(el.id) || !outsideRange?.(el)) return "visible";
  return screenedFloorUnderlay(model, view, el, floor) ? "screened" : "hidden";
}

/** Display translation in model mm for a selected tag grip outside the drawing pass. */
export function planTagRunOffset(model: ModelState, rawView: ViewElement, id: string): Vec2 | null {
  const host = model.elements[id];
  if (host?.kind !== "run_segment" && host?.kind !== "run_fitting") return null;
  const view = resolveViewElement(model.elements, rawView);
  const ceiling = view.viewType === "ceiling_plan";
  if (view.viewType !== "floor_plan" && !ceiling) return null;
  if (!(view.props?.offsetStackedRuns ?? !ceiling)) return null;
  const near = nearWindow(model, viewCropAndWindow(model, view).window);
  const aboveCut = ceiling ? null : planCutLeavesOut(model, view);
  const others = otherLevelReach(model, view);
  const reached = new Map(others.map(({ el, floorMm }) => [el.id, floorMm]));
  const listed = levelElements(model, view);
  const all = others.length ? [...listed, ...others.map(x => x.el)] : listed;
  const outsideRange = planHeightRangeExcludes(model, view);
  const floor = viewFloor(model, view);
  const candidates = all.filter(el => near(el) && !aboveCut?.(el) &&
    planLayoutRange(model, view, el, reached, outsideRange, floor) !== "hidden");
  const layout = computeViewRunLayout(model, view, { scale: viewScale(view) }, displayOf(model, view), organizationDisplay(model, view), candidates, ceiling, floor, reached);
  return layout.offsets.get(id) ?? layout.fittingOffsets.get(id) ?? null;
}

/** Build only at the first mark fit test. Scene and picker consume the same
 * clipped, trimmed paths as the renderer, including stack and fitting shifts. */
function planLineObstacles(
  model: ModelState, view: ViewElement, p: Painter, frame: ViewFrame, display: Display,
  shownAs: DisplayResolver, candidates: readonly BimElement[], layout: StackedRunLayout,
): Pick<PartLabelIndex, "overlaps"> {
  let index: PartLabelIndex | undefined;
  // A lone run needs no index of its own strokes. Add that first host only
  // when a different run or a part mark asks about its linework.
  let deferred: { id: string; draw: () => void } | undefined;
  const build = (firstHost?: string) => {
    const lines = new PartLabelIndex(frame.scale, frame.rotationDeg);
    const near = nearWindow(model, p);
    const lineFor = (runId?: string) => (a: Vec2, b: Vec2) => {
      const onPage = (a: Vec2, b: Vec2) => lines.addSegment(p.page.to(a), p.page.to(b), undefined, runId);
      const segment = clipSegment(a, b, p.min, p.max);
      if (!segment) return;
      if (!p.clipPoly) onPage(...segment);
      else for (const piece of clipSegmentToPolygon(...segment, p.clipPoly)) onPage(...piece);
    };
    // A pinned leader takes precedence over a movable code. Read only its
    // stored tip or fraction here: automatic leaders depend on the completed layout.
    const prints = placedTagFilter(model, view, p);
    for (const item of documentIndex(model).itemsByOwner.get(view.id) ?? []) {
      const spec = item.tag;
      if (!spec || item.deleted || !prints(item) || !tagHasLeader(model, spec)) continue;
      if (spec.freeEnd) {
        lines.add(around(p.page.to(spec.freeEnd), frame.scale, frame.scale));
        continue;
      }
      if (spec.anchorT === undefined) continue;
      const seg = model.elements[spec.elementId];
      if (seg?.kind !== "run_segment" || seg.flex) continue;
      const offset = layout.offsets.get(seg.id);
      const at = add(seg.start, scale(sub(seg.end, seg.start), spec.anchorT));
      lines.add(around(p.page.to(offset ? add(at, offset) : at), frame.scale, frame.scale));
    }
    const symbolScale = view.props?.symbolScale ?? 1;
    const outsideRange = planHeightRangeExcludes(model, view);
    for (const el of candidates) {
      if ((el.kind !== "run_segment" && el.kind !== "run_fitting") || !near(el) || leftOutOfDisciplineView(view, el, model.elements) || !shownAs(el).visible) continue;
      const look = elementLook(model, view, el);
      if (!look.visible || (el.kind === "run_fitting" && outsideRange?.(el))) continue;
      for (const { c, r, label } of planLoadPoints(model, view, el.id, shownAs, frame.scale)) {
        lines.add(around(p.page.to(c), r, r));
        if (!label || !textFits(p, label.at, label.text, label.size, "middle")) continue;
        const at = p.page.to(label.at);
        const w = paperTextWidth(label.text, label.size) * frame.scale;
        const h = label.size * frame.scale;
        lines.add(around({ x: at.x, y: at.y + h / 2 }, w / 2, h / 2));
      }
      const detail = look.detailLevel ?? display.detail;
      if (el.kind === "run_fitting") {
        const offset = layout.fittingOffsets.get(el.id);
        // Protect the junction itself even when a swept branch only draws
        // strokes to one side of the takeoff.
        const center = p.page.to(offset ? add(el.position, offset) : el.position);
        lines.add(around(center, frame.scale * symbolScale, frame.scale * symbolScale));
        drawRunFitting(model, el, lineFor(), false, frame.scale, {
          detail, singleLineBelowMm: look.singleLineBelowMm, symbolScale,
          displayOffset: offset, showInsulation: !runInsulationHidden(view),
        });
        continue;
      }
      const offset = layout.offsets.get(el.id);
      const ends = layout.endpointOffsets.get(el.id);
      const draw = () => drawRunSegment(model, el, lineFor(el.id), null, frame.scale, {
        detail, singleLineBelowMm: look.singleLineBelowMm, symbolScale, showInsulation: !runInsulationHidden(view),
        ...(offset ? { displayOffset: offset } : {}),
        ...(ends?.start ? { startDisplayOffset: ends.start } : {}),
        ...(ends?.end ? { endDisplayOffset: ends.end } : {}),
        fittingHidden: f => hiddenById(view.props, f.id),
        fittingIsSingleLine: (f) => {
          const style = elementLook(model, view, f);
          return isSingleLineRun(f.domain, f.ports[0]?.size ?? el.size, style.detailLevel ?? display.detail, style.singleLineBelowMm);
        },
      });
      if (el.id === firstHost) deferred = { id: el.id, draw };
      else draw();
    }
    return lines;
  };
  const gap = 0.5 * frame.scale;
  return {
    overlaps(box, exceptRun) {
      index ??= build(exceptRun);
      if (deferred && deferred.id !== exceptRun) {
        deferred.draw();
        deferred = undefined;
      }
      return index.overlaps(grown(box, gap, gap), exceptRun);
    },
  };
}

/** Shared stacked-run 2D visual layout calculation so `drawView` and `planAutoPartMarks` stay byte-consistent. */
function computeViewRunLayout(
  model: ModelState,
  view: ViewElement,
  frame: Pick<ViewFrame, "scale">,
  display: ReturnType<typeof displayOf>,
  shownAs: DisplayResolver,
  candidates: readonly BimElement[],
  ceiling: boolean,
  floor: number,
  reached: ReadonlyMap<string, number>,
): StackedRunLayout {
  return computePlanRunLayout({
    model,
    scale: frame.scale,
    detail: display.detail,
    ceiling,
    offsetStackedRuns: view.props?.offsetStackedRuns,
    stackedRunSpacingMm: view.props?.stackedRunSpacingMm,
    floor,
    reached,
    ownFloorOf: (el) => ownFloor(model, el, floor),
    candidates,
    isIncluded: (el) => !leftOutOfDisciplineView(view, el, model.elements) && shownAs(el).visible,
    lookOf: (el) => elementLook(model, view, el),
  });
}

/**
 * Draw combined multi-line callout boxes (leader + framed masked stack of
 * `<size> <code> @ <elevation>`) for vertically stacked single-line run groups.
 */
/** A stacked group's combined callout, on the page: its rows, the box they take and the places the whole box fits, best first. */
interface StackedCallout {
  readonly group: StackedRunGroup;
  readonly lines: readonly string[];
  readonly anchor: Vec2;
  readonly boxAt: (c: Vec2) => PartLabelBox;
  readonly spots: readonly Vec2[];
}

const stackedCalloutTextMm = (model: ModelState): number => Math.min(1.75, resolveTextStyle(model, "tag")?.textSizeMm ?? 1.75);

/**
 * The combined callouts a plan has room for. A callout stands in for its runs'
 * own size labels, so the runs of a stack that isn't here print their own.
 */
function stackedCallouts(model: ModelState, p: Painter, view: ViewElement, groups: readonly StackedRunGroup[]): { readonly fitting: readonly StackedCallout[]; readonly runIds: ReadonlySet<string> } {
  const fitting = view.props?.stackedRunCallout === true && runLabelsShown(view) ? groups.flatMap((group) => stackedCallout(model, p, group) ?? []) : [];
  return { fitting, runIds: new Set(fitting.flatMap((c) => c.group.members.map((m) => m.el.id))) };
}

function stackedCallout(model: ModelState, p: Painter, group: StackedRunGroup): StackedCallout | null {
  const lines = buildStackedRunCalloutLines(model, group);
  if (lines.length === 0 || !inside(p, group.calloutAnchor)) return null;
  const tagSz = stackedCalloutTextMm(model);
  const cropMargin = 0.8 * p.scale;
  // Laid out on the page, where its rows are level.
  const { page } = p;
  const anchor = page.to(group.calloutAnchor);
  const halfW = Math.max(...lines.map((l) => l.length)) * 0.34 * tagSz * p.scale + 1.2 * p.scale;
  const halfH = (lines.length * tagSz * 1.65 * p.scale) / 2 + 0.85 * p.scale;
  const boxAt = (c: Vec2): PartLabelBox => around(c, halfW, halfH);
  const fits = (c: Vec2) => pageBoxFits(p, around(c, halfW + cropMargin, halfH + cropMargin));

  const n = page.to(group.calloutNormal);
  const u = page.to(group.axis);
  const baseDist = 4.5 * p.scale + Math.abs(n.x) * halfW + Math.abs(n.y) * halfH;
  const candidates: Vec2[] = [];
  for (const ns of [0, 3.5, 7.5, 12, 18]) {
    for (const as of [0, 0.75, -0.75, 1.5, -1.5, 2.4, -2.4, 3.4, -3.4]) candidates.push(add(add(anchor, scale(n, baseDist + ns * p.scale)), scale(u, as * halfW)));
  }
  for (const ns of [0, 4, 9]) {
    for (const as of [0, 0.9, -0.9, 1.8, -1.8]) candidates.push(add(add(anchor, scale(n, -(baseDist + ns * p.scale))), scale(u, as * halfW)));
  }
  const spots = candidates.filter(fits);
  if (spots.length === 0) {
    // In a tight crop the regular leader lengths may all overshoot.
    // Shorten the first leader before giving up on a complete callout.
    const h = halfInModel(page, halfW + cropMargin, halfH + cropMargin);
    const target = page.from(candidates[0] ?? anchor);
    spots.push(...[page.to({
      x: Math.min(p.noteMax.x - h.x, Math.max(p.noteMin.x + h.x, target.x)),
      y: Math.min(p.noteMax.y - h.y, Math.max(p.noteMin.y + h.y, target.y)),
    })].filter(fits));
  }
  return spots.length > 0 ? { group, lines, anchor, boxAt, spots } : null;
}

function drawStackedRunCallouts(
  model: ModelState,
  p: Painter,
  scaleMmPerPaperMm: number,
  callouts: readonly StackedCallout[],
  taken: PartLabelIndex,
  tone: Tone,
): void {
  const tagSz = stackedCalloutTextMm(model);
  const lineStepMm = tagSz * 1.65 * scaleMmPerPaperMm;
  const { page } = taken;

  for (const { group, lines, anchor, boxAt, spots } of callouts) {
    const chosen = spots.find((c) => !taken.overlaps(boxAt(c))) ?? spots[0];
    if (!chosen) continue;
    const chosenBox = boxAt(chosen);
    taken.add(chosenBox);

    // Leader from outermost stacked run to nearest edge of callout frame.
    const edgePt: Vec2 = {
      x: Math.max(chosenBox.min.x, Math.min(chosenBox.max.x, anchor.x)),
      y: Math.max(chosenBox.min.y, Math.min(chosenBox.max.y, anchor.y)),
    };
    lineIn(p, group.calloutAnchor, page.from(edgePt), "thin", tone);
    circleIn(p, group.calloutAnchor, 0.4 * scaleMmPerPaperMm, "thin", tone);

    // Opaque white mask + crisp thin frame in paper coordinates.
    const corners = pageCornersInModel(page, chosenBox);
    p.prims.push({ kind: "fill", points: corners.map((q) => p.toPaper(q)), grey: 1 });
    forEachRingEdge(corners, (a, b) => lineIn(p, a, b, "thin", tone));

    // Draw lines top-to-bottom (highest elevation first; Y increases up the page).
    for (const [i, line] of lines.entries()) {
      const dy = ((lines.length - 1) / 2 - i) * lineStepMm;
      const at = page.from({ x: chosen.x, y: chosen.y + dy - tagSz * 0.35 * scaleMmPerPaperMm });
      const member = group.members[i] ?? group.members[0];
      if (member) {
        p.tags.push({ elementId: member.el.id, ref: "centerline_mid", text: line, at: p.toPaper(at) });
      }
      textIn(p, at, line, tagSz, "middle", tone, { mask: false });
    }
  }
}

/**
 * Paper hit boxes for every untagged part's automatic plan mark in `view`.
 * Mirrors `drawView`'s exact collision-avoiding placement, stacked run offsets,
 * and baseline text metrics so interactive hover & drag hit-boxes align cleanly
 * with the rendered text and promote into movable tags without losing format.
 */
export function planAutoPartMarks(model: ModelState, rawView: ViewElement, frame: ViewFrame, toPaperOverride?: (q: Vec2) => Vec2): AutoPartMarkHit[] {
  return planLabelHits(model, rawView, frame, toPaperOverride);
}

// Tag grips can be queried before the first render. Cache only by immutable
// model and view identities, and never reuse a sheet's viewport scale here.
const planCenters = new WeakMap<ModelState, WeakMap<ViewElement, InlineCenters>>();
registerPlanCenters((model, rawView) => {
  let byView = planCenters.get(model);
  if (!byView) planCenters.set(model, byView = new WeakMap());
  const existing = byView.get(rawView);
  if (existing) return existing;
  const view = resolveViewElement(model.elements, rawView);
  const frame = turnedFrame({ x: 0, y: 0 }, viewCropAndWindow(model, view).window, viewScale(view), viewRotationDeg(siteOf(model), view));
  const centers: InlineCenters = new Map();
  planLabelHits(model, rawView, frame, undefined, centers);
  byView.set(rawView, centers);
  return centers;
});

/** A run label moved in a view, and what became of it there. */
export interface MovedRunLabel {
  readonly runId: string;
  readonly label: "code" | "size";
  /** Which code, counting from the run's start (1 is the first). Absent for a size, and for a run that prints no code. */
  readonly which?: number;
  /**
   * `placed`: where it was put. `nudged`: the nearest spot that is clear and inside the crop. `outside_crop`: it doesn't
   * print, because it was put outside the view's crop. `not_printed`: the view prints no such label (its run or its
   * codes are hidden here, the run is too short, or it has fewer codes).
   */
  readonly result: MovedLabelSpot | "not_printed";
}

/** Every run label a person moved in this plan, and whether it prints there (`ViewProps.runLabelMoves`). `frame`: how a sheet shows it. */
export function movedRunLabels(model: ModelState, rawView: ViewElement, frame?: ViewFrame): readonly MovedRunLabel[] {
  const view = resolveViewElement(model.elements, rawView);
  const moves = view.props?.runLabelMoves;
  if (!moves || Object.keys(moves).length === 0 || (view.viewType !== "floor_plan" && view.viewType !== "ceiling_plan")) return [];
  const seen = new Map<string, Map<number | "size", MovedLabelSpot>>();
  const at = frame ?? turnedFrame({ x: 0, y: 0 }, viewCropAndWindow(model, view).window, viewScale(view), viewRotationDeg(siteOf(model), view));
  planLabelHits(model, rawView, at, undefined, undefined, (runId, which, spot) => {
    const run = seen.get(runId) ?? new Map<number | "size", MovedLabelSpot>();
    run.set(which, spot);
    seen.set(runId, run);
  });
  const out: MovedRunLabel[] = [];
  for (const [runId, move] of Object.entries(moves)) {
    // One kept from a run deleted since has nothing to say.
    if (model.elements[runId]?.kind !== "run_segment") continue;
    const run = seen.get(runId);
    const codes = [...(run?.entries() ?? [])].filter((e): e is [number, MovedLabelSpot] => e[0] !== "size").sort((a, b) => a[0] - b[0]);
    for (const [i, result] of codes) out.push({ runId, label: "code", which: i + 1, result });
    const named = Object.keys({ ...move.code, ...move.aside });
    for (const key of named) {
      if (key === "all" ? codes.length > 0 : codes.some(([i]) => i === Number(key))) continue;
      out.push({ runId, label: "code", ...(key === "all" ? {} : { which: Number(key) + 1 }), result: "not_printed" });
    }
    if (move.size) out.push({ runId, label: "size", result: run?.get("size") ?? "not_printed" });
  }
  return out;
}

function planLabelHits(model: ModelState, rawView: ViewElement, frame: ViewFrame, toPaperOverride?: (q: Vec2) => Vec2, centersOnly?: InlineCenters, moved?: (runId: string, which: number | "size", spot: MovedLabelSpot) => void): AutoPartMarkHit[] {
  const view = resolveViewElement(model.elements, rawView);
  if (view.viewType !== "floor_plan" && view.viewType !== "ceiling_plan") return [];
  const runsLabeled = !centersOnly && runLabelsShown(view);
  const marksShown = !centersOnly && partMarksShown(view);
  const marked = partMarkedIn(model, view);
  const spacesShown = spaceLabelsShown(view) && categoryLook(view, "rooms").visible;
  const needCandidates = runsLabeled || marksShown || !!centersOnly || !!moved || (spacesShown && elementsOfKind(model.elements, "room").length > 0);
  if (!needCandidates && !spacesShown) return [];
  const ceilingView = view.viewType === "ceiling_plan";
  const taggedHere = new Set((documentIndex(model).itemsByOwner.get(view.id) ?? []).flatMap((i) => (i.tag && !i.deleted ? [i.tag.elementId] : [])));
  // Space-only plans read the level’s space index below.
  const own = needCandidates ? levelElements(model, view) : [];
  const reachedList = needCandidates ? otherLevelReach(model, view) : [];
  const reached = new Map<string, number>(reachedList.map((x) => [x.el.id, x.floorMm]));
  const others = reachedList.map((x) => x.el);
  const aboveCut = needCandidates ? planCutLeavesOut(model, view) : null;
  const listed = others.length === 0 ? own : [...own, ...others];
  const outsideRange = needCandidates ? planHeightRangeExcludes(model, view) : null;
  const level = viewModelLevel(model, view.props?.level, view.props?.levelElevationMm);
  const floor = level?.elevationMm ?? view.props?.levelElevationMm ?? 0;
  const candidates = aboveCut || outsideRange ? listed.filter((el) =>
    !aboveCut?.(el) && planLayoutRange(model, view, el, reached, outsideRange, floor) !== "hidden",
  ) : listed;
  const display = displayOf(model, view);
  const shownAs = organizationDisplay(model, view);
  const symScale = view.props?.symbolScale ?? 1;
  const taken = new PartLabelIndex(frame.scale, frame.rotationDeg);
  const toPaper = toPaperOverride ?? ((q: Vec2): Vec2 => modelToPaper(frame, q));
  const p = painter([], [], [], frame, view, viewCropAndWindow(model, view).crop, []);
  const markParts: { readonly el: PartInstance; readonly planSymbol: boolean | null; readonly detail: DetailLevel }[] = [];
  seedPartLabelObstacles(model, view, p, frame, display, shownAs, candidates, taken, symScale, (el, look) => {
    if (!marksShown || !partAnchorVisible(p, el.position)) return;
    const pt = model.elements[el.typeId];
    const displayMark = autoPartMark(model, el, view.props?.typeMarkFallback);
    if (!displayMark || taggedHere.has(el.id) || !marked(el)) return;
    if (view.props?.hideDeviceMarks === true) {
      if (pt?.kind === "part_type" && isRepetitiveDevicePartCategory(pt.definition.category)) return;
    }
    markParts.push({ el, planSymbol: look.planSymbol, detail: look.detailLevel ?? display.detail });
  });
  const runLayout = computeViewRunLayout(model, view, frame, display, shownAs, candidates, ceilingView, floor, reached);
  const runLines = planLineObstacles(model, view, p, frame, display, shownAs, candidates, runLayout);
  const runOffsets = runLayout.offsets;
  const callouts = stackedCallouts(model, p, view, runLayout.groups);
  const showCodes = view.props?.showLineCodes !== false;
  const hits: AutoPartMarkHit[] = [];
  const noop = () => {};
  // Helper for baseline-anchored SVG text (`textIn`): visual glyphs sit above baseline `at.y`
  // from `at.y - sizeMm` (cap top) to `at.y + sizeMm * 0.24` (descender).
  const baselineBox = (at: Vec2, text: string, sizeMm: number, padX: number, padY: number) => {
    const halfW = Math.max(sizeMm * 0.65, text.length * sizeMm * 0.34) + padX;
    return {
      min: { x: at.x - halfW, y: at.y - sizeMm * 1.04 - padY },
      max: { x: at.x + halfW, y: at.y + sizeMm * 0.24 + padY },
    };
  };
  const pushHit = (id: string, text: string, modelAt: Vec2, sizeMm: number, template: NonNullable<AutoPartMarkHit["template"]>, allowLeader: boolean) => {
    if (!text || !inside(p, modelAt)) return;
    const at = toPaper(modelAt);
    hits.push({
      partId: id,
      text,
      at,
      box: baselineBox(at, text, sizeMm, 0.7, 0.45),
      partAt: at,
      template,
      allowLeader,
    });
  };
  // 1. Run labels FIRST (matches `drawView`'s exact `taken` order: runs populate `takenPartBoxes` before `flushParts()`).
  const roomNames = runsLabeled ? labelCoverIn(model, view).names() : undefined;
  if (runsLabeled || (showCodes && (markParts.length > 0 || centersOnly || moved))) {
    const labels = planRunLabels(p, taken, runLines, runLayout, centersOnly ?? new Map());
    for (const el of candidates) {
      if (el.kind !== "run_segment" || leftOutOfDisciplineView(view, el, model.elements)) continue;
      const withSize = runsLabeled && !taggedHere.has(el.id) && !callouts.runIds.has(el.id);
      const look = elementLook(model, view, el);
      if (!look.visible || !shownAs(el).visible) continue;
      const effectiveDetail = look.detailLevel ?? display.detail;
      const code = showCodes ? runLineCode(model.elements, el) : undefined;
      if (!withSize && !code) continue;
      const displayOffset = runOffsets.get(el.id);
      const endOffs = runLayout.endpointOffsets.get(el.id);
      const runTemplate: NonNullable<AutoPartMarkHit["template"]> = el.domain === "pipe" ? "pipe_size" : "auto";
      const runLabelText = withSize ? autoRunLabel(model, el) : undefined;
      drawRunSegment(
        model,
        el,
        noop,
        withSize ? (at, text, size) => pushHit(el.id, text, at, size, runTemplate, true) : null,
        frame.scale,
        {
          detail: effectiveDetail,
          singleLineBelowMm: look.singleLineBelowMm,
          fittingHidden: f => hiddenById(view.props, f.id),
          ...(code ? { lineCode: code, inlineText: labels.reserve.bind(null, el) } : {}),
          fittingIsSingleLine: (f) => {
            const style = elementLook(model, view, f);
            return isSingleLineRun(f.domain, f.ports[0]?.size ?? el.size, style.detailLevel ?? display.detail, style.singleLineBelowMm);
          },
          deferLabel: labels.defer,
          ...(displayOffset ? { displayOffset } : {}),
          ...(endOffs?.start ? { startDisplayOffset: endOffs.start } : {}),
          ...(endOffs?.end ? { endDisplayOffset: endOffs.end } : {}),
          ...(runLabelText ? { labelText: runLabelText } : {}),
          ...(view.props?.runLabelMoves?.[el.id] ? { labelMove: view.props.runLabelMoves[el.id], handPlaced: labels.byHand(undefined, moved && ((which, spot) => moved(el.id, which, spot))) } : {}),
          takenBoxes: taken,
          ...(roomNames ? { roomNames } : {}),
          clipBounds: { min: p.min, max: p.max },
          symbolScale: symScale,
        },
      );
    }
    labels.finish();
  }
  if (centersOnly) return [];
  // 2. Part marks SECOND (matches `drawView`'s `flushParts()`).
  const coveringRuns = marksShown ? labelCoverIn(model, view).coveringRuns() : undefined;
  for (const dp of markParts) {
    drawPartSymbol(model, dp.el, noop, noop, dp.planSymbol, dp.detail, {
      typeMarkFallback: view.props?.typeMarkFallback,
      scale: frame.scale,
      symbolScale: symScale,
      showMark: true,
      takenBoxes: taken,
      markFits: (at, text, size, width) => textFits(p, at, text, size, "middle", width),
      ...(coveringRuns ? { coveringRuns } : {}),
      ...(runLines ? { runLines } : {}),
      onMarkPlaced: (m) => {
        const at = toPaper(m.at);
        hits.push({
          partId: m.partId,
          text: m.text,
          at,
          box: baselineBox(at, m.text, m.sizeMm, 0.5, 0.4),
          partAt: toPaper(dp.el.position),
        });
      },
    });
  }
  // 3. Rooms, spaces, and ceilings.
  const hitLabel = (space: Extract<BimElement, { kind: "room" | "space" }>, anchor: Vec2) => {
    // Project each visible baseline separately, including in a rotated view.
    const text: string[] = [];
    let box: ReturnType<typeof baselineBox> | undefined;
    for (const line of spaceLabelLines(model, space, anchor, p.scale, p.page.turnDeg, view.props?.roomLabelFormat)) {
      if (!textFits(p, line.at, line.text, line.sizeMm, "middle")) continue;
      text.push(line.text);
      const bounds = baselineBox(toPaper(line.at), line.text, line.sizeMm, 0.7, 0.45);
      if (!box) box = bounds;
      else {
        box.min.x = Math.min(box.min.x, bounds.min.x);
        box.min.y = Math.min(box.min.y, bounds.min.y);
        box.max.x = Math.max(box.max.x, bounds.max.x);
        box.max.y = Math.max(box.max.y, bounds.max.y);
      }
    }
    if (!box) return;
    const at = toPaper(anchor);
    hits.push({ partId: space.id, text: text.join(" "), at, box, partAt: at, template: "auto", allowLeader: false });
  };
  if (level && spacesShown) {
    for (const space of spacesOnLevel(model.elements, level.id)) {
      if (taggedHere.has(space.id) || leftOutOfDisciplineView(view, space) || hidden(model, view, space) || !shownAs(space).visible) continue;
      const anchor = spaceLabelAnchorInView(model, view, space);
      if (!anchor) continue;
      hitLabel(space, anchor);
    }
  }
  for (const el of candidates) {
    if (taggedHere.has(el.id) || leftOutOfDisciplineView(view, el, model.elements)) continue;
    const look = elementLook(model, view, el);
    if (!look.visible || !shownAs(el).visible) continue;
    if (el.kind === "room") {
      if (spacesShown && el.outline.length >= 3) hitLabel(el, centroidOf(el.outline));
    } else if (el.kind === "ceiling" && ceilingView && el.outline.length >= 3) {
      const mid = centroidOf(el.outline);
      pushHit(el.id, ceilingHeightText(el, unitSystemOf(model)), mid, 2.5, "mark", false);
    }
  }
  return hits;
}

/** Row pitch of the built-in title block's extra fields, mm: the roomy pitch, and the tightest that still keeps a value clear of the next row's rule. */
const TITLE_FIELD_PITCH_MM = 15;
const TITLE_FIELD_MIN_PITCH_MM = 11;

/**
 * Where the built-in title block puts its extra fields (#716): at the roomy pitch when they fit above the revision
 * table, closer together (down to 11 mm) when that makes them fit, and otherwise as many as fit, with the last row
 * kept for a "+n fields not shown" mark. `firstY`/`lastY` bound the rows' baselines.
 */
export function titleFieldLayout(keys: readonly string[], firstY: number, lastY: number): { readonly placed: readonly { readonly key: string; readonly y: number }[]; readonly omitted: readonly string[]; readonly markY: number | null } {
  if (keys.length === 0) return { placed: [], omitted: [], markY: null };
  const span = lastY - firstY;
  if (span < 0) return { placed: [], omitted: [...keys], markY: null };
  const rows = (pitch: number) => Math.floor(span / pitch) + 1;
  if (rows(TITLE_FIELD_PITCH_MM) >= keys.length) return { placed: keys.map((key, i) => ({ key, y: firstY + i * TITLE_FIELD_PITCH_MM })), omitted: [], markY: null };
  if (rows(TITLE_FIELD_MIN_PITCH_MM) >= keys.length) {
    const pitch = keys.length > 1 ? Math.min(TITLE_FIELD_PITCH_MM, span / (keys.length - 1)) : TITLE_FIELD_PITCH_MM;
    return { placed: keys.map((key, i) => ({ key, y: firstY + i * pitch })), omitted: [], markY: null };
  }
  // Not all fit even close together: fill all but the last row, which carries the mark.
  const fit = Math.max(0, rows(TITLE_FIELD_MIN_PITCH_MM) - 1);
  return {
    placed: keys.slice(0, fit).map((key, i) => ({ key, y: firstY + i * TITLE_FIELD_MIN_PITCH_MM })),
    omitted: keys.slice(fit),
    markY: firstY + fit * TITLE_FIELD_MIN_PITCH_MM - 3,
  };
}

/** Room down a built-in field for a wrapped value: from 0.3 mm under the field's line to 1 mm of descender room above the next field's rule. */
const FIELD_VALUE_HEIGHT_MM = 7.7;

/**
 * The built-in title block (no library row). Every value fits its slot through
 * `fitTitleBlockText` (`title-block-fit.ts`): PROJECT and SHEET TITLE wrap to a
 * second line, then shrink; the rest shrink on one line. Returns the values it
 * wrapped, shrank or could not fit, for the scene and Print Proof.
 */
function drawTitleBlockFor(prims: Primitive[], sheet: Sheet, paper: Vec2, opts: SheetDrawOptions): TitleBlockFitRecord[] {
  const small = paper.x < 600;
  const w = small ? 70 : 100;
  const x = paper.x - 12.7 - w;
  const top = 12.7;
  const bottom = paper.y - 12.7;
  const fields = sheet.props?.fields ?? {};
  const printed = titleBlockValues(sheet, opts);
  const fits: TitleBlockFitRecord[] = [];
  const room = w - 6;
  prims.push({ kind: "line", a: { x, y: top }, b: { x, y: bottom }, pen: "heavy" });
  const field = (y: number, labelText: string, value: string, size: number, key: string, lines = 1) => {
    prims.push({ kind: "line", a: { x, y: y - 6 }, b: { x: x + w, y: y - 6 }, pen: "thin" });
    prims.push({ kind: "text", at: { x: x + 3, y: y - 1.5 }, text: labelText, size: 1.8, anchor: "start" });
    if (!value) return;
    const fit = fitTitleBlockText(value, { widthMm: room, capMm: size, bold: true, ...(lines > 1 ? { heightMm: FIELD_VALUE_HEIGHT_MM, maxLines: lines } : {}) });
    // One line prints where it always did; wrapped lines start just under the field's line.
    const first = fit.lines.length > 1 ? y + 0.3 + fit.size : y + size + 1;
    fit.lines.forEach((line, i) => prims.push({ kind: "text", at: { x: x + 3, y: first + i * fit.pitchMm }, text: line, size: fit.size, anchor: "start", bold: true }));
    if (fit.wrapped || fit.shrunk || !fit.fits) fits.push({ field: key, text: value, lines: fit.lines, size: fit.size, nominalSize: size, minSize: Math.min(size, TITLE_BLOCK_MIN_CAP_MM), fits: fit.fits, at: { x: x + 3, y: first }, widthMm: room });
  };
  const centered = (key: string, value: string, y: number, nominal: number) => {
    const fit = fitTitleBlockText(value, { widthMm: room, capMm: nominal, bold: true });
    const at = { x: x + w / 2, y };
    if (fit.lines[0]) prims.push({ kind: "text", at, text: fit.lines[0], size: fit.size, anchor: "middle", bold: true });
    if (fit.shrunk || !fit.fits) fits.push({ field: key, text: value, lines: fit.lines, size: fit.size, nominalSize: nominal, minSize: TITLE_BLOCK_MIN_CAP_MM, fits: fit.fits, at, widthMm: room });
  };
  if (printed.firm) centered("firm_name", printed.firm, top + 14, small ? 4.5 : 6);
  field(top + 32, "PROJECT", printed.project, 3, "project_name", 2);
  field(top + 47, "PROJECT NO.", printed.projectNumber, 2.8, "project_number");
  field(top + 62, "SHEET TITLE", drawingCaps(sheet.title), 2.8, "sheet_title", 2);
  const extra = Object.keys(fields).filter((k) => !FIXED_FIELDS.has(k));
  const keys = [...FIELD_ORDER.filter((k) => fields[k]), ...extra.filter((k) => !(FIELD_ORDER as readonly string[]).includes(k)).sort()];
  const revisionsTop = drawRevisionTable(prims, sheet.props?.revisions ?? [], x, w, bottom - 70, small);
  const layout = titleFieldLayout(keys.filter((k) => fields[k]), top + 80, revisionsTop - 8);
  for (const { key, y } of layout.placed) field(y, FIELD_LABEL[key] ?? key.replace(/_/g, " ").toUpperCase(), fields[key] ?? "", 2.5, key);
  // #716: a field that doesn't fit is never dropped silently. The block says how many are left out, and the
  // `title-field-not-printing` lint names them.
  if (layout.omitted.length > 0 && layout.markY !== null) {
    const n = layout.omitted.length;
    prims.push({ kind: "text", at: { x: x + 3, y: layout.markY }, text: `+${n} FIELD${n === 1 ? "" : "S"} NOT SHOWN`, size: 1.8, anchor: "start", bold: true });
  }
  // The sheet's own issue revision (the last row of its revision table), not the model's save counter: a sheet is "Rev 3" because it was issued three times.
  const issued = sheet.props?.revisions?.at(-1);
  field(bottom - 62, "REVISION", issued ? issued.number : "NOT ISSUED", 2.5, "revision");
  prims.push({ kind: "line", a: { x, y: bottom - SHEET_NUMBER_BOX_MM }, b: { x: x + w, y: bottom - SHEET_NUMBER_BOX_MM }, pen: "medium" });
  prims.push({ kind: "text", at: { x: x + 3, y: bottom - 40 }, text: "SHEET NUMBER", size: 1.8, anchor: "start" });
  centered("sheet_number", sheet.number, bottom - 14, small ? 10 : 14);
  return fits;
}

/** The print hash of a sheet drawn from `model`, in colour or black only as its project prints. */
export function sheetPrintHash(model: ModelState, sheetId: string, projectName = ""): ContentDigest {
  // Proof can inspect review markups, but they are excluded from the native print.
  const scene = buildSheetSceneFor(model, sheetId, { projectName });
  return printSceneHash(scene, organizationOf(model).printBlackOnly);
}

// Bind the live sheet dependency here. Neither block rendering nor stored
// record validation imports the scene builder. Check sheets are excluded
// from the reference set before any recursive drawing can occur.
export const recordSetPlan = recordSetPlanWithHash.bind(undefined, sheetPrintHash);
export const recordSetChanges = recordSetChangesWithHash.bind(undefined, sheetPrintHash);
export const renderRecordSetTable = renderRecordSetTableWithHash.bind(undefined, sheetPrintHash);
export const renderTableBlock = renderTableBlockWithRecords.bind(undefined, renderRecordSetTable);
export const renderFieldBlock = renderFieldBlockWithRecords.bind(undefined, renderRecordSetTable);
export const fieldBlockTextBlock = fieldBlockTextBlockWithRecords.bind(undefined, renderRecordSetTable);
