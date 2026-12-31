// SPDX-License-Identifier: Apache-2.0

import { dayOfYearFromMonthDay, siteOf, type ModelState } from "@permitzip/bim-kernel";
import { resolveAnnualStarterWeather, siteStationDistance } from "../climate";
import { parseEpwHeader, synthesizeClimateZoneEpw } from "../epjson/weather-catalog";
import type { HourlyWeatherPoint, HourlyWeatherSeries, PvBatteryHeatPumpOptions } from "./types";

/**
 * Hourly weather extraction for PV, heat pump, and storage simulation.
 * Reuses `parseEpwHeader`, `synthesizeClimateZoneEpw`, `resolveAnnualStarterWeather`,
 * and `siteOf(model)` so all thermal/solar analyses share one weather basis.
 */

function finiteOr(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number(raw.trim());
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Parses hourly rows from a standard EnergyPlus EPW file.
 * EPW columns (0-based):
 *  1=Month, 2=Day, 3=Hour(1..24), 6=DryBulb(°C), 13=GHI(Wh/m²),
 *  14=DNI(Wh/m²), 15=DHI(Wh/m²), 21=WindSpeed(m/s), 32=Albedo.
 */
export function parseEpwHourlyWeather(
  epwText: string,
  opts?: {
    readonly trueNorthDeg?: number;
    readonly source?: HourlyWeatherSeries["source"];
    readonly climateZone?: string;
    readonly warnings?: readonly string[];
  },
): HourlyWeatherSeries {
  const header = parseEpwHeader(epwText);
  if (!header.valid) {
    throw new Error(`Invalid EPW weather file: ${header.errors.join(" ")}`);
  }

  const lines = epwText.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim().length > 0);
  const points: HourlyWeatherPoint[] = [];

  for (let i = 8; i < lines.length; i += 1) {
    const fields = (lines[i] ?? "").split(",");
    if (fields.length < 22) continue;
    const month = Math.max(1, Math.min(12, Math.round(finiteOr(fields[1], 1))));
    const day = Math.max(1, Math.min(31, Math.round(finiteOr(fields[2], 1))));
    const hour = Math.max(1, Math.min(24, Math.round(finiteOr(fields[3], 1))));
    const dryBulbRaw = finiteOr(fields[6], 15);
    const dryBulbC = dryBulbRaw >= 99.9 ? 15 : dryBulbRaw;
    const ghiRaw = finiteOr(fields[13], 0);
    const dniRaw = finiteOr(fields[14], 0);
    const dhiRaw = finiteOr(fields[15], 0);
    const ghiWPerM2 = ghiRaw >= 9999 ? 0 : Math.max(0, ghiRaw);
    const dniWPerM2 = dniRaw >= 9999 ? 0 : Math.max(0, dniRaw);
    const dhiWPerM2 = dhiRaw >= 9999 ? 0 : Math.max(0, dhiRaw);
    const windRaw = finiteOr(fields[21], 3);
    const windSpeedMPerS = windRaw >= 999 ? 3 : Math.max(0, windRaw);
    const albedoRaw = finiteOr(fields[32], 0.2);
    const albedo = albedoRaw >= 0.999 || albedoRaw < 0 ? 0.2 : albedoRaw;

    points.push({
      month,
      day,
      hour,
      dayOfYear: dayOfYearFromMonthDay(month, day),
      dryBulbC,
      ghiWPerM2,
      dniWPerM2,
      dhiWPerM2,
      windSpeedMPerS,
      albedo,
    });
  }

  if (points.length === 0) {
    throw new Error("EPW weather file contains no readable hourly weather rows.");
  }

  const label = [header.city, header.region, header.country].filter(Boolean).join(", ") || "Custom EPW";
  return {
    points,
    latitudeDeg: header.latitudeDeg,
    longitudeDeg: header.longitudeDeg,
    timeZoneOffsetHours: header.timeZoneOffsetHours,
    trueNorthDeg: opts?.trueNorthDeg ?? 0,
    source: opts?.source ?? "epw_text",
    stationLabel: label,
    climateZone: opts?.climateZone ?? "custom",
    warnings: opts?.warnings ?? [],
  };
}

/**
 * Resolves the shared hourly weather series for a model or custom benchmark options.
 */
export function resolveHourlyWeatherForModel(
  model: ModelState,
  options: PvBatteryHeatPumpOptions = {},
): HourlyWeatherSeries {
  const site = siteOf(model);
  const trueNorthDeg = options.trueNorthDeg ?? site.trueNorthDeg ?? 0;

  if (options.weather && options.weather.length > 0) {
    const lat = options.latitudeDeg ?? site.location?.latitudeDeg ?? 37.54;
    const lon = options.longitudeDeg ?? site.location?.longitudeDeg ?? -77.44;
    const tz = options.timeZoneOffsetHours ?? site.location?.timeZoneOffsetHours ?? Math.round(lon / 15);
    return {
      points: options.weather,
      latitudeDeg: lat,
      longitudeDeg: lon,
      timeZoneOffsetHours: tz,
      trueNorthDeg,
      source: "custom_hourly",
      stationLabel: `Custom hourly (${lat.toFixed(2)}, ${lon.toFixed(2)})`,
      climateZone: site.climate?.climateZone ?? "custom",
      warnings: [],
    };
  }

  if (options.epwText) {
    return parseEpwHourlyWeather(options.epwText, {
      trueNorthDeg,
      source: "epw_text",
      climateZone: site.climate?.climateZone ?? "custom",
    });
  }

  const requested = options.weatherRef
    ? { key: "annual.weatherRef" as const, ref: options.weatherRef }
    : undefined;
  const starter = resolveAnnualStarterWeather(model, requested);
  if (!starter) {
    throw new Error(
      `Unknown weather reference "${options.weatherRef ?? ""}". Use a built-in climate zone (e.g. "4A", "3B") or station ref (e.g. "tmyx:4A:new_york"), or pass epwText.`,
    );
  }

  // A station the caller picks for this run is their own choice, not the site's.
  const stationWarning = requested ? undefined : siteStationDistance(model).warning;
  const epw = synthesizeClimateZoneEpw(starter.station);
  const parsed = parseEpwHourlyWeather(epw.epwText, {
    trueNorthDeg,
    source: "starter_tmy",
    climateZone: starter.station.climateZone,
    warnings: [starter.warning, ...(stationWarning ? [stationWarning] : [])],
  });

  // Preserve site coordinates if authored while keeping station timezone aligned with synthesized solar hours
  return parsed;
}
