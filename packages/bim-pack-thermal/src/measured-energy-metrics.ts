// SPDX-License-Identifier: Apache-2.0
import { type MetricReadProviderDef, type MetricValue, type ModelState } from "@permitzip/bim-kernel";
import { compareScenarios } from "./epjson/annual-and-scenarios";
import {
  MEASURED_ENERGY_FUELS,
  compareMeasuredEnergyInModel,
  measuredEnergyRecordById,
  measuredEnergyRecordsOf,
  readMeasuredSeries,
  readPredictedRun,
  readWeatherNormalization,
  type MeasuredEnergyAnnual,
  type MeasuredEnergyComparison,
  type MeasuredEnergyFuel,
  type MeasuredEnergyRecord,
  type MeasuredSeries,
  type PredictedRun,
  type WeatherNormalizationInput,
  type WeatherNormalizedAnnual,
} from "./measured-energy";

/**
 * Performance metrics package integration (#2298 Later Step 3 / #2297):
 * contributes measured energy performance (total kWh, site EUI, predicted vs
 * measured gap, and opt-in degree-day weather-normalized energy/EUI) as a
 * `METRIC_READ_POINT` provider (`mech.measured_energy`).
 *
 * Reads versioned `mechanical.measured_energy` model records and/or explicit
 * inline series via `compareMeasuredEnergyInModel`. Fails closed as
 * `not_available` whenever meter records are absent, a requested record or
 * year is missing, a fuel is withheld, required months are missing,
 * conditioned floor area is absent for EUI, or degree-day weather
 * normalization inputs are not supplied.
 */

export const MEASURED_ENERGY_METRIC_READ_ID = "mech.measured_energy";

export const MEASURED_ENERGY_METRICS = [
  "total_kwh",
  "predicted_kwh",
  "gap_kwh",
  "gap_pct",
  "site_eui_kwh_per_m2",
  "site_eui_kbtu_per_ft2",
  "gap_eui_kwh_per_m2",
  "gap_eui_kbtu_per_ft2",
  "weather_normalized_kwh",
  "weather_normalized_eui_kwh_per_m2",
  "weather_normalized_eui_kbtu_per_ft2",
  "weather_normalized_gap_pct",
] as const;
export type MeasuredEnergyMetric = (typeof MEASURED_ENERGY_METRICS)[number];

export interface MeasuredEnergyMetricOptions {
  /** Which measured energy metric to compute. */
  readonly metric: MeasuredEnergyMetric;
  /** Fuel filter (`"electricity"`, `"natural_gas"`, ..., or `"all"`). Default `"all"`. */
  readonly fuel?: MeasuredEnergyFuel | "all";
  /** Predicted energy run to compare against, or `"model_estimate"` for the model's analytical annual estimate. Default `"model_estimate"`. */
  readonly predicted?: PredictedRun | "model_estimate";
  /** Optional inline meter series (or per-month overrides for stored records). */
  readonly measured?: readonly MeasuredSeries[];
  /** Specific stored `mechanical.measured_energy` record IDs to include. */
  readonly recordIds?: readonly string[];
  /** Include all live stored `mechanical.measured_energy` records in the model. Defaults to true when neither `measured` nor `recordIds` is supplied. */
  readonly includeStored?: boolean;
  /** Optional calendar year filter (1900–2100) for stored records. */
  readonly year?: number;
  /** Optional opt-in caller-supplied degree-day weather normalization inputs. Never guessed. */
  readonly weatherNormalization?: WeatherNormalizationInput;
  /** Allow non-EUI totals/gaps over fewer than 12 compared months (disclosed in `source`). Annual EUI metrics always require 12 months. Default `false`. */
  readonly allowPartialYear?: boolean;
}

const READ_OPTION_KEYS = new Set([
  "metric",
  "fuel",
  "predicted",
  "measured",
  "recordIds",
  "includeStored",
  "year",
  "weatherNormalization",
  "allowPartialYear",
]);

const EUI_METRICS = new Set<MeasuredEnergyMetric>([
  "site_eui_kwh_per_m2",
  "site_eui_kbtu_per_ft2",
  "gap_eui_kwh_per_m2",
  "gap_eui_kbtu_per_ft2",
  "weather_normalized_eui_kwh_per_m2",
  "weather_normalized_eui_kbtu_per_ft2",
]);

const WEATHER_NORMALIZED_METRICS = new Set<MeasuredEnergyMetric>([
  "weather_normalized_kwh",
  "weather_normalized_eui_kwh_per_m2",
  "weather_normalized_eui_kbtu_per_ft2",
  "weather_normalized_gap_pct",
]);

const PREDICTED_DEPENDENT_METRICS = new Set<MeasuredEnergyMetric>([
  "predicted_kwh",
  "gap_kwh",
  "gap_pct",
  "gap_eui_kwh_per_m2",
  "gap_eui_kbtu_per_ft2",
  "weather_normalized_gap_pct",
]);

const M2_TO_FT2 = 10.763910416709722;
const KWH_TO_KBTU = 3.412141633127942;

const fixed = (v: number): number => Math.round(v * 1e6) / 1e6 + 0;
const isText = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

function asModelState(model: Pick<ModelState, "elements" | "modelId" | "revision" | "settings">): ModelState {
  return {
    modelId: model.modelId,
    revision: model.revision,
    elements: model.elements,
    connections: [],
    settings: model.settings,
  };
}

function validateOptions(options: Readonly<Record<string, unknown>> | undefined, where: string): string | null {
  if (!options) {
    return `${where}: options is required with { metric } (one of ${MEASURED_ENERGY_METRICS.map((m) => `"${m}"`).join(", ")})`;
  }
  const extra = Object.keys(options).filter((k) => !READ_OPTION_KEYS.has(k));
  if (extra.length > 0) {
    return `${where}: ${extra.map((k) => `"${k}"`).join(", ")} is not an option of ${MEASURED_ENERGY_METRIC_READ_ID}`;
  }
  const metric = options.metric;
  if (typeof metric !== "string" || !(MEASURED_ENERGY_METRICS as readonly string[]).includes(metric)) {
    return `${where}: metric must be one of ${MEASURED_ENERGY_METRICS.map((m) => `"${m}"`).join(", ")}`;
  }
  if (options.fuel !== undefined) {
    if (options.fuel !== "all" && (typeof options.fuel !== "string" || !(MEASURED_ENERGY_FUELS as readonly string[]).includes(options.fuel))) {
      return `${where}: fuel must be "all" or one of ${MEASURED_ENERGY_FUELS.map((f) => `"${f}"`).join(", ")}`;
    }
  }
  if (options.predicted !== undefined && options.predicted !== "model_estimate") {
    try {
      readPredictedRun(options.predicted);
    } catch (err) {
      return `${where}: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  if (options.measured !== undefined) {
    if (!Array.isArray(options.measured) || options.measured.length === 0) {
      return `${where}: measured must be a non-empty list of meter series when given`;
    }
    for (let i = 0; i < options.measured.length; i += 1) {
      try {
        readMeasuredSeries(options.measured[i], `measured[${i}]`);
      } catch (err) {
        return `${where}: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
  }
  if (options.recordIds !== undefined) {
    if (!Array.isArray(options.recordIds) || options.recordIds.length === 0) {
      return `${where}: recordIds must be a non-empty list of stored measured-energy record IDs`;
    }
    const seen = new Set<string>();
    for (let i = 0; i < options.recordIds.length; i += 1) {
      const id: unknown = options.recordIds[i];
      if (!isText(id)) return `${where}: recordIds[${i}] must be non-empty text`;
      const clean = id.trim();
      if (seen.has(clean)) return `${where}: recordIds lists "${clean}" twice`;
      seen.add(clean);
    }
  }
  if (options.includeStored !== undefined && typeof options.includeStored !== "boolean") {
    return `${where}: includeStored must be true or false`;
  }
  if (options.year !== undefined) {
    if (typeof options.year !== "number" || !Number.isInteger(options.year) || options.year < 1900 || options.year > 2100) {
      return `${where}: year must be a calendar year integer between 1900 and 2100`;
    }
  }
  if (options.weatherNormalization !== undefined) {
    try {
      readWeatherNormalization(options.weatherNormalization);
    } catch (err) {
      return `${where}: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  if (options.allowPartialYear !== undefined && typeof options.allowPartialYear !== "boolean") {
    return `${where}: allowPartialYear must be true or false`;
  }
  if (options.allowPartialYear === true && EUI_METRICS.has(metric as MeasuredEnergyMetric)) {
    return `${where}: allowPartialYear cannot be used with annual EUI metric "${metric}"; annual EUI requires a complete 12-month year`;
  }
  return null;
}

function summarizeSource(
  cmp: MeasuredEnergyComparison,
  fuelScope: MeasuredEnergyFuel | "all",
  monthsNote: string,
  extra?: string,
): string {
  const fuelLabel = fuelScope === "all" ? `all fuels (${cmp.annual.map((a) => a.fuel).join(", ")})` : fuelScope;
  const meterNames =
    cmp.records.length > 0
      ? cmp.records.map((r) => `${r.id} v${r.recordVersion} (${r.meter})`).join(", ")
      : cmp.meters.map((m) => m.label).join(", ");
  const predLabel = cmp.predicted.from === "model_estimate" ? "model_estimate" : cmp.predicted.run;
  const parts = [
    `measured energy ${cmp.measuredYear} [${fuelLabel}]`,
    `meters: ${meterNames}`,
    `predicted: ${predLabel}`,
    monthsNote,
  ];
  if (extra) parts.push(extra);
  return parts.join("; ");
}

function skippedDetail(cmp: MeasuredEnergyComparison, fuels: readonly MeasuredEnergyFuel[]): string {
  const fuelSet = new Set<MeasuredEnergyFuel>(fuels);
  const hits = cmp.skippedMonths.filter((s) => fuelSet.has(s.fuel));
  if (hits.length === 0) return "";
  const shown = hits.slice(0, 3).map((s) => `${s.month} (${s.reason})`).join(", ");
  return hits.length > 3 ? ` [${shown}, and ${hits.length - 3} more]` : ` [${shown}]`;
}

function euiValue(
  kwh: number,
  conditionedAreaM2: number,
  ipUnit: boolean,
): { readonly value: number; readonly unit: string; readonly areaNote: string } {
  if (ipUnit) {
    const areaFt2 = conditionedAreaM2 * M2_TO_FT2;
    return {
      value: fixed((kwh * KWH_TO_KBTU) / areaFt2),
      unit: "kBtu/ft2/yr",
      areaNote: `conditioned area ${fixed(areaFt2)} ft2`,
    };
  }
  return {
    value: fixed(kwh / conditionedAreaM2),
    unit: "kWh/m2/yr",
    areaNote: `conditioned area ${fixed(conditionedAreaM2)} m2`,
  };
}

function readMetricOptions(raw: Readonly<Record<string, unknown>> | undefined): MeasuredEnergyMetricOptions {
  const o = raw ?? {};
  const metric = (MEASURED_ENERGY_METRICS as readonly string[]).includes(String(o.metric))
    ? (o.metric as MeasuredEnergyMetric)
    : "total_kwh";
  const fuel =
    o.fuel === "all" || (typeof o.fuel === "string" && (MEASURED_ENERGY_FUELS as readonly string[]).includes(o.fuel))
      ? (o.fuel as MeasuredEnergyFuel | "all")
      : undefined;
  const predicted =
    o.predicted === "model_estimate"
      ? "model_estimate"
      : o.predicted !== undefined && typeof o.predicted === "object" && o.predicted !== null
        ? (o.predicted as PredictedRun)
        : undefined;
  const measured = Array.isArray(o.measured) ? (o.measured as readonly MeasuredSeries[]) : undefined;
  const recordIds = Array.isArray(o.recordIds) ? (o.recordIds as readonly string[]) : undefined;
  const includeStored = typeof o.includeStored === "boolean" ? o.includeStored : undefined;
  const year = typeof o.year === "number" ? o.year : undefined;
  const weatherNormalization =
    o.weatherNormalization !== undefined && typeof o.weatherNormalization === "object" && o.weatherNormalization !== null
      ? (o.weatherNormalization as WeatherNormalizationInput)
      : undefined;
  const allowPartialYear = typeof o.allowPartialYear === "boolean" ? o.allowPartialYear : undefined;
  return {
    metric,
    ...(fuel !== undefined ? { fuel } : {}),
    ...(predicted !== undefined ? { predicted } : {}),
    ...(measured !== undefined ? { measured } : {}),
    ...(recordIds !== undefined ? { recordIds } : {}),
    ...(includeStored !== undefined ? { includeStored } : {}),
    ...(year !== undefined ? { year } : {}),
    ...(weatherNormalization !== undefined ? { weatherNormalization } : {}),
    ...(allowPartialYear !== undefined ? { allowPartialYear } : {}),
  };
}

/** `METRIC_READ_POINT` provider: exposes measured energy totals, site EUI, predicted-vs-measured gap, and weather-normalized metrics. */
export const MEASURED_ENERGY_METRIC_READ: MetricReadProviderDef = {
  id: MEASURED_ENERGY_METRIC_READ_ID,
  label: "Measured energy performance",
  problem: validateOptions,
  evaluate(model, metricDef, base): MetricValue {
    const opts = readMetricOptions(metricDef.options);
    const metric = opts.metric;
    const fuelScope: MeasuredEnergyFuel | "all" = opts.fuel ?? "all";
    const predicted = opts.predicted ?? "model_estimate";
    const allowPartialYear = opts.allowPartialYear === true;
    const fullModel = asModelState(model);
    const defaultSource = `measured energy (${metric}, ${fuelScope})`;

    // 1. Resolve stored `mechanical.measured_energy` records cleanly (fail closed when absent).
    const useImplicitStored = opts.recordIds === undefined && opts.measured === undefined && opts.includeStored === undefined;
    const shouldIncludeStored = opts.includeStored === true || useImplicitStored;
    const resolvedRecordIds: string[] = [];

    if (opts.recordIds !== undefined) {
      const missing: string[] = [];
      const wrongYear: string[] = [];
      for (const rawId of opts.recordIds) {
        const id = rawId.trim();
        const rec = measuredEnergyRecordById(fullModel.elements, id);
        if (!rec) {
          missing.push(id);
        } else if (opts.year !== undefined && rec.year !== opts.year) {
          wrongYear.push(`${id} (${rec.year})`);
        } else {
          resolvedRecordIds.push(rec.id);
        }
      }
      if (missing.length > 0) {
        return {
          ...base,
          source: defaultSource,
          state: "not_available",
          reason: `Stored measured energy record(s) not found in the model: ${missing.map((m) => `"${m}"`).join(", ")}.`,
        };
      }
      if (wrongYear.length > 0) {
        return {
          ...base,
          source: defaultSource,
          state: "not_available",
          reason: `Requested year ${opts.year}, but stored record(s) belong to another year: ${wrongYear.join(", ")}.`,
        };
      }
    }

    if (shouldIncludeStored) {
      let stored: readonly MeasuredEnergyRecord[] = measuredEnergyRecordsOf(fullModel.elements);
      if (opts.year !== undefined) {
        stored = stored.filter((r) => r.year === opts.year);
      }
      if (stored.length > 0) {
        const years = [...new Set(stored.map((r) => r.year))].sort();
        if (years.length > 1) {
          return {
            ...base,
            source: defaultSource,
            state: "not_available",
            reason: `Stored measured energy records span multiple calendar years (${years.join(", ")}); specify options.year or options.recordIds.`,
          };
        }
        for (const r of stored) {
          if (!resolvedRecordIds.includes(r.id)) resolvedRecordIds.push(r.id);
        }
      }
    }

    if (resolvedRecordIds.length === 0 && (opts.measured === undefined || opts.measured.length === 0)) {
      return {
        ...base,
        source: defaultSource,
        state: "not_available",
        reason:
          opts.year !== undefined
            ? `No stored mechanical.measured_energy records found for calendar year ${opts.year}.`
            : "No stored mechanical.measured_energy records found in the model.",
      };
    }

    // Check inline measured year against explicit options.year if both are given.
    if (opts.year !== undefined && opts.measured !== undefined) {
      for (let i = 0; i < opts.measured.length; i += 1) {
        const parsed = readMeasuredSeries(opts.measured[i], `measured[${i}]`);
        if (parsed.year !== undefined && parsed.year !== opts.year) {
          return {
            ...base,
            source: defaultSource,
            state: "not_available",
            reason: `Inline measured series "${parsed.label}" is from ${parsed.year}, not requested year ${opts.year}.`,
          };
        }
      }
    }

    // 2. Check weather normalization availability up front if requested metric needs it.
    if (WEATHER_NORMALIZED_METRICS.has(metric) && opts.weatherNormalization === undefined) {
      return {
        ...base,
        source: defaultSource,
        state: "not_available",
        reason: `Metric "${metric}" requires caller-supplied degree days in options.weatherNormalization (never guessed).`,
      };
    }

    // 3. Check conditioned area when EUI or model_estimate predicted metrics are requested.
    const needsArea = EUI_METRICS.has(metric);
    const needsPredictedEstimate =
      predicted === "model_estimate" &&
      (PREDICTED_DEPENDENT_METRICS.has(metric) ||
        (WEATHER_NORMALIZED_METRICS.has(metric) && opts.weatherNormalization?.target === "actual_weather"));

    let conditionedAreaM2 = 0;
    if (needsArea || needsPredictedEstimate) {
      conditionedAreaM2 = compareScenarios(fullModel, []).baseline.conditionedAreaM2;
      if (!(conditionedAreaM2 > 0)) {
        return {
          ...base,
          source: defaultSource,
          state: "not_available",
          reason: needsArea
            ? "The model has no conditioned space area; site EUI cannot be computed."
            : "The model has no conditioned space area for an analytical predicted energy estimate; add conditioned spaces or supply an explicit predicted run.",
        };
      }
    }

    // 4. Run comparison through `compareMeasuredEnergyInModel` (fail closed on comparison error).
    let cmp: MeasuredEnergyComparison;
    try {
      cmp = compareMeasuredEnergyInModel(fullModel, {
        predicted,
        ...(resolvedRecordIds.length > 0 ? { recordIds: resolvedRecordIds } : {}),
        ...(opts.measured !== undefined ? { measured: opts.measured } : {}),
        ...(opts.weatherNormalization !== undefined ? { weatherNormalization: opts.weatherNormalization } : {}),
      });
    } catch (err) {
      return {
        ...base,
        source: defaultSource,
        state: "not_available",
        reason: err instanceof Error ? err.message : String(err),
      };
    }

    // 5. Enforce fuel-withholding honesty (never silently drop a withheld fuel).
    if (fuelScope === "all") {
      if (cmp.withheld.length > 0) {
        const reasons = cmp.withheld.map((w) => `${w.fuel}: ${w.reason}`).join("; ");
        return {
          ...base,
          source: defaultSource,
          state: "not_available",
          reason: `Whole-building measured energy withheld fuel(s): ${reasons}`,
        };
      }
    } else {
      const withheld = cmp.withheld.find((w) => w.fuel === fuelScope);
      if (withheld) {
        return {
          ...base,
          source: defaultSource,
          state: "not_available",
          reason: withheld.reason,
        };
      }
    }

    // 6. Weather-normalized metrics branch.
    if (WEATHER_NORMALIZED_METRICS.has(metric)) {
      const wn = cmp.weatherNormalization;
      if (!wn) {
        return {
          ...base,
          source: defaultSource,
          state: "not_available",
          reason: `Metric "${metric}" requires caller-supplied degree days in options.weatherNormalization.`,
        };
      }

      if (fuelScope === "all") {
        if (wn.notNormalized.length > 0) {
          const reasons = wn.notNormalized.map((n) => `${n.fuel}: ${n.reason}`).join("; ");
          return {
            ...base,
            source: defaultSource,
            state: "not_available",
            reason: `Weather normalization incomplete across fuels: ${reasons}`,
          };
        }
      } else {
        const skippedFuel = wn.notNormalized.find((n) => n.fuel === fuelScope);
        if (skippedFuel) {
          return {
            ...base,
            source: defaultSource,
            state: "not_available",
            reason: skippedFuel.reason,
          };
        }
      }

      const wnRows: readonly WeatherNormalizedAnnual[] =
        fuelScope === "all" ? wn.annual : wn.annual.filter((a) => a.fuel === fuelScope);
      if (wnRows.length === 0) {
        return {
          ...base,
          source: defaultSource,
          state: "not_available",
          reason: `No weather-normalized readings available for ${fuelScope === "all" ? "any fuel" : fuelScope}.`,
        };
      }

      const zeroRows = wnRows.filter((r) => r.monthsNormalized === 0);
      if (zeroRows.length > 0) {
        return {
          ...base,
          source: defaultSource,
          state: "not_available",
          reason: `Zero weather-normalized months for ${zeroRows.map((r) => r.fuel).join(", ")}.`,
        };
      }

      const partialRows = wnRows.filter((r) => !r.fullYear);
      if (partialRows.length > 0 && (EUI_METRICS.has(metric) || !allowPartialYear)) {
        const detail = partialRows.map((r) => `${r.fuel} (${r.monthsNormalized} of 12 normalized months)`).join(", ");
        return {
          ...base,
          source: defaultSource,
          state: "not_available",
          reason: EUI_METRICS.has(metric)
            ? `Weather-normalized energy is incomplete (${detail}); annual weather-normalized EUI requires all 12 normalized months.`
            : `Weather-normalized energy is incomplete (${detail}); pass allowPartialYear: true to report partial-year normalized totals.`,
        };
      }

      const normMeasuredKwh = wnRows.reduce((s, r) => s + r.normalizedMeasuredKwh, 0);
      const normPredictedKwh = wnRows.reduce((s, r) => s + r.normalizedPredictedKwh, 0);
      const minMonths = Math.min(...wnRows.map((r) => r.monthsNormalized));
      const allFull = wnRows.every((r) => r.fullYear);
      const monthsNote = allFull ? "12 of 12 normalized months" : `${minMonths} of 12 normalized months (partial year)`;
      const wnExtra = `degree-day normalized (${wn.target}, base ${wn.baseTemp.value} ${wn.baseTemp.unit}, source "${wn.source}", screening estimate)`;

      if (metric === "weather_normalized_kwh") {
        return {
          ...base,
          source: summarizeSource(cmp, fuelScope, monthsNote, wnExtra),
          state: "computed",
          value: fixed(normMeasuredKwh),
          unit: "kWh",
        };
      }
      if (metric === "weather_normalized_gap_pct") {
        if (!(normPredictedKwh > 0)) {
          return {
            ...base,
            source: summarizeSource(cmp, fuelScope, monthsNote, wnExtra),
            state: "not_available",
            reason: "Weather-normalized predicted energy is zero; percentage gap is undefined.",
          };
        }
        return {
          ...base,
          source: summarizeSource(cmp, fuelScope, monthsNote, wnExtra),
          state: "computed",
          value: fixed(((normMeasuredKwh - normPredictedKwh) / normPredictedKwh) * 100),
          unit: "%",
        };
      }
      const isIp = metric === "weather_normalized_eui_kbtu_per_ft2";
      const eui = euiValue(normMeasuredKwh, conditionedAreaM2, isIp);
      return {
        ...base,
        source: summarizeSource(cmp, fuelScope, monthsNote, `${wnExtra}; ${eui.areaNote}`),
        state: "computed",
        value: eui.value,
        unit: eui.unit,
      };
    }

    // 7. Raw measured / predicted / gap / EUI branch.
    const rows: readonly MeasuredEnergyAnnual[] =
      fuelScope === "all" ? cmp.annual : cmp.annual.filter((a) => a.fuel === fuelScope);
    if (rows.length === 0) {
      return {
        ...base,
        source: defaultSource,
        state: "not_available",
        reason: `No compared measured energy readings found for ${fuelScope === "all" ? "any fuel" : fuelScope}.`,
      };
    }

    const zeroRows = rows.filter((r) => r.monthsCompared === 0);
    if (zeroRows.length > 0) {
      const skipped = skippedDetail(cmp, zeroRows.map((r) => r.fuel));
      return {
        ...base,
        source: defaultSource,
        state: "not_available",
        reason: `Zero months compared for ${zeroRows.map((r) => r.fuel).join(", ")}${skipped}.`,
      };
    }

    const partialRows = rows.filter((r) => !r.fullYear);
    if (partialRows.length > 0 && (EUI_METRICS.has(metric) || !allowPartialYear)) {
      const detail = partialRows.map((r) => `${r.fuel} (${r.monthsCompared} of 12 months)`).join(", ");
      const skipped = skippedDetail(cmp, partialRows.map((r) => r.fuel));
      return {
        ...base,
        source: defaultSource,
        state: "not_available",
        reason: EUI_METRICS.has(metric)
          ? `Measured energy covers a partial year: ${detail}${skipped}; annual site EUI requires all 12 compared months.`
          : `Measured energy covers a partial year: ${detail}${skipped}; pass allowPartialYear: true to report partial-year totals over compared months.`,
      };
    }

    const measuredKwh = rows.reduce((s, r) => s + r.measuredKwh, 0);
    const predictedKwh = rows.reduce((s, r) => s + r.predictedKwh, 0);
    const gapKwh = measuredKwh - predictedKwh;
    const minMonths = Math.min(...rows.map((r) => r.monthsCompared));
    const allFull = rows.every((r) => r.fullYear);
    const monthsNote = allFull ? "12 of 12 months" : `${minMonths} of 12 months (partial year)`;
    const weatherNote = cmp.weatherMismatch ? "not weather-adjusted" : "same weather year";

    switch (metric) {
      case "total_kwh":
        return {
          ...base,
          source: summarizeSource(cmp, fuelScope, monthsNote, weatherNote),
          state: "computed",
          value: fixed(measuredKwh),
          unit: "kWh",
        };
      case "predicted_kwh":
        return {
          ...base,
          source: summarizeSource(cmp, fuelScope, monthsNote, weatherNote),
          state: "computed",
          value: fixed(predictedKwh),
          unit: "kWh",
        };
      case "gap_kwh":
        return {
          ...base,
          source: summarizeSource(cmp, fuelScope, monthsNote, weatherNote),
          state: "computed",
          value: fixed(gapKwh),
          unit: "kWh",
        };
      case "gap_pct": {
        if (!(predictedKwh > 0)) {
          return {
            ...base,
            source: summarizeSource(cmp, fuelScope, monthsNote, weatherNote),
            state: "not_available",
            reason: "Predicted energy is zero; percentage gap is undefined.",
          };
        }
        return {
          ...base,
          source: summarizeSource(cmp, fuelScope, monthsNote, weatherNote),
          state: "computed",
          value: fixed((gapKwh / predictedKwh) * 100),
          unit: "%",
        };
      }
      case "site_eui_kwh_per_m2":
      case "site_eui_kbtu_per_ft2": {
        const eui = euiValue(measuredKwh, conditionedAreaM2, metric === "site_eui_kbtu_per_ft2");
        return {
          ...base,
          source: summarizeSource(cmp, fuelScope, monthsNote, `${weatherNote}; ${eui.areaNote}`),
          state: "computed",
          value: eui.value,
          unit: eui.unit,
        };
      }
      case "gap_eui_kwh_per_m2":
      case "gap_eui_kbtu_per_ft2": {
        const eui = euiValue(gapKwh, conditionedAreaM2, metric === "gap_eui_kbtu_per_ft2");
        return {
          ...base,
          source: summarizeSource(cmp, fuelScope, monthsNote, `${weatherNote}; ${eui.areaNote}`),
          state: "computed",
          value: eui.value,
          unit: eui.unit,
        };
      }
      default:
        return {
          ...base,
          source: defaultSource,
          state: "not_available",
          reason: `Unsupported measured energy metric "${metric}".`,
        };
    }
  },
};
