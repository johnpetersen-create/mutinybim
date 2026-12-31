// SPDX-License-Identifier: Apache-2.0
import {
  computeSolarPosition,
  dayOfYearFromMonthDay,
  isReadonlyArray,
  siteOf,
  type ModelState,
} from "@permitzip/bim-kernel";
import {
  DEFAULT_GRID_MM,
  DEFAULT_WORKPLANE_MM,
  DaylightStudyError,
  evaluateDaylightStudy,
  type DaylightRoomReasonCode,
  type DaylightSourceKind,
} from "./daylight-study";
import { occlusionIndexOf, type RayQueryOptions } from "./occlusion";

/**
 * Climate-based Annual Daylight Study (`sDA`, `ASE`, and annual occupied
 * illuminance per IES LM-83-12 / LM-83-23) from caller-supplied hourly sky /
 * weather data (`epw` text or explicit `hourly` DNI/DHI records).
 *
 * Architecture (Kernel Lens):
 * - Single owner of room/aperture/grid/unstudied room classification: reuses
 *   `evaluateDaylightStudy` (overcast diffuse sky dome + sloped roof glazing +
 *   borrowed light + 4-bounce diffuse patch radiosity) and `occlusionIndexOf`
 *   (3D ray-aperture-occlusion with glazing VLT & Fresnel attenuation).
 * - Single owner of solar ephemeris: reuses `@permitzip/bim-kernel`'s
 *   `computeSolarPosition` respecting site latitude, longitude, timezone, and
 *   model `trueNorthDeg`.
 * - Never fabricates weather files or site locations: fails closed on missing
 *   site coordinates or malformed/empty weather data.
 */

export const DEFAULT_OCCUPIED_START_HOUR = 8;
export const DEFAULT_OCCUPIED_END_HOUR = 18;
export const DEFAULT_SDA_TARGET_LUX = 300;
export const DEFAULT_SDA_TARGET_FRACTION = 0.5;
export const DEFAULT_ASE_LUX = 1000;
export const DEFAULT_ASE_HOURS = 250;
/** Standard CIE/IES diffuse sky luminous efficacy (lm/W). */
export const DIFFUSE_LUMINOUS_EFFICACY_LM_PER_W = 110;
/** Standard CIE/IES direct solar beam luminous efficacy (lm/W). */
export const DIRECT_LUMINOUS_EFFICACY_LM_PER_W = 105;

const MIN_DIRECT_SUN_ALTITUDE_DEG = 0.5;
const SUN_BIN_STEP_DEG = 3;
const AZ_BIN_COUNT = Math.round(360 / SUN_BIN_STEP_DEG);
const SKY_RAY_MM = 120_000;
const EPW_MISSING_RADIATION = 9999;
const MAX_HOURLY_RECORDS = 20_000;
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

const SUN_RAY_OPTS: RayQueryOptions = {
  includeFurniture: false,
  includeStairs: true,
  includeCeilings: true,
  opaqueRoofHoles: false,
};

export class AnnualDaylightStudyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AnnualDaylightStudyError";
  }
}

export interface HourlySkyPoint {
  /** Calendar month in 1..12. */
  readonly month: number;
  /** Calendar day of month in 1..31. */
  readonly day: number;
  /** Local standard clock hour (0..23 interval `[hour, hour+1)`, or EPW 1..24 interval `[hour-1, hour)`). */
  readonly hour: number;
  /** Direct Normal Irradiance (W/m²), >= 0. */
  readonly dniWm2: number;
  /** Diffuse Horizontal Irradiance (W/m²), >= 0. */
  readonly dhiWm2: number;
}

export interface ParsedEpwLocation {
  readonly city: string;
  readonly region: string;
  readonly country: string;
  readonly dataSource: string;
  readonly wmoStation: string;
  readonly latitudeDeg: number;
  readonly longitudeDeg: number;
  readonly tzOffsetHours: number;
  readonly elevationM: number;
}

export interface ParsedEpwWeather {
  readonly location: ParsedEpwLocation;
  readonly label: string;
  readonly source: string;
  readonly hourly: readonly HourlySkyPoint[];
}

export interface AnnualDaylightSiteOptions {
  readonly latitudeDeg: number;
  readonly longitudeDeg: number;
  readonly trueNorthDeg?: number;
  readonly tzOffsetHours?: number;
}

export interface AnnualDaylightOccupiedHoursOptions {
  /** Local standard clock start hour, inclusive (0..23, default 8). */
  readonly start: number;
  /** Local standard clock end hour, exclusive (1..24, default 18; must be > start). */
  readonly end: number;
}

export interface AnnualDaylightThresholdsOptions {
  /** sDA illuminance target in lux (default 300). */
  readonly targetLux?: number;
  /** sDA minimum fraction of annual occupied hours in (0, 1] (default 0.5). */
  readonly targetFraction?: number;
  /** ASE direct-sunlight-only illuminance threshold in lux (default 1000). */
  readonly aseLux?: number;
  /** ASE annual occupied hours threshold; sensor exceeds ASE when hours > aseHours (default 250). */
  readonly aseHours?: number;
}

export interface AnnualDaylightStudyOptions {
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
  readonly site?: AnnualDaylightSiteOptions;
  /** Annual occupied schedule in local standard time (default `{ start: 8, end: 18 }` = 3,650 h/yr for 365 days). */
  readonly occupiedHours?: AnnualDaylightOccupiedHoursOptions;
  /** Metric thresholds (defaults: `sDA 300/50%` and `ASE 1000,250h`). */
  readonly thresholds?: AnnualDaylightThresholdsOptions;
  /** Workplane height above each room's floor, mm (default 762 mm / 30 in.). */
  readonly workplaneMm?: number;
  /** Sensor grid spacing on the workplane, mm (default 609.6 mm / 2 ft). */
  readonly gridMm?: number;
}

export type AnnualDaylightNoteCode =
  | "time_zone_assumed"
  | "time_zone_from_epw"
  | "epw_site_mismatch"
  | "partial_year_weather";

export interface AnnualDaylightWeatherSummary {
  readonly format: "epw" | "hourly";
  readonly source: string;
  readonly location: string;
  readonly totalHoursRead: number;
  readonly occupiedHoursCount: number;
  readonly sunlitOccupiedHoursCount: number;
  readonly peakDniWm2: number;
  readonly peakDhiWm2: number;
}

export interface AnnualDaylightSiteSummary {
  readonly source: "explicit" | "model";
  readonly latitudeDeg: number;
  readonly longitudeDeg: number;
  readonly tzOffsetHours: number;
  readonly tzAssumed: boolean;
  readonly trueNorthDeg: number;
}

export interface AnnualDaylightRoomResult {
  readonly ask: string;
  readonly roomId: string;
  readonly kind: "space" | "room";
  readonly number: string;
  readonly name: string;
  readonly levelId: string | null;
  readonly levelName: string | null;
  readonly areaMm2: number;
  readonly workplaneElevationMm: number;
  readonly glazedWallIds: readonly string[];
  readonly roofLight: boolean;
  readonly roofApertureCount: number;
  readonly borrowedApertureCount: number;
  readonly sources: readonly DaylightSourceKind[];
  readonly sensorCount: number;
  readonly occupiedHoursCount: number;
  /** Spatial Daylight Autonomy (% of sensors achieving >= targetLux for >= targetFraction of occupied hours), 0..100. */
  readonly sdaPct: number;
  /** Annual Sunlight Exposure (% of sensors receiving >= aseLux of direct sunlight only for > aseHours occupied hours), 0..100. */
  readonly asePct: number;
  /** Mean illuminance across all sensors and all occupied hours (lux). */
  readonly meanOccupiedLux: number;
  /** Mean diffuse sky daylight factor across sensors (fraction, 0.02 = 2%). */
  readonly meanDaylightFactor: number;
  readonly sdaPassingSensors: number;
  readonly aseExceedingSensors: number;
}

export interface AnnualDaylightUnstudiedRoom {
  readonly ask: string;
  readonly roomId: string | null;
  readonly kind: "space" | "room" | null;
  readonly number: string;
  readonly name: string;
  readonly levelId: string | null;
  readonly levelName: string | null;
  readonly reasons: readonly { readonly code: DaylightRoomReasonCode; readonly message: string }[];
}

export interface AnnualDaylightStudyResult {
  readonly methodology: "IES LM-83-12 / LM-83-23 climate-based annual daylight study";
  readonly site: AnnualDaylightSiteSummary;
  readonly occupiedHours: { readonly start: number; readonly end: number; readonly count: number };
  readonly thresholds: {
    readonly targetLux: number;
    readonly targetFraction: number;
    readonly aseLux: number;
    readonly aseHours: number;
    readonly sdaLabel: string;
    readonly aseLabel: string;
  };
  readonly workplaneMm: number;
  readonly gridMm: number;
  readonly weatherSummary: AnnualDaylightWeatherSummary;
  readonly rooms: readonly AnnualDaylightRoomResult[];
  readonly unstudied: readonly AnnualDaylightUnstudiedRoom[];
  readonly summary: {
    readonly studiedRooms: number;
    readonly unstudiedRooms: number;
    readonly totalSensors: number;
    readonly areaWeightedSdaPct: number | null;
    readonly areaWeightedAsePct: number | null;
    readonly meanOccupiedLux: number | null;
  };
  readonly assumptions: readonly string[];
  readonly notes: readonly { readonly code: AnnualDaylightNoteCode; readonly message: string }[];
  readonly elapsedMs: number;
}

function round(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

function validateCalendarDate(month: number, day: number, label: string): void {
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new AnnualDaylightStudyError(`${label}: month must be an integer from 1 to 12 (got ${String(month)}).`);
  }
  const maxDay = DAYS_IN_MONTH[month - 1] ?? 31;
  if (!Number.isInteger(day) || day < 1 || day > maxDay) {
    throw new AnnualDaylightStudyError(`${label}: day ${String(day)} is not valid for month ${month}.`);
  }
}

const EPW_HEADER_PREFIXES = [
  "DESIGN CONDITIONS",
  "TYPICAL/EXTREME PERIODS",
  "GROUND TEMPERATURES",
  "HOLIDAYS/DAYLIGHT SAVINGS",
  "COMMENTS 1",
  "COMMENTS 2",
  "DATA PERIODS",
] as const;

/**
 * Parse a standard EnergyPlus Weather (`.epw`) text payload into validated
 * location metadata and hourly `DNI` / `DHI` records. Fails closed on missing
 * `LOCATION` header, non-finite coordinates, missing/empty data rows, or
 * invalid/missing-sentinel (`>= 9999`) radiation values.
 */
export function parseEpwWeather(epwText: string): ParsedEpwWeather {
  if (typeof epwText !== "string" || epwText.trim().length === 0) {
    throw new AnnualDaylightStudyError("EPW weather text is empty. Provide a valid EnergyPlus Weather (.epw) file string.");
  }
  const rawLines = epwText.split(/\r?\n/);
  const nonEmptyLines: { readonly lineNo: number; readonly text: string }[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const text = (rawLines[i] ?? "").trim();
    if (text.length > 0) nonEmptyLines.push({ lineNo: i + 1, text });
  }
  if (nonEmptyLines.length < 2) {
    throw new AnnualDaylightStudyError("EPW weather text is incomplete: expected a LOCATION header followed by hourly weather data rows.");
  }

  const first = nonEmptyLines[0];
  if (!first) {
    throw new AnnualDaylightStudyError("EPW weather text is incomplete: expected a LOCATION header followed by hourly weather data rows.");
  }
  const locCols = first.text.split(",");
  if ((locCols[0] ?? "").trim().toUpperCase() !== "LOCATION" || locCols.length < 10) {
    throw new AnnualDaylightStudyError(
      `EPW line ${first.lineNo}: first non-empty line must be a standard LOCATION header with at least 10 comma-separated fields.`,
    );
  }
  const city = (locCols[1] ?? "").trim();
  const region = (locCols[2] ?? "").trim();
  const country = (locCols[3] ?? "").trim();
  const dataSource = (locCols[4] ?? "").trim();
  const wmoStation = (locCols[5] ?? "").trim();
  const latitudeDeg = Number((locCols[6] ?? "").trim());
  const longitudeDeg = Number((locCols[7] ?? "").trim());
  const tzOffsetHours = Number((locCols[8] ?? "").trim());
  const elevationM = Number((locCols[9] ?? "").trim());

  if (!Number.isFinite(latitudeDeg) || latitudeDeg < -90 || latitudeDeg > 90) {
    throw new AnnualDaylightStudyError(`EPW LOCATION header has invalid latitude "${locCols[6] ?? ""}".`);
  }
  if (!Number.isFinite(longitudeDeg) || longitudeDeg < -180 || longitudeDeg > 180) {
    throw new AnnualDaylightStudyError(`EPW LOCATION header has invalid longitude "${locCols[7] ?? ""}".`);
  }
  if (!Number.isFinite(tzOffsetHours) || tzOffsetHours < -12 || tzOffsetHours > 14) {
    throw new AnnualDaylightStudyError(`EPW LOCATION header has invalid time zone offset "${locCols[8] ?? ""}".`);
  }
  if (!Number.isFinite(elevationM)) {
    throw new AnnualDaylightStudyError(`EPW LOCATION header has invalid elevation "${locCols[9] ?? ""}".`);
  }

  // Advance past optional standard EPW header lines 2..8.
  let dataStartIdx = 1;
  while (dataStartIdx < nonEmptyLines.length) {
    const line = nonEmptyLines[dataStartIdx];
    if (!line) break;
    const upper = line.text.toUpperCase();
    const isHeader = EPW_HEADER_PREFIXES.some((prefix) => upper.startsWith(`${prefix},`) || upper === prefix);
    if (!isHeader) break;
    dataStartIdx++;
  }

  if (dataStartIdx >= nonEmptyLines.length) {
    throw new AnnualDaylightStudyError("EPW weather text contains header lines only and no hourly data rows.");
  }

  const hourly: HourlySkyPoint[] = [];
  for (let i = dataStartIdx; i < nonEmptyLines.length; i++) {
    const entry = nonEmptyLines[i];
    if (!entry) continue;
    const { lineNo, text } = entry;
    if (hourly.length >= MAX_HOURLY_RECORDS) {
      throw new AnnualDaylightStudyError(`EPW weather text exceeds maximum supported ${MAX_HOURLY_RECORDS} hourly rows.`);
    }
    const cols = text.split(",");
    if (cols.length < 16) {
      throw new AnnualDaylightStudyError(
        `EPW line ${lineNo}: expected at least 16 comma-separated columns (through DNI col 15 and DHI col 16), got ${cols.length}.`,
      );
    }
    const year = Number((cols[0] ?? "").trim());
    const month = Number((cols[1] ?? "").trim());
    const day = Number((cols[2] ?? "").trim());
    const hour = Number((cols[3] ?? "").trim());
    const dniWm2 = Number((cols[14] ?? "").trim());
    const dhiWm2 = Number((cols[15] ?? "").trim());

    if (!Number.isInteger(year)) {
      throw new AnnualDaylightStudyError(`EPW line ${lineNo}: invalid year "${cols[0] ?? ""}".`);
    }
    validateCalendarDate(month, day, `EPW line ${lineNo}`);
    if (!Number.isInteger(hour) || hour < 1 || hour > 24) {
      throw new AnnualDaylightStudyError(`EPW line ${lineNo}: hour must be an integer in 1..24 (got "${cols[3] ?? ""}").`);
    }
    if (!Number.isFinite(dniWm2) || dniWm2 < 0 || dniWm2 >= EPW_MISSING_RADIATION) {
      throw new AnnualDaylightStudyError(
        `EPW line ${lineNo}: invalid or missing Direct Normal Irradiance (DNI) "${cols[14] ?? ""}" (expected finite W/m² in [0, 9999)).`,
      );
    }
    if (!Number.isFinite(dhiWm2) || dhiWm2 < 0 || dhiWm2 >= EPW_MISSING_RADIATION) {
      throw new AnnualDaylightStudyError(
        `EPW line ${lineNo}: invalid or missing Diffuse Horizontal Irradiance (DHI) "${cols[15] ?? ""}" (expected finite W/m² in [0, 9999)).`,
      );
    }
    hourly.push({ month, day, hour, dniWm2, dhiWm2 });
  }

  if (hourly.length === 0) {
    throw new AnnualDaylightStudyError("EPW weather text produced zero hourly sky records.");
  }

  const placeParts = [city, region, country].filter((p) => p.length > 0);
  const wmoSuffix = wmoStation ? ` (WMO ${wmoStation})` : "";
  const label = (placeParts.length > 0 ? placeParts.join(", ") : `${latitudeDeg}, ${longitudeDeg}`) + wmoSuffix;
  const source = dataSource || "EPW";

  return {
    location: { city, region, country, dataSource, wmoStation, latitudeDeg, longitudeDeg, tzOffsetHours, elevationM },
    label,
    source,
    hourly,
  };
}

function validateHourlyRecords(records: readonly HourlySkyPoint[]): { readonly convention: "0_to_23" | "1_to_24" } {
  if (!isReadonlyArray(records) || records.length === 0) {
    throw new AnnualDaylightStudyError("hourly sky data is empty. Provide at least one { month, day, hour, dniWm2, dhiWm2 } record.");
  }
  if (records.length > MAX_HOURLY_RECORDS) {
    throw new AnnualDaylightStudyError(`hourly sky data has ${records.length} records, exceeding the maximum of ${MAX_HOURLY_RECORDS}.`);
  }
  let hasZero = false;
  let has24 = false;
  for (let i = 0; i < records.length; i++) {
    const rec: HourlySkyPoint | undefined = records[i];
    if (!rec || typeof rec !== "object") {
      throw new AnnualDaylightStudyError(`hourly[${i}] must be an object { month, day, hour, dniWm2, dhiWm2 }.`);
    }
    const label = `hourly[${i}]`;
    validateCalendarDate(rec.month, rec.day, label);
    if (!Number.isInteger(rec.hour) || rec.hour < 0 || rec.hour > 24) {
      throw new AnnualDaylightStudyError(`${label}: hour must be an integer in 0..23 or 1..24 (got ${String(rec.hour)}).`);
    }
    if (rec.hour === 0) hasZero = true;
    if (rec.hour === 24) has24 = true;
    if (typeof rec.dniWm2 !== "number" || !Number.isFinite(rec.dniWm2) || rec.dniWm2 < 0) {
      throw new AnnualDaylightStudyError(`${label}: dniWm2 must be a finite number >= 0 (got ${String(rec.dniWm2)}).`);
    }
    if (typeof rec.dhiWm2 !== "number" || !Number.isFinite(rec.dhiWm2) || rec.dhiWm2 < 0) {
      throw new AnnualDaylightStudyError(`${label}: dhiWm2 must be a finite number >= 0 (got ${String(rec.dhiWm2)}).`);
    }
  }
  if (hasZero && has24) {
    throw new AnnualDaylightStudyError("hourly sky data mixes 0..23 and 1..24 hour conventions (contains both hour 0 and hour 24).");
  }
  return { convention: has24 ? "1_to_24" : "0_to_23" };
}

/**
 * Evaluate climate-based annual daylight metrics (`sDA`, `ASE`, and annual
 * occupied illuminance) across rooms/spaces in `model` using caller-supplied
 * hourly weather/sky data.
 *
 * Throws `AnnualDaylightStudyError` on invalid inputs, missing site
 * latitude/longitude, or empty/malformed weather data. Unstudied rooms (e.g.,
 * windowless rooms, open-to-sky areas, missing skylight VLT) are reported
 * honestly in `unstudied` with exact reasons.
 */
export function evaluateAnnualDaylightStudy(
  model: ModelState,
  options: AnnualDaylightStudyOptions,
): AnnualDaylightStudyResult {
  const t0 = Date.now();
  const hasEpw = options.epw !== undefined;
  const hasHourly = options.hourly !== undefined;
  if (hasEpw === hasHourly) {
    throw new AnnualDaylightStudyError(
      "Provide exactly one weather source: either epw (EnergyPlus Weather text) or hourly (explicit hourly DNI/DHI records).",
    );
  }

  // 1. Parse / validate weather data first (fail closed on malformed or empty sky data)
  let parsedEpw: ParsedEpwWeather | null = null;
  let records: readonly HourlySkyPoint[];
  let hourConvention: "0_to_23" | "1_to_24";
  let weatherFormat: "epw" | "hourly";
  let weatherSource: string;
  let weatherLocation: string;

  if (hasEpw) {
    parsedEpw = parseEpwWeather(options.epw as string);
    records = parsedEpw.hourly;
    hourConvention = "1_to_24";
    weatherFormat = "epw";
    weatherSource = options.source?.trim() || parsedEpw.source;
    weatherLocation = options.location?.trim() || parsedEpw.label;
  } else {
    const validated = validateHourlyRecords(options.hourly as readonly HourlySkyPoint[]);
    records = options.hourly as readonly HourlySkyPoint[];
    hourConvention = validated.convention;
    weatherFormat = "hourly";
    weatherSource = options.source?.trim() || "caller-supplied hourly sky data";
    weatherLocation = options.location?.trim() || "caller-supplied";
  }

  // 2. Validate occupied hours & metric thresholds
  const occStart = options.occupiedHours?.start ?? DEFAULT_OCCUPIED_START_HOUR;
  const occEnd = options.occupiedHours?.end ?? DEFAULT_OCCUPIED_END_HOUR;
  if (!Number.isInteger(occStart) || occStart < 0 || occStart > 23) {
    throw new AnnualDaylightStudyError(`occupiedHours.start must be an integer in 0..23 (got ${String(occStart)}).`);
  }
  if (!Number.isInteger(occEnd) || occEnd < 1 || occEnd > 24 || occEnd <= occStart) {
    throw new AnnualDaylightStudyError(`occupiedHours.end must be an integer in 1..24 greater than occupiedHours.start (${occStart}).`);
  }

  const targetLux = options.thresholds?.targetLux ?? DEFAULT_SDA_TARGET_LUX;
  const targetFraction = options.thresholds?.targetFraction ?? DEFAULT_SDA_TARGET_FRACTION;
  const aseLux = options.thresholds?.aseLux ?? DEFAULT_ASE_LUX;
  const aseHours = options.thresholds?.aseHours ?? DEFAULT_ASE_HOURS;
  if (!Number.isFinite(targetLux) || targetLux <= 0) {
    throw new AnnualDaylightStudyError(`thresholds.targetLux must be a positive number (got ${String(targetLux)}).`);
  }
  if (!Number.isFinite(targetFraction) || targetFraction <= 0 || targetFraction > 1) {
    throw new AnnualDaylightStudyError(`thresholds.targetFraction must be in (0, 1] (got ${String(targetFraction)}).`);
  }
  if (!Number.isFinite(aseLux) || aseLux <= 0) {
    throw new AnnualDaylightStudyError(`thresholds.aseLux must be a positive number (got ${String(aseLux)}).`);
  }
  if (!Number.isFinite(aseHours) || aseHours < 0) {
    throw new AnnualDaylightStudyError(`thresholds.aseHours must be >= 0 (got ${String(aseHours)}).`);
  }

  // 3. Resolve site latitude, longitude, timezone, and trueNorthDeg (fail closed if missing)
  const notes: { code: AnnualDaylightNoteCode; message: string }[] = [];
  const modelSite = siteOf(model);
  let siteSource: "explicit" | "model";
  let latitudeDeg: number;
  let longitudeDeg: number;
  let trueNorthDeg: number;
  let tzOffsetHours: number;
  let tzAssumed = false;

  if (options.site) {
    const s = options.site;
    if (!Number.isFinite(s.latitudeDeg) || s.latitudeDeg < -90 || s.latitudeDeg > 90) {
      throw new AnnualDaylightStudyError(`site.latitudeDeg must be in [-90, 90] (got ${String(s.latitudeDeg)}).`);
    }
    if (!Number.isFinite(s.longitudeDeg) || s.longitudeDeg < -180 || s.longitudeDeg > 180) {
      throw new AnnualDaylightStudyError(`site.longitudeDeg must be in [-180, 180] (got ${String(s.longitudeDeg)}).`);
    }
    if (s.trueNorthDeg !== undefined && !Number.isFinite(s.trueNorthDeg)) {
      throw new AnnualDaylightStudyError(`site.trueNorthDeg must be a finite number (got ${String(s.trueNorthDeg)}).`);
    }
    if (s.tzOffsetHours !== undefined && (!Number.isFinite(s.tzOffsetHours) || s.tzOffsetHours < -12 || s.tzOffsetHours > 14)) {
      throw new AnnualDaylightStudyError(`site.tzOffsetHours must be in [-12, 14] (got ${String(s.tzOffsetHours)}).`);
    }
    siteSource = "explicit";
    latitudeDeg = s.latitudeDeg;
    longitudeDeg = s.longitudeDeg;
    trueNorthDeg = s.trueNorthDeg ?? modelSite.trueNorthDeg;
    if (s.tzOffsetHours !== undefined) {
      tzOffsetHours = s.tzOffsetHours;
    } else if (modelSite.location?.timeZoneOffsetHours !== undefined) {
      tzOffsetHours = modelSite.location.timeZoneOffsetHours;
    } else if (parsedEpw !== null) {
      tzOffsetHours = parsedEpw.location.tzOffsetHours;
      notes.push({
        code: "time_zone_from_epw",
        message: `site.tzOffsetHours omitted; using UTC${tzOffsetHours >= 0 ? "+" : ""}${tzOffsetHours} from the EPW LOCATION header.`,
      });
    } else {
      tzOffsetHours = Math.round(longitudeDeg / 15);
      tzAssumed = true;
      notes.push({
        code: "time_zone_assumed",
        message: `No time zone offset supplied; UTC${tzOffsetHours >= 0 ? "+" : ""}${tzOffsetHours} estimated from longitude.`,
      });
    }
  } else if (modelSite.location) {
    siteSource = "model";
    latitudeDeg = modelSite.location.latitudeDeg;
    longitudeDeg = modelSite.location.longitudeDeg;
    trueNorthDeg = modelSite.trueNorthDeg;
    if (modelSite.location.timeZoneOffsetHours !== undefined) {
      tzOffsetHours = modelSite.location.timeZoneOffsetHours;
    } else if (parsedEpw !== null) {
      tzOffsetHours = parsedEpw.location.tzOffsetHours;
      notes.push({
        code: "time_zone_from_epw",
        message: `Model site has no time zone offset; using UTC${tzOffsetHours >= 0 ? "+" : ""}${tzOffsetHours} from the EPW LOCATION header.`,
      });
    } else {
      tzOffsetHours = Math.round(longitudeDeg / 15);
      tzAssumed = true;
      notes.push({
        code: "time_zone_assumed",
        message: `Model site has no time zone offset; UTC${tzOffsetHours >= 0 ? "+" : ""}${tzOffsetHours} estimated from longitude.`,
      });
    }
  } else {
    throw new AnnualDaylightStudyError(
      "Missing site latitude/longitude: set the model site location (building.setSiteLocation) or pass explicit site: { latitudeDeg, longitudeDeg, trueNorthDeg?, tzOffsetHours? }.",
    );
  }

  if (parsedEpw) {
    const dLat = Math.abs(parsedEpw.location.latitudeDeg - latitudeDeg);
    const dLon = Math.abs(parsedEpw.location.longitudeDeg - longitudeDeg);
    if (dLat > 1.0 || dLon > 1.0) {
      notes.push({
        code: "epw_site_mismatch",
        message: `EPW station coordinates (${parsedEpw.location.latitudeDeg}°, ${parsedEpw.location.longitudeDeg}°) differ by >1° from the evaluated site (${latitudeDeg}°, ${longitudeDeg}°).`,
      });
    }
  }

  // 4. Filter occupied hours & precompute solar vectors + 3°×3° solar sky-patch bins
  const occupiedIndices: number[] = [];
  let peakDniWm2 = 0;
  let peakDhiWm2 = 0;

  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!rec) continue;
    if (rec.dniWm2 > peakDniWm2) peakDniWm2 = rec.dniWm2;
    if (rec.dhiWm2 > peakDhiWm2) peakDhiWm2 = rec.dhiWm2;
    const isOccupied =
      hourConvention === "1_to_24"
        ? rec.hour > occStart && rec.hour <= occEnd
        : rec.hour >= occStart && rec.hour < occEnd;
    if (isOccupied) occupiedIndices.push(i);
  }

  const occupiedHoursCount = occupiedIndices.length;
  if (occupiedHoursCount === 0) {
    throw new AnnualDaylightStudyError(
      `No weather records fall inside occupied hours ${occStart}:00–${occEnd}:00 (${records.length} total records read).`,
    );
  }

  const expectedFullYearOccupied = (occEnd - occStart) * 365;
  if (occupiedHoursCount < expectedFullYearOccupied) {
    notes.push({
      code: "partial_year_weather",
      message: `Weather input contains ${occupiedHoursCount} occupied hours (a full 365-day year at ${occStart}:00–${occEnd}:00 has ${expectedFullYearOccupied} occupied hours).`,
    });
  }

  const occDhiLux = new Float64Array(occupiedHoursCount);
  const occDirectHorizLux = new Float64Array(occupiedHoursCount);
  const occSunBinIdx = new Int32Array(occupiedHoursCount);
  occSunBinIdx.fill(-1);

  interface SunBinAccumulator {
    readonly idx: number;
    sumX: number;
    sumY: number;
    sumZ: number;
    count: number;
  }
  const binMap = new Map<number, SunBinAccumulator>();
  const bins: SunBinAccumulator[] = [];
  let sunlitOccupiedHoursCount = 0;

  for (let k = 0; k < occupiedHoursCount; k++) {
    const idx = occupiedIndices[k];
    const rec = idx !== undefined ? records[idx] : undefined;
    if (!rec) continue;
    occDhiLux[k] = rec.dhiWm2 * DIFFUSE_LUMINOUS_EFFICACY_LM_PER_W;

    const midHour = hourConvention === "1_to_24" ? rec.hour - 0.5 : rec.hour + 0.5;
    const doy = dayOfYearFromMonthDay(rec.month, rec.day);
    const pos = computeSolarPosition({
      latitudeDeg,
      longitudeDeg,
      timeZoneOffsetHours: tzOffsetHours,
      dayOfYear: doy,
      localTimeHours: midHour,
      trueNorthDeg,
    });

    if (pos.altitudeDeg >= MIN_DIRECT_SUN_ALTITUDE_DEG && rec.dniWm2 > 0) {
      sunlitOccupiedHoursCount++;
      const [sx, sy, sz] = pos.directionModel;
      // Direct horizontal illuminance on unobstructed workplane (cos(theta_z) = sz = sin(altitude))
      occDirectHorizLux[k] = rec.dniWm2 * DIRECT_LUMINOUS_EFFICACY_LM_PER_W * sz;
      const altBin = Math.round(pos.altitudeDeg / SUN_BIN_STEP_DEG);
      const azBin = ((Math.round(pos.azimuthModelDeg / SUN_BIN_STEP_DEG) % AZ_BIN_COUNT) + AZ_BIN_COUNT) % AZ_BIN_COUNT;
      const binKey = altBin * 1000 + azBin;
      let acc = binMap.get(binKey);
      if (!acc) {
        acc = { idx: bins.length, sumX: 0, sumY: 0, sumZ: 0, count: 0 };
        binMap.set(binKey, acc);
        bins.push(acc);
      }
      acc.sumX += sx;
      acc.sumY += sy;
      acc.sumZ += sz;
      acc.count++;
      occSunBinIdx[k] = acc.idx;
    }
  }

  const binCount = bins.length;
  const binDirX = new Float64Array(binCount);
  const binDirY = new Float64Array(binCount);
  const binDirZ = new Float64Array(binCount);
  for (let b = 0; b < binCount; b++) {
    const acc = bins[b];
    if (!acc) continue;
    const mag = Math.hypot(acc.sumX, acc.sumY, acc.sumZ) || 1;
    binDirX[b] = acc.sumX / mag;
    binDirY[b] = acc.sumY / mag;
    binDirZ[b] = acc.sumZ / mag;
  }

  // 5. Reuse the canonical daylight-study solver for room/aperture/grid/unstudied room classification
  //    and exact per-sensor diffuse daylight factors (including exterior walls, roof glazing,
  //    borrowed light, and 4-bounce diffuse patch radiosity).
  const workplaneMm = options.workplaneMm ?? DEFAULT_WORKPLANE_MM;
  const gridMm = options.gridMm ?? DEFAULT_GRID_MM;
  let baseStudy;
  try {
    baseStudy = evaluateDaylightStudy(model, {
      ...(options.rooms !== undefined ? { rooms: options.rooms } : {}),
      ...(options.level !== undefined ? { level: options.level } : {}),
      sky: { kind: "overcast" },
      workplaneMm,
      gridMm,
    });
  } catch (error) {
    if (error instanceof DaylightStudyError) throw new AnnualDaylightStudyError(error.message);
    throw error;
  }

  const occlusion = occlusionIndexOf(model);
  const binTransmittance = new Float64Array(binCount);

  const studiedRooms: AnnualDaylightRoomResult[] = [];
  const unstudiedRooms: AnnualDaylightUnstudiedRoom[] = [];
  let totalSensors = 0;
  let totalAreaMm2 = 0;
  let weightedSdaSum = 0;
  let weightedAseSum = 0;
  let weightedLuxSum = 0;

  for (const room of baseStudy.rooms) {
    if (room.state !== "checked" || room.roomId === null || room.kind === null || room.workplaneElevationMm === null || room.areaMm2 === null || room.points.length === 0) {
      unstudiedRooms.push({
        ask: room.ask,
        roomId: room.roomId,
        kind: room.kind,
        number: room.number,
        name: room.name,
        levelId: room.levelId,
        levelName: room.levelName,
        reasons: room.reasons,
      });
      continue;
    }

    const sensorCount = room.points.length;
    const zMm = room.workplaneElevationMm;
    let sdaPassingSensors = 0;
    let aseExceedingSensors = 0;
    let roomLuxTotal = 0;

    for (let pi = 0; pi < sensorCount; pi++) {
      const pt = room.points[pi];
      if (!pt) continue;
      const px = pt.x;
      const py = pt.y;
      const df = pt.daylightFactor ?? 0;

      // Evaluate 3D direct-sun transmittance once per unique sunlit angular bin
      for (let b = 0; b < binCount; b++) {
        const dx = binDirX[b] ?? 0;
        const dy = binDirY[b] ?? 0;
        const dz = binDirZ[b] ?? 0;
        binTransmittance[b] = occlusion.rayTransmittance(
          px,
          py,
          zMm,
          px + dx * SKY_RAY_MM,
          py + dy * SKY_RAY_MM,
          zMm + dz * SKY_RAY_MM,
          SUN_RAY_OPTS,
        );
      }

      // Tight vectorized hourly accumulation across all occupied hours
      let sdaHours = 0;
      let aseHoursCount = 0;
      let sensorLuxSum = 0;
      for (let k = 0; k < occupiedHoursCount; k++) {
        const diffuseLux = df * (occDhiLux[k] ?? 0);
        const bIdx = occSunBinIdx[k] ?? -1;
        const directLux = bIdx >= 0 ? (occDirectHorizLux[k] ?? 0) * (binTransmittance[bIdx] ?? 0) : 0;
        const totalLux = diffuseLux + directLux;
        sensorLuxSum += totalLux;
        if (totalLux >= targetLux - 1e-9) sdaHours++;
        if (directLux >= aseLux - 1e-9) aseHoursCount++;
      }

      if (sdaHours / occupiedHoursCount >= targetFraction - 1e-12) sdaPassingSensors++;
      if (aseHoursCount > aseHours) aseExceedingSensors++;
      roomLuxTotal += sensorLuxSum;
    }

    const sdaPct = round((sdaPassingSensors / sensorCount) * 100, 1);
    const asePct = round((aseExceedingSensors / sensorCount) * 100, 1);
    const meanOccupiedLux = round(roomLuxTotal / (sensorCount * occupiedHoursCount), 1);
    const meanDaylightFactor = round(room.meanDaylightFactor ?? 0, 5);

    studiedRooms.push({
      ask: room.ask,
      roomId: room.roomId,
      kind: room.kind,
      number: room.number,
      name: room.name,
      levelId: room.levelId,
      levelName: room.levelName,
      areaMm2: room.areaMm2,
      workplaneElevationMm: zMm,
      glazedWallIds: room.glazedWallIds,
      roofLight: room.roofLight,
      roofApertureCount: room.roofApertureCount,
      borrowedApertureCount: room.borrowedApertureCount,
      sources: room.sources,
      sensorCount,
      occupiedHoursCount,
      sdaPct,
      asePct,
      meanOccupiedLux,
      meanDaylightFactor,
      sdaPassingSensors,
      aseExceedingSensors,
    });

    totalSensors += sensorCount;
    totalAreaMm2 += room.areaMm2;
    weightedSdaSum += sdaPct * room.areaMm2;
    weightedAseSum += asePct * room.areaMm2;
    weightedLuxSum += meanOccupiedLux * room.areaMm2;
  }

  const sdaLabel = `sDA ${targetLux}/${Math.round(targetFraction * 100)}%`;
  const aseLabel = `ASE ${aseLux},${aseHours}h`;

  const assumptions: readonly string[] = [
    "Unshaded / blinds-off condition: static glazing visible transmittance without automated dynamic blinds (IES LM-83 dynamic blinds closure is not modeled).",
    `Diffuse sky illuminance multiplies each sensor's CIE overcast daylight factor (exterior windows, glazed curtain walls, sloped roof glazing/skylights, borrowed light, and 4-bounce diffuse patch radiosity) by ${DIFFUSE_LUMINOUS_EFFICACY_LM_PER_W} lm/W × DHI.`,
    `Direct sunlight illuminance (included in sDA total illuminance and evaluated alone with 0 bounces for ASE) traces 3D solar rays through glazing and architectural occluders using ${DIRECT_LUMINOUS_EFFICACY_LM_PER_W} lm/W × DNI × sin(altitude) × transmittance (memoized in ${SUN_BIN_STEP_DEG}°×${SUN_BIN_STEP_DEG}° solar sky bins).`,
    "Electric lighting is off; furniture occlusion is excluded from the architectural daylight shell.",
    "Study metrics only — not a rating-scheme or code compliance certification.",
  ];

  return {
    methodology: "IES LM-83-12 / LM-83-23 climate-based annual daylight study",
    site: {
      source: siteSource,
      latitudeDeg: round(latitudeDeg, 5),
      longitudeDeg: round(longitudeDeg, 5),
      tzOffsetHours: round(tzOffsetHours, 2),
      tzAssumed,
      trueNorthDeg: round(trueNorthDeg, 3),
    },
    occupiedHours: {
      start: occStart,
      end: occEnd,
      count: occupiedHoursCount,
    },
    thresholds: {
      targetLux,
      targetFraction,
      aseLux,
      aseHours,
      sdaLabel,
      aseLabel,
    },
    workplaneMm: baseStudy.workplaneMm,
    gridMm: baseStudy.gridMm,
    weatherSummary: {
      format: weatherFormat,
      source: weatherSource,
      location: weatherLocation,
      totalHoursRead: records.length,
      occupiedHoursCount,
      sunlitOccupiedHoursCount,
      peakDniWm2: round(peakDniWm2, 1),
      peakDhiWm2: round(peakDhiWm2, 1),
    },
    rooms: studiedRooms,
    unstudied: unstudiedRooms,
    summary: {
      studiedRooms: studiedRooms.length,
      unstudiedRooms: unstudiedRooms.length,
      totalSensors,
      areaWeightedSdaPct: totalAreaMm2 > 0 ? round(weightedSdaSum / totalAreaMm2, 1) : null,
      areaWeightedAsePct: totalAreaMm2 > 0 ? round(weightedAseSum / totalAreaMm2, 1) : null,
      meanOccupiedLux: totalAreaMm2 > 0 ? round(weightedLuxSum / totalAreaMm2, 1) : null,
    },
    assumptions,
    notes,
    elapsedMs: Date.now() - t0,
  };
}
