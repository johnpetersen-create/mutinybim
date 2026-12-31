// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTableSection, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import {
  compareMeasuredEnergyInModel,
  measuredFuelOf,
  measuredUnitOf,
  readMeasuredSeries,
  readReadingSource,
  readWeatherNormalization,
  type DegreeDayUnit,
  type MeasuredEnergyComparison,
  type MeasuredEnergyFuel,
  type MeasuredReading,
  type MeasuredSeries,
  type WeatherNormalizationInput,
  type WeatherNormalizationMode,
  type WeatherNormalizationTarget,
} from "./measured-energy";

/**
 * Measured energy against predicted as a live calculation block (#2297),
 * which the Mechanical add-on contributes to `CALC_SHEET_POINT`.
 *
 * The block supports two modes:
 * 1. Inline series stored in scalar block options (`meter` or `meterElement`,
 *    `fuel`, `unit`, optional `scope`, `source`, `digest`, `systemIds`, and
 *    `"YYYY-MM"` readings with optional `"YYYY-MM source"` / `"YYYY-MM digest"`).
 * 2. Stored model record reference (`recordId` pointing to a versioned
 *    `mechanical.measured_energy` record), so updating the record automatically
 *    reprints the live sheet block.
 *
 * Both modes also accept opt-in degree-day weather normalization options
 * (`wn_*` keys) and print `mep_system` links honestly.
 */

export const MEASURED_ENERGY_SHEET_ID = "mech.measured_energy_comparison";
const SERIES_KEYS = ["recordId", "meter", "meterElement", "fuel", "unit", "scope", "source", "digest", "systemIds"] as const;
const WN_OPTION_KEYS = [
  "wn_source",
  "wn_target",
  "wn_baseTemp",
  "wn_baseUnit",
  "wn_fuel",
  "wn_mode",
  "wn_baseload",
  "wn_heating",
  "wn_cooling",
  "wn_predHdd",
  "wn_actHdd",
  "wn_predCdd",
  "wn_actCdd",
] as const;
const ALLOWED_SCALAR_KEYS = new Set<string>([...SERIES_KEYS, ...WN_OPTION_KEYS]);
const MONTH_OPTION = /^(\d{4}-\d{2})(?: (source|digest))?$/;
const BAR_WIDTH = 12;
const NOT_COMPARED = "not compared";

const cell = (text: string): string => text.replace(/\s*\|\s*/g, " / ").replace(/\s+/g, " ").trim();
const num = (v: number, digits: number): string => v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const pct = (v: number | null): string => (v === null ? "—" : `${v > 0 ? "+" : ""}${num(v, 1)}`);
const fuelWords = (fuel: string): string => fuel.replace(/_/g, " ");

function encodeDdList(values: readonly (number | null)[]): string {
  return values.map((v) => (v === null ? "" : String(v))).join(",");
}

function decodeDdList(where: string, raw: unknown): readonly (number | null)[] {
  if (typeof raw !== "string") throw new Error(`${where} must be a comma-separated list of 12 numbers or empty entries.`);
  const parts = raw.split(",");
  if (parts.length !== 12) throw new Error(`${where} must contain 12 comma-separated monthly values.`);
  return parts.map((p, idx) => {
    const t = p.trim();
    if (t === "") return null;
    const n = Number(t);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${where}[${idx}] must be a non-negative finite number or empty.`);
    return n;
  });
}

function encodeWeatherNormalizationOptions(wn: WeatherNormalizationInput, fuelForSingleSeries?: MeasuredEnergyFuel): Record<string, string | number> {
  const parsed = readWeatherNormalization(wn);
  const configuredFuels = [...parsed.fuels.entries()];
  const chosen =
    fuelForSingleSeries !== undefined
      ? configuredFuels.find(([f]) => f === fuelForSingleSeries) ?? configuredFuels[0]
      : configuredFuels[0];
  if (!chosen) throw new Error("weatherNormalization fuels must configure at least one fuel.");
  const [fuel, cfg] = chosen;
  const out: Record<string, string | number> = {
    wn_source: parsed.source,
    wn_target: parsed.target,
    wn_baseTemp: parsed.baseTemp.value,
    wn_baseUnit: parsed.baseTemp.unit,
    wn_fuel: fuel,
    wn_mode: cfg.mode,
    wn_baseload: cfg.baseloadFraction,
    wn_heating: cfg.heatingFraction,
    wn_cooling: cfg.coolingFraction,
  };
  if (parsed.predictedHdd) out.wn_predHdd = encodeDdList(parsed.predictedHdd);
  if (parsed.actualHdd) out.wn_actHdd = encodeDdList(parsed.actualHdd);
  if (parsed.predictedCdd) out.wn_predCdd = encodeDdList(parsed.predictedCdd);
  if (parsed.actualCdd) out.wn_actCdd = encodeDdList(parsed.actualCdd);
  return out;
}

function decodeWeatherNormalizationOptions(o: Readonly<Record<string, unknown>>, fallbackFuel?: MeasuredEnergyFuel): WeatherNormalizationInput | undefined {
  const hasAny = WN_OPTION_KEYS.some((k) => o[k] !== undefined);
  if (!hasAny) return undefined;
  if (typeof o.wn_source !== "string" || !o.wn_source.trim()) throw new Error("weatherNormalization option wn_source is required.");
  if (typeof o.wn_baseTemp !== "number" || !Number.isFinite(o.wn_baseTemp)) throw new Error("weatherNormalization option wn_baseTemp must be a number.");
  if (o.wn_baseUnit !== "degF_day" && o.wn_baseUnit !== "degC_day") throw new Error('weatherNormalization option wn_baseUnit must be "degF_day" or "degC_day".');
  const target: WeatherNormalizationTarget =
    o.wn_target === undefined
      ? "predicted_weather"
      : o.wn_target === "predicted_weather" || o.wn_target === "actual_weather"
        ? o.wn_target
        : (() => {
            throw new Error('weatherNormalization option wn_target must be "predicted_weather" or "actual_weather".');
          })();
  const fuel = o.wn_fuel !== undefined ? measuredFuelOf("wn_fuel", o.wn_fuel) : fallbackFuel ?? measuredFuelOf("wn_fuel", o.fuel);
  const mode = o.wn_mode;
  if (mode !== "heating" && mode !== "cooling" && mode !== "heating_and_cooling") {
    throw new Error('weatherNormalization option wn_mode must be "heating", "cooling", or "heating_and_cooling".');
  }
  const baseloadFraction = typeof o.wn_baseload === "number" ? o.wn_baseload : undefined;
  const heatingFraction = typeof o.wn_heating === "number" ? o.wn_heating : undefined;
  const coolingFraction = typeof o.wn_cooling === "number" ? o.wn_cooling : undefined;
  const wn: WeatherNormalizationInput = {
    source: o.wn_source,
    target,
    baseTemp: { value: o.wn_baseTemp, unit: o.wn_baseUnit as DegreeDayUnit },
    ...(o.wn_predHdd !== undefined ? { predictedHdd: decodeDdList("wn_predHdd", o.wn_predHdd) } : {}),
    ...(o.wn_actHdd !== undefined ? { actualHdd: decodeDdList("wn_actHdd", o.wn_actHdd) } : {}),
    ...(o.wn_predCdd !== undefined ? { predictedCdd: decodeDdList("wn_predCdd", o.wn_predCdd) } : {}),
    ...(o.wn_actCdd !== undefined ? { actualCdd: decodeDdList("wn_actCdd", o.wn_actCdd) } : {}),
    fuels: {
      [fuel]: {
        mode: mode as WeatherNormalizationMode,
        ...(baseloadFraction !== undefined ? { baseloadFraction } : {}),
        ...(heatingFraction !== undefined && (mode === "heating" || mode === "heating_and_cooling") ? { heatingFraction } : {}),
        ...(coolingFraction !== undefined && (mode === "cooling" || mode === "heating_and_cooling") ? { coolingFraction } : {}),
      },
    },
  };
  readWeatherNormalization(wn);
  return wn;
}

export type DecodedMeasuredEnergyBlockOptions =
  | { readonly kind: "record"; readonly recordId: string; readonly weatherNormalization?: WeatherNormalizationInput }
  | { readonly kind: "series"; readonly series: MeasuredSeries; readonly weatherNormalization?: WeatherNormalizationInput };

/** Reads block options as either a stored record reference or an inline measured series, plus optional weather normalization. */
export function decodeMeasuredEnergyBlockOptions(options: Readonly<Record<string, unknown>> | undefined): DecodedMeasuredEnergyBlockOptions {
  const o = options ?? {};
  const unknown = Object.keys(o).filter((k) => !ALLOWED_SCALAR_KEYS.has(k) && !MONTH_OPTION.test(k));
  if (unknown.length > 0) {
    throw new Error(`Not options of this block: ${unknown.join(", ")}. It takes ${SERIES_KEYS.join(", ")}, optional wn_* degree-day options, and each month as "YYYY-MM" with optional "YYYY-MM source" and "YYYY-MM digest".`);
  }
  if (o.recordId !== undefined) {
    if (typeof o.recordId !== "string" || !o.recordId.trim()) throw new Error("recordId must be a non-empty stored measured-energy record ID.");
    const inlineKeys = Object.keys(o).filter((k) => k !== "recordId" && !WN_OPTION_KEYS.includes(k as (typeof WN_OPTION_KEYS)[number]));
    if (inlineKeys.length > 0) {
      throw new Error(`Give either recordId or inline meter options, not both (found ${inlineKeys.join(", ")} alongside recordId).`);
    }
    const wn = decodeWeatherNormalizationOptions(o);
    return { kind: "record", recordId: o.recordId.trim(), ...(wn ? { weatherNormalization: wn } : {}) };
  }
  const series = readMeasuredEnergyBlockOptions(o);
  const wn = decodeWeatherNormalizationOptions(o, series.fuel);
  return { kind: "series", series, ...(wn ? { weatherNormalization: wn } : {}) };
}

/** The block's options as one measured series; anything it can't read is thrown with the option named. */
export function readMeasuredEnergyBlockOptions(options: Readonly<Record<string, unknown>> | undefined): MeasuredSeries {
  const o = options ?? {};
  const unknown = Object.keys(o).filter((k) => !ALLOWED_SCALAR_KEYS.has(k) && !MONTH_OPTION.test(k));
  if (unknown.length > 0) {
    throw new Error(`Not options of this block: ${unknown.join(", ")}. It takes ${SERIES_KEYS.join(", ")}, and each month as "YYYY-MM" with optional "YYYY-MM source" and "YYYY-MM digest".`);
  }
  const meter = o.meter;
  const element = o.meterElement;
  if ((meter === undefined) === (element === undefined)) throw new Error("Give one of meter (a label) or meterElement (a meter in the model).");
  const meterId = element ?? meter;
  if (typeof meterId !== "string" || !meterId.trim()) throw new Error("Give a meter label or meter element id.");
  if (o.scope !== undefined && typeof o.scope !== "string") throw new Error("Give the meter scope as text.");
  let systemIds: string[] | undefined;
  if (o.systemIds !== undefined) {
    if (typeof o.systemIds !== "string") throw new Error("Give systemIds as comma-separated mep_system IDs.");
    systemIds = o.systemIds.split(",").map((s) => s.trim()).filter(Boolean);
  }
  const sourceOf = (where: string, ref: unknown, digest: unknown) => {
    const source = readReadingSource(where, digest !== undefined ? { ref, digest } : ref);
    return source.digest === undefined ? source.ref : source;
  };
  const months: Record<string, MeasuredReading> = {};
  for (const key of Object.keys(o).sort()) {
    const m = MONTH_OPTION.exec(key);
    if (!m || m[2] !== undefined) continue;
    const month = m[1] as string;
    const src = o[`${month} source`];
    const digest = o[`${month} digest`];
    const value = o[key] === "missing" ? null : o[key];
    if (value !== null && typeof value !== "number") throw new Error(`${month} must be a number or null.`);
    months[month] = src === undefined && digest === undefined ? value : { value, source: sourceOf(month, src, digest) };
  }
  for (const key of Object.keys(o)) {
    const m = MONTH_OPTION.exec(key);
    if (m && m[2] !== undefined && o[m[1] as string] === undefined) throw new Error(`"${key}" has no reading: give "${m[1]}" too.`);
  }
  return {
    meter: element === undefined ? meterId : { element: meterId },
    fuel: measuredFuelOf("meter", o.fuel),
    unit: measuredUnitOf("meter", o.unit),
    ...(o.scope !== undefined ? { scope: o.scope } : {}),
    ...(o.source !== undefined || o.digest !== undefined ? { source: sourceOf("meter", o.source, o.digest) } : {}),
    ...(systemIds && systemIds.length > 0 ? { systemIds } : {}),
    months,
  };
}

/** One measured series (plus optional weather normalization) as block options; refuses what a block option can't hold. */
export function measuredEnergyBlockOptions(
  series: MeasuredSeries,
  weatherNormalization?: WeatherNormalizationInput,
): Record<string, string | number> {
  const data = readMeasuredSeries(series, "measured");
  // A block holds a single meter. There is no second series to supply its year.
  if (data.year === undefined) throw new Error('No measured month is given. Give a month such as "2026-01" with a reading or null.');
  const out: Record<string, string | number> = { fuel: data.fuel, unit: data.unit };
  if (data.element === undefined) out.meter = data.label;
  else out.meterElement = data.element;
  if (series.scope !== undefined) out.scope = data.scope;
  if (data.systemIds && data.systemIds.length > 0) out.systemIds = data.systemIds.join(",");
  if (data.source) {
    out.source = data.source.ref;
    if (data.source.digest) out.digest = data.source.digest;
  }
  let firstMissing: string | undefined;
  let hasReading = false;
  for (const [index, { raw, source }] of data.months) {
    const month = `${String(data.year).padStart(4, "0")}-${String(index + 1).padStart(2, "0")}`;
    if (raw === null) {
      firstMissing ??= month;
      continue;
    }
    if (typeof raw !== "number" || !Number.isFinite(raw)) throw new Error(`month ${month} must be a finite number or null.`);
    hasReading = true;
    out[month] = raw;
    if (source) {
      out[`${month} source`] = source.ref;
      if (source.digest) out[`${month} digest`] = source.digest;
    }
  }
  // Block options hold scalars only. Keep a month key even for an entirely
  // missing billing year, so all twelve months still print as not compared.
  if (!hasReading && firstMissing) out[firstMissing] = "missing";
  if (weatherNormalization) {
    Object.assign(out, encodeWeatherNormalizationOptions(weatherNormalization, data.fuel));
  }
  return out;
}

/** Stored record reference (plus optional weather normalization) as block options. */
export function measuredEnergyRecordBlockOptions(
  recordId: string,
  weatherNormalization?: WeatherNormalizationInput,
): Record<string, string | number> {
  const id = recordId.trim();
  if (!id) throw new Error("recordId must be non-empty text.");
  const out: Record<string, string | number> = { recordId: id };
  if (weatherNormalization) {
    Object.assign(out, encodeWeatherNormalizationOptions(weatherNormalization));
  }
  return out;
}

function bar(value: number, max: number, glyph: string): string {
  if (max <= 0 || value <= 0) return "";
  return glyph.repeat(Math.max(1, Math.round((value / max) * BAR_WIDTH)));
}

function sections(cmp: MeasuredEnergyComparison): CalcSheetTableSection[] {
  const fuel = cmp.meters[0]?.fuel ?? "electricity";
  const byMonth = new Map(cmp.months.map((m) => [m.month, m]));
  const skippedBy = new Map<string, string[]>();
  for (const s of cmp.skippedMonths) skippedBy.set(s.month, [...(skippedBy.get(s.month) ?? []), s.reason]);
  const withheld = cmp.withheld.find((w) => w.fuel === fuel);
  const max = Math.max(0, ...cmp.months.flatMap((m) => [m.predictedKwh, m.measuredKwh]));
  const keys = Array.from({ length: 12 }, (_, i) => `${cmp.measuredYear}-${String(i + 1).padStart(2, "0")}`);
  const monthly: string[][] = keys.map((key) => {
    const row = byMonth.get(key);
    if (row) return [key, num(row.predictedKwh, 0), num(row.measuredKwh, 0), num(row.differenceKwh, 0), pct(row.percent), `${bar(row.predictedKwh, max, "=")} / ${bar(row.measuredKwh, max, "#")}`];
    return [key, "—", NOT_COMPARED, "—", "—", ""];
  });
  // One row per source: a year of readings from one export prints once, with its months.
  const bySource = new Map<string, { ref: string; digest?: string; months: string[] }>();
  for (const m of cmp.months) {
    for (const src of m.sources) {
      const k = `${src.ref}\u0000${src.digest ?? ""}`;
      const at = bySource.get(k) ?? { ref: src.ref, ...(src.digest ? { digest: src.digest } : {}), months: [] };
      at.months.push(m.month.slice(5));
      bySource.set(k, at);
    }
  }
  const total = cmp.annual.find((a) => a.fuel === fuel);
  const meter = cmp.meters[0];
  const meterWords = meter ? (meter.element ? ("missing" in meter.element ? `${meter.element.id} (not in the model)` : `${meter.element.label} (model element ${meter.element.id})`) : `${meter.label} (not a model element)`) : "—";
  const systemWords = !meter
    ? "—"
    : meter.systemLinkStatus === "linked" && meter.systems[0]
      ? `${meter.systems[0].name} (${meter.systems[0].id}, ${meter.systems[0].systemKind})`
      : meter.systemLinkStatus === "shared"
        ? `Shared across ${meter.systems.length} systems (not split): ${meter.systems.map((s) => `${s.name} [${s.id}]`).join(", ")}`
        : "Unlinked (no mep_system)";
  const rec = cmp.records[0];

  const basisRows: string[][] = [
    ["Predicted", cell(cmp.predicted.run)],
    ["Prediction weather", cell(cmp.predicted.weatherFile)],
    ["Measured year", String(cmp.measuredYear)],
    [
      "Weather check",
      cmp.weatherNormalization
        ? `degree-day normalized (${cmp.weatherNormalization.target === "predicted_weather" ? "measured to predicted weather" : "predicted to actual weather"}, base ${cmp.weatherNormalization.baseTemp.value} ${cmp.weatherNormalization.baseTemp.unit}, screening estimate)`
        : cmp.weatherMismatch
          ? `differs: ${cmp.predicted.weatherYear === "typical" ? "typical year" : String(cmp.predicted.weatherYear)} against ${cmp.measuredYear} readings, not adjusted`
          : "same year",
    ],
    ["Meter", cell(meterWords)],
    ["MEP system", cell(systemWords)],
    ["Meter measures / prediction covers", cell(`${meter?.scope ?? "—"} / ${cmp.predicted.scope}`)],
    ["Unit given", cell(meter ? `${meter.unit}, shown in kWh` : "—")],
  ];
  if (rec) {
    basisRows.push(["Stored record", cell(`${rec.id} (v${rec.recordVersion}, ${rec.digest.slice(0, 22)}…)`)]);
  }

  const out: CalcSheetTableSection[] = [
    { title: `${fuelWords(fuel)} by month, kWh (difference is measured less predicted)`, headers: ["Month", "Predicted", "Measured", "Difference", "%", "Bars: = predicted / # measured"], rows: withheld ? [] : monthly },
    {
      title: "Months compared",
      headers: ["Fuel", "Predicted", "Measured", "Difference", "%", "Months"],
      rows: total ? [[fuelWords(fuel), num(total.predictedKwh, 0), num(total.measuredKwh, 0), num(total.differenceKwh, 0), pct(total.percent), `${total.monthsCompared} of 12${total.fullYear ? "" : " (part year)"}`]] : [],
    },
  ];

  if (cmp.weatherNormalization) {
    const wn = cmp.weatherNormalization;
    const wnAnnual = wn.annual.find((a) => a.fuel === fuel);
    const wnByMonth = new Map(wn.months.filter((m) => m.fuel === fuel).map((m) => [m.month, m]));
    const wnRows: string[][] = keys.flatMap((key) => {
      const row = wnByMonth.get(key);
      if (!row) return [];
      const fStr = row.factor === null ? "—" : num(row.factor, 3);
      const normP = row.normalizedPredictedKwh === null ? "—" : num(row.normalizedPredictedKwh, 0);
      const normM = row.normalizedMeasuredKwh === null ? "—" : num(row.normalizedMeasuredKwh, 0);
      const normD = row.normalizedDifferenceKwh === null ? "—" : num(row.normalizedDifferenceKwh, 0);
      return [[key, num(row.rawMeasuredKwh, 0), fStr, normP, normM, normD, pct(row.normalizedPercent)]];
    });
    if (wnAnnual) {
      wnRows.push([
        `Total (${wnAnnual.monthsNormalized} mo)`,
        num(wnAnnual.rawMeasuredKwh, 0),
        "—",
        num(wnAnnual.normalizedPredictedKwh, 0),
        num(wnAnnual.normalizedMeasuredKwh, 0),
        num(wnAnnual.normalizedDifferenceKwh, 0),
        pct(wnAnnual.normalizedPercent),
      ]);
    }
    out.push({
      title: `Weather-normalized ${fuelWords(fuel)}, kWh (${wn.method}, ${wn.status})`,
      headers: ["Month", "Raw Meas.", "Factor", "Norm. Pred.", "Norm. Meas.", "Norm. Diff", "Norm. %"],
      rows: wnRows,
    });
    if (wnAnnual) {
      basisRows.push(["Degree-day source", cell(wn.source)]);
      basisRows.push(["Normalization formula", cell(wnAnnual.formula)]);
    }
  }

  out.push({ title: "Basis", headers: ["Item", "Value"], rows: basisRows });

  if (cmp.bySystem.length > 0 && (cmp.meters.length > 1 || cmp.records.length > 0)) {
    out.push({
      title: "Measured energy by MEP system, kWh",
      headers: ["System", "Kind", "Fuel", "Meters", "Measured kWh", "Months"],
      rows: cmp.bySystem.map((s) => [
        cell(`${s.system.name} (${s.system.id})`),
        cell(s.system.systemKind),
        fuelWords(s.fuel),
        cell(s.meters.join(", ")),
        num(s.measuredKwh, 0),
        `${s.monthsWithReadings} of 12`,
      ]),
    });
  }

  out.push(
    { title: "Not compared, and why", headers: ["Month", "Why"], rows: [...(withheld ? [["every month", cell(withheld.reason)]] : []), ...[...skippedBy].map(([k, why]) => [k, cell(why.join("; "))])] },
    { title: `Source of every reading compared (${cmp.measuredYear} months)`, headers: ["Months", "Source", "Digest"], rows: [...bySource.values()].map((v) => [v.months.join(", "), cell(v.ref), v.digest ? `${v.digest.slice(0, 22)}…` : "—"]) },
    { title: "Notes", headers: ["#", "Note"], rows: cmp.notes.map((n, i) => [String(i + 1), cell(n)]) },
  );
  return out;
}

/** The sheet's spec for the series (or stored record) against the model as it stands. */
export function measuredEnergySheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  let cmp: MeasuredEnergyComparison & { readonly reads: readonly string[] };
  try {
    const decoded = decodeMeasuredEnergyBlockOptions(request.options);
    if (decoded.kind === "record") {
      cmp = compareMeasuredEnergyInModel(model, {
        predicted: "model_estimate",
        recordIds: [decoded.recordId],
        ...(decoded.weatherNormalization ? { weatherNormalization: decoded.weatherNormalization } : {}),
      });
    } else {
      cmp = compareMeasuredEnergyInModel(model, {
        predicted: "model_estimate",
        measured: [decoded.series],
        ...(decoded.weatherNormalization ? { weatherNormalization: decoded.weatherNormalization } : {}),
      });
    }
  } catch (err) {
    return { refused: err instanceof Error ? err.message : String(err) };
  }
  const compared = cmp.months.length;
  return {
    template: MEASURED_ENERGY_SHEET_ID,
    title: "Measured against predicted energy",
    inputs: [{ key: "months", label: "Months compared", unit: "1", bind: { from: "typed", value: compared }, basis: "months with a reading, its source and a predicted value" }],
    lookups: [],
    steps: [],
    checks: [],
    citations: [{ section: "Predicted: the analytical annual estimate of thermal.compareScenarios. Measured: the readings on this block or stored mechanical.measured_energy record, each with its source." }],
    sections: sections(cmp),
    result: { key: "months", label: "Months compared" },
    reads: cmp.reads as CalcSheetSpec["reads"],
  };
}

export const MEASURED_ENERGY_SHEET: CalcSheetTemplateRow = {
  id: MEASURED_ENERGY_SHEET_ID,
  label: "Measured against predicted energy",
  discipline: "mechanical",
  readsWholeModel: true,
  build: measuredEnergySheetSpec,
};
