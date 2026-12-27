// SPDX-License-Identifier: Apache-2.0
import { PART_CATEGORIES, type ParamDef, type PartCategory, type PartTypeDefinition } from "../parts";
import { elementsOfKind } from "../store";
import type { BimElement, ParamValue } from "../types";
import {
  ASSET_FIELD_WORDS, ASSET_REGISTER_FIELDS, EXPECTED_LIFE_YEARS_MAX, EXPECTED_LIFE_YEARS_PARAM,
  MAINTENANCE_REFERENCE_MAX, MAINTENANCE_TASK_TEXT_MAX, MAINTENANCE_TASKS_MAX, MAINTENANCE_TASKS_PARAM, WARRANTY_START_PARAM,
  WARRANTY_YEARS_MAX, WARRANTY_YEARS_PARAM, assetValuesOf, expectedLifeProblem, maintenanceTaskProblem, maintenanceTasksText,
  missingAssetFields, parseIsoDate, warrantyYearsProblem,
  type AssetRegisterField, type AssetValues, type MaintenanceTask,
} from "./asset-values";

export * from "./asset-values";

/**
 * The asset register for handover (#2263): one row per placed part the
 * filter takes, read live from the model. A row gives the part's stable id,
 * its type, its level, the space it stands in, the systems it is joined to,
 * its make and model, its warranty end, its expected life and its
 * maintenance tasks, and each value says where it came from (`type`,
 * `instance`, `inferred` or `missing`). Missing values are counted per field,
 * and the register says at the top what share of rows lacks each one.
 *
 * Warranty, life and maintenance are optional type values (`withAssetCare`)
 * in the ordinary type parameter system: no new element kind, and nothing
 * ships with values. A warranty can start per unit when the type declares
 * its start as an instance parameter.
 */

/** Which placed parts the register lists. Each list: omitted means no limit; an empty list takes nothing. */
export interface AssetRegisterOptions {
  /** Part categories to include. Omit for all, or pass an empty list for none. */
  readonly categories?: readonly PartCategory[];
  /** Family names, case-insensitive. */
  readonly families?: readonly string[];
  /** The spaces (or older rooms) the part must stand in, by id. A part in no space is left out. */
  readonly spaces?: readonly string[];
}

/** One asset: a placed part with its values. */
export interface AssetRegisterRow extends Omit<AssetValues, "problems"> {
  /** The part's element id: stable across moves, renames and retyping. */
  readonly assetId: string;
  readonly elementId: string;
  /** The part's mark (`AHU-1`); null when it has none. */
  readonly mark: string | null;
  readonly type: { readonly id: string; readonly family: string; readonly typeName: string; readonly label: string; readonly category: string };
  /** The fields with no value, in register order. */
  readonly missing: readonly AssetRegisterField[];
}

export interface AssetRegisterProblem {
  readonly elementId: string;
  readonly message: string;
}

export interface AssetRegister {
  readonly rows: readonly AssetRegisterRow[];
  /** How many rows lack each field. Every field is listed, zero included. */
  readonly missing: Readonly<Record<AssetRegisterField, number>>;
  /** One sentence a field some rows lack: "2 of 6 assets (33 %) have no model." In register order. */
  readonly summary: readonly string[];
  /** Stored values the register could not use, and parts it could not read (a part whose type is not in the model). */
  readonly problems: readonly AssetRegisterProblem[];
  /** Parts the filter takes that are not placed yet: they are not in the rows. */
  readonly notPlaced: readonly string[];
}

const MAINTENANCE_TEXT_MAX = MAINTENANCE_TASKS_MAX * (MAINTENANCE_TASK_TEXT_MAX + MAINTENANCE_REFERENCE_MAX + 16);

/** Check register options. Returns the reason they are refused, or null. */
export function assetRegisterOptionsProblem(options: AssetRegisterOptions): string | null {
  const list = (name: string, v: unknown) =>
    v !== undefined && (!Array.isArray(v) || v.some((x) => typeof x !== "string")) ? `${name} must be a list of words` : null;
  const shape = list("categories", options.categories) ?? list("families", options.families) ?? list("spaces", options.spaces);
  if (shape) return shape;
  const unknown = (options.categories ?? []).filter((c) => !(PART_CATEGORIES as readonly string[]).includes(c));
  if (unknown.length) return `${unknown.map((c) => `"${c}"`).join(", ")} isn't a part category; use ${PART_CATEGORIES.join(", ")}`;
  return null;
}

const COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const percent = (n: number, of: number) => Math.round((n / of) * 100);

/** The register, sorted as its schedule prints: by level, space, mark and id. Throws when the options are refused. */
export function assetRegister(elements: Readonly<Record<string, BimElement>>, options: AssetRegisterOptions = {}): AssetRegister {
  const refused = assetRegisterOptionsProblem(options);
  if (refused) throw new Error(refused);
  const categories = options.categories ? new Set<string>(options.categories) : null;
  const families = options.families ? new Set(options.families.map((f) => f.trim().toLowerCase())) : null;
  const spaces = options.spaces ? new Set(options.spaces.map((s) => s.trim())) : null;
  const rows: AssetRegisterRow[] = [];
  const problems: AssetRegisterProblem[] = [];
  const notPlaced: string[] = [];
  for (const part of elementsOfKind(elements, "part")) {
    const type = elements[part.typeId];
    if (type?.kind !== "part_type") {
      // Never dropped quietly: a part the register can't read is reported, filter or not (its type is unknown).
      problems.push({ elementId: part.id, message: `${part.mark || part.id}: its part type ${part.typeId} isn't in the model, so it can't be read` });
      continue;
    }
    const def = type.definition;
    if (categories && !categories.has(def.category)) continue;
    if (families && !families.has(def.familyName.trim().toLowerCase())) continue;
    if (part.planned !== undefined) {
      if (!spaces) notPlaced.push(part.id);
      continue;
    }
    const values = assetValuesOf(elements, part);
    if (!values) continue;
    if (spaces && (values.space.value === null || !spaces.has(values.space.value.id))) continue;
    const { problems: own, ...rest } = values;
    for (const message of own) problems.push({ elementId: part.id, message: `${part.mark || part.id}: ${message}` });
    rows.push({
      ...rest,
      assetId: part.id,
      elementId: part.id,
      mark: part.mark.trim() || null,
      type: { id: type.id, family: def.familyName, typeName: def.typeName, label: `${def.familyName}: ${def.typeName}`, category: def.category },
      missing: missingAssetFields(values),
    });
  }
  // The order the live schedule prints: level, space (number and name), mark, with its collator; blanks first.
  const key = (r: AssetRegisterRow) => [
    r.level.value?.name ?? "",
    r.space.value ? [r.space.value.number ?? "", r.space.value.name].filter((s) => s.trim() !== "").join(" ") : "",
    r.mark ?? "",
    r.assetId,
  ];
  rows.sort((a, b) => {
    const ka = key(a), kb = key(b);
    for (let i = 0; i < ka.length; i++) {
      const c = COLLATOR.compare(ka[i] as string, kb[i] as string);
      if (c !== 0) return c;
    }
    return 0;
  });
  const missing = Object.fromEntries(ASSET_REGISTER_FIELDS.map((f) => [f, rows.filter((r) => r.missing.includes(f)).length])) as Record<AssetRegisterField, number>;
  const summary = rows.length === 0
    ? ["No placed part matches the register's filter."]
    : ASSET_REGISTER_FIELDS.filter((f) => missing[f] > 0).map((f) =>
      `${missing[f]} of ${rows.length} asset${rows.length === 1 ? "" : "s"} (${percent(missing[f], rows.length)} %) ${rows.length === 1 ? "has" : "have"} no ${ASSET_FIELD_WORDS[f]}.`);
  problems.sort((a, b) => a.elementId.localeCompare(b.elementId) || a.message.localeCompare(b.message));
  return { rows, missing, summary, problems, notPlaced: notPlaced.sort() };
}

/** Warranty, life and maintenance to store on a part type. Each field: omitted keeps what is stored. */
export interface AssetCareInput {
  /** When the warranty starts, `YYYY-MM-DD`, for every unit of the type. Not with a per-unit start. */
  readonly warrantyStart?: string;
  /** How long the warranty runs, years, in whole months (1.5 = 18 months). More than 0, at most 50. */
  readonly warrantyYears?: number;
  /** Expected service life, years. More than 0, at most 100. */
  readonly expectedLifeYears?: number;
  /** The maintenance tasks. An empty list clears them. */
  readonly maintenance?: readonly { readonly task: string; readonly intervalMonths: number; readonly reference?: string }[];
  /** True: each unit carries its own warranty start (an instance parameter), set with its own date. */
  readonly warrantyStartPerUnit?: boolean;
}

export const ASSET_CARE_KEYS = Object.freeze(["warrantyStart", "warrantyYears", "expectedLifeYears", "maintenance", "warrantyStartPerUnit"] as const satisfies readonly (keyof AssetCareInput)[]);

/** Why a warranty start can't be stored, or null. */
export function warrantyStartProblem(value: unknown): string | null {
  if (typeof value !== "string") return "a warranty start must be a date written YYYY-MM-DD";
  const at = parseIsoDate(value);
  return typeof at === "string" ? at : null;
}

/** Check asset care before it is stored. Returns the reason it is refused, or null. */
export function assetCareProblem(definition: PartTypeDefinition, input: AssetCareInput): string | null {
  if (input === null || typeof input !== "object") return "give the warranty, life or maintenance to store";
  const unknown = Object.keys(input).filter((k) => !(ASSET_CARE_KEYS as readonly string[]).includes(k));
  if (unknown.length) return `${unknown.join(", ")} isn't asset care; use ${ASSET_CARE_KEYS.join(", ")}`;
  if (!ASSET_CARE_KEYS.some((k) => input[k] !== undefined)) return "give at least one of warrantyStart, warrantyYears, expectedLifeYears, maintenance or warrantyStartPerUnit";
  if (input.warrantyStartPerUnit !== undefined && input.warrantyStartPerUnit !== true) return "warrantyStartPerUnit can only be true: a start already kept per unit stays per unit";
  const perUnit = input.warrantyStartPerUnit === true || definition.instanceParams.some((p) => p.name === WARRANTY_START_PARAM);
  if (input.warrantyStart !== undefined) {
    if (perUnit) return "this type keeps its warranty start per unit: set each unit's start instead";
    const p = warrantyStartProblem(input.warrantyStart);
    if (p) return p;
  }
  if (input.warrantyYears !== undefined) {
    const p = warrantyYearsProblem(input.warrantyYears);
    if (p) return p;
  }
  if (input.expectedLifeYears !== undefined) {
    const p = expectedLifeProblem(input.expectedLifeYears);
    if (p) return p;
  }
  if (input.maintenance !== undefined) {
    const tasks = input.maintenance;
    if (!Array.isArray(input.maintenance)) return "maintenance must be a list of tasks";
    if (tasks.length > MAINTENANCE_TASKS_MAX) return `at most ${MAINTENANCE_TASKS_MAX} maintenance tasks`;
    for (const t of tasks) {
      const p = t !== null && typeof t === "object" ? maintenanceTaskProblem(t) : "each maintenance task is { task, intervalMonths, reference? }";
      if (p) return p;
    }
  }
  return null;
}

const CARE_PARAMS: Readonly<Record<string, ParamDef>> = {
  [WARRANTY_START_PARAM]: { name: WARRANTY_START_PARAM, label: "Warranty start (YYYY-MM-DD)", kind: "text", maxLength: 10 },
  [WARRANTY_YEARS_PARAM]: { name: WARRANTY_YEARS_PARAM, label: "Warranty (years)", kind: "number", min: 0, max: WARRANTY_YEARS_MAX },
  [EXPECTED_LIFE_YEARS_PARAM]: { name: EXPECTED_LIFE_YEARS_PARAM, label: "Expected life (years)", kind: "number", min: 0, max: EXPECTED_LIFE_YEARS_MAX },
  [MAINTENANCE_TASKS_PARAM]: { name: MAINTENANCE_TASKS_PARAM, label: "Maintenance tasks (task | months | reference)", kind: "text", maxLength: MAINTENANCE_TEXT_MAX },
};

/**
 * The definition with its asset care set: the type parameters it needs
 * (added when missing) and their values. Geometry, connectors and every
 * other value are kept. Throws with the reason when the input is refused.
 */
export function withAssetCare(definition: PartTypeDefinition, input: AssetCareInput): PartTypeDefinition {
  const problem = assetCareProblem(definition, input);
  if (problem) throw new Error(`${definition.familyName} ${definition.typeName}: ${problem}.`);
  let typeParams = definition.typeParams.slice();
  let instanceParams = definition.instanceParams.slice();
  const typeValues: Record<string, ParamValue> = { ...definition.typeValues };
  const addType = (name: string) => {
    if (!typeParams.some((p) => p.name === name)) typeParams.push(CARE_PARAMS[name] as ParamDef);
  };
  if (input.warrantyStartPerUnit === true && !instanceParams.some((p) => p.name === WARRANTY_START_PARAM)) {
    typeParams = typeParams.filter((p) => p.name !== WARRANTY_START_PARAM);
    delete typeValues[WARRANTY_START_PARAM];
    instanceParams = [...instanceParams, CARE_PARAMS[WARRANTY_START_PARAM] as ParamDef];
  }
  if (input.warrantyStart !== undefined) {
    addType(WARRANTY_START_PARAM);
    typeValues[WARRANTY_START_PARAM] = input.warrantyStart.trim();
  }
  if (input.warrantyYears !== undefined) {
    addType(WARRANTY_YEARS_PARAM);
    typeValues[WARRANTY_YEARS_PARAM] = input.warrantyYears;
  }
  if (input.expectedLifeYears !== undefined) {
    addType(EXPECTED_LIFE_YEARS_PARAM);
    typeValues[EXPECTED_LIFE_YEARS_PARAM] = input.expectedLifeYears;
  }
  if (input.maintenance !== undefined) {
    const tasks: MaintenanceTask[] = input.maintenance.map((t) => ({ task: t.task.trim(), intervalMonths: t.intervalMonths, reference: t.reference?.trim() || null }));
    if (tasks.length === 0) {
      delete typeValues[MAINTENANCE_TASKS_PARAM];
    } else {
      addType(MAINTENANCE_TASKS_PARAM);
      typeValues[MAINTENANCE_TASKS_PARAM] = maintenanceTasksText(tasks);
    }
  }
  return { ...definition, typeParams, instanceParams, typeValues };
}
