// SPDX-License-Identifier: Apache-2.0
import { lineageRoleWords } from "../lineages/roles";
import type { AssetRegister, AssetRegisterRow } from "./asset-register";
import {
  ASSET_REGISTER_FIELDS,
  type AssetBasis,
  type AssetRegisterField,
  type AssetSpace,
  type AssetSystem,
  type MaintenanceTask,
} from "./asset-values";

/**
 * Operations-copy vs as-built asset register comparison (#2263, Later Step 3).
 *
 * Pure, deterministic comparison of two `AssetRegister` reads (for example an
 * `as_built` handover baseline and an `operations` copy, or two saved
 * revisions). Every asset is matched by stable `elementId` first; unmatched
 * rows that share a unique non-empty `mark` are reported honestly as `rekeyed`
 * rather than pretending the element kept its identity. Ambiguous marks stay in
 * `removed` and `added` with an explicit warning.
 *
 * Also computes per-field missing-value gap deltas (`baselineMissing` vs
 * `currentMissing` vs `delta`) and carries optional copy-role and revision
 * provenance with honest warnings for identical snapshots or role mismatches.
 */

/** Canonical list of tracked fields compared on each matched or rekeyed asset. */
export const ASSET_DIFF_FIELDS = [
  "mark",
  "type",
  "level",
  "space",
  "system",
  "manufacturer",
  "model",
  "warrantyStart",
  "warrantyYears",
  "warrantyEnd",
  "expectedLifeYears",
  "maintenance",
] as const;

export type AssetDiffField = (typeof ASSET_DIFF_FIELDS)[number];

/** Copy role as carried on a register comparison side (`"unset"` when absent). */
export type AssetCopyRole = "as_built" | "operations" | "unset" | (string & {});

/** Expected copy roles for provenance verification. */
export interface AssetRegisterExpectedRoles {
  readonly baseline?: string;
  readonly current?: string;
}

/** Options controlling `compareAssetRegisters`. */
export interface CompareAssetRegistersOptions {
  /** Human-readable label for the baseline register (default `"Baseline"`). */
  readonly baselineLabel?: string;
  /** Human-readable label for the current register (default `"Current"`). */
  readonly currentLabel?: string;
  /** Copy/lineage role of the baseline register (for example `"as_built"`). */
  readonly baselineRole?: string | null;
  /** Copy/lineage role of the current register (for example `"operations"`). */
  readonly currentRole?: string | null;
  /** Model revision number of the baseline register, when known. */
  readonly baselineRevision?: number | null;
  /** Model revision number of the current register, when known. */
  readonly currentRevision?: number | null;
  /** Copy/lineage identifier of the baseline register, when known. */
  readonly baselineCopyId?: string | null;
  /** Copy/lineage identifier of the current register, when known. */
  readonly currentCopyId?: string | null;
  /** Optional expected copy roles (`{ baseline, current }`). Mismatches or unset roles produce warnings. */
  readonly expectRoles?: AssetRegisterExpectedRoles;
  /** Subset of tracked fields to compare. Omitted compares every field in `ASSET_DIFF_FIELDS`. */
  readonly fields?: readonly AssetDiffField[];
  /** Match unmatched removed and added rows with a unique non-empty mark as `rekeyed`. Default `true`. */
  readonly matchByMark?: boolean;
  /** Maximum rows returned in each diff list (`added`, `removed`, `changed`, `rekeyed`). Full totals remain in `counts`. */
  readonly limit?: number;
}

export const COMPARE_ASSET_REGISTERS_OPTION_KEYS = Object.freeze([
  "baselineLabel",
  "currentLabel",
  "baselineRole",
  "currentRole",
  "baselineRevision",
  "currentRevision",
  "baselineCopyId",
  "currentCopyId",
  "expectRoles",
  "fields",
  "matchByMark",
  "limit",
] as const satisfies readonly (keyof CompareAssetRegistersOptions)[]);

/** Provenance metadata recorded for one side of the comparison. */
export interface AssetRegisterSideProvenance {
  readonly label: string;
  readonly role: string | null;
  readonly copyRole: AssetCopyRole;
  readonly roleLabel: string | null;
  readonly revision: number | null;
  readonly copyId: string | null;
  readonly assetCount: number;
  readonly problemCount: number;
  readonly notPlacedCount: number;
}

/** One field difference on a matched or rekeyed asset. */
export interface AssetRegisterFieldDiff {
  readonly field: AssetDiffField;
  readonly before: string | number | null;
  readonly after: string | number | null;
  readonly beforeSource: AssetBasis;
  readonly afterSource: AssetBasis;
}

/** An asset present in both registers under the same stable `elementId` with at least one tracked field difference. */
export interface AssetRegisterChangedAsset {
  readonly elementId: string;
  readonly assetId: string;
  readonly mark: string | null;
  readonly baselineMark: string | null;
  readonly type: AssetRegisterRow["type"];
  readonly baselineType: AssetRegisterRow["type"];
  readonly changes: readonly AssetRegisterFieldDiff[];
  readonly baselineRow: AssetRegisterRow;
  readonly currentRow: AssetRegisterRow;
}

/** An unmatched baseline asset paired honestly with an unmatched current asset that shares a unique non-empty mark. */
export interface AssetRegisterRekeyedAsset {
  readonly mark: string;
  readonly baselineElementId: string;
  readonly currentElementId: string;
  readonly baselineType: AssetRegisterRow["type"];
  readonly currentType: AssetRegisterRow["type"];
  readonly changes: readonly AssetRegisterFieldDiff[];
  readonly baselineRow: AssetRegisterRow;
  readonly currentRow: AssetRegisterRow;
}

/** Missing-value completeness delta for one register field. */
export interface AssetRegisterGapFieldDelta {
  readonly field: AssetRegisterField;
  readonly baselineMissing: number;
  readonly currentMissing: number;
  /** `currentMissing - baselineMissing`: negative means gaps were filled, positive means gaps increased. */
  readonly delta: number;
  readonly status: "improved" | "regressed" | "unchanged";
}

/** Aggregate missing-value completeness delta across all `ASSET_REGISTER_FIELDS`. */
export interface AssetRegisterGapDelta {
  readonly baselineMissing: Readonly<Record<AssetRegisterField, number>>;
  readonly currentMissing: Readonly<Record<AssetRegisterField, number>>;
  readonly delta: Readonly<Record<AssetRegisterField, number>>;
  readonly baselineTotalMissing: number;
  readonly currentTotalMissing: number;
  readonly totalDelta: number;
  readonly byField: readonly AssetRegisterGapFieldDelta[];
}

/** Full counts before any `limit` truncation. */
export interface AssetRegisterDiffCounts {
  readonly baselineAssets: number;
  readonly currentAssets: number;
  readonly added: number;
  readonly removed: number;
  readonly changed: number;
  readonly rekeyed: number;
  readonly unchanged: number;
  readonly fieldChanges: number;
}

/** Whether each output list was truncated by `limit`. */
export interface AssetRegisterDiffTruncation {
  readonly limit: number | null;
  readonly added: boolean;
  readonly removed: boolean;
  readonly changed: boolean;
  readonly rekeyed: boolean;
  readonly any: boolean;
}

/** Result of `compareAssetRegisters(baseline, current, options)`. */
export interface AssetRegisterComparison {
  readonly baseline: AssetRegisterSideProvenance;
  readonly current: AssetRegisterSideProvenance;
  readonly comparedFields: readonly AssetDiffField[];
  readonly added: readonly AssetRegisterRow[];
  readonly removed: readonly AssetRegisterRow[];
  readonly changed: readonly AssetRegisterChangedAsset[];
  readonly rekeyed: readonly AssetRegisterRekeyedAsset[];
  readonly unchangedCount: number;
  readonly counts: AssetRegisterDiffCounts;
  readonly gaps: AssetRegisterGapDelta;
  readonly truncated: AssetRegisterDiffTruncation;
  readonly warnings: readonly string[];
  readonly summary: readonly string[];
}

const COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const DIFF_FIELD_SET: ReadonlySet<string> = new Set(ASSET_DIFF_FIELDS);
const OPTION_KEY_SET: ReadonlySet<string> = new Set(COMPARE_ASSET_REGISTERS_OPTION_KEYS);
const EXPECT_ROLE_KEYS: ReadonlySet<string> = new Set(["baseline", "current"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function registerProblem(label: string, value: unknown): string | null {
  if (!isRecord(value)) return `${label} must be an AssetRegister object`;
  if (!Array.isArray(value.rows)) return `${label}.rows must be a list of asset register rows`;
  if (!isRecord(value.missing)) return `${label}.missing must be a map of missing field counts`;
  if (!Array.isArray(value.problems)) return `${label}.problems must be a list`;
  if (!Array.isArray(value.notPlaced)) return `${label}.notPlaced must be a list`;
  for (let i = 0; i < value.rows.length; i++) {
    const row: unknown = value.rows[i];
    if (!isRecord(row) || typeof row.elementId !== "string" || row.elementId.trim() === "") {
      return `${label}.rows[${i}] must be an AssetRegisterRow with a non-empty elementId`;
    }
    if (!isRecord(row.type) || typeof row.type.id !== "string" || typeof row.type.label !== "string") {
      return `${label}.rows[${i}].type must hold id and label`;
    }
  }
  return null;
}

function optionalTextProblem(name: string, value: unknown, allowNull: boolean): string | null {
  if (value === undefined || (allowNull && value === null)) return null;
  if (typeof value !== "string") return `${name} must be a string${allowNull ? " or null" : ""}`;
  return null;
}

function optionalRevisionProblem(name: string, value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    return `${name} must be a whole revision number >= 0, or null`;
  }
  return null;
}

/** Validate inputs to `compareAssetRegisters`. Returns the first refusal reason, or null. */
export function compareAssetRegistersProblem(
  baseline: unknown,
  current: unknown,
  options: CompareAssetRegistersOptions = {},
): string | null {
  const baseProb = registerProblem("baseline", baseline);
  if (baseProb) return baseProb;
  const curProb = registerProblem("current", current);
  if (curProb) return curProb;
  if (!isRecord(options)) return "options must be an object";
  const unknown = Object.keys(options).filter((k) => !OPTION_KEY_SET.has(k));
  if (unknown.length > 0) {
    return `${unknown.join(", ")} isn't an option; use ${COMPARE_ASSET_REGISTERS_OPTION_KEYS.join(", ")}`;
  }
  const textCheck =
    optionalTextProblem("baselineLabel", options.baselineLabel, false) ??
    optionalTextProblem("currentLabel", options.currentLabel, false) ??
    optionalTextProblem("baselineRole", options.baselineRole, true) ??
    optionalTextProblem("currentRole", options.currentRole, true) ??
    optionalTextProblem("baselineCopyId", options.baselineCopyId, true) ??
    optionalTextProblem("currentCopyId", options.currentCopyId, true) ??
    optionalRevisionProblem("baselineRevision", options.baselineRevision) ??
    optionalRevisionProblem("currentRevision", options.currentRevision);
  if (textCheck) return textCheck;

  if (options.expectRoles !== undefined) {
    if (!isRecord(options.expectRoles)) return "expectRoles must be an object ({ baseline?, current? })";
    const badRoleKeys = Object.keys(options.expectRoles).filter((k) => !EXPECT_ROLE_KEYS.has(k));
    if (badRoleKeys.length > 0) return `expectRoles: ${badRoleKeys.join(", ")} isn't an option; use baseline, current`;
    if (options.expectRoles.baseline !== undefined && (typeof options.expectRoles.baseline !== "string" || options.expectRoles.baseline.trim() === "")) {
      return "expectRoles.baseline must be a non-empty role id";
    }
    if (options.expectRoles.current !== undefined && (typeof options.expectRoles.current !== "string" || options.expectRoles.current.trim() === "")) {
      return "expectRoles.current must be a non-empty role id";
    }
  }

  if (options.fields !== undefined) {
    if (!Array.isArray(options.fields) || options.fields.length === 0) {
      return `fields must be a non-empty list of tracked fields (${ASSET_DIFF_FIELDS.join(", ")})`;
    }
    const invalid = options.fields.filter((f) => typeof f !== "string" || !DIFF_FIELD_SET.has(f));
    if (invalid.length > 0) {
      return `unknown diff field(s): ${invalid.map((f) => JSON.stringify(f)).join(", ")}; use ${ASSET_DIFF_FIELDS.join(", ")}`;
    }
  }

  if (options.matchByMark !== undefined && typeof options.matchByMark !== "boolean") {
    return "matchByMark must be true or false";
  }

  if (options.limit !== undefined) {
    if (typeof options.limit !== "number" || !Number.isInteger(options.limit) || options.limit < 1) {
      return "limit must be a positive whole number";
    }
  }

  return null;
}

function normalizeRole(role: string | null | undefined): string | null {
  if (typeof role !== "string") return null;
  const trimmed = role.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeOptionalId(id: string | null | undefined): string | null {
  if (typeof id !== "string") return null;
  const trimmed = id.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeMark(mark: string | null | undefined): string | null {
  if (typeof mark !== "string") return null;
  const trimmed = mark.trim();
  return trimmed.length > 0 ? trimmed.toLowerCase() : null;
}

function rowSortKey(row: AssetRegisterRow): readonly [string, string, string, string] {
  const spaceLabel = row.space.value
    ? [row.space.value.number ?? "", row.space.value.name].filter((s) => s.trim() !== "").join(" ")
    : "";
  return [row.level.value?.name ?? "", spaceLabel, row.mark ?? "", row.elementId];
}

function compareRows(a: AssetRegisterRow, b: AssetRegisterRow): number {
  const ka = rowSortKey(a);
  const kb = rowSortKey(b);
  for (let i = 0; i < ka.length; i++) {
    const cmp = COLLATOR.compare(ka[i] as string, kb[i] as string);
    if (cmp !== 0) return cmp;
  }
  return 0;
}

function formatSpace(space: AssetSpace | null): string | null {
  if (!space) return null;
  const label = [space.number ?? "", space.name].filter((s) => s.trim() !== "").join(" ");
  return label || space.id;
}

function formatSystems(systems: readonly AssetSystem[] | null): string | null {
  if (!systems || systems.length === 0) return null;
  return systems.map((s) => s.name).join("; ");
}

function canonicalSystemsKey(systems: readonly AssetSystem[] | null): string {
  if (!systems || systems.length === 0) return "";
  return systems
    .map((s) => `${s.id}\u0001${s.name}\u0001${s.via}\u0001${[...s.connectors].sort().join(",")}`)
    .sort()
    .join("\u0002");
}

function formatMaintenance(tasks: readonly MaintenanceTask[] | null): string | null {
  if (!tasks || tasks.length === 0) return null;
  return tasks
    .map((t) => `${t.task} (every ${t.intervalMonths} mo${t.reference ? `, ${t.reference}` : ""})`)
    .join("; ");
}

function canonicalMaintenanceKey(tasks: readonly MaintenanceTask[] | null): string {
  if (!tasks || tasks.length === 0) return "";
  return tasks.map((t) => `${t.task}\u0001${t.intervalMonths}\u0001${t.reference ?? ""}`).join("\u0002");
}

interface FieldSnapshot {
  readonly canonical: string;
  readonly display: string | number | null;
  readonly disambiguator: string | null;
  readonly source: AssetBasis;
}

function snapshotField(row: AssetRegisterRow, field: AssetDiffField): FieldSnapshot {
  switch (field) {
    case "mark": {
      const value = row.mark?.trim() || null;
      return { canonical: value ?? "", display: value, disambiguator: null, source: value !== null ? "instance" : "missing" };
    }
    case "type": {
      const t = row.type;
      return {
        canonical: `${t.id}\u0001${t.family}\u0001${t.typeName}\u0001${t.category}`,
        display: t.label,
        disambiguator: t.id,
        source: "type",
      };
    }
    case "level": {
      const v = row.level.value;
      return {
        canonical: v ? `${v.id}\u0001${v.name}` : "",
        display: v ? v.name : null,
        disambiguator: v ? v.id : null,
        source: row.level.basis,
      };
    }
    case "space": {
      const v = row.space.value;
      return {
        canonical: v ? `${v.id}\u0001${v.kind}\u0001${v.number ?? ""}\u0001${v.name}` : "",
        display: formatSpace(v),
        disambiguator: v ? v.id : null,
        source: row.space.basis,
      };
    }
    case "system": {
      const v = row.system.value;
      return {
        canonical: canonicalSystemsKey(v),
        display: formatSystems(v),
        disambiguator: v && v.length > 0 ? v.map((s) => `${s.id}:${[...s.connectors].sort().join(",")}`).join("; ") : null,
        source: row.system.basis,
      };
    }
    case "manufacturer":
      return { canonical: row.manufacturer.value ?? "", display: row.manufacturer.value, disambiguator: null, source: row.manufacturer.basis };
    case "model":
      return { canonical: row.model.value ?? "", display: row.model.value, disambiguator: null, source: row.model.basis };
    case "warrantyStart":
      return { canonical: row.warrantyStart.value ?? "", display: row.warrantyStart.value, disambiguator: null, source: row.warrantyStart.basis };
    case "warrantyYears":
      return {
        canonical: row.warrantyYears.value === null ? "" : String(row.warrantyYears.value),
        display: row.warrantyYears.value,
        disambiguator: null,
        source: row.warrantyYears.basis,
      };
    case "warrantyEnd":
      return { canonical: row.warrantyEnd.value ?? "", display: row.warrantyEnd.value, disambiguator: null, source: row.warrantyEnd.basis };
    case "expectedLifeYears":
      return {
        canonical: row.expectedLifeYears.value === null ? "" : String(row.expectedLifeYears.value),
        display: row.expectedLifeYears.value,
        disambiguator: null,
        source: row.expectedLifeYears.basis,
      };
    case "maintenance":
      return {
        canonical: canonicalMaintenanceKey(row.maintenance.value),
        display: formatMaintenance(row.maintenance.value),
        disambiguator: null,
        source: row.maintenance.basis,
      };
  }
}

function diffAssetRows(
  baselineRow: AssetRegisterRow,
  currentRow: AssetRegisterRow,
  fields: readonly AssetDiffField[],
): readonly AssetRegisterFieldDiff[] {
  const diffs: AssetRegisterFieldDiff[] = [];
  for (const field of fields) {
    const before = snapshotField(baselineRow, field);
    const after = snapshotField(currentRow, field);
    const valueChanged = before.canonical !== after.canonical;
    const sourceChanged = before.source !== after.source;
    if (!valueChanged && !sourceChanged) continue;
    let beforeDisplay = before.display;
    let afterDisplay = after.display;
    // If the underlying value changed (e.g. different level/space/type id) but the short label matches, disambiguate honestly.
    if (valueChanged && beforeDisplay === afterDisplay && typeof beforeDisplay === "string") {
      if (before.disambiguator && after.disambiguator && before.disambiguator !== after.disambiguator) {
        beforeDisplay = `${beforeDisplay} [${before.disambiguator}]`;
        afterDisplay = `${afterDisplay} [${after.disambiguator}]`;
      }
    }
    diffs.push({
      field,
      before: beforeDisplay,
      after: afterDisplay,
      beforeSource: before.source,
      afterSource: after.source,
    });
  }
  return diffs;
}

function missingCountsOf(register: AssetRegister): Record<AssetRegisterField, number> {
  const out = {} as Record<AssetRegisterField, number>;
  for (const field of ASSET_REGISTER_FIELDS) {
    const stored = register.missing[field];
    out[field] = typeof stored === "number" && Number.isFinite(stored)
      ? stored
      : register.rows.filter((r) => r.missing.includes(field)).length;
  }
  return out;
}

function buildGapDelta(baseline: AssetRegister, current: AssetRegister): AssetRegisterGapDelta {
  const baselineMissing = missingCountsOf(baseline);
  const currentMissing = missingCountsOf(current);
  const delta = {} as Record<AssetRegisterField, number>;
  const byField: AssetRegisterGapFieldDelta[] = [];
  let baselineTotalMissing = 0;
  let currentTotalMissing = 0;
  for (const field of ASSET_REGISTER_FIELDS) {
    const b = baselineMissing[field];
    const c = currentMissing[field];
    const d = c - b;
    baselineTotalMissing += b;
    currentTotalMissing += c;
    delta[field] = d;
    byField.push({
      field,
      baselineMissing: b,
      currentMissing: c,
      delta: d,
      status: d < 0 ? "improved" : d > 0 ? "regressed" : "unchanged",
    });
  }
  return {
    baselineMissing,
    currentMissing,
    delta,
    baselineTotalMissing,
    currentTotalMissing,
    totalDelta: currentTotalMissing - baselineTotalMissing,
    byField,
  };
}

function buildProvenance(
  register: AssetRegister,
  defaultLabel: string,
  label: string | undefined,
  roleRaw: string | null | undefined,
  revision: number | null | undefined,
  copyId: string | null | undefined,
): AssetRegisterSideProvenance {
  const role = normalizeRole(roleRaw);
  const roleLabel = role ? lineageRoleWords(role) : null;
  const resolvedLabel = label?.trim() || roleLabel || defaultLabel;
  return {
    label: resolvedLabel,
    role,
    copyRole: role ?? "unset",
    roleLabel,
    revision: revision ?? null,
    copyId: normalizeOptionalId(copyId),
    assetCount: register.rows.length,
    problemCount: register.problems.length,
    notPlacedCount: register.notPlaced.length,
  };
}

function signed(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

/**
 * Compare two `AssetRegister` reads (for example an `as_built` handover
 * baseline against an `operations` copy). Pure, read-only, deterministic.
 * Throws if either register or options are invalid.
 */
export function compareAssetRegisters(
  baseline: AssetRegister,
  current: AssetRegister,
  options: CompareAssetRegistersOptions = {},
): AssetRegisterComparison {
  const problem = compareAssetRegistersProblem(baseline, current, options);
  if (problem) throw new Error(problem);

  const requestedFields = options.fields;
  const selectedFields = requestedFields
    ? ASSET_DIFF_FIELDS.filter((f) => requestedFields.includes(f))
    : ASSET_DIFF_FIELDS;
  const matchByMark = options.matchByMark ?? true;
  const limit = options.limit ?? null;

  const baselineProv = buildProvenance(
    baseline,
    "Baseline",
    options.baselineLabel,
    options.baselineRole,
    options.baselineRevision,
    options.baselineCopyId,
  );
  const currentProv = buildProvenance(
    current,
    "Current",
    options.currentLabel,
    options.currentRole,
    options.currentRevision,
    options.currentCopyId,
  );

  const warnings: string[] = [];

  // Warn honestly when comparing identical copy+revision or mismatched expected roles.
  if (
    baselineProv.copyId !== null &&
    currentProv.copyId !== null &&
    baselineProv.copyId === currentProv.copyId &&
    baselineProv.revision !== null &&
    currentProv.revision !== null &&
    baselineProv.revision === currentProv.revision
  ) {
    warnings.push(
      `Baseline and current registers come from the same copy (${baselineProv.copyId}) at revision ${baselineProv.revision}.`,
    );
  } else if (
    baselineProv.copyId === null &&
    currentProv.copyId === null &&
    baselineProv.revision !== null &&
    currentProv.revision !== null &&
    baselineProv.revision === currentProv.revision &&
    baselineProv.role === currentProv.role
  ) {
    warnings.push(
      `Baseline and current registers share revision ${baselineProv.revision} and copy role "${baselineProv.copyRole}".`,
    );
  }

  if (options.expectRoles?.baseline) {
    const expected = options.expectRoles.baseline.trim();
    if (baselineProv.role === null) {
      warnings.push(`Baseline copy role is unset; expected "${expected}".`);
    } else if (baselineProv.role !== expected) {
      warnings.push(`Baseline copy role is "${baselineProv.role}", expected "${expected}".`);
    }
  }
  if (options.expectRoles?.current) {
    const expected = options.expectRoles.current.trim();
    if (currentProv.role === null) {
      warnings.push(`Current copy role is unset; expected "${expected}".`);
    } else if (currentProv.role !== expected) {
      warnings.push(`Current copy role is "${currentProv.role}", expected "${expected}".`);
    }
  }

  if (baseline.problems.length > 0 || current.problems.length > 0) {
    warnings.push(
      `Unreadable asset records present (baseline: ${baseline.problems.length}, current: ${current.problems.length}); some missing or changed fields may reflect unreadable stored values.`,
    );
  }

  // Pass 1: Match by stable elementId.
  const baseById = new Map<string, AssetRegisterRow>();
  for (const row of baseline.rows) baseById.set(row.elementId, row);
  const curById = new Map<string, AssetRegisterRow>();
  for (const row of current.rows) curById.set(row.elementId, row);

  const changedAll: AssetRegisterChangedAsset[] = [];
  let unchangedCount = 0;
  let fieldChanges = 0;

  const unmatchedBase: AssetRegisterRow[] = [];
  const unmatchedCur: AssetRegisterRow[] = [];

  for (const [id, baseRow] of baseById) {
    const curRow = curById.get(id);
    if (!curRow) {
      unmatchedBase.push(baseRow);
      continue;
    }
    const changes = diffAssetRows(baseRow, curRow, selectedFields);
    if (changes.length === 0) {
      unchangedCount++;
    } else {
      fieldChanges += changes.length;
      changedAll.push({
        elementId: id,
        assetId: curRow.assetId,
        mark: curRow.mark,
        baselineMark: baseRow.mark,
        type: curRow.type,
        baselineType: baseRow.type,
        changes,
        baselineRow: baseRow,
        currentRow: curRow,
      });
    }
  }

  for (const [id, curRow] of curById) {
    if (!baseById.has(id)) unmatchedCur.push(curRow);
  }

  // Pass 2: Fallback unique-mark pairing for replaced elements, reported honestly as `rekeyed`.
  const rekeyedAll: AssetRegisterRekeyedAsset[] = [];
  let removedAll: AssetRegisterRow[] = [];
  let addedAll: AssetRegisterRow[] = [];

  if (matchByMark && unmatchedBase.length > 0 && unmatchedCur.length > 0) {
    const baseByMark = new Map<string, AssetRegisterRow[]>();
    for (const row of unmatchedBase) {
      const m = normalizeMark(row.mark);
      if (!m) continue;
      const bucket = baseByMark.get(m);
      if (bucket) bucket.push(row);
      else baseByMark.set(m, [row]);
    }
    const curByMark = new Map<string, AssetRegisterRow[]>();
    for (const row of unmatchedCur) {
      const m = normalizeMark(row.mark);
      if (!m) continue;
      const bucket = curByMark.get(m);
      if (bucket) bucket.push(row);
      else curByMark.set(m, [row]);
    }

    const rekeyedBaseIds = new Set<string>();
    const rekeyedCurIds = new Set<string>();
    const ambiguousMarks: string[] = [];

    for (const [normMark, bRows] of [...baseByMark.entries()].sort(([a], [b]) => COLLATOR.compare(a, b))) {
      const cRows = curByMark.get(normMark);
      if (!cRows) continue;
      if (bRows.length === 1 && cRows.length === 1) {
        const bRow = bRows[0] as AssetRegisterRow;
        const cRow = cRows[0] as AssetRegisterRow;
        rekeyedBaseIds.add(bRow.elementId);
        rekeyedCurIds.add(cRow.elementId);
        const changes = diffAssetRows(bRow, cRow, selectedFields);
        fieldChanges += changes.length;
        rekeyedAll.push({
          mark: cRow.mark ?? bRow.mark ?? normMark,
          baselineElementId: bRow.elementId,
          currentElementId: cRow.elementId,
          baselineType: bRow.type,
          currentType: cRow.type,
          changes,
          baselineRow: bRow,
          currentRow: cRow,
        });
      } else {
        ambiguousMarks.push(cRows[0]?.mark ?? bRows[0]?.mark ?? normMark);
      }
    }

    if (ambiguousMarks.length > 0) {
      warnings.push(
        `Ambiguous mark(s) ${ambiguousMarks.map((m) => `"${m}"`).join(", ")} appeared on multiple unmatched assets and were left in removed/added instead of guessed as rekeyed.`,
      );
    }

    removedAll = unmatchedBase.filter((r) => !rekeyedBaseIds.has(r.elementId));
    addedAll = unmatchedCur.filter((r) => !rekeyedCurIds.has(r.elementId));
  } else {
    removedAll = unmatchedBase;
    addedAll = unmatchedCur;
  }

  // Deterministic ordering across all output lists.
  addedAll.sort(compareRows);
  removedAll.sort(compareRows);
  changedAll.sort((a, b) => compareRows(a.currentRow, b.currentRow));
  rekeyedAll.sort(
    (a, b) =>
      COLLATOR.compare(a.mark, b.mark) ||
      COLLATOR.compare(a.baselineElementId, b.baselineElementId) ||
      COLLATOR.compare(a.currentElementId, b.currentElementId),
  );

  const sliceList = <T>(items: readonly T[]): readonly T[] => (limit !== null ? items.slice(0, limit) : items);
  const added = sliceList(addedAll);
  const removed = sliceList(removedAll);
  const changed = sliceList(changedAll);
  const rekeyed = sliceList(rekeyedAll);

  const truncatedAdded = added.length < addedAll.length;
  const truncatedRemoved = removed.length < removedAll.length;
  const truncatedChanged = changed.length < changedAll.length;
  const truncatedRekeyed = rekeyed.length < rekeyedAll.length;

  const counts: AssetRegisterDiffCounts = {
    baselineAssets: baseline.rows.length,
    currentAssets: current.rows.length,
    added: addedAll.length,
    removed: removedAll.length,
    changed: changedAll.length,
    rekeyed: rekeyedAll.length,
    unchanged: unchangedCount,
    fieldChanges,
  };

  const gaps = buildGapDelta(baseline, current);

  const summary: string[] = [
    `Compared ${baselineProv.label} (${counts.baselineAssets} asset${counts.baselineAssets === 1 ? "" : "s"}) against ${currentProv.label} (${counts.currentAssets} asset${counts.currentAssets === 1 ? "" : "s"}): ${counts.added} added, ${counts.removed} removed, ${counts.changed} changed, ${counts.rekeyed} rekeyed, ${counts.unchanged} unchanged.`,
  ];
  if (gaps.totalDelta < 0) {
    summary.push(`Missing asset fields improved from ${gaps.baselineTotalMissing} to ${gaps.currentTotalMissing} (${signed(gaps.totalDelta)}).`);
  } else if (gaps.totalDelta > 0) {
    summary.push(`Missing asset fields regressed from ${gaps.baselineTotalMissing} to ${gaps.currentTotalMissing} (${signed(gaps.totalDelta)}).`);
  } else {
    summary.push(`Missing asset fields unchanged at ${gaps.currentTotalMissing}.`);
  }

  return {
    baseline: baselineProv,
    current: currentProv,
    comparedFields: selectedFields,
    added,
    removed,
    changed,
    rekeyed,
    unchangedCount,
    counts,
    gaps,
    truncated: {
      limit,
      added: truncatedAdded,
      removed: truncatedRemoved,
      changed: truncatedChanged,
      rekeyed: truncatedRekeyed,
      any: truncatedAdded || truncatedRemoved || truncatedChanged || truncatedRekeyed,
    },
    warnings,
    summary,
  };
}
