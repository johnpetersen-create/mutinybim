import type { Rect } from "../crop";
import { DEFAULT_ANNOTATION_CROP_OFFSET_MM } from "../documents";
import type { Vec2, ViewElement } from "../types";
import { decomposePolygonConvex, pointInPolygon, type ConvexClipPiece } from "./polygon-clip";

/** Where a view's notes, tags and dimension text may sit, in its drawing frame (model mm): its window, or past it by the annotation crop offset. */
export interface AnnotationWindow {
  readonly noteMin: Vec2;
  readonly noteMax: Vec2;
  /** The view's crop polygon (at least 3 corners), when it has one. */
  readonly clipPoly?: readonly Vec2[];
  /** `clipPoly` in convex pieces, for clipping fills. */
  readonly clipPieces?: readonly ConvexClipPiece[];
  /** How far past the window and `clipPoly` labels may reach. */
  readonly annotationCropReach: number;
}

/** `scale` is the one the view is drawn at (its viewport's on a sheet): the offset is paper mm. */
export function annotationWindow(view: Pick<ViewElement, "props">, window: Rect, scale: number): AnnotationWindow {
  const reach = view.props?.annotationCrop ? (view.props.annotationCropOffsetMm ?? DEFAULT_ANNOTATION_CROP_OFFSET_MM) * scale : 0;
  const polygon = view.props?.cropView !== false && view.props?.cropPolygon && view.props.cropPolygon.length >= 3 ? view.props.cropPolygon : undefined;
  const clipPieces = polygon ? decomposePolygonConvex(polygon) : undefined;
  return {
    ...(polygon && clipPieces && clipPieces.length > 0 ? { clipPoly: polygon, clipPieces } : {}),
    noteMin: { x: window.min.x - reach, y: window.min.y - reach },
    noteMax: { x: window.max.x + reach, y: window.max.y + reach },
    annotationCropReach: reach,
  };
}

/** Whether a note, tag or label may stand at a point. */
export function inAnnotationWindow(w: AnnotationWindow, at: Vec2): boolean {
  if (at.x < w.noteMin.x || at.x > w.noteMax.x || at.y < w.noteMin.y || at.y > w.noteMax.y) return false;
  return !w.clipPoly || pointInPolygon(at, w.clipPoly, w.annotationCropReach > 0 ? w.annotationCropReach : 1e-3);
}
