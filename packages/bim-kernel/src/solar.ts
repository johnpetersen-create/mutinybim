import type { SiteFrame } from "./site";

/**
 * Pure, deterministic solar ephemeris (NOAA simplified solar equations).
 *
 * Shared across 3D sky/shadow rendering, daylight studies, thermal solar gain,
 * and exterior site shading. Zero external dependencies, O(1) cost, and
 * trade-neutral: consumes only `SiteFrame.location` (WGS84 latitude/longitude/UTC
 * offset) and `SiteFrame.trueNorthDeg`.
 */

export interface SolarPositionInput {
  /** Latitude in decimal degrees, [-90, 90] (+north). */
  readonly latitudeDeg: number;
  /** Longitude in decimal degrees, [-180, 180] (+east). */
  readonly longitudeDeg: number;
  /** Local standard time zone offset from UTC in hours, [-12, 14] (e.g. -5 for EST). */
  readonly timeZoneOffsetHours: number;
  /** Day of year in [1, 366] (Jan 1 = 1, Jun 21 ≈ 172, Dec 21 ≈ 355). */
  readonly dayOfYear: number;
  /** Local clock time in decimal hours, [0, 24) (e.g. 14.5 = 2:30 PM). */
  readonly localTimeHours: number;
  /** Degrees clockwise from plan north to true north, matching `SiteElement.trueNorthDeg`. */
  readonly trueNorthDeg?: number;
}

export interface SolarPosition {
  /** Solar altitude above the horizon in degrees, in [-90, 90] (> 0 is above horizon). */
  readonly altitudeDeg: number;
  /** Solar azimuth clockwise from true north in degrees, in [0, 360) (0 = N, 90 = E, 180 = S, 270 = W). */
  readonly azimuthTrueDeg: number;
  /** Solar azimuth clockwise from model plan north in degrees, in [0, 360). */
  readonly azimuthModelDeg: number;
  /** Unit sun direction vector in model coordinates (+X east, +Y plan north, +Z up) pointing toward the sun. */
  readonly directionModel: readonly [number, number, number];
  /** Solar declination angle in degrees. */
  readonly declinationDeg: number;
  /** True when the sun center is above the horizon (`altitudeDeg > 0`). */
  readonly isDaylight: boolean;
  /** Approximate local clock hour of solar noon. */
  readonly solarNoonHour: number;
  /** Approximate local clock hour of sunrise (null during polar day/night). */
  readonly sunriseHour: number | null;
  /** Approximate local clock hour of sunset (null during polar day/night). */
  readonly sunsetHour: number | null;
}

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const DAYS_BEFORE_MONTH = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334] as const;

/** Convert calendar month (1–12) and day (1–31) to non-leap day-of-year (1–365). */
export function dayOfYearFromMonthDay(month: number, day: number): number {
  const m = Math.max(1, Math.min(12, Math.round(month)));
  const d = Math.max(1, Math.min(31, Math.round(day)));
  return Math.min(365, (DAYS_BEFORE_MONTH[m - 1] ?? 0) + d);
}

/** Normalize an angle to `[0, 360)`. */
function norm360(deg: number): number {
  const m = ((deg % 360) + 360) % 360;
  return m === 360 ? 0 : m;
}

/**
 * Compute solar altitude, azimuth (true north & model plan north), direction
 * vector, and sunrise/sunset hours using the NOAA General Solar Position equations.
 */
export function computeSolarPosition(input: SolarPositionInput): SolarPosition {
  const latDeg = Math.max(-89.99, Math.min(89.99, Number.isFinite(input.latitudeDeg) ? input.latitudeDeg : 38));
  const lonDeg = Math.max(-180, Math.min(180, Number.isFinite(input.longitudeDeg) ? input.longitudeDeg : -77.5));
  const tz = Math.max(-12, Math.min(14, Number.isFinite(input.timeZoneOffsetHours) ? input.timeZoneOffsetHours : Math.round(lonDeg / 15)));
  const doy = Math.max(1, Math.min(366, Math.round(Number.isFinite(input.dayOfYear) ? input.dayOfYear : 172)));
  const rawHour = Number.isFinite(input.localTimeHours) ? input.localTimeHours : 12;
  const localHour = ((rawHour % 24) + 24) % 24;
  const trueNorthDeg = Number.isFinite(input.trueNorthDeg) ? (input.trueNorthDeg as number) : 0;

  // Fractional year in radians (NOAA formula)
  const gamma = ((2 * Math.PI) / 365) * (doy - 1 + (localHour - 12) / 24);
  const eqTimeMin =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));
  const declRad =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);

  const timeOffsetMin = eqTimeMin + 4 * lonDeg - 60 * tz;
  const trueSolarTimeMin = localHour * 60 + timeOffsetMin;
  const hourAngleDeg = trueSolarTimeMin / 4 - 180;
  const haRad = hourAngleDeg * DEG_TO_RAD;
  const latRad = latDeg * DEG_TO_RAD;

  const sinAlt = Math.max(
    -1,
    Math.min(1, Math.sin(latRad) * Math.sin(declRad) + Math.cos(latRad) * Math.cos(declRad) * Math.cos(haRad)),
  );
  const altRad = Math.asin(sinAlt);
  const altitudeDeg = altRad * RAD_TO_DEG;

  const cosAlt = Math.max(1e-6, Math.cos(altRad));
  const cosAz = Math.max(
    -1,
    Math.min(1, (Math.sin(declRad) - Math.sin(latRad) * sinAlt) / (Math.cos(latRad) * cosAlt)),
  );
  let azimuthTrueDeg = Math.acos(cosAz) * RAD_TO_DEG;
  if (Math.sin(haRad) > 0) azimuthTrueDeg = 360 - azimuthTrueDeg;
  azimuthTrueDeg = norm360(azimuthTrueDeg);

  // Plan north -> true north is clockwise by trueNorthDeg, so a bearing from
  // plan north equals bearing from true north + trueNorthDeg.
  const azimuthModelDeg = norm360(azimuthTrueDeg + trueNorthDeg);
  const azModelRad = azimuthModelDeg * DEG_TO_RAD;
  const dirX = Math.cos(altRad) * Math.sin(azModelRad);
  const dirY = Math.cos(altRad) * Math.cos(azModelRad);
  const dirZ = Math.sin(altRad);

  // Sunrise / sunset (solar zenith 90.833° including standard atmospheric refraction)
  const zenithRad = 90.833 * DEG_TO_RAD;
  const cosHaRise = (Math.cos(zenithRad) / (Math.cos(latRad) * Math.cos(declRad))) - Math.tan(latRad) * Math.tan(declRad);
  const solarNoonMin = 720 - 4 * lonDeg - eqTimeMin + tz * 60;
  const solarNoonHour = ((solarNoonMin / 60) % 24 + 24) % 24;
  let sunriseHour: number | null = null;
  let sunsetHour: number | null = null;
  if (cosHaRise >= -1 && cosHaRise <= 1) {
    const haRiseDeg = Math.acos(cosHaRise) * RAD_TO_DEG;
    sunriseHour = ((solarNoonMin - haRiseDeg * 4) / 60 + 24) % 24;
    sunsetHour = ((solarNoonMin + haRiseDeg * 4) / 60 + 24) % 24;
  }

  return {
    altitudeDeg: Math.round(altitudeDeg * 100) / 100,
    azimuthTrueDeg: Math.round(azimuthTrueDeg * 100) / 100,
    azimuthModelDeg: Math.round(azimuthModelDeg * 100) / 100,
    directionModel: [dirX, dirY, dirZ],
    declinationDeg: Math.round(declRad * RAD_TO_DEG * 100) / 100,
    isDaylight: altitudeDeg > 0,
    solarNoonHour: Math.round(solarNoonHour * 100) / 100,
    sunriseHour: sunriseHour === null ? null : Math.round(sunriseHour * 100) / 100,
    sunsetHour: sunsetHour === null ? null : Math.round(sunsetHour * 100) / 100,
  };
}

/**
 * Convenience helper: compute solar position from a model's `SiteFrame`,
 * defaulting to mid-latitude temperate coordinates (37.54° N, 77.44° W, UTC-5)
 * when the model has not yet authored `site.location`.
 */
export function solarPositionForSite(
  site: SiteFrame,
  options: {
    readonly localTimeHours: number;
    readonly dayOfYear?: number;
    readonly month?: number;
    readonly day?: number;
  },
): SolarPosition {
  const lat = site.location?.latitudeDeg ?? 37.5407;
  const lon = site.location?.longitudeDeg ?? -77.436;
  const tz = site.location?.timeZoneOffsetHours ?? Math.round(lon / 15);
  const doy =
    options.dayOfYear !== undefined
      ? options.dayOfYear
      : options.month !== undefined
        ? dayOfYearFromMonthDay(options.month, options.day ?? 21)
        : 172;
  return computeSolarPosition({
    latitudeDeg: lat,
    longitudeDeg: lon,
    timeZoneOffsetHours: tz,
    dayOfYear: doy,
    localTimeHours: options.localTimeHours,
    trueNorthDeg: site.trueNorthDeg,
  });
}
