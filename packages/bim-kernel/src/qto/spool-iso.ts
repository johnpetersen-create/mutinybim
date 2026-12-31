// SPDX-License-Identifier: Apache-2.0
import type { InstallSequenceInput, InstallStepCheckpointInput } from "../calc-sheets/install-sequence";
import { anchor3dOnElement, MIN_MEASURABLE_RATIO } from "../annotation/view3d-anchors";
import type { Command } from "../commands";
import { lengthText, roundedMark, unitSystemOf, type UnitSystem } from "../display-units";
import { paperTextWidth } from "../annotation/text-layout";
import { DEFAULT_ISOMETRIC_SCALES, fitIsometricScale, type IsometricCell, type IsometricCropBox } from "../drawing/staged-iso";
import { isReadonlyArray } from "../is-readonly-array";
import { geometryAt } from "../math/geometry-index";
import { organizationOf, phaseCreatedOf } from "../organization/model";
import { add3, scale3, segmentAxis } from "../routing/geometry";
import { sizeHeight, sizeWidth } from "../routing/rules";
import { boxAabb, cameraFrame, cameraLookingFrom, cameraWindow, elementFloorMm, elementsAabb, normalizeBox, printedBodiesInCrops, type Aabb3, type Point3 } from "../view3d";
import type { ModelState, RunFitting, RunSegment, Vec2 } from "../types";
import { spoolMembers, spoolTakeoff, type SpoolPiece, type SpoolTakeoff } from "./spools";

/**
 * The isometric on a spool sheet (#2293): a saved 3D view of the spool alone,
 * drawn from the model like any other view, never lines drawn in its place.
 *
 * The view looks from the south-west, orthographic, at fine detail (pipe
 * double-line with fitting bodies), as of the latest phase any of the spool
 * is built in, so a spool in new work is not left out of the picture. Its 3D crop box is fitted round the
 * spool's pipe and the fittings that go with it, with a little room. Anything
 * else whose body reaches into that box (the next spool's pipe, a wall, a
 * hanger) is hidden in this view only, so the shop sees the spool on its own.
 *
 * The spool's own pipe and fittings draw from the model at every print. The
 * crop box and the hidden list are set when the sheet is drawn: a spool that
 * later grows past its box, or something new placed inside it, shows when the
 * sheet is drawn again.
 */

/** A 3D crop box as `create_3d_view` takes it, model mm. */
export type SpoolIsoCropBox = IsometricCropBox;

/** Where on the sheet the picture goes: a cell in paper mm (x, y its top-left corner). */
export type SpoolIsoCell = IsometricCell;

/** One spool's isometric: the view to make and where it sits on the sheet. */
export interface SpoolIsoPicture {
  /** The view's name: the spool and the sheet number, so a second set of sheets does not collide. */
  readonly name: string;
  readonly cropBox: SpoolIsoCropBox;
  /** Model units per paper unit: prefer a usual scale that fits the isometric in its cell. */
  readonly scale: number;
  /** The viewport's centre on the sheet, paper mm. */
  readonly center: { readonly x: number; readonly y: number };
  /** The spool's pipe and fittings, by id. */
  readonly memberIds: readonly string[];
  /** Everything else with a body inside the crop box, hidden in this view only. */
  readonly hiddenElementIds: readonly string[];
  /** Earlier-spool elements inside the crop box kept visible and drawn halftone (when staged context is requested). */
  readonly halftoneElementIds?: readonly string[];
  /** The spool's own elements hatched for black-and-white print clarity (when staged context is requested). */
  readonly hatchedElementIds?: readonly string[];
  /** The phase the view shows the model as of: the latest any member is built in. Absent when the model has no phases. */
  readonly phaseId?: string;
}

/** Room round the spool inside the crop box, model mm. */
const PAD_MM = 300;
const PICTURE_SCALES = DEFAULT_ISOMETRIC_SCALES;

/**
 * The cell a spool's isometric takes on a sheet with drawing area `area`: the
 * right part of the sheet, beside the live block (which starts at the left).
 */
export function spoolIsoCell(area: { readonly min: { readonly x: number; readonly y: number }; readonly max: { readonly x: number; readonly y: number } }): SpoolIsoCell {
  const width = area.max.x - area.min.x;
  const x = area.min.x + width * 0.55;
  return { x, y: area.min.y, width: area.max.x - x, height: area.max.y - area.min.y };
}

interface SpoolForPicture {
  readonly number: string;
  readonly segmentIds: readonly string[];
  readonly fittingIds: readonly string[];
}

export interface SpoolIsoPictureRequest {
  readonly spool: string | SpoolForPicture;
  readonly sheetNumber: string;
  /**
   * Optional ids of earlier spools already installed before this spool (#2288 reuse):
   * any of these ids that enter this spool's crop box are kept visible and greyed
   * (`halftoneElementIds`) instead of hidden.
   */
  readonly earlierMemberIds?: readonly string[];
  /** When true, hatch this spool's own pipe and fittings (`hatchedElementIds`) for B&W paper clarity. */
  readonly hatchSpool?: boolean;
}

/** Fit all the pictures before reading other printed bodies, so one pass isolates the entire set. */
export function spoolIsoPictures(
  model: ModelState,
  requests: readonly SpoolIsoPictureRequest[],
  cell: SpoolIsoCell,
): readonly (SpoolIsoPicture | null)[] {
  const frames = requests.map(({ spool, sheetNumber }) => {
    if (typeof spool !== "string") return fitPicture(model, spool, sheetNumber, cell);
    const { segments, fittings } = spoolMembers(model.elements, spool);
    return fitPicture(model, { number: spool, segmentIds: segments.map((s) => s.id), fittingIds: fittings.map((f) => f.id) }, sheetNumber, cell);
  });
  const hits = printedBodiesInCrops(model, frames.flatMap((p) => p ? [boxAabb(p.cropBox)] : []), "fine");
  let at = 0;
  return frames.map((frame, i) => {
    if (!frame) return null;
    const req = requests[i];
    const members = new Set(frame.memberIds);
    const earlier = new Set((req?.earlierMemberIds ?? []).filter((id) => !members.has(id)));
    const inCrop = geometryAt(hits, at++);
    const hiddenElementIds = inCrop.filter((id) => !members.has(id) && !earlier.has(id)).sort();
    const halftoneElementIds = earlier.size > 0 ? inCrop.filter((id) => earlier.has(id)).sort() : [];
    const hatchedElementIds = req?.hatchSpool ? [...frame.memberIds] : [];
    return {
      ...frame,
      hiddenElementIds,
      ...(halftoneElementIds.length > 0 ? { halftoneElementIds } : {}),
      ...(hatchedElementIds.length > 0 ? { hatchedElementIds } : {}),
    };
  });
}

/**
 * The isometric for spool `number` on sheet `sheetNumber`, placed in `cell`,
 * or null when no segment carries the number, nothing in it has a body to
 * draw, or no legal viewport scale will fit the cell.
 */
export function spoolIsoPicture(model: ModelState, number: string, sheetNumber: string, cell: SpoolIsoCell): SpoolIsoPicture | null {
  return spoolIsoPictures(model, [{ spool: number, sheetNumber }], cell)[0] ?? null;
}

/**
 * The same picture for a spool given by its members (`proposeSpools` gives
 * them), for a model where the number is not stored yet.
 */
export function spoolIsoPictureOf(
  model: ModelState,
  spool: SpoolForPicture,
  sheetNumber: string,
  cell: SpoolIsoCell,
): SpoolIsoPicture | null {
  return spoolIsoPictures(model, [{ spool, sheetNumber }], cell)[0] ?? null;
}

function fitPicture(model: ModelState, spool: SpoolForPicture, sheetNumber: string, cell: SpoolIsoCell): Omit<SpoolIsoPicture, "hiddenElementIds"> | null {
  const { number } = spool;
  const memberIds = [...new Set([...spool.segmentIds, ...spool.fittingIds])];
  if (spool.segmentIds.length === 0) return null;
  const box = elementsAabb(model, memberIds, { printedDetail: "fine" });
  if (!box) return null;
  const crop: Aabb3 = {
    min: { x: box.min.x - PAD_MM, y: box.min.y - PAD_MM, z: box.min.z - PAD_MM },
    max: { x: box.max.x + PAD_MM, y: box.max.y + PAD_MM, z: box.max.z + PAD_MM },
  };
  const cropBox: SpoolIsoCropBox = {
    center: { x: Math.round((crop.min.x + crop.max.x) / 2), y: Math.round((crop.min.y + crop.max.y) / 2), z: Math.round((crop.min.z + crop.max.z) / 2) },
    halfSize: { x: Math.round((crop.max.x - crop.min.x) / 2), y: Math.round((crop.max.y - crop.min.y) / 2), z: Math.round((crop.max.z - crop.min.z) / 2) },
    rotationDeg: 0,
  };
  // Use the shared isometric scale fitter (allowCustomScale so long spools never overflow 1:192).
  const scale = fitIsometricScale(cropBox, cell, {
    scales: PICTURE_SCALES,
    widthFill: 0.9,
    heightFill: 0.8,
    allowCustomScale: true,
    maxScale: 100000,
  });
  if (scale === null) return null;

  const org = organizationOf(model);
  let phaseId: string | undefined;
  for (const id of memberIds) {
    const el = model.elements[id];
    if (!el) continue;
    const phase = phaseCreatedOf(org, el);
    const at = org.phaseIndex.get(phase);
    if (at !== undefined && (phaseId === undefined || at > (org.phaseIndex.get(phaseId) ?? -1))) phaseId = phase;
  }

  return {
    name: `Spool ${number} isometric (${sheetNumber.trim()})`.slice(0, 120),
    cropBox,
    scale,
    center: { x: Math.round(cell.x + cell.width / 2), y: Math.round(cell.y + cell.height / 2) },
    memberIds: [...memberIds].sort(),
    ...(phaseId !== undefined ? { phaseId } : {}),
  };
}

// ------------------------------------------------------------------ isometric annotations

export interface SpoolIsoPieceAnnotation {
  readonly pieceMark: string;
  readonly segmentId: string;
  readonly piece: number;
  readonly cutLengthMm: number;
  readonly dimensioned: boolean;
  readonly dimensionItemId?: string;
  readonly noteItemId: string;
}

export interface SpoolIsoFittingAnnotation {
  readonly mark: string;
  readonly fittingId: string;
  readonly noteItemId: string;
}

export interface SpoolIsoAnnotationOptions {
  /** Prefix for created drawing item ids (defaults to `${viewId}-ann`). */
  readonly idPrefix?: string;
  /** Lock the view before adding annotations. Absent: true. */
  readonly lockView?: boolean;
  /** Display units for any inline fallback cut-length label. Absent: the model's unit system. */
  readonly units?: UnitSystem;
}

export interface SpoolIsoAnnotationPlan {
  readonly viewId: string;
  readonly commands: readonly Command[];
  readonly pieces: readonly SpoolIsoPieceAnnotation[];
  readonly fittings: readonly SpoolIsoFittingAnnotation[];
}

interface PaperBox {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

const DIM_TEXT_SIZE_MM = 2.2;
const MARK_TEXT_SIZE_MM = 2.4;
const BOX_PAD_MM = 1.6;
const WINDOW_MARGIN_MM = 2.0;

const r3 = (n: number): number => Math.round(n * 1000) / 1000;

function boxesOverlap(a: PaperBox, b: PaperBox, pad = 0): boolean {
  return !(a.maxX + pad <= b.minX || b.maxX + pad <= a.minX || a.maxY + pad <= b.minY || b.maxY + pad <= a.minY);
}

function insideWindow(box: PaperBox, win: PaperBox): boolean {
  return box.minX >= win.minX && box.maxX <= win.maxX && box.minY >= win.minY && box.maxY <= win.maxY;
}

/** Distance from point `p` to line segment `(a, b)` in 2D paper coordinates. */
function distPointToSeg(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Whether box `box` intersects segment `(a, b)` (conservatively via AABB + midpoint/corner distance). */
function boxHitsSegment(box: PaperBox, a: Vec2, b: Vec2, clearance: number): boolean {
  const segBox: PaperBox = {
    minX: Math.min(a.x, b.x) - clearance,
    minY: Math.min(a.y, b.y) - clearance,
    maxX: Math.max(a.x, b.x) + clearance,
    maxY: Math.max(a.y, b.y) + clearance,
  };
  if (!boxesOverlap(box, segBox)) return false;
  const corners: Vec2[] = [
    { x: box.minX, y: box.minY },
    { x: box.maxX, y: box.minY },
    { x: box.maxX, y: box.maxY },
    { x: box.minX, y: box.maxY },
    { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 },
  ];
  const halfDiag = Math.hypot(box.maxX - box.minX, box.maxY - box.minY) / 2;
  const cx = (box.minX + box.maxX) / 2;
  const cy = (box.minY + box.maxY) / 2;
  if (distPointToSeg({ x: cx, y: cy }, a, b) < Math.min(halfDiag, clearance + 1.5)) return true;
  return corners.some((c) => distPointToSeg(c, a, b) < clearance);
}

/** Rotated text AABB in paper space for an aligned dimension label centered at `mid` along `axis`. */
function dimTextBox(pa: Vec2, pb: Vec2, offsetMm: number, label: string, textSize: number): { readonly box: PaperBox; readonly line: readonly [Vec2, Vec2] } {
  const dx = pb.x - pa.x;
  const dy = pb.y - pa.y;
  const len = Math.hypot(dx, dy) || 1;
  const axis = { x: dx / len, y: dy / len };
  const n = { x: -axis.y, y: axis.x };
  const a2 = { x: pa.x + n.x * offsetMm, y: pa.y + n.y * offsetMm };
  const b2 = { x: pb.x + n.x * offsetMm, y: pb.y + n.y * offsetMm };
  const mid = { x: (a2.x + b2.x) / 2, y: (a2.y + b2.y) / 2 };
  const w = paperTextWidth(label, textSize);
  const h = textSize * 1.15;
  const vertical = Math.abs(axis.x) < 0.3;
  if (!vertical && Math.abs(axis.y) > 0.1) {
    const flip = axis.x < -1e-6 || (Math.abs(axis.x) <= 1e-6 && axis.y < 0);
    const d = flip ? { x: -axis.x, y: -axis.y } : axis;
    const up = { x: d.y, y: -d.x };
    const cx = mid.x + up.x * (1.2 + h * 0.45);
    const cy = mid.y + up.y * (1.2 + h * 0.45);
    const ex = Math.abs(d.x) * (w / 2) + Math.abs(up.x) * (h / 2);
    const ey = Math.abs(d.y) * (w / 2) + Math.abs(up.y) * (h / 2);
    return { box: { minX: cx - ex, minY: cy - ey, maxX: cx + ex, maxY: cy + ey }, line: [a2, b2] };
  }
  if (!vertical) {
    const rise = axis.y !== 0 ? Math.min(Math.abs(a2.y - b2.y), Math.abs(axis.y / axis.x) * w) / 2 : 0;
    const cx = mid.x;
    const cy = mid.y - 1.2 - rise - h / 2;
    return { box: { minX: cx - w / 2, minY: cy - h / 2, maxX: cx + w / 2, maxY: cy + h / 2 }, line: [a2, b2] };
  }
  const side = n.x * (offsetMm >= 0 ? 1 : -1) >= 0 ? 1 : -1;
  const minX = side > 0 ? mid.x + 1.5 : mid.x - 1.5 - w;
  return { box: { minX, minY: mid.y - h / 2, maxX: minX + w, maxY: mid.y + h / 2 }, line: [a2, b2] };
}

function liftPoint(model: ModelState, el: RunSegment | RunFitting, q: Point3): Point3 {
  const z0 = elementFloorMm(model, el);
  return { x: q.x, y: q.y, z: q.z + z0 };
}

function isoDisplayLength(mm: number, units: UnitSystem): string {
  return units === "metric" ? lengthText(mm, units) : `${lengthText(mm, units)}${roundedMark(mm)}`;
}

/**
 * Plan piece marks (`P1`, `P2`, ...), fitting marks (`F1`, `F2`, ...), and
 * true-length 3D cut-length dimensions for a spool's locked orthographic
 * isometric view. Every label and dimension is laid out in the view's exact
 * camera picture plane to avoid collisions with pipes, dimension lines and
 * each other while staying inside the view's crop window.
 */
export function spoolIsoAnnotations(
  model: ModelState,
  viewId: string,
  picture: SpoolIsoPicture,
  takeoff: SpoolTakeoff,
  options: SpoolIsoAnnotationOptions = {},
): SpoolIsoAnnotationPlan {
  const units = options.units ?? unitSystemOf(model);
  const idPrefix = options.idPrefix ?? `${viewId}-ann`;
  const box = normalizeBox(picture.cropBox);
  const camera = cameraLookingFrom(box, "south_west");
  const frame = cameraFrame(camera);
  const winUv = cameraWindow(camera, box);
  const scale = picture.scale;

  // Picture-frame (u right, v up, model mm) <-> paper-relative (x right, y down, paper mm).
  const uvToPaper = (u: number, v: number): Vec2 => ({ x: u / scale, y: -v / scale });
  const paperToUv = (pt: Vec2): Vec2 => ({ x: r3(pt.x * scale), y: r3(-pt.y * scale) });
  const projectPaper = (world: Point3): { readonly uv: Vec2; readonly paper: Vec2 } => {
    const q = frame.project(world);
    return { uv: { x: r3(q.u), y: r3(q.v) }, paper: uvToPaper(q.u, q.v) };
  };

  const paperWin: PaperBox = {
    minX: winUv.min.x / scale + WINDOW_MARGIN_MM,
    minY: -winUv.max.y / scale + WINDOW_MARGIN_MM,
    maxX: winUv.max.x / scale - WINDOW_MARGIN_MM,
    maxY: -winUv.min.y / scale - WINDOW_MARGIN_MM,
  };

  // Gather projected run segments for obstacle avoidance and centroid calculation.
  const runLines: Array<{ readonly line: readonly [Vec2, Vec2]; readonly clearance: number }> = [];
  const samplePts: Vec2[] = [];
  const pieceGeom: Array<{
    readonly piece: SpoolPiece;
    readonly seg: RunSegment;
    readonly p0World: Point3;
    readonly p1World: Point3;
    readonly midWorld: Point3;
    readonly p0: { readonly uv: Vec2; readonly paper: Vec2 };
    readonly p1: { readonly uv: Vec2; readonly paper: Vec2 };
    readonly mid: { readonly uv: Vec2; readonly paper: Vec2 };
    readonly ratio: number;
    readonly halfPaperMm: number;
  }> = [];

  for (const piece of takeoff.pieces) {
    const seg = model.elements[piece.segmentId];
    if (seg?.kind !== "run_segment") continue;
    if (!Number.isFinite(piece.cutLengthMm) || piece.cutLengthMm <= 0) continue;
    const u = segmentAxis(seg);
    const p0World = liftPoint(model, seg, add3(seg.start, scale3(u, piece.startStationMm)));
    const p1World = liftPoint(model, seg, add3(seg.start, scale3(u, piece.endStationMm)));
    const midWorld = liftPoint(model, seg, add3(seg.start, scale3(u, (piece.startStationMm + piece.endStationMm) / 2)));
    const p0 = projectPaper(p0World);
    const p1 = projectPaper(p1World);
    const mid = projectPaper(midWorld);
    const projLenMm = Math.hypot(p1.uv.x - p0.uv.x, p1.uv.y - p0.uv.y);
    const ratio = projLenMm / piece.cutLengthMm;
    const halfPaperMm = Math.max(sizeWidth(seg.size), sizeHeight(seg.size)) / (2 * scale);
    runLines.push({ line: [p0.paper, p1.paper], clearance: Math.max(1.4, halfPaperMm + 1.2) });
    samplePts.push(p0.paper, p1.paper);
    pieceGeom.push({ piece, seg, p0World, p1World, midWorld, p0, p1, mid, ratio, halfPaperMm });
  }

  const centroid: Vec2 = samplePts.length > 0
    ? {
      x: samplePts.reduce((s, q) => s + q.x, 0) / samplePts.length,
      y: samplePts.reduce((s, q) => s + q.y, 0) / samplePts.length,
    }
    : { x: 0, y: 0 };

  const placedBoxes: PaperBox[] = [];
  const placedLines: Array<{ readonly line: readonly [Vec2, Vec2]; readonly clearance: number }> = [...runLines];
  const commands: Command[] = [];
  if (options.lockView !== false) {
    commands.push({ type: "set_view_properties", viewId, props: { locked: true } });
  }

  const pieceResults: SpoolIsoPieceAnnotation[] = [];
  const dimSides = new Map<string, number>();

  // 1. Place cut-length 3D dimensions for every measurable piece.
  for (const g of pieceGeom) {
    const a0 = anchor3dOnElement(model, g.seg.id, g.p0World);
    const a1 = anchor3dOnElement(model, g.seg.id, g.p1World);
    const pieceKey = `${g.piece.segmentId}#${g.piece.piece}`;
    if (!a0 || !a1 || g.ratio < MIN_MEASURABLE_RATIO) continue;

    const dx = g.p1.paper.x - g.p0.paper.x;
    const dy = g.p1.paper.y - g.p0.paper.y;
    const len = Math.hypot(dx, dy) || 1;
    const n = { x: -dy / len, y: dx / len };
    const away = { x: g.mid.paper.x - centroid.x, y: g.mid.paper.y - centroid.y };
    const preferredSign = (away.x * n.x + away.y * n.y) >= 0 ? 1 : -1;
    const label = isoDisplayLength(g.piece.cutLengthMm, units);
    const baseOffset = Math.max(8, Math.ceil(g.halfPaperMm + 4));
    const offsets = [baseOffset, baseOffset + 3, Math.max(6, baseOffset - 2), baseOffset + 6, baseOffset + 9];

    let best: { offsetMm: number; box: PaperBox; line: readonly [Vec2, Vec2]; score: number } | null = null;
    for (const sign of [preferredSign, -preferredSign]) {
      for (const dist of offsets) {
        const offsetMm = sign * dist;
        const cand = dimTextBox(g.p0.paper, g.p1.paper, offsetMm, label, DIM_TEXT_SIZE_MM);
        let score = (sign === preferredSign ? 0 : 12) + Math.abs(dist - baseOffset);
        if (!insideWindow(cand.box, paperWin)) score += 200;
        for (const other of placedBoxes) {
          if (boxesOverlap(cand.box, other, BOX_PAD_MM)) score += 100;
        }
        for (const segLine of placedLines) {
          if (boxHitsSegment(cand.box, segLine.line[0], segLine.line[1], segLine.clearance)) score += 35;
        }
        if (!best || score < best.score) best = { offsetMm, box: cand.box, line: cand.line, score };
      }
    }
    if (!best) continue;
    const dimId = `${idPrefix}-dim-${g.piece.mark}`;
    commands.push({
      type: "add_drawing_item",
      itemId: dimId,
      ownerId: viewId,
      shape: "dimension",
      points: [g.p0.uv, g.p1.uv],
      dim: {
        kind: "aligned",
        offsetMm: best.offsetMm,
        anchors3d: [a0, a1],
        mask: true,
        style: { textSizeMm: DIM_TEXT_SIZE_MM },
      },
    });
    placedBoxes.push(best.box);
    placedLines.push({ line: best.line, clearance: 1.4 });
    dimSides.set(pieceKey, Math.sign(best.offsetMm));
    pieceResults.push({
      pieceMark: g.piece.pieceMark,
      segmentId: g.piece.segmentId,
      piece: g.piece.piece,
      cutLengthMm: g.piece.cutLengthMm,
      dimensioned: true,
      dimensionItemId: dimId,
      noteItemId: `${idPrefix}-p${g.piece.mark}`,
    });
  }

  // Helper to place a compact callout box near `anchorPaper` along preferred directions first.
  const placeCallout = (
    anchorPaper: Vec2,
    text: string,
    preferredDirs: readonly Vec2[],
    minRadiusMm = 9,
  ): { readonly atUv: Vec2; readonly widthMm: number; readonly box: PaperBox } => {
    const textW = paperTextWidth(text, MARK_TEXT_SIZE_MM);
    const widthMm = Math.max(6, Math.ceil((textW + 1.5) * 10) / 10);
    const heightMm = MARK_TEXT_SIZE_MM * 1.35;
    const dirs: Vec2[] = [...preferredDirs];
    for (let k = 0; k < 12; k++) {
      const ang = (k * Math.PI) / 6;
      dirs.push({ x: Math.cos(ang), y: Math.sin(ang) });
    }
    const baseR = Math.max(9, Math.ceil(minRadiusMm));
    const radii = [baseR, baseR + 4, baseR + 8, Math.max(7, baseR - 2), baseR + 13, baseR + 18];
    let best: { box: PaperBox; score: number } | null = null;
    for (let di = 0; di < dirs.length; di++) {
      const raw = dirs[di];
      if (!raw) continue;
      const dl = Math.hypot(raw.x, raw.y);
      if (dl < 1e-6) continue;
      const d = { x: raw.x / dl, y: raw.y / dl };
      for (const radius of radii) {
        const cx = anchorPaper.x + d.x * radius;
        const cy = anchorPaper.y + d.y * radius;
        const cand: PaperBox = {
          minX: cx - widthMm / 2,
          minY: cy - heightMm / 2,
          maxX: cx + widthMm / 2,
          maxY: cy + heightMm / 2,
        };
        let score = (di < preferredDirs.length ? di * 3 : 10 + di * 0.5) + Math.abs(radius - (baseR + 1)) * 0.6;
        if (!insideWindow(cand, paperWin)) score += 250;
        for (const other of placedBoxes) {
          if (boxesOverlap(cand, other, BOX_PAD_MM)) score += 120;
        }
        for (const segLine of placedLines) {
          if (boxHitsSegment(cand, segLine.line[0], segLine.line[1], segLine.clearance)) score += 40;
        }
        if (!best || score < best.score) best = { box: cand, score };
      }
    }
    const chosen = best?.box ?? {
      minX: anchorPaper.x + 6,
      minY: anchorPaper.y - heightMm - 4,
      maxX: anchorPaper.x + 6 + widthMm,
      maxY: anchorPaper.y - 4,
    };
    placedBoxes.push(chosen);
    placedLines.push({ line: [anchorPaper, { x: (chosen.minX + chosen.maxX) / 2, y: (chosen.minY + chosen.maxY) / 2 }], clearance: 1.5 });
    return { atUv: paperToUv({ x: chosen.minX, y: chosen.minY }), widthMm, box: chosen };
  };

  // 2. Place piece marks (`P1`, `P2`, ...), preferring the side opposite each piece's dimension line.
  const finalPieces: SpoolIsoPieceAnnotation[] = [];
  for (const g of pieceGeom) {
    const pieceKey = `${g.piece.segmentId}#${g.piece.piece}`;
    const existing = pieceResults.find((r) => r.segmentId === g.piece.segmentId && r.piece === g.piece.piece);
    const dimSide = dimSides.get(pieceKey);
    const dx = g.p1.paper.x - g.p0.paper.x;
    const dy = g.p1.paper.y - g.p0.paper.y;
    const len = Math.hypot(dx, dy) || 1;
    const n = { x: -dy / len, y: dx / len };
    const preferred: Vec2[] = dimSide !== undefined
      ? [{ x: -dimSide * n.x, y: -dimSide * n.y }, { x: dimSide * n.x, y: dimSide * n.y }]
      : [{ x: n.x, y: n.y }, { x: -n.x, y: -n.y }];
    const text = existing?.dimensioned
      ? g.piece.pieceMark
      : `${g.piece.pieceMark} (${isoDisplayLength(g.piece.cutLengthMm, units)})`;
    const placed = placeCallout(g.mid.paper, text, preferred, g.halfPaperMm + 5);
    const anchor = anchor3dOnElement(model, g.seg.id, g.midWorld) ?? { elementId: g.seg.id, point: { x: 0.5, y: 0.5, z: 0.5 } };
    const noteId = existing?.noteItemId ?? `${idPrefix}-p${g.piece.mark}`;
    commands.push({
      type: "create_text_note",
      itemId: noteId,
      ownerId: viewId,
      at: placed.atUv,
      width: placed.widthMm,
      textSize: MARK_TEXT_SIZE_MM,
      mask: true,
      paragraphs: [{ runs: [{ text, bold: true }] }],
      leaders: [{ to: g.mid.uv, anchor, arrow: "dot" }],
    });
    finalPieces.push({
      pieceMark: g.piece.pieceMark,
      segmentId: g.piece.segmentId,
      piece: g.piece.piece,
      cutLengthMm: g.piece.cutLengthMm,
      dimensioned: existing?.dimensioned ?? false,
      ...(existing?.dimensionItemId ? { dimensionItemId: existing.dimensionItemId } : {}),
      noteItemId: noteId,
    });
  }

  // 3. Place fitting marks (`F1`, `F2`, ...), preferring outward from the spool centroid.
  const finalFittings: SpoolIsoFittingAnnotation[] = [];
  for (const fit of takeoff.fittings) {
    const el = model.elements[fit.id];
    if (el?.kind !== "run_fitting") continue;
    const world = liftPoint(model, el, el.position);
    const proj = projectPaper(world);
    const away = { x: proj.paper.x - centroid.x, y: proj.paper.y - centroid.y };
    const preferred: Vec2[] = Math.hypot(away.x, away.y) > 1e-3
      ? [away, { x: away.x, y: -Math.abs(away.y) - 1 }]
      : [{ x: 0, y: -1 }, { x: 1, y: -1 }];
    const fitHalfMm = el.ports.reduce((m, p) => Math.max(m, sizeWidth(p.size), sizeHeight(p.size)), 0) / (2 * scale);
    const placed = placeCallout(proj.paper, fit.mark, preferred, fitHalfMm + 5);
    const noteId = `${idPrefix}-${fit.mark.toLowerCase()}`;
    commands.push({
      type: "create_text_note",
      itemId: noteId,
      ownerId: viewId,
      at: placed.atUv,
      width: placed.widthMm,
      textSize: MARK_TEXT_SIZE_MM,
      mask: true,
      paragraphs: [{ runs: [{ text: fit.mark, bold: true }] }],
      leaders: [{ to: proj.uv, anchor: { elementId: el.id, point: { x: 0.5, y: 0.5, z: 0.5 } }, arrow: "dot" }],
    });
    finalFittings.push({ mark: fit.mark, fittingId: fit.id, noteItemId: noteId });
  }

  return { viewId, commands, pieces: finalPieces, fittings: finalFittings };
}

// ------------------------------------------------------------------ spool -> install sequence reuse (#2288 / #2293)

export interface SpoolInstallSequenceInput {
  /** Assembly name printed on the install sheet (e.g. "Chilled Water Mains"). */
  readonly assembly: string;
  /** Ordered spool numbers to install, one step per spool (1 to 8 spools). */
  readonly spools: readonly string[];
  /** Optional per-spool inspection checkpoints (#2286), keyed by spool number. */
  readonly checkpoints?: Readonly<Record<string, InstallStepCheckpointInput>>;
  /** Optional YYYY-MM-DD cutoff date for reading live checkpoint inspection status. */
  readonly on?: string;
}

/**
 * Convert an ordered list of prefabricated spools (#2293) into an
 * `InstallSequenceInput` (#2288) — one step per spool, carrying that spool's
 * live pipe segments and fittings plus a plain-word joint summary note — so
 * spool erection sheets reuse the shared install-sequence block and staged
 * greyed/hatched step pictures without duplicating layout logic.
 * Throws a `RangeError` if a spool is unknown or the list is empty/duplicate.
 */
export function spoolInstallSequence(
  model: Pick<ModelState, "elements" | "settings">,
  spec: SpoolInstallSequenceInput,
): InstallSequenceInput {
  const assembly = spec.assembly.trim();
  if (assembly === "") throw new RangeError("name the assembly (assembly)");
  if (!isReadonlyArray(spec.spools) || spec.spools.length === 0) throw new RangeError("list at least one spool number (spools)");
  const spools: string[] = spec.spools.map((s) => s.trim());
  if (spools.some((s) => s === "")) throw new RangeError("each spool number must be non-empty");
  if (new Set(spools).size !== spools.length) throw new RangeError("a spool is listed twice");

  const units = unitSystemOf(model);
  const allMembers: string[] = [];
  const memberSet = new Set<string>();
  const steps = spools.map((number) => {
    const { segments, fittings } = spoolMembers(model.elements, number);
    if (segments.length === 0) throw new RangeError(`no segment carries spool number ${number}`);
    const ids = [...segments.map((s) => s.id), ...fittings.map((f) => f.id)];
    for (const id of ids) {
      if (!memberSet.has(id)) {
        memberSet.add(id);
        allMembers.push(id);
      }
    }
    const takeoff = spoolTakeoff(model.elements, number, { units });
    const note = `${takeoff.pieces.length} cut piece${takeoff.pieces.length === 1 ? "" : "s"}, ${takeoff.fittings.length} fitting${takeoff.fittings.length === 1 ? "" : "s"}; ${takeoff.joints.shop} shop joint${takeoff.joints.shop === 1 ? "" : "s"}, ${takeoff.joints.field} field joint${takeoff.joints.field === 1 ? "" : "s"}.`;
    const checkpoint = spec.checkpoints?.[number];
    return {
      title: `Install spool ${number}`,
      elements: ids,
      note,
      ...(checkpoint !== undefined ? { checkpoint } : {}),
    };
  });

  return {
    assembly,
    members: allMembers,
    steps,
    ...(spec.on !== undefined ? { on: spec.on } : {}),
  };
}
