// SPDX-License-Identifier: Apache-2.0
import { fromSI, isUnitCode, kindsOfUnit, toSI, type UnitCode } from "@permitzip/bim-units";
import { z } from "zod";
import type { ValueBasis } from "../basis/types";

/**
 * Reusable starter rule tables (`starter_rule_table`): a firm's reviewed table
 * of starting parameter values, each carrying a required plain-language source,
 * a basis classification, and optional numeric bounds.
 *
 * Pure and domain-neutral: validates table structure, merges optional caller
 * overrides against entry types and bounds, converts recognized unit codes when
 * a target unit system is requested, and produces deterministic provenance rows
 * plus `ValueBasis` records ready to attach to staged elements.
 */

export const STARTER_RULE_TABLE_ITEM_TYPE = "starter_rule_table";
export const STARTER_RULE_TABLE_MAX_ENTRIES = 200;

export const STARTER_RULE_ENTRY_BASES = [
  "assumed",
  "rule_of_thumb",
  "code_minimum",
  "firm_standard",
  "owner_brief",
] as const;

export type StarterRuleEntryBasis = (typeof STARTER_RULE_ENTRY_BASES)[number];
export type StarterRuleUnitSystem = "imperial" | "metric";
export type StarterRuleScalar = number | string | boolean;

/** Entry parameter key: letters, digits, dot, dash, colon, or underscore. */
export const STARTER_RULE_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;

const trimmedText = (max: number) => z.string().trim().min(1).max(max);
const scalarSchema = z.union([z.number().finite(), trimmedText(400), z.boolean()]);

export const starterRuleEntrySchema = z
  .object({
    key: z.string().regex(STARTER_RULE_KEY_PATTERN, "a parameter key such as module.width or span_ratio"),
    label: trimmedText(160),
    value: scalarSchema,
    unit: trimmedText(40).optional(),
    basis: z.enum(STARTER_RULE_ENTRY_BASES),
    source: trimmedText(400),
    rationale: trimmedText(1000).optional(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    reviewRequired: z.boolean().optional(),
  })
  .strict();

export type StarterRuleEntry = z.infer<typeof starterRuleEntrySchema>;

export const starterRuleTableSchema = z
  .object({
    id: trimmedText(200),
    key: trimmedText(200),
    revision: z.number().int().positive(),
    contentHash: trimmedText(128).optional(),
    name: trimmedText(160),
    description: z.string().max(2000).optional(),
    /** Generic template identifier this rule table serves (for example `module_grid` or `starter_a`). */
    templateKey: trimmedText(120),
    category: trimmedText(80).optional(),
    unitSystem: z.enum(["imperial", "metric"]).optional(),
    edition: trimmedText(80).optional(),
    tags: z.array(trimmedText(60)).max(20).optional(),
    entries: z.array(starterRuleEntrySchema).min(1).max(STARTER_RULE_TABLE_MAX_ENTRIES),
  })
  .strict();

export type StarterRuleTable = z.infer<typeof starterRuleTableSchema>;

/** Caller-supplied override for one rule entry during resolution. */
export interface StarterRuleOverride {
  readonly value: StarterRuleScalar;
  readonly unit?: string;
  readonly basis?: StarterRuleEntryBasis;
  readonly source?: string;
  readonly note?: string;
}

export interface ResolveStarterRuleTableOptions {
  readonly overrides?: Readonly<Record<string, StarterRuleOverride>>;
  readonly targetUnitSystem?: StarterRuleUnitSystem;
}

export interface ResolvedStarterRuleEntry {
  readonly key: string;
  readonly label: string;
  readonly value: StarterRuleScalar;
  readonly unit?: string;
  readonly basis: StarterRuleEntryBasis;
  readonly source: string;
  readonly rationale?: string;
  readonly min?: number;
  readonly max?: number;
  readonly reviewRequired: boolean;
  readonly origin: "firm_table" | "caller_override";
  readonly tableValue: StarterRuleScalar;
  readonly tableUnit?: string;
  readonly tableBasis: StarterRuleEntryBasis;
  readonly tableSource: string;
  readonly note?: string;
  readonly valueBasis: ValueBasis;
}

export interface StarterRuleProvenanceRow {
  readonly key: string;
  readonly label: string;
  readonly value: StarterRuleScalar;
  readonly unit?: string;
  readonly origin: "firm_table" | "caller_override";
  readonly basis: StarterRuleEntryBasis;
  readonly source: string;
  readonly reviewRequired: boolean;
  readonly overridden: boolean;
  readonly note?: string;
}

export interface StarterRuleTableHeader {
  readonly id: string;
  readonly key: string;
  readonly revision: number;
  readonly contentHash?: string;
  readonly name: string;
  readonly templateKey: string;
  readonly category?: string;
  readonly unitSystem?: StarterRuleUnitSystem;
  readonly edition?: string;
}

export interface StarterRuleTableResolution {
  readonly table: StarterRuleTableHeader;
  readonly values: Readonly<Record<string, StarterRuleScalar>>;
  readonly entries: readonly ResolvedStarterRuleEntry[];
  readonly provenance: readonly StarterRuleProvenanceRow[];
  readonly overridesApplied: readonly string[];
  readonly unverifiedKeys: readonly string[];
  readonly basisByKey: Readonly<Record<string, ValueBasis>>;
  readonly summary: string;
}

const TARGET_UNIT_BY_SYSTEM: Readonly<Record<StarterRuleUnitSystem, Readonly<Record<string, UnitCode>>>> = {
  metric: {
    ft: "m",
    in: "mm",
    yd: "m",
    ft2: "m2",
    in2: "mm2",
    lb: "kg",
    degF: "degC",
    psf: "Pa",
    psi: "kPa",
    mph: "m/s",
    "ft/s": "m/s",
  },
  imperial: {
    m: "ft",
    mm: "in",
    cm: "in",
    m2: "ft2",
    mm2: "in2",
    kg: "lb",
    degC: "degF",
    Pa: "psf",
    kPa: "psi",
    "m/s": "ft/s",
  },
};

function roundClean(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

function convertUnitValue(value: number, from: string, to: string): number | null {
  if (from === to) return value;
  if (!isUnitCode(from) || !isUnitCode(to)) return null;
  const compatible = kindsOfUnit(from).some((kind) => kindsOfUnit(to).includes(kind));
  if (!compatible) return null;
  return roundClean(fromSI(toSI(value, from as UnitCode), to as UnitCode));
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function typeLabel(value: StarterRuleScalar): string {
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  return "string";
}

function defaultReviewRequired(basis: StarterRuleEntryBasis): boolean {
  return basis === "assumed" || basis === "rule_of_thumb";
}

/**
 * Maps a starter rule entry basis and source to a kernel `ValueBasis` using
 * only built-in rungs and known source kinds so `set_element_basis` always accepts it.
 */
export function starterRuleBasisToValueBasis(entry: {
  readonly basis: StarterRuleEntryBasis;
  readonly source: string;
  readonly note?: string;
}): ValueBasis {
  const noteSuffix = entry.note && entry.note.trim().length > 0 ? ` (${entry.note.trim()})` : "";
  const ref = `${entry.source.trim()}${noteSuffix}`.slice(0, 500);
  switch (entry.basis) {
    case "assumed":
      return { maturity: "assumed", source: { kind: "person", ref }, confidence: "low" };
    case "rule_of_thumb":
      return { maturity: "rule_of_thumb", source: { kind: "person", ref }, confidence: "medium" };
    case "code_minimum":
      return { maturity: "rule_of_thumb", source: { kind: "person", ref }, confidence: "high" };
    case "firm_standard":
      return { maturity: "selected", source: { kind: "person", ref }, confidence: "high" };
    case "owner_brief":
      return { maturity: "selected", source: { kind: "person", ref }, confidence: "high" };
  }
}

/**
 * Validates a `StarterRuleTable` fail-closed and returns plain-language problems.
 * Empty when the table is valid.
 */
export function starterRuleTableProblems(table: unknown): string[] {
  if (!isPlainRecord(table)) return ["Starter rule table must be an object."];
  const out: string[] = [];
  const label = typeof table.key === "string" && table.key.trim() ? table.key.trim() : typeof table.name === "string" && table.name.trim() ? table.name.trim() : "Starter rule table";

  if (typeof table.id !== "string" || table.id.trim().length === 0 || table.id.trim().length > 200) {
    out.push(`${label}: id must be a non-empty string (at most 200 characters).`);
  }
  if (typeof table.key !== "string" || table.key.trim().length === 0 || table.key.trim().length > 200) {
    out.push(`${label}: key must be a non-empty string (at most 200 characters).`);
  }
  if (typeof table.revision !== "number" || !Number.isInteger(table.revision) || table.revision < 1) {
    out.push(`${label}: revision must be a positive integer.`);
  }
  if (typeof table.name !== "string" || table.name.trim().length === 0 || table.name.trim().length > 160) {
    out.push(`${label}: name must be a non-empty string (at most 160 characters).`);
  }
  if (typeof table.templateKey !== "string" || table.templateKey.trim().length === 0 || table.templateKey.trim().length > 120) {
    out.push(`${label}: templateKey must be a non-empty string (at most 120 characters).`);
  }
  if (table.unitSystem !== undefined && table.unitSystem !== "imperial" && table.unitSystem !== "metric") {
    out.push(`${label}: unitSystem must be "imperial" or "metric".`);
  }
  if (table.category !== undefined && (typeof table.category !== "string" || table.category.trim().length === 0 || table.category.trim().length > 80)) {
    out.push(`${label}: category must be a non-empty string (at most 80 characters).`);
  }
  if (table.edition !== undefined && (typeof table.edition !== "string" || table.edition.trim().length === 0 || table.edition.trim().length > 80)) {
    out.push(`${label}: edition must be a non-empty string (at most 80 characters).`);
  }

  const rawEntries = table.entries;
  if (!Array.isArray(rawEntries) || rawEntries.length === 0) {
    out.push(`${label}: entries must contain at least one rule entry.`);
    return out;
  }
  if (rawEntries.length > STARTER_RULE_TABLE_MAX_ENTRIES) {
    out.push(`${label}: entries has ${rawEntries.length} rows, exceeding the maximum of ${STARTER_RULE_TABLE_MAX_ENTRIES}.`);
    return out;
  }

  const seenKeys = new Set<string>();
  for (let i = 0; i < rawEntries.length; i++) {
    const raw: unknown = rawEntries[i];
    if (!isPlainRecord(raw)) {
      out.push(`${label}: entry ${i + 1} must be an object.`);
      continue;
    }
    const entryName = typeof raw.key === "string" && raw.key.trim() ? raw.key.trim() : `entry ${i + 1}`;
    if (typeof raw.key !== "string" || !STARTER_RULE_KEY_PATTERN.test(raw.key)) {
      out.push(`${label} (${entryName}): key must match ${STARTER_RULE_KEY_PATTERN.source}.`);
    } else if (seenKeys.has(raw.key)) {
      out.push(`${label}: duplicate entry key "${raw.key}".`);
    } else {
      seenKeys.add(raw.key);
    }

    if (typeof raw.label !== "string" || raw.label.trim().length === 0 || raw.label.trim().length > 160) {
      out.push(`${label} (${entryName}): label must be a non-empty string (at most 160 characters).`);
    }

    const validValue =
      (typeof raw.value === "number" && Number.isFinite(raw.value)) ||
      (typeof raw.value === "string" && raw.value.trim().length > 0 && raw.value.trim().length <= 400) ||
      typeof raw.value === "boolean";
    if (!validValue) {
      out.push(`${label} (${entryName}): value must be a finite number, non-empty string, or boolean.`);
    }

    if (raw.unit !== undefined) {
      if (typeof raw.unit !== "string" || raw.unit.trim().length === 0 || raw.unit.trim().length > 40) {
        out.push(`${label} (${entryName}): unit must be a non-empty string (at most 40 characters).`);
      } else if (typeof raw.value !== "number") {
        out.push(`${label} (${entryName}): unit is only valid on numeric entries.`);
      }
    }

    if (typeof raw.basis !== "string" || !(STARTER_RULE_ENTRY_BASES as readonly string[]).includes(raw.basis)) {
      out.push(`${label} (${entryName}): basis must be one of ${STARTER_RULE_ENTRY_BASES.join(", ")}.`);
    }

    if (typeof raw.source !== "string" || raw.source.trim().length === 0 || raw.source.trim().length > 400) {
      out.push(`${label} (${entryName}): source is required and must be a non-empty plain-language citation (at most 400 characters).`);
    }

    if (raw.rationale !== undefined && (typeof raw.rationale !== "string" || raw.rationale.trim().length === 0 || raw.rationale.trim().length > 1000)) {
      out.push(`${label} (${entryName}): rationale must be a non-empty string (at most 1000 characters).`);
    }

    if (raw.reviewRequired !== undefined && typeof raw.reviewRequired !== "boolean") {
      out.push(`${label} (${entryName}): reviewRequired must be a boolean.`);
    }

    const hasMin = raw.min !== undefined;
    const hasMax = raw.max !== undefined;
    if (hasMin && (typeof raw.min !== "number" || !Number.isFinite(raw.min))) {
      out.push(`${label} (${entryName}): min must be a finite number.`);
    }
    if (hasMax && (typeof raw.max !== "number" || !Number.isFinite(raw.max))) {
      out.push(`${label} (${entryName}): max must be a finite number.`);
    }
    if ((hasMin || hasMax) && typeof raw.value !== "number") {
      out.push(`${label} (${entryName}): min/max bounds are only valid on numeric entries.`);
    }
    if (typeof raw.min === "number" && Number.isFinite(raw.min) && typeof raw.max === "number" && Number.isFinite(raw.max) && raw.min > raw.max) {
      out.push(`${label} (${entryName}): min (${raw.min}) exceeds max (${raw.max}).`);
    }
    if (typeof raw.value === "number" && Number.isFinite(raw.value)) {
      if (typeof raw.min === "number" && Number.isFinite(raw.min) && raw.value < raw.min) {
        out.push(`${label} (${entryName}): value (${raw.value}) is below min (${raw.min}).`);
      }
      if (typeof raw.max === "number" && Number.isFinite(raw.max) && raw.value > raw.max) {
        out.push(`${label} (${entryName}): value (${raw.value}) exceeds max (${raw.max}).`);
      }
    }
  }

  return out;
}

/**
 * Pure resolution of a reviewed `StarterRuleTable` with optional caller overrides
 * and optional target unit-system conversion. Refuses invalid tables, unknown
 * override keys, type mismatches, incompatible units, and out-of-bounds values.
 */
export function resolveStarterRuleTable(
  table: StarterRuleTable,
  options: ResolveStarterRuleTableOptions = {},
): StarterRuleTableResolution {
  const problems = starterRuleTableProblems(table);
  if (problems.length > 0) {
    throw new Error(`Invalid starter rule table: ${problems.join(" ")}`);
  }

  if (options.targetUnitSystem !== undefined && options.targetUnitSystem !== "imperial" && options.targetUnitSystem !== "metric") {
    throw new Error(`Invalid targetUnitSystem "${String(options.targetUnitSystem)}". Use "imperial" or "metric".`);
  }

  const entryByKey = new Map<string, StarterRuleEntry>(table.entries.map((entry) => [entry.key, entry]));
  const overrides = options.overrides ?? {};
  if (!isPlainRecord(overrides)) {
    throw new Error("Starter rule table overrides must be an object keyed by rule entry key.");
  }

  const knownKeys = [...entryByKey.keys()].sort();
  for (const key of Object.keys(overrides)) {
    if (!entryByKey.has(key)) {
      throw new Error(`Override key "${key}" is not defined in starter rule table "${table.key}". Known keys: ${knownKeys.join(", ")}.`);
    }
  }

  const entries: ResolvedStarterRuleEntry[] = [];
  const provenance: StarterRuleProvenanceRow[] = [];
  const values: Record<string, StarterRuleScalar> = {};
  const basisByKey: Record<string, ValueBasis> = {};
  const overridesApplied: string[] = [];
  const unverifiedKeys: string[] = [];

  for (const entry of table.entries) {
    const rawOverride = Object.hasOwn(overrides, entry.key) ? overrides[entry.key] : undefined;
    let resolvedValue: StarterRuleScalar = entry.value;
    let resolvedUnit: string | undefined = entry.unit?.trim();
    let resolvedBasis: StarterRuleEntryBasis = entry.basis;
    let resolvedSource: string = entry.source.trim();
    let resolvedMin = entry.min;
    let resolvedMax = entry.max;
    let origin: "firm_table" | "caller_override" = "firm_table";
    let note: string | undefined;

    if (rawOverride !== undefined) {
      if (!isPlainRecord(rawOverride)) {
        throw new Error(`Override for "${entry.key}" must be an object with { value, basis?, source?, note?, unit? }.`);
      }
      const override = rawOverride as StarterRuleOverride;
      if (typeof override.value !== typeof entry.value) {
        throw new Error(`Override for "${entry.key}" has type ${typeLabel(override.value)}, expected ${typeLabel(entry.value)}.`);
      }
      if (typeof override.value === "number" && !Number.isFinite(override.value)) {
        throw new Error(`Override for "${entry.key}" must be a finite number.`);
      }
      if (typeof override.value === "string" && (override.value.trim().length === 0 || override.value.trim().length > 400)) {
        throw new Error(`Override for "${entry.key}" must be a non-empty string (at most 400 characters).`);
      }

      let candidateValue: StarterRuleScalar = typeof override.value === "string" ? override.value.trim() : override.value;

      if (override.unit !== undefined) {
        if (typeof override.unit !== "string" || override.unit.trim().length === 0 || override.unit.trim().length > 40) {
          throw new Error(`Override for "${entry.key}": unit must be a non-empty string (at most 40 characters).`);
        }
        const overrideUnit = override.unit.trim();
        if (typeof candidateValue !== "number") {
          throw new Error(`Override for "${entry.key}": unit is only valid on numeric entries.`);
        }
        if (resolvedUnit === undefined) {
          throw new Error(`Override for "${entry.key}" gave unit "${overrideUnit}", but the table entry is unitless.`);
        }
        if (overrideUnit !== resolvedUnit) {
          const converted = convertUnitValue(candidateValue, overrideUnit, resolvedUnit);
          if (converted === null) {
            throw new Error(`Override for "${entry.key}" gave unit "${overrideUnit}", which cannot be converted to table unit "${resolvedUnit}".`);
          }
          candidateValue = converted;
        }
      }

      if (typeof candidateValue === "number") {
        if (entry.min !== undefined && candidateValue < entry.min) {
          throw new Error(`Override for "${entry.key}" (${candidateValue}${resolvedUnit ? ` ${resolvedUnit}` : ""}) is below min (${entry.min}${resolvedUnit ? ` ${resolvedUnit}` : ""}).`);
        }
        if (entry.max !== undefined && candidateValue > entry.max) {
          throw new Error(`Override for "${entry.key}" (${candidateValue}${resolvedUnit ? ` ${resolvedUnit}` : ""}) exceeds max (${entry.max}${resolvedUnit ? ` ${resolvedUnit}` : ""}).`);
        }
      }

      if (override.basis !== undefined) {
        if (!(STARTER_RULE_ENTRY_BASES as readonly string[]).includes(override.basis)) {
          throw new Error(`Override for "${entry.key}": basis "${String(override.basis)}" must be one of ${STARTER_RULE_ENTRY_BASES.join(", ")}.`);
        }
        resolvedBasis = override.basis;
      } else {
        resolvedBasis = "owner_brief";
      }

      if (override.source !== undefined) {
        if (typeof override.source !== "string" || override.source.trim().length === 0 || override.source.trim().length > 400) {
          throw new Error(`Override for "${entry.key}": source must be a non-empty string (at most 400 characters).`);
        }
        resolvedSource = override.source.trim();
      } else {
        resolvedSource = "Caller override";
      }

      if (override.note !== undefined) {
        if (typeof override.note !== "string" || override.note.trim().length > 500) {
          throw new Error(`Override for "${entry.key}": note must be a string (at most 500 characters).`);
        }
        const trimmed = override.note.trim();
        if (trimmed.length > 0) note = trimmed;
      }

      resolvedValue = candidateValue;
      origin = "caller_override";
      overridesApplied.push(entry.key);
    }

    // Optional unit-system conversion for numeric entries with recognized units.
    if (options.targetUnitSystem && typeof resolvedValue === "number" && resolvedUnit !== undefined) {
      const targetUnit = TARGET_UNIT_BY_SYSTEM[options.targetUnitSystem][resolvedUnit];
      if (targetUnit && targetUnit !== resolvedUnit) {
        const convertedVal = convertUnitValue(resolvedValue, resolvedUnit, targetUnit);
        if (convertedVal !== null) {
          resolvedValue = convertedVal;
          if (resolvedMin !== undefined) {
            const convertedMin = convertUnitValue(resolvedMin, resolvedUnit, targetUnit);
            if (convertedMin !== null) resolvedMin = convertedMin;
          }
          if (resolvedMax !== undefined) {
            const convertedMax = convertUnitValue(resolvedMax, resolvedUnit, targetUnit);
            if (convertedMax !== null) resolvedMax = convertedMax;
          }
          resolvedUnit = targetUnit;
        }
      }
    }

    const reviewRequired =
      origin === "caller_override"
        ? defaultReviewRequired(resolvedBasis)
        : (entry.reviewRequired ?? defaultReviewRequired(resolvedBasis));
    if (reviewRequired) unverifiedKeys.push(entry.key);

    const valueBasis = starterRuleBasisToValueBasis({ basis: resolvedBasis, source: resolvedSource, ...(note ? { note } : {}) });
    values[entry.key] = resolvedValue;
    basisByKey[entry.key] = valueBasis;

    const resolvedEntry: ResolvedStarterRuleEntry = {
      key: entry.key,
      label: entry.label.trim(),
      value: resolvedValue,
      ...(resolvedUnit !== undefined ? { unit: resolvedUnit } : {}),
      basis: resolvedBasis,
      source: resolvedSource,
      ...(entry.rationale ? { rationale: entry.rationale.trim() } : {}),
      ...(resolvedMin !== undefined ? { min: resolvedMin } : {}),
      ...(resolvedMax !== undefined ? { max: resolvedMax } : {}),
      reviewRequired,
      origin,
      tableValue: entry.value,
      ...(entry.unit ? { tableUnit: entry.unit.trim() } : {}),
      tableBasis: entry.basis,
      tableSource: entry.source.trim(),
      ...(note !== undefined ? { note } : {}),
      valueBasis,
    };
    entries.push(resolvedEntry);

    provenance.push({
      key: resolvedEntry.key,
      label: resolvedEntry.label,
      value: resolvedEntry.value,
      ...(resolvedEntry.unit !== undefined ? { unit: resolvedEntry.unit } : {}),
      origin,
      basis: resolvedBasis,
      source: resolvedSource,
      reviewRequired,
      overridden: origin === "caller_override",
      ...(note !== undefined ? { note } : {}),
    });
  }

  overridesApplied.sort();
  unverifiedKeys.sort();

  const header: StarterRuleTableHeader = {
    id: table.id.trim(),
    key: table.key.trim(),
    revision: table.revision,
    ...(table.contentHash ? { contentHash: table.contentHash.trim() } : {}),
    name: table.name.trim(),
    templateKey: table.templateKey.trim(),
    ...(table.category ? { category: table.category.trim() } : {}),
    ...(options.targetUnitSystem ?? table.unitSystem ? { unitSystem: options.targetUnitSystem ?? table.unitSystem } : {}),
    ...(table.edition ? { edition: table.edition.trim() } : {}),
  };

  const summary = `${header.name} (${header.key} rev ${header.revision}): ${entries.length} rules resolved (${overridesApplied.length} overridden, ${unverifiedKeys.length} need review).`;

  return {
    table: header,
    values,
    entries,
    provenance,
    overridesApplied,
    unverifiedKeys,
    basisByKey,
    summary,
  };
}
