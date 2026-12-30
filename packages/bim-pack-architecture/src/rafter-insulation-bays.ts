// SPDX-License-Identifier: Apache-2.0
import {
  add, clipPolygonToPieces, decomposePolygonConvex, distance, dot, elementsOfKind, isLiveElement, isParallel,
  levelOf, perp, polygonBounds, recordsOfKinds, scale, segmentSpansInOutline, sub, tiltedZ, unit,
  type BimElement, type Vec2,
} from "@permitzip/bim-kernel";
import { aabbOfPoints, aabbOverlap, elementShape, loftConvex, penetration, type Aabb } from "@permitzip/bim-lint";
import { measure, type Measure } from "@permitzip/bim-units";
import {
  RAFTER_EPS, RAFTER_INSULATION_KIND, RAFTER_INSULATION_ROW, coveredByPolygon, resolveRafter, resolveRoofFace, roofOpeningOverlap,
  roofUndersideAt, type ResolvedRafter,
} from "./rafter-insulation";

type Elements = Readonly<Record<string, BimElement>>;

export type RafterBayStatus = "candidate" | "needs_review";

export type RafterBayBoundarySource = "explicit" | "framing_boundary" | "roof_edge" | "missing";

export type RafterBayReviewCode =
  | "insufficient_rafters"
  | "ambiguous_rafter_direction"
  | "non_parallel_rafters"
  | "invalid_rafter"
  | "no_clear_gap"
  | "mismatched_underside"
  | "no_vertical_clearance"
  | "no_rafter_overlap"
  | "missing_start_boundary"
  | "missing_end_boundary"
  | "unclear_start_boundary"
  | "unclear_end_boundary"
  | "boundary_outside_rafters"
  | "outside_roof_face"
  | "empty_span"
  | "roof_opening"
  | "framing_obstruction"
  | "existing_insulation"
  | "obstruction";

export interface RafterBayReviewReason {
  readonly code: RafterBayReviewCode;
  readonly message: string;
  /** IDs of elements that caused the flag (e.g. obstructing beam, hosted void, existing insulation). */
  readonly elementIds?: readonly string[];
}

export interface RafterBayPlanPoint {
  readonly x: Measure;
  readonly y: Measure;
}

/** Ready-to-pass geometry for `building.rafterInsulation(ctx, { ...bay.placement, material, thickness })`. */
export interface RafterBayPlacementInput {
  readonly roof: string;
  readonly facetIndex?: number;
  readonly rafters: readonly [string, string];
  readonly startEdge: readonly [RafterBayPlanPoint, RafterBayPlanPoint];
  readonly endEdge: readonly [RafterBayPlanPoint, RafterBayPlanPoint];
}

export interface RafterBayBoundary {
  readonly source: RafterBayBoundarySource;
  readonly elementId?: string;
  readonly edge?: readonly [Vec2, Vec2];
}

export interface DetectedRafterBay {
  readonly index: number;
  readonly status: RafterBayStatus;
  readonly rafters: readonly [string, string];
  /** Actual clear width between the two rafters' inner faces on the roof plane, mm. */
  readonly clearWidthMm: number | null;
  /** Clear length along the roof plane between start and end boundaries, mm. */
  readonly clearLengthMm: number | null;
  /** Clear depth perpendicular to the roof plane between rafter underside and the lower of rafter top or roof underside, mm. */
  readonly availableDepthMm: number | null;
  readonly startBoundary: RafterBayBoundary;
  readonly endBoundary: RafterBayBoundary;
  /** Four plan corners in mm (`[startA, startB, endB, endA]`) when both boundaries are known. */
  readonly outline?: readonly Vec2[];
  readonly reasons: readonly RafterBayReviewReason[];
  /** Present only when `status === "candidate"`. Pass directly to `building.rafterInsulation` with material and thickness. */
  readonly placement?: RafterBayPlacementInput;
}

export interface ExcludedRafterNote {
  readonly id: string;
  readonly code: "missing_element" | "not_a_beam" | "invalid_rafter" | "non_parallel_rafter" | "outside_roof_face";
  readonly message: string;
}

export interface DetectRafterInsulationBaysInput {
  readonly roof: string;
  readonly facetIndex?: number;
  readonly rafters?: readonly string[];
  readonly startEdge?: readonly [Vec2, Vec2];
  readonly endEdge?: readonly [Vec2, Vec2];
}

export interface RafterInsulationBaysPreview {
  readonly roof: string;
  readonly facetIndex: number | null;
  /** Ordered rafter IDs across the slope used to form adjacent bays. */
  readonly rafters: readonly string[];
  /** Every adjacent bay evaluated across the slope. */
  readonly bays: readonly DetectedRafterBay[];
  /** Unambiguous bays ready for `building.rafterInsulation`. */
  readonly candidates: readonly DetectedRafterBay[];
  /** Interrupted, unclear, or out-of-scope bays flagged for review. */
  readonly needsReview: readonly DetectedRafterBay[];
  /** Rafters excluded because they were invalid, non-parallel, or outside the roof face. */
  readonly excludedRafters: readonly ExcludedRafterNote[];
  /** Face-level notes when no bays could be formed or framing direction was ambiguous. */
  readonly notes: readonly RafterBayReviewReason[];
}

interface ProjectedRafter extends ResolvedRafter {
  readonly coord: number;
  readonly sMin: number;
  readonly sMax: number;
}

interface TransverseBeam {
  readonly id: string;
  readonly acrossMin: number;
  readonly acrossMax: number;
  readonly sMin: number;
  readonly sMax: number;
  readonly block: ResolvedRafter["block"];
}

type ElementShape = NonNullable<ReturnType<typeof elementShape>>;
type ConvexPieces = ReturnType<typeof decomposePolygonConvex>;

interface ObstructionEntry {
  readonly id: string;
  readonly category: "framing" | "insulation" | "other";
  readonly shape: ElementShape;
}

const SLOPE_TOL = 1e-3;
const PARALLEL_PERP_TOL = 1e-4;
const OTHER_OBSTRUCTION_KINDS = ["column", "part", "wall", "run_segment", "run_fitting", "slab", "architecture.stair"] as const;

const round3 = (n: number): number => Math.round(n * 1000) / 1000;
const roundVec2 = (p: Vec2): Vec2 => ({ x: round3(p.x), y: round3(p.y) });
const toPlanPoint = (p: Vec2): RafterBayPlanPoint => ({ x: measure("length", p.x, "mm"), y: measure("length", p.y, "mm") });

function canonicalAxis(raw: Vec2, uphill: Vec2 | null): Vec2 {
  const u = unit(raw);
  if (uphill && isParallel(u, uphill)) {
    return dot(u, uphill) >= 0 ? u : scale(u, -1);
  }
  return u.y > RAFTER_EPS || (Math.abs(u.y) <= RAFTER_EPS && u.x >= 0) ? u : scale(u, -1);
}

/** Right-hand across-slope unit vector: for uphill `+y`, across is `+x`. */
const acrossOf = (u: Vec2): Vec2 => ({ x: u.y, y: -u.x });

function explicitEdgeAxis(edge: readonly [Vec2, Vec2] | undefined): Vec2 | null {
  if (!edge || distance(edge[0], edge[1]) <= RAFTER_EPS) return null;
  return perp(unit(sub(edge[1], edge[0])));
}

function planPointAt(u: Vec2, across: Vec2, acrossCoord: number, alongCoord: number): Vec2 {
  return add(scale(across, acrossCoord), scale(u, alongCoord));
}

function beamSlopeAlong(r: ResolvedRafter, dir: Vec2): number {
  const rise = r.block.tilt0?.rise ?? { x: 0, y: 0 };
  return dot(rise, dir);
}

function faceCoverSpans(faceOutline: readonly Vec2[], a: Vec2, b: Vec2): readonly (readonly [number, number])[] {
  const len = distance(a, b);
  if (len <= RAFTER_EPS) return [];
  return segmentSpansInOutline(faceOutline, a, b).filter(([s0, s1]) => s1 - s0 > RAFTER_EPS);
}

function beamOverlapsFace(faceOutline: readonly Vec2[], beamStart: Vec2, beamEnd: Vec2, halfWidth = 0): Vec2 | null {
  const len = distance(beamStart, beamEnd);
  if (len <= RAFTER_EPS) return null;
  const dir = unit(sub(beamEnd, beamStart));
  const n = perp(dir);
  const probes: readonly number[] = halfWidth > RAFTER_EPS ? [0, halfWidth * 0.5, -halfWidth * 0.5] : [0];
  for (const offset of probes) {
    const shift = scale(n, offset);
    const a = add(beamStart, shift);
    const b = add(beamEnd, shift);
    const spans = faceCoverSpans(faceOutline, a, b);
    const first = spans[0];
    if (!first) continue;
    const [s0, s1] = first;
    const midT = (s0 + s1) / (2 * len);
    return add(a, scale(sub(b, a), midT));
  }
  return null;
}

function beamNearRoofFace(
  r: ResolvedRafter,
  mid: Vec2,
  levelElevationMm: number,
  roof: Parameters<typeof roofUndersideAt>[1],
  face: Parameters<typeof roofUndersideAt>[2],
  acrossZones: boolean,
): boolean {
  const zRoof = roofUndersideAt(levelElevationMm, roof, face, acrossZones, mid);
  const zBot = tiltedZ(r.block.z0, r.block.tilt0, mid);
  const zTop = tiltedZ(r.block.z1, r.block.tilt1, mid);
  const depth = r.block.z1 - r.block.z0;
  if (zBot >= zRoof - RAFTER_EPS) return false;
  if (zRoof - zTop > Math.max(600, depth * 2)) return false;
  if (zTop > zRoof + depth + 50) return false;
  return true;
}

function projectRafter(r: ResolvedRafter, u: Vec2, across: Vec2): ProjectedRafter {
  const coord = dot(r.beam.start, across);
  const s0 = dot(r.beam.start, u);
  const s1 = dot(r.beam.end, u);
  return { ...r, coord, sMin: Math.min(s0, s1), sMax: Math.max(s0, s1) };
}

function collectTransverseBeams(
  elements: Elements,
  u: Vec2,
  across: Vec2,
  faceOutline: readonly Vec2[],
  levelElevationMm: number,
  roof: Parameters<typeof roofUndersideAt>[1],
  face: Parameters<typeof roofUndersideAt>[2],
  acrossZones: boolean,
): TransverseBeam[] {
  const faceBox = polygonBounds(faceOutline);
  if (!faceBox) return [];
  const out: TransverseBeam[] = [];
  for (const el of elementsOfKind(elements, "beam")) {
    if (!isLiveElement(el)) continue;
    const minX = Math.min(el.start.x, el.end.x) - 500;
    const maxX = Math.max(el.start.x, el.end.x) + 500;
    const minY = Math.min(el.start.y, el.end.y) - 500;
    const maxY = Math.max(el.start.y, el.end.y) + 500;
    if (maxX < faceBox.min.x || minX > faceBox.max.x || maxY < faceBox.min.y || minY > faceBox.max.y) continue;
    const r = resolveRafter(elements, el.id);
    if (!r || Math.abs(dot(r.axis, u)) > PARALLEL_PERP_TOL) continue;
    const mid = beamOverlapsFace(faceOutline, el.start, el.end, r.halfWidth) ?? add(el.start, scale(sub(el.end, el.start), 0.5));
    if (!beamNearRoofFace(r, mid, levelElevationMm, roof, face, acrossZones)) continue;
    const a0 = dot(el.start, across);
    const a1 = dot(el.end, across);
    const sCenter = dot(el.start, u);
    out.push({
      id: el.id,
      acrossMin: Math.min(a0, a1),
      acrossMax: Math.max(a0, a1),
      sMin: sCenter - r.halfWidth,
      sMax: sCenter + r.halfWidth,
      block: r.block,
    });
  }
  return out;
}

function collectObstructions(elements: Elements, roofId: string, faceBounds: Aabb): ObstructionEntry[] {
  const out: ObstructionEntry[] = [];
  const levelElev = (el: BimElement) => () => levelOf(elements, el)?.elevationMm ?? null;
  const push = (el: BimElement, category: ObstructionEntry["category"]) => {
    if (!isLiveElement(el) || el.id === roofId) return;
    const shape = elementShape(elements, el, levelElev(el));
    if (!shape || !aabbOverlap(faceBounds, shape.box)) return;
    out.push({ id: el.id, category, shape });
  };
  for (const el of elementsOfKind(elements, "beam")) push(el, "framing");
  for (const el of recordsOfKinds(elements, [RAFTER_INSULATION_KIND])) {
    if (!isLiveElement(el) || el.id === roofId) continue;
    const solid = RAFTER_INSULATION_ROW.solid?.(el, { elements, floorMm: 0 });
    if (solid?.form !== "prisms" || solid.blocks.length === 0) continue;
    const pieces = solid.blocks.map(b => loftConvex(
      b.outline.map(pt => ({ x: pt.x, y: pt.y, z: tiltedZ(b.z0, b.tilt0, pt) })),
      b.outline.map(pt => ({ x: pt.x, y: pt.y, z: tiltedZ(b.z1, b.tilt1, pt) })),
    ));
    const box = aabbOfPoints(pieces.flatMap(p => p.points));
    if (!aabbOverlap(faceBounds, box)) continue;
    out.push({ id: el.id, category: "insulation", shape: { role: "architecture", box, pieces: () => pieces } });
  }
  for (const el of recordsOfKinds(elements, OTHER_OBSTRUCTION_KINDS)) push(el, "other");
  return out;
}

interface RoofEdgeSpan {
  readonly hasOverlap: boolean;
  readonly startStraight: boolean;
  readonly startS: number | null;
  readonly endStraight: boolean;
  readonly endS: number | null;
}

function analyzeRoofFaceStrip(
  faceOutline: readonly Vec2[],
  faceConvex: ConvexPieces,
  u: Vec2,
  across: Vec2,
  innerA: number,
  innerB: number,
  faceMinU: number,
  faceMaxU: number,
): RoofEdgeSpan {
  const sLo = faceMinU - 10;
  const sHi = faceMaxU + 10;
  const stripRect: readonly Vec2[] = [
    planPointAt(u, across, innerA, sLo),
    planPointAt(u, across, innerB, sLo),
    planPointAt(u, across, innerB, sHi),
    planPointAt(u, across, innerA, sHi),
  ];
  const clipped = clipPolygonToPieces(stripRect, faceConvex);
  if (!clipped.length) {
    return { hasOverlap: false, startStraight: false, startS: null, endStraight: false, endS: null };
  }
  let clippedMin = Infinity;
  let clippedMax = -Infinity;
  for (const piece of clipped) {
    for (const p of piece) {
      const s = dot(p, u);
      if (s < clippedMin) clippedMin = s;
      if (s > clippedMax) clippedMax = s;
    }
  }
  if (!(clippedMax - clippedMin > RAFTER_EPS)) {
    return { hasOverlap: false, startStraight: false, startS: null, endStraight: false, endS: null };
  }

  const lineStartA = planPointAt(u, across, innerA, sLo);
  const lineEndA = planPointAt(u, across, innerA, sHi);
  const lineStartB = planPointAt(u, across, innerB, sLo);
  const lineEndB = planPointAt(u, across, innerB, sHi);
  const spansA = faceCoverSpans(faceOutline, lineStartA, lineEndA);
  const spansB = faceCoverSpans(faceOutline, lineStartB, lineEndB);
  const minA = spansA.length ? sLo + Math.min(...spansA.map(([s0]) => s0)) : null;
  const maxA = spansA.length ? sLo + Math.max(...spansA.map(([, s1]) => s1)) : null;
  const minB = spansB.length ? sLo + Math.min(...spansB.map(([s0]) => s0)) : null;
  const maxB = spansB.length ? sLo + Math.max(...spansB.map(([, s1]) => s1)) : null;

  const probe = Math.min(1, (clippedMax - clippedMin) / 4);
  let startStraight = false;
  let startS: number | null = null;
  if (minA !== null && minB !== null && Math.abs(minA - minB) <= RAFTER_EPS && Math.abs(minA - clippedMin) <= RAFTER_EPS) {
    const s = (minA + minB) / 2;
    const band: readonly Vec2[] = [
      planPointAt(u, across, innerA, s),
      planPointAt(u, across, innerB, s),
      planPointAt(u, across, innerB, s + probe),
      planPointAt(u, across, innerA, s + probe),
    ];
    if (coveredByPolygon(band, faceOutline)) {
      startStraight = true;
      startS = s;
    }
  }

  let endStraight = false;
  let endS: number | null = null;
  if (maxA !== null && maxB !== null && Math.abs(maxA - maxB) <= RAFTER_EPS && Math.abs(maxA - clippedMax) <= RAFTER_EPS) {
    const s = (maxA + maxB) / 2;
    const band: readonly Vec2[] = [
      planPointAt(u, across, innerA, s - probe),
      planPointAt(u, across, innerB, s - probe),
      planPointAt(u, across, innerB, s),
      planPointAt(u, across, innerA, s),
    ];
    if (coveredByPolygon(band, faceOutline)) {
      endStraight = true;
      endS = s;
    }
  }

  return { hasOverlap: true, startStraight, startS, endStraight, endS };
}

function resolveEndFraming(
  side: "start" | "end",
  transverseBeams: readonly TransverseBeam[],
  innerA: number,
  innerB: number,
  overlapMin: number,
  overlapMax: number,
  bayZ0At: (pt: Vec2) => number,
  bayZTopAt: (pt: Vec2) => number,
  u: Vec2,
  across: Vec2,
): { readonly s: number; readonly elementId: string } | null {
  const midAcross = (innerA + innerB) / 2;
  let best: { readonly s: number; readonly elementId: string } | null = null;
  for (const tb of transverseBeams) {
    if (tb.acrossMin > innerA + RAFTER_EPS || tb.acrossMax < innerB - RAFTER_EPS) continue;
    const matchesEnd = side === "start"
      ? tb.sMin <= overlapMin + RAFTER_EPS && tb.sMax >= overlapMin - RAFTER_EPS && tb.sMax < overlapMax - RAFTER_EPS
      : tb.sMax >= overlapMax - RAFTER_EPS && tb.sMin <= overlapMax + RAFTER_EPS && tb.sMin > overlapMin + RAFTER_EPS;
    if (!matchesEnd) continue;
    const candidateS = side === "start" ? tb.sMax : tb.sMin;
    const probeS = Math.min(overlapMax, Math.max(overlapMin, candidateS));
    const probePt = planPointAt(u, across, midAcross, probeS);
    const beamZ0 = tiltedZ(tb.block.z0, tb.block.tilt0, probePt);
    const beamZ1 = tiltedZ(tb.block.z1, tb.block.tilt1, probePt);
    const bayZ0 = bayZ0At(probePt);
    const bayZTop = bayZTopAt(probePt);
    if (!(beamZ1 > bayZ0 + RAFTER_EPS && beamZ0 < bayZTop - RAFTER_EPS)) continue;
    if (!best || (side === "start" ? candidateS > best.s : candidateS < best.s)) {
      best = { s: candidateS, elementId: tb.id };
    }
  }
  return best;
}

function makeReviewBay(
  index: number,
  rafters: readonly [string, string],
  reasons: readonly RafterBayReviewReason[],
  clearWidthMm: number | null = null,
): DetectedRafterBay {
  return {
    index,
    status: "needs_review",
    rafters,
    clearWidthMm,
    clearLengthMm: null,
    availableDepthMm: null,
    startBoundary: { source: "missing" },
    endBoundary: { source: "missing" },
    reasons,
  };
}

/**
 * Read-only detection of candidate insulation bays between straight, parallel rafters on a
 * selected planar roof face. Never mutates the model. Each unambiguous candidate carries a
 * `placement` payload ready for `building.rafterInsulation(ctx, { ...bay.placement, material, thickness })`.
 */
export function detectRafterInsulationBays(
  elements: Elements,
  spec: DetectRafterInsulationBaysInput,
): RafterInsulationBaysPreview {
  const resolved = resolveRoofFace(elements, spec.roof, spec.facetIndex);
  if (typeof resolved === "string") throw new Error(resolved);
  const { roof, level, facetIndex, acrossZones, face } = resolved;

  const slopeMag = Math.hypot(face.rise.x, face.rise.y);
  const isSloped = slopeMag > 1e-6;
  const uphill: Vec2 | null = isSloped ? { x: face.rise.x / slopeMag, y: face.rise.y / slopeMag } : null;
  const excludedRafters: ExcludedRafterNote[] = [];
  const notes: RafterBayReviewReason[] = [];

  let alignedRafters: ResolvedRafter[] = [];
  let primaryU: Vec2 | null = uphill;
  const explicitIds = spec.rafters !== undefined ? [...new Set(spec.rafters)] : null;
  const invalidExplicitIds: string[] = [];
  const skewedRafters: ResolvedRafter[] = [];

  if (explicitIds !== null) {
    const valid: ResolvedRafter[] = [];
    for (const id of explicitIds) {
      const el = elements[id];
      if (!isLiveElement(el)) {
        excludedRafters.push({ id, code: "missing_element", message: `Element ${id} was not found in the model.` });
        invalidExplicitIds.push(id);
        continue;
      }
      if (el.kind !== "beam") {
        excludedRafters.push({ id, code: "not_a_beam", message: `Element ${id} is ${el.kind}, not a beam rafter.` });
        invalidExplicitIds.push(id);
        continue;
      }
      const r = resolveRafter(elements, id);
      if (!r) {
        excludedRafters.push({ id, code: "invalid_rafter", message: `Beam ${id} lacks stated dimensions or a straight, centred beam section.` });
        invalidExplicitIds.push(id);
        continue;
      }
      valid.push(r);
    }

    if (!primaryU && valid.length > 0) {
      const edgeAxis = explicitEdgeAxis(spec.startEdge) ?? explicitEdgeAxis(spec.endEdge);
      if (edgeAxis && valid.some(r => isParallel(r.axis, edgeAxis))) {
        primaryU = canonicalAxis(edgeAxis, null);
      } else {
        const groups: ResolvedRafter[][] = [];
        for (const r of valid) {
          const g = groups.find(list => list[0] !== undefined && isParallel(list[0].axis, r.axis));
          if (g) g.push(r);
          else groups.push([r]);
        }
        groups.sort((a, b) => b.length - a.length);
        const lead = groups[0]?.[0];
        if (lead) primaryU = canonicalAxis(lead.axis, null);
      }
    }

    if (primaryU) {
      for (const r of valid) {
        if (isParallel(r.axis, primaryU)) {
          alignedRafters.push(r);
        } else {
          skewedRafters.push(r);
          excludedRafters.push({
            id: r.beam.id,
            code: "non_parallel_rafter",
            message: isSloped
              ? `Beam ${r.beam.id} is not parallel to the selected roof face slope; only straight parallel rafters are supported.`
              : `Beam ${r.beam.id} is not parallel to the primary rafter direction; only straight parallel rafters are supported.`,
          });
        }
      }
    }

    if (alignedRafters.length < 2) {
      const bays: DetectedRafterBay[] = [];
      const firstValid = alignedRafters[0] ?? valid[0];
      const firstSkewed = skewedRafters[0];
      const explicitFirst = explicitIds[0];
      const explicitSecond = explicitIds[1];
      if (valid.length >= 2 && firstValid && firstSkewed) {
        bays.push(makeReviewBay(0, [firstValid.beam.id, firstSkewed.beam.id], [{
          code: "non_parallel_rafters",
          message: `Rafters ${firstValid.beam.id} and ${firstSkewed.beam.id} are not parallel; only straight parallel rafters are supported.`,
          elementIds: [firstValid.beam.id, firstSkewed.beam.id],
        }]));
      } else if (explicitFirst !== undefined && explicitSecond !== undefined && invalidExplicitIds.length >= 1) {
        bays.push(makeReviewBay(0, [explicitFirst, explicitSecond], [{
          code: "invalid_rafter",
          message: `Cannot form a bay because rafter(s) ${invalidExplicitIds.join(", ")} are missing or lack valid straight beam geometry.`,
          elementIds: invalidExplicitIds,
        }]));
      } else {
        notes.push({
          code: "insufficient_rafters",
          message: "At least two straight parallel rafters are needed to form an insulation bay.",
        });
      }
      return {
        roof: roof.id,
        facetIndex,
        rafters: alignedRafters.map(r => r.beam.id),
        bays,
        candidates: [],
        needsReview: bays,
        excludedRafters,
        notes,
      };
    }
  } else {
    // Auto-discover existing beams belonging to the selected roof face.
    const faceBox = polygonBounds(face.outline);
    const flatCandidates: ResolvedRafter[] = [];
    for (const el of elementsOfKind(elements, "beam")) {
      if (!isLiveElement(el)) continue;
      const minX = Math.min(el.start.x, el.end.x) - 500;
      const maxX = Math.max(el.start.x, el.end.x) + 500;
      const minY = Math.min(el.start.y, el.end.y) - 500;
      const maxY = Math.max(el.start.y, el.end.y) + 500;
      if (faceBox && (maxX < faceBox.min.x || minX > faceBox.max.x || maxY < faceBox.min.y || minY > faceBox.max.y)) continue;
      const r = resolveRafter(elements, el.id);
      if (!r) {
        const midLine = beamOverlapsFace(face.outline, el.start, el.end);
        // Flag display-only / rolled beams on the roof's own level overlapping the face.
        if (midLine && el.placement?.levelId === roof.levelId) {
          excludedRafters.push({
            id: el.id,
            code: "invalid_rafter",
            message: `Beam ${el.id} overlaps the roof face but lacks stated dimensions or a straight, centred beam section.`,
          });
        }
        continue;
      }
      const mid = beamOverlapsFace(face.outline, el.start, el.end, r.halfWidth);
      if (!mid) continue;
      if (!beamNearRoofFace(r, mid, level.elevationMm, roof, face, acrossZones)) continue;
      if (isSloped && uphill) {
        const slopeAlongUphill = beamSlopeAlong(r, uphill);
        if (isParallel(r.axis, uphill)) {
          if (Math.abs(slopeAlongUphill - slopeMag) <= SLOPE_TOL) {
            alignedRafters.push(r);
          }
        } else if (Math.abs(dot(r.axis, uphill)) > PARALLEL_PERP_TOL) {
          const expectedSlope = dot(face.rise, r.axis);
          if (Math.abs(beamSlopeAlong(r, r.axis) - expectedSlope) <= 0.15) {
            skewedRafters.push(r);
            excludedRafters.push({
              id: el.id,
              code: "non_parallel_rafter",
              message: `Beam ${el.id} runs diagonally across the roof slope; only straight parallel rafters are supported.`,
            });
          }
        }
      } else {
        const rise = r.block.tilt0?.rise ?? { x: 0, y: 0 };
        if (Math.hypot(rise.x, rise.y) <= SLOPE_TOL) {
          flatCandidates.push(r);
        }
      }
    }

    if (!isSloped) {
      const edgeAxis = explicitEdgeAxis(spec.startEdge) ?? explicitEdgeAxis(spec.endEdge);
      if (edgeAxis) {
        const axis = canonicalAxis(edgeAxis, null);
        primaryU = axis;
        alignedRafters = flatCandidates.filter(r => isParallel(r.axis, axis));
      } else {
        const groups: ResolvedRafter[][] = [];
        for (const r of flatCandidates) {
          const g = groups.find(list => list[0] !== undefined && isParallel(list[0].axis, r.axis));
          if (g) g.push(r);
          else groups.push([r]);
        }
        const multiGroups = groups.filter(g => g.length >= 2);
        if (multiGroups.length > 1) {
          notes.push({
            code: "ambiguous_rafter_direction",
            message: "Multiple framing directions exist on this flat roof face; pass rafters or explicit startEdge/endEdge to choose the bay direction.",
          });
          return {
            roof: roof.id,
            facetIndex,
            rafters: [],
            bays: [],
            candidates: [],
            needsReview: [],
            excludedRafters,
            notes,
          };
        }
        const chosenGroup = multiGroups[0] ?? (groups.length === 1 ? groups[0] : undefined);
        const lead = chosenGroup?.[0];
        if (chosenGroup && lead) {
          primaryU = canonicalAxis(lead.axis, null);
          alignedRafters = chosenGroup;
        }
      }
    }

    if (!primaryU || alignedRafters.length < 2) {
      const bays: DetectedRafterBay[] = [];
      const loneAligned = alignedRafters[0];
      const loneSkewed = skewedRafters[0];
      if (alignedRafters.length === 1 && loneAligned && loneSkewed) {
        bays.push(makeReviewBay(0, [loneAligned.beam.id, loneSkewed.beam.id], [{
          code: "non_parallel_rafters",
          message: `Beam ${loneSkewed.beam.id} is not parallel to rafter ${loneAligned.beam.id}.`,
          elementIds: [loneAligned.beam.id, loneSkewed.beam.id],
        }]));
      } else {
        notes.push({
          code: "insufficient_rafters",
          message: "Fewer than two straight parallel rafters were found on the selected roof face.",
        });
      }
      return {
        roof: roof.id,
        facetIndex,
        rafters: alignedRafters.map(r => r.beam.id),
        bays,
        candidates: [],
        needsReview: bays,
        excludedRafters,
        notes,
      };
    }
  }

  if (!primaryU) {
    return {
      roof: roof.id,
      facetIndex,
      rafters: [],
      bays: [],
      candidates: [],
      needsReview: [],
      excludedRafters,
      notes,
    };
  }

  const u = canonicalAxis(primaryU, uphill);
  const across = acrossOf(u);
  const projected = alignedRafters
    .map(r => projectRafter(r, u, across))
    .sort((a, b) => a.coord - b.coord || a.sMin - b.sMin || a.beam.id.localeCompare(b.beam.id));

  // Group collinear end-to-end rafters into framing lines across the slope,
  // while surfacing duplicate/overlapping rafters on the same line.
  const lines: ProjectedRafter[][] = [];
  const sameLinePairs: (readonly [ProjectedRafter, ProjectedRafter])[] = [];
  for (const r of projected) {
    const line = lines.length ? lines[lines.length - 1] : undefined;
    const head = line?.[0];
    if (line && head && Math.abs(r.coord - head.coord) <= RAFTER_EPS) {
      for (const prev of line) {
        if (Math.min(prev.sMax, r.sMax) - Math.max(prev.sMin, r.sMin) > RAFTER_EPS) {
          sameLinePairs.push([prev, r]);
        }
      }
      line.push(r);
    } else {
      lines.push([r]);
    }
  }

  const pairs: (readonly [ProjectedRafter, ProjectedRafter])[] = [...sameLinePairs];
  for (let i = 0; i < lines.length - 1; i++) {
    const leftLine = lines[i];
    const rightLine = lines[i + 1];
    if (!leftLine || !rightLine) continue;
    let added = 0;
    for (const a of leftLine) {
      for (const b of rightLine) {
        if (Math.min(a.sMax, b.sMax) - Math.max(a.sMin, b.sMin) > RAFTER_EPS) {
          pairs.push([a, b]);
          added++;
        }
      }
    }
    const leftFirst = leftLine[0];
    const rightFirst = rightLine[0];
    if (added === 0 && leftFirst && rightFirst) {
      pairs.push([leftFirst, rightFirst]);
    }
  }

  // Precompute roof face geometry, transverse beams, and local obstruction cache ONCE.
  const faceConvex = decomposePolygonConvex(face.outline);
  const faceUs = face.outline.map(p => dot(p, u));
  const faceMinU = Math.min(...faceUs);
  const faceMaxU = Math.max(...faceUs);
  const transverseBeams = collectTransverseBeams(elements, u, across, face.outline, level.elevationMm, roof, face, acrossZones);

  const faceBox2d = polygonBounds(face.outline) ?? { min: { x: -Infinity, y: -Infinity }, max: { x: Infinity, y: Infinity } };
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of face.outline) {
    const zRoof = roofUndersideAt(level.elevationMm, roof, face, acrossZones, p);
    if (zRoof > maxZ) maxZ = zRoof;
    if (zRoof < minZ) minZ = zRoof;
  }
  for (const r of projected) {
    for (const pt of [r.beam.start, r.beam.end]) {
      const z0 = tiltedZ(r.block.z0, r.block.tilt0, pt);
      const z1 = tiltedZ(r.block.z1, r.block.tilt1, pt);
      if (z0 < minZ) minZ = z0;
      if (z1 > maxZ) maxZ = z1;
    }
  }
  const faceBounds: Aabb = {
    min: { x: faceBox2d.min.x - 50, y: faceBox2d.min.y - 50, z: minZ - 50 },
    max: { x: faceBox2d.max.x + 50, y: faceBox2d.max.y + 50, z: maxZ + 50 },
  };
  const obstructions = collectObstructions(elements, roof.id, faceBounds);

  const widthSecant = Math.hypot(1, dot(across, face.rise));
  const lengthSecant = Math.hypot(1, dot(u, face.rise));
  const normalSecant = Math.hypot(1, face.rise.x, face.rise.y);

  const bays: DetectedRafterBay[] = pairs.map(([a, b], index): DetectedRafterBay => {
    const reasons: RafterBayReviewReason[] = [];
    const innerA = a.coord + a.halfWidth;
    const innerB = b.coord - b.halfWidth;
    const planClearWidthMm = innerB - innerA;
    const clearWidthMm = round3(planClearWidthMm * widthSecant);
    const hasWidth = planClearWidthMm > RAFTER_EPS;
    if (!hasWidth) {
      reasons.push({
        code: "no_clear_gap",
        message: `Rafters ${a.beam.id} and ${b.beam.id} overlap or leave no clear gap between their inner faces.`,
        elementIds: [a.beam.id, b.beam.id],
      });
    }

    const overlapMin = Math.max(a.sMin, b.sMin);
    const overlapMax = Math.min(a.sMax, b.sMax);
    const hasOverlap = overlapMax - overlapMin > RAFTER_EPS;
    if (!hasOverlap) {
      reasons.push({
        code: "no_rafter_overlap",
        message: `Rafters ${a.beam.id} and ${b.beam.id} do not overlap along the slope.`,
        elementIds: [a.beam.id, b.beam.id],
      });
    }

    // Check rafter underside coplanarity & available vertical depth across the overlap.
    const refS = hasOverlap ? (overlapMin + overlapMax) / 2 : a.sMin;
    const refPt = planPointAt(u, across, hasWidth ? innerA : a.coord, refS);
    const refZ0 = tiltedZ(a.block.z0, a.block.tilt0, refPt);
    const bayBottomAt = (pt: Vec2): number => tiltedZ(refZ0, { at: refPt, rise: face.rise }, pt);

    const checkPts: readonly Vec2[] = hasWidth && hasOverlap
      ? [
          planPointAt(u, across, innerA, overlapMin),
          planPointAt(u, across, innerB, overlapMin),
          planPointAt(u, across, innerB, overlapMax),
          planPointAt(u, across, innerA, overlapMax),
        ]
      : [a.beam.start, a.beam.end, b.beam.start, b.beam.end];

    let undersideMatches = true;
    for (const { block: beam } of [a, b]) {
      if (checkPts.some(pt => Math.abs(bayBottomAt(pt) - tiltedZ(beam.z0, beam.tilt0, pt)) > RAFTER_EPS)) {
        undersideMatches = false;
      }
    }
    if (!undersideMatches) {
      reasons.push({
        code: "mismatched_underside",
        message: acrossZones
          ? "For sloping rafters choose one slope zone by its facetIndex."
          : `Rafters ${a.beam.id} and ${b.beam.id} do not share one underside plane parallel to the selected roof face.`,
        elementIds: [a.beam.id, b.beam.id],
      });
    }

    const rafterVerticalDepth = Math.min(a.block.z1 - a.block.z0, b.block.z1 - b.block.z0);
    const minRoofClearance = (pts: readonly Vec2[]) =>
      Math.min(rafterVerticalDepth, ...pts.map(pt => roofUndersideAt(level.elevationMm, roof, face, acrossZones, pt) - bayBottomAt(pt)));

    let verticalClearance = undersideMatches ? minRoofClearance(checkPts) : 0;
    const bayTopAt = (pt: Vec2): number => bayBottomAt(pt) + Math.max(0, verticalClearance);

    // Resolve start and end boundaries.
    const strip = hasWidth
      ? analyzeRoofFaceStrip(face.outline, faceConvex, u, across, innerA, innerB, faceMinU, faceMaxU)
      : { hasOverlap: false, startStraight: false, startS: null, endStraight: false, endS: null };

    const resolveSide = (
      side: "start" | "end",
      explicit: readonly [Vec2, Vec2] | undefined,
    ): { readonly source: RafterBayBoundarySource; readonly s: number | null; readonly elementId?: string } => {
      const missingCode: RafterBayReviewCode = side === "start" ? "missing_start_boundary" : "missing_end_boundary";
      const unclearCode: RafterBayReviewCode = side === "start" ? "unclear_start_boundary" : "unclear_end_boundary";

      if (explicit) {
        const [e0, e1] = explicit;
        if (distance(e0, e1) <= RAFTER_EPS || Math.abs(dot(sub(e1, e0), u)) > RAFTER_EPS) {
          reasons.push({
            code: unclearCode,
            message: `Explicit ${side}Edge must be a nonzero segment perpendicular to the rafters in plan.`,
          });
          return { source: "missing", s: null };
        }
        const ea0 = dot(e0, across);
        const ea1 = dot(e1, across);
        const eAcrossMin = Math.min(ea0, ea1);
        const eAcrossMax = Math.max(ea0, ea1);
        if (hasWidth && (eAcrossMin > innerA + RAFTER_EPS || eAcrossMax < innerB - RAFTER_EPS)) {
          reasons.push({
            code: missingCode,
            message: `Explicit ${side}Edge does not span across the inner faces of rafters ${a.beam.id} and ${b.beam.id}.`,
          });
          return { source: "missing", s: null };
        }
        const s = (dot(e0, u) + dot(e1, u)) / 2;
        if (hasOverlap && (s < overlapMin - RAFTER_EPS || s > overlapMax + RAFTER_EPS)) {
          reasons.push({
            code: "boundary_outside_rafters",
            message: `Explicit ${side}Edge lies outside the common length of rafters ${a.beam.id} and ${b.beam.id}.`,
            elementIds: [a.beam.id, b.beam.id],
          });
        }
        return { source: "explicit", s };
      }

      if (!hasWidth || !hasOverlap) {
        return { source: "missing", s: null };
      }

      // 1. Check unambiguous transverse framing beam at this end of the rafter overlap.
      const framing = resolveEndFraming(
        side, transverseBeams, innerA, innerB, overlapMin, overlapMax, bayBottomAt, bayTopAt, u, across,
      );
      if (framing) {
        return { source: "framing_boundary", s: framing.s, elementId: framing.elementId };
      }

      // 2. Check straight perpendicular roof face edge reached by both rafters.
      if (!strip.hasOverlap) {
        reasons.push({
          code: "outside_roof_face",
          message: `Bay between ${a.beam.id} and ${b.beam.id} does not overlap the selected roof face.`,
          elementIds: [a.beam.id, b.beam.id],
        });
        return { source: "missing", s: null };
      }

      const edgeStraight = side === "start" ? strip.startStraight : strip.endStraight;
      const edgeS = side === "start" ? strip.startS : strip.endS;
      if (!edgeStraight || edgeS === null) {
        reasons.push({
          code: unclearCode,
          message: `Roof face ${side} boundary is skewed or stepped across the bay between ${a.beam.id} and ${b.beam.id}; provide an explicit ${side}Edge.`,
          elementIds: [a.beam.id, b.beam.id],
        });
        return { source: "missing", s: null };
      }

      const reachesEdge = side === "start"
        ? overlapMin <= edgeS + RAFTER_EPS
        : overlapMax >= edgeS - RAFTER_EPS;
      if (!reachesEdge) {
        reasons.push({
          code: missingCode,
          message: `No explicit ${side}Edge, transverse end framing, or aligned roof face edge closes the ${side} of the bay between ${a.beam.id} and ${b.beam.id}.`,
          elementIds: [a.beam.id, b.beam.id],
        });
        return { source: "missing", s: null };
      }

      return { source: "roof_edge", s: edgeS };
    };

    let startRes = resolveSide("start", spec.startEdge);
    let endRes = resolveSide("end", spec.endEdge);

    // If both explicit edges were given in downhill order, normalize so startS < endS.
    if (startRes.source === "explicit" && endRes.source === "explicit" && startRes.s !== null && endRes.s !== null && startRes.s > endRes.s + RAFTER_EPS) {
      const tmp = startRes;
      startRes = endRes;
      endRes = tmp;
    }

    let startEdgeVec: readonly [Vec2, Vec2] | undefined = hasWidth && startRes.s !== null
      ? [roundVec2(planPointAt(u, across, innerA, startRes.s)), roundVec2(planPointAt(u, across, innerB, startRes.s))]
      : undefined;
    let endEdgeVec: readonly [Vec2, Vec2] | undefined = hasWidth && endRes.s !== null
      ? [roundVec2(planPointAt(u, across, innerA, endRes.s)), roundVec2(planPointAt(u, across, innerB, endRes.s))]
      : undefined;

    // On rotated roofs, 0.001 mm coordinate rounding on a roof-edge boundary can leave
    // a sub-micron sliver outside face.outline. Pull roof_edge ends inward by 0.002 mm
    // only when needed so axis-aligned edges remain exact and rotated bays stay inside.
    if (hasWidth && startEdgeVec && endEdgeVec && startRes.s !== null && endRes.s !== null && endRes.s - startRes.s > RAFTER_EPS) {
      const initialOutline: readonly Vec2[] = [startEdgeVec[0], startEdgeVec[1], endEdgeVec[1], endEdgeVec[0]];
      if ((!coveredByPolygon(initialOutline, face.outline) || !coveredByPolygon(initialOutline, roof.outline)) &&
          (startRes.source === "roof_edge" || endRes.source === "roof_edge")) {
        const inset = 0.002;
        const nextStartS = startRes.source === "roof_edge" ? startRes.s + inset : startRes.s;
        const nextEndS = endRes.source === "roof_edge" ? endRes.s - inset : endRes.s;
        if (nextEndS - nextStartS > RAFTER_EPS) {
          const nextStartEdge: readonly [Vec2, Vec2] = [roundVec2(planPointAt(u, across, innerA, nextStartS)), roundVec2(planPointAt(u, across, innerB, nextStartS))];
          const nextEndEdge: readonly [Vec2, Vec2] = [roundVec2(planPointAt(u, across, innerA, nextEndS)), roundVec2(planPointAt(u, across, innerB, nextEndS))];
          const nudgedOutline: readonly Vec2[] = [nextStartEdge[0], nextStartEdge[1], nextEndEdge[1], nextEndEdge[0]];
          if (coveredByPolygon(nudgedOutline, face.outline) && coveredByPolygon(nudgedOutline, roof.outline)) {
            startRes = { ...startRes, s: nextStartS };
            endRes = { ...endRes, s: nextEndS };
            startEdgeVec = nextStartEdge;
            endEdgeVec = nextEndEdge;
          }
        }
      }
    }

    const startBoundary: RafterBayBoundary = {
      source: startRes.source,
      ...(startRes.elementId ? { elementId: startRes.elementId } : {}),
      ...(startEdgeVec ? { edge: startEdgeVec } : {}),
    };
    const endBoundary: RafterBayBoundary = {
      source: endRes.source,
      ...(endRes.elementId ? { elementId: endRes.elementId } : {}),
      ...(endEdgeVec ? { edge: endEdgeVec } : {}),
    };

    let clearLengthMm: number | null = null;
    let availableDepthMm: number | null = undersideMatches ? (verticalClearance > RAFTER_EPS ? round3(verticalClearance / normalSecant) : 0) : null;
    let outline: readonly Vec2[] | undefined;

    if (hasWidth && startEdgeVec && endEdgeVec && startRes.s !== null && endRes.s !== null) {
      const planLengthMm = endRes.s - startRes.s;
      if (planLengthMm <= RAFTER_EPS) {
        reasons.push({
          code: "empty_span",
          message: `Start and end boundaries leave no clear length between rafters ${a.beam.id} and ${b.beam.id}.`,
          elementIds: [a.beam.id, b.beam.id],
        });
      } else {
        clearLengthMm = round3(planLengthMm * lengthSecant);
        const [p0, p1] = startEdgeVec;
        const [p3, p2] = endEdgeVec;
        outline = [p0, p1, p2, p3];

        if (!coveredByPolygon(outline, face.outline) || !coveredByPolygon(outline, roof.outline)) {
          reasons.push({
            code: "outside_roof_face",
            message: `Candidate bay between ${a.beam.id} and ${b.beam.id} extends outside the selected roof face.`,
            elementIds: [a.beam.id, b.beam.id],
          });
        }

        const openings = roofOpeningOverlap(elements, roof, outline);
        if (openings.crossesHole) {
          reasons.push({
            code: "roof_opening",
            message: `Bay between ${a.beam.id} and ${b.beam.id} intersects a roof opening.`,
            elementIds: [roof.id],
          });
        }
        if (openings.voidIds.length > 0) {
          reasons.push({
            code: "roof_opening",
            message: `Bay between ${a.beam.id} and ${b.beam.id} intersects hosted roof opening(s): ${openings.voidIds.join(", ")}.`,
            elementIds: openings.voidIds,
          });
        }
        if (openings.unmeasuredVoidIds.length > 0) {
          reasons.push({
            code: "roof_opening",
            message: `Roof ${roof.id} hosts unmeasured opening void(s) (${openings.unmeasuredVoidIds.join(", ")}); cannot verify bay clearance.`,
            elementIds: openings.unmeasuredVoidIds,
          });
        }

        if (undersideMatches) {
          verticalClearance = minRoofClearance(outline);
          availableDepthMm = verticalClearance > RAFTER_EPS ? round3(verticalClearance / normalSecant) : 0;
          if (verticalClearance <= RAFTER_EPS) {
            reasons.push({
              code: "no_vertical_clearance",
              message: `No clear depth exists between the undersides of rafters ${a.beam.id}, ${b.beam.id} and the roof underside.`,
              elementIds: [a.beam.id, b.beam.id],
            });
          } else {
            const bottom3 = outline.map(pt => ({ ...pt, z: bayBottomAt(pt) }));
            const top3 = outline.map(pt => ({ ...pt, z: bayBottomAt(pt) + verticalClearance }));
            const cavitySolid = loftConvex(bottom3, top3);
            const cavityBounds = aabbOfPoints(cavitySolid.points);

            const framingIds: string[] = [];
            const insulationIds: string[] = [];
            const otherIds: string[] = [];
            for (const entry of obstructions) {
              if (entry.id === a.beam.id || entry.id === b.beam.id) continue;
              if (!aabbOverlap(cavityBounds, entry.shape.box)) continue;
              if (!entry.shape.pieces().some(piece => penetration(cavitySolid, piece) > RAFTER_EPS)) continue;
              if (entry.category === "framing") framingIds.push(entry.id);
              else if (entry.category === "insulation") insulationIds.push(entry.id);
              else otherIds.push(entry.id);
            }
            if (framingIds.length > 0) {
              reasons.push({
                code: "framing_obstruction",
                message: `Bay between ${a.beam.id} and ${b.beam.id} is obstructed by framing: ${framingIds.join(", ")}.`,
                elementIds: framingIds,
              });
            }
            if (insulationIds.length > 0) {
              reasons.push({
                code: "existing_insulation",
                message: `Bay between ${a.beam.id} and ${b.beam.id} overlaps existing rafter insulation: ${insulationIds.join(", ")}.`,
                elementIds: insulationIds,
              });
            }
            if (otherIds.length > 0) {
              reasons.push({
                code: "obstruction",
                message: `Bay between ${a.beam.id} and ${b.beam.id} is obstructed by element(s): ${otherIds.join(", ")}.`,
                elementIds: otherIds,
              });
            }
          }
        }
      }
    } else if (undersideMatches && verticalClearance <= RAFTER_EPS) {
      reasons.push({
        code: "no_vertical_clearance",
        message: `No clear depth exists between the undersides of rafters ${a.beam.id}, ${b.beam.id} and the roof underside.`,
        elementIds: [a.beam.id, b.beam.id],
      });
    }

    const status: RafterBayStatus = reasons.length === 0 ? "candidate" : "needs_review";
    const placement: RafterBayPlacementInput | undefined = status === "candidate" && startEdgeVec && endEdgeVec
      ? {
          roof: roof.id,
          ...(facetIndex !== null ? { facetIndex } : {}),
          rafters: [a.beam.id, b.beam.id],
          startEdge: [toPlanPoint(startEdgeVec[0]), toPlanPoint(startEdgeVec[1])],
          endEdge: [toPlanPoint(endEdgeVec[0]), toPlanPoint(endEdgeVec[1])],
        }
      : undefined;

    return {
      index,
      status,
      rafters: [a.beam.id, b.beam.id],
      clearWidthMm,
      clearLengthMm,
      availableDepthMm,
      startBoundary,
      endBoundary,
      ...(outline ? { outline } : {}),
      reasons,
      ...(placement ? { placement } : {}),
    };
  });

  return {
    roof: roof.id,
    facetIndex,
    rafters: projected.map(r => r.beam.id),
    bays,
    candidates: bays.filter(b => b.status === "candidate"),
    needsReview: bays.filter(b => b.status === "needs_review"),
    excludedRafters,
    notes,
  };
}
