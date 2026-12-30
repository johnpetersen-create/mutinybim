// SPDX-License-Identifier: Apache-2.0
import {
  DEFAULT_SURFACE_COVERAGE_TOLERANCE_MM2,
  MAX_SURFACE_COVERAGE_CORNERS,
  MAX_SURFACE_COVERAGE_EXCLUSIONS,
  MAX_SURFACE_COVERAGE_FINISHES,
  evaluateSurfaceCoverage,
  isReadonlyArray,
  organizationOf,
  surfaceCoverageConfirmationSchema,
  type PlanAreaCoverage,
  type SurfaceCoverageAreaTarget,
  type SurfaceCoverageConfirmation,
  type SurfaceCoverageTarget,
  type Vec2,
} from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { sliceHoldsAll } from "./slice";
import { ScriptBuildError, onUneditedInput, onWorking, recordCoverageConfirmation, workingSlice } from "./working";

export interface FinishZone {
  readonly levelId: string;
  readonly outline: readonly PlanPoint[];
  /** Height of the finish surface above the level. Defaults to the level datum. */
  readonly offset?: Measure;
}

export interface FloorFinishCoverageSpec {
  readonly target: { readonly roomId: string } | { readonly zone: FinishZone };
  /** Only name saved areas known to represent the finish itself. */
  readonly finishIds: readonly string[];
  /** Optional phase ID. When supplied, target and finishes are checked in that phase. */
  readonly phaseId?: string;
  /** Closed polygons to remove from the target, in the same plane. */
  readonly exclusions?: readonly (readonly PlanPoint[])[];
  /** Total uncovered area allowed. Defaults to one square millimetre. */
  readonly tolerance?: Measure;
}

export type FloorFinishCoverage =
  | { readonly status: "not_verified"; readonly reason: string }
  | (PlanAreaCoverage & {
      readonly status: "pass" | "fail";
      readonly levelId: string;
      readonly offset: Measure;
      readonly finishIds: readonly string[];
      readonly tolerance: Measure;
    });

export interface FloorFinishCoverageValidationSpec {
  /** Confirmed target: explicit room/space ID or closed zone. Omitting both `target` and `targetId` returns `needs_target`. */
  readonly target?: { readonly roomId: string } | { readonly zone: FinishZone } | null;
  /** Configured opted-in target ID stored on the model (`checks.configureFloorFinishCoverage`). */
  readonly targetId?: string;
  /** Explicit finish IDs whose union is checked on the proposed final working model. Defaults to the configured target's `finishIds` when `targetId` is given. */
  readonly finishIds?: readonly string[];
  /** Relevant phase ID. Defaults to the configured target's phase, or the model's active phase. */
  readonly phaseId?: string;
  /** Additional closed exclusion polygons in the same plane. */
  readonly exclusions?: readonly (readonly PlanPoint[])[];
  /** Total uncovered area allowed. Defaults to the configured target's tolerance or 1 mm². */
  readonly tolerance?: Measure;
}

export type FloorFinishCoverageValidation =
  | { readonly status: "needs_target"; readonly reason: string }
  | { readonly status: "not_verified"; readonly reason: string; readonly targetId?: string }
  | (PlanAreaCoverage & {
      readonly status: "pass" | "fail";
      readonly targetId?: string;
      readonly phaseId: string;
      readonly levelId: string;
      readonly offset: Measure;
      readonly finishIds: readonly string[];
      readonly activeFinishIds: readonly string[];
      readonly inactiveFinishIds: readonly string[];
      readonly deletedFinishIds: readonly string[];
      readonly tolerance: Measure;
      readonly confirmationDigest: string;
    });

export interface FloorFinishCoverageTargetSpec {
  /** Stable target identifier within this model (e.g. "cov-room-101"). */
  readonly id: string;
  /** Optional human-readable label. */
  readonly label?: string;
  /** Explicitly confirmed room/space or closed finish zone. */
  readonly target: { readonly roomId: string } | { readonly zone: FinishZone };
  /** Relevant phase ID. Defaults to the model's active phase. */
  readonly phaseId?: string;
  /** Explicitly selected finish piece IDs whose union must cover the target. */
  readonly finishIds: readonly string[];
  /** Optional permanent exclusion polygons (same plane). */
  readonly exclusions?: readonly (readonly PlanPoint[])[];
  /** Total uncovered area allowed. Defaults to 1 mm². */
  readonly tolerance?: Measure;
}

export interface FloorFinishExclusionConfirmationSpec {
  /** Configured target id this confirmation applies to. */
  readonly targetId: string;
  /** Digest returned by `checks.validateFloorFinishCoverage` binding this confirmation to the exact target + proposed final geometry. */
  readonly digest: string;
  /** Optional explicit exclusion polygons intentionally excluded from the target for this proposal. */
  readonly exclusions?: readonly (readonly PlanPoint[])[];
  /** When true and `exclusions` are provided, persist them onto the configured target record. */
  readonly persistExclusions?: boolean;
  /** Human-readable reason for the intentional exclusion or accepted uncovered strip. */
  readonly reason?: string;
}

export interface ConfiguredFloorFinishCoverageTarget {
  readonly id: string;
  readonly label?: string;
  readonly target: { readonly roomId: string } | { readonly zone: { readonly levelId: string; readonly outline: readonly PlanPoint[]; readonly offset: Measure } };
  readonly phaseId: string;
  readonly finishIds: readonly string[];
  readonly exclusions: readonly (readonly PlanPoint[])[];
  readonly tolerance: Measure;
}

const specKeys = knownOptionKeys<FloorFinishCoverageSpec>({ target: true, finishIds: true, phaseId: true, exclusions: true, tolerance: true });
const validationSpecKeys = knownOptionKeys<FloorFinishCoverageValidationSpec>({ target: true, targetId: true, finishIds: true, phaseId: true, exclusions: true, tolerance: true });
const targetSpecKeys = knownOptionKeys<FloorFinishCoverageTargetSpec>({ id: true, label: true, target: true, phaseId: true, finishIds: true, exclusions: true, tolerance: true });
const confirmSpecKeys = knownOptionKeys<FloorFinishExclusionConfirmationSpec>({ targetId: true, digest: true, exclusions: true, persistExclusions: true, reason: true });
const zoneKeys = knownOptionKeys<FinishZone>({ levelId: true, outline: true, offset: true });

const unknown = (reason: string): FloorFinishCoverage => ({ status: "not_verified", reason });
const validId = (id: unknown): id is string => typeof id === "string" && id.trim().length > 0;
const mm = (m: Measure) => (m?.kind === "length" && Number.isFinite(m.value) ? measureIn(m, "mm") : NaN);
const polygon = (points: readonly PlanPoint[]): Vec2[] =>
  isReadonlyArray(points) && points.length <= MAX_SURFACE_COVERAGE_CORNERS ? points.map((p) => ({ x: mm(p?.x), y: mm(p?.y) })) : [];
const planPoints = (ring: readonly Vec2[]): readonly PlanPoint[] =>
  ring.map((p) => ({ x: measure("length", p.x, "mm"), y: measure("length", p.y, "mm") }));

function convertTarget(target: FloorFinishCoverageSpec["target"]): SurfaceCoverageAreaTarget | string {
  if (!target || typeof target !== "object" || Object.keys(target).length !== 1 || ("roomId" in target) === ("zone" in target)) {
    return "Choose a room or a closed zone.";
  }
  if ("zone" in target) {
    const z = target.zone;
    if (!validId(z?.levelId)) return "Give the zone a saved level ID.";
    if (Object.keys(z).some((k) => !zoneKeys.has(k))) {
      return "Give the zone a levelId, outline and optional offset. List exclusions separately.";
    }
    const offsetMm = z.offset === undefined ? 0 : mm(z.offset);
    return { zone: { levelId: z.levelId, outline: polygon(z.outline), offsetMm } };
  }
  if (!validId(target.roomId)) return "Read a saved room or space by ID, or supply a closed zone.";
  return { roomId: target.roomId };
}

function convertToleranceMm2(tolerance: Measure | undefined): number | string | undefined {
  if (tolerance === undefined) return undefined;
  if (tolerance?.kind !== "area" || !Number.isFinite(tolerance.value) || tolerance.value < 0) {
    return "Use a finite, nonnegative area tolerance.";
  }
  return measureIn(tolerance, "mm2");
}

function convertExclusions(exclusions: readonly (readonly PlanPoint[])[] | undefined): Vec2[][] | string {
  if (exclusions === undefined) return [];
  if (!isReadonlyArray(exclusions) || exclusions.length > MAX_SURFACE_COVERAGE_EXCLUSIONS) {
    return `Supply at most ${MAX_SURFACE_COVERAGE_EXCLUSIONS} closed exclusion polygons.`;
  }
  return exclusions.map(polygon);
}

/**
 * Read-only floor-finish coverage check on the saved model input (before staging edits).
 * Reuses the kernel's `evaluateSurfaceCoverage` / `planAreaCoverage`.
 */
export function floorFinishCoverage(ctx: ScriptContext, spec: FloorFinishCoverageSpec): FloorFinishCoverage {
  return onUneditedInput(ctx, "checks.floorFinishCoverage", (model, slice) => {
    if (!model || !slice) return unknown("Run this check on the saved input before staging any edits.");
    if (!spec || typeof spec !== "object" || Object.keys(spec).some((k) => !specKeys.has(k))) {
      return unknown("Use target, finishIds, phaseId, exclusions and tolerance for this check.");
    }
    if (!isReadonlyArray(spec.finishIds) || !spec.finishIds.length || spec.finishIds.length > MAX_SURFACE_COVERAGE_FINISHES || !spec.finishIds.every(validId)) {
      return unknown("Supply 1 to 64 explicit saved finish IDs.");
    }
    const toleranceMm2 = convertToleranceMm2(spec.tolerance);
    if (typeof toleranceMm2 === "string") return unknown(toleranceMm2);
    const target = convertTarget(spec.target);
    if (typeof target === "string") return unknown(target);
    const exclusions = convertExclusions(spec.exclusions);
    if (typeof exclusions === "string") return unknown(exclusions);

    const evaluated = evaluateSurfaceCoverage(
      model,
      {
        target,
        finishIds: spec.finishIds,
        ...(spec.phaseId !== undefined ? { phaseId: spec.phaseId } : {}),
        exclusions,
        ...(toleranceMm2 !== undefined ? { toleranceMm2 } : {}),
      },
      { hasAllOfKind: (kind) => sliceHoldsAll(slice, kind) },
    );
    if (evaluated.status === "needs_target" || evaluated.status === "not_verified") {
      return unknown(evaluated.reason);
    }
    return {
      status: evaluated.status,
      levelId: evaluated.levelId,
      offset: evaluated.offset,
      finishIds: evaluated.finishIds,
      tolerance: evaluated.tolerance,
      expectedArea: evaluated.expectedArea,
      coveredArea: evaluated.coveredArea,
      uncoveredArea: evaluated.uncoveredArea,
      regions: evaluated.regions,
    };
  });
}

/**
 * Validate floor-finish coverage on the script's **proposed final working model**
 * (after any staged `ctx.edit(...)` calls), evaluating the union of the selected
 * finish pieces in the relevant phase. Returns `needs_target` when no target has
 * been confirmed rather than inferring a target or passing.
 */
export function validateFloorFinishCoverage(
  ctx: ScriptContext,
  spec: FloorFinishCoverageValidationSpec,
): FloorFinishCoverageValidation {
  if (!spec || typeof spec !== "object") {
    return { status: "not_verified", reason: "Use target, targetId, finishIds, phaseId, exclusions and tolerance for this check." };
  }
  assertKnownOptions(spec, validationSpecKeys, "checks.validateFloorFinishCoverage");
  return onWorking(ctx, "checks.validateFloorFinishCoverage", (model) => {
    const slice = workingSlice(ctx, "checks.validateFloorFinishCoverage");
    const org = organizationOf(model);
    let configured: SurfaceCoverageTarget | undefined;
    if (spec.targetId !== undefined) {
      if (!validId(spec.targetId)) return { status: "not_verified", reason: "Supply a valid configured targetId." };
      configured = org.surfaceCoverageTargetById.get(spec.targetId)?.entry.target;
      if (!configured) {
        return {
          status: "not_verified",
          targetId: spec.targetId,
          reason: `Configured floor-finish coverage target "${spec.targetId}" does not exist in this model.`,
        };
      }
    }

    if (spec.target === undefined && !configured) {
      return {
        status: "needs_target",
        reason: "Confirm an explicit room, closed space, or finish zone target before validating floor-finish coverage.",
      };
    }
    if (spec.target === null) {
      return {
        status: "needs_target",
        reason: "Confirm an explicit room, closed space, or finish zone target before validating floor-finish coverage.",
      };
    }

    const resolvedTarget = spec.target !== undefined ? convertTarget(spec.target) : configured?.target;
    if (!resolvedTarget) {
      return {
        status: "needs_target",
        reason: "Confirm an explicit room, closed space, or finish zone target before validating floor-finish coverage.",
      };
    }
    if (typeof resolvedTarget === "string") {
      return { status: "not_verified", ...(configured ? { targetId: configured.id } : {}), reason: resolvedTarget };
    }

    const finishIds = spec.finishIds ?? configured?.finishIds;
    if (!isReadonlyArray(finishIds) || !finishIds.length || finishIds.length > MAX_SURFACE_COVERAGE_FINISHES || !finishIds.every(validId)) {
      return {
        status: "not_verified",
        ...(configured ? { targetId: configured.id } : {}),
        reason: "Supply 1 to 64 explicit finish IDs.",
      };
    }

    const phaseId = spec.phaseId ?? configured?.phaseId ?? org.activePhaseId;
    const extraExclusions = convertExclusions(spec.exclusions);
    if (typeof extraExclusions === "string") {
      return { status: "not_verified", ...(configured ? { targetId: configured.id } : {}), reason: extraExclusions };
    }
    const exclusions = [...(configured?.exclusions ?? []), ...extraExclusions];

    const toleranceMm2 = convertToleranceMm2(spec.tolerance);
    if (typeof toleranceMm2 === "string") {
      return { status: "not_verified", ...(configured ? { targetId: configured.id } : {}), reason: toleranceMm2 };
    }
    const finalTolerance = toleranceMm2 ?? configured?.toleranceMm2;

    const evaluated = evaluateSurfaceCoverage(
      model,
      {
        target: resolvedTarget,
        finishIds,
        phaseId,
        exclusions,
        ...(finalTolerance !== undefined ? { toleranceMm2: finalTolerance } : {}),
      },
      {
        ...(configured ? { targetId: configured.id } : {}),
        ...(slice ? { hasAllOfKind: (kind) => sliceHoldsAll(slice, kind) } : {}),
        allowDeletedFinishIds: Boolean(configured),
      },
    );
    if (evaluated.status === "needs_target" || evaluated.status === "not_verified") {
      return evaluated;
    }
    return {
      ...evaluated,
      phaseId: evaluated.phaseId ?? phaseId,
    };
  });
}

/**
 * Configure or update an opted-in floor-finish coverage guard target on the model
 * (`upsert_surface_coverage_target`). Once saved, server-side commit validation
 * blocks unapproved gaps on edits touching this target or its finishes, even when
 * preview is skipped.
 */
export function configureFloorFinishCoverage(
  ctx: ScriptContext,
  spec: FloorFinishCoverageTargetSpec,
): { readonly targetId: string; readonly phaseId: string; readonly finishIds: readonly string[] } {
  if (!spec || typeof spec !== "object") {
    throw new ScriptBuildError("checks.configureFloorFinishCoverage accepts id, label, target, phaseId, finishIds, exclusions and tolerance.");
  }
  assertKnownOptions(spec, targetSpecKeys, "checks.configureFloorFinishCoverage");
  if (!validId(spec.id)) throw new ScriptBuildError("checks.configureFloorFinishCoverage requires a non-empty target id.");
  const target = convertTarget(spec.target);
  if (typeof target === "string") throw new ScriptBuildError(`checks.configureFloorFinishCoverage: ${target}`);
  if (!isReadonlyArray(spec.finishIds) || !spec.finishIds.length || spec.finishIds.length > MAX_SURFACE_COVERAGE_FINISHES || !spec.finishIds.every(validId)) {
    throw new ScriptBuildError("checks.configureFloorFinishCoverage requires 1 to 64 explicit finish IDs.");
  }
  const exclusions = convertExclusions(spec.exclusions);
  if (typeof exclusions === "string") throw new ScriptBuildError(`checks.configureFloorFinishCoverage: ${exclusions}`);
  const toleranceMm2 = convertToleranceMm2(spec.tolerance);
  if (typeof toleranceMm2 === "string") throw new ScriptBuildError(`checks.configureFloorFinishCoverage: ${toleranceMm2}`);

  const phaseId = onWorking(ctx, "checks.configureFloorFinishCoverage", (model) => spec.phaseId ?? organizationOf(model).activePhaseId);
  const finishIds = [...new Set(spec.finishIds)].sort();
  ctx.edit({
    type: "upsert_surface_coverage_target",
    target: {
      id: spec.id.trim(),
      ...(spec.label !== undefined ? { label: spec.label } : {}),
      target,
      phaseId,
      finishIds,
      ...(exclusions.length > 0 ? { exclusions } : {}),
      ...(toleranceMm2 !== undefined ? { toleranceMm2 } : {}),
    },
  });
  return { targetId: spec.id.trim(), phaseId, finishIds };
}

/** Remove an opted-in floor-finish coverage target (`delete_surface_coverage_target`). */
export function removeFloorFinishCoverage(ctx: ScriptContext, targetId: string): { readonly targetId: string } {
  if (!validId(targetId)) throw new ScriptBuildError("checks.removeFloorFinishCoverage requires a non-empty targetId.");
  const trimmed = targetId.trim();
  ctx.edit({ type: "delete_surface_coverage_target", targetId: trimmed });
  return { targetId: trimmed };
}

/**
 * Attach an explicit floor-finish exclusion confirmation bound to a preview
 * `confirmationDigest` onto the script's emitted edit batch. Any change to the
 * target or proposed finish geometry invalidates this digest server-side.
 */
export function confirmFloorFinishExclusion(
  ctx: ScriptContext,
  spec: FloorFinishExclusionConfirmationSpec,
): { readonly targetId: string; readonly digest: string } {
  if (!spec || typeof spec !== "object") {
    throw new ScriptBuildError("checks.confirmFloorFinishExclusion accepts targetId, digest, exclusions, persistExclusions and reason.");
  }
  assertKnownOptions(spec, confirmSpecKeys, "checks.confirmFloorFinishExclusion");
  const exclusions = spec.exclusions !== undefined ? convertExclusions(spec.exclusions) : undefined;
  if (typeof exclusions === "string") throw new ScriptBuildError(`checks.confirmFloorFinishExclusion: ${exclusions}`);
  const candidate: SurfaceCoverageConfirmation = {
    targetId: spec.targetId,
    digest: spec.digest,
    ...(exclusions && exclusions.length > 0 ? { exclusions } : {}),
    ...(spec.persistExclusions !== undefined ? { persistExclusions: spec.persistExclusions } : {}),
    ...(spec.reason !== undefined ? { reason: spec.reason } : {}),
  };
  const parsed = surfaceCoverageConfirmationSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new ScriptBuildError(`checks.confirmFloorFinishExclusion: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
  }
  if (!parsed.data.exclusions?.length && !parsed.data.reason) {
    throw new ScriptBuildError("checks.confirmFloorFinishExclusion requires explicit exclusion polygons or a non-empty reason.");
  }
  recordCoverageConfirmation(ctx, "checks.confirmFloorFinishExclusion", parsed.data);
  return { targetId: parsed.data.targetId, digest: parsed.data.digest };
}

/** List all opted-in floor-finish coverage targets configured on the model. */
export function floorFinishCoverageTargets(ctx: ScriptContext): readonly ConfiguredFloorFinishCoverageTarget[] {
  return onWorking(ctx, "checks.floorFinishCoverageTargets", (model) =>
    organizationOf(model).surfaceCoverageTargets.map(({ entry: { target } }) => ({
      id: target.id,
      ...(target.label !== undefined ? { label: target.label } : {}),
      target: "roomId" in target.target
        ? { roomId: target.target.roomId }
        : {
            zone: {
              levelId: target.target.zone.levelId,
              outline: planPoints(target.target.zone.outline),
              offset: measure("length", target.target.zone.offsetMm ?? 0, "mm"),
            },
          },
      phaseId: target.phaseId,
      finishIds: [...target.finishIds],
      exclusions: (target.exclusions ?? []).map(planPoints),
      tolerance: measure("area", target.toleranceMm2 ?? DEFAULT_SURFACE_COVERAGE_TOLERANCE_MM2, "mm2"),
    })),
  );
}
