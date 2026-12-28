// SPDX-License-Identifier: Apache-2.0
import { readonlyElementValues, type BimElement, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import { resolveSiteWeatherStation } from "./climate";
import { compareScenarios } from "./epjson/annual-and-scenarios";

/**
 * Measured energy against predicted, month by month (#2297, first slice).
 *
 * A measured series is input, like the on-site power scenario: a meter (a
 * label, or a meter element in the model), a fuel, a unit and calendar months
 * (`YYYY-MM`), each reading with the source it came from (a bill page, an
 * export file and its digest). It is not stored in the model. The read lines
 * it up against a prediction per fuel: predicted, measured, difference and
 * percent for each month, and the totals of the months both sides have.
 *
 * A month with no usable reading is skipped and named with the reason, never
 * read as zero. A fuel whose meters measure something other than what the
 * prediction covers is withheld, with the reason. The report states the
 * prediction's weather and the measured year, and flags a typical-year or
 * other-year prediction compared with an actual year. Nothing is normalised
 * for weather and nothing is written.
 */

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

export interface MeasuredEnergyInput {
  readonly predicted: PredictedRun;
  readonly measured: readonly MeasuredSeries[];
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

export interface MeasuredEnergyMeter {
  readonly label: string;
  readonly fuel: MeasuredEnergyFuel;
  readonly unit: MeasuredEnergyUnit;
  readonly scope: string;
  /** The meter element, when the series names one. `missing` when the model has no such element. */
  readonly element?: { readonly id: string; readonly label: string } | { readonly id: string; readonly missing: true };
}

export interface MeasuredEnergyWithheld {
  readonly fuel: MeasuredEnergyFuel;
  readonly reason: string;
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
  /** Set when the prediction's weather is not the measured year's. Nothing is adjusted for it. */
  readonly weatherMismatch: { readonly reason: string } | null;
  readonly meters: readonly MeasuredEnergyMeter[];
  readonly months: readonly MeasuredEnergyMonth[];
  readonly annual: readonly MeasuredEnergyAnnual[];
  readonly skippedMonths: readonly MeasuredEnergySkipped[];
  readonly withheld: readonly MeasuredEnergyWithheld[];
  readonly notes: readonly string[];
}

/** Looks up a meter element: its label, or null when the model has none. */
export type MeterElementLookup = (ref: string) => { readonly id: string; readonly label: string } | null;

const MONTH_KEY = /^(\d{4})-(0[1-9]|1[0-2])$/;
// The kernel's content digest form (sha256 kept for older files; sha384/sha512 preferred). md5 and sha1 are refused.
const DIGEST = /^(?:sha256:[a-f0-9]{64}|sha384:[a-f0-9]{96}|sha512:[a-f0-9]{128})$/;
const TEXT_MAX = 400;
const SERIES_KEYS = new Set(["meter", "fuel", "unit", "scope", "source", "months"]);
const RUN_KEYS = new Set(["run", "weatherFile", "weatherYear", "scope", "fuels"]);
const RUN_FUEL_KEYS = new Set(["fuel", "unit", "months"]);
const SOURCE_KEYS = new Set(["ref", "digest"]);
const READING_KEYS = new Set(["value", "source"]);
const DEFAULT_SCOPE = "whole building";
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const round = (v: number, digits: number): number => {
  const f = 10 ** digits;
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
};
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

interface ReadSeries {
  readonly label: string;
  readonly element?: string;
  readonly fuel: MeasuredEnergyFuel;
  readonly unit: MeasuredEnergyUnit;
  readonly scope: string;
  readonly source?: { readonly ref: string; readonly digest?: string };
  readonly months: ReadonlyMap<number, { readonly raw: unknown; readonly source?: { readonly ref: string; readonly digest?: string } }>;
  readonly year?: number;
}

/** Shared input validation for a meter read and a meter placed on a live sheet. */
export function readMeasuredSeries(v: unknown, where: string): ReadSeries {
  if (!isRecord(v)) throw new Error(`${where} is { meter, fuel, unit, months, scope?, source? }.`);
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
  if (!isRecord(v.months)) throw new Error(`${where} months is an object of "YYYY-MM" readings. Give {} for a meter with none.`);
  let year: number | undefined;
  const months = new Map<number, { raw: unknown; source?: { ref: string; digest?: string } }>();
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
  return { label, ...(element !== undefined ? { element } : {}), fuel, unit, scope, ...(source ? { source } : {}), months, ...(year !== undefined ? { year } : {}) };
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

function usable(raw: unknown): { readonly value: number } | { readonly why: string } {
  if (raw === null) return { why: "no reading (null)" };
  if (raw === undefined) return { why: "no reading" };
  if (typeof raw !== "number") return { why: `not a number (${JSON.stringify(raw)})` };
  if (!Number.isFinite(raw)) return { why: "not a finite number" };
  if (raw < 0) return { why: `negative reading (${raw}), such as net export or a correction; not compared` };
  return { value: raw };
}

const monthKey = (year: number, m: number) => `${year}-${String(m + 1).padStart(2, "0")}`;

/** Lines a prediction up against measured series, per fuel and month. Throws on input it can't read. */
export function compareMeasuredEnergy(
  input: MeasuredEnergyInput,
  options: { readonly meterElement?: MeterElementLookup; readonly from?: "supplied" | "model_estimate"; readonly notes?: readonly string[] } = {},
): MeasuredEnergyComparison {
  if (!isRecord(input)) throw new Error("Give { predicted, measured }.");
  const run = readPredictedRun(input.predicted);
  if (input.measured === undefined) throw new Error("measured is required: a list of meter series, each with its months.");
  if (!Array.isArray(input.measured)) throw new Error("measured is a list of meter series.");
  if (input.measured.length === 0) throw new Error("measured is empty: give at least one meter series to compare.");
  const series = input.measured.map((s: unknown, i: number) => readMeasuredSeries(s, `measured[${i}]`));
  const years = [...new Set(series.flatMap((s) => (s.year === undefined ? [] : [s.year])))];
  if (years.length === 0) throw new Error("No measured month is given. Give each reading under its month, such as \"2026-01\".");
  if (years.length > 1) throw new Error(`The measured series cover ${years.sort().join(" and ")}. Compare one calendar year at a time.`);
  const measuredYear = years[0] as number;

  const meters: MeasuredEnergyMeter[] = series.map((s) => {
    if (s.element === undefined) return { label: s.label, fuel: s.fuel, unit: s.unit, scope: s.scope };
    const found = options.meterElement?.(s.element) ?? null;
    return {
      label: found ? found.label : s.label,
      fuel: s.fuel,
      unit: s.unit,
      scope: s.scope,
      element: found ? { id: found.id, label: found.label } : { id: s.element, missing: true as const },
    };
  });
  const notes: string[] = [...(options.notes ?? [])];
  for (const m of meters) {
    if (m.element && "missing" in m.element) notes.push(`The model has no meter element "${m.element.id}". Its readings are still compared under that name.`);
  }

  const months: MeasuredEnergyMonth[] = [];
  const skipped: MeasuredEnergySkipped[] = [];
  const annual: MeasuredEnergyAnnual[] = [];
  const withheld: MeasuredEnergyWithheld[] = [];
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
  }

  const weatherMismatch =
    run.weatherYear === "typical"
      ? { reason: `The prediction uses typical-year weather (${run.weatherFile}); the readings are from ${measuredYear}. Differences include that year's weather.` }
      : run.weatherYear !== measuredYear
        ? { reason: `The prediction uses ${run.weatherYear} weather (${run.weatherFile}); the readings are from ${measuredYear}.` }
        : null;
  notes.push("A month without a usable reading is skipped and named, never counted as zero. Totals add only the months compared.");
  notes.push("Nothing is adjusted for weather.");
  return {
    predicted: { run: run.run, weatherFile: run.weatherFile, weatherYear: run.weatherYear, scope: run.scope, from: options.from ?? "supplied" },
    measuredYear,
    weatherMismatch,
    meters,
    months,
    annual,
    skippedMonths: skipped,
    withheld,
    notes,
  };
}

/** Look up IDs directly. Build a mark index only if needed, once per comparison. */
function meterLookup(model: ModelState): MeterElementLookup {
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
    if (!el || el.kind === "sheet" || el.kind === "drawing_item") return null;
    const mark: unknown = Reflect.get(el, "mark");
    const name: unknown = Reflect.get(el, "name");
    const label = typeof mark === "string" && mark.trim() ? mark : typeof name === "string" && name.trim() ? name : el.id;
    return { id: el.id, label };
  };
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
 * Measured series against the model: meter elements read by id or mark, and the prediction either given or
 * `"model_estimate"` (the model's analytical annual estimate). `reads` lists the meter elements named.
 */
export function compareMeasuredEnergyInModel(
  model: ModelState,
  input: { readonly predicted: PredictedRun | "model_estimate"; readonly measured: readonly MeasuredSeries[] },
): MeasuredEnergyComparison & { readonly reads: readonly ElementId[] } {
  if (!isRecord(input)) throw new Error("Give { predicted, measured }.");
  if (input.predicted === undefined) throw new Error(`predicted is required: a run's monthly results, or "model_estimate" for the model's analytical estimate.`);
  const estimate = input.predicted === "model_estimate" ? modelEstimatePrediction(model) : null;
  const reads: ElementId[] = [];
  const resolve = meterLookup(model);
  const cmp = compareMeasuredEnergy(
    { predicted: estimate ? estimate.run : (input.predicted as PredictedRun), measured: input.measured },
    {
      from: estimate ? "model_estimate" : "supplied",
      ...(estimate ? { notes: estimate.notes } : {}),
      meterElement: (ref) => {
        reads.push(ref as ElementId);
        const found = resolve(ref);
        if (found && found.id !== ref) reads.push(found.id as ElementId);
        return found;
      },
    },
  );
  return { ...cmp, reads: [...new Set(reads)] };
}
