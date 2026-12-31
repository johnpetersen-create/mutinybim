// SPDX-License-Identifier: Apache-2.0
import { activePackSet } from "../packs/scope";
import { levelOf, roomOf } from "../fields/providers/level-room";
import { summarizePartCommissioning, type AssetCommissioningSummary } from "../commissioning/results";
import type { PartTypeDefinition } from "../parts";
import type { BimElement, ParamValue, PartInstance, PartTypeElement } from "../types";
import { assetSupplySystems, type AssetFeedStep } from "./asset-supply";

export * from "./asset-supply";

/**
 * One placed part as a handover asset (#2263): what it is, where it is, the
 * system it is on, its make and model, its warranty, its expected life and
 * how to maintain it. Each value says where it came from:
 *
 * - `type`: a value on the part type (every unit of the type shares it);
 * - `instance`: a value on this part (a parameter the type declares per unit);
 * - `inferred`: worked out from the model (the space whose outline holds the
 *   part's plan point, the system of a run joined to one of its connectors,
 *   its upstream supply links), with what it was
 *   worked out from;
 * - `missing`: none of these. A stored value that can't be read (a date that
 *   isn't one, a negative life) is missing too, and its problem is reported.
 *
 * A leaf over the model: it imports no field resolver, so the field provider
 * and the read share it without a cycle. Nothing here guesses a value.
 */

/** When the warranty starts: a date, `YYYY-MM-DD`. A type value, or per unit (an instance parameter). */
export const WARRANTY_START_PARAM = "warranty_start";
/** How long the warranty runs, in years (whole months: 1.5 is 18 months). */
export const WARRANTY_YEARS_PARAM = "warranty_years";
/** How long the equipment is expected to last, in years. */
export const EXPECTED_LIFE_YEARS_PARAM = "expected_life_years";
/** The maintenance tasks, one a line: `task | every N months | reference`. */
export const MAINTENANCE_TASKS_PARAM = "maintenance_tasks";

export const WARRANTY_YEARS_MAX = 50;
export const EXPECTED_LIFE_YEARS_MAX = 100;
export const MAINTENANCE_TASKS_MAX = 24;
export const MAINTENANCE_INTERVAL_MONTHS_MAX = 600;
export const MAINTENANCE_TASK_TEXT_MAX = 120;
export const MAINTENANCE_REFERENCE_MAX = 200;

/** Where a register value came from. */
export type AssetBasis = "type" | "instance" | "inferred" | "missing";

/** A register value with where it came from. `problem`: why a stored value wasn't used (then basis is `missing`). */
export interface AssetValue<T> {
  readonly value: T | null;
  readonly basis: AssetBasis;
  readonly problem?: string;
}

/** One maintenance task as stored on the type. */
export interface MaintenanceTask {
  readonly task: string;
  readonly intervalMonths: number;
  /** Where the task is written down (an O&M manual section, a standard). Null when none was given. */
  readonly reference: string | null;
}

/** The fields the register counts as missing, in the order a reader shows them. */
export const ASSET_REGISTER_FIELDS = ["level", "space", "system", "manufacturer", "model", "warrantyEnd", "expectedLifeYears", "maintenance"] as const;
export type AssetRegisterField = (typeof ASSET_REGISTER_FIELDS)[number];

/** What each field is called in a sentence ("2 of 6 assets have no model"). */
export const ASSET_FIELD_WORDS: Readonly<Record<AssetRegisterField, string>> = {
  level: "level",
  space: "space",
  system: "system",
  manufacturer: "manufacturer",
  model: "model",
  warrantyEnd: "warranty end",
  expectedLifeYears: "expected life",
  maintenance: "maintenance tasks",
};

type Elements = Readonly<Record<string, BimElement>>;

const MISSING = { value: null, basis: "missing" } as const;
const nonBlank = (v: ParamValue | undefined): string | null => (typeof v === "string" && v.trim().length > 0 ? v.trim() : null);

/** Where a named value is held for this part: on the part (a declared instance parameter it has set), else on its type. */
function stored(part: PartInstance, def: PartTypeDefinition, name: string): { readonly value: ParamValue; readonly basis: "type" | "instance" } | null {
  if (def.instanceParams.some((p) => p.name === name)) {
    const own = part.values[name];
    return own === undefined || own === "" ? null : { value: own, basis: "instance" };
  }
  const typed = def.typeValues[name];
  return typed === undefined || typed === "" ? null : { value: typed, basis: "type" };
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A calendar date `YYYY-MM-DD` as y/m/d, or the reason it isn't one. */
export function parseIsoDate(text: string): { readonly y: number; readonly m: number; readonly d: number } | string {
  const hit = ISO_DATE.exec(text.trim());
  if (!hit) return `"${text}" isn't a date written YYYY-MM-DD`;
  const y = Number(hit[1]), m = Number(hit[2]), d = Number(hit[3]);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (m < 1 || m > 12 || d < 1 || d > days) return `"${text}" isn't a date on the calendar`;
  return { y, m, d };
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/**
 * The day a warranty of `years` ends, counted in calendar months from its start
 * (the same day of the month; a start on the 29th to 31st ends on the last
 * day of a shorter month). Returns the reason when it can't be counted.
 */
export function warrantyEndDate(start: string, years: number): string | { readonly problem: string } {
  const at = parseIsoDate(start);
  if (typeof at === "string") return { problem: `its warranty start ${at}` };
  const problem = warrantyYearsProblem(years);
  if (problem) return { problem };
  const months = Math.round(years * 12);
  const total = at.y * 12 + (at.m - 1) + months;
  const y = Math.floor(total / 12), m = (total % 12) + 1;
  const d = Math.min(at.d, new Date(Date.UTC(y, m, 0)).getUTCDate());
  return `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
}

/** Why a warranty length can't be used, or null. */
export function warrantyYearsProblem(years: unknown): string | null {
  if (typeof years !== "number" || !Number.isFinite(years) || years <= 0) return "a warranty must run more than 0 years";
  if (years > WARRANTY_YEARS_MAX) return `a warranty must run at most ${WARRANTY_YEARS_MAX} years`;
  if (Math.abs(years * 12 - Math.round(years * 12)) > 1e-9) return `a warranty runs in whole months (${years} years isn't)`;
  return null;
}

/** Why an expected life can't be used, or null. */
export function expectedLifeProblem(years: unknown): string | null {
  if (typeof years !== "number" || !Number.isFinite(years) || years <= 0) return "an expected life must be more than 0 years";
  if (years > EXPECTED_LIFE_YEARS_MAX) return `an expected life must be at most ${EXPECTED_LIFE_YEARS_MAX} years`;
  return null;
}

/** Why a maintenance task can't be stored, or null. */
export function maintenanceTaskProblem(t: { readonly task?: unknown; readonly intervalMonths?: unknown; readonly reference?: unknown }): string | null {
  if (typeof t.task !== "string" || t.task.trim().length === 0) return "a maintenance task needs words saying what to do";
  if (/[|\r\n]/.test(t.task)) return `a maintenance task can't hold "|" or a line break ("${t.task.trim()}")`;
  if (t.task.trim().length > MAINTENANCE_TASK_TEXT_MAX) return `a maintenance task must be at most ${MAINTENANCE_TASK_TEXT_MAX} characters`;
  const n = t.intervalMonths;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > MAINTENANCE_INTERVAL_MONTHS_MAX) {
    return `"${t.task.trim()}" needs an interval of 1 to ${MAINTENANCE_INTERVAL_MONTHS_MAX} whole months`;
  }
  if (t.reference !== undefined && t.reference !== null) {
    if (typeof t.reference !== "string") return `"${t.task.trim()}": its reference must be words`;
    if (/[|\r\n]/.test(t.reference)) return `"${t.task.trim()}": its reference can't hold "|" or a line break`;
    if (t.reference.trim().length > MAINTENANCE_REFERENCE_MAX) return `"${t.task.trim()}": its reference must be at most ${MAINTENANCE_REFERENCE_MAX} characters`;
  }
  return null;
}

/** The stored text for a list of tasks: one a line, `task | months | reference`. */
export function maintenanceTasksText(tasks: readonly MaintenanceTask[]): string {
  return tasks.map((t) => [t.task.trim(), String(t.intervalMonths), (t.reference ?? "").trim()].join(" | ").replace(/ \| $/, "")).join("\n");
}

/** Read stored task text back. Every line that can't be read is a problem; none is dropped quietly. */
export function parseMaintenanceTasks(text: string): { readonly tasks: readonly MaintenanceTask[]; readonly problems: readonly string[] } {
  const tasks: MaintenanceTask[] = [];
  const problems: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (line === "") return;
    const parts = line.split("|").map((s) => s.trim());
    if (parts.length < 2 || parts.length > 3) {
      problems.push(`maintenance line ${i + 1} ("${line}") isn't "task | months | reference"`);
      return;
    }
    const [task, months, reference] = parts as [string, string, string | undefined];
    const intervalMonths = /^\d+$/.test(months) ? Number(months) : Number.NaN;
    const candidate = { task, intervalMonths, reference: reference && reference.length > 0 ? reference : null };
    const problem = maintenanceTaskProblem(candidate);
    if (problem) problems.push(`maintenance line ${i + 1}: ${problem}`);
    else tasks.push(candidate);
  });
  if (tasks.length > MAINTENANCE_TASKS_MAX) problems.push(`at most ${MAINTENANCE_TASKS_MAX} maintenance tasks are read; ${tasks.length - MAINTENANCE_TASKS_MAX} more are not`);
  return { tasks: tasks.slice(0, MAINTENANCE_TASKS_MAX), problems };
}

/** The space an asset is in, as the register reads it. */
export interface AssetSpace {
  readonly id: string;
  /** `space` or the older `room`. */
  readonly kind: "space" | "room";
  readonly number: string | null;
  readonly name: string;
}

/**
 * A system an asset is on. `run`: the mep system of a run joined to one of
 * its connectors. `served_from`: the supply link serving one of
 * its connectors, with the supply chain above it (`assetSupplySystems`).
 */
export interface AssetSystem {
  /** The mep system's id (`run`), or the serving link's id (`served_from`). */
  readonly id: string;
  /** The mep system's name, or `Power: MDP-2,4,6 > T-1` for a supply chain, top down. */
  readonly name: string;
  /** The connectors it was read from. */
  readonly connectors: readonly string[];
  /** Where it was read from. */
  readonly via: "run" | "served_from";
  /** `served_from` only: the serving link first, then each link above it. */
  readonly chain?: readonly AssetFeedStep[];
  /** `served_from` only: false when the chain stopped before a source nothing feeds (the problems say why). */
  readonly complete?: boolean;
}

/** One asset's values, before the register adds its row identity. */
export interface AssetValues {
  readonly level: AssetValue<{ readonly id: string; readonly name: string }>;
  /** `inferred`: the space whose outline holds the part's plan point, on its level. `from` says so. */
  readonly space: AssetValue<AssetSpace> & { readonly from?: string };
  /** `inferred`: the systems of runs joined to its connectors, and the links serving it. */
  readonly system: AssetValue<readonly AssetSystem[]> & { readonly from?: string };
  readonly manufacturer: AssetValue<string>;
  readonly model: AssetValue<string>;
  readonly warrantyStart: AssetValue<string>;
  readonly warrantyYears: AssetValue<number>;
  /** Start plus years, in calendar months. Its basis is its start's (`instance` when the unit has its own start). */
  readonly warrantyEnd: AssetValue<string>;
  readonly expectedLifeYears: AssetValue<number>;
  readonly maintenance: AssetValue<readonly MaintenanceTask[]>;
  /** Recorded commissioning test rollup on this part (#2287). */
  readonly commissioning: AssetCommissioningSummary;
  /** Stored values that could not be used, in words. */
  readonly problems: readonly string[];
}

const SPACE_FROM = "the space whose outline holds the part's plan point on its level";
const RUN_FROM = "the runs joined to its connectors";


function runSystemsOf(elements: Elements, part: PartInstance): readonly AssetSystem[] {
  const byId = new Map<string, { name: string; connectors: string[] }>();
  for (const connector of Object.keys(part.links ?? {}).sort()) {
    const link = part.links?.[connector];
    const run = link ? elements[link.elementId] : undefined;
    if (run?.kind !== "run_segment" && run?.kind !== "run_fitting") continue;
    const sys = elements[run.systemId];
    if (sys?.kind !== "mep_system") continue;
    const entry = byId.get(sys.id) ?? { name: sys.name, connectors: [] };
    entry.connectors.push(connector);
    byId.set(sys.id, entry);
  }
  return [...byId].map(([id, e]) => ({ id, name: e.name, connectors: e.connectors, via: "run" as const }));
}

/** Joined runs' systems and served-from supply systems, by name. Shared by the asset register and commissioning summary. */
export function assetSystemsOf(elements: Elements, part: PartInstance, problems: string[], reads?: Set<string>): { readonly systems: readonly AssetSystem[]; readonly from: string } {
  const runs = runSystemsOf(elements, part);
  const { systems: links, bases } = assetSupplySystems(elements, part, problems, reads);
  const supplies: AssetSystem[] = links.map((p) => ({ ...p, via: "served_from" as const }));
  const systems = [...runs, ...supplies].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const from = [runs.length ? RUN_FROM : null, ...bases].filter((x) => x !== null).join("; ");
  return { systems, from };
}

// Keep the exact supply reads with the cached result. An earlier non-schedule
// reader or a different asset column may already have populated the cache.
const supplyReads = new WeakMap<AssetValues, ReadonlySet<string>>();
const valueCache = () => new WeakMap<Elements, WeakMap<PartInstance, AssetValues>>();

/** A placed part's asset values, from its type and itself. Null when its type isn't in the model (the register reports that part). */
export function assetValuesOf(elements: Elements, part: PartInstance, trackRead?: (id: string) => void): AssetValues | null {
  const cache = activePackSet().memo("kernel.assets#values", valueCache);
  let byPart = cache.get(elements);
  if (!byPart) {
    byPart = new WeakMap();
    cache.set(elements, byPart);
  }
  let out = byPart.get(part);
  if (!out) {
    const type = elements[part.typeId];
    if (type?.kind !== "part_type") return null;
    const reads = part.served ? new Set<string>() : undefined;
    out = compute(elements, part, type, reads);
    if (reads?.size) supplyReads.set(out, reads);
    byPart.set(part, out);
  }
  if (trackRead) supplyReads.get(out)?.forEach(trackRead);
  return out;
}

function compute(elements: Elements, part: PartInstance, type: PartTypeElement, reads?: Set<string>): AssetValues {
  const def = type.definition;
  const problems: string[] = [];
  const text = (name: string): AssetValue<string> => {
    const at = stored(part, def, name);
    if (!at) return MISSING;
    const value = nonBlank(at.value);
    if (value === null) {
      const problem = `${name} holds ${JSON.stringify(at.value)}, not words`;
      problems.push(problem);
      return { ...MISSING, problem };
    }
    return { value, basis: at.basis };
  };
  const number = (name: string, check: (v: unknown) => string | null): AssetValue<number> => {
    const at = stored(part, def, name);
    if (!at) return MISSING;
    const problem = check(at.value);
    if (problem) {
      problems.push(`${name}: ${problem}`);
      return { ...MISSING, problem };
    }
    return { value: at.value as number, basis: at.basis };
  };

  const lvl = levelOf(elements, part);
  // The part names its own level: an instance value.
  const level: AssetValues["level"] = lvl ? { value: { id: lvl.id, name: lvl.name }, basis: "instance" } : MISSING;
  const room = roomOf(elements, part);
  const roomKind = room ? elements[room.id]?.kind : undefined;
  const space: AssetValues["space"] = room
    ? { value: { id: room.id, kind: roomKind === "space" ? "space" : "room", number: nonBlank(room.number), name: room.name }, basis: "inferred", from: SPACE_FROM }
    : MISSING;
  const linkProblems: string[] = [];
  const { systems, from } = assetSystemsOf(elements, part, linkProblems, reads);
  problems.push(...linkProblems);
  // A link it can't read is said on the value too, as a stored value it can't read is.
  const systemProblem = linkProblems.length ? { problem: linkProblems.join("; ") } : {};
  const system: AssetValues["system"] = systems.length > 0 ? { value: systems, basis: "inferred", from, ...systemProblem } : { ...MISSING, ...systemProblem };

  const manufacturer = text("manufacturer");
  // The same rule the bill of materials reads: model_number, else a model that isn't "generic".
  let model = text("model_number");
  if (model.basis === "missing" && !model.problem) {
    const plain = text("model");
    model = plain.value !== null && plain.value.toLowerCase() === "generic" ? MISSING : plain;
  }

  const startRaw = text(WARRANTY_START_PARAM);
  let warrantyStart: AssetValue<string> = startRaw;
  if (startRaw.value !== null) {
    const at = parseIsoDate(startRaw.value);
    if (typeof at === "string") {
      const problem = `${WARRANTY_START_PARAM}: ${at}`;
      problems.push(problem);
      warrantyStart = { ...MISSING, problem };
    }
  }
  const warrantyYears = number(WARRANTY_YEARS_PARAM, warrantyYearsProblem);
  let warrantyEnd: AssetValue<string> = MISSING;
  if (warrantyStart.value !== null && warrantyYears.value !== null) {
    const end = warrantyEndDate(warrantyStart.value, warrantyYears.value);
    warrantyEnd = typeof end === "string" ? { value: end, basis: warrantyStart.basis } : { ...MISSING, problem: end.problem };
  }
  const expectedLifeYears = number(EXPECTED_LIFE_YEARS_PARAM, expectedLifeProblem);

  let maintenance: AssetValue<readonly MaintenanceTask[]> = MISSING;
  const tasksAt = stored(part, def, MAINTENANCE_TASKS_PARAM);
  if (tasksAt) {
    if (typeof tasksAt.value !== "string") {
      const problem = `${MAINTENANCE_TASKS_PARAM} holds ${JSON.stringify(tasksAt.value)}, not task lines`;
      problems.push(problem);
      maintenance = { ...MISSING, problem };
    } else {
      const read = parseMaintenanceTasks(tasksAt.value);
      problems.push(...read.problems);
      maintenance = read.tasks.length > 0
        ? { value: read.tasks, basis: tasksAt.basis, ...(read.problems.length ? { problem: read.problems.join("; ") } : {}) }
        : { ...MISSING, ...(read.problems.length ? { problem: read.problems.join("; ") } : {}) };
    }
  }
  const commissioning = summarizePartCommissioning(part);
  return { level, space, system, manufacturer, model, warrantyStart, warrantyYears, warrantyEnd, expectedLifeYears, maintenance, commissioning, problems };
}

/** The register fields this asset has no value for, in register order. */
export function missingAssetFields(values: AssetValues): readonly AssetRegisterField[] {
  return ASSET_REGISTER_FIELDS.filter((f) => values[f].basis === "missing");
}
