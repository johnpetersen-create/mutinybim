// SPDX-License-Identifier: Apache-2.0
import {
  commissioningChecklist,
  commissioningChecklistOptionsProblem,
  type CommissioningTemplate,
} from "../commissioning/checklist";
import {
  summarizePartChecklistRows,
  type AssetCommissioningStatus,
  type AssetCommissioningSummary,
} from "../commissioning/results";
import { isPlannedDate } from "../construction/stage-dates";
import { PART_CATEGORIES, livePartType, type ParamDef, type PartCategory, type PartTypeDefinition } from "../parts";
import { elementsOfKind } from "../store";
import type { BimElement, ParamValue } from "../types";
import { billOfMaterials, type BillOfMaterialsRow, type ProductSelectionState } from "./bill-of-materials";
import { longLeadTimeline, type LongLeadTimelineRow } from "./long-lead-timeline";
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

/** Ordering urgency for a register row when procurement enrichment is enabled. */
export const ASSET_PROCUREMENT_URGENCIES = [
  "late",
  "order_now",
  "at_risk",
  "ok",
  "scheduled",
  "no_need_date",
  "no_lead_time",
] as const;
export type AssetProcurementUrgency = (typeof ASSET_PROCUREMENT_URGENCIES)[number];

/** Default window in days ahead of `orderByDate` counted as `"at_risk"` when `statusDate` is given. */
export const DEFAULT_AT_RISK_WINDOW_DAYS = 14;

/** Options controlling opt-in procurement enrichment on `assetRegister`. */
export interface AssetRegisterProcurementOptions {
  /** Flag rows whose stored, sourced lead time exceeds this many weeks. Finite, greater than 0. */
  readonly longLeadOverWeeks?: number;
  /** Status date (`YYYY-MM-DD`) used to compute `floatDays` and urgency. Never reads the wall clock. */
  readonly statusDate?: string;
  /** Days ahead of `orderByDate` counted as `"at_risk"` when `statusDate` is supplied. Non-negative finite number (default 14). */
  readonly atRiskWindowDays?: number;
}

export const ASSET_PROCUREMENT_OPTION_KEYS = Object.freeze([
  "longLeadOverWeeks",
  "statusDate",
  "atRiskWindowDays",
] as const satisfies readonly (keyof AssetRegisterProcurementOptions)[]);

/** Procurement facts for one register row, read from the bill of materials and long-lead timeline. */
export interface AssetRegisterRowProcurement {
  /** Selection state from the bill of materials (`"selected"`, `"allowance"`, or `"generic"`). */
  readonly selectionState: ProductSelectionState;
  /** Stored, sourced lead time in weeks, or null when missing or invalid. */
  readonly leadTimeWeeks: number | null;
  /** Where the stored lead time came from, or null when missing or invalid. */
  readonly leadTimeSource: string | null;
  /** True only when a stored, sourced lead time exceeds `longLeadOverWeeks`. */
  readonly longLead: boolean;
  /** Linked cut-sheet reference (`cut_sheet`), or null when none is stored. */
  readonly cutSheet: string | null;
  /** Count of submittals covering this part type or any of its placed parts. */
  readonly submittalCount: number;
  /** Name of the earliest dated stage needing this part type, or null when undated or missing lead time. */
  readonly earliestNeedStage: string | null;
  /** Planned start (`YYYY-MM-DD`) of that earliest dated stage, or null. */
  readonly needDate: string | null;
  /** `needDate` less `leadTimeWeeks` in calendar weeks (`YYYY-MM-DD`), or null. */
  readonly orderByDate: string | null;
  /** Calendar days from `statusDate` to `orderByDate` (negative when passed), or null when `statusDate` or `orderByDate` is absent. */
  readonly floatDays: number | null;
  /** Ordering urgency derived from lead time, need date, and supplied `statusDate`. */
  readonly urgency: AssetProcurementUrgency;
}

/** Register-level procurement rollup over the filtered rows. */
export interface AssetRegisterProcurementSummary {
  readonly bySelectionState: {
    readonly selected: number;
    readonly allowance: number;
    readonly generic: number;
  };
  readonly longLeadCount: number;
  readonly withCutSheetCount: number;
  readonly missingLeadTimeCount: number;
  readonly byUrgency: {
    readonly late: number;
    readonly orderNow: number;
    readonly atRisk: number;
    readonly ok: number;
    readonly scheduled: number;
    readonly noNeedDate: number;
    readonly noLeadTime: number;
  };
  /** Long-lead threshold in weeks when supplied, or null when omitted. */
  readonly thresholdWeeks: number | null;
  /** Window in days ahead of `orderByDate` counted as `"at_risk"` when `statusDate` is supplied. */
  readonly atRiskWindowDays: number;
  /** Caller-supplied status date (`YYYY-MM-DD`); omitted when none was supplied. */
  readonly statusDate?: string;
}

/** Which placed parts the register lists. Each list: omitted means no limit; an empty list takes nothing. */
export interface AssetRegisterOptions {
  /** Part categories to include. Omit for all, or pass an empty list for none. */
  readonly categories?: readonly PartCategory[];
  /** Family names, case-insensitive. */
  readonly families?: readonly string[];
  /** The spaces (or older rooms) the part must stand in, by id. A part in no space is left out. */
  readonly spaces?: readonly string[];
  /** Optional commissioning templates to evaluate applicable checklist steps per asset (#2287). */
  readonly commissioningTemplates?: readonly CommissioningTemplate[];
  /** Opt in to attach BOM and long-lead timeline procurement data to each row and the register summary. */
  readonly includeProcurement?: boolean | AssetRegisterProcurementOptions;
}

/** One asset: a placed part with its values. */
export interface AssetRegisterRow extends Omit<AssetValues, "problems"> {
  /** The part's element id: stable across moves, renames and retyping. */
  readonly assetId: string;
  readonly elementId: string;
  /** The part's mark (`AHU-1`); null when it has none. */
  readonly mark: string | null;
  readonly type: { readonly id: string; readonly family: string; readonly typeName: string; readonly label: string; readonly category: string };
  /** Commissioning completion status (`passed` | `failed` | `in_progress` | `not_tested`) rolled up from recorded results (#2287). */
  readonly commissioningStatus: AssetCommissioningStatus;
  /** The fields with no value, in register order. */
  readonly missing: readonly AssetRegisterField[];
  /** Present only when `includeProcurement` is enabled. */
  readonly procurement?: AssetRegisterRowProcurement;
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
  /** Present only when `includeProcurement` is enabled. */
  readonly procurement?: AssetRegisterProcurementSummary;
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
  if (options.commissioningTemplates !== undefined) {
    if (!Array.isArray(options.commissioningTemplates)) return "commissioningTemplates must be a list of commissioning templates";
    if (options.commissioningTemplates.length > 0) {
      const cxProblem = commissioningChecklistOptionsProblem({ templates: options.commissioningTemplates });
      if (cxProblem) return `commissioningTemplates: ${cxProblem}`;
    }
  }
  const proc = options.includeProcurement;
  if (proc !== undefined && proc !== false && proc !== true) {
    if (proc === null || typeof proc !== "object" || Array.isArray(proc)) {
      return "includeProcurement must be true, false, or an object ({ longLeadOverWeeks, statusDate, atRiskWindowDays })";
    }
    const unknownProc = Object.keys(proc).filter((k) => !(ASSET_PROCUREMENT_OPTION_KEYS as readonly string[]).includes(k));
    if (unknownProc.length) {
      return `${unknownProc.map((k) => `"${k}"`).join(", ")} isn't an includeProcurement option; use ${ASSET_PROCUREMENT_OPTION_KEYS.join(", ")}`;
    }
    if (proc.longLeadOverWeeks !== undefined && (typeof proc.longLeadOverWeeks !== "number" || !Number.isFinite(proc.longLeadOverWeeks) || proc.longLeadOverWeeks <= 0)) {
      return "includeProcurement.longLeadOverWeeks must be a finite number greater than 0";
    }
    if (proc.statusDate !== undefined && (typeof proc.statusDate !== "string" || !isPlannedDate(proc.statusDate))) {
      return `includeProcurement.statusDate "${String(proc.statusDate)}" isn't a valid calendar date written YYYY-MM-DD`;
    }
    if (proc.atRiskWindowDays !== undefined && (typeof proc.atRiskWindowDays !== "number" || !Number.isFinite(proc.atRiskWindowDays) || proc.atRiskWindowDays < 0)) {
      return "includeProcurement.atRiskWindowDays must be a finite number, 0 or more";
    }
  }
  return null;
}

interface NormalizedProcurementOptions {
  readonly thresholdWeeks: number | null;
  readonly statusDate: string | undefined;
  readonly atRiskWindowDays: number;
}

function normalizeProcurementOptions(option: AssetRegisterOptions["includeProcurement"]): NormalizedProcurementOptions | null {
  if (!option) return null;
  if (option === true) {
    return { thresholdWeeks: null, statusDate: undefined, atRiskWindowDays: DEFAULT_AT_RISK_WINDOW_DAYS };
  }
  return {
    thresholdWeeks: option.longLeadOverWeeks ?? null,
    statusDate: option.statusDate,
    atRiskWindowDays: option.atRiskWindowDays ?? DEFAULT_AT_RISK_WINDOW_DAYS,
  };
}

function procurementUrgency(
  leadTimeWeeks: number | null,
  orderBy: string | null,
  floatDays: number | null,
  atRiskWindowDays: number,
): AssetProcurementUrgency {
  if (leadTimeWeeks === null) return "no_lead_time";
  if (orderBy === null) return "no_need_date";
  if (floatDays === null) return "scheduled";
  if (floatDays < 0) return "late";
  if (floatDays === 0) return "order_now";
  if (floatDays <= atRiskWindowDays) return "at_risk";
  return "ok";
}

function rowProcurement(
  bomRow: BillOfMaterialsRow | undefined,
  timelineRow: LongLeadTimelineRow | undefined,
  atRiskWindowDays: number,
): AssetRegisterRowProcurement {
  const selectionState: ProductSelectionState = bomRow?.selectionState ?? "generic";
  const leadTimeWeeks = bomRow?.leadTime?.weeks ?? null;
  const leadTimeSource = bomRow?.leadTime?.source ?? null;
  const longLead = bomRow?.longLead ?? false;
  const cutSheet = bomRow?.cutSheet ?? null;
  const submittalCount = bomRow?.submittals.length ?? 0;
  const earliestNeedStage = leadTimeWeeks !== null ? (timelineRow?.stage?.name ?? null) : null;
  const needDate = leadTimeWeeks !== null ? (timelineRow?.needBy ?? null) : null;
  const orderByDate = leadTimeWeeks !== null ? (timelineRow?.orderBy ?? null) : null;
  const floatDays = leadTimeWeeks !== null ? (timelineRow?.daysToOrder ?? null) : null;
  const urgency = procurementUrgency(leadTimeWeeks, orderByDate, floatDays, atRiskWindowDays);
  return {
    selectionState,
    leadTimeWeeks,
    leadTimeSource,
    longLead,
    cutSheet,
    submittalCount,
    earliestNeedStage,
    needDate,
    orderByDate,
    floatDays,
    urgency,
  };
}

function summarizeProcurement(
  rows: readonly AssetRegisterRow[],
  config: NormalizedProcurementOptions,
): AssetRegisterProcurementSummary {
  let selected = 0;
  let allowance = 0;
  let generic = 0;
  let longLeadCount = 0;
  let withCutSheetCount = 0;
  let missingLeadTimeCount = 0;
  let late = 0;
  let orderNow = 0;
  let atRisk = 0;
  let ok = 0;
  let scheduled = 0;
  let noNeedDate = 0;
  let noLeadTime = 0;

  for (const row of rows) {
    const p = row.procurement;
    if (!p) continue;
    if (p.selectionState === "selected") selected++;
    else if (p.selectionState === "allowance") allowance++;
    else generic++;
    if (p.longLead) longLeadCount++;
    if (p.cutSheet !== null) withCutSheetCount++;
    if (p.leadTimeWeeks === null) missingLeadTimeCount++;
    switch (p.urgency) {
      case "late": late++; break;
      case "order_now": orderNow++; break;
      case "at_risk": atRisk++; break;
      case "ok": ok++; break;
      case "scheduled": scheduled++; break;
      case "no_need_date": noNeedDate++; break;
      case "no_lead_time": noLeadTime++; break;
    }
  }

  return {
    bySelectionState: { selected, allowance, generic },
    longLeadCount,
    withCutSheetCount,
    missingLeadTimeCount,
    byUrgency: { late, orderNow, atRisk, ok, scheduled, noNeedDate, noLeadTime },
    thresholdWeeks: config.thresholdWeeks,
    atRiskWindowDays: config.atRiskWindowDays,
    ...(config.statusDate !== undefined ? { statusDate: config.statusDate } : {}),
  };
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
  const procConfig = normalizeProcurementOptions(options.includeProcurement);

  // When procurement enrichment is requested, compute BOM and timeline once and index by typeId (O(N)).
  // The register lists existing assets too, so both read everything placed.
  let bomByType: Map<string, BillOfMaterialsRow> | null = null;
  let timelineByType: Map<string, LongLeadTimelineRow> | null = null;
  let bomProblems: readonly { readonly typeId: string; readonly message: string }[] = [];
  if (procConfig !== null) {
    const bom = billOfMaterials(elements, { includeExisting: true, ...(procConfig.thresholdWeeks !== null ? { longLeadOverWeeks: procConfig.thresholdWeeks } : {}) });
    bomByType = new Map(bom.rows.map((r) => [r.typeId, r]));
    bomProblems = bom.problems;
    const timeline = longLeadTimeline(elements, {
      longLeadOverWeeks: 0,
      includeExisting: true,
      ...(procConfig.statusDate !== undefined ? { statusDate: procConfig.statusDate } : {}),
    });
    timelineByType = new Map(timeline.rows.filter((r) => r.kind === "part").map((r) => [r.typeId, r]));
  }

  const rows: AssetRegisterRow[] = [];
  const problems: AssetRegisterProblem[] = [];
  const notPlaced: string[] = [];
  const cxByPart = new Map<string, AssetCommissioningSummary>();
  if (options.commissioningTemplates && options.commissioningTemplates.length > 0) {
    const cx = commissioningChecklist(elements, { templates: options.commissioningTemplates });
    const grouped = new Map<string, typeof cx.rows[number][]>();
    for (const r of cx.rows) {
      const bucket = grouped.get(r.elementId);
      if (bucket) bucket.push(r);
      else grouped.set(r.elementId, [r]);
    }
    for (const id of cx.equipment) {
      cxByPart.set(id, summarizePartChecklistRows(grouped.get(id) ?? []));
    }
  }
  const includedTypeIds = new Set<string>();
  for (const part of elementsOfKind(elements, "part")) {
    const type = livePartType(elements, part);
    if (!type) {
      // Never dropped quietly: a part the register can't read is reported, filter or not (its type is unknown or deleted).
      problems.push({ elementId: part.id, message: `${part.mark || part.id}: its part type ${part.typeId} isn't in the model or was deleted, so it can't be read` });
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
    const commissioning = cxByPart.get(part.id) ?? rest.commissioning;
    for (const message of own) problems.push({ elementId: part.id, message: `${part.mark || part.id}: ${message}` });
    includedTypeIds.add(type.id);
    rows.push({
      ...rest,
      commissioning,
      commissioningStatus: commissioning.status,
      assetId: part.id,
      elementId: part.id,
      mark: part.mark.trim() || null,
      type: { id: type.id, family: def.familyName, typeName: def.typeName, label: `${def.familyName}: ${def.typeName}`, category: def.category },
      missing: missingAssetFields(values),
      ...(procConfig !== null
        ? { procurement: rowProcurement(bomByType?.get(type.id), timelineByType?.get(type.id), procConfig.atRiskWindowDays) }
        : {}),
    });
  }
  if (procConfig !== null && bomProblems.length > 0) {
    for (const p of bomProblems) {
      if (includedTypeIds.has(p.typeId)) {
        problems.push({ elementId: p.typeId, message: p.message });
      }
    }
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
  return {
    rows,
    missing,
    summary,
    problems,
    notPlaced: notPlaced.sort(),
    ...(procConfig !== null ? { procurement: summarizeProcurement(rows, procConfig) } : {}),
  };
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
