// SPDX-License-Identifier: Apache-2.0
import type { Measure } from "@permitzip/bim-units";
import {
  DESIGN_VALUE_SHEET_ID,
  DESIGN_VALUE_SHEET_KEYS,
  DESIGN_VALUE_SHEET_SHOW_AMOUNTS,
  designValueLedger,
  readDesignValueDecisions,
  readDesignValueEnergyPrice,
  type CompareScenariosOptions,
  type DesignValueDecisionInput,
  type DesignValueEnergyPrice,
  type DesignValueLedger,
} from "@permitzip/bim-pack-thermal";
import type { CostSourceDef, ReaderParty } from "@permitzip/bim-kernel";
import type { ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptBuildError, onCompleteWorking } from "./working";

export type {
  DesignValueColumn,
  DesignValueDecisionInput,
  DesignValueEnergy,
  DesignValueEnergyCost,
  DesignValueEnergyPrice,
  DesignValueFirstCost,
  DesignValueLedger,
  DesignValueNotCompared,
  DesignValuePayback,
  DesignValueRecord,
  DesignValueRow,
  DesignValueTotal,
} from "@permitzip/bim-pack-thermal";

/** What `documents.designValue` reads: the decisions, and your own price book and energy prices. */
export interface DesignValueSpec {
  /** One to four decisions: `{ recordId, label?, from, to }`, each side `"model"` or a `ScenarioOverlay`. */
  readonly decisions: readonly DesignValueDecisionInput[];
  /** Your own price book, read in memory only. Without it first cost and payback are "not compared". */
  readonly cost?: { readonly source: CostSourceDef; readonly reader?: ReaderParty };
  /** Your own energy prices per kWh, read in memory only. Without them energy cost and payback are "not compared". */
  readonly energyPrice?: DesignValueEnergyPrice;
  /** Passed to `thermal.compareScenarios` as is (supplied EnergyPlus reports). */
  readonly energy?: CompareScenariosOptions;
}
const SPEC_KEYS = knownOptionKeys<DesignValueSpec>({ decisions: true, cost: true, energyPrice: true, energy: true });
const COST_KEYS = knownOptionKeys<NonNullable<DesignValueSpec["cost"]>>({ source: true, reader: true });

/** Where and how `documents.placeDesignValue` puts the live block. */
export interface PlaceDesignValueSpec {
  /** One to four decisions, stored on the block as JSON (each at most 400 characters). */
  readonly decisions: readonly DesignValueDecisionInput[];
  readonly at: { readonly x: Measure; readonly y: Measure };
  /** Stored on the block and printed: give it only with `showAmounts: true`. Label made-up prices in the sheet's notes. */
  readonly energyPrice?: DesignValueEnergyPrice;
  /** Prints energy cost and payback. Default false: amounts read "not shown". */
  readonly showAmounts?: boolean;
  readonly title?: string;
  readonly id?: string;
}
const PLACE_KEYS = knownOptionKeys<PlaceDesignValueSpec>({ decisions: true, at: true, energyPrice: true, showAmounts: true, title: true, id: true });
/** The longest text a block option holds. */
const BLOCK_OPTION_MAX = 400;

function words(helper: string, err: unknown): ScriptBuildError {
  return new ScriptBuildError(`${helper}: ${err instanceof Error ? err.message : String(err)}`);
}

function checkSpec(helper: string, spec: unknown): asserts spec is Record<string, unknown> {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw new ScriptBuildError(`${helper}(ctx, spec) takes your script's ctx, then { decisions, … }.`);
}

/**
 * Each design decision's first cost, annual energy, annual energy cost and simple payback, read from
 * one model revision. Each column is an existing read; nothing is written and no price is stored.
 */
export function designValue(ctx: ScriptContext, spec: DesignValueSpec): DesignValueLedger {
  const helper = "documents.designValue";
  checkSpec(helper, spec);
  assertKnownOptions(spec, SPEC_KEYS, helper);
  try {
    readDesignValueDecisions(spec.decisions);
    readDesignValueEnergyPrice(spec.energyPrice);
  } catch (err) {
    throw words(helper, err);
  }
  if (spec.cost !== undefined) {
    const c: unknown = spec.cost;
    if (!c || typeof c !== "object" || Array.isArray(c)) throw new ScriptBuildError(`${helper}: cost is { source, reader? } with your own CostSourceDef.`);
    assertKnownOptions(spec.cost, COST_KEYS, `${helper} cost`);
    const source: unknown = spec.cost.source;
    if (!source || typeof source !== "object" || typeof Reflect.get(source, "id") !== "string" || typeof Reflect.get(source, "rates") !== "function") {
      throw new ScriptBuildError(`${helper}: cost.source must be a CostSourceDef (an id, a party and a rates() function).`);
    }
    if (spec.cost.reader !== undefined && (typeof spec.cost.reader !== "string" || spec.cost.reader.trim() === "")) throw new ScriptBuildError(`${helper}: cost.reader is a party id; leave it out to read as the book's own party.`);
  }
  if (spec.energy !== undefined && (!spec.energy || typeof spec.energy !== "object" || Array.isArray(spec.energy))) throw new ScriptBuildError(`${helper}: energy is an options object for thermal.compareScenarios.`);
  return onCompleteWorking(ctx, helper, (model) =>
    designValueLedger(model, {
      decisions: spec.decisions,
      ...(spec.cost !== undefined ? { cost: spec.cost } : {}),
      ...(spec.energyPrice !== undefined ? { energyPrice: spec.energyPrice } : {}),
      ...(spec.energy !== undefined ? { energy: spec.energy } : {}),
    }),
  `${helper} reads the whole model: energy and first cost read every space, window and unit. Set reads: { all: true } and run the script again.`);
}

/** The block options `documents.placeDesignValue` stores: `decision1` … `decision4` as JSON, then the price and `showAmounts` when given. */
export function designValueBlockOptions(helper: string, spec: PlaceDesignValueSpec): Record<string, string | number | boolean> {
  let price: DesignValueEnergyPrice | undefined;
  try {
    readDesignValueDecisions(spec.decisions);
    price = readDesignValueEnergyPrice(spec.energyPrice);
  } catch (err) {
    throw words(helper, err);
  }
  if (spec.showAmounts !== undefined && typeof spec.showAmounts !== "boolean") throw new ScriptBuildError(`${helper}: showAmounts is true or false.`);
  if (price && spec.showAmounts !== true) throw new ScriptBuildError(`${helper}: energyPrice is stored on the block and printed on the sheet. Pass showAmounts: true to opt in, or leave energyPrice out.`);
  const out: Record<string, string | number | boolean> = {};
  spec.decisions.forEach((d, i) => {
    const json = JSON.stringify(d);
    if (json.length > BLOCK_OPTION_MAX) {
      throw new ScriptBuildError(`${helper}: decision "${d.recordId}" is ${json.length} characters as JSON; a block option holds ${BLOCK_OPTION_MAX}. Use selectors (where: { classId }) instead of one override per element, and a short label.`);
    }
    out[DESIGN_VALUE_SHEET_KEYS[i] ?? `decision${i + 1}`] = json;
  });
  if (price) {
    out.currency = price.currency;
    if (price.electricityPerKwh !== undefined) out.electricityPerKwh = price.electricityPerKwh;
    if (price.fuelPerKwh !== undefined) out.fuelPerKwh = price.fuelPerKwh;
  }
  if (spec.showAmounts === true) out[DESIGN_VALUE_SHEET_SHOW_AMOUNTS] = true;
  return out;
}

export function placeDesignValueSpec(helper: string, spec: PlaceDesignValueSpec): { readonly options: Record<string, string | number | boolean>; readonly spec: PlaceDesignValueSpec } {
  checkSpec(helper, spec);
  assertKnownOptions(spec, PLACE_KEYS, helper);
  const at: unknown = spec.at;
  if (!at || typeof at !== "object") throw new ScriptBuildError(`${helper}: at is { x, y } on the sheet, as units.mm(…).`);
  return { options: designValueBlockOptions(helper, spec), spec };
}

export { DESIGN_VALUE_SHEET_ID };
