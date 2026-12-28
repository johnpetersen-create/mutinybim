// SPDX-License-Identifier: Apache-2.0
import type { Vec2 } from "@permitzip/bim-kernel";
import { surfacePointsMm, tinBoundaryEdges } from "./contours";
import type { GradingSurface } from "./surfaces";

/** The cut used by the wall solid, in wall stations and absolute elevations. */
export interface WallTerrainOpening {
  readonly elementId: string;
  readonly fromMm: number;
  readonly toMm: number;
  readonly sillMm: number;
  readonly headMm: number;
}

export interface WallOpeningSpan {
  readonly kind: "opening";
  readonly elementId: string;
  readonly fromMm: number;
  readonly toMm: number;
  readonly stationMm: number;
  readonly distanceMm: null;
  readonly elevationMm: null;
}

export interface WallTerrainFace {
  /** Endpoints of the actual wall face, in the same direction as the wall. */
  readonly start: Vec2;
  readonly end: Vec2;
  readonly side: "left" | "right";
  readonly fromMm: number;
  readonly toMm: number;
  /** Station from the start of the full wall, and absolute elevations in mm. */
  readonly profile: readonly { stationMm: number; baseMm: number; topMm: number }[];
  readonly openings?: readonly WallTerrainOpening[];
  readonly grade?: readonly { stationMm: number; elevationMm: number }[];
}

export interface WallTerrainSpan {
  readonly kind: "gap" | "uncovered" | "above-wall" | "below-wall" | "grade-high" | "grade-low" | "grade-unavailable";
  readonly fromMm: number;
  readonly toMm: number;
  readonly stationMm: number;
  readonly distanceMm: number | null;
  readonly elevationMm: number | null;
}

const EPS_MM = 1e-6;
type Point = { station: number; outward: number; z: number };
type Edge = { start: Point; end: Point };
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const atStation = (edge: Edge, s: number) => {
  const { start, end } = edge;
  const t = (s - start.station) / (end.station - start.station);
  return { station: s, outward: mix(start.outward, end.outward, t), z: mix(start.z, end.z, t) };
};

/** Clip to the exterior half-plane, preserving the height on every new edge. */
function exteriorPolygon(triangle: readonly [Point, Point, Point]): Point[] {
  const polygon: Point[] = [];
  let previous = triangle[2];
  for (const point of triangle) {
    if ((point.outward < 0) !== (previous.outward < 0)) {
      const t = previous.outward / (previous.outward - point.outward);
      polygon.push({ station: mix(previous.station, point.station, t), outward: 0, z: mix(previous.z, point.z, t) });
    }
    if (point.outward >= 0) polygon.push(point);
    previous = point;
  }
  return polygon;
}

function prepareTin(surface: GradingSurface) {
  const points = surfacePointsMm(surface);
  const faces = surface.faces.filter(f => {
    const a = points[f.a], b = points[f.b], c = points[f.c];
    if (!a || !b || !c) return false;
    const area2 = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    return Math.abs(area2) > 1; // Same degeneracy threshold as gradingSurfaceQuery.
  });
  const boundary = new Set(tinBoundaryEdges(faces).map(e => e.face));
  return { points, faces, boundary };
}
const terrainCache = new WeakMap<GradingSurface, ReturnType<typeof prepareTin>>();

/** Within a projected triangle, its nearest exterior point is piecewise linear in wall station. */
function terrainEdges(surface: GradingSurface, face: WallTerrainFace, length: number): Edge[] {
  const dx = (face.end.x - face.start.x) / length, dy = (face.end.y - face.start.y) / length;
  const sign = face.side === "left" ? 1 : -1;
  let tin = terrainCache.get(surface);
  if (!tin) { tin = prepareTin(surface); terrainCache.set(surface, tin); }
  const points = tin.points.map(p => {
    const x = p.x - face.start.x, y = p.y - face.start.y;
    const outward = sign * (-dy * x + dx * y);
    return { station: dx * x + dy * y, outward: Math.abs(outward) <= EPS_MM ? 0 : outward, z: p.z };
  });
  const edges: Edge[] = [];
  for (const f of tin.faces) {
    const a = points[f.a], b = points[f.b], c = points[f.c];
    if (!a || !b || !c || Math.max(a.outward, b.outward, c.outward) <= 0 ||
        Math.max(a.station, b.station, c.station) <= face.fromMm ||
        Math.min(a.station, b.station, c.station) >= face.toMm) continue;
    // A perpendicular ray first enters solid terrain either at the wall face or at a mesh boundary.
    // Interior triangles that never reach the wall cannot change that first hit.
    if (Math.min(a.outward, b.outward, c.outward) > 0 && !tin.boundary.has(f)) continue;
    const area2 = (b.station - a.station) * (c.outward - a.outward) - (b.outward - a.outward) * (c.station - a.station);
    const polygon = exteriorPolygon(area2 > 0 ? [a, b, c] : [a, c, b]);
    for (let i = 0; i < polygon.length; i++) {
      const start = polygon[i], end = polygon[i + 1] ?? polygon[0];
      if (!start || !end) break;
      // On a CCW ring, the increasing edges face the wall; the interior lies beyond them.
      if (end.station - start.station > EPS_MM && end.station > face.fromMm && start.station < face.toMm) edges.push({ start, end });
    }
  }
  return edges.sort((a, b) => a.start.station - b.start.station);
}

/** At a repeated station, use the profile on the current open interval's side of the step. */
function profileSegment<T extends { stationMm: number }>(knots: readonly T[], mid: number): [T, T] | undefined {
  let lo = 0, hi = knots.length;
  while (lo < hi) {
    const i = (lo + hi) >>> 1;
    const knot = knots[i];
    if (knot && knot.stationMm <= mid) lo = i + 1;
    else hi = i;
  }
  const before = knots[lo - 1], after = knots[lo];
  return before && after ? [before, after] : undefined;
}

function appendSpan(spans: WallTerrainSpan[], span: WallTerrainSpan): void {
  const last = spans[spans.length - 1];
  if (last?.kind !== span.kind || Math.abs(last.toMm - span.fromMm) > EPS_MM) {
    spans.push(span);
    return;
  }
  const witness = (span.distanceMm ?? 0) > (last.distanceMm ?? 0) + EPS_MM ? span : last;
  spans[spans.length - 1] = { ...witness, fromMm: last.fromMm, toMm: span.toMm };
}

/** Split a linear value exactly where it passes a threshold. */
function thresholdCut(cuts: number[], a: number, b: number, threshold: number): void {
  if ((a < threshold && b > threshold) || (a > threshold && b < threshold)) cuts.push((threshold - a) / (b - a));
}

/** Keep a single marked stretch per opening even when it crosses several triangle edges. */
function markOpening(spans: Map<string, WallOpeningSpan[]>, elementId: string, from: number, to: number): void {
  let runs = spans.get(elementId);
  if (!runs) { runs = []; spans.set(elementId, runs); }
  const last = runs[runs.length - 1];
  if (last && Math.abs(last.toMm - from) <= EPS_MM) {
    runs[runs.length - 1] = { ...last, toMm: to, stationMm: (last.fromMm + to) / 2 };
  } else {
    runs.push({ kind: "opening", elementId, fromMm: from, toMm: to, stationMm: (from + to) / 2, distanceMm: null, elevationMm: null });
  }
}

function measureInterval(
  face: WallTerrainFace, from: number, until: number, edge: Edge,
  tolerance: number, contacts: WallTerrainSpan[], grades: WallTerrainSpan[], openingSpans: Map<string, WallOpeningSpan[]>,
): void {
  const mid = (from + until) / 2;
  const profile = profileSegment(face.profile, mid);
  if (!profile) return;
  const [profileFrom, profileTo] = profile;
  const grade = face.grade && profileSegment(face.grade, mid);
  function sample(s: number) {
    const point = atStation(edge, s);
    const t = (s - profileFrom.stationMm) / (profileTo.stationMm - profileFrom.stationMm);
    const gradeDelta = grade && point.z - mix(grade[0].elevationMm, grade[1].elevationMm,
      (s - grade[0].stationMm) / (grade[1].stationMm - grade[0].stationMm));
    return {
      point, below: mix(profileFrom.baseMm, profileTo.baseMm, t) - point.z,
      above: point.z - mix(profileFrom.topMm, profileTo.topMm, t), gradeDelta,
    };
  }
  const a = sample(from), b = sample(until);
  // A grade is comparable only where the TIN actually reaches the wall in plan.
  const atFace = edge.start.outward === 0 && edge.end.outward === 0;
  const cuts = [0, 1];
  thresholdCut(cuts, a.point.outward, b.point.outward, tolerance);
  thresholdCut(cuts, a.below, b.below, tolerance);
  thresholdCut(cuts, a.above, b.above, tolerance);
  // Jambs are already station cuts. Split the ground edge where it crosses a sill or head,
  // even when that edge is set back from the face and there is no ground height on the face.
  const openings = face.openings?.filter(cut => cut.fromMm < mid && cut.toMm > mid);
  for (const cut of openings ?? []) {
    thresholdCut(cuts, a.point.z, b.point.z, cut.sillMm);
    thresholdCut(cuts, a.point.z, b.point.z, cut.headMm);
  }
  if (atFace && a.gradeDelta !== undefined && b.gradeDelta !== undefined) {
    thresholdCut(cuts, a.gradeDelta, b.gradeDelta, tolerance);
    thresholdCut(cuts, a.gradeDelta, b.gradeDelta, -tolerance);
  }
  cuts.sort((x, y) => x - y);
  let lastCut = 0;
  for (const cut of cuts) {
    const lo = mix(from, until, lastCut), hi = mix(from, until, cut);
    lastCut = cut;
    if (hi - lo <= EPS_MM) continue;
    const center = sample((lo + hi) / 2);
    function report(spans: WallTerrainSpan[], kind: WallTerrainSpan["kind"], distance: (v: ReturnType<typeof sample>) => number) {
      const first = sample(lo), last = sample(hi);
      const change = distance(last) - distance(first);
      const worst = Math.abs(change) <= EPS_MM ? center : change > 0 ? last : first;
      appendSpan(spans, { kind, fromMm: lo, toMm: hi, stationMm: worst.point.station, distanceMm: distance(worst), elevationMm: worst.point.z });
    }
    const above = center.above > tolerance + EPS_MM, below = center.below > tolerance + EPS_MM;
    const holes = openings?.filter(cut => center.point.z >= cut.sillMm - EPS_MM && center.point.z <= cut.headMm + EPS_MM);
    if (!above && !below && holes?.length) {
      for (const cut of holes) markOpening(openingSpans, cut.elementId, lo, hi);
    } else if ((above || below) && !atFace) {
      // An exterior triangle at a different height is not evidence of a lateral gap to this wall.
      appendSpan(contacts, { kind: "uncovered", fromMm: lo, toMm: hi, stationMm: center.point.station, distanceMm: null, elevationMm: null });
    } else if (above) report(contacts, "above-wall", v => v.above);
    else if (below) report(contacts, "below-wall", v => v.below);
    else if (center.point.outward > tolerance + EPS_MM) report(contacts, "gap", v => v.point.outward);
    if (!atFace && grade && !above && !below && center.point.outward <= tolerance + EPS_MM) {
      // The setback passes the contact tolerance, but there is no TIN height at the face.
      appendSpan(grades, { kind: "grade-unavailable", fromMm: lo, toMm: hi, stationMm: center.point.station, distanceMm: null, elevationMm: null });
    }

    if (atFace && center.gradeDelta !== undefined && Math.abs(center.gradeDelta) > tolerance + EPS_MM) {
      report(grades, center.gradeDelta > 0 ? "grade-high" : "grade-low", v => Math.abs(v.gradeDelta ?? NaN));
    }
  }
}

/** Measure across a straight wall face against one triangulated height field.
 * For a conforming TIN projected triangle interiors do not overlap: the order
 * of their exterior edges stays fixed between consecutive edge endpoints.
 */
export function measureWallTerrain(surface: GradingSurface, face: WallTerrainFace, toleranceMm: number): (WallTerrainSpan | WallOpeningSpan)[] {
  const length = Math.hypot(face.end.x - face.start.x, face.end.y - face.start.y);
  if (!(length > EPS_MM && face.fromMm >= 0 && face.toMm <= length + EPS_MM && face.toMm > face.fromMm &&
        Number.isFinite(toleranceMm) && toleranceMm >= 0)) return [];
  const edges = terrainEdges(surface, face, length);
  const stations = new Set([face.fromMm, face.toMm]);
  function addStation(s: number) { if (s > face.fromMm && s < face.toMm) stations.add(s); }
  for (const edge of edges) { addStation(edge.start.station); addStation(edge.end.station); }
  for (const knot of face.profile) addStation(knot.stationMm);
  for (const knot of face.grade ?? []) addStation(knot.stationMm);
  for (const cut of face.openings ?? []) { addStation(cut.fromMm); addStation(cut.toMm); }
  const openingSpans = new Map<string, WallOpeningSpan[]>();
  const sorted = [...stations].sort((a, b) => a - b);
  const active = new Set<Edge>(), contacts: WallTerrainSpan[] = [], grades: WallTerrainSpan[] = [];
  let next = 0;
  let lastStation = face.fromMm;
  for (const until of sorted) {
    const from = lastStation, mid = (from + until) / 2;
    lastStation = until;
    if (until - from <= EPS_MM) continue;
    for (let edge = edges[next]; edge && edge.start.station <= mid; edge = edges[++next]) active.add(edge);
    let nearest: Edge | undefined;
    let distance = Infinity;
    for (const edge of active) {
      if (edge.end.station <= mid) { active.delete(edge); continue; }
      const d = atStation(edge, mid).outward;
      if (d < distance) { distance = d; nearest = edge; }
    }
    if (nearest) measureInterval(face, from, until, nearest, toleranceMm, contacts, grades, openingSpans);
    else appendSpan(contacts, { kind: "uncovered", fromMm: from, toMm: until, stationMm: mid, distanceMm: null, elevationMm: null });
  }
  return [...Array.from(openingSpans.values()).flat(), ...contacts, ...grades];
}
