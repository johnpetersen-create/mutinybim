// SPDX-License-Identifier: Apache-2.0
import {
  applyScenarioOverlay,
  canonicalBytes,
  affectedTakeoffIds,
  priceTakeoffWithScope,
  quantityDeltasBetween,
  readScenarioOverlay,
  sha384Digest,
  unitSystemOf,
  type AppliedScenario,
  type CostSourceDef,
  type ElementId,
  type ModelState,
  type PricedTakeoff,
  type QuantityDeltaEvidence,
  type ReaderParty,
  type ScenarioOverlay,
} from "@permitzip/bim-kernel";
import { resolveSiteClimate } from "./climate";
import {
  compareCarbonOptions,
  readDesignOptionCarbonInput,
  type DesignOptionCarbon,
  type DesignOptionCarbonInput,
} from "./design-option-carbon";
import {
  compareMaintenanceOptions,
  readDesignOptionMaintenanceInput,
  type DesignOptionMaintenance,
  type DesignOptionMaintenanceInput,
} from "./design-option-maintenance";
import { compareModelStatesEnergy, type CompareScenariosOptions, type ScenarioEvaluationEntry } from "./epjson/annual-and-scenarios";

/**
 * Design options side by side (#2262, first slice): the baseline and up to
 * four `ScenarioOverlay` options, each metric a column from a read that
 * already exists. Energy is `compareScenarios`, value for value; quantities
 * are `quantityDeltasBetween` over each option's changed elements; cost is
 * `priceTakeoff` on the baseline and on each forked model with the caller's
 * own price book. Nothing new is computed and nothing is written.
 *
 * Every column reads the same model revision. A metric that can't run for a
 * row is `notCompared` with the reason, never a zero. Ranking is per metric;
 * there is no blended score.
 */

export const DESIGN_OPTION_METRICS = ["energy", "quantities", "cost", "carbon", "maintenance"] as const;
export type DesignOptionMetric = (typeof DESIGN_OPTION_METRICS)[number];
export const DEFAULT_DESIGN_OPTION_METRICS: readonly DesignOptionMetric[] = ["energy", "quantities", "cost"];
/** The most options one comparison takes: each energy run reads the whole envelope. */
export const MAX_DESIGN_OPTIONS = 4;
/** The baseline's row id. An option can't use it. */
export const BASELINE_OPTION_ID = "baseline";

export interface DesignOptionCostInput {
  /** The caller's own price book. It is read in memory and never stored. */
  readonly source: CostSourceDef;
  /** Who reads it (`CostParty.id`). Default: the book's own party. */
  readonly reader?: ReaderParty;
}

export interface CompareDesignOptionsInput {
  /** One to four options. Each is read as a stored overlay is (`readScenarioOverlay`). */
  readonly options: readonly unknown[];
  /** Default energy, quantities and cost, plus carbon when `carbon` is given and maintenance when `maintenance` is given. */
  readonly metrics?: readonly DesignOptionMetric[];
  readonly cost?: DesignOptionCostInput;
  /** Passed to `compareScenarios` as is. */
  readonly energy?: CompareScenariosOptions;
  /** Caller-supplied embodied carbon factor source, read in memory only and never stored. */
  readonly carbon?: DesignOptionCarbonInput;
  /** Optional handover asset filter and/or caller-supplied maintenance rates, read in memory only and never stored. */
  readonly maintenance?: DesignOptionMaintenanceInput;
  /** Why cost is not compared when no price book is given. Default: asks for one. */
  readonly costNotGivenReason?: string;
  /** Why embodied carbon is not compared when no factor source is given. Default: asks for one. */
  readonly carbonNotGivenReason?: string;
  /** Why maintenance is not compared when no handover care or rates are available. Default: explains why. */
  readonly maintenanceNotGivenReason?: string;
}

/** Where a compared option came from: baseline, in-memory ScenarioOverlay, saved option branch, or `option` lineage copy (`lineages/roles.ts`). */
export type DesignOptionSourceKind = "baseline" | "overlay" | "branch" | "option_copy";

/** Provenance & lineage metadata for a compared option row so branch, overlay, and `option`-copy rows stay distinguishable without ranking or picking a winner. */
export interface DesignOptionSourceProvenance {
  readonly sourceKind: DesignOptionSourceKind;
  readonly modelId: string;
  readonly lineageId?: string;
  readonly lineageRole?: string;
  readonly parentModelId?: string;
  readonly parentLineageId?: string;
  readonly baseRevision?: number;
  readonly headRevision?: number;
  readonly label?: string;
}

/** Basis provenance recorded per `option` lineage copy when comparing copies on one base revision. */
export interface DesignOptionCopyBasis {
  readonly modelId: string;
  readonly lineageId: string;
  readonly lineageRole: "option";
  readonly parentModelId: string;
  readonly baseRevision: number;
  readonly headRevision: number;
}

/** One pre-built alternative `ModelState` compared against `baseModel` (e.g. from a saved option branch, `option` lineage copy, or applied overlay). */
export interface DesignOptionModelAlternative {
  readonly id: string;
  readonly label: string;
  readonly model: ModelState;
  readonly changedIds: readonly ElementId[];
  readonly skippedIds?: readonly string[];
  readonly digest?: string;
  readonly sourceKind?: Exclude<DesignOptionSourceKind, "baseline">;
  readonly provenance?: DesignOptionSourceProvenance;
  /** Override per-alternative element add/remove pricing check (true for branches and option copies; false for ScenarioOverlays). */
  readonly allowElementAddRemove?: boolean;
}

export interface CompareDesignOptionModelsInput {
  /** Default energy, quantities and cost, plus carbon when `carbon` is given and maintenance when `maintenance` is given. */
  readonly metrics?: readonly DesignOptionMetric[];
  readonly cost?: DesignOptionCostInput;
  readonly carbon?: DesignOptionCarbonInput;
  readonly maintenance?: DesignOptionMaintenanceInput;
  readonly energy?: CompareScenariosOptions;
  readonly costNotGivenReason?: string;
  readonly carbonNotGivenReason?: string;
  readonly maintenanceNotGivenReason?: string;
  /** Allow alternatives to add or remove elements (true for saved option branches; false for ScenarioOverlays). */
  readonly allowElementAddRemove?: boolean;
}

export interface DesignOptionNotCompared {
  readonly metric: DesignOptionMetric;
  readonly reason: string;
}

/** The energy column: the `compareScenarios` entry's figures, unrounded and unchanged. */
export interface DesignOptionEnergy {
  readonly siteEuiKbtuPerFt2Yr: number;
  readonly siteEuiKwhPerM2Yr: number;
  readonly annualSiteKwh: number;
  /** The electricity part of the annual site energy (`annualEnergy.endUses.electricityTotalKwh`). */
  readonly electricityKwh: number;
  /** The fuel part (gas, oil) of the annual site energy (`annualEnergy.endUses.fuelTotalKwh`). */
  readonly fuelKwh: number;
  readonly annualEnergyCostUsd: number;
  readonly peakCoolingW: number;
  readonly peakHeatingW: number;
  readonly envelopeUaWPerK: number;
  readonly conditionedAreaM2: number;
  /** `analytical_estimate`, or the EnergyPlus report supplied for this row. */
  readonly source: string;
}

export interface DesignOptionCost {
  readonly sourceId: string;
  readonly currency: string;
  /** The whole priced takeoff, minor units. */
  readonly totalMinor: number;
  /** This row's total less the baseline's, minor units (0 for the baseline). */
  readonly deltaMinor: number;
  /** Lines the book can't price, the same on this row as on the baseline, so the delta leaves nothing out. */
  readonly unpriced: readonly string[];
}

export interface DesignOptionRow {
  /** `baseline`, the option's scenario id, or the `option` copy's lineage id. */
  readonly option: string;
  readonly label: string;
  /** Where this row came from (`baseline`, `overlay`, `branch`, or `option_copy`). */
  readonly sourceKind?: DesignOptionSourceKind;
  /** Lineage and model provenance for this row. */
  readonly provenance?: DesignOptionSourceProvenance;
  /** Elements the option changes; none for the baseline. */
  readonly changedIds: readonly ElementId[];
  /** Ids the option names that aren't in the model: reported, never dropped. */
  readonly skippedIds: readonly string[];
  readonly energy?: DesignOptionEnergy;
  /** Quantity changes against the baseline (`quantityDeltasBetween`); empty when the option changes values only. */
  readonly quantities?: readonly QuantityDeltaEvidence[];
  readonly cost?: DesignOptionCost;
  readonly carbon?: DesignOptionCarbon;
  readonly maintenance?: DesignOptionMaintenance;
  readonly notCompared: readonly DesignOptionNotCompared[];
}

export interface DesignOptionComparison {
  /** One basis for every column: the model revision read, each overlay's sha384, and any compared `option` copy's lineage/revision basis. */
  readonly basis: {
    readonly modelId: string;
    readonly revision: number;
    readonly overlayDigests: Readonly<Record<string, string>>;
    readonly optionCopyRevisions?: Readonly<Record<string, DesignOptionCopyBasis>>;
  };
  readonly metrics: readonly DesignOptionMetric[];
  readonly baseline: DesignOptionRow;
  readonly rows: readonly DesignOptionRow[];
  /** Per metric, lowest first, the baseline included; rows not compared on that metric are left out. */
  readonly rankedBy: {
    readonly energy?: readonly string[];
    readonly cost?: readonly string[];
    readonly carbon?: readonly string[];
    readonly maintenance?: readonly string[];
  };
  readonly warnings: readonly string[];
}

const COST_NOT_GIVEN = "No price book was given. Pass cost: { source } with your own CostSourceDef.";

function fail(message: string): never {
  throw new Error(message);
}

/** The options as stored overlays, in order, refusing input a caller has to fix. */
export function readDesignOptions(raw: unknown): ScenarioOverlay[] {
  if (raw === undefined) fail("options is required: one to four ScenarioOverlay options.");
  if (!Array.isArray(raw)) fail("options must be a list of ScenarioOverlay options.");
  if (raw.length === 0) fail("options is empty: give at least one ScenarioOverlay option.");
  if (raw.length > MAX_DESIGN_OPTIONS) fail(`options has ${raw.length} entries; at most ${MAX_DESIGN_OPTIONS} are compared at once.`);
  const seen = new Set<string>();
  return raw.map((entry: unknown, i) => {
    const read = readScenarioOverlay(entry);
    if (!read.ok) fail(`options[${i}] is not a ScenarioOverlay: ${read.reason}.`);
    const id = read.overlay.scenario.id;
    if (id === BASELINE_OPTION_ID) fail(`options[${i}] uses the id "${BASELINE_OPTION_ID}", which names the model as it stands. Pick another id.`);
    if (seen.has(id)) fail(`options[${i}] repeats the id "${id}". Each option needs its own id.`);
    seen.add(id);
    return read.overlay;
  });
}

/** The metrics to run: the default when omitted, refused when empty or unknown. */
export function readDesignOptionMetrics(raw: unknown): DesignOptionMetric[] {
  if (raw === undefined) return [...DEFAULT_DESIGN_OPTION_METRICS];
  if (!Array.isArray(raw)) fail(`metrics must be a list of ${DESIGN_OPTION_METRICS.map((m) => `"${m}"`).join(", ")}.`);
  if (raw.length === 0) fail("metrics is empty: name at least one metric, or leave it out for energy, quantities and cost.");
  const out: DesignOptionMetric[] = [];
  for (const m of raw) {
    const known = DESIGN_OPTION_METRICS.find((k) => k === m);
    if (known === undefined) fail(`"${String(m)}" is not a metric. Use ${DESIGN_OPTION_METRICS.map((k) => `"${k}"`).join(", ")}.`);
    if (out.includes(known)) fail(`metrics names "${known}" twice.`);
    out.push(known);
  }
  return out;
}

export function overlayDigest(overlay: ScenarioOverlay): string {
  const { kept, ...own } = overlay;
  return sha384Digest(canonicalBytes({ ...(kept ?? {}), ...own }));
}

function energyOf(entry: ScenarioEvaluationEntry): DesignOptionEnergy {
  return {
    siteEuiKbtuPerFt2Yr: entry.annualEnergy.siteEuiKbtuPerFt2Yr,
    siteEuiKwhPerM2Yr: entry.annualEnergy.siteEuiKwhPerM2Yr,
    annualSiteKwh: entry.annualEnergy.totalSiteKwh,
    electricityKwh: entry.annualEnergy.endUses.electricityTotalKwh,
    fuelKwh: entry.annualEnergy.endUses.fuelTotalKwh,
    annualEnergyCostUsd: entry.annualEnergy.estimatedAnnualEnergyCostUsd,
    peakCoolingW: entry.peakCoolingW,
    peakHeatingW: entry.peakHeatingW,
    envelopeUaWPerK: entry.envelopeUaWPerK,
    conditionedAreaM2: entry.conditionedAreaM2,
    source: entry.annualEnergy.source,
  };
}

/** One unpriced line in words, with what makes it differ between two takeoffs. */
function unpricedLines(priced: PricedTakeoff): Map<string, string> {
  const out = new Map<string, string>();
  for (const l of priced.noRate) {
    out.set(`no-rate|${l.system}|${l.code}|${l.stageId ?? ""}|${l.sizeGroup ?? ""}|${l.systemId ?? ""}|${l.systemKind ?? ""}|${l.elementCount}`, `${l.groupLabel} (${l.elementCount}, no rate)`);
  }
  for (const l of priced.unpriced) {
    out.set(`unpriced|${l.takeoffKey}|${l.measure}|${l.elementCount ?? ""}`, `${l.groupLabel} (${l.reason})`);
  }
  return out;
}

/** Elements each measure prices. An overlay adds and removes no element, so a fork that prices a different count moved some in or out of the book. */
function pricedCounts(priced: PricedTakeoff): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of priced.lines) out.set(l.measure, (out.get(l.measure) ?? 0) + l.quantityFrom.elementCount);
  return out;
}

function countsDiffer(base: Map<string, number>, mine: Map<string, number>): string[] {
  return [...new Set([...base.keys(), ...mine.keys()])].sort().flatMap((m) => {
    const a = base.get(m) ?? 0;
    const b = mine.get(m) ?? 0;
    return a === b ? [] : [`${m}: ${a} element(s) priced on the baseline, ${b} on this option`];
  });
}

interface PricedSide {
  readonly priced?: PricedTakeoff;
  readonly scope?: ReadonlyMap<string, string>;
  readonly reason?: string;
}

function priceSide(model: ModelState, input: DesignOptionCostInput, ids: ReadonlySet<string>): PricedSide {
  try {
    return priceTakeoffWithScope(model, input.source.id, input.reader ?? input.source.party.id, ids, { sources: [input.source] });
  } catch (err) {
    return { reason: err instanceof Error ? err.message : String(err) };
  }
}

/** Price the chosen baseline and its alternatives with the same coverage checks for the ledger and option report. */
export function priceDesignOptions(
  model: ModelState,
  applied: readonly (Pick<AppliedScenario, "scenario" | "after" | "afterElements" | "changedIds"> & { readonly allowElementAddRemove?: boolean })[],
  book: DesignOptionCostInput | undefined,
  skip: (id: string, reason: string) => void,
  missingReason = COST_NOT_GIVEN,
  options?: { readonly allowElementAddRemove?: boolean },
): Map<string, DesignOptionCost> {
  const defaultAllowAddRemove = options?.allowElementAddRemove === true;
  const cost = new Map<string, DesignOptionCost>();
  const skipAll = (reason: string) => {
    skip(BASELINE_OPTION_ID, reason);
    for (const a of applied) skip(a.scenario.id, reason);
  };
  if (!book) {
    skipAll(missingReason);
    return cost;
  }
  const touched = new Set<string>();
  for (const a of applied) {
    for (const id of affectedTakeoffIds(model.elements, a.afterElements, a.changedIds)) touched.add(id);
  }
  const base = priceSide(model, book, touched);
  if (!base.priced) skipAll(base.reason ?? "The price book could not be read.");
  else if (base.priced.coverage.status === "unpriced" || base.priced.lines.length === 0) skipAll(`The price book "${book.source.id}" has no rate for anything this model measures.`);
  else {
    const baseUnpriced = unpricedLines(base.priced);
    const baseCounts = pricedCounts(base.priced);
    const pricedClasses = new Set(base.priced.lines.flatMap((l) => (l.classId ? [l.classId] : [])));
    const row = (priced: PricedTakeoff, unpriced: Map<string, string>): DesignOptionCost => ({
      sourceId: priced.source.id,
      currency: priced.total.currency,
      totalMinor: priced.total.minor,
      deltaMinor: priced.total.minor - (base.priced?.total.minor ?? 0),
      unpriced: [...unpriced.values()].sort(),
    });
    cost.set(BASELINE_OPTION_ID, row(base.priced, baseUnpriced));
    for (const a of applied) {
      const side = priceSide(a.after, book, touched);
      if (!side.priced) {
        skip(a.scenario.id, side.reason ?? "The price book could not be read.");
        continue;
      }
      const mine = unpricedLines(side.priced);
      const changed = [...new Set([...mine.keys(), ...baseUnpriced.keys()])].filter((k) => mine.has(k) !== baseUnpriced.has(k)).map((k) => mine.get(k) ?? baseUnpriced.get(k) ?? k);
      if (changed.length > 0) {
        skip(a.scenario.id, `The option changes lines the price book can't price: ${[...new Set(changed)].sort().join("; ")}.`);
        continue;
      }
      const before = base.scope ?? new Map<string, string>();
      const after = side.scope ?? new Map<string, string>();
      const allowAddRemove = a.allowElementAddRemove ?? defaultAllowAddRemove;
      if (!allowAddRemove) {
        // A book priced by type or class can drop an element silently (no "no rate" line): count what each side prices.
        const moved = countsDiffer(baseCounts, pricedCounts(side.priced));
        if (moved.length > 0) {
          skip(a.scenario.id, `The option moves elements in or out of what the price book prices (${moved.join("; ")}). Give the book a rate for the option's types.`);
          continue;
        }
        // Equal totals can price different elements, or conceal a replacement
        // between two types that the book does not price at all.
        const different = [...new Set([...before.keys(), ...after.keys()])].filter((id) => before.get(id) !== after.get(id));
        if (different.length) {
          skip(a.scenario.id, `The option changes which elements are priced by each measure or changes unpriced work (${different.length} affected). Supply rates for both sides.`);
          continue;
        }
      } else {
        // On a branch, elements may be added or removed. Shared elements must keep identical pricing scope;
        // any added or removed element in a priced class must actually be priced on the side where it exists.
        const sharedDifferent = [...new Set([...before.keys(), ...after.keys()])].filter(
          (id) => Object.hasOwn(model.elements, id) && Object.hasOwn(a.afterElements, id) && before.get(id) !== after.get(id),
        );
        if (sharedDifferent.length > 0) {
          skip(a.scenario.id, `The option changes which elements are priced by each measure or changes unpriced work (${sharedDifferent.length} affected). Supply rates for both sides.`);
          continue;
        }
        const unpricedAddedOrRemoved: string[] = [];
        for (const id of a.changedIds) {
          const inBase = Object.hasOwn(model.elements, id);
          const inAfter = Object.hasOwn(a.afterElements, id);
          if (!inBase && inAfter) {
            const cls: unknown = Reflect.get(a.afterElements[id] ?? {}, "classId");
            if (typeof cls === "string" && pricedClasses.has(cls) && !after.has(id)) unpricedAddedOrRemoved.push(id);
          } else if (inBase && !inAfter) {
            const cls: unknown = Reflect.get(model.elements[id] ?? {}, "classId");
            if (typeof cls === "string" && pricedClasses.has(cls) && !before.has(id)) unpricedAddedOrRemoved.push(id);
          }
        }
        if (unpricedAddedOrRemoved.length > 0) {
          skip(a.scenario.id, `The option adds or removes elements that the price book has no rate for (${unpricedAddedOrRemoved.join(", ")}). Supply rates for their types.`);
          continue;
        }
      }
      cost.set(a.scenario.id, row(side.priced, mine));
    }
  }
  return cost;
}

/**
 * Evaluate the baseline `ModelState` and pre-built alternative `ModelState`s
 * side by side on energy, quantities, cost and embodied carbon (#2262 / #2353).
 * Used both by `compareDesignOptions` (overlays) and by `branches.compareToBaseMetrics`
 * (saved option branches), so every metric uses one shared evaluator with zero duplicated math.
 */
export function compareDesignOptionModels(
  baseModel: ModelState,
  alternatives: readonly DesignOptionModelAlternative[],
  input: CompareDesignOptionModelsInput,
): DesignOptionComparison {
  const carbonInput = readDesignOptionCarbonInput(input.carbon);
  const maintenanceInput = readDesignOptionMaintenanceInput(input.maintenance);
  const metrics = readDesignOptionMetrics(input.metrics);
  if (input.metrics === undefined) {
    if (carbonInput !== undefined && !metrics.includes("carbon")) metrics.push("carbon");
    if (maintenanceInput !== undefined && !metrics.includes("maintenance")) metrics.push("maintenance");
  }
  const want = new Set(metrics);
  const warnings: string[] = [];
  const notCompared = new Map<string, DesignOptionNotCompared[]>([
    [BASELINE_OPTION_ID, []],
    ...alternatives.map((a): [string, DesignOptionNotCompared[]] => [a.id, []]),
  ]);
  const skip = (id: string, metric: DesignOptionMetric, reason: string) => notCompared.get(id)?.push({ metric, reason });
  const skipAll = (metric: DesignOptionMetric, reason: string) => {
    for (const id of notCompared.keys()) skip(id, metric, reason);
  };
  for (const a of alternatives) {
    const skipped = a.skippedIds ?? [];
    if (skipped.length > 0) warnings.push(`Option "${a.id}" names ${skipped.length} element id(s) that aren't in the model: ${skipped.join(", ")}.`);
    if (a.changedIds.length === 0) warnings.push(`Option "${a.id}" changes nothing in this model.`);
  }

  // Energy: same evaluateOneModelState path as compareScenarios, value for value.
  const energy = new Map<string, DesignOptionEnergy>();
  if (want.has("energy")) {
    const climate = resolveSiteClimate(baseModel);
    if (climate.source === "assumed_default") {
      skipAll("energy", "The site has no climate zone and no weather station, so annual energy would use an assumed climate. Set site.climate.climateZone.");
    } else {
      const report = compareModelStatesEnergy(
        baseModel,
        alternatives.map((a) => ({ id: a.id, label: a.label, model: a.model })),
        input.energy,
      );
      warnings.push(...report.warnings);
      const cautions = new Map<string, string[]>();
      for (const entry of [report.baseline, ...report.alternatives]) {
        for (const warning of entry.annualEnergy.warnings) {
          const affected = cautions.get(warning) ?? [];
          affected.push(entry.id);
          cautions.set(warning, affected);
        }
        if (entry.annualEnergy.incompleteYear) {
          skip(entry.id, "energy", "Energy use for the full weather year is missing. Supply an annual total or a complete year of meter readings.");
          continue;
        }
        if (!(entry.conditionedAreaM2 > 0)) skip(entry.id, "energy", "No conditioned floor area is modelled, so there is no energy use intensity. Add spaces inside the envelope.");
        else energy.set(entry.id, energyOf(entry));
      }
      for (const [message, ids] of cautions) {
        warnings.push(`${ids.length === report.alternatives.length + 1 ? "All options including baseline" : ids.join(", ")}: ${message}`);
      }
    }
  }

  // Quantities: the same delta read compareScenarios uses.
  const display = unitSystemOf(baseModel) === "metric" ? "metric" : "us";
  const quantities = new Map<string, readonly QuantityDeltaEvidence[]>();
  if (want.has("quantities")) {
    for (const a of alternatives) quantities.set(a.id, quantityDeltasBetween(baseModel.elements, a.model.elements, a.changedIds, { display }));
  }

  const appliedForCost = alternatives.map((a) => ({
    scenario: { id: a.id, label: a.label, kind: "alternative" as const },
    after: a.model,
    afterElements: a.model.elements,
    changedIds: a.changedIds,
    ...(a.allowElementAddRemove !== undefined ? { allowElementAddRemove: a.allowElementAddRemove } : {}),
  }));
  const cost = want.has("cost")
    ? priceDesignOptions(
        baseModel,
        appliedForCost,
        input.cost,
        (id, reason) => skip(id, "cost", reason),
        input.costNotGivenReason,
        { allowElementAddRemove: input.allowElementAddRemove === true },
      )
    : new Map<string, DesignOptionCost>();

  const appliedForMetrics: readonly AppliedScenario[] = alternatives.map((a) => ({
    scenario: { id: a.id, label: a.label, kind: "alternative" as const },
    after: a.model,
    afterElements: a.model.elements,
    changedIds: a.changedIds,
    skippedIds: a.skippedIds ?? [],
  }));
  const carbon = want.has("carbon")
    ? compareCarbonOptions(baseModel, appliedForMetrics, carbonInput, (id, reason) => skip(id, "carbon", reason), warnings, input.carbonNotGivenReason)
    : new Map<string, DesignOptionCarbon>();

  const maintenance = want.has("maintenance")
    ? compareMaintenanceOptions(baseModel, appliedForMetrics, maintenanceInput, (id, reason) => skip(id, "maintenance", reason), warnings, input.maintenanceNotGivenReason)
    : new Map<string, DesignOptionMaintenance>();

  const baselineProvenance: DesignOptionSourceProvenance = {
    sourceKind: "baseline",
    modelId: baseModel.modelId,
    baseRevision: Number(baseModel.revision),
    headRevision: Number(baseModel.revision),
    label: "Baseline",
  };
  const rowOf = (option: string, label: string, alt?: DesignOptionModelAlternative): DesignOptionRow => {
    const provenance = alt ? alt.provenance : baselineProvenance;
    const sourceKind = alt ? (alt.sourceKind ?? alt.provenance?.sourceKind) : "baseline";
    return {
      option,
      label,
      ...(sourceKind !== undefined ? { sourceKind } : {}),
      ...(provenance !== undefined ? { provenance } : {}),
      changedIds: alt?.changedIds ?? [],
      skippedIds: alt?.skippedIds ?? [],
      ...(energy.has(option) ? { energy: energy.get(option) } : {}),
      ...(want.has("quantities") ? { quantities: quantities.get(option) ?? [] } : {}),
      ...(cost.has(option) ? { cost: cost.get(option) } : {}),
      ...(carbon.has(option) ? { carbon: carbon.get(option) } : {}),
      ...(maintenance.has(option) ? { maintenance: maintenance.get(option) } : {}),
      notCompared: notCompared.get(option) ?? [],
    };
  };
  const baseline = rowOf(BASELINE_OPTION_ID, "Baseline");
  const rows = alternatives.map((a) => rowOf(a.id, a.label, a));
  const all = [baseline, ...rows];
  const rank = (value: (r: DesignOptionRow) => number | undefined): string[] =>
    all.flatMap((r) => {
      const v = value(r);
      return v === undefined ? [] : [{ id: r.option, v }];
    }).sort((a, b) => a.v - b.v || a.id.localeCompare(b.id)).map((r) => r.id);

  const maintenanceRankValue = (r: DesignOptionRow): number | undefined => {
    const m = r.maintenance;
    if (!m) return undefined;
    if (m.annualCost) return m.annualCost.totalMinorPerYr;
    if (m.coverage.assetsWithTasks > 0) return m.annualTaskEvents;
    return m.annualReplacementCycles ?? undefined;
  };

  const optionCopyBasisEntries = alternatives.flatMap((a): [string, DesignOptionCopyBasis][] => {
    const p = a.provenance;
    if (!p || p.sourceKind !== "option_copy" || !p.lineageId || !p.parentModelId || p.baseRevision === undefined || p.headRevision === undefined) {
      return [];
    }
    return [[a.id, {
      modelId: p.modelId,
      lineageId: p.lineageId,
      lineageRole: "option",
      parentModelId: p.parentModelId,
      baseRevision: p.baseRevision,
      headRevision: p.headRevision,
    }]];
  });

  return {
    basis: {
      modelId: baseModel.modelId,
      revision: Number(baseModel.revision),
      overlayDigests: Object.fromEntries(alternatives.flatMap((a) => (a.digest ? [[a.id, a.digest]] : []))),
      ...(optionCopyBasisEntries.length > 0 ? { optionCopyRevisions: Object.fromEntries(optionCopyBasisEntries) } : {}),
    },
    metrics,
    baseline,
    rows,
    rankedBy: {
      ...(want.has("energy") ? { energy: rank((r) => r.energy?.siteEuiKbtuPerFt2Yr) } : {}),
      ...(want.has("cost") ? { cost: rank((r) => r.cost?.totalMinor) } : {}),
      ...(want.has("carbon") ? { carbon: rank((r) => r.carbon?.totalKgCo2e) } : {}),
      ...(want.has("maintenance") ? { maintenance: rank(maintenanceRankValue) } : {}),
    },
    warnings,
  };
}

/**
 * The baseline and each option on the chosen metrics, from one model revision.
 * Refuses (throws, in words) only input the caller has to fix: missing, empty
 * or unreadable options, more than four, a repeated or reserved id, an empty or
 * unknown metric list.
 */
export function compareDesignOptions(model: ModelState, input: CompareDesignOptionsInput): DesignOptionComparison {
  const overlays = readDesignOptions(input.options);
  const applied: AppliedScenario[] = overlays.map((o) => applyScenarioOverlay(model, o));
  const alternatives: DesignOptionModelAlternative[] = applied.map((a, idx) => {
    const overlay = overlays[idx];
    return {
      id: a.scenario.id,
      label: a.scenario.label,
      model: a.after,
      changedIds: a.changedIds,
      skippedIds: a.skippedIds,
      sourceKind: "overlay",
      provenance: {
        sourceKind: "overlay",
        modelId: model.modelId,
        baseRevision: Number(model.revision),
        label: a.scenario.label,
      },
      allowElementAddRemove: false,
      ...(overlay ? { digest: overlayDigest(overlay) } : {}),
    };
  });
  return compareDesignOptionModels(model, alternatives, {
    ...(input.metrics !== undefined ? { metrics: input.metrics } : {}),
    ...(input.cost !== undefined ? { cost: input.cost } : {}),
    ...(input.carbon !== undefined ? { carbon: input.carbon } : {}),
    ...(input.energy !== undefined ? { energy: input.energy } : {}),
    ...(input.costNotGivenReason !== undefined ? { costNotGivenReason: input.costNotGivenReason } : {}),
    ...(input.maintenance !== undefined ? { maintenance: input.maintenance } : {}),
    ...(input.carbonNotGivenReason !== undefined ? { carbonNotGivenReason: input.carbonNotGivenReason } : {}),
    ...(input.maintenanceNotGivenReason !== undefined ? { maintenanceNotGivenReason: input.maintenanceNotGivenReason } : {}),
    allowElementAddRemove: false,
  });
}
