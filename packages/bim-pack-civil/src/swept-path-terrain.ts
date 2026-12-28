import { decodeGradingRecord, gradingSurfaceQuery, GRADING_SURFACE_KIND } from "./surfaces";
import { footprintRise } from "./swept-footprint";
import { z } from "zod";
import { asElementId, elementKindTable, isLiveElement, kernelKindRow, type BimElement, type Vec2 } from "@permitzip/bim-kernel";
import { querySurfaceElevations } from "@permitzip/bim-pack/runtime";
import type { DesignVehicleSpec, SweptPathResult } from "./swept-path";

// The existing swept-path template approximates wheel spacing from body width.
export const SWEPT_PATH_TRACK_RATIO = 0.88;
const FT = 304.8;
/** Wheel spacing across the vehicle in mm: the given one, or the template's share of the body width. */
export function trackWidthMmOf(v: { readonly widthFt: number; readonly trackWidthFt?: number | undefined }): number {
  const track = v.trackWidthFt;
  if (track === undefined) return v.widthFt * FT * SWEPT_PATH_TRACK_RATIO;
  // Public direct callers and supplied results do not necessarily pass through
  // the calc schema. Never coerce a malformed measured wheel spacing.
  if (typeof track !== "number" || !Number.isFinite(track) || track < 0.1 || track > 100) {
    throw new RangeError("Measured wheel spacing must be a finite number from 0.1 to 100 ft.");
  }
  if (typeof v.widthFt !== "number" || !Number.isFinite(v.widthFt) || track > v.widthFt) {
    throw new RangeError("Terrain checks require wheels no wider apart than the body.");
  }
  return track * FT;
}
const angle = z.number().finite().min(0).lt(90).optional();
const threshold = z.number().finite().nonnegative().optional();
export const sweptPathLimitsSchema = z.object({
  groundClearanceMm: threshold,
  approachAngleDeg: angle,
  departureAngleDeg: angle,
  maxGradePct: threshold,
  maxCrossSlopePct: threshold,
});
export type SweptPathLimits = Readonly<z.infer<typeof sweptPathLimitsSchema>>;
export const sweptPathTerrainSchema = sweptPathLimitsSchema.extend({
  surfaceId: z.string().trim().min(1).max(120),
}).strict();
export type SweptPathTerrainOptions = Readonly<z.infer<typeof sweptPathTerrainSchema>>;

type ConflictKind = "grade_exceeded" | "cross_slope_exceeded" | "high_centred"
  | "front_overhang_strike" | "rear_overhang_strike" | "off_surface" | "ambiguous_surface" | "sampled_support_budget";

export interface SweptPathTerrainConflict {
  readonly kind: ConflictKind;
  readonly stationMm: number;
  readonly body: "tractor" | "trailer";
  readonly surfaceId: string;
  /** Negative vertical shortfall. Missing or conflicting ground has no measurable margin. */
  readonly marginMm: number | null;
}

interface BodyReport {
  /** Signed worst track, positive forward or left respectively. */
  readonly gradePct: number;
  readonly crossSlopePct: number;
  /** Minimum vertical margins at the solved pose. Null when the limit or end does not apply. */
  readonly breakOverMarginMm: number | null;
  readonly approachMarginMm: number | null;
  readonly departureMarginMm: number | null;
}

interface Station {
  readonly stationMm: number;
  readonly evaluated: boolean;
  readonly tractor: BodyReport | null;
  readonly trailer?: BodyReport | null;
}

export interface SweptPathTerrainResult {
  readonly surfaceId: string;
  readonly limits: SweptPathLimits;
  /** Absolute peak over covered stations and both spans, null without measurements. */
  readonly peakGradePct: number | null;
  /** Largest absolute fourth-corner offset from the plane through the other
   * three tractor wheel heights. Null without a measurable discrepancy.
   * A geometry diagnostic only. No suspension or tyre response is assumed. */
  readonly peakWheelMismatch: { readonly gapMm: number; readonly stationMm: number } | null;
  readonly stations: readonly Station[];
  readonly conflicts: readonly SweptPathTerrainConflict[];
  readonly status: "PASS" | "CONFLICT" | "NOT_EVALUATED";
  readonly pass: boolean;
}

type Dimensions = Pick<DesignVehicleSpec, "widthFt" | "trackWidthFt" | "wheelbaseFt" | "frontOverhangFt" | "rearOverhangFt">;
type Support = (point: Vec2) => number;
type GroundSample = { readonly status: "supported"; readonly elevationMm: number } | { readonly status: "off_surface" | "ambiguous_surface" | "unsupported_surface" };
const worst = (a: number, b: number) => Math.abs(a) >= Math.abs(b) ? a : b;

// Rotate the overhang line with the vehicle pitch. Beyond vertical there is no
// intersection with terrain ahead of that axle in the direction being tested.
function overhangHeight(run: number, pitch: number, degrees: number): number {
  const a = Math.atan(pitch) + degrees * Math.PI / 180;
  return a >= Math.PI / 2 ? Infinity : run * Math.tan(a);
}

/**
 * Sample one rigid span in its own heading. A trailer rests on the tractor's
 * interpolated support at the kingpin, never on a fictitious wheel there.
 * The same specified clearance applies to both spans. Angles apply only to
 * the leading and trailing ends of the combination.
 */
function checkBody(
  dims: Dimensions, rear: Vec2, heading: number, hitch: Support | undefined, last: boolean,
  limits: SweptPathLimits, sample: (path: Vec2[]) => GroundSample[],
  terrain: ReturnType<typeof gradingSurfaceQuery>,
  flag: (kind: ConflictKind, marginMm: number) => void,
): { report: BodyReport; support: Support; wheelGapMm: number } | "off_surface" | "ambiguous_surface" | "sampled_support_budget" {
  const length = dims.wheelbaseFt * FT;
  const track = trackWidthMmOf(dims);
  const frontEnd = dims.frontOverhangFt * FT;
  const rearEnd = dims.rearOverhangFt * FT;
  if (![length, track, frontEnd, rearEnd].every(Number.isFinite) || length <= 0 || track <= 0 || frontEnd < 0 || rearEnd < 0) {
    throw new RangeError("Terrain checks require positive wheelbase and track width and non-negative overhangs.");
  }
  const c = Math.cos(heading), s = Math.sin(heading);
  const point = (x: number, y: number): Vec2 => ({ x: rear.x + x * c - y * s, y: rear.y + x * s + y * c });

  // Match the plan solver's 300 mm spacing or finer. Include both axles,
  // the exact midpoint, both tips and the intervening overhang profiles.
  const offsets: number[] = [];
  for (const [a, b] of [[-rearEnd, 0], [0, length / 2], [length / 2, length], [length, length + frontEnd]] as const) {
    const n = Math.ceil((b - a) / 300);
    for (let i = 0; i < n; i++) offsets.push(a + (b - a) * i / n);
  }
  offsets.push(length + frontEnd);
  const ys = [-track / 2, 0, track / 2];
  const positions = offsets.flatMap(x => ys.map(y => ({ x, y })));
  // Also cover the bumper corners beyond the wheel tracks.
  const edge = dims.widthFt * FT / 2;
  for (const y of [-edge, edge]) positions.push({ x: -rearEnd, y }, { x: length + frontEnd, y });
  const path = positions.map(({ x, y }) => point(x, y));
  const samples = sample(path);
  if (samples.some(p => p.status === "ambiguous_surface")) return "ambiguous_surface";
  const coverageProblem = samples.some(p => p.status === "unsupported_surface") ? "sampled_support_budget" : "off_surface";
  // Exhausted exact-support budgets are uncovered slots, not heights or
  // clear verdicts. Preserve measurable axle conflicts if another probe is missing.
  const z = samples.map(p => p.status === "supported" ? p.elevationMm : null);
  // Each probe keeps its own slot, even if the terrain ends between two wheels.
  const axle = (x: number, support?: Support) => {
    const i = offsets.indexOf(x) * 3;
    const rightAt = path[i], leftAt = path[i + 2];
    if (!rightAt || !leftAt) return null;
    const right = support ? support(rightAt) : z[i];
    const left = support ? support(leftAt) : z[i + 2];
    if (left == null || right == null) return null;
    return { mid: (left + right) / 2, slope: (left - right) / track };
  };
  const r = axle(0), f = axle(length, hitch);
  if (!r || !f) return coverageProblem;
  const support = (p: Vec2) => {
    const dx = p.x - rear.x, dy = p.y - rear.y;
    const t = (dx * c + dy * s) / length;
    const y = dy * c - dx * s;
    return (1 - t) * (r.mid + y * r.slope) + t * (f.mid + y * f.slope);
  };
  const cross = worst(r.slope, f.slope);
  let grade = 0, rise = 0, approach = Infinity, departure = Infinity;
  let missingProbe = false;
  for (const [i, { x, y }] of positions.entries()) {
    const start = r.mid + y * r.slope, end = f.mid + y * f.slope;
    const pitch = (end - start) / length;
    if (x === 0 && Math.abs(y) <= track / 2) grade = worst(grade, pitch);
    const ground = z[i];
    if (ground == null) { missingProbe = true; continue; }
    if (x >= 0 && x <= length) {
      rise = Math.max(rise, ground - (start + pitch * x));
    } else if (x > length && !hitch && limits.approachAngleDeg !== undefined) {
      approach = Math.min(approach, end + overhangHeight(x - length, pitch, limits.approachAngleDeg) - ground);
    } else if (x < 0 && last && limits.departureAngleDeg !== undefined) {
      departure = Math.min(departure, start + overhangHeight(-x, -pitch, limits.departureAngleDeg) - ground);
    }
  }
  const peak = terrain ? footprintRise(terrain, rear, heading, length, edge, rearEnd, frontEnd, support) : 0;
  // Ambiguous ground prevents a reliable support check. A gap away from the
  // wheels leaves coverage incomplete but preserves known axle measurements.
  if (peak === "ambiguous_surface") return peak;
  if (limits.maxGradePct !== undefined) flag("grade_exceeded", (limits.maxGradePct / 100 - Math.abs(grade)) * length);
  if (limits.maxCrossSlopePct !== undefined) flag("cross_slope_exceeded", (limits.maxCrossSlopePct / 100 - Math.abs(cross)) * track);
  if (missingProbe || peak === null) return coverageProblem;
  rise = Math.max(rise, peak);
  const clearance = limits.groundClearanceMm === undefined ? null : limits.groundClearanceMm - rise;
  if (clearance !== null) flag("high_centred", clearance);
  flag("front_overhang_strike", approach);
  flag("rear_overhang_strike", departure);
  return {
    support,
    // Coplanar corners have equal left-right rises at both axles. The
    // trailer front is a hitch interpolation, not a pair of wheel contacts.
    wheelGapMm: hitch ? 0 : Math.abs((f.slope - r.slope) * track),
    report: {
      gradePct: grade * 100, crossSlopePct: cross * 100, breakOverMarginMm: clearance,
      approachMarginMm: Number.isFinite(approach) ? approach : null,
      departureMarginMm: Number.isFinite(departure) ? departure : null,
    },
  };
}

/** Read-only terrain screen at solved poses. PASS covers only supplied limits
 * at these stations. It cannot establish continuous clearance or suspension response. */
export function evaluateSweptPathTerrain(
  result: SweptPathResult, elements: Readonly<Record<string, BimElement>>, opts: SweptPathTerrainOptions,
): SweptPathTerrainResult {
  const { surfaceId, ...overrides } = sweptPathTerrainSchema.parse(opts);
  const vehicle = result.vehicle;
  trackWidthMmOf(vehicle);
  if (vehicle.trailer) trackWidthMmOf(vehicle.trailer);
  // An absent project value inherits the vehicle limit. A numeric zero is explicit.
  const limits = sweptPathLimitsSchema.parse(vehicle);
  for (const key of sweptPathLimitsSchema.keyof().options) {
    const value = overrides[key];
    if (value !== undefined) limits[key] = value;
  }
  const configured = Object.values(limits).some(v => v !== undefined);
  const conflicts: SweptPathTerrainConflict[] = [];
  const elementId = asElementId(surfaceId);
  const selected = elements[elementId];
  const terrain = selected && String(selected.kind) === GRADING_SURFACE_KIND ? gradingSurfaceQuery(selected) : null;
  // Distinguish a rejected double-covered surface from an absent one once,
  // before walking the stations. Neither can provide a usable wheel height.
  const rejected = !terrain && selected && String(selected.kind) === GRADING_SURFACE_KIND ? decodeGradingRecord(selected) : null;
  const ambiguous = rejected && !rejected.ok && rejected.overlappingFaces;
  // The same live-record and registered surface face gate as the kernel
  // sampler, without consulting its tolerant Civil height to decide support.
  // Other registered surface kinds retain their existing batch sampler.
  const civil = !!selected && String(selected.kind) === GRADING_SURFACE_KIND;
  const registered = isLiveElement(selected) && !!(elementKindTable().row(selected.kind)?.surfaceQuery ?? kernelKindRow(selected.kind)?.surfaceQuery);
  const sample = (path: Vec2[]): GroundSample[] => civil
    ? path.map(p => registered && terrain ? terrain.sampledSupportAt(p.x, p.y) : { status: "off_surface" })
    : querySurfaceElevations(elements, path, { elementId, includeSlope: false }).map(p =>
      p ? { status: "supported", elevationMm: p.elevationMm } : { status: "off_surface" });

  let peakWheelMismatch: SweptPathTerrainResult["peakWheelMismatch"] = null;
  const stations = result.poses.map((pose): Station => {
    const { stationMm, trailerCorners } = pose;
    const flag = (body: SweptPathTerrainConflict["body"]) => (kind: ConflictKind, marginMm: number) => {
      if (marginMm < -1e-6) conflicts.push({ stationMm, body, surfaceId, kind, marginMm });
    };
    const tractorCheck = ambiguous ? "ambiguous_surface" : checkBody(vehicle, pose.rearAxle, pose.headingRad, undefined, !vehicle.trailer, limits, sample, terrain, flag("tractor"));
    const tractor = typeof tractorCheck === "string" ? null : tractorCheck;
    // Keep the first witness on ties within the terrain margin tolerance.
    if (tractor && tractor.wheelGapMm > (peakWheelMismatch?.gapMm ?? 0) + 1e-6) {
      peakWheelMismatch = { gapMm: tractor.wheelGapMm, stationMm };
    }
    let unavailable: ConflictKind = typeof tractorCheck === "string" ? tractorCheck : "off_surface";
    let trailer: BodyReport | null = null;
    if (vehicle.trailer && tractor && trailerCorners) {
      const [fl, , rr, rl] = trailerCorners;
      const heading = Math.atan2(fl.y - rl.y, fl.x - rl.x);
      const overhang = vehicle.trailer.rearOverhangFt * FT;
      const rear = {
        x: (rl.x + rr.x) / 2 + overhang * Math.cos(heading),
        y: (rl.y + rr.y) / 2 + overhang * Math.sin(heading),
      };
      const trailerCheck = checkBody(vehicle.trailer, rear, heading, tractor.support, true, limits, sample, terrain, flag("trailer"));
      if (typeof trailerCheck === "string") unavailable = trailerCheck;
      else trailer = trailerCheck.report;
    }
    const covered = !!tractor && (!vehicle.trailer || !!trailer);
    if (!covered) conflicts.push({
      stationMm, body: tractor ? "trailer" : "tractor", surfaceId, kind: unavailable, marginMm: null,
    });
    return { stationMm, evaluated: covered && configured, tractor: tractor?.report ?? null, ...(vehicle.trailer ? { trailer } : {}) };
  });
  const incomplete = !stations.length || stations.some(p => !p.evaluated);
  const status = conflicts.some(c => c.marginMm !== null) ? "CONFLICT" : incomplete ? "NOT_EVALUATED" : "PASS";
  let peakGradePct: number | null = null;
  for (const station of stations) {
    if (station.evaluated && station.tractor) {
      peakGradePct = Math.max(peakGradePct ?? 0, Math.abs(station.tractor.gradePct), Math.abs(station.trailer?.gradePct ?? 0));
    }
  }
  return { surfaceId, limits, stations, conflicts, status, peakGradePct, peakWheelMismatch, pass: status === "PASS" };
}
