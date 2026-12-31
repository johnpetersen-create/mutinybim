import { DEFAULT_UNIT_SYSTEM, paperSizeText, unitSystemOf, type UnitSystem } from "../display-units";
import { documentIndex, viewportAnchorSize, viewportFrameSize } from "../commands/views";
import { STANDARD_SCALES, PAPER_SIZES, sheetPaperSize, viewportHasTitle } from "../documents";
import { DEFAULT_ALIGNMENT_GUIDES } from "../drawing/title-block-definition";
import type { ModelState, Sheet, Vec2, ViewElement } from "../types";
import { viewTitleInk, viewTitleLook, viewTitleNeedsRoom } from "../annotation/callouts";
import { detailItemBounds } from "../annotation/detailing";
import { textBlockFor } from "../annotation/text-note";
import { noteLineBoxes } from "../drawing/annotation-geometry";
import type { BatchCommand } from "../commands/batch";
import type { ViewCommand } from "../commands/views";
import type { Rect } from "../crop";
import { scheduleSectionOf, scheduleSectionPlan, scheduleSplitWidth } from "../schedules/sections";
import { sheetDrawingArea, sheetDrawingBounds } from "./drawing-area";

export { sheetDrawingArea, sheetDrawingBounds };

/**
 * Deterministic sheet layout: where viewports go and at what scale, so an
 * agent (or a person's "arrange" button) gets the same answer every time for
 * the same model. No search, no randomness: shelf packing in the order given,
 * or an aligned grid, inside the sheet's drawing area (inside the border, left
 * of the title block), with room under each frame for its view title.
 */

/** Space under a frame for "1  VIEW NAME" and "SCALE: …". */
export const VIEW_TITLE_BAND_MM = 16;
const DEFAULT_GAP_MM = 12;

interface SheetReach {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export interface LayoutItem {
  readonly viewportId: string;
  readonly viewId: string;
  readonly name: string;
  readonly isSchedule: boolean;
  /** How far its title and north arrow print past each side of the frame; absent means the standard band under it. */
  readonly reach?: SheetReach;
  /** False when the viewport prints no title (`title: "none"` or schedule); absent means true for non-schedules. */
  readonly hasTitle?: boolean;
  readonly scale: number;
  /** Frame size at `scale`, paper mm. */
  readonly size: Vec2;
}

export interface LayoutMove {
  readonly viewportId: string;
  readonly viewName: string;
  readonly center: Vec2;
  /** Present when the layout changed the viewport's scale to fit. */
  readonly scale?: number;
}

export interface SheetLayout {
  readonly area: Rect;
  readonly moves: readonly LayoutMove[];
  /** Viewports that don't fit even at the smallest allowed scale; left where they are. */
  readonly unplaced: readonly { readonly viewportId: string; readonly viewName: string; readonly reason: string }[];
}

export interface SheetLayoutOptions {
  readonly mode: "pack" | "grid";
  /** Grid only: columns (default: as many as fit the widest frame). */
  readonly columns?: number;
  readonly gapMm?: number;
  /** Change a view's scale to the largest standard one that fits the area (never larger than it is now). */
  readonly fitScales?: boolean;
  /** Smallest drawing allowed when fitting (largest scale number), e.g. 96 for 1/8" = 1'-0". */
  readonly minScale?: number;
  /** Viewport ids in the order to lay them out; absent: the sheet's view order. */
  readonly order?: readonly string[];
}

/** Nonprinting paper coordinates, independent of sheet linework and review markups. */
export interface AlignmentGrid {
  readonly columns: readonly number[];
  readonly rows: readonly number[];
  /** Inset edges in paper mm, empty when the sheet has no column margins. */
  readonly clearColumns: readonly { readonly left: number; readonly right: number }[];
  readonly columnCenters: readonly number[];
  readonly rowCenters: readonly number[];
  readonly headerRows: readonly number[];
}

/** Boundaries include the outer edges so an item can span any number of cells. */
export function sheetAlignmentGuides(sheet: Pick<Sheet, "props">): AlignmentGrid | null {
  if (!sheet.props?.showAlignmentGuides) return null;
  const grid = sheet.props.titleBlockRow?.definition.alignmentGuides ?? DEFAULT_ALIGNMENT_GUIDES;
  const { min, max } = sheetDrawingArea(sheet);
  if (max.x <= min.x || max.y <= min.y) return null;
  function axis(start: number, end: number, count: number, centers: boolean) {
    if (centers && !grid.centerlines) return [];
    return Array.from({ length: count + (centers ? 0 : 1) }, (_, i) => start + (i + (centers ? 0.5 : 0)) * (end - start) / count);
  }
  // Preserve the full grid for multi-column spans. Center the usable width
  // in each cell, including when the centerline itself is hidden.
  const columns = axis(min.x, max.x, grid.columns, false);
  const paper = sheetPaperSize(sheet);
  const archD = PAPER_SIZES.arch_d_mutinybim;
  const isArchD = Math.abs(paper.x - archD.x) < 0.01 && Math.abs(paper.y - archD.y) < 0.01;
  const clearWidth = 7 * 25.4;
  const inset = ((max.x - min.x) / grid.columns - clearWidth) / 2;
  const clearColumns = isArchD && grid.columns === 4 && inset > 1e-6
    ? columns.slice(0, -1).map(x => ({ left: x + inset, right: x + inset + clearWidth }))
    : [];
  const rows = axis(min.y, max.y, grid.rows, false);
  const offset = grid.headerOffsetMm;
  // A short row never borrows the next row’s header when the paper changes.
  const headerRows = offset && offset < (max.y - min.y) / grid.rows ? rows.slice(0, -1).map(y => y + offset) : [];
  return {
    columns, clearColumns, rows, headerRows,
    columnCenters: axis(min.x, max.x, grid.columns, true), rowCenters: axis(min.y, max.y, grid.rows, true),
  };
}

/** Match an edge or set of anchors to one axis of the sheet guides.
 * A null result means no match. An exact hit still counts, even when travel is unchanged. */
export function snapSheetAxis(grid: AlignmentGrid, axis: "x" | "y", anchors: readonly number[], travel: number, reachMm: number): number | null {
  const targets = axis === "x"
    ? [...grid.clearColumns.flatMap(({ left, right }) => [left, right]), ...grid.columns, ...grid.columnCenters]
    : [...grid.rows, ...grid.rowCenters, ...grid.headerRows];
  let best = Infinity;
  for (const target of targets) for (const anchor of anchors) {
    const gap = target - anchor - travel;
    if (Math.abs(gap) < Math.abs(best)) best = gap;
  }
  return Math.abs(best) <= reachMm ? travel + best : null;
}

/** Snap the closest edge or centre per axis. Return the adjusted travel, preserving size. */
export function snapSheetDelta(grid: AlignmentGrid | null, box: Rect, delta: Vec2, reachMm: number): Vec2 {
  if (!grid) return delta;
  const snap = (axis: "x" | "y") => {
    const anchors = [box.min[axis], box.max[axis], (box.min[axis] + box.max[axis]) / 2];
    return snapSheetAxis(grid, axis, anchors, delta[axis], reachMm) ?? delta[axis];
  };
  return { x: snap("x"), y: snap("y") };
}

/** A viewport whose frame runs past its sheet's drawing area, in words an agent or a person can act on. */
export interface ViewportOverhang {
  /** Paper mm at a misplaced annotation, when the frame itself fits. */
  readonly at?: Vec2;
  readonly viewportId: string;
  readonly viewId: string;
  readonly sheetId: string;
  readonly message: string;
}

/** Frames this close to the drawing area's edge (paper mm) still count as inside it. */
export const OVERHANG_TOLERANCE_MM = 0.5;

export type SheetSide = "left" | "top" | "right" | "bottom";

/** The first side of `area` that a printed box runs past, or null when the box sits inside it. Paper mm, y down. */
export function sidePast(box: Rect, area: Rect): SheetSide | null {
  const t = OVERHANG_TOLERANCE_MM;
  if (box.min.x < area.min.x - t) return "left";
  if (box.min.y < area.min.y - t) return "top";
  if (box.max.x > area.max.x + t) return "right";
  return box.max.y > area.max.y + t ? "bottom" : null;
}

/** The overhang of a frame (top-left `min`, paper mm) on `sheet`, or null when it sits inside the drawing area. */
export function frameOverhang(sheet: Sheet, view: Pick<ViewElement, "id" | "name" | "props">, viewportId: string, min: Vec2, size: Vec2, units: UnitSystem = DEFAULT_UNIT_SYSTEM): ViewportOverhang | null {
  const area = sheetDrawingArea(sheet);
  if (!sidePast({ min, max: { x: min.x + size.x, y: min.y + size.y } }, area)) return null;
  const paper = sheetPaperSize(sheet);
  const remedy = view.props?.diagram ? "Move it, change what it draws (hints: orientation, hidden, roots), or use a bigger title block."
    : view.props?.schedule || view.props?.scheduleV2 ? "Move it, split it so its rows carry on in another column or on another sheet, or use a bigger title block." : "Move it, resize it (crop), use a smaller scale, or a bigger title block.";
  return {
    viewportId,
    viewId: view.id,
    sheetId: sheet.id,
    message: `Viewport "${view.name}" on sheet ${sheet.number} is ${paperSizeText(size.x, size.y, units)} and runs past the sheet's drawing area (inside the border, left of the title block: ${paperSizeText(area.max.x - area.min.x, area.max.y - area.min.y, units)} on a ${paperSizeText(paper.x, paper.y, units)} sheet), so part of it falls outside the border or under the title block. ${remedy}`,
  };
}

/** Viewports among `ids` whose stored frame (centre and size) runs past their sheet's drawing area. No model scan: what an edit just set. */
export function storedViewportOverhangs(model: Pick<ModelState, "elements"> & { readonly settings?: ModelState["settings"] }, ids: readonly string[]): ViewportOverhang[] {
  const out: ViewportOverhang[] = [];
  for (const id of ids) {
    const vp = model.elements[id];
    if (vp?.kind !== "viewport" || vp.deleted) continue;
    const sheet = model.elements[vp.sheetId];
    const view = model.elements[vp.viewId];
    if (sheet?.kind !== "sheet" || sheet.deleted || view?.kind !== "view" || view.deleted) continue;
    const size = viewportAnchorSize(vp, view);
    const found = frameOverhang(sheet, view, vp.id, { x: vp.center.x - size.x / 2, y: vp.center.y - size.y / 2 }, size, unitSystemOf(model));
    if (found) out.push(found);
  }
  return out;
}

function reachOf(item: Pick<LayoutItem, "isSchedule" | "hasTitle" | "reach">): SheetReach {
  if (item.reach) return item.reach;
  return { left: 0, right: 0, top: 0, bottom: item.isSchedule || item.hasTitle === false ? 0 : VIEW_TITLE_BAND_MM };
}

/** Paper an item takes: its frame, and what its title and north arrow print past it. */
function footprint(item: LayoutItem): Vec2 {
  const reach = reachOf(item);
  return { x: reach.left + item.size.x + reach.right, y: reach.top + item.size.y + reach.bottom };
}

/** Use the same ink as the printed sheet. Even a standard title can push its arrow past the frame. */
function titleReach(model: ModelState, sheet: Sheet, viewportId: string, scale: number, size: Vec2): Pick<LayoutItem, "reach"> {
  const viewport = model.elements[viewportId];
  const view = viewport?.kind === "viewport" ? model.elements[viewport.viewId] : undefined;
  if (viewport?.kind !== "viewport" || view?.kind !== "view" || view.viewType === "schedule" || !viewportHasTitle(viewport.title)) return {};
  // Keep the standard row spacing unless the style or a vertical offset changes it.
  const standardBand = !viewTitleNeedsRoom(viewTitleLook(model, view)) && !viewport.titleOffsetMm?.y && !viewport.northArrowOffsetMm?.y;
  const ink = viewTitleInk(model, { ...viewport, scale }, view, sheet.viewIds.indexOf(view.id) + 1, { center: { x: size.x / 2, y: size.y / 2 }, size });
  return {
    reach: {
      left: Math.max(0, ...ink.map((box) => -box.min.x)),
      right: Math.max(0, ...ink.map((box) => box.max.x - size.x)),
      top: Math.max(0, ...ink.map((box) => -box.min.y)),
      bottom: standardBand ? VIEW_TITLE_BAND_MM : Math.max(0, ...ink.map((box) => box.max.y - size.y)),
    },
  };
}

/** The largest standard drawing (smallest scale number, not larger than `current`) that fits `room`. `needs` is the paper it takes at a scale: its frame and the standard title band unless given. */
export function fitScale(
  model: ModelState,
  view: ViewElement,
  current: number,
  room: Vec2,
  minScale = 192,
  needs: (scale: number, frame: Vec2) => Vec2 = (_scale, frame) => ({ x: frame.x, y: frame.y + VIEW_TITLE_BAND_MM }),
): number | null {
  const candidates = STANDARD_SCALES.map((s) => s.scale).filter((s) => s >= current && s <= Math.max(minScale, current)).sort((a, b) => a - b);
  for (const s of candidates) {
    const size = needs(s, viewportFrameSize(model, view, s));
    if (size.x <= room.x && size.y <= room.y) return s;
  }
  return null;
}

function items(model: ModelState, sheet: Sheet, order: readonly string[] | undefined): LayoutItem[] {
  const vps = documentIndex(model).viewportsBySheet.get(sheet.id) ?? [];
  const out: LayoutItem[] = [];
  for (const vp of vps) {
    const view = model.elements[vp.viewId];
    if (view?.kind !== "view" || view.deleted) continue;
    const isSchedule = view.viewType === "schedule";
    const own = viewportFrameSize(model, view, vp.scale);
    // Keep the room a schedule's section was given, however few rows reach it now.
    const plan = vp.scheduleSection ? scheduleSectionPlan(model, view) : null;
    const size = plan && vp.scheduleSection ? { x: plan.size.x, y: Math.max(vp.size.y, vp.scheduleSection.maxHeightMm ?? 0) } : own;
    out.push({
      viewportId: vp.id,
      viewId: view.id,
      name: view.name,
      isSchedule,
      hasTitle: !isSchedule && viewportHasTitle(vp.title),
      ...titleReach(model, sheet, vp.id, vp.scale, size),
      scale: vp.scale,
      size,
    });
  }
  const rank = (i: LayoutItem) => {
    const explicit = order?.indexOf(i.viewportId) ?? -1;
    return explicit >= 0 ? explicit : 10_000 + sheet.viewIds.findIndex((v) => v === i.viewId);
  };
  const section = (i: LayoutItem) => {
    const vp = model.elements[i.viewportId];
    return vp?.kind === "viewport" ? (vp.scheduleSection?.order ?? 0) : 0;
  };
  return out.sort((a, b) => rank(a) - rank(b) || section(a) - section(b));
}

/** Lay out every viewport on a sheet. Pure: returns the moves; the caller sends them as one batch. */
export function layoutSheet(model: ModelState, sheetId: string, opts: SheetLayoutOptions): SheetLayout {
  const sheet = model.elements[sheetId];
  if (sheet?.kind !== "sheet" || sheet.deleted) throw new Error(`Sheet ${sheetId} does not exist`);
  const area = sheetDrawingArea(sheet);
  const room = { x: area.max.x - area.min.x, y: area.max.y - area.min.y };
  const gap = opts.gapMm ?? DEFAULT_GAP_MM;
  const unplaced: Array<{ viewportId: string; viewName: string; reason: string }> = [];
  const placed: LayoutItem[] = [];
  const all = items(model, sheet, opts.order);
  const originalScale = new Map(all.map((i) => [i.viewportId, i.scale]));
  for (const item of all) {
    let it = item;
    const fits = (i: LayoutItem) => footprint(i).x <= room.x && footprint(i).y <= room.y;
    const view = model.elements[it.viewId];
    // A live diagram, like a schedule, prints at its own size: no scale to fit.
    const ownSize = it.isSchedule || (view?.kind === "view" && Boolean(view.props?.diagram));
    if (!fits(it) && opts.fitScales && !ownSize && view?.kind === "view") {
      const at = (scale: number, size: Vec2): LayoutItem => ({ ...item, scale, size, ...titleReach(model, sheet, item.viewportId, scale, size) });
      const s = fitScale(model, view, it.scale, room, opts.minScale, (scale, frame) => footprint(at(scale, frame)));
      if (s !== null) it = at(s, viewportFrameSize(model, view, s));
    }
    if (!fits(it)) {
      const needs = footprint(it);
      if (it.size.x <= room.x && needs.x > room.x) {
        unplaced.push({ viewportId: it.viewportId, viewName: it.name, reason: `With its title it is wider (${paperSizeText(needs.x, needs.y, unitSystemOf(model))}) than the sheet's drawing area (${paperSizeText(room.x, room.y, unitSystemOf(model))}). Shorten the view's name, choose smaller lettering for view titles in Text styles, or use a bigger title block.` });
        continue;
      }
      const remedy = ownSize && !it.isSchedule ? "A live diagram prints at its own size: change what it draws (hints: orientation, hidden, roots), or use a bigger title block." : "Use a smaller scale, crop it tighter, or a bigger title block.";
      unplaced.push({ viewportId: it.viewportId, viewName: it.name, reason: `Its frame (${paperSizeText(it.size.x, it.size.y, unitSystemOf(model))}) is bigger than the sheet's drawing area (${paperSizeText(room.x, room.y, unitSystemOf(model))}). ${remedy}` });
      continue;
    }
    placed.push(it);
  }
  const centers = opts.mode === "grid" ? grid(placed, area, gap, opts.columns) : pack(placed, area, gap);
  const moves: LayoutMove[] = [];
  placed.forEach((it, i) => {
    const spot = centers[i];
    const vp = model.elements[it.viewportId];
    // A section's stored centre is measured from its stored size, so its top-left corner lands where it was laid out.
    const center = spot && vp?.kind === "viewport" && vp.scheduleSection
      ? { x: round2(spot.x + (vp.size.x - it.size.x) / 2), y: round2(spot.y + (vp.size.y - it.size.y) / 2) }
      : spot;
    if (!center) {
      unplaced.push({ viewportId: it.viewportId, viewName: it.name, reason: "There is no room left on the sheet for it. Move it to another sheet or use a smaller scale." });
      return;
    }
    moves.push({ viewportId: it.viewportId, viewName: it.name, center, ...(originalScale.get(it.viewportId) !== it.scale ? { scale: it.scale } : {}) });
  });
  return { area, moves, unplaced };
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/** The least height worth starting a schedule's section in, paper mm: a title, its headings and a handful of rows. */
const SECTION_SPOT_MIN_MM = 60;

/** Where a schedule's next section can go on a sheet, and how tall it may be when something sits below it there. */
export interface ScheduleSectionSpot {
  readonly topLeft: Vec2;
  /** Absent: it may run to the bottom of the sheet's drawing area. */
  readonly maxHeightMm?: number;
}

interface Taken extends Rect {
  readonly id: string;
}

/** What is already on a sheet, paper mm: its views, the room a schedule's sections keep, and what is drawn on the sheet itself. */
function takenOn(model: ModelState, sheet: Sheet, view: ViewElement, width: number): Taken[] {
  const views = items(model, sheet, undefined).flatMap((item): Taken[] => {
    const vp = model.elements[item.viewportId];
    const owner = model.elements[item.viewId];
    if (vp?.kind !== "viewport" || owner?.kind !== "view") return [];
    const anchor = viewportAnchorSize(vp, owner);
    const corner = { x: vp.center.x - anchor.x / 2, y: vp.center.y - anchor.y / 2 };
    const room = scheduleSectionOf(model, owner, vp.id)?.roomMm;
    const own = owner.id === view.id;
    const size = own ? { x: width, y: Math.max(room ?? 0, item.size.y) } : { x: item.size.x, y: room ?? item.size.y };
    const reach = reachOf(item);
    return [{ id: vp.id, min: { x: corner.x - reach.left, y: corner.y - reach.top }, max: { x: corner.x + size.x + reach.right, y: corner.y + size.y + reach.bottom } }];
  });
  const drawn = (documentIndex(model).itemsByOwner.get(sheet.id) ?? []).flatMap((item): Taken[] => {
    const words = textBlockFor(item, (p) => p, unitSystemOf(model));
    const corners = words ? noteLineBoxes(words).flatMap((line) => line.quad) : [];
    const box = corners.length > 0
      ? { min: { x: Math.min(...corners.map((p) => p.x)), y: Math.min(...corners.map((p) => p.y)) }, max: { x: Math.max(...corners.map((p) => p.x)), y: Math.max(...corners.map((p) => p.y)) } }
      : detailItemBounds(item, (p) => p, unitSystemOf(model));
    return box ? [{ id: item.id, ...box }] : [];
  });
  return [...views, ...drawn];
}

/**
 * Where a schedule placed in one piece should start once it is split. One too tall to fit from where it stands takes the
 * tallest free stretch of its column, which is from the sheet's top margin to its bottom margin unless something else
 * is there. `maxHeightMm` stops it above what is below it. Null when it stays: it fits, it is split already, its column
 * has no room, or someone gave it a height of its own and it starts inside the margin.
 */
export function scheduleSplitStart(model: ModelState, view: ViewElement): (ScheduleSectionSpot & { readonly viewportId: string }) | null {
  const [vp, ...others] = documentIndex(model).placementsByView.get(view.id) ?? [];
  const sheet = vp ? model.elements[vp.sheetId] : undefined;
  const width = scheduleSplitWidth(model, view);
  if (!vp || others.length > 0 || sheet?.kind !== "sheet" || width === null) return null;
  const area = sheetDrawingArea(sheet);
  const anchor = viewportAnchorSize(vp, view);
  const from = { x: vp.center.x - anchor.x / 2, y: vp.center.y - anchor.y / 2 };
  const whole = viewportFrameSize(model, view, 1).y;
  if (from.y >= area.min.y && (vp.scheduleSection || from.y + whole <= area.max.y)) return null;
  const x = Math.max(area.min.x, Math.min(from.x, area.max.x - width));
  const column = takenOn(model, sheet, view, width)
    .filter((box) => box.id !== vp.id && box.max.x > x && box.min.x < x + width)
    .sort((a, b) => a.min.y - b.min.y);
  // The tallest free stretch of its own column: the whole of it when nothing else is there.
  let best = { top: area.min.y, bottom: area.min.y };
  let top = area.min.y;
  for (const next of [...column, null]) {
    const bottom = next ? Math.min(area.max.y, next.min.y - DEFAULT_GAP_MM) : area.max.y;
    if (bottom - top > best.bottom - best.top) best = { top, bottom };
    if (next) top = Math.max(top, next.max.y + DEFAULT_GAP_MM);
  }
  if (best.bottom - best.top < SECTION_SPOT_MIN_MM) return null;
  return { viewportId: vp.id, topLeft: { x: round2(x), y: round2(best.top) }, ...(best.bottom < area.max.y && !vp.scheduleSection ? { maxHeightMm: Math.floor((best.bottom - best.top) * 100) / 100 } : {}) };
}

/**
 * The first free column on a sheet wide enough for a schedule's next section, clear of what is on the sheet and of the
 * room its other sections keep: beside the section `after` when there is room, else the first from the top left.
 * Null when there is none. It counts a first section where `scheduleSplitStart` puts it.
 */
export function scheduleSectionSpot(model: ModelState, view: ViewElement, sheetId: string, after?: string): ScheduleSectionSpot | null {
  const sheet = model.elements[sheetId];
  const width = scheduleSplitWidth(model, view);
  if (sheet?.kind !== "sheet" || sheet.deleted || width === null) return null;
  const area = sheetDrawingArea(sheet);
  const gap = DEFAULT_GAP_MM;
  const start = scheduleSplitStart(model, view);
  const boxes = takenOn(model, sheet, view, width).map((box): Taken => start?.viewportId === box.id
    ? { id: box.id, min: start.topLeft, max: { x: start.topLeft.x + width, y: start.maxHeightMm ? start.topLeft.y + start.maxHeightMm : area.max.y } }
    : box);
  const at = (x: number, y: number): ScheduleSectionSpot | null => {
    if (x < area.min.x || y < area.min.y || x + width > area.max.x + OVERHANG_TOLERANCE_MM) return null;
    let bottom = area.max.y;
    for (const box of boxes) {
      if (box.max.x + gap <= x || box.min.x >= x + width + gap || box.max.y + gap <= y) continue;
      bottom = Math.min(bottom, box.min.y - gap);
    }
    if (bottom - y < SECTION_SPOT_MIN_MM) return null;
    return { topLeft: { x: round2(x), y: round2(y) }, ...(bottom < area.max.y ? { maxHeightMm: Math.floor((bottom - y) * 100) / 100 } : {}) };
  };
  const lefts = [area.min.x, ...boxes.map((box) => box.max.x + gap)].sort((a, b) => a - b);
  const tops = [area.min.y, ...boxes.map((box) => box.max.y + gap)].sort((a, b) => a - b);
  const from = boxes.find((box) => box.id === after);
  if (from) {
    for (const x of lefts) {
      const beside = x > from.min.x ? at(x, from.min.y) : null;
      if (beside) return beside;
    }
  }
  for (const y of tops) for (const x of lefts) {
    const spot = at(x, y);
    if (spot) return spot;
  }
  return null;
}

/** Shelves left to right, top to bottom; each shelf as tall as its tallest frame. Null where nothing fits. */
function pack(list: readonly LayoutItem[], area: Rect, gap: number): Array<Vec2 | null> {
  const only = list.length === 1 ? list[0] : undefined;
  if (only) {
    // One drawing on a sheet sits in the middle of the drawing area, its title under it and on the sheet.
    const reach = reachOf(only);
    const half = only.size.x / 2;
    const middle = (area.min.x + area.max.x) / 2;
    return [{
      x: round2(Math.max(area.min.x + reach.left + half, Math.min(middle, area.max.x - reach.right - half))),
      y: round2((area.min.y + area.max.y) / 2 - footprint(only).y / 2 + reach.top + only.size.y / 2),
    }];
  }
  const out: Array<Vec2 | null> = [];
  let x = area.min.x;
  let y = area.min.y;
  let shelf = 0;
  for (const it of list) {
    const { x: w, y: h } = footprint(it);
    const reach = reachOf(it);
    if (x > area.min.x && x + w > area.max.x) {
      x = area.min.x;
      y += shelf + gap;
      shelf = 0;
    }
    if (y + h > area.max.y || x + w > area.max.x) {
      out.push(null);
      continue;
    }
    out.push({ x: round2(x + reach.left + it.size.x / 2), y: round2(y + reach.top + it.size.y / 2) });
    x += w + gap;
    shelf = Math.max(shelf, h);
  }
  return out;
}

/** An aligned grid: equal column widths and row heights (the largest frame in each), frames centred in their cells. */
function grid(list: readonly LayoutItem[], area: Rect, gap: number, wantColumns: number | undefined): Array<Vec2 | null> {
  if (list.length === 0) return [];
  const cellW = Math.max(...list.map((i) => footprint(i).x));
  const cellH = Math.max(...list.map((i) => footprint(i).y));
  const fitColumns = Math.max(1, Math.floor((area.max.x - area.min.x + gap) / (cellW + gap)));
  const columns = Math.max(1, Math.min(wantColumns ?? fitColumns, fitColumns, list.length));
  return list.map((it, i) => {
    const col = i % columns;
    const row = Math.floor(i / columns);
    const top = area.min.y + row * (cellH + gap);
    if (top + cellH > area.max.y + 1e-6) return null;
    const left = area.min.x + col * (cellW + gap);
    const reach = reachOf(it);
    return { x: round2(left + (cellW + reach.left - reach.right) / 2), y: round2(top + (cellH + reach.top - reach.bottom) / 2) };
  });
}

/** Paper mm: a viewport this close to its laid-out spot is already there. */
const SAME_SPOT_MM = 0.01;

/**
 * Where every viewport on a sheet goes, as one batch of viewport moves (and
 * scale changes) for the ones not already there. Null command: nothing
 * moves. The Views & Sheets Arrange, an agent's bim_auto_layout_sheet and a
 * script's documents.packSheet send this same edit.
 */
export function sheetLayoutCommand(model: ModelState, sheetId: string, opts: Parameters<typeof layoutSheet>[2]) {
  const planned = layoutSheet(model, sheetId, opts);
  const layout = {
    ...planned,
    moves: planned.moves.filter((m) => {
      const vp = model.elements[m.viewportId];
      if (vp?.kind !== "viewport") return true;
      const moved = Math.hypot(vp.center.x - m.center.x, vp.center.y - m.center.y) > SAME_SPOT_MM;
      return moved || (m.scale !== undefined && m.scale !== vp.scale);
    }),
  };
  const steps: ViewCommand[] = [];
  for (const m of layout.moves) {
    if (m.scale !== undefined) steps.push({ type: "set_viewport_scale", viewportId: m.viewportId, scale: m.scale });
    steps.push({ type: "move_viewport", viewportId: m.viewportId, center: m.center });
  }
  const command: BatchCommand | null = steps.length > 0 ? { type: "batch_documents", label: `Lay out ${layout.moves.length} view${layout.moves.length === 1 ? "" : "s"}`, commands: steps } : null;
  return { layout, command };
}
