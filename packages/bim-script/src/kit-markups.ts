import {
  DEFAULT_HIGHLIGHTER_OPACITY,
  DEFAULT_HIGHLIGHTER_WIDTH_MM,
  DEFAULT_MARKER_COLOR,
  DEFAULT_MARKER_WIDTH_MM,
  MARKUP_STATUSES,
  buildSheetBaseScene,
  copyPlainData,
  documentIndex,
  isMarkupViewType,
  layoutMarkupLabels,
  markupBounds,
  orphanedMarkups,
  pdfMarkupCommands, pdfMarkupOf, questionsIn, questionAt, type PdfMarkup, type PdfMarkupSpec,
  markupOwnerWarning,
  markupViewportContext,
  sheetPaperSize,
  sheetViewports,
  viewFrameSource,
  type DrawingItem,
  type MarkupLabel,
  type MarkupKind,
  type MarkupRevisionSpec,
  type MarkupRevisionStatus,
  type MarkupSmartShape,
  type MarkupStatus,
  type MarkupTool,
  type ModelState,
  type Sheet,
  type Vec2,
  type ViewElement,
} from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { renderSize } from "./kit-documents";
import { MAX_MARKUP_CROP_IDS, MAX_SCRIPT_RENDERS, pngExportOptionsOf, type ScriptExportRequest, type ScriptRenderRequest } from "./output";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { resolveSheetElement } from "./sheet-reference";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { comparingResults, onCompleteWorking, onWorking, queuedRenderCount, queueWorkingRender, reportKeys, sliceOf } from "./working";

export type { PdfMarkup, PdfMarkupSpec, PdfMarkupStyle, PdfMarkupEvidence } from "@permitzip/bim-kernel";
export interface PdfMarkupFilter {
  readonly assetRef?: string;
  readonly digest?: string;
  readonly page?: number;
  readonly elementId?: string;
}
const PDF_OPTIONS = knownOptionKeys<PdfMarkupSpec>({ elementIds: true, note: true, style: true, evidence: true });
const PDF_FILTER = knownOptionKeys<PdfMarkupFilter>({ assetRef: true, digest: true, page: true, elementId: true });
function readPdf(ctx: ScriptContext, id: string, expectedVersion?: number) {
  return onWorking(ctx, "PDF markup", model => {
    const q = questionAt(model.elements, id);
    const mark = pdfMarkupOf(q);
    if (!q || !mark) throw new ScriptReadError("Read the PDF markup question by id. Check its page region and evidence before editing.");
    if (expectedVersion !== undefined && mark.version !== expectedVersion)
      throw new ScriptRunError("This PDF markup changed. Read the latest version before editing.");
    return { q, mark };
  });
}

type ClearOptions = { readonly status?: MarkupStatus };
const CLEAR_OPTIONS = knownOptionKeys<ClearOptions>({ status: true });

const MM_PER_IN = 25.4;
const MM_PER_FT = 304.8;

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;

export type PaperPointInput =
  | { readonly x: number; readonly y: number }
  | { readonly x: Measure; readonly y: Measure };

function toPaperMm(p: PaperPointInput): Vec2 {
  const x = typeof p.x === "number" ? p.x : measureIn(p.x, "mm");
  const y = typeof p.y === "number" ? p.y : measureIn(p.y, "mm");
  return { x: r2(x), y: r2(y) };
}

function resolveSheet(ctx: ScriptContext, model: ModelState, ref: string): Sheet {
  return resolveSheetElement(ctx, model, ref, ' Pass a sheet id or sheet number (like "M-101").');
}

function resolveMarkupView(model: ModelState, ref: string): ViewElement {
  const trimmed = ref.trim();
  const direct = model.elements[trimmed];
  let view = direct && direct.kind === "view" && !direct.deleted ? direct : undefined;
  if (!view) {
    const lower = trimmed.toLowerCase();
    for (const v of documentIndex(model).views) {
      if (!v.deleted && v.name.toLowerCase() === lower) {
        view = v;
        break;
      }
    }
  }
  if (!view) throw new ScriptRunError(`View "${ref}" was not found. Pass a view id or view name (like "Level 1 Floor Plan").`);
  if (!isMarkupViewType(view.viewType)) {
    throw new ScriptRunError(`View "${view.name}" (${view.viewType}) does not support 2D review markups. Use a floor plan, ceiling plan, section, elevation, or detail view.`);
  }
  return view;
}

function modelBoundsMmOf(items: readonly DrawingItem[]): { readonly min: Vec2; readonly max: Vec2 } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const item of items) {
    for (const p of item.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { min: { x: Math.round(minX), y: Math.round(minY) }, max: { x: Math.round(maxX), y: Math.round(maxY) } };
}

function toBoundsFt(boundsMm: { readonly min: Vec2; readonly max: Vec2 } | null): { readonly min: { readonly xFt: number; readonly yFt: number }; readonly max: { readonly xFt: number; readonly yFt: number } } | null {
  if (!boundsMm) return null;
  return {
    min: { xFt: r2(boundsMm.min.x / MM_PER_FT), yFt: r2(boundsMm.min.y / MM_PER_FT) },
    max: { xFt: r2(boundsMm.max.x / MM_PER_FT), yFt: r2(boundsMm.max.y / MM_PER_FT) },
  };
}

function sheetMarkupsOf(model: ModelState, sheetId: string, status: MarkupStatus | "all" = "all"): readonly DrawingItem[] {
  const items = documentIndex(model).markupsBySheet.get(sheetId) ?? [];
  if (status === "all") return items;
  return items.filter((item) => (item.markup?.status ?? "open") === status);
}

// A partial read can still locate fixed frames, and ordinary fitted
// details when it includes all their drawing items.
function markupHitsOnSheet(ctx: ScriptContext, model: ModelState, sheet: Sheet) {
  const hits = (item: DrawingItem) => markupViewportContext(model, sheet.id, item);
  const slice = sliceOf(ctx);
  if (!slice || (slice.complete && !slice.areaOnly)) return hits;
  const placed = sheetViewports(model, sheet);
  const omitted = new Set<string>();
  for (const { viewport, view } of placed) {
    const source = viewFrameSource(view);
    if (source === "model" || (source === "drawing_items" && !sliceHoldsAll(slice, "drawing_item"))) omitted.add(viewport.id);
  }
  if (!omitted.size) return hits;
  const seen = reportKeys(ctx);
  if (!comparingResults(ctx) && !seen.has("partial-markup-frames")) {
    ctx.report("Markup viewport coverage", "Some viewport locations were omitted because their frames depend on missing model geometry or drawing items. Use reads: { all: true } without a level or zone filter to include them.");
    seen.add("partial-markup-frames");
  }
  return (item: DrawingItem) => omitted.size === placed.length ? [] : markupViewportContext(model, sheet.id, item, omitted);
}

function unionBounds(items: readonly DrawingItem[], labels: readonly MarkupLabel[] = []): { readonly min: Vec2; readonly max: Vec2 } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const item of items) {
    const b = markupBounds(item);
    if (!b) continue;
    if (b.min.x < minX) minX = b.min.x;
    if (b.min.y < minY) minY = b.min.y;
    if (b.max.x > maxX) maxX = b.max.x;
    if (b.max.y > maxY) maxY = b.max.y;
  }
  if (!Number.isFinite(minX)) return null;
  // Image crops also take in the printed note of each framed mark. Physical hit bounds stay ink-only.
  const ids = new Set<string>(items.map((item) => item.id));
  for (const label of labels) {
    if (!label.markupIds?.some((id) => ids.has(id))) continue;
    minX = Math.min(minX, label.at.x);
    minY = Math.min(minY, label.at.y);
    maxX = Math.max(maxX, label.at.x + label.width);
    maxY = Math.max(maxY, label.at.y + label.height);
  }
  return { min: { x: r1(minX), y: r1(minY) }, max: { x: r1(maxX), y: r1(maxY) } };
}

function paddedRegion(
  bounds: { readonly min: Vec2; readonly max: Vec2 },
  paper: Vec2,
  padMm: number,
): { readonly min: Vec2; readonly max: Vec2 } {
  const pad = Math.max(5, padMm);
  const minX = Math.max(0, bounds.min.x - pad);
  const minY = Math.max(0, bounds.min.y - pad);
  const maxX = Math.min(paper.x, bounds.max.x + pad);
  const maxY = Math.min(paper.y, bounds.max.y + pad);
  return {
    min: { x: r1(minX), y: r1(minY) },
    max: { x: r1(Math.max(minX + 20, maxX)), y: r1(Math.max(minY + 20, maxY)) },
  };
}

function samplePoints<T extends object>(points: readonly T[], maxCount: number): readonly T[] {
  if (points.length <= maxCount) return points;
  const out: T[] = [];
  const step = (points.length - 1) / (maxCount - 1);
  for (let i = 0; i < maxCount; i++) {
    const point = points[Math.round(i * step)];
    if (point !== undefined) out.push(point);
  }
  return out;
}

export interface SheetMarkupSummary {
  readonly id: string;
  readonly sheetId: string;
  readonly sheetNumber: string;
  readonly sheetTitle: string;
  readonly tool: MarkupTool;
  readonly color: string;
  readonly widthMm: number;
  readonly status: MarkupStatus;
  readonly smartShape?: MarkupSmartShape;
  readonly author?: string;
  readonly createdAt?: string;
  readonly addressedNote?: string;
  readonly addressedColor?: string;
  readonly note?: string;
  readonly markupKind?: MarkupKind;
  readonly revision?: MarkupRevisionSpec;
  readonly revisionStatus?: MarkupRevisionStatus;
  readonly pointCount: number;
  /** All stored stroke points in drawing order, in paper mm, when includePaperPoints is true. */
  readonly paperPointsMm?: readonly Vec2[];
  readonly boundsMm: { readonly min: Vec2; readonly max: Vec2 } | null;
  readonly boundsIn: { readonly min: Vec2; readonly max: Vec2 } | null;
  readonly viewports: readonly {
    readonly viewportId: string;
    readonly viewId: string;
    readonly viewName: string;
    readonly viewType: string;
    readonly scale: number;
    readonly level?: string;
    readonly modelBoundsFt: { readonly min: { readonly xFt: number; readonly yFt: number }; readonly max: { readonly xFt: number; readonly yFt: number } };
    readonly modelPointsFt: readonly { readonly xFt: number; readonly yFt: number }[];
  }[];
}

export interface MarkedSheetSummary {
  readonly sheetId: string;
  readonly number: string;
  readonly title: string;
  readonly paperSize: string;
  readonly openCount: number;
  readonly addressedCount: number;
  readonly resolvedCount: number;
  readonly totalCount: number;
  readonly markupIds: readonly string[];
  readonly boundsMm: { readonly min: Vec2; readonly max: Vec2 } | null;
  readonly viewports: readonly { readonly viewportId: string; readonly viewId: string; readonly viewName: string; readonly scale: number }[];
}

export interface MarkedViewSummary {
  readonly viewId: string;
  readonly name: string;
  readonly viewType: ViewElement["viewType"];
  readonly level?: string;
  readonly scale: number;
  readonly openCount: number;
  readonly addressedCount: number;
  readonly resolvedCount: number;
  readonly totalCount: number;
  readonly markupIds: readonly string[];
  readonly modelBoundsFt: { readonly min: { readonly xFt: number; readonly yFt: number }; readonly max: { readonly xFt: number; readonly yFt: number } } | null;
}

export interface ViewMarkupSummary {
  readonly id: string;
  readonly viewId: string;
  readonly viewName: string;
  readonly viewType: ViewElement["viewType"];
  readonly level?: string;
  readonly scale: number;
  readonly tool: MarkupTool;
  readonly color: string;
  readonly widthMm: number;
  readonly status: MarkupStatus;
  readonly smartShape?: MarkupSmartShape;
  readonly author?: string;
  readonly createdAt?: string;
  readonly addressedNote?: string;
  readonly addressedColor?: string;
  readonly note?: string;
  readonly markupKind?: MarkupKind;
  readonly revision?: MarkupRevisionSpec;
  readonly revisionStatus?: MarkupRevisionStatus;
  readonly pointCount: number;
  readonly modelBoundsFt: { readonly min: { readonly xFt: number; readonly yFt: number }; readonly max: { readonly xFt: number; readonly yFt: number } } | null;
  readonly modelPointsFt: readonly { readonly xFt: number; readonly yFt: number }[];
}

export interface AddViewMarkupSpec {
  readonly id?: string;
  /** Model-space coordinates in the view's drawing plane: plain numbers in mm, or `units.*` Measures. */
  readonly points: readonly PaperPointInput[];
  readonly tool?: MarkupTool;
  readonly color?: string;
  readonly widthMm?: number;
  readonly opacity?: number;
  readonly smartShape?: MarkupSmartShape;
  readonly status?: MarkupStatus;
  readonly author?: string;
  readonly note?: string;
  readonly markupKind?: MarkupKind;
  readonly revision?: MarkupRevisionSpec;
  readonly revisionStatus?: MarkupRevisionStatus;
}

export interface RenderViewMarkupOptions {
  readonly label?: string;
  /** Zoom/crop tightly around these specific markup ids on the view. */
  readonly focusMarkupIds?: readonly string[];
  /** Zoom/crop tightly around all markups on this view with this status ("open" | "addressed" | "resolved" | "all"). */
  readonly focusStatus?: MarkupStatus | "all";
  /** Padding around auto-focused markups in model coordinates (default 1500 mm / ~5 ft). */
  readonly padModelMm?: number;
  /** Draw view review markups on top of the view (default true). */
  readonly includeMarkups?: boolean;
  /** Include resolved markups. Defaults to true only when focusing by status "resolved" or "all". */
  readonly includeResolvedMarkups?: boolean;
  /** Render view linework monochrome so red/purple/yellow marker ink pops clearly (default true). */
  readonly monochromeSheet?: boolean;
  readonly highlightIds?: readonly string[];
  readonly dpi?: number;
  readonly maxPx?: number;
  readonly longEdgePx?: number;
  /** Save the rendered PNG to the model or copy's Files page and return an authenticated download link (default false: transient preview only). */
  readonly save?: boolean;
  /** Optional file name when `save: true`. */
  readonly fileName?: string;
}

const VIEWS_WITH_MARKUPS_OPTIONS = knownOptionKeys<{ readonly status?: MarkupStatus | "all" }>({ status: true });
const LIST_VIEW_MARKUPS_OPTIONS = knownOptionKeys<{ readonly status?: MarkupStatus | "all"; readonly includeModelPoints?: boolean }>({ status: true, includeModelPoints: true });

const ADD_VIEW_MARKUP_OPTIONS = knownOptionKeys<AddViewMarkupSpec>({
  id: true,
  points: true,
  tool: true,
  color: true,
  widthMm: true,
  opacity: true,
  smartShape: true,
  status: true,
  author: true,
  note: true,
  markupKind: true,
  revision: true,
  revisionStatus: true,
});

const RENDER_VIEW_MARKUP_OPTIONS = knownOptionKeys<RenderViewMarkupOptions>({
  label: true,
  focusMarkupIds: true,
  focusStatus: true,
  padModelMm: true,
  includeMarkups: true,
  includeResolvedMarkups: true,
  monochromeSheet: true,
  highlightIds: true,
  dpi: true,
  maxPx: true,
  longEdgePx: true,
  save: true,
  fileName: true,
});

export interface RenderSheetMarkupOptions {
  /** Custom label shown next to the returned image. */
  readonly label?: string;
  /** Zoom/crop tightly around these specific markup ids on the sheet. */
  readonly focusMarkupIds?: readonly string[];
  /** Zoom/crop tightly around all markups on this sheet with this status ("open" | "addressed" | "resolved" | "all"). */
  readonly focusStatus?: MarkupStatus | "all";
  /** Padding around auto-focused markups in paper mm (default 45 mm). */
  readonly padMm?: number;
  /** Manual crop region in paper millimetres from the top-left corner. */
  readonly regionMm?: { readonly min: Vec2; readonly max: Vec2 };
  /** Manual crop region in paper inches from the top-left corner. */
  readonly regionIn?: { readonly min: Vec2; readonly max: Vec2 };
  /** Draw sheet review markups on top of the sheet (default true). */
  readonly includeMarkups?: boolean;
  /** Include resolved markups. Defaults to true only when focusing by status "resolved" or "all". */
  readonly includeResolvedMarkups?: boolean;
  /** Print underlying sheet linework monochrome B&W so red/purple/yellow marker ink pops clearly (default true). */
  readonly monochromeSheet?: boolean;
  /** Optional element or markup ids to frame with a highlight box. */
  readonly highlightIds?: readonly string[];
  /** Raster resolution in DPI (default 150 full sheet, 220 cropped). */
  readonly dpi?: number;
  /** The most pixels on the longest side (default 1800). A ceiling, never a target. */
  readonly maxPx?: number;
  /** Pixels wanted on the longest side, instead of `dpi` (up to 400 dpi). */
  readonly longEdgePx?: number;
  /** Save the rendered PNG to the model or copy's Files page and return an authenticated download link (default false: transient preview only). */
  readonly save?: boolean;
  /** Optional file name when `save: true`. */
  readonly fileName?: string;
}

/** The size asked for, or this kit's own dpi and ceiling where a target long edge isn't given. */
function markupSize(opts: Pick<ScriptRenderRequest, "dpi" | "maxPx" | "longEdgePx">, dpi: number): Pick<ScriptRenderRequest, "dpi" | "maxPx" | "longEdgePx"> {
  return renderSize(opts.longEdgePx !== undefined ? opts : { dpi: opts.dpi ?? dpi, maxPx: opts.maxPx ?? 1800 });
}

export interface RenderAllMarkedSheetsOptions {
  /** Which markup status selects a sheet (default "open"). */
  readonly status?: MarkupStatus | "all";
  /** "full": full sheet only. "crop": zoomed crop around markups only. "both": full sheet + zoomed crop when budget allows (default "both"). */
  readonly mode?: "full" | "crop" | "both";
  /** Maximum images to queue, limited to the slots left in this run. All matching sheets are still listed. */
  readonly maxImages?: number;
  readonly padMm?: number;
  readonly monochromeSheet?: boolean;
  readonly dpi?: number;
  readonly maxPx?: number;
  /** Pixels wanted on each picture's longest side, instead of `dpi` (up to 400 dpi). */
  readonly longEdgePx?: number;
  /** Save each rendered PNG to the model or copy's Files page (default false: transient previews only). */
  readonly save?: boolean;
}

export interface AddSheetMarkupSpec {
  readonly id?: string;
  /** Paper coordinates (top-left origin): plain numbers in mm, or `units.*` Measures. */
  readonly points: readonly PaperPointInput[];
  readonly tool?: MarkupTool;
  readonly color?: string;
  readonly widthMm?: number;
  readonly opacity?: number;
  readonly closed?: boolean;
  readonly smartShape?: MarkupSmartShape;
  readonly status?: MarkupStatus;
  readonly author?: string;
  readonly note?: string;
  readonly markupKind?: MarkupKind;
  readonly revision?: MarkupRevisionSpec;
  readonly revisionStatus?: MarkupRevisionStatus;
}

/** Open-source executable revision spec attached to a sheet review markup for 1-click preview/apply/undo. */
export interface AttachMarkupRevisionSpec {
  readonly summary: string;
  readonly scriptSource?: string;
  readonly label?: string;
  readonly commands?: readonly Record<string, unknown>[];
  readonly params?: Readonly<Record<string, unknown>>;
  readonly targetElementIds?: readonly string[];
  readonly proposedBy?: string;
  readonly proposedAt?: string;
  readonly appliedAtRevision?: number;
  readonly revisionStatus?: MarkupRevisionStatus;
}

export interface CalloutMarkupSpec {
  readonly id?: string;
  /** Paper point on the sheet the callout points to. */
  readonly at: PaperPointInput;
  /** Optional paper point where the callout leader lands (default +24 mm right, -16 mm up from `at`). */
  readonly labelAt?: PaperPointInput;
  readonly text: string;
  readonly color?: string;
  readonly widthMm?: number;
  readonly author?: string;
  readonly status?: MarkupStatus;
  readonly revision?: MarkupRevisionSpec;
  readonly revisionStatus?: MarkupRevisionStatus;
}

export interface ArrowMarkupSpec {
  readonly id?: string;
  readonly from: PaperPointInput;
  readonly to: PaperPointInput;
  /** Arrowhead wing length in paper mm (default 6 mm). */
  readonly headLengthMm?: number;
  readonly note?: string;
  readonly color?: string;
  readonly widthMm?: number;
  readonly author?: string;
  readonly status?: MarkupStatus;
  readonly revision?: MarkupRevisionSpec;
  readonly revisionStatus?: MarkupRevisionStatus;
}

export interface CloudMarkupSpec {
  readonly id?: string;
  readonly min: PaperPointInput;
  readonly max: PaperPointInput;
  /** Target arc chord size in paper mm (default 8 mm). */
  readonly scallopMm?: number;
  readonly note?: string;
  readonly color?: string;
  readonly widthMm?: number;
  readonly author?: string;
  readonly status?: MarkupStatus;
  readonly revision?: MarkupRevisionSpec;
  readonly revisionStatus?: MarkupRevisionStatus;
}

export interface HighlightMarkupSpec {
  readonly id?: string;
  /** Either explicit polyline points, or a `from`→`to` band. */
  readonly points?: readonly PaperPointInput[];
  readonly from?: PaperPointInput;
  readonly to?: PaperPointInput;
  readonly color?: string;
  readonly widthMm?: number;
  readonly opacity?: number;
  readonly note?: string;
  readonly author?: string;
  readonly status?: MarkupStatus;
}

export interface CommentMarkupSpec {
  readonly id?: string;
  readonly at: PaperPointInput;
  readonly text: string;
  /** Pin radius in paper mm (default 4 mm). */
  readonly radiusMm?: number;
  readonly color?: string;
  readonly widthMm?: number;
  readonly author?: string;
  readonly status?: MarkupStatus;
  readonly revision?: MarkupRevisionSpec;
  readonly revisionStatus?: MarkupRevisionStatus;
}

function requiredReviewText(kind: "comment" | "callout", text: unknown): string {
  if (typeof text !== "string" || !text.trim()) {
    throw new ScriptRunError(`markups.${kind} requires non-empty text. Add a review note or use markups.add for a bare stroke.`);
  }
  return text;
}

function buildArrowPoints(from: Vec2, to: Vec2, headLengthMm = 6): Vec2[] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.5) return [from, to];
  const head = Math.max(2, Math.min(headLengthMm, len * 0.45));
  const ux = dx / len;
  const uy = dy / len;
  const angle = Math.PI / 6; // 30 degrees each side
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const left: Vec2 = {
    x: r2(to.x - head * (ux * cos - uy * sin)),
    y: r2(to.y - head * (ux * sin + uy * cos)),
  };
  const right: Vec2 = {
    x: r2(to.x - head * (ux * cos + uy * sin)),
    y: r2(to.y - head * (-ux * sin + uy * cos)),
  };
  return [from, to, left, to, right];
}

function buildCalloutPoints(at: Vec2, labelAt: Vec2): Vec2[] {
  const dir = labelAt.x >= at.x ? 1 : -1;
  const shelf: Vec2 = { x: r2(labelAt.x + dir * 16), y: r2(labelAt.y) };
  const arrow = buildArrowPoints(labelAt, at, 4.5);
  // Draw from shelf -> labelAt -> at -> wings
  return [shelf, labelAt, ...arrow.slice(1)];
}

function buildCloudPoints(min: Vec2, max: Vec2, scallopMm = 8): Vec2[] {
  const x0 = Math.min(min.x, max.x);
  const y0 = Math.min(min.y, max.y);
  const x1 = Math.max(min.x, max.x);
  const y1 = Math.max(min.y, max.y);
  const w = Math.max(4, x1 - x0);
  const h = Math.max(4, y1 - y0);
  const step = Math.max(3, Math.min(25, scallopMm));
  const perim = 2 * (w + h);
  // Keep total vertex count comfortably under the 500-point markup limit (4 points per scallop).
  const maxScallops = 96;
  const effectiveStep = Math.max(step, perim / maxScallops);

  const topLeft: Vec2 = { x: x0, y: y0 };
  const topRight: Vec2 = { x: x1, y: y0 };
  const bottomRight: Vec2 = { x: x1, y: y1 };
  const bottomLeft: Vec2 = { x: x0, y: y1 };
  const pts: Vec2[] = [];
  for (const [a, b] of [[topLeft, topRight], [topRight, bottomRight], [bottomRight, bottomLeft], [bottomLeft, topLeft]] as const) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const edgeLen = Math.hypot(dx, dy);
    const count = Math.max(1, Math.round(edgeLen / effectiveStep));
    // Outward unit normal in top-left screen coordinates (clockwise rectangle -> outward is (dy, -dx)/len).
    const nx = dy / edgeLen;
    const ny = -dx / edgeLen;
    const bulge = Math.min(edgeLen / count * 0.42, effectiveStep * 0.45);
    for (let i = 0; i < count; i++) {
      const t0 = i / count;
      const t1 = (i + 1) / count;
      const pStart: Vec2 = { x: r2(a.x + dx * t0), y: r2(a.y + dy * t0) };
      const tm1 = t0 + (t1 - t0) * 0.3;
      const tm2 = t0 + (t1 - t0) * 0.5;
      const tm3 = t0 + (t1 - t0) * 0.7;
      pts.push(
        pStart,
        { x: r2(a.x + dx * tm1 + nx * bulge * 0.8), y: r2(a.y + dy * tm1 + ny * bulge * 0.8) },
        { x: r2(a.x + dx * tm2 + nx * bulge), y: r2(a.y + dy * tm2 + ny * bulge) },
        { x: r2(a.x + dx * tm3 + nx * bulge * 0.8), y: r2(a.y + dy * tm3 + ny * bulge * 0.8) },
      );
    }
  }
  return pts;
}

function buildCommentPinPoints(at: Vec2, radiusMm = 4): Vec2[] {
  const rad = Math.max(1.5, Math.min(20, radiusMm));
  return [
    { x: r2(at.x), y: r2(at.y - rad) },
    { x: r2(at.x + rad), y: r2(at.y) },
    { x: r2(at.x), y: r2(at.y + rad) },
    { x: r2(at.x - rad), y: r2(at.y) },
    { x: r2(at.x), y: r2(at.y - rad) },
  ];
}

/**
 * `markups`: sheet review markups (felt-tip marker and highlighter strokes drawn
 * on sheets) and visual inspection helpers. Agents use `markups.sheetsWithMarkups`,
 * `markups.list`, and `markups.renderSheet` / `markups.renderAllMarkedSheets` to
 * inspect human redlines as rendered sheet PNG images and sampled model
 * points, then `markups.markAddressed` to yellow-line them after modelling.
 */
export const markups = {
  /** Pin a cut sheet region and a review question to existing elements in this branch. */
  addPdf(ctx: ScriptContext, spec: PdfMarkupSpec): string {
    assertKnownOptions(spec, PDF_OPTIONS, "markups.addPdf");
    const id = ctx.id("pdf-mark");
    for (const command of pdfMarkupCommands(id, spec)) ctx.edit(command);
    return id;
  },

  /** Return public annotations only. File access and checking the exact bytes belong to the host. */
  listPdf(ctx: ScriptContext, filter: PdfMarkupFilter = {}): readonly PdfMarkup[] {
    assertKnownOptions(filter, PDF_FILTER, "markups.listPdf");
    const slice = sliceOf(ctx);
    if (slice && !sliceHoldsAll(slice, "question")) throw new ScriptReadError('Add "question" to reads.kinds to list PDF markups.');
    return onWorking(ctx, "markups.listPdf", model => {
      const rows: PdfMarkup[] = [];
      for (const q of questionsIn(model.elements)) {
        const mark = pdfMarkupOf(q);
        if (!mark) continue;
        const { assetRef, digest, locator } = mark.evidence;
        if (filter.assetRef !== undefined && filter.assetRef !== assetRef) continue;
        if (filter.digest !== undefined && filter.digest !== digest) continue;
        if (filter.page !== undefined && filter.page !== locator.page) continue;
        if (filter.elementId !== undefined && !mark.elementIds.includes(filter.elementId)) continue;
        rows.push(mark);
      }
      return rows;
    });
  },

  /** Move or revise the existing question in place. A new evidence pin replaces the entire old one. */
  updatePdf(ctx: ScriptContext, id: string, changes: Partial<PdfMarkupSpec>, expectedVersion?: number): void {
    assertKnownOptions(changes, PDF_OPTIONS, "markups.updatePdf");
    const { q, mark } = readPdf(ctx, id, expectedVersion);
    const commands = pdfMarkupCommands(id, { ...mark, ...changes }, q);
    if (!commands.length) throw new ScriptRunError("Nothing changed on this PDF markup.");
    for (const command of commands) ctx.edit(command);
  },

  /** Remove the markup's native review question. Only accepts an unambiguous PDF markup. */
  removePdf(ctx: ScriptContext, id: string, expectedVersion?: number): void {
    readPdf(ctx, id, expectedVersion);
    ctx.edit({ type: "delete_questions", questionIds: [id] });
  },

  /** Whole-model preflight. Orphans cannot be found by enumerating active sheets. */
  orphaned(ctx: ScriptContext) {
    return onCompleteWorking(ctx, "markups.orphaned", model => orphanedMarkups(model, "whole-model"));
  },

  /** Lists every sheet in the set that has review markups matching `status` (default "open"). */
  sheetsWithMarkups(ctx: ScriptContext, opts: { readonly status?: MarkupStatus | "all" } = {}): readonly MarkedSheetSummary[] {
    const slice = sliceOf(ctx);
    // Reading drawing items alone does not load their parent sheets.
    if (slice && !sliceHoldsAll(slice, "sheet")) {
      throw new ScriptReadError('markups.sheetsWithMarkups needs all sheets. Add "sheet" to reads.kinds and run the script again.');
    }
    const status = opts.status ?? "open";
    return onWorking(ctx, "markups.sheetsWithMarkups", (model) => {
      const idx = documentIndex(model);
      const out: MarkedSheetSummary[] = [];
      for (const sheet of idx.sheets) {
        const all = idx.markupsBySheet.get(sheet.id) ?? [];
        if (all.length === 0) continue;
        let openCount = 0;
        let addressedCount = 0;
        let resolvedCount = 0;
        for (const item of all) {
          const st = item.markup?.status ?? "open";
          if (st === "open") openCount++;
          else if (st === "addressed") addressedCount++;
          else resolvedCount++;
        }
        const matched = status === "all" ? all : all.filter((item) => (item.markup?.status ?? "open") === status);
        if (matched.length === 0) continue;
        const hitsFor = markupHitsOnSheet(ctx, model, sheet);
        const vpMap = new Map<string, { readonly viewportId: string; readonly viewId: string; readonly viewName: string; readonly scale: number }>();
        for (const item of matched) {
          for (const hit of hitsFor(item)) {
            if (!vpMap.has(hit.viewportId)) {
              vpMap.set(hit.viewportId, { viewportId: hit.viewportId, viewId: hit.viewId, viewName: hit.viewName, scale: hit.scale });
            }
          }
        }
        out.push({
          sheetId: sheet.id,
          number: sheet.number,
          title: sheet.title,
          paperSize: sheet.props?.titleBlock ?? "arch_d_mutinybim",
          openCount,
          addressedCount,
          resolvedCount,
          totalCount: all.length,
          markupIds: matched.map((m) => m.id),
          boundsMm: unionBounds(matched),
          viewports: [...vpMap.values()],
        });
      }
      return out;
    });
  },

  /** Lists review markups on one sheet (by id or sheet number), including sampled model coordinates for each viewport the ink touches. */
  list(ctx: ScriptContext, sheetRef: string, opts: { readonly status?: MarkupStatus | "all"; readonly includePaperPoints?: boolean } = {}): readonly SheetMarkupSummary[] {
    const status = opts.status ?? "all";
    return onWorking(ctx, "markups.list", (model) => {
      const sheet = resolveSheet(ctx, model, sheetRef);
      const items = sheetMarkupsOf(model, sheet.id, status);
      if (!items.length) return [];
      const hitsFor = markupHitsOnSheet(ctx, model, sheet);
      return items.map((item): SheetMarkupSummary => {
        const spec = item.markup;
        const b = markupBounds(item);
        const boundsIn = b
          ? {
              min: { x: r2(b.min.x / MM_PER_IN), y: r2(b.min.y / MM_PER_IN) },
              max: { x: r2(b.max.x / MM_PER_IN), y: r2(b.max.y / MM_PER_IN) },
            }
          : null;
        const hits = hitsFor(item).map((hit) => ({
          viewportId: hit.viewportId,
          viewId: hit.viewId,
          viewName: hit.viewName,
          viewType: hit.viewType,
          scale: hit.scale,
          ...(hit.level ? { level: hit.level } : {}),
          modelBoundsFt: {
            min: { xFt: r2(hit.modelBoundsMm.min.x / MM_PER_FT), yFt: r2(hit.modelBoundsMm.min.y / MM_PER_FT) },
            max: { xFt: r2(hit.modelBoundsMm.max.x / MM_PER_FT), yFt: r2(hit.modelBoundsMm.max.y / MM_PER_FT) },
          },
          modelPointsFt: samplePoints(hit.modelPointsMm, 16).map((p) => ({
            xFt: r2(p.x / MM_PER_FT),
            yFt: r2(p.y / MM_PER_FT),
          })),
        }));
        return {
          id: item.id,
          sheetId: sheet.id,
          sheetNumber: sheet.number,
          sheetTitle: sheet.title,
          tool: spec?.tool ?? "marker",
          color: spec?.color ?? DEFAULT_MARKER_COLOR,
          widthMm: spec?.widthMm ?? DEFAULT_MARKER_WIDTH_MM,
          status: spec?.status ?? "open",
          ...(spec?.smartShape ? { smartShape: spec.smartShape } : {}),
          ...(spec?.author ? { author: spec.author } : {}),
          ...(spec?.createdAt ? { createdAt: spec.createdAt } : {}),
          ...(spec?.addressedNote ? { addressedNote: spec.addressedNote } : {}),
          ...(spec?.addressedColor ? { addressedColor: spec.addressedColor } : {}),
          ...(spec?.note ? { note: spec.note } : {}),
          ...(spec?.markupKind ? { markupKind: spec.markupKind } : {}),
          ...(spec?.revision ? { revision: spec.revision } : {}),
          ...(spec?.revisionStatus ? { revisionStatus: spec.revisionStatus } : {}),
          pointCount: item.points.length,
          ...(opts.includePaperPoints === true ? { paperPointsMm: item.points.map(({ x, y }) => ({ x, y })) } : {}),
          boundsMm: b ? { min: { x: r1(b.min.x), y: r1(b.min.y) }, max: { x: r1(b.max.x), y: r1(b.max.y) } } : null,
          boundsIn,
          viewports: hits,
        };
      });
    });
  },

  /** Queues a sheet PNG image (with markups overlaid in vivid colour) so `bim_run_script` returns the picture directly to the agent. Set `save: true` to also persist the PNG to the model's Files page (default false). */
  renderSheet(ctx: ScriptContext, sheetRef: string, opts: RenderSheetMarkupOptions = {}): ScriptRenderRequest {
    if (opts.fileName !== undefined && opts.save !== true) {
      throw new ScriptRunError("markups.renderSheet: fileName requires save: true.");
    }
    let crop: ((model: ModelState) => ScriptRenderRequest["regionMm"]) | undefined;
    const req = onWorking(ctx, "markups.renderSheet", (model): ScriptRenderRequest => {
      const sheet = resolveSheet(ctx, model, sheetRef);
      let markupCrop: ScriptRenderRequest["markupCrop"];
      let regionMm = opts.regionMm;
      if (!regionMm && opts.regionIn) {
        regionMm = {
          min: { x: r1(opts.regionIn.min.x * MM_PER_IN), y: r1(opts.regionIn.min.y * MM_PER_IN) },
          max: { x: r1(opts.regionIn.max.x * MM_PER_IN), y: r1(opts.regionIn.max.y * MM_PER_IN) },
        };
      }
      // Use the same visibility for the crop's label bounds and the final image.
      const includeResolved = opts.includeResolvedMarkups ??
        (!regionMm && !opts.focusMarkupIds?.length && (opts.focusStatus === "resolved" || opts.focusStatus === "all"));
      if (!regionMm && (opts.focusMarkupIds?.length || opts.focusStatus)) {
        // Keep the selected strokes, even if a later edit changes their status.
        // Reuse the whole-sheet label layout so changes to nearby notes count too.
        const sheetId = sheet.id;
        const ids = new Set(opts.focusMarkupIds?.length ? opts.focusMarkupIds : sheetMarkupsOf(model, sheetId, opts.focusStatus).map((item) => item.id));
        const pad = opts.padMm ?? 45;
        crop = (current) => {
          const target = current.elements[sheetId];
          if (target?.kind !== "sheet" || target.deleted) return undefined;
          const paper = sheetPaperSize(target);
          const items = documentIndex(current).markupsBySheet.get(sheetId) ?? [];
          const matched = items.filter((item) => ids.has(item.id));
          if (!matched.length) return undefined;
          // Match the printable scene used by the host. A label may have
          // moved past a table beyond the crop of the original strokes.
          const base = buildSheetBaseScene(current, sheetId, { projectName: "" });
          const bounds = unionBounds(matched, layoutMarkupLabels(items, paper, { includeResolved, base }));
          return bounds ? paddedRegion(bounds, paper, pad) : undefined;
        };
        regionMm = crop(model);
        // Only the render host has the final sheet, including text outside this script's reads.
        if (regionMm && opts.includeMarkups !== false) {
          const selected = (documentIndex(model).markupsBySheet.get(sheetId) ?? []).filter(item => ids.has(item.id));
          if (selected.length <= MAX_MARKUP_CROP_IDS) markupCrop = { ids: selected.map(item => item.id), padMm: Math.max(5, pad) };
        }
      }
      const label =
        opts.label ??
        (regionMm ? `Sheet ${sheet.number} (${sheet.title}) — markup close-up` : `Sheet ${sheet.number} (${sheet.title}) — full sheet with markups`);
      return {
        kind: "sheet",
        targetId: sheet.id,
        label,
        ...(regionMm ? { regionMm } : {}),
        ...(markupCrop ? { markupCrop } : {}),
        includeMarkups: opts.includeMarkups ?? true,
        ...(includeResolved ? { includeResolvedMarkups: true } : {}),
        monochromeSheet: opts.monochromeSheet ?? true,
        ...(opts.highlightIds && opts.highlightIds.length > 0 ? { highlightIds: [...opts.highlightIds] } : {}),
        ...markupSize(opts, regionMm ? 220 : 150),
      };
    });
    const savedExport: ScriptExportRequest | undefined = opts.save === true ? {
      target: "png",
      scope: { kind: "sheet", sheetId: req.targetId },
      label: req.label,
      ...(opts.fileName?.trim() ? { fileName: opts.fileName.trim() } : {}),
      image: pngExportOptionsOf(req),
    } : undefined;
    queueWorkingRender(ctx, req, crop, savedExport);
    return req;
  },

  /** Finds every sheet with markups (default "open") and queues sheet PNG images (full sheet + zoomed markup crops) in one call. */
  renderAllMarkedSheets(
    ctx: ScriptContext,
    opts: RenderAllMarkedSheetsOptions = {},
  ): { readonly sheets: readonly MarkedSheetSummary[]; readonly queuedRenders: readonly ScriptRenderRequest[] } {
    const { save } = opts;
    if (save !== undefined && typeof save !== "boolean") throw new ScriptRunError("markups.renderAllMarkedSheets: save must be true or false.");
    const status = opts.status ?? "open";
    const remaining = MAX_SCRIPT_RENDERS - queuedRenderCount(ctx);
    const requested = opts.maxImages ?? remaining;
    const maxImages = Number.isFinite(requested) ? Math.min(remaining, Math.max(1, Math.floor(requested))) : remaining;
    const sheets = markups.sheetsWithMarkups(ctx, { status });
    if (sliceOf(ctx)?.complete) {
      const warning = markupOwnerWarning(markups.orphaned(ctx).filter(m => status === "all" || m.status === status));
      if (warning) ctx.report("Omitted review markups", warning);
    }
    const includeResolvedMarkups = status === "resolved" || status === "all";
    const queued: ScriptRenderRequest[] = [];
    const wantBoth = (opts.mode ?? "both") === "both" && sheets.length * 2 <= maxImages;
    const effectiveMode = opts.mode === "crop" ? "crop" : opts.mode === "full" ? "full" : wantBoth ? "both" : "full";

    for (const sheet of sheets) {
      if (queued.length >= maxImages) break;
      if (effectiveMode === "full" || effectiveMode === "both") {
        queued.push(
          markups.renderSheet(ctx, sheet.sheetId, {
            includeResolvedMarkups,
            monochromeSheet: opts.monochromeSheet ?? true,
            ...(save === true ? { save: true } : {}),
            ...markupSize(opts, 150),
          }),
        );
      }
      if (queued.length >= maxImages) break;
      if (effectiveMode === "crop" || effectiveMode === "both") {
        queued.push(
          markups.renderSheet(ctx, sheet.sheetId, {
            includeResolvedMarkups,
            focusStatus: status,
            padMm: opts.padMm ?? 45,
            monochromeSheet: opts.monochromeSheet ?? true,
            ...(save === true ? { save: true } : {}),
            ...markupSize(opts, 220),
          }),
        );
      }
    }
    return { sheets, queuedRenders: queued };
  },

  /** Adds a sheet review markup stroke (marker or highlighter) in paper coordinates on `sheetRef`. */
  add(ctx: ScriptContext, sheetRef: string, spec: AddSheetMarkupSpec): string {
    const sheetId = onWorking(ctx, "markups.add", (model) => resolveSheet(ctx, model, sheetRef).id);
    const itemId = spec.id ?? ctx.id("markup");
    const markupSpec = {
      ...(spec.tool ? { tool: spec.tool } : {}),
      ...(spec.color ? { color: spec.color } : {}),
      ...(spec.widthMm !== undefined ? { widthMm: spec.widthMm } : {}),
      ...(spec.opacity !== undefined ? { opacity: spec.opacity } : {}),
      ...(spec.smartShape ? { smartShape: spec.smartShape } : {}),
      ...(spec.status ? { status: spec.status } : {}),
      ...(spec.author ? { author: spec.author } : {}),
      ...(spec.note ? { note: spec.note } : {}),
      ...(spec.markupKind ? { markupKind: spec.markupKind } : {}),
      ...(spec.revision ? { revision: spec.revision } : {}),
      ...(spec.revisionStatus ? { revisionStatus: spec.revisionStatus } : {}),
    };
    ctx.edit({
      type: "add_sheet_markup",
      itemId,
      sheetId,
      points: spec.points.map(toPaperMm),
      ...(Object.keys(markupSpec).length > 0 ? { markup: markupSpec } : {}),
    });
    return itemId;
  },

  /** Adds a review callout leader pointing at `spec.at` with a short review text note (and optional executable revision). */
  callout(ctx: ScriptContext, sheetRef: string, spec: CalloutMarkupSpec): string {
    const at = toPaperMm(spec.at);
    const labelAt = spec.labelAt ? toPaperMm(spec.labelAt) : { x: r2(at.x + 24), y: r2(Math.max(10, at.y - 16)) };
    return markups.add(ctx, sheetRef, {
      ...(spec.id ? { id: spec.id } : {}),
      points: buildCalloutPoints(at, labelAt),
      tool: "marker",
      color: spec.color ?? DEFAULT_MARKER_COLOR,
      widthMm: spec.widthMm ?? 1.8,
      ...(spec.status ? { status: spec.status } : {}),
      ...(spec.author ? { author: spec.author } : {}),
      note: requiredReviewText("callout", spec.text),
      markupKind: "callout",
      ...(spec.revision ? { revision: spec.revision } : {}),
      ...(spec.revisionStatus ? { revisionStatus: spec.revisionStatus } : {}),
    });
  },

  /** Adds a directional review arrow from `spec.from` to `spec.to` with a crisp geometric arrowhead. */
  arrow(ctx: ScriptContext, sheetRef: string, spec: ArrowMarkupSpec): string {
    const from = toPaperMm(spec.from);
    const to = toPaperMm(spec.to);
    return markups.add(ctx, sheetRef, {
      ...(spec.id ? { id: spec.id } : {}),
      points: buildArrowPoints(from, to, spec.headLengthMm ?? 6),
      tool: "marker",
      color: spec.color ?? DEFAULT_MARKER_COLOR,
      widthMm: spec.widthMm ?? 2.0,
      ...(spec.status ? { status: spec.status } : {}),
      ...(spec.author ? { author: spec.author } : {}),
      ...(spec.note ? { note: spec.note } : {}),
      markupKind: "arrow",
      ...(spec.revision ? { revision: spec.revision } : {}),
      ...(spec.revisionStatus ? { revisionStatus: spec.revisionStatus } : {}),
    });
  },

  /** Adds an AEC revision cloud around the paper-space box `[spec.min, spec.max]`. */
  cloud(ctx: ScriptContext, sheetRef: string, spec: CloudMarkupSpec): string {
    const min = toPaperMm(spec.min);
    const max = toPaperMm(spec.max);
    return markups.add(ctx, sheetRef, {
      ...(spec.id ? { id: spec.id } : {}),
      points: buildCloudPoints(min, max, spec.scallopMm ?? 8),
      tool: "marker",
      color: spec.color ?? DEFAULT_MARKER_COLOR,
      widthMm: spec.widthMm ?? 1.8,
      ...(spec.status ? { status: spec.status } : {}),
      ...(spec.author ? { author: spec.author } : {}),
      ...(spec.note ? { note: spec.note } : {}),
      markupKind: "cloud",
      ...(spec.revision ? { revision: spec.revision } : {}),
      ...(spec.revisionStatus ? { revisionStatus: spec.revisionStatus } : {}),
    });
  },

  /** Adds a translucent highlighter review stroke along `spec.points` or between `spec.from` and `spec.to`. */
  highlight(ctx: ScriptContext, sheetRef: string, spec: HighlightMarkupSpec): string {
    const rawPts: readonly PaperPointInput[] =
      spec.points && spec.points.length > 0
        ? spec.points
        : spec.from && spec.to
          ? [spec.from, spec.to]
          : (() => {
              throw new ScriptRunError("markups.highlight requires either `points` or both `from` and `to`.");
            })();
    return markups.add(ctx, sheetRef, {
      ...(spec.id ? { id: spec.id } : {}),
      points: rawPts,
      tool: "highlighter",
      color: spec.color ?? "#facc15",
      widthMm: spec.widthMm ?? DEFAULT_HIGHLIGHTER_WIDTH_MM,
      opacity: spec.opacity ?? DEFAULT_HIGHLIGHTER_OPACITY,
      ...(spec.status ? { status: spec.status } : {}),
      ...(spec.author ? { author: spec.author } : {}),
      ...(spec.note ? { note: spec.note } : {}),
      markupKind: "highlight",
    });
  },

  /** Adds a compact review comment pin at `spec.at` carrying `spec.text` (and optional executable revision). */
  comment(ctx: ScriptContext, sheetRef: string, spec: CommentMarkupSpec): string {
    const at = toPaperMm(spec.at);
    return markups.add(ctx, sheetRef, {
      ...(spec.id ? { id: spec.id } : {}),
      points: buildCommentPinPoints(at, spec.radiusMm ?? 4),
      tool: "marker",
      color: spec.color ?? "#2563eb",
      widthMm: spec.widthMm ?? 1.6,
      ...(spec.status ? { status: spec.status } : {}),
      ...(spec.author ? { author: spec.author } : {}),
      note: requiredReviewText("comment", spec.text),
      markupKind: "comment",
      ...(spec.revision ? { revision: spec.revision } : {}),
      ...(spec.revisionStatus ? { revisionStatus: spec.revisionStatus } : {}),
    });
  },

  /**
   * Attaches a free, open-source executable `@permitzip/bim-script` revision spec
   * and preview summary to an existing sheet markup so any reviewer can preview
   * what changes, 1-click accept/apply onto the model, or Undo.
   */
  attachRevision(ctx: ScriptContext, markupId: string, spec: AttachMarkupRevisionSpec): void {
    const revision: MarkupRevisionSpec = {
      summary: spec.summary,
      ...(spec.scriptSource ? { scriptSource: spec.scriptSource } : {}),
      ...(spec.label ? { label: spec.label } : {}),
      ...(spec.commands ? { commands: [...spec.commands] } : {}),
      ...(spec.params ? { params: { ...spec.params } } : {}),
      ...(spec.targetElementIds ? { targetElementIds: [...spec.targetElementIds] } : {}),
      ...(spec.proposedBy ? { proposedBy: spec.proposedBy } : {}),
      ...(spec.proposedAt ? { proposedAt: spec.proposedAt } : {}),
      ...(spec.appliedAtRevision !== undefined ? { appliedAtRevision: spec.appliedAtRevision } : {}),
    };
    ctx.edit({
      type: "update_sheet_markup",
      itemId: markupId,
      revision,
      revisionStatus: spec.revisionStatus ?? "proposed",
    });
  },

  /** Updates the lifecycle status ("proposed" | "accepted" | "dismissed") of an executable revision attached to a markup. */
  setRevisionStatus(
    ctx: ScriptContext,
    markupId: string,
    revisionStatus: MarkupRevisionStatus,
    opts: { readonly appliedAtRevision?: number; readonly addressedNote?: string; readonly markAddressed?: boolean } = {},
  ): void {
    const existingRevision =
      opts.appliedAtRevision !== undefined
        ? onWorking(ctx, "markups.setRevisionStatus", (model) => {
            const el = model.elements[markupId];
            if (el?.kind === "drawing_item" && el.markup?.revision) {
              return { ...el.markup.revision, appliedAtRevision: opts.appliedAtRevision };
            }
            return undefined;
          })
        : undefined;
    ctx.edit({
      type: "update_sheet_markup",
      itemId: markupId,
      revisionStatus,
      ...(existingRevision ? { revision: existingRevision } : {}),
      ...(opts.markAddressed ? { status: "addressed" as const } : {}),
      ...(opts.addressedNote ? { addressedNote: opts.addressedNote } : {}),
    });
  },

  /** Marks one or more review markups as "addressed" (yellow-line backcheck style) with an optional note of what changed. */
  markAddressed(
    ctx: ScriptContext,
    markupIds: string | readonly string[],
    opts: {
      readonly note?: string;
      readonly addressedColor?: string;
      /** Alias from the original script reference. An explicit addressedColor takes precedence. */
      readonly highlightColor?: string;
    } = {},
  ): void {
    const ids = typeof markupIds === "string" ? [markupIds] : markupIds;
    const addressedColor = opts.addressedColor ?? opts.highlightColor;
    for (const itemId of ids) {
      ctx.edit({
        type: "update_sheet_markup",
        itemId,
        status: "addressed",
        ...(opts.note ? { addressedNote: opts.note } : {}),
        ...(addressedColor ? { addressedColor } : {}),
      });
    }
  },

  /** Marks one or more review markups as "resolved" (hidden from active review views). */
  resolve(ctx: ScriptContext, markupIds: string | readonly string[], opts: { readonly note?: string } = {}): void {
    const ids = typeof markupIds === "string" ? [markupIds] : markupIds;
    for (const itemId of ids) {
      ctx.edit({
        type: "update_sheet_markup",
        itemId,
        status: "resolved",
        ...(opts.note ? { addressedNote: opts.note } : {}),
      });
    }
  },

  /**
   * Writes (or with `null` removes) the note on one or more review markups: the plain words that
   * print beside the mark on a check set, so a person reading the paper knows what it asks for.
   * Give every stroke of one hand-drawn mark (both strokes of an X, the letters of a word) the same
   * note: strokes within 15 mm that share a note print it once.
   */
  setNote(ctx: ScriptContext, markupIds: string | readonly string[], note: string | null): void {
    const ids = typeof markupIds === "string" ? [markupIds] : markupIds;
    const text = note === null ? null : note.trim();
    if (text !== null && text.length === 0) throw new Error("markups.setNote needs some words for the note. Pass null to remove a note.");
    if (text !== null && text.length > 500) throw new Error(`A markup note holds up to 500 characters, and this one is ${text.length}. Shorten it.`);
    for (const itemId of ids) ctx.edit({ type: "update_sheet_markup", itemId, note: text });
  },

  /** Reopens one or more review markups back to "open" redline status. */
  reopen(ctx: ScriptContext, markupIds: string | readonly string[]): void {
    const ids = typeof markupIds === "string" ? [markupIds] : markupIds;
    for (const itemId of ids) {
      ctx.edit({
        type: "update_sheet_markup",
        itemId,
        status: "open",
      });
    }
  },

  /** Deletes review markups on `sheetRef`, optionally only those matching `status` ("open" | "addressed" | "resolved"). */
  clear(ctx: ScriptContext, sheetRef: string, opts: ClearOptions = {}): void {
    // The kernel treats an omitted statuses list as permission to clear every mark.
    if (!opts || typeof opts !== "object" || Array.isArray(opts)) {
      throw new ScriptRunError("markups.clear expects an options object. Omit it to clear every markup on the sheet.");
    }
    // A Map can have no enumerable keys despite containing a filter. Validate
    // the script's record across realms and only read the inspected data.
    const filter = copyPlainData(opts, () => {
      throw new ScriptRunError("markups.clear expects a plain options record. Omit it to clear every markup on the sheet.");
    });
    assertKnownOptions(filter, CLEAR_OPTIONS, "markups.clear");
    const status = filter.status;
    if (status !== undefined && !MARKUP_STATUSES.includes(status)) {
      throw new ScriptRunError(`markups.clear expects status to be one of ${MARKUP_STATUSES.join(", ")}. Omit it to clear every markup on the sheet.`);
    }
    const sheetId = onWorking(ctx, "markups.clear", (model) => resolveSheet(ctx, model, sheetRef).id);
    ctx.edit({
      type: "clear_sheet_markups",
      sheetId,
      ...(status === undefined ? {} : { statuses: [status] }),
    });
  },

  /** Lists every 2D model view (floor plan, ceiling plan, section, elevation, detail) that has review markups matching `status` (default "open"). */
  viewsWithMarkups(ctx: ScriptContext, opts: { readonly status?: MarkupStatus | "all" } = {}): readonly MarkedViewSummary[] {
    assertKnownOptions(opts, VIEWS_WITH_MARKUPS_OPTIONS, "markups.viewsWithMarkups");
    const slice = sliceOf(ctx);
    if (slice && !sliceHoldsAll(slice, "view")) {
      throw new ScriptReadError('markups.viewsWithMarkups needs all views. Add "view" to reads.kinds and run the script again.');
    }
    const status = opts.status ?? "open";
    return onWorking(ctx, "markups.viewsWithMarkups", (model) => {
      const idx = documentIndex(model);
      const out: MarkedViewSummary[] = [];
      for (const view of idx.views) {
        if (view.deleted || !isMarkupViewType(view.viewType)) continue;
        const all = idx.markupsBySheet.get(view.id) ?? [];
        if (all.length === 0) continue;
        let openCount = 0;
        let addressedCount = 0;
        let resolvedCount = 0;
        for (const item of all) {
          const st = item.markup?.status ?? "open";
          if (st === "open") openCount++;
          else if (st === "addressed") addressedCount++;
          else resolvedCount++;
        }
        const matched = status === "all" ? all : all.filter((item) => (item.markup?.status ?? "open") === status);
        if (matched.length === 0) continue;
        out.push({
          viewId: view.id,
          name: view.name,
          viewType: view.viewType,
          ...(view.props?.level ? { level: view.props.level } : {}),
          scale: view.props?.scale ?? 48,
          openCount,
          addressedCount,
          resolvedCount,
          totalCount: all.length,
          markupIds: matched.map((m) => m.id),
          modelBoundsFt: toBoundsFt(modelBoundsMmOf(matched)),
        });
      }
      return out;
    });
  },

  /** Lists review markups on one 2D model view (by view id or view name), with model-space coordinates (ft). */
  listView(ctx: ScriptContext, viewRef: string, opts: { readonly status?: MarkupStatus | "all"; readonly includeModelPoints?: boolean } = {}): readonly ViewMarkupSummary[] {
    assertKnownOptions(opts, LIST_VIEW_MARKUPS_OPTIONS, "markups.listView");
    const status = opts.status ?? "all";
    return onWorking(ctx, "markups.listView", (model) => {
      const view = resolveMarkupView(model, viewRef);
      const items = sheetMarkupsOf(model, view.id, status);
      return items.map((item): ViewMarkupSummary => {
        const spec = item.markup;
        const pts = opts.includeModelPoints === true ? item.points : samplePoints(item.points, 16);
        return {
          id: item.id,
          viewId: view.id,
          viewName: view.name,
          viewType: view.viewType,
          ...(view.props?.level ? { level: view.props.level } : {}),
          scale: view.props?.scale ?? 48,
          tool: spec?.tool ?? "marker",
          color: spec?.color ?? DEFAULT_MARKER_COLOR,
          widthMm: spec?.widthMm ?? DEFAULT_MARKER_WIDTH_MM,
          status: spec?.status ?? "open",
          ...(spec?.smartShape ? { smartShape: spec.smartShape } : {}),
          ...(spec?.author ? { author: spec.author } : {}),
          ...(spec?.createdAt ? { createdAt: spec.createdAt } : {}),
          ...(spec?.addressedNote ? { addressedNote: spec.addressedNote } : {}),
          ...(spec?.addressedColor ? { addressedColor: spec.addressedColor } : {}),
          ...(spec?.note ? { note: spec.note } : {}),
          ...(spec?.markupKind ? { markupKind: spec.markupKind } : {}),
          ...(spec?.revision ? { revision: spec.revision } : {}),
          ...(spec?.revisionStatus ? { revisionStatus: spec.revisionStatus } : {}),
          pointCount: item.points.length,
          modelBoundsFt: toBoundsFt(modelBoundsMmOf([item])),
          modelPointsFt: pts.map((p) => ({ xFt: r2(p.x / MM_PER_FT), yFt: r2(p.y / MM_PER_FT) })),
        };
      });
    });
  },

  /** Adds a review markup stroke (marker or highlighter) in model-space coordinates on a 2D model view (`viewRef` by id or name). */
  addOnView(ctx: ScriptContext, viewRef: string, spec: AddViewMarkupSpec): string {
    assertKnownOptions(spec, ADD_VIEW_MARKUP_OPTIONS, "markups.addOnView");
    const viewId = onWorking(ctx, "markups.addOnView", (model) => resolveMarkupView(model, viewRef).id);
    const itemId = spec.id ?? ctx.id("markup");
    const markupSpec = {
      ...(spec.tool ? { tool: spec.tool } : {}),
      ...(spec.color ? { color: spec.color } : {}),
      ...(spec.widthMm !== undefined ? { widthMm: spec.widthMm } : {}),
      ...(spec.opacity !== undefined ? { opacity: spec.opacity } : {}),
      ...(spec.smartShape ? { smartShape: spec.smartShape } : {}),
      ...(spec.status ? { status: spec.status } : {}),
      ...(spec.author ? { author: spec.author } : {}),
      ...(spec.note ? { note: spec.note } : {}),
      ...(spec.markupKind ? { markupKind: spec.markupKind } : {}),
      ...(spec.revision ? { revision: spec.revision } : {}),
      ...(spec.revisionStatus ? { revisionStatus: spec.revisionStatus } : {}),
    };
    ctx.edit({
      type: "add_sheet_markup",
      itemId,
      sheetId: viewId,
      points: spec.points.map(toPaperMm),
      ...(Object.keys(markupSpec).length > 0 ? { markup: markupSpec } : {}),
    });
    return itemId;
  },

  /** Queues a 2D model-view PNG image (with its review markups overlaid in vivid colour) so `bim_run_script` returns the picture directly to the agent. Set `save: true` to also persist the PNG to the model's Files page (default false). */
  renderView(ctx: ScriptContext, viewRef: string, opts: RenderViewMarkupOptions = {}): ScriptRenderRequest {
    assertKnownOptions(opts, RENDER_VIEW_MARKUP_OPTIONS, "markups.renderView");
    if (opts.fileName !== undefined && opts.save !== true) {
      throw new ScriptRunError("markups.renderView: fileName requires save: true.");
    }
    const req = onWorking(ctx, "markups.renderView", (model): ScriptRenderRequest => {
      const view = resolveMarkupView(model, viewRef);
      const includeResolved = opts.includeResolvedMarkups ??
        (!opts.focusMarkupIds?.length && (opts.focusStatus === "resolved" || opts.focusStatus === "all"));
      let modelRegionMm: ScriptRenderRequest["modelRegionMm"];
      if (opts.focusMarkupIds?.length || opts.focusStatus) {
        const all = documentIndex(model).markupsBySheet.get(view.id) ?? [];
        const focusIds = opts.focusMarkupIds?.length ? new Set(opts.focusMarkupIds) : null;
        const matched = focusIds
          ? all.filter((m) => focusIds.has(m.id))
          : sheetMarkupsOf(model, view.id, opts.focusStatus);
        const box = modelBoundsMmOf(matched);
        if (box) {
          const pad = Math.max(200, opts.padModelMm ?? 1500);
          modelRegionMm = {
            min: { x: Math.round(box.min.x - pad), y: Math.round(box.min.y - pad) },
            max: { x: Math.round(box.max.x + pad), y: Math.round(box.max.y + pad) },
          };
        }
      }
      const label =
        opts.label ??
        (modelRegionMm ? `View ${view.name} — markup close-up` : `View ${view.name} — with markups`);
      return {
        kind: "view",
        targetId: view.id,
        label,
        ...(modelRegionMm ? { modelRegionMm } : {}),
        includeMarkups: opts.includeMarkups ?? true,
        ...(includeResolved ? { includeResolvedMarkups: true } : {}),
        monochromeSheet: opts.monochromeSheet ?? true,
        ...(opts.highlightIds && opts.highlightIds.length > 0 ? { highlightIds: [...opts.highlightIds] } : {}),
        ...markupSize(opts, modelRegionMm ? 220 : 150),
      };
    });
    const savedExport: ScriptExportRequest | undefined = opts.save === true ? {
      target: "png",
      scope: { kind: "view", viewId: req.targetId },
      label: req.label,
      ...(opts.fileName?.trim() ? { fileName: opts.fileName.trim() } : {}),
      image: pngExportOptionsOf(req),
    } : undefined;
    queueWorkingRender(ctx, req, undefined, savedExport);
    return req;
  },

  /** Deletes review markups on a 2D model view (`viewRef`), optionally only those matching `status` ("open" | "addressed" | "resolved"). */
  clearView(ctx: ScriptContext, viewRef: string, opts: ClearOptions = {}): void {
    if (!opts || typeof opts !== "object" || Array.isArray(opts)) {
      throw new ScriptRunError("markups.clearView expects an options object. Omit it to clear every markup on the view.");
    }
    const filter = copyPlainData(opts, () => {
      throw new ScriptRunError("markups.clearView expects a plain options record. Omit it to clear every markup on the view.");
    });
    assertKnownOptions(filter, CLEAR_OPTIONS, "markups.clearView");
    const status = filter.status;
    if (status !== undefined && !MARKUP_STATUSES.includes(status)) {
      throw new ScriptRunError(`markups.clearView expects status to be one of ${MARKUP_STATUSES.join(", ")}. Omit it to clear every markup on the view.`);
    }
    const viewId = onWorking(ctx, "markups.clearView", (model) => resolveMarkupView(model, viewRef).id);
    ctx.edit({
      type: "clear_sheet_markups",
      sheetId: viewId,
      ...(status === undefined ? {} : { statuses: [status] }),
    });
  },
};
