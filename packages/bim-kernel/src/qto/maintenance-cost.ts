// SPDX-License-Identifier: Apache-2.0
import { isCurrencyCode } from "@permitzip/bim-units";
import { elementTypeValue } from "../elements/types";
import type { BimElement, PartInstance } from "../types";
import {
  EXPECTED_LIFE_YEARS_PARAM,
  MAINTENANCE_TASKS_PARAM,
  assetValuesOf,
  parseMaintenanceTasks,
  type MaintenanceTask,
} from "./asset-values";

/**
 * Annual maintenance cost evaluation over handover asset-care fields (#2263 / #2296).
 * Reads `maintenance_tasks` (`task | intervalMonths | reference`, annual frequency =
 * `12 / intervalMonths` visits/year) and `expected_life_years` from the model's
 * handover fields across two states (`from` and `to`) and prices them in memory
 * using the caller's own private service rates. Private rates never enter the
 * shared model by default, and absent or unpriced handover fields are reported
 * as not compared — never silently zero.
 */

export interface MaintenanceCostRate {
  /** Optional part/element `typeId` scope. Omit to match any type for a named `task`. */
  readonly typeId?: string;
  /** Maintenance task name (matched case-insensitively after trimming). Required with `costPerVisit`. */
  readonly task?: string;
  /** Cost per service visit in major units of `currency` (>= 0), multiplied by `12 / intervalMonths`. */
  readonly costPerVisit?: number;
  /** Direct annual maintenance cost per asset of `typeId` (major units/yr, >= 0) when pricing by type on assets carrying handover life data. */
  readonly annualCost?: number;
  /** Optional citation for this rate (service contract or pricing reference). */
  readonly source?: string;
}

export interface MaintenanceCostSource {
  /** Three capital letters (ISO 4217, e.g. `"USD"`). */
  readonly currency: string;
  /** Human-readable name of the caller's maintenance rate source. */
  readonly source: string;
  readonly rates: readonly MaintenanceCostRate[];
}

export type AnnualMaintenanceDeltaResult =
  | {
      readonly compared: true;
      readonly currency: string;
      readonly source: string;
      readonly fromAnnual: number;
      readonly toAnnual: number;
      /** Signed annual difference in major units of `currency` per year (`toAnnual - fromAnnual`). */
      readonly delta: number;
      readonly fromTaskCount: number;
      readonly toTaskCount: number;
      readonly fromVisitsPerYear: number;
      readonly toVisitsPerYear: number;
      readonly basis: readonly ("type" | "instance")[];
    }
  | {
      readonly compared: false;
      readonly reason: string;
    };

type Elements = Readonly<Record<string, BimElement>>;

const SOURCE_KEYS = new Set(["currency", "source", "rates"]);
const RATE_KEYS = new Set(["typeId", "task", "costPerVisit", "annualCost", "source"]);

const isObject = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);
const round2 = (v: number): number => Math.round(v * 100) / 100 || 0;
const norm = (s: string): string => s.trim().toLowerCase();

function fail(message: string): never {
  throw new Error(message);
}

/** Validate a private maintenance rate source; returns undefined when omitted, or throws in plain words. */
export function readMaintenanceCostSource(raw: unknown): MaintenanceCostSource | undefined {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) fail("maintenance must be { currency, source, rates: [...] }.");
  if (Object.keys(raw).length === 0) fail("maintenance is empty: give currency, source and rates, or leave maintenance out.");
  const unknown = Object.keys(raw).filter((k) => !SOURCE_KEYS.has(k));
  if (unknown.length > 0) fail(`maintenance has ${unknown.map((k) => `"${k}"`).join(", ")}, which it doesn't take. Use currency, source and rates.`);
  const { currency, source, rates: rawRates } = raw;
  if (typeof currency !== "string" || !isCurrencyCode(currency)) fail('maintenance.currency must be three capital letters, such as "USD".');
  if (typeof source !== "string" || source.trim() === "") fail("maintenance.source must name the maintenance rate source.");
  if (!Array.isArray(rawRates) || rawRates.length === 0) fail("maintenance.rates must be a non-empty list of maintenance task or type rates.");

  const seen = new Set<string>();
  const rates: MaintenanceCostRate[] = rawRates.map((entry: unknown, i) => {
    const at = `maintenance.rates[${i}]`;
    if (!isObject(entry)) fail(`${at} must be { typeId?, task, costPerVisit } or { typeId, annualCost }.`);
    const extra = Object.keys(entry).filter((k) => !RATE_KEYS.has(k));
    if (extra.length > 0) fail(`${at} has ${extra.map((k) => `"${k}"`).join(", ")}, which a maintenance rate doesn't take.`);
    const { typeId, task, costPerVisit, annualCost, source: rsrc } = entry;
    if (typeId !== undefined && (typeof typeId !== "string" || typeId.trim() === "")) fail(`${at}.typeId must be non-empty text when given.`);
    if (task !== undefined && (typeof task !== "string" || task.trim() === "")) fail(`${at}.task must be non-empty text when given.`);
    if (rsrc !== undefined && (typeof rsrc !== "string" || rsrc.trim() === "")) fail(`${at}.source must be non-empty text when given.`);
    const hasVisit = costPerVisit !== undefined;
    const hasAnnual = annualCost !== undefined;
    if (hasVisit === hasAnnual) fail(`${at} must give either costPerVisit (with task) or annualCost (with typeId), not both or neither.`);
    if (hasVisit) {
      if (typeof task !== "string") fail(`${at} with costPerVisit requires task to match handover maintenance_tasks.`);
      if (typeof costPerVisit !== "number" || !Number.isFinite(costPerVisit) || costPerVisit < 0) fail(`${at}.costPerVisit must be a finite number of zero or more.`);
    }
    if (hasAnnual) {
      if (typeof typeId !== "string") fail(`${at} with annualCost requires typeId.`);
      if (task !== undefined) fail(`${at} with annualCost cannot also specify task.`);
      if (typeof annualCost !== "number" || !Number.isFinite(annualCost) || annualCost < 0) fail(`${at}.annualCost must be a finite number of zero or more.`);
    }
    const key = hasVisit ? `task:${typeId ? typeId.trim() : "*"}|${norm(task as string)}` : `annual:${(typeId as string).trim()}`;
    if (seen.has(key)) fail(`${at} duplicates an earlier maintenance rate for ${hasVisit ? `task "${task}"` : `type "${typeId}"`}.`);
    seen.add(key);

    return {
      ...(typeof typeId === "string" ? { typeId: typeId.trim() } : {}),
      ...(typeof task === "string" ? { task: task.trim() } : {}),
      ...(typeof costPerVisit === "number" ? { costPerVisit } : {}),
      ...(typeof annualCost === "number" ? { annualCost } : {}),
      ...(typeof rsrc === "string" ? { source: rsrc.trim() } : {}),
    };
  });

  return { currency, source: source.trim(), rates };
}

interface ElementHandoverMaintenance {
  readonly typeId?: string;
  readonly tasks: readonly MaintenanceTask[] | null;
  readonly hasExpectedLife: boolean;
  readonly basis?: "type" | "instance";
  readonly problem?: string;
}

function readElementHandoverMaintenance(elements: Elements, el: BimElement): ElementHandoverMaintenance {
  const typeIdRaw: unknown = Reflect.get(el, "typeId");
  const typeId = typeof typeIdRaw === "string" && typeIdRaw.trim() !== "" ? typeIdRaw.trim() : undefined;

  if (el.kind === "part") {
    const values = assetValuesOf(elements, el as PartInstance);
    if (!values) return { ...(typeId ? { typeId } : {}), tasks: null, hasExpectedLife: false, problem: `part "${el.id}" has missing part type "${typeId ?? ""}"` };
    if (values.maintenance.problem) {
      return { ...(typeId ? { typeId } : {}), tasks: null, hasExpectedLife: values.expectedLifeYears.value !== null, problem: `part "${el.id}": ${values.maintenance.problem}` };
    }
    const basis = values.maintenance.basis === "type" || values.maintenance.basis === "instance"
      ? values.maintenance.basis
      : values.expectedLifeYears.basis === "type" || values.expectedLifeYears.basis === "instance"
        ? values.expectedLifeYears.basis
        : undefined;
    return {
      ...(typeId ? { typeId } : {}),
      tasks: values.maintenance.value,
      hasExpectedLife: values.expectedLifeYears.value !== null,
      ...(basis ? { basis } : {}),
    };
  }

  // Non-part elements that carry handover `maintenance_tasks` or `expected_life_years` on their type or values.
  const ownTasks = Reflect.get(el, "values") && typeof Reflect.get(el, "values") === "object" ? (Reflect.get(el, "values") as Record<string, unknown>)[MAINTENANCE_TASKS_PARAM] : undefined;
  const rawTasks = elementTypeValue(elements, el, MAINTENANCE_TASKS_PARAM);
  const rawLife = elementTypeValue(elements, el, EXPECTED_LIFE_YEARS_PARAM);
  const hasExpectedLife = typeof rawLife === "number" && Number.isFinite(rawLife) && rawLife > 0;
  const basis: "type" | "instance" | undefined = ownTasks !== undefined && ownTasks !== "" ? "instance" : rawTasks !== undefined && rawTasks !== "" ? "type" : hasExpectedLife ? "type" : undefined;

  if (rawTasks !== undefined && rawTasks !== "") {
    if (typeof rawTasks !== "string") {
      return { ...(typeId ? { typeId } : {}), tasks: null, hasExpectedLife, problem: `element "${el.id}": ${MAINTENANCE_TASKS_PARAM} must be task lines` };
    }
    const parsed = parseMaintenanceTasks(rawTasks);
    if (parsed.problems.length > 0) {
      return { ...(typeId ? { typeId } : {}), tasks: null, hasExpectedLife, problem: `element "${el.id}": ${parsed.problems.join("; ")}` };
    }
    return { ...(typeId ? { typeId } : {}), tasks: parsed.tasks.length > 0 ? parsed.tasks : null, hasExpectedLife, ...(basis ? { basis } : {}) };
  }

  return { ...(typeId ? { typeId } : {}), tasks: null, hasExpectedLife, ...(basis ? { basis } : {}) };
}

interface SideMaintenance {
  readonly annual: number;
  readonly taskCount: number;
  readonly visitsPerYear: number;
  readonly basis: ReadonlySet<"type" | "instance">;
  readonly problems: readonly string[];
}

function evaluateSide(elements: Elements, changedIds: readonly string[], source: MaintenanceCostSource): SideMaintenance {
  const byTypeAndTask = new Map<string, number>();
  const byTask = new Map<string, number>();
  const byTypeAnnual = new Map<string, number>();
  for (const r of source.rates) {
    if (r.costPerVisit !== undefined && r.task !== undefined) {
      if (r.typeId) byTypeAndTask.set(`${r.typeId}|${norm(r.task)}`, r.costPerVisit);
      else byTask.set(norm(r.task), r.costPerVisit);
    } else if (r.annualCost !== undefined && r.typeId) {
      byTypeAnnual.set(r.typeId, r.annualCost);
    }
  }

  let annual = 0;
  let taskCount = 0;
  let visitsPerYear = 0;
  const basis = new Set<"type" | "instance">();
  const problems: string[] = [];

  for (const id of changedIds) {
    const el = elements[id];
    if (!el) continue;
    const handover = readElementHandoverMaintenance(elements, el);
    if (handover.problem) {
      problems.push(handover.problem);
      continue;
    }
    if (handover.tasks && handover.tasks.length > 0) {
      if (handover.basis) basis.add(handover.basis);
      for (const t of handover.tasks) {
        const rate = (handover.typeId ? byTypeAndTask.get(`${handover.typeId}|${norm(t.task)}`) : undefined) ?? byTask.get(norm(t.task));
        if (rate === undefined) {
          problems.push(`no maintenance rate for task "${t.task}"${handover.typeId ? ` on type "${handover.typeId}"` : ` on "${id}"`}`);
          continue;
        }
        const visits = 12 / t.intervalMonths;
        annual += visits * rate;
        visitsPerYear += visits;
        taskCount += 1;
      }
      continue;
    }
    if (handover.hasExpectedLife && handover.typeId && byTypeAnnual.has(handover.typeId)) {
      if (handover.basis) basis.add(handover.basis);
      annual += byTypeAnnual.get(handover.typeId) ?? 0;
      continue;
    }
    problems.push(`"${id}"${handover.typeId ? ` (${handover.typeId})` : ""} has no handover maintenance_tasks field`);
  }

  return { annual, taskCount, visitsPerYear, basis, problems };
}

function summarizeProblems(problems: readonly string[]): string {
  const unique = [...new Set(problems)].sort();
  if (unique.length <= 3) return unique.join("; ");
  return `${unique.slice(0, 3).join("; ")} (and ${unique.length - 3} more)`;
}

/**
 * Evaluate the annual maintenance cost difference (`to - from`, in `currency/yr`)
 * across `changedIds` using `#2263` handover fields (`maintenance_tasks` /
 * `expected_life_years`) and the caller's private rates. Missing handover fields
 * or unpriced tasks return `compared: false` with a plain-language reason — never zero.
 */
export function evaluateAnnualMaintenanceDelta(
  fromElements: Elements,
  toElements: Elements,
  changedIds: readonly string[],
  source: MaintenanceCostSource,
): AnnualMaintenanceDeltaResult {
  if (changedIds.length === 0) {
    return {
      compared: true,
      currency: source.currency,
      source: source.source,
      fromAnnual: 0,
      toAnnual: 0,
      delta: 0,
      fromTaskCount: 0,
      toTaskCount: 0,
      fromVisitsPerYear: 0,
      toVisitsPerYear: 0,
      basis: [],
    };
  }

  const fromSide = evaluateSide(fromElements, changedIds, source);
  const toSide = evaluateSide(toElements, changedIds, source);
  const allProblems = [...fromSide.problems, ...toSide.problems];
  if (allProblems.length > 0) {
    return {
      compared: false,
      reason: `Annual maintenance could not be priced for all changed items: ${summarizeProblems(allProblems)}.`,
    };
  }

  const basis = [...new Set([...fromSide.basis, ...toSide.basis])].sort();
  return {
    compared: true,
    currency: source.currency,
    source: source.source,
    fromAnnual: round2(fromSide.annual),
    toAnnual: round2(toSide.annual),
    delta: round2(toSide.annual - fromSide.annual),
    fromTaskCount: fromSide.taskCount,
    toTaskCount: toSide.taskCount,
    fromVisitsPerYear: round2(fromSide.visitsPerYear),
    toVisitsPerYear: round2(toSide.visitsPerYear),
    basis,
  };
}
