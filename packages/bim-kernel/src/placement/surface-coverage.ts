// SPDX-License-Identifier: Apache-2.0
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { sha256HexOf } from "../authorship/canonical";
import { canonicalJson } from "../canonical";
import type { ExecuteResult } from "../command-core";
import { roundVec } from "../geometry";
import { HOST_VOID_POINT } from "../hosting/void-point";
import { isReadonlyArray } from "../is-readonly-array";
import { ORG_FIELDS } from "../organization/fields";
import { peerReads } from "../elements/feature";
import { SURFACE_COVERAGE_TARGETS_FEATURE, organizationOf, phaseStatusAt, type Organization, type OrganizationElementRecord } from "../organization/model";
import { defineExtensionPoint } from "../packs/contract";
import { activePackSet } from "../packs/scope";
import { hostedIds, hostIdOf } from "../qto/hosted";
import { draftElements, elementsOfKind, isLiveElement } from "../store";
import { asElementId, type BimElement, type ElementId, type ModelState, type Vec2 } from "../types";
import { areaOf } from "./geometric-math";
import { planAreaCoverage, type PlanAreaCoverage } from "./plan-coverage";
import { areaPlacementMatchesOutline } from "./plan-rings";
import { flatSlabTopOffsetMm } from "./slab-top";
import {
  DEFAULT_SURFACE_COVERAGE_TOLERANCE_MM2,
  MAX_SURFACE_COVERAGE_CORNERS,
  MAX_SURFACE_COVERAGE_EXCLUSIONS,
  MAX_SURFACE_COVERAGE_FINISHES,
  type SurfaceCoverageAreaTarget,
  type SurfaceCoverageConfirmation,
  type SurfaceCoverageTarget,
} from "./surface-coverage-types";

/**
 * Shared plan surface coverage evaluation and post-edit enforcement.
 *
 * Reuses `planAreaCoverage` against an explicitly confirmed room, space, or closed
 * zone in a chosen phase. Evaluates the proposed final geometry and the union of
 * the selected finish pieces (never individual edit steps), so the same final
 * state produces the exact same finding and confirmation digest in any edit order.
 *
 * Trade-neutral: slab classes accepted as finishes are contributed by add-ons via
 * `SURFACE_COVERAGE_SLAB_CLASS_POINT`. Components with category `floor_finish`
 * (a kernel component category) are accepted directly.
 */

export interface SurfaceCoverageSlabClassRow {
  readonly classId: string;
}

export const SURFACE_COVERAGE_SLAB_CLASS_POINT = defineExtensionPoint<SurfaceCoverageSlabClassRow>({
  id: "kernel.surface_coverage_slab_class",
  version: 1,
  label: "Surface coverage finish slab classes",
  idOf: (row) => row.classId,
});

export interface SurfaceCoverageEvalSpec {
  /** Confirmed target: room/space ID or closed zone. Omitting returns `needs_target`. */
  readonly target?: SurfaceCoverageAreaTarget | null;
  /** Explicitly selected finish IDs whose union is checked against the target. */
  readonly finishIds: readonly string[];
  /** Optional phase ID. When supplied, target and finishes are filtered by phase status. */
  readonly phaseId?: string;
  /** Optional closed exclusion polygons (mm, same plane). */
  readonly exclusions?: readonly (readonly Vec2[])[];
  /** Total uncovered area allowed in mm². Defaults to 1 mm². */
  readonly toleranceMm2?: number;
}

export interface SurfaceCoverageEvalOptions {
  /** Configured target id, bound into `confirmationDigest` when present. */
  readonly targetId?: string;
  /**
   * Optional check that a partial read slice includes all records of `kind`
   * (used by script reads for `level` and registered `HOST_VOID_POINT` cutters).
   */
  readonly hasAllOfKind?: (kind: string) => boolean;
  /**
   * When true (edit-guard mode for an opted-in target), a tracked finish piece
   * deleted by an edit contributes zero area (leaving a gap) rather than
   * returning `not_verified`.
   */
  readonly allowDeletedFinishIds?: boolean;
  /** Additional slab classIds accepted beyond `SURFACE_COVERAGE_SLAB_CLASS_POINT`. */
  readonly allowedSlabClassIds?: ReadonlySet<string>;
}

export type SurfaceCoverageResult =
  | { readonly status: "needs_target"; readonly reason: string }
  | { readonly status: "not_verified"; readonly reason: string; readonly targetId?: string }
  | (PlanAreaCoverage & {
      readonly status: "pass" | "fail";
      readonly targetId?: string;
      readonly phaseId?: string;
      readonly levelId: string;
      readonly offset: Measure;
      readonly finishIds: readonly string[];
      readonly activeFinishIds: readonly string[];
      readonly inactiveFinishIds: readonly string[];
      readonly deletedFinishIds: readonly string[];
      readonly tolerance: Measure;
      /**
       * Deterministic SHA-256 digest binding this evaluation to the exact target
       * geometry, phase, exclusions, tolerance, and proposed final finish union.
       */
      readonly confirmationDigest: string;
    });

type Surface = {
  readonly outline: readonly Vec2[];
  readonly holes?: readonly (readonly Vec2[])[];
  readonly offsetMm: number;
  readonly levelId: ElementId;
};

const validId = (id: unknown): id is string => typeof id === "string" && id.trim().length > 0;
const isStandingInPhase = (org: Organization, el: BimElement, phaseIndex: number): boolean => {
  const status = phaseStatusAt(org, el, phaseIndex);
  return status === "new" || status === "existing";
};

function liveElement(model: ModelState, id: string): BimElement | undefined {
  if (!validId(id)) return undefined;
  const el = Object.hasOwn(model.elements, id) ? model.elements[id] : undefined;
  return el && isLiveElement(el) && el.id === id ? el : undefined;
}

function allowedSlabClasses(extra?: ReadonlySet<string>): ReadonlySet<string> {
  const set = new Set<string>(activePackSet().items(SURFACE_COVERAGE_SLAB_CLASS_POINT).map((r) => r.classId));
  if (extra) for (const id of extra) set.add(id);
  return set;
}

/** A missing registered cutter or a cut we cannot reproduce invalidates the proof. */
function cutProblem(model: ModelState, host: BimElement, hasAllOfKind?: (kind: string) => boolean): string | undefined {
  const kinds = activePackSet().items(HOST_VOID_POINT).filter((row) => row.hostKinds.includes(host.kind)).map((row) => row.kind);
  if (hasAllOfKind && kinds.some((kind) => !hasAllOfKind(kind))) {
    return "Read all registered cutter kinds or use reads.all to check for hosted cuts.";
  }
  if (kinds.length && hostedIds(model.elements, host.id).some((id) => {
    const hosted = model.elements[id];
    return !hosted || kinds.includes(hosted.kind);
  })) {
    return `A hosted cut may change ${host.id}. Only openings in the saved polygon are supported.`;
  }
  return undefined;
}

function targetSurface(
  model: ModelState,
  org: Organization,
  target: SurfaceCoverageAreaTarget,
  phaseIndex: number | undefined,
  hasAllOfKind?: (kind: string) => boolean,
): Surface | string {
  if (!target || typeof target !== "object" || Object.keys(target).length !== 1 || ("roomId" in target) === ("zone" in target)) {
    return "Choose a room or a closed zone.";
  }
  if ("zone" in target) {
    const z = target.zone;
    if (!validId(z?.levelId)) return "Give the zone a saved level ID.";
    if (!isReadonlyArray(z.outline) || z.outline.length < 3 || z.outline.length > MAX_SURFACE_COVERAGE_CORNERS) {
      return "Give the zone a closed outline with 3 to 512 corners.";
    }
    const offsetMm = z.offsetMm === undefined ? 0 : z.offsetMm;
    if (!Number.isFinite(offsetMm)) return "Supply a valid finite floor offset for the zone.";
    return { levelId: asElementId(z.levelId), offsetMm, outline: z.outline };
  }
  const el = liveElement(model, target.roomId);
  if (!el || (el.kind !== "room" && el.kind !== "space")) {
    return "Read a saved room or space by ID, or supply a closed zone.";
  }
  if (phaseIndex !== undefined && !isStandingInPhase(org, el, phaseIndex)) {
    return `Target ${el.id} does not stand in the selected phase.`;
  }
  const problem = cutProblem(model, el, hasAllOfKind);
  if (problem) return problem;
  if (el.kind === "space") {
    const b = el.bounds;
    if (!el.levelId || (b?.kind !== "outline" && b?.kind !== "bounded") ||
      (b.kind === "bounded" && (b.open || b.levelId !== el.levelId))) {
      return "The space has no current closed outline. Supply a finish zone.";
    }
    return { levelId: el.levelId, offsetMm: 0, outline: b.outline };
  }
  if (el.placement !== undefined) {
    const p = el.placement;
    if (p?.kind !== "area" || p.slope !== undefined || p.vertical !== "bottom" || !areaPlacementMatchesOutline(el.outline, p)) {
      return "Read a flat room floor with a consistent outline.";
    }
    return { ...p, outline: el.outline };
  }
  // Older native rooms only carry a level name. A fuzzy or partial match is unsafe.
  const levels = elementsOfKind(model.elements, "level").filter((l) => l.name === el.partition?.level);
  const [level] = levels;
  if (!level || levels.length !== 1) return "The room's level is missing or ambiguous. Supply a zone on a known level.";
  return { levelId: level.id, offsetMm: 0, outline: el.outline };
}

function finishSurface(
  model: ModelState,
  el: BimElement,
  slabClasses: ReadonlySet<string>,
  hasAllOfKind?: (kind: string) => boolean,
): Surface | string {
  const finishSlab = el.kind === "slab" && el.classId !== undefined && slabClasses.has(el.classId);
  const finishComponent = el.kind === "component" && el.category === "floor_finish";
  if (!finishSlab && !finishComponent) {
    return `Choose a finish area for ${el.id}. Structural decks and other element kinds cannot establish finish coverage.`;
  }
  const p = el.placement;
  if (p?.kind !== "area" || p.slope !== undefined || !Number.isFinite(p.offsetMm)) {
    return `Finish ${el.id} needs a saved flat area placement.`;
  }
  const problem = cutProblem(model, el, hasAllOfKind);
  if (problem) return problem;
  if (el.kind === "component") return p.vertical === "top" ? p : `Finish ${el.id} needs a known top face.`;
  if (!["top", "bottom", "center"].includes(p.vertical) || !Number.isFinite(el.thickness) || el.thickness <= 0 || !areaPlacementMatchesOutline(el.outline, p)) {
    return `Check the outline and thickness of finish ${el.id}. Its top face is uncertain.`;
  }
  return { ...p, outline: el.outline, offsetMm: flatSlabTopOffsetMm(el) };
}

function normalizeRing(ring: readonly Vec2[]): readonly { readonly x: number; readonly y: number }[] {
  return ring.map((p) => ({ x: p.x, y: p.y }));
}

function surfaceDigestPayload(surface: Surface) {
  return {
    levelId: surface.levelId,
    offsetMm: surface.offsetMm,
    outline: normalizeRing(surface.outline),
    ...(surface.holes?.length ? { holes: surface.holes.map(normalizeRing) } : {}),
  };
}

function buildConfirmationDigest(input: {
  readonly targetId?: string;
  readonly phaseId?: string;
  readonly toleranceMm2: number;
  readonly target: Surface;
  readonly roomId: string | null;
  readonly elevationMm: number;
  readonly exclusions: readonly (readonly Vec2[])[];
  readonly activeFinishes: readonly { readonly id: string; readonly surface: Surface }[];
  readonly inactiveFinishIds: readonly string[];
  readonly deletedFinishIds: readonly string[];
}): string {
  const payload = {
    v: 2,
    roomId: input.roomId,
    elevationMm: input.elevationMm,
    targetId: input.targetId ?? null,
    phaseId: input.phaseId ?? null,
    toleranceMm2: input.toleranceMm2,
    target: surfaceDigestPayload(input.target),
    exclusions: input.exclusions.map(normalizeRing),
    finishes: input.activeFinishes.map((f) => ({ id: f.id, ...surfaceDigestPayload(f.surface) })),
    inactiveFinishIds: input.inactiveFinishIds,
    deletedFinishIds: input.deletedFinishIds,
  };
  return `sha256:${sha256HexOf(canonicalJson(payload))}`;
}

/**
 * Evaluate plan floor-finish coverage against an explicitly confirmed room, space,
 * or closed zone in the given phase. Reuses `planAreaCoverage` on the union of the
 * selected finish pieces.
 */
export function evaluateSurfaceCoverage(
  model: ModelState,
  spec: SurfaceCoverageEvalSpec,
  options: SurfaceCoverageEvalOptions = {},
): SurfaceCoverageResult {
  const notVerified = (reason: string): SurfaceCoverageResult => ({
    status: "not_verified",
    reason,
    ...(options.targetId !== undefined ? { targetId: options.targetId } : {}),
  });

  if (spec.target === undefined || spec.target === null) {
    return {
      status: "needs_target",
      reason: "Confirm an explicit room, closed space, or finish zone target before validating floor-finish coverage.",
    };
  }
  if (options.hasAllOfKind && !options.hasAllOfKind("level")) {
    return notVerified("Set reads.levels to true to compare the saved levels.");
  }
  if (!isReadonlyArray(spec.finishIds) || !spec.finishIds.length || spec.finishIds.length > MAX_SURFACE_COVERAGE_FINISHES || !spec.finishIds.every(validId)) {
    return notVerified(`Supply 1 to ${MAX_SURFACE_COVERAGE_FINISHES} explicit finish IDs.`);
  }
  const toleranceMm2 = spec.toleranceMm2 === undefined ? DEFAULT_SURFACE_COVERAGE_TOLERANCE_MM2 : spec.toleranceMm2;
  if (!Number.isFinite(toleranceMm2) || toleranceMm2 < 0) {
    return notVerified("Use a finite, nonnegative area tolerance.");
  }

  const org = organizationOf(model);
  let phaseIndex: number | undefined;
  if (spec.phaseId !== undefined) {
    if (!validId(spec.phaseId)) return notVerified("Supply a valid phase ID.");
    phaseIndex = org.phaseIndex.get(spec.phaseId);
    if (phaseIndex === undefined) return notVerified(`Phase "${spec.phaseId}" does not exist in this model.`);
  }

  const target = targetSurface(model, org, spec.target, phaseIndex, options.hasAllOfKind);
  if (typeof target === "string") return notVerified(target);
  const level = liveElement(model, target.levelId);
  if (level?.kind !== "level" || !Number.isFinite(level.elevationMm) || !Number.isFinite(target.offsetMm)) {
    return notVerified("Read the target level and supply a valid floor offset.");
  }

  const exclusions = spec.exclusions === undefined ? [] : spec.exclusions;
  if (!isReadonlyArray(exclusions) || exclusions.length > MAX_SURFACE_COVERAGE_EXCLUSIONS) {
    return notVerified(`Supply at most ${MAX_SURFACE_COVERAGE_EXCLUSIONS} closed exclusion polygons.`);
  }

  const slabClasses = allowedSlabClasses(options.allowedSlabClassIds);
  const finishIds = [...new Set(spec.finishIds)].sort();
  const activeFinishes: { readonly id: string; readonly surface: Surface }[] = [];
  const inactiveFinishIds: string[] = [];
  const deletedFinishIds: string[] = [];

  for (const id of finishIds) {
    const el = liveElement(model, id);
    if (!el) {
      if (options.allowDeletedFinishIds) {
        deletedFinishIds.push(id);
        continue;
      }
      return notVerified(`Read the saved finish ${id} by ID.`);
    }
    const finish = finishSurface(model, el, slabClasses, options.hasAllOfKind);
    if (typeof finish === "string") return notVerified(finish);
    if (phaseIndex !== undefined && !isStandingInPhase(org, el, phaseIndex)) {
      inactiveFinishIds.push(id);
      continue;
    }
    // Allow floating-point conversion noise only. Area tolerance never changes the plane.
    const noise = 8 * Number.EPSILON * Math.max(1, Math.abs(target.offsetMm), Math.abs(finish.offsetMm));
    if (finish.levelId !== target.levelId || !Number.isFinite(finish.offsetMm) || Math.abs(finish.offsetMm - target.offsetMm) > noise) {
      return notVerified(`Finish ${id} must be on the target level and floor plane.`);
    }
    activeFinishes.push({ id, surface: finish });
  }

  const result = planAreaCoverage(
    target,
    exclusions.map((outline) => ({ outline })),
    activeFinishes.map((f) => f.surface),
  );
  if (typeof result === "string") return notVerified(result);

  // Area placements mirror their rounded centroid to the component anchor.
  // An older move may have updated only that anchor, leaving a stale polygon.
  // Check after ring validation so malformed inputs still return a reason.
  for (const { id } of activeFinishes) {
    const el = model.elements[id];
    if (el?.kind !== "component" || el.placement?.kind !== "area") continue;
    const center = areaOf(el.placement).centroid;
    const anchor = center && roundVec(center);
    if (!anchor || anchor.x !== el.position?.x || anchor.y !== el.position?.y) {
      return notVerified(`Finish ${id} has inconsistent position and area. Reapply its area placement before checking coverage.`);
    }
  }

  const tolerance = measure("area", toleranceMm2, "mm2");
  const uncoveredMm2 = measureIn(result.uncoveredArea, "mm2");
  const confirmationDigest = buildConfirmationDigest({
    ...(options.targetId !== undefined ? { targetId: options.targetId } : {}),
    ...(spec.phaseId !== undefined ? { phaseId: spec.phaseId } : {}),
    toleranceMm2,
    target,
    roomId: "roomId" in spec.target ? spec.target.roomId : null,
    elevationMm: level.elevationMm,
    exclusions,
    activeFinishes,
    inactiveFinishIds,
    deletedFinishIds,
  });

  return {
    status: uncoveredMm2 <= toleranceMm2 ? "pass" : "fail",
    ...(options.targetId !== undefined ? { targetId: options.targetId } : {}),
    ...(spec.phaseId !== undefined ? { phaseId: spec.phaseId } : {}),
    levelId: target.levelId,
    offset: measure("length", target.offsetMm, "mm"),
    finishIds,
    activeFinishIds: activeFinishes.map((f) => f.id),
    inactiveFinishIds,
    deletedFinishIds,
    tolerance,
    confirmationDigest,
    ...result,
  };
}

function formatAreaM2(area: Measure): string {
  const m2 = measureIn(area, "m2");
  return `${m2.toFixed(m2 >= 0.005 ? 2 : 6)} m²`;
}

function targetLabel(target: SurfaceCoverageTarget): string {
  return target.label ? `"${target.label}" (${target.id})` : `"${target.id}"`;
}

function isTargetAffected(
  before: ModelState,
  after: ModelState,
  target: SurfaceCoverageTarget,
  touched: ReadonlySet<string>,
  touchedHosts: ReadonlySet<string>,
  phasesChanged: boolean,
  levelsChanged: ReadonlySet<string>,
): boolean {
  if (phasesChanged) return true;
  if ("roomId" in target.target) {
    if (touched.has(target.target.roomId) || touchedHosts.has(target.target.roomId)) return true;
    const room = after.elements[target.target.roomId] ?? before.elements[target.target.roomId];
    if (room?.kind === "space" && room.levelId && levelsChanged.has(room.levelId)) return true;
    if (room?.kind === "room") {
      if (room.placement?.kind === "area" && levelsChanged.has(room.placement.levelId)) return true;
      // Legacy rooms resolve their storey by name. Recheck both sides of a
      // rename, including the creation of a second level with the same name.
      if (!room.placement) {
        for (const id of levelsChanged) {
          const oldLevel = before.elements[id];
          const newLevel = after.elements[id];
          if ((oldLevel?.kind === "level" && oldLevel.name === room.partition?.level)
            || (newLevel?.kind === "level" && newLevel.name === room.partition?.level)) return true;
        }
      }
    }
  } else if (levelsChanged.has(target.target.zone.levelId)) {
    return true;
  }
  for (const id of target.finishIds) {
    if (touched.has(id) || touchedHosts.has(id)) return true;
  }
  return false;
}

/**
 * Enforce opted-in surface coverage targets on the proposed final state of a
 * command or batch. Runs O(1) when the model has no configured targets and
 * O(|touched|) when an edit touches no watched target, finish, level, cutter,
 * or phase.
 */
export function surfaceCoverageRefusal(
  before: ModelState,
  result: ExecuteResult,
  confirmations: readonly SurfaceCoverageConfirmation[] = [],
): ExecuteResult {
  if (!result.ok) return result;
  const after = result.model;
  const afterOrg = organizationOf(after);
  if (afterOrg.surfaceCoverageTargets.length === 0) return result;

  const touched = new Set<string>([...result.changedIds, ...result.removedIds]);
  if (touched.size === 0) return result;

  const touchedHosts = new Set<string>();
  const levelsChanged = new Set<string>();
  let phasesChanged = false;
  let watched = false;
  let hasNonTargetRecordChange = false;

  for (const id of touched) {
    if (afterOrg.surfaceCoverageWatchedIds.has(id)) watched = true;
    const prev = before.elements[id];
    const next = after.elements[id];
    const isTargetOrg = (prev?.kind === "organization" && prev.entry.type === "surface_coverage_target")
      || (next?.kind === "organization" && next.entry.type === "surface_coverage_target");
    if (!isTargetOrg) hasNonTargetRecordChange = true;
    if ((prev?.kind === "organization" && prev.entry.type === "phase")
      || (next?.kind === "organization" && next.entry.type === "phase")) {
      phasesChanged = true;
    }
    if (prev?.kind === "level" || next?.kind === "level") {
      levelsChanged.add(id);
    }
    for (const el of [prev, next]) {
      const hostId = hostIdOf(el);
      if (hostId !== null) {
        touchedHosts.add(hostId);
        if (afterOrg.surfaceCoverageWatchedIds.has(hostId)) watched = true;
      }
    }
  }

  // Configuring or removing a coverage target alone never blocks on pre-existing geometry.
  if (!hasNonTargetRecordChange || (!watched && !phasesChanged && !levelsChanged.size)) return result;

  const byTarget = new Map<string, SurfaceCoverageConfirmation>();
  for (const conf of confirmations) byTarget.set(conf.targetId, conf);

  const persistedExclusions: OrganizationElementRecord[] = [];

  for (const resolved of afterOrg.surfaceCoverageTargets) {
    const target = resolved.entry.target;
    if (!isTargetAffected(before, after, target, touched, touchedHosts, phasesChanged, levelsChanged)) {
      continue;
    }
    const check = evaluateSurfaceCoverage(
      after,
      {
        target: target.target,
        phaseId: target.phaseId,
        finishIds: target.finishIds,
        ...(target.exclusions ? { exclusions: target.exclusions } : {}),
        ...(target.toleranceMm2 !== undefined ? { toleranceMm2: target.toleranceMm2 } : {}),
      },
      { targetId: target.id, allowDeletedFinishIds: true },
    );

    const affectedIds: ElementId[] = target.finishIds.map((id) => asElementId(id));
    if ("roomId" in target.target) affectedIds.unshift(asElementId(target.target.roomId));

    if (check.status === "pass") continue;
    if (check.status === "needs_target" || check.status === "not_verified") {
      return {
        ok: false,
        error: {
          code: "invalid_value",
          message: `Floor-finish coverage for ${targetLabel(target)} could not be verified: ${check.reason}`,
          elementIds: affectedIds,
        },
      };
    }

    const conf = byTarget.get(target.id);
    if (!conf) {
      return {
        ok: false,
        error: {
          code: "invalid_value",
          message: `Floor-finish coverage for ${targetLabel(target)} in phase "${target.phaseId}" leaves ${formatAreaM2(check.uncoveredArea)} uncovered (${check.regions.length} gap${check.regions.length === 1 ? "" : "s"}). Restore full coverage or submit an explicit exclusion confirmation for digest ${check.confirmationDigest}.`,
          elementIds: affectedIds,
        },
      };
    }

    if (conf.digest !== check.confirmationDigest) {
      return {
        ok: false,
        error: {
          code: "conflict",
          message: `Floor-finish coverage confirmation for ${targetLabel(target)} is stale because the target or proposed finish geometry changed. Re-preview coverage and confirm the new digest (${check.confirmationDigest}).`,
          elementIds: affectedIds,
        },
      };
    }

    if (conf.exclusions && conf.exclusions.length > 0) {
      const mergedExclusions = [...(target.exclusions ?? []), ...conf.exclusions];
      const withExclusions = evaluateSurfaceCoverage(
        after,
        {
          target: target.target,
          phaseId: target.phaseId,
          finishIds: target.finishIds,
          exclusions: mergedExclusions,
          ...(target.toleranceMm2 !== undefined ? { toleranceMm2: target.toleranceMm2 } : {}),
        },
        { targetId: target.id, allowDeletedFinishIds: true },
      );
      if (withExclusions.status !== "pass") {
        const detail = withExclusions.status === "fail"
          ? `still leaves ${formatAreaM2(withExclusions.uncoveredArea)} uncovered`
          : withExclusions.status === "not_verified" || withExclusions.status === "needs_target"
            ? withExclusions.reason
            : "coverage did not pass";
        return {
          ok: false,
          error: {
            code: "invalid_value",
            message: `Confirmed exclusion for ${targetLabel(target)} does not cover the gap (${detail}).`,
            elementIds: affectedIds,
          },
        };
      }
      if (conf.persistExclusions === true) {
        if (!peerReads(SURFACE_COVERAGE_TARGETS_FEATURE)) {
          return {
            ok: false,
            error: { code: "invalid_value", message: "Update the model server before saving coverage exclusions.", elementIds: affectedIds },
          };
        }
        // Update the exact record that supplied the target, including records
        // restored from another model. Never derive a second ID on edit.
        const existing = afterOrg.stored.get(resolved.id);
        if (!existing || existing.entry.type !== "surface_coverage_target") {
          return {
            ok: false,
            error: { code: "conflict", message: "Reload the coverage target before saving exclusions.", elementIds: affectedIds },
          };
        }
        persistedExclusions.push({
          ...existing,
          entry: { type: "surface_coverage_target", target: { ...target, exclusions: mergedExclusions } },
        });
      }
    } else if (!conf.reason || conf.reason.trim().length === 0) {
      return {
        ok: false,
        error: {
          code: "invalid_value",
          message: `Floor-finish coverage confirmation for ${targetLabel(target)} requires explicit exclusion polygons or a non-empty reason.`,
          elementIds: affectedIds,
        },
      };
    }
  }

  if (persistedExclusions.length === 0) return result;

  const working = draftElements(after.elements);
  const changedIds = [...result.changedIds];
  const authored = [...result.authored];
  for (const record of persistedExclusions) {
    working[record.id] = record;
    if (!changedIds.includes(record.id)) changedIds.push(record.id);
    authored.push({ elementId: record.id, field: ORG_FIELDS.entry, value: canonicalJson({ entry: record.entry, deleted: false }) });
  }
  return {
    ...result,
    model: { ...after, elements: working },
    changedIds,
    authored,
  };
}
