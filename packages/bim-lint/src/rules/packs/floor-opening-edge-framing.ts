// SPDX-License-Identifier: Apache-2.0
import {
  areaRingsProblem,
  beamDimensions,
  elementMarkText,
  elementsOfKind,
  inspectPlanRings,
  isAnalyticalStandIn,
  isRoofSlab,
  lengthText,
  partIsSlab,
  recordsOfKinds,
  signedPolygonArea,
  surfaceFaceKinds,
  surfaceFaceRow,
  uncoveredStretches,
  unitSystemOf,
  type Beam,
  type BimElement,
  type ModelState,
  type Stretch,
  type Vec2,
  type Wall,
} from "@permitzip/bim-kernel";
import { activePackSet } from "@permitzip/bim-kernel/packs";
import type { Aabb, Convex } from "../../geometry/convex";
import type { BodyRecord } from "../../index-state";
import { convexHull2 } from "../../shapes";
import { clip, feet } from "../format";
import { emitNotChecked } from "../not-checked";
import type { AvailabilityContext, LintElementKind, RuleContext, RuleDef } from "../registry";
import { isSiteSlabName } from "./footprint";

/**
 * An elevated floor or roof slab opening larger than `min_opening_span_mm`
 * whose perimeter edges lack structural framing (beams, joists, headers,
 * trimmers, walls, or structural framing members) within `edge_tolerance_mm`
 * horizontally and `vertical_reach_mm` vertically.
 *
 * Distinct from fall-hazard guardrails (#2280): this rule checks structural
 * edge framing supporting the slab/roof around openings, not handrails or
 * toeboards. Ground-supported slabs-on-grade and small core/sleeve openings
 * below `min_opening_span_mm` are skipped cleanly.
 */

export const FLOOR_OPENING_NO_EDGE_FRAMING_RULE = "floor-opening-no-edge-framing";

/** Default minimum opening span / edge length checked for edge framing (300 mm / ~12 in.). */
export const DEFAULT_MIN_OPENING_SPAN_MM = 300;
/** Default horizontal distance from an opening edge to framing supporting it (250 mm / ~10 in.). */
export const DEFAULT_EDGE_TOLERANCE_MM = 250;
/** Default vertical reach below the slab/roof soffit for framing members (600 mm / ~24 in.). */
export const DEFAULT_VERTICAL_REACH_MM = 600;

const EDGE_EPS_MM = 0.5;
const ROUND_OFF_MM = 1;
/** Elevation margin for recognising a lowest-level slab-on-grade. */
const ON_GRADE_EPS_MM = 50;
/** Small allowance above slab top for upturned concrete edge beams bearing on/integral with the slab. */
const UPTURNED_ALLOWANCE_MM = 50;
/** A wall whose bottom is at or above the slab top (less 25 mm) stands on top of the slab rather than framing it. */
const WALL_ABOVE_EPS_MM = 25;
/** Minimum |cos(angle)| between a linear beam/wall and an opening edge to count as running along that edge (~75.5 deg). */
const MIN_PARALLEL_COS = 0.25;
/** Fraction of an opening edge that must be covered by framing to count as framed. */
const MIN_EDGE_COVERAGE_RATIO = 0.75;

const LEVELS_CACHE_KEY = "floor-opening-no-edge-framing:levels";
const PIECE_CACHE_KEY = "floor-opening-no-edge-framing:pieces";

const ON_GRADE_NAME = /\b(slab[- ]on[- ]grade|sog|grade[- ]slab|ground[- ]slab|mat[- ]slab|foundation[- ]slab)\b/i;
const ON_GRADE_FUNCTION = /^(sog|slab_on_grade|grade|foundation|mat|site)$/i;
const ELEVATED_FUNCTION = /^(elevated|floor_elevated|suspended|deck|mezzanine|roof)$/i;

interface CachedPiece {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly hull: readonly Vec2[];
}

interface CheckedEdge {
  readonly index: number;
  readonly a: Vec2;
  readonly b: Vec2;
  readonly lengthMm: number;
  readonly ux: number;
  readonly uy: number;
  /** Outward unit normal pointing away from the opening interior into the slab. */
  readonly outX: number;
  readonly outY: number;
  readonly compass: string;
}

interface LocalPoint {
  readonly s: number;
  readonly d: number;
}

function slabAndRoofKinds(): readonly LintElementKind[] {
  const set = activePackSet();
  return set.memo("lint.floor-opening-no-edge-framing.kinds", () => {
    const faced = surfaceFaceKinds(set).filter((kind) => {
      const row = surfaceFaceRow(kind, set);
      return row !== null && !row.bindingOnly && (row.role === "structure" || row.role === "roof");
    });
    return [...new Set(["slab", ...faced])] as LintElementKind[];
  });
}

function reads(): readonly LintElementKind[] {
  const set = activePackSet();
  return set.memo("lint.floor-opening-no-edge-framing.reads", () => [
    "level",
    "organization",
    "beam",
    "wall",
    "column",
    "component",
    "part",
    "part_type",
  ] as LintElementKind[]);
}

function positiveParam(raw: unknown, fallback: number): number {
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

function slabValue(el: BimElement, key: string): unknown {
  return "values" in el && el.values && typeof el.values === "object"
    ? (el.values as Readonly<Record<string, unknown>>)[key]
    : undefined;
}

function slabClassText(model: ModelState, el: BimElement): string {
  const parts: string[] = [];
  if ("classId" in el && typeof el.classId === "string") parts.push(el.classId);
  if ("typeId" in el && typeof el.typeId === "string") {
    parts.push(el.typeId);
    const typeEl = model.elements[el.typeId];
    if (typeEl && "name" in typeEl && typeof typeEl.name === "string") parts.push(typeEl.name);
  }
  const mark = elementMarkText(el);
  if (mark) parts.push(mark);
  return parts.join(" ");
}

function hasExplicitOnGradeFlag(model: ModelState, el: BimElement): boolean {
  const onGrade = slabValue(el, "on_grade");
  if (onGrade === true || (typeof onGrade === "string" && /^(true|yes|sog|on_grade|grade)$/i.test(onGrade.trim()))) return true;
  const fn = slabValue(el, "slab_function");
  if (typeof fn === "string" && ON_GRADE_FUNCTION.test(fn.trim())) return true;
  const text = slabClassText(model, el);
  return /\bslab_on_grade\b|\bfnd_slab_on_grade\b/i.test(text) || ON_GRADE_NAME.test(text);
}

function hasExplicitElevatedFlag(model: ModelState, el: BimElement): boolean {
  const onGrade = slabValue(el, "on_grade");
  if (onGrade === false || (typeof onGrade === "string" && /^(false|no|elevated|suspended)$/i.test(onGrade.trim()))) return true;
  const fn = slabValue(el, "slab_function");
  if (typeof fn === "string" && ELEVATED_FUNCTION.test(fn.trim())) return true;
  const role = slabValue(el, "structural_role");
  if (typeof role === "string" && ELEVATED_FUNCTION.test(role.trim())) return true;
  return /\belevated\b|\bsuspended\b/i.test(slabClassText(model, el));
}

function levelStatsOf(model: ModelState): { readonly count: number; readonly lowestMm: number | null } {
  let count = 0;
  let lowestMm = Infinity;
  for (const level of elementsOfKind(model.elements, "level")) {
    if (!Number.isFinite(level.elevationMm)) continue;
    count += 1;
    if (level.elevationMm < lowestMm) lowestMm = level.elevationMm;
  }
  return { count, lowestMm: count > 0 ? lowestMm : null };
}

function isOnGradeSlab(model: ModelState, el: BimElement, topZ: number, levels: { readonly count: number; readonly lowestMm: number | null }): boolean {
  if (el.kind !== "slab") return false;
  if (isRoofSlab(model.elements, el)) return false;
  if (hasExplicitElevatedFlag(model, el)) return false;
  if (hasExplicitOnGradeFlag(model, el)) return true;
  if (levels.lowestMm === null) return topZ <= ON_GRADE_EPS_MM;
  if (levels.count >= 2) return topZ <= levels.lowestMm + ON_GRADE_EPS_MM;
  return topZ <= Math.min(levels.lowestMm, 0) + ON_GRADE_EPS_MM;
}

function isSlabOrRoofCandidate(el: BimElement): boolean {
  if (isAnalyticalStandIn(el)) return false;
  const row = surfaceFaceRow(el.kind);
  if (!row || row.bindingOnly || (row.role !== "structure" && row.role !== "roof")) return false;
  if (el.kind === "slab" && isSiteSlabName(elementMarkText(el) || el.id)) return false;
  return true;
}

function sampleTopZ(model: ModelState, el: BimElement, outline: readonly Vec2[]): number | null {
  const row = surfaceFaceRow(el.kind);
  if (!row || outline.length === 0) return null;
  let maxTop = -Infinity;
  for (const p of outline) {
    const face = row.faceAt(el, model.elements, p);
    if (face && Number.isFinite(face.top) && face.top > maxTop) maxTop = face.top;
  }
  return Number.isFinite(maxTop) ? maxTop : null;
}

function hasElevatedOpening(model: ModelState): boolean {
  const levels = levelStatsOf(model);
  for (const el of recordsOfKinds(model.elements, slabAndRoofKinds())) {
    if (!isSlabOrRoofCandidate(el)) continue;
    const rings = inspectPlanRings(el);
    if (!rings || rings.holes.length === 0) continue;
    if (rings.problem || areaRingsProblem(rings.outline, rings.holes) !== null) continue;
    const topZ = sampleTopZ(model, el, rings.outline);
    if (topZ === null) continue;
    if (isOnGradeSlab(model, el, topZ, levels)) continue;
    return true;
  }
  return false;
}

function compassLabel(nx: number, ny: number): string {
  const deg = ((Math.atan2(ny, nx) * 180) / Math.PI + 360) % 360;
  const idx = Math.floor(((deg + 22.5) % 360) / 45);
  return (["east", "northeast", "north", "northwest", "west", "southwest", "south", "southeast"] as const)[idx] ?? "edge";
}

function boundingBox2D(ring: readonly Vec2[]): {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly widthMm: number;
  readonly depthMm: number;
  readonly cx: number;
  readonly cy: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of ring) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    widthMm: maxX - minX,
    depthMm: maxY - minY,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
  };
}

function extractCheckedEdges(hole: readonly Vec2[], minSpanMm: number): readonly CheckedEdge[] {
  const bb = boundingBox2D(hole);
  if (Math.max(bb.widthMm, bb.depthMm) <= minSpanMm + EDGE_EPS_MM) return [];

  const area = signedPolygonArea(hole);
  const ccw = area >= 0;
  const edges: CheckedEdge[] = [];
  for (let i = 0; i < hole.length; i++) {
    const a = hole[i];
    const b = hole[(i + 1) % hole.length];
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthMm = Math.hypot(dx, dy);
    if (!(lengthMm > minSpanMm + EDGE_EPS_MM)) continue;
    const ux = dx / lengthMm;
    const uy = dy / lengthMm;
    const outX = ccw ? uy : -uy;
    const outY = ccw ? -ux : ux;
    edges.push({
      index: i + 1,
      a,
      b,
      lengthMm,
      ux,
      uy,
      outX,
      outY,
      compass: compassLabel(outX, outY),
    });
  }

  // A large curved/polygonal opening approximated by many short chords: check its 4 cardinal bounding sides.
  if (edges.length === 0) {
    const corners: readonly Vec2[] = [
      { x: bb.minX, y: bb.minY },
      { x: bb.maxX, y: bb.minY },
      { x: bb.maxX, y: bb.maxY },
      { x: bb.minX, y: bb.maxY },
    ];
    for (let i = 0; i < 4; i++) {
      const a = corners[i] as Vec2;
      const b = corners[(i + 1) % 4] as Vec2;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const lengthMm = Math.hypot(dx, dy);
      if (!(lengthMm > minSpanMm + EDGE_EPS_MM)) continue;
      const ux = dx / lengthMm;
      const uy = dy / lengthMm;
      const outX = uy;
      const outY = -ux;
      edges.push({
        index: i + 1,
        a,
        b,
        lengthMm,
        ux,
        uy,
        outX,
        outY,
        compass: compassLabel(outX, outY),
      });
    }
  }

  return edges;
}

function formatEdgeLabels(checked: readonly CheckedEdge[], unframed: readonly CheckedEdge[]): string {
  const counts = new Map<string, number>();
  for (const e of checked) counts.set(e.compass, (counts.get(e.compass) ?? 0) + 1);
  return unframed
    .map((e) => ((counts.get(e.compass) ?? 0) > 1 ? `${e.compass} (#${e.index})` : e.compass))
    .join(", ");
}

/** Clip a 2D polygon in edge-local `(s, d)` coordinates to the half-plane `keep(p)`. */
function clipHalfPlane(poly: readonly LocalPoint[], keep: (p: LocalPoint) => number): LocalPoint[] {
  if (poly.length === 0) return [];
  const out: LocalPoint[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i] as LocalPoint;
    const b = poly[(i + 1) % poly.length] as LocalPoint;
    const va = keep(a);
    const vb = keep(b);
    const inA = va >= -1e-9;
    const inB = vb >= -1e-9;
    if (inA) out.push(a);
    if (inA !== inB) {
      const denom = va - vb;
      if (Math.abs(denom) > 1e-12) {
        const t = va / denom;
        out.push({ s: a.s + (b.s - a.s) * t, d: a.d + (b.d - a.d) * t });
      }
    }
  }
  return out;
}

/**
 * Project a world-space 2D polygon into edge-local `(s, d)`, clip it to the
 * corridor `|d| <= edgeTolMm`, and return the covered interval `[s0, s1]` along
 * `[0, edge.lengthMm]`, or null if it does not cover this edge.
 */
function clipPolygonToEdgeCorridor(
  poly: readonly Vec2[],
  edge: CheckedEdge,
  edgeTolMm: number,
  rejectPerpendicular: boolean,
  minSpanMm: number,
): Stretch | null {
  if (poly.length < 3) return null;
  let local: LocalPoint[] = [];
  let rawMinS = Infinity;
  let rawMaxS = -Infinity;
  let rawMinD = Infinity;
  let rawMaxD = -Infinity;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i] as Vec2;
    const rx = p.x - edge.a.x;
    const ry = p.y - edge.a.y;
    const s = rx * edge.ux + ry * edge.uy;
    const d = rx * edge.outX + ry * edge.outY;
    local.push({ s, d });
    if (s < rawMinS) rawMinS = s;
    if (s > rawMaxS) rawMaxS = s;
    if (d < rawMinD) rawMinD = d;
    if (d > rawMaxD) rawMaxD = d;
  }
  if (rawMaxD < -edgeTolMm - 1e-6 || rawMinD > edgeTolMm + 1e-6) return null;
  if (rawMaxS <= 0 || rawMinS >= edge.lengthMm) return null;

  if (rejectPerpendicular) {
    const sSpan = rawMaxS - rawMinS;
    const dSpan = rawMaxD - rawMinD;
    if (dSpan > 2 * sSpan && sSpan < minSpanMm && sSpan < 0.5 * edge.lengthMm) return null;
  }

  local = clipHalfPlane(local, (p) => p.d + edgeTolMm);
  if (local.length < 3) return null;
  local = clipHalfPlane(local, (p) => edgeTolMm - p.d);
  if (local.length < 3) return null;

  let minS = Infinity;
  let maxS = -Infinity;
  for (const p of local) {
    if (p.s < minS) minS = p.s;
    if (p.s > maxS) maxS = p.s;
  }
  const s0 = Math.max(0, minS);
  const s1 = Math.min(edge.lengthMm, maxS);
  return s1 - s0 > ROUND_OFF_MM ? [s0, s1] : null;
}

function linearMemberRect(start: Vec2, end: Vec2, widthMm: number): readonly Vec2[] | null {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  if (!(len > 1e-3)) return null;
  const hw = Math.max(widthMm, 1) / 2;
  const nx = (-dy / len) * hw;
  const ny = (dx / len) * hw;
  return [
    { x: start.x + nx, y: start.y + ny },
    { x: end.x + nx, y: end.y + ny },
    { x: end.x - nx, y: end.y - ny },
    { x: start.x - nx, y: start.y - ny },
  ];
}

function cachedPiecesOf(ctx: RuleContext, body: BodyRecord): readonly CachedPiece[] {
  const cache = ctx.once(PIECE_CACHE_KEY, () => new Map<string, readonly CachedPiece[]>());
  const hit = cache.get(body.key);
  if (hit) return hit;
  const raw: readonly Convex[] = body.pieces();
  const built: CachedPiece[] = [];
  for (const piece of raw) {
    if (piece.points.length < 3) continue;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    const pts2: Vec2[] = [];
    for (const q of piece.points) {
      if (q.x < minX) minX = q.x;
      if (q.y < minY) minY = q.y;
      if (q.x > maxX) maxX = q.x;
      if (q.y > maxY) maxY = q.y;
      if (q.z < minZ) minZ = q.z;
      if (q.z > maxZ) maxZ = q.z;
      pts2.push({ x: q.x, y: q.y });
    }
    const hull = convexHull2(pts2);
    if (hull.length < 3) continue;
    built.push({ minX, minY, maxX, maxY, minZ, maxZ, hull });
  }
  cache.set(body.key, built);
  return built;
}

type FramingCandidate =
  | { readonly kind: "linear"; readonly start: Vec2; readonly end: Vec2; readonly widthMm: number; readonly minZ: number; readonly maxZ: number; readonly mustExtendBelowTop: boolean }
  | { readonly kind: "pieces"; readonly body: BodyRecord; readonly mustExtendBelowTop: boolean };

function classifyFramingBody(ctx: RuleContext, hostId: string, body: BodyRecord): FramingCandidate | null {
  if (body.elementId === hostId) return null;
  if (body.elementId === null) {
    if (body.linkedKind === "beam") return { kind: "pieces", body, mustExtendBelowTop: false };
    if (body.linkedKind === "wall" || body.linkedKind === "column") return { kind: "pieces", body, mustExtendBelowTop: true };
    return null;
  }
  if (!ctx.coexists(hostId, body.elementId)) return null;
  const el = ctx.model.elements[body.elementId];
  if (!el || isAnalyticalStandIn(el)) return null;
  if (el.kind === "beam") {
    const beam = el as Beam;
    const { widthMm } = beamDimensions(ctx.model.elements, beam);
    return { kind: "linear", start: beam.start, end: beam.end, widthMm, minZ: body.box.min.z, maxZ: body.box.max.z, mustExtendBelowTop: false };
  }
  if (el.kind === "wall") {
    const wall = el as Wall;
    return { kind: "linear", start: wall.start, end: wall.end, widthMm: wall.thickness, minZ: body.box.min.z, maxZ: body.box.max.z, mustExtendBelowTop: true };
  }
  if (el.kind === "column") {
    return { kind: "pieces", body, mustExtendBelowTop: true };
  }
  if (el.kind === "component" && body.kind === "structure") {
    if (el.category === "footing" || el.category === "ceiling") return null;
    if (typeof el.classId === "string" && /footing/i.test(el.classId)) return null;
    return { kind: "pieces", body, mustExtendBelowTop: false };
  }
  if (el.kind === "part" && body.kind === "structure" && el.planned === undefined && !partIsSlab(ctx.model.elements, el)) {
    return { kind: "pieces", body, mustExtendBelowTop: false };
  }
  return null;
}

function edgeFaceBand(ctx: RuleContext, el: BimElement, edge: CheckedEdge): { readonly topZ: number; readonly undersideZ: number } | null {
  const row = surfaceFaceRow(el.kind);
  if (!row) return null;
  const mid = { x: (edge.a.x + edge.b.x) / 2, y: (edge.a.y + edge.b.y) / 2 };
  let topZ = -Infinity;
  let undersideZ = Infinity;
  for (const p of [edge.a, mid, edge.b]) {
    const face = row.faceAt(el, ctx.model.elements, p);
    if (!face) continue;
    if (Number.isFinite(face.top) && face.top > topZ) topZ = face.top;
    if (Number.isFinite(face.underside) && face.underside < undersideZ) undersideZ = face.underside;
  }
  return Number.isFinite(topZ) && Number.isFinite(undersideZ) ? { topZ, undersideZ } : null;
}

function isEdgeFramed(
  ctx: RuleContext,
  el: BimElement,
  edge: CheckedEdge,
  edgeTolMm: number,
  verticalReachMm: number,
  minSpanMm: number,
): boolean | null {
  const band = edgeFaceBand(ctx, el, edge);
  if (!band) return null;

  const zLo = band.undersideZ - verticalReachMm - EDGE_EPS_MM;
  const zHi = band.topZ + UPTURNED_ALLOWANCE_MM + EDGE_EPS_MM;
  const eMinX = Math.min(edge.a.x, edge.b.x) - edgeTolMm;
  const eMaxX = Math.max(edge.a.x, edge.b.x) + edgeTolMm;
  const eMinY = Math.min(edge.a.y, edge.b.y) - edgeTolMm;
  const eMaxY = Math.max(edge.a.y, edge.b.y) + edgeTolMm;
  const searchBox: Aabb = {
    min: { x: eMinX, y: eMinY, z: zLo },
    max: { x: eMaxX, y: eMaxY, z: zHi },
  };

  const covered: Stretch[] = [];
  for (const body of ctx.bodiesNear(searchBox)) {
    const cand = classifyFramingBody(ctx, el.id, body);
    if (!cand) continue;

    if (cand.kind === "linear") {
      if (cand.maxZ < zLo || cand.minZ > zHi) continue;
      if (cand.mustExtendBelowTop && cand.minZ >= band.topZ - WALL_ABOVE_EPS_MM) continue;
      const dx = cand.end.x - cand.start.x;
      const dy = cand.end.y - cand.start.y;
      const len = Math.hypot(dx, dy);
      if (!(len > 1e-3)) continue;
      if (Math.abs((dx * edge.ux + dy * edge.uy) / len) < MIN_PARALLEL_COS) continue;
      const rect = linearMemberRect(cand.start, cand.end, cand.widthMm);
      if (!rect) continue;
      const span = clipPolygonToEdgeCorridor(rect, edge, edgeTolMm, false, minSpanMm);
      if (span) covered.push(span);
      continue;
    }

    if (body.box.max.z < zLo || body.box.min.z > zHi) continue;
    if (cand.mustExtendBelowTop && body.box.min.z >= band.topZ - WALL_ABOVE_EPS_MM) continue;
    for (const piece of cachedPiecesOf(ctx, cand.body)) {
      if (piece.maxZ < zLo || piece.minZ > zHi) continue;
      if (cand.mustExtendBelowTop && piece.minZ >= band.topZ - WALL_ABOVE_EPS_MM) continue;
      if (piece.maxX < eMinX || piece.minX > eMaxX || piece.maxY < eMinY || piece.minY > eMaxY) continue;
      const span = clipPolygonToEdgeCorridor(piece.hull, edge, edgeTolMm, true, minSpanMm);
      if (span) covered.push(span);
    }
  }

  if (covered.length === 0) return false;
  const gaps = uncoveredStretches([[0, edge.lengthMm]], covered, ROUND_OFF_MM);
  let uncoveredMm = 0;
  let maxGapMm = 0;
  for (const [a, b] of gaps) {
    const gap = b - a;
    uncoveredMm += gap;
    if (gap > maxGapMm) maxGapMm = gap;
  }
  const coveredRatio = (edge.lengthMm - uncoveredMm) / edge.lengthMm;
  const maxAllowedGapMm = Math.max(minSpanMm, edgeTolMm);
  return coveredRatio >= MIN_EDGE_COVERAGE_RATIO - 1e-6 && maxGapMm <= maxAllowedGapMm + EDGE_EPS_MM;
}

function framingReadScopeProblem(ctx: RuleContext): string | null {
  if (!ctx.partial) return null;
  if (ctx.holdsAllKinds) {
    const missing = (["beam", "wall"] as const).filter((k) => !ctx.holdsAllKinds?.(k));
    if (missing.length === 0) return null;
    return `script read omits ${missing.join(" and ")} (add ${missing.map((k) => `"${k}"`).join(", ")} to reads.kinds or use reads.all)`;
  }
  return "partial model read may omit beams, walls or structural framing members";
}

function slabDisplayLabel(ctx: RuleContext, el: BimElement): string {
  const raw = ctx.name(el.id);
  return raw.includes(el.id) ? raw : `${raw} (${el.id})`;
}

export const floorOpeningNoEdgeFramingRule: RuleDef = {
  id: FLOOR_OPENING_NO_EDGE_FRAMING_RULE,
  version: 1,
  pack: "constructability",
  constructability: "opening conflict",
  severity: "warning",
  title: "An elevated floor or roof opening larger than the span limit with no structural edge framing",
  scope: "element",
  get kinds() {
    return slabAndRoofKinds();
  },
  get reads() {
    return reads();
  },
  params: {
    min_opening_span_mm: {
      type: "number",
      default: DEFAULT_MIN_OPENING_SPAN_MM,
      unit: "mm",
      min: 50,
      max: 30480,
      description: "Minimum opening edge length checked for structural edge framing (default 300 mm / ~12 in.). Smaller core or sleeve penetrations are skipped.",
    },
    edge_tolerance_mm: {
      type: "number",
      default: DEFAULT_EDGE_TOLERANCE_MM,
      unit: "mm",
      min: 25,
      max: 3000,
      description: "Maximum horizontal distance from an opening edge to a beam, framing member or wall that supports it (default 250 mm / ~10 in.).",
    },
    vertical_reach_mm: {
      type: "number",
      default: DEFAULT_VERTICAL_REACH_MM,
      unit: "mm",
      min: 50,
      max: 3000,
      description: "Maximum vertical distance below the slab or roof underside within which framing members or walls support an opening edge (default 600 mm / ~24 in.).",
    },
  },
  notChecked: {
    skips: (_model, el) => {
      if (!isSlabOrRoofCandidate(el)) return false;
      const rings = inspectPlanRings(el);
      if (!rings) return false;
      return rings.problem !== undefined || (rings.holes.length > 0 && areaRingsProblem(rings.outline, rings.holes) !== null);
    },
    words: (n) => `not checked for opening edge framing: ${n === 1 ? "1 slab or roof has" : `${n} slabs or roofs have`} unreadable or invalid openings.`,
  },
  available: (ctx: AvailabilityContext) => (hasElevatedOpening(ctx.model) ? null : "No elevated floor or roof openings in this model to check for edge framing"),
  run(ctx: RuleContext, el: BimElement): void {
    if (!isSlabOrRoofCandidate(el)) return;
    const rings = inspectPlanRings(el);
    if (!rings || rings.holes.length === 0) return;
    if (rings.problem || areaRingsProblem(rings.outline, rings.holes) !== null) return;

    const topZ = sampleTopZ(ctx.model, el, rings.outline);
    if (topZ === null) {
      emitNotChecked(ctx, FLOOR_OPENING_NO_EDGE_FRAMING_RULE, el.id, `${slabDisplayLabel(ctx, el)} not checked for opening edge framing`, "slab or roof elevation could not be read");
      return;
    }

    const levels = ctx.once(LEVELS_CACHE_KEY, () => levelStatsOf(ctx.model));
    if (isOnGradeSlab(ctx.model, el, topZ, levels)) return;

    const minSpanMm = positiveParam(ctx.params.min_opening_span_mm, DEFAULT_MIN_OPENING_SPAN_MM);
    const edgeTolMm = positiveParam(ctx.params.edge_tolerance_mm, DEFAULT_EDGE_TOLERANCE_MM);
    const verticalReachMm = positiveParam(ctx.params.vertical_reach_mm, DEFAULT_VERTICAL_REACH_MM);

    const scopeIssue = framingReadScopeProblem(ctx);
    const units = unitSystemOf(ctx.model);
    const level = ctx.levelNameOf(el);
    const label = slabDisplayLabel(ctx, el);
    const onLevel = level ? ` on ${level}` : "";
    let emittedScopeNotChecked = false;

    for (let i = 0; i < rings.holes.length; i++) {
      const hole = rings.holes[i];
      if (!hole) continue;
      const checked = extractCheckedEdges(hole, minSpanMm);
      if (checked.length === 0) continue;

      const unframed: CheckedEdge[] = [];
      let faceUnreadable = false;
      for (const edge of checked) {
        const framed = isEdgeFramed(ctx, el, edge, edgeTolMm, verticalReachMm, minSpanMm);
        if (framed === null) {
          faceUnreadable = true;
          break;
        }
        if (!framed) unframed.push(edge);
      }

      if (faceUnreadable) {
        emitNotChecked(ctx, FLOOR_OPENING_NO_EDGE_FRAMING_RULE, el.id, `${label} opening #${i + 1} not checked for edge framing`, "opening edge elevation could not be read");
        continue;
      }

      if (unframed.length === 0) continue;

      if (scopeIssue) {
        if (!emittedScopeNotChecked) {
          emitNotChecked(ctx, FLOOR_OPENING_NO_EDGE_FRAMING_RULE, el.id, `${label} not checked for opening edge framing`, scopeIssue);
          emittedScopeNotChecked = true;
        }
        continue;
      }

      const bb = boundingBox2D(hole);
      const sizeText = `${lengthText(bb.widthMm, units)} × ${lengthText(bb.depthMm, units)}`;
      const edgeList = formatEdgeLabels(checked, unframed);
      const detail = unframed.length === checked.length
        ? `has no edge framing (${edgeList})`
        : `lacks edge framing on ${unframed.length} of ${checked.length} edges (${edgeList})`;

      const faceCenter = surfaceFaceRow(el.kind)?.faceAt(ctx.model.elements[el.id] ?? el, ctx.model.elements, { x: bb.cx, y: bb.cy });
      const zMm = faceCenter?.top ?? topZ;

      ctx.emit({
        rule: FLOOR_OPENING_NO_EDGE_FRAMING_RULE,
        severity: "warning",
        elementIds: [el.id],
        subject: `opening:${i + 1}`,
        at: { level, x_ft: feet(bb.cx), y_ft: feet(bb.cy), z_ft: feet(zMm) },
        message: clip(`${label} opening #${i + 1} (${sizeText})${onLevel} ${detail}`),
        fix: { tool: "bim_run_script", hint: "add framing beams, headers/trimmers, or bearing walls along the unframed opening edges, or tune min_opening_span_mm with checks.configureRules" },
      });
    }
  },
};
