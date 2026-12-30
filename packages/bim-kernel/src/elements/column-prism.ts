// SPDX-License-Identifier: Apache-2.0
import { fineLengthText, type UnitSystem } from "../display-units";
import { round, tiltedZ, type Tilt } from "../geometry";
import { signedPolygonArea } from "../drawing/polygon-clip";
import { columnVerticalSpan, type ColumnSpan } from "../placement/top-tie";
import { COLUMN_NOTCH_SIDES, type BimElement, type Column, type ColumnHeadCut, type ColumnNotchSide, type Vec2 } from "../types";

/**
 * Shared solid blocks for a rectangular upright column, including explicit
 * top-end bevels and shoulder notches (`Column.headCut`). Coordination contact
 * checks, 2D/3D vector drawings, the interactive 3D viewer, mesh export,
 * IFC export and quantity takeoff all read these blocks so they never disagree.
 */

export type ColumnPrismRole = "head" | "cheek" | "notch_seat";

export interface ColumnPrismBlock {
  readonly outline: readonly Vec2[];
  readonly z0: number;
  readonly z1: number;
  readonly tilt0?: Tilt;
  readonly tilt1?: Tilt;
  readonly role: ColumnPrismRole;
}

/** Maximum allowed slope magnitude (rise/run, ~76°) for a column head bevel or sloped notch seat. */
export const COLUMN_HEAD_CUT_MAX_SLOPE = 4;
/** Minimum remaining vertical height at every corner of a cut column, mm. */
export const COLUMN_HEAD_MIN_HEIGHT_MM = 1;
/** Minimum remaining cheek width when cutting a shoulder notch, mm. */
export const COLUMN_NOTCH_MIN_REMAINING_MM = 1;

const SLOPE_EPS = 1e-9;

function roundSlope(v: number): number {
  const r = Math.round(v * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

/** Canonical rounded form of a column head cut for storage. */
export function roundColumnHeadCut(cut: ColumnHeadCut): ColumnHeadCut {
  if (cut.kind === "bevel") {
    const offsetMm = cut.offsetMm !== undefined ? round(cut.offsetMm) : undefined;
    return {
      kind: "bevel",
      ...(offsetMm !== undefined && offsetMm !== 0 ? { offsetMm } : {}),
      riseX: roundSlope(cut.riseX),
      riseY: roundSlope(cut.riseY),
    };
  }
  const seatRiseX = cut.seatRiseX !== undefined ? roundSlope(cut.seatRiseX) : undefined;
  const seatRiseY = cut.seatRiseY !== undefined ? roundSlope(cut.seatRiseY) : undefined;
  return {
    kind: "notch",
    side: cut.side,
    widthMm: round(cut.widthMm),
    depthMm: round(cut.depthMm),
    ...(seatRiseX !== undefined && seatRiseX !== 0 ? { seatRiseX } : {}),
    ...(seatRiseY !== undefined && seatRiseY !== 0 ? { seatRiseY } : {}),
  };
}

/** Runtime type check for a stored `ColumnHeadCut` (tolerant of corrupted records). */
export function isColumnHeadCut(raw: unknown): raw is ColumnHeadCut {
  if (!raw || typeof raw !== "object" || !("kind" in raw)) return false;
  const kind = (raw as { readonly kind?: unknown }).kind;
  if (kind === "bevel") {
    const b = raw as { readonly offsetMm?: unknown; readonly riseX?: unknown; readonly riseY?: unknown };
    return (
      (b.offsetMm === undefined || (typeof b.offsetMm === "number" && Number.isFinite(b.offsetMm))) &&
      typeof b.riseX === "number" && Number.isFinite(b.riseX) &&
      typeof b.riseY === "number" && Number.isFinite(b.riseY)
    );
  }
  if (kind === "notch") {
    const n = raw as { readonly side?: unknown; readonly widthMm?: unknown; readonly depthMm?: unknown; readonly seatRiseX?: unknown; readonly seatRiseY?: unknown };
    return (
      typeof n.side === "string" && (COLUMN_NOTCH_SIDES as readonly string[]).includes(n.side) &&
      typeof n.widthMm === "number" && Number.isFinite(n.widthMm) &&
      typeof n.depthMm === "number" && Number.isFinite(n.depthMm) &&
      (n.seatRiseX === undefined || (typeof n.seatRiseX === "number" && Number.isFinite(n.seatRiseX))) &&
      (n.seatRiseY === undefined || (typeof n.seatRiseY === "number" && Number.isFinite(n.seatRiseY)))
    );
  }
  return false;
}

function localRect(x0: number, x1: number, y0: number, y1: number): readonly Vec2[] {
  return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
}

function notchRectsLocal(
  hx: number,
  hy: number,
  side: ColumnNotchSide,
  widthMm: number,
): { readonly cheek: readonly Vec2[]; readonly seat: readonly Vec2[]; readonly seatCenter: Vec2 } {
  switch (side) {
    case "x+": {
      const split = hx - widthMm;
      return { cheek: localRect(-hx, split, -hy, hy), seat: localRect(split, hx, -hy, hy), seatCenter: { x: (split + hx) / 2, y: 0 } };
    }
    case "x-": {
      const split = -hx + widthMm;
      return { cheek: localRect(split, hx, -hy, hy), seat: localRect(-hx, split, -hy, hy), seatCenter: { x: (-hx + split) / 2, y: 0 } };
    }
    case "y+": {
      const split = hy - widthMm;
      return { cheek: localRect(-hx, hx, -hy, split), seat: localRect(-hx, hx, split, hy), seatCenter: { x: 0, y: (split + hy) / 2 } };
    }
    case "y-": {
      const split = -hy + widthMm;
      return { cheek: localRect(-hx, hx, split, hy), seat: localRect(-hx, hx, -hy, split), seatCenter: { x: 0, y: (-hy + split) / 2 } };
    }
  }
}

/**
 * Build upright blocks for a rectangular column in an arbitrary plan frame
 * (either local around (0, 0) with `rotationDeg = 0` for IFC export, or world
 * around `el.position` with `el.placement.rotationDeg`). Returns null if `cut`
 * produces a degenerate block.
 */
function buildBlocks(
  size: Vec2,
  origin: Vec2,
  rotationDeg: number,
  baseZMm: number,
  topZMm: number,
  cut: ColumnHeadCut | undefined,
): readonly ColumnPrismBlock[] | null {
  const hx = size.x / 2;
  const hy = size.y / 2;
  if (!(hx > 0) || !(hy > 0) || !(topZMm > baseZMm)) return null;
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const toFrame = (p: Vec2): Vec2 => ({ x: origin.x + p.x * cos - p.y * sin, y: origin.y + p.x * sin + p.y * cos });
  const toRise = (rx: number, ry: number): Vec2 => ({ x: rx * cos - ry * sin, y: rx * sin + ry * cos });
  const fullOutline = localRect(-hx, hx, -hy, hy).map(toFrame);

  if (!cut) {
    return [{ outline: fullOutline, z0: baseZMm, z1: topZMm, role: "head" }];
  }

  if (cut.kind === "bevel") {
    const offset = cut.offsetMm ?? 0;
    const z1 = topZMm + offset;
    const hasSlope = Math.abs(cut.riseX) > SLOPE_EPS || Math.abs(cut.riseY) > SLOPE_EPS;
    const tilt1: Tilt | undefined = hasSlope ? { at: origin, rise: toRise(cut.riseX, cut.riseY) } : undefined;
    for (const corner of fullOutline) {
      if (tiltedZ(z1, tilt1, corner) - baseZMm < COLUMN_HEAD_MIN_HEIGHT_MM - 1e-6) return null;
    }
    return [{ outline: fullOutline, z0: baseZMm, z1, ...(tilt1 ? { tilt1 } : {}), role: "head" }];
  }

  const axisDim = cut.side === "x+" || cut.side === "x-" ? size.x : size.y;
  if (!(cut.widthMm > 0) || cut.widthMm > axisDim - COLUMN_NOTCH_MIN_REMAINING_MM + 1e-6) return null;
  if (!(cut.depthMm > 0)) return null;

  const { cheek, seat, seatCenter } = notchRectsLocal(hx, hy, cut.side, cut.widthMm);
  const cheekOutline = cheek.map(toFrame);
  const seatOutline = seat.map(toFrame);
  const seatOrigin = toFrame(seatCenter);
  const seatZ1 = topZMm - cut.depthMm;
  const rx = cut.seatRiseX ?? 0;
  const ry = cut.seatRiseY ?? 0;
  const hasSlope = Math.abs(rx) > SLOPE_EPS || Math.abs(ry) > SLOPE_EPS;
  const seatTilt: Tilt | undefined = hasSlope ? { at: seatOrigin, rise: toRise(rx, ry) } : undefined;
  for (const corner of seatOutline) {
    if (tiltedZ(seatZ1, seatTilt, corner) - baseZMm < COLUMN_HEAD_MIN_HEIGHT_MM - 1e-6) return null;
  }
  return [
    { outline: cheekOutline, z0: baseZMm, z1: topZMm, role: "cheek" },
    { outline: seatOutline, z0: baseZMm, z1: seatZ1, ...(seatTilt ? { tilt1: seatTilt } : {}), role: "notch_seat" },
  ];
}

/** Validate an explicit `ColumnHeadCut` against the column's dimensions and vertical span. Returns null when valid. */
export function validateColumnHeadCut(el: Column, span: ColumnSpan, cut: ColumnHeadCut, units: UnitSystem = "metric"): string | null {
  const len = (v: number) => fineLengthText(v, units);
  if (!(el.size.x > 0) || !(el.size.y > 0)) return `Column ${el.id} has no valid plan section dimensions.`;
  if (!(span.heightMm > COLUMN_HEAD_MIN_HEIGHT_MM)) return `Column ${el.id} has no positive height to cut.`;
  if (cut.kind === "bevel") {
    if (!Number.isFinite(cut.riseX) || !Number.isFinite(cut.riseY) || (cut.offsetMm !== undefined && !Number.isFinite(cut.offsetMm))) {
      return "Bevel offset and slopes must be finite numbers.";
    }
    const slope = Math.hypot(cut.riseX, cut.riseY);
    if (slope > COLUMN_HEAD_CUT_MAX_SLOPE + 1e-9) {
      return `Bevel slope (${slope.toFixed(2)}) exceeds the maximum supported rise/run of ${COLUMN_HEAD_CUT_MAX_SLOPE}.`;
    }
    const blocks = buildBlocks(el.size, { x: 0, y: 0 }, 0, span.baseZMm, span.topZMm, cut);
    if (!blocks) return `The bevel cut lowers at least one corner of column ${el.id} to or below its base.`;
    return null;
  }
  if (!(COLUMN_NOTCH_SIDES as readonly string[]).includes(cut.side)) {
    return `Notch side must be one of ${COLUMN_NOTCH_SIDES.join(", ")}.`;
  }
  if (!Number.isFinite(cut.widthMm) || cut.widthMm <= 0) return "Notch width must be positive.";
  if (!Number.isFinite(cut.depthMm) || cut.depthMm <= 0) return "Notch depth must be positive.";
  const axisDim = cut.side === "x+" || cut.side === "x-" ? el.size.x : el.size.y;
  if (cut.widthMm > axisDim - COLUMN_NOTCH_MIN_REMAINING_MM + 1e-6) {
    return `Notch width (${len(cut.widthMm)}) must leave at least ${len(COLUMN_NOTCH_MIN_REMAINING_MM)} of the ${len(axisDim)} section.`;
  }
  const rx = cut.seatRiseX ?? 0;
  const ry = cut.seatRiseY ?? 0;
  if (!Number.isFinite(rx) || !Number.isFinite(ry)) return "Notch seat slopes must be finite numbers.";
  const slope = Math.hypot(rx, ry);
  if (slope > COLUMN_HEAD_CUT_MAX_SLOPE + 1e-9) {
    return `Notch seat slope (${slope.toFixed(2)}) exceeds the maximum supported rise/run of ${COLUMN_HEAD_CUT_MAX_SLOPE}.`;
  }
  const blocks = buildBlocks(el.size, { x: 0, y: 0 }, 0, span.baseZMm, span.topZMm, cut);
  if (!blocks) return `The notch depth cuts column ${el.id} down to or below its base.`;
  return null;
}

/**
 * World-frame upright blocks for a rectangular column, applying `el.headCut`
 * when valid. If a stored `headCut` no longer fits (e.g. after resizing), falls
 * back to the uncut rectangular prism rather than emitting invalid geometry.
 */
export function columnSolidBlocks(
  elements: Readonly<Record<string, BimElement>>,
  el: Column,
  floorMm: number,
  defaultHeightMm = 10 * 304.8,
  overrideHeightMm?: number,
): readonly ColumnPrismBlock[] {
  const span = columnVerticalSpan(elements, el, floorMm, defaultHeightMm);
  const topZMm = overrideHeightMm !== undefined ? span.baseZMm + overrideHeightMm : span.topZMm;
  const rotDeg = el.placement?.kind === "point" && el.placement.rotationDeg ? el.placement.rotationDeg : 0;
  const cut = isColumnHeadCut(el.headCut) ? el.headCut : undefined;
  const blocks = cut ? buildBlocks(el.size, el.position, rotDeg, span.baseZMm, topZMm, cut) : null;
  if (blocks) return blocks;
  return buildBlocks(el.size, el.position, rotDeg, span.baseZMm, topZMm, undefined) ?? [];
}

/** Column-local blocks around (0, 0) from z = 0 to `heightMm` (for IFC export). */
export function columnLocalBlocks(el: Column, heightMm: number): readonly ColumnPrismBlock[] {
  const cut = isColumnHeadCut(el.headCut) ? el.headCut : undefined;
  const blocks = cut ? buildBlocks(el.size, { x: 0, y: 0 }, 0, 0, heightMm, cut) : null;
  if (blocks) return blocks;
  return buildBlocks(el.size, { x: 0, y: 0 }, 0, 0, heightMm, undefined) ?? [];
}

/**
 * Exact volume in mm³ of upright prism blocks with planar tilted caps.
 * Since `z1(x, y) - z0(x, y)` is affine on each polygon, its integral equals
 * `area * (z1(centroid) - z0(centroid))`.
 */
export function columnBlocksVolumeMm3(blocks: readonly ColumnPrismBlock[]): number {
  let total = 0;
  for (const b of blocks) {
    const n = b.outline.length;
    if (n < 3) continue;
    const area = Math.abs(signedPolygonArea(b.outline));
    if (!(area > 0)) continue;
    let cx = 0;
    let cy = 0;
    for (const p of b.outline) {
      cx += p.x;
      cy += p.y;
    }
    const centroid: Vec2 = { x: cx / n, y: cy / n };
    const h = tiltedZ(b.z1, b.tilt1, centroid) - tiltedZ(b.z0, b.tilt0, centroid);
    if (h > 0) total += area * h;
  }
  return total;
}

/** Local-frame axis unit vectors for a column at `rotationDeg` (world frame). */
export function columnLocalAxes(el: Column): { readonly u: Vec2; readonly v: Vec2 } {
  const rad = el.placement?.kind === "point" && el.placement.rotationDeg ? (el.placement.rotationDeg * Math.PI) / 180 : 0;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return { u: { x: cos, y: sin }, v: { x: -sin, y: cos } };
}
