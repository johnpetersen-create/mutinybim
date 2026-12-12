// SPDX-License-Identifier: Apache-2.0

import { payloadDigest, utf8Bytes, type WeatherAssetData } from "@permitzip/bim-kernel";
import { canonicalizeEpJson } from "./canonicalize";
import { parseEpwHeader } from "./weather-catalog";

export const DEFAULT_ANNUAL_METERS: readonly string[] = [
  "Electricity:Facility",
  "NaturalGas:Facility",
  "DistrictCooling:Facility",
  "DistrictHeatingWater:Facility",
  "Cooling:Electricity",
  "Heating:Electricity",
  "Heating:NaturalGas",
  "InteriorLights:Electricity",
  "InteriorEquipment:Electricity",
  "Fans:Electricity",
  "Pumps:Electricity",
];

export const DEFAULT_ANNUAL_SUMMARY_REPORTS: readonly string[] = [
  "AllSummary",
  "AnnualBuildingUtilityPerformanceSummary",
  "DemandEndUseComponentsSummary",
  "EnergyMeters",
];

export interface AnnualRunPeriodOptions {
  /** Resolved weather dataset supplying `Site:Location`, ground temps, and `epwDigest`. */
  readonly weather?: WeatherAssetData;
  /** Optional raw EPW string when not already wrapped in `WeatherAssetData`. */
  readonly epwText?: string;
  /** EnergyPlus `RunPeriod` object name (default `"Annual"`). */
  readonly runPeriodName?: string;
  readonly beginMonth?: number;
  readonly beginDay?: number;
  readonly endMonth?: number;
  readonly endDay?: number;
  readonly dayOfWeekForStartDay?: string;
  /** Monthly `Output:Meter` names (defaults to `DEFAULT_ANNUAL_METERS`). */
  readonly meters?: readonly string[];
  /** `Output:Table:SummaryReports` report names (defaults to `DEFAULT_ANNUAL_SUMMARY_REPORTS`). */
  readonly summaryReports?: readonly string[];
}

export interface AnnualRunPeriodResult {
  readonly epJson: Record<string, unknown>;
  readonly jsonText: string;
  readonly epJsonDigest: string;
  readonly epwDigest?: string;
  readonly runPeriod: {
    readonly name: string;
    readonly beginMonth: number;
    readonly beginDay: number;
    readonly endMonth: number;
    readonly endDay: number;
  };
  readonly locationApplied: boolean;
}

function roundN(v: number, digits = 2): number {
  const f = 10 ** digits;
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function sanitizeEpName(raw: string, fallback = "Annual"): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_.: -]+/g, "_").replace(/\s+/g, " ").trim();
  return cleaned.length > 0 ? cleaned.slice(0, 96) : fallback;
}

const DAYS_PER_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

function computeSha256(text: string): string {
  const digest = payloadDigest(utf8Bytes(text));
  return digest.startsWith("sha256:") ? digest : `sha256:${digest}`;
}

/**
 * Purely augments a compiled EnergyPlus 26.1.0 `epJson` document with an
 * annual (or custom-window) `RunPeriod`, `Site:Location` + ground temperatures
 * from `WeatherAssetData`, `Output:Table:SummaryReports`, and monthly
 * `Output:Meter` objects, returning canonical JSON and deterministic digests.
 */
export function applyAnnualRunPeriodToEpJson(
  epJson: Readonly<Record<string, unknown>>,
  options: AnnualRunPeriodOptions = {},
): AnnualRunPeriodResult {
  // Shallow-copy top-level keys only; every modified section is replaced cleanly
  // and `canonicalizeEpJson` produces a fresh immutable canonical tree.
  const doc: Record<string, unknown> = { ...epJson };
  const runPeriodName = sanitizeEpName(options.runPeriodName ?? "Annual", "Annual");
  const beginMonth = Math.max(1, Math.min(12, Math.trunc(options.beginMonth ?? 1)));
  const beginMaxDay = DAYS_PER_MONTH[beginMonth - 1]!;
  const beginDay = Math.max(1, Math.min(beginMaxDay, Math.trunc(options.beginDay ?? 1)));
  const endMonth = Math.max(1, Math.min(12, Math.trunc(options.endMonth ?? 12)));
  const endMaxDay = DAYS_PER_MONTH[endMonth - 1]!;
  const endDay = Math.max(1, Math.min(endMaxDay, Math.trunc(options.endDay ?? endMaxDay)));

  const simCtrlClass = isPlainRecord(doc.SimulationControl) ? { ...doc.SimulationControl } : {};
  const existingSimCtrlKey = Object.keys(simCtrlClass)[0] ?? "SimulationControl 1";
  const existingSimCtrl: Record<string, unknown> = isPlainRecord(simCtrlClass[existingSimCtrlKey])
    ? { ...(simCtrlClass[existingSimCtrlKey] as Record<string, unknown>) }
    : {
        do_zone_sizing_calculation: "Yes",
        do_system_sizing_calculation: "No",
        do_plant_sizing_calculation: "No",
        run_simulation_for_sizing_periods: "Yes",
      };
  existingSimCtrl.run_simulation_for_weather_file_run_periods = "Yes";
  simCtrlClass[existingSimCtrlKey] = existingSimCtrl;
  doc.SimulationControl = simCtrlClass;

  const runPeriods = isPlainRecord(doc.RunPeriod) ? { ...doc.RunPeriod } : {};
  runPeriods[runPeriodName] = {
    begin_month: beginMonth,
    begin_day_of_month: beginDay,
    end_month: endMonth,
    end_day_of_month: endDay,
    day_of_week_for_start_day: options.dayOfWeekForStartDay ?? "Sunday",
    use_weather_file_holidays_and_special_days: "Yes",
    use_weather_file_daylight_saving_period: "Yes",
    apply_weekend_holiday_rule: "No",
    use_weather_file_rain_indicators: "Yes",
    use_weather_file_snow_indicators: "Yes",
  };
  doc.RunPeriod = runPeriods;

  let locationApplied = false;
  let epwDigest: string | undefined;
  const rawEpw = options.weather?.epwText ?? options.epwText;
  const parsedHeader = rawEpw ? parseEpwHeader(rawEpw) : undefined;

  if (options.weather?.digest) {
    epwDigest = options.weather.digest.startsWith("sha256:")
      ? options.weather.digest
      : `sha256:${options.weather.digest}`;
  } else if (rawEpw) {
    epwDigest = computeSha256(rawEpw);
  }

  const meta = options.weather?.stationMeta;
  const lat = meta?.latitudeDeg ?? (parsedHeader?.valid ? parsedHeader.latitudeDeg : undefined);
  const lon = meta?.longitudeDeg ?? (parsedHeader?.valid ? parsedHeader.longitudeDeg : undefined);
  const tz = meta?.timeZoneOffsetHours ?? (parsedHeader?.valid ? parsedHeader.timeZoneOffsetHours : undefined);
  const elev = meta?.elevationM ?? (parsedHeader?.valid ? parsedHeader.elevationM : undefined);

  if (lat !== undefined && lon !== undefined) {
    const cityLabel =
      meta?.city && meta?.region
        ? `${meta.city}, ${meta.region}`
        : meta?.city ?? (parsedHeader?.city ? `${parsedHeader.city}${parsedHeader.region ? `, ${parsedHeader.region}` : ""}` : options.weather?.ref ?? "Weather_Site");
    const locName = cityLabel.replace(/[\r\n"]+/g, " ").trim().slice(0, 88) || "Weather_Site";
    doc["Site:Location"] = {
      [locName]: {
        latitude: roundN(lat, 5),
        longitude: roundN(lon, 5),
        time_zone: roundN(tz ?? Math.max(-12, Math.min(14, Math.round(lon / 15))), 2),
        elevation: roundN(elev ?? 0, 2),
      },
    };
    locationApplied = true;
  }

  if (parsedHeader?.groundTemperaturesC && parsedHeader.groundTemperaturesC.length === 12) {
    const g = parsedHeader.groundTemperaturesC;
    doc["Site:GroundTemperature:BuildingSurface"] = {
      "Site:GroundTemperature:BuildingSurface 1": {
        january_ground_temperature: roundN(g[0]!, 2),
        february_ground_temperature: roundN(g[1]!, 2),
        march_ground_temperature: roundN(g[2]!, 2),
        april_ground_temperature: roundN(g[3]!, 2),
        may_ground_temperature: roundN(g[4]!, 2),
        june_ground_temperature: roundN(g[5]!, 2),
        july_ground_temperature: roundN(g[6]!, 2),
        august_ground_temperature: roundN(g[7]!, 2),
        september_ground_temperature: roundN(g[8]!, 2),
        october_ground_temperature: roundN(g[9]!, 2),
        november_ground_temperature: roundN(g[10]!, 2),
        december_ground_temperature: roundN(g[11]!, 2),
      },
    };
  }

  const requestedReports = options.summaryReports ?? DEFAULT_ANNUAL_SUMMARY_REPORTS;
  const summaryReportsClass = isPlainRecord(doc["Output:Table:SummaryReports"])
    ? { ...(doc["Output:Table:SummaryReports"] as Record<string, unknown>) }
    : {};
  const summaryKey = Object.keys(summaryReportsClass)[0] ?? "Output:Table:SummaryReports 1";
  const existingEntry = isPlainRecord(summaryReportsClass[summaryKey])
    ? (summaryReportsClass[summaryKey] as Record<string, unknown>)
    : {};
  const existingList = Array.isArray(existingEntry.reports) ? existingEntry.reports : [];
  const reportNames = new Set<string>();
  for (const r of existingList) {
    if (isPlainRecord(r) && typeof r.report_name === "string") {
      reportNames.add(r.report_name);
    }
  }
  for (const name of requestedReports) reportNames.add(name);
  summaryReportsClass[summaryKey] = {
    reports: [...reportNames].sort().map((report_name) => ({ report_name })),
  };
  doc["Output:Table:SummaryReports"] = summaryReportsClass;

  const meterNames = options.meters ?? DEFAULT_ANNUAL_METERS;
  const outputMeters = isPlainRecord(doc["Output:Meter"])
    ? { ...(doc["Output:Meter"] as Record<string, unknown>) }
    : {};
  for (const meter of meterNames) {
    const objKey = `Meter_${sanitizeEpName(meter, "Energy").replace(/[: ]+/g, "_")}`;
    outputMeters[objKey] = {
      key_name: meter,
      reporting_frequency: "Monthly",
    };
  }
  doc["Output:Meter"] = outputMeters;

  const canonical = canonicalizeEpJson(doc);
  const jsonText = `${JSON.stringify(canonical, null, 2)}\n`;
  const epJsonDigest = computeSha256(jsonText);

  return {
    epJson: canonical,
    jsonText,
    epJsonDigest,
    ...(epwDigest ? { epwDigest } : {}),
    runPeriod: {
      name: runPeriodName,
      beginMonth,
      beginDay,
      endMonth,
      endDay,
    },
    locationApplied,
  };
}
