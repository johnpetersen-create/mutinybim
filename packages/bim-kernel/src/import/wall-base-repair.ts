import { lengthText, unitSystemOf } from "../display-units";
import { isLiveElement } from "../store";
import type { ElementId, ModelState } from "../types";
import {
  IMPORT_PLACEMENT_REPAIR_MIN_DELTA_MM,
  hostedDependentsOf,
  importedIfcGlobalId,
  placementRepairFingerprint,
  repairLength,
  repairUnitsProblem,
  resolveRepairLevel,
  resolveRepairTarget,
  roundRepairMm,
  type ImportPlacementRepairOptions,
  type ImportPlacementRepairPreview,
} from "./placement-repair-core";

/**
 * Preview restoring a raised or lowered base on one plain imported wall (#2339).
 * Refuses (fails closed) whenever the wall is not imported, has hosted openings
 * or parts, has wall cuts/recesses, has a sloped/stepped profile or surface
 * binding, uses unknown units, or requires a shift beyond the 1 m (1000 mm) cap.
 */
export function previewWallBaseRepair(
  model: ModelState,
  elementId: ElementId,
  options?: ImportPlacementRepairOptions,
): ImportPlacementRepairPreview {
  const field = "wall_base" as const;
  const el = model.elements[elementId];
  const ifcGlobalId = el ? importedIfcGlobalId(el) : null;
  const units = unitSystemOf(model);
  const refuse = (reason: string, extra?: {
    readonly currentOffsetMm?: number;
    readonly targetOffsetMm?: number;
    readonly currentElevationMm?: number;
    readonly targetElevationMm?: number;
    readonly deltaMm?: number;
  }): ImportPlacementRepairPreview => ({
    status: "not_offered",
    field,
    elementId,
    ifcGlobalId,
    reason,
    ...extra,
  });

  if (!el || !isLiveElement(el)) {
    return refuse(`Element ${elementId} is not a live wall in this model.`);
  }
  if (el.kind !== "wall") {
    return refuse(`Only a plain wall can use wall-base repair; ${elementId} is a ${el.kind}.`);
  }
  if (!ifcGlobalId) {
    return refuse(`Wall ${elementId} was not imported from an IFC file, so an import placement repair is not offered.`);
  }
  if (el.locked) {
    return refuse(`Wall ${elementId} is locked (${el.locked.reason}) and cannot be repaired.`);
  }
  const unitsProblem = repairUnitsProblem(model, options);
  if (unitsProblem) return refuse(unitsProblem);

  const level = resolveRepairLevel(model.elements, el);
  if (!level) {
    return refuse(`Wall ${elementId} does not have a single unambiguous live level to restore its base against.`);
  }

  const p = el.placement;
  if (p !== undefined && p.kind !== "line") {
    return refuse(`Wall ${elementId} uses a ${p.kind} placement rather than a plain straight line; wall-base repair is not offered.`);
  }
  if (el.bodyProfile && el.bodyProfile.length > 0) {
    return refuse(`Wall ${elementId} has a sloped or stepped body profile; only a plain flat-base wall can be repaired.`);
  }
  if (p?.baseSurface || p?.topSurface) {
    return refuse(`Wall ${elementId} is bound to a surface; detach the surface binding before changing its base.`);
  }
  if (p?.rollDeg !== undefined && Math.abs(p.rollDeg) > 1e-6) {
    return refuse(`Wall ${elementId} is rolled (${p.rollDeg} deg); only a plumb plain wall can be repaired.`);
  }
  if (el.cuts && el.cuts.length > 0) {
    return refuse(`Wall ${elementId} has ${el.cuts.length} wall cut${el.cuts.length === 1 ? "" : "s"} or recess${el.cuts.length === 1 ? "" : "es"}; restoring its base automatically is not offered.`);
  }

  const dependents = hostedDependentsOf(model.elements, elementId);
  if (dependents.length > 0) {
    return refuse(`Wall ${elementId} hosts ${dependents.length} opening${dependents.length === 1 ? "" : "s"} or mounted part${dependents.length === 1 ? "" : "s"}; restoring its base automatically is not offered.`);
  }

  const startOffsetMm = p ? p.startOffsetMm : 0;
  const endOffsetMm = p ? p.endOffsetMm : 0;
  if (!Number.isFinite(startOffsetMm) || !Number.isFinite(endOffsetMm) || !Number.isFinite(el.height)) {
    return refuse(`Wall ${elementId} has non-finite elevation or height values.`);
  }
  if (Math.abs(startOffsetMm - endOffsetMm) > 1e-6) {
    return refuse(`Wall ${elementId} has a sloped base (${repairLength(startOffsetMm, model)} to ${repairLength(endOffsetMm, model)}); only a flat wall base can be repaired.`);
  }

  const target = resolveRepairTarget(model, level.elevationMm, options);
  if (!target.ok) return refuse(target.reason);

  const currentOffsetMm = roundRepairMm(startOffsetMm);
  const currentElevationMm = roundRepairMm(level.elevationMm + currentOffsetMm);
  const deltaMm = roundRepairMm(target.targetOffsetMm - currentOffsetMm);
  const metrics = {
    currentOffsetMm,
    targetOffsetMm: target.targetOffsetMm,
    currentElevationMm,
    targetElevationMm: target.targetElevationMm,
    deltaMm,
  };

  if (Math.abs(deltaMm) < IMPORT_PLACEMENT_REPAIR_MIN_DELTA_MM) {
    return refuse(`Wall ${elementId}'s base is already at the target elevation (${repairLength(currentElevationMm, model)}).`, metrics);
  }
  if (Math.abs(deltaMm) > target.maxDeltaMm) {
    return refuse(
      `Wall ${elementId}'s base is ${lengthText(Math.abs(deltaMm), units)} from the target elevation, which exceeds the ${lengthText(target.maxDeltaMm, units)} review cap.`,
      metrics,
    );
  }

  if (p?.topLevelId !== undefined) {
    const topLevel = model.elements[p.topLevelId];
    if (topLevel?.kind !== "level" || !isLiveElement(topLevel)) {
      return refuse(`Wall ${elementId}'s top level ${p.topLevelId} is missing, so its height after moving the base cannot be verified.`, metrics);
    }
    const topElevationMm = topLevel.elevationMm + (p.topOffsetMm ?? 0);
    if (topElevationMm - target.targetElevationMm < 1) {
      return refuse(`Moving wall ${elementId}'s base to ${repairLength(target.targetElevationMm, model)} would place its base at or above its top (${repairLength(topElevationMm, model)}).`, metrics);
    }
  }

  const elementFingerprint = placementRepairFingerprint(model, elementId);
  if (!elementFingerprint) {
    return refuse(`Could not fingerprint wall ${elementId} for review.`, metrics);
  }

  const command = {
    type: "set_element_placement" as const,
    elementId,
    placement: {
      kind: "line" as const,
      levelId: level.id,
      start: p ? { ...p.start } : { ...el.start },
      end: p ? { ...p.end } : { ...el.end },
      startOffsetMm: target.targetOffsetMm,
      endOffsetMm: target.targetOffsetMm,
      lateral: p?.lateral ?? ("center" as const),
      vertical: p?.vertical ?? ("bottom" as const),
      ...(p?.topLevelId !== undefined ? { topLevelId: p.topLevelId } : {}),
      ...(p?.topOffsetMm !== undefined ? { topOffsetMm: p.topOffsetMm } : {}),
    },
  };

  const direction = deltaMm > 0 ? "Raise" : "Lower";
  const summary = `${direction} wall ${elementId} base by ${lengthText(Math.abs(deltaMm), units)} (from ${repairLength(currentElevationMm, model)} to ${repairLength(target.targetElevationMm, model)} on ${level.name}).`;

  return {
    status: "proposed",
    field,
    elementId,
    ifcGlobalId,
    levelId: level.id,
    levelName: level.name,
    currentOffsetMm,
    targetOffsetMm: target.targetOffsetMm,
    currentElevationMm,
    targetElevationMm: target.targetElevationMm,
    deltaMm,
    maxDeltaMm: target.maxDeltaMm,
    command,
    basis: {
      modelId: model.modelId,
      baseRevision: model.revision,
      elementId,
      field,
      levelId: level.id,
      levelElevationMm: level.elevationMm,
      elementFingerprint,
    },
    summary,
  };
}
