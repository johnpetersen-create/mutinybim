// SPDX-License-Identifier: Apache-2.0
import { isReadonlyArray } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import type {
  AnnualDaylightNoteCode,
  AnnualDaylightRoomResult,
  AnnualDaylightSiteSummary,
  AnnualDaylightStudyResult,
  AnnualDaylightUnstudiedRoom,
  AnnualDaylightWeatherSummary,
  HourlySkyPoint,
} from "@permitzip/bim-pack-electrical";
import { ScriptRunError, type ScriptContext } from "./context";
import { refuseExtraUnit } from "./length-option";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

export type {
  AnnualDaylightNoteCode,
  AnnualDaylightRoomResult,
  AnnualDaylightSiteSummary,
  AnnualDaylightStudyResult,
  AnnualDaylightUnstudiedRoom,
  AnnualDaylightWeatherSummary,
  HourlySkyPoint,
};

const MM_PER_FT = 304.8;
const MM_PER_IN = 25.4;

export interface AnnualDaylightSiteSpec {
  readonly latitudeDeg: number;
  readonly longitudeDeg: number;
  readonly trueNorthDeg?: number;
  readonly tzOffsetHours?: number;
}

export interface AnnualDaylightOccupiedHoursSpec {
  /** Local standard clock start hour, inclusive (0..23, default 8). */
  readonly start: number;
  /** Local standard clock end hour, exclusive (1..24, default 18; must be > start). */
  readonly end: number;
}

export interface AnnualDaylightThresholdsSpec {
  /** sDA illuminance target in lux (default 300). */
  readonly targetLux?: number;
  /** sDA minimum fraction of annual occupied hours in (0, 1] (default 0.5). */
  readonly targetFraction?: number;
  /** ASE direct-sunlight-only illuminance threshold in lux (default 1000). */
  readonly aseLux?: number;
  /** ASE annual occupied hours threshold; sensor exceeds ASE when hours > aseHours (default 250). */
  readonly aseHours?: number;
}

export interface AnnualDaylightStudySpec {
  /** Room or space ids or numbers. Omitted: every room on `level`, or in the model. Empty: none. */
  readonly rooms?: readonly string[];
  /** Optional level id or name filter. */
  readonly level?: string;
  /** Caller-supplied EnergyPlus Weather (`.epw`) text. Mutually exclusive with `hourly`. */
  readonly epw?: string;
  /** Caller-supplied hourly sky irradiance records. Mutually exclusive with `epw`. */
  readonly hourly?: readonly HourlySkyPoint[];
  /** Attribution label for the weather/sky dataset (defaults to EPW header source or `"caller-supplied hourly sky data"`). */
  readonly source?: string;
  /** Station/location label for the weather/sky dataset (defaults to EPW `LOCATION` header or `"caller-supplied"`). */
  readonly location?: string;
  /** Explicit site coordinates overriding the model's site frame. Required when the model has no site location. */
  readonly site?: AnnualDaylightSiteSpec;
  /** Annual occupied schedule in local standard time (default `{ start: 8, end: 18 }` = 3,650 h/yr). */
  readonly occupiedHours?: AnnualDaylightOccupiedHoursSpec;
  /** Metric thresholds (defaults: `sDA 300/50%` and `ASE 1000,250h`). */
  readonly thresholds?: AnnualDaylightThresholdsSpec;
  /** Sensor grid spacing on the workplane (length Measure or feet number; default 2 ft). */
  readonly gridSpacing?: Measure | number;
  /** Workplane elevation AFF (length Measure or inches number; default 30 in.). */
  readonly workplaneHeight?: Measure | number;
}

const SPEC_KEYS = knownOptionKeys<AnnualDaylightStudySpec>({
  rooms: true,
  level: true,
  epw: true,
  hourly: true,
  source: true,
  location: true,
  site: true,
  occupiedHours: true,
  thresholds: true,
  gridSpacing: true,
  workplaneHeight: true,
});

const SITE_KEYS = knownOptionKeys<AnnualDaylightSiteSpec>({
  latitudeDeg: true,
  longitudeDeg: true,
  trueNorthDeg: true,
  tzOffsetHours: true,
});

const OCCUPIED_KEYS = knownOptionKeys<AnnualDaylightOccupiedHoursSpec>({
  start: true,
  end: true,
});

const THRESHOLDS_KEYS = knownOptionKeys<AnnualDaylightThresholdsSpec>({
  targetLux: true,
  targetFraction: true,
  aseLux: true,
  aseHours: true,
});

const HOURLY_KEYS = knownOptionKeys<HourlySkyPoint>({
  month: true,
  day: true,
  hour: true,
  dniWm2: true,
  dhiWm2: true,
});

function lengthToMm(value: Measure | number | undefined, numericUnit: "ft" | "in", name: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`electrical.annualDaylightStudy: ${name} must be a finite number or length Measure.`);
    return value * (numericUnit === "ft" ? MM_PER_FT : MM_PER_IN);
  }
  refuseExtraUnit(value, name);
  if (!value || typeof value !== "object" || typeof value.value !== "number") {
    throw new ScriptRunError(`electrical.annualDaylightStudy: ${name} must be a length Measure or number.`);
  }
  try {
    return measureIn(value, "mm");
  } catch {
    throw new ScriptRunError(`electrical.annualDaylightStudy: ${name} must be a length Measure, got ${String(value.kind)}.`);
  }
}

/**
 * Runs a climate-based annual daylight study (`sDA 300/50%`, `ASE 1000,250h`,
 * and annual occupied illuminance per IES LM-83) from caller-supplied hourly
 * sky/weather data (`epw` text or explicit `hourly` DNI/DHI records).
 *
 * Strictly read-only. Reuses the daylight study's room/aperture/glazing/roof-light
 * and 3D occlusion solver; reports unstudied rooms honestly with reasons and fails
 * closed on missing site coordinates or malformed/empty weather data.
 * Requires `reads: { all: true }`.
 */
export function annualDaylightStudy(ctx: ScriptContext, spec: AnnualDaylightStudySpec): AnnualDaylightStudyResult {
  if (!spec || typeof spec !== "object") {
    throw new ScriptRunError("electrical.annualDaylightStudy takes { epw | hourly, rooms?, level?, site?, occupiedHours?, thresholds?, gridSpacing?, workplaneHeight?, source?, location? }.");
  }
  assertKnownOptions(spec, SPEC_KEYS, "electrical.annualDaylightStudy");

  if (spec.site !== undefined) {
    if (!spec.site || typeof spec.site !== "object") throw new ScriptRunError("electrical.annualDaylightStudy: site must be { latitudeDeg, longitudeDeg, trueNorthDeg?, tzOffsetHours? }.");
    assertKnownOptions(spec.site, SITE_KEYS, "electrical.annualDaylightStudy.site");
  }
  if (spec.occupiedHours !== undefined) {
    if (!spec.occupiedHours || typeof spec.occupiedHours !== "object") throw new ScriptRunError("electrical.annualDaylightStudy: occupiedHours must be { start, end }.");
    assertKnownOptions(spec.occupiedHours, OCCUPIED_KEYS, "electrical.annualDaylightStudy.occupiedHours");
  }
  if (spec.thresholds !== undefined) {
    if (!spec.thresholds || typeof spec.thresholds !== "object") throw new ScriptRunError("electrical.annualDaylightStudy: thresholds must be { targetLux?, targetFraction?, aseLux?, aseHours? }.");
    assertKnownOptions(spec.thresholds, THRESHOLDS_KEYS, "electrical.annualDaylightStudy.thresholds");
  }
  if (spec.hourly !== undefined) {
    if (!isReadonlyArray(spec.hourly)) throw new ScriptRunError("electrical.annualDaylightStudy: hourly must be an array of { month, day, hour, dniWm2, dhiWm2 } records.");
    for (let i = 0; i < spec.hourly.length; i++) {
      const row = spec.hourly[i];
      if (!row || typeof row !== "object") throw new ScriptRunError(`electrical.annualDaylightStudy.hourly[${i}] must be an object { month, day, hour, dniWm2, dhiWm2 }.`);
      assertKnownOptions(row, HOURLY_KEYS, `electrical.annualDaylightStudy.hourly[${i}]`);
    }
  }
  if (spec.rooms !== undefined && (!isReadonlyArray(spec.rooms) || spec.rooms.some((r) => typeof r !== "string" || r.trim() === ""))) {
    throw new ScriptRunError("electrical.annualDaylightStudy: rooms must be a list of room or space ids or numbers.");
  }
  if (spec.level !== undefined && (typeof spec.level !== "string" || spec.level.trim() === "")) {
    throw new ScriptRunError("electrical.annualDaylightStudy: level must be a non-empty level id or name.");
  }
  if (spec.epw !== undefined && typeof spec.epw !== "string") {
    throw new ScriptRunError("electrical.annualDaylightStudy: epw must be an EnergyPlus Weather (.epw) string.");
  }

  const gridMm = lengthToMm(spec.gridSpacing, "ft", "gridSpacing");
  const workplaneMm = lengthToMm(spec.workplaneHeight, "in", "workplaneHeight");

  // Full architectural shell required (windows, walls, roofs, rooms, overhangs).
  onCompleteWorking(ctx, "electrical.annualDaylightStudy", () => null);

  const input: Record<string, unknown> = {
    ...(spec.rooms !== undefined ? { rooms: [...spec.rooms] } : {}),
    ...(spec.level !== undefined ? { level: spec.level } : {}),
    ...(spec.epw !== undefined ? { epw: spec.epw } : {}),
    ...(spec.hourly !== undefined ? { hourly: spec.hourly.map((h) => ({ ...h })) } : {}),
    ...(spec.source !== undefined ? { source: spec.source } : {}),
    ...(spec.location !== undefined ? { location: spec.location } : {}),
    ...(spec.site !== undefined ? { site: { ...spec.site } } : {}),
    ...(spec.occupiedHours !== undefined ? { occupiedHours: { ...spec.occupiedHours } } : {}),
    ...(spec.thresholds !== undefined ? { thresholds: { ...spec.thresholds } } : {}),
    ...(gridMm !== undefined ? { gridMm } : {}),
    ...(workplaneMm !== undefined ? { workplaneMm } : {}),
  };

  try {
    return ctx.read<AnnualDaylightStudyResult>("electrical.annual_daylight_study", input);
  } catch (error) {
    const words = error instanceof Error ? error.message : String(error);
    throw new ScriptRunError(`electrical.annualDaylightStudy: ${words}`);
  }
}
