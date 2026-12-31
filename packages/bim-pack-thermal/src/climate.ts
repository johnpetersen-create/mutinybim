// SPDX-License-Identifier: Apache-2.0

import { siteOf, type ModelState, type SiteFrame } from "@permitzip/bim-kernel";
import { BUILT_IN_WEATHER_STATIONS, findBuiltInWeatherStation, resolveBuiltInWeatherStation, type BuiltInWeatherStation } from "./epjson/weather-catalog";

/**
 * Where a site's climate zone came from. Every consumer that needs a zone
 * (envelope limits, design days, annual weather) reads it through
 * `resolveSiteClimate`, so a site with no zone is never silently treated as
 * another climate.
 */
export type SiteClimateSource =
  /** Passed by the caller for this check only (`climateZone` option). */
  | "override"
  /** `site.climate.climateZone` on the model. */
  | "authored"
  /** The zone of the built-in weather station the site pins (`weatherAssetRef` / `stationId`). */
  | "weather_station"
  /** Estimated from the site's latitude/longitude: the zone of the nearest built-in reference station. */
  | "nearest_reference_station"
  /** Nothing on the site says where it is: the assumed default zone. */
  | "assumed_default";

export interface ResolvedSiteClimate {
  readonly climateZone: string;
  readonly source: SiteClimateSource;
  /** The built-in station the zone was taken from (weather_station / nearest_reference_station). */
  readonly stationRef?: string;
  /** Great-circle distance, km, from the site to that station or, when the zone was authored, to the known station the site names. */
  readonly distanceKm?: number;
  /** Set when the zone wasn't stated, or the site's own weather station is far away or can't be placed: say it next to every number that uses the climate. */
  readonly warning?: string;
}

/** The zone used when nothing on the site locates it. Always reported with a warning. */
export const ASSUMED_DEFAULT_CLIMATE_ZONE = "4A";
/** A built-in reference station farther than this from the site is not used to estimate its zone. */
export const NEAREST_STATION_MAX_KM = 150;
/** A station the site names farther away than this gets a warning. The same limit: past it, a station isn't trusted to stand for the site. */
export const FAR_STATION_KM = NEAREST_STATION_MAX_KM;

const EARTH_RADIUS_KM = 6371.0088;

function greatCircleKm(latA: number, lonA: number, latB: number, lonB: number): number {
  const toRad = Math.PI / 180;
  const dLat = (latB - latA) * toRad;
  const dLon = (lonB - lonA) * toRad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(latA * toRad) * Math.cos(latB * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The built-in reference station nearest a latitude/longitude, with its distance in km. */
export function nearestBuiltInWeatherStation(
  latitudeDeg: number,
  longitudeDeg: number,
): { readonly station: BuiltInWeatherStation; readonly distanceKm: number } | null {
  let best: { station: BuiltInWeatherStation; distanceKm: number } | null = null;
  for (const station of BUILT_IN_WEATHER_STATIONS) {
    const d = greatCircleKm(latitudeDeg, longitudeDeg, station.latitudeDeg, station.longitudeDeg);
    if (!best || d < best.distanceKm) best = { station, distanceKm: d };
  }
  return best;
}

function exactStation(ref: string | undefined): BuiltInWeatherStation | null {
  if (!ref || !ref.trim()) return null;
  const s = findBuiltInWeatherStation(ref);
  // findBuiltInWeatherStation also matches a bare zone family ("4B" -> 4A): only accept a station it names.
  if (!s) return null;
  const norm = ref.trim().toLowerCase();
  return norm === s.ref.toLowerCase() || norm === s.wmoStation.toLowerCase() ? s : null;
}

/** The site's latitude/longitude, or null when it has none (0, 0 is an unset location). */
function siteCoordinates(site: SiteFrame) {
  const loc = site.location;
  return loc && Number.isFinite(loc.latitudeDeg) && Number.isFinite(loc.longitudeDeg) && !(loc.latitudeDeg === 0 && loc.longitudeDeg === 0) ? loc : null;
}

/** How far a station is from the site, km, and whether that is past the limit. */
function stationKm(loc: { readonly latitudeDeg: number; readonly longitudeDeg: number }, station: BuiltInWeatherStation): { readonly km: number; readonly far: boolean } {
  const exactKm = greatCircleKm(loc.latitudeDeg, loc.longitudeDeg, station.latitudeDeg, station.longitudeDeg);
  const far = exactKm > FAR_STATION_KM;
  // Just past the limit, a whole number would read as the limit itself.
  return { km: far && Math.round(exactKm) <= FAR_STATION_KM ? Math.ceil(exactKm * 10) / 10 : Math.round(exactKm), far };
}

/**
 * How far the weather station or file the site names is from the site. It warns
 * past `FAR_STATION_KM`, and says so when the distance can't be told: a custom
 * weather file has no coordinates in the model. A far station can be a
 * deliberate choice, so this is never an error. `distanceKm` is for the station
 * that sets the weather. If the site names two, each far one is in the warning.
 */
export function siteStationDistance(model: ModelState): { readonly distanceKm?: number; readonly warning?: string } {
  const site = siteOf(model);
  const asset = site.climate?.weatherAssetRef?.trim();
  const byAsset = asset ? findBuiltInWeatherStation(asset) : null;
  const byId = exactStation(site.climate?.stationId);
  // With no stated zone, a station id outranks an asset that only names a city or a zone.
  const idFirst = !site.climate?.climateZone?.trim() && !exactStation(asset);
  const loc = siteCoordinates(site);
  const warnings: string[] = [];
  let distanceKm: number | undefined;
  for (const station of new Set(idFirst ? [byId, byAsset] : [byAsset, byId])) {
    if (!station) continue;
    const name = `${station.city}, ${station.region} (${station.ref})`;
    if (!loc) {
      warnings.push(`Can't tell how far the site's weather station, ${name}, is from the site, because the site has no location. Set site.location.`);
      continue;
    }
    const { km, far } = stationKm(loc, station);
    distanceKm ??= km;
    if (far) {
      warnings.push(`The site's weather station, ${name}, is ${km.toLocaleString("en-US")} km from the site. Past ${FAR_STATION_KM} km the weather may not match, so confirm the station or choose a closer one.`);
    }
  }
  if (asset && !byAsset) {
    warnings.push(`Can't tell how far the weather file "${asset}" is from the site, because the model holds no coordinates for it. Confirm the file suits the site.`);
  }
  return { ...(distanceKm !== undefined ? { distanceKm } : {}), ...(warnings.length > 0 ? { warning: warnings.join(" ") } : {}) };
}

/**
 * The climate zone for a model's site, and where it came from: an override,
 * the authored `site.climate.climateZone`, the pinned built-in weather
 * station, the nearest built-in reference station to the site's
 * latitude/longitude (within 150 km), or, when the site says nothing, the
 * assumed 4A default. Every source but an authored or overridden zone carries
 * a `warning` to show beside the results. So does an authored zone when
 * `siteStationDistance` has one. An override asks only about a zone.
 */
export function resolveSiteClimate(model: ModelState, opts?: { readonly climateZone?: string }): ResolvedSiteClimate {
  const override = opts?.climateZone?.trim().toUpperCase();
  if (override) return { climateZone: override, source: "override" };
  const site = siteOf(model);
  const authored = site.climate?.climateZone?.trim().toUpperCase();
  const far = siteStationDistance(model);
  if (authored) return { climateZone: authored, source: "authored", ...far };
  const withStation = (warning: string) => (far.warning ? `${warning} ${far.warning}` : warning);

  const pinned = exactStation(site.climate?.weatherAssetRef) ?? exactStation(site.climate?.stationId);
  if (pinned) {
    return {
      climateZone: pinned.climateZone,
      source: "weather_station",
      stationRef: pinned.ref,
      ...(far.distanceKm !== undefined ? { distanceKm: far.distanceKm } : {}),
      warning: withStation(`Site has no climate zone; using ${pinned.climateZone} from its weather station ${pinned.ref}. Set site.climate.climateZone from the adopted code's county table.`),
    };
  }

  const loc = siteCoordinates(site);
  if (loc) {
    const near = nearestBuiltInWeatherStation(loc.latitudeDeg, loc.longitudeDeg);
    if (near && near.distanceKm <= NEAREST_STATION_MAX_KM) {
      const km = Math.round(near.distanceKm);
      return {
        climateZone: near.station.climateZone,
        source: "nearest_reference_station",
        stationRef: near.station.ref,
        distanceKm: km,
        warning: withStation(`Site has no climate zone; estimated ${near.station.climateZone} from the nearest reference station (${near.station.city}, ${km} km away). Confirm it against the adopted code's county table and set site.climate.climateZone.`),
      };
    }
    const where = `${loc.latitudeDeg.toFixed(2)}, ${loc.longitudeDeg.toFixed(2)}`;
    return {
      climateZone: ASSUMED_DEFAULT_CLIMATE_ZONE,
      source: "assumed_default",
      warning: withStation(`CLIMATE ZONE NOT SET: the site (${where}) has no climate zone and no reference station within ${NEAREST_STATION_MAX_KM} km, so ${ASSUMED_DEFAULT_CLIMATE_ZONE} is ASSUMED. Limits, design days and annual weather may be for the wrong climate; set site.climate.climateZone.`),
    };
  }

  return {
    climateZone: ASSUMED_DEFAULT_CLIMATE_ZONE,
    source: "assumed_default",
    warning: withStation(`CLIMATE ZONE NOT SET: the site has no climate zone, weather station or location, so ${ASSUMED_DEFAULT_CLIMATE_ZONE} is ASSUMED. Limits, design days and annual weather may be for the wrong climate; set site.climate.climateZone or site.location.`),
  };
}

/** The zone code that starts an authored zone, such as "4A" in "4A - Mixed Humid".
 * Only the site's climate zone is free text. Asset names, station numbers and
 * requested stations are matched whole. */
function leadingZoneCode(zone: string): string {
  return /^(?:CLIMATE[\s:_-]+)?(?:ZONE[\s:_-]+)?([1-8][ABC]?)(?![A-Z0-9])/.exec(zone)?.[1] ?? zone;
}

/** The station used for annual starter weather may differ from the site's
 * climate zone. Preserve the selected key so a substitution can be disclosed
 * without reinterpreting an asset name as an authored climate zone. */
export function resolveSiteWeatherStation(model: ModelState) {
  const climate = resolveSiteClimate(model);
  const zone = leadingZoneCode(climate.climateZone);
  const asset = siteOf(model).climate?.weatherAssetRef;
  const assetMatch = asset ? resolveBuiltInWeatherStation(asset) : null;
  const candidates = [
    { ref: climate.stationRef, source: climate.source },
    { ref: asset, source: "asset" },
    { ref: zone, source: climate.source },
  ] as const;
  for (const { ref, source } of candidates) {
    if (!ref) continue;
    const match = ref === asset ? assetMatch : resolveBuiltInWeatherStation(ref);
    if (match) {
      const skippedAsset = assetMatch && assetMatch.station.ref !== match.station.ref ? assetMatch.station : undefined;
      return { climate, zone, selection: { ...match, ref, source, skippedAsset, unresolvedAsset: Boolean(asset && !assetMatch) } };
    }
  }
  return { climate, zone, selection: null };
}

/**
 * What to say when the site's climate zone picked a station the site doesn't name: which named one it isn't, and how far
 * away it is. Empty when the site names the station, as `siteStationDistance` covers that. Every read that takes its
 * weather from `resolveSiteWeatherStation` says this too.
 */
export function unnamedStationNote(model: ModelState, used: BuiltInWeatherStation): string {
  const site = siteOf(model);
  const named = exactStation(site.climate?.stationId);
  const asset = site.climate?.weatherAssetRef;
  if (named?.ref === used.ref || (asset && findBuiltInWeatherStation(asset)?.ref === used.ref)) return "";
  const loc = siteCoordinates(site);
  const read = loc ? stationKm(loc, used) : null;
  return [
    named ? `The site names the station ${named.city}, ${named.region} (${named.ref}), but its climate zone picked ${used.city}, ${used.region} for the weather.` : "",
    read?.far ? `${used.city}, ${used.region} is ${read.km.toLocaleString("en-US")} km from the site. Past ${FAR_STATION_KM} km the weather may not match, so choose a closer station.` : "",
  ].filter(Boolean).join(" ");
}

/** Use the same starter EPW and explanation in an annual export and a native
 * worker request. A worker can resolve a weatherId outside the catalog. */
export function resolveAnnualStarterWeather(
  model: ModelState,
  requested?: { readonly key: "annual.weatherRef" | "weatherId"; readonly ref: string },
) {
  const site = requested ? undefined : resolveSiteWeatherStation(model);
  const selection = requested ? resolveBuiltInWeatherStation(requested.ref) : site?.selection;
  if (!selection) return null;
  const { station } = selection;
  const source = site?.selection?.source;
  const key = requested?.key ?? "The site climate setting";
  let reason: string;
  if (!selection.exact) {
    reason = `${key} "${requested?.ref ?? site?.selection?.ref}" matches no built-in station exactly. The climate zone number was used to substitute a starter station.`;
  } else if (source === "assumed_default") {
    reason = "The default is assumed. Set the site's climate zone, or select a station with annual.weatherRef (compileEpJson) or weatherId (runEnergyPlus).";
  } else if (source === "nearest_reference_station") {
    reason = `Estimated from the nearest reference station (${site?.climate.distanceKm} km away). Confirm the site's climate zone separately.`;
  } else {
    reason = `Selected by ${requested?.key ?? "the site climate settings"}.`;
  }
  if (site?.selection?.unresolvedAsset) reason += " The site weather asset could not be matched to a built-in station.";
  const skipped = site?.selection?.skippedAsset;
  if (skipped) {
    reason += ` The site weather asset for ${skipped.city} was not used. Select "${skipped.ref}" explicitly to use that station.`;
  }
  if (site && site.zone !== station.climateZone) {
    reason += ` The station zone differs from the site's ${site.climate.source === "assumed_default" ? "assumed" : "configured"} zone (${site.climate.climateZone}).`;
  }
  const unnamed = site ? unnamedStationNote(model, station) : "";
  if (unnamed) reason += ` ${unnamed}`;
  const warning = `Annual export sets Site:Location to ${station.city}, ${station.region} (station zone ${station.climateZone}) and uses synthesized starter weather. ${reason}`;
  return { station, warning };
}
