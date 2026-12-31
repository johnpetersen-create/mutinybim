// SPDX-License-Identifier: Apache-2.0
import { elementLevel, flatSlabTopOffsetMm, slabMaterialProblem, type BimElement, type Slab, type Vec2 } from "@permitzip/bim-kernel";
import { stairGeometry, stairLayout, type StairRecord } from "./kinds";

type Elements = Readonly<Record<string, BimElement>>;
const EPS_MM = 1e-6; // Projection round-off, independent of the project's tolerance.

export type StairEnd = "entry" | "exit";
export type StairEndStatus = "pass" | "fail" | "unknown" | "not_applicable" | "unbound";
export type StairEndCause = "missing" | "gap" | "usable_width" | "elevation" | "exempt" | "unbound" | "unresolved" | "unsupported";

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

export interface StairEndOptions {
  readonly toleranceMm: number;
  /** Minimum continuous usable contact width across the edge, mm. Absent or <= 0: full flight width. */
  readonly minUsableWidthMm?: number;
  /** When true, an unbound (and non-exempt) end reports `status: "unknown"` instead of `"unbound"`. */
  readonly requireBinding?: boolean;
  /** Scoped read issue for this end, when dependencies were not loaded. */
  readonly readIssue?: string;
}

export interface StairEndResult {
  readonly end: StairEnd;
  readonly status: StairEndStatus;
  readonly stairId: string;
  readonly slabId?: string;
  readonly reason?: string;
  readonly cause?: StairEndCause;
  readonly toleranceMm: number;
  /** On the checked edge (first flight start for entry, last flight end for exit), or foot if unresolved. */
  readonly point: Vec2;
  /** Expected walking surface elevation (z0 at entry, z1 at exit including the final rise), mm. */
  readonly expectedElevationMm?: number;
  /** Resolved horizontal slab top elevation, mm. */
  readonly slabTopMm?: number;
  /** Signed slab top minus expected elevation, mm. */
  readonly elevationDeltaMm?: number;
  /** Flight width across the edge, mm. */
  readonly flightWidthMm?: number;
  /** Required continuous usable contact width across the edge, mm. */
  readonly requiredWidthMm?: number;
  /** Longest continuous contact span across the edge within tolerance, mm. */
  readonly usableWidthMm?: number;
  /** Total edge width without contact within tolerance, mm. */
  readonly uncoveredWidthMm?: number;
  /** Horizontal gap into slab material at the witness marker, omitted if no slab lies ahead there. */
  readonly gapMm?: number;
}

export interface StairContinuityOptions {
  readonly toleranceMm: number;
  /** Minimum continuous usable contact width across each edge, mm. Absent or <= 0: full flight width. */
  readonly minUsableWidthMm?: number;
  /** When true, missing lower or upper bindings (unless exempt) report `unknown`. */
  readonly requireBothEnds?: boolean;
  /** Optional scoped read issue resolver, per end. */
  readonly readIssue?: (end: StairEnd) => string | undefined;
}

export interface StairContinuityResult {
  readonly stairId: string;
  readonly status: StairEndStatus;
  readonly entry: StairEndResult;
  readonly exit: StairEndResult;
}

type Span = [number, number];

function at<T>(values: readonly T[], i: number): T {
  const value = values[i];
  if (value === undefined) throw new RangeError(`The slab outline has no corner ${i} of ${values.length}.`);
  return value;
}

/**
 * Local x runs outward from the stair edge into the walking surface (+u at the
 * exit, -u at the entry) and y runs across the edge. A station has contact if
 * material starts within tolerance and extends outward. It either already exists
 * at x = 0+ or a material boundary projects onto that station in (0, tolerance].
 * The validated rings are disjoint, so crossing parity handles holes and either
 * winding. No fixed sampling pitch or minimum depth.
 */
function contactOnEdge(origin: Vec2, dir: Vec2, n: Vec2, widthMm: number, slab: Slab, toleranceMm: number): {
  readonly uncoveredWidthMm: number;
  readonly usableWidthMm: number;
  readonly point: Vec2;
  readonly gapMm?: number;
} {
  const local = (p: Vec2): Vec2 => {
    const dx = p.x - origin.x, dy = p.y - origin.y;
    const x = dx * dir.x + dy * dir.y;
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

  // Merge clipped covered intervals across [-half, +half] to measure both
  // total uncovered width and longest continuous usable contact width.
  const half = widthMm / 2;
  const clipped = spans
    .map(([lo, hi]): Span => [Math.max(-half, lo), Math.min(half, hi)])
    .filter(([lo, hi]) => hi - lo > EPS_MM)
    .sort((a, b) => a[0] - b[0]);
  const covered: Span[] = [];
  for (const [lo, hi] of clipped) {
    const prev = covered[covered.length - 1];
    if (prev && lo <= prev[1] + EPS_MM) prev[1] = Math.max(prev[1], hi);
    else covered.push([lo, hi]);
  }
  let usableWidthMm = 0;
  for (const [lo, hi] of covered) usableWidthMm = Math.max(usableWidthMm, hi - lo);
  if (Math.abs(usableWidthMm - widthMm) <= EPS_MM) usableWidthMm = widthMm;

  let cursor = -half, widest = 0, middle = 0, uncoveredWidthMm = 0;
  for (const [lo, hi] of [...covered, [half, half] as Span]) {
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
  if (!uncoveredWidthMm) return { uncoveredWidthMm: 0, usableWidthMm, point: origin };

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
  const point = { x: origin.x + n.x * middle, y: origin.y + n.y * middle };
  return { uncoveredWidthMm, usableWidthMm, point, ...(Number.isFinite(gapMm) ? { gapMm } : {}) };
}

function edgeSpec(elements: Elements, stair: StairRecord, end: StairEnd) {
  const level = elements[stair.levelId];
  const geometry = stairGeometry(stair, elements);
  if (!geometry || level?.kind !== "level" || ![geometry.heightMm, geometry.runMm, stair.widthMm].every(Number.isFinite)
      || geometry.runMm <= EPS_MM || stair.widthMm <= EPS_MM) {
    return null;
  }
  const layout = stairLayout(stair, geometry, level.elevationMm);
  const flight = end === "entry" ? layout.flights[0] : layout.flights.at(-1);
  if (!flight || ![flight.start.x, flight.start.y, flight.end.x, flight.end.y, flight.z0, flight.z1, flight.runMm].every(Number.isFinite)) {
    return null;
  }
  if (end === "entry") {
    return {
      origin: flight.start,
      dir: { x: -flight.u.x, y: -flight.u.y },
      n: flight.n,
      expectedElevationMm: flight.z0,
      widthMm: flight.widthMm,
    };
  }
  // The upper slab takes the final rise. The last generated tread is one riser below z1.
  return {
    origin: flight.end,
    dir: flight.u,
    n: flight.n,
    expectedElevationMm: flight.z1,
    widthMm: flight.widthMm,
  };
}

/**
 * Check one end (`entry` or `exit`) of a stair against its explicitly named
 * walking surface (or explicit exemption). Never adjusts either element.
 */
export function checkStairEnd(elements: Elements, stair: StairRecord, end: StairEnd, options: StairEndOptions): StairEndResult {
  const { toleranceMm, minUsableWidthMm, requireBinding = false, readIssue } = options;
  const slabId = end === "entry" ? stair.entrySlabId : stair.arrivalSlabId;
  const exempt = end === "entry" ? stair.entryExempt : stair.arrivalExempt;
  const foot = Number.isFinite(stair.start.x) && Number.isFinite(stair.start.y) ? stair.start : { x: 0, y: 0 };
  const resolved = edgeSpec(elements, stair, end);
  const base = {
    end,
    stairId: stair.id,
    toleranceMm,
    point: resolved?.origin ?? foot,
    ...(slabId !== undefined ? { slabId } : {}),
    ...(resolved ? { expectedElevationMm: resolved.expectedElevationMm, flightWidthMm: resolved.widthMm } : {}),
  };

  if (exempt) {
    return {
      ...base,
      status: "not_applicable",
      cause: "exempt",
      reason: typeof exempt === "string" ? exempt : `Stair ${end} is explicitly exempt.`,
    };
  }

  if (!slabId) {
    if (requireBinding) {
      return {
        ...base,
        status: "unknown",
        cause: "unbound",
        reason: end === "entry"
          ? "Lower entry slab is not bound (required by project profile)."
          : "Upper arrival slab is not bound (required by project profile).",
      };
    }
    return { ...base, status: "unbound", cause: "unbound" };
  }

  if (!resolved || !Number.isFinite(toleranceMm) || toleranceMm < 0) {
    return {
      ...base,
      status: "unknown",
      cause: "unresolved",
      reason: "Cannot resolve the stair levels, run, width or tolerance.",
    };
  }

  if (minUsableWidthMm !== undefined && (!Number.isFinite(minUsableWidthMm) || minUsableWidthMm < 0)) {
    return { ...base, status: "unknown", cause: "unresolved", reason: "Invalid minimum usable contact width." };
  }

  if (readIssue) return { ...base, status: "unknown", cause: "unresolved", reason: readIssue };

  const slab = elements[slabId];
  if (!slab) {
    return {
      ...base,
      status: "fail",
      cause: "missing",
      reason: end === "entry" ? "The named entry slab is missing." : "The named arrival slab is missing.",
    };
  }
  if (slab.kind !== "slab") {
    return {
      ...base,
      status: "unknown",
      cause: "unsupported",
      reason: end === "entry" ? "The entry target is not a native slab." : "The arrival target is not a native slab.",
    };
  }

  const p = slab.placement;
  const slabLevel = elementLevel(elements, slab);
  if (!slabLevel || (p && (p.kind !== "area" || p.levelId !== slabLevel.id || p.slope ||
      !Number.isFinite(p.offsetMm) || !["top", "center", "bottom"].includes(p.vertical))) ||
      !Number.isFinite(slab.thickness) || slab.thickness <= 0) {
    return {
      ...base,
      status: "unknown",
      cause: "unsupported",
      reason: "A flat slab with a known level, placement and thickness is required.",
    };
  }

  const slabTopMm = slabLevel.elevationMm + flatSlabTopOffsetMm(slab);
  if (!Number.isFinite(slabTopMm)) {
    return { ...base, status: "unknown", cause: "unsupported", reason: "The slab elevation is unavailable." };
  }
  const problem = slabMaterialProblem(elements, slab);
  if (problem) return { ...base, status: "unknown", cause: "unsupported", reason: problem };

  const measured = contactOnEdge(resolved.origin, resolved.dir, resolved.n, resolved.widthMm, slab, toleranceMm);
  const requiredWidthMm = minUsableWidthMm !== undefined && minUsableWidthMm > 0 ? minUsableWidthMm : resolved.widthMm;
  const elevationDeltaMm = slabTopMm - resolved.expectedElevationMm;
  const full = {
    ...base,
    point: measured.point,
    slabTopMm,
    elevationDeltaMm,
    requiredWidthMm,
    usableWidthMm: measured.usableWidthMm,
    uncoveredWidthMm: measured.uncoveredWidthMm,
    ...(measured.gapMm !== undefined ? { gapMm: measured.gapMm } : {}),
  };

  if (measured.usableWidthMm < requiredWidthMm - EPS_MM) {
    const isFullGap = measured.usableWidthMm <= EPS_MM;
    const targetName = end === "entry" ? "entry" : "arrival";
    const reason = isFullGap
      ? `The ${targetName} slab does not reach the stair ${end} edge within tolerance.`
      : requiredWidthMm < resolved.widthMm - EPS_MM
        ? `Continuous usable contact width is below the required minimum at the stair ${end}.`
        : `The ${targetName} slab does not reach the full ${end} width.`;
    return { ...full, status: "fail", cause: isFullGap ? "gap" : "usable_width", reason };
  }

  if (Math.abs(elevationDeltaMm) > toleranceMm + EPS_MM) {
    return {
      ...full,
      status: "fail",
      cause: "elevation",
      reason: end === "entry"
        ? "The entry slab top differs from the stair base elevation."
        : "The slab top differs from the arrival height.",
    };
  }

  return { ...full, status: "pass" };
}

/** Check both the lower entry and upper exit walking surfaces of one stair. */
export function checkStairContinuity(elements: Elements, stair: StairRecord, options: StairContinuityOptions): StairContinuityResult {
  const entry = checkStairEnd(elements, stair, "entry", {
    toleranceMm: options.toleranceMm,
    ...(options.minUsableWidthMm !== undefined ? { minUsableWidthMm: options.minUsableWidthMm } : {}),
    requireBinding: options.requireBothEnds,
    readIssue: options.readIssue?.("entry"),
  });
  const exit = checkStairEnd(elements, stair, "exit", {
    toleranceMm: options.toleranceMm,
    ...(options.minUsableWidthMm !== undefined ? { minUsableWidthMm: options.minUsableWidthMm } : {}),
    requireBinding: options.requireBothEnds,
    readIssue: options.readIssue?.("exit"),
  });
  const statuses = [entry.status, exit.status];
  const status: StairEndStatus = statuses.includes("fail")
    ? "fail"
    : statuses.includes("unknown")
      ? "unknown"
      : statuses.includes("pass")
        ? "pass"
        : statuses.every(s => s === "not_applicable")
          ? "not_applicable"
          : statuses.includes("not_applicable") && statuses.includes("unbound")
            ? "not_applicable"
            : "unbound";
  return { stairId: stair.id, status, entry, exit };
}

/** Check the saved upper exit relationship on a model containing the stair's dependencies. Never adjusts either element. */
export function checkStairArrival(elements: Elements, stair: StairRecord, toleranceMm: number, readIssue?: string): StairArrivalResult {
  const slabId = stair.arrivalSlabId;
  const foot = Number.isFinite(stair.start.x) && Number.isFinite(stair.start.y) ? stair.start : { x: 0, y: 0 };
  const base = { stairId: stair.id, toleranceMm, point: foot, slabId };
  if (!slabId) return { ...base, status: "unbound" };
  const resolved = edgeSpec(elements, stair, "exit");
  if (!resolved || !Number.isFinite(toleranceMm) || toleranceMm < 0) {
    return { ...base, status: "unknown", reason: "Cannot resolve the stair levels, run, width or tolerance." };
  }
  const exit = { ...base, point: resolved.origin, arrivalMm: resolved.expectedElevationMm };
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

  const measured = contactOnEdge(resolved.origin, resolved.dir, resolved.n, resolved.widthMm, slab, toleranceMm);
  const result = {
    ...exit,
    slabTopMm,
    uncoveredWidthMm: measured.uncoveredWidthMm,
    point: measured.point,
    ...(measured.gapMm !== undefined ? { gapMm: measured.gapMm } : {}),
  };
  if (result.uncoveredWidthMm > 0) return { ...result, status: "invalid", reason: "The arrival slab does not reach the full exit width." };
  if (Math.abs(slabTopMm - resolved.expectedElevationMm) > toleranceMm + EPS_MM) {
    return { ...result, status: "invalid", reason: "The slab top differs from the arrival height." };
  }
  return { ...result, status: "valid" };
}
