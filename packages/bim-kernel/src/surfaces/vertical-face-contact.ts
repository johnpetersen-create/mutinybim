// SPDX-License-Identifier: Apache-2.0
import { qty, type Quantity } from "@permitzip/bim-units";
import { fineLengthText, unitSystemOf } from "../display-units";
import { clipPolygonToConvex, pointInPolygon, signedPolygonArea } from "../drawing/polygon-clip";
import { planeOf } from "../drawing/projection";
import { elementSolid } from "../drawing/solids";
import { columnLocalAxes, columnSolidBlocks, isColumnHeadCut, roundColumnHeadCut, validateColumnHeadCut } from "../elements/column-prism";
import { levelCandidates } from "../fields/providers/level-room";
import { tiltedZ } from "../geometry";
import { areaRingsProblem } from "../placement/area-holes";
import { areaConvexPieces, isConvexRing } from "../placement/area-pieces";
import { inspectPlanRings } from "../placement/plan-rings";
import { resolvedColumnSpan } from "../placement/top-tie";
import type { RunPoint } from "../routing/types";
import type { BimElement, Column, ColumnHeadCut, ColumnNotchSide, ModelState, Vec2 } from "../types";
import { elementLevel, surfaceFaceRow } from "./faces";
import { slabMaterialProblem } from "./floor-junction-clearance";

export type LowerContactFace = "head" | "notch_seat" | "top";

export interface VerticalFaceContactOptions {
  /** Which lower face participates in contact. Defaults to "head" (all exposed top faces of `lower`). */
  readonly lowerFace?: LowerContactFace;
}

export interface FaceContactWitness {
  readonly point: Vec2;
  readonly elevation: Quantity<"length">;
  /** Underside minus head elevation. Positive is an air gap. */
  readonly distance: Quantity<"length">;
}

export interface VerticalFaceContact {
  readonly coverage: "full" | "partial" | "none";
  readonly uncoveredPoint: Pick<FaceContactWitness, "point" | "elevation"> | null;
  readonly low: FaceContactWitness | null;
  readonly high: FaceContactWitness | null;
  /** Overlapping plan contact area in mm². */
  readonly contactAreaMm2: number;
  /** Participating lower face area in mm². */
  readonly lowerAreaMm2: number;
  /** Contact area divided by participating lower face area, clamped to [0, 1]. */
  readonly coverageRatio: number;
}

type Polygon = readonly Vec2[];
interface Patch {
  readonly outline: Polygon;
  elevation(p: Vec2): number | undefined;
}

const AREA_EPS = 1e-5; // mm², numerical noise only. The vertical tolerance never grows a footprint.
const COORD_EPS = 1e-3; // mm, the precision model coordinates are stored at (`round` in ../geometry).
// The two members are stored separately. Rounding moves each up to COORD_EPS/√2
// off a shared line, so edges drawn on that line can lie √2 × COORD_EPS apart.
const ROUNDING_EPS = 2 * COORD_EPS;
function signedArea(poly: Polygon): number {
  const origin = poly[0];
  return origin ? signedPolygonArea(poly.map(p => ({ x: p.x - origin.x, y: p.y - origin.y }))) : 0;
}
const area = (poly: Polygon) => Math.abs(signedArea(poly));

/** Keep short edges and concavities. A display tolerance could erase a narrow gap. */
function pieces(poly: Polygon, holes: readonly Polygon[] = []): Polygon[] | null {
  const signed = signedArea(poly);
  if (!holes.length && Math.abs(signed) > AREA_EPS && isConvexRing(poly)) {
    return [signed < 0 ? [...poly].reverse() : poly];
  }
  const parts = areaConvexPieces(poly, holes);
  const a = Math.abs(signed) - holes.reduce((sum, hole) => sum + area(hole), 0);
  return a > AREA_EPS && Math.abs(parts.reduce((sum, p) => sum + area(p), 0) - a) <= AREA_EPS ? parts : null;
}

function plane(ring: readonly RunPoint[]): Patch | null {
  const eq = planeOf(ring.map(p => ({ u: p.x, v: p.y, near: p.z })));
  if (!eq) return null;
  const elevation = ({ x, y }: Vec2) => eq.a * x + eq.b * y + eq.c;
  if (ring.some(p => !(Math.abs(elevation(p) - p.z) <= 1e-6))) return null;
  return { outline: ring, elevation };
}

/**
 * True when `cover` lies over all of `face` and is nowhere behind it, seen from
 * below for undersides (`r0`) and from above for heads (`r1`). Of two faces at
 * the same height the earlier one stays.
 */
function hides(cover: Patch, face: Patch, side: "r0" | "r1", coverFirst: boolean): boolean {
  const common = clipPolygonToConvex(face.outline, cover.outline);
  if (area(common) < area(face.outline) - AREA_EPS) return false;
  let beyond = false;
  for (const p of common) {
    const a = cover.elevation(p), b = face.elevation(p);
    if (a === undefined || b === undefined) return false;
    const out = side === "r0" ? b - a : a - b;
    if (out < -1e-6) return false;
    if (out > 1e-6) beyond = true;
  }
  return beyond || coverFirst;
}

/** Use the same prisms as section drawings, including rotated, built-up and notched heads. */
function caps(model: ModelState, el: BimElement, side: "r0" | "r1", lowerFace?: LowerContactFace): Patch[] | null {
  const level = elementLevel(model.elements, el);
  if (!level) return null;
  // The drawing prisms centre a straight beam on its chord and a vertical
  // column on its base. Those approximations cannot prove face contact.
  if (el.kind === "beam" || el.kind === "column") {
    const p = el.placement;
    if (p?.kind === "line") {
      if (p.lateral !== "center" || (p.rollDeg ?? 0) % 360 !== 0) return null;
      if (el.kind === "column" && (p.start.x !== p.end.x || p.start.y !== p.end.y)) return null;
    } else if (p && (el.kind === "beam" || p.kind !== "point")) return null;
  }
  if (side === "r1" && lowerFace === "notch_seat") {
    if (el.kind !== "column" || !isColumnHeadCut(el.headCut) || el.headCut.kind !== "notch") return null;
    const span = resolvedColumnSpan(model.elements, el, level.elevationMm);
    if (!span) return null;
    const seatBlock = columnSolidBlocks(model.elements, el, level.elevationMm).find((b) => b.role === "notch_seat");
    if (!seatBlock) return null;
    const ring = seatBlock.outline.map((q) => ({ x: q.x, y: q.y, z: tiltedZ(seatBlock.z1, seatBlock.tilt1, q) }));
    const face = plane(ring);
    if (!face) return null;
    const polygons = pieces(face.outline);
    return polygons ? polygons.map((outline) => ({ outline, elevation: face.elevation })) : null;
  }
  const solid = elementSolid(model, el, level.elevationMm, "check");
  if (!solid?.pieces.length || solid.mesh || solid.centerline) return null;
  const faces: Patch[] = [];
  for (const piece of solid.pieces) {
    const face = plane(piece[side]);
    if (!face || piece.smooth || piece.r0.some((p, i) => {
      const q = piece.r1[i];
      return !q || p.x !== q.x || p.y !== q.y || !(q.z > p.z);
    })) return null;
    const polygons = pieces(face.outline);
    if (!polygons) return null;
    for (const outline of polygons) faces.push({ outline, elevation: face.elevation });
  }
  // A stacked section shows one face per plan point: its lowest from below, its highest from above.
  const result = faces.filter((face, i) => !faces.some((cover, j) => j !== i && hides(cover, face, side, j < i)));
  // Parts that overlap without one covering the other do not define a single exposed face by projection.
  if (result.some((face, i) => result.some((other, j) => j < i && area(clipPolygonToConvex(face.outline, other.outline)) > AREA_EPS))) return null;
  return result;
}

/** A legacy partition can name a storey or carry its ID. The display lookup
 * returns one match. A measurement needs every competing level, including
 * for dependency tracking when a second matching level is added. */
export function legacyFaceLevels(elements: ModelState["elements"], el: BimElement) {
  if ((el.kind !== "beam" && el.kind !== "slab") || el.placement) return undefined;
  return levelCandidates(elements, el.partition?.level ?? "");
}

function underside(model: ModelState, el: BimElement): Patch[] | null {
  const levels = legacyFaceLevels(model.elements, el);
  if (levels && (levels.length !== 1 || elementLevel(model.elements, el)?.id !== levels[0]?.id)) return null;
  const row = surfaceFaceRow(el.kind);
  if (!row) return caps(model, el, "r0");
  const footprint = row.footprint(el, model.elements);
  if (!footprint) return null;
  const elevation = (p: Vec2) => row.faceAt(el, model.elements, p)?.underside;
  if (el.kind === "slab") {
    if (!Number.isFinite(el.thickness) || el.thickness <= 0) return null;
    const p = el.placement;
    if (p && (p.kind !== "area" || p.slope || (p.offsetMm ?? 0) !== 0 || (p.vertical ?? "top") !== "top")) return null;
    if (slabMaterialProblem(model.elements, el)) return null;
    return pieces(footprint, p?.holes)?.map(outline => ({ outline, elevation })) ?? null;
  }
  if (areaRingsProblem(footprint)) return null;
  // An add-on's area can have openings drawn in it (a roof). Nothing rests against an opening.
  const domain = pieces(footprint, inspectPlanRings(el)?.holes);
  if (!domain) return null;
  const facets = row.planarFacets?.(el, model.elements, true);
  if (!facets?.length) return null;
  if (facets.length === 1 && facets[0] === footprint) return domain.map(outline => ({ outline, elevation }));
  // Facets may extend past the actual material. Clip to the authored footprint first.
  const result: Patch[] = [];
  for (const facet of facets) {
    const polygons = pieces(facet);
    if (!polygons) return null;
    for (const part of domain) for (const polygon of polygons) {
      const outline = clipPolygonToConvex(part, polygon);
      if (area(outline) > AREA_EPS) result.push({ outline, elevation });
    }
  }
  const total = result.reduce((sum, patch) => sum + area(patch.outline), 0);
  return Math.abs(total - domain.reduce((sum, part) => sum + area(part), 0)) <= AREA_EPS ? result : null;
}

/**
 * All corners can be supported even with a hole or notch inside the head.
 * The clipped patches have disjoint interiors. Sweeping through their edges
 * and the head toggles uncovered material at each crossing. Shared edges
 * toggle twice. Sample between vertex heights so the line misses vertices.
 */
function interiorGap(head: Polygon, covered: readonly Polygon[]): Vec2 | undefined {
  const rings = [head, ...covered];
  const ys = [...new Set(rings.flatMap(ring => ring.map(p => p.y)))].sort((a, b) => a - b);
  for (let i = 1; i < ys.length; i++) {
    const below = ys[i - 1], above = ys[i];
    if (below === undefined || above === undefined) continue;
    const y = (below + above) / 2;
    const xs: number[] = [];
    for (const ring of rings) for (let j = 0; j < ring.length; j++) {
      const a = ring[j], b = ring[(j + 1) % ring.length];
      if (a === undefined || b === undefined) throw new Error("A wall face outline is missing a corner.");
      if ((a.y > y) !== (b.y > y)) xs.push(a.x + (b.x - a.x) * ((y - a.y) / (b.y - a.y)));
    }
    xs.sort((a, b) => a - b);
    for (let j = 1; j < xs.length; j += 2) {
      const left = xs[j - 1], right = xs[j];
      if (left === undefined || right === undefined || right - left <= COORD_EPS) continue;
      const p = { x: (left + right) / 2, y };
      if (!covered.some(ring => pointInPolygon(p, ring, COORD_EPS))) return p;
    }
  }
  return undefined;
}

/**
 * Compare a named top face with the underside above it. The caller resolves the
 * members and rules out unresolved cuts. No area in common means no height to
 * compare. On each clipped patch the difference is affine, so the extreme
 * values occur at vertices, including intersections with internal ridges.
 */
export function measureVerticalFaceContact(
  model: ModelState,
  lower: BimElement,
  upper: BimElement,
  options?: VerticalFaceContactOptions,
): VerticalFaceContact | null {
  const heads = caps(model, lower, "r1", options?.lowerFace);
  const faces = underside(model, upper);
  if (!heads || !faces) return null;
  let low: FaceContactWitness | null = null, high: FaceContactWitness | null = null;
  let uncoveredPoint: VerticalFaceContact["uncoveredPoint"] = null;
  let full = true;
  let totalLowerArea = 0;
  let totalContactArea = 0;
  for (const head of heads) {
    const headArea = area(head.outline);
    totalLowerArea += headArea;
    const witnesses: FaceContactWitness[] = [];
    const patches: Polygon[] = [];
    let covered = 0;
    for (const face of faces) {
      const common = clipPolygonToConvex(head.outline, face.outline);
      const a = area(common);
      if (a <= AREA_EPS) continue;
      patches.push(common);
      covered += a;
      for (const point of common) {
        const top = head.elevation(point), bottom = face.elevation(point);
        if (top === undefined || bottom === undefined || !Number.isFinite(bottom - top)) return null;
        witnesses.push({ point: { x: point.x, y: point.y }, elevation: qty("length", top, "mm"), distance: qty("length", bottom - top, "mm") });
      }
    }
    totalContactArea += Math.min(headArea, covered);
    let missing = headArea - covered;
    if (missing < -AREA_EPS) return null;
    // Ignore rounding only along the boundary. A small triangle at a corner
    // can reach far inside the head despite having less area than a thin strip.
    // Keep the original intersection vertices for all height measurements.
    if (covered > AREA_EPS && missing > AREA_EPS) {
      const inner = clipPolygonToConvex(head.outline, head.outline, ROUNDING_EPS);
      const innerArea = area(inner);
      if (innerArea > AREA_EPS) {
        covered = faces.reduce((sum, face) => sum + area(clipPolygonToConvex(inner, face.outline)), 0);
        missing = innerArea - covered;
      }
    }
    // Edges that only touch share no face: there is no height to compare.
    if (covered > AREA_EPS) for (const w of witnesses) {
      if (!low || w.distance < low.distance) low = w;
      if (!high || w.distance > high.distance) high = w;
    }
    if (missing > AREA_EPS) {
      full = false;
      if (!uncoveredPoint) {
        const point = head.outline.find(p => !faces.some(face => pointInPolygon(p, face.outline, ROUNDING_EPS)))
          ?? interiorGap(head.outline, patches);
        if (point) {
          const top = head.elevation(point);
          if (top === undefined || !Number.isFinite(top)) return null;
          uncoveredPoint = { point: { x: point.x, y: point.y }, elevation: qty("length", top, "mm") };
        }
      }
    }
  }
  const coverageRatio = totalLowerArea > AREA_EPS ? Math.min(1, totalContactArea / totalLowerArea) : 0;
  return {
    coverage: !low ? "none" : full ? "full" : "partial",
    uncoveredPoint,
    low,
    high,
    contactAreaMm2: totalContactArea,
    lowerAreaMm2: totalLowerArea,
    coverageRatio,
  };
}

export interface PlanColumnHeadCutOptions {
  /** Desired vertical clearance between cut face and target underside, mm. Defaults to 0 (flush bearing). */
  readonly clearanceMm?: number;
  /** When provided, plans a rectangular shoulder notch instead of a full-head bevel. */
  readonly notch?: {
    readonly side: ColumnNotchSide;
    readonly widthMm: number;
    /** Explicit step-down from nominal column top, mm. When omitted, derived from the target underside at the seat centre. */
    readonly depthMm?: number;
    /** When true, bevels the notch seat to match a sloped target underside. Defaults to false (level seat). */
    readonly slopeSeat?: boolean;
  };
}

export interface PlannedColumnCorner {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export type PlanColumnHeadCutResult =
  | {
      readonly ok: true;
      readonly headCut: ColumnHeadCut;
      readonly before: VerticalFaceContact | null;
      readonly after: VerticalFaceContact | null;
      readonly cornerHeightsMm: readonly PlannedColumnCorner[];
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

/**
 * Compute an explicit bevel or shoulder-notch cut for a rectangular vertical
 * column so its participating face matches a named upper underside (minus
 * optional `clearanceMm`). Pure calculation: never mutates `model`.
 */
export function planColumnHeadCutForTarget(
  model: ModelState,
  column: Column,
  target: BimElement,
  options: PlanColumnHeadCutOptions = {},
): PlanColumnHeadCutResult {
  const clearanceMm = options.clearanceMm ?? 0;
  if (!Number.isFinite(clearanceMm) || clearanceMm < 0) {
    return { ok: false, reason: "Clearance must be zero or a positive length." };
  }
  if (column.sectionOutline && column.sectionOutline.length >= 3) {
    return { ok: false, reason: `Column ${column.id} uses a custom cross-section outline; head bevels and notches apply to solid rectangular columns.` };
  }
  if (column.classId === "struct.column_steel" || column.material === "steel") {
    return { ok: false, reason: `Column ${column.id} is a steel profile column; head bevels and notches apply to solid rectangular columns.` };
  }
  const level = elementLevel(model.elements, column);
  const span = level ? resolvedColumnSpan(model.elements, column, level.elevationMm) : null;
  if (!level || !span) {
    return { ok: false, reason: `Cannot resolve the vertical span of column ${column.id}.` };
  }
  const faces = underside(model, target);
  if (!faces || faces.length === 0) {
    return { ok: false, reason: `Cannot resolve a planar underside for target ${target.id}.` };
  }

  // Determine the participating plan polygon: full head for bevel, seat strip for notch.
  const nominalUncut: Column = { ...column, headCut: undefined };
  let regionOutline: readonly Vec2[];
  let seatCenter: Vec2 = column.position;
  if (options.notch) {
    const probeDepth = Math.min(10, Math.max(1, span.heightMm / 4));
    const probeCut: ColumnHeadCut = { kind: "notch", side: options.notch.side, widthMm: options.notch.widthMm, depthMm: probeDepth };
    const probeErr = validateColumnHeadCut(nominalUncut, span, probeCut, unitSystemOf(model));
    if (probeErr) return { ok: false, reason: probeErr };
    const seatBlock = columnSolidBlocks(model.elements, { ...nominalUncut, headCut: probeCut }, level.elevationMm).find((b) => b.role === "notch_seat");
    if (!seatBlock) return { ok: false, reason: `Cannot construct the requested notch seat on column ${column.id}.` };
    regionOutline = seatBlock.outline;
    let cx = 0;
    let cy = 0;
    for (const p of regionOutline) {
      cx += p.x;
      cy += p.y;
    }
    seatCenter = { x: cx / regionOutline.length, y: cy / regionOutline.length };
  } else {
    const headBlock = columnSolidBlocks(model.elements, nominalUncut, level.elevationMm)[0];
    if (!headBlock) return { ok: false, reason: `Column ${column.id} has no valid head outline.` };
    regionOutline = headBlock.outline;
  }

  const regionArea = area(regionOutline);
  const covering: { readonly patch: Patch; readonly common: Polygon }[] = [];
  let covered = 0;
  for (const face of faces) {
    const common = clipPolygonToConvex(regionOutline, face.outline);
    const a = area(common);
    if (a <= AREA_EPS) continue;
    covered += a;
    covering.push({ patch: face, common });
  }
  let missing = regionArea - covered;
  if (covered > AREA_EPS && missing > AREA_EPS) {
    const inner = clipPolygonToConvex(regionOutline, regionOutline, ROUNDING_EPS);
    const innerArea = area(inner);
    if (innerArea > AREA_EPS) {
      const innerCovered = faces.reduce((sum, face) => sum + area(clipPolygonToConvex(inner, face.outline)), 0);
      missing = innerArea - innerCovered;
    }
  }
  if (covering.length === 0 || missing > AREA_EPS) {
    return {
      ok: false,
      reason: covering.length === 0
        ? `Target ${target.id} underside does not cover the participating face of column ${column.id}.`
        : `Target ${target.id} underside covers only part of the participating face of column ${column.id}; reposition or size the members before cutting.`,
    };
  }

  // Fit one world plane z = a*x + b*y + c from the first covering facet and verify coplanarity across all covering facets.
  const firstPatch = covering[0];
  if (!firstPatch) {
    return { ok: false, reason: `Target ${target.id} underside does not cover the participating face of column ${column.id}.` };
  }
  const sampleRing = firstPatch.common.map((p) => {
    const z = firstPatch.patch.elevation(p);
    return z === undefined ? null : { u: p.x, v: p.y, near: z };
  });
  if (sampleRing.some((p) => p === null)) {
    return { ok: false, reason: `Target ${target.id} underside elevation is undefined over column ${column.id}.` };
  }
  const eq = planeOf(sampleRing as { u: number; v: number; near: number }[]);
  if (!eq) return { ok: false, reason: `Target ${target.id} underside does not form a valid plane over column ${column.id}.` };
  for (const { patch, common } of covering) {
    for (const p of common) {
      const actual = patch.elevation(p);
      const predicted = eq.a * p.x + eq.b * p.y + eq.c;
      if (actual === undefined || Math.abs(actual - predicted) > 1e-2) {
        return {
          ok: false,
          reason: `Target ${target.id} underside changes slope across the participating face of column ${column.id} (e.g. a ridge or step); a single-plane cut cannot match both slopes.`,
        };
      }
    }
  }

  const { u, v } = columnLocalAxes(column);
  const riseX = eq.a * u.x + eq.b * u.y;
  const riseY = eq.a * v.x + eq.b * v.y;

  let headCut: ColumnHeadCut;
  if (options.notch) {
    const zAtSeatCenter = eq.a * seatCenter.x + eq.b * seatCenter.y + eq.c - clearanceMm;
    const depthMm = options.notch.depthMm ?? span.topZMm - zAtSeatCenter;
    if (!(depthMm > 0)) {
      const units = unitSystemOf(model);
      return {
        ok: false,
        reason: `Target ${target.id} underside (${fineLengthText(zAtSeatCenter, units)}) is at or above column ${column.id} nominal top (${fineLengthText(span.topZMm, units)}); a downward notch cannot reach it.`,
      };
    }
    const slopeSeat = Boolean(options.notch.slopeSeat);
    headCut = roundColumnHeadCut({
      kind: "notch",
      side: options.notch.side,
      widthMm: options.notch.widthMm,
      depthMm,
      ...(slopeSeat ? { seatRiseX: riseX, seatRiseY: riseY } : {}),
    });
  } else {
    const zAtCenter = eq.a * column.position.x + eq.b * column.position.y + eq.c - clearanceMm;
    const offsetMm = zAtCenter - span.topZMm;
    headCut = roundColumnHeadCut({
      kind: "bevel",
      ...(Math.abs(offsetMm) > 1e-6 ? { offsetMm } : {}),
      riseX,
      riseY,
    });
  }

  const problem = validateColumnHeadCut(column, span, headCut, unitSystemOf(model));
  if (problem) return { ok: false, reason: problem };

  const lowerFace: LowerContactFace = headCut.kind === "notch" ? "notch_seat" : "head";
  const before = measureVerticalFaceContact(model, column, target, { lowerFace: column.headCut?.kind === "notch" ? "notch_seat" : "head" });
  const previewColumn: Column = { ...column, headCut };
  const previewModel: ModelState = {
    ...model,
    elements: { ...model.elements, [column.id]: previewColumn },
  };
  const after = measureVerticalFaceContact(previewModel, previewColumn, target, { lowerFace });
  const cutBlocks = columnSolidBlocks(previewModel.elements, previewColumn, level.elevationMm);
  const activeBlock = cutBlocks.find((b) => b.role === lowerFace) ?? cutBlocks[0];
  const cornerHeightsMm: PlannedColumnCorner[] = activeBlock
    ? activeBlock.outline.map((p) => ({ x: p.x, y: p.y, z: tiltedZ(activeBlock.z1, activeBlock.tilt1, p) }))
    : [];

  return { ok: true, headCut, before, after, cornerHeightsMm };
}
