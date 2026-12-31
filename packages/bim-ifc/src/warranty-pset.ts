// SPDX-License-Identifier: Apache-2.0
import {
  EXPECTED_LIFE_YEARS_PARAM,
  WARRANTY_START_PARAM,
  WARRANTY_YEARS_PARAM,
  expectedLifeProblem,
  parseIsoDate,
  warrantyEndDate,
  warrantyYearsProblem,
  type ParamValue,
  type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import type { HomedPartParameter, PropertyBag, PropertyInput, TextMeasure } from "./properties";

/**
 * Single owner for mapping MutinyBIM asset handover fields (#2263) to standard
 * buildingSMART IFC4 / IFC4X3 property sets on export and back on import:
 *
 * - `Pset_ManufacturerTypeInformation`: Manufacturer, ModelReference, ModelLabel,
 *   ArticleNumber, ProductionYear
 * - `Pset_ManufacturerOccurrence`: SerialNumber, BarCode, BatchReference
 *   (occurrence/instance scope only)
 * - `Pset_Warranty`: WarrantyIdentifier, WarrantyStartDate, WarrantyEndDate,
 *   IsExtendedWarranty, WarrantyPeriod, WarrantyContent, PointOfContact, Exclusions
 * - `Pset_ServiceLife`: ServiceLifeDuration
 *
 * Reuses `@permitzip/bim-kernel`'s exact handover field names, ISO date
 * validation (`parseIsoDate`), duration validation (`warrantyYearsProblem`,
 * `expectedLifeProblem`), and calendar end-date calculation (`warrantyEndDate`).
 * Fail closed: never emit empty Psets, blank values, invalid dates/durations,
 * or fabricated defaults.
 */

export const MANUFACTURER_TYPE_PSET = "Pset_ManufacturerTypeInformation";
export const MANUFACTURER_OCCURRENCE_PSET = "Pset_ManufacturerOccurrence";
export const WARRANTY_PSET = "Pset_Warranty";
export const SERVICE_LIFE_PSET = "Pset_ServiceLife";

export const WARRANTY_END_PROPERTY = "WarrantyEndDate";
export const WARRANTY_PERIOD_PROPERTY = "WarrantyPeriod";
export const SERVICE_LIFE_DURATION_PROPERTY = "ServiceLifeDuration";

const nonBlank = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

const validIsoDate = (value: unknown): string | null => {
  const text = nonBlank(value);
  if (text === null) return null;
  return typeof parseIsoDate(text) === "string" ? null : text;
};

/**
 * Format a positive number of years as a standard ISO 8601 `IfcDuration`:
 * whole years as `P5Y`, whole months as `P1Y6M` or `P6M`, and non-month
 * fractional years (for `expected_life_years`) as `P12.3Y`. Returns null
 * for non-positive or non-finite numbers.
 */
export function formatIsoYearsDuration(years: number): string | null {
  if (typeof years !== "number" || !Number.isFinite(years) || years <= 0) return null;
  const wholeYears = Math.round(years);
  if (Math.abs(years - wholeYears) <= 1e-9 && wholeYears > 0) return `P${wholeYears}Y`;
  const totalMonths = Math.round(years * 12);
  if (Math.abs(years * 12 - totalMonths) <= 1e-9 && totalMonths > 0) {
    const y = Math.floor(totalMonths / 12);
    const m = totalMonths % 12;
    return `P${y > 0 ? `${y}Y` : ""}${m > 0 ? `${m}M` : ""}`;
  }
  return `P${Number(years.toPrecision(12))}Y`;
}

const ISO_DURATION = /^P(?:(\d+(?:\.\d+)?)Y)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?$/i;

/**
 * Parse an ISO 8601 `IfcDuration` (e.g. `P5Y`, `P1Y6M`, `P18M`, `P12.5Y`)
 * back to a positive number of years. Returns null when blank, zero,
 * negative, or malformed.
 */
export function parseIsoDurationYears(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  const match = ISO_DURATION.exec(text);
  if (!match) return null;
  const [, yStr, mStr, wStr, dStr] = match;
  if (yStr === undefined && mStr === undefined && wStr === undefined && dStr === undefined) return null;
  const y = yStr !== undefined ? Number(yStr) : 0;
  const m = mStr !== undefined ? Number(mStr) : 0;
  const w = wStr !== undefined ? Number(wStr) : 0;
  const d = dStr !== undefined ? Number(dStr) : 0;
  if (![y, m, w, d].every((n) => Number.isFinite(n) && n >= 0)) return null;
  // Exact integer year + month arithmetic preserves exact fractions like 1/12 and 1.5.
  if (w === 0 && d === 0 && Number.isInteger(y) && Number.isInteger(m)) {
    const totalMonths = y * 12 + m;
    return totalMonths > 0 ? totalMonths / 12 : null;
  }
  const years = y + m / 12 + (w * 7) / 365.25 + d / 365.25;
  return Number.isFinite(years) && years > 0 ? Number(years.toPrecision(12)) : null;
}

type HandoverKind = "text" | "date" | "warranty_years" | "service_life_years" | "boolean";

interface HandoverSpec {
  readonly set: string;
  readonly property: string;
  readonly kind: HandoverKind;
  readonly measure?: TextMeasure;
  /** When true, only emitted on occurrences (`IfcElement`), never on types (`IfcElementType`). */
  readonly occurrenceOnly?: boolean;
}

/**
 * Handover parameter keys recognized by `Pset_ManufacturerTypeInformation`,
 * `Pset_ManufacturerOccurrence`, `Pset_Warranty`, and `Pset_ServiceLife`.
 *
 * `manufacturer` and `model` already have baseline homes in `Pset_ManufacturerTypeInformation`
 * (`Manufacturer` and `ModelLabel`), so declared `manufacturer` / `model` params flow through
 * `ParameterHomes` unchanged; undeclared values are still picked up in `write*HandoverPsets`.
 */
const HANDOVER_PARAM_SPECS: Readonly<Record<string, HandoverSpec>> = {
  // Pset_ManufacturerTypeInformation
  model_number: { set: MANUFACTURER_TYPE_PSET, property: "ModelReference", kind: "text", measure: "IFCLABEL" },
  article_number: { set: MANUFACTURER_TYPE_PSET, property: "ArticleNumber", kind: "text", measure: "IFCIDENTIFIER" },
  sku: { set: MANUFACTURER_TYPE_PSET, property: "ArticleNumber", kind: "text", measure: "IFCIDENTIFIER" },
  part_number: { set: MANUFACTURER_TYPE_PSET, property: "ArticleNumber", kind: "text", measure: "IFCIDENTIFIER" },
  production_year: { set: MANUFACTURER_TYPE_PSET, property: "ProductionYear", kind: "text", measure: "IFCLABEL" },

  // Pset_ManufacturerOccurrence (occurrences/instances only)
  serial_number: { set: MANUFACTURER_OCCURRENCE_PSET, property: "SerialNumber", kind: "text", measure: "IFCIDENTIFIER", occurrenceOnly: true },
  barcode: { set: MANUFACTURER_OCCURRENCE_PSET, property: "BarCode", kind: "text", measure: "IFCIDENTIFIER", occurrenceOnly: true },
  bar_code: { set: MANUFACTURER_OCCURRENCE_PSET, property: "BarCode", kind: "text", measure: "IFCIDENTIFIER", occurrenceOnly: true },
  batch_reference: { set: MANUFACTURER_OCCURRENCE_PSET, property: "BatchReference", kind: "text", measure: "IFCIDENTIFIER", occurrenceOnly: true },

  // Pset_Warranty
  warranty_identifier: { set: WARRANTY_PSET, property: "WarrantyIdentifier", kind: "text", measure: "IFCIDENTIFIER" },
  warranty_id: { set: WARRANTY_PSET, property: "WarrantyIdentifier", kind: "text", measure: "IFCIDENTIFIER" },
  [WARRANTY_START_PARAM]: { set: WARRANTY_PSET, property: "WarrantyStartDate", kind: "date", measure: "IFCDATE" },
  warranty_end: { set: WARRANTY_PSET, property: WARRANTY_END_PROPERTY, kind: "date", measure: "IFCDATE" },
  [WARRANTY_YEARS_PARAM]: { set: WARRANTY_PSET, property: WARRANTY_PERIOD_PROPERTY, kind: "warranty_years", measure: "IFCDURATION" },
  warranty_notes: { set: WARRANTY_PSET, property: "WarrantyContent", kind: "text", measure: "IFCTEXT" },
  warranty_content: { set: WARRANTY_PSET, property: "WarrantyContent", kind: "text", measure: "IFCTEXT" },
  warranty_provider: { set: WARRANTY_PSET, property: "PointOfContact", kind: "text", measure: "IFCLABEL" },
  warranty_contact: { set: WARRANTY_PSET, property: "PointOfContact", kind: "text", measure: "IFCLABEL" },
  warranty_exclusions: { set: WARRANTY_PSET, property: "Exclusions", kind: "text", measure: "IFCTEXT" },
  is_extended_warranty: { set: WARRANTY_PSET, property: "IsExtendedWarranty", kind: "boolean" },

  // Pset_ServiceLife
  [EXPECTED_LIFE_YEARS_PARAM]: { set: SERVICE_LIFE_PSET, property: SERVICE_LIFE_DURATION_PROPERTY, kind: "service_life_years", measure: "IFCDURATION" },
};

/**
 * Default parameter definitions for standard handover properties when an IFC file
 * carries no `MutinyBIM_ParameterKeys` (e.g. external IFC import or stripped sets).
 */
const HANDOVER_IMPORT_PARAMS: ReadonlyMap<string, HomedPartParameter> = new Map([
  [`${MANUFACTURER_TYPE_PSET}\nModelReference`, { name: "model_number", label: "Model", kind: "text" }],
  [`${MANUFACTURER_TYPE_PSET}\nArticleNumber`, { name: "article_number", label: "Article number", kind: "text" }],
  [`${MANUFACTURER_TYPE_PSET}\nProductionYear`, { name: "production_year", label: "Production year", kind: "text" }],

  [`${MANUFACTURER_OCCURRENCE_PSET}\nSerialNumber`, { name: "serial_number", label: "Serial number", kind: "text" }],
  [`${MANUFACTURER_OCCURRENCE_PSET}\nBarCode`, { name: "barcode", label: "Barcode", kind: "text" }],
  [`${MANUFACTURER_OCCURRENCE_PSET}\nBatchReference`, { name: "batch_reference", label: "Batch reference", kind: "text" }],

  [`${WARRANTY_PSET}\nWarrantyIdentifier`, { name: "warranty_identifier", label: "Warranty identifier", kind: "text" }],
  [`${WARRANTY_PSET}\nWarrantyStartDate`, { name: WARRANTY_START_PARAM, label: "Warranty start (YYYY-MM-DD)", kind: "text" }],
  [`${WARRANTY_PSET}\n${WARRANTY_PERIOD_PROPERTY}`, { name: WARRANTY_YEARS_PARAM, label: "Warranty (years)", kind: "number" }],
  [`${WARRANTY_PSET}\nWarrantyContent`, { name: "warranty_notes", label: "Warranty notes", kind: "text" }],
  [`${WARRANTY_PSET}\nPointOfContact`, { name: "warranty_provider", label: "Warranty provider", kind: "text" }],
  [`${WARRANTY_PSET}\nExclusions`, { name: "warranty_exclusions", label: "Warranty exclusions", kind: "text" }],
  [`${WARRANTY_PSET}\nIsExtendedWarranty`, { name: "is_extended_warranty", label: "Extended warranty", kind: "boolean" }],

  [`${SERVICE_LIFE_PSET}\n${SERVICE_LIFE_DURATION_PROPERTY}`, { name: EXPECTED_LIFE_YEARS_PARAM, label: "Expected life (years)", kind: "number" }],
]);

export type HandoverMappingResult =
  | { readonly kind: "mapped"; readonly set: string; readonly input: PropertyInput }
  | { readonly kind: "omit" }
  | { readonly kind: "invalid" };

function buildPropertyInput(spec: HandoverSpec, value: ParamValue): HandoverMappingResult {
  switch (spec.kind) {
    case "text": {
      if (typeof value !== "string") return { kind: "invalid" };
      const trimmed = value.trim();
      if (trimmed.length === 0) return { kind: "omit" };
      return { kind: "mapped", set: spec.set, input: { kind: "text", name: spec.property, value: trimmed, ...(spec.measure ? { measure: spec.measure } : {}) } };
    }
    case "date": {
      if (typeof value === "string" && value.trim().length === 0) return { kind: "omit" };
      const date = validIsoDate(value);
      if (date === null) return { kind: "invalid" };
      return { kind: "mapped", set: spec.set, input: { kind: "text", name: spec.property, value: date, measure: "IFCDATE" } };
    }
    case "warranty_years": {
      if (warrantyYearsProblem(value) !== null) return { kind: "invalid" };
      const iso = formatIsoYearsDuration(value as number);
      if (iso === null) return { kind: "invalid" };
      return { kind: "mapped", set: spec.set, input: { kind: "text", name: spec.property, value: iso, measure: "IFCDURATION" } };
    }
    case "service_life_years": {
      if (expectedLifeProblem(value) !== null) return { kind: "invalid" };
      const iso = formatIsoYearsDuration(value as number);
      if (iso === null) return { kind: "invalid" };
      return { kind: "mapped", set: spec.set, input: { kind: "text", name: spec.property, value: iso, measure: "IFCDURATION" } };
    }
    case "boolean": {
      if (typeof value !== "boolean") return { kind: "invalid" };
      return { kind: "mapped", set: spec.set, input: { kind: "bool", name: spec.property, value } };
    }
  }
}

/**
 * Map a declared part parameter (`paramName`, `value`, `scope`) to its standard
 * handover IFC Pset entry, or return null when `paramName` is not a handover field
 * (or is occurrence-only on a type).
 */
export function handoverPropertyFor(paramName: string, value: ParamValue, scope: "type" | "instance"): HandoverMappingResult | null {
  const spec = HANDOVER_PARAM_SPECS[paramName];
  if (!spec) return null;
  if (spec.occurrenceOnly && scope !== "instance") return null;
  return buildPropertyInput(spec, value);
}

/**
 * Look up the standard MutinyBIM part parameter corresponding to a handover
 * property in `Pset_ManufacturerTypeInformation`, `Pset_ManufacturerOccurrence`,
 * `Pset_Warranty`, or `Pset_ServiceLife` (for IFC import without parameter keys).
 */
export function handoverPartParameter(set: string, property: string): HomedPartParameter | null {
  return HANDOVER_IMPORT_PARAMS.get(`${set}\n${property}`) ?? null;
}

/**
 * True for derived standard handover properties (such as `Pset_Warranty.WarrantyEndDate`
 * computed from `warranty_start` + `warranty_years`) that are written for IFC/FM
 * consumers but do not correspond to an unkeyed stored parameter on import.
 */
export function isDerivedHandoverProperty(set: string, property: string): boolean {
  return set === WARRANTY_PSET && property === WARRANTY_END_PROPERTY;
}

/** True when a standard handover property carries an ISO 8601 duration in years. */
export function isDurationHandoverProperty(set: string, property: string): boolean {
  return (set === WARRANTY_PSET && property === WARRANTY_PERIOD_PROPERTY) || (set === SERVICE_LIFE_PSET && property === SERVICE_LIFE_DURATION_PROPERTY);
}

/**
 * Decode `Pset_Warranty.WarrantyPeriod` or `Pset_ServiceLife.ServiceLifeDuration`
 * from an IFC property value back into numeric years. Accepts ISO 8601 durations
 * (`IFCDURATION('P5Y')`, `IFCDURATION('P1Y6M')`, or plain strings) and unitless
 * numeric years; fails closed (returns null) on malformed durations or unknown units.
 */
export function decodeHandoverDurationYears(value: ParamValue, unitSettled: boolean, unitNamed: boolean): number | null {
  if (typeof value === "string") return parseIsoDurationYears(value);
  if (typeof value === "number" && Number.isFinite(value) && value > 0 && !unitSettled && !unitNamed) return value;
  return null;
}

/**
 * Fill any undeclared handover values directly from `values` into `bag` without
 * overwriting properties already placed by `partValues`, then write the derived
 * `Pset_Warranty.WarrantyEndDate` when valid start and duration resolve.
 * Returns the keys it settled: each one written, or blank.
 */
function fillUndeclaredHandoverValues(bag: PropertyBag, values: Readonly<Record<string, ParamValue>>, scope: "type" | "instance"): string[] {
  const settled: string[] = [];
  const mfr = nonBlank(values.manufacturer);
  if (mfr !== null && !bag.psets.get(MANUFACTURER_TYPE_PSET)?.has("Manufacturer")) {
    bag.set(MANUFACTURER_TYPE_PSET, { kind: "text", name: "Manufacturer", value: mfr, measure: "IFCLABEL" });
    settled.push("manufacturer");
  }
  const model = nonBlank(values.model);
  if (model !== null && model.toLowerCase() !== "generic" && !bag.psets.get(MANUFACTURER_TYPE_PSET)?.has("ModelLabel")) {
    bag.set(MANUFACTURER_TYPE_PSET, { kind: "text", name: "ModelLabel", value: model, measure: "IFCLABEL" });
    settled.push("model");
  }
  for (const [paramName, spec] of Object.entries(HANDOVER_PARAM_SPECS)) {
    if (spec.occurrenceOnly && scope !== "instance") continue;
    const raw = values[paramName];
    if (raw === undefined) continue;
    if (bag.psets.get(spec.set)?.has(spec.property)) continue;
    const mapped = buildPropertyInput(spec, raw);
    if (mapped.kind === "mapped") bag.set(mapped.set, mapped.input);
    if (mapped.kind !== "invalid") settled.push(paramName);
  }
  return settled;
}

/**
 * Complete handover property sets on a part type's `PropertyBag` (`Ifc*Type`):
 * writes any undeclared valid handover values from `def.typeValues` and computes
 * derived `Pset_Warranty.WarrantyEndDate` when both `warranty_start` and
 * `warranty_years` are valid on the type (and not per-unit).
 */
export function writeTypeHandoverPsets(bag: PropertyBag, def: PartTypeDefinition): void {
  fillUndeclaredHandoverValues(bag, def.typeValues, "type");
  if (bag.psets.get(WARRANTY_PSET)?.has(WARRANTY_END_PROPERTY)) return;
  const startPerUnit = def.instanceParams.some((p) => p.name === WARRANTY_START_PARAM);
  const yearsPerUnit = def.instanceParams.some((p) => p.name === WARRANTY_YEARS_PARAM);
  if (startPerUnit || yearsPerUnit) return;
  const start = validIsoDate(def.typeValues[WARRANTY_START_PARAM]);
  const years = def.typeValues[WARRANTY_YEARS_PARAM];
  if (start === null || warrantyYearsProblem(years) !== null) return;
  const end = warrantyEndDate(start, years as number);
  if (typeof end === "string") {
    bag.set(WARRANTY_PSET, { kind: "text", name: WARRANTY_END_PROPERTY, value: end, measure: "IFCDATE" });
  }
}

/**
 * Complete handover property sets on a part occurrence's `PropertyBag` (`IfcElement`):
 * writes any undeclared instance handover values/overrides from `instanceValues`
 * (including `Pset_ManufacturerOccurrence` serial/barcode/batch and instance
 * overrides of manufacturer/model/warranty/service-life) and computes derived
 * `Pset_Warranty.WarrantyEndDate` whenever the instance provides or overrides
 * `warranty_start` or `warranty_years` and the effective pair resolves cleanly
 * (instance values taking precedence over type values, matching `assetValuesOf`).
 * Returns the undeclared keys it settled, so the export doesn't report them as left out.
 */
export function writeInstanceHandoverPsets(bag: PropertyBag, def: PartTypeDefinition, instanceValues: Readonly<Record<string, ParamValue>>): readonly string[] {
  const settled = fillUndeclaredHandoverValues(bag, instanceValues, "instance");
  writeOccurrenceWarrantyEnd(bag, def, instanceValues);
  return settled;
}

/** The occurrence's own `WarrantyEndDate`, when its start and length resolve. */
function writeOccurrenceWarrantyEnd(bag: PropertyBag, def: PartTypeDefinition, instanceValues: Readonly<Record<string, ParamValue>>): void {
  if (bag.psets.get(WARRANTY_PSET)?.has(WARRANTY_END_PROPERTY)) return;
  const startPerUnit = def.instanceParams.some((p) => p.name === WARRANTY_START_PARAM);
  const yearsPerUnit = def.instanceParams.some((p) => p.name === WARRANTY_YEARS_PARAM);
  const instanceStart = validIsoDate(instanceValues[WARRANTY_START_PARAM]);
  const instanceYears = warrantyYearsProblem(instanceValues[WARRANTY_YEARS_PARAM]) === null ? (instanceValues[WARRANTY_YEARS_PARAM] as number) : null;
  // Only emit derived WarrantyEndDate on the occurrence when at least one of start/years comes from the occurrence.
  if (instanceStart === null && instanceYears === null) return;
  const effectiveStart = instanceStart ?? (startPerUnit ? null : validIsoDate(def.typeValues[WARRANTY_START_PARAM]));
  const effectiveYears = instanceYears ?? (yearsPerUnit ? null : (warrantyYearsProblem(def.typeValues[WARRANTY_YEARS_PARAM]) === null ? (def.typeValues[WARRANTY_YEARS_PARAM] as number) : null));
  if (effectiveStart === null || effectiveYears === null) return;
  const end = warrantyEndDate(effectiveStart, effectiveYears);
  if (typeof end === "string") {
    bag.set(WARRANTY_PSET, { kind: "text", name: WARRANTY_END_PROPERTY, value: end, measure: "IFCDATE" });
  }
}
