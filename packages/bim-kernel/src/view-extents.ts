import { gridCurveExtremes, gridCurveOf } from "./datums/grid-curve";
import { roundVec } from "./geometry";
import { viewLevelNames } from "./levels";
import { elementValues } from "./store";
import { DEFAULT_PARTITION, type ModelState, type Vec2, type ViewElement } from "./types";

/**
 * View extents: the rectangle type and a level's content extent, which both
 * the crop boxes (`crop.ts`) and the 3D views (`view3d.ts`) read. A leaf of
 * both, so neither imports the other for it.
 */

export interface Rect {
  readonly min: Vec2;
  readonly max: Vec2;
}

/** How far past a cropped view a grid line may still run to its bubble, paper mm. A point further out is not on the drawing. */
export const GRID_MARGIN_MM = 22;

const FT = 304.8;

export function viewCrop(view: Pick<ViewElement, "cropMin" | "cropMax">): Rect {
  return { min: view.cropMin, max: view.cropMax };
}

export function cropIsOn(view: Pick<ViewElement, "viewType" | "props">): boolean {
  // A schedule is always as big as its rows; a profile view follows its station/elevation bounds; a live diagram as big as what it draws (a stored crop never clips it).
  return view.viewType !== "schedule" && view.viewType !== "profile" && view.viewType !== "chart" && !view.props?.diagram && view.props?.cropView !== false;
}

/** Plan extent of everything on a level (all levels when none; same-floor model levels count), with a margin; null when there is nothing. */
export function levelContentExtent(model: Pick<ModelState, "elements"> & Partial<Pick<ModelState, "connections">>, level: string | undefined, marginMm = 10 * FT, levelElevationMm?: number): Rect | null {
  const names = viewLevelNames(model, level, levelElevationMm);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const take = (p: Vec2) => {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  };
  for (const el of elementValues(model.elements)) {
    if (el.kind === "view" || el.kind === "view_template" || el.kind === "sheet" || el.kind === "sheet_set" || el.kind === "viewport" || el.kind === "drawing_item" || el.kind === "level") continue;
    if (names && !names.has(el.partition?.level ?? DEFAULT_PARTITION.level)) continue;
    if (el.kind === "grid") for (const q of gridCurveExtremes(gridCurveOf(el))) take(q);
    else if ("start" in el && "end" in el) {
      take(el.start);
      take(el.end);
    } else if ("position" in el && el.kind !== "tag") take(el.position);
    else if ("outline" in el) for (const p of el.outline) take(p);
  }
  if (!Number.isFinite(minX)) return null;
  return { min: roundVec({ x: minX - marginMm, y: minY - marginMm }), max: roundVec({ x: maxX + marginMm, y: maxY + marginMm }) };
}
