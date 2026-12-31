// SPDX-License-Identifier: Apache-2.0
import type { Measure } from "@permitzip/bim-units";
import { parseCommand } from "@permitzip/bim-kernel";
import {
  MEASURED_ENERGY_RECORD_KIND,
  MEASURED_ENERGY_SHEET_ID,
  SAVE_MEASURED_ENERGY_COMMAND_TYPE,
  compareMeasuredEnergyInModel,
  measuredEnergyBlockOptions,
  measuredEnergyRecordBlockOptions,
  measuredEnergyRecordsOf,
  readMeasuredSeries,
  type MeasuredEnergyComparison,
  type MeasuredEnergyFuel,
  type MeasuredEnergyRecord,
  type MeasuredSeries,
  type PredictedRun,
  type WeatherNormalizationInput,
} from "@permitzip/bim-pack-thermal";
import type { ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { ScriptBuildError, onCompleteWorking, onWorking, sliceOf } from "./working";

export type {
  DegreeDayUnit,
  MeasuredEnergyAnnual,
  MeasuredEnergyComparison,
  MeasuredEnergyFuel,
  MeasuredEnergyMeter,
  MeasuredEnergyMeterBreakdown,
  MeasuredEnergyMeterMonthBreakdown,
  MeasuredEnergyMonth,
  MeasuredEnergyRecord,
  MeasuredEnergyRecordRef,
  MeasuredEnergyRevisionEntry,
  MeasuredEnergySharedMeter,
  MeasuredEnergySkipped,
  MeasuredEnergySource,
  MeasuredEnergySystemBreakdown,
  MeasuredEnergySystemLinkSource,
  MeasuredEnergySystemMonthBreakdown,
  MeasuredEnergySystemRef,
  MeasuredEnergyUnit,
  MeasuredEnergyUnlinkedMeter,
  MeasuredEnergyWeatherNormalization,
  MeasuredEnergyWithheld,
  MeasuredReading,
  MeasuredSeries,
  PredictedFuelSeries,
  PredictedRun,
  ReadingSource,
  WeatherNormalizationFuelConfig,
  WeatherNormalizationInput,
  WeatherNormalizationMode,
  WeatherNormalizationTarget,
  WeatherNormalizedAnnual,
  WeatherNormalizedMonth,
} from "@permitzip/bim-pack-thermal";

/** What `thermal.compareMeasured` lines up: a prediction, measured meter series (inline and/or stored records), and optional degree-day weather normalization. */
export interface CompareMeasuredSpec {
  /** A run's monthly results per fuel, or `"model_estimate"` for the model's analytical annual estimate (reads the whole model). */
  readonly predicted: PredictedRun | "model_estimate";
  /** One or more inline meter series of one calendar year. Optional when `recordIds` or `includeStored: true` supplies stored records. */
  readonly measured?: readonly MeasuredSeries[];
  /** Specific stored `mechanical.measured_energy` record IDs in the model to include. */
  readonly recordIds?: readonly string[];
  /** When true, include all live stored `mechanical.measured_energy` records in the model. */
  readonly includeStored?: boolean;
  /** Optional opt-in degree-day weather normalization using caller-supplied monthly HDD/CDD. */
  readonly weatherNormalization?: WeatherNormalizationInput;
}
const COMPARE_MEASURED = knownOptionKeys<CompareMeasuredSpec>({
  predicted: true,
  measured: true,
  recordIds: true,
  includeStored: true,
  weatherNormalization: true,
});

/** What `thermal.saveMeasuredSeries` saves as a versioned `mechanical.measured_energy` model record. */
export interface SaveMeasuredSeriesSpec {
  /** Optional record ID; defaults to a generated `me-*` ID. Pass an existing record ID to update it as the next version. */
  readonly id?: string;
  /** Optimistic concurrency guard: `null` expects a new record; integer >= 0 expects the current element version. */
  readonly expectedVersion?: number | null;
  /** The measured series to store, preserving every reading's source pointer and explicit `null` missing months. */
  readonly series: MeasuredSeries;
  /** Optional revision note explaining what changed (e.g. "Added August utility bill"). */
  readonly note?: string;
  /** Optional ISO date or datetime when recorded. */
  readonly recordedAt?: string;
}
const SAVE_MEASURED = knownOptionKeys<SaveMeasuredSeriesSpec>({
  id: true,
  expectedVersion: true,
  series: true,
  note: true,
  recordedAt: true,
});

export interface SavedMeasuredSeriesResult {
  readonly id: string;
  readonly fuel: MeasuredEnergyFuel;
  readonly year: number;
  readonly meter: string | { readonly element: string };
}

/** Where `documents.placeMeasuredEnergy` puts the live block, and either an inline series or a stored `recordId`, with optional degree-day weather normalization. */
export interface PlaceMeasuredEnergySpec {
  /** One inline meter series, stored on the block. Mutually exclusive with `recordId`. */
  readonly measured?: MeasuredSeries;
  /** ID of a stored `mechanical.measured_energy` model record so updating the record reprints the live block. Mutually exclusive with `measured`. */
  readonly recordId?: string;
  /** Optional opt-in degree-day weather normalization using caller-supplied monthly HDD/CDD. */
  readonly weatherNormalization?: WeatherNormalizationInput;
  readonly at: { readonly x: Measure; readonly y: Measure };
  readonly title?: string;
  readonly id?: string;
}
const PLACE_MEASURED = knownOptionKeys<PlaceMeasuredEnergySpec>({
  measured: true,
  recordId: true,
  weatherNormalization: true,
  at: true,
  title: true,
  id: true,
});
/** The longest text a block option holds. */
const BLOCK_OPTION_MAX = 400;

function words(helper: string, err: unknown): ScriptBuildError {
  return new ScriptBuildError(`${helper}: ${err instanceof Error ? err.message : String(err)}`);
}

function checkSpec(helper: string, spec: unknown, shape: string): asserts spec is Record<string, unknown> {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw new ScriptBuildError(`${helper}(ctx, spec) takes your script's ctx, then ${shape}.`);
}

/**
 * Saves or updates a versioned `mechanical.measured_energy` record in the model,
 * preserving every reading's source pointer and explicit `null` missing months.
 */
export function saveMeasuredSeries(ctx: ScriptContext, spec: SaveMeasuredSeriesSpec): SavedMeasuredSeriesResult {
  const helper = "thermal.saveMeasuredSeries";
  checkSpec(helper, spec, "{ series, id?, expectedVersion?, note?, recordedAt? }");
  assertKnownOptions(spec, SAVE_MEASURED, helper);
  let parsedSeries: ReturnType<typeof readMeasuredSeries>;
  try {
    parsedSeries = readMeasuredSeries(spec.series, "series");
  } catch (err) {
    throw words(helper, err);
  }
  if (parsedSeries.year === undefined) {
    throw new ScriptBuildError(`${helper}: series must include at least one "YYYY-MM" month key (even if null) so its calendar year is recorded.`);
  }
  const id = spec.id !== undefined ? spec.id.trim() : ctx.id("me");
  if (!id) throw new ScriptBuildError(`${helper}: id must be non-empty text.`);
  const raw = {
    type: SAVE_MEASURED_ENERGY_COMMAND_TYPE,
    id,
    ...(spec.expectedVersion !== undefined ? { expectedVersion: spec.expectedVersion } : {}),
    series: spec.series,
    ...(spec.note !== undefined ? { note: spec.note } : {}),
    ...(spec.recordedAt !== undefined ? { recordedAt: spec.recordedAt } : {}),
  };
  const checked = parseCommand(raw);
  if (!checked.success) throw new ScriptBuildError(`${helper}: ${checked.error.issues[0]?.message ?? "invalid measured energy record"}`);
  ctx.edit(checked.data);
  return {
    id,
    fuel: parsedSeries.fuel,
    year: parsedSeries.year,
    meter: parsedSeries.element !== undefined ? { element: parsedSeries.element } : parsedSeries.label,
  };
}

/**
 * Reads all live versioned `mechanical.measured_energy` records stored in the model.
 */
export function listMeasuredSeries(ctx: ScriptContext): readonly MeasuredEnergyRecord[] {
  const helper = "thermal.listMeasuredSeries";
  const slice = sliceOf(ctx);
  if (slice && !slice.complete && !sliceHoldsAll(slice, MEASURED_ENERGY_RECORD_KIND)) {
    throw new ScriptReadError(`${helper}: the script's reads don't include all "${MEASURED_ENERGY_RECORD_KIND}" records. Add "${MEASURED_ENERGY_RECORD_KIND}" to reads.kinds (or use reads: { all: true }) and run again.`);
  }
  return onWorking(ctx, helper, (model) => measuredEnergyRecordsOf(model.elements));
}

/**
 * Measured energy against predicted, month by month and per fuel, with the source of every reading compared,
 * optional stored record lookup, optional opt-in degree-day weather normalization, and per-`mep_system` breakdowns.
 * Missing months are skipped and named, never zero. Nothing is written.
 */
export function compareMeasured(ctx: ScriptContext, spec: CompareMeasuredSpec): MeasuredEnergyComparison {
  const helper = "thermal.compareMeasured";
  checkSpec(helper, spec, "{ predicted, measured?, recordIds?, includeStored?, weatherNormalization? }");
  assertKnownOptions(spec, COMPARE_MEASURED, helper);
  const slice = sliceOf(ctx);
  if (spec.includeStored === true && slice && !slice.complete && !sliceHoldsAll(slice, MEASURED_ENERGY_RECORD_KIND)) {
    throw new ScriptReadError(`${helper}: includeStored reads all "${MEASURED_ENERGY_RECORD_KIND}" records. Add "${MEASURED_ENERGY_RECORD_KIND}" to reads.kinds (or use reads: { all: true }) and run again.`);
  }
  const run = (model: Parameters<typeof compareMeasuredEnergyInModel>[0]) => {
    if (Array.isArray(spec.recordIds) && slice && !slice.complete && !sliceHoldsAll(slice, MEASURED_ENERGY_RECORD_KIND)) {
      const missingRecs = spec.recordIds.filter((rid) => typeof rid === "string" && !model.elements[rid]);
      if (missingRecs.length > 0) {
        throw new ScriptReadError(
          `${helper}: the script's reads don't include stored record ${missingRecs.map((id) => `"${id}"`).join(", ")}. Add "${MEASURED_ENERGY_RECORD_KIND}" to reads.kinds or add the IDs to reads.ids and run again.`,
        );
      }
    }
    try {
      const { reads: _reads, ...cmp } = compareMeasuredEnergyInModel(model, spec);
      return { cmp, missing: cmp.meters.flatMap((m) => (m.element && "missing" in m.element ? [m.element.id] : [])) };
    } catch (err) {
      throw words(helper, err);
    }
  };
  if (spec.predicted === "model_estimate") {
    return onCompleteWorking(
      ctx,
      helper,
      (model) => run(model).cmp,
      `${helper} with predicted "model_estimate" reads the whole model: every space, window and unit. Set reads: { all: true } and run the script again.`,
    );
  }
  const { cmp, missing } = onWorking(ctx, helper, run);
  // A meter left out of a partial read is not a deleted meter.
  if (missing.length > 0 && slice && slice.complete !== true) {
    throw new ScriptReadError(`${helper}: the script's reads don't include the meter element ${missing.map((id) => `"${id}"`).join(", ")}. Add ${missing.length === 1 ? "it" : "them"} to reads.ids by element ID and run the script again.`);
  }
  return cmp;
}

/** The block options `documents.placeMeasuredEnergy` stores for one series or stored record. */
export function placeMeasuredEnergySpec(helper: string, spec: PlaceMeasuredEnergySpec): { readonly options: Record<string, string | number>; readonly spec: PlaceMeasuredEnergySpec } {
  checkSpec(helper, spec, "{ measured | recordId, at, weatherNormalization?, title?, id? }");
  assertKnownOptions(spec, PLACE_MEASURED, helper);
  const at: unknown = spec.at;
  if (!at || typeof at !== "object") throw new ScriptBuildError(`${helper}: at is { x, y } on the sheet, as units.mm(…).`);
  const hasMeasured = spec.measured !== undefined;
  const hasRecordId = spec.recordId !== undefined;
  if (hasMeasured === hasRecordId) {
    throw new ScriptBuildError(`${helper}: give exactly one of measured (inline series) or recordId (stored mechanical.measured_energy record ID).`);
  }
  let options: Record<string, string | number>;
  try {
    if (hasRecordId) {
      options = measuredEnergyRecordBlockOptions(spec.recordId as string, spec.weatherNormalization);
    } else {
      if (Array.isArray(spec.measured)) throw new ScriptBuildError(`${helper}: measured is one series; place one block per meter.`);
      options = measuredEnergyBlockOptions(spec.measured as MeasuredSeries, spec.weatherNormalization);
    }
  } catch (err) {
    if (err instanceof ScriptBuildError) throw err;
    throw words(helper, err);
  }
  for (const [k, v] of Object.entries(options)) {
    if (typeof v === "string" && v.length > BLOCK_OPTION_MAX) throw new ScriptBuildError(`${helper}: ${k} is ${v.length} characters; a block option holds ${BLOCK_OPTION_MAX}.`);
  }
  return { options, spec };
}

export { MEASURED_ENERGY_SHEET_ID };
