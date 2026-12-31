// SPDX-License-Identifier: Apache-2.0

import { resolveSiteWeatherStation, unnamedStationNote } from "../climate";
import {
  MATERIAL_LAYER_SET_KEY,
  applyScenarioOverlay,
  elementsOfKind,
  orderedPartSections,
  paramValue,
  quantityDeltasBetween,
  siteOf,
  unitSystemOf,
  type Command,
  type EditBatchCommand,
  type ElementId,
  type ModelState,
  type ParamValue,
  type PartInstance,
  type PartSection,
  type PartTypeDefinition,
  type QuantityDeltaEvidence,
  type ScenarioOverlay,
} from "@permitzip/bim-kernel";
import { MONTHLY_END_USE_METERS, NON_GAS_FUELS } from "./annual-fuel-meters";
import { lookupInLibrary } from "./library";
import { extractThermalEnvelopeAndAssumptions } from "../envelope-summary";
import { evaluateAnalyticalDesignDaySpaces } from "../solver/analytical-design-day";
import type { EpJsonCompileOptions } from "./compiler";
import type { BuiltInWeatherStation } from "./weather-catalog";
export {
  DEFAULT_ANNUAL_METERS,
  DEFAULT_ANNUAL_SUMMARY_REPORTS,
  applyAnnualRunPeriodToEpJson,
  type AnnualRunPeriodOptions,
  type AnnualRunPeriodResult,
} from "./annual-run-period";

/**
 * Annual EnergyPlus 26.1.0 RunPeriod / meter configuration, annual output
 * parser (ABUPS / end-uses / monthly meters / unmet hours / EUI / cost), and
 * pure-model live `ScenarioOverlay` comparison engine with undoable
 * `batch_edits` apply commands.
 *
 * Pure TypeScript, zero Node-only imports.
 */

const M2_TO_FT2 = 10.763910416709722;
const KWH_TO_KBTU = 3.412141633127942;
const GJ_TO_KWH = 277.77777777777777;
const J_TO_KWH = 1 / 3_600_000;
const THERM_TO_KWH = 29.300111;

export const DEFAULT_ELECTRICITY_RATE_USD_PER_KWH = 0.14;
export const DEFAULT_GAS_RATE_USD_PER_THERM = 1.2;

function roundN(v: number, digits = 2): number {
  const f = 10 ** digits;
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// ---------------------------------------------------------------- annual results parser

export interface AnnualEndUseBreakdown {
  readonly heatingKwh: number;
  readonly coolingKwh: number;
  readonly lightingKwh: number;
  readonly equipmentKwh: number;
  readonly fansKwh: number;
  readonly pumpsKwh: number;
  readonly heatRejectionKwh: number;
  readonly waterSystemsKwh: number;
  readonly otherKwh: number;
  readonly electricityTotalKwh: number;
  readonly fuelTotalKwh: number;
}

export type TwelveMonthNumbers = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface AnnualEnergyReport {
  /**
   * Months (January = 1) without a usable monthly energy value after EnergyPlus
   * fallbacks. Their monthlyKwh entries are placeholders or estimates. A short
   * meter file needs every fuel in a row. A verified year can keep a partial
   * row, so check incompleteYear separately. Omitted for analytical estimates.
   */
  readonly missingMonths?: readonly number[];
  /** Missing or partial readings with no independent annual total must not be ranked as a full year. */
  readonly incompleteYear?: true;
  readonly totalSiteKwh: number;
  readonly totalSiteKbtu: number;
  readonly conditionedAreaM2: number;
  readonly siteEuiKbtuPerFt2Yr: number;
  readonly siteEuiKwhPerM2Yr: number;
  /** Hours below the heating setpoint. Null when the run did not report them. */
  readonly unmetHeatingHours: number | null;
  /** Hours above the cooling setpoint. Null when the run did not report them. */
  readonly unmetCoolingHours: number | null;
  readonly endUses: AnnualEndUseBreakdown;
  readonly monthlyKwh: TwelveMonthNumbers;
  /**
   * The analytical estimate's months split by fuel: electricity (lighting, equipment, cooling, fans, pumps) and fuel
   * (heating and water heating, priced as natural gas). The two add up to `monthlyKwh`. Also available for verified electricity and gas meter imports.
   */
  readonly monthlyByFuelKwh?: { readonly electricity: TwelveMonthNumbers; readonly fuel: TwelveMonthNumbers };
  /** Facility electrical demand in kW. Null when no peak was reported. Analytical scenarios estimate it separately. */
  readonly peakDemandKw: number | null;
  readonly estimatedAnnualEnergyCostUsd: number;
  readonly source: "energyplus_json" | "energyplus_csv" | "analytical_estimate";
  readonly warnings: readonly string[];
}

export interface RawAnnualEnergyOutputs {
  readonly summaryJson?: unknown;
  readonly tabularCsv?: string;
  readonly meterCsv?: string;
}

export interface ParseAnnualEnergyOptions {
  /** Client reports use only calendar-verified electricity and natural gas facility meters. */
  readonly requireElectricGasYear?: boolean;
  readonly electricityRateUsdPerKwh?: number;
  readonly gasRateUsdPerTherm?: number;
}

function finiteNum(v: unknown, fallback = 0): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const cleaned = v.replace(/,/g, "").trim();
    if (cleaned.length === 0) return fallback;
    const n = Number(cleaned);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

// Monthly site totals and facility meters report consumption. Signed net export is a different meter.
function isConsumption(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

function reportedPower(value: unknown): number | null {
  const power = finiteNum(value, Number.NaN);
  return power >= 0 ? power : null;
}

/** Only an electrical power column can supply a peak. kWh is energy, even on a peak tariff. */
function monthlyElectricPeakKw(table: string, header: string, cell: string | undefined): number | null {
  const unit = /\[(k?w)\]/i.exec(header)?.[1];
  if (!unit) return null;
  const label = header.replace(/\[k?w\]/i, "").trim();
  // An end-use peak (e.g. fans) is not the peak of the whole facility.
  const demand = label.replace(/\b(?:facility|electricity|electric|electrical)\b/gi, "").replace(/[: ]+/g, " ").trim();
  if (!/^(?:peak(?: demand)?|demand)$/i.test(demand)) return null;
  if (!/\belectric(?:ity|al)?\b/i.test(label) && !table.includes("MONTHLY ELECTRICITY")) return null;
  const power = reportedPower(cell);
  return power === null || unit.toLowerCase() === "kw" ? power : power / 1000;
}

function toTwelveMonths(values: readonly number[]): TwelveMonthNumbers {
  const month = (i: number): number => roundN(Math.max(0, values[i] ?? 0), 2);
  return [month(0), month(1), month(2), month(3), month(4), month(5), month(6), month(7), month(8), month(9), month(10), month(11)];
}

function reportedHours(value: unknown): number | null {
  const hours = finiteNum(value, Number.NaN);
  return hours >= 0 ? hours : null;
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line.charAt(i);
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

// EnergyPlus reports district heating water in energy units alongside potable
// water volume. Its demand table repeats the same names with power units.
function isNonEnergyWaterColumn(header: string): boolean {
  return /water\s*\[/i.test(header) && !/\[(?:J|Joules?|MJ|GJ|kWh|MWh|kBtu)\]/i.test(header);
}

function unitScaleToKwh(headerOrUnit: string): number {
  const u = headerOrUnit.toLowerCase();
  if (u.includes("[gj]") || u.includes("(gj)") || /\bgj\b/.test(u)) return GJ_TO_KWH;
  if (u.includes("[mj]") || /\bmj\b/.test(u)) return 1 / 3.6;
  if (u.includes("[j]") || /\bjoules?\b/.test(u)) return J_TO_KWH;
  if (u.includes("[kbtu]") || /\bkbtu\b/.test(u)) return 1 / KWH_TO_KBTU;
  if (u.includes("[mwh]") || /\bmwh\b/.test(u)) return 1000;
  return 1; // kWh default
}

function parseMonthIndexFromLabel(raw: string): number | null {
  const s = raw.trim().toLowerCase();
  const names = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const named = names.findIndex((name) => s.startsWith(name));
  if (named >= 0) return named;
  const mSlash = s.match(/^(\d{1,2})\//);
  if (mSlash) {
    const m = Number(mSlash[1]);
    if (m >= 1 && m <= 12) return m - 1;
  }
  return null;
}

function meterName(header: string): string {
  return header.replace(/\[.*|\((?:Monthly|Daily|Hourly|TimeStep)\)$/i, "").trimEnd().toLowerCase();
}

// A run may keep an existing hourly meter alongside the monthly one added by
// the annual exporter. Use the monthly column's units and values together.
function monthlyMeterIndex(headers: readonly string[], meter: RegExp): number {
  let first = -1;
  for (const [i, header] of headers.entries()) {
    const name = meter.exec(header)?.[0];
    // Reject custom names like Diesel:Facility:Backup before choosing a frequency.
    if (!name || name.toLowerCase() !== meterName(header)) continue;
    if (/\(Monthly\)$/i.test(header)) return i;
    if (first === -1) first = i;
  }
  return first;
}

const NON_GAS_METERS = NON_GAS_FUELS.map((fuel) => new RegExp(`^${fuel}:Facility`, "i"));

const MONTH_ENDS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

// ReadVarsESO puts sizing periods first. Verify every interval backwards
// from Dec 31 so a design day, duplicate hour or partial run cannot stand
// in for a full weather year. Hour 24 belongs to the date printed beside it.
function calendarIntervals(
  lines: readonly string[], hourlyMeters: readonly number[], dailyMeters: readonly number[],
  stepMeters: readonly number[] | undefined,
) {
  const hourly = /:/.test(splitCsvLine(lines[lines.length - 1] ?? "")[0] ?? "");
  const complete = new Set(hourly ? [...hourlyMeters, ...dailyMeters, ...(stepMeters ?? [])] : dailyMeters);
  let stepMinutes: number | undefined;
  const invalidateSteps = () => {
    for (const i of stepMeters ?? []) complete.delete(i);
  };
  if (complete.size === 0) return null;
  const monthEnds = new Set<number>();
  const dayEnds = new Set<number>();
  const stampOf = (label: string) => /^(\d{1,2})\/(\d{1,2})(?:\s+(\d{1,2}):00:00)?$/.exec(label);
  let row = lines.length - 1;
  for (let month = 12; month >= 1; month--) {
    monthEnds.add(row);
    const leap = month === 2 && /^"?0?2\/29\b/.test(lines[row]?.trimStart() ?? "");
    const last = leap ? 29 : MONTH_ENDS[month - 1];
    if (last === undefined) return null;
    for (let day = last; day >= 1; day--) {
      for (let hour = hourly ? 24 : 1; hour >= 1; hour--) {
        const cells = splitCsvLine(lines[row] ?? "");
        const stamp = stampOf(cells[0] ?? "");
        // Catch a repeated first hour before stepping back to the previous
        // day's 24:00. Otherwise the extra row looks like a missing daily total.
        const prior = hourly && hour === 1 && dailyMeters.length
          ? stampOf(splitCsvLine(lines[row - 1] ?? "")[0] ?? "")
          : null;
        const repeatedFirst = prior && Number(prior[1]) === month && Number(prior[2]) === day && Number(prior[3]) === 1;
        if (repeatedFirst || !stamp || Number(stamp[1]) !== month || Number(stamp[2]) !== day ||
          (hourly ? Number(stamp[3]) !== hour : stamp[3] !== undefined)) {
          // A missing hour invalidates every hourly series, but a verified
          // day-end still accounts for that day. Resume at the previous 24:00
          // and check its date normally. A missing or repeated day fails.
          if (!hourly || hour === 24 || !dailyMeters.length) return null;
          for (const i of hourlyMeters) complete.delete(i);
          invalidateSteps();
          while (row > 0) {
            const previous = stampOf(splitCsvLine(lines[row] ?? "")[0] ?? "");
            if (previous?.[3] === "24") {
              if (Number(previous[1]) === month && Number(previous[2]) === day) return null;
              break;
            }
            row--;
          }
          break;
        }
        if (!hourly || hour === 24) dayEnds.add(row);
        row--;
        for (const i of complete) {
          if (hourly && hour !== 24 && dailyMeters.includes(i)) continue;
          if (!isConsumption(finiteNum(cells[i], Number.NaN))) complete.delete(i);
        }
        // ReadVarsESO shares the whole-hour row across frequencies. Walk
        // backwards through just this hour's remaining timestep readings.
        // A gap in those readings does not invalidate the hourly total.
        if (hourly && stepMeters) {
          let minute = 60;
          while (row > 0) {
            const step = splitCsvLine(lines[row] ?? "");
            const time = /^(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):([0-5]\d):00$/.exec(step[0] ?? "");
            if (!time || time[4] === "00") break;
            const previous = Number(time[4]);
            stepMinutes ??= minute - previous;
            if (Number(time[1]) !== month || Number(time[2]) !== day || Number(time[3]) !== hour - 1 ||
                minute - previous !== stepMinutes) invalidateSteps();
            for (const i of stepMeters) {
              if (!isConsumption(finiteNum(step[i], Number.NaN))) complete.delete(i);
            }
            minute = previous;
            row--;
          }
          stepMinutes ??= minute;
          if (minute !== stepMinutes) invalidateSteps();
        }
      }
    }
  }
  return { start: row + 1, complete, monthEnds, dayEnds };
}

// ReadVarsESO writes sizing periods before the weather run. With only monthly
// meters those rows have month names too. With hourly output the monthly value
// shares the last hour's timestamp. Require a complete Jan–Dec sequence before
// treating any clock timestamp as a monthly reading.
function calendarMeterRows(lines: readonly string[], meters: readonly number[]): Set<number> | null {
  if (!meters.length) return null;
  const rows = new Set<number>();
  let format: "name" | "date" | "clock" | undefined;
  for (let r = lines.length - 1; r > 0; r -= 1) {
    const cells = splitCsvLine(lines[r] ?? "");
    const label = cells[0] ?? "";
    const named = /^[a-z]+$/i.test(label);
    if (!named && meters.every((i) => !cells[i])) continue;
    const month = 11 - rows.size;
    const reported = parseMonthIndexFromLabel(label);
    // EnergyPlus native CSV groups sizing days by month, before the weather
    // reading. The last row of each named month is the weather run, even
    // when blank. Still require the whole ordered year before using it.
    if (format === "name" && named && reported === month + 1) continue;
    if (reported !== month) return null;
    const stamp = /^\d{1,2}\/(\d{1,2})(\s+24:00:00)?$/.exec(label);
    const kind = !stamp ? "name" : stamp[2] ? "clock" : "date";
    format ??= kind;
    if (format !== kind) return null;
    if (stamp) {
      const day = Number(stamp[1]);
      if (day !== MONTH_ENDS[month] && !(month === 1 && day === 29)) return null;
    } else if (!named || isDesignDayOrSizingTimestamp(label)) {
      return null;
    }
    rows.add(r);
    if (rows.size === 12) return rows;
  }
  return null;
}

type MeterField = typeof MONTHLY_END_USE_METERS[number]["field"];
type FacilityMonths = Readonly<Record<"Electricity" | "NaturalGas", readonly number[] | undefined>>;

// End uses describe energy already in the site totals. Use the same weather
// rows and actual fuel subtotals, including verified interval replacements.
function monthlyEndUses(
  headers: readonly string[], lines: readonly string[], year: ReadonlySet<number>,
  facility: FacilityMonths, warnings: string[],
): Partial<Record<MeterField, number>> {
  // The calendar validators walk the file backwards. Compare in January–December order.
  const rows = [...year].sort((a, b) => a - b).map((r) => splitCsvLine(lines[r] ?? ""));
  const columns = headers.map((h) => /\[(?:J|Joules?|MJ|GJ|kWh|MWh|kBtu)\]\s*\(Monthly\)$/i.test(h) ? meterName(h) : "");
  const totals: Partial<Record<MeterField, number>> = {};
  const unavailable = new Set<MeterField>();
  const missing: string[] = [];
  for (const fuel of ["Electricity", "NaturalGas"] as const) {
    const limits = facility[fuel];
    const sums = rows.map(() => 0);
    const measured: MeterField[] = [];
    for (const { name, field } of MONTHLY_END_USE_METERS) {
      if (!name.endsWith(":" + fuel)) continue;
      const indices = columns.flatMap((column, i) => column === name.toLowerCase() ? [i] : []);
      const first = indices[0];
      if (first === undefined) {
        if (limits) {
          unavailable.add(field);
          missing.push(name);
        }
        continue;
      }
      const reject = (reason: string) => {
        unavailable.add(field);
        warnings.push(`${name} unavailable because ${reason}. The category's zero is a placeholder.`);
      };
      if (!limits) {
        reject(`${fuel}:Facility is missing`);
        continue;
      }
      const read = (row: readonly string[], column: number) => finiteNum(row[column], NaN) * unitScaleToKwh(headers[column] ?? "");
      const values = rows.map((row) => read(row, first));
      const annual = (totals[field] ?? 0) + values.reduce((sum, v) => sum + v, 0);
      if (!values.every(isConsumption) || !isConsumption(roundN(annual, 2))) {
        reject("a monthly reading or annual total is missing, invalid or out of range");
        continue;
      }
      // Equivalent duplicate columns are counted once. Never choose between conflicting readings by order.
      if (indices.slice(1).some((i) => rows.some((row, m) => {
        const duplicate = read(row, i);
        return !isConsumption(duplicate) || roundN(duplicate, 6) !== roundN(values[m] ?? NaN, 6);
      }))) {
        reject("duplicate monthly readings disagree");
        continue;
      }
      totals[field] = annual;
      measured.push(field);
      values.forEach((value, m) => { sums[m] = (sums[m] ?? 0) + value; });
    }
    if (!limits) continue;
    // Compare before annual aggregation. Another fuel or a later month's surplus cannot cover a conflict.
    const over = sums.findIndex((sum, m) => sum > (limits[m] ?? 0) + Math.max(1e-6, (limits[m] ?? 0) * 1e-9));
    if (over >= 0) {
      for (const field of measured) unavailable.add(field);
      warnings.push(`Monthly end uses exceed ${fuel}:Facility in month ${over + 1}. The affected breakdown is unavailable and zeros are placeholders.`);
    }
  }
  if (missing.length) warnings.push(`${missing.join(", ")} missing from monthly energy columns. Those end uses are unavailable and zeros are placeholders.`);
  for (const field of unavailable) delete totals[field];
  for (const field of new Set(MONTHLY_END_USE_METERS.map(({ field }) => field))) {
    const value = totals[field];
    if (value !== undefined) totals[field] = roundN(value, 2);
  }
  return totals;
}

function isDesignDayOrSizingTimestamp(raw: string): boolean {
  const s = raw.trim();
  if (!s) return true;
  if (/\d{1,2}:\d{2}/.test(s)) return true;
  if (/design\s*day|sizing|ann\s*(?:clg|htg)/i.test(s)) return true;
  return false;
}

// A damaged primary key can still have a measured alternate, including zero.
function annualCategories(eu: Record<string, unknown>) {
  function firstReading(...values: unknown[]): number | undefined {
    for (const value of values) {
      const reading = finiteNum(value, Number.NaN);
      if (Number.isFinite(reading)) return reading;
    }
    return undefined;
  }
  return {
    heatingKwh: firstReading(eu.heatingKwh, eu.heating),
    coolingKwh: firstReading(eu.coolingKwh, eu.cooling),
    lightingKwh: firstReading(eu.lightingKwh, eu.interiorLightingKwh, eu.lighting),
    equipmentKwh: firstReading(eu.equipmentKwh, eu.interiorEquipmentKwh, eu.equipment),
    fansKwh: firstReading(eu.fansKwh, eu.fans),
    pumpsKwh: firstReading(eu.pumpsKwh, eu.pumps),
    heatRejectionKwh: firstReading(eu.heatRejectionKwh, eu.heatRejection),
    waterSystemsKwh: firstReading(eu.waterSystemsKwh, eu.waterSystems),
    otherKwh: firstReading(eu.otherKwh, eu.other),
  };
}

// A worker summary may contain only space loads or HVAC sizing. Only the
// annual fields read by this parser can establish JSON as a report source.
function hasAnnualReading(summary: Record<string, unknown>, categories: ReturnType<typeof annualCategories> | undefined): boolean {
  if (categories && Object.values(categories).some((value) => value !== undefined)) return true;
  const reported = (raw: unknown) => Number.isFinite(finiteNum(raw, Number.NaN));
  // Site totals use the first defined key, even when its value is null.
  const site = summary.totalSiteKwh !== undefined ? summary.totalSiteKwh
    : summary.totalSiteEnergyGJ !== undefined ? summary.totalSiteEnergyGJ
    : summary.totalSiteKbtu;
  if (reported(site)) return true;
  // A blank or invalid primary field must not hide a measured alternate.
  if ([
    summary.unmetHeatingHours, summary.timeSetpointNotMetHeatingHours,
    summary.unmetCoolingHours, summary.timeSetpointNotMetCoolingHours,
    summary.peakDemandKw, summary.peakElectricDemandKw,
  ].some((raw) => finiteNum(raw, Number.NaN) >= 0)) return true;
  if (Array.isArray(summary.monthlyKwh) && summary.monthlyKwh.slice(0, 12).some((raw) => isConsumption(finiteNum(raw, NaN)))) return true;
  const eu = summary.endUses;
  return isPlainRecord(eu) && [
    eu.electricityTotalKwh ?? eu.electricity,
    eu.fuelTotalKwh ?? eu.naturalGasKwh ?? eu.fuel,
  ].some(reported);
}

/**
 * Parses EnergyPlus annual summary JSON (`eplustbl.json` / structured worker
 * output), tabular CSV (`eplustbl.csv`), and/or monthly meter CSV
 * (`eplusmtr.csv`) into a typed `AnnualEnergyReport`.
 */
export function parseAnnualEnergyResults(
  rawOutputs: RawAnnualEnergyOutputs | string | Record<string, unknown>,
  conditionedAreaM2: number,
  options: ParseAnnualEnergyOptions = {},
): AnnualEnergyReport {
  const elecRate = options.electricityRateUsdPerKwh ?? DEFAULT_ELECTRICITY_RATE_USD_PER_KWH;
  const gasRatePerKwh = (options.gasRateUsdPerTherm ?? DEFAULT_GAS_RATE_USD_PER_THERM) / THERM_TO_KWH;
  const areaM2 = Math.max(0.01, finiteNum(conditionedAreaM2, 0));
  const areaFt2 = areaM2 * M2_TO_FT2;
  const warnings: string[] = [];

  let summaryJson: unknown;
  let tabularCsv: string | undefined;
  let meterCsv: string | undefined;

  if (typeof rawOutputs === "string") {
    const trimmed = rawOutputs.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        summaryJson = JSON.parse(trimmed);
      } catch {
        warnings.push("Failed to parse JSON annual energy output string; attempting CSV fallback.");
        tabularCsv = rawOutputs;
      }
    } else {
      // A tabular report can mention Date/Time later. Only inspect the CSV header.
      const [date, ...meters] = splitCsvLine(trimmed.split(/\r?\n/, 1)[0] ?? "");
      if (date?.toLowerCase() === "date/time" && meters.some((h) => /\[(?:J|Joules?|kWh|MJ|GJ|kBtu|MWh)\]/i.test(h))) {
        meterCsv = rawOutputs;
      } else {
        tabularCsv = rawOutputs;
      }
    }
  } else if (isPlainRecord(rawOutputs)) {
    if ("summaryJson" in rawOutputs || "tabularCsv" in rawOutputs || "meterCsv" in rawOutputs) {
      summaryJson = rawOutputs.summaryJson;
      tabularCsv = typeof rawOutputs.tabularCsv === "string" ? rawOutputs.tabularCsv : undefined;
      meterCsv = typeof rawOutputs.meterCsv === "string" ? rawOutputs.meterCsv : undefined;
    } else {
      summaryJson = rawOutputs;
    }
  }

  // An absent total must stay distinct from a measured zero until we know
  // whether the monthly profile can support an annual comparison.
  let reportedSiteKwh: number | undefined;
  const noteSiteTotal = (kwh: number): void => {
    if (Number.isFinite(kwh) && kwh >= 0 && (reportedSiteKwh === undefined || reportedSiteKwh === 0)) reportedSiteKwh = kwh;
  };
  let unmetHeatingHours: number | null = null;
  let unmetCoolingHours: number | null = null;
  let peakDemandKw: number | null = null;
  const monthly = new Array<number>(12).fill(0);
  const summaryMonths = new Set<number>();
  const tabularMonths = new Set<number>();

  let heatingKwh = 0;
  let coolingKwh = 0;
  let lightingKwh = 0;
  let equipmentKwh = 0;
  let fansKwh = 0;
  let pumpsKwh = 0;
  let heatRejectionKwh = 0;
  let waterSystemsKwh = 0;
  let otherKwh = 0;
  let electricityTotalKwh: number | undefined;
  const tabularElectricity = new Map<number, number>();
  let fuelTotalKwh = 0;
  let gasOnlySummary = false;

  let source: AnnualEnergyReport["source"] = tabularCsv || meterCsv ? "energyplus_csv" : "energyplus_json";

  const eu = isPlainRecord(summaryJson) && isPlainRecord(summaryJson.endUses) ? summaryJson.endUses : undefined;
  const categories = eu ? annualCategories(eu) : undefined;
  // 1. Parse structured JSON (either direct worker schema or eplustbl.json-like structure)
  if (isPlainRecord(summaryJson)) {
    if (source === "energyplus_csv" && hasAnnualReading(summaryJson, categories)) source = "energyplus_json";
    if (summaryJson.totalSiteKwh !== undefined) {
      noteSiteTotal(finiteNum(summaryJson.totalSiteKwh, NaN));
    } else if (summaryJson.totalSiteEnergyGJ !== undefined) {
      noteSiteTotal(finiteNum(summaryJson.totalSiteEnergyGJ, NaN) * GJ_TO_KWH);
    } else if (summaryJson.totalSiteKbtu !== undefined) {
      noteSiteTotal(finiteNum(summaryJson.totalSiteKbtu, NaN) / KWH_TO_KBTU);
    }

    unmetHeatingHours = reportedHours(summaryJson.unmetHeatingHours) ?? reportedHours(summaryJson.timeSetpointNotMetHeatingHours);
    unmetCoolingHours = reportedHours(summaryJson.unmetCoolingHours) ?? reportedHours(summaryJson.timeSetpointNotMetCoolingHours);
    peakDemandKw = reportedPower(summaryJson.peakDemandKw) ?? reportedPower(summaryJson.peakElectricDemandKw);

    if (Array.isArray(summaryJson.monthlyKwh)) {
      for (let i = 0; i < Math.min(12, summaryJson.monthlyKwh.length); i += 1) {
        const val = finiteNum(summaryJson.monthlyKwh[i], NaN);
        if (!isConsumption(val)) continue;
        monthly[i] = val;
        summaryMonths.add(i);
      }
    }

    if (eu) {
      const electricity = finiteNum(eu.electricityTotalKwh ?? eu.electricity, NaN);
      if (Number.isFinite(electricity)) electricityTotalKwh = electricity;
      const combinedFuel = eu.fuelTotalKwh ?? eu.fuel;
      fuelTotalKwh = finiteNum(combinedFuel ?? eu.naturalGasKwh, 0);
      gasOnlySummary = (combinedFuel === undefined || combinedFuel === null) && fuelTotalKwh > 0;
    }
  }

  // 2. Parse EnergyPlus tabular CSV (`eplustbl.csv`)
  if (tabularCsv) {
    let section: "none" | "site_source" | "end_uses" | "unmet" | "monthly" = "none";
    let headers: string[] = [];
    let monthlyTableTitle = "";
    let skipDuplicateMonthlyTable = false;
    let seenMonthsInTable = new Set<number>();
    const seenMonthlyTableKeys = new Set<string>();
    let systemHeatingHours: number | null = null;
    let systemCoolingHours: number | null = null;
    let monthlyPeakKw: number | null = null;
    let demandReport = false;
    let entireFacility: boolean | undefined;

    for (const rawLine of tabularCsv.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed) {
        continue;
      }
      const upper = trimmed.toUpperCase();
      if (upper.startsWith("REPORT:")) {
        demandReport = /^REPORT:,\s*DEMAND END USE COMPONENTS SUMMARY\s*,*$/.test(upper);
        entireFacility = undefined;
        section = "none";
        headers = [];
      }
      if (upper.startsWith("FOR:")) {
        entireFacility = /^FOR:,\s*ENTIRE FACILITY\s*,*$/.test(upper);
        if (section === "monthly") {
          // A single report can repeat its header for several scopes.
          headers = [];
          skipDuplicateMonthlyTable = false;
          seenMonthsInTable = new Set<number>();
        } else {
          section = "none";
        }
        continue;
      }
      if (upper.includes("SITE AND SOURCE ENERGY")) {
        section = "site_source";
        headers = [];
        continue;
      }
      if (upper === "END USES" || upper.startsWith("END USES,")) {
        section = "end_uses";
        headers = [];
        continue;
      }
      if (!trimmed.startsWith(",") && (upper.includes("COMFORT AND SETPOINT NOT MET") || upper === "TIME SETPOINT NOT MET")) {
        section = "unmet";
        headers = [];
        continue;
      }
      if (
        upper.includes("END USE ENERGY CONSUMPTION") ||
        upper.includes("MONTHLY ELECTRICITY") ||
        upper.includes("MONTHLY NATURAL GAS") ||
        upper.includes("MONTHLY GAS") ||
        upper.includes("ENERGY METERS")
      ) {
        section = "monthly";
        headers = [];
        monthlyTableTitle = upper;
        skipDuplicateMonthlyTable = false;
        seenMonthsInTable = new Set<number>();
        continue;
      }

      const cells = splitCsvLine(trimmed);
      if (cells.length < 2) {
        if (section === "unmet") section = "none";
        continue;
      }

      if (section === "site_source") {
        if (headers.length === 0 && cells.some((c) => /total energy/i.test(c))) {
          headers = cells;
          continue;
        }
        const label = (cells[1] || cells[0] || "").toLowerCase();
        if (label.includes("total site energy")) {
          const valIdx = headers.findIndex((h) => /total energy/i.test(h));
          const idx = valIdx >= 0 ? valIdx : 2;
          const scale = unitScaleToKwh(headers[idx] ?? "[GJ]");
          noteSiteTotal(finiteNum(cells[idx], NaN) * scale);
        }
      } else if (section === "end_uses") {
        if (headers.length === 0 && cells.some((c) => /electricity/i.test(c))) {
          headers = cells;
          continue;
        }
        if (headers.length === 0) continue;
        const rowLabel = (cells[1] || cells[0] || "").toLowerCase();
        if (!rowLabel) continue;

        // EnergyPlus gives both annual consumption and coincident demand the title
        // "End Uses". Only the facility total in the demand report is a peak.
        if (demandReport || headers.some((h) => /\[k?w\]$/i.test(h))) {
          if (rowLabel === "total end uses") {
            const col = headers.findIndex((h) => /^electricity\s*\[k?w\]$/i.test(h));
            if (demandReport && entireFacility && col >= 0) {
              const power = reportedPower(cells[col]);
              if (power !== null) peakDemandKw ??= /\[w\]$/i.test(headers[col] ?? "") ? power / 1000 : power;
            }
            section = "none";
          }
          continue;
        }

        let hasEnergyCell = false;
        let rowElec: number | undefined;
        let rowFuel = 0;
        let rowNonGasFuel = 0;
        let rowOther = 0;
        for (let c = 2; c < Math.min(cells.length, headers.length); c += 1) {
          const h = headers[c] ?? "";
          const hLower = h.toLowerCase();
          if (isNonEnergyWaterColumn(h)) continue;
          const kwh = finiteNum(cells[c], NaN) * unitScaleToKwh(h);
          if (!Number.isFinite(kwh)) continue;
          hasEnergyCell = true;
          if (hLower.includes("electricity")) rowElec = (rowElec ?? 0) + kwh;
          else if (/gas|fuel|propane|diesel|\bcoal\b/.test(hLower)) {
            rowFuel += kwh;
            if (!/^(?:natural\s*)?gas\b/.test(hLower)) rowNonGasFuel += kwh;
          } else rowOther += kwh;
        }
        const rowTotal = (rowElec ?? 0) + rowFuel + rowOther;

        if (rowLabel.startsWith("total end uses")) {
          electricityTotalKwh ??= rowElec;
          if (fuelTotalKwh === 0) fuelTotalKwh = rowFuel;
          else if (gasOnlySummary && rowNonGasFuel > 0) {
            // The annual table supplies the other fuels. Do not add their meters again.
            fuelTotalKwh += rowNonGasFuel;
            gasOnlySummary = false;
          }
          if (hasEnergyCell) noteSiteTotal(rowTotal);
          section = "none";
        } else if (rowLabel === "heating") {
          heatingKwh += rowTotal;
        } else if (rowLabel === "cooling") {
          coolingKwh += rowTotal;
        } else if (rowLabel.includes("interior lighting") || rowLabel === "lighting") {
          lightingKwh += rowTotal;
        } else if (rowLabel.includes("interior equipment") || rowLabel === "equipment") {
          equipmentKwh += rowTotal;
        } else if (rowLabel === "fans") {
          fansKwh += rowTotal;
        } else if (rowLabel === "pumps") {
          pumpsKwh += rowTotal;
        } else if (rowLabel.includes("heat rejection")) {
          heatRejectionKwh += rowTotal;
        } else if (rowLabel.includes("water systems")) {
          waterSystemsKwh += rowTotal;
        } else if (rowTotal > 0) {
          otherKwh += rowTotal;
        }
      } else if (section === "unmet") {
        const labelIndex = cells[0] === "" ? 1 : 0;
        const label = cells[labelIndex] ?? "";
        // The System Summary puts occupied hours in columns, alongside all-hours
        // totals. Read the facility row directly rather than summing overlapping zones.
        if (!label) {
          headers = cells;
          continue;
        }
        if (/^facility$/i.test(label)) {
          const heating = headers.findIndex((h) => /^during occupied heating \[hr\]$/i.test(h));
          const cooling = headers.findIndex((h) => /^during occupied cooling \[hr\]$/i.test(h));
          if (heating >= 0) systemHeatingHours ??= reportedHours(cells[heating]);
          if (cooling >= 0) systemCoolingHours ??= reportedHours(cells[cooling]);
          continue;
        }
        const hours = reportedHours(cells[labelIndex + 1]);
        if (/time setpoint not met during occupied heating/i.test(label)) unmetHeatingHours ??= hours;
        if (/time setpoint not met during occupied cooling/i.test(label)) unmetCoolingHours ??= hours;
      } else if (section === "monthly") {
        // Bare monthly exports have no scope. Explicit zone rows must not
        // displace a facility table with the same headers in the deduplication set.
        if (entireFacility === false) continue;
        if (
          headers.length === 0 &&
          cells.some((c) => /electricity|natural\s*gas|gas|fuel|district|facility|total|heating|cooling|lighting|peak|demand/i.test(c))
        ) {
          headers = cells;
          const tableKey = `${monthlyTableTitle}|${headers.join("|").toLowerCase()}`;
          if (seenMonthlyTableKeys.has(tableKey)) {
            skipDuplicateMonthlyTable = true;
          } else {
            seenMonthlyTableKeys.add(tableKey);
          }
          continue;
        }
        if (skipDuplicateMonthlyTable || headers.length === 0) continue;
        const mIdx = parseMonthIndexFromLabel(cells[1] || cells[0] || "");
        if (mIdx !== null && !seenMonthsInTable.has(mIdx)) {
          let sumMonth: number | undefined;
          for (let c = 2; c < Math.min(cells.length, headers.length); c += 1) {
            const h = headers[c] ?? "";
            if (isNonEnergyWaterColumn(h)) continue;
            if (/peak|demand|time|date/i.test(h)) {
              const kw = monthlyElectricPeakKw(monthlyTableTitle, h, cells[c]);
              if (kw !== null) monthlyPeakKw = Math.max(monthlyPeakKw ?? 0, kw);
              continue;
            }
            if (/\[[kmg]?W\]/i.test(h)) continue;
            const kwh = finiteNum(cells[c], NaN) * unitScaleToKwh(h);
            if (!Number.isFinite(kwh)) continue;
            if (/^electricity(?::facility)?\s*\[(?:J|Joules?|MJ|GJ|kWh|MWh|kBtu)\]$/i.test(h)) {
              if (!isConsumption(kwh) || tabularElectricity.has(mIdx)) continue;
              tabularElectricity.set(mIdx, kwh);
            }
            sumMonth = (sumMonth ?? 0) + kwh;
          }
          seenMonthsInTable.add(mIdx);
          // A summary reading (including zero) takes precedence only for its own month.
          if (sumMonth !== undefined && sumMonth >= 0 && !summaryMonths.has(mIdx)) {
            monthly[mIdx] = (monthly[mIdx] ?? 0) + sumMonth;
            tabularMonths.add(mIdx);
          }
        }
      }
    }

    // JSON and the annual comfort summary take precedence in either report order.
    unmetHeatingHours ??= systemHeatingHours;
    unmetCoolingHours ??= systemCoolingHours;
    peakDemandKw ??= monthlyPeakKw;
  }

  // The summary and table describe the same year. Keep each reported
  // summary value (including zero) and use the table for gaps.
  if (categories) {
    heatingKwh = categories.heatingKwh ?? heatingKwh;
    coolingKwh = categories.coolingKwh ?? coolingKwh;
    lightingKwh = categories.lightingKwh ?? lightingKwh;
    equipmentKwh = categories.equipmentKwh ?? equipmentKwh;
    fansKwh = categories.fansKwh ?? fansKwh;
    pumpsKwh = categories.pumpsKwh ?? pumpsKwh;
    heatRejectionKwh = categories.heatRejectionKwh ?? heatRejectionKwh;
    waterSystemsKwh = categories.waterSystemsKwh ?? waterSystemsKwh;
    otherKwh = categories.otherKwh ?? otherKwh;
  }

  // 3. Parse EnergyPlus meter CSV (`eplusmtr.csv`)
  let monthlyByFuelKwh: AnnualEnergyReport["monthlyByFuelKwh"];
  let meterBreakdown: ReturnType<typeof monthlyEndUses> | undefined;
  const meterMonthly = new Map<number, number>();
  const partialMeterMonths = new Set<number>();
  if (meterCsv) {
    const lines = meterCsv.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const [headerLine] = lines;
    if (headerLine !== undefined && lines.length >= 2) {
      // Exclude power before selecting a column so a later energy reading
      // for the same facility stays eligible and keeps its original CSV index.
      const rawHeaders = splitCsvLine(headerLine);
      const headers = rawHeaders.map((header) => {
        if (!/:facility\s*\[\s*(?:k|m|g)?w\s*\]/i.test(header)) return header;
        warnings.push(`Skipped ${header} because it reports power. Supply meter energy in J or kWh.`);
        return "";
      });
      // EnergyPlus 26.1 OutputControl:Files writes " January,,value" for
      // a single meter. Align the header only for this uniform native layout.
      // An empty third field is a missing reading in the same layout.
      // In multi-meter files the empty second field may be a missing reading.
      if (
        /^Date\/Time,[A-Za-z][A-Za-z0-9]*:Facility \[J\]\((?:Monthly|Daily|Hourly|TimeStep)\)$/.test(headerLine) &&
        lines.every((line, i) => i === 0 || /^ (?:[A-Za-z]+|\d\d\/\d\d  \d\d:\d\d:\d\d),,[^,]*$/.test(line))
      ) {
        headers.splice(1, 0, "");
      }
      const elecIdx = monthlyMeterIndex(headers, /^electricity:facility\b/i);
      const gasIdx = monthlyMeterIndex(headers, /^(?:natural)?gas:facility\b/i);
      // Each EnergyPlus fuel is an independent meter. Keep natural gas
      // separate because the worker can supply a gas-only subtotal.
      const otherFuels = new Set(NON_GAS_METERS.map((meter) => monthlyMeterIndex(headers, meter)).filter((i) => i >= 0));
      const distCoolIdx = monthlyMeterIndex(headers, /^districtcooling:facility\b/i);
      // Water and steam are independent facility meters. Use the older
      // combined meter only when neither split meter is present.
      const splitHeat = [
        monthlyMeterIndex(headers, /^districtheatingwater:facility\b/i),
        monthlyMeterIndex(headers, /^districtheatingsteam:facility\b/i),
      ].filter((i) => i >= 0);
      if (!splitHeat.length) splitHeat.push(monthlyMeterIndex(headers, /^districtheating:facility\b/i));
      const kwh = (cells: readonly string[], i: number) => {
        if (i < 0) return 0;
        const header = headers[i];
        if (header === undefined) throw new Error(`The EnergyPlus meter file has no heading for column ${i + 1}.`);
        return finiteNum(cells[i], Number.NaN) * unitScaleToKwh(header);
      };
      const meters = [elecIdx, gasIdx, ...otherFuels, distCoolIdx, ...splitHeat].filter((i) => i >= 0);
      const monthlyMeters = meters.filter((i) => /\(monthly\)$/i.test(headers[i] ?? ""));
      // A monthly column can have a blank even when the same meter has a full
      // interval series. Keep those alternatives separate by facility meter.
      const names = headers.map(meterName);
      const selected = new Set(meters.map((i) => names[i]));
      const candidates = headers.flatMap((header, i) => {
        // Keep calendar checks for existing daily imports without a unit label.
        if (meters.includes(i) && /\(daily\)$/i.test(header)) return [i];
        const energy = /\[(?:J|Joules?|kWh|MJ|GJ|kBtu|MWh)\]\s*\((?:hourly|daily|timestep)\)$/i.test(header);
        return energy && selected.has(names[i]) ? [i] : [];
      });
      const hourlyMeters = candidates.filter((i) => /\(hourly\)$/i.test(headers[i] ?? ""));
      const dailyMeters = candidates.filter((i) => /\(daily\)$/i.test(headers[i] ?? ""));
      // An unselected timestep column also changes the spacing of the rows.
      const stepMeters = /\(timestep\)/i.test(headerLine)
        ? candidates.filter((i) => /\(timestep\)$/i.test(headers[i] ?? ""))
        : undefined;
      const intervals = calendarIntervals(lines, hourlyMeters, dailyMeters, stepMeters);
      // Verified interval dates identify month ends even if every monthly cell
      // on one of those rows is empty. Earlier sizing rows must stay excluded.
      const year = intervals?.monthEnds ?? calendarMeterRows(lines, monthlyMeters);
      if (options.requireElectricGasYear) {
        const seen = new Set<string>();
        for (const h of rawHeaders) {
          // A supplemental power column is harmless only if the same fuel also supplies energy.
          if (/:facility\s*\[\s*(?:k|m|g)?w\s*\]/i.test(h) &&
              ((elecIdx >= 0 && /^electricity:facility\b/i.test(h)) ||
               (gasIdx >= 0 && /^(?:natural)?gas:facility\b/i.test(h)))) continue;
          if (!/:facility\b/i.test(h)) continue;
          const match = /^(electricity|(?:natural)?gas):facility\s*\[(?:J|Joules?|MJ|GJ|kWh|MWh|kBtu)\]\s*\((monthly|hourly|daily|timestep)\)$/i.exec(h);
          if (!match) throw new Error("Use electricity and natural gas facility meters with energy units and a reporting interval.");
          const key = h.toLowerCase().replace(/^naturalgas/, "gas").replace(/\[.*?\]/, "").replace(/\s/g, "");
          if (seen.has(key)) throw new Error("Keep one facility meter per fuel and reporting interval.");
          seen.add(key);
        }
        if (!year || !meters.length) throw new Error("Choose an EnergyPlus meter CSV with a full January–December year.");
      }
      const fallback = new Map<number, { column: number; months: Set<number> }>();
      // A missing calendar row can leave readings in all twelve months. Keep
      // available daily subtotals, but never promote them to an annual result.
      for (const i of candidates) {
        if (!meters.includes(i) || intervals?.complete.has(i)) continue;
        // Without a monthly column, one complete series for this meter is
        // enough. Use it for the whole year so intervals are never counted twice.
        const column = candidates.find((j) => names[j] === names[i] && intervals?.complete.has(j));
        if (column !== undefined) {
          fallback.set(i, { column, months: new Set(MONTH_ENDS.keys()) });
          warnings.push(`Used ${headers[column]} because ${headers[i]} has missing readings.`);
          continue;
        }
        for (let month = 0; month < 12; month++) partialMeterMonths.add(month);
        warnings.push(intervals
          ? `Skipped ${headers[i]} because readings are missing. Check the full weather year.`
          : `Could not verify a full weather year for ${headers[i]}. Check for missing or repeated dates.`);
      }
      // Monthly-only files also identify the twelve reporting rows. A table
      // for one fuel must not conceal a blank in another facility meter.
      if (year) {
        for (const i of monthlyMeters) {
          const months = new Set<number>();
          for (const row of year) {
            const cells = splitCsvLine(lines[row] ?? "");
            if (isConsumption(kwh(cells, i))) continue;
            const month = parseMonthIndexFromLabel(cells[0] ?? "");
            if (month !== null) months.add(month);
          }
          if (!months.size) continue;
          const column = candidates.find((j) => names[j] === names[i] && intervals?.complete.has(j));
          if (column === undefined) {
            for (const month of months) {
              // A validated electricity bill already fills this gap in an all-electric
              // profile. It cannot establish the total for a multi-fuel month.
              if (meters.length === 1 && i === elecIdx && tabularMonths.has(month) && tabularElectricity.has(month)) continue;
              partialMeterMonths.add(month);
            }
            warnings.push(`Missing readings in ${headers[i]}. Supply a complete monthly, daily or hourly series for this meter.`);
          } else {
            fallback.set(i, { column, months });
            warnings.push(`Used ${headers[column]} for missing months in ${headers[i]}.`);
          }
        }
      }
      let mtrElec = 0;
      let hasMeterElectricity = false;
      let meterGasKwh = 0;
      let meterOtherFuelKwh = 0;
      const electricity = elecIdx >= 0 ? MONTH_ENDS.map(() => 0) : undefined;
      const gas = gasIdx >= 0 ? MONTH_ENDS.map(() => 0) : undefined;

      for (let r = 1; meters.length && r < lines.length; r += 1) {
        if (year && !fallback.size && monthlyMeters.length === meters.length && !year.has(r)) continue;
        const line = lines[r];
        if (line === undefined) throw new Error(`The EnergyPlus meter file is missing row ${r + 1}.`);
        const cells = splitCsvLine(line);
        const dateCell = cells[0] ?? "";
        const ordinaryRow = !isDesignDayOrSizingTimestamp(dateCell);
        const monthlyRow = year?.has(r) ?? ordinaryRow;
        const intervalRow = intervals !== null && r >= intervals.start && intervals.complete.size > 0;
        if (!ordinaryRow && !monthlyRow && !intervalRow) continue;
        const mIdx = parseMonthIndexFromLabel(dateCell);
        if (mIdx === null) continue;
        // Each column needs its own evidence. A monthly total at midnight
        // does not establish that an hourly column spans the year.
        let mTotal: number | undefined;
        let eVal: number | undefined;
        let gasKwh = 0;
        let otherFuelKwh = 0;
        for (const meter of meters) {
          const substitute = fallback.get(meter);
          const i = substitute?.months.has(mIdx) ? substitute.column : meter;
          let use = ordinaryRow;
          if (monthlyMeters.includes(i)) use = monthlyRow;
          else if (stepMeters?.includes(i)) use = intervalRow && intervals.complete.has(i);
          else if (hourlyMeters.includes(i)) use = intervalRow && intervals.complete.has(i) && dateCell.endsWith(":00:00");
          else if (dailyMeters.includes(i) && intervals) {
            use = intervalRow && intervals.complete.has(i) && intervals.dayEnds.has(r);
          }
          if (!use) continue;
          const reading = kwh(cells, i);
          const value = isConsumption(reading) ? reading : Number.NaN;
          // Missing readings in a verified interval year have already been
          // flagged, as have blanks in a verified monthly file. Keep the
          // other fuels in those rows. Partial CSV rows still need all cells.
          if (year && !Number.isFinite(value)) continue;
          mTotal = (mTotal ?? 0) + value;
          if (meter === elecIdx) eVal = value;
          // Match the fuel total in the annual End Uses table.
          if (meter === gasIdx) gasKwh = value;
          if (otherFuels.has(meter)) otherFuelKwh += value;
        }
        if (mTotal === undefined || !Number.isFinite(mTotal)) continue;
        meterMonthly.set(mIdx, (meterMonthly.get(mIdx) ?? 0) + mTotal);
        if (eVal !== undefined) hasMeterElectricity = true;
        if (electricity && eVal !== undefined) electricity[mIdx] = (electricity[mIdx] ?? 0) + eVal;
        if (gas) gas[mIdx] = (gas[mIdx] ?? 0) + gasKwh;
        mtrElec += eVal ?? 0;
        meterGasKwh += gasKwh;
        meterOtherFuelKwh += otherFuelKwh;
      }

      // A tabular electricity bill can fill an electricity gap, but it cannot
      // account for missing steam, gas or district cooling. This also covers
      // a whole missing CSV row, where there is no cell to inspect.
      if (meters.some((i) => i !== elecIdx)) {
        for (const month of tabularMonths) {
          if (!meterMonthly.has(month)) partialMeterMonths.add(month);
        }
      }
      // Overlay only the reported months. A partial CSV must not erase the rest of the profile.
      for (const [month, kwh] of meterMonthly) {
        // Keep the site reading when only some of its fuels are metered.
        if (partialMeterMonths.has(month) && summaryMonths.has(month)) continue;
        monthly[month] = kwh;
      }
      if (!tabularCsv && !summaryJson) {
        if (year && meterMonthly.size === 12 && partialMeterMonths.size === 0) {
          if (options.requireElectricGasYear) {
            monthlyByFuelKwh = { electricity: toTwelveMonths(electricity ?? []), fuel: toTwelveMonths(gas ?? []) };
          }
          meterBreakdown = monthlyEndUses(headers, lines, year, { Electricity: electricity, NaturalGas: gas }, warnings);
        } else {
          warnings.push("Monthly end uses are unavailable without a complete facility year. Their zeros are placeholders.");
        }
      }
      if (meterMonthly.size < 12) {
        warnings.push(`Incomplete facility meter data (${meterMonthly.size} of 12 months). Check the missing months before using this profile.`);
      }
      if (hasMeterElectricity && electricityTotalKwh === undefined) {
        // A complete all-electric year may include replacement bills. Count
        // only months that actually supplied the profile from the table.
        if (meters.length === 1 && monthlyMeters.includes(elecIdx) && meterMonthly.size < 12) {
          let replacements = 0;
          let count = meterMonthly.size;
          for (const [month, kwh] of tabularElectricity) {
            if (meterMonthly.has(month) || !tabularMonths.has(month)) continue;
            replacements += kwh;
            count++;
          }
          if (count === 12) mtrElec += replacements;
        }
        electricityTotalKwh = mtrElec;
      }
      // A natural-gas reading covers only that meter. A combined fuel total already includes the other fuels.
      if (fuelTotalKwh === 0) fuelTotalKwh = meterGasKwh + meterOtherFuelKwh;
      else if (gasOnlySummary) fuelTotalKwh += meterOtherFuelKwh;
    }
  }

  if (unmetHeatingHours === null) warnings.push("Missing data for unmet heating hours. Check the comfort summary.");
  if (unmetCoolingHours === null) warnings.push("Missing data for unmet cooling hours. Check the comfort summary.");

  // Reconcile totals when partial output tables were provided
  const endUseSum =
    heatingKwh +
    coolingKwh +
    lightingKwh +
    equipmentKwh +
    fansKwh +
    pumpsKwh +
    heatRejectionKwh +
    waterSystemsKwh +
    otherKwh;
  const monthlySum = monthly.reduce((a, b) => a + b, 0);

  const reportedMonths = new Set([...summaryMonths, ...tabularMonths, ...meterMonthly.keys()]);
  let totalSiteKwh = reportedSiteKwh ?? 0;
  // A peak in kW or a comfort reading alone tells us nothing about annual kWh.
  const measuredZero = reportedSiteKwh === 0 && monthlySum === 0;
  // Twelve months of one fuel cannot fill a gap in another.
  const missingFuel = [...partialMeterMonths].some((month) => !summaryMonths.has(month));
  const incompleteYear = !measuredZero && totalSiteKwh <= 0 && endUseSum <= 0 && (reportedMonths.size < 12 || missingFuel);
  if (incompleteYear && reportedMonths.size === 0) {
    warnings.push("No annual energy use was reported. Supply a site total or a complete year of meter readings.");
  }
  if (totalSiteKwh <= 0) {
    // A few metered months cannot stand in for an annual end-use total.
    const fullMeterYear = partialMeterMonths.size === 0 && meterMonthly.size === 12 && monthlySum > 0;
    totalSiteKwh = fullMeterYear || endUseSum <= 0 ? monthlySum : endUseSum;
  }
  if (electricityTotalKwh === undefined) {
    electricityTotalKwh = 0;
    // Site energy includes other fuels. Keep a smaller electric reading, but
    // don't price a conflicting one or invent a replacement from the site total.
    for (const [month, kwh] of tabularElectricity) {
      // A meter overlay replaces the whole month. At this fallback only
      // non-electric meters can have supplied it, so its energy is already
      // attributed. Don't also bill the displaced table's electricity.
      if (meterMonthly.has(month)) {
        if (kwh !== 0) warnings.push(`Skipped tabular electricity for month ${month + 1} because only non-electric facility meters supplied the site total. Check the metered fuels before using the cost estimate.`);
        continue;
      }
      const site = monthly[month] ?? 0;
      if (summaryMonths.has(month) && roundN(kwh, 2) > roundN(site, 2)) {
        warnings.push(`Skipped tabular electricity for month ${month + 1} because it exceeds site energy. Check the monthly readings before using the cost estimate.`);
        continue;
      }
      electricityTotalKwh += kwh;
    }
  }
  if (electricityTotalKwh === 0 && fuelTotalKwh === 0 && totalSiteKwh > 0) {
    // District heat and cooling can account for the whole site. The fallback
    // price below does not identify the energy source.
    warnings.push("The cost estimate uses the electricity rate for all site energy. Check the energy sources and rates before using this estimate.");
  }
  if (totalSiteKwh > 0 && summaryMonths.size === 0 && tabularMonths.size === 0 && meterMonthly.size === 0) {
    warnings.push("Monthly energy was estimated by splitting the annual total evenly across 12 months.");
    const avg = totalSiteKwh / 12;
    for (let i = 0; i < 12; i += 1) monthly[i] = avg;
  }
  if (peakDemandKw === null) {
    warnings.push("No peak electric demand was reported. Include facility demand in W or kW to check the peak.");
  }

  const totalSiteKbtu = totalSiteKwh * KWH_TO_KBTU;
  const siteEuiKwhPerM2Yr = totalSiteKwh / areaM2;
  const siteEuiKbtuPerFt2Yr = totalSiteKbtu / areaFt2;
  const estimatedAnnualEnergyCostUsd =
    electricityTotalKwh * elecRate + fuelTotalKwh * gasRatePerKwh + Math.max(0, totalSiteKwh - electricityTotalKwh - fuelTotalKwh) * elecRate;

  return {
    totalSiteKwh: roundN(totalSiteKwh, 2),
    totalSiteKbtu: roundN(totalSiteKbtu, 2),
    conditionedAreaM2: roundN(areaM2, 3),
    siteEuiKbtuPerFt2Yr: roundN(siteEuiKbtuPerFt2Yr, 2),
    siteEuiKwhPerM2Yr: roundN(siteEuiKwhPerM2Yr, 2),
    unmetHeatingHours: unmetHeatingHours === null ? null : roundN(unmetHeatingHours, 1),
    unmetCoolingHours: unmetCoolingHours === null ? null : roundN(unmetCoolingHours, 1),
    endUses: {
      heatingKwh: roundN(heatingKwh, 2),
      coolingKwh: roundN(coolingKwh, 2),
      lightingKwh: roundN(lightingKwh, 2),
      equipmentKwh: roundN(equipmentKwh, 2),
      fansKwh: roundN(fansKwh, 2),
      pumpsKwh: roundN(pumpsKwh, 2),
      heatRejectionKwh: roundN(heatRejectionKwh, 2),
      waterSystemsKwh: roundN(waterSystemsKwh, 2),
      otherKwh: roundN(otherKwh, 2),
      ...meterBreakdown,
      electricityTotalKwh: roundN(electricityTotalKwh, 2),
      fuelTotalKwh: roundN(fuelTotalKwh, 2),
    },
    monthlyKwh: toTwelveMonths(monthly),
    ...(monthlyByFuelKwh ? { monthlyByFuelKwh } : {}),
    peakDemandKw: peakDemandKw === null ? null : roundN(peakDemandKw, 2),
    estimatedAnnualEnergyCostUsd: roundN(estimatedAnnualEnergyCostUsd, 2),
    source,
    missingMonths: monthly.flatMap((_, i) => reportedMonths.has(i) ? [] : [i + 1]),
    ...(incompleteYear ? { incompleteYear: true } : {}),
    warnings,
  };
}

// ---------------------------------------------------------------- scenario comparison

export type ScenarioUnitCostMap = Readonly<Record<string, number>>;

export interface CompareScenariosOptions {
  readonly compileOptions?: EpJsonCompileOptions;
  /** Optional real EnergyPlus `AnnualEnergyReport` per scenario id (`"baseline"` or `overlay.scenario.id`). */
  readonly annualReportsByScenarioId?:
    | ReadonlyMap<string, AnnualEnergyReport>
    | Readonly<Record<string, AnnualEnergyReport>>;
  /** Optional explicit incremental capex (USD) keyed by `overlay.scenario.id`. */
  readonly scenarioCapexUsd?: Readonly<Record<string, number>>;
  /** Optional unit cost overrides (USD per quantity-delta unit or per element count) keyed by group, measure, typeId, or materialLayerSetId. */
  readonly unitCostByKey?: ScenarioUnitCostMap;
  /** Electricity tariff ($/kWh, default 0.14). */
  readonly electricityRateUsdPerKwh?: number;
  /** Natural gas tariff ($/therm, default 1.20). */
  readonly gasRateUsdPerTherm?: number;
  /** Assumed HVAC cooling COP for analytical annual estimate when no worker report is supplied (default 3.4). */
  readonly defaultCoolingCop?: number;
  /** Assumed HVAC heating thermal efficiency / COP for analytical annual estimate (default 0.85). */
  readonly defaultHeatingEfficiency?: number;
  /** Annual occupied operating hours (default 2,860 hr/yr, ~55 hr/wk). */
  readonly occupiedHoursPerYear?: number;
}

export interface ScenarioEvaluationEntry {
  readonly id: string;
  readonly label: string;
  readonly epJsonDigest: string;
  readonly conditionedAreaM2: number;
  readonly envelopeUaWPerK: number;
  readonly envelopeUaBtuhPerF: number;
  readonly overallWwrPct: number;
  readonly avgWallUIp: number;
  readonly avgRoofUIp: number;
  readonly avgGlazingUIp: number;
  readonly avgGlazingShgc: number;
  readonly peakCoolingW: number;
  readonly peakHeatingW: number;
  readonly annualEnergy: AnnualEnergyReport;
}

export interface ScenarioComparisonRow extends ScenarioEvaluationEntry {
  readonly kind: string;
  readonly changedElementIds: readonly ElementId[];
  readonly skippedIds: readonly string[];
  readonly quantityDeltas: readonly QuantityDeltaEvidence[];
  readonly envelopeUaDeltaWPerK: number;
  readonly wwrDeltaPct: number;
  readonly coolingLoadDeltaW: number;
  readonly coolingLoadDeltaPct: number;
  readonly heatingLoadDeltaW: number;
  readonly heatingLoadDeltaPct: number;
  readonly annualSiteKwhDelta: number | null;
  readonly siteEuiDeltaKbtuPerFt2Yr: number | null;
  readonly annualEnergyCostSavingsUsd: number | null;
  readonly incrementalCapexUsd?: number;
  readonly simplePaybackYears: number | null;
}

export interface ScenarioComparisonReport {
  readonly climateZone: string;
  readonly baseline: ScenarioEvaluationEntry;
  readonly scenarios: readonly ScenarioComparisonRow[];
  readonly rankedByEui: readonly string[];
  readonly rankedByAnnualCost: readonly string[];
  readonly warnings: readonly string[];
}

// Monthly heating / cooling seasonal weights summing to 1.0 (Northern Hemisphere default)
const MONTHLY_HEAT_WEIGHTS = [0.2, 0.17, 0.13, 0.06, 0.02, 0.0, 0.0, 0.0, 0.01, 0.06, 0.13, 0.22] as const;
const MONTHLY_COOL_WEIGHTS = [0.01, 0.01, 0.03, 0.06, 0.11, 0.17, 0.21, 0.19, 0.12, 0.06, 0.02, 0.01] as const;

const SCENARIO_NON_HVAC_CATEGORIES: ReadonlySet<string> = new Set([
  "plumbing_fixture",
  "plumbing_fixtures",
  "plumbing_equipment",
  "electrical_equipment",
  "electrical_device",
  "lighting_fixture",
  "fire_protection",
  "fire_alarm",
]);

const SCENARIO_DOMESTIC_SYSTEMS: ReadonlySet<string> = new Set([
  "domestic_hot_water",
  "domestic_cold_water",
  "domestic_hot_water_recirc",
  "sanitary",
  "vent",
  "storm",
  "grease_waste",
  "indirect_waste",
  "gas",
  "natural_gas",
  "propane",
  "fuel_gas",
]);

interface ModeledHvacEfficiencies {
  readonly coolingCop?: number;
  readonly heatingEfficiency?: number;
  readonly ervEffectiveness?: number;
}

function readPartMetricNum(
  part: PartInstance,
  def: PartTypeDefinition,
  sections: readonly PartSection[],
  keys: readonly string[],
  sectionFilter?: RegExp,
): number | undefined {
  for (const k of keys) {
    const direct = part.values[k];
    if (typeof direct === "number" && Number.isFinite(direct) && direct > 0) return direct;
    const resolved = paramValue(def, part.values, k);
    if (typeof resolved === "number" && Number.isFinite(resolved) && resolved > 0) return resolved;
  }
  for (const sec of sections) {
    if (sectionFilter && !sectionFilter.test(`${sec.role} ${sec.name}`.toLowerCase())) continue;
    for (const k of keys) {
      const v = sec.params?.[k];
      if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
    }
  }
  return undefined;
}

function extractModeledHvacEfficiencies(model: ModelState): ModeledHvacEfficiencies {
  const coolingCops: number[] = [];
  const heatingEffs: number[] = [];
  const ervEffs: number[] = [];

  const parts = [...elementsOfKind(model.elements, "part")].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const part of parts) {
    const typeEl = model.elements[part.typeId];
    if (!typeEl || typeEl.kind !== "part_type") continue;
    const def = typeEl.definition;
    const cat = String(def.category ?? "").toLowerCase();
    if (
      SCENARIO_NON_HVAC_CATEGORIES.has(cat) ||
      cat.startsWith("plumbing") ||
      cat.startsWith("electrical") ||
      cat.startsWith("lighting")
    ) {
      continue;
    }
    const nonElecSys = def.connectors
      .filter((c) => c.domain !== "electrical" && String(c.systemKind ?? "").trim() !== "")
      .map((c) => String(c.systemKind ?? "").toLowerCase());
    if (
      nonElecSys.length > 0 &&
      nonElecSys.some((k) => SCENARIO_DOMESTIC_SYSTEMS.has(k)) &&
      nonElecSys.every((k) => SCENARIO_DOMESTIC_SYSTEMS.has(k) || k === "condensate")
    ) {
      continue;
    }

    const sections = orderedPartSections(def.sections);
    const sig = `${def.familyName} ${def.typeName} ${def.typeMark ?? ""} ${part.mark} ${sections.map((s) => `${s.role} ${s.name}`).join(" ")}`.toLowerCase();

    // 1. Cooling COP (chillers, DX coils, RTUs, AHUs, heat pumps)
    const explicitCoolCop = readPartMetricNum(
      part,
      def,
      sections,
      ["cooling_cop", "reference_cop", "rated_cop"],
      /cool|dx|chiller|evap/,
    );
    const genericCop =
      explicitCoolCop === undefined && /\bchiller\b|\brtu\b|\bahu\b|\bdx\b|\bheat[ _-]?pump\b|\bpthp\b|\bcool/.test(sig)
        ? readPartMetricNum(part, def, sections, ["cop"], /cool|dx|chiller|evap/)
        : undefined;
    const eerVal =
      explicitCoolCop === undefined && genericCop === undefined
        ? readPartMetricNum(part, def, sections, ["eer", "ieer", "seer"], /cool|dx|chiller/)
        : undefined;
    const coolCopCandidate = explicitCoolCop ?? genericCop ?? (eerVal !== undefined ? eerVal / KWH_TO_KBTU : undefined);
    if (coolCopCandidate !== undefined && coolCopCandidate >= 0.8 && coolCopCandidate <= 15) {
      coolingCops.push(coolCopCandidate);
    }

    // 2. Heating efficiency / COP (boilers, furnaces, heating coils, heat pumps)
    const explicitHeatEff = readPartMetricNum(
      part,
      def,
      sections,
      ["thermal_efficiency", "heating_efficiency", "burner_efficiency", "afue", "heating_cop"],
      /boiler|furnace|burner|heat/,
    );
    const boilerEff =
      explicitHeatEff === undefined && /\bboiler\b|\bfurnace\b|\bburner\b/.test(sig)
        ? readPartMetricNum(part, def, sections, ["efficiency"], /boiler|furnace|burner|heat/)
        : undefined;
    const heatEffRaw = explicitHeatEff ?? boilerEff;
    const heatEffNorm = heatEffRaw !== undefined && heatEffRaw > 10 && heatEffRaw <= 100 ? heatEffRaw / 100 : heatEffRaw;
    if (heatEffNorm !== undefined && heatEffNorm >= 0.4 && heatEffNorm <= 8) {
      heatingEffs.push(heatEffNorm);
    }

    // 3. Energy / heat recovery effectiveness (ERV / HRV / enthalpy wheel)
    const ervExplicit = readPartMetricNum(
      part,
      def,
      sections,
      ["sensible_effectiveness", "erv_effectiveness", "heat_recovery_effectiveness", "recovery_effectiveness"],
      /heat_recovery|energy_recovery|erv|hrv|enthalpy_wheel/,
    );
    const ervSecFallback =
      ervExplicit === undefined
        ? readPartMetricNum(
            part,
            def,
            sections,
            ["effectiveness"],
            /heat_recovery|energy_recovery|erv|hrv|enthalpy_wheel/,
          )
        : undefined;
    const ervRaw = ervExplicit ?? ervSecFallback;
    const ervNorm = ervRaw !== undefined && ervRaw > 1 && ervRaw <= 95 ? ervRaw / 100 : ervRaw;
    if (ervNorm !== undefined && ervNorm > 0 && ervNorm <= 0.95) {
      ervEffs.push(ervNorm);
    }
  }

  const avg = (arr: readonly number[]): number | undefined =>
    arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : undefined;

  const coolingCop = avg(coolingCops);
  const heatingEfficiency = avg(heatingEffs);
  const ervEffectiveness = avg(ervEffs);
  return {
    ...(coolingCop !== undefined ? { coolingCop } : {}),
    ...(heatingEfficiency !== undefined ? { heatingEfficiency } : {}),
    ...(ervEffectiveness !== undefined ? { ervEffectiveness } : {}),
  };
}

function estimateAnnualEnergyAnalytically(
  model: ModelState,
  envelope: ReturnType<typeof extractThermalEnvelopeAndAssumptions>,
  peakCoolingW: number,
  peakHeatingW: number,
  ventilation: { readonly coolingW: number; readonly heatingW: number },
  station: BuiltInWeatherStation | null,
  options: CompareScenariosOptions,
): AnnualEnergyReport {
  const areaM2 = Math.max(0.01, envelope.totals.conditionedFloorM2);
  const areaFt2 = areaM2 * M2_TO_FT2;
  const occHours = options.occupiedHoursPerYear ?? 2860;
  const elecRate = options.electricityRateUsdPerKwh ?? DEFAULT_ELECTRICITY_RATE_USD_PER_KWH;
  const gasRatePerKwh = (options.gasRateUsdPerTherm ?? DEFAULT_GAS_RATE_USD_PER_THERM) / THERM_TO_KWH;
  const modeledHvac = extractModeledHvacEfficiencies(model);
  const coolCop = Math.max(1.5, modeledHvac.coolingCop ?? options.defaultCoolingCop ?? 3.4);
  const heatEff = Math.max(0.5, modeledHvac.heatingEfficiency ?? options.defaultHeatingEfficiency ?? 0.85);
  const ervCredit = modeledHvac.ervEffectiveness !== undefined ? Math.min(0.45, modeledHvac.ervEffectiveness * 0.35) : 0;

  const hdd = station?.hdd18C ?? 2630;
  const cdd = station?.cdd18C ?? 640;

  // Lighting & plug equipment annual kWh from exact space internal-load assumptions
  let totalLightingW = 0;
  let totalEquipmentW = 0;
  for (const row of envelope.spaceAssumptions) {
    totalLightingW += row.lightingW;
    totalEquipmentW += row.equipmentW;
  }
  const lightingKwh = (totalLightingW / 1000) * (occHours * 0.88);
  const equipmentKwh = (totalEquipmentW / 1000) * (occHours * 0.8 + (8760 - occHours) * 0.22);

  // Equivalent full-load hours scaled by climate degree-days and envelope UA sensitivity
  const coolEflh = Math.max(250, Math.min(2600, 320 + cdd * 0.65));
  const heatEflh = Math.max(120, Math.min(2800, 140 + hdd * 0.42));

  // The modeled effectiveness is sensible. Recovery cannot reduce conduction,
  // internal gains, infiltration or latent loads. Keep the annual use factors.
  const coolingThermalKwh = ((peakCoolingW - ventilation.coolingW * ervCredit * 0.6) / 1000) * coolEflh * 0.62;
  const heatingThermalKwh = ((peakHeatingW - ventilation.heatingW * ervCredit) / 1000) * heatEflh * 0.56;

  const coolingKwh = coolingThermalKwh / coolCop;
  const heatingKwh = heatingThermalKwh / heatEff;
  const fansKwh = (coolingKwh * 0.24 + heatingKwh * 0.08 + (areaM2 * 4.5));
  const pumpsKwh = (coolingThermalKwh + heatingThermalKwh) * 0.025;
  const waterSystemsKwh = areaM2 * 3.2;

  const electricityTotalKwh = lightingKwh + equipmentKwh + coolingKwh + fansKwh + pumpsKwh;
  const fuelTotalKwh = heatingKwh + waterSystemsKwh;
  const totalSiteKwh = electricityTotalKwh + fuelTotalKwh;

  const latitudeDeg = siteOf(model).location?.latitudeDeg ?? station?.latitudeDeg ?? 39.7392;
  const hemisphereShift = latitudeDeg < 0 ? 6 : 0;
  const baseMonthlyNonHvac = (lightingKwh + equipmentKwh + waterSystemsKwh) / 12;
  const monthly: number[] = [];
  const monthlyElectricity: number[] = [];
  const monthlyFuel: number[] = [];
  for (let m = 0; m < 12; m += 1) {
    const wm = (m + hemisphereShift) % 12;
    const mh = MONTHLY_HEAT_WEIGHTS[wm] ?? 1 / 12;
    const mc = MONTHLY_COOL_WEIGHTS[wm] ?? 1 / 12;
    monthly.push(baseMonthlyNonHvac + heatingKwh * mh + (coolingKwh + fansKwh + pumpsKwh) * mc);
    monthlyElectricity.push((lightingKwh + equipmentKwh) / 12 + (coolingKwh + fansKwh + pumpsKwh) * mc);
    monthlyFuel.push(waterSystemsKwh / 12 + heatingKwh * mh);
  }

  const peakDemandKw =
    (totalLightingW + totalEquipmentW) / 1000 + (peakCoolingW / 1000) / coolCop * 1.18;
  const totalSiteKbtu = totalSiteKwh * KWH_TO_KBTU;
  const estimatedAnnualEnergyCostUsd = electricityTotalKwh * elecRate + fuelTotalKwh * gasRatePerKwh;

  return {
    totalSiteKwh: roundN(totalSiteKwh, 2),
    totalSiteKbtu: roundN(totalSiteKbtu, 2),
    conditionedAreaM2: roundN(areaM2, 3),
    siteEuiKbtuPerFt2Yr: roundN(totalSiteKbtu / areaFt2, 2),
    siteEuiKwhPerM2Yr: roundN(totalSiteKwh / areaM2, 2),
    unmetHeatingHours: null,
    unmetCoolingHours: null,
    endUses: {
      heatingKwh: roundN(heatingKwh, 2),
      coolingKwh: roundN(coolingKwh, 2),
      lightingKwh: roundN(lightingKwh, 2),
      equipmentKwh: roundN(equipmentKwh, 2),
      fansKwh: roundN(fansKwh, 2),
      pumpsKwh: roundN(pumpsKwh, 2),
      heatRejectionKwh: 0,
      waterSystemsKwh: roundN(waterSystemsKwh, 2),
      otherKwh: 0,
      electricityTotalKwh: roundN(electricityTotalKwh, 2),
      fuelTotalKwh: roundN(fuelTotalKwh, 2),
    },
    monthlyKwh: toTwelveMonths(monthly),
    monthlyByFuelKwh: { electricity: toTwelveMonths(monthlyElectricity), fuel: toTwelveMonths(monthlyFuel) },
    peakDemandKw: roundN(peakDemandKw, 2),
    estimatedAnnualEnergyCostUsd: roundN(estimatedAnnualEnergyCostUsd, 2),
    source: "analytical_estimate",
    warnings: ["Unmet setpoint hours are unavailable for an analytical estimate. Run an annual simulation to assess comfort."],
  };
}

function estimateScenarioCapex(
  overlay: ScenarioOverlay,
  changedIds: readonly ElementId[],
  deltas: readonly QuantityDeltaEvidence[],
  options: CompareScenariosOptions,
): number | undefined {
  const explicit = options.scenarioCapexUsd?.[overlay.scenario.id];
  if (explicit !== undefined && Number.isFinite(explicit)) {
    return roundN(explicit, 2);
  }
  const unitCosts = options.unitCostByKey;
  if (!unitCosts || Object.keys(unitCosts).length === 0) return undefined;

  let sum = 0;
  let matched = false;
  for (const d of deltas) {
    const rate = unitCosts[d.group] ?? unitCosts[`${d.group}:${d.measure}`] ?? unitCosts[d.measure];
    if (rate !== undefined && Number.isFinite(rate)) {
      sum += d.delta * rate;
      matched = true;
    }
  }

  // Also check direct override typeId / materialLayerSetId / scenario id keys
  if (!matched && changedIds.length > 0) {
    const byIdRate = unitCosts[overlay.scenario.id];
    if (byIdRate !== undefined && Number.isFinite(byIdRate)) {
      sum = byIdRate * changedIds.length;
      matched = true;
    } else {
      for (const sel of overlay.selectors ?? []) {
        const key = sel.typeId ?? sel.materialLayerSetId;
        const rate = key ? unitCosts[key] : undefined;
        if (rate !== undefined && Number.isFinite(rate)) {
          sum += rate * changedIds.length;
          matched = true;
          break;
        }
      }
      if (!matched) {
        for (const ov of overlay.overrides ?? []) {
          const key = ov.typeId ?? ov.materialLayerSetId;
          const rate = key ? unitCosts[key] : undefined;
          if (rate !== undefined && Number.isFinite(rate)) {
            sum += rate;
            matched = true;
          }
        }
      }
    }
  }

  return matched ? roundN(sum, 2) : undefined;
}

/** Only the sensible outdoor-air part of each peak is eligible for the
 * analytical recovery estimate. Helpful outdoor air cannot earn a credit. */
export function recoveryEligibleWatts(space: {
  readonly coolingSensibleW: number;
  readonly heatingTotalW: number;
  readonly components: { readonly ventilationSensibleW: number };
  readonly heatingComponents: { readonly ventilationW: number };
}) {
  return {
    coolingW: Math.max(0, Math.min(space.coolingSensibleW, space.components.ventilationSensibleW)),
    heatingW: Math.max(0, Math.min(space.heatingTotalW, space.heatingComponents.ventilationW)),
  };
}

function evaluateOneModelState(
  targetModel: ModelState,
  id: string,
  label: string,
  station: BuiltInWeatherStation | null,
  options: CompareScenariosOptions,
): ScenarioEvaluationEntry {
  const envelope = extractThermalEnvelopeAndAssumptions(targetModel, options.compileOptions);
  const designDay = evaluateAnalyticalDesignDaySpaces({
    model: targetModel,
    boundaries: envelope.compiled.boundaries,
    designConditions: envelope.compiled.designConditions,
    spaceToZoneName: envelope.compiled.spaceToZoneName,
  });

  let peakCoolingW = 0;
  let peakHeatingW = 0;
  const ventilation = { coolingW: 0, heatingW: 0 };
  for (const sp of designDay.spaces) {
    const eligible = recoveryEligibleWatts(sp);
    ventilation.coolingW += eligible.coolingW;
    ventilation.heatingW += eligible.heatingW;
    peakCoolingW += sp.coolingTotalW;
    peakHeatingW += sp.heatingTotalW;
  }

  const suppliedReport = lookupInLibrary(options.annualReportsByScenarioId, id);
  const annualEnergy =
    suppliedReport ??
    estimateAnnualEnergyAnalytically(targetModel, envelope, peakCoolingW, peakHeatingW, ventilation, station, options);

  return {
    id,
    label,
    epJsonDigest: envelope.compiled.digest,
    conditionedAreaM2: envelope.totals.conditionedFloorM2,
    envelopeUaWPerK: envelope.totals.totalUaWPerK,
    envelopeUaBtuhPerF: envelope.totals.totalUaBtuhPerF,
    overallWwrPct: envelope.totals.overallWwrPct,
    avgWallUIp: envelope.totals.avgWallUIp,
    avgRoofUIp: envelope.totals.avgRoofUIp,
    avgGlazingUIp: envelope.totals.avgGlazingUIp,
    avgGlazingShgc: envelope.totals.avgGlazingShgc,
    peakCoolingW: roundN(peakCoolingW, 2),
    peakHeatingW: roundN(peakHeatingW, 2),
    annualEnergy,
  };
}

export interface ModelStateEnergyAlternative {
  readonly id: string;
  readonly label: string;
  readonly model: ModelState;
}

export interface ModelStateEnergyComparison {
  readonly baseline: ScenarioEvaluationEntry;
  readonly alternatives: readonly ScenarioEvaluationEntry[];
  readonly warnings: readonly string[];
}

/**
 * Evaluates annual energy and peak loads on `baseModel` and each alternative
 * `ModelState` using the exact same weather station and `evaluateOneModelState`
 * path as `compareScenarios`. Pure and read-only.
 */
export function compareModelStatesEnergy(
  baseModel: ModelState,
  alternatives: readonly ModelStateEnergyAlternative[],
  options: CompareScenariosOptions = {},
): ModelStateEnergyComparison {
  const warnings: string[] = [];
  const { climate, selection } = resolveSiteWeatherStation(baseModel);
  if (climate.warning) warnings.push(climate.warning);
  const station = selection?.station ?? null;
  if (!station) {
    warnings.push(`No built-in station matches climate zone "${climate.climateZone}", so annual energy estimates use New York degree days, not this site's climate.`);
  }
  const baseline = evaluateOneModelState(baseModel, "baseline", "Baseline", station, options);
  const evaluated = alternatives.map((alt) => evaluateOneModelState(alt.model, alt.id, alt.label, station, options));
  return { baseline, alternatives: evaluated, warnings };
}

/**
 * Purely compares the baseline `ModelState` against N `ScenarioOverlay` design
 * alternatives without mutating `model`, evaluating envelope UA/WWR, cooling
 * and heating peak design loads, annual EUI and energy cost, QTO quantity
 * deltas, and optional incremental capex / simple payback.
 * Partial years stay visible but unranked. Annual deltas, savings and
 * payback are null if either report lacks a full year of energy use.
 */
export function compareScenarios(
  model: ModelState,
  scenarios: readonly ScenarioOverlay[],
  options: CompareScenariosOptions = {},
): ScenarioComparisonReport {
  const warnings: string[] = [];
  const { climate, selection } = resolveSiteWeatherStation(model);
  if (climate.warning) warnings.push(climate.warning);
  const station = selection?.station ?? null;
  const unnamed = station ? unnamedStationNote(model, station) : "";
  if (unnamed) warnings.push(unnamed);
  if (!station) {
    warnings.push(`No built-in station matches climate zone "${climate.climateZone}", so annual energy estimates use New York degree days, not this site's climate.`);
  }

  const baseline = evaluateOneModelState(model, "baseline", "Baseline", station, options);
  const display = unitSystemOf(model) === "metric" ? "metric" : "us";

  const rows: ScenarioComparisonRow[] = [];
  for (const overlay of scenarios) {
    const applied = applyScenarioOverlay(model, overlay);
    if (applied.skippedIds.length > 0) {
      warnings.push(
        `Scenario "${overlay.scenario.id}" skipped ${applied.skippedIds.length} missing element id(s): ${applied.skippedIds.join(", ")}.`,
      );
    }

    const evaluated = evaluateOneModelState(
      applied.after,
      overlay.scenario.id,
      overlay.scenario.label,
      station,
      options,
    );

    const quantityDeltas = quantityDeltasBetween(
      model.elements,
      applied.afterElements,
      applied.changedIds,
      { display },
    );

    const coolingLoadDeltaW = roundN(evaluated.peakCoolingW - baseline.peakCoolingW, 2);
    const coolingLoadDeltaPct =
      baseline.peakCoolingW > 0 ? roundN((coolingLoadDeltaW / baseline.peakCoolingW) * 100, 2) : 0;
    const heatingLoadDeltaW = roundN(evaluated.peakHeatingW - baseline.peakHeatingW, 2);
    const heatingLoadDeltaPct =
      baseline.peakHeatingW > 0 ? roundN((heatingLoadDeltaW / baseline.peakHeatingW) * 100, 2) : 0;

    const comparable = !baseline.annualEnergy.incompleteYear && !evaluated.annualEnergy.incompleteYear;
    const annualSiteKwhDelta = comparable
      ? roundN(evaluated.annualEnergy.totalSiteKwh - baseline.annualEnergy.totalSiteKwh, 2)
      : null;
    const siteEuiDeltaKbtuPerFt2Yr = comparable
      ? roundN(evaluated.annualEnergy.siteEuiKbtuPerFt2Yr - baseline.annualEnergy.siteEuiKbtuPerFt2Yr, 2)
      : null;
    const annualEnergyCostSavingsUsd = comparable
      ? roundN(
          baseline.annualEnergy.estimatedAnnualEnergyCostUsd - evaluated.annualEnergy.estimatedAnnualEnergyCostUsd,
          2,
        )
      : null;

    const incrementalCapexUsd = estimateScenarioCapex(overlay, applied.changedIds, quantityDeltas, options);
    const simplePaybackYears =
      incrementalCapexUsd !== undefined && annualEnergyCostSavingsUsd !== null && annualEnergyCostSavingsUsd > 0
        ? roundN(incrementalCapexUsd / annualEnergyCostSavingsUsd, 2)
        : null;

    rows.push({
      ...evaluated,
      kind: overlay.scenario.kind,
      changedElementIds: applied.changedIds,
      skippedIds: applied.skippedIds,
      quantityDeltas,
      envelopeUaDeltaWPerK: roundN(evaluated.envelopeUaWPerK - baseline.envelopeUaWPerK, 3),
      wwrDeltaPct: roundN(evaluated.overallWwrPct - baseline.overallWwrPct, 2),
      coolingLoadDeltaW,
      coolingLoadDeltaPct,
      heatingLoadDeltaW,
      heatingLoadDeltaPct,
      annualSiteKwhDelta,
      siteEuiDeltaKbtuPerFt2Yr,
      annualEnergyCostSavingsUsd,
      ...(incrementalCapexUsd !== undefined ? { incrementalCapexUsd } : {}),
      simplePaybackYears,
    });
  }

  const rankedEntries = [baseline, ...rows].filter((entry) => {
    if (!entry.annualEnergy.incompleteYear) return true;
    warnings.push(
      `Scenario "${entry.id}" lacks a full year of energy use. Supply an annual total or a complete year of readings to compare energy use and cost.`,
    );
    return false;
  });
  const rankedByEui = [...rankedEntries]
    .sort((a, b) => a.annualEnergy.siteEuiKbtuPerFt2Yr - b.annualEnergy.siteEuiKbtuPerFt2Yr || a.id.localeCompare(b.id))
    .map((e) => e.id);
  const rankedByAnnualCost = [...rankedEntries]
    .sort(
      (a, b) =>
        a.annualEnergy.estimatedAnnualEnergyCostUsd - b.annualEnergy.estimatedAnnualEnergyCostUsd ||
        a.id.localeCompare(b.id),
    )
    .map((e) => e.id);

  return {
    climateZone: climate.climateZone,
    baseline,
    scenarios: rows,
    rankedByEui,
    rankedByAnnualCost,
    warnings,
  };
}

// ---------------------------------------------------------------- apply scenario commands

type BatchStep = EditBatchCommand["commands"][number];

/**
 * Translates a `ScenarioOverlay` into an undoable `Command[]` (a single atomic
 * `batch_edits` command wrapping minimal kernel steps) to apply the chosen
 * design option onto the live `ModelState`.
 */
export function buildApplyScenarioCommands(
  model: ModelState,
  overlay: ScenarioOverlay,
): readonly Command[] {
  const applied = applyScenarioOverlay(model, overlay);
  if (applied.changedIds.length === 0) return [];

  const steps: BatchStep[] = [];
  const sortedChanged = [...applied.changedIds].sort();

  for (const id of sortedChanged) {
    const before = model.elements[id];
    const after = applied.afterElements[id];
    if (!before || !after) continue;

    // 1. Type reassignment (`set_part_type` for parts, `set_element_type` for building elements)
    const beforeTypeId = "typeId" in before && typeof before.typeId === "string" ? before.typeId : undefined;
    const afterTypeId = "typeId" in after && typeof after.typeId === "string" ? after.typeId : undefined;
    if (afterTypeId !== undefined && afterTypeId !== beforeTypeId) {
      if (before.kind === "part") {
        steps.push({
          type: "set_part_type",
          partIds: [id],
          typeId: afterTypeId,
        });
      } else {
        steps.push({
          type: "set_element_type",
          elementIds: [id],
          typeId: afterTypeId,
        });
      }
    }

    // 2. Changed value entries
    const beforeVals: Readonly<Record<string, unknown>> =
      "values" in before && isPlainRecord(before.values) ? before.values : {};
    const afterVals: Readonly<Record<string, unknown>> =
      "values" in after && isPlainRecord(after.values) ? after.values : {};

    const packValues: Record<string, ParamValue> = {};
    const partParams: Record<string, ParamValue> = {};

    for (const key of Object.keys(afterVals).sort()) {
      const nextVal = afterVals[key];
      if (nextVal === beforeVals[key]) continue;
      if (typeof nextVal !== "string" && typeof nextVal !== "number" && typeof nextVal !== "boolean") {
        continue;
      }
      // Map internal scenario overlay's `materialLayerSetId` key onto the canonical pack parameter key
      const targetKey = key === "materialLayerSetId" ? MATERIAL_LAYER_SET_KEY : key;
      if (before.kind === "part" && !targetKey.includes(".")) {
        partParams[targetKey] = nextVal;
      } else {
        packValues[targetKey] = nextVal;
      }
    }

    if (Object.keys(partParams).length > 0) {
      steps.push({
        type: "set_parameters",
        id,
        scope: "instance",
        values: partParams,
      });
    }
    if (Object.keys(packValues).length > 0) {
      steps.push({
        type: "set_element_values",
        elementIds: [id],
        values: packValues,
      });
    }
  }

  if (steps.length === 0) return [];

  const batch: EditBatchCommand = {
    type: "batch_edits",
    label: `Apply scenario: ${overlay.scenario.label}`.slice(0, 160),
    commands: steps,
  };
  return [batch];
}
