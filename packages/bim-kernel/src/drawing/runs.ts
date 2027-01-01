import { drawingCaps } from "../annotation/drawing-caps";
import { add, dot, perp, scale, sub, unit } from "../geometry";
import { printedTextWidthMm, textMaskReach } from "./printed-text";
import { paperTextWidth } from "../annotation/text-layout";
import { INLINE_CODE_MM, inlineCount, inlineGapMm } from "../annotation/inline-codes";
import { partToWorld, type ResolvedSymbol } from "../parts";
import { flexPlanLines, flexPlanPoints } from "../routing/flex";
import { drawPartModelPlan } from "./part-plan-lines";
import { ringPoints, type ElementSolid } from "./solids";
import { cutsStraightEnd, drawsLibraryBody, fittingBody, segmentRings, segmentWidthAxis, straightPiece, type Ring } from "../routing/fittings/geometry";
import { resolveFitting } from "../routing/fittings/library";
import { MIN_LEAN_DEG, MIN_LEAN_SLACK_DEG } from "../routing/geometry";
import { resolveSegmentFlowDirection } from "../routing/flow-direction";
import { pipeBranchStyle, type PipeBranchStyle } from "../routing/pipe/families";
import { drawnWidth, hostedHalfLength } from "../routing/pipe/geometry";
import { sizeLabel, sizeWidth } from "../routing/rules";
import type { ModelState, PartInstance, RunFitting, RunSegment, Vec2 } from "../types";
import type { RunLabelMove } from "../documents";
import type { Pen } from "./sheet";
import { drawInsulationPlan } from "./insulation";
import { styleOfSystemId } from "../routing/system-graphics";
import { partClearances } from "../spatial";
import { clearanceLabel } from "../part-model/clearance";
import type { DetailLevel } from "../part-model/schema";
import { resolveTextStyle } from "../organization/model";
import {
  DEFAULT_SYMBOL_SCALE,
  arcPolyline,
  growBox,
  lineEndpoints,
  PageExtent,
  partPlanOutline,
  resolvePartPlan,
  type PartLabelBox,
  type PlanOutline,
} from "./part-outline";
import { boxInModel, pageAxes, pageBoxInWindow, UNTURNED, type PageAxes } from "./page-axes";

export { partPlanOutline, type PartLabelBox, type PlanOutline };

/**
 * Plan linework for routed runs and placed parts. Duct draws double-line at
 * its width; pipe and conduit draw single-line, with the system's line type.
 * Vertical pieces (drops and rises) draw as their cross-section with a
 * diagonal. Fittings close the linework where pieces meet.
 */

export interface TextDrawStyle {
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly fontFamily?: string;
  readonly mask?: boolean;
  readonly color?: string;
  /** Counter-clockwise rotation angle in model space (degrees) when text turns with an element. */
  readonly rotationDeg?: number;
}

export type LineFn = (a: Vec2, b: Vec2, pen: Pen, dash?: number[]) => void;
export type TextFn = (at: Vec2, text: string, size: number, anchor?: "start" | "middle" | "end", style?: TextDrawStyle) => void;
/** Emits a rotated inline label; returns true when it fit and was placed (so the caller cuts a gap in the line only when placed). */
export type InlineTextFn = (at: Vec2, text: string, size: number, rotationDeg: number, gapMm: number, snug: boolean, force?: boolean) => boolean;

/** What became of a label a person moved: where they put it, the nearest spot that prints it whole and clear, or outside the crop. */
export type MovedLabelSpot = "placed" | "nudged" | "outside_crop";

/** How a plan prints the labels a person moved. They always print unless they are outside the crop, or their whole run is. */
export interface HandPlacedLabels {
  /** Whether a label centred here is in the view's crop. */
  readonly inCrop: (at: Vec2) => boolean;
  /** Which way is up for lettering that runs along `u`, as it reads on the page. */
  readonly up: (u: Vec2) => Vec2;
  /** Print a code off its line, over whatever is there. Where its centre landed (moved in from the crop's edge if it crossed it), or null outside the crop. */
  readonly codeBeside: (at: Vec2, text: string, size: number, rotationDeg: number, gapMm: number) => Vec2 | null;
  /** The same for a size label's anchor; it doesn't print it. */
  readonly sizeSpot: (at: Vec2, text: string, size: number) => Vec2 | null;
  /** Told of each moved label: which code (from the run's start), or its size. */
  readonly placed?: (which: number | "size", spot: MovedLabelSpot) => void;
}
export type FillFn = (points: readonly Vec2[], grey: number) => void;

type IndexedObstacle = PartLabelBox & { readonly line?: readonly [Vec2, Vec2]; readonly stroke?: number; readonly runId?: string };

/**
 * Spatial hash index for occupied label/symbol boxes — O(1) average lookup so large plans stay linear.
 * Its boxes are square to the page (`page`), as the words are, not to the model of a turned plan.
 */
export class PartLabelIndex {
  /** The axes every box in here is on. */
  readonly page: PageAxes;
  private readonly cellSize: number;
  private readonly cells = new Map<string, IndexedObstacle[]>();

  constructor(viewScale = DEFAULT_SYMBOL_SCALE, turnDeg = 0) {
    this.page = pageAxes(turnDeg);
    this.cellSize = Math.max(20 * viewScale, 500);
  }

  private range(box: PartLabelBox): readonly [number, number, number, number] {
    const cs = this.cellSize;
    return [Math.floor(box.min.x / cs), Math.floor(box.max.x / cs), Math.floor(box.min.y / cs), Math.floor(box.max.y / cs)];
  }

  /** Store a leg, its ends on the page, once and test its actual line, rather than filling a diagonal with boxes.
   * Split long legs only to bound the number of hash cells covered by each piece. */
  addSegment(a: Vec2, b: Vec2, stroke?: number, runId?: string): void {
    const dx = b.x - a.x, dy = b.y - a.y;
    const count = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / (4 * this.cellSize)));
    let from = a;
    for (let i = 1; i <= count; i++) {
      const to = i === count ? b : { x: a.x + dx * (i / count), y: a.y + dy * (i / count) };
      this.add({
        min: { x: Math.min(from.x, to.x), y: Math.min(from.y, to.y) },
        max: { x: Math.max(from.x, to.x), y: Math.max(from.y, to.y) },
        line: [from, to],
        ...(stroke !== undefined ? { stroke } : {}),
        ...(runId !== undefined ? { runId } : {}),
      });
      from = to;
    }
  }

  add(box: IndexedObstacle): void {
    const [x0, x1, y0, y1] = this.range(box);
    // Guard against huge boxes (e.g. long perimeter walls) spanning hundreds of cells: clamp cell span.
    const spanX = Math.min(x1 - x0, 64);
    const spanY = Math.min(y1 - y0, 64);
    for (let x = x0; x <= x0 + spanX; x++) {
      for (let y = y0; y <= y0 + spanY; y++) {
        const k = `${x},${y}`;
        let list = this.cells.get(k);
        if (!list) {
          list = [];
          this.cells.set(k, list);
        }
        list.push(box);
      }
    }
  }

  private visitOverlaps(box: PartLabelBox, found: (other: IndexedObstacle) => boolean): boolean {
    const [x0, x1, y0, y1] = this.range(box);
    let inModel: PartLabelBox | undefined;
    const meets = (other: IndexedObstacle) =>
      boxesOverlap(box, other) &&
      (!other.inModel || boxesOverlap((inModel ??= boxInModel(this.page, box)), other.inModel)) &&
      (!other.line || visibleParamRange(...other.line, box) !== null);
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const list = this.cells.get(`${x},${y}`);
        if (!list) continue;
        for (const other of list) if (meets(other) && found(other)) return true;
      }
    }
    return false;
  }

  /** Visit numbered strokes that meet the box. A stroke spanning cells can be visited more than once. */
  visitStrokes(box: PartLabelBox, visit: (stroke: number, a: Vec2, b: Vec2) => void): void {
    this.visitOverlaps(box, other => {
      if (other.stroke !== undefined && other.line) visit(other.stroke, ...other.line);
      return false;
    });
  }

  overlaps(box: PartLabelBox, exceptRun?: string): boolean {
    return this.visitOverlaps(box, (other) => exceptRun === undefined || other.runId !== exceptRun);
  }

  /** Whether the box covers printed words (a mark, a tag, a size label, a room name); linework doesn't count. */
  overlapsWords(box: PartLabelBox, segment?: readonly [Vec2, Vec2]): boolean {
    return this.visitOverlaps(box, (other) => other.words === true && (!segment || visibleParamRange(...segment, other) !== null));
  }

  /** Only used for congested labels. An obstacle spanning multiple cells counts once. */
  overlapArea(box: PartLabelBox): number {
    let area = 0;
    const seen = new Set<PartLabelBox>();
    this.visitOverlaps(box, (other) => {
      if (!seen.has(other)) {
        seen.add(other);
        area += (Math.min(box.max.x, other.max.x) - Math.max(box.min.x, other.min.x)) *
          (Math.min(box.max.y, other.max.y) - Math.max(box.min.y, other.min.y));
      }
      return false;
    });
    return area;
  }
}

export type PartLabelStore = PartLabelIndex | PartLabelBox[];

/** The page a store's boxes are on. A plain list is for a drawing that isn't turned. */
const pageOf = (store: PartLabelStore | undefined): PageAxes => (store instanceof PartLabelIndex ? store.page : UNTURNED);

function addLabelBox(store: PartLabelStore | undefined, box: PartLabelBox): void {
  if (!store) return;
  if (store instanceof PartLabelIndex) store.add(box);
  else store.push(box);
}

function overlapsLabelStore(store: PartLabelStore, box: PartLabelBox): boolean {
  if (store instanceof PartLabelIndex) return store.overlaps(box);
  return store.some((t) => boxesOverlap(box, t));
}

function overlapsWordsInStore(store: PartLabelStore, box: PartLabelBox, segment?: readonly [Vec2, Vec2]): boolean {
  if (store instanceof PartLabelIndex) return store.overlapsWords(box, segment);
  return store.some((t) => t.words === true && boxesOverlap(box, t) && (!segment || visibleParamRange(...segment, t) !== null));
}

/** The same box, marked as printed words. */
const asWords = (box: PartLabelBox): PartLabelBox => ({ min: box.min, max: box.max, words: true });

/** Diagnostic emitted when a part's automatic mark could not be placed on any permitted candidate spot. */
export interface UnresolvedPartMark {
  readonly partId: string;
  readonly text: string;
  readonly reason: "no_fitting_candidate";
  readonly candidatesTried: number;
  readonly rejectedByCrop: number;
  readonly viewId?: string;
}

export interface DrawPartSymbolOptions {
  readonly missingPlanParts?: string[];
  /** Leave out the body seen from above, whose own edges are tested for what hides them. */
  readonly noHiddenLines?: boolean;
  /** A matching plan already resolved for this draw pass when choosing paint order. */
  readonly resolvedPlan?: ReturnType<typeof resolvePartPlan>;
  /** View scale (model mm per paper mm). Used to size paper-space symbols and smart label offsets. Default 48. */
  readonly scale?: number;
  /** View-level multiplier for paper-space symbols and `minPaperMm` floors (0.5–3.0). Default 1. */
  readonly symbolScale?: number;
  /** Whether to draw the part's automatic mark. Set to false when a real tag is placed on the part or tags are hidden. Default true. */
  readonly showMark?: boolean;
  /** Whether a part with no mark of its own prints its type's (`ViewProps.typeMarkFallback`). Default true. */
  readonly typeMarkFallback?: boolean;
  /** Filled polygon callback (grey 1 = opaque white mask, 0 = solid black fill). */
  readonly fill?: FillFn;
  /** True vector circle outline callback (center and radius in model mm). When omitted, circles fall back to polygon line segments. */
  readonly circle?: (center: Vec2, radius: number, pen: Pen) => void;
  /** Occupied label/symbol boxes in model mm, square to the page, so auto-placed marks avoid colliding with symbols and each other. */
  readonly takenBoxes?: PartLabelStore;
  /** Runs that print over a mark: a mark takes a spot clear of them when it has one. */
  readonly coveringRuns?: PartLabelIndex;
  /** Lines of single-line runs on the plan: a mark takes a spot clear of them when it has one, as for `coveringRuns`. */
  readonly runLines?: Pick<PartLabelIndex, "overlaps">;
  /** Whether a candidate baseline and its printed width fit the view's annotation crop. */
  readonly markFits?: (baseline: Vec2, text: string, sizeMm: number, width: number) => boolean;
  /** Optional sink notified whenever an automatic part mark is placed (used for interactive mark picking/dragging). */
  readonly onMarkPlaced?: (mark: { readonly partId: string; readonly text: string; readonly at: Vec2; readonly sizeMm: number }) => void;
  /** Optional sink notified when an automatic part mark is omitted because no permitted candidate fit. */
  readonly onMarkUnresolved?: (mark: UnresolvedPartMark) => void;
  /** Skip per-part clearance rendering when the caller batches and merges clearances across all visible parts. */
  readonly skipClearances?: boolean;
}

/** What a part's automatic mark says: its own mark, else its type's unless the view leaves that out. "" prints none. */
export function autoPartMark(model: Pick<ModelState, "elements">, part: PartInstance, typeMarkFallback = true): string {
  if (part.mark || !typeMarkFallback) return part.mark ?? "";
  const type = model.elements[part.typeId];
  return type?.kind === "part_type" ? (type.definition.typeMark ?? "") : "";
}

export interface RunDrawOptions {
  /** Draw a vertical's true cross-section when the caller needs an isolated
   * run outline. Standard plans leave the rise/drop symbol to the fitting. */
  readonly verticalProfile?: boolean;
  /** Where the plan prints its room names: a crowded size label steps further out before covering one. */
  readonly roomNames?: PartLabelIndex;
  /** Resolved detail level for this run (category override ?? view detailLevel). */
  readonly detail?: DetailLevel;
  /** Runs narrower than this nominal width (mm) draw single-line; at or above draw double-line. */
  readonly singleLineBelowMm?: number | null;
  /** Inline repeating service code ("CW", "SAN", "G") for single-line runs; undefined suppresses. */
  readonly lineCode?: string;
  /** Rotated text callback for inline service codes; returns true when emitted. */
  readonly inlineText?: InlineTextFn;
  /** Default pen for single-line runs when the system has no weight override. */
  readonly singleLinePen?: Pen;
  /** Optional model-space crop bounds so very long runs only iterate visible inline labels. */
  readonly clipBounds?: { readonly min: Vec2; readonly max: Vec2 };
  /** Omitted symbols must not clip the centreline of a visible neighbouring run. */
  readonly fittingHidden?: (f: RunFitting) => boolean;
  /** Optional resolver for a connected fitting's own single-line decision (handles mismatched category overrides). */
  readonly fittingIsSingleLine?: (f: RunFitting) => boolean;
  /** Optional 2D plan-only perpendicular display offset (model mm) for separating vertically stacked single-line runs without moving 3D geometry. */
  readonly displayOffset?: Vec2;
  /** Optional start-endpoint display offset override (model mm) when a linked fitting shifted differently from this segment. */
  readonly startDisplayOffset?: Vec2;
  /** Optional end-endpoint display offset override (model mm) when a linked fitting shifted differently from this segment. */
  readonly endDisplayOffset?: Vec2;
  /** Optional normalized [t0, t1] break intervals along a single-line segment where a higher run crosses over it. */
  readonly crossingGaps?: readonly (readonly [number, number])[];
  /** A floor plan can defer a double-line rise until its visible top is known. */
  readonly riseSymbol?: (symbol: RiseDropSymbolOptions, legId?: string) => void;
  /** Optional true vector circle callback for rise/drop transitions so circles never look faceted. */
  readonly circle?: (center: Vec2, radius: number, pen: Pen) => void;
  /** Optional shared obstacle index so run labels avoid colliding with marks and symbols. */
  readonly takenBoxes?: PartLabelIndex;
  /** Where a person moved this run's labels in this view (`ViewProps.runLabelMoves`). */
  readonly labelMove?: RunLabelMove;
  /** How the moved ones print. */
  readonly handPlaced?: HandPlacedLabels;
  /** Plans postpone movable labels until every run's fixed inline codes are known. */
  readonly deferLabel?: (place: (codes: PartLabelIndex) => void) => void;
  /** Annotative symbol scale multiplier (`ViewProps.symbolScale`, default `1`): scales schematic fitting ticks, elbow radii, and rise/drop symbols uniformly across all run trades. */
  readonly symbolScale?: number;
  /** Optional formatted auto-label text (e.g. from the model's default pipe `TagStyle`) replacing the default `sizeLabel(seg.size)`. */
  readonly labelText?: string;
  /** Whether to draw run and fitting insulation graphics in plan (default `true`). */
  readonly showInsulation?: boolean;
}

const plan = (p: { x: number; y: number }): Vec2 => ({ x: p.x, y: p.y });
/** What a unit direction may reach in plan and still count as upright: the least a run may lean (`MIN_LEAN_DEG`). */
const UPRIGHT_REACH = Math.sin(((MIN_LEAN_DEG - MIN_LEAN_SLACK_DEG) * Math.PI) / 180);
/** A port that faces straight up or down. A leaning run is drawn as the slope it is, never with a riser's symbol. */
const isPlumb = (d: { x: number; y: number; z: number }): boolean => Math.hypot(d.x, d.y) < UPRIGHT_REACH && Math.abs(d.z) > 0.85;
const flatDir = (d: { x: number; y: number; z: number }): boolean => !isPlumb(d);

/** Paper-mm schematic symbol radii, scaled by `scaleMmPerPaperMm` into model mm. */
const SCHEMATIC_TICK_HALF_MM = 1.25;
const SCHEMATIC_FITTING_OFFSET_MM = 1.8;
const SCHEMATIC_NODE_RADIUS_MM = 1.5;

/**
 * Domain-neutral single-line vs double-line rule:
 * - If a category/service sets `singleLineBelowMm`, runs narrower than that
 *   threshold draw single-line and runs at or above draw double-line.
 * - Otherwise: Coarse = all single-line; Medium = air runs double-line, other
 *   runs single-line schematic; Fine = all double-line.
 */
const BEND_FITTING: RunFitting["fittingType"] = "elbow";
const BRANCH_TAP_FITTING: RunFitting["fittingType"] = "tap";
export function isSingleLineRun(domain: RunSegment["domain"], size: RunSegment["size"] | undefined, detail: DetailLevel = "medium", singleLineBelowMm: number | null = null): boolean {
  if (singleLineBelowMm !== null && singleLineBelowMm !== undefined) {
    if (singleLineBelowMm <= 0) return false;
    return size ? sizeWidth(size) < singleLineBelowMm : detail !== "fine";
  }
  if (detail === "coarse") return true;
  if (detail === "fine") return false;
  return domain !== "duct";
}

/** Whether a section or elevation draws this run as its centreline, which hides nothing. */
export function drawsCentreline(solid: ElementSolid, look: { readonly singleLineBelowMm: number | null }, detail: DetailLevel): boolean {
  if (!solid.centerline || solid.centerline.length === 0) return false;
  if (solid.category !== "duct" && solid.category !== "duct_fitting" && solid.category !== "pipe") return false;
  if (look.singleLineBelowMm !== null) return look.singleLineBelowMm > 0 && (solid.sizeMm ?? 0) < look.singleLineBelowMm;
  return isSingleLineRun(solid.category === "pipe" ? "pipe" : "duct", solid.sizeMm !== undefined ? { shape: "round", diameter: solid.sizeMm } : undefined, detail, null);
}

/** The system's line pattern and weight (system-graphics.ts): vent dashed, cold water dash-dot, gas long dash, or the system's own. */
export function systemLine(model: ModelState, systemId: string): { readonly dash: number[] | undefined; readonly weight: Pen | undefined } {
  const style = styleOfSystemId(model.elements, systemId);
  return { dash: style?.dash ? [...style.dash] : undefined, weight: style?.weight };
}

const RECT_HIDDEN_DASH: readonly number[] = [1.4, 0.9];

/** Five standard vertical-transition plan symbols (discipline-neutral, single-line and double-line). */
export type RiseDropKind = "elbow_up" | "elbow_down" | "tee_up" | "tee_down" | "up_and_down";

export interface RiseDropSymbolOptions {
  readonly kind: RiseDropKind;
  readonly center: Vec2;
  /** Unit horizontal axis in plan: for elbows points along the incoming horizontal leg; for tees points along the passing run. */
  readonly axis: Vec2;
  /** True for coarse/single-line schematic; false for fine/double-line physical width. */
  readonly singleLine: boolean;
  /** Cross-section profile: "round" (circular/oval) or "rect" (rectangular). */
  readonly shape: "round" | "rect";
  /** Outer radius (round) or half-width along `widthAxis` (rect) in model mm. */
  readonly radius: number;
  /** Half-depth perpendicular to `widthAxis` for rectangular profiles (model mm; defaults to `radius`). */
  readonly halfDepth?: number;
  /** Optional width axis for rectangular profiles (defaults to `perp(axis)`). */
  readonly widthAxis?: Vec2;
  /** View scale (model mm per paper mm) for paper-sized dots and hidden-arc dash pitch. */
  readonly scaleMmPerPaperMm: number;
  readonly pen: Pen;
  readonly line: LineFn;
  readonly circle?: (center: Vec2, radius: number, pen: Pen) => void;
}

function circle(center: Vec2, r: number, line: LineFn, pen: Pen, circleFn?: (c: Vec2, radius: number, p: Pen) => void): void {
  if (circleFn) {
    circleFn(center, r, pen);
    return;
  }
  const n = 24;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const b = ((i + 1) / n) * Math.PI * 2;
    line({ x: center.x + r * Math.cos(a), y: center.y + r * Math.sin(a) }, { x: center.x + r * Math.cos(b), y: center.y + r * Math.sin(b) }, pen);
  }
}

function drawArc(center: Vec2, r: number, startRad: number, sweepRad: number, line: LineFn, pen: Pen, steps?: number): void {
  const n = steps ?? Math.max(8, Math.ceil(Math.abs(sweepRad) / (Math.PI / 12)));
  let prev: Vec2 = { x: center.x + r * Math.cos(startRad), y: center.y + r * Math.sin(startRad) };
  for (let i = 1; i <= n; i++) {
    const a = startRad + (sweepRad * i) / n;
    const next: Vec2 = { x: center.x + r * Math.cos(a), y: center.y + r * Math.sin(a) };
    line(prev, next, pen);
    prev = next;
  }
}

/** Smooth curved hidden/dashed circular arc with evenly spaced dash arcs along the circumference. */
function drawDashedArc(center: Vec2, r: number, startRad: number, sweepRad: number, line: LineFn, pen: Pen, scaleMmPerPaperMm: number): void {
  const arcLen = Math.abs(sweepRad) * r;
  if (arcLen < 1e-3) return;
  const pitch = Math.max(1e-3, 1.9 * scaleMmPerPaperMm);
  const count = Math.max(3, Math.round(arcLen / pitch));
  const stepAngle = sweepRad / count;
  const duty = 0.58;
  for (let i = 0; i < count; i++) {
    const a0 = startRad + (i + (1 - duty) * 0.5) * stepAngle;
    const dashSweep = stepAngle * duty;
    drawArc(center, r, a0, dashSweep, line, pen, 2);
  }
}

/**
 * True solid circular center dot for single-line rise symbols.
 * Uses a heavy-stroked concentric circle whose centerline radius (<= 0.20 mm paper)
 * is smaller than half the heavy stroke width (0.35 mm paper), yielding a 100% solid
 * true vector circle in SVG, Canvas, and PDF with zero crosshairs or square artifacts.
 */
function drawSolidDot(center: Vec2, outerR: number, scaleMmPerPaperMm: number, line: LineFn, circleFn?: (c: Vec2, radius: number, p: Pen) => void): void {
  const rDot = Math.min(outerR * 0.18, 0.2 * scaleMmPerPaperMm);
  if (rDot <= 1e-4) return;
  circle(center, rDot, line, "heavy", circleFn);
}

/** Classic fine-detail S-curve (yin-yang) interior divider for round vertical rise symbols. */
function drawSCurve(center: Vec2, r: number, axis: Vec2, line: LineFn, pen: Pen): void {
  const u = Math.hypot(axis.x, axis.y) > 1e-6 ? unit(axis) : { x: 1, y: 0 };
  const n = perp(u);
  const base = Math.atan2(u.y, u.x);
  const halfR = r * 0.5;
  const cTop = add(center, scale(n, halfR));
  const cBot = add(center, scale(n, -halfR));
  drawArc(cTop, halfR, base - Math.PI / 2, Math.PI, line, pen, 10);
  drawArc(cBot, halfR, base + Math.PI / 2, Math.PI, line, pen, 10);
}

/** Classify a vertical-transition fitting into one of the five standard rise/drop topologies, or null if purely horizontal. */
export function classifyRiseDrop(model: ModelState, f: RunFitting): { readonly kind: RiseDropKind; readonly axis: Vec2 } | null {
  let upCount = 0;
  let downCount = 0;
  const flatPorts = f.ports.filter((pt) => flatDir(pt.direction));
  for (const pt of f.ports) {
    if (!flatDir(pt.direction)) {
      if (pt.direction.z > 0.5) upCount += 1;
      else if (pt.direction.z < -0.5) downCount += 1;
    }
  }
  if (upCount === 0 && downCount === 0) return null;

  const hostSeg = f.host ? model.elements[f.host.segmentId] : undefined;
  const hasHostTrunk = hostSeg?.kind === "run_segment" && !vertical(hostSeg);
  let axis: Vec2 = { x: 1, y: 0 };
  const [flatPort] = flatPorts;
  if (flatPort) {
    axis = unit(plan(flatPort.direction));
  } else if (hasHostTrunk && hostSeg.kind === "run_segment") {
    axis = unit(sub(plan(hostSeg.end), plan(hostSeg.start)));
  }

  let kind: RiseDropKind;
  if (upCount > 0 && downCount > 0) {
    kind = "up_and_down";
  } else if (f.fittingType === BEND_FITTING && !hasHostTrunk && flatPorts.length <= 1) {
    kind = upCount > 0 ? "elbow_up" : "elbow_down";
  } else {
    kind = upCount > 0 ? "tee_up" : "tee_down";
  }
  return { kind, axis };
}

/**
 * Industry-standard plan rise/drop symbol drawer (discipline-neutral):
 * handles all five vertical transition cases (elbow_up, elbow_down, tee_up,
 * tee_down, up_and_down) across coarse/single-line and fine/double-line modes
 * for both round and rectangular cross-sections.
 */
export function drawRiseDropSymbol(opts: RiseDropSymbolOptions): void {
  const { kind, center, singleLine, shape, radius, scaleMmPerPaperMm, pen, line, circle: circleFn } = opts;
  const u = Math.hypot(opts.axis.x, opts.axis.y) > 1e-6 ? unit(opts.axis) : { x: 1, y: 0 };
  const n = perp(u);

  if (shape === "rect") {
    const rawWa = opts.widthAxis && Math.hypot(opts.widthAxis.x, opts.widthAxis.y) > 1e-6 ? unit(opts.widthAxis) : n;
    let ha = perp(rawWa);
    // Align ha along the incoming horizontal axis so the hidden near edge sits cleanly under the passing run.
    if (ha.x * u.x + ha.y * u.y < 0) ha = scale(ha, -1);
    const hw = radius;
    const hh = opts.halfDepth ?? radius;
    const at = (sw: number, sh: number): Vec2 => add(center, { x: rawWa.x * sw * hw + ha.x * sh * hh, y: rawWa.y * sw * hw + ha.y * sh * hh });
    const c0 = at(-1, -1); // far-left
    const c1 = at(1, -1); // far-right
    const c2 = at(1, 1); // near-right (incoming side)
    const c3 = at(-1, 1); // near-left (incoming side)
    const dash = [...RECT_HIDDEN_DASH];

    switch (kind) {
      case "elbow_up":
      case "tee_up": {
        line(c0, c1, pen);
        line(c1, c2, pen);
        line(c2, c3, pen);
        line(c3, c0, pen);
        line(c0, c2, "thin");
        // Parallel half-shading inside triangle (c0, c1, c2) so rise reads immediately vs drop.
        for (const t of [0.25, 0.5, 0.75]) {
          const pA = { x: c1.x + (c0.x - c1.x) * t, y: c1.y + (c0.y - c1.y) * t };
          const pB = { x: c1.x + (c2.x - c1.x) * t, y: c1.y + (c2.y - c1.y) * t };
          line(pA, pB, "thin");
        }
        return;
      }
      case "elbow_down": {
        // Horizontal run passes over the turn down: near edge and X diagonals are hidden/dashed.
        line(c0, c1, pen);
        line(c1, c2, pen);
        line(c2, c3, "thin", dash);
        line(c3, c0, pen);
        line(c0, c2, "thin", dash);
        line(c1, c3, "thin", dash);
        return;
      }
      case "tee_down": {
        // Straight horizontal run continues uninterrupted over the drop: full hidden outline + hidden X.
        line(c0, c1, "thin", dash);
        line(c1, c2, "thin", dash);
        line(c2, c3, "thin", dash);
        line(c3, c0, "thin", dash);
        line(c0, c2, "thin", dash);
        line(c1, c3, "thin", dash);
        return;
      }
      case "up_and_down": {
        line(c0, c1, pen);
        line(c1, c2, pen);
        line(c2, c3, pen);
        line(c3, c0, pen);
        line(c0, c2, "thin");
        line(c1, c3, "thin");
        // Bisecting centerline and inner concentric rectangle identify through-riser (up & down).
        const mL = { x: (c0.x + c3.x) / 2, y: (c0.y + c3.y) / 2 };
        const mR = { x: (c1.x + c2.x) / 2, y: (c1.y + c2.y) / 2 };
        line(mL, mR, "thin");
        const s = 0.55;
        const i0 = at(-s, -s);
        const i1 = at(s, -s);
        const i2 = at(s, s);
        const i3 = at(-s, s);
        line(i0, i1, "thin");
        line(i1, i2, "thin");
        line(i2, i3, "thin");
        line(i3, i0, "thin");
        return;
      }
    }
  }

  // Round / circular cross-section
  const theta = Math.atan2(u.y, u.x);
  switch (kind) {
    case "elbow_up":
    case "tee_up": {
      circle(center, radius, line, pen, circleFn);
      if (singleLine) {
        drawSolidDot(center, radius, scaleMmPerPaperMm, line, circleFn);
      } else {
        drawSCurve(center, radius, u, line, "thin");
      }
      return;
    }
    case "elbow_down": {
      // Pipe passes over the turn down: far half-circle is solid, incoming half-circle underneath is dashed/hidden.
      drawArc(center, radius, theta + Math.PI / 2, Math.PI, line, pen);
      drawDashedArc(center, radius, theta - Math.PI / 2, Math.PI, line, "thin", scaleMmPerPaperMm);
      return;
    }
    case "tee_down": {
      // Straight run passes uninterrupted over the branch down: dashed/hidden half-circle arcs on both sides.
      drawDashedArc(center, radius, theta, Math.PI, line, "thin", scaleMmPerPaperMm);
      drawDashedArc(center, radius, theta + Math.PI, Math.PI, line, "thin", scaleMmPerPaperMm);
      return;
    }
    case "up_and_down": {
      // Through-riser (up & down): concentric inner circle + bisecting diameter line inside full outer circle.
      circle(center, radius, line, pen, circleFn);
      circle(center, radius * 0.55, line, "thin", circleFn);
      line(add(center, scale(n, -radius)), add(center, scale(n, radius)), "thin");
      return;
    }
  }
}

function jointTick(origin: Vec2, dir: Vec2, offset: number, halfLen: number, line: LineFn): void {
  const c = add(origin, scale(dir, offset));
  const n = perp(dir);
  line(add(c, scale(n, halfLen)), add(c, scale(n, -halfLen)), "thin");
}

function vertical(seg: RunSegment): boolean {
  return Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y) < 0.01;
}

/** Effective schematic bend radius for a bend fitting, coordinated with connected leg lengths so short legs never bleed through the bend. */
function elbowOffsetMm(model: ModelState, f: RunFitting, scaleMmPerPaperMm: number): number {
  let maxR = SCHEMATIC_FITTING_OFFSET_MM * scaleMmPerPaperMm;
  for (const pt of f.ports) {
    const link = pt.link;
    const seg = link ? model.elements[link.elementId] : undefined;
    if (seg?.kind === "run_segment") {
      const legLen = Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y);
      if (legLen > 1e-3) maxR = Math.min(maxR, legLen * 0.35);
    }
  }
  return maxR;
}

/** Resolve a branch fitting's schematic style from its family's `pipe.branch` metadata (not `fittingType` alone). */
function resolvedBranchStyle(model: ModelState, f: RunFitting): PipeBranchStyle {
  const sysEl = model.elements[f.systemId];
  const sys = sysEl?.kind === "mep_system" ? sysEl : null;
  const rf = resolveFitting(sys, f);
  if (rf?.family.pipe?.branch) return pipeBranchStyle(rf.family);
  if (f.fittingType === "wye") {
    const ang = f.angleDeg ?? f.host?.angleDeg;
    if (ang !== undefined && Math.abs(ang - 45) <= 1) return "wye";
    return "combo_wye";
  }
  return "tee";
}

/**
 * Coordinated schematic sweep length for swept branch fittings (combo-wye / legacy 90° wye),
 * clamped to connected branch and host spans so short arms never gap or double-draw.
 */
function wyeSweepLenMm(model: ModelState, f: RunFitting, scaleMmPerPaperMm: number): number {
  let maxS = SCHEMATIC_FITTING_OFFSET_MM * 1.45 * scaleMmPerPaperMm;
  for (const pt of f.ports) {
    const seg = pt.link ? model.elements[pt.link.elementId] : undefined;
    if (seg?.kind === "run_segment") {
      const legLen = Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y);
      if (legLen > 1e-3) maxS = Math.min(maxS, legLen * 0.42);
    }
  }
  if (f.host) {
    const host = model.elements[f.host.segmentId];
    if (host?.kind === "run_segment") {
      const hostLen = Math.hypot(host.end.x - host.start.x, host.end.y - host.start.y);
      const distEnd = Math.min(f.host.s, Math.max(0, hostLen - f.host.s));
      if (distEnd > 1e-3) maxS = Math.min(maxS, distEnd * 0.8);
    }
  }
  return maxS;
}

/** Plan-projected downstream unit flow vector along a horizontal host segment. */
function hostPlanFlowDir(model: ModelState, host: RunSegment): Vec2 {
  const flow = resolveSegmentFlowDirection(model.elements, host);
  const plen = Math.hypot(flow.x, flow.y);
  if (plen > 1e-6) return { x: flow.x / plen, y: flow.y / plen };
  return unit(sub(plan(host.end), plan(host.start)));
}

/** True when a hosted branch port already runs at ~45° to its host rather than 90° square. */
function portIsAngledLateral(model: ModelState, f: RunFitting): boolean {
  const pa = f.ports[0];
  const host = f.host ? model.elements[f.host.segmentId] : undefined;
  if (!pa || host?.kind !== "run_segment" || vertical(host) || !flatDir(pa.direction)) return false;
  const bd = unit(plan(pa.direction));
  const td = hostPlanFlowDir(model, host);
  return Math.abs(bd.x * td.x + bd.y * td.y) > 0.3;
}

/** How far to trim a single-line segment's endpoint back so curved elbows and rise circles draw cleanly without lines bleeding through. */
function schematicEndTrimMm(model: ModelState, seg: RunSegment, end: "start" | "end", scaleMmPerPaperMm: number, detail: DetailLevel, singleLineBelowMm: number | null, opts: RunDrawOptions): number {
  const link = seg.links[end];
  if (!link) return 0;
  const f = model.elements[link.elementId];
  if (f?.kind !== "run_fitting" || opts.fittingHidden?.(f)) return 0;
  const { fittingIsSingleLine } = opts;
  const fSingle = fittingIsSingleLine ? fittingIsSingleLine(f) : isSingleLineRun(f.domain, f.ports[0]?.size ?? seg.size, detail, singleLineBelowMm);
  if (!fSingle) return 0;
  const rd = classifyRiseDrop(model, f);
  if (rd) {
    // Turning UP or through-riser (up & down): horizontal leg stops at the symbol perimeter.
    // Turning DOWN (elbow_down / tee_down): horizontal run passes uninterrupted over the turn.
    return rd.kind === "elbow_up" || rd.kind === "tee_up" || rd.kind === "up_and_down"
      ? SCHEMATIC_NODE_RADIUS_MM * scaleMmPerPaperMm
      : 0;
  }
  if (f.fittingType === BEND_FITTING && f.ports.length >= 2) {
    const [pa, pb] = f.ports;
    if (!pa || !pb) return 0;
    if (flatDir(pa.direction) && flatDir(pb.direction)) {
      const da = unit(plan(pa.direction));
      const db = unit(plan(pb.direction));
      // Only curve non-collinear bends.
      if (Math.abs(da.x * db.y - da.y * db.x) > 0.05) return elbowOffsetMm(model, f, scaleMmPerPaperMm);
      return 0;
    }
  }
  if ((f.fittingType === "wye" || f.fittingType === "tee" || f.fittingType === BRANCH_TAP_FITTING) && f.host && f.ports[0] && flatDir(f.ports[0].direction)) {
    const style = resolvedBranchStyle(model, f);
    // Combo-wye sweeps from 90° into 45° downstream: trim the 90° branch leg back by the exact coordinated sweep length.
    if (style === "combo_wye") return wyeSweepLenMm(model, f, scaleMmPerPaperMm);
    // Legacy 90° port with a 45° wye family also trims back for its diagonal lateral; a true 45° branch already meets the trunk at 45°.
    if (style === "wye" && !portIsAngledLateral(model, f)) return wyeSweepLenMm(model, f, scaleMmPerPaperMm);
  }
  return 0;
}

/** Angle in degrees for upright text along unit vector `u` (always readable from bottom or right: (-90, 90]). */
function uprightAngleDeg(u: Vec2): number {
  let deg = (Math.atan2(u.y, u.x) * 180) / Math.PI;
  if (deg > 90) deg -= 180;
  else if (deg <= -90) deg += 180;
  return deg;
}

/** Visible [tMin, tMax] parameter interval of segment a->b against an axis-aligned crop box, or null if outside. */
function visibleParamRange(a: Vec2, b: Vec2, clip: { readonly min: Vec2; readonly max: Vec2 }): [number, number] | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  const edges: readonly [number, number][] = [
    [-dx, a.x - clip.min.x],
    [dx, clip.max.x - a.x],
    [-dy, a.y - clip.min.y],
    [dy, clip.max.y - a.y],
  ];
  for (const [p, q] of edges) {
    if (Math.abs(p) < 1e-12) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) t0 = Math.max(t0, r);
      else t1 = Math.min(t1, r);
      if (t0 > t1) return null;
    }
  }
  return [t0, t1];
}

/** Repeat numbers continue across the visible pieces of a run separated by crossing gaps. */
interface CodeMoves {
  readonly by: NonNullable<RunLabelMove["code"]>;
  readonly aside: NonNullable<RunLabelMove["aside"]>;
  readonly hand: HandPlacedLabels | undefined;
  next: number;
}

/** How far a moved code may slide along its pipe to a clear spot, paper mm. Past that it prints where it was put. */
const HAND_REACH_MM = 40;

const sameSpot = (a: Vec2, b: Vec2, tol: number): boolean => Math.hypot(a.x - b.x, a.y - b.y) <= tol;

/** Draw a single-line run, breaking for repeating inline service codes ("CW", "SAN", "G") when configured and actually placed. */
function drawSingleLineWithCode(a: Vec2, b: Vec2, pen: Pen, dash: number[] | undefined, line: LineFn, scaleMmPerPaperMm: number, lineCode: string | undefined, inlineText: InlineTextFn | undefined, clipBounds?: { readonly min: Vec2; readonly max: Vec2 }, moves?: CodeMoves): void {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < 1e-6) return;
  if (!lineCode || !inlineText) {
    line(a, b, pen, dash);
    return;
  }
  const paperLen = len / scaleMmPerPaperMm;
  const gapPaper = inlineGapMm(lineCode);
  const count = inlineCount(paperLen, gapPaper);
  if (!count) {
    line(a, b, pen, dash);
    return;
  }
  const u = unit(sub(b, a));
  const angle = uprightAngleDeg(u);
  const halfGapModel = (gapPaper / 2) * scaleMmPerPaperMm;
  const first = moves?.next ?? 0;
  if (moves) moves.next += count;
  const hand = moves?.hand;
  const moveOf = (i: number) => moves?.by[first + i] ?? moves?.by.all;
  const asideOf = (i: number) => (hand ? moves?.aside[first + i] ?? moves?.aside.all : undefined);
  const leftOut = (from: number, to: number) => {
    if (!hand?.placed) return;
    for (let i = from; i < to; i++) if (moveOf(i) !== undefined || asideOf(i) !== undefined) hand.placed(first + i, "outside_crop");
  };
  let iStart = 0;
  let iEnd = count - 1;
  if (clipBounds) {
    const range = visibleParamRange(a, b, clipBounds);
    if (!range) {
      leftOut(0, count);
      line(a, b, pen, dash);
      return;
    }
    // A move from just outside the crop can bring a code into view.
    const furthest = (by: Readonly<Record<string, number>>) => Object.values(by).reduce((d, n) => Math.max(d, Math.abs(n)), 0);
    const reach = moves ? furthest(moves.by) + furthest(moves.aside) : 0;
    const padT = (halfGapModel + reach * scaleMmPerPaperMm) / len;
    iStart = Math.max(0, Math.floor((range[0] - padT) * count - 0.5));
    iEnd = Math.min(count - 1, Math.ceil((range[1] + padT) * count - 0.5));
    leftOut(0, Math.min(iStart, count));
    leftOut(Math.max(iEnd + 1, 0), count);
  }
  // Search each repeat's own span nearest-first, keeping 6 paper mm of
  // unbroken line at either end. Even a rejected repeat leaves the line intact.
  const search = (preferred: number, gapMm: number, snug: boolean, fixed: boolean, reachMm?: number) => {
    const ends = halfGapModel + 2 * scaleMmPerPaperMm;
    const tryAt = (d: number) => (reachMm === undefined || (d >= ends && d <= len - ends)) && inlineText(add(a, scale(u, d)), lineCode, INLINE_CODE_MM, angle, gapMm, snug);
    if (tryAt(preferred)) return preferred;
    if (fixed) return undefined;
    const travel = reachMm ?? (paperLen / count - gapMm) / 2 - 6;
    const step = snug ? 0.25 : 1;
    for (let d = 0; d < travel;) {
      d = Math.min(d + step, travel);
      const shift = d * scaleMmPerPaperMm;
      if (tryAt(preferred - shift)) return preferred - shift;
      if (tryAt(preferred + shift)) return preferred + shift;
    }
    return undefined;
  };
  // Keep the requested centers on the line. A moved repeat can pass another one, so cut its gap in
  // drawing order, and only after the same clearance check that reserves automatic codes.
  const centerOf = (i: number) => ((i + 0.5) / count) * len;
  const preferredAt = (i: number) => {
    const move = moveOf(i);
    if (move === undefined) return centerOf(i);
    const reach = halfGapModel + 2 * scaleMmPerPaperMm;
    return Math.min(len - reach, Math.max(reach, centerOf(i) + move * scaleMmPerPaperMm));
  };
  const atEnd = (i: number) => Math.abs(centerOf(i) + (moveOf(i) ?? 0) * scaleMmPerPaperMm - preferredAt(i)) > 1e-6;
  const order = moves ? Array.from({ length: iEnd - iStart + 1 }, (_, i) => iStart + i).sort((a, b) => preferredAt(a) - preferredAt(b)) : undefined;
  const gaps: [number, number][] = [];
  for (let i = iStart; i <= iEnd; i++) {
    const index = order?.[i - iStart] ?? i;
    const aside = asideOf(index);
    if (hand && aside) {
      // Off the pipe: it leaves the line whole and goes wherever it was put, past the pipe's end too.
      const asked = add(add(a, scale(u, centerOf(index) + (moveOf(index) ?? 0) * scaleMmPerPaperMm)), scale(hand.up(u), aside * scaleMmPerPaperMm));
      printBeside(hand, first + index, asked, lineCode, angle, scaleMmPerPaperMm);
      continue;
    }
    const preferred = preferredAt(index);
    const fixed = moveOf(index) !== undefined;
    let gap = gapPaper;
    let centerDist = search(preferred, gap, false, fixed);
    if (centerDist === undefined) {
      // A busy trunk may still have space for the complete printed mask.
      // Reduce only the spare whitespace, never the text or the junction keepout.
      const letters = Math.max(printedTextWidthMm(lineCode, INLINE_CODE_MM), lineCode.length * INLINE_CODE_MM * 0.64);
      gap = letters + 2 * textMaskReach(INLINE_CODE_MM).side;
      if (gap < gapPaper) centerDist = search(preferred, gap, true, fixed);
    }
    if (fixed && hand) {
      const asked = add(a, scale(u, preferred));
      // Every code of a run, moved past its end, stops at the same place: the first there stands for the rest.
      const piled = moves?.by[first + index] === undefined && gaps.length > 0 && atEnd(index);
      if (centerDist === undefined && piled) continue;
      if (centerDist === undefined && hand.inCrop(asked)) {
        // Something is in the way. A person asked for this code, so slide it to the nearest clear spot, and
        // when there is none leave it where they put it.
        const snugGap = Math.min(gap, gapPaper);
        gap = gapPaper;
        centerDist = search(preferred, gap, false, false, HAND_REACH_MM);
        if (centerDist === undefined) {
          gap = snugGap;
          centerDist = search(preferred, gap, true, false, HAND_REACH_MM) ?? (inlineText(asked, lineCode, INLINE_CODE_MM, angle, gap, true, true) ? preferred : undefined);
        }
      }
      hand.placed?.(first + index, centerDist === undefined ? "outside_crop" : centerDist === preferred && !atEnd(index) ? "placed" : "nudged");
    } else if (aside === 0 && hand?.placed) {
      // Zero returns this code to automatic placement. Report its actual spot without forcing a gap.
      if (centerDist !== undefined) hand.placed(first + index, centerDist === preferred ? "placed" : "nudged");
      else if (!hand.inCrop(add(a, scale(u, preferred)))) hand.placed(first + index, "outside_crop");
    }
    if (centerDist === undefined) continue;
    const halfGap = gap * scaleMmPerPaperMm / 2;
    gaps.push([centerDist - halfGap, centerDist + halfGap]);
  }
  gaps.sort((x, y) => x[0] - y[0]);
  let cursor = 0;
  for (const [from, to] of gaps) {
    const gapStart = Math.max(cursor, from);
    const gapEnd = Math.max(cursor, Math.min(len, to));
    if (gapStart - cursor > 1e-3) line(add(a, scale(u, cursor)), add(a, scale(u, gapStart)), pen, dash);
    cursor = gapEnd;
  }
  if (len - cursor > 1e-3) line(add(a, scale(u, cursor)), b, pen, dash);
}

function printBeside(hand: HandPlacedLabels, which: number, asked: Vec2, code: string, angleDeg: number, scaleMmPerPaperMm: number): void {
  const at = hand.codeBeside(asked, code, INLINE_CODE_MM, angleDeg, inlineGapMm(code));
  hand.placed?.(which, !at ? "outside_crop" : sameSpot(at, asked, 0.05 * scaleMmPerPaperMm) ? "placed" : "nudged");
}

function drawRunLabel(label: TextFn, base: Vec2, text: string, size: number, scale: number, opts?: RunDrawOptions, opposite?: Vec2): void {
  const moved = opts?.labelMove?.size;
  if (moved) {
    // Placed by a person: from the spot beside the run, never from wherever the crowd left it, so a redraw keeps it.
    const page = pageOf(opts?.takenBoxes);
    const asked = add(base, page.from({ x: moved.x * scale, y: moved.y * scale }));
    const at = opts?.handPlaced ? opts.handPlaced.sizeSpot(asked, text, size) : asked;
    opts?.handPlaced?.placed?.("size", !at ? "outside_crop" : sameSpot(at, asked, 0.05 * scale) ? "placed" : "nudged");
    if (!at) return;
    if (opts?.takenBoxes) opts.takenBoxes.add(asWords(runLabelBox(page.to(at), text, size, scale)));
    label(at, text, size, "middle", { mask: true });
    return;
  }
  const place = (codes?: PartLabelIndex) => {
    const spot = opts?.takenBoxes ? placeRunLabel(base, text, size, scale, opts.takenBoxes, opposite, opts.clipBounds, codes, opts.roomNames) : { at: base, size };
    label(spot.at, text, spot.size, "middle", { mask: true });
  };
  if (opts?.deferLabel) opts.deferLabel(place);
  else place();
}

function runLabelHalfExtents(text: string, size: number, scaleMmPerPaperMm: number): Vec2 {
  // At least half the printed width and its mask's side padding, so a mark beside it never touches its letters.
  return { x: Math.max(size * 0.8, text.length * size * 0.36, paperTextWidth(text, size) / 2 + 0.3) * scaleMmPerPaperMm, y: size * 0.72 * scaleMmPerPaperMm };
}

/** Where a size label with its baseline at `c` prints, square to the page: letters, white mask and its padding. */
function runLabelBox(c: Vec2, text: string, sizeMm: number, scaleMmPerPaperMm: number): PartLabelBox {
  const { x } = runLabelHalfExtents(text, sizeMm, scaleMmPerPaperMm);
  return { min: { x: c.x - x, y: c.y - sizeMm * 0.3 * scaleMmPerPaperMm }, max: { x: c.x + x, y: c.y + (sizeMm + Math.max(0.32, sizeMm * 0.16)) * scaleMmPerPaperMm } };
}

/** Place a run size/flex label avoiding existing marks and symbols in `taken`. */
function placeRunLabel(modelBase: Vec2, text: string, sizeMm: number, scaleMmPerPaperMm: number, taken: PartLabelIndex, modelOpposite?: Vec2, clip?: PartLabelBox, codes?: PartLabelIndex, names?: PartLabelIndex): { at: Vec2; size: number } {
  const { page } = taken;
  const base = page.to(modelBase);
  const opposite = modelOpposite && page.to(modelOpposite);
  const inClip = (box: PartLabelBox) => !clip || pageBoxInWindow(page, box, clip.min, clip.max);
  const { x: halfW, y: halfH } = runLabelHalfExtents(text, sizeMm, scaleMmPerPaperMm);
  // The label prints on its baseline at `c`: its letters and white mask rise a cap height and the mask's
  // padding above it and drop a little below. The box is where it prints, not centred on the baseline,
  // or a mark placed after it lands on its upper half.
  const above = (sizeMm + Math.max(0.32, sizeMm * 0.16)) * scaleMmPerPaperMm;
  const below = sizeMm * 0.3 * scaleMmPerPaperMm;
  const boxAt = (c: Vec2, k = 1): PartLabelBox => ({ min: { x: c.x - halfW * k, y: c.y - below * k }, max: { x: c.x + halfW * k, y: c.y + above * k } });
  // Run text sits on the baseline. Its white mask reaches a full cap
  // height plus the SVG/PDF padding above that line, not half a line.
  const masksName = (c: Vec2, size = sizeMm) => {
    if (!names) return false;
    const b = boxAt(c, size / sizeMm);
    const top = c.y + (size + Math.max(0.32, size * 0.16)) * scaleMmPerPaperMm;
    return names.overlaps({ min: b.min, max: { x: b.max.x, y: top } });
  };
  const step = Math.max(halfH * 2.2, 4.0 * scaleMmPerPaperMm);
  const candidates: Vec2[] = [
    base,
    { x: base.x, y: base.y + step },
    { x: base.x, y: base.y - step },
    { x: base.x + halfW * 1.2, y: base.y },
    { x: base.x - halfW * 1.2, y: base.y },
    { x: base.x + halfW * 1.2, y: base.y + step },
    { x: base.x - halfW * 1.2, y: base.y - step },
  ];
  // In dense views keep the first symbol-free site if no candidate clears both layers.
  let fallback: Vec2 | undefined;
  for (const c of candidates) {
    const b = boxAt(c);
    if (!taken.overlaps(b) && !masksName(c)) {
      if (codes?.overlaps(b)) {
        fallback ??= c;
        continue;
      }
      taken.add(asWords(b));
      return { at: page.from(c), size: sizeMm };
    }
  }
  // The primary side can be occupied across its full width by a mounted part.
  // Try the other side of the run before masking the symbol with a label.
  if (opposite) {
    const box = boxAt(opposite);
    if (inClip(box) && !taken.overlaps(box) && !codes?.overlaps(box) && !masksName(opposite)) {
      taken.add(asWords(box));
      return { at: page.from(opposite), size: sizeMm };
    }
  }
  // In crowded views, try the outer slots before masking a room name or another label.
  if (!fallback && (masksName(base) || taken.overlapsWords(boxAt(base)))) {
    // A long label can skip a narrow clear slot when every horizontal move
    // scales with its width. Also try one paper step beside each adjacent row.
    const stride = halfW * 1.2;
    for (const [dx, dy] of [
      [stride, -1], [-stride, 1], [2 * stride, 0], [-2 * stride, 0], [0, 2], [0, -2],
      [stride, 2], [-stride, 2], [stride, -2], [-stride, -2],
      [-step, 1], [step, 1], [-step, -1], [step, -1],
    ] as const) {
      const c = { x: base.x + dx, y: base.y + dy * step };
      const box = boxAt(c);
      if (!inClip(box)) continue;
      if (taken.overlaps(box) || codes?.overlaps(box) || masksName(c)) continue;
      taken.add(asWords(box));
      return { at: page.from(c), size: sizeMm };
    }
  }
  // A large symbol may enclose every candidate. Keep the tag close to
  // the run, but favour the gap between symbols over the middle of a symbol.
  let at = fallback ?? base;
  let size = sizeMm;
  if (!fallback && opposite && codes?.overlaps(boxAt(opposite))) {
    // Compare fractional coverage so small lettering is only used if it clears
    // extra geometry. Never reduce below the inline code's own text height.
    const score = (box: PartLabelBox) => taken.overlapArea(box) / ((box.max.x - box.min.x) * (box.max.y - box.min.y));
    let least = score(boxAt(base));
    const shift = 4.5 * scaleMmPerPaperMm;
    for (const trial of sizeMm > INLINE_CODE_MM ? [sizeMm, INLINE_CODE_MM] : [sizeMm]) {
      for (const x of [base.x - shift, base.x + shift]) {
        const c = { x, y: base.y };
        const box = boxAt(c, trial / sizeMm);
        if (!inClip(box)) continue;
        if (codes.overlaps(box) || masksName(c, trial)) continue;
        const area = score(box);
        if (area < least - 1e-6) {
          least = area;
          at = c;
          size = trial;
        }
      }
    }
  }
  taken.add(asWords(boxAt(at, size / sizeMm)));
  return { at: page.from(at), size };
}

/** Draw a single-line segment with optional crossing-gap breaks where higher runs pass over it. */
function drawSingleLineWithGaps(
  a: Vec2,
  b: Vec2,
  pen: Pen,
  dash: number[] | undefined,
  line: LineFn,
  scaleMmPerPaperMm: number,
  lineCode: string | undefined,
  inlineText: InlineTextFn | undefined,
  clipBounds: { readonly min: Vec2; readonly max: Vec2 } | undefined,
  crossingGaps: readonly (readonly [number, number])[] | undefined,
  move?: RunLabelMove,
  hand?: HandPlacedLabels,
): void {
  const moves: CodeMoves | undefined = move?.code || (move?.aside && hand) ? { by: move?.code ?? {}, aside: move?.aside ?? {}, hand, next: 0 } : undefined;
  drawPieces(a, b, pen, dash, line, scaleMmPerPaperMm, lineCode, inlineText, clipBounds, crossingGaps, moves);
  // A pipe too short for a code in its line has room for one beside it, when someone asks for it.
  const aside = moves?.aside["0"] ?? moves?.aside.all;
  if (moves && hand && lineCode && inlineText && aside && moves.next === 0) {
    // Short pieces bypass the regular repeat placement and its crop check.
    if (clipBounds && !visibleParamRange(a, b, clipBounds)) {
      hand.placed?.(0, "outside_crop");
      return;
    }
    const d = sub(b, a);
    if (Math.hypot(d.x, d.y) < 1e-6) return;
    const u = unit(d);
    const along = (moves.by["0"] ?? moves.by.all ?? 0) * scaleMmPerPaperMm;
    printBeside(hand, 0, add(add(scale(add(a, b), 0.5), scale(u, along)), scale(hand.up(u), aside * scaleMmPerPaperMm)), lineCode, uprightAngleDeg(u), scaleMmPerPaperMm);
  }
}

function drawPieces(
  a: Vec2,
  b: Vec2,
  pen: Pen,
  dash: number[] | undefined,
  line: LineFn,
  scaleMmPerPaperMm: number,
  lineCode: string | undefined,
  inlineText: InlineTextFn | undefined,
  clipBounds: { readonly min: Vec2; readonly max: Vec2 } | undefined,
  crossingGaps: readonly (readonly [number, number])[] | undefined,
  moves: CodeMoves | undefined,
): void {
  if (!crossingGaps || crossingGaps.length === 0) {
    drawSingleLineWithCode(a, b, pen, dash, line, scaleMmPerPaperMm, lineCode, inlineText, clipBounds, moves);
    return;
  }
  const sorted = [...crossingGaps]
    .map(([t0, t1]) => [Math.max(0, Math.min(1, t0)), Math.max(0, Math.min(1, t1))] as const)
    .filter(([t0, t1]) => t1 > t0 + 1e-4)
    .sort((x, y) => x[0] - y[0]);
  const merged: Array<[number, number]> = [];
  for (const [t0, t1] of sorted) {
    const last = merged[merged.length - 1];
    if (last && t0 <= last[1]) last[1] = Math.max(last[1], t1);
    else merged.push([t0, t1]);
  }
  const lerp = (t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  let cur = 0;
  for (const [g0, g1] of merged) {
    if (g0 > cur + 1e-4) drawSingleLineWithCode(lerp(cur), lerp(g0), pen, dash, line, scaleMmPerPaperMm, lineCode, inlineText, clipBounds, moves);
    cur = Math.max(cur, g1);
  }
  if (cur < 1 - 1e-4) drawSingleLineWithCode(lerp(cur), b, pen, dash, line, scaleMmPerPaperMm, lineCode, inlineText, clipBounds, moves);
}

import { verticalRunDirection } from "../routing/run-direction";
export { verticalRunDirection };

export function drawRunSegment(model: ModelState, seg: RunSegment, line: LineFn, label: TextFn | null, scaleMmPerPaperMm: number, opts?: RunDrawOptions): void {
  const detail = opts?.detail ?? "medium";
  const singleLineBelowMm = opts?.singleLineBelowMm ?? null;
  const singleLine = isSingleLineRun(seg.domain, seg.size, detail, singleLineBelowMm);
  const symScaleMm = scaleMmPerPaperMm * (opts?.symbolScale ?? 1);
  const w = singleLine ? sizeWidth(seg.size) : drawnWidth(seg.size);
  const { dash, weight } = systemLine(model, seg.systemId);
  const singlePen = weight ?? opts?.singleLinePen ?? "wide";
  const off = singleLine ? opts?.displayOffset : undefined;
  let a = off ? add(plan(seg.start), off) : plan(seg.start);
  let b = off ? add(plan(seg.end), off) : plan(seg.end);
  let startBridge: Vec2 | undefined;
  let endBridge: Vec2 | undefined;
  if (singleLine && !seg.flex && !vertical(seg)) {
    const rawLen = Math.hypot(b.x - a.x, b.y - a.y);
    if (rawLen > 1e-3) {
      const ru = { x: (b.x - a.x) / rawLen, y: (b.y - a.y) / rawLen };
      const rn = { x: -ru.y, y: ru.x };
      if (opts?.startDisplayOffset) {
        const sPt = add(plan(seg.start), opts.startDisplayOffset);
        const perpDelta = Math.abs((sPt.x - a.x) * rn.x + (sPt.y - a.y) * rn.y);
        if (perpDelta <= 1.5) a = sPt;
        else startBridge = sPt;
      }
      if (opts?.endDisplayOffset) {
        const ePt = add(plan(seg.end), opts.endDisplayOffset);
        const perpDelta = Math.abs((ePt.x - b.x) * rn.x + (ePt.y - b.y) * rn.y);
        if (perpDelta <= 1.5) b = ePt;
        else endBridge = ePt;
      }
    }
  }
  if (seg.flex) {
    if (singleLine) {
      const pts = flexPlanPoints(seg);
      for (let i = 0; i + 1 < pts.length; i++) {
        const p0 = pts[i];
        const p1 = pts[i + 1];
        if (p0 && p1) line(p0, p1, singlePen, dash);
      }
    } else {
      if (opts?.showInsulation !== false) drawInsulationPlan(model, seg, line);
      // Flex: both edges along its curve with ticks across, plus round collar ring where it turns down into a device neck.
      for (const [p, q, what] of flexPlanLines(seg)) line(p, q, what === "edge" ? "medium" : "thin");
      if (seg.end.z < seg.start.z - 50) {
        const r = (seg.size.shape === "round" ? seg.size.diameter : 200) / 2;
        circle(plan(seg.end), r, line, "medium", opts?.circle);
      }
    }
    const mid = seg.flex.path[Math.floor(seg.flex.path.length / 2)] ?? seg.start;
    if (label) {
      const txt = opts?.labelText ?? `${sizeLabel(seg.size, model.settings.unitSystem)} FLEX`;
      const tagSz = resolveTextStyle(model, "tag")?.textSizeMm ?? 2.4;
      const page = pageOf(opts?.takenBoxes);
      const { x: fdx, y: fdy } = page.to(sub(plan(seg.end), plan(seg.start)));
      const pad = (singleLine ? 0 : sizeWidth(seg.size) / 2) + 4.5 * scaleMmPerPaperMm;
      // Offset label perpendicular to the flex run's dominant direction on the page so vertical runs don't collide with horizontal trunks.
      const baseAt = add(plan(mid), page.from(Math.abs(fdy) > Math.abs(fdx) ? { x: pad + txt.length * 0.45 * tagSz * scaleMmPerPaperMm, y: 0 } : { x: 0, y: pad }));
      drawRunLabel(label, baseAt, txt, tagSz, scaleMmPerPaperMm, opts);
    }
    return;
  }
  if (opts?.showInsulation !== false) drawInsulationPlan(model, seg, line);
  if (vertical(seg)) {
    if (opts?.verticalProfile) {
      const profile = ringPoints(segmentRings(model.elements, seg).start);
      let previous = profile.at(-1);
      for (const point of profile) {
        if (previous) line(plan(previous), plan(point), weight ?? "medium");
        previous = point;
      }
      return;
    }
    // A drop, rise, or through-riser seen from above.
    const ownedByFitting = [seg.links.start, seg.links.end].some((l) => {
      const f = l ? model.elements[l.elementId] : undefined;
      return f?.kind === "run_fitting" && f.ports.some((pt) => !flatDir(pt.direction));
    });
    const dz = Math.abs(seg.end.z - seg.start.z);
    const h = singleLine ? Math.max(w / 2, SCHEMATIC_NODE_RADIUS_MM * symScaleMm) : Math.max(w, 50) / 2;
    const vertDir = verticalRunDirection(model.elements, seg);
    if (!ownedByFitting) {
      const vertKind: RiseDropKind = vertDir === "UP/DN" ? "up_and_down" : vertDir === "DN" ? "elbow_down" : "elbow_up";
      const isRect = seg.size.shape === "rect";
      const wa = isRect ? segmentWidthAxis(model.elements, seg) : undefined;
      const pen = singleLine ? (seg.domain === "duct" ? (weight ?? "medium") : singlePen) : (weight ?? "medium");
      const draw = !singleLine && vertKind === "elbow_up" && opts?.riseSymbol ? opts.riseSymbol : drawRiseDropSymbol;
      draw({
        kind: vertKind,
        center: a,
        axis: wa ? perp(wa) : { x: 1, y: 0 },
        singleLine,
        shape: isRect ? "rect" : "round",
        radius: h,
        ...(isRect ? { halfDepth: singleLine ? h : seg.size.height / 2, widthAxis: wa } : {}),
        scaleMmPerPaperMm: symScaleMm,
        pen,
        line,
        circle: opts?.circle,
      });
    }
    // Label full-storey vertical stacks/risers (>= 1.8 m vertical span) cleanly on floor plans.
    if (label && singleLine && dz >= 1800) {
      const code = opts?.lineCode ? ` ${opts.lineCode}` : "";
      const txt = opts?.labelText ?? `${sizeLabel(seg.size, model.settings.unitSystem)}${code} ${vertDir}`;
      const tagSz = Math.min(2.2, resolveTextStyle(model, "tag")?.textSizeMm ?? 2.2);
      const baseAt = add(a, pageOf(opts?.takenBoxes).from({ x: h + (txt.length * 0.34 * tagSz + 2.5) * scaleMmPerPaperMm, y: 2.2 * scaleMmPerPaperMm }));
      drawRunLabel(label, baseAt, txt, tagSz, scaleMmPerPaperMm, opts);
    }
    return;
  }
  // Library fittings take real length: the straight piece stops where their bodies begin.
  const fromLibrary = [seg.links.start, seg.links.end].some((l) => {
    const f = l ? model.elements[l.elementId] : undefined;
    return f?.kind === "run_fitting" && cutsStraightEnd(f);
  });
  const piece = !singleLine && fromLibrary ? straightPiece(model.elements, seg) : null;
  const u = unit(sub(b, a));
  const n = perp(u);
  const drawDoubleWalls = (pa: Vec2, pb: Vec2): void => {
    const spanLen = Math.hypot(pb.x - pa.x, pb.y - pa.y);
    if (spanLen < 1e-6) return;
    const gaps: Array<[number, number]> = [];
    if (seg.domain === "pipe" && seg.branches.length > 0) {
      const sysEl = model.elements[seg.systemId];
      const sys = sysEl?.kind === "mep_system" ? sysEl : null;
      for (const bid of seg.branches) {
        const bf = model.elements[bid];
        if (bf?.kind !== "run_fitting" || !bf.host) continue;
        const rf = resolveFitting(sys, bf);
        if (!rf?.family.pipe) continue;
        const half = hostedHalfLength(model.elements, bf, rf);
        if (half <= 1e-3) continue;
        const fp = plan(bf.position);
        const along = (fp.x - pa.x) * u.x + (fp.y - pa.y) * u.y;
        const lo = Math.max(0, along - half);
        const hi = Math.min(spanLen, along + half);
        if (hi > lo + 1e-3) gaps.push([lo, hi]);
      }
    }
    const wallPen = weight ?? "medium";
    if (gaps.length === 0) {
      line(add(pa, scale(n, w / 2)), add(pb, scale(n, w / 2)), wallPen, dash);
      line(add(pa, scale(n, -w / 2)), add(pb, scale(n, -w / 2)), wallPen, dash);
      return;
    }
    gaps.sort((x, y) => x[0] - y[0]);
    const merged: Array<[number, number]> = [];
    for (const [g0, g1] of gaps) {
      const last = merged[merged.length - 1];
      if (last && g0 <= last[1]) last[1] = Math.max(last[1], g1);
      else merged.push([g0, g1]);
    }
    let cur = 0;
    for (const [g0, g1] of merged) {
      if (g0 > cur + 1e-3) {
        const p0 = add(pa, scale(u, cur));
        const p1 = add(pa, scale(u, g0));
        line(add(p0, scale(n, w / 2)), add(p1, scale(n, w / 2)), wallPen, dash);
        line(add(p0, scale(n, -w / 2)), add(p1, scale(n, -w / 2)), wallPen, dash);
      }
      cur = Math.max(cur, g1);
    }
    if (spanLen - cur > 1e-3) {
      const p0 = add(pa, scale(u, cur));
      line(add(p0, scale(n, w / 2)), add(pb, scale(n, w / 2)), wallPen, dash);
      line(add(p0, scale(n, -w / 2)), add(pb, scale(n, -w / 2)), wallPen, dash);
    }
  };
  if (piece) {
    // Fittings meeting end to end leave no straight run to draw.
    if (piece.lengthMm > 0) {
      const pa = plan(piece.start);
      const pb = plan(piece.end);
      drawDoubleWalls(pa, pb);
      if (!seg.links.start) line(add(pa, scale(n, w / 2)), add(pa, scale(n, -w / 2)), "medium");
      if (!seg.links.end) line(add(pb, scale(n, w / 2)), add(pb, scale(n, -w / 2)), "medium");
    }
  } else if (!singleLine) {
    drawDoubleWalls(a, b);
    // An open end shows as its end line.
    if (!seg.links.start) line(add(a, scale(n, w / 2)), add(a, scale(n, -w / 2)), "medium");
    if (!seg.links.end) line(add(b, scale(n, w / 2)), add(b, scale(n, -w / 2)), "medium");
  } else {
    const runLen = Math.hypot(b.x - a.x, b.y - a.y);
    const trimA = opts ? Math.min(runLen * 0.45, schematicEndTrimMm(model, seg, "start", symScaleMm, detail, singleLineBelowMm, opts)) : 0;
    const trimB = opts ? Math.min(runLen * 0.45, schematicEndTrimMm(model, seg, "end", symScaleMm, detail, singleLineBelowMm, opts)) : 0;
    const pa = trimA > 0 ? add(a, scale(u, trimA)) : a;
    const pb = trimB > 0 ? add(b, scale(u, -trimB)) : b;
    const drawLen = Math.hypot(pb.x - pa.x, pb.y - pa.y);
    // Hosted vertical rise tees/through-risers interrupt the passing single-line trunk; drop tees leave it continuous.
    let gaps = opts?.crossingGaps ? [...opts.crossingGaps] : undefined;
    if (opts && drawLen > 1e-3) {
      const nodeR = SCHEMATIC_NODE_RADIUS_MM * symScaleMm;
      for (const id of seg.branches) {
        const el = model.elements[id];
        if (el?.kind !== "run_fitting" || el.host?.segmentId !== seg.id || opts.fittingHidden?.(el)) continue;
        const rd = classifyRiseDrop(model, el);
        if (!rd || (rd.kind !== "tee_up" && rd.kind !== "up_and_down")) continue;
        const fp = off ? add(plan(el.position), off) : plan(el.position);
        const along = (fp.x - pa.x) * u.x + (fp.y - pa.y) * u.y;
        if (along <= 0 || along >= drawLen) continue;
        const tMid = along / drawLen;
        const halfT = nodeR / drawLen;
        if (!gaps) gaps = [];
        gaps.push([tMid - halfT, tMid + halfT]);
      }
    }
    drawSingleLineWithGaps(pa, pb, singlePen, dash, line, scaleMmPerPaperMm, opts?.lineCode, opts?.inlineText, opts?.clipBounds, gaps, opts?.labelMove, opts?.handPlaced);
    if (startBridge) line(startBridge, a, singlePen, dash);
    if (endBridge) line(b, endBridge, singlePen, dash);
  }
  const run = Math.hypot(b.x - a.x, b.y - a.y);
  if (label && run / scaleMmPerPaperMm > 25) {
    const txt = opts?.labelText ?? sizeLabel(seg.size, model.settings.unitSystem);
    const tagSz = resolveTextStyle(model, "tag")?.textSizeMm ?? 2.4;
    const mid = scale(add(a, b), 0.5);
    // A schematic line has no drawn throat or vanes to protect. Let the
    // existing label solver keep its preferred side and avoid nearby symbols
    // and inline system codes, even when a branch crosses the midpoint.
    if (singleLine) {
      const offset = scale(n, 6 * scaleMmPerPaperMm);
      drawRunLabel(label, add(mid, offset), txt, tagSz, scaleMmPerPaperMm, opts, sub(mid, offset));
      return;
    }
    // Text stays horizontal on the page. Clear the drawn edges even on a north-south run.
    const page = pageOf(opts?.takenBoxes);
    const half = runLabelHalfExtents(txt, tagSz, scaleMmPerPaperMm);
    const extent = (axis: Vec2) => {
      const d = page.to(axis);
      return Math.abs(d.x) * half.x + Math.abs(d.y) * half.y;
    };
    const clearance = Math.max(6 * scaleMmPerPaperMm, extent(n) + 1.5 * scaleMmPerPaperMm);
    const offset = scale(n, w / 2 + clearance);
    const primary = add(mid, offset);
    const opposite = sub(mid, offset);
    // A main's size printed on a takeoff can read as the branch size and
    // obscure the fitting. Prefer the free side, using only this run's taps.
    let primaryBusy = false;
    let oppositeBusy = false;
    for (const id of seg.branches) {
      const fitting = model.elements[id];
      if (fitting?.kind !== "run_fitting") continue;
      for (const port of fitting.ports) {
        if (Math.abs(dot(sub(port.position, mid), u)) > extent(u) + sizeWidth(port.size) / 2) continue;
        const side = dot(port.direction, n);
        if (side > 1e-6) primaryBusy = true;
        if (side < -1e-6) oppositeBusy = true;
      }
    }
    const clip = opts?.clipBounds;
    const other = page.to(opposite);
    const flip = primaryBusy && !oppositeBusy && (!clip || pageBoxInWindow(page, { min: sub(other, half), max: add(other, half) }, clip.min, clip.max));
    drawRunLabel(label, flip ? opposite : primary, txt, tagSz, scaleMmPerPaperMm, opts, flip ? primary : opposite);
  }
}

/** A library fitting's outline in plan: both sides of every tube, joint lines, and (fine detail) turning vanes. */
function drawBody(model: ModelState, f: RunFitting, line: LineFn, vanes: boolean): boolean {
  const body = fittingBody(model.elements, f);
  if (body.tubes.length === 0 && body.plates.length === 0) return false;
  const side = (r: Ring, k: 1 | -1): Vec2 => {
    // The horizontal half-axis is what shows in plan.
    const h = Math.abs(r.a.z) <= Math.abs(r.b.z) ? r.a : r.b;
    return { x: r.center.x + k * h.x, y: r.center.y + k * h.y };
  };
  for (const tube of body.tubes) {
    for (let i = 0; i + 1 < tube.rings.length; i++) {
      const r0 = tube.rings[i];
      const r1 = tube.rings[i + 1];
      if (!r0 || !r1) continue;
      line(side(r0, 1), side(r1, 1), "medium");
      line(side(r0, -1), side(r1, -1), "medium");
    }
    const first = tube.rings[0];
    const last = tube.rings[tube.rings.length - 1];
    for (const r of first && last ? [first, last] : []) line(side(r, 1), side(r, -1), "thin");
  }
  for (const plate of vanes ? body.plates : []) {
    if (plate.kind !== "sheet") continue;
    for (let i = 0; i + 1 < plate.points.length; i++) {
      const q0 = plate.points[i];
      const q1 = plate.points[i + 1];
      if (q0 && q1) line(plan(q0), plan(q1), "thin");
    }
  }
  return true;
}

/**
 * Industry-standard single-line schematic fitting symbols (ASME Y32.2.3 / Revit MEP),
 * sized in paper mm so elbows, tees, wyes, reducers, caps and rise/drop transitions
 * read crisply at every drawing scale instead of bare right angles.
 */
function drawSchematicFitting(
  model: ModelState,
  f: RunFitting,
  line: LineFn,
  scaleMmPerPaperMm: number,
  defaultPen: Pen,
  circleFn?: (c: Vec2, r: number, pen: Pen) => void,
  displayOffset?: Vec2,
): void {
  const p = displayOffset ? add(plan(f.position), displayOffset) : plan(f.position);
  const { weight } = systemLine(model, f.systemId);
  const pen = weight ?? defaultPen;
  const tickHalf = SCHEMATIC_TICK_HALF_MM * scaleMmPerPaperMm;
  const offset = SCHEMATIC_FITTING_OFFSET_MM * scaleMmPerPaperMm;
  const nodeR = SCHEMATIC_NODE_RADIUS_MM * scaleMmPerPaperMm;
  const [pa, pb] = f.ports;

  switch (f.fittingType) {
    case BEND_FITTING: {
      if (!pa || !pb) return;
      if (flatDir(pa.direction) && flatDir(pb.direction)) {
        const da = unit(plan(pa.direction));
        const db = unit(plan(pb.direction));
        const bendR = elbowOffsetMm(model, f, scaleMmPerPaperMm);
        if (Math.abs(da.x * db.y - da.y * db.x) <= 0.05) {
          jointTick(p, da, bendR, tickHalf, line);
          jointTick(p, db, bendR, tickHalf, line);
          return;
        }
        const p1 = add(p, scale(da, bendR));
        const p2 = add(p, scale(db, bendR));
        jointTick(p, da, bendR, tickHalf, line);
        jointTick(p, db, bendR, tickHalf, line);
        // Smooth quadratic bend from p1 through corner p to p2.
        const steps = 4;
        let prev = p1;
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          const mt = 1 - t;
          const q: Vec2 = {
            x: mt * mt * p1.x + 2 * mt * t * p.x + t * t * p2.x,
            y: mt * mt * p1.y + 2 * mt * t * p.y + t * t * p2.y,
          };
          line(prev, q, pen);
          prev = q;
        }
        return;
      }
      // Vertical transition elbow (horizontal run turning UP or DOWN).
      const rd = classifyRiseDrop(model, f);
      const hPort = flatDir(pa.direction) ? pa : flatDir(pb.direction) ? pb : null;
      const fSize = fittingSize(model, f);
      drawRiseDropSymbol({
        kind: rd?.kind ?? "elbow_up",
        center: p,
        axis: rd?.axis ?? (hPort ? unit(plan(hPort.direction)) : { x: 1, y: 0 }),
        singleLine: true,
        shape: fSize?.shape === "rect" ? "rect" : "round",
        radius: nodeR,
        scaleMmPerPaperMm,
        pen,
        line,
        circle: circleFn,
      });
      if (hPort) jointTick(p, unit(plan(hPort.direction)), nodeR + 0.5 * scaleMmPerPaperMm, tickHalf * 0.85, line);
      return;
    }
    case "tee":
    case BRANCH_TAP_FITTING:
    case "wye": {
      const rd = classifyRiseDrop(model, f);
      const flatPorts = f.ports.filter((pt) => flatDir(pt.direction));
      if (rd) {
        const fSize = fittingSize(model, f);
        drawRiseDropSymbol({
          kind: rd.kind,
          center: p,
          axis: rd.axis,
          singleLine: true,
          shape: fSize?.shape === "rect" ? "rect" : "round",
          radius: nodeR,
          scaleMmPerPaperMm,
          pen,
          line,
          circle: circleFn,
        });
        for (const pt of flatPorts) {
          const pp = displayOffset ? add(plan(pt.position), displayOffset) : plan(pt.position);
          if (Math.hypot(pp.x - p.x, pp.y - p.y) > 1 && rd.kind === "tee_down") line(p, pp, pen);
          jointTick(p, unit(plan(pt.direction)), nodeR + 0.5 * scaleMmPerPaperMm, tickHalf * 0.85, line);
        }
        return;
      }
      const style = resolvedBranchStyle(model, f);
      if (style === "tee" || style === "swept_tee") {
        for (const pt of flatPorts) {
          const pp = displayOffset ? add(plan(pt.position), displayOffset) : plan(pt.position);
          // Hosted branch ports sit on the trunk's outer face; bridge back to the single-line trunk centreline.
          if (Math.hypot(pp.x - p.x, pp.y - p.y) > 1) line(p, pp, pen);
          jointTick(pp, unit(plan(pt.direction)), offset, tickHalf, line);
        }
        return;
      }
      // Data-driven wye / combo-wye schematic symbol aligned with resolved downstream flow direction.
      const hostSeg = f.host ? model.elements[f.host.segmentId] : undefined;
      const sweepLen = wyeSweepLenMm(model, f, scaleMmPerPaperMm);
      if (flatPorts.length >= 3) {
        const dirs = flatPorts.map((pt) => unit(plan(pt.direction)));
        let branchIdx = 2;
        for (let i = 0; i < dirs.length; i++) {
          const di = dirs[i];
          if (!di) continue;
          const hasOpposite = dirs.some((dj, j) => j !== i && dj !== undefined && di.x * dj.x + di.y * dj.y < -0.9);
          if (!hasOpposite) {
            branchIdx = i;
            break;
          }
        }
        for (const [i, pt] of flatPorts.entries()) {
          const pp = displayOffset ? add(plan(pt.position), displayOffset) : plan(pt.position);
          if (i !== branchIdx && Math.hypot(pp.x - p.x, pp.y - p.y) > 1) line(p, pp, pen);
          jointTick(pp, unit(plan(pt.direction)), i === branchIdx ? sweepLen : offset, tickHalf, line);
        }
        const bd = dirs[branchIdx];
        const md = dirs[(branchIdx + 1) % dirs.length];
        if (bd && md) {
          const branchPt = add(p, scale(bd, sweepLen));
          const trunkPt = add(p, scale(md, sweepLen));
          line(branchPt, trunkPt, pen);
          const branchPort = flatPorts[branchIdx];
          const bp = branchPort ? (displayOffset ? add(plan(branchPort.position), displayOffset) : plan(branchPort.position)) : p;
          if (Math.hypot(bp.x - p.x, bp.y - p.y) > 1) line(branchPt, bp, pen);
        }
      } else if (pa) {
        const bd = unit(plan(pa.direction));
        const trunkDir: Vec2 =
          hostSeg?.kind === "run_segment" && !vertical(hostSeg) ? hostPlanFlowDir(model, hostSeg) : perp(bd);
        if (style === "wye" && Math.abs(bd.x * trunkDir.x + bd.y * trunkDir.y) > 0.3) {
          // True 45° lateral wye: the branch segment itself already runs at 45° into `p` along downstream flow.
          const tickOff = Math.min(offset, sweepLen);
          jointTick(p, bd, tickOff, tickHalf, line);
          jointTick(p, trunkDir, tickOff, tickHalf, line);
          jointTick(p, scale(trunkDir, -1), tickOff, tickHalf, line);
          return;
        }
        const branchPt = add(p, scale(bd, sweepLen));
        const trunkPt = add(p, scale(trunkDir, sweepLen));
        if (style === "combo_wye") {
          // Smooth curved 90°->45° combination wye sweep tangent to branch at `branchPt` and downstream trunk at `trunkPt`.
          const steps = 6;
          let prev = branchPt;
          for (let i = 1; i <= steps; i++) {
            const t = i / steps;
            const mt = 1 - t;
            const q: Vec2 = {
              x: mt * mt * branchPt.x + 2 * mt * t * p.x + t * t * trunkPt.x,
              y: mt * mt * branchPt.y + 2 * mt * t * p.y + t * t * trunkPt.y,
            };
            line(prev, q, pen);
            prev = q;
          }
        } else {
          // Straight 45° diagonal lateral sweep.
          line(branchPt, trunkPt, pen);
        }
        jointTick(p, bd, sweepLen, tickHalf, line);
        jointTick(p, trunkDir, sweepLen, tickHalf, line);
        jointTick(p, scale(trunkDir, -1), Math.min(offset, sweepLen), tickHalf, line);
      }
      return;
    }
    case "accessory": {
      // Inline valve / cleanout / damper bowtie symbol along host segment axis.
      const hostSeg = f.host ? model.elements[f.host.segmentId] : undefined;
      const d = hostSeg?.kind === "run_segment" && !vertical(hostSeg) ? unit(sub(plan(hostSeg.end), plan(hostSeg.start))) : { x: 1, y: 0 };
      const n = perp(d);
      const halfLen = 1.4 * scaleMmPerPaperMm;
      const halfW = 1.0 * scaleMmPerPaperMm;
      const a1 = add(add(p, scale(d, -halfLen)), scale(n, halfW));
      const a2 = add(add(p, scale(d, -halfLen)), scale(n, -halfW));
      const b1 = add(add(p, scale(d, halfLen)), scale(n, halfW));
      const b2 = add(add(p, scale(d, halfLen)), scale(n, -halfW));
      line(a1, a2, pen);
      line(b1, b2, pen);
      line(a1, b2, pen);
      line(a2, b1, pen);
      return;
    }
    case "transition": {
      if (!pa || !pb || !flatDir(pa.direction)) return;
      const d = unit(plan(pa.direction));
      const n = perp(d);
      const aLarger = sizeWidth(pa.size) >= sizeWidth(pb.size);
      const halfLen = 1.4 * scaleMmPerPaperMm;
      const wBig = 1.2 * scaleMmPerPaperMm;
      const wSmall = 0.45 * scaleMmPerPaperMm;
      const pA = add(p, scale(d, halfLen));
      const pB = add(p, scale(d, -halfLen));
      const wA = aLarger ? wBig : wSmall;
      const wB = aLarger ? wSmall : wBig;
      const a1 = add(pA, scale(n, wA));
      const a2 = add(pA, scale(n, -wA));
      const b1 = add(pB, scale(n, wB));
      const b2 = add(pB, scale(n, -wB));
      line(a1, a2, "thin");
      line(b1, b2, "thin");
      line(a1, b1, "thin");
      line(a2, b2, "thin");
      return;
    }
    case "cap": {
      if (!pa || !flatDir(pa.direction)) return;
      const d = unit(plan(pa.direction));
      const n = perp(d);
      const w = 1.2 * scaleMmPerPaperMm;
      const capOut = scale(d, -0.7 * scaleMmPerPaperMm);
      const c1 = add(p, scale(n, w));
      const c2 = add(p, scale(n, -w));
      const tip1 = add(add(p, scale(n, w * 0.7)), capOut);
      const tip2 = add(add(p, scale(n, -w * 0.7)), capOut);
      line(c1, c2, pen);
      line(c1, tip1, pen);
      line(tip1, tip2, pen);
      line(tip2, c2, pen);
      return;
    }
    case "offset": {
      if (!pa || !pb) return;
      const a = plan(pa.position);
      const b = plan(pb.position);
      line(a, b, pen);
      if (flatDir(pa.direction)) jointTick(a, unit(plan(pa.direction)), 0, tickHalf, line);
      if (flatDir(pb.direction)) jointTick(b, unit(plan(pb.direction)), 0, tickHalf, line);
      return;
    }
  }
}

/** Effective nominal size of a fitting for single-line threshold checks (falls back to host segment for portless hosted accessories). */
function fittingSize(model: ModelState, f: RunFitting): RunSegment["size"] | undefined {
  if (f.ports[0]?.size) return f.ports[0].size;
  if (f.host) {
    const host = model.elements[f.host.segmentId];
    if (host?.kind === "run_segment") return host.size;
  }
  return undefined;
}

type FittingPlanStyle = "single" | "double" | {
  singlePort: RunFitting["ports"][number];
  doublePort: RunFitting["ports"][number];
};

/** Only single-line symbols move with stacked runs. Mixed transitions stay at the double-line connection. */
export function fittingPlanStyle(model: ModelState, f: RunFitting, detail: DetailLevel, threshold: number | null): FittingPlanStyle {
  const single = isSingleLineRun(f.domain, fittingSize(model, f), detail, threshold);
  const [a, b] = f.ports;
  if (f.fittingType === "transition" && a && b && flatDir(a.direction) &&
      single !== isSingleLineRun(f.domain, b.size, detail, threshold)) {
    return { singlePort: single ? a : b, doublePort: single ? b : a };
  }
  return single ? "single" : "double";
}

export function drawRunFitting(model: ModelState, f: RunFitting, line: LineFn, vanes = true, scaleMmPerPaperMm = 48, opts?: Pick<RunDrawOptions, "detail" | "singleLineBelowMm" | "singleLinePen" | "circle" | "riseSymbol" | "displayOffset" | "symbolScale" | "showInsulation">): void {
  if (opts?.showInsulation !== false) drawInsulationPlan(model, f, line);
  const detail = opts?.detail ?? (vanes ? "fine" : "medium");
  const threshold = opts?.singleLineBelowMm ?? null;
  const symScaleMm = scaleMmPerPaperMm * (opts?.symbolScale ?? 1);
  const style = opts !== undefined ? fittingPlanStyle(model, f, detail, threshold) : f.domain === "duct" ? "double" : "single";
  if (typeof style === "object") {
    const { singlePort, doublePort } = style;
    const p = plan(f.position);
    const d = unit(plan(doublePort.direction));
    const n = perp(d);
    const halfW = (f.domain === "duct" ? sizeWidth(doublePort.size) : drawnWidth(doublePort.size)) / 2;
    const halfLen = Math.max(halfW, 1.4 * scaleMmPerPaperMm);
    const pDouble = add(p, scale(d, halfLen));
    const pSingle = add(p, scale(unit(plan(singlePort.direction)), halfLen));
    const d1 = add(pDouble, scale(n, halfW));
    const d2 = add(pDouble, scale(n, -halfW));
    const pen = opts?.singleLinePen ?? (f.domain === "duct" ? "wide" : "medium");
    line(d1, d2, "medium");
    line(d1, pSingle, "medium");
    line(d2, pSingle, "medium");
    line(p, pSingle, pen);
    return;
  }
  const singleLine = style === "single";
  if (singleLine && opts !== undefined) {
    drawSchematicFitting(model, f, line, symScaleMm, opts.singleLinePen ?? (f.domain === "duct" ? "wide" : "medium"), opts.circle, opts.displayOffset);
    return;
  }
  const rd = classifyRiseDrop(model, f);
  if (!singleLine && rd) {
    if (drawsLibraryBody(f)) drawBody(model, f, line, vanes);
    const fSize = fittingSize(model, f);
    const isRect = fSize?.shape === "rect";
    const physR = fSize ? Math.max((isRect ? fSize.width : drawnWidth(fSize)) / 2, 0.8 * scaleMmPerPaperMm) : SCHEMATIC_NODE_RADIUS_MM * scaleMmPerPaperMm;
    const { weight } = systemLine(model, f.systemId);
    const symbol: RiseDropSymbolOptions = {
      kind: rd.kind,
      center: plan(f.position),
      axis: rd.axis,
      singleLine: false,
      shape: isRect ? "rect" : "round",
      radius: physR,
      ...(isRect && fSize.shape === "rect" ? { halfDepth: Math.max(fSize.height / 2, 0.8 * scaleMmPerPaperMm) } : {}),
      scaleMmPerPaperMm,
      pen: weight ?? "medium",
      line,
      circle: opts?.circle,
    };
    if (opts?.riseSymbol && (rd.kind === "elbow_up" || rd.kind === "tee_up")) {
      const leg = f.ports.find(pt => isPlumb(pt.direction) && pt.direction.z > 0);
      opts.riseSymbol(symbol, leg?.link?.elementId);
    } else drawRiseDropSymbol(symbol);
    return;
  }
  if (!singleLine && drawsLibraryBody(f) && drawBody(model, f, line, vanes)) return;
  const p = plan(f.position);
  const [pa, pb] = f.ports;
  const flat = (d: { z: number }) => Math.abs(d.z) < 1e-6;
  const isDuct = f.domain === "duct";
  switch (f.fittingType) {
    case BEND_FITTING: {
      if (!pa || !pb) return;
      const w = (isDuct ? sizeWidth(pa.size) : drawnWidth(pa.size)) / 2;
      if (flat(pa.direction) && flat(pb.direction) && !singleLine) {
        const la = perp(unit(plan(pa.direction)));
        const lb = perp(unit(plan(pb.direction)));
        const inner = add(p, sub(scale(la, w), scale(lb, w)));
        const outer = add(p, sub(scale(lb, w), scale(la, w)));
        line(add(p, scale(la, w)), inner, "medium");
        line(inner, add(p, scale(lb, -w)), "medium");
        line(add(p, scale(la, -w)), outer, "medium");
        line(outer, add(p, scale(lb, w)), "medium");
      }
      return;
    }
    case "transition": {
      if (!pa || !pb || !flat(pa.direction)) return;
      const n = perp(unit(plan(pa.direction)));
      const w = Math.max(sizeWidth(pa.size), sizeWidth(pb.size)) / 2;
      line(add(p, scale(n, w)), add(p, scale(n, -w)), isDuct ? "medium" : "wide");
      return;
    }
    case "cap": {
      if (!pa || !flat(pa.direction)) return;
      const n = perp(unit(plan(pa.direction)));
      const w = isDuct ? sizeWidth(pa.size) / 2 : Math.max(sizeWidth(pa.size), 60);
      line(add(p, scale(n, w)), add(p, scale(n, -w)), "wide");
      return;
    }
    case BRANCH_TAP_FITTING:
    case "tee":
    case "wye": {
      if (!pa) return;
      const at = plan(pa.position);
      const d = unit(plan(pa.direction));
      const n = perp(d);
      const w = sizeWidth(pa.size) / 2;
      if (isDuct) {
        line(add(at, scale(n, w)), add(at, scale(n, -w)), "thin");
      } else if (f.fittingType === "wye") {
        line(at, add(at, scale(add(d, n), Math.max(w * 2, 60))), "thin");
      } else {
        circle(at, Math.max(w, 25), line, "thin");
      }
      return;
    }
    case "offset": {
      if (!pa || !pb || !flat(pa.direction)) return;
      const n = perp(unit(plan(pb.direction)));
      const w = sizeWidth(pa.size) / 2;
      line(add(plan(pa.position), scale(n, w)), add(plan(pb.position), scale(n, w)), "medium");
      line(add(plan(pa.position), scale(n, -w)), add(plan(pb.position), scale(n, -w)), "medium");
      return;
    }
  }
}

const MARK_SIZE_MM = 2.5;
const CLEARANCE_TEXT_MM = 1.8;

const UNIT_CIRCLE_CACHE = new Map<number, readonly Vec2[]>();

function unitCircle(steps: number): readonly Vec2[] {
  let ring = UNIT_CIRCLE_CACHE.get(steps);
  if (!ring) {
    const step = (Math.PI * 2) / steps;
    ring = Array.from({ length: steps }, (_, i) => ({ x: Math.cos(i * step), y: Math.sin(i * step) }));
    UNIT_CIRCLE_CACHE.set(steps, ring);
  }
  return ring;
}

function circlePolygon(center: Vec2, r: number, steps = 20): Vec2[] {
  const cx = center.x;
  const cy = center.y;
  return unitCircle(steps).map((q) => ({ x: cx + r * q.x, y: cy + r * q.y }));
}

function boxesOverlap(a: PartLabelBox, b: PartLabelBox): boolean {
  return a.min.x < b.max.x && b.min.x < a.max.x && a.min.y < b.max.y && b.min.y < a.max.y;
}

function worldTextMetrics(text: string, sizeMm: number, viewScale: number) {
  const h = sizeMm * viewScale;
  // Never narrower than the words print: wide letters and quote marks outrun a per-letter guess.
  const w = Math.max(h * 0.75, text.length * sizeMm * 0.74 * viewScale, paperTextWidth(text, sizeMm) * viewScale);
  const padX = 1.2 * viewScale;
  const padY = 0.55 * viewScale;
  return { w, h, padX, padY };
}

function worldTextBox(at: Vec2, text: string, sizeMm: number, viewScale: number, anchor: "start" | "middle" | "end" = "middle", rotationDeg = 0): PartLabelBox {
  const { w, h, padX, padY } = worldTextMetrics(text, sizeMm, viewScale);
  const x0 = (anchor === "start" ? 0 : anchor === "end" ? -w : -w / 2) - padX;
  const x1 = x0 + w + 2 * padX;
  const y0 = -h / 2 - padY;
  const y1 = h / 2 + padY;
  if (!rotationDeg) {
    return {
      min: { x: at.x + x0, y: at.y + y0 },
      max: { x: at.x + x1, y: at.y + y1 },
    };
  }
  const rad = (rotationDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [lx, ly] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as const) {
    const wx = at.x + lx * c - ly * s;
    const wy = at.y + lx * s + ly * c;
    if (wx < minX) minX = wx;
    if (wy < minY) minY = wy;
    if (wx > maxX) maxX = wx;
    if (wy > maxY) maxY = wy;
  }
  return { min: { x: minX, y: minY }, max: { x: maxX, y: maxY } };
}

/** Rings (in multiples of the 1.8 mm paper gap) a mark tries beside its symbol, and further off on a leader when none of those is clear. */
const MARK_NEAR_RINGS = [1, 2.1, 3.2] as const;
const MARK_NEAR_RINGS_UNDER_RUNS = [1, 2.1, 3.2, 4.5, 6] as const;
const MARK_LEADER_RINGS = [5, 7.5, 10] as const;
/** Paper mm between a mark's box and its symbol past which the mark draws a leader to it. */
const MARK_LEADER_GAP_MM = 3;

/**
 * Where a part's automatic mark goes (world mm, its centre) and whether it
 * needs a leader back to its part. `bounds` and the search are on the page. The first spot beside the symbol clear of
 * every symbol, wall and printed word in `taken` (other marks, placed tags,
 * size labels, room names), of the runs printed over marks and of the lines
 * of single-line runs wins. With none,
 * the mark moves further off on a leader to the first clear spot there; only
 * then does it settle under a run, and as a last resort it takes the first
 * spot that covers no other words (a symbol or wall line at worst), never
 * another tag when a spot without one exists. An in-line part a foot or two
 * up a run from the terminal it serves crowds both marks into the same few
 * spots; this keeps the second off the first.
 */
function placePartMark(
  part: PartInstance,
  mark: string,
  bounds: PartLabelBox | null,
  viewScale: number,
  taken: PartLabelStore | undefined,
  hasCenterText: boolean,
  markSizeMm = MARK_SIZE_MM,
  coveringRuns?: PartLabelIndex,
  fits?: DrawPartSymbolOptions["markFits"],
  runLines?: Pick<PartLabelIndex, "overlaps">,
) {
  const page = pageOf(taken);
  const partAt = page.to(part.position);
  const textH = markSizeMm * viewScale;
  const textW = Math.max(textH * 0.75, mark.length * markSizeMm * 0.72 * viewScale);
  const gap = 1.8 * viewScale;
  const box = bounds ?? { min: { x: partAt.x - 1.5 * viewScale, y: partAt.y - 1.5 * viewScale }, max: { x: partAt.x + 1.5 * viewScale, y: partAt.y + 1.5 * viewScale } };
  const cx = (box.min.x + box.max.x) / 2;
  const cy = (box.min.y + box.max.y) / 2;
  const bw = box.max.x - box.min.x;
  const bh = box.max.y - box.min.y;
  // Large parts with empty interior (e.g. wide boxes) can keep their mark centered when clear.
  // Turned off square, a symbol's box on the page is bigger than the room inside the symbol.
  const symbol = box.inModel && sub(box.inModel.max, box.inModel.min);
  const sideways = Math.round(page.turnDeg / 90) % 2 !== 0;
  const roomW = symbol ? Math.min(bw, sideways ? symbol.y : symbol.x) : bw;
  const roomH = symbol ? Math.min(bh, sideways ? symbol.x : symbol.y) : bh;
  const canCenter = !hasCenterText && roomW >= textW * 1.6 && roomH >= textH * 2.2;
  // Prefer the room-facing side (+Y in part local coordinates) first so wall-mounted devices never stamp marks onto their host wall.
  const normal = page.to(sub(partToWorld(part, { x: 0, y: 1 }), part.position));
  const nLen = Math.hypot(normal.x, normal.y) || 1;
  const nx = normal.x / nLen;
  const ny = normal.y / nLen;
  const ring = (k: number): Vec2[] => {
    const dx = textW / 2 + gap * k;
    const dy = textH / 2 + gap * k;
    const roomSide: Vec2 = { x: cx + nx * (bw / 2 + dx), y: cy + ny * (bh / 2 + dy) };
    const roomDiagR: Vec2 = { x: roomSide.x + (Math.abs(ny) > 0.5 ? dx * 0.7 : 0), y: roomSide.y + (Math.abs(nx) > 0.5 ? dy * 0.8 : 0) };
    const roomDiagL: Vec2 = { x: roomSide.x - (Math.abs(ny) > 0.5 ? dx * 0.7 : 0), y: roomSide.y - (Math.abs(nx) > 0.5 ? dy * 0.8 : 0) };
    return [
      roomSide,
      roomDiagR,
      roomDiagL,
      { x: box.max.x + dx * 0.85, y: box.max.y + dy * 0.75 }, // top-right
      { x: cx, y: box.max.y + dy }, // top
      { x: box.max.x + dx, y: cy }, // right
      { x: cx, y: box.min.y - dy }, // bottom
      { x: box.min.x - dx, y: cy }, // left
      { x: box.max.x + dx * 0.85, y: box.min.y - dy * 0.75 }, // bottom-right
      { x: box.min.x - dx * 0.85, y: box.max.y + dy * 0.75 }, // top-left
      { x: box.min.x - dx * 0.85, y: box.min.y - dy * 0.75 }, // bottom-left
    ];
  };
  // Measure once per mark, even when a crowded view needs every ring.
  const { w: width, padX, padY } = worldTextMetrics(mark, markSizeMm, viewScale);
  const halfW = width / 2 + padX;
  const halfH = textH / 2 + padY;
  const own = bounds ?? { min: partAt, max: partAt };
  type Candidate = { at: Vec2; baseline: Vec2; head: PartLabelBox; leader?: readonly [Vec2, Vec2] };
  let best: Candidate | undefined;
  let bestCost = Infinity;
  let candidatesTried = 0;
  let rejectedByCrop = 0;
  const near = coveringRuns ? MARK_NEAR_RINGS_UNDER_RUNS : MARK_NEAR_RINGS;
  const rings = canCenter ? [0, ...near, ...MARK_LEADER_RINGS] : [...near, ...MARK_LEADER_RINGS];
  search: for (const k of rings) {
    for (const at of k ? ring(k) : [{ x: cx, y: cy }]) {
      candidatesTried += 1;
      const baseline = { x: at.x, y: at.y - textH * 0.35 };
      if (fits && !fits(page.from(baseline), mark, markSizeMm, width)) {
        rejectedByCrop += 1;
        continue;
      }
      const head = { min: { x: at.x - halfW, y: at.y - halfH }, max: { x: at.x + halfW, y: at.y + halfH } };
      // Prefer unobstructed text to a spot under a run, then linework, then words.
      // Even ranks leave a tie-break for a leader that crosses text.
      let cost = 0;
      if (taken && overlapsLabelStore(taken, head)) cost = overlapsWordsInStore(taken, head) ? 6 : 4;
      else if (coveringRuns?.overlaps(head) || runLines?.overlaps(head)) cost = 2;
      if (cost >= bestCost) continue;
      const tail = nearestOnBox(own, at);
      const start = nearestOnBox(head, tail);
      const leader = k >= MARK_LEADER_RINGS[0] || Math.hypot(start.x - tail.x, start.y - tail.y) > MARK_LEADER_GAP_MM * viewScale
        ? [start, tail] as const : undefined;
      // Of equally clear heads prefer one whose leader doesn't strike through another label.
      const crosses = leader && taken && overlapsWordsInStore(taken, {
        min: { x: Math.min(start.x, tail.x), y: Math.min(start.y, tail.y) },
        max: { x: Math.max(start.x, tail.x), y: Math.max(start.y, tail.y) },
      }, leader);
      const score = cost + (crosses ? 1 : 0);
      if (score >= bestCost) continue;
      best = { at, baseline, head, leader };
      bestCost = score;
      if (score === 0) break search;
    }
  }
  if (best) addLabelBox(taken, asWords(best.head));
  const placed = best && {
    at: page.from(best.at),
    baseline: page.from(best.baseline),
    leader: best.leader && ([page.from(best.leader[0]), page.from(best.leader[1])] as const),
  };
  return { placed, candidatesTried, rejectedByCrop };
}

/** The point of `box` nearest to `p`. */
function nearestOnBox(box: PartLabelBox, p: Vec2): Vec2 {
  return { x: Math.max(box.min.x, Math.min(box.max.x, p.x)), y: Math.max(box.min.y, Math.min(box.max.y, p.y)) };
}

/**
 * A placed part in a plan: its plan symbol, its 3D body seen from above, or
 * both, as its type says unless the view's category says symbol or body
 * (`planSymbol`, from `categories/resolve.ts`; null keeps the type's).
 */
export function drawPartSymbol(
  model: ModelState,
  part: PartInstance,
  line: LineFn,
  text: TextFn,
  planSymbol: boolean | null = null,
  detail: DetailLevel = "medium",
  opts: DrawPartSymbolOptions = {},
): void {
  const viewScale = opts.scale ?? DEFAULT_SYMBOL_SCALE;
  const symScale = opts.symbolScale ?? 1;
  const resolved = opts.resolvedPlan === undefined ? resolvePartPlan(model, part, planSymbol, detail, viewScale, symScale) : opts.resolvedPlan;
  if (!resolved) return;
  const w = (q: Vec2) => partToWorld(part, q);
  if (resolved.planDisplay === "model" || resolved.planDisplay === "both") {
    drawPartModelPlan(model, part, line, detail, viewScale, resolved.planDisplay === "model" ? opts.missingPlanParts : undefined, opts.noHiddenLines);
  }
  const symbols = resolved.symbols;
  const fill = opts.fill;
  // What the symbol takes up on the page: its mark goes beside that.
  const page = pageOf(opts.takenBoxes);
  const extent = new PageExtent(page);
  const grow = (q: Vec2) => extent.grow(q);
  let hasCenterText = false;

  // Pass 1: opaque white masks first so background linework and under-parts runs never bleed through.
  // Cache tessellated circle rings so Pass 3 reuses the exact vertices without recomputing cos/sin.
  const circleRings = new Map<ResolvedSymbol, Vec2[]>();
  const ringFor = (s: ResolvedSymbol, c: Vec2, r: number): Vec2[] => {
    let pts = circleRings.get(s);
    if (!pts) {
      pts = circlePolygon(c, r, r <= 2.5 * viewScale ? 24 : 32);
      circleRings.set(s, pts);
    }
    return pts;
  };
  if (fill) {
    for (const s of symbols) {
      if (s.kind === "rect" && s.fill === "mask") {
        const hx = s.size.x / 2;
        const hy = s.size.y / 2;
        const c = s.center;
        fill([w({ x: c.x - hx, y: c.y - hy }), w({ x: c.x + hx, y: c.y - hy }), w({ x: c.x + hx, y: c.y + hy }), w({ x: c.x - hx, y: c.y + hy })], 1);
      } else if (s.kind === "circle" && s.fill === "mask") {
        fill(ringFor(s, w(s.center), s.radius), 1);
      } else if (s.kind === "polyline" && s.closed && s.fill === "mask" && s.points.length >= 3) {
        fill(s.points.map(w), 1);
      }
    }
    // Pass 2: solid black fills (half-filled indicators, shaded symbols).
    for (const s of symbols) {
      if (s.kind === "rect" && s.fill === "solid") {
        const hx = s.size.x / 2;
        const hy = s.size.y / 2;
        const c = s.center;
        fill([w({ x: c.x - hx, y: c.y - hy }), w({ x: c.x + hx, y: c.y - hy }), w({ x: c.x + hx, y: c.y + hy }), w({ x: c.x - hx, y: c.y + hy })], 0);
      } else if (s.kind === "circle" && s.fill === "solid") {
        fill(ringFor(s, w(s.center), s.radius), 0);
      } else if (s.kind === "polyline" && s.closed && s.fill === "solid" && s.points.length >= 3) {
        fill(s.points.map(w), 0);
      }
    }
  }

  // Pass 3: symbol strokes and embedded text.
  for (const s of symbols) {
    switch (s.kind) {
      case "rect": {
        const hx = s.size.x / 2;
        const hy = s.size.y / 2;
        const c = s.center;
        const pen = s.pen ?? "medium";
        const corners = [w({ x: c.x - hx, y: c.y - hy }), w({ x: c.x + hx, y: c.y - hy }), w({ x: c.x + hx, y: c.y + hy }), w({ x: c.x - hx, y: c.y + hy })];
        for (let i = 0; i < 4; i++) {
          const a = corners[i] ?? c;
          const b = corners[(i + 1) % 4] ?? c;
          line(a, b, pen);
          grow(a);
        }
        break;
      }
      case "circle": {
        const c = w(s.center);
        const pen = s.pen ?? "medium";
        if (opts.circle) {
          opts.circle(c, s.radius, pen);
        } else {
          const pts = ringFor(s, c, s.radius);
          const [first] = pts;
          let from: Vec2 | undefined;
          for (const to of pts) {
            if (from) line(from, to, pen);
            from = to;
          }
          if (from && first) line(from, first, pen);
        }
        extent.grow(c, s.radius);
        break;
      }
      case "arc": {
        const pts = arcPolyline(s.center, s.radius, s.startDeg, s.sweepDeg).map(w);
        const pen = s.pen ?? "medium";
        let from: Vec2 | undefined;
        for (const to of pts) {
          if (from) {
            line(from, to, pen);
            grow(from);
            grow(to);
          }
          from = to;
        }
        break;
      }
      case "line": {
        const [a, b] = lineEndpoints(s, w);
        line(a, b, s.pen ?? "thin");
        grow(a);
        grow(b);
        break;
      }
      case "polyline": {
        const pts = s.points.map(w);
        const pen = s.pen ?? "medium";
        let from: Vec2 | undefined;
        for (const to of pts) {
          if (from) {
            line(from, to, pen);
            grow(from);
            grow(to);
          }
          from = to;
        }
        const [first] = pts;
        if (s.closed && pts.length > 2 && from && first) line(from, first, pen);
        break;
      }
      case "text": {
        const baseAt = w(s.at);
        const withPart = s.orientation === "with_part";
        const rotDeg = withPart ? part.rotationDeg : 0;
        let anchor = s.anchor;
        let rawAt = baseAt;
        if (s.uprightOffset) {
          if (withPart) {
            rawAt = w({ x: s.at.x + s.uprightOffset[0], y: s.at.y + s.uprightOffset[1] });
          } else {
            let ox = s.uprightOffset[0];
            const oy = s.uprightOffset[1];
            // When a wall-mounted part faces left on the page (mounted on an east/right wall), a positive
            // start-anchored uprightOffset (+X) would push the label back into the host wall;
            // mirror it to the room-facing side (-X, end-anchored) so labels stay clear of walls.
            const normal = page.to(sub(w({ x: 0, y: 1 }), part.position));
            if (anchor === "start" && ox > 0 && normal.x < -0.5) {
              ox = -ox;
              anchor = "end";
            } else if (anchor === "end" && ox < 0 && normal.x > 0.5) {
              ox = -ox;
              anchor = "start";
            }
            rawAt = add(baseAt, page.from({ x: ox, y: oy }));
          }
        }
        // Paper-space symbols plot at fixed paper mm (`heightMm * symScale`); model-space symbols plot
        // proportionally to their geometry (`heightMm / viewScale`, already scaled by `minPaperMm` boost in `part-outline.ts`).
        const sizeMm = s.units === "paper" ? s.heightMm * symScale : Math.max(0.65, Math.min(4.5, s.heightMm / viewScale));
        // SVG/PDF text `y` is the baseline; shift down the page by 0.35em so centered glyphs sit dead-center.
        const shift = sizeMm * 0.35 * viewScale;
        const rad = (rotDeg * Math.PI) / 180;
        const mid = page.to(rawAt);
        const at = page.from(withPart && rotDeg
          ? { x: mid.x + Math.sin(rad) * shift, y: mid.y - Math.cos(rad) * shift }
          : { x: mid.x, y: mid.y - shift });
        const style: TextDrawStyle | undefined =
          s.mask || rotDeg
            ? { ...(s.mask ? { mask: true } : {}), ...(rotDeg ? { rotationDeg: rotDeg } : {}) }
            : undefined;
        text(at, s.text, sizeMm, anchor, style);
        const tb = worldTextBox(mid, s.text, sizeMm, viewScale, anchor ?? "middle", rotDeg);
        growBox(extent.onPage, tb.min);
        growBox(extent.onPage, tb.max);
        addLabelBox(opts.takenBoxes, asWords(tb));
        if (Math.hypot(s.at.x, s.at.y) < 1e-3) hasCenterText = true;
        break;
      }
    }
  }
  if (!extent.box() && resolved.bodyBounds) extent.growAll(resolved.bodyOutline);
  const symbolBox = extent.box();
  if (symbolBox) addLabelBox(opts.takenBoxes, symbolBox);
  const rawMark = autoPartMark(model, part, opts.typeMarkFallback);
  if (rawMark && opts.showMark !== false) {
    const markStyle = resolveTextStyle(model, "part_mark");
    const markText = markStyle?.uppercase ? drawingCaps(rawMark) : rawMark;
    const markSize = markStyle?.textSizeMm ?? MARK_SIZE_MM;
    const attempt = placePartMark(part, markText, symbolBox, viewScale, opts.takenBoxes, hasCenterText, markSize, opts.coveringRuns, opts.markFits, opts.runLines);
    const placed = attempt.placed;
    if (placed) {
      if (placed.leader) line(...placed.leader, "thin");
      text(
        placed.baseline,
        markText,
        markSize,
        "middle",
        markStyle
          ? {
              mask: markStyle.mask,
              bold: markStyle.bold,
              italic: markStyle.italic,
              fontFamily: markStyle.fontFamily,
              color: markStyle.color,
            }
          : undefined,
      );
      opts.onMarkPlaced?.({ partId: part.id, text: markText, at: placed.at, sizeMm: markSize });
    } else {
      opts.onMarkUnresolved?.({
        partId: part.id,
        text: markText,
        reason: "no_fitting_candidate",
        candidatesTried: attempt.candidatesTried,
        rejectedByCrop: attempt.rejectedByCrop,
      });
    }
  }
  if (!opts.skipClearances) drawPartClearances(model, part, line, text, viewScale, opts.takenBoxes);
}

/** Clearance zones draw dashed (paper mm) in halftone, never as part of the part's body. */
export const CLEARANCE_DASH: readonly number[] = [2.2, 1.2];

const CLEARANCE_LABEL_MAX_MM = CLEARANCE_TEXT_MM * 0.65;
const CLEARANCE_LABEL_MIN_MM = 0.9;

/** Compact CAD label for tight clearance boxes when the full zone name would clutter equipment or marks. */
function compactClearanceLabel(label: string): string {
  const code = label.match(/\b\d{3}\.\d+\b/)?.[0];
  if (code) return `${code} CLR`;
  if (/WORKING\s+SPACE/i.test(label)) return "WORK CLR";
  if (/SERVICE/i.test(label)) return "SVC CLR";
  if (/COMBUSTIBLE/i.test(label)) return "COMB CLR";
  return label.length > 12 ? "CLR" : label;
}

/** Wrap a clearance zone label onto lines that stay strictly inside its dashed outline. */
function wrapClearanceText(label: string, maxWorldW: number, fontMm: number, viewScale: number): readonly string[] {
  const charW = fontMm * 0.58 * viewScale;
  const maxChars = Math.max(6, Math.floor((maxWorldW * 0.86) / Math.max(1, charW)));
  if (label.length <= maxChars) return [label];
  const words = label.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    if (!cur) {
      cur = w;
    } else if (cur.length + 1 + w.length <= maxChars) {
      cur = `${cur} ${w}`;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Where else in its zone a clearance note may go, as fractions of the room around it: nearest the middle first. */
const CLEARANCE_LABEL_SHIFTS: ReadonlyArray<readonly [number, number]> = [
  [0, 0.5], [0, -0.5], [0.5, 0], [-0.5, 0], [0, 1], [0, -1], [1, 0], [-1, 0], [1, 1], [-1, 1], [1, -1], [-1, -1],
];

function drawClearanceLabel(
  label: string,
  candidates: ReadonlyArray<{ readonly mid: Vec2; readonly w: number; readonly h: number; readonly along?: Vec2 }>,
  text: TextFn,
  viewScale: number,
  takenBoxes?: PartLabelStore,
  coveringRuns?: PartLabelIndex,
): void {
  const short = compactClearanceLabel(label);
  const textsToTry = short !== label ? [label, short] : [label];
  for (const cand of candidates) {
    for (const candidateText of textsToTry) {
      let fontMm = CLEARANCE_LABEL_MAX_MM;
      let lines = wrapClearanceText(candidateText, cand.w, fontMm, viewScale);
      const fitsBox = () =>
        lines.length <= 2 &&
        lines.length * fontMm * 1.25 * viewScale <= cand.h * 0.82 &&
        lines.every((l) => l.length * fontMm * 0.58 * viewScale <= cand.w * 0.88);
      while (fontMm > CLEARANCE_LABEL_MIN_MM && !fitsBox()) {
        fontMm = Math.max(CLEARANCE_LABEL_MIN_MM, fontMm - 0.1);
        lines = wrapClearanceText(candidateText, cand.w, fontMm, viewScale);
      }
      if (!fitsBox()) continue;

      const stepWorld = fontMm * 1.25 * viewScale;
      const totalH = (lines.length - 1) * stepWorld;
      const longest = lines.reduce((a, b) => (b.length > a.length ? b : a), "");
      const baseBox = worldTextBox(cand.mid, longest, fontMm, viewScale);
      const halfW = (baseBox.max.x - baseBox.min.x) / 2;
      const halfH = (totalH + fontMm * viewScale) / 2;
      const boxAt = (c: Vec2): PartLabelBox => ({ min: { x: c.x - halfW, y: c.y - halfH }, max: { x: c.x + halfW, y: c.y + halfH } });
      // Never draw clearance text over an existing equipment mark or symbol.
      const clear = (c: Vec2) => !takenBoxes || !overlapsLabelStore(takenBoxes, boxAt(c));
      let mid = cand.mid;
      if (coveringRuns?.overlaps(boxAt(mid))) {
        // A run prints over the middle of the zone: use another spot inside it when one is clear.
        const u = cand.along ?? { x: 1, y: 0 };
        const reachU = Math.max(0, cand.w * 0.47 - halfW);
        const reachV = Math.max(0, cand.h * 0.45 - halfH);
        const moved = CLEARANCE_LABEL_SHIFTS.map(([a, b]) => ({
          x: cand.mid.x + u.x * a * reachU - u.y * b * reachV,
          y: cand.mid.y + u.y * a * reachU + u.x * b * reachV,
        })).find((c) => clear(c) && !coveringRuns.overlaps(boxAt(c)));
        if (moved) mid = moved;
      }
      if (!clear(mid)) continue;
      const fullBox = boxAt(mid);

      const baselineShift = fontMm * 0.35 * viewScale;
      for (const [i, words] of lines.entries()) {
        const p: Vec2 = { x: mid.x, y: mid.y + totalH / 2 - i * stepWorld - baselineShift };
        text(p, words, fontMm, "middle");
      }
      addLabelBox(takenBoxes, asWords(fullBox));
      return;
    }
  }
}

export interface BatchedClearanceZone {
  readonly name: string;
  readonly corners: readonly [Vec2, Vec2, Vec2, Vec2];
  readonly line: LineFn;
  readonly text: TextFn;
}

function zoneOnPage(zone: BatchedClearanceZone, page: PageAxes): BatchedClearanceZone {
  const [a, b, c, d] = zone.corners;
  return {
    name: zone.name,
    corners: [page.to(a), page.to(b), page.to(c), page.to(d)],
    line: (from, to, pen, dash) => zone.line(page.from(from), page.from(to), pen, dash),
    text: (at, text, size, anchor, style) => zone.text(page.from(at), text, size, anchor, style),
  };
}

/** The gaps between consecutive numbers of a sorted list, each as its two ends. */
function spansBetween(stops: readonly number[]): Array<readonly [number, number]> {
  const spans: Array<readonly [number, number]> = [];
  let from: number | undefined;
  for (const to of stops) {
    if (from !== undefined) spans.push([from, to]);
    from = to;
  }
  return spans;
}

/** Merge touching or overlapping clearance zones with the same label and alignment into one clean dashed boundary and one centered label. */
export function drawPartClearancesBatch(
  modelZones: readonly BatchedClearanceZone[],
  viewScale = DEFAULT_SYMBOL_SCALE,
  takenBoxes?: PartLabelStore,
  coveringRuns?: PartLabelIndex,
): void {
  if (modelZones.length === 0) return;
  // On the page, where the note prints level: its zone's width there is the room it has.
  const page = pageOf(takenBoxes);
  const zones = page.turnDeg ? modelZones.map((z) => zoneOnPage(z, page)) : modelZones;
  const MERGE_TOL_MM = 50;
  // Canonical orientation angle in [0, pi/2) so 0/90/180/270 boxes share one local orthogonal grid.
  const angleOf = (c: readonly [Vec2, Vec2, Vec2, Vec2]): number => {
    const a = Math.atan2(c[1].y - c[0].y, c[1].x - c[0].x);
    let m = ((a % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
    if (Math.abs(m - Math.PI / 2) < 0.03) m = 0;
    return m;
  };
  interface LocalBox {
    readonly zone: BatchedClearanceZone;
    readonly label: string;
    readonly angle: number;
    readonly minU: number;
    readonly maxU: number;
    readonly minV: number;
    readonly maxV: number;
  }
  const byBucket = new Map<string, LocalBox[]>();
  for (const zone of zones) {
    const label = drawingCaps(zone.name);
    const angle = angleOf(zone.corners);
    const bucketAngle = Math.round((angle * 180) / Math.PI / 2) * 2;
    const key = `${label}\u0000${bucketAngle}`;
    const cos = Math.cos(-angle);
    const sin = Math.sin(-angle);
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const q of zone.corners) {
      const u = q.x * cos - q.y * sin;
      const v = q.x * sin + q.y * cos;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const list = byBucket.get(key);
    const entry: LocalBox = { zone, label, angle, minU, maxU, minV, maxV };
    if (list) list.push(entry);
    else byBucket.set(key, [entry]);
  }

  for (const list of byBucket.values()) {
    // Connected components of overlapping or touching boxes (within MERGE_TOL_MM).
    const visited = new Array<boolean>(list.length).fill(false);
    for (const [start, rep] of list.entries()) {
      if (visited[start]) continue;
      const cluster: LocalBox[] = [];
      const stack = [start];
      visited[start] = true;
      for (let at = stack.pop(); at !== undefined; at = stack.pop()) {
        const cur = list[at];
        if (!cur) continue;
        cluster.push(cur);
        for (let j = 0; j < list.length; j++) {
          const o = list[j];
          if (!o || visited[j]) continue;
          if (cur.minU <= o.maxU + MERGE_TOL_MM && cur.maxU >= o.minU - MERGE_TOL_MM && cur.minV <= o.maxV + MERGE_TOL_MM && cur.maxV >= o.minV - MERGE_TOL_MM) {
            visited[j] = true;
            stack.push(j);
          }
        }
      }
      if (cluster.length === 1) {
        const c = rep.zone.corners;
        for (let i = 0; i < 4; i++) rep.zone.line(c[i] ?? c[0], c[(i + 1) % 4] ?? c[0], "thin", [...CLEARANCE_DASH]);
        const xs = c.map((p) => p.x);
        const ys = c.map((p) => p.y);
        const zoneW = Math.max(1, Math.max(...xs) - Math.min(...xs));
        const zoneH = Math.max(1, Math.max(...ys) - Math.min(...ys));
        const mid: Vec2 = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
        drawClearanceLabel(rep.label, [{ mid, w: zoneW, h: zoneH }], rep.zone.text, viewScale, takenBoxes, coveringRuns);
        continue;
      }

      // Snap near-identical coordinates (within MERGE_TOL_MM) so side-by-side boxes with tiny gaps fuse into one smooth outline.
      const dedupeCoords = (raw: number[]): number[] => {
        raw.sort((a, b) => a - b);
        const out: number[] = [];
        for (const v of raw) {
          const last = out[out.length - 1];
          if (last === undefined || v - last > 1e-3) out.push(v);
        }
        return out;
      };
      const us = dedupeCoords(cluster.flatMap((b) => [b.minU, b.maxU]));
      const vs = dedupeCoords(cluster.flatMap((b) => [b.minV, b.maxV]));
      const pad = MERGE_TOL_MM / 2;
      // Each cell of the grid, by column then row. A cell is filled if any rectangle covers it, or if it bridges
      // a tiny gap (<= MERGE_TOL_MM) between two touching boxes along one axis.
      const rowSpans = spansBetween(vs);
      const filled = spansBetween(us).map(([u0, u1]) => {
        const mu = (u0 + u1) / 2;
        return rowSpans.map(([v0, v1]) => {
          const mv = (v0 + v1) / 2;
          return (
            cluster.some((b) => mu >= b.minU - 1e-3 && mu <= b.maxU + 1e-3 && mv >= b.minV - 1e-3 && mv <= b.maxV + 1e-3) ||
            (u1 - u0 <= MERGE_TOL_MM && cluster.some((b) => mu >= b.minU - pad && mu <= b.maxU + pad && mv >= b.minV - 1e-3 && mv <= b.maxV + 1e-3)) ||
            (v1 - v0 <= MERGE_TOL_MM && cluster.some((b) => mv >= b.minV - pad && mv <= b.maxV + pad && mu >= b.minU - 1e-3 && mu <= b.maxU + 1e-3))
          );
        });
      });
      // Outside the grid nothing is filled, so the outer edges are boundaries too.
      const isFilled = (ci: number, ri: number) => filled[ci]?.[ri] === true;
      const cos = Math.cos(rep.angle);
      const sin = Math.sin(rep.angle);
      const toWorld = (u: number, v: number): Vec2 => ({ x: u * cos - v * sin, y: u * sin + v * cos });
      // Emit merged horizontal boundary segments.
      for (const [ri, v] of vs.entries()) {
        let runStart: number | null = null;
        for (const [ci, u] of us.entries()) {
          const isEdge = isFilled(ci, ri - 1) !== isFilled(ci, ri);
          if (isEdge && runStart === null) runStart = u;
          else if (!isEdge && runStart !== null) {
            rep.zone.line(toWorld(runStart, v), toWorld(u, v), "thin", [...CLEARANCE_DASH]);
            runStart = null;
          }
        }
      }
      // Emit merged vertical boundary segments.
      for (const [ci, u] of us.entries()) {
        let runStart: number | null = null;
        for (const [ri, v] of vs.entries()) {
          const isEdge = isFilled(ci - 1, ri) !== isFilled(ci, ri);
          if (isEdge && runStart === null) runStart = v;
          else if (!isEdge && runStart !== null) {
            rep.zone.line(toWorld(u, runStart), toWorld(u, v), "thin", [...CLEARANCE_DASH]);
            runStart = null;
          }
        }
      }
      // Pick candidate interior positions inside the merged polygon's largest filled sub-rectangles
      // (never in the empty notch of an L-shaped merged clearance), largest first.
      const labelCands: Array<{ readonly mid: Vec2; readonly w: number; readonly h: number; readonly area: number; readonly along: Vec2 }> = [];
      for (const b of cluster) {
        const w = Math.max(1, b.maxU - b.minU);
        const h = Math.max(1, b.maxV - b.minV);
        const cx = (b.minU + b.maxU) / 2;
        const cy = (b.minV + b.maxV) / 2;
        labelCands.push({ mid: toWorld(cx, cy), w, h, area: w * h, along: { x: cos, y: sin } });
      }
      labelCands.sort((a, b) => b.area - a.area);
      drawClearanceLabel(rep.label, labelCands, rep.zone.text, viewScale, takenBoxes, coveringRuns);
    }
  }
}

/** A placed part's clearance zones in plan: a dashed outline each, with wrapped text kept strictly inside the zone. */
export function drawPartClearances(model: ModelState, part: PartInstance, line: LineFn, text: TextFn, viewScale = DEFAULT_SYMBOL_SCALE, takenBoxes?: PartLabelStore): void {
  const zones: BatchedClearanceZone[] = partClearances(model, part).map((z) => ({
    name: clearanceLabel(z),
    corners: z.corners,
    line,
    text,
  }));
  drawPartClearancesBatch(zones, viewScale, takenBoxes);
}
