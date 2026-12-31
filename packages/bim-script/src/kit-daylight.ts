// SPDX-License-Identifier: Apache-2.0
import { isReadonlyArray } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

/**
 * `building.daylight`: a daylight study of rooms, typed. The solver is the
 * Electrical add-on's CIE sky dome, sun beam and patch radiosity through
 * glazing (`electrical.daylight_study` read); this turns its numbers into
 * measures and names every room it could not study and why.
 */

/** "overcast" (CIE overcast sky, the daylight factor's sky), or a clear sky with the sun placed from the site at a local standard date and time. */
export type DaylightSky = "overcast" | { readonly kind: "sunny"; readonly at: string };

export interface DaylightStudySpec {
  /** Room or space ids or numbers. Omitted: every room on `level`, or in the model. Empty: none. */
  readonly rooms?: readonly string[];
  /** A level id or name: only its rooms. */
  readonly level?: string;
  /** Default "overcast". */
  readonly sky?: DaylightSky;
  /** Workplane height above each room's floor (default 30 in.). */
  readonly workplane?: Measure;
  /** Grid spacing on the workplane (default 2 ft), 0.5 ft to 20 ft. */
  readonly grid?: Measure;
  /** Unobstructed outdoor horizontal sky illuminance (default 1,000 fc, 10,764 lx). Daylight factors don't depend on it. */
  readonly outdoorIlluminance?: Measure;
  /** What `shareAboveThreshold` counts, supplied by you: a daylight factor (a fraction, 0.02 = 2 %, overcast only) or an illuminance. */
  readonly threshold?: { readonly daylightFactor: number } | { readonly illuminance: Measure };
}

export type DaylightRoomReason =
  | "not_found" | "ambiguous" | "not_a_room" | "other_level" | "plenum" | "no_outline"
  | "covered_by_space" | "no_workplane" | "no_glazing" | "open_to_sky"
  | "missing_glazing_transmittance" | "unreadable_roof_geometry";

export type DaylightSourceKind = "exterior_wall" | "roof_glazing" | "borrowed_light";

export interface DaylightGridPoint {
  readonly at: PlanPoint;
  readonly illuminance: Measure;
  /** Overcast only; null under a sunny sky. */
  readonly daylightFactor: number | null;
}

export interface DaylightRoom {
  /** What was asked for (an id or number), else the room's id. */
  readonly ask: string;
  readonly roomId: string | null;
  readonly kind: "space" | "room" | null;
  readonly number: string;
  readonly name: string;
  readonly level: string | null;
  readonly state: "checked" | "not_checked";
  readonly reasons: readonly { readonly code: DaylightRoomReason; readonly message: string }[];
  readonly area: Measure | null;
  /** Exterior walls with a window or glazing opening into the room. */
  readonly glazedWallIds: readonly string[];
  /** Light reaches the workplane from above (skylight, sloped roof glazing, or overhead opening). */
  readonly roofLight: boolean;
  /** Number of skylights, glazed sloped roof panels, or roof-light openings reaching the room. */
  readonly roofApertureCount: number;
  /** Number of open doorways or glazed interior doors/partitions borrowing light from an adjacent daylit room. */
  readonly borrowedApertureCount: number;
  /** Distinct daylight source categories reaching the room: exterior walls, roof glazing, and/or borrowed light. */
  readonly sources: readonly DaylightSourceKind[];
  readonly meanIlluminance: Measure | null;
  readonly minIlluminance: Measure | null;
  readonly maxIlluminance: Measure | null;
  /** Mean and minimum daylight factor as fractions (0.02 = 2 %), overcast only. */
  readonly meanDf: number | null;
  readonly minDf: number | null;
  /** Share of grid points at or above the threshold (0 to 1); null with no threshold. */
  readonly shareAboveThreshold: number | null;
  readonly grid: { readonly spacing: Measure; readonly height: Measure; readonly elevation: Measure | null; readonly points: readonly DaylightGridPoint[] };
}

export interface DaylightStudy {
  readonly sky: {
    readonly requested: "overcast" | "sunny";
    /** "overcast" when a sunny sky was asked for but the site has no location or the sun is down (see notes). */
    readonly used: "overcast" | "sunny";
    readonly at: string | null;
    /** The sun at `at` from the site's location; azimuth from true north, azimuthFromPlanNorth from the model's plan north. */
    readonly sun: { readonly altitude: Measure; readonly azimuth: Measure; readonly azimuthFromPlanNorth: Measure } | null;
    readonly outdoorIlluminance: Measure;
  };
  readonly notes: readonly { readonly code: "no_site_location" | "sun_below_horizon" | "time_zone_assumed"; readonly message: string }[];
  readonly threshold: { readonly daylightFactor: number } | { readonly illuminance: Measure } | null;
  readonly rooms: readonly DaylightRoom[];
  readonly summary: { readonly checked: number; readonly notChecked: number };
}

interface ReadRoom {
  ask: string; roomId: string | null; kind: "space" | "room" | null; number: string; name: string; levelName: string | null;
  state: "checked" | "not_checked"; reasons: { code: DaylightRoomReason; message: string }[];
  areaMm2: number | null; workplaneElevationMm: number | null; glazedWallIds: string[]; roofLight: boolean;
  roofApertureCount: number; borrowedApertureCount: number; sources: DaylightSourceKind[];
  meanLux: number | null; minLux: number | null; maxLux: number | null; meanDaylightFactor: number | null; minDaylightFactor: number | null;
  shareAboveThreshold: number | null; points: { x: number; y: number; lux: number; daylightFactor: number | null }[];
}
interface ReadResult {
  sky: { requested: "overcast" | "sunny"; used: "overcast" | "sunny"; at: string | null; sun: { altitudeDeg: number; azimuthTrueDeg: number; azimuthModelDeg: number } | null; outdoorLux: number };
  notes: DaylightStudy["notes"];
  workplaneMm: number; gridMm: number;
  rooms: ReadRoom[];
  summary: { checked: number; notChecked: number };
}

const KEYS = knownOptionKeys<DaylightStudySpec>({ rooms: true, level: true, sky: true, workplane: true, grid: true, outdoorIlluminance: true, threshold: true });

function inUnit(m: unknown, unit: "mm" | "lx", name: string): number {
  if (!m || typeof m !== "object" || typeof (m as Measure).value !== "number") throw new ScriptRunError(`building.daylight: ${name} must be a measure (${unit === "mm" ? "units.in(30)" : 'units.of("illuminance", 500, "lx")'}).`);
  try {
    return measureIn(m as Measure, unit);
  } catch {
    throw new ScriptRunError(`building.daylight: ${name} must be ${unit === "mm" ? "a length" : "an illuminance"}, got ${(m as Measure).kind}.`);
  }
}

const lux = (v: number | null) => (v === null ? null : measure("illuminance", v, "lx"));
const mm = (v: number) => measure("length", v, "mm");
const deg = (v: number) => measure("angle", v, "deg");

/**
 * A daylight study of rooms: per room the mean and minimum daylight factor (overcast sky), the illuminance on a
 * workplane grid, and the share of the grid at or above a threshold you supply. A sunny sky places the sun from the
 * site's location and a local date and time; without a site location (or with the sun down) the study says so and
 * runs overcast only. Rooms with no glazing, no workplane, open to the sky, on another level or not found are listed
 * as not checked with the reason. No rating-scheme threshold is built in. A study, not a certification.
 * Reads the whole model: declare reads: { all: true }. Read-only.
 */
export function daylight(ctx: ScriptContext, spec: DaylightStudySpec = {}): DaylightStudy {
  if (!spec || typeof spec !== "object") throw new ScriptRunError("building.daylight takes { rooms?, level?, sky?, workplane?, grid?, threshold? }.");
  assertKnownOptions(spec, KEYS, "building.daylight");
  // Light comes in through every wall, window and roof around a room: never study a slice.
  onCompleteWorking(ctx, "building.daylight", () => null);
  const input: Record<string, unknown> = {};
  if (spec.rooms !== undefined) {
    if (!isReadonlyArray(spec.rooms) || spec.rooms.some((r) => typeof r !== "string" || r.trim() === "")) throw new ScriptRunError("building.daylight: rooms must be a list of room or space ids or numbers.");
    input.rooms = [...spec.rooms];
  }
  if (spec.level !== undefined) {
    if (typeof spec.level !== "string" || spec.level.trim() === "") throw new ScriptRunError("building.daylight: level must be a level id or name.");
    input.level = spec.level;
  }
  if (spec.sky !== undefined) {
    if (spec.sky === "overcast") input.sky = { kind: "overcast" };
    else if (spec.sky && typeof spec.sky === "object" && spec.sky.kind === "sunny" && typeof spec.sky.at === "string") {
      assertKnownOptions(spec.sky, knownOptionKeys<{ kind: string; at: string }>({ kind: true, at: true }), "building.daylight sky");
      input.sky = { kind: "sunny", at: spec.sky.at };
    } else throw new ScriptRunError('building.daylight: sky is "overcast" or { kind: "sunny", at: "2027-03-21T12:00" }.');
  }
  if (spec.workplane !== undefined) input.workplaneMm = inUnit(spec.workplane, "mm", "workplane");
  if (spec.grid !== undefined) input.gridMm = inUnit(spec.grid, "mm", "grid");
  if (spec.outdoorIlluminance !== undefined) input.outdoorLux = inUnit(spec.outdoorIlluminance, "lx", "outdoorIlluminance");
  let threshold: DaylightStudy["threshold"] = null;
  if (spec.threshold !== undefined) {
    const t = spec.threshold as { daylightFactor?: unknown; illuminance?: unknown };
    if (!t || typeof t !== "object") throw new ScriptRunError("building.daylight: threshold is { daylightFactor } or { illuminance }.");
    assertKnownOptions(t, knownOptionKeys<{ daylightFactor: number; illuminance: Measure }>({ daylightFactor: true, illuminance: true }), "building.daylight threshold");
    const hasDf = t.daylightFactor !== undefined;
    const hasLux = t.illuminance !== undefined;
    if (hasDf === hasLux) throw new ScriptRunError("building.daylight: threshold takes exactly one of daylightFactor (a fraction, 0.02 = 2 %) or illuminance.");
    if (hasDf) {
      if (typeof t.daylightFactor !== "number" || !(t.daylightFactor >= 0 && t.daylightFactor <= 1)) throw new ScriptRunError("building.daylight: threshold.daylightFactor is a fraction from 0 to 1 (0.02 = 2 %).");
      input.threshold = { daylightFactor: t.daylightFactor };
      threshold = { daylightFactor: t.daylightFactor };
    } else {
      const v = inUnit(t.illuminance, "lx", "threshold.illuminance");
      if (!(v >= 0)) throw new ScriptRunError("building.daylight: threshold.illuminance can't be below zero.");
      input.threshold = { lux: v };
      threshold = { illuminance: t.illuminance as Measure };
    }
  }

  let out: ReadResult;
  try {
    out = ctx.read<ReadResult>("electrical.daylight_study", input);
  } catch (error) {
    const words = error instanceof Error ? error.message : String(error);
    throw new ScriptRunError(`building.daylight: ${words.replace(/^Daylight factor and illuminance[^:]*: /, "")}`);
  }
  const spacing = mm(out.gridMm);
  const height = mm(out.workplaneMm);
  return {
    sky: {
      requested: out.sky.requested,
      used: out.sky.used,
      at: out.sky.at,
      sun: out.sky.sun ? { altitude: deg(out.sky.sun.altitudeDeg), azimuth: deg(out.sky.sun.azimuthTrueDeg), azimuthFromPlanNorth: deg(out.sky.sun.azimuthModelDeg) } : null,
      outdoorIlluminance: measure("illuminance", out.sky.outdoorLux, "lx"),
    },
    notes: out.notes,
    threshold,
    rooms: out.rooms.map((r): DaylightRoom => ({
      ask: r.ask,
      roomId: r.roomId,
      kind: r.kind,
      number: r.number,
      name: r.name,
      level: r.levelName,
      state: r.state,
      reasons: r.reasons,
      area: r.areaMm2 === null ? null : measure("area", r.areaMm2 / 1e6, "m2"),
      glazedWallIds: r.glazedWallIds,
      roofLight: r.roofLight,
      roofApertureCount: r.roofApertureCount,
      borrowedApertureCount: r.borrowedApertureCount,
      sources: r.sources,
      meanIlluminance: lux(r.meanLux),
      minIlluminance: lux(r.minLux),
      maxIlluminance: lux(r.maxLux),
      meanDf: r.meanDaylightFactor,
      minDf: r.minDaylightFactor,
      shareAboveThreshold: r.shareAboveThreshold,
      grid: {
        spacing,
        height,
        elevation: r.workplaneElevationMm === null ? null : mm(r.workplaneElevationMm),
        points: r.points.map((p) => ({ at: { x: mm(p.x), y: mm(p.y) }, illuminance: measure("illuminance", p.lux, "lx"), daylightFactor: p.daylightFactor })),
      },
    })),
    summary: out.summary,
  };
}
