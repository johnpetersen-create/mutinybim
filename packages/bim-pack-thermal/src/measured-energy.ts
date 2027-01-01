// SPDX-License-Identifier: Apache-2.0
import {
  canonicalJson,
  isLiveElement,
  payloadDigest,
  readonlyElementValues,
  recordsOfKinds,
  utf8Bytes,
  type BimElement,
  type ElementId,
  type ModelState,
} from "@permitzip/bim-kernel";
import { resolveSiteWeatherStation } from "./climate";
import { compareScenarios } from "./epjson/annual-and-scenarios";

/**
 * Measured energy against predicted, month by month (#2297).
 *
 * Supports:
 * 1. Inline measured series or versioned `mechanical.measured_energy` model
 *    records (with optional inline per-month overrides). Every reading keeps
 *    its source pointer (bill page or export file + digest).
 * 2. Opt-in, caller-supplied degree-day weather normalization reporting BOTH
 *    raw and weather-normalized monthly/annual values, exact ratios/factors,
 *    formula, and explicit assumptions — never guessing weather data or
 *    dividing by zero.
 * 3. Per-meter and per-`mep_system` breakdowns, flagging shared multi-system
 *    and unlinked meters honestly without inventing splits.
 *
 * A month with no usable reading is skipped and named with the reason, never
 * read as zero. A fuel whose meters measure something other than what the
 * prediction covers is withheld from building comparison, with the reason.
 */

export const MEASURED_ENERGY_RECORD_KIND = "mechanical.measured_energy";

export const MEASURED_ENERGY_FUELS = ["electricity", "natural_gas", "district_heating", "district_cooling", "propane", "fuel_oil"] as const;
export type MeasuredEnergyFuel = (typeof MEASURED_ENERGY_FUELS)[number];

const KWH_PER_KBTU = 1 / 3.412141633127942;
/** kWh in one of each unit a series can be given in. A therm is the US therm (100,000 Btu, 29.300111 kWh), as the annual parser uses. */
export const MEASURED_ENERGY_UNIT_KWH = {
  kWh: 1,
  MWh: 1000,
  MJ: 1 / 3.6,
  GJ: 1000 / 3.6,
  therm: 29.300111,
  kBtu: KWH_PER_KBTU,
  MMBtu: 1000 * KWH_PER_KBTU,
} as const;
export type MeasuredEnergyUnit = keyof typeof MEASURED_ENERGY_UNIT_KWH;
const UNITS = Object.keys(MEASURED_ENERGY_UNIT_KWH) as MeasuredEnergyUnit[];

/** Where a reading came from: a bill page or an export file, with its digest when there is one. */
export type ReadingSource = string | { readonly ref: string; readonly digest?: string };

/** One month's reading: a value, or null for a month the meter has no reading. */
export type MeasuredReading = number | null | { readonly value: number | null; readonly source?: ReadingSource };

export interface MeasuredSeries {
  /** The meter: its label, or `{ element }` for a meter element in the model (read by id or mark). */
  readonly meter: string | { readonly element: string };
  readonly fuel: MeasuredEnergyFuel;
  readonly unit: MeasuredEnergyUnit;
  /** What the meter measures. Default "whole building". It must match what the prediction covers. */
  readonly scope?: string;
  /** The source of every month that does not give its own. */
  readonly source?: ReadingSource;
  /** Optional explicit `mep_system` IDs monitored by this meter (combined with modeled route/parameter links). */
  readonly systemIds?: readonly string[];
  /** Calendar months of one year, `"2026-01"` to `"2026-12"`. A month left out has no reading. */
  readonly months: Readonly<Record<string, MeasuredReading>>;
}

export interface PredictedFuelSeries {
  readonly fuel: MeasuredEnergyFuel;
  readonly unit: MeasuredEnergyUnit;
  /** Twelve values, January to December. Null where the run reported nothing. */
  readonly months: readonly (number | null)[];
}

/** A prediction: the monthly results of a named energy run, per fuel. */
export interface PredictedRun {
  /** The run's name, as you keep it ("eplus-run-2026-08"). */
  readonly run: string;
  /** The weather file the run used. */
  readonly weatherFile: string;
  /** The weather's year, or "typical" for a typical-year file (TMY). */
  readonly weatherYear: number | "typical";
  /** What the run covers. Default "whole building". */
  readonly scope?: string;
  readonly fuels: readonly PredictedFuelSeries[];
}

export type WeatherNormalizationMode = "heating" | "cooling" | "heating_and_cooling";
export type WeatherNormalizationTarget = "predicted_weather" | "actual_weather";
export type DegreeDayUnit = "degF_day" | "degC_day";

export interface WeatherNormalizationFuelConfig {
  readonly mode: WeatherNormalizationMode;
  /** Fraction of energy independent of outdoor weather (0 to 1). */
  readonly baseloadFraction?: number;
  /** Fraction of energy proportional to Heating Degree Days (0 to 1). Required for "heating_and_cooling". */
  readonly heatingFraction?: number;
  /** Fraction of energy proportional to Cooling Degree Days (0 to 1). Required for "heating_and_cooling". */
  readonly coolingFraction?: number;
}

export interface WeatherNormalizationInput {
  /** Degree-day base temperature and unit, e.g. `{ value: 65, unit: "degF_day" }` or `{ value: 18.3, unit: "degC_day" }`. */
  readonly baseTemp: { readonly value: number; readonly unit: DegreeDayUnit };
  /** Where the monthly degree-day tables came from (station, NOAA dataset, weather file). Never guessed. */
  readonly source: string;
  /** Which weather year to normalize toward. Default `"predicted_weather"` (adjusts measured to prediction's weather). */
  readonly target?: WeatherNormalizationTarget;
  /** Twelve monthly Heating Degree Days (Jan–Dec) for the prediction's weather year. Null where unavailable. */
  readonly predictedHdd?: readonly (number | null)[];
  /** Twelve monthly Heating Degree Days (Jan–Dec) for the actual measured year. Null where unavailable. */
  readonly actualHdd?: readonly (number | null)[];
  /** Twelve monthly Cooling Degree Days (Jan–Dec) for the prediction's weather year. Null where unavailable. */
  readonly predictedCdd?: readonly (number | null)[];
  /** Twelve monthly Cooling Degree Days (Jan–Dec) for the actual measured year. Null where unavailable. */
  readonly actualCdd?: readonly (number | null)[];
  /** Per-fuel weather-sensitivity allocation. Fuels not listed here are not normalized. */
  readonly fuels: Partial<Readonly<Record<MeasuredEnergyFuel, WeatherNormalizationFuelConfig>>>;
}

export interface MeasuredEnergyInput {
  readonly predicted: PredictedRun;
  readonly measured: readonly MeasuredSeries[];
  readonly weatherNormalization?: WeatherNormalizationInput;
}

export interface MeasuredEnergySource {
  readonly meter: string;
  readonly ref: string;
  readonly digest?: string;
}

export interface MeasuredEnergyMonth {
  readonly month: string;
  readonly fuel: MeasuredEnergyFuel;
  readonly predictedKwh: number;
  readonly measuredKwh: number;
  /** Measured less predicted. */
  readonly differenceKwh: number;
  /** The difference as a percent of predicted. Null when predicted is zero. */
  readonly percent: number | null;
  readonly sources: readonly MeasuredEnergySource[];
}

export interface MeasuredEnergySkipped {
  readonly month: string;
  readonly fuel: MeasuredEnergyFuel;
  /** The meter the reason is about. Absent when the prediction is missing. */
  readonly meter?: string;
  readonly reason: string;
}

export interface MeasuredEnergyAnnual {
  readonly fuel: MeasuredEnergyFuel;
  /** Totals of the compared months only. */
  readonly predictedKwh: number;
  readonly measuredKwh: number;
  readonly differenceKwh: number;
  readonly percent: number | null;
  readonly monthsCompared: number;
  /** True only when all twelve months were compared. */
  readonly fullYear: boolean;
}

export type MeasuredEnergySystemLinkSource = "route_link" | "parameter" | "connection" | "series" | "element";

export interface MeasuredEnergySystemRef {
  readonly id: string;
  readonly name: string;
  readonly systemKind: string;
  readonly domain: string;
  readonly linkedVia: MeasuredEnergySystemLinkSource;
}

export interface MeasuredEnergyMeter {
  readonly label: string;
  readonly fuel: MeasuredEnergyFuel;
  readonly unit: MeasuredEnergyUnit;
  readonly scope: string;
  /** The meter element, when the series names one. `missing` when the model has no such element. */
  readonly element?: { readonly id: string; readonly label: string } | { readonly id: string; readonly missing: true };
  readonly systemLinkStatus: "linked" | "shared" | "unlinked";
  readonly systems: readonly MeasuredEnergySystemRef[];
  readonly recordId?: string;
  readonly recordVersion?: number;
}

export interface MeasuredEnergyWithheld {
  readonly fuel: MeasuredEnergyFuel;
  readonly reason: string;
}

export interface WeatherNormalizedMonth {
  readonly month: string;
  readonly fuel: MeasuredEnergyFuel;
  readonly rawPredictedKwh: number;
  readonly rawMeasuredKwh: number;
  readonly predictedHdd: number | null;
  readonly actualHdd: number | null;
  readonly predictedCdd: number | null;
  readonly actualCdd: number | null;
  readonly hddRatio: number | null;
  readonly cddRatio: number | null;
  readonly factor: number | null;
  readonly normalizedPredictedKwh: number | null;
  readonly normalizedMeasuredKwh: number | null;
  readonly normalizedDifferenceKwh: number | null;
  readonly normalizedPercent: number | null;
  readonly note?: string;
}

export interface WeatherNormalizedAnnual {
  readonly fuel: MeasuredEnergyFuel;
  readonly mode: WeatherNormalizationMode;
  readonly baseloadFraction: number;
  readonly heatingFraction: number;
  readonly coolingFraction: number;
  readonly formula: string;
  readonly rawPredictedKwh: number;
  readonly rawMeasuredKwh: number;
  readonly normalizedPredictedKwh: number;
  readonly normalizedMeasuredKwh: number;
  readonly normalizedDifferenceKwh: number;
  readonly normalizedPercent: number | null;
  readonly monthsNormalized: number;
  readonly fullYear: boolean;
}

export interface MeasuredEnergyWeatherNormalization {
  readonly method: "degree_day_ratio";
  readonly basis: "caller_supplied_degree_days";
  readonly status: "screening_estimate";
  readonly target: WeatherNormalizationTarget;
  readonly baseTemp: { readonly value: number; readonly unit: DegreeDayUnit };
  readonly source: string;
  readonly months: readonly WeatherNormalizedMonth[];
  readonly annual: readonly WeatherNormalizedAnnual[];
  readonly notNormalized: readonly { readonly fuel: MeasuredEnergyFuel; readonly reason: string }[];
  readonly assumptions: readonly string[];
}

export interface MeasuredEnergyMeterMonthBreakdown {
  readonly month: string;
  readonly measuredKwh: number;
  readonly normalizedMeasuredKwh?: number | null;
  readonly sources: readonly MeasuredEnergySource[];
}

export interface MeasuredEnergyMeterBreakdown {
  readonly label: string;
  readonly fuel: MeasuredEnergyFuel;
  readonly unit: MeasuredEnergyUnit;
  readonly scope: string;
  readonly element?: { readonly id: string; readonly label: string } | { readonly id: string; readonly missing: true };
  readonly systemLinkStatus: "linked" | "shared" | "unlinked";
  readonly systems: readonly MeasuredEnergySystemRef[];
  readonly measuredKwh: number;
  /** Total of the adjusted months. Null unless every month with a reading was adjusted, so it always covers the same months as `measuredKwh`. */
  readonly normalizedMeasuredKwh?: number | null;
  /** How many of `monthsWithReadings` were adjusted for weather. Present whenever `normalizedMeasuredKwh` is. */
  readonly monthsNormalized?: number;
  readonly monthsWithReadings: number;
  readonly missingMonths: readonly string[];
  readonly monthly: readonly MeasuredEnergyMeterMonthBreakdown[];
  readonly recordId?: string;
  readonly recordVersion?: number;
}

export interface MeasuredEnergySystemMonthBreakdown {
  readonly month: string;
  readonly measuredKwh: number;
  readonly normalizedMeasuredKwh?: number | null;
  readonly meters: readonly string[];
}

export interface MeasuredEnergySystemBreakdown {
  readonly system: {
    readonly id: string;
    readonly name: string;
    readonly systemKind: string;
    readonly domain: string;
  };
  readonly fuel: MeasuredEnergyFuel;
  readonly meters: readonly string[];
  readonly measuredKwh: number;
  /** Total of the adjusted months. Null unless every month with a reading was adjusted, so it always covers the same months as `measuredKwh`. */
  readonly normalizedMeasuredKwh?: number | null;
  /** How many of `monthsWithReadings` were adjusted for weather. Present whenever `normalizedMeasuredKwh` is. */
  readonly monthsNormalized?: number;
  readonly monthsWithReadings: number;
  readonly missingMonths: readonly string[];
  readonly monthly: readonly MeasuredEnergySystemMonthBreakdown[];
}

export interface MeasuredEnergySharedMeter {
  readonly label: string;
  readonly fuel: MeasuredEnergyFuel;
  readonly scope: string;
  readonly systems: readonly MeasuredEnergySystemRef[];
  readonly measuredKwh: number;
  readonly monthsWithReadings: number;
  readonly reason: string;
}

export interface MeasuredEnergyUnlinkedMeter {
  readonly label: string;
  readonly fuel: MeasuredEnergyFuel;
  readonly scope: string;
  readonly measuredKwh: number;
  readonly monthsWithReadings: number;
  readonly reason: string;
}

export interface MeasuredEnergyRevisionEntry {
  readonly recordVersion: number;
  readonly digest: string;
  readonly readingsCount: number;
  readonly missingCount: number;
  readonly recordedAt?: string;
  readonly note?: string;
}

export interface MeasuredEnergyRecord {
  readonly id: string;
  readonly version: number;
  readonly recordVersion: number;
  readonly digest: string;
  readonly year: number;
  readonly recordedAt?: string;
  readonly note?: string;
  readonly series: MeasuredSeries;
  readonly revisionHistory: readonly MeasuredEnergyRevisionEntry[];
}

export interface MeasuredEnergyRecordRef {
  readonly id: string;
  readonly version: number;
  readonly recordVersion: number;
  readonly digest: string;
  readonly meter: string;
  readonly fuel: MeasuredEnergyFuel;
  readonly year: number;
  readonly overriddenMonths?: readonly string[];
}

export interface MeasuredEnergyComparison {
  readonly predicted: {
    readonly run: string;
    readonly weatherFile: string;
    readonly weatherYear: number | "typical";
    readonly scope: string;
    readonly from: "supplied" | "model_estimate";
  };
  readonly measuredYear: number;
  /** Set when the prediction's weather is not the measured year's. */
  readonly weatherMismatch: { readonly reason: string } | null;
  /** Set only when opt-in degree-day weather normalization was requested. */
  readonly weatherNormalization: MeasuredEnergyWeatherNormalization | null;
  readonly meters: readonly MeasuredEnergyMeter[];
  readonly months: readonly MeasuredEnergyMonth[];
  readonly annual: readonly MeasuredEnergyAnnual[];
  readonly skippedMonths: readonly MeasuredEnergySkipped[];
  readonly withheld: readonly MeasuredEnergyWithheld[];
  readonly byMeter: readonly MeasuredEnergyMeterBreakdown[];
  readonly bySystem: readonly MeasuredEnergySystemBreakdown[];
  readonly sharedMeters: readonly MeasuredEnergySharedMeter[];
  readonly unlinkedMeters: readonly MeasuredEnergyUnlinkedMeter[];
  readonly records: readonly MeasuredEnergyRecordRef[];
  readonly notes: readonly string[];
}

/** Looks up a meter element: its label, or null when the model has none. */
export type MeterElementLookup = (ref: string) => { readonly id: string; readonly label: string } | null;

/** Looks up the `mep_system` records linked to a meter element and/or explicit system IDs. */
export type MeterSystemLookup = (
  elementId: string | undefined,
  explicitSystemIds: readonly string[] | undefined,
) => {
  readonly systems: readonly MeasuredEnergySystemRef[];
  readonly missingSystemIds: readonly string[];
  readonly reads: readonly ElementId[];
};

export interface CompareMeasuredEnergyInModelInput {
  readonly predicted: PredictedRun | "model_estimate";
  /** Inline meter series. Required unless `recordIds` or `includeStored: true` supplies stored series. */
  readonly measured?: readonly MeasuredSeries[];
  /** Specific stored `mechanical.measured_energy` record IDs in the model to include. */
  readonly recordIds?: readonly string[];
  /** When true, include all live stored `mechanical.measured_energy` records in the model. */
  readonly includeStored?: boolean;
  /** Optional opt-in degree-day weather normalization using caller-supplied HDD/CDD. */
  readonly weatherNormalization?: WeatherNormalizationInput;
}

const MONTH_KEY = /^(\d{4})-(0[1-9]|1[0-2])$/;
// The kernel's content digest form (sha256 kept for older files; sha384/sha512 preferred). md5 and sha1 are refused.
const DIGEST = /^(?:sha256:[a-f0-9]{64}|sha384:[a-f0-9]{96}|sha512:[a-f0-9]{128})$/;
const TEXT_MAX = 400;
const SERIES_KEYS = new Set(["meter", "fuel", "unit", "scope", "source", "systemIds", "months"]);
const RUN_KEYS = new Set(["run", "weatherFile", "weatherYear", "scope", "fuels"]);
const RUN_FUEL_KEYS = new Set(["fuel", "unit", "months"]);
const SOURCE_KEYS = new Set(["ref", "digest"]);
const READING_KEYS = new Set(["value", "source"]);
const WN_KEYS = new Set(["baseTemp", "source", "target", "predictedHdd", "actualHdd", "predictedCdd", "actualCdd", "fuels"]);
const WN_BASE_TEMP_KEYS = new Set(["value", "unit"]);
const WN_FUEL_KEYS = new Set(["mode", "baseloadFraction", "heatingFraction", "coolingFraction"]);
const MODEL_INPUT_KEYS = new Set(["predicted", "measured", "recordIds", "includeStored", "weatherNormalization"]);
const DEFAULT_SCOPE = "whole building";
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SYSTEM_PARAM_KEYS = ["mep_system", "mep_systems", "system_id", "system_ids", "thermal.mep_system"] as const;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const round = (v: number, digits: number): number => {
  const f = 10 ** digits;
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
};
/** Compare the same set of months for a meter and its parent system. */
const adjustedTotal = (kwh: number, adjusted: number, readings: number) => ({
  normalizedMeasuredKwh: adjusted > 0 && adjusted === readings ? round(kwh, 2) : null,
  monthsNormalized: adjusted,
});
const sameScope = (a: string, b: string): boolean => a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();

function unknownKeys(where: string, v: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  const extra = Object.keys(v).filter((k) => !allowed.has(k) && v[k] !== undefined);
  if (extra.length > 0) throw new Error(`${where} has ${extra.map((k) => `"${k}"`).join(", ")}, which it doesn't read. It takes ${[...allowed].join(", ")}.`);
}

function text(where: string, v: unknown): string {
  if (typeof v !== "string" || v.trim() === "") throw new Error(`${where} must be non-empty text.`);
  if (v.length > TEXT_MAX) throw new Error(`${where} is ${v.length} characters; keep it to ${TEXT_MAX}.`);
  return v.trim();
}

export function measuredFuelOf(where: string, v: unknown): MeasuredEnergyFuel {
  if (typeof v === "string" && (MEASURED_ENERGY_FUELS as readonly string[]).includes(v)) return v as MeasuredEnergyFuel;
  throw new Error(`${where} fuel ${JSON.stringify(v)} is not one this reads: ${MEASURED_ENERGY_FUELS.join(", ")}.`);
}

export function measuredUnitOf(where: string, v: unknown): MeasuredEnergyUnit {
  if (typeof v === "string" && (UNITS as string[]).includes(v)) return v as MeasuredEnergyUnit;
  throw new Error(`${where} unit ${JSON.stringify(v)} is not one this reads: ${UNITS.join(", ")}.`);
}

/** A source as `{ ref, digest? }`, refusing an empty pointer or a digest in another form. */
export function readReadingSource(where: string, v: unknown): { readonly ref: string; readonly digest?: string } {
  if (typeof v === "string") return { ref: text(`${where} source`, v) };
  if (!isRecord(v)) throw new Error(`${where} source is text or { ref, digest? }.`);
  unknownKeys(`${where} source`, v, SOURCE_KEYS);
  const ref = text(`${where} source ref`, v.ref);
  if (v.digest === undefined) return { ref };
  if (typeof v.digest !== "string" || !DIGEST.test(v.digest)) {
    throw new Error(`${where} source digest must be sha384:<96 hex>, sha512:<128 hex> or sha256:<64 hex>; md5 and sha1 are not accepted.`);
  }
  return { ref, digest: v.digest };
}

export interface ReadSeries {
  readonly label: string;
  readonly element?: string;
  readonly fuel: MeasuredEnergyFuel;
  readonly unit: MeasuredEnergyUnit;
  readonly scope: string;
  readonly source?: { readonly ref: string; readonly digest?: string };
  readonly systemIds?: readonly string[];
  readonly months: ReadonlyMap<number, { readonly raw: unknown; readonly source?: { readonly ref: string; readonly digest?: string } }>;
  readonly year?: number;
}

/** Shared input validation for a meter read, stored record, and meter placed on a live sheet. */
export function readMeasuredSeries(v: unknown, where: string): ReadSeries {
  if (!isRecord(v)) throw new Error(`${where} is { meter, fuel, unit, months, scope?, source?, systemIds? }.`);
  unknownKeys(where, v, SERIES_KEYS);
  let label: string;
  let element: string | undefined;
  if (typeof v.meter === "string") label = text(`${where} meter`, v.meter);
  else if (isRecord(v.meter)) {
    unknownKeys(`${where} meter`, v.meter, new Set(["element"]));
    element = text(`${where} meter element`, v.meter.element);
    label = element;
  } else throw new Error(`${where} meter is a label or { element } naming a meter in the model.`);
  const fuel = measuredFuelOf(where, v.fuel);
  const unit = measuredUnitOf(where, v.unit);
  const scope = v.scope === undefined ? DEFAULT_SCOPE : text(`${where} scope`, v.scope);
  const source = v.source === undefined ? undefined : readReadingSource(where, v.source);
  let systemIds: string[] | undefined;
  if (v.systemIds !== undefined) {
    if (!Array.isArray(v.systemIds)) throw new Error(`${where} systemIds must be a list of mep_system IDs.`);
    if (v.systemIds.length > 32) throw new Error(`${where} systemIds lists at most 32 mep_system IDs.`);
    const seen = new Set<string>();
    systemIds = [];
    for (let i = 0; i < v.systemIds.length; i += 1) {
      const sid = text(`${where} systemIds[${i}]`, v.systemIds[i]);
      if (seen.has(sid)) throw new Error(`${where} systemIds lists "${sid}" twice.`);
      seen.add(sid);
      systemIds.push(sid);
    }
  }
  if (!isRecord(v.months)) throw new Error(`${where} months is an object of "YYYY-MM" readings. Give {} for a meter with none.`);
  let year: number | undefined;
  const months = new Map<number, { raw: unknown; source?: { readonly ref: string; readonly digest?: string } }>();
  for (const key of Object.keys(v.months)) {
    const m = MONTH_KEY.exec(key);
    if (!m) throw new Error(`${where} month "${key}" is not a calendar month; write it as YYYY-MM, such as 2026-01.`);
    const y = Number(m[1]);
    if (year !== undefined && y !== year) throw new Error(`${where} has months in ${year} and ${y}. Compare one calendar year at a time.`);
    year = y;
    const reading = v.months[key];
    if (isRecord(reading)) {
      unknownKeys(`${where} month ${key}`, reading, READING_KEYS);
      const own = reading.source === undefined ? undefined : readReadingSource(`${where} month ${key}`, reading.source);
      months.set(Number(m[2]) - 1, { raw: reading.value, ...(own ? { source: own } : {}) });
    } else months.set(Number(m[2]) - 1, { raw: reading });
  }
  return {
    label,
    ...(element !== undefined ? { element } : {}),
    fuel,
    unit,
    scope,
    ...(source ? { source } : {}),
    ...(systemIds && systemIds.length > 0 ? { systemIds } : {}),
    months,
    ...(year !== undefined ? { year } : {}),
  };
}

interface ReadRun {
  readonly run: string;
  readonly weatherFile: string;
  readonly weatherYear: number | "typical";
  readonly scope: string;
  readonly fuels: ReadonlyMap<MeasuredEnergyFuel, { readonly unit: MeasuredEnergyUnit; readonly months: readonly unknown[] }>;
}

/** The prediction as given, refusing anything it can't read. */
export function readPredictedRun(v: unknown): ReadRun {
  if (!isRecord(v)) throw new Error(`predicted is { run, weatherFile, weatherYear, fuels, scope? }.`);
  unknownKeys("predicted", v, RUN_KEYS);
  const run = text("predicted run", v.run);
  const weatherFile = text("predicted weatherFile", v.weatherFile);
  const wy = v.weatherYear;
  if (wy !== "typical" && !(typeof wy === "number" && Number.isInteger(wy) && wy >= 1900 && wy <= 2100)) {
    throw new Error(`predicted weatherYear is the weather file's year (1900 to 2100) or "typical" for a typical-year file.`);
  }
  const scope = v.scope === undefined ? DEFAULT_SCOPE : text("predicted scope", v.scope);
  if (!Array.isArray(v.fuels) || v.fuels.length === 0) throw new Error(`predicted fuels lists at least one { fuel, unit, months } with twelve months.`);
  const fuels = new Map<MeasuredEnergyFuel, { unit: MeasuredEnergyUnit; months: readonly unknown[] }>();
  v.fuels.forEach((f: unknown, i: number) => {
    const where = `predicted fuels[${i}]`;
    if (!isRecord(f)) throw new Error(`${where} is { fuel, unit, months }.`);
    unknownKeys(where, f, RUN_FUEL_KEYS);
    const fuel = measuredFuelOf(where, f.fuel);
    if (fuels.has(fuel)) throw new Error(`predicted gives ${fuel} twice. Give one series per fuel.`);
    if (!Array.isArray(f.months) || f.months.length !== 12) throw new Error(`${where} months is twelve values, January to December (null where the run reported none).`);
    fuels.set(fuel, { unit: measuredUnitOf(where, f.unit), months: f.months });
  });
  return { run, weatherFile, weatherYear: wy as number | "typical", scope, fuels };
}

interface ParsedFuelNorm {
  readonly mode: WeatherNormalizationMode;
  readonly baseloadFraction: number;
  readonly heatingFraction: number;
  readonly coolingFraction: number;
  readonly formula: string;
}

export interface ParsedWeatherNormalization {
  readonly baseTemp: { readonly value: number; readonly unit: DegreeDayUnit };
  readonly source: string;
  readonly target: WeatherNormalizationTarget;
  readonly predictedHdd?: readonly (number | null)[];
  readonly actualHdd?: readonly (number | null)[];
  readonly predictedCdd?: readonly (number | null)[];
  readonly actualCdd?: readonly (number | null)[];
  readonly fuels: ReadonlyMap<MeasuredEnergyFuel, ParsedFuelNorm>;
}

function readDegreeDayArray(where: string, v: unknown): readonly (number | null)[] {
  if (!Array.isArray(v) || v.length !== 12) {
    throw new Error(`${where} must be an array of 12 monthly values (January to December), each a non-negative finite number or null.`);
  }
  return v.map((entry, idx) => {
    if (entry === null) return null;
    if (typeof entry !== "number" || !Number.isFinite(entry) || entry < 0) {
      throw new Error(`${where}[${idx}] (${MONTH_NAMES[idx]}) must be a non-negative finite number or null; got ${JSON.stringify(entry)}.`);
    }
    return entry;
  });
}

function fraction(where: string, v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1) {
    throw new Error(`${where} must be a finite number between 0 and 1.`);
  }
  return v;
}

function formatFormula(target: WeatherNormalizationTarget, b: number, h: number, c: number): string {
  const lhs = target === "predicted_weather" ? "normalizedMeasured" : "normalizedPredicted";
  const baseVar = target === "predicted_weather" ? "measured" : "predicted";
  const hRatio = target === "predicted_weather" ? "(predictedHdd / actualHdd)" : "(actualHdd / predictedHdd)";
  const cRatio = target === "predicted_weather" ? "(predictedCdd / actualCdd)" : "(actualCdd / predictedCdd)";
  const terms: string[] = [];
  if (b > 0) terms.push(b.toFixed(2));
  if (h > 0) terms.push(`${h.toFixed(2)} * ${hRatio}`);
  if (c > 0) terms.push(`${c.toFixed(2)} * ${cRatio}`);
  return `${lhs} = ${baseVar} * (${terms.join(" + ")})`;
}

/** Validates caller-supplied opt-in degree-day weather normalization inputs. Never guesses weather data. */
export function readWeatherNormalization(v: unknown): ParsedWeatherNormalization {
  if (!isRecord(v)) throw new Error("weatherNormalization must be an object { baseTemp, source, fuels, target?, predictedHdd?, actualHdd?, predictedCdd?, actualCdd? }.");
  unknownKeys("weatherNormalization", v, WN_KEYS);
  if (!isRecord(v.baseTemp)) throw new Error('weatherNormalization baseTemp is { value, unit: "degF_day" | "degC_day" }.');
  unknownKeys("weatherNormalization baseTemp", v.baseTemp, WN_BASE_TEMP_KEYS);
  const btUnit = v.baseTemp.unit;
  if (btUnit !== "degF_day" && btUnit !== "degC_day") {
    throw new Error('weatherNormalization baseTemp unit must be "degF_day" or "degC_day".');
  }
  const btVal = v.baseTemp.value;
  const btMin = btUnit === "degF_day" ? -40 : -40;
  const btMax = btUnit === "degF_day" ? 120 : 50;
  if (typeof btVal !== "number" || !Number.isFinite(btVal) || btVal < btMin || btVal > btMax) {
    throw new Error(`weatherNormalization baseTemp value must be a finite number between ${btMin} and ${btMax} for ${btUnit}.`);
  }
  const source = text("weatherNormalization source", v.source);
  const target: WeatherNormalizationTarget =
    v.target === undefined
      ? "predicted_weather"
      : v.target === "predicted_weather" || v.target === "actual_weather"
        ? v.target
        : (() => {
            throw new Error('weatherNormalization target must be "predicted_weather" or "actual_weather".');
          })();

  if (!isRecord(v.fuels) || Object.keys(v.fuels).filter((k) => v.fuels && (v.fuels as Record<string, unknown>)[k] !== undefined).length === 0) {
    throw new Error("weatherNormalization fuels must configure at least one fuel with its mode and fractions.");
  }
  const fuels = new Map<MeasuredEnergyFuel, ParsedFuelNorm>();
  let needsHdd = false;
  let needsCdd = false;

  for (const [rawFuel, rawCfg] of Object.entries(v.fuels)) {
    if (rawCfg === undefined) continue;
    const fuel = measuredFuelOf(`weatherNormalization fuels`, rawFuel);
    const where = `weatherNormalization fuels.${fuel}`;
    if (!isRecord(rawCfg)) throw new Error(`${where} must be { mode, baseloadFraction?, heatingFraction?, coolingFraction? }.`);
    unknownKeys(where, rawCfg, WN_FUEL_KEYS);
    const mode = rawCfg.mode;
    if (mode !== "heating" && mode !== "cooling" && mode !== "heating_and_cooling") {
      throw new Error(`${where} mode must be "heating", "cooling", or "heating_and_cooling".`);
    }
    let b: number;
    let h: number;
    let c: number;
    if (mode === "heating") {
      if (rawCfg.coolingFraction !== undefined && fraction(`${where} coolingFraction`, rawCfg.coolingFraction) > 0) {
        throw new Error(`${where} has mode "heating" and cannot set a positive coolingFraction; use mode "heating_and_cooling".`);
      }
      c = 0;
      if (rawCfg.baseloadFraction === undefined && rawCfg.heatingFraction === undefined) {
        b = 0;
        h = 1;
      } else if (rawCfg.baseloadFraction !== undefined && rawCfg.heatingFraction === undefined) {
        b = fraction(`${where} baseloadFraction`, rawCfg.baseloadFraction);
        h = round(1 - b, 6);
      } else if (rawCfg.baseloadFraction === undefined && rawCfg.heatingFraction !== undefined) {
        h = fraction(`${where} heatingFraction`, rawCfg.heatingFraction);
        b = round(1 - h, 6);
      } else {
        b = fraction(`${where} baseloadFraction`, rawCfg.baseloadFraction);
        h = fraction(`${where} heatingFraction`, rawCfg.heatingFraction);
      }
      if (h <= 0) throw new Error(`${where} heatingFraction must be greater than 0 for mode "heating".`);
    } else if (mode === "cooling") {
      if (rawCfg.heatingFraction !== undefined && fraction(`${where} heatingFraction`, rawCfg.heatingFraction) > 0) {
        throw new Error(`${where} has mode "cooling" and cannot set a positive heatingFraction; use mode "heating_and_cooling".`);
      }
      h = 0;
      if (rawCfg.baseloadFraction === undefined && rawCfg.coolingFraction === undefined) {
        b = 0;
        c = 1;
      } else if (rawCfg.baseloadFraction !== undefined && rawCfg.coolingFraction === undefined) {
        b = fraction(`${where} baseloadFraction`, rawCfg.baseloadFraction);
        c = round(1 - b, 6);
      } else if (rawCfg.baseloadFraction === undefined && rawCfg.coolingFraction !== undefined) {
        c = fraction(`${where} coolingFraction`, rawCfg.coolingFraction);
        b = round(1 - c, 6);
      } else {
        b = fraction(`${where} baseloadFraction`, rawCfg.baseloadFraction);
        c = fraction(`${where} coolingFraction`, rawCfg.coolingFraction);
      }
      if (c <= 0) throw new Error(`${where} coolingFraction must be greater than 0 for mode "cooling".`);
    } else {
      if (rawCfg.heatingFraction === undefined || rawCfg.coolingFraction === undefined) {
        throw new Error(`${where} with mode "heating_and_cooling" requires explicit heatingFraction and coolingFraction.`);
      }
      h = fraction(`${where} heatingFraction`, rawCfg.heatingFraction);
      c = fraction(`${where} coolingFraction`, rawCfg.coolingFraction);
      if (h <= 0 || c <= 0) throw new Error(`${where} with mode "heating_and_cooling" requires positive heatingFraction and coolingFraction.`);
      if (rawCfg.baseloadFraction !== undefined) {
        b = fraction(`${where} baseloadFraction`, rawCfg.baseloadFraction);
      } else {
        b = round(1 - h - c, 6);
        if (b < -1e-6) throw new Error(`${where} heatingFraction (${h}) + coolingFraction (${c}) exceeds 1.`);
        if (b < 0) b = 0;
      }
    }
    const sum = b + h + c;
    if (Math.abs(sum - 1) > 1e-6) {
      throw new Error(`${where} fractions must sum to 1 (got baseload ${b} + heating ${h} + cooling ${c} = ${round(sum, 6)}).`);
    }
    if (h > 0) needsHdd = true;
    if (c > 0) needsCdd = true;
    fuels.set(fuel, { mode, baseloadFraction: round(b, 6), heatingFraction: round(h, 6), coolingFraction: round(c, 6), formula: formatFormula(target, b, h, c) });
  }

  const predictedHdd = v.predictedHdd === undefined ? undefined : readDegreeDayArray("weatherNormalization predictedHdd", v.predictedHdd);
  const actualHdd = v.actualHdd === undefined ? undefined : readDegreeDayArray("weatherNormalization actualHdd", v.actualHdd);
  const predictedCdd = v.predictedCdd === undefined ? undefined : readDegreeDayArray("weatherNormalization predictedCdd", v.predictedCdd);
  const actualCdd = v.actualCdd === undefined ? undefined : readDegreeDayArray("weatherNormalization actualCdd", v.actualCdd);

  if (needsHdd) {
    if (!predictedHdd || !actualHdd) {
      throw new Error("weatherNormalization requires both predictedHdd and actualHdd (12 monthly values each) when any fuel uses heating degree days.");
    }
    const denomArr = target === "predicted_weather" ? actualHdd : predictedHdd;
    const denomName = target === "predicted_weather" ? "actualHdd" : "predictedHdd";
    const denomSum = denomArr.reduce<number>((acc, x) => acc + (x ?? 0), 0);
    if (denomSum <= 0) {
      throw new Error(`weatherNormalization ${denomName} sums to 0 across all 12 months (zero denominator). Supply valid non-zero heating degree days.`);
    }
  }
  if (needsCdd) {
    if (!predictedCdd || !actualCdd) {
      throw new Error("weatherNormalization requires both predictedCdd and actualCdd (12 monthly values each) when any fuel uses cooling degree days.");
    }
    const denomArr = target === "predicted_weather" ? actualCdd : predictedCdd;
    const denomName = target === "predicted_weather" ? "actualCdd" : "predictedCdd";
    const denomSum = denomArr.reduce<number>((acc, x) => acc + (x ?? 0), 0);
    if (denomSum <= 0) {
      throw new Error(`weatherNormalization ${denomName} sums to 0 across all 12 months (zero denominator). Supply valid non-zero cooling degree days.`);
    }
  }

  return {
    baseTemp: { value: btVal, unit: btUnit },
    source,
    target,
    ...(predictedHdd ? { predictedHdd } : {}),
    ...(actualHdd ? { actualHdd } : {}),
    ...(predictedCdd ? { predictedCdd } : {}),
    ...(actualCdd ? { actualCdd } : {}),
    fuels,
  };
}

function usable(raw: unknown): { readonly value: number } | { readonly why: string } {
  if (raw === null) return { why: "no reading (null)" };
  if (raw === undefined) return { why: "no reading" };
  if (typeof raw !== "number") return { why: `not a number (${JSON.stringify(raw)})` };
  if (!Number.isFinite(raw)) return { why: "not a finite number" };
  if (raw < 0) return { why: `negative reading (${raw}), such as net export or a correction; not compared` };
  return { value: raw };
}

const monthKey = (year: number, m: number) => `${year}-${String(m + 1).padStart(2, "0")}`;

function computeMonthWeatherFactor(
  wn: ParsedWeatherNormalization,
  fuel: MeasuredEnergyFuel,
  cfg: ParsedFuelNorm,
  monthIndex: number,
  key: string,
): {
  readonly predictedHdd: number | null;
  readonly actualHdd: number | null;
  readonly predictedCdd: number | null;
  readonly actualCdd: number | null;
  readonly hddRatio: number | null;
  readonly cddRatio: number | null;
  readonly factor: number | null;
  readonly note?: string;
} {
  const predHdd = wn.predictedHdd?.[monthIndex] ?? null;
  const actHdd = wn.actualHdd?.[monthIndex] ?? null;
  const predCdd = wn.predictedCdd?.[monthIndex] ?? null;
  const actCdd = wn.actualCdd?.[monthIndex] ?? null;

  let hddRatio: number | null = null;
  let cddRatio: number | null = null;
  let missing = false;
  const notes: string[] = [];

  if (cfg.heatingFraction > 0) {
    const num = wn.target === "predicted_weather" ? predHdd : actHdd;
    const den = wn.target === "predicted_weather" ? actHdd : predHdd;
    const numLabel = wn.target === "predicted_weather" ? "predictedHdd" : "actualHdd";
    const denLabel = wn.target === "predicted_weather" ? "actualHdd" : "predictedHdd";
    if (num === null || den === null) {
      missing = true;
      notes.push(`Missing HDD for ${key}; not normalized.`);
    } else if (den === 0 && num > 0) {
      throw new Error(`Cannot weather-normalize ${fuel} in ${key}: ${denLabel} is 0 while ${numLabel} is ${num} (zero denominator).`);
    } else if (den === 0 && num === 0) {
      hddRatio = null;
      notes.push("0 HDD in both years; heating component left unadjusted (1.0).");
    } else {
      hddRatio = num / den;
    }
  }

  if (cfg.coolingFraction > 0) {
    const num = wn.target === "predicted_weather" ? predCdd : actCdd;
    const den = wn.target === "predicted_weather" ? actCdd : predCdd;
    const numLabel = wn.target === "predicted_weather" ? "predictedCdd" : "actualCdd";
    const denLabel = wn.target === "predicted_weather" ? "actualCdd" : "predictedCdd";
    if (num === null || den === null) {
      missing = true;
      notes.push(`Missing CDD for ${key}; not normalized.`);
    } else if (den === 0 && num > 0) {
      throw new Error(`Cannot weather-normalize ${fuel} in ${key}: ${denLabel} is 0 while ${numLabel} is ${num} (zero denominator).`);
    } else if (den === 0 && num === 0) {
      cddRatio = null;
      notes.push("0 CDD in both years; cooling component left unadjusted (1.0).");
    } else {
      cddRatio = num / den;
    }
  }

  const factor = missing ? null : cfg.baseloadFraction + cfg.heatingFraction * (hddRatio ?? 1) + cfg.coolingFraction * (cddRatio ?? 1);
  return {
    predictedHdd: predHdd,
    actualHdd: actHdd,
    predictedCdd: predCdd,
    actualCdd: actCdd,
    hddRatio: hddRatio === null ? null : round(hddRatio, 4),
    cddRatio: cddRatio === null ? null : round(cddRatio, 4),
    factor: factor === null ? null : round(factor, 4),
    ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
  };
}

/** Lines a prediction up against measured series, per fuel and month. Throws on input it can't read. */
export function compareMeasuredEnergy(
  input: MeasuredEnergyInput,
  options: {
    readonly meterElement?: MeterElementLookup;
    readonly meterSystems?: MeterSystemLookup;
    readonly from?: "supplied" | "model_estimate";
    readonly notes?: readonly string[];
    readonly records?: readonly MeasuredEnergyRecordRef[];
    readonly seriesRecordMeta?: readonly ({ readonly recordId: string; readonly recordVersion: number } | undefined)[];
  } = {},
): MeasuredEnergyComparison {
  if (!isRecord(input)) throw new Error("Give { predicted, measured }.");
  const run = readPredictedRun(input.predicted);
  if (input.measured === undefined) throw new Error("measured is required: a list of meter series, each with its months.");
  if (!Array.isArray(input.measured)) throw new Error("measured is a list of meter series.");
  if (input.measured.length === 0) throw new Error("measured is empty: give at least one meter series to compare.");
  const wn = input.weatherNormalization === undefined ? null : readWeatherNormalization(input.weatherNormalization);

  const series = input.measured.map((s: unknown, i: number) => readMeasuredSeries(s, `measured[${i}]`));
  const years = [...new Set(series.flatMap((s) => (s.year === undefined ? [] : [s.year])))];
  if (years.length === 0) throw new Error("No measured month is given. Give each reading under its month, such as \"2026-01\".");
  if (years.length > 1) throw new Error(`The measured series cover ${years.sort().join(" and ")}. Compare one calendar year at a time.`);
  const measuredYear = years[0] as number;

  const missingSystemNotes: string[] = [];
  const meters: MeasuredEnergyMeter[] = series.map((s, idx) => {
    const recMeta = options.seriesRecordMeta?.[idx];
    const found = s.element === undefined ? null : (options.meterElement?.(s.element) ?? null);
    const resolvedElId = found ? found.id : undefined;
    const sysInfo = options.meterSystems?.(resolvedElId, s.systemIds) ?? { systems: [], missingSystemIds: s.systemIds ? [...s.systemIds] : [], reads: [] };
    for (const missingSys of sysInfo.missingSystemIds) {
      missingSystemNotes.push(`Meter "${found ? found.label : s.label}" references mep_system "${missingSys}", which is not in the model.`);
    }
    const systemLinkStatus: "linked" | "shared" | "unlinked" =
      sysInfo.systems.length === 1 ? "linked" : sysInfo.systems.length > 1 ? "shared" : "unlinked";
    const base: MeasuredEnergyMeter = {
      label: found ? found.label : s.label,
      fuel: s.fuel,
      unit: s.unit,
      scope: s.scope,
      ...(s.element !== undefined
        ? { element: found ? { id: found.id, label: found.label } : { id: s.element, missing: true as const } }
        : {}),
      systemLinkStatus,
      systems: sysInfo.systems,
      ...(recMeta ? { recordId: recMeta.recordId, recordVersion: recMeta.recordVersion } : {}),
    };
    return base;
  });

  const notes: string[] = [...(options.notes ?? [])];
  for (const m of meters) {
    if (m.element && "missing" in m.element) notes.push(`The model has no meter element "${m.element.id}". Its readings are still compared under that name.`);
  }
  for (const n of missingSystemNotes) notes.push(n);

  const months: MeasuredEnergyMonth[] = [];
  const skipped: MeasuredEnergySkipped[] = [];
  const annual: MeasuredEnergyAnnual[] = [];
  const withheld: MeasuredEnergyWithheld[] = [];
  const wnMonths: WeatherNormalizedMonth[] = [];
  const wnAnnual: WeatherNormalizedAnnual[] = [];
  const wnNotNormalized: { readonly fuel: MeasuredEnergyFuel; readonly reason: string }[] = [];

  const fuels = [...new Set(series.map((s) => s.fuel))].sort((a, b) => MEASURED_ENERGY_FUELS.indexOf(a) - MEASURED_ENERGY_FUELS.indexOf(b));
  for (const fuel of fuels) {
    const idx = series.flatMap((s, i) => (s.fuel === fuel ? [i] : []));
    const predicted = run.fuels.get(fuel);
    if (!predicted) {
      withheld.push({ fuel, reason: `The prediction "${run.run}" has no ${fuel} series, so ${idx.map((i) => meters[i]?.label).join(", ")} can't be compared.` });
      continue;
    }
    const outOfScope = idx.filter((i) => !sameScope(series[i]?.scope ?? DEFAULT_SCOPE, run.scope));
    if (outOfScope.length > 0) {
      withheld.push({
        fuel,
        reason: `${outOfScope.map((i) => `${meters[i]?.label} measures "${series[i]?.scope}"`).join("; ")}, but the prediction covers "${run.scope}". Compare like with like.`,
      });
      continue;
    }
    let p = 0;
    let me = 0;
    let n = 0;
    const wnCfg = wn?.fuels.get(fuel) ?? null;
    if (wn && !wnCfg) {
      wnNotNormalized.push({ fuel, reason: `No weather normalization split configured for ${fuel}.` });
    }
    let wnRawP = 0;
    let wnRawM = 0;
    let wnNormP = 0;
    let wnNormM = 0;
    let wnN = 0;

    for (let m = 0; m < 12; m += 1) {
      const key = monthKey(measuredYear, m);
      const pv = usable(predicted.months[m]);
      if ("why" in pv) {
        skipped.push({ month: key, fuel, reason: `the prediction has no usable value for ${MONTH_NAMES[m]} (${pv.why.replace(/^no reading/, "none")})` });
        continue;
      }
      let measured = 0;
      const sources: MeasuredEnergySource[] = [];
      // An ID and a mark may name one meter. Require one sourced reading
      // per physical meter, allowing a new bill series to start mid-year.
      const credited = new Set<string>();
      const reasons = new Map<string, MeasuredEnergySkipped>();
      for (const i of idx) {
        const s = series[i] as ReadSeries;
        const label = meters[i]?.label ?? s.label;
        const element = meters[i]?.element;
        const identity = element ? `element:${element.id}` : `label:${label}`;
        const reading = s.months.get(m);
        const mv = usable(reading?.raw);
        if ("why" in mv) {
          reasons.set(identity, { month: key, fuel, meter: label, reason: mv.why });
          continue;
        }
        const source = reading?.source ?? s.source;
        if (!source) {
          reasons.set(identity, { month: key, fuel, meter: label, reason: "no source for the reading" });
          continue;
        }
        if (credited.has(identity)) {
          throw new Error(`Duplicate reading for meter "${label}" (${fuel}, ${key}). Give one sourced reading for each meter per month.`);
        }
        credited.add(identity);
        measured += mv.value * MEASURED_ENERGY_UNIT_KWH[s.unit];
        sources.push({ meter: label, ref: source.ref, ...(source.digest ? { digest: source.digest } : {}) });
      }
      for (const identity of credited) reasons.delete(identity);
      if (reasons.size > 0) {
        skipped.push(...reasons.values());
        continue;
      }
      const predictedKwh = pv.value * MEASURED_ENERGY_UNIT_KWH[predicted.unit];
      const differenceKwh = measured - predictedKwh;
      months.push({
        month: key,
        fuel,
        predictedKwh: round(predictedKwh, 2),
        measuredKwh: round(measured, 2),
        differenceKwh: round(differenceKwh, 2),
        percent: predictedKwh > 0 ? round((differenceKwh / predictedKwh) * 100, 1) : null,
        sources,
      });
      p += predictedKwh;
      me += measured;
      n += 1;

      if (wn && wnCfg) {
        const wf = computeMonthWeatherFactor(wn, fuel, wnCfg, m, key);
        if (wf.factor === null) {
          wnMonths.push({
            month: key,
            fuel,
            rawPredictedKwh: round(predictedKwh, 2),
            rawMeasuredKwh: round(measured, 2),
            predictedHdd: wf.predictedHdd,
            actualHdd: wf.actualHdd,
            predictedCdd: wf.predictedCdd,
            actualCdd: wf.actualCdd,
            hddRatio: wf.hddRatio,
            cddRatio: wf.cddRatio,
            factor: null,
            normalizedPredictedKwh: null,
            normalizedMeasuredKwh: null,
            normalizedDifferenceKwh: null,
            normalizedPercent: null,
            ...(wf.note ? { note: wf.note } : {}),
          });
        } else {
          const exactFactor =
            wnCfg.baseloadFraction +
            wnCfg.heatingFraction * (wf.hddRatio !== null && wn.actualHdd && wn.predictedHdd ? (wn.target === "predicted_weather" ? (wn.predictedHdd[m] as number) / (wn.actualHdd[m] as number) : (wn.actualHdd[m] as number) / (wn.predictedHdd[m] as number)) : 1) +
            wnCfg.coolingFraction * (wf.cddRatio !== null && wn.actualCdd && wn.predictedCdd ? (wn.target === "predicted_weather" ? (wn.predictedCdd[m] as number) / (wn.actualCdd[m] as number) : (wn.actualCdd[m] as number) / (wn.predictedCdd[m] as number)) : 1);
          const normPred = wn.target === "predicted_weather" ? predictedKwh : predictedKwh * exactFactor;
          const normMeas = wn.target === "predicted_weather" ? measured * exactFactor : measured;
          const normDiff = normMeas - normPred;
          wnMonths.push({
            month: key,
            fuel,
            rawPredictedKwh: round(predictedKwh, 2),
            rawMeasuredKwh: round(measured, 2),
            predictedHdd: wf.predictedHdd,
            actualHdd: wf.actualHdd,
            predictedCdd: wf.predictedCdd,
            actualCdd: wf.actualCdd,
            hddRatio: wf.hddRatio,
            cddRatio: wf.cddRatio,
            factor: wf.factor,
            normalizedPredictedKwh: round(normPred, 2),
            normalizedMeasuredKwh: round(normMeas, 2),
            normalizedDifferenceKwh: round(normDiff, 2),
            normalizedPercent: normPred > 0 ? round((normDiff / normPred) * 100, 1) : null,
            ...(wf.note ? { note: wf.note } : {}),
          });
          wnRawP += predictedKwh;
          wnRawM += measured;
          wnNormP += normPred;
          wnNormM += normMeas;
          wnN += 1;
        }
      }
    }
    annual.push({
      fuel,
      predictedKwh: round(p, 2),
      measuredKwh: round(me, 2),
      differenceKwh: round(me - p, 2),
      percent: n > 0 && p > 0 ? round(((me - p) / p) * 100, 1) : null,
      monthsCompared: n,
      fullYear: n === 12,
    });
    if (wn && wnCfg) {
      wnAnnual.push({
        fuel,
        mode: wnCfg.mode,
        baseloadFraction: wnCfg.baseloadFraction,
        heatingFraction: wnCfg.heatingFraction,
        coolingFraction: wnCfg.coolingFraction,
        formula: wnCfg.formula,
        rawPredictedKwh: round(wnRawP, 2),
        rawMeasuredKwh: round(wnRawM, 2),
        normalizedPredictedKwh: round(wnNormP, 2),
        normalizedMeasuredKwh: round(wnNormM, 2),
        normalizedDifferenceKwh: round(wnNormM - wnNormP, 2),
        normalizedPercent: wnN > 0 && wnNormP > 0 ? round(((wnNormM - wnNormP) / wnNormP) * 100, 1) : null,
        monthsNormalized: wnN,
        fullYear: wnN === 12,
      });
    }
  }

  // Per-meter and per-mep_system breakdowns across all meters (including sub-meters withheld from whole-building totals).
  const meterBuckets = new Map<
    string,
    {
      readonly meter: MeasuredEnergyMeter;
      readonly seriesIndices: number[];
    }
  >();
  for (let i = 0; i < series.length; i += 1) {
    const m = meters[i] as MeasuredEnergyMeter;
    const identity = `${m.element ? `element:${m.element.id}` : `label:${m.label}`}::${m.fuel}`;
    const existing = meterBuckets.get(identity);
    if (existing) existing.seriesIndices.push(i);
    else meterBuckets.set(identity, { meter: m, seriesIndices: [i] });
  }

  const byMeter: MeasuredEnergyMeterBreakdown[] = [];
  const systemBuckets = new Map<
    string,
    {
      readonly system: MeasuredEnergySystemBreakdown["system"];
      readonly fuel: MeasuredEnergyFuel;
      readonly meterLabels: Set<string>;
      readonly monthly: Map<number, { measuredKwh: number; normKwh: number | null; meters: Set<string> }>;
    }
  >();
  const sharedMeters: MeasuredEnergySharedMeter[] = [];
  const unlinkedMeters: MeasuredEnergyUnlinkedMeter[] = [];

  for (const { meter, seriesIndices } of meterBuckets.values()) {
    const wnCfg = wn && wn.target === "predicted_weather" ? (wn.fuels.get(meter.fuel) ?? null) : null;
    const monthly: MeasuredEnergyMeterMonthBreakdown[] = [];
    const missingMonths: string[] = [];
    let totalKwh = 0;
    let totalNormKwh = 0;
    let normCount = 0;

    for (let mIdx = 0; mIdx < 12; mIdx += 1) {
      const key = monthKey(measuredYear, mIdx);
      let monthKwh: number | null = null;
      const monthSources: MeasuredEnergySource[] = [];
      for (const i of seriesIndices) {
        const s = series[i] as ReadSeries;
        const reading = s.months.get(mIdx);
        const mv = usable(reading?.raw);
        if ("why" in mv) continue;
        const src = reading?.source ?? s.source;
        if (!src) continue;
        if (monthKwh !== null) {
          throw new Error(`Duplicate reading for meter "${meter.label}" (${meter.fuel}, ${key}). Give one sourced reading for each meter per month.`);
        }
        monthKwh = mv.value * MEASURED_ENERGY_UNIT_KWH[s.unit];
        monthSources.push({ meter: meter.label, ref: src.ref, ...(src.digest ? { digest: src.digest } : {}) });
      }
      if (monthKwh === null) {
        missingMonths.push(key);
        continue;
      }
      totalKwh += monthKwh;
      let normVal: number | null | undefined;
      if (wn && wnCfg) {
        const wf = computeMonthWeatherFactor(wn, meter.fuel, wnCfg, mIdx, key);
        if (wf.factor !== null) {
          const exactFactor =
            wnCfg.baseloadFraction +
            wnCfg.heatingFraction * (wf.hddRatio !== null && wn.actualHdd && wn.predictedHdd ? (wn.predictedHdd[mIdx] as number) / (wn.actualHdd[mIdx] as number) : 1) +
            wnCfg.coolingFraction * (wf.cddRatio !== null && wn.actualCdd && wn.predictedCdd ? (wn.predictedCdd[mIdx] as number) / (wn.actualCdd[mIdx] as number) : 1);
          const nKwh = monthKwh * exactFactor;
          // Keep full precision when adding readings into a shared system.
          normVal = nKwh;
          totalNormKwh += nKwh;
          normCount += 1;
        } else {
          normVal = null;
        }
      }
      monthly.push({
        month: key,
        measuredKwh: round(monthKwh, 2),
        ...(wn && wnCfg ? { normalizedMeasuredKwh: normVal == null ? null : round(normVal, 2) } : {}),
        sources: monthSources,
      });

      if (meter.systemLinkStatus === "linked" && meter.systems[0]) {
        const sys = meter.systems[0];
        const sysKey = `${sys.id}::${meter.fuel}`;
        let bucket = systemBuckets.get(sysKey);
        if (!bucket) {
          bucket = {
            system: { id: sys.id, name: sys.name, systemKind: sys.systemKind, domain: sys.domain },
            fuel: meter.fuel,
            meterLabels: new Set<string>(),
            monthly: new Map(),
          };
          systemBuckets.set(sysKey, bucket);
        }
        bucket.meterLabels.add(meter.label);
        const at = bucket.monthly.get(mIdx) ?? { measuredKwh: 0, normKwh: wn && wnCfg ? 0 : null, meters: new Set<string>() };
        at.measuredKwh += monthKwh;
        if (wn && wnCfg) {
          if (normVal === null || normVal === undefined || at.normKwh === null) at.normKwh = null;
          else at.normKwh += normVal;
        }
        at.meters.add(meter.label);
        bucket.monthly.set(mIdx, at);
      }
    }

    const roundedTotal = round(totalKwh, 2);
    byMeter.push({
      label: meter.label,
      fuel: meter.fuel,
      unit: meter.unit,
      scope: meter.scope,
      ...(meter.element ? { element: meter.element } : {}),
      systemLinkStatus: meter.systemLinkStatus,
      systems: meter.systems,
      measuredKwh: roundedTotal,
      ...(wn && wnCfg ? adjustedTotal(totalNormKwh, normCount, monthly.length) : {}),
      monthsWithReadings: monthly.length,
      missingMonths,
      monthly,
      ...(meter.recordId ? { recordId: meter.recordId, recordVersion: meter.recordVersion } : {}),
    });

    if (meter.systemLinkStatus === "shared") {
      sharedMeters.push({
        label: meter.label,
        fuel: meter.fuel,
        scope: meter.scope,
        systems: meter.systems,
        measuredKwh: roundedTotal,
        monthsWithReadings: monthly.length,
        reason: `Meter "${meter.label}" links to ${meter.systems.length} mep_system records (${meter.systems.map((s) => `${s.name} [${s.id}]`).join(", ")}); energy is not split across systems without sub-metering.`,
      });
    } else if (meter.systemLinkStatus === "unlinked") {
      const reason = !meter.element
        ? "Label-only meter (not linked to a model element or mep_system)."
        : "missing" in meter.element
          ? `Meter element "${meter.element.id}" is not in the model.`
          : `Meter element "${meter.element.label}" (${meter.element.id}) is not linked to any mep_system.`;
      unlinkedMeters.push({
        label: meter.label,
        fuel: meter.fuel,
        scope: meter.scope,
        measuredKwh: roundedTotal,
        monthsWithReadings: monthly.length,
        reason,
      });
    }
  }

  const bySystem: MeasuredEnergySystemBreakdown[] = [...systemBuckets.values()]
    .sort((a, b) => (a.system.id < b.system.id ? -1 : a.system.id > b.system.id ? 1 : MEASURED_ENERGY_FUELS.indexOf(a.fuel) - MEASURED_ENERGY_FUELS.indexOf(b.fuel)))
    .map((bucket) => {
      const wnCfg = wn && wn.target === "predicted_weather" ? (wn.fuels.get(bucket.fuel) ?? null) : null;
      const sysMonthly: MeasuredEnergySystemMonthBreakdown[] = [];
      const missingMonths: string[] = [];
      let totalKwh = 0;
      let totalNorm = 0;
      let normCount = 0;
      for (let mIdx = 0; mIdx < 12; mIdx += 1) {
        const key = monthKey(measuredYear, mIdx);
        const at = bucket.monthly.get(mIdx);
        if (!at) {
          missingMonths.push(key);
          continue;
        }
        totalKwh += at.measuredKwh;
        if (at.normKwh !== null) {
          totalNorm += at.normKwh;
          normCount += 1;
        }
        sysMonthly.push({
          month: key,
          measuredKwh: round(at.measuredKwh, 2),
          ...(wn && wnCfg ? { normalizedMeasuredKwh: at.normKwh === null ? null : round(at.normKwh, 2) } : {}),
          meters: [...at.meters].sort(),
        });
      }
      return {
        system: bucket.system,
        fuel: bucket.fuel,
        meters: [...bucket.meterLabels].sort(),
        measuredKwh: round(totalKwh, 2),
        ...(wn && wnCfg ? adjustedTotal(totalNorm, normCount, sysMonthly.length) : {}),
        monthsWithReadings: sysMonthly.length,
        missingMonths,
        monthly: sysMonthly,
      };
    });

  const weatherNormalization: MeasuredEnergyWeatherNormalization | null = wn
    ? {
        method: "degree_day_ratio",
        basis: "caller_supplied_degree_days",
        status: "screening_estimate",
        target: wn.target,
        baseTemp: wn.baseTemp,
        source: wn.source,
        months: wnMonths,
        annual: wnAnnual,
        notNormalized: wnNotNormalized,
        assumptions: [
          `Degree-day ratio method (${wn.target === "predicted_weather" ? "measured scaled to prediction weather" : "predicted scaled to actual weather"}) at base temperature ${wn.baseTemp.value} (${wn.baseTemp.unit}) using caller-supplied degree days from "${wn.source}".`,
          "Assumes weather-sensitive fractions scale linearly with monthly HDD/CDD and baseload fractions remain constant across months; does not model solar gain, humidity, wind, or occupancy schedule shifts.",
          "Screening comparison estimate; both raw and weather-normalized values are reported.",
        ],
      }
    : null;

  const weatherMismatch =
    run.weatherYear === "typical"
      ? { reason: `The prediction uses typical-year weather (${run.weatherFile}); the readings are from ${measuredYear}. Differences include that year's weather.` }
      : run.weatherYear !== measuredYear
        ? { reason: `The prediction uses ${run.weatherYear} weather (${run.weatherFile}); the readings are from ${measuredYear}.` }
        : null;
  notes.push("A month without a usable reading is skipped and named, never counted as zero. Totals add only the months compared.");
  if (weatherNormalization) {
    notes.push("Degree-day weather normalization was applied using caller-supplied degree days (screening estimate; both raw and weather-normalized values are reported).");
  } else {
    notes.push("Nothing is adjusted for weather.");
  }
  return {
    predicted: { run: run.run, weatherFile: run.weatherFile, weatherYear: run.weatherYear, scope: run.scope, from: options.from ?? "supplied" },
    measuredYear,
    weatherMismatch,
    weatherNormalization,
    meters,
    months,
    annual,
    skippedMonths: skipped,
    withheld,
    byMeter,
    bySystem,
    sharedMeters,
    unlinkedMeters,
    records: options.records ?? [],
    notes,
  };
}

/** Look up IDs directly. Build a mark index only if needed, once per comparison. */
export function meterLookup(model: Pick<ModelState, "elements">): MeterElementLookup {
  let marks: Map<string, BimElement | null> | undefined;
  return (ref) => {
    let el = Object.prototype.hasOwnProperty.call(model.elements, ref) ? model.elements[ref as ElementId] : undefined;
    if (!el) {
      if (!marks) {
        marks = new Map<string, BimElement | null>();
        for (const entry of readonlyElementValues(model.elements)) {
          if (entry.kind === "sheet" || entry.kind === "drawing_item") continue;
          const mark: unknown = Reflect.get(entry, "mark");
          if (typeof mark === "string" && mark.trim()) marks.set(mark, marks.has(mark) ? null : entry);
        }
      }
      const found = marks.get(ref);
      if (found === null) throw new Error(`Meter mark "${ref}" matches multiple elements. Give the meter's element ID.`);
      el = found;
    }
    if (!el || el.kind === "sheet" || el.kind === "drawing_item" || !isLiveElement(el)) return null;
    const mark: unknown = Reflect.get(el, "mark");
    const name: unknown = Reflect.get(el, "name");
    const label = typeof mark === "string" && mark.trim() ? mark : typeof name === "string" && name.trim() ? name : el.id;
    return { id: el.id, label };
  };
}

/** Resolves all live `mep_system` records linked to a meter element (via routed links, connections, parameter values, or explicit series systemIds). */
export function resolveMeterSystems(
  model: Pick<ModelState, "elements" | "connections">,
  elementId: string | undefined,
  explicitSystemIds?: readonly string[],
): { readonly systems: readonly MeasuredEnergySystemRef[]; readonly missingSystemIds: readonly string[]; readonly reads: readonly ElementId[] } {
  const byId = new Map<string, MeasuredEnergySystemRef>();
  const missingSystemIds: string[] = [];
  const reads: ElementId[] = [];

  const addSystem = (sysId: string, linkedVia: MeasuredEnergySystemLinkSource): boolean => {
    const sys = model.elements[sysId];
    if (!sys || sys.kind !== "mep_system" || !isLiveElement(sys)) return false;
    reads.push(sys.id);
    if (!byId.has(sys.id)) {
      byId.set(sys.id, {
        id: sys.id,
        name: sys.name,
        systemKind: sys.systemKind,
        domain: sys.domain,
        linkedVia,
      });
    }
    return true;
  };

  if (elementId) {
    const el = model.elements[elementId];
    if (el && isLiveElement(el)) {
      reads.push(el.id);
      if (el.kind === "mep_system") {
        addSystem(el.id, "element");
      } else if (el.kind === "run_segment" || el.kind === "run_fitting") {
        addSystem(el.systemId, "route_link");
      } else if (el.kind === "part") {
        for (const portRef of Object.values(el.links ?? {})) {
          const other = model.elements[portRef.elementId];
          if (other && isLiveElement(other) && (other.kind === "run_segment" || other.kind === "run_fitting")) {
            reads.push(other.id);
            addSystem(other.systemId, "route_link");
          }
        }
        const vals = el.values;
        if (vals) {
          for (const key of SYSTEM_PARAM_KEYS) {
            const raw = vals[key];
            if (typeof raw === "string" && raw.trim()) {
              for (const token of raw.split(/[\s,]+/).filter(Boolean)) {
                addSystem(token, "parameter");
              }
            }
          }
        }
        for (const conn of model.connections) {
          const otherId = conn.a.elementId === el.id ? conn.b.elementId : conn.b.elementId === el.id ? conn.a.elementId : null;
          if (!otherId) continue;
          const other = model.elements[otherId];
          if (!other || !isLiveElement(other)) continue;
          if (other.kind === "mep_system") {
            addSystem(other.id, "connection");
          } else if (other.kind === "run_segment" || other.kind === "run_fitting") {
            reads.push(other.id);
            addSystem(other.systemId, "connection");
          }
        }
      }
    }
  }

  for (const sysId of explicitSystemIds ?? []) {
    if (!addSystem(sysId, "series")) {
      missingSystemIds.push(sysId);
    }
  }

  return {
    systems: [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    missingSystemIds,
    reads: [...new Set(reads)],
  };
}

/** Canonical digest of a measured energy series payload (used for versioned model records). */
export function measuredSeriesDigest(series: MeasuredSeries): string {
  const parsed = readMeasuredSeries(series, "series");
  const months: Record<string, { readonly value: number | null; readonly source?: { readonly ref: string; readonly digest?: string } }> = {};
  for (const [mIdx, entry] of [...parsed.months.entries()].sort((a, b) => a[0] - b[0])) {
    const key = monthKey(parsed.year ?? 0, mIdx);
    const val = entry.raw === null ? null : typeof entry.raw === "number" && Number.isFinite(entry.raw) ? entry.raw : null;
    months[key] = entry.source ? { value: val, source: entry.source } : { value: val };
  }
  return payloadDigest(
    utf8Bytes(
      canonicalJson({
        meter: parsed.element !== undefined ? { element: parsed.element } : parsed.label,
        fuel: parsed.fuel,
        unit: parsed.unit,
        scope: parsed.scope,
        ...(parsed.source ? { source: parsed.source } : {}),
        ...(parsed.systemIds ? { systemIds: [...parsed.systemIds].sort() } : {}),
        months,
      }),
    ),
  );
}

/** Tolerant reader for one stored `mechanical.measured_energy` model record. Unknown fields are preserved; invalid records return null. */
export function readMeasuredEnergyRecord(el: object | undefined): MeasuredEnergyRecord | null {
  if (!el || !isRecord(el)) return null;
  if (el.kind !== MEASURED_ENERGY_RECORD_KIND) return null;
  if (typeof el.id !== "string" || !el.id.trim()) return null;
  const recordVersion = el.recordVersion;
  if (typeof recordVersion !== "number" || !Number.isInteger(recordVersion) || recordVersion < 1) return null;
  const digest = el.digest;
  if (typeof digest !== "string" || !DIGEST.test(digest)) return null;
  const year = el.year;
  if (typeof year !== "number" || !Number.isInteger(year) || year < 1900 || year > 2100) return null;

  let parsedSeries: ReadSeries;
  const rawSeries: Record<string, unknown> = {
    meter: el.meter,
    fuel: el.fuel,
    unit: el.unit,
    months: el.months,
    ...(el.scope !== undefined ? { scope: el.scope } : {}),
    ...(el.source !== undefined ? { source: el.source } : {}),
    ...(el.systemIds !== undefined ? { systemIds: el.systemIds } : {}),
  };
  try {
    parsedSeries = readMeasuredSeries(rawSeries, "record");
  } catch {
    return null;
  }
  if (parsedSeries.year !== year) return null;

  const months: Record<string, MeasuredReading> = {};
  for (const [mIdx, entry] of [...parsedSeries.months.entries()].sort((a, b) => a[0] - b[0])) {
    const key = monthKey(year, mIdx);
    const val = entry.raw;
    if (val !== null && (typeof val !== "number" || !Number.isFinite(val))) return null;
    months[key] = entry.source
      ? { value: val, source: entry.source.digest ? entry.source : entry.source.ref }
      : val;
  }

  const history: MeasuredEnergyRevisionEntry[] = [];
  if (Array.isArray(el.revisionHistory)) {
    for (const h of el.revisionHistory) {
      if (!isRecord(h)) continue;
      if (typeof h.recordVersion !== "number" || typeof h.digest !== "string") continue;
      history.push({
        recordVersion: h.recordVersion,
        digest: h.digest,
        readingsCount: typeof h.readingsCount === "number" ? h.readingsCount : 0,
        missingCount: typeof h.missingCount === "number" ? h.missingCount : 0,
        ...(typeof h.recordedAt === "string" ? { recordedAt: h.recordedAt } : {}),
        ...(typeof h.note === "string" ? { note: h.note } : {}),
      });
    }
  }

  const series: MeasuredSeries = {
    meter: parsedSeries.element !== undefined ? { element: parsedSeries.element } : parsedSeries.label,
    fuel: parsedSeries.fuel,
    unit: parsedSeries.unit,
    scope: parsedSeries.scope,
    ...(parsedSeries.source ? { source: parsedSeries.source.digest ? parsedSeries.source : parsedSeries.source.ref } : {}),
    ...(parsedSeries.systemIds ? { systemIds: parsedSeries.systemIds } : {}),
    months,
  };

  return {
    id: el.id,
    version: typeof el.version === "number" ? el.version : 0,
    recordVersion,
    digest,
    year,
    ...(typeof el.recordedAt === "string" && el.recordedAt.trim() ? { recordedAt: el.recordedAt.trim() } : {}),
    ...(typeof el.note === "string" && el.note.trim() ? { note: el.note.trim() } : {}),
    series,
    revisionHistory: history,
  };
}

/** Reads all live stored `mechanical.measured_energy` records in deterministic ID order. */
export function measuredEnergyRecordsOf(elements: Readonly<Record<string, BimElement>>): readonly MeasuredEnergyRecord[] {
  return recordsOfKinds(elements, [MEASURED_ENERGY_RECORD_KIND])
    .flatMap((el) => {
      if (!isLiveElement(el)) return [];
      const rec = readMeasuredEnergyRecord(el);
      return rec ? [rec] : [];
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Reads one live stored `mechanical.measured_energy` record by ID, or null. */
export function measuredEnergyRecordById(elements: Readonly<Record<string, BimElement>>, id: string): MeasuredEnergyRecord | null {
  const el = Object.prototype.hasOwnProperty.call(elements, id) ? elements[id] : undefined;
  if (!el || !isLiveElement(el)) return null;
  return readMeasuredEnergyRecord(el);
}

/** The model's own analytical annual estimate as a prediction: electricity, and heating and water heating as natural gas. */
export function modelEstimatePrediction(model: ModelState): { readonly run: PredictedRun; readonly notes: readonly string[] } {
  const report = compareScenarios(model, []);
  const split = report.baseline.annualEnergy.monthlyByFuelKwh;
  if (!split) throw new Error("The analytical estimate gave no months by fuel.");
  const station = resolveSiteWeatherStation(model).selection?.station ?? null;
  return {
    run: {
      run: "Analytical annual estimate of the model as it stands",
      weatherFile: station ? `${station.label}, built-in typical year` : "New York degree days (no station matches the site)",
      weatherYear: "typical",
      scope: DEFAULT_SCOPE,
      fuels: [
        { fuel: "electricity", unit: "kWh", months: [...split.electricity] },
        { fuel: "natural_gas", unit: "kWh", months: [...split.fuel] },
      ],
    },
    notes: [
      "Predicted: the model's analytical annual estimate (thermal.compareScenarios), not an EnergyPlus run. It counts heating and water heating as natural gas.",
      ...report.warnings,
    ],
  };
}

/**
 * Measured series against the model: reads inline series and/or stored
 * `mechanical.measured_energy` model records, resolves meter elements and
 * `mep_system` links, and applies optional opt-in degree-day weather
 * normalization. `reads` lists all model elements read.
 */
export function compareMeasuredEnergyInModel(
  model: ModelState,
  input: CompareMeasuredEnergyInModelInput,
): MeasuredEnergyComparison & { readonly reads: readonly ElementId[] } {
  const rawInput: unknown = input;
  if (!isRecord(rawInput)) throw new Error("Give { predicted, measured }.");
  unknownKeys("compareMeasured", rawInput, MODEL_INPUT_KEYS);
  if (input.predicted === undefined) throw new Error(`predicted is required: a run's monthly results, or "model_estimate" for the model's analytical estimate.`);

  const reads: ElementId[] = [];
  const resolve = meterLookup(model);

  const storedMap = new Map<string, MeasuredEnergyRecord>();
  if (input.recordIds !== undefined) {
    if (!Array.isArray(input.recordIds)) throw new Error("recordIds must be a list of stored measured-energy record IDs.");
    for (const rawId of input.recordIds) {
      const rid = text("recordIds entry", rawId);
      const rec = measuredEnergyRecordById(model.elements, rid);
      if (!rec) throw new Error(`No stored measured energy record "${rid}" in the model.`);
      reads.push(rec.id as ElementId);
      storedMap.set(rec.id, rec);
    }
  }
  if (input.includeStored === true) {
    for (const rec of measuredEnergyRecordsOf(model.elements)) {
      reads.push(rec.id as ElementId);
      storedMap.set(rec.id, rec);
    }
  }
  const storedRecords = [...storedMap.values()];

  const inlineSeries: readonly MeasuredSeries[] =
    input.measured === undefined
      ? []
      : Array.isArray(input.measured)
        ? input.measured
        : (() => {
            throw new Error("measured is a list of meter series.");
          })();

  if (storedRecords.length === 0) {
    if (input.measured === undefined) throw new Error("measured is required: a list of meter series, each with its months.");
    if (inlineSeries.length === 0) throw new Error("measured is empty: give at least one meter series to compare.");
  }

  // Track which (meter identity, fuel) + month keys inline series explicitly specify so they override stored records cleanly.
  const meterIdentityOf = (s: MeasuredSeries): string => {
    if (typeof s.meter === "string") return `label:${s.meter.trim()}::${s.fuel}`;
    const found = resolve(s.meter.element);
    return `element:${found ? found.id : s.meter.element.trim()}::${s.fuel}`;
  };

  const inlineMonthOverrides = new Map<string, Set<string>>();
  for (let i = 0; i < inlineSeries.length; i += 1) {
    const raw = inlineSeries[i];
    const parsed = readMeasuredSeries(raw, `measured[${i}]`);
    const idKey = meterIdentityOf(raw as MeasuredSeries);
    let set = inlineMonthOverrides.get(idKey);
    if (!set) {
      set = new Set<string>();
      inlineMonthOverrides.set(idKey, set);
    }
    if (parsed.year !== undefined) {
      for (const mIdx of parsed.months.keys()) set.add(monthKey(parsed.year, mIdx));
    }
  }

  const combinedMeasured: MeasuredSeries[] = [];
  const seriesRecordMeta: ({ readonly recordId: string; readonly recordVersion: number } | undefined)[] = [];
  const recordRefs: MeasuredEnergyRecordRef[] = [];
  const extraNotes: string[] = [];

  for (const rec of storedRecords) {
    const idKey = meterIdentityOf(rec.series);
    const overrides = inlineMonthOverrides.get(idKey);
    const overriddenMonths: string[] = [];
    const filteredMonths: Record<string, MeasuredReading> = {};
    for (const [mKey, val] of Object.entries(rec.series.months)) {
      if (overrides && overrides.has(mKey)) overriddenMonths.push(mKey);
      else filteredMonths[mKey] = val;
    }
    overriddenMonths.sort();
    const meterDisplay = typeof rec.series.meter === "string" ? rec.series.meter : (resolve(rec.series.meter.element)?.label ?? rec.series.meter.element);
    recordRefs.push({
      id: rec.id,
      version: rec.version,
      recordVersion: rec.recordVersion,
      digest: rec.digest,
      meter: meterDisplay,
      fuel: rec.series.fuel,
      year: rec.year,
      ...(overriddenMonths.length > 0 ? { overriddenMonths } : {}),
    });
    if (overriddenMonths.length > 0) {
      extraNotes.push(
        `Inline series overrode stored record "${rec.id}" (v${rec.recordVersion}) for ${overriddenMonths.join(", ")}.`,
      );
    }
    if (Object.keys(filteredMonths).length > 0) {
      combinedMeasured.push({ ...rec.series, months: filteredMonths });
      seriesRecordMeta.push({ recordId: rec.id, recordVersion: rec.recordVersion });
    }
  }

  for (const s of inlineSeries) {
    combinedMeasured.push(s);
    seriesRecordMeta.push(undefined);
  }

  const estimate = input.predicted === "model_estimate" ? modelEstimatePrediction(model) : null;
  const allNotes = [...(estimate ? estimate.notes : []), ...extraNotes];

  const cmp = compareMeasuredEnergy(
    {
      predicted: estimate ? estimate.run : (input.predicted as PredictedRun),
      measured: combinedMeasured,
      ...(input.weatherNormalization !== undefined ? { weatherNormalization: input.weatherNormalization } : {}),
    },
    {
      from: estimate ? "model_estimate" : "supplied",
      ...(allNotes.length > 0 ? { notes: allNotes } : {}),
      records: recordRefs,
      seriesRecordMeta,
      meterElement: (ref) => {
        reads.push(ref as ElementId);
        const found = resolve(ref);
        if (found && found.id !== ref) reads.push(found.id as ElementId);
        return found;
      },
      meterSystems: (elementId, explicitSystemIds) => {
        const res = resolveMeterSystems(model, elementId, explicitSystemIds);
        for (const r of res.reads) reads.push(r);
        return res;
      },
    },
  );
  return { ...cmp, reads: [...new Set(reads)] };
}
