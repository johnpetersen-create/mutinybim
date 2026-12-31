// SPDX-License-Identifier: Apache-2.0
import { isUnitCode, kindsOfUnit, unitAllowed, type UnitCode } from "@permitzip/bim-units";
import { metricStockSizeText } from "../display-units";
import { COMPONENT_METRICS, openComponentCatalog, type ComponentMetric, type PinnedComponentCatalog } from "../documents/component-catalog";
import { inUnit } from "../documents/component-units";
import { isReadonlyArray } from "../is-readonly-array";
import type { BimElement, ParamValue } from "../types";
import type { ComponentConditionsInput } from "./line-review";
import {
  assertSpecDirection,
  draftBrandNeutralSpec,
  normalizeSpecUnit,
  validateSpecTolerance,
  type BrandNeutralRequirement,
  type BrandNeutralSpecDraft,
  type BrandNeutralSpecDraftInput,
  type SpecRequirementDirection,
} from "./spec-draft";
import { text } from "./selection";

/**
 * Substitution equivalence check (#2346): compare a proposed substitute
 * against a brand-neutral specification draft (or directly against selected
 * model elements/types), using strict directional comparison and physical
 * unit conversion (`inUnit`).
 *
 * - **Strict directional semantics**: `min`, `max`, `exact`, `tolerance`,
 *   `enum`, and `connection`.
 * - **Honest classification**: each requirement evaluates to `meets`,
 *   `exceeds`, `shortfall`, `incompatible`, or `unverified`. Missing values,
 *   unstated spec requirements, incompatible units, or ratings outside a
 *   catalog's tested extent are always `unverified` (never guessed as
 *   equivalent).
 * - **Human-reviewed divergence draft**: produces a ready-to-inspect
 *   `divergenceDraft` summary that a person may optionally record as a
 *   divergence after review. Never auto-approves or mutates the model.
 *
 * Reads only.
 */

type Elements = Readonly<Record<string, BimElement>>;

export type SubstitutionItemStatus = "meets" | "exceeds" | "shortfall" | "incompatible" | "unverified";
export type SubstitutionOverallStatus = "equivalent" | "shortfalls" | "unverified" | "incompatible";

export interface ProposedQuantityValue {
  readonly value: number;
  readonly unit?: string;
}

export type ProposedScalarOrQuantity = ParamValue | ProposedQuantityValue;

export interface ProposedConnectionInput {
  readonly portId?: string;
  readonly label?: string;
  readonly domain?: string;
  readonly systemKind?: string;
  readonly shape?: "rect" | "round" | "none";
  readonly widthMm?: number;
  readonly heightMm?: number;
  readonly diameterMm?: number;
  readonly width?: ProposedQuantityValue;
  readonly height?: ProposedQuantityValue;
  readonly diameter?: ProposedQuantityValue;
  readonly flow?: number | ProposedQuantityValue;
  readonly flowDirection?: "in" | "out" | "bidirectional";
  readonly role?: "source" | "load" | "passthrough";
  readonly endType?: string;
  readonly poles?: number;
  readonly continuous?: boolean;
  readonly loadClass?: string;
  readonly attributes?: Readonly<Record<string, ProposedScalarOrQuantity>>;
}

export interface ProposedSubstituteInput {
  readonly label: string;
  readonly submittalId?: string;
  readonly itemId?: string;
  readonly values?: Readonly<Record<string, ProposedScalarOrQuantity>>;
  readonly connections?: readonly ProposedConnectionInput[];
  readonly catalog?: PinnedComponentCatalog;
  readonly variantId?: string;
  readonly condition?: ComponentConditionsInput;
  readonly notes?: string;
}

export interface SubstitutionCheckInput extends Omit<BrandNeutralSpecDraftInput, "title"> {
  readonly specDraft?: BrandNeutralSpecDraft;
  readonly title?: string;
  readonly proposed: ProposedSubstituteInput;
}

export interface SubstitutionEvaluationItem {
  readonly key: string;
  readonly label: string;
  readonly category: BrandNeutralRequirement["category"];
  readonly direction: SpecRequirementDirection;
  readonly status: SubstitutionItemStatus;
  readonly required: string;
  readonly proposed: string | null;
  readonly unit: string | null;
  readonly delta: number | null;
  readonly words: string;
}

export interface SubstitutionDivergenceException {
  readonly key: string;
  readonly label: string;
  readonly status: Exclude<SubstitutionItemStatus, "meets" | "exceeds">;
  readonly words: string;
}

export interface SubstitutionDivergenceDraft {
  readonly requiresHumanApproval: true;
  readonly overallStatus: SubstitutionOverallStatus;
  readonly designBasis: {
    readonly elementIds: readonly string[];
    readonly typeIds: readonly string[];
    readonly requirementRefs: readonly string[];
    readonly specContentDigest: string;
  };
  readonly approvedProduct: {
    readonly label: string;
    readonly submittalId?: string;
    readonly itemId?: string;
  };
  readonly notes: string;
  readonly exceptions: readonly SubstitutionDivergenceException[];
  /** Ready-to-review input compatible with `documents.recordDivergence` when `elementIds` or `requirementRefs` are present; null otherwise. */
  readonly recordDivergenceSpec: {
    readonly elementIds?: readonly string[];
    readonly requirementRefs?: readonly string[];
    readonly approvedProduct: {
      readonly label: string;
      readonly submittalId?: string;
      readonly itemId?: string;
    };
    readonly notes: string;
  } | null;
}

export interface SubstitutionCheckResult {
  readonly overallStatus: SubstitutionOverallStatus;
  readonly proposedLabel: string;
  readonly specTitle: string;
  readonly specContentDigest: string;
  readonly items: readonly SubstitutionEvaluationItem[];
  readonly totals: {
    readonly evaluated: number;
    readonly meets: number;
    readonly exceeds: number;
    readonly shortfall: number;
    readonly incompatible: number;
    readonly unverified: number;
  };
  readonly divergenceDraft: SubstitutionDivergenceDraft;
  readonly specDraft: BrandNeutralSpecDraft;
  readonly limits: readonly string[];
}

const EPS = 1e-9;

function isQuantityObject(v: unknown): v is ProposedQuantityValue {
  return typeof v === "object" && v !== null && !Array.isArray(v) && "value" in v;
}

function convertToUnit(value: number, fromUnit: string | undefined, targetUnit: string | null): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly reason: string } {
  if (!Number.isFinite(value)) return { ok: false, reason: "Proposed value is not a finite number" };
  if (targetUnit === null) {
    if (fromUnit !== undefined && fromUnit !== "1") {
      return { ok: false, reason: `Proposed unit "${fromUnit}" cannot be verified against a unitless requirement` };
    }
    return { ok: true, value };
  }
  if (!isUnitCode(targetUnit)) {
    throw new Error(`Specification requirement has invalid unit code "${targetUnit}"`);
  }
  if (fromUnit === undefined) {
    // Omitting the unit when the specification requires an explicit physical unit is unverified (never guess).
    return { ok: false, reason: `Proposed value omits unit (required ${targetUnit})` };
  }
  const trimmed = fromUnit.trim();
  if (trimmed === targetUnit) return { ok: true, value };
  if (!isUnitCode(trimmed)) {
    return { ok: false, reason: `Proposed unit "${trimmed}" is not a recognized unit code (required ${targetUnit})` };
  }
  const sharedKind = kindsOfUnit(trimmed).find((k) => unitAllowed(k, targetUnit));
  if (!sharedKind) {
    return { ok: false, reason: `Proposed unit "${trimmed}" is incompatible with required unit "${targetUnit}"` };
  }
  try {
    const converted = inUnit(value, trimmed, sharedKind, targetUnit as UnitCode);
    return { ok: true, value: converted };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : `Unit conversion failed from ${trimmed} to ${targetUnit}` };
  }
}

function roundDelta(n: number): number {
  const r = Math.round(n * 1e9) / 1e9;
  return Math.abs(r) <= EPS ? 0 : r + 0;
}

function formatRequired(req: BrandNeutralRequirement): string {
  if (req.source === "unstated") return "unstated";
  if (req.direction === "connection" && req.connection) {
    const c = req.connection;
    const parts = [`${c.domain}/${c.systemKind}`, c.shape];
    if (c.diameterMm !== undefined) parts.push(`${metricStockSizeText(c.diameterMm)} dia`);
    if (c.widthMm !== undefined && c.heightMm !== undefined) parts.push(`${metricStockSizeText(c.widthMm)}x${metricStockSizeText(c.heightMm)}`);
    if (c.poles !== undefined) parts.push(`${c.poles}P`);
    if (c.attributes) {
      for (const [k, v] of Object.entries(c.attributes).sort(([a], [b]) => a.localeCompare(b))) {
        parts.push(`${k}=${String(v)}`);
      }
    }
    return parts.join(", ");
  }
  const u = req.unit ? ` ${req.unit}` : "";
  if (req.direction === "enum" && req.allowedValues) {
    return `one of [${req.allowedValues.map(String).join(", ")}]`;
  }
  if (req.direction === "tolerance" && req.tolerance) {
    const t: string[] = [];
    if (req.tolerance.plusMinus !== undefined) t.push(`±${req.tolerance.plusMinus}${u}`);
    if (req.tolerance.percent !== undefined) t.push(`±${req.tolerance.percent}%`);
    return `${String(req.value)}${u} (${t.join(", ")})`;
  }
  const prefix = req.direction === "min" ? ">= " : req.direction === "max" ? "<= " : "";
  return `${prefix}${String(req.value)}${u}`;
}

function formatProposedScalar(raw: ProposedScalarOrQuantity): string {
  if (isQuantityObject(raw)) {
    return raw.unit ? `${raw.value} ${raw.unit}` : String(raw.value);
  }
  return String(raw);
}

function validateSpecDraftShape(draft: BrandNeutralSpecDraft): void {
  if (typeof draft !== "object" || draft === null || Array.isArray(draft)) {
    throw new Error("specDraft must be a BrandNeutralSpecDraft object");
  }
  if (!isReadonlyArray(draft.requirements)) {
    throw new Error("specDraft.requirements must be a list");
  }
  for (let i = 0; i < draft.requirements.length; i++) {
    const r = draft.requirements[i];
    if (!r || typeof r !== "object") throw new Error(`specDraft.requirements[${i}] must be an object`);
    assertSpecDirection(r.direction, `specDraft.requirements[${i}].direction`);
    if (r.unit !== null && r.unit !== undefined) {
      normalizeSpecUnit(r.unit, `specDraft.requirements[${i}].unit`);
    }
    if (r.direction === "tolerance" && r.source !== "unstated") {
      validateSpecTolerance(r.tolerance, `specDraft.requirements[${i}].tolerance`);
    }
  }
}

function extractLengthMm(mmVal: number | undefined, qtyVal: ProposedQuantityValue | undefined): { readonly ok: true; readonly value: number | undefined } | { readonly ok: false; readonly reason: string } {
  if (mmVal !== undefined) {
    if (typeof mmVal !== "number" || !Number.isFinite(mmVal)) return { ok: false, reason: "Proposed dimension is not finite" };
    return { ok: true, value: mmVal };
  }
  if (qtyVal !== undefined) {
    const conv = convertToUnit(qtyVal.value, qtyVal.unit, "mm");
    if (!conv.ok) return conv;
    return { ok: true, value: conv.value };
  }
  return { ok: true, value: undefined };
}

function evaluateConnection(req: BrandNeutralRequirement, proposedConnections: readonly ProposedConnectionInput[]): SubstitutionEvaluationItem {
  const required = formatRequired(req);
  const target = req.connection;
  if (!target) {
    return {
      key: req.key,
      label: req.label,
      category: req.category,
      direction: req.direction,
      status: "unverified",
      required,
      proposed: null,
      unit: null,
      delta: null,
      words: "Specification connection profile is unstated",
    };
  }
  const match = proposedConnections.find((c) => c.portId === target.portId || (c.label !== undefined && c.label === target.label));
  if (!match) {
    return {
      key: req.key,
      label: req.label,
      category: req.category,
      direction: req.direction,
      status: "unverified",
      required,
      proposed: null,
      unit: null,
      delta: null,
      words: `Proposed substitute omits connection "${target.portId}"`,
    };
  }

  const incompatibleReasons: string[] = [];
  const shortfallReasons: string[] = [];
  const unverifiedReasons: string[] = [];
  const summaryParts: string[] = [];

  const checkExactField = (name: string, expected: ParamValue | undefined, actual: ParamValue | undefined) => {
    if (expected === undefined) return;
    if (actual === undefined) {
      unverifiedReasons.push(`omits ${name} (needs ${String(expected)})`);
      return;
    }
    summaryParts.push(`${name}=${String(actual)}`);
    if (actual !== expected) {
      incompatibleReasons.push(`${name} is ${String(actual)}, requires ${String(expected)}`);
    }
  };

  checkExactField("domain", target.domain, match.domain);
  checkExactField("systemKind", target.systemKind, match.systemKind);
  checkExactField("shape", target.shape, match.shape);
  checkExactField("flowDirection", target.flowDirection, match.flowDirection);
  checkExactField("role", target.role, match.role);
  checkExactField("endType", target.endType, match.endType);
  checkExactField("poles", target.poles, match.poles);
  checkExactField("continuous", target.continuous, match.continuous);
  checkExactField("loadClass", target.loadClass, match.loadClass);

  const checkDim = (name: string, expectedMm: number | undefined, actualMm: number | undefined, actualQty: ProposedQuantityValue | undefined) => {
    if (expectedMm === undefined) return;
    const res = extractLengthMm(actualMm, actualQty);
    if (!res.ok) {
      unverifiedReasons.push(`${name}: ${res.reason}`);
      return;
    }
    if (res.value === undefined) {
      unverifiedReasons.push(`omits ${name} (needs ${metricStockSizeText(expectedMm)})`);
      return;
    }
    summaryParts.push(`${name}=${metricStockSizeText(res.value)}`);
    if (Math.abs(res.value - expectedMm) > 1e-6) {
      incompatibleReasons.push(`${name} is ${metricStockSizeText(res.value)}, requires ${metricStockSizeText(expectedMm)}`);
    }
  };

  checkDim("width", target.widthMm, match.widthMm, match.width);
  checkDim("height", target.heightMm, match.heightMm, match.height);
  checkDim("diameter", target.diameterMm, match.diameterMm, match.diameter);

  if (target.flow !== undefined) {
    if (match.flow === undefined) {
      unverifiedReasons.push(`omits flow (needs ${target.flow})`);
    } else if (typeof match.flow === "number") {
      summaryParts.push(`flow=${match.flow}`);
      if (match.flow < target.flow - EPS) shortfallReasons.push(`flow ${match.flow} is below required ${target.flow}`);
    } else {
      summaryParts.push(`flow=${match.flow.value}${match.flow.unit ? ` ${match.flow.unit}` : ""}`);
      if (match.flow.unit) {
        unverifiedReasons.push(`flow unit "${match.flow.unit}" cannot be verified against dimensionless port flow`);
      } else if (match.flow.value < target.flow - EPS) {
        shortfallReasons.push(`flow ${match.flow.value} is below required ${target.flow}`);
      }
    }
  }

  if (target.attributes) {
    for (const [attrKey, expectedVal] of Object.entries(target.attributes).sort(([a], [b]) => a.localeCompare(b))) {
      const actualRaw = match.attributes?.[attrKey];
      if (actualRaw === undefined) {
        unverifiedReasons.push(`omits ${attrKey} (needs ${String(expectedVal)})`);
        continue;
      }
      const actualVal = isQuantityObject(actualRaw) ? actualRaw.value : actualRaw;
      summaryParts.push(`${attrKey}=${formatProposedScalar(actualRaw)}`);
      if (typeof expectedVal === "number" && typeof actualVal === "number") {
        if (Math.abs(actualVal - expectedVal) > 1e-6) {
          incompatibleReasons.push(`${attrKey} is ${actualVal}, requires ${expectedVal}`);
        }
      } else if (actualVal !== expectedVal) {
        incompatibleReasons.push(`${attrKey} is ${String(actualVal)}, requires ${String(expectedVal)}`);
      }
    }
  }

  const proposedText = summaryParts.length > 0 ? summaryParts.join(", ") : match.portId ?? match.label ?? "supplied";
  if (incompatibleReasons.length > 0) {
    return {
      key: req.key,
      label: req.label,
      category: req.category,
      direction: req.direction,
      status: "incompatible",
      required,
      proposed: proposedText,
      unit: null,
      delta: null,
      words: `Connection "${target.portId}" incompatible: ${incompatibleReasons.join("; ")}`,
    };
  }
  if (shortfallReasons.length > 0) {
    return {
      key: req.key,
      label: req.label,
      category: req.category,
      direction: req.direction,
      status: "shortfall",
      required,
      proposed: proposedText,
      unit: null,
      delta: null,
      words: `Connection "${target.portId}" shortfall: ${shortfallReasons.join("; ")}`,
    };
  }
  if (unverifiedReasons.length > 0) {
    return {
      key: req.key,
      label: req.label,
      category: req.category,
      direction: req.direction,
      status: "unverified",
      required,
      proposed: proposedText,
      unit: null,
      delta: null,
      words: `Connection "${target.portId}" unverified: ${unverifiedReasons.join("; ")}`,
    };
  }
  return {
    key: req.key,
    label: req.label,
    category: req.category,
    direction: req.direction,
    status: "meets",
    required,
    proposed: proposedText,
    unit: null,
    delta: 0,
    words: `Connection "${target.portId}" matches required profile`,
  };
}

function evaluateFromCatalog(
  req: BrandNeutralRequirement,
  catalog: ReturnType<typeof openComponentCatalog>,
  variantId: string,
  condition: ComponentConditionsInput,
): SubstitutionEvaluationItem | null {
  if (!Object.hasOwn(COMPONENT_METRICS, req.key)) return null;
  const metric = req.key as ComponentMetric;
  const required = formatRequired(req);
  if (!catalog.hasVariant(variantId)) {
    return {
      key: req.key,
      label: req.label,
      category: req.category,
      direction: req.direction,
      status: "unverified",
      required,
      proposed: null,
      unit: req.unit,
      delta: null,
      words: `Variant "${variantId}" is not in the pinned component catalog`,
    };
  }
  const review = catalog.review({ variantId, metrics: [metric], conditions: condition, purpose: "design_comparison" });
  const field = review.fields[0];
  if (!field || field.status !== "comparable" || !field.range) {
    const why = field?.status ?? "missing";
    return {
      key: req.key,
      label: req.label,
      category: req.category,
      direction: req.direction,
      status: "unverified",
      required,
      proposed: null,
      unit: req.unit,
      delta: null,
      words: `Catalog gives no comparable ${metric} rating for ${variantId} at the design condition (${why})`,
    };
  }
  // Use conservative bound just like submittalLineReview: minimum for min, maximum for max.
  const bound =
    req.direction === "min"
      ? field.range.minimum
      : req.direction === "max"
        ? field.range.maximum
        : (field.range.typical ?? field.range.minimum ?? field.range.maximum);
  if (bound === null) {
    return {
      key: req.key,
      label: req.label,
      category: req.category,
      direction: req.direction,
      status: "unverified",
      required,
      proposed: null,
      unit: req.unit,
      delta: null,
      words: `Catalog omits required conservative bound for ${metric} on ${variantId}`,
    };
  }
  return evaluateScalarRequirement(req, { value: bound, unit: field.range.unit });
}

function evaluateScalarRequirement(req: BrandNeutralRequirement, raw: ProposedScalarOrQuantity | undefined): SubstitutionEvaluationItem {
  const required = formatRequired(req);

  if (req.source === "unstated" || (req.value === null && req.direction !== "enum")) {
    return {
      key: req.key,
      label: req.label,
      category: req.category,
      direction: req.direction,
      status: "unverified",
      required,
      proposed: raw !== undefined ? formatProposedScalar(raw) : null,
      unit: req.unit,
      delta: null,
      words: `Specification requirement "${req.label}" is unstated; cannot verify equivalence`,
    };
  }

  if (raw === undefined) {
    return {
      key: req.key,
      label: req.label,
      category: req.category,
      direction: req.direction,
      status: "unverified",
      required,
      proposed: null,
      unit: req.unit,
      delta: null,
      words: `Proposed substitute omits "${req.label}"`,
    };
  }

  const proposedText = formatProposedScalar(raw);

  // Enum direction.
  if (req.direction === "enum") {
    const allowed = req.allowedValues ?? [];
    const candidate = isQuantityObject(raw) ? raw.value : raw;
    const normalizedCandidate = typeof candidate === "string" ? candidate.trim() : candidate;
    const ok = allowed.some((a) => (typeof a === "string" ? a.trim() : a) === normalizedCandidate);
    return {
      key: req.key,
      label: req.label,
      category: req.category,
      direction: req.direction,
      status: ok ? "meets" : "incompatible",
      required,
      proposed: proposedText,
      unit: null,
      delta: null,
      words: ok ? `${req.label} "${String(normalizedCandidate)}" is in allowed values` : `${req.label} "${String(normalizedCandidate)}" is not in allowed values [${allowed.map(String).join(", ")}]`,
    };
  }

  // Non-numeric exact comparison (string or boolean).
  if (typeof req.value !== "number") {
    if (isQuantityObject(raw)) {
      return {
        key: req.key,
        label: req.label,
        category: req.category,
        direction: req.direction,
        status: "incompatible",
        required,
        proposed: proposedText,
        unit: null,
        delta: null,
        words: `${req.label} expects ${typeof req.value} "${String(req.value)}", got numeric quantity ${proposedText}`,
      };
    }
    const eq = typeof req.value === "string" && typeof raw === "string" ? req.value.trim() === raw.trim() : req.value === raw;
    return {
      key: req.key,
      label: req.label,
      category: req.category,
      direction: req.direction,
      status: eq ? "meets" : "incompatible",
      required,
      proposed: proposedText,
      unit: null,
      delta: null,
      words: eq ? `${req.label} matches "${String(req.value)}"` : `${req.label} is "${String(raw)}", requires "${String(req.value)}"`,
    };
  }

  // Numeric comparison (min, max, exact, tolerance).
  const numericRaw = isQuantityObject(raw) ? raw.value : typeof raw === "number" ? raw : null;
  if (numericRaw === null || typeof numericRaw !== "number" || !Number.isFinite(numericRaw)) {
    return {
      key: req.key,
      label: req.label,
      category: req.category,
      direction: req.direction,
      status: "incompatible",
      required,
      proposed: proposedText,
      unit: req.unit,
      delta: null,
      words: `${req.label} requires a numeric value, got ${proposedText}`,
    };
  }

  const fromUnit = isQuantityObject(raw) ? raw.unit : undefined;
  const converted = convertToUnit(numericRaw, fromUnit, req.unit);
  if (!converted.ok) {
    return {
      key: req.key,
      label: req.label,
      category: req.category,
      direction: req.direction,
      status: "unverified",
      required,
      proposed: proposedText,
      unit: req.unit,
      delta: null,
      words: `${req.label}: ${converted.reason}`,
    };
  }

  const p = converted.value;
  const r = req.value;
  const delta = roundDelta(p - r);
  const u = req.unit ? ` ${req.unit}` : "";

  if (req.direction === "min") {
    if (p < r - EPS) {
      return {
        key: req.key,
        label: req.label,
        category: req.category,
        direction: req.direction,
        status: "shortfall",
        required,
        proposed: proposedText,
        unit: req.unit,
        delta,
        words: `${req.label} is ${p}${u}, below minimum ${r}${u} (shortfall ${roundDelta(r - p)}${u})`,
      };
    }
    if (p > r + EPS) {
      return {
        key: req.key,
        label: req.label,
        category: req.category,
        direction: req.direction,
        status: "exceeds",
        required,
        proposed: proposedText,
        unit: req.unit,
        delta,
        words: `${req.label} is ${p}${u}, exceeds minimum ${r}${u} (+${delta}${u})`,
      };
    }
    return {
      key: req.key,
      label: req.label,
      category: req.category,
      direction: req.direction,
      status: "meets",
      required,
      proposed: proposedText,
      unit: req.unit,
      delta: 0,
      words: `${req.label} is ${p}${u}, meets minimum ${r}${u}`,
    };
  }

  if (req.direction === "max") {
    if (p > r + EPS) {
      return {
        key: req.key,
        label: req.label,
        category: req.category,
        direction: req.direction,
        status: "shortfall",
        required,
        proposed: proposedText,
        unit: req.unit,
        delta,
        words: `${req.label} is ${p}${u}, exceeds maximum ${r}${u} (+${delta}${u})`,
      };
    }
    if (p < r - EPS) {
      return {
        key: req.key,
        label: req.label,
        category: req.category,
        direction: req.direction,
        status: "exceeds",
        required,
        proposed: proposedText,
        unit: req.unit,
        delta,
        words: `${req.label} is ${p}${u}, better than maximum ${r}${u} (${delta}${u})`,
      };
    }
    return {
      key: req.key,
      label: req.label,
      category: req.category,
      direction: req.direction,
      status: "meets",
      required,
      proposed: proposedText,
      unit: req.unit,
      delta: 0,
      words: `${req.label} is ${p}${u}, meets maximum ${r}${u}`,
    };
  }

  if (req.direction === "tolerance") {
    const tol = validateSpecTolerance(req.tolerance, `requirement ${req.key} tolerance`);
    const bounds: number[] = [];
    if (tol.plusMinus !== undefined) bounds.push(tol.plusMinus);
    if (tol.percent !== undefined) bounds.push(Math.abs(r) * (tol.percent / 100));
    const allowedDelta = Math.min(...bounds);
    const diff = Math.abs(p - r);
    if (diff <= allowedDelta + EPS) {
      return {
        key: req.key,
        label: req.label,
        category: req.category,
        direction: req.direction,
        status: "meets",
        required,
        proposed: proposedText,
        unit: req.unit,
        delta,
        words: `${req.label} is ${p}${u}, within tolerance of ${r}${u} (±${roundDelta(allowedDelta)}${u})`,
      };
    }
    return {
      key: req.key,
      label: req.label,
      category: req.category,
      direction: req.direction,
      status: "shortfall",
      required,
      proposed: proposedText,
      unit: req.unit,
      delta,
      words: `${req.label} is ${p}${u}, outside tolerance of ${r}${u} (±${roundDelta(allowedDelta)}${u})`,
    };
  }

  // Exact numeric match.
  if (Math.abs(p - r) <= EPS) {
    return {
      key: req.key,
      label: req.label,
      category: req.category,
      direction: req.direction,
      status: "meets",
      required,
      proposed: proposedText,
      unit: req.unit,
      delta: 0,
      words: `${req.label} is ${p}${u}, matches required ${r}${u}`,
    };
  }
  return {
    key: req.key,
    label: req.label,
    category: req.category,
    direction: req.direction,
    status: "incompatible",
    required,
    proposed: proposedText,
    unit: req.unit,
    delta,
    words: `${req.label} is ${p}${u}, does not match required exact value ${r}${u}`,
  };
}

/**
 * Evaluate a proposed substitute against a brand-neutral specification draft
 * (or directly against selected model elements/types). Strictly read-only:
 * never approves a substitution or mutates the model.
 */
export function checkSubstitution(elements: Elements, input: SubstitutionCheckInput): SubstitutionCheckResult {
  if (typeof input.proposed !== "object" || input.proposed === null || Array.isArray(input.proposed)) {
    throw new Error("proposed must be an object describing the proposed substitute");
  }
  const proposedLabel = text(input.proposed.label);
  if (!proposedLabel) {
    throw new Error("proposed.label must be a non-empty string");
  }

  const hasSelection = (input.elementIds?.length ?? 0) > 0 || (input.typeIds?.length ?? 0) > 0;
  if (!input.specDraft && !hasSelection) {
    throw new Error("Give either specDraft or at least one elementId/typeId to check substitution equivalence");
  }

  const specDraft = input.specDraft
    ? (validateSpecDraftShape(input.specDraft), input.specDraft)
    : draftBrandNeutralSpec(elements, {
        elementIds: input.elementIds,
        typeIds: input.typeIds,
        title: input.title,
        requirements: input.requirements,
        expectedFields: input.expectedFields,
        directions: input.directions,
        tolerances: input.tolerances,
        requirementRefs: input.requirementRefs,
        basisOfDesignNotes: input.basisOfDesignNotes,
        revision: input.revision,
      });

  const proposedValues = input.proposed.values ?? {};
  const proposedConnections = input.proposed.connections ?? [];
  const catalog = input.proposed.catalog ? openComponentCatalog(input.proposed.catalog) : null;

  const items: SubstitutionEvaluationItem[] = specDraft.requirements.map((req) => {
    if (req.direction === "connection") {
      return evaluateConnection(req, proposedConnections);
    }
    if (Object.hasOwn(proposedValues, req.key)) {
      return evaluateScalarRequirement(req, proposedValues[req.key]);
    }
    if (catalog && input.proposed.variantId && input.proposed.condition) {
      const fromCat = evaluateFromCatalog(req, catalog, input.proposed.variantId, input.proposed.condition);
      if (fromCat) return fromCat;
    }
    return evaluateScalarRequirement(req, undefined);
  });

  const count = (status: SubstitutionItemStatus) => items.filter((i) => i.status === status).length;
  const totals = {
    evaluated: items.length,
    meets: count("meets"),
    exceeds: count("exceeds"),
    shortfall: count("shortfall"),
    incompatible: count("incompatible"),
    unverified: count("unverified"),
  };

  let overallStatus: SubstitutionOverallStatus;
  if (totals.incompatible > 0) overallStatus = "incompatible";
  else if (totals.shortfall > 0) overallStatus = "shortfalls";
  else if (totals.unverified > 0 || totals.evaluated === 0) overallStatus = "unverified";
  else overallStatus = "equivalent";

  const exceptions: SubstitutionDivergenceException[] = items
    .filter((i): i is SubstitutionEvaluationItem & { status: Exclude<SubstitutionItemStatus, "meets" | "exceeds"> } =>
      i.status === "shortfall" || i.status === "incompatible" || i.status === "unverified",
    )
    .map((i) => ({ key: i.key, label: i.label, status: i.status, words: i.words }));

  const noteLines: string[] = [
    `Substitution equivalence review for "${proposedLabel}" against "${specDraft.title}" (status: ${overallStatus}, spec digest: ${specDraft.basisOfDesign.contentDigest}).`,
  ];
  if (exceptions.length > 0) {
    noteLines.push(`Exceptions (${exceptions.length}): ${exceptions.map((e) => `[${e.status}] ${e.words}`).join("; ")}`);
  } else {
    const exceedsList = items.filter((i) => i.status === "exceeds");
    noteLines.push(
      exceedsList.length > 0
        ? `All ${totals.evaluated} requirements satisfied (${exceedsList.length} exceed minimum/maximum targets).`
        : `All ${totals.evaluated} requirements met.`,
    );
  }
  if (text(input.proposed.notes)) {
    noteLines.push(`Submitter note: ${input.proposed.notes?.trim()}`);
  }
  const divergenceNotes = noteLines.join(" ").slice(0, 2000);

  const approvedProduct = {
    label: proposedLabel,
    ...(text(input.proposed.submittalId) ? { submittalId: input.proposed.submittalId?.trim() } : {}),
    ...(text(input.proposed.itemId) ? { itemId: input.proposed.itemId?.trim() } : {}),
  };

  const canBuildRecordSpec =
    specDraft.basisOfDesign.elementIds.length > 0 || specDraft.basisOfDesign.requirementRefs.length > 0;

  const divergenceDraft: SubstitutionDivergenceDraft = {
    requiresHumanApproval: true,
    overallStatus,
    designBasis: {
      elementIds: specDraft.basisOfDesign.elementIds,
      typeIds: specDraft.basisOfDesign.typeIds,
      requirementRefs: specDraft.basisOfDesign.requirementRefs,
      specContentDigest: specDraft.basisOfDesign.contentDigest,
    },
    approvedProduct,
    notes: divergenceNotes,
    exceptions,
    recordDivergenceSpec: canBuildRecordSpec
      ? {
          ...(specDraft.basisOfDesign.elementIds.length > 0 ? { elementIds: specDraft.basisOfDesign.elementIds } : {}),
          ...(specDraft.basisOfDesign.requirementRefs.length > 0 ? { requirementRefs: specDraft.basisOfDesign.requirementRefs } : {}),
          approvedProduct,
          notes: divergenceNotes,
        }
      : null,
  };

  return {
    overallStatus,
    proposedLabel,
    specTitle: specDraft.title,
    specContentDigest: specDraft.basisOfDesign.contentDigest,
    items,
    totals,
    divergenceDraft,
    specDraft,
    limits: [
      "Comparison uses only stated specification requirements and proposed substitute values or pinned catalog ratings; missing values, unstated requirements and incompatible units always read unverified.",
      "divergenceDraft is a read-only summary for human review; this check never approves a substitution or modifies the model.",
    ],
  };
}
