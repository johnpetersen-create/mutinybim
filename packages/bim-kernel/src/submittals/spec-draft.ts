// SPDX-License-Identifier: Apache-2.0
import { canonicalBytes, payloadDigest } from "@permitzip/bim-authorship";
import { isLegacyParamUnit, isUnitCode, type UnitCode } from "@permitzip/bim-units";
import { resolveClassification, storedClassification } from "../classification/resolve";
import { metricStockSizeText } from "../display-units";
import { COMPONENT_METRICS } from "../documents/component-catalog";
import { elementTypeOf, elementValueSource } from "../elements/types";
import { isReadonlyArray } from "../is-readonly-array";
import { localBounds, paramNamed, paramUnitBinding, paramValue, resolveConnectors, resolveGeometry, type ParamDef } from "../parts";
import { elementsOfKind } from "../store";
import type { BimElement, ElementTypeElement, ParamValue, PartInstance, PartTypeElement } from "../types";
import { labelOf, live, text, typeIdOf } from "./selection";

/**
 * Brand-neutral specification draft (#2346): derive a vendor-neutral
 * technical specification from selected model elements or types, stripping
 * proprietary identifiers into a separate audit list and keeping the basis
 * of design isolated from the neutral requirement lines.
 *
 * - **Strips proprietary identifiers**: vendor, maker, brand, model,
 *   catalog, SKU and datasheet URL fields are removed from the neutral
 *   specification and reported by field name only (never leaking proprietary
 *   values into requirement rows or neutral text).
 * - **Honest sourcing**: every requirement states where it came from
 *   (`type`, `instance`, `requirement_record`, `explicit`, or `unstated`).
 *   Missing or unstated fields are listed in `gaps`; ratings, cut sheets
 *   and code requirements are never invented.
 * - **Separate basis-of-design trace**: source element/type ids, model
 *   revision, and a canonical content digest of the neutral draft stay in
 *   `basisOfDesign` for reviewer auditability.
 *
 * Reads only. Never modifies the model.
 */

type Elements = Readonly<Record<string, BimElement>>;

export const SPEC_REQUIREMENT_DIRECTIONS = ["min", "max", "exact", "tolerance", "enum", "connection"] as const;
export type SpecRequirementDirection = (typeof SPEC_REQUIREMENT_DIRECTIONS)[number];

export const SPEC_REQUIREMENT_SOURCES = ["type", "instance", "requirement_record", "explicit", "unstated"] as const;
export type SpecRequirementSource = (typeof SPEC_REQUIREMENT_SOURCES)[number];

export const SPEC_REQUIREMENT_CATEGORIES = ["performance", "dimension", "rating", "connection", "classification", "general"] as const;
export type SpecRequirementCategory = (typeof SPEC_REQUIREMENT_CATEGORIES)[number];

const DIRECTION_SET: ReadonlySet<string> = new Set(SPEC_REQUIREMENT_DIRECTIONS);
const CATEGORY_SET: ReadonlySet<string> = new Set(SPEC_REQUIREMENT_CATEGORIES);

/** Proprietary / brand field names mapped to canonical stripped field identifiers. */
const PROPRIETARY_KEY_MAP: ReadonlyMap<string, string> = new Map([
  ["manufacturer", "manufacturer"],
  ["manufacturername", "manufacturer"],
  ["mfg", "manufacturer"],
  ["maker", "manufacturer"],
  ["make", "manufacturer"],
  ["model", "model"],
  ["modelname", "model"],
  ["modelid", "model"],
  ["modelnumber", "modelNumber"],
  ["modelno", "modelNumber"],
  ["modelnum", "modelNumber"],
  ["catalognumber", "catalogNumber"],
  ["catalogno", "catalogNumber"],
  ["catalognum", "catalogNumber"],
  ["catalogid", "catalogNumber"],
  ["catno", "catalogNumber"],
  ["vendor", "vendor"],
  ["vendorname", "vendor"],
  ["supplier", "vendor"],
  ["suppliername", "vendor"],
  ["sku", "sku"],
  ["partnumber", "sku"],
  ["partno", "sku"],
  ["productcode", "sku"],
  ["itemnumber", "sku"],
  ["ordercode", "sku"],
  ["cutsheeturl", "cutSheetUrl"],
  ["cutsheet", "cutSheetUrl"],
  ["datasheeturl", "cutSheetUrl"],
  ["producturl", "cutSheetUrl"],
  ["specsheeturl", "cutSheetUrl"],
  ["submittalurl", "cutSheetUrl"],
  ["brand", "brand"],
  ["brandname", "brand"],
  ["trademark", "brand"],
]);

/** Structured service connection / port profile in a brand-neutral spec. */
export interface SpecConnectionProfile {
  readonly portId: string;
  readonly label: string;
  readonly domain: string;
  readonly systemKind: string;
  readonly shape: "rect" | "round" | "none";
  readonly widthMm?: number;
  readonly heightMm?: number;
  readonly diameterMm?: number;
  readonly flow?: number;
  readonly flowDirection?: "in" | "out" | "bidirectional";
  readonly role?: "source" | "load" | "passthrough";
  readonly endType?: string;
  readonly poles?: number;
  readonly continuous?: boolean;
  readonly loadClass?: string;
  /** Additional scalar port properties stored on the connector (e.g. potential, motor rating, add-on port values). */
  readonly attributes?: Readonly<Record<string, ParamValue>>;
}

export interface SpecTolerance {
  /** Absolute symmetric tolerance in the requirement's unit (`>= 0`). */
  readonly plusMinus?: number;
  /** Relative symmetric percentage tolerance (`>= 0`, e.g. `5` for ±5%). */
  readonly percent?: number;
}

export interface SpecExplicitRequirement {
  readonly key: string;
  readonly label?: string;
  readonly category?: SpecRequirementCategory;
  readonly direction: SpecRequirementDirection;
  readonly value?: ParamValue;
  readonly unit?: string;
  readonly allowedValues?: readonly ParamValue[];
  readonly tolerance?: SpecTolerance;
  readonly connection?: SpecConnectionProfile;
  readonly notes?: string;
}

export interface SpecExpectedField {
  readonly key: string;
  readonly label?: string;
  readonly category?: SpecRequirementCategory;
  readonly direction?: SpecRequirementDirection;
  readonly unit?: string;
}

export interface BrandNeutralSpecDraftInput {
  readonly elementIds?: readonly string[];
  readonly typeIds?: readonly string[];
  readonly title?: string;
  readonly requirements?: readonly SpecExplicitRequirement[];
  readonly expectedFields?: readonly (string | SpecExpectedField)[];
  readonly directions?: Readonly<Record<string, SpecRequirementDirection>>;
  readonly tolerances?: Readonly<Record<string, SpecTolerance>>;
  readonly requirementRefs?: readonly string[];
  readonly basisOfDesignNotes?: string;
  readonly revision?: number;
}

export interface StrippedProprietaryField {
  readonly field: string;
  readonly canonicalKey: string;
  readonly sourceId: string;
  readonly sourceKind: "type" | "instance";
}

export interface SpecClassification {
  readonly system: string;
  readonly code: string;
  readonly source: "type" | "instance";
}

export interface BrandNeutralRequirement {
  readonly key: string;
  readonly label: string;
  readonly category: SpecRequirementCategory;
  readonly direction: SpecRequirementDirection;
  readonly value: ParamValue | null;
  readonly unit: string | null;
  readonly allowedValues?: readonly ParamValue[];
  readonly tolerance?: SpecTolerance;
  readonly connection?: SpecConnectionProfile;
  readonly source: SpecRequirementSource;
  readonly sourceRef: string | null;
  readonly notes: readonly string[];
}

export interface SpecDraftGap {
  readonly key: string;
  readonly label: string;
  readonly category: SpecRequirementCategory;
  readonly reason: string;
}

export interface BasisOfDesignItem {
  readonly id: string;
  readonly kind: string;
  readonly typeId: string | null;
  readonly label: string;
  readonly familyName?: string;
  readonly typeName?: string;
}

export interface BrandNeutralBasisOfDesign {
  readonly elementIds: readonly string[];
  readonly typeIds: readonly string[];
  readonly requirementRefs: readonly string[];
  readonly items: readonly BasisOfDesignItem[];
  readonly revision: number | null;
  readonly contentDigest: string;
  readonly notes: string | null;
}

export interface BrandNeutralSpecDraft {
  readonly title: string;
  readonly classifications: readonly SpecClassification[];
  readonly requirements: readonly BrandNeutralRequirement[];
  readonly strippedFields: readonly StrippedProprietaryField[];
  readonly gaps: readonly SpecDraftGap[];
  readonly basisOfDesign: BrandNeutralBasisOfDesign;
  readonly neutralText: string;
  readonly totals: {
    readonly requirements: number;
    readonly stated: number;
    readonly unstated: number;
    readonly connections: number;
    readonly strippedFields: number;
    readonly gaps: number;
  };
  readonly limits: readonly string[];
}

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[\s_-]+/g, "");
}

/** Return the canonical proprietary identifier if `key` is a brand/vendor/model field, else null. */
export function proprietaryCanonicalKey(key: string): string | null {
  return PROPRIETARY_KEY_MAP.get(normalizeKey(key)) ?? null;
}

export function assertSpecDirection(direction: unknown, what: string): SpecRequirementDirection {
  if (typeof direction !== "string" || !DIRECTION_SET.has(direction)) {
    throw new Error(`${what} must be one of: ${SPEC_REQUIREMENT_DIRECTIONS.join(", ")}`);
  }
  return direction as SpecRequirementDirection;
}

export function assertSpecCategory(category: unknown, what: string): SpecRequirementCategory {
  if (typeof category !== "string" || !CATEGORY_SET.has(category)) {
    throw new Error(`${what} must be one of: ${SPEC_REQUIREMENT_CATEGORIES.join(", ")}`);
  }
  return category as SpecRequirementCategory;
}

/** Normalize a unit string (bim-units code or legacy parameter unit name) to a bim-units UnitCode, failing closed if unrecognized. */
export function normalizeSpecUnit(unit: unknown, what: string): UnitCode {
  if (typeof unit !== "string" || !unit.trim()) throw new Error(`${what} must be a non-empty unit code`);
  const trimmed = unit.trim();
  if (isUnitCode(trimmed)) return trimmed;
  if (isLegacyParamUnit(trimmed)) {
    const binding = paramUnitBinding(trimmed);
    if (binding) return binding.unit;
  }
  throw new Error(`${what}: "${trimmed}" is not a recognized unit code`);
}

export function validateSpecTolerance(tolerance: unknown, what: string): SpecTolerance {
  if (typeof tolerance !== "object" || tolerance === null || Array.isArray(tolerance)) {
    throw new Error(`${what} must be an object with plusMinus and/or percent`);
  }
  const t = tolerance as Record<string, unknown>;
  const plusMinus = t.plusMinus;
  const percent = t.percent;
  if (plusMinus === undefined && percent === undefined) {
    throw new Error(`${what} must specify plusMinus, percent, or both`);
  }
  if (plusMinus !== undefined && (typeof plusMinus !== "number" || !Number.isFinite(plusMinus) || plusMinus < 0)) {
    throw new Error(`${what}.plusMinus must be a finite number >= 0`);
  }
  if (percent !== undefined && (typeof percent !== "number" || !Number.isFinite(percent) || percent < 0)) {
    throw new Error(`${what}.percent must be a finite number >= 0`);
  }
  return {
    ...(plusMinus !== undefined ? { plusMinus } : {}),
    ...(percent !== undefined ? { percent } : {}),
  };
}

function idList(raw: unknown, what: string): string[] {
  if (raw === undefined) return [];
  if (!isReadonlyArray(raw)) throw new Error(`${what} must be a list of ids`);
  const out = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string" || !item.trim()) throw new Error(`${what} must contain non-empty string ids`);
    out.add(item.trim());
  }
  return [...out];
}

function humanizeKey(key: string): string {
  const cleaned = key.replace(/^connection:/, "").replace(/[._-]+/g, " ").trim();
  return cleaned.length > 0 ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : key;
}

function paramCategory(def: ParamDef | undefined, key: string): SpecRequirementCategory {
  if (def?.kind === "length" || def?.kind === "angle") return "dimension";
  if (Object.hasOwn(COMPONENT_METRICS, key)) {
    return key.startsWith("overall_") ? "dimension" : "rating";
  }
  if (def?.kind === "number" && def.unit && def.unit !== "none") return "performance";
  if (def?.kind === "number") return "performance";
  return "general";
}

function paramUnitOf(def: ParamDef | undefined): string | null {
  if (!def) return null;
  if (def.kind === "length") return "mm";
  if (def.kind === "angle") return "deg";
  if (def.kind === "number" && def.unit && def.unit !== "none") {
    return paramUnitBinding(def.unit)?.unit ?? null;
  }
  return null;
}

const KNOWN_CONNECTOR_FIELDS: ReadonlySet<string> = new Set([
  "id",
  "label",
  "domain",
  "systemKind",
  "position",
  "direction",
  "shape",
  "width",
  "height",
  "diameter",
  "flow",
  "flowDirection",
  "role",
  "openAsDesigned",
  "intake",
  "values",
  "endType",
  "poles",
  "continuous",
  "loadClass",
]);

function extractConnectionProfile(raw: ReturnType<typeof resolveConnectors>[number]): SpecConnectionProfile {
  const attributes: Record<string, ParamValue> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (KNOWN_CONNECTOR_FIELDS.has(k) || v === undefined) continue;
    if (typeof v === "number" || typeof v === "string" || typeof v === "boolean") {
      if (!proprietaryCanonicalKey(k)) attributes[k] = v;
    }
  }
  if (raw.values) {
    for (const [k, v] of Object.entries(raw.values)) {
      if (!proprietaryCanonicalKey(k)) attributes[k] = v;
    }
  }
  const hasAttrs = Object.keys(attributes).length > 0;
  return {
    portId: raw.id,
    label: raw.label,
    domain: raw.domain,
    systemKind: raw.systemKind,
    shape: raw.shape,
    ...(raw.width !== undefined ? { widthMm: roundDimension(raw.width) } : {}),
    ...(raw.height !== undefined ? { heightMm: roundDimension(raw.height) } : {}),
    ...(raw.diameter !== undefined ? { diameterMm: roundDimension(raw.diameter) } : {}),
    ...(raw.flow !== undefined ? { flow: roundDimension(raw.flow) } : {}),
    ...(raw.flowDirection !== undefined ? { flowDirection: raw.flowDirection } : {}),
    ...(raw.role !== undefined ? { role: raw.role } : {}),
    ...(raw.endType !== undefined ? { endType: raw.endType } : {}),
    ...(raw.poles !== undefined ? { poles: raw.poles } : {}),
    ...(raw.continuous !== undefined ? { continuous: raw.continuous } : {}),
    ...(raw.loadClass !== undefined ? { loadClass: raw.loadClass } : {}),
    ...(hasAttrs ? { attributes } : {}),
  };
}

function roundDimension(n: number): number {
  return Math.round(n * 1e6) / 1e6 + 0;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsProprietaryValue(candidate: string, forbiddenValues: readonly string[]): boolean {
  const lower = candidate.toLowerCase();
  for (const val of forbiddenValues) {
    if (val.length < 3) continue;
    const re = new RegExp(`(^|[^a-z0-9])${escapeRegExp(val.toLowerCase())}([^a-z0-9]|$)`, "i");
    if (re.test(lower)) return true;
  }
  return false;
}

function formatRequirementLine(req: BrandNeutralRequirement): string {
  if (req.source === "unstated") {
    return `- ${req.label} [${req.key}]: UNSTATED (source: unstated)`;
  }
  if (req.direction === "connection" && req.connection) {
    const c = req.connection;
    const parts = [`domain=${c.domain}`, `system=${c.systemKind}`, `shape=${c.shape}`];
    if (c.diameterMm !== undefined) parts.push(`diameter=${metricStockSizeText(c.diameterMm)}`);
    if (c.widthMm !== undefined && c.heightMm !== undefined) parts.push(`size=${metricStockSizeText(c.widthMm)}x${metricStockSizeText(c.heightMm)}`);
    if (c.flow !== undefined) parts.push(`flow=${c.flow}`);
    if (c.flowDirection) parts.push(`direction=${c.flowDirection}`);
    if (c.role) parts.push(`role=${c.role}`);
    if (c.endType) parts.push(`endType=${c.endType}`);
    if (c.poles !== undefined) parts.push(`poles=${c.poles}`);
    if (c.attributes) {
      for (const [k, v] of Object.entries(c.attributes).sort(([a], [b]) => a.localeCompare(b))) {
        parts.push(`${k}=${String(v)}`);
      }
    }
    return `- ${req.label} [${req.key}] (connection): ${parts.join(", ")} (source: ${req.source})`;
  }
  const unitSuffix = req.unit ? ` ${req.unit}` : "";
  if (req.direction === "enum" && req.allowedValues) {
    return `- ${req.label} [${req.key}] (enum): one of [${req.allowedValues.map(String).join(", ")}] (source: ${req.source})`;
  }
  if (req.direction === "tolerance" && req.tolerance) {
    const tolParts: string[] = [];
    if (req.tolerance.plusMinus !== undefined) tolParts.push(`±${req.tolerance.plusMinus}${unitSuffix}`);
    if (req.tolerance.percent !== undefined) tolParts.push(`±${req.tolerance.percent}%`);
    return `- ${req.label} [${req.key}] (tolerance): ${String(req.value)}${unitSuffix} (${tolParts.join(", ")}) (source: ${req.source})`;
  }
  const dirWord = req.direction === "min" ? "at least " : req.direction === "max" ? "at most " : "";
  return `- ${req.label} [${req.key}] (${req.direction}): ${dirWord}${String(req.value)}${unitSuffix} (source: ${req.source})`;
}

/**
 * Derive a brand-neutral specification draft from selected model elements and/or types.
 * Strips vendor/brand/model/catalog/SKU/datasheet identifiers, preserves neutral
 * performance/dimension/connection/classification requirements with explicit sources,
 * and records unstated fields in `gaps`.
 */
export function draftBrandNeutralSpec(elements: Elements, input: BrandNeutralSpecDraftInput): BrandNeutralSpecDraft {
  const elementIds = idList(input.elementIds, "elementIds");
  const typeIds = idList(input.typeIds, "typeIds");
  const requirementRefs = idList(input.requirementRefs, "requirementRefs");

  if (elementIds.length === 0 && typeIds.length === 0) {
    throw new Error("Select at least one elementId or typeId to draft a brand-neutral specification");
  }

  // Validate directions and tolerances maps upfront (fail-closed).
  const directions: Record<string, SpecRequirementDirection> = {};
  if (input.directions !== undefined) {
    if (typeof input.directions !== "object" || input.directions === null || Array.isArray(input.directions)) {
      throw new Error("directions must be a record of requirement key to direction");
    }
    for (const [k, dir] of Object.entries(input.directions)) {
      directions[k] = assertSpecDirection(dir, `directions.${k}`);
    }
  }
  const tolerances: Record<string, SpecTolerance> = {};
  if (input.tolerances !== undefined) {
    if (typeof input.tolerances !== "object" || input.tolerances === null || Array.isArray(input.tolerances)) {
      throw new Error("tolerances must be a record of requirement key to tolerance");
    }
    for (const [k, tol] of Object.entries(input.tolerances)) {
      tolerances[k] = validateSpecTolerance(tol, `tolerances.${k}`);
    }
  }

  // Validate every selected element and type id exists and is live.
  const selectedElements: BimElement[] = [];
  for (const id of elementIds) {
    const el = live(elements, id);
    if (!el) throw new Error(`Element ${id} is not in the model`);
    selectedElements.push(el);
  }
  const selectedTypes: (PartTypeElement | ElementTypeElement)[] = [];
  for (const id of typeIds) {
    const el = live(elements, id);
    if (!el) throw new Error(`Type ${id} is not in the model`);
    if (el.kind !== "part_type" && el.kind !== "element_type") {
      throw new Error(`${id} is a ${el.kind}, not a part_type or element_type`);
    }
    selectedTypes.push(el);
  }

  const strippedFields: StrippedProprietaryField[] = [];
  const strippedSeen = new Set<string>();
  const forbiddenValues: string[] = [];

  const recordStripped = (field: string, canonicalKey: string, sourceId: string, sourceKind: "type" | "instance", rawValue?: unknown) => {
    const sig = `${sourceKind}:${sourceId}:${field}`;
    if (!strippedSeen.has(sig)) {
      strippedSeen.add(sig);
      strippedFields.push({ field, canonicalKey, sourceId, sourceKind });
    }
    if (typeof rawValue === "string" && rawValue.trim().length >= 3) {
      forbiddenValues.push(rawValue.trim());
    }
  };

  // Pre-scan all selected items and their backing types for proprietary values so we catch leaks cleanly.
  const scanProprietaryMap = (map: Readonly<Record<string, unknown>> | undefined, sourceId: string, sourceKind: "type" | "instance") => {
    if (!map) return;
    for (const [k, v] of Object.entries(map)) {
      const canonical = proprietaryCanonicalKey(k);
      if (canonical) recordStripped(k, canonical, sourceId, sourceKind, v);
    }
  };

  const scanPartTypeProprietary = (pt: PartTypeElement) => {
    const def = pt.definition;
    for (const p of [...def.typeParams, ...def.instanceParams]) {
      const canonical = proprietaryCanonicalKey(p.name);
      if (canonical) recordStripped(p.name, canonical, pt.id, "type", def.typeValues[p.name] ?? p.default);
    }
    scanProprietaryMap(def.typeValues, pt.id, "type");
    if (def.source.kind === "cut_sheet") {
      recordStripped("source.fileName", "cutSheetUrl", pt.id, "type", def.source.fileName);
    } else if (def.source.kind === "revit" && def.source.origin) {
      recordStripped("source.origin", "vendor", pt.id, "type", def.source.origin);
    }
  };

  const basisItems: BasisOfDesignItem[] = [];
  const classificationsMap = new Map<string, SpecClassification>();
  const addClassification = (system: string, code: string, source: "type" | "instance") => {
    const k = `${system}::${code}`;
    if (!classificationsMap.has(k)) classificationsMap.set(k, { system, code, source });
  };

  interface DraftEntry {
    key: string;
    label: string;
    category: SpecRequirementCategory;
    direction: SpecRequirementDirection;
    value: ParamValue | null;
    unit: string | null;
    allowedValues?: readonly ParamValue[];
    tolerance?: SpecTolerance;
    connection?: SpecConnectionProfile;
    source: SpecRequirementSource;
    sourceRef: string | null;
    notes: string[];
  }

  const reqMap = new Map<string, DraftEntry>();
  const gapsMap = new Map<string, SpecDraftGap>();

  const addGap = (key: string, label: string, category: SpecRequirementCategory, reason: string) => {
    if (!gapsMap.has(key)) gapsMap.set(key, { key, label, category, reason });
  };

  const upsertReq = (entry: DraftEntry) => {
    const prev = reqMap.get(entry.key);
    if (!prev) {
      reqMap.set(entry.key, entry);
      return;
    }
    // Stated values take precedence over unstated placeholders.
    if (prev.source === "unstated" && entry.source !== "unstated") {
      reqMap.set(entry.key, entry);
      gapsMap.delete(entry.key);
      return;
    }
    if (entry.source === "unstated") return;
    // Identical value/connection deduplicates cleanly.
    const sameVal =
      prev.direction === "connection" && entry.direction === "connection"
        ? JSON.stringify(prev.connection) === JSON.stringify(entry.connection)
        : prev.value === entry.value && prev.unit === entry.unit;
    if (sameVal) {
      if (prev.source === "type" && entry.source === "instance") prev.source = "instance";
      return;
    }
    // Values differ across selected elements/types: report conflict honestly.
    if (typeof prev.value === "number" && typeof entry.value === "number" && prev.unit === entry.unit) {
      if (prev.direction === "min") {
        prev.value = Math.max(prev.value, entry.value);
        prev.notes.push(`Governing minimum across multiple selected items (${entry.sourceRef ?? "item"} stated ${entry.value}${entry.unit ? ` ${entry.unit}` : ""}).`);
        return;
      }
      if (prev.direction === "max") {
        prev.value = Math.min(prev.value, entry.value);
        prev.notes.push(`Governing maximum across multiple selected items (${entry.sourceRef ?? "item"} stated ${entry.value}${entry.unit ? ` ${entry.unit}` : ""}).`);
        return;
      }
    }
    prev.notes.push(`Conflicting value on ${entry.sourceRef ?? "another selected item"}: ${String(entry.value)}${entry.unit ? ` ${entry.unit}` : ""}`);
    addGap(entry.key, entry.label, entry.category, `Selected items disagree on ${entry.label}; review before issuing brand-neutral specification.`);
  };

  const resolveDirectionFor = (key: string, defaultDir: SpecRequirementDirection): SpecRequirementDirection => {
    if (directions[key]) return directions[key];
    if (tolerances[key]) return "tolerance";
    return defaultDir;
  };

  const ingestPart = (part: PartInstance | null, pt: PartTypeElement) => {
    scanPartTypeProprietary(pt);
    if (part) scanProprietaryMap(part.values, part.id, "instance");

    const def = pt.definition;
    const values = part ? part.values : {};
    const subjectId = part ? part.id : pt.id;
    const subjectKind: "instance" | "type" = part ? "instance" : "type";

    // Basis of design audit trace keeps type/family metadata isolated from neutral lines.
    basisItems.push({
      id: subjectId,
      kind: part ? part.kind : pt.kind,
      typeId: pt.id,
      label: part ? labelOf(part, part.id) : labelOf(pt, pt.id),
      familyName: def.familyName,
      typeName: def.typeName,
    });

    // Classifications.
    if (part) {
      for (const c of resolveClassification(elements, part)) addClassification(c.system, c.code, c.from);
    } else {
      for (const c of storedClassification(pt)) addClassification(c.system, c.code, "type");
    }

    // Parameters (declared typeParams + instanceParams + any extra stored values).
    const declaredNames = new Set<string>();
    const allParamDefs: { readonly def: ParamDef; readonly scope: "type" | "instance" }[] = [
      ...def.typeParams.map((p) => ({ def: p, scope: "type" as const })),
      ...def.instanceParams.map((p) => ({ def: p, scope: "instance" as const })),
    ];
    for (const { def: pDef, scope } of allParamDefs) {
      if (declaredNames.has(pDef.name)) continue;
      declaredNames.add(pDef.name);
      if (proprietaryCanonicalKey(pDef.name)) continue;

      let resolved: ParamValue | undefined;
      let source: SpecRequirementSource = "unstated";
      if (part && Object.hasOwn(values, pDef.name) && values[pDef.name] !== undefined) {
        resolved = values[pDef.name];
        source = "instance";
      } else if (Object.hasOwn(def.typeValues, pDef.name) && def.typeValues[pDef.name] !== undefined) {
        resolved = def.typeValues[pDef.name];
        source = "type";
      } else if (pDef.formula) {
        try {
          resolved = paramValue(def, values, pDef.name);
          source = part ? "instance" : "type";
        } catch {
          resolved = undefined;
          source = "unstated";
        }
      } else if (pDef.default !== undefined && !pDef.showDefaultAsBlank) {
        resolved = pDef.default;
        source = "type";
      }

      const category = paramCategory(pDef, pDef.name);
      const unit = paramUnitOf(pDef);
      const defaultDir: SpecRequirementDirection = "exact";
      const dir = resolveDirectionFor(pDef.name, defaultDir);
      const tol = tolerances[pDef.name];

      if (resolved === undefined || (typeof resolved === "string" && !resolved.trim())) {
        upsertReq({
          key: pDef.name,
          label: pDef.label,
          category,
          direction: dir,
          value: null,
          unit,
          ...(tol ? { tolerance: tol } : {}),
          source: "unstated",
          sourceRef: subjectId,
          notes: [`Declared ${scope} parameter has no value stored in the model.`],
        });
        addGap(pDef.name, pDef.label, category, `Parameter "${pDef.name}" is declared on type ${pt.id} but has no stored value.`);
        continue;
      }

      if (typeof resolved === "string" && containsProprietaryValue(resolved, forbiddenValues)) {
        recordStripped(pDef.name, "brand", subjectId, subjectKind, resolved);
        continue;
      }

      upsertReq({
        key: pDef.name,
        label: pDef.label,
        category,
        direction: dir,
        value: resolved,
        unit,
        ...(dir === "enum" && pDef.choices ? { allowedValues: [...pDef.choices] } : {}),
        ...(tol ? { tolerance: tol } : {}),
        source,
        sourceRef: source === "instance" ? subjectId : pt.id,
        notes: [],
      });
    }

    // Extra undeclared values on typeValues or instance values.
    const extraMaps: readonly { readonly map: Readonly<Record<string, ParamValue>>; readonly source: "type" | "instance"; readonly ref: string }[] = [
      { map: def.typeValues, source: "type", ref: pt.id },
      ...(part ? [{ map: part.values, source: "instance" as const, ref: part.id }] : []),
    ];
    for (const { map, source, ref } of extraMaps) {
      for (const [k, v] of Object.entries(map)) {
        if (declaredNames.has(k) || proprietaryCanonicalKey(k)) continue;
        if (typeof v === "string" && containsProprietaryValue(v, forbiddenValues)) {
          recordStripped(k, "brand", ref, source, v);
          continue;
        }
        const pDef = paramNamed(def, k);
        const category = paramCategory(pDef, k);
        const unit = paramUnitOf(pDef);
        const dir = resolveDirectionFor(k, "exact");
        const tol = tolerances[k];
        upsertReq({
          key: k,
          label: pDef?.label ?? humanizeKey(k),
          category,
          direction: dir,
          value: v,
          unit,
          ...(tol ? { tolerance: tol } : {}),
          source,
          sourceRef: ref,
          notes: [],
        });
      }
    }

    // Envelope dimensions from resolved 3D geometry.
    try {
      const prims = resolveGeometry(def, values);
      if (prims.length > 0) {
        const box = localBounds(prims);
        const dims: readonly [string, string, number][] = [
          ["overall_length", "Overall length", roundDimension(box.max[0] - box.min[0])],
          ["overall_width", "Overall width", roundDimension(box.max[1] - box.min[1])],
          ["overall_height", "Overall height", roundDimension(box.max[2] - box.min[2])],
        ];
        const dimSource: "type" | "instance" = part && Object.keys(part.values).length > 0 ? "instance" : "type";
        for (const [key, label, extent] of dims) {
          if (!(extent > 0)) continue;
          const dir = resolveDirectionFor(key, "max");
          const tol = tolerances[key];
          upsertReq({
            key,
            label,
            category: "dimension",
            direction: dir,
            value: extent,
            unit: "mm",
            ...(tol ? { tolerance: tol } : {}),
            source: dimSource,
            sourceRef: dimSource === "instance" ? subjectId : pt.id,
            notes: ["Derived from model geometry envelope."],
          });
        }
      } else {
        addGap("overall_dimensions", "Overall dimensions", "dimension", `Part type ${pt.id} has no resolved geometry envelope.`);
      }
    } catch {
      addGap("overall_dimensions", "Overall dimensions", "dimension", `Could not resolve geometry dimensions for ${subjectId}.`);
    }

    // Service connections / ports.
    try {
      const connectors = resolveConnectors(def, values);
      for (const conn of connectors) {
        const profile = extractConnectionProfile(conn);
        const key = `connection:${conn.id}`;
        const connSource: "type" | "instance" = part && Object.keys(part.values).length > 0 ? "instance" : "type";
        upsertReq({
          key,
          label: conn.label || `Connection ${conn.id}`,
          category: "connection",
          direction: "connection",
          value: null,
          unit: null,
          connection: profile,
          source: connSource,
          sourceRef: connSource === "instance" ? subjectId : pt.id,
          notes: [],
        });
      }
    } catch {
      addGap("connections", "Service connections", "connection", `Could not resolve service connections for ${subjectId}.`);
    }
  };

  const ingestElementType = (et: ElementTypeElement) => {
    scanProprietaryMap(et.values, et.id, "type");
    basisItems.push({ id: et.id, kind: et.kind, typeId: et.id, label: et.name, typeName: et.name });
    for (const c of storedClassification(et)) addClassification(c.system, c.code, "type");

    if (et.values) {
      for (const [k, v] of Object.entries(et.values)) {
        if (proprietaryCanonicalKey(k)) continue;
        if (typeof v === "string" && containsProprietaryValue(v, forbiddenValues)) {
          recordStripped(k, "brand", et.id, "type", v);
          continue;
        }
        const dir = resolveDirectionFor(k, "exact");
        const tol = tolerances[k];
        upsertReq({
          key: k,
          label: humanizeKey(k),
          category: typeof v === "number" ? "performance" : "general",
          direction: dir,
          value: v,
          unit: null,
          ...(tol ? { tolerance: tol } : {}),
          source: "type",
          sourceRef: et.id,
          notes: [],
        });
      }
    }
    if (et.size) {
      const sizeEntries: readonly [string, string, number | undefined][] = [
        ["overall_width", "Overall width", et.size.widthMm],
        ["overall_height", "Overall height", et.size.heightMm],
        ["overall_depth", "Overall depth", et.size.depthMm],
        ["thickness", "Thickness", et.size.thicknessMm],
      ];
      for (const [k, label, v] of sizeEntries) {
        if (v === undefined) continue;
        const dir = resolveDirectionFor(k, "max");
        const tol = tolerances[k];
        upsertReq({
          key: k,
          label,
          category: "dimension",
          direction: dir,
          value: roundDimension(v),
          unit: "mm",
          ...(tol ? { tolerance: tol } : {}),
          source: "type",
          sourceRef: et.id,
          notes: [],
        });
      }
    }
  };

  const ingestGenericElement = (el: BimElement) => {
    const et = elementTypeOf(elements, el);
    if (et) scanProprietaryMap(et.values, et.id, "type");
    const ownValues = "values" in el && typeof el.values === "object" && el.values !== null ? (el.values as Readonly<Record<string, ParamValue>>) : undefined;
    scanProprietaryMap(ownValues, el.id, "instance");

    const tid = typeIdOf(el);
    basisItems.push({
      id: el.id,
      kind: el.kind,
      typeId: tid,
      label: labelOf(el, el.id),
      ...(et ? { typeName: et.name } : {}),
    });

    for (const c of resolveClassification(elements, el)) addClassification(c.system, c.code, c.from);

    const allKeys = new Set<string>([...Object.keys(et?.values ?? {}), ...Object.keys(ownValues ?? {})]);
    for (const k of allKeys) {
      if (proprietaryCanonicalKey(k)) continue;
      const vs = elementValueSource(elements, el, k);
      if (vs.value === undefined || vs.from === null) continue;
      if (typeof vs.value === "string" && containsProprietaryValue(vs.value, forbiddenValues)) {
        recordStripped(k, "brand", vs.from === "instance" ? el.id : (et?.id ?? el.id), vs.from, vs.value);
        continue;
      }
      const dir = resolveDirectionFor(k, "exact");
      const tol = tolerances[k];
      upsertReq({
        key: k,
        label: humanizeKey(k),
        category: typeof vs.value === "number" ? "performance" : "general",
        direction: dir,
        value: vs.value,
        unit: null,
        ...(tol ? { tolerance: tol } : {}),
        source: vs.from,
        sourceRef: vs.from === "instance" ? el.id : (et?.id ?? el.id),
        notes: [],
      });
    }

    if (el.kind === "component") {
      const dims: readonly [string, string, number | undefined][] = [
        ["overall_length", "Overall length", el.size.x],
        ["overall_width", "Overall width", el.size.y],
        ["overall_height", "Overall height", el.height],
      ];
      for (const [k, label, v] of dims) {
        if (v === undefined || !(v > 0)) continue;
        const dir = resolveDirectionFor(k, "max");
        const tol = tolerances[k];
        upsertReq({
          key: k,
          label,
          category: "dimension",
          direction: dir,
          value: roundDimension(v),
          unit: "mm",
          ...(tol ? { tolerance: tol } : {}),
          source: "instance",
          sourceRef: el.id,
          notes: [],
        });
      }
    }
  };

  // Ingest selected types first, then selected elements (instance values override/augment type values).
  const ingestedTypeIds = new Set<string>();
  for (const t of selectedTypes) {
    ingestedTypeIds.add(t.id);
    if (t.kind === "part_type") ingestPart(null, t);
    else ingestElementType(t);
  }
  for (const el of selectedElements) {
    if (el.kind === "part") {
      const pt = live(elements, el.typeId);
      if (pt?.kind === "part_type") {
        ingestedTypeIds.add(pt.id);
        ingestPart(el, pt);
      } else {
        throw new Error(`Part ${el.id} references missing part_type ${el.typeId}`);
      }
    } else if (el.kind === "part_type") {
      ingestedTypeIds.add(el.id);
      ingestPart(null, el);
    } else if (el.kind === "element_type") {
      ingestedTypeIds.add(el.id);
      ingestElementType(el);
    } else {
      ingestGenericElement(el);
    }
  }

  // Referenced project requirements (from stored `requirement_state` records via kind index).
  const anchorSet = new Set<string>([...elementIds, ...typeIds, ...ingestedTypeIds]);
  const refSet = new Set<string>(requirementRefs);
  const matchedRefs = new Set<string>();
  const includedRequirementRefs = new Set<string>(requirementRefs);

  for (const rec of elementsOfKind(elements, "requirement_state")) {
    const body = rec.state;
    if (body.status === "withdrawn") continue;
    const reqId = body.requirementId;
    const parts = reqId.split(":");
    const anchorId = parts.length >= 4 ? (parts[parts.length - 1] ?? null) : null;
    const templateKey = parts.length >= 4 ? parts[parts.length - 2] : reqId;
    const explicitMatch = refSet.has(rec.id) || refSet.has(reqId) || (templateKey !== undefined && refSet.has(templateKey));
    const anchorMatch = anchorId !== null && anchorSet.has(anchorId);
    if (!explicitMatch && !anchorMatch) continue;

    if (refSet.has(rec.id)) matchedRefs.add(rec.id);
    if (refSet.has(reqId)) matchedRefs.add(reqId);
    if (templateKey !== undefined && refSet.has(templateKey)) matchedRefs.add(templateKey);
    includedRequirementRefs.add(reqId);

    const key = templateKey || reqId;
    const dir = resolveDirectionFor(key, "exact");
    const tol = tolerances[key];
    const unit = body.unit ? normalizeSpecUnit(body.unit, `requirement ${reqId} unit`) : null;
    if (body.value === undefined) {
      upsertReq({
        key,
        label: humanizeKey(key),
        category: "rating",
        direction: dir,
        value: null,
        unit,
        ...(tol ? { tolerance: tol } : {}),
        source: "unstated",
        sourceRef: rec.id,
        notes: [`Requirement record ${reqId} (${body.status}) carries no explicit value: ${body.reason}`],
      });
      addGap(key, humanizeKey(key), "rating", `Requirement record "${reqId}" has status "${body.status}" with no explicit value.`);
    } else {
      upsertReq({
        key,
        label: humanizeKey(key),
        category: "rating",
        direction: dir,
        value: body.value,
        unit,
        ...(tol ? { tolerance: tol } : {}),
        source: "requirement_record",
        sourceRef: rec.id,
        notes: [body.reason ? `${reqId}: ${body.reason}` : reqId],
      });
    }
  }

  for (const ref of requirementRefs) {
    if (matchedRefs.has(ref)) continue;
    upsertReq({
      key: ref,
      label: ref,
      category: "rating",
      direction: resolveDirectionFor(ref, "exact"),
      value: null,
      unit: null,
      source: "unstated",
      sourceRef: null,
      notes: [`Referenced project requirement "${ref}" has no stored requirement_state record in the model.`],
    });
    addGap(ref, ref, "rating", `Referenced requirement "${ref}" is not stored in the model; verify against project contract documents.`);
  }

  // Explicit requirements supplied by the caller (validated fail-closed).
  if (input.requirements !== undefined) {
    if (!isReadonlyArray(input.requirements)) throw new Error("requirements must be a list");
    for (let i = 0; i < input.requirements.length; i++) {
      const r = input.requirements[i];
      if (typeof r !== "object" || r === null || Array.isArray(r)) throw new Error(`requirements[${i}] must be an object`);
      const key = text(r.key);
      if (!key) throw new Error(`requirements[${i}].key must be a non-empty string`);
      if (proprietaryCanonicalKey(key)) {
        throw new Error(`requirements[${i}].key "${key}" is a proprietary identifier and cannot be placed in a brand-neutral specification`);
      }
      const direction = assertSpecDirection(r.direction, `requirements[${i}].direction`);
      const category = r.category !== undefined ? assertSpecCategory(r.category, `requirements[${i}].category`) : (direction === "connection" ? "connection" : "performance");
      const unit = r.unit !== undefined ? normalizeSpecUnit(r.unit, `requirements[${i}].unit`) : null;
      const tolerance = r.tolerance !== undefined ? validateSpecTolerance(r.tolerance, `requirements[${i}].tolerance`) : tolerances[key];

      if (direction === "min" || direction === "max" || direction === "tolerance") {
        if (typeof r.value !== "number" || !Number.isFinite(r.value)) {
          throw new Error(`requirements[${i}] (${key}) with direction "${direction}" requires a finite numeric value`);
        }
      }
      if (direction === "tolerance" && !tolerance) {
        throw new Error(`requirements[${i}] (${key}) with direction "tolerance" requires a tolerance ({ plusMinus, percent })`);
      }
      if (direction === "enum") {
        if (!isReadonlyArray(r.allowedValues) || r.allowedValues.length === 0) {
          throw new Error(`requirements[${i}] (${key}) with direction "enum" requires a non-empty allowedValues list`);
        }
      }
      if (direction === "connection") {
        if (typeof r.connection !== "object" || r.connection === null || Array.isArray(r.connection) || !text(r.connection.portId)) {
          throw new Error(`requirements[${i}] (${key}) with direction "connection" requires a connection profile with portId`);
        }
      }
      if (direction === "exact" && r.value === undefined) {
        throw new Error(`requirements[${i}] (${key}) with direction "exact" requires a value`);
      }

      const label = text(r.label) ?? humanizeKey(key);
      if (typeof r.value === "string" && containsProprietaryValue(r.value, forbiddenValues)) {
        throw new Error(`requirements[${i}] (${key}) value references a stripped proprietary identifier`);
      }

      // Explicit requirements override model-derived entries for the same key.
      reqMap.set(key, {
        key,
        label,
        category,
        direction,
        value: r.value ?? null,
        unit,
        ...(r.allowedValues ? { allowedValues: [...r.allowedValues] } : {}),
        ...(tolerance ? { tolerance } : {}),
        ...(r.connection ? { connection: r.connection } : {}),
        source: "explicit",
        sourceRef: null,
        notes: r.notes ? [r.notes] : [],
      });
      gapsMap.delete(key);
    }
  }

  // Expected fields check: flag any missing expected performance/rating field as unstated + gap.
  if (input.expectedFields !== undefined) {
    if (!isReadonlyArray(input.expectedFields)) throw new Error("expectedFields must be a list");
    for (let i = 0; i < input.expectedFields.length; i++) {
      const item = input.expectedFields[i];
      if (item === undefined || item === null) throw new Error(`expectedFields[${i}] needs a non-empty key`);
      const spec: SpecExpectedField = typeof item === "string" ? { key: item } : item;
      const key = text(spec?.key);
      if (!key) throw new Error(`expectedFields[${i}] needs a non-empty key`);
      const existing = reqMap.get(key);
      if (existing && existing.source !== "unstated") continue;
      const label = text(spec.label) ?? humanizeKey(key);
      const category = spec.category !== undefined ? assertSpecCategory(spec.category, `expectedFields[${i}].category`) : "performance";
      const direction = spec.direction !== undefined ? assertSpecDirection(spec.direction, `expectedFields[${i}].direction`) : resolveDirectionFor(key, "min");
      const unit = spec.unit !== undefined ? normalizeSpecUnit(spec.unit, `expectedFields[${i}].unit`) : null;
      if (!existing) {
        reqMap.set(key, {
          key,
          label,
          category,
          direction,
          value: null,
          unit,
          source: "unstated",
          sourceRef: null,
          notes: ["Expected specification field is not stated in the model or explicit inputs."],
        });
      }
      addGap(key, label, category, `Expected field "${key}" is unstated in the model.`);
    }
  }

  const requirements: BrandNeutralRequirement[] = [...reqMap.values()].map((e) => ({
    key: e.key,
    label: e.label,
    category: e.category,
    direction: e.direction,
    value: e.value,
    unit: e.unit,
    ...(e.allowedValues ? { allowedValues: e.allowedValues } : {}),
    ...(e.tolerance ? { tolerance: e.tolerance } : {}),
    ...(e.connection ? { connection: e.connection } : {}),
    source: e.source,
    sourceRef: e.sourceRef,
    notes: e.notes,
  }));

  const hasPerformanceOrRating = requirements.some((r) => (r.category === "performance" || r.category === "rating") && r.source !== "unstated");
  if (!hasPerformanceOrRating) {
    addGap(
      "performance_ratings",
      "Performance ratings",
      "performance",
      "No performance or rating parameters are stored on the selected elements/types; add explicit performance criteria before issuing for bid.",
    );
  }

  const classifications = [...classificationsMap.values()];
  const gaps = [...gapsMap.values()];

  // Build neutral title without leaking stripped proprietary identifiers.
  let title = text(input.title) ?? "";
  if (title && containsProprietaryValue(title, forbiddenValues)) {
    throw new Error("Brand-neutral specification title must not contain stripped proprietary identifiers");
  }
  if (!title) {
    const firstCode = classifications[0];
    const kindSummary = [...new Set(basisItems.map((b) => b.kind))].join(", ");
    title = firstCode
      ? `Brand-neutral specification draft (${firstCode.system} ${firstCode.code})`
      : `Brand-neutral specification draft (${kindSummary})`;
  }

  const neutralLines: string[] = [title];
  if (classifications.length > 0) {
    neutralLines.push(`Classifications: ${classifications.map((c) => `${c.system} ${c.code}`).join("; ")}`);
  }
  neutralLines.push("Requirements:");
  for (const req of requirements) neutralLines.push(formatRequirementLine(req));
  if (gaps.length > 0) {
    neutralLines.push("Unstated / Gaps:");
    for (const gap of gaps) neutralLines.push(`- ${gap.label} [${gap.key}]: ${gap.reason}`);
  }
  const neutralText = neutralLines.join("\n");

  const contentDigest = payloadDigest(
    canonicalBytes({
      format: "mutiny-brand-neutral-spec/v1",
      title,
      classifications,
      requirements,
      gaps,
    }),
  );

  const stated = requirements.filter((r) => r.source !== "unstated").length;
  const unstated = requirements.length - stated;
  const connectionsCount = requirements.filter((r) => r.direction === "connection").length;

  return {
    title,
    classifications,
    requirements,
    strippedFields,
    gaps,
    basisOfDesign: {
      elementIds,
      typeIds: [...new Set([...typeIds, ...ingestedTypeIds])],
      requirementRefs: [...includedRequirementRefs],
      items: basisItems,
      revision: input.revision !== undefined && Number.isFinite(input.revision) ? input.revision : null,
      contentDigest,
      notes: text(input.basisOfDesignNotes) ?? null,
    },
    neutralText,
    totals: {
      requirements: requirements.length,
      stated,
      unstated,
      connections: connectionsCount,
      strippedFields: strippedFields.length,
      gaps: gaps.length,
    },
    limits: [
      "Derived solely from model-stored parameters, geometry, ports, classifications and explicit inputs; never invents ratings, cut sheets or code requirements.",
      "Proprietary brand/vendor/model/catalog identifiers are stripped from the neutral specification and listed by field name in strippedFields.",
      "Reads only: never modifies the model or issues a contract specification automatically.",
    ],
  };
}
