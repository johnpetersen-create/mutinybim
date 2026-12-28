// SPDX-License-Identifier: Apache-2.0
import type { Measure } from "@permitzip/bim-units";
import {
  MEASURED_ENERGY_SHEET_ID,
  compareMeasuredEnergyInModel,
  measuredEnergyBlockOptions,
  type MeasuredEnergyComparison,
  type MeasuredSeries,
  type PredictedRun,
} from "@permitzip/bim-pack-thermal";
import type { ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptReadError } from "./slice";
import { ScriptBuildError, onCompleteWorking, onWorking, sliceOf } from "./working";

export type {
  MeasuredEnergyAnnual,
  MeasuredEnergyComparison,
  MeasuredEnergyFuel,
  MeasuredEnergyMeter,
  MeasuredEnergyMonth,
  MeasuredEnergySkipped,
  MeasuredEnergySource,
  MeasuredEnergyUnit,
  MeasuredEnergyWithheld,
  MeasuredReading,
  MeasuredSeries,
  PredictedFuelSeries,
  PredictedRun,
  ReadingSource,
} from "@permitzip/bim-pack-thermal";

/** What `thermal.compareMeasured` lines up: a prediction and one or more measured meter series. */
export interface CompareMeasuredSpec {
  /** A run's monthly results per fuel, or `"model_estimate"` for the model's analytical annual estimate (reads the whole model). */
  readonly predicted: PredictedRun | "model_estimate";
  /** One or more meter series of one calendar year. */
  readonly measured: readonly MeasuredSeries[];
}
const COMPARE_MEASURED = knownOptionKeys<CompareMeasuredSpec>({ predicted: true, measured: true });

/** Where `documents.placeMeasuredEnergy` puts the live block, and the one series it holds. */
export interface PlaceMeasuredEnergySpec {
  readonly measured: MeasuredSeries;
  readonly at: { readonly x: Measure; readonly y: Measure };
  readonly title?: string;
  readonly id?: string;
}
const PLACE_MEASURED = knownOptionKeys<PlaceMeasuredEnergySpec>({ measured: true, at: true, title: true, id: true });
/** The longest text a block option holds. */
const BLOCK_OPTION_MAX = 400;

function words(helper: string, err: unknown): ScriptBuildError {
  return new ScriptBuildError(`${helper}: ${err instanceof Error ? err.message : String(err)}`);
}

function checkSpec(helper: string, spec: unknown, shape: string): asserts spec is Record<string, unknown> {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw new ScriptBuildError(`${helper}(ctx, spec) takes your script's ctx, then ${shape}.`);
}

/**
 * Measured energy against predicted, month by month and per fuel, with the source of every reading compared.
 * Missing months are skipped and named, never zero. Nothing is written.
 */
export function compareMeasured(ctx: ScriptContext, spec: CompareMeasuredSpec): MeasuredEnergyComparison {
  const helper = "thermal.compareMeasured";
  checkSpec(helper, spec, "{ predicted, measured }");
  assertKnownOptions(spec, COMPARE_MEASURED, helper);
  const run = (model: Parameters<typeof compareMeasuredEnergyInModel>[0]) => {
    try {
      const { reads: _reads, ...cmp } = compareMeasuredEnergyInModel(model, spec);
      return { cmp, missing: cmp.meters.flatMap((m) => (m.element && "missing" in m.element ? [m.element.id] : [])) };
    } catch (err) {
      throw words(helper, err);
    }
  };
  if (spec.predicted === "model_estimate") {
    return onCompleteWorking(ctx, helper, (model) => run(model).cmp,
      `${helper} with predicted "model_estimate" reads the whole model: every space, window and unit. Set reads: { all: true } and run the script again.`);
  }
  const { cmp, missing } = onWorking(ctx, helper, run);
  // A meter left out of a partial read is not a deleted meter.
  const slice = sliceOf(ctx);
  if (missing.length > 0 && slice && slice.complete !== true) {
    throw new ScriptReadError(`${helper}: the script's reads don't include the meter element ${missing.map((id) => `"${id}"`).join(", ")}. Add ${missing.length === 1 ? "it" : "them"} to reads.ids by element ID and run the script again.`);
  }
  return cmp;
}

/** The block options `documents.placeMeasuredEnergy` stores for one series. */
export function placeMeasuredEnergySpec(helper: string, spec: PlaceMeasuredEnergySpec): { readonly options: Record<string, string | number>; readonly spec: PlaceMeasuredEnergySpec } {
  checkSpec(helper, spec, "{ measured, at }");
  assertKnownOptions(spec, PLACE_MEASURED, helper);
  const at: unknown = spec.at;
  if (!at || typeof at !== "object") throw new ScriptBuildError(`${helper}: at is { x, y } on the sheet, as units.mm(…).`);
  if (Array.isArray(spec.measured)) throw new ScriptBuildError(`${helper}: measured is one series; place one block per meter.`);
  let options: Record<string, string | number>;
  try {
    options = measuredEnergyBlockOptions(spec.measured);
  } catch (err) {
    throw words(helper, err);
  }
  for (const [k, v] of Object.entries(options)) {
    if (typeof v === "string" && v.length > BLOCK_OPTION_MAX) throw new ScriptBuildError(`${helper}: ${k} is ${v.length} characters; a block option holds ${BLOCK_OPTION_MAX}.`);
  }
  return { options, spec };
}

export { MEASURED_ENERGY_SHEET_ID };
