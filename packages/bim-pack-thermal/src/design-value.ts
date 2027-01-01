// SPDX-License-Identifier: Apache-2.0
import {
  applyScenarioOverlay,
  evaluateAnnualMaintenanceDelta,
  evaluateEmbodiedCarbonDelta,
  isDeterminationRecord,
  phaseWorkScope,
  quantityDeltasBetween,
  readEmbodiedCarbonSource,
  readMaintenanceCostSource,
  readScenarioOverlay,
  unitSystemOf,
  type ElementId,
  type EmbodiedCarbonCoverage,
  type EmbodiedCarbonFactorRef,
  type EmbodiedCarbonSource,
  type EmbodiedCarbonUnfactored,
  type MaintenanceCostSource,
  type ModelState,
  type QuantityDeltaEvidence,
  type ScenarioOverlay,
} from "@permitzip/bim-kernel";
import {
  BASELINE_OPTION_ID,
  compareDesignOptions,
  priceDesignOptions,
  overlayDigest,
  type DesignOptionCostInput,
  type DesignOptionEnergy,
  type DesignOptionRow,
} from "./design-options";
import type { CompareScenariosOptions } from "./epjson/annual-and-scenarios";

/**
 * A design value ledger (#2296): what each design decision the person picks
 * changed, in first cost, annual energy, annual energy cost, simple payback,
 * EN 15978 A1–A3 embodied carbon (#2147), and annual maintenance cost from
 * handover fields (#2263). Each decision names its Storybook record and the
 * two states it was chosen between: the model as it stands (`"model"`) or a
 * `ScenarioOverlay` on it. Every figure is an existing read: energy is
 * `thermal.compareScenarios`, quantities are `quantityDeltasBetween`, first
 * cost is the caller's own price book on both sides, carbon is the caller's
 * own A1–A3 factor source over layers/takeoff for what the job builds (as
 * first cost is: what was there before the job is neither), and maintenance is the caller's
 * own service rates over handover `maintenance_tasks`. Energy prices, cost
 * books and maintenance rates are private to the caller and never stored in
 * the model by default.
 *
 * A column that can't be read for a decision is `notCompared` with the
 * reason, never a zero. Payback with no saving is reported as such, never as
 * an infinite number of years. Totals add only the decisions compared on that
 * column and name the rest. There is no blended value score.
 */

/** The most decisions one ledger reads: each can take two energy runs. */
export const MAX_DESIGN_VALUE_DECISIONS = 4;
/** A decision side that is the model as it stands, not an overlay. */
export const DESIGN_VALUE_MODEL_SIDE = "model";

export const DESIGN_VALUE_COLUMNS = ["quantities", "firstCost", "annualEnergy", "annualEnergyCost", "payback", "carbon", "annualMaintenanceCost"] as const;
export type DesignValueColumn = (typeof DESIGN_VALUE_COLUMNS)[number];

/** The caller's own energy prices, in major units of `currency` per kWh. Read in memory only. */
export interface DesignValueEnergyPrice {
  /** Three letters, the same as the price book's for a payback ("USD"). */
  readonly currency: string;
  /** Price of one kWh of electricity. Needed when a decision changes electricity use. */
  readonly electricityPerKwh?: number;
  /** Price of one kWh of fuel (gas, oil). Needed when a decision changes fuel use. */
  readonly fuelPerKwh?: number;
}

/** The caller's own EN 15978 A1–A3 embodied carbon factor source. */
export interface DesignValueCarbonInput {
  readonly source: EmbodiedCarbonSource;
}

export type DesignValueSide = typeof DESIGN_VALUE_MODEL_SIDE | ScenarioOverlay;

export interface DesignValueDecisionInput {
  /** The decision's Storybook record (a determination id). A record not in the model is named, not dropped. */
  readonly recordId: string;
  /** Shown when the record has no title. Default: the record's title, or its id. */
  readonly label?: string;
  /** What it was chosen from: `"model"` or a `ScenarioOverlay`. */
  readonly from: DesignValueSide;
  /** What it was chosen to: `"model"` or a `ScenarioOverlay`. */
  readonly to: DesignValueSide;
}

export interface DesignValueLedgerInput {
  /** One to four decisions. */
  readonly decisions: readonly unknown[];
  /** The caller's own price book. Without it first cost and payback are not compared. */
  readonly cost?: DesignOptionCostInput;
  /** The caller's own energy prices. Without them annual energy cost and payback are not compared. */
  readonly energyPrice?: unknown;
  /** Passed to `compareScenarios` as is. */
  readonly energy?: CompareScenariosOptions;
  /** The caller's own A1–A3 embodied carbon factor source. Without it carbon is not compared. */
  readonly carbon?: unknown;
  /** The caller's own private maintenance service rates over `#2263` handover fields. Without them annual maintenance is not compared. */
  readonly maintenance?: unknown;
  /** Why first cost is not compared when no price book is given. Default: asks for one. */
  readonly costNotGivenReason?: string;
  /** Why energy cost is not compared when no energy price is given. Default: asks for one. */
  readonly energyPriceNotGivenReason?: string;
  /** Why carbon is not compared when no factor source is given. Default: asks for one. */
  readonly carbonNotGivenReason?: string;
  /** Why annual maintenance is not compared when no maintenance rates are given. Default: asks for one. */
  readonly maintenanceNotGivenReason?: string;
}

export interface DesignValueNotCompared {
  readonly column: DesignValueColumn;
  readonly reason: string;
}

/** The decision's Storybook record as it reads now, or `found: false` when it is not in the model. */
export type DesignValueRecord =
  | { readonly found: true; readonly id: string; readonly title: string; readonly key: string; readonly value: number | string | boolean; readonly status: string }
  | { readonly found: false; readonly id: string };

export interface DesignValueFirstCost {
  readonly sourceId: string;
  readonly currency: string;
  readonly fromMinor: number;
  readonly toMinor: number;
  /** To less from, minor units. Positive: the decision costs more up front. */
  readonly deltaMinor: number;
}

export interface DesignValueEnergy {
  readonly fromKwh: number;
  readonly toKwh: number;
  /** To less from, annual site kWh. Negative: the decision uses less. */
  readonly deltaKwh: number;
  readonly electricityDeltaKwh: number;
  readonly fuelDeltaKwh: number;
  /** The run each side's figures come from (`analytical_estimate`, or the EnergyPlus report supplied). */
  readonly fromSource: string;
  readonly toSource: string;
}

export interface DesignValueEnergyCost {
  readonly currency: string;
  /** To less from, per year, in major units of `currency`. Negative: the decision saves. */
  readonly delta: number;
  /** The prices used, as given. */
  readonly price: DesignValueEnergyPrice;
}

export interface DesignValueCarbon {
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly sourceVersion?: string;
  readonly fromKgCo2e: number;
  readonly toKgCo2e: number;
  /** To less from, EN 15978 A1–A3 kgCO2e. Negative: lower embodied carbon. */
  readonly deltaKgCo2e: number;
  readonly coverage: EmbodiedCarbonCoverage;
  readonly factoredCount: number;
  readonly unfactoredCount: number;
  /** Share of evaluated items without factors, in `[0, 1]`. Zero when coverage is `"complete"`. */
  readonly unfactoredShare: number;
  readonly unfactored: readonly EmbodiedCarbonUnfactored[];
  readonly factorsUsed: readonly EmbodiedCarbonFactorRef[];
  /** Changed elements that were there before the job: they add no carbon, and are in no other figure here. Absent when there are none. */
  readonly existingElementCount?: number;
}

export interface DesignValueMaintenanceCost {
  readonly currency: string;
  readonly source: string;
  readonly fromAnnual: number;
  readonly toAnnual: number;
  /** To less from, per year, in major units of `currency`. Negative: lower annual maintenance cost. */
  readonly delta: number;
  readonly fromTaskCount: number;
  readonly toTaskCount: number;
  readonly fromVisitsPerYear: number;
  readonly toVisitsPerYear: number;
  readonly basis: readonly ("type" | "instance")[];
}

/**
 * Simple payback: first cost extra ÷ annual energy cost saving. `no_saving`
 * when the decision saves no energy cost (it never pays back; reported, not
 * infinite); `no_extra_cost` when it costs nothing extra up front and saves
 * or breaks even.
 */
export type DesignValuePayback =
  | { readonly kind: "years"; readonly years: number }
  | { readonly kind: "no_saving" }
  | { readonly kind: "no_extra_cost" };

export interface DesignValueRow {
  readonly recordId: string;
  readonly label: string;
  readonly record: DesignValueRecord;
  /** `"model"`, or the overlay's scenario id. */
  readonly from: string;
  readonly to: string;
  /** Elements that differ between the two sides. */
  readonly changedIds: readonly ElementId[];
  /** Ids an overlay names that aren't in the model: reported, never dropped. */
  readonly skippedIds: readonly string[];
  /** Quantity changes from → to; empty when the decision changes values only. */
  readonly quantities: readonly QuantityDeltaEvidence[];
  readonly firstCost?: DesignValueFirstCost;
  readonly annualEnergy?: DesignValueEnergy;
  readonly annualEnergyCost?: DesignValueEnergyCost;
  readonly payback?: DesignValuePayback;
  readonly carbon?: DesignValueCarbon;
  readonly annualMaintenanceCost?: DesignValueMaintenanceCost;
  readonly notCompared: readonly DesignValueNotCompared[];
}

/** A column's total over the decisions compared on it, and the decisions left out of it. */
export interface DesignValueTotal<T> {
  readonly value?: T;
  readonly leftOut: readonly string[];
}

export interface DesignValueLedger {
  /** One basis: the model revision read, and each overlay's sha384 by scenario id. */
  readonly basis: { readonly modelId: string; readonly revision: number; readonly overlayDigests: Readonly<Record<string, string>> };
  readonly rows: readonly DesignValueRow[];
  readonly totals: {
    readonly firstCost: DesignValueTotal<{ readonly currency: string; readonly deltaMinor: number }>;
    readonly annualEnergy: DesignValueTotal<{ readonly deltaKwh: number }>;
    readonly annualEnergyCost: DesignValueTotal<{ readonly currency: string; readonly delta: number }>;
    /** Only when no decision is left out of first cost or energy cost. */
    readonly payback: DesignValueTotal<DesignValuePayback>;
    readonly carbon: DesignValueTotal<{ readonly deltaKgCo2e: number; readonly coverage: EmbodiedCarbonCoverage; readonly partialRows: readonly string[] }>;
    readonly annualMaintenanceCost: DesignValueTotal<{ readonly currency: string; readonly delta: number }>;
  };
  readonly warnings: readonly string[];
}

const CARBON_NOT_GIVEN = "No embodied carbon factor source was given. Pass carbon: { source } with your own A1–A3 factors (#2147).";
const MAINTENANCE_NOT_GIVEN = "No maintenance rate source was given. Pass maintenance: { currency, source, rates } with your own service rates over handover fields (#2263).";
const COST_NOT_GIVEN = "No price book was given. Pass cost: { source } with your own CostSourceDef.";
const PRICE_NOT_GIVEN = "No energy price was given. Pass energyPrice: { currency, electricityPerKwh, fuelPerKwh }.";
/** Site kWh with no fuel named, at or below this, is rounding. */
const UNSPLIT_KWH = 0.02; // Two independently rounded splits can differ by one hundredth each.
const DECISION_KEYS = new Set(["recordId", "label", "from", "to"]);
const PRICE_KEYS = new Set(["currency", "electricityPerKwh", "fuelPerKwh"]);
const CARBON_KEYS = new Set(["source"]);

function fail(message: string): never {
  throw new Error(message);
}

const isObject = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);

interface ReadDecision {
  readonly recordId: string;
  readonly label?: string;
  readonly from: ScenarioOverlay | null;
  readonly to: ScenarioOverlay | null;
}

function readSide(raw: unknown, where: string): ScenarioOverlay | null {
  if (raw === undefined) fail(`${where} is required: "${DESIGN_VALUE_MODEL_SIDE}" for the model as it stands, or a ScenarioOverlay.`);
  if (raw === DESIGN_VALUE_MODEL_SIDE) return null;
  if (typeof raw === "string") fail(`${where} is "${raw}": use "${DESIGN_VALUE_MODEL_SIDE}" for the model as it stands, or a ScenarioOverlay.`);
  const read = readScenarioOverlay(raw);
  if (!read.ok) fail(`${where} is not a ScenarioOverlay: ${read.reason}.`);
  if (read.overlay.scenario.id === BASELINE_OPTION_ID || read.overlay.scenario.id === DESIGN_VALUE_MODEL_SIDE) {
    fail(`${where} uses the id "${read.overlay.scenario.id}", which names the model as it stands. Pick another id.`);
  }
  return read.overlay;
}

/** The decisions, in order, refusing input a caller has to fix. */
export function readDesignValueDecisions(raw: unknown): ReadDecision[] {
  if (raw === undefined) fail("decisions is required: one to four { recordId, from, to }.");
  if (!Array.isArray(raw)) fail("decisions must be a list of { recordId, from, to }.");
  if (raw.length === 0) fail("decisions is empty: give at least one { recordId, from, to }.");
  if (raw.length > MAX_DESIGN_VALUE_DECISIONS) fail(`decisions has ${raw.length} entries; at most ${MAX_DESIGN_VALUE_DECISIONS} are read at once.`);
  const records = new Set<string>();
  const overlays = new Map<string, string>();
  return raw.map((entry: unknown, i) => {
    const at = `decisions[${i}]`;
    if (!isObject(entry)) fail(`${at} must be { recordId, from, to }.`);
    const unknown = Object.keys(entry).filter((k) => !DECISION_KEYS.has(k));
    if (unknown.length > 0) fail(`${at} has ${unknown.map((k) => `"${k}"`).join(", ")}, which a decision doesn't take. Use recordId, label, from and to.`);
    const { recordId, label } = entry;
    if (typeof recordId !== "string" || recordId.trim() === "") fail(`${at}.recordId must name the decision's Storybook record.`);
    if (records.has(recordId)) fail(`${at} repeats the record "${recordId}". List each decision once.`);
    records.add(recordId);
    if (label !== undefined && (typeof label !== "string" || label.trim() === "")) fail(`${at}.label must be text; leave it out to use the record's title.`);
    const from = readSide(entry.from, `${at}.from`);
    const to = readSide(entry.to, `${at}.to`);
    if (!from && !to) fail(`${at} compares the model with itself: give a ScenarioOverlay for from or to.`);
    if (from && to && from.scenario.id === to.scenario.id) fail(`${at} uses the overlay "${from.scenario.id}" for both from and to. Give each side its own id.`);
    // The same id must mean the same overlay everywhere, or the digests can't name one basis.
    for (const o of [from, to]) {
      if (!o) continue;
      const digest = overlayDigest(o);
      const seen = overlays.get(o.scenario.id);
      if (seen !== undefined && seen !== digest) fail(`${at} gives the overlay id "${o.scenario.id}" a different overlay than an earlier decision. Give each overlay its own id.`);
      overlays.set(o.scenario.id, digest);
    }
    return { recordId, ...(label !== undefined ? { label } : {}), from, to };
  });
}

/** The energy price, or undefined when omitted; refuses an empty, unknown or unusable one. */
export function readDesignValueEnergyPrice(raw: unknown): DesignValueEnergyPrice | undefined {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) fail("energyPrice must be { currency, electricityPerKwh?, fuelPerKwh? }.");
  if (Object.keys(raw).length === 0) fail("energyPrice is empty: give a currency and at least one price, or leave it out.");
  const unknown = Object.keys(raw).filter((k) => !PRICE_KEYS.has(k));
  if (unknown.length > 0) fail(`energyPrice has ${unknown.map((k) => `"${k}"`).join(", ")}, which it doesn't take. Use currency, electricityPerKwh and fuelPerKwh.`);
  const { currency, electricityPerKwh, fuelPerKwh } = raw;
  if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) fail('energyPrice.currency must be three capital letters, such as "USD".');
  if (electricityPerKwh === undefined && fuelPerKwh === undefined) fail("energyPrice has no price: give electricityPerKwh, fuelPerKwh or both.");
  for (const [key, v] of [["electricityPerKwh", electricityPerKwh], ["fuelPerKwh", fuelPerKwh]] as const) {
    if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v < 0)) fail(`energyPrice.${key} must be a price per kWh of zero or more.`);
  }
  return {
    currency,
    ...(typeof electricityPerKwh === "number" ? { electricityPerKwh } : {}),
    ...(typeof fuelPerKwh === "number" ? { fuelPerKwh } : {}),
  };
}

/** The embodied carbon source, or undefined when omitted; refuses an empty or malformed input. */
export function readDesignValueCarbon(raw: unknown): EmbodiedCarbonSource | undefined {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) fail("carbon must be { source } with an EmbodiedCarbonSource.");
  if (Object.keys(raw).length === 0) fail("carbon is empty: give { source } with A1–A3 factors, or leave carbon out.");
  const unknown = Object.keys(raw).filter((k) => !CARBON_KEYS.has(k));
  if (unknown.length > 0) fail(`carbon has ${unknown.map((k) => `"${k}"`).join(", ")}, which it doesn't take. Use { source }.`);
  if (raw.source === undefined) fail("carbon.source is required: give { id, label, factors: [...] }.");
  return readEmbodiedCarbonSource(raw.source);
}

/** The private maintenance rate source, or undefined when omitted; refuses malformed input. */
export function readDesignValueMaintenance(raw: unknown): MaintenanceCostSource | undefined {
  return readMaintenanceCostSource(raw);
}

function recordOf(model: ModelState, id: string): DesignValueRecord {
  const el = model.elements[id];
  if (!isDeterminationRecord(el)) return { found: false, id };
  const d = el.determination;
  return { found: true, id, title: d.title ?? d.key, key: d.key, value: d.value, status: String(d.status) };
}

/** The energy figures are read to 0.01 kWh; a difference finer than that is subtraction noise. */
const round2 = (v: number) => Math.round(v * 100) / 100 || 0;
const words = (v: number, digits = 2) => v.toLocaleString("en-US", { maximumFractionDigits: digits });

/** Simple payback from a first cost extra and an annual energy cost change, both in major units. */
export function simplePayback(extra: number, annualCostDelta: number): DesignValuePayback {
  const saving = -annualCostDelta;
  if (extra <= 0 && saving >= 0) return { kind: "no_extra_cost" };
  if (saving <= 0) return { kind: "no_saving" };
  return { kind: "years", years: extra / saving };
}

/**
 * Each decision's first cost, annual energy, annual energy cost, simple
 * payback, A1–A3 embodied carbon and annual maintenance cost, from one model
 * revision. Refuses (throws, in words) only input the caller has to fix.
 */
export function designValueLedger(model: ModelState, input: DesignValueLedgerInput): DesignValueLedger {
  const decisions = readDesignValueDecisions(input.decisions);
  const price = readDesignValueEnergyPrice(input.energyPrice);
  const carbonSource = readDesignValueCarbon(input.carbon);
  const maintenanceSource = readDesignValueMaintenance(input.maintenance);
  const display = unitSystemOf(model) === "metric" ? "metric" : "us";
  const warnings: string[] = [];
  const digests: Record<string, string> = Object.create(null) as Record<string, string>;
  const changedBy = new Map<string, ReadonlySet<string>>();
  // An overlay can't move an element to another phase, so one read serves every side. Null: everything is new.
  const built = carbonSource ? phaseWorkScope(model)?.built ?? null : null;

  const rows = decisions.map((d): DesignValueRow => {
    const notCompared: DesignValueNotCompared[] = [];
    const skip = (column: DesignValueColumn, reason: string) => notCompared.push({ column, reason });
    const overlays = [d.from, d.to].filter((o): o is ScenarioOverlay => o !== null);
    for (const o of overlays) digests[o.scenario.id] = overlayDigest(o);
    const record = recordOf(model, d.recordId);
    if (!record.found) warnings.push(`Decision record "${d.recordId}" is not in the model (deleted, or never recorded). Its row is still read from the overlays given.`);
    else if (record.status === "superseded") warnings.push(`Decision record "${d.recordId}" is superseded by a later decision.`);
    const label = record.found && record.title.trim() !== "" ? record.title : d.label ?? d.recordId;

    // Quantities: from the from side's elements to the to side's, over every element either changes.
    const fromApplied = d.from ? applyScenarioOverlay(model, d.from) : null;
    const toApplied = d.to ? applyScenarioOverlay(model, d.to) : null;
    const fromElements = fromApplied?.afterElements ?? model.elements;
    const toElements = toApplied?.afterElements ?? model.elements;
    const changedIds = [...new Set([...(fromApplied?.changedIds ?? []), ...(toApplied?.changedIds ?? [])])].sort();
    const skippedIds = [...new Set([...(fromApplied?.skippedIds ?? []), ...(toApplied?.skippedIds ?? [])])].sort();
    if (skippedIds.length > 0) warnings.push(`Decision "${label}" names ${skippedIds.length} element id(s) that aren't in the model: ${skippedIds.join(", ")}.`);
    if (changedIds.length === 0) warnings.push(`Decision "${label}" changes nothing in this model.`);
    changedBy.set(d.recordId, new Set(changedIds));
    const quantities = quantityDeltasBetween(fromElements, toElements, changedIds, { display });

    // The energy comparison still uses the original model and the named scenario reports.
    const cmp = compareDesignOptions(model, {
      options: overlays,
      metrics: ["energy"],
      ...(input.energy ? { energy: input.energy } : {}),
    });
    for (const w of cmp.warnings) if (!w.startsWith("Option ")) warnings.push(`Decision "${label}": ${w}`);
    const rowOf = (o: ScenarioOverlay | null): DesignOptionRow | undefined => (o ? cmp.rows.find((r) => r.option === o.scenario.id) : cmp.baseline);
    const fromRow = rowOf(d.from);
    const toRow = rowOf(d.to);
    const energyReasons = [...new Set([fromRow, toRow].flatMap((r) => (r?.notCompared ?? []).filter((n) => n.metric === "energy").map((n) => n.reason)))];

    // Two overlays can both be priced even if the unselected model type has no rate.
    const pricedFrom = fromApplied && toApplied ? fromApplied.after : model;
    const alternatives = fromApplied && toApplied
      ? [{ ...toApplied, changedIds }]
      : [fromApplied ?? toApplied].filter((side): side is NonNullable<typeof side> => side !== null);
    const reasons = new Set<string>();
    const costs = priceDesignOptions(pricedFrom, alternatives, input.cost, (_, reason) => reasons.add(reason), input.costNotGivenReason ?? COST_NOT_GIVEN);
    const fromCost = costs.get(fromApplied && !toApplied ? fromApplied.scenario.id : BASELINE_OPTION_ID);
    const toCost = costs.get(toApplied?.scenario.id ?? BASELINE_OPTION_ID);
    let firstCost: DesignValueFirstCost | undefined;
    if (fromCost && toCost) {
      firstCost = { sourceId: toCost.sourceId, currency: toCost.currency, fromMinor: fromCost.totalMinor, toMinor: toCost.totalMinor, deltaMinor: toCost.totalMinor - fromCost.totalMinor };
    } else {
      skip("firstCost", [...reasons].join(" ") || "The price book could not be read.");
    }

    let annualEnergy: DesignValueEnergy | undefined;
    let fromE: DesignOptionEnergy | undefined;
    let toE: DesignOptionEnergy | undefined;
    if (fromRow?.energy && toRow?.energy) {
      fromE = fromRow.energy;
      toE = toRow.energy;
      annualEnergy = {
        fromKwh: fromE.annualSiteKwh,
        toKwh: toE.annualSiteKwh,
        deltaKwh: round2(toE.annualSiteKwh - fromE.annualSiteKwh),
        electricityDeltaKwh: round2(toE.electricityKwh - fromE.electricityKwh),
        fuelDeltaKwh: round2(toE.fuelKwh - fromE.fuelKwh),
        fromSource: fromE.source,
        toSource: toE.source,
      };
    } else {
      skip("annualEnergy", energyReasons.join(" ") || "Annual energy could not be read for both sides.");
    }

    let annualEnergyCost: DesignValueEnergyCost | undefined;
    if (!annualEnergy || !fromE || !toE) skip("annualEnergyCost", "Annual energy is not compared for both sides.");
    else if (!price) skip("annualEnergyCost", input.energyPriceNotGivenReason ?? PRICE_NOT_GIVEN);
    else {
      const unsplit = (e: DesignOptionEnergy) => e.annualSiteKwh - e.electricityKwh - e.fuelKwh;
      const missing: string[] = [];
      if (annualEnergy.electricityDeltaKwh !== 0 && price.electricityPerKwh === undefined) missing.push("electricity");
      if (annualEnergy.fuelDeltaKwh !== 0 && price.fuelPerKwh === undefined) missing.push("fuel");
      if (round2(Math.abs(unsplit(toE) - unsplit(fromE))) > UNSPLIT_KWH) {
        skip("annualEnergyCost", `${words(Math.abs(unsplit(toE) - unsplit(fromE)))} kWh of the change in site energy is not split into electricity and fuel, so no price applies to it.`);
      } else if (missing.length > 0) {
        skip("annualEnergyCost", `The decision changes ${missing.join(" and ")} use, and energyPrice has no price for ${missing.length > 1 ? "them" : "it"}.`);
      } else {
        const delta = annualEnergy.electricityDeltaKwh * (price.electricityPerKwh ?? 0) + annualEnergy.fuelDeltaKwh * (price.fuelPerKwh ?? 0);
        annualEnergyCost = { currency: price.currency, delta: delta || 0, price };
      }
    }

    let payback: DesignValuePayback | undefined;
    if (!firstCost) skip("payback", "First cost is not compared.");
    else if (!annualEnergyCost) skip("payback", "Annual energy cost is not compared.");
    else if (firstCost.currency !== annualEnergyCost.currency) skip("payback", `The price book is in ${firstCost.currency} and the energy price in ${annualEnergyCost.currency}. Give both in one currency.`);
    else payback = simplePayback(firstCost.deltaMinor / 100, annualEnergyCost.delta);

    let carbon: DesignValueCarbon | undefined;
    if (!carbonSource) {
      skip("carbon", input.carbonNotGivenReason ?? CARBON_NOT_GIVEN);
    } else {
      const c = evaluateEmbodiedCarbonDelta(fromElements, toElements, built ? changedIds.filter((id) => built.has(id)) : changedIds, carbonSource);
      const existing = built ? changedIds.filter((id) => !built.has(id)).length : 0;
      if (existing > 0) {
        warnings.push(`Decision "${label}" embodied carbon leaves out ${existing} changed element${existing === 1 ? " that was" : "s that were"} there before the job.`);
      }
      if (c.compared) {
        const { compared: _ok, ...rest } = c;
        carbon = existing > 0 ? { ...rest, existingElementCount: existing } : rest;
        if (c.coverage === "partial") {
          warnings.push(`Decision "${label}" embodied carbon covers ${c.factoredCount} of ${c.factoredCount + c.unfactoredCount} evaluated items (${Math.round(c.unfactoredShare * 100)}% unfactored, identical on both sides).`);
        }
      } else {
        skip("carbon", c.reason);
      }
    }

    let annualMaintenanceCost: DesignValueMaintenanceCost | undefined;
    if (!maintenanceSource) {
      skip("annualMaintenanceCost", input.maintenanceNotGivenReason ?? MAINTENANCE_NOT_GIVEN);
    } else {
      const m = evaluateAnnualMaintenanceDelta(fromElements, toElements, changedIds, maintenanceSource);
      if (m.compared) {
        const { compared: _ok, ...rest } = m;
        annualMaintenanceCost = rest;
      } else {
        skip("annualMaintenanceCost", m.reason);
      }
    }

    return {
      recordId: d.recordId,
      label,
      record,
      from: d.from ? d.from.scenario.id : DESIGN_VALUE_MODEL_SIDE,
      to: d.to ? d.to.scenario.id : DESIGN_VALUE_MODEL_SIDE,
      changedIds,
      skippedIds,
      quantities,
      ...(firstCost ? { firstCost } : {}),
      ...(annualEnergy ? { annualEnergy } : {}),
      ...(annualEnergyCost ? { annualEnergyCost } : {}),
      ...(payback ? { payback } : {}),
      ...(carbon ? { carbon } : {}),
      ...(annualMaintenanceCost ? { annualMaintenanceCost } : {}),
      notCompared,
    };
  });

  // Decisions that change the same elements may not add: say so beside the totals.
  for (let i = 0; i < rows.length; i += 1) {
    for (let j = i + 1; j < rows.length; j += 1) {
      const a = rows[i];
      const b = rows[j];
      if (!a || !b) continue;
      const mine = changedBy.get(a.recordId) ?? new Set<string>();
      const shared = [...(changedBy.get(b.recordId) ?? [])].filter((id) => mine.has(id));
      if (shared.length > 0) warnings.push(`Decisions "${a.label}" and "${b.label}" both change ${shared.length} element(s), so their totals may not add.`);
    }
  }

  const leftOut = (has: (r: DesignValueRow) => boolean) => rows.filter((r) => !has(r)).map((r) => r.recordId);
  const costRows = rows.flatMap((r) => (r.firstCost ? [r.firstCost] : []));
  const costCurrencies = new Set(costRows.map((c) => c.currency));
  const energyCostRows = rows.flatMap((r) => (r.annualEnergyCost ? [r.annualEnergyCost] : []));
  const firstCost: DesignValueTotal<{ readonly currency: string; readonly deltaMinor: number }> = {
    ...(costRows.length > 0 && costCurrencies.size === 1 ? { value: { currency: costRows[0]?.currency ?? "", deltaMinor: costRows.reduce((s, c) => s + c.deltaMinor, 0) } } : {}),
    leftOut: leftOut((r) => r.firstCost !== undefined),
  };
  const energyRows = rows.flatMap((r) => (r.annualEnergy ? [r.annualEnergy] : []));
  const annualEnergy: DesignValueTotal<{ readonly deltaKwh: number }> = {
    ...(energyRows.length > 0 ? { value: { deltaKwh: round2(energyRows.reduce((s, e) => s + e.deltaKwh, 0)) } } : {}),
    leftOut: leftOut((r) => r.annualEnergy !== undefined),
  };
  const annualEnergyCost: DesignValueTotal<{ readonly currency: string; readonly delta: number }> = {
    ...(energyCostRows.length > 0 ? { value: { currency: energyCostRows[0]?.currency ?? "", delta: energyCostRows.reduce((s, e) => s + e.delta, 0) } } : {}),
    leftOut: leftOut((r) => r.annualEnergyCost !== undefined),
  };
  const paybackLeftOut = [...new Set([...firstCost.leftOut, ...annualEnergyCost.leftOut, ...leftOut((r) => r.payback !== undefined)])].sort();
  const payback: DesignValueTotal<DesignValuePayback> = {
    ...(paybackLeftOut.length === 0 && firstCost.value && annualEnergyCost.value ? { value: simplePayback(firstCost.value.deltaMinor / 100, annualEnergyCost.value.delta) } : {}),
    leftOut: paybackLeftOut,
  };
  const carbonRows = rows.flatMap((r) => (r.carbon ? [{ recordId: r.recordId, carbon: r.carbon }] : []));
  const partialRows = carbonRows.filter((c) => c.carbon.coverage === "partial").map((c) => c.recordId);
  const carbon: DesignValueTotal<{ readonly deltaKgCo2e: number; readonly coverage: EmbodiedCarbonCoverage; readonly partialRows: readonly string[] }> = {
    ...(carbonRows.length > 0
      ? {
          value: {
            deltaKgCo2e: round2(carbonRows.reduce((s, c) => s + c.carbon.deltaKgCo2e, 0)),
            coverage: partialRows.length > 0 ? "partial" : "complete",
            partialRows,
          },
        }
      : {}),
    leftOut: leftOut((r) => r.carbon !== undefined),
  };
  const maintenanceRows = rows.flatMap((r) => (r.annualMaintenanceCost ? [r.annualMaintenanceCost] : []));
  const maintenanceCurrencies = new Set(maintenanceRows.map((m) => m.currency));
  const annualMaintenanceCost: DesignValueTotal<{ readonly currency: string; readonly delta: number }> = {
    ...(maintenanceRows.length > 0 && maintenanceCurrencies.size === 1
      ? { value: { currency: maintenanceRows[0]?.currency ?? "", delta: round2(maintenanceRows.reduce((s, m) => s + m.delta, 0)) } }
      : {}),
    leftOut: leftOut((r) => r.annualMaintenanceCost !== undefined),
  };

  return {
    basis: { modelId: model.modelId, revision: Number(model.revision), overlayDigests: digests },
    rows,
    totals: { firstCost, annualEnergy, annualEnergyCost, payback, carbon, annualMaintenanceCost },
    warnings: [...new Set(warnings)],
  };
}
