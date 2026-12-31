// SPDX-License-Identifier: Apache-2.0
import {
  assetRegister,
  assetRegisterOptionsProblem,
  elementValues,
  isLiveElement,
  type AppliedScenario,
  type AssetRegisterOptions,
  type ModelState,
} from "@permitzip/bim-kernel";

/**
 * Annual maintenance cost & schedule column for `compareDesignOptions` (#2262).
 *
 * Reads handover care fields already stored on part types/instances through
 * kernel `assetRegister` (`expectedLifeYears`, `maintenance` tasks with
 * `intervalMonths`), and combines them with optional caller-supplied
 * maintenance rates in memory only (money is NEVER stored in the model).
 *
 * Two honest modes:
 * - `"cost_and_schedule"`: caller supplied `maintenance: { currency, rates }`.
 *   Computes annual preventive maintenance (`costPerOccurrenceMinor × 12 / intervalMonths`
 *   plus per-type `annualCostMinor`) and annualized replacement reserve
 *   (`replacementCostMinor / expectedLifeYears` — ONLY when `expectedLifeYears`
 *   is actually modeled, never guessed!).
 * - `"schedule_only"`: no caller rates supplied, but modeled parts carry
 *   handover tasks / `expectedLifeYears`. Reports task count, annual task
 *   events/yr, and annualized replacement cycles/yr honestly with `annualCost`
 *   omitted.
 *
 * Missing rates, missing service life, unreadable asset care, or options that
 * swap onto unrated / uncared types are reported as `"not compared"` with the
 * exact reason, never silently treated as $0 or 0 tasks/yr.
 */

const BASELINE_ID = "baseline";
export const MAINTENANCE_NO_DATA_REASON =
  "No maintenance data is available for these options: no compared parts carry handover expected life or maintenance tasks, and no maintenance rates were given.";

/** One caller-supplied maintenance rate (read in memory only; never stored in the model). */
export interface DesignOptionMaintenanceRate {
  /** Part type id or element type id this rate applies to. Omit only when matching a task name across types. */
  readonly typeId?: string;
  /** Exact maintenance task name (case-insensitive trimmed match against `MaintenanceTask.task`). */
  readonly task?: string;
  /** Cost per single task occurrence (minor units), multiplied by `12 / task.intervalMonths`. Requires `task`. */
  readonly costPerOccurrenceMinor?: number;
  /** Fixed annual preventive maintenance cost per unit of `typeId` (minor units/yr). Requires `typeId` without `task`. */
  readonly annualCostMinor?: number;
  /** Replacement cost per unit at end of `expectedLifeYears` (minor units), annualized as `replacementCostMinor / expectedLifeYears`. Requires `typeId` without `task`, and never guesses missing `expectedLifeYears`. */
  readonly replacementCostMinor?: number;
  /** Required source attribution for this rate (e.g. `"FM service contract"`, `"Illustrative synthetic"`). */
  readonly source: string;
}

export interface DesignOptionMaintenanceInput {
  /** Optional asset register filter (categories, families, spaces) to scope placed parts. */
  readonly filter?: AssetRegisterOptions;
  /** Three-letter ISO 4217 currency code (e.g. `"USD"`). Required when `rates` are supplied. */
  readonly currency?: string;
  /** Caller-supplied maintenance and/or replacement rates, read in memory only and never stored in the model. */
  readonly rates?: readonly DesignOptionMaintenanceRate[] | (() => readonly DesignOptionMaintenanceRate[]);
  /** Optional identifier for the caller's maintenance rate book. */
  readonly sourceId?: string;
}

export type DesignOptionMaintenanceMode = "cost_and_schedule" | "schedule_only";
export type DesignOptionMaintenanceCoverageStatus = "complete" | "partial" | "unrated";

export interface DesignOptionMaintenanceCost {
  readonly sourceId?: string;
  readonly currency: string;
  /** Annual preventive maintenance cost (handover tasks + annual type rates), minor units/yr. */
  readonly preventiveMinorPerYr: number;
  /** Annualized replacement reserve cost (`replacementCostMinor / expectedLifeYears`), minor units/yr. */
  readonly replacementMinorPerYr: number;
  /** Total annual maintenance cost (`preventiveMinorPerYr + replacementMinorPerYr`), minor units/yr. */
  readonly totalMinorPerYr: number;
  /** This row's total annual cost less baseline's, minor units/yr (0 for baseline). */
  readonly deltaMinorPerYr: number;
}

export interface DesignOptionMaintenanceCoverage {
  readonly status: DesignOptionMaintenanceCoverageStatus;
  readonly assetsTotal: number;
  readonly assetsWithTasks: number;
  readonly assetsMissingTasks: number;
  readonly assetsWithExpectedLife: number;
  readonly assetsMissingExpectedLife: number;
  readonly ratedItems: number;
  readonly unratedItems: number;
}

export interface DesignOptionMaintenance {
  readonly mode: DesignOptionMaintenanceMode;
  /** Total scheduled maintenance task definitions across placed assets in scope. */
  readonly taskCount: number;
  /** Annual maintenance task occurrences/yr (`sum(12 / intervalMonths)`). */
  readonly annualTaskEvents: number;
  /** Delta in annual task events/yr vs baseline (0 for baseline). */
  readonly deltaAnnualTaskEvents: number;
  /** Annualized replacement cycles/yr (`sum(1 / expectedLifeYears)`) across assets with modeled `expectedLifeYears`, or null if none carry `expectedLifeYears`. */
  readonly annualReplacementCycles: number | null;
  /** Delta in annualized replacement cycles/yr vs baseline, or null if either side lacks `expectedLifeYears`. */
  readonly deltaAnnualReplacementCycles: number | null;
  /** Present only when caller supplied `rates` (and `currency`). Never stored in the model. */
  readonly annualCost?: DesignOptionMaintenanceCost;
  readonly coverage: DesignOptionMaintenanceCoverage;
  /** Unrated tasks or assets missing expected-life/maintenance data, in words, sorted. */
  readonly unrated: readonly string[];
}

const MAINT_INPUT_KEYS = new Set(["filter", "currency", "rates", "sourceId"]);
const MAINT_FILTER_KEYS = new Set(["categories", "families", "spaces"]);
const MAINT_RATE_KEYS = new Set(["typeId", "task", "costPerOccurrenceMinor", "annualCostMinor", "replacementCostMinor", "source"]);

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const round4 = (v: number): number => Math.round(v * 10000) / 10000 || 0;
const normTask = (name: string): string => name.trim().toLowerCase();

function fail(message: string): never {
  throw new Error(message);
}

function checkKeys(obj: Readonly<Record<string, unknown>>, allowed: ReadonlySet<string>, where: string): void {
  const unknown = Object.keys(obj).filter((k) => !allowed.has(k));
  if (unknown.length > 0) {
    fail(`${where} has ${unknown.map((k) => `"${k}"`).join(", ")}, which it doesn't take. Use ${[...allowed].join(", ")}.`);
  }
}

function readNonNegative(v: unknown, where: string): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) fail(`${where} must be a finite number of zero or more (minor units).`);
  return v;
}

function readRate(raw: unknown, where: string): DesignOptionMaintenanceRate {
  if (!isRecord(raw)) fail(`${where} must be an object with source, a target (typeId and/or task), and a rate.`);
  checkKeys(raw, MAINT_RATE_KEYS, where);
  if (!nonEmpty(raw.source)) fail(`${where}.source is required: name the maintenance contract, rate book or synthetic source.`);
  if (raw.typeId !== undefined && !nonEmpty(raw.typeId)) fail(`${where}.typeId must be a non-empty type id.`);
  if (raw.task !== undefined && !nonEmpty(raw.task)) fail(`${where}.task must be a non-empty task name.`);
  if (raw.typeId === undefined && raw.task === undefined) fail(`${where} must name typeId, task, or both.`);

  const hasOccurrence = raw.costPerOccurrenceMinor !== undefined;
  const hasAnnual = raw.annualCostMinor !== undefined;
  const hasReplacement = raw.replacementCostMinor !== undefined;
  if (!hasOccurrence && !hasAnnual && !hasReplacement) {
    fail(`${where} needs at least one of costPerOccurrenceMinor, annualCostMinor or replacementCostMinor.`);
  }
  let costPerOccurrenceMinor: number | undefined;
  let annualCostMinor: number | undefined;
  let replacementCostMinor: number | undefined;
  if (hasOccurrence) {
    costPerOccurrenceMinor = readNonNegative(raw.costPerOccurrenceMinor, `${where}.costPerOccurrenceMinor`);
    if (raw.task === undefined) fail(`${where}.costPerOccurrenceMinor requires task.`);
    if (hasAnnual || hasReplacement) fail(`${where}.costPerOccurrenceMinor cannot be combined with annualCostMinor or replacementCostMinor.`);
  }
  if (hasAnnual) {
    annualCostMinor = readNonNegative(raw.annualCostMinor, `${where}.annualCostMinor`);
    if (raw.typeId === undefined || raw.task !== undefined) fail(`${where}.annualCostMinor requires typeId (without task).`);
  }
  if (hasReplacement) {
    replacementCostMinor = readNonNegative(raw.replacementCostMinor, `${where}.replacementCostMinor`);
    if (raw.typeId === undefined || raw.task !== undefined) fail(`${where}.replacementCostMinor requires typeId (without task).`);
  }
  return {
    ...(nonEmpty(raw.typeId) ? { typeId: raw.typeId } : {}),
    ...(nonEmpty(raw.task) ? { task: raw.task } : {}),
    ...(costPerOccurrenceMinor !== undefined ? { costPerOccurrenceMinor } : {}),
    ...(annualCostMinor !== undefined ? { annualCostMinor } : {}),
    ...(replacementCostMinor !== undefined ? { replacementCostMinor } : {}),
    source: raw.source,
  };
}

/** Validate caller-supplied `maintenance` input before reading the model. Returns undefined when omitted. */
export function readDesignOptionMaintenanceInput(raw: unknown): DesignOptionMaintenanceInput | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) fail("maintenance must be { filter?, currency?, rates?, sourceId? }.");
  checkKeys(raw, MAINT_INPUT_KEYS, "maintenance");
  let filter: AssetRegisterOptions | undefined;
  if (raw.filter !== undefined) {
    if (!isRecord(raw.filter)) fail("maintenance.filter must be { categories?, families?, spaces? }.");
    checkKeys(raw.filter, MAINT_FILTER_KEYS, "maintenance.filter");
    const candidate = raw.filter as AssetRegisterOptions;
    const problem = assetRegisterOptionsProblem(candidate);
    if (problem) fail(`maintenance.filter: ${problem}.`);
    filter = {
      ...(candidate.categories !== undefined ? { categories: candidate.categories } : {}),
      ...(candidate.families !== undefined ? { families: candidate.families } : {}),
      ...(candidate.spaces !== undefined ? { spaces: candidate.spaces } : {}),
    };
  }
  if (raw.sourceId !== undefined && !nonEmpty(raw.sourceId)) fail("maintenance.sourceId must be non-empty text when given.");
  const hasRates = raw.rates !== undefined;
  let currency: string | undefined;
  if (raw.currency !== undefined) {
    if (typeof raw.currency !== "string" || !/^[A-Z]{3}$/.test(raw.currency)) {
      fail('maintenance.currency must be three capital letters, such as "USD".');
    }
    if (!hasRates) fail("maintenance.currency requires maintenance.rates.");
    currency = raw.currency;
  }
  let rates: readonly DesignOptionMaintenanceRate[] | (() => readonly DesignOptionMaintenanceRate[]) | undefined;
  if (hasRates) {
    if (currency === undefined) fail('maintenance.rates requires maintenance.currency (three capital letters, such as "USD").');
    const ratesRaw = raw.rates;
    if (typeof ratesRaw === "function") {
      const fn = ratesRaw as () => unknown;
      rates = () => {
        const list = fn();
        if (!Array.isArray(list)) fail("maintenance.rates() must return a list of maintenance rates.");
        return list.map((r, i) => readRate(r, `maintenance.rates[${i}]`));
      };
    } else if (Array.isArray(ratesRaw)) {
      rates = ratesRaw.map((r, i) => readRate(r, `maintenance.rates[${i}]`));
    } else {
      fail("maintenance.rates must be a list of maintenance rates or a function returning one.");
    }
  }
  return {
    ...(filter !== undefined ? { filter } : {}),
    ...(currency !== undefined ? { currency } : {}),
    ...(rates !== undefined ? { rates } : {}),
    ...(nonEmpty(raw.sourceId) ? { sourceId: raw.sourceId } : {}),
  };
}

interface MaintenanceSide {
  readonly taskCount: number;
  readonly annualTaskEvents: number;
  readonly annualReplacementCycles: number | null;
  readonly preventiveMinorPerYr: number;
  readonly replacementMinorPerYr: number;
  readonly totalMinorPerYr: number;
  readonly assetsTotal: number;
  readonly assetsWithTasks: number;
  readonly assetsMissingTasks: number;
  readonly assetsWithExpectedLife: number;
  readonly assetsMissingExpectedLife: number;
  readonly ratedItems: number;
  readonly unrated: ReadonlyMap<string, string>;
  readonly ratedCounts: ReadonlyMap<string, number>;
  readonly scope: ReadonlyMap<string, string>;
  readonly problems: ReadonlyMap<string, string>;
  readonly partsWithCare: ReadonlySet<string>;
  readonly partsWithoutCare: ReadonlySet<string>;
}

function evaluateMaintenanceSide(
  model: ModelState,
  filter: AssetRegisterOptions | undefined,
  rates: readonly DesignOptionMaintenanceRate[] | undefined,
  touched: ReadonlySet<string>,
): MaintenanceSide {
  const reg = assetRegister(model.elements, filter ?? {});
  const problems = new Map<string, string>();
  for (const p of reg.problems) problems.set(`${p.elementId}|${p.message}`, p.message);

  const taskRateByTypeAndName = new Map<string, DesignOptionMaintenanceRate>();
  const taskRateByName = new Map<string, DesignOptionMaintenanceRate>();
  const annualByType = new Map<string, DesignOptionMaintenanceRate>();
  const replacementByType = new Map<string, DesignOptionMaintenanceRate>();

  for (const r of rates ?? []) {
    if (r.task !== undefined && r.costPerOccurrenceMinor !== undefined) {
      if (r.typeId !== undefined) taskRateByTypeAndName.set(`${r.typeId}\u0000${normTask(r.task)}`, r);
      else taskRateByName.set(normTask(r.task), r);
    }
    if (r.typeId !== undefined && r.annualCostMinor !== undefined) annualByType.set(r.typeId, r);
    if (r.typeId !== undefined && r.replacementCostMinor !== undefined) replacementByType.set(r.typeId, r);
  }

  let taskCount = 0;
  let annualTaskEvents = 0;
  let replacementCycles = 0;
  let assetsWithTasks = 0;
  let assetsMissingTasks = 0;
  let assetsWithExpectedLife = 0;
  let assetsMissingExpectedLife = 0;
  let preventiveExact = 0;
  let replacementExact = 0;
  let ratedItems = 0;

  const unrated = new Map<string, string>();
  const ratedCounts = new Map<string, number>();
  const scopeTokens = new Map<string, Set<string>>();
  const partsWithCare = new Set<string>();
  const partsWithoutCare = new Set<string>();

  const addCount = (key: string) => ratedCounts.set(key, (ratedCounts.get(key) ?? 0) + 1);
  const addScope = (id: string, token: string) => {
    let s = scopeTokens.get(id);
    if (!s) scopeTokens.set(id, (s = new Set()));
    s.add(token);
  };

  for (const row of reg.rows) {
    const tasks = row.maintenance.value ?? [];
    const life = row.expectedLifeYears.value;
    const hasTasks = row.maintenance.basis !== "missing" && tasks.length > 0;
    const hasLife = row.expectedLifeYears.basis !== "missing" && life !== null;

    if (hasTasks) assetsWithTasks += 1;
    else assetsMissingTasks += 1;
    if (hasLife) {
      assetsWithExpectedLife += 1;
      replacementCycles += 1 / life;
    } else {
      assetsMissingExpectedLife += 1;
    }

    if (hasTasks || hasLife) partsWithCare.add(row.elementId);
    else partsWithoutCare.add(row.elementId);

    for (const t of tasks) {
      taskCount += 1;
      annualTaskEvents += 12 / t.intervalMonths;
    }

    if (rates !== undefined) {
      const typeAnnual = annualByType.get(row.type.id);
      const typeRepl = replacementByType.get(row.type.id);
      let partPreventiveRated = false;
      let partReplacementRated = false;

      if (typeAnnual?.annualCostMinor !== undefined) {
        preventiveExact += typeAnnual.annualCostMinor;
        ratedItems += 1;
        partPreventiveRated = true;
      }

      for (const t of tasks) {
        const taskRate = taskRateByTypeAndName.get(`${row.type.id}\u0000${normTask(t.task)}`) ?? taskRateByName.get(normTask(t.task));
        if (taskRate?.costPerOccurrenceMinor !== undefined) {
          preventiveExact += taskRate.costPerOccurrenceMinor * (12 / t.intervalMonths);
          ratedItems += 1;
          partPreventiveRated = true;
        } else if (!typeAnnual) {
          unrated.set(
            `task|${row.type.id}|${normTask(t.task)}|${t.intervalMonths}`,
            `${row.type.label}: ${t.task} (no maintenance rate)`,
          );
          if (touched.has(row.elementId)) addScope(row.elementId, `part:unrated_task:${normTask(t.task)}`);
        }
      }

      if (partPreventiveRated) {
        addCount("part:preventive");
        if (touched.has(row.elementId)) addScope(row.elementId, "part:preventive");
      }

      if (typeRepl?.replacementCostMinor !== undefined) {
        if (hasLife) {
          replacementExact += typeRepl.replacementCostMinor / life;
          ratedItems += 1;
          partReplacementRated = true;
          addCount("part:replacement");
          if (touched.has(row.elementId)) addScope(row.elementId, "part:replacement");
        } else {
          unrated.set(
            `life|${row.type.id}`,
            `${row.type.label}: missing expectedLifeYears for annualized replacement cost`,
          );
          if (touched.has(row.elementId)) addScope(row.elementId, "part:missing_life");
        }
      }

      if (!partPreventiveRated && !partReplacementRated && touched.has(row.elementId)) {
        addScope(row.elementId, "part:unrated");
      }
    } else if (touched.has(row.elementId)) {
      addScope(row.elementId, `schedule:${hasTasks ? "tasks" : "no_tasks"}:${hasLife ? "life" : "no_life"}`);
    }
  }

  // Non-part typed elements (e.g. windows, doors, walls) when caller supplies explicit `annualCostMinor` by `typeId`.
  if (rates !== undefined && annualByType.size > 0) {
    for (const el of elementValues(model.elements)) {
      if (el.kind === "part" || !isLiveElement(el)) continue;
      const typeId = "typeId" in el && typeof el.typeId === "string" ? el.typeId : undefined;
      if (!typeId) continue;
      const rate = annualByType.get(typeId);
      if (rate?.annualCostMinor !== undefined) {
        preventiveExact += rate.annualCostMinor;
        ratedItems += 1;
        addCount(`element:${el.kind}`);
        if (touched.has(el.id)) addScope(el.id, `element:annual:${el.kind}`);
      } else if (touched.has(el.id)) {
        addScope(el.id, `element:unrated:${el.kind}:${typeId}`);
      }
    }
  }

  const preventiveMinorPerYr = Math.round(preventiveExact);
  const replacementMinorPerYr = Math.round(replacementExact);
  const totalMinorPerYr = preventiveMinorPerYr + replacementMinorPerYr;
  const scope = new Map<string, string>();
  for (const [id, tokens] of scopeTokens) scope.set(id, [...tokens].sort().join("|"));

  return {
    taskCount,
    annualTaskEvents: round4(annualTaskEvents),
    annualReplacementCycles: assetsWithExpectedLife > 0 ? round4(replacementCycles) : null,
    preventiveMinorPerYr,
    replacementMinorPerYr,
    totalMinorPerYr,
    assetsTotal: reg.rows.length,
    assetsWithTasks,
    assetsMissingTasks,
    assetsWithExpectedLife,
    assetsMissingExpectedLife,
    ratedItems,
    unrated,
    ratedCounts,
    scope,
    problems,
    partsWithCare,
    partsWithoutCare,
  };
}

function countsDiffer(base: ReadonlyMap<string, number>, mine: ReadonlyMap<string, number>): string[] {
  return [...new Set([...base.keys(), ...mine.keys()])].sort().flatMap((k) => {
    const a = base.get(k) ?? 0;
    const b = mine.get(k) ?? 0;
    return a === b ? [] : [`${k}: ${a} covered on the baseline, ${b} on this option`];
  });
}

/** Compare baseline and each option on annual maintenance cost (when rates given) or handover maintenance schedule. */
export function compareMaintenanceOptions(
  model: ModelState,
  applied: readonly AppliedScenario[],
  input: DesignOptionMaintenanceInput | undefined,
  skip: (id: string, reason: string) => void,
  warnings: string[],
  missingReason = MAINTENANCE_NO_DATA_REASON,
): Map<string, DesignOptionMaintenance> {
  const out = new Map<string, DesignOptionMaintenance>();
  const skipAll = (reason: string) => {
    skip(BASELINE_ID, reason);
    for (const a of applied) skip(a.scenario.id, reason);
  };

  let resolvedRates: readonly DesignOptionMaintenanceRate[] | undefined;
  if (input?.rates !== undefined) {
    try {
      const raw = typeof input.rates === "function" ? input.rates() : input.rates;
      if (!Array.isArray(raw)) throw new Error("maintenance.rates() must return a list of maintenance rates.");
      resolvedRates = raw.map((r, i) => readRate(r, `maintenance.rates[${i}]`));
    } catch (err) {
      skipAll(err instanceof Error ? err.message : String(err));
      return out;
    }
    if (resolvedRates.length === 0) {
      skipAll("maintenance.rates is empty: supply at least one maintenance rate, or omit rates to compare handover schedules only.");
      return out;
    }
  }

  const touched = new Set<string>();
  for (const a of applied) for (const id of a.changedIds) touched.add(id);

  const base = evaluateMaintenanceSide(model, input?.filter, resolvedRates, touched);
  const sides = applied.map((a) => ({ applied: a, side: evaluateMaintenanceSide(a.after, input?.filter, resolvedRates, touched) }));

  // Mode 1: Cost + schedule (caller supplied rates).
  if (resolvedRates !== undefined && input?.currency !== undefined) {
    if (base.ratedItems === 0) {
      const unratedList = [...base.unrated.values()].sort();
      const extra = unratedList.length > 0 ? ` Unrated: ${unratedList.join("; ")}.` : "";
      skipAll(`The maintenance rates match no handover tasks or element types in this model.${extra}`);
      return out;
    }

    const toRow = (side: MaintenanceSide): DesignOptionMaintenance => {
      const deltaAnnualTaskEvents = round4(side.annualTaskEvents - base.annualTaskEvents);
      const deltaAnnualReplacementCycles =
        side.annualReplacementCycles !== null && base.annualReplacementCycles !== null
          ? round4(side.annualReplacementCycles - base.annualReplacementCycles)
          : null;
      const unratedCount = side.unrated.size;
      const status: DesignOptionMaintenanceCoverageStatus =
        side.ratedItems === 0 ? "unrated" : unratedCount === 0 && side.assetsMissingTasks === 0 && side.assetsMissingExpectedLife === 0 ? "complete" : "partial";
      return {
        mode: "cost_and_schedule",
        taskCount: side.taskCount,
        annualTaskEvents: side.annualTaskEvents,
        deltaAnnualTaskEvents,
        annualReplacementCycles: side.annualReplacementCycles,
        deltaAnnualReplacementCycles,
        annualCost: {
          ...(input.sourceId ? { sourceId: input.sourceId } : {}),
          currency: input.currency as string,
          preventiveMinorPerYr: side.preventiveMinorPerYr,
          replacementMinorPerYr: side.replacementMinorPerYr,
          totalMinorPerYr: side.totalMinorPerYr,
          deltaMinorPerYr: side.totalMinorPerYr - base.totalMinorPerYr,
        },
        coverage: {
          status,
          assetsTotal: side.assetsTotal,
          assetsWithTasks: side.assetsWithTasks,
          assetsMissingTasks: side.assetsMissingTasks,
          assetsWithExpectedLife: side.assetsWithExpectedLife,
          assetsMissingExpectedLife: side.assetsMissingExpectedLife,
          ratedItems: side.ratedItems,
          unratedItems: unratedCount,
        },
        unrated: [...side.unrated.values()].sort(),
      };
    };

    out.set(BASELINE_ID, toRow(base));

    for (const { applied: a, side } of sides) {
      const newProblems = [...side.problems.entries()].filter(([k]) => !base.problems.has(k)).map(([, m]) => m);
      if (newProblems.length > 0) {
        skip(a.scenario.id, `The option produces unreadable asset handover data: ${newProblems.sort().join("; ")}.`);
        continue;
      }

      const changedUnrated = [...new Set([...side.unrated.keys(), ...base.unrated.keys()])]
        .filter((k) => side.unrated.has(k) !== base.unrated.has(k))
        .map((k) => side.unrated.get(k) ?? base.unrated.get(k) ?? k);
      if (changedUnrated.length > 0) {
        skip(a.scenario.id, `The option changes unrated maintenance items or misses expected life: ${[...new Set(changedUnrated)].sort().join("; ")}.`);
        continue;
      }

      const moved = countsDiffer(base.ratedCounts, side.ratedCounts);
      if (moved.length > 0) {
        skip(a.scenario.id, `The option moves elements in or out of what the maintenance rates cover (${moved.join("; ")}). Supply maintenance rates for the option's types or tasks.`);
        continue;
      }

      const different = [...new Set([...base.scope.keys(), ...side.scope.keys()])].filter((id) => base.scope.get(id) !== side.scope.get(id));
      if (different.length > 0) {
        skip(a.scenario.id, `The option changes which elements are covered by maintenance rates or changes unrated work (${different.length} affected). Supply maintenance rates for both sides.`);
        continue;
      }

      out.set(a.scenario.id, toRow(side));
    }

    return out;
  }

  // Mode 2: Schedule-only from handover fields (no caller rates supplied; never guesses money).
  const hasAnyHandover = base.assetsWithTasks > 0 || base.assetsWithExpectedLife > 0;
  if (!hasAnyHandover) {
    skipAll(missingReason);
    return out;
  }

  // When no explicit asset filter is given, require at least one option to touch a part with handover care
  // so unrelated parts elsewhere in a large model aren't reported as maintenance of an envelope-only option.
  if (input?.filter === undefined) {
    const touchesCare = sides.some(({ applied: a, side }) =>
      a.changedIds.some((id) => base.partsWithCare.has(id) || side.partsWithCare.has(id)),
    );
    if (!touchesCare) {
      skipAll(missingReason);
      return out;
    }
  }

  warnings.push(
    "Maintenance is compared on modeled handover schedule only (annual task events and replacement cycles): pass maintenance: { currency, rates } to compare annual maintenance cost.",
  );

  const toScheduleRow = (side: MaintenanceSide): DesignOptionMaintenance => {
    const deltaAnnualTaskEvents = round4(side.annualTaskEvents - base.annualTaskEvents);
    const deltaAnnualReplacementCycles =
      side.annualReplacementCycles !== null && base.annualReplacementCycles !== null
        ? round4(side.annualReplacementCycles - base.annualReplacementCycles)
        : null;
    const missingCare = side.assetsMissingTasks + side.assetsMissingExpectedLife;
    const status: DesignOptionMaintenanceCoverageStatus =
      side.assetsWithTasks === 0 && side.assetsWithExpectedLife === 0 ? "unrated" : missingCare === 0 ? "complete" : "partial";
    const gaps: string[] = [];
    if (side.assetsMissingTasks > 0) gaps.push(`${side.assetsMissingTasks} of ${side.assetsTotal} asset(s) have no maintenance tasks`);
    if (side.assetsMissingExpectedLife > 0) gaps.push(`${side.assetsMissingExpectedLife} of ${side.assetsTotal} asset(s) have no expectedLifeYears`);
    return {
      mode: "schedule_only",
      taskCount: side.taskCount,
      annualTaskEvents: side.annualTaskEvents,
      deltaAnnualTaskEvents,
      annualReplacementCycles: side.annualReplacementCycles,
      deltaAnnualReplacementCycles,
      coverage: {
        status,
        assetsTotal: side.assetsTotal,
        assetsWithTasks: side.assetsWithTasks,
        assetsMissingTasks: side.assetsMissingTasks,
        assetsWithExpectedLife: side.assetsWithExpectedLife,
        assetsMissingExpectedLife: side.assetsMissingExpectedLife,
        ratedItems: 0,
        unratedItems: side.assetsTotal,
      },
      unrated: gaps,
    };
  };

  out.set(BASELINE_ID, toScheduleRow(base));

  for (const { applied: a, side } of sides) {
    const newProblems = [...side.problems.entries()].filter(([k]) => !base.problems.has(k)).map(([, m]) => m);
    if (newProblems.length > 0) {
      skip(a.scenario.id, `The option produces unreadable asset handover data: ${newProblems.sort().join("; ")}.`);
      continue;
    }

    // Never silently drop handover care to 0 when an option swaps a cared part onto a part type lacking care.
    const changedUncared = a.changedIds.filter((id) => side.partsWithoutCare.has(id));
    if (changedUncared.length > 0) {
      skip(
        a.scenario.id,
        `The option changes part(s) with no handover expected life or maintenance tasks (${changedUncared.sort().join(", ")}). Set asset care with parts.setAssetCare or supply maintenance rates.`,
      );
      continue;
    }

    const lostCare = a.changedIds.filter((id) => base.scope.get(id) !== side.scope.get(id));
    if (lostCare.length > 0) {
      skip(
        a.scenario.id,
        `The option changes handover maintenance or expected-life coverage on ${lostCare.length} part(s) (${lostCare.sort().join(", ")}). Set consistent asset care on both sides.`,
      );
      continue;
    }

    out.set(a.scenario.id, toScheduleRow(side));
  }

  return out;
}
