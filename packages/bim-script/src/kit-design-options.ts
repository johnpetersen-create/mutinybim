// SPDX-License-Identifier: Apache-2.0
import type { Measure } from "@permitzip/bim-units";
import {
  DESIGN_OPTION_SHEET_ID,
  DESIGN_OPTION_SHEET_KEYS,
  compareDesignOptions,
  readDesignOptionCarbonInput,
  readDesignOptionMaintenanceInput,
  readDesignOptionMetrics,
  readDesignOptions,
  type CompareScenariosOptions,
  type DesignOptionCarbonInput,
  type DesignOptionComparison,
  type DesignOptionMaintenanceInput,
  type DesignOptionMetric,
} from "@permitzip/bim-pack-thermal";
import type { CostSourceDef, ReaderParty, ScenarioOverlay } from "@permitzip/bim-kernel";
import type { ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptBuildError, onCompleteWorking } from "./working";

export type {
  DesignOptionCarbon,
  DesignOptionCarbonCoverage,
  DesignOptionCarbonCoverageStatus,
  DesignOptionCarbonFactor,
  DesignOptionCarbonInput,
  DesignOptionCarbonLine,
  DesignOptionCarbonSource,
  DesignOptionComparison,
  DesignOptionCost,
  DesignOptionEnergy,
  DesignOptionMaintenance,
  DesignOptionMaintenanceCost,
  DesignOptionMaintenanceCoverage,
  DesignOptionMaintenanceCoverageStatus,
  DesignOptionMaintenanceInput,
  DesignOptionMaintenanceMode,
  DesignOptionMaintenanceRate,
  DesignOptionMetric,
  DesignOptionNotCompared,
  DesignOptionRow,
} from "@permitzip/bim-pack-thermal";

/** What `checks.compareOptions` compares: the baseline and one to four options, on the metrics named. */
export interface CompareOptionsSpec {
  /** One to four `ScenarioOverlay` options, each with its own `scenario.id` (not "baseline"). */
  readonly options: readonly ScenarioOverlay[];
  /** Default `["energy", "quantities", "cost"]`, plus `"carbon"` when `carbon` is given and `"maintenance"` when `maintenance` is given. */
  readonly metrics?: readonly DesignOptionMetric[];
  /** Your own price book, read in memory only. Without it, cost is "not compared". */
  readonly cost?: { readonly source: CostSourceDef; readonly reader?: ReaderParty };
  /** Passed to `thermal.compareScenarios` as is (tariffs, supplied EnergyPlus reports). */
  readonly energy?: CompareScenariosOptions;
  /** Your own embodied carbon factor source, read in memory only. Without it, carbon is "not compared". */
  readonly carbon?: DesignOptionCarbonInput;
  /** Optional handover asset filter and/or your own maintenance rates (read in memory only, never stored). */
  readonly maintenance?: DesignOptionMaintenanceInput;
}
const COMPARE_OPTIONS = knownOptionKeys<CompareOptionsSpec>({ options: true, metrics: true, cost: true, energy: true, carbon: true, maintenance: true });
const COST_OPTIONS = knownOptionKeys<NonNullable<CompareOptionsSpec["cost"]>>({ source: true, reader: true });

/** Where and how `documents.placeOptionComparison` puts the live block. */
export interface PlaceOptionComparisonSpec {
  /** One to four `ScenarioOverlay` options, stored on the block as JSON (each at most 400 characters). */
  readonly options: readonly ScenarioOverlay[];
  readonly at: { readonly x: Measure; readonly y: Measure };
  readonly title?: string;
  readonly id?: string;
}
const PLACE_OPTIONS = knownOptionKeys<PlaceOptionComparisonSpec>({ options: true, at: true, title: true, id: true });
/** The longest text a block option holds. */
const BLOCK_OPTION_MAX = 400;

function words(helper: string, err: unknown): ScriptBuildError {
  return new ScriptBuildError(`${helper}: ${err instanceof Error ? err.message : String(err)}`);
}

function checkSpec(helper: string, spec: unknown): asserts spec is Record<string, unknown> {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw new ScriptBuildError(`${helper}(ctx, spec) takes your script's ctx, then { options, … }.`);
}

/**
 * The baseline and each option side by side on energy, quantities and cost, read from one model revision.
 * Each column is an existing read; nothing is written.
 */
export function compareOptions(ctx: ScriptContext, spec: CompareOptionsSpec): DesignOptionComparison {
  const helper = "checks.compareOptions";
  checkSpec(helper, spec);
  assertKnownOptions(spec, COMPARE_OPTIONS, helper);
  try {
    readDesignOptions(spec.options);
    readDesignOptionMetrics(spec.metrics);
    readDesignOptionCarbonInput(spec.carbon);
    readDesignOptionMaintenanceInput(spec.maintenance);
  } catch (err) {
    throw words(helper, err);
  }
  if (spec.cost !== undefined) {
    const c: unknown = spec.cost;
    if (!c || typeof c !== "object" || Array.isArray(c)) throw new ScriptBuildError(`${helper}: cost is { source, reader? } with your own CostSourceDef.`);
    assertKnownOptions(spec.cost, COST_OPTIONS, `${helper} cost`);
    const source: unknown = spec.cost.source;
    if (!source || typeof source !== "object" || typeof Reflect.get(source, "id") !== "string" || typeof Reflect.get(source, "rates") !== "function") {
      throw new ScriptBuildError(`${helper}: cost.source must be a CostSourceDef (an id, a party and a rates() function).`);
    }
    if (spec.cost.reader !== undefined && (typeof spec.cost.reader !== "string" || spec.cost.reader.trim() === "")) throw new ScriptBuildError(`${helper}: cost.reader is a party id; leave it out to read as the book's own party.`);
  }
  if (spec.energy !== undefined && (!spec.energy || typeof spec.energy !== "object" || Array.isArray(spec.energy))) throw new ScriptBuildError(`${helper}: energy is an options object for thermal.compareScenarios.`);
  return onCompleteWorking(ctx, helper, (model) =>
    compareDesignOptions(model, {
      options: spec.options,
      ...(spec.metrics !== undefined ? { metrics: spec.metrics } : {}),
      ...(spec.cost !== undefined ? { cost: spec.cost } : {}),
      ...(spec.energy !== undefined ? { energy: spec.energy } : {}),
      ...(spec.carbon !== undefined ? { carbon: spec.carbon } : {}),
      ...(spec.maintenance !== undefined ? { maintenance: spec.maintenance } : {}),
    }),
  `${helper} compares the whole model: energy, quantities, cost, embodied carbon and maintenance read every space, window, layer and unit. Set reads: { all: true } and run the script again.`);
}

/** The block options `documents.placeOptionComparison` stores: `option1` … `option4`, each a stored overlay as JSON. */
export function optionComparisonBlockOptions(helper: string, options: unknown): Record<string, string> {
  let overlays: ScenarioOverlay[];
  try {
    overlays = readDesignOptions(options);
  } catch (err) {
    throw words(helper, err);
  }
  const out: Record<string, string> = {};
  overlays.forEach((o, i) => {
    const { kept, ...own } = o;
    const json = JSON.stringify({ ...(kept ?? {}), ...own });
    if (json.length > BLOCK_OPTION_MAX) {
      throw new ScriptBuildError(`${helper}: option "${o.scenario.id}" is ${json.length} characters as JSON; a block option holds ${BLOCK_OPTION_MAX}. Use selectors (where: { classId }) instead of one override per element.`);
    }
    out[DESIGN_OPTION_SHEET_KEYS[i] ?? `option${i + 1}`] = json;
  });
  return out;
}

export function placeOptionComparisonSpec(helper: string, spec: PlaceOptionComparisonSpec): { readonly options: Record<string, string>; readonly spec: PlaceOptionComparisonSpec } {
  checkSpec(helper, spec);
  assertKnownOptions(spec, PLACE_OPTIONS, helper);
  const at: unknown = spec.at;
  if (!at || typeof at !== "object") throw new ScriptBuildError(`${helper}: at is { x, y } on the sheet, as units.mm(…).`);
  return { options: optionComparisonBlockOptions(helper, spec.options), spec };
}

export { DESIGN_OPTION_SHEET_ID };
