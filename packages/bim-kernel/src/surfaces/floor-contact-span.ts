// SPDX-License-Identifier: Apache-2.0
import { polygonBounds, signedPolygonArea } from "../drawing/polygon-clip";
import { readableSlab, slabIsSloped } from "../placement/slab-top";
import { surfaceBoundPlacement, wallBodyProfile } from "../placement/surface-bind";
import { selfIntersects } from "../spaces/space-geometry";
import type { BimElement, Slab, Vec2, Wall, WallBodyPoint } from "../types";
import { elementLevel, surfaceFaceRow } from "./faces";
import { hasPotentialHostedCut, slabMaterialProblem } from "./floor-junction-clearance";

export type FloorContactEnd = "base" | "top";
export type FloorContactFace = "top" | "underside";
export type FloorContactIntent = "contact_required" | "elevation_only";
export type FloorContactStatus = "clear" | "gap" | "not_required" | "not_verified";
export type UnsupportedContactKind = "beyond_edge" | "over_opening" | "vertical_gap";
export type FloorContactBindingKind =
  | "named_elevation_binding"
  | "implicit_elevation_binding"
  | "other_surface_binding"
  | "unbound";

export interface FloorContactSpanRange {
  readonly startMm: number;
  readonly endMm: number;
}

export interface FloorContactCoverageOptions {
  /** Line end compared against the surface ("base" default, or "top"). */
  readonly end?: FloorContactEnd;
  /** Target surface face. Defaults to the matching surface binding's face, else "top" for base / "underside" for top. */
  readonly face?: FloorContactFace;
  /** Planned vertical offset from the target surface face in mm. Defaults to the matching binding's offset, else 0. */
  readonly offsetMm?: number;
  /** Required station span along the line from its start ("full" default, or `{ startMm, endMm }`). */
  readonly span?: "full" | FloorContactSpanRange;
  /**
   * Explicit contact intent:
   * - `"contact_required"` (default): verifies continuous horizontal + vertical contact over the span (`"clear"` or `"gap"`).
   * - `"elevation_only"`: inspects an ordinary elevation binding without producing a failure (`"not_required"`),
   *   reporting overhanging or unbacked segments as informational measurements.
   */
  readonly intent?: FloorContactIntent;
  /** Vertical clearance tolerance in mm (default 12.7 mm = 1/2 in.). */
  readonly toleranceMm?: number;
}

export interface UnsupportedContactSpan {
  readonly startMm: number;
  readonly endMm: number;
  readonly lengthMm: number;
  readonly kind: UnsupportedContactKind;
  /** Peak vertical deviation in mm for `"vertical_gap"`; 0 for horizontal-absence kinds (`"beyond_edge"`, `"over_opening"`). */
  readonly maxGapMm: number;
  /** Signed vertical deviation (target surface elevation minus line elevation) at the peak point for `"vertical_gap"`. */
  readonly signedDeltaMm?: number;
}

export interface FloorContactWitness {
  readonly kind: UnsupportedContactKind;
  readonly stationMm: number;
  readonly point: Vec2;
  readonly lineElevationMm: number;
  readonly offAxis: boolean;
  readonly spanStartMm: number;
  readonly spanEndMm: number;
  readonly spanLengthMm: number;
  /** Peak vertical deviation in mm for `"vertical_gap"`, or the unsupported span length in mm for `"beyond_edge"` / `"over_opening"`. */
  readonly gapMm: number;
  readonly signedDeltaMm?: number;
}

export interface FloorContactCoverageResult {
  readonly lineId: string | null;
  readonly surfaceId: string | null;
  readonly end: FloorContactEnd;
  readonly face: FloorContactFace;
  readonly offsetMm: number;
  readonly intent: FloorContactIntent;
  readonly bindingKind: FloorContactBindingKind;
  readonly status: FloorContactStatus;
  readonly toleranceMm: number;
  readonly spanStartMm: number | null;
  readonly spanEndMm: number | null;
  readonly requiredLengthMm: number | null;
  readonly supportedLengthMm: number | null;
  readonly unsupportedLengthMm: number | null;
  readonly coverageRatio: number | null;
  readonly unsupportedSpans: readonly UnsupportedContactSpan[];
  readonly witnesses: readonly FloorContactWitness[];
  /** Why verification could not complete when `status === "not_verified"`. */
  readonly reason?: string;
  /** Informational note when `status === "not_required"`. */
  readonly note?: string;
}

type Elements = Readonly<Record<string, BimElement>>;

const DEFAULT_TOLERANCE_MM = 12.7;
const EPS_MM = 1e-6;

interface Boundary {
  readonly anchor: Vec2;
  readonly slope: number;
}
interface Edge extends Boundary {
  readonly until: number;
}
interface LocalRing {
  readonly points: readonly Vec2[];
  readonly edges: readonly Edge[];
  readonly verticalCuts: readonly number[];
  readonly bounds: { readonly min: Vec2; readonly max: Vec2 };
}
type Section = readonly [Boundary, Boundary];

const sideAt = ({ anchor, slope }: Boundary, station: number) => anchor.y + (station - anchor.x) * slope;
const parallel = (lateral: number): Boundary => ({ anchor: { x: 0, y: lateral }, slope: 0 });
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const finitePoint = ({ x, y }: Vec2) => Number.isFinite(x) && Number.isFinite(y);

function validRing(points: readonly Vec2[]): boolean {
  if (points.length < 3 || !points.every(finitePoint)) return false;
  const [origin] = points;
  if (!origin) return false;
  const area = signedPolygonArea(points.map(({ x, y }) => ({ x: x - origin.x, y: y - origin.y })));
  return Number.isFinite(area) && area !== 0 && !selfIntersects(points);
}

function buildLocalRing(outline: readonly Vec2[], toLocal: (p: Vec2) => Vec2, halfWidth: number): LocalRing | null {
  const points = outline.map(toLocal);
  const bounds = polygonBounds(points);
  if (!bounds || !finitePoint(bounds.min) || !finitePoint(bounds.max)) return null;
  const edges: Edge[] = [];
  const verticalCuts: number[] = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    if (a === undefined || b === undefined) return null;
    const [anchor, end] = a.x <= b.x ? [a, b] : [b, a];
    const run = end.x - anchor.x;
    if (run <= EPS_MM) {
      if (Math.min(anchor.y, end.y) <= halfWidth + EPS_MM && Math.max(anchor.y, end.y) >= -halfWidth - EPS_MM) {
        verticalCuts.push(anchor.x);
      }
      continue;
    }
    const slope = (end.y - anchor.y) / run;
    if (!Number.isFinite(slope)) return null;
    edges.push({ anchor, until: end.x, slope });
  }
  return { points, edges, verticalCuts, bounds };
}

function sectionsAt(ring: LocalRing, station: number): Section[] {
  if (station < ring.bounds.min.x || station >= ring.bounds.max.x) return [];
  const edges = ring.edges.filter(edge => edge.anchor.x <= station && station < edge.until);
  edges.sort((a, b) => sideAt(a, station) - sideAt(b, station));
  const out: Section[] = [];
  for (let i = 1; i < edges.length; i += 2) {
    const lower = edges[i - 1], upper = edges[i];
    if (lower && upper) out.push([lower, upper]);
  }
  return out;
}

function intersectPositive(a: Section, b: Section, station: number): Section | null {
  const lower = sideAt(a[0], station) >= sideAt(b[0], station) ? a[0] : b[0];
  const upper = sideAt(a[1], station) <= sideAt(b[1], station) ? a[1] : b[1];
  return sideAt(upper, station) - sideAt(lower, station) > EPS_MM ? [lower, upper] : null;
}

function subtractSection(base: Section, cut: Section, station: number): Section[] {
  const bLo = sideAt(base[0], station), bHi = sideAt(base[1], station);
  const cLo = sideAt(cut[0], station), cHi = sideAt(cut[1], station);
  if (cHi <= bLo + EPS_MM || cLo >= bHi - EPS_MM) return [base];
  const out: Section[] = [];
  if (cLo - bLo > EPS_MM) out.push([base[0], cut[0]]);
  if (bHi - cHi > EPS_MM) out.push([cut[1], base[1]]);
  return out;
}

function subtractSections(bases: readonly Section[], cuts: readonly Section[], station: number): Section[] {
  let current = [...bases];
  for (const cut of cuts) {
    if (current.length === 0) break;
    current = current.flatMap(sec => subtractSection(sec, cut, station));
  }
  return current;
}

function crossing(a: number, b: number): number | undefined {
  return (a < 0 && b > 0) || (a > 0 && b < 0) ? a / (a - b) : undefined;
}

function collectStations(
  rings: readonly LocalRing[],
  spanStart: number,
  spanEnd: number,
  halfWidth: number,
  profile: readonly WallBodyPoint[],
): number[] {
  const raw: number[] = [];
  for (const knot of profile) {
    if (knot.atMm > spanStart + EPS_MM && knot.atMm < spanEnd - EPS_MM) raw.push(knot.atMm);
  }
  const relevantEdges = rings.map(ring => {
    for (const cut of ring.verticalCuts) {
      if (cut > spanStart + EPS_MM && cut < spanEnd - EPS_MM) raw.push(cut);
    }
    for (const pt of ring.points) {
      if (pt.x > spanStart + EPS_MM && pt.x < spanEnd - EPS_MM && Math.abs(pt.y) <= halfWidth + EPS_MM) {
        raw.push(pt.x);
      }
    }
    return ring.edges.filter(edge => {
      const from = Math.max(spanStart, edge.anchor.x);
      const to = Math.min(spanEnd, edge.until);
      if (to - from <= EPS_MM) return false;
      const a = sideAt(edge, from), b = sideAt(edge, to);
      if (Math.min(a, b) > halfWidth + EPS_MM || Math.max(a, b) < -halfWidth - EPS_MM) return false;
      for (const lateral of [-halfWidth, 0, halfWidth]) {
        const t = crossing(a - lateral, b - lateral);
        if (t !== undefined) raw.push(mix(from, to, t));
      }
      return true;
    });
  });
  for (const [i, edges] of relevantEdges.entries()) {
    for (let j = i + 1; j < relevantEdges.length; j++) {
      const others = relevantEdges[j];
      if (!others) continue;
      for (const a of edges) for (const b of others) {
        const from = Math.max(spanStart, a.anchor.x, b.anchor.x);
        const to = Math.min(spanEnd, a.until, b.until);
        if (to - from <= EPS_MM) continue;
        const t = crossing(sideAt(a, from) - sideAt(b, from), sideAt(a, to) - sideAt(b, to));
        if (t === undefined) continue;
        const station = mix(from, to, t);
        if (Math.abs(sideAt(a, station)) <= halfWidth + EPS_MM) raw.push(station);
      }
    }
  }
  const cuts = [spanStart];
  let last = spanStart;
  for (const station of raw.sort((a, b) => a - b)) {
    if (station - last > EPS_MM && spanEnd - station > EPS_MM) {
      cuts.push(station);
      last = station;
    }
  }
  cuts.push(spanEnd);
  return cuts;
}

function bindingInfoOf(
  line: Wall | null,
  surface: Slab | null,
  end: FloorContactEnd,
): {
  readonly bindingKind: FloorContactBindingKind;
  readonly defaultFace: FloorContactFace;
  readonly defaultOffsetMm: number;
} {
  const fallbackFace: FloorContactFace = end === "base" ? "top" : "underside";
  if (!line) return { bindingKind: "unbound", defaultFace: fallbackFace, defaultOffsetMm: 0 };
  const placement = surfaceBoundPlacement(line);
  const binding = end === "base" ? placement?.baseSurface : placement?.topSurface;
  const target = end === "base" ? "floor" : "structure";
  if (!binding) return { bindingKind: "unbound", defaultFace: fallbackFace, defaultOffsetMm: 0 };
  if (binding.to === target) {
    if (surface && binding.elementId === surface.id) {
      return {
        bindingKind: "named_elevation_binding",
        defaultFace: binding.face ?? fallbackFace,
        defaultOffsetMm: binding.offsetMm ?? 0,
      };
    }
    if (binding.elementId === undefined) {
      return {
        bindingKind: "implicit_elevation_binding",
        defaultFace: binding.face ?? fallbackFace,
        defaultOffsetMm: binding.offsetMm ?? 0,
      };
    }
  }
  return { bindingKind: "other_surface_binding", defaultFace: fallbackFace, defaultOffsetMm: 0 };
}

function pickContactLateral(solidSections: readonly Section[], station: number): { readonly lateral: number; readonly offAxis: boolean } {
  let bestLateral: number | null = null;
  for (const [lower, upper] of solidSections) {
    const lo = sideAt(lower, station), hi = sideAt(upper, station);
    if (lo <= EPS_MM && hi >= -EPS_MM) return { lateral: 0, offAxis: false };
    const candidate = lo > 0 ? lo : hi;
    if (bestLateral === null || Math.abs(candidate) < Math.abs(bestLateral)) bestLateral = candidate;
  }
  const lateral = bestLateral ?? 0;
  return { lateral, offAxis: Math.abs(lateral) > EPS_MM };
}

interface RawUnsupportedSegment {
  readonly startMm: number;
  readonly endMm: number;
  readonly kind: UnsupportedContactKind;
  readonly maxGapMm: number;
  readonly signedDeltaMm?: number;
  readonly witnessStationMm: number;
  readonly witnessPoint: Vec2;
  readonly witnessLineElevationMm: number;
  readonly witnessOffAxis: boolean;
}

function splitVerticalGap(
  s0: number,
  s1: number,
  d0: number,
  d1: number,
  toleranceMm: number,
): readonly (readonly [number, number])[] {
  const roots: number[] = [];
  for (const threshold of [toleranceMm, -toleranceMm]) {
    const t = crossing(d0 - threshold, d1 - threshold);
    if (t !== undefined) {
      const s = mix(s0, s1, t);
      if (s > s0 + EPS_MM && s < s1 - EPS_MM) roots.push(s);
    }
  }
  roots.sort((a, b) => a - b);
  const pts = [s0, ...roots, s1];
  const failing: [number, number][] = [];
  for (let i = 1; i < pts.length; i++) {
    const u = pts[i - 1], v = pts[i];
    if (u === undefined || v === undefined || v - u <= EPS_MM) continue;
    const midT = (((u + v) / 2) - s0) / (s1 - s0);
    const dMid = mix(d0, d1, midT);
    if (Math.abs(dMid) > toleranceMm + EPS_MM) failing.push([u, v]);
  }
  return failing;
}

/**
 * Measure continuous horizontal and vertical contact coverage between a line element
 * and a horizontal surface element across a requested station span, distinguishing
 * explicit required contact (`intent: "contact_required"`) from ordinary elevation
 * binding (`intent: "elevation_only"`) and unverifiable geometry (`status: "not_verified"`).
 */
export function measureFloorContactCoverage(
  elements: Elements,
  line: BimElement | undefined,
  surface: BimElement | undefined,
  options: FloorContactCoverageOptions = {},
): FloorContactCoverageResult {
  const end: FloorContactEnd = options.end ?? "base";
  const intent: FloorContactIntent = options.intent ?? "contact_required";
  const toleranceMm = options.toleranceMm ?? DEFAULT_TOLERANCE_MM;
  const lineEl = line?.kind === "wall" ? line : null;
  const surfaceEl = surface?.kind === "slab" ? surface : null;
  const { bindingKind, defaultFace, defaultOffsetMm } = bindingInfoOf(lineEl, surfaceEl, end);
  const face: FloorContactFace = options.face ?? defaultFace;
  const offsetMm = options.offsetMm ?? defaultOffsetMm;

  const failClosed = (reason: string): FloorContactCoverageResult => ({
    lineId: line?.id ?? null,
    surfaceId: surface?.id ?? null,
    end,
    face,
    offsetMm: Number.isFinite(offsetMm) ? offsetMm : 0,
    intent,
    bindingKind,
    status: "not_verified",
    toleranceMm: Number.isFinite(toleranceMm) ? toleranceMm : DEFAULT_TOLERANCE_MM,
    spanStartMm: null,
    spanEndMm: null,
    requiredLengthMm: null,
    supportedLengthMm: null,
    unsupportedLengthMm: null,
    coverageRatio: null,
    unsupportedSpans: [],
    witnesses: [],
    reason,
  });

  if (!Number.isFinite(toleranceMm) || toleranceMm < 0) {
    return failClosed("Tolerance must be a finite non-negative length.");
  }
  if (!Number.isFinite(offsetMm)) {
    return failClosed("Planned vertical offset must be a finite length.");
  }
  if (!line) return failClosed("Line element is missing or not loaded.");
  if (!lineEl) return failClosed("Line element does not support linear surface contact coverage.");
  if (!surface) return failClosed("Surface element is missing or not loaded.");
  if (!surfaceEl) return failClosed("Surface element does not support horizontal surface contact coverage.");

  if (lineEl.placement?.kind === "line" && elements[lineEl.placement.levelId]?.kind !== "level") {
    return failClosed("Line element's placement level is missing.");
  }
  const lineLevel = elementLevel(elements, lineEl);
  if (!lineLevel || !Number.isFinite(lineLevel.elevationMm)) {
    return failClosed("Line element has no readable level elevation.");
  }

  if (!finitePoint(lineEl.start) || !finitePoint(lineEl.end)) {
    return failClosed("Line element has non-finite endpoints.");
  }
  const dx = lineEl.end.x - lineEl.start.x;
  const dy = lineEl.end.y - lineEl.start.y;
  const length = Math.hypot(dx, dy);
  const half = lineEl.thickness / 2;
  if (!Number.isFinite(length) || length <= EPS_MM || !Number.isFinite(half) || half <= 0) {
    return failClosed("Line element has invalid length or thickness.");
  }

  const sp = surfaceEl.placement;
  if (sp) {
    if (sp.kind !== "area") return failClosed("Surface element does not have an area placement.");
    if (elements[sp.levelId]?.kind !== "level") return failClosed("Surface element's placement level is missing.");
    if (slabIsSloped(surfaceEl)) return failClosed("Surface element is sloped; horizontal contact coverage requires a flat surface.");
    if (!Number.isFinite(sp.offsetMm)) return failClosed("Surface element has a non-finite elevation offset.");
  }
  if (!Number.isFinite(surfaceEl.thickness) || surfaceEl.thickness <= 0) {
    return failClosed("Surface element has invalid thickness.");
  }
  if (hasPotentialHostedCut(elements, surfaceEl)) {
    return failClosed("A registered hosted cutter may alter the surface solid material.");
  }
  const readable = readableSlab(surfaceEl, "support");
  if (!readable) {
    return failClosed("Surface outline or openings could not be read cleanly.");
  }
  const materialProblem = slabMaterialProblem(elements, readable);
  if (materialProblem) {
    return failClosed(materialProblem);
  }
  const faceRow = surfaceFaceRow(readable.kind);
  const outline = faceRow?.footprint(readable, elements);
  if (!outline || !validRing(outline)) {
    return failClosed("Surface outline is missing or invalid.");
  }
  const facePair = faceRow?.faceAt(readable, elements, lineEl.start);
  const faceElevation = facePair?.[face];
  if (faceElevation === undefined || !Number.isFinite(faceElevation)) {
    return failClosed("Surface elevation could not be resolved.");
  }
  const holes = readable.placement?.kind === "area" ? (readable.placement.holes ?? []) : [];
  if (holes.some(hole => !validRing(hole))) {
    return failClosed("Surface contains an invalid opening ring.");
  }

  let spanStart = 0;
  let spanEnd = length;
  if (options.span !== undefined && options.span !== "full") {
    const { startMm, endMm } = options.span;
    if (!Number.isFinite(startMm) || !Number.isFinite(endMm)) {
      return failClosed("Requested contact span must have finite start and end stations.");
    }
    if (startMm < -EPS_MM || endMm > length + EPS_MM) {
      return failClosed("Requested contact span extends outside the line element's length.");
    }
    if (endMm - startMm <= EPS_MM) {
      return failClosed("Requested contact span must have positive length (start strictly less than end).");
    }
    spanStart = Math.max(0, startMm);
    spanEnd = Math.min(length, endMm);
  }

  const heightField = end === "base" ? "baseMm" : "topMm";
  const profile = wallBodyProfile(lineEl) ?? [
    { atMm: 0, baseMm: 0, topMm: lineEl.height },
    { atMm: length, baseMm: 0, topMm: lineEl.height },
  ];
  if (profile.some((pt, i) => {
    const prev = profile[i - 1];
    return !Number.isFinite(pt.atMm) || !Number.isFinite(pt[heightField]) || (prev !== undefined && pt.atMm < prev.atMm);
  })) {
    return failClosed("Line element has an invalid height profile.");
  }
  const profileSpans: [WallBodyPoint, WallBodyPoint][] = [];
  for (let i = 1; i < profile.length; i++) {
    const a = profile[i - 1], b = profile[i];
    if (a && b && b.atMm - a.atMm > EPS_MM) profileSpans.push([a, b]);
  }
  let [activeProfile] = profileSpans;
  if (!activeProfile) {
    return failClosed("Line element height profile has no positive-length segments.");
  }

  const ux = dx / length;
  const uy = dy / length;
  const toLocal = ({ x, y }: Vec2): Vec2 => {
    const px = x - lineEl.start.x;
    const py = y - lineEl.start.y;
    return { x: px * ux + py * uy, y: py * ux - px * uy };
  };
  const pointAt = (station: number, lateral: number): Vec2 => ({
    x: lineEl.start.x + station * ux - lateral * uy,
    y: lineEl.start.y + station * uy + lateral * ux,
  });

  const outerRing = buildLocalRing(outline, toLocal, half);
  if (!outerRing) return failClosed("Surface outline could not be projected into the line frame.");
  const holeRings: LocalRing[] = [];
  for (const hole of holes) {
    const ring = buildLocalRing(hole, toLocal, half);
    if (!ring) return failClosed("Surface opening could not be projected into the line frame.");
    holeRings.push(ring);
  }

  const stations = collectStations([outerRing, ...holeRings], spanStart, spanEnd, half, profile);
  const strip: Section = [parallel(-half), parallel(half)];
  const targetZ = faceElevation + offsetMm;
  const rawUnsupported: RawUnsupportedSegment[] = [];

  let profileIndex = 0;
  for (let i = 1; i < stations.length; i++) {
    const s0 = stations[i - 1], s1 = stations[i];
    if (s0 === undefined || s1 === undefined || s1 - s0 <= EPS_MM) continue;
    const mid = (s0 + s1) / 2;
    while (activeProfile[1].atMm <= mid) {
      const next = profileSpans[profileIndex + 1];
      if (!next) break;
      activeProfile = next;
      profileIndex++;
    }
    const [pa, pb] = activeProfile;
    const lineZAt = (s: number) => lineLevel.elevationMm + mix(pa[heightField], pb[heightField], (s - pa.atMm) / (pb.atMm - pa.atMm));

    const outerOverlap = sectionsAt(outerRing, mid).flatMap(sec => {
      const hit = intersectPositive(sec, strip, mid);
      return hit ? [hit] : [];
    });
    if (outerOverlap.length === 0) {
      rawUnsupported.push({
        startMm: s0,
        endMm: s1,
        kind: "beyond_edge",
        maxGapMm: 0,
        witnessStationMm: mid,
        witnessPoint: pointAt(mid, 0),
        witnessLineElevationMm: lineZAt(mid),
        witnessOffAxis: false,
      });
      continue;
    }

    const holeSections = holeRings.flatMap(ring => sectionsAt(ring, mid));
    const solidSections = subtractSections(outerOverlap, holeSections, mid);
    if (solidSections.length === 0) {
      rawUnsupported.push({
        startMm: s0,
        endMm: s1,
        kind: "over_opening",
        maxGapMm: 0,
        witnessStationMm: mid,
        witnessPoint: pointAt(mid, 0),
        witnessLineElevationMm: lineZAt(mid),
        witnessOffAxis: false,
      });
      continue;
    }

    const d0 = targetZ - lineZAt(s0);
    const d1 = targetZ - lineZAt(s1);
    for (const [u, v] of splitVerticalGap(s0, s1, d0, d1, toleranceMm)) {
      const du = targetZ - lineZAt(u);
      const dv = targetZ - lineZAt(v);
      const absU = Math.abs(du);
      const absV = Math.abs(dv);
      const worstStation = absV > absU + EPS_MM ? v : u;
      const worstDelta = absV > absU + EPS_MM ? dv : du;
      const maxGapMm = Math.max(absU, absV);
      const { lateral, offAxis } = pickContactLateral(solidSections, worstStation);
      rawUnsupported.push({
        startMm: u,
        endMm: v,
        kind: "vertical_gap",
        maxGapMm,
        signedDeltaMm: Math.abs(worstDelta) <= EPS_MM ? 0 : worstDelta,
        witnessStationMm: worstStation,
        witnessPoint: pointAt(worstStation, lateral),
        witnessLineElevationMm: lineZAt(worstStation),
        witnessOffAxis: offAxis,
      });
    }
  }

  // Coalesce contiguous intervals sharing the same kind.
  const merged: RawUnsupportedSegment[] = [];
  for (const seg of rawUnsupported) {
    const prev = merged[merged.length - 1];
    if (prev && prev.kind === seg.kind && Math.abs(seg.startMm - prev.endMm) <= EPS_MM) {
      const startMm = prev.startMm;
      const endMm = seg.endMm;
      if (seg.kind === "vertical_gap") {
        const useNew = seg.maxGapMm > prev.maxGapMm + EPS_MM;
        merged[merged.length - 1] = {
          startMm,
          endMm,
          kind: seg.kind,
          maxGapMm: useNew ? seg.maxGapMm : prev.maxGapMm,
          signedDeltaMm: useNew ? seg.signedDeltaMm : prev.signedDeltaMm,
          witnessStationMm: useNew ? seg.witnessStationMm : prev.witnessStationMm,
          witnessPoint: useNew ? seg.witnessPoint : prev.witnessPoint,
          witnessLineElevationMm: useNew ? seg.witnessLineElevationMm : prev.witnessLineElevationMm,
          witnessOffAxis: useNew ? seg.witnessOffAxis : prev.witnessOffAxis,
        };
      } else {
        const mid = (startMm + endMm) / 2;
        const midZ = (() => {
          const span = profileSpans.find(([a, b]) => mid >= a.atMm - EPS_MM && mid <= b.atMm + EPS_MM) ?? activeProfile;
          return lineLevel.elevationMm + mix(span[0][heightField], span[1][heightField], (mid - span[0].atMm) / (span[1].atMm - span[0].atMm));
        })();
        merged[merged.length - 1] = {
          startMm,
          endMm,
          kind: seg.kind,
          maxGapMm: 0,
          witnessStationMm: mid,
          witnessPoint: pointAt(mid, 0),
          witnessLineElevationMm: midZ,
          witnessOffAxis: false,
        };
      }
    } else {
      merged.push(seg);
    }
  }

  const unsupportedSpans: UnsupportedContactSpan[] = merged.map(seg => ({
    startMm: seg.startMm,
    endMm: seg.endMm,
    lengthMm: seg.endMm - seg.startMm,
    kind: seg.kind,
    maxGapMm: seg.maxGapMm,
    ...(seg.signedDeltaMm !== undefined ? { signedDeltaMm: seg.signedDeltaMm } : {}),
  }));

  const witnesses: FloorContactWitness[] = merged.map(seg => {
    const spanLengthMm = seg.endMm - seg.startMm;
    return {
      kind: seg.kind,
      stationMm: seg.witnessStationMm,
      point: seg.witnessPoint,
      lineElevationMm: seg.witnessLineElevationMm,
      offAxis: seg.witnessOffAxis,
      spanStartMm: seg.startMm,
      spanEndMm: seg.endMm,
      spanLengthMm,
      gapMm: seg.kind === "vertical_gap" ? seg.maxGapMm : spanLengthMm,
      ...(seg.signedDeltaMm !== undefined ? { signedDeltaMm: seg.signedDeltaMm } : {}),
    };
  });

  const requiredLengthMm = spanEnd - spanStart;
  const unsupportedLengthMm = unsupportedSpans.reduce((acc, s) => acc + s.lengthMm, 0);
  const supportedLengthMm = Math.max(0, requiredLengthMm - unsupportedLengthMm);
  const coverageRatio = unsupportedSpans.length === 0
    ? 1
    : supportedLengthMm <= EPS_MM
      ? 0
      : Math.max(0, Math.min(1, supportedLengthMm / requiredLengthMm));

  if (intent === "elevation_only") {
    return {
      lineId: lineEl.id,
      surfaceId: surfaceEl.id,
      end,
      face,
      offsetMm,
      intent,
      bindingKind,
      status: "not_required",
      toleranceMm,
      spanStartMm: spanStart,
      spanEndMm: spanEnd,
      requiredLengthMm,
      supportedLengthMm,
      unsupportedLengthMm,
      coverageRatio,
      unsupportedSpans,
      witnesses,
      note: "Ordinary elevation binding does not declare a required support/contact span; unbacked intervals are reported as informational measurements only.",
    };
  }

  return {
    lineId: lineEl.id,
    surfaceId: surfaceEl.id,
    end,
    face,
    offsetMm,
    intent,
    bindingKind,
    status: unsupportedSpans.length === 0 ? "clear" : "gap",
    toleranceMm,
    spanStartMm: spanStart,
    spanEndMm: spanEnd,
    requiredLengthMm,
    supportedLengthMm,
    unsupportedLengthMm,
    coverageRatio,
    unsupportedSpans,
    witnesses,
  };
}
