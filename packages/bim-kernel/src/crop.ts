import { unitSystemOf, type UnitSystem } from "./display-units";
import { detailItemBounds } from "./annotation/detailing";
import { noteAlignColumnFor, noteAlignGroupColumns, noteCornersInModel } from "./annotation/text-note";
import { CHART_SIZE_MM } from "./charts/definition";
import { DEFAULT_DETAIL_SCALE, resolveViewProps, type DrawingItem, type ViewProps } from "./documents";
import { profileLayoutMetrics } from "./drawing/profile-view";
import { boxOverRect, cameraWindow, viewCropBox3d } from "./view3d";
import { distance, round, roundVec } from "./geometry";
import { levelElevationsMm, planContentExtent, sectionContentHeights } from "./drawing/view-content";
import { cropIsOn, levelContentExtent, viewCrop, type Rect } from "./view-extents";
import { scheduleViewSize } from "./schedules/view";
import type { ModelState, Vec2, ViewElement } from "./types";

/**
 * Crop boxes. Every view has one, in its own drawing frame: plans and 3D views
 * crop a plan rectangle (model mm), sections crop along-cut distance by
 * elevation, detail views crop their drawn content. With "crop view" off a
 * view shows all of its content, so its effective crop is the content's
 * extent. A viewport's frame on a sheet is the view's window at the
 * viewport's scale, so the crop and the frame are one thing.
 */

export { cropIsOn, GRID_MARGIN_MM, levelContentExtent, viewCrop, type Rect } from "./view-extents";
export { planContentExtent } from "./drawing/view-content";

const FT = 304.8;
/** Height the 3D isometric window allows above the level for walls, ductwork and equipment. */
export const ISO_WINDOW_HEIGHT_MM = 12 * FT;
/** Printed width of one character as a fraction of the text height (the SVG and PDF writers' sans face). */
export const TEXT_WIDTH_PER_CHAR = 0.62;
const COS30 = Math.cos(Math.PI / 6);
const SIN30 = 0.5;

export function isoProject(q: Vec2, z: number): Vec2 {
  return { x: (q.x - q.y) * COS30, y: (q.x + q.y) * SIN30 + z };
}

/** Plan offset that moves the isometric drawing by `d` (at z = 0). */
function isoUnproject(d: Vec2): Vec2 {
  const u = d.x / COS30;
  return { x: (u + 2 * d.y) / 2, y: (2 * d.y - u) / 2 };
}

export function rectCenter(r: Rect): Vec2 {
  return { x: (r.min.x + r.max.x) / 2, y: (r.min.y + r.max.y) / 2 };
}

export function rectSize(r: Rect): Vec2 {
  return { x: r.max.x - r.min.x, y: r.max.y - r.min.y };
}

/** Extent of a detail view's drawn lines, notes and dimensions, with a margin; null when nothing is drawn. */
export function drawnContentExtent(items: readonly DrawingItem[], scale: number, marginMm = 1 * FT, units?: UnitSystem): Rect | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const ownerId = items[0]?.ownerId;
  const alignColumns = ownerId ? noteAlignGroupColumns(items, ownerId, units) : undefined;
  for (const item of items) {
    for (const p of item.points) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    // A note's printed box (and leader) at the view's scale.
    for (const c of noteCornersInModel(item, scale, units, noteAlignColumnFor(item, alignColumns))) {
      minX = Math.min(minX, c.x);
      minY = Math.min(minY, c.y);
      maxX = Math.max(maxX, c.x);
      maxY = Math.max(maxY, c.y);
    }
    // Detail shapes (circles, arcs, filled regions, components) beyond raw control points.
    const detail = detailItemBounds(item, (q) => q, units);
    if (detail) {
      minX = Math.min(minX, detail.min.x);
      minY = Math.min(minY, detail.min.y);
      maxX = Math.max(maxX, detail.max.x);
      maxY = Math.max(maxY, detail.max.y);
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { min: roundVec({ x: minX - marginMm, y: minY - marginMm }), max: roundVec({ x: maxX + marginMm, y: maxY + marginMm }) };
}

export const DEFAULT_DETAIL_CROP: Rect = { min: { x: 0, y: 0 }, max: { x: 10 * FT, y: 8 * FT } };
/**
 * A live diagram with nothing to draw yet, paper mm (a diagram is drawn at print size): 4 in x 2 in, room for
 * its title under it. Not a detail's 10 ft x 8 ft crop, which printed a 3 m blank frame.
 */
export const EMPTY_DIAGRAM_WINDOW: Rect = { min: { x: 0, y: -50.8 }, max: { x: 101.6, y: 0 } };
export const DEFAULT_PLAN_CROP: Rect = { min: { x: 0, y: 0 }, max: { x: 60 * FT, y: 60 * FT } };

/** How far a section's crop starts below its floor or its lowest work, and how high the band above its floor is. */
const SECTION_BELOW_MM = 0.5 * FT;
const SECTION_BAND_MM = 30 * FT;
/** Clear space over a section's top when it rises past the band: room for the grid heads, as a plan's margin leaves. */
const SECTION_HEADROOM_MM = 10 * FT;
/** A level this close above the top of the work (a parapet, a bulkhead) is that building's own. Less than a storey, so a taller neighbour's next floor is not. */
const SECTION_DATUM_REACH_MM = 8 * FT;
/** Work that only touches the band's edge doesn't grow it. */
const SECTION_EPS_MM = 1;

/**
 * A section's or elevation's crop in its own frame: the whole cut length, by
 * the heights of what it draws. A view whose work fits from just below its
 * floor to 30 ft above it gets exactly that band. Work standing past the band
 * (between the cut plane and the far clip) grows it: down to just below the
 * lowest, up to the top of the highest (or a parapet's level just over it) plus
 * headroom. Levels alone decide while nothing is drawn in the cut; a
 * taller neighbour's levels never stretch a low building's section. Work
 * wholly outside the band (a project at its true elevation) moves the band to
 * the work's foot.
 */
export function sectionDefaultCrop(view: Pick<ViewElement, "props"> & Partial<Pick<ViewElement, "viewType">>, model?: ModelState): Rect {
  const cut = view.props?.section;
  const len = cut ? distance(cut.start, cut.end) : 0;
  const props = model && view.props?.viewTemplateId ? resolveViewProps(model.elements, view).props : view.props;
  const vertical = { viewType: view.viewType ?? "section", props };
  const levels = model ? levelElevationsMm(model, vertical) : [];
  const work = model ? sectionContentHeights(model, vertical) : null;
  const lowMm = work?.lowMm ?? levels[0];
  const highMm = work ? levels.reduce((top, z) => z <= work.highMm + SECTION_DATUM_REACH_MM ? Math.max(top, z) : top, work.highMm) : levels.at(-1);
  const band = (floorMm: number) => ({ bottom: floorMm - SECTION_BELOW_MM, top: floorMm + SECTION_BAND_MM });
  let { bottom, top } = band(view.props?.levelElevationMm ?? 0);
  if (lowMm !== undefined && highMm !== undefined) {
    if (lowMm > top || highMm < bottom) ({ bottom, top } = band(lowMm));
    if (lowMm < bottom - SECTION_EPS_MM) bottom = lowMm - SECTION_BELOW_MM;
    if (highMm > top + SECTION_EPS_MM) top = highMm + SECTION_HEADROOM_MM;
  }
  return { min: { x: 0, y: round(bottom) }, max: { x: round(len), y: round(top) } };
}

/** A profile view's crop in its own drawing frame (sized so paper width/height match `profileLayoutMetrics` at `horizontalScale`). */
export function profileDefaultCrop(view: Pick<ViewElement, "props">): Rect {
  const spec = view.props?.profile;
  if (!spec) return { min: { x: 0, y: 0 }, max: { x: 60 * FT, y: 30 * FT } };
  const m = profileLayoutMetrics(spec);
  const hScale = Math.max(1e-6, spec.horizontalScale);
  return {
    min: { x: 0, y: 0 },
    max: { x: round(m.totalWidthMm * hScale), y: round(m.totalHeightMm * hScale) },
  };
}

/** The crop that fits the view's content: what "Fit crop to content" sets and what a view with crop off shows. */
export function fitCrop(model: ModelState, view: Pick<ViewElement, "viewType" | "props">, items: readonly DrawingItem[]): Rect {
  switch (view.viewType) {
    case "section":
    case "elevation":
      return sectionDefaultCrop(view, model);
    case "profile":
      return profileDefaultCrop(view);
    case "chart": {
      const size = view.props?.chart?.size ?? CHART_SIZE_MM.default;
      return { min: { x: 0, y: -size.y }, max: { x: size.x, y: 0 } };
    }
    case "detail":
      // A live diagram is drawn at its own size: a paper margin, not a foot of model.
      if (view.props?.diagram) return drawnContentExtent(items, 1, 8, unitSystemOf(model)) ?? EMPTY_DIAGRAM_WINDOW;
      return drawnContentExtent(items, view.props?.scale ?? DEFAULT_DETAIL_SCALE, undefined, unitSystemOf(model)) ?? DEFAULT_DETAIL_CROP;
    case "schedule": {
      // The table's paper size at scale 1, top-left at the origin (y up, like every drawing frame).
      const size = scheduleViewSize(model, view.props) ?? { x: 25.4, y: 25.4 };
      return { min: { x: 0, y: -size.y }, max: { x: size.x, y: 0 } };
    }
    case "floor_plan":
    case "ceiling_plan":
      return planContentExtent(model, view) ?? DEFAULT_PLAN_CROP;
    default:
      return levelContentExtent(model, view.props?.level, 10 * FT, view.props?.levelElevationMm) ?? DEFAULT_PLAN_CROP;
  }
}

/**
 * Data needed to locate a viewport on paper. Keep this with fitCrop and
 * viewWindow: a missing item or level can move a fitted view's centre even
 * when the paper point still falls within its frame.
 */
export function viewFrameSource(view: Pick<ViewElement, "viewType" | "props">): "view" | "drawing_items" | "model" {
  if (cropIsOn(view)) {
    // A camera without an explicit box uses the model's floor elevations.
    return view.viewType === "three_d" && view.props?.camera3d && !view.props.cropBox3d ? "model" : "view";
  }
  if (view.viewType === "profile" || view.viewType === "chart") return "view";
  if (view.viewType === "detail" && !view.props?.diagram) return "drawing_items";
  return "model";
}

/** What the view actually shows: its crop box, or its whole content with crop off. */
export function effectiveCrop(model: ModelState, view: ViewElement, items: readonly DrawingItem[]): Rect {
  return cropIsOn(view) ? viewCrop(view) : fitCrop(model, view, items);
}

/**
 * The crop as a window in the view's drawing frame. A 3D view with a camera:
 * its 3D crop box seen from the camera (with crop off, the content's plan
 * extent at the box's heights). A camera view with no box of its own takes
 * the heights of the box it prints with (`viewCropBox3d`: the model's floors,
 * as the default 3D box), so its frame holds what it draws. An older 3D view
 * with no camera: the isometric box over the plan crop.
 */
export function viewWindow(view: Pick<ViewElement, "viewType" | "cropMin" | "cropMax"> & { readonly props?: ViewProps }, crop: Rect, model: ModelState): Rect {
  if (view.viewType !== "three_d") return crop;
  const camera = view.props?.camera3d;
  const box = view.props?.cropBox3d;
  if (camera) {
    if (box && view.props?.cropView !== false) return cameraWindow(camera, box);
    return cameraWindow(camera, boxOverRect(crop, box ?? viewCropBox3d(model, view)));
  }
  const corners = [crop.min, { x: crop.max.x, y: crop.min.y }, crop.max, { x: crop.min.x, y: crop.max.y }];
  const pts = corners.flatMap((c) => [isoProject(c, 0), isoProject(c, ISO_WINDOW_HEIGHT_MM)]);
  return {
    min: { x: Math.min(...pts.map((p) => p.x)), y: Math.min(...pts.map((p) => p.y)) },
    max: { x: Math.max(...pts.map((p) => p.x)), y: Math.max(...pts.map((p) => p.y)) },
  };
}

/**
 * The crop that gives `window` in the drawing frame. Plans, sections and
 * details are the window itself. A 3D view moves its plan crop with the
 * window's centre and scales it evenly (an isometric box can't be cropped
 * per axis).
 */
export function cropForWindow(view: Pick<ViewElement, "viewType" | "cropMin" | "cropMax"> & { readonly props?: ViewProps }, oldCrop: Rect, window: Rect, model: ModelState): Rect {
  if (view.viewType !== "three_d") return { min: roundVec(window.min), max: roundVec(window.max) };
  const before = viewWindow(view, oldCrop, model);
  const b = rectSize(before);
  const a = rectSize(window);
  const factor = Math.sqrt(Math.max(1e-6, (a.x / (b.x || 1)) * (a.y / (b.y || 1))));
  const wc = rectCenter(window);
  const bc = rectCenter(before);
  const shift = isoUnproject({ x: wc.x - bc.x, y: wc.y - bc.y });
  const c = rectCenter(oldCrop);
  const half = { x: (rectSize(oldCrop).x * factor) / 2, y: (rectSize(oldCrop).y * factor) / 2 };
  const center = { x: c.x + shift.x, y: c.y + shift.y };
  return { min: roundVec({ x: center.x - half.x, y: center.y - half.y }), max: roundVec({ x: center.x + half.x, y: center.y + half.y }) };
}

/** Paper size of a window at a scale. */
export function windowPaperSize(window: Rect, scale: number): Vec2 {
  const s = rectSize(window);
  return roundVec({ x: s.x / scale, y: s.y / scale });
}
