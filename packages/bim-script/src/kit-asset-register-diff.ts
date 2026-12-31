// SPDX-License-Identifier: Apache-2.0
import {
  assetRegisterOptionsProblem,
  compareAssetRegisters,
  compareAssetRegistersProblem,
  type AssetCopyRole,
  type AssetDiffField,
  type AssetRegister,
  type AssetRegisterChangedAsset,
  type AssetRegisterComparison,
  type AssetRegisterDiffCounts,
  type AssetRegisterDiffTruncation,
  type AssetRegisterExpectedRoles,
  type AssetRegisterFieldDiff,
  type AssetRegisterGapDelta,
  type AssetRegisterGapFieldDelta,
  type AssetRegisterRekeyedAsset,
  type AssetRegisterSideProvenance,
  type CompareAssetRegistersOptions,
} from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { assetRegisterRead, type AssetRegisterReadOptions } from "./kit-asset-register";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { sliceOf } from "./working";

/**
 * Operations-copy vs as-built asset register comparison (#2263, Later Step 3).
 *
 * Compares a baseline `AssetRegister` (for example an `as_built` handover
 * register) against either a second `AssetRegister` object or `"model"` (or
 * omitted `current`), which reads the live model's asset register via
 * `schedule.assetRegister`. Strictly read-only.
 */

export interface CompareAssetRegistersSpec extends CompareAssetRegistersOptions {
  /** Baseline asset register (for example, the `as_built` handover register). */
  readonly baseline: AssetRegister;
  /** Current asset register to compare, or `"model"` (or omitted) to read the live model's asset register. */
  readonly current?: AssetRegister | "model";
  /** Optional filter applied only when reading `current` from the live model (`current` omitted or `"model"`). */
  readonly filter?: AssetRegisterReadOptions;
}

const COMPARE_SPEC_KEYS = knownOptionKeys<CompareAssetRegistersSpec>({
  baseline: true,
  current: true,
  filter: true,
  baselineLabel: true,
  currentLabel: true,
  baselineRole: true,
  currentRole: true,
  baselineRevision: true,
  currentRevision: true,
  baselineCopyId: true,
  currentCopyId: true,
  expectRoles: true,
  fields: true,
  matchByMark: true,
  limit: true,
});

const FILTER_KEYS = knownOptionKeys<AssetRegisterReadOptions>({ categories: true, families: true, spaces: true, includeProcurement: true, commissioningTemplates: true });
const EXPECT_ROLE_KEYS = knownOptionKeys<AssetRegisterExpectedRoles>({ baseline: true, current: true });

function liveCopyRoleOf(ctx: ScriptContext): string | null {
  const slice = sliceOf(ctx);
  if (!slice) return null;
  const branch = slice.branch as (typeof slice.branch & { readonly role?: unknown }) | null | undefined;
  if (branch && typeof branch.role === "string" && branch.role.trim().length > 0) {
    return branch.role.trim();
  }
  return null;
}

function liveCopyIdOf(ctx: ScriptContext): string | null {
  const slice = sliceOf(ctx);
  if (!slice) return null;
  if (slice.branch?.id) return `${slice.modelId}~${slice.branch.id}`;
  return slice.modelId || null;
}

function liveRevisionOf(ctx: ScriptContext): number | null {
  const slice = sliceOf(ctx);
  return slice && typeof slice.revision === "number" && Number.isInteger(slice.revision) && slice.revision >= 0
    ? slice.revision
    : null;
}

/**
 * `schedule.compareAssetRegisters`: compare two `AssetRegister` reads (such as
 * an `as_built` baseline and an `operations` copy), or compare a baseline
 * register directly against the live model (`current: "model"` or omitted).
 */
export function compareAssetRegistersRead(ctx: ScriptContext, spec: CompareAssetRegistersSpec): AssetRegisterComparison {
  const helper = "schedule.compareAssetRegisters";
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError(`${helper}: pass { baseline, current?, ... } as an object.`);
  }
  assertKnownOptions(spec, COMPARE_SPEC_KEYS, helper);
  if (spec.expectRoles !== undefined) {
    if (spec.expectRoles === null || typeof spec.expectRoles !== "object" || Array.isArray(spec.expectRoles)) {
      throw new ScriptRunError(`${helper}: expectRoles must be an object ({ baseline?, current? }).`);
    }
    assertKnownOptions(spec.expectRoles, EXPECT_ROLE_KEYS, `${helper} (expectRoles)`);
  }

  const readLive = spec.current === undefined || spec.current === "model";
  if (spec.filter !== undefined) {
    if (!readLive) {
      throw new ScriptRunError(`${helper}: filter only applies when reading current from the live model (omit current or pass current: "model").`);
    }
    if (spec.filter === null || typeof spec.filter !== "object" || Array.isArray(spec.filter)) {
      throw new ScriptRunError(`${helper}: filter must be an object ({ categories?, families?, spaces? }).`);
    }
    assertKnownOptions(spec.filter, FILTER_KEYS, `${helper} (filter)`);
    const filterProb = assetRegisterOptionsProblem(spec.filter);
    if (filterProb) throw new ScriptRunError(`${helper}: ${filterProb}.`);
  }

  const options: CompareAssetRegistersOptions = {
    ...(spec.baselineLabel !== undefined ? { baselineLabel: spec.baselineLabel } : {}),
    ...(spec.currentLabel !== undefined ? { currentLabel: spec.currentLabel } : {}),
    ...(spec.baselineRole !== undefined ? { baselineRole: spec.baselineRole } : {}),
    ...(spec.currentRole !== undefined ? { currentRole: spec.currentRole } : {}),
    ...(spec.baselineRevision !== undefined ? { baselineRevision: spec.baselineRevision } : {}),
    ...(spec.currentRevision !== undefined ? { currentRevision: spec.currentRevision } : {}),
    ...(spec.baselineCopyId !== undefined ? { baselineCopyId: spec.baselineCopyId } : {}),
    ...(spec.currentCopyId !== undefined ? { currentCopyId: spec.currentCopyId } : {}),
    ...(spec.expectRoles !== undefined ? { expectRoles: spec.expectRoles } : {}),
    ...(spec.fields !== undefined ? { fields: spec.fields } : {}),
    ...(spec.matchByMark !== undefined ? { matchByMark: spec.matchByMark } : {}),
    ...(spec.limit !== undefined ? { limit: spec.limit } : {}),
  };

  if (!readLive) {
    const problem = compareAssetRegistersProblem(spec.baseline, spec.current, options);
    if (problem) throw new ScriptRunError(`${helper}: ${problem}.`);
    return compareAssetRegisters(spec.baseline, spec.current as AssetRegister, options);
  }

  // Validate baseline and options before reading the live model so bad inputs fail fast.
  const preCheck = compareAssetRegistersProblem(
    spec.baseline,
    { rows: [], missing: {}, summary: [], problems: [], notPlaced: [] },
    options,
  );
  if (preCheck) throw new ScriptRunError(`${helper}: ${preCheck}.`);

  const liveRegister = assetRegisterRead(ctx, spec.filter ?? {});
  const liveOptions: CompareAssetRegistersOptions = {
    ...options,
    ...(spec.currentRole === undefined ? { currentRole: liveCopyRoleOf(ctx) } : {}),
    ...(spec.currentRevision === undefined ? { currentRevision: liveRevisionOf(ctx) } : {}),
    ...(spec.currentCopyId === undefined ? { currentCopyId: liveCopyIdOf(ctx) } : {}),
  };
  return compareAssetRegisters(spec.baseline, liveRegister, liveOptions);
}

export type {
  AssetCopyRole,
  AssetDiffField,
  AssetRegisterChangedAsset,
  AssetRegisterComparison,
  AssetRegisterDiffCounts,
  AssetRegisterDiffTruncation,
  AssetRegisterExpectedRoles,
  AssetRegisterFieldDiff,
  AssetRegisterGapDelta,
  AssetRegisterGapFieldDelta,
  AssetRegisterRekeyedAsset,
  AssetRegisterSideProvenance,
  CompareAssetRegistersOptions,
};
