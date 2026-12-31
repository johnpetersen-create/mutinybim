import { referenceScaleY } from "./reference-scale";
import { referencePlaneLabel } from "../datums/reference-plane";
import { lengthText } from "../display-units";
import type { RunPoint } from "../routing/types";
import { seenCut } from "../section-cut";
import type { BimElement, ElementId, Vec2, ViewElement } from "../types";
import { isCalibrated, underlayHostLevelId } from "./space-geometry";
import type { DrawingUnderlay, UnderlayCalibration, UnderlayPlacement, UnderlayVectorData } from "./types";
import { underlayHasVectorSource, underlayVectorsOf } from "./underlay-vectors";

/**
 * 3D plane placement, coordinate transforms, and view projection for linked
 * CAD (DWG/DXF) and vector PDF underlays (`underlays:cad_3d_placement`).
 *
 * Pure and zero-dependency so the 2D drawing engine, 3D viewer, alignment
 * checker, and script kit share one exact mathematical source of truth.
 */

export const UNDERLAYS_CAD_3D_FEATURE = "underlays:cad_3d_placement";
export const UNDERLAY_MAX_SEGMENTS = 50_000;
export const UNDERLAY_MAX_TEXTS = 5_000;
export const UNDERLAY_MAX_LAYERS = 500;

type Elements = Readonly<Record<string, BimElement>>;

export type UnderlayOrientation = "horizontal" | "vertical" | "oblique";

/** Orthonormal 3D frame (millimetres) for a placed underlay. */
export interface ResolvedUnderlayFrame {
  readonly origin: RunPoint;
  /** Unit vector for source +X (after calibration rotation). */
  readonly uAxis: RunPoint;
  /** Unit vector for source +Y (after calibration rotation). */
  readonly vAxis: RunPoint;
  /** Unit plane normal `uAxis × vAxis`. */
  readonly normal: RunPoint;
  readonly orientation: UnderlayOrientation;
  readonly hostKind: UnderlayPlacement["kind"];
  readonly hostLabel: string;
  /** Base elevation (mm) of the host level, when horizontal or reference-plane hosted. */
  readonly elevationMm: number;
}

export interface WorldUnderlaySegment {
  readonly a: RunPoint;
  readonly b: RunPoint;
  readonly layer: string;
  readonly color?: string;
}

export interface WorldUnderlayText {
  readonly at: RunPoint;
  readonly text: string;
  readonly heightMm: number;
  readonly rotationDeg: number;
  readonly layer: string;
  readonly color?: string;
}

export interface WorldUnderlayGeometry {
  readonly frame: ResolvedUnderlayFrame;
  readonly segments: readonly WorldUnderlaySegment[];
  readonly texts: readonly WorldUnderlayText[];
  readonly bounds3d: { readonly min: RunPoint; readonly max: RunPoint } | null;
}

function norm3(v: RunPoint): RunPoint | null {
  const len = Math.hypot(v.x, v.y, v.z);
  if (!(len > 1e-9)) return null;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function cross3(a: RunPoint, b: RunPoint): RunPoint {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}

function dot3(a: RunPoint, b: RunPoint): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function addScaled(base: RunPoint, dir: RunPoint, s: number): RunPoint {
  return { x: base.x + dir.x * s, y: base.y + dir.y * s, z: base.z + dir.z * s };
}

function classifyOrientation(normal: RunPoint): UnderlayOrientation {
  const az = Math.abs(normal.z);
  if (az > 0.999) return "horizontal";
  if (az < 0.01) return "vertical";
  return "oblique";
}

function levelElevation(elements: Elements, levelId: ElementId | undefined): { readonly elevationMm: number; readonly name: string } {
  if (!levelId) return { elevationMm: 0, name: "Level" };
  const lv = elements[levelId];
  if (lv?.kind === "level") return { elevationMm: lv.elevationMm, name: lv.name };
  return { elevationMm: 0, name: levelId };
}

/**
 * Resolve the unrotated host 3D frame (before calibration `modelOrigin` / `rotationDeg`)
 * for an underlay's placement, or null when the referenced host element no longer exists.
 */
export function resolveUnderlayHostFrame(elements: Elements, underlay: DrawingUnderlay): ResolvedUnderlayFrame | null {
  const placement: UnderlayPlacement = underlay.placement ?? { kind: "level", levelId: underlay.levelId };
  switch (placement.kind) {
    case "level": {
      const lv = levelElevation(elements, placement.levelId);
      const z = lv.elevationMm + (placement.elevationOffsetMm ?? 0);
      return {
        origin: { x: 0, y: 0, z },
        uAxis: { x: 1, y: 0, z: 0 },
        vAxis: { x: 0, y: 1, z: 0 },
        normal: { x: 0, y: 0, z: 1 },
        orientation: "horizontal",
        hostKind: "level",
        hostLabel: placement.elevationOffsetMm
          ? `${lv.name} (${placement.elevationOffsetMm > 0 ? "+" : "-"}${lengthText(Math.abs(placement.elevationOffsetMm))})`
          : lv.name,
        elevationMm: z,
      };
    }
    case "reference_plane": {
      const rp = elements[placement.referencePlaneId];
      if (!rp || rp.kind !== "reference_plane") return null;
      const dx = rp.end.x - rp.start.x;
      const dy = rp.end.y - rp.start.y;
      const len = Math.hypot(dx, dy);
      if (!(len > 1e-6)) return null;
      const flip = placement.flipNormal ? -1 : 1;
      const uAxis: RunPoint = { x: (dx / len) * flip, y: (dy / len) * flip, z: 0 };
      const vAxis: RunPoint = { x: 0, y: 0, z: 1 };
      const normal = norm3(cross3(uAxis, vAxis)) ?? { x: 0, y: -1, z: 0 };
      const lv = levelElevation(elements, rp.levelId);
      const baseZ = placement.baseElevationMm ?? lv.elevationMm;
      const startPt = placement.flipNormal ? rp.end : rp.start;
      const origin = addScaled({ x: startPt.x, y: startPt.y, z: baseZ }, normal, placement.offsetMm ?? 0);
      return {
        origin,
        uAxis,
        vAxis,
        normal,
        orientation: "vertical",
        hostKind: "reference_plane",
        hostLabel: referencePlaneLabel(rp),
        elevationMm: baseZ,
      };
    }
    case "view_plane": {
      const view = elements[placement.viewId];
      if (!view || view.kind !== "view" || view.deleted) return null;
      if (!view.props?.section) return null;
      const cut = seenCut(view.props.section);
      const dx = cut.end.x - cut.start.x;
      const dy = cut.end.y - cut.start.y;
      const len = Math.hypot(dx, dy);
      if (!(len > 1e-6)) return null;
      const uAxis: RunPoint = { x: dx / len, y: dy / len, z: 0 };
      const vAxis: RunPoint = { x: 0, y: 0, z: 1 };
      // Same convention as sectionProjector: look = perp(axis); normal points toward viewer (-look).
      const look: RunPoint = { x: -uAxis.y, y: uAxis.x, z: 0 };
      const normal: RunPoint = { x: -look.x, y: -look.y, z: 0 };
      const origin = addScaled({ x: cut.start.x, y: cut.start.y, z: 0 }, look, placement.offsetMm ?? 0);
      return {
        origin,
        uAxis,
        vAxis,
        normal,
        orientation: "vertical",
        hostKind: "view_plane",
        hostLabel: view.name,
        elevationMm: 0,
      };
    }
    case "plane": {
      const u = norm3(placement.uAxis);
      const rawN = u ? norm3(cross3(u, placement.vAxis)) : null;
      if (!u || !rawN) return null;
      const v = norm3(cross3(rawN, u));
      if (!v) return null;
      return {
        origin: { x: placement.origin.x, y: placement.origin.y, z: placement.origin.z },
        uAxis: u,
        vAxis: v,
        normal: rawN,
        orientation: classifyOrientation(rawN),
        hostKind: "plane",
        hostLabel: "3D plane",
        elevationMm: placement.origin.z,
      };
    }
  }
}

/**
 * Resolve the calibrated 3D frame of a `DrawingUnderlay`, applying its calibration
 * `modelOrigin` (in host plane `(u, v)` mm) and in-plane `rotationDeg`.
 */
export function resolveUnderlayFrame(elements: Elements, underlay: DrawingUnderlay): ResolvedUnderlayFrame | null {
  const host = resolveUnderlayHostFrame(elements, underlay);
  if (!host) return null;
  const cal = underlay.calibration;
  if (!cal) return host;
  const origin = addScaled(addScaled(host.origin, host.uAxis, cal.modelOrigin.x), host.vAxis, cal.modelOrigin.y);
  const rad = (cal.rotationDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const uAxis: RunPoint = {
    x: host.uAxis.x * c + host.vAxis.x * s,
    y: host.uAxis.y * c + host.vAxis.y * s,
    z: host.uAxis.z * c + host.vAxis.z * s,
  };
  const vAxis: RunPoint = {
    x: -host.uAxis.x * s + host.vAxis.x * c,
    y: -host.uAxis.y * s + host.vAxis.y * c,
    z: -host.uAxis.z * s + host.vAxis.z * c,
  };
  return {
    ...host,
    origin,
    uAxis,
    vAxis,
  };
}

/** Map a point in source units `(sx, sy, sz?)` through `frame` + `cal` into 3D model millimetres. */
export function underlayPointToModel3d(frame: ResolvedUnderlayFrame, cal: UnderlayCalibration, p: Vec2, zSource = 0): RunPoint {
  const du = (p.x - cal.sourceOrigin.x) * cal.mmPerUnit;
  const dv = (p.y - cal.sourceOrigin.y) * referenceScaleY(cal);
  const dw = zSource * cal.mmPerUnit;
  return {
    x: frame.origin.x + frame.uAxis.x * du + frame.vAxis.x * dv + frame.normal.x * dw,
    y: frame.origin.y + frame.uAxis.y * du + frame.vAxis.y * dv + frame.normal.y * dw,
    z: frame.origin.z + frame.uAxis.z * du + frame.vAxis.z * dv + frame.normal.z * dw,
  };
}

/** Project a 3D model point (mm) into local plane coordinates `(uMm, vMm, signedNormalDistanceMm)`. */
export function model3dToUnderlayPlane(frame: ResolvedUnderlayFrame, p: RunPoint): { readonly u: number; readonly v: number; readonly d: number } {
  const rx = p.x - frame.origin.x;
  const ry = p.y - frame.origin.y;
  const rz = p.z - frame.origin.z;
  return {
    u: rx * frame.uAxis.x + ry * frame.uAxis.y + rz * frame.uAxis.z,
    v: rx * frame.vAxis.x + ry * frame.vAxis.y + rz * frame.vAxis.z,
    d: rx * frame.normal.x + ry * frame.normal.y + rz * frame.normal.z,
  };
}

/** Visible layer indices for a vector underlay, honoring both `layer.visible === false` and `hiddenLayers`. */
export function visibleUnderlayLayerSet(underlay: DrawingUnderlay, elements?: Elements): ReadonlySet<number> {
  const vectors = underlayVectorsOf(elements, underlay);
  const hidden = new Set((underlay.hiddenLayers ?? []).map((n) => n.toLowerCase()));
  const visible = new Set<number>();
  if (!vectors) return visible;
  for (const [i, layer] of vectors.layers.entries()) {
    if (layer.visible === false) continue;
    if (hidden.has(layer.name.toLowerCase())) continue;
    visible.add(i);
  }
  return visible;
}

/** Resolve all visible 3D world segments and texts for a calibrated vector underlay. */
export function underlayWorldGeometry(elements: Elements, underlay: DrawingUnderlay): WorldUnderlayGeometry | null {
  if (underlay.hidden || !isCalibrated(underlay)) return null;
  const vectors: UnderlayVectorData | null = underlayVectorsOf(elements, underlay);
  if (!vectors) return null;
  const frame = resolveUnderlayFrame(elements, underlay);
  if (!frame) return null;
  const cal = underlay.calibration;
  const visibleLayers = visibleUnderlayLayerSet(underlay, elements);
  const segments: WorldUnderlaySegment[] = [];
  const texts: WorldUnderlayText[] = [];

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  const track = (pt: RunPoint) => {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.z < minZ) minZ = pt.z;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
    if (pt.z > maxZ) maxZ = pt.z;
  };

  for (const seg of vectors.segments) {
    const layerIdx = seg[4];
    if (vectors.layers.length > 0 && !visibleLayers.has(layerIdx)) continue;
    const layer = vectors.layers[layerIdx];
    const a = underlayPointToModel3d(frame, cal, { x: seg[0], y: seg[1] });
    const b = underlayPointToModel3d(frame, cal, { x: seg[2], y: seg[3] });
    track(a);
    track(b);
    segments.push({ a, b, layer: layer?.name ?? "0", ...(layer?.color ? { color: layer.color } : {}) });
  }

  for (const seg of vectors.segments3d ?? []) {
    const layerIdx = seg[6];
    if (vectors.layers.length > 0 && !visibleLayers.has(layerIdx)) continue;
    const layer = vectors.layers[layerIdx];
    const a = underlayPointToModel3d(frame, cal, { x: seg[0], y: seg[1] }, seg[2]);
    const b = underlayPointToModel3d(frame, cal, { x: seg[3], y: seg[4] }, seg[5]);
    track(a);
    track(b);
    segments.push({ a, b, layer: layer?.name ?? "0", ...(layer?.color ? { color: layer.color } : {}) });
  }

  for (const t of vectors.texts ?? []) {
    if (vectors.layers.length > 0 && !visibleLayers.has(t.layerIndex)) continue;
    const layer = vectors.layers[t.layerIndex];
    const at = underlayPointToModel3d(frame, cal, { x: t.x, y: t.y }, t.z ?? 0);
    track(at);
    const sy = referenceScaleY(cal);
    const angle = t.rotationDeg ?? 0;
    let height = t.height * sy;
    let rotationDeg = angle + cal.rotationDeg;
    if (sy !== cal.mmPerUnit) {
      // Stretch the baseline before rotating into the drawing plane. The text primitive
      // has no shear, so preserve the perpendicular cap height (area / baseline).
      const radians = angle * Math.PI / 180;
      const c = Math.cos(radians), s = Math.sin(radians);
      const ratio = sy / cal.mmPerUnit;
      height /= Math.hypot(c, ratio * s);
      rotationDeg += Math.atan2((ratio - 1) * s * c, c * c + ratio * s * s) * 180 / Math.PI;
    }
    texts.push({
      at,
      text: t.text,
      heightMm: Math.max(1, height),
      rotationDeg,
      layer: layer?.name ?? "0",
      ...(layer?.color ? { color: layer.color } : {}),
    });
  }

  const bounds3d = Number.isFinite(minX) ? { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } } : null;
  return { frame, segments, texts, bounds3d };
}

/**
 * Whether a calibrated vector underlay should draw in a specific 2D view
 * (`plan`, `ceiling_plan`, `section`, or `elevation`).
 */
export function underlayMatchesPlanView(elements: Elements, underlay: DrawingUnderlay, view: ViewElement, viewLevelId: ElementId | undefined, viewFloorMm: number, rangeLowMm: number, rangeHighMm: number): boolean {
  if (underlay.hidden || !isCalibrated(underlay) || !underlayHasVectorSource(underlay)) return false;
  if (underlay.viewOnlyId !== undefined) return underlay.viewOnlyId === view.id;
  const frame = resolveUnderlayFrame(elements, underlay);
  if (!frame || frame.orientation !== "horizontal") return false;
  const hostLevelId = underlayHostLevelId(underlay);
  if (hostLevelId) {
    if (viewLevelId && hostLevelId === viewLevelId) return true;
    const hostLv = elements[hostLevelId];
    if (hostLv?.kind === "level" && Math.abs(hostLv.elevationMm - viewFloorMm) <= 1) return true;
  }
  return frame.origin.z >= rangeLowMm - 1 && frame.origin.z <= rangeHighMm + 1;
}

/**
 * Whether a calibrated vector underlay lies parallel to and within the depth
 * range of a section or elevation view.
 */
export function underlayMatchesSectionView(
  elements: Elements,
  underlay: DrawingUnderlay,
  view: ViewElement,
  cutStart: Vec2,
  cutEnd: Vec2,
  direction: 1 | -1,
  depthMm: number,
): boolean {
  if (underlay.hidden || !isCalibrated(underlay) || !underlayHasVectorSource(underlay)) return false;
  if (underlay.viewOnlyId !== undefined) return underlay.viewOnlyId === view.id;
  const frame = resolveUnderlayFrame(elements, underlay);
  if (!frame || frame.orientation !== "vertical") return false;
  // Directly hosted on this view's cut plane
  if (underlay.placement?.kind === "view_plane" && underlay.placement.viewId === view.id) return true;
  const dx = cutEnd.x - cutStart.x;
  const dy = cutEnd.y - cutStart.y;
  const len = Math.hypot(dx, dy);
  if (!(len > 1e-6)) return false;
  const ax = dx / len;
  const ay = dy / len;
  const look: RunPoint = { x: -ay * direction, y: ax * direction, z: 0 };
  // Plane normal must be parallel (or anti-parallel) to the section's look direction (within ~5 deg).
  if (Math.abs(dot3(frame.normal, look)) < 0.996) return false;
  // Signed depth beyond cut plane: 0 at cut, +depthMm at far clip (allow small front tolerance of 250 mm).
  const beyond = (frame.origin.x - cutStart.x) * look.x + (frame.origin.y - cutStart.y) * look.y;
  return beyond >= -250 && beyond <= depthMm + 250;
}
