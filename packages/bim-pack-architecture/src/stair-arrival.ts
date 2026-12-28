// SPDX-License-Identifier: Apache-2.0
import { elementLevel, flatSlabTopOffsetMm, slabMaterialProblem, type BimElement, type Slab, type Vec2 } from "@permitzip/bim-kernel";
import { stairGeometry, stairLayout, type StairFlightLayout, type StairRecord } from "./kinds";

type Elements = Readonly<Record<string, BimElement>>;
const EPS_MM = 1e-6; // Projection round-off, independent of the project's tolerance.

export interface StairArrivalResult {
  readonly status: "unbound" | "missing" | "unknown" | "invalid" | "valid";
  readonly stairId: string;
  readonly slabId?: string;
  readonly reason?: string;
  readonly toleranceMm: number;
  /** On the actual exit, or the foot if the layout could not be resolved. */
  readonly point: Vec2;
  readonly arrivalMm?: number;
  readonly slabTopMm?: number;
  /** Total exit width without forward contact within tolerance. */
  readonly uncoveredWidthMm?: number;
  /** Forward gap at the marker, omitted if there is no slab ahead there. */
  readonly gapMm?: number;
}

type Span = [number, number];

function at<T>(values: readonly T[], i: number): T {
  const value = values[i];
  if (value === undefined) throw new RangeError(`The slab outline has no corner ${i} of ${values.length}.`);
  return value;
}

/**
 * Local x runs forward from the exit and y across it. A station has contact
 * if material starts within tolerance and extends forward. It either already
 * exists at x = 0+ or a material boundary projects onto that station in the
 * strip (0, tolerance]. The validated rings are disjoint, so crossing parity
 * handles holes and either winding. No fixed sampling pitch or minimum depth.
 */
function contact(flight: StairFlightLayout, slab: Slab, toleranceMm: number) {
  const { end, u, n } = flight;
  const local = (p: Vec2): Vec2 => {
    const dx = p.x - end.x, dy = p.y - end.y;
    const x = dx * u.x + dy * u.y;
    return { x: Math.abs(x) <= EPS_MM ? 0 : x, y: dx * n.x + dy * n.y };
  };
  const holes = slab.placement?.kind === "area" ? slab.placement.holes : undefined;
  const rings = [slab.outline, ...(holes ?? [])].map(ring => ring.map(local));
  const crossings: number[] = [];
  const spans: Span[] = [];
  const limit = toleranceMm + EPS_MM;
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const p = at(ring, i), q = at(ring, (i + 1) % ring.length);
      const [a, b] = p.x <= q.x ? [p, q] : [q, p];
      // The half-open test excludes a slab that only touches from behind.
      if (b.x <= 0 || a.x > limit) continue;
      const yAt = (x: number) => a.y + (b.y - a.y) * ((x - a.x) / (b.x - a.x));
      const from = a.x <= 0 ? yAt(0) : a.y;
      if (a.x <= 0) crossings.push(from);
      const to = b.x > limit ? yAt(limit) : b.y;
      spans.push([Math.min(from, to), Math.max(from, to)]);
    }
  }
  crossings.sort((a, b) => a - b);
  let entered: number | undefined;
  for (const y of crossings) {
    if (entered === undefined) entered = y;
    else {
      spans.push([entered, y]);
      entered = undefined;
    }
  }

  // Union of the projections, clipped to the exit. Mark the widest gap.
  const half = flight.widthMm / 2;
  let cursor = -half, widest = 0, middle = 0, uncoveredWidthMm = 0;
  spans.push([half, half]);
  for (const [lo, hi] of spans.sort((a, b) => a[0] - b[0])) {
    if (cursor >= half) break;
    const gap = lo - cursor;
    if (gap > EPS_MM) {
      uncoveredWidthMm += gap;
      if (gap > widest) {
        widest = gap;
        middle = cursor + gap / 2;
      }
    }
    cursor = Math.max(cursor, hi);
  }
  if (!uncoveredWidthMm) return { uncoveredWidthMm, point: end };

  // At an uncovered station the ray starts in air. Its first positive
  // crossing enters slab material. A complete miss has no finite distance.
  // Keep the witness away from tangent vertices or an edge collinear
  // with the ray. Stay inside this same uncovered interval.
  if (rings.some(ring => ring.some(p => p.x > 0 && Math.abs(p.y - middle) <= EPS_MM))) {
    let next = middle + widest / 2;
    for (const ring of rings) for (const p of ring) if (p.y > middle + EPS_MM) next = Math.min(next, p.y);
    middle = (middle + next) / 2;
  }
  let gapMm = Infinity;
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const a = at(ring, i), b = at(ring, (i + 1) % ring.length);
      if ((a.y > middle) === (b.y > middle)) continue;
      const x = a.x + (b.x - a.x) * ((middle - a.y) / (b.y - a.y));
      if (x > 0) gapMm = Math.min(gapMm, x);
    }
  }
  const point = { x: end.x + n.x * middle, y: end.y + n.y * middle };
  return { uncoveredWidthMm, point, ...(Number.isFinite(gapMm) ? { gapMm } : {}) };
}

/** Check the saved relationship on a model containing the stair's dependencies. Never adjusts either element. */
export function checkStairArrival(elements: Elements, stair: StairRecord, toleranceMm: number, readIssue?: string): StairArrivalResult {
  const slabId = stair.arrivalSlabId;
  const foot = Number.isFinite(stair.start.x) && Number.isFinite(stair.start.y) ? stair.start : { x: 0, y: 0 };
  const base = { stairId: stair.id, toleranceMm, point: foot, slabId };
  if (!slabId) return { ...base, status: "unbound" };
  const level = elements[stair.levelId];
  const geometry = stairGeometry(stair, elements);
  if (!geometry || level?.kind !== "level" || ![geometry.heightMm, geometry.runMm, stair.widthMm, toleranceMm].every(Number.isFinite)
      || geometry.runMm <= EPS_MM || stair.widthMm <= EPS_MM || toleranceMm < 0) {
    return { ...base, status: "unknown", reason: "Cannot resolve the stair levels, run, width or tolerance." };
  }
  // The slab takes the final rise. The last generated tread is one riser below z1.
  const flight = stairLayout(stair, geometry, level.elevationMm).flights.at(-1);
  if (!flight || ![flight.end.x, flight.end.y, flight.z1, flight.runMm].every(Number.isFinite)) {
    return { ...base, status: "unknown", reason: "Cannot resolve the final flight." };
  }
  const exit = { ...base, point: flight.end, arrivalMm: flight.z1 };
  if (readIssue) return { ...exit, status: "unknown", reason: readIssue };
  const slab = elements[slabId];
  if (!slab) return { ...exit, status: "missing", reason: "The named arrival slab is missing." };
  if (slab.kind !== "slab") return { ...exit, status: "unknown", reason: "The arrival target is not a native slab." };
  const p = slab.placement;
  const slabLevel = elementLevel(elements, slab);
  if (!slabLevel || (p && (p.kind !== "area" || p.levelId !== slabLevel.id || p.slope ||
      !Number.isFinite(p.offsetMm) || !["top", "center", "bottom"].includes(p.vertical))) ||
      !Number.isFinite(slab.thickness) || slab.thickness <= 0) {
    return { ...exit, status: "unknown", reason: "A flat slab with a known level, placement and thickness is required." };
  }
  const slabTopMm = slabLevel.elevationMm + flatSlabTopOffsetMm(slab);
  if (!Number.isFinite(slabTopMm)) return { ...exit, status: "unknown", reason: "The slab elevation is unavailable." };
  const problem = slabMaterialProblem(elements, slab);
  if (problem) return { ...exit, status: "unknown", reason: problem };

  const result = { ...exit, slabTopMm, ...contact(flight, slab, toleranceMm) };
  if (result.uncoveredWidthMm > 0) return { ...result, status: "invalid", reason: "The arrival slab does not reach the full exit width." };
  if (Math.abs(slabTopMm - flight.z1) > toleranceMm + EPS_MM) {
    return { ...result, status: "invalid", reason: "The slab top differs from the arrival height." };
  }
  return { ...result, status: "valid" };
}
