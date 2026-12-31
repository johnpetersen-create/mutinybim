import { lengthText, unitSystemOf } from "../display-units";
import { flatSlabTopOffsetMm, readableSlab, slabIsSloped } from "../placement/slab-top";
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
  wallsBoundToSlab,
  type ImportPlacementRepairOptions,
  type ImportPlacementRepairPreview,
} from "./placement-repair-core";

/**
 * Preview restoring a raised or lowered top face on one plain horizontal
 * imported slab (#2339). Refuses (fails closed) whenever the slab is not
 * imported, is sloped, has openings/holes/edge thickenings, hosts parts or
 * voids, has walls surface-bound to it, uses unknown units, or requires a
 * shift beyond the 1 m (1000 mm) cap.
 */
export function previewSlabTopRepair(
  model: ModelState,
  elementId: ElementId,
  options?: ImportPlacementRepairOptions,
): ImportPlacementRepairPreview {
  const field = "slab_top" as const;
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
    return refuse(`Element ${elementId} is not a live slab in this model.`);
  }
  if (el.kind !== "slab") {
    return refuse(`Only a plain slab can use slab-top repair; ${elementId} is a ${el.kind}.`);
  }
  if (!ifcGlobalId) {
    return refuse(`Slab ${elementId} was not imported from an IFC file, so an import placement repair is not offered.`);
  }
  if (el.locked) {
    return refuse(`Slab ${elementId} is locked (${el.locked.reason}) and cannot be repaired.`);
  }
  const unitsProblem = repairUnitsProblem(model, options);
  if (unitsProblem) return refuse(unitsProblem);

  const level = resolveRepairLevel(model.elements, el);
  if (!level) {
    return refuse(`Slab ${elementId} does not have a single unambiguous live level to restore its top against.`);
  }

  const p = el.placement;
  if (p !== undefined && p.kind !== "area") {
    return refuse(`Slab ${elementId} uses a ${p.kind} placement rather than a plain area; slab-top repair is not offered.`);
  }
  if (slabIsSloped(el)) {
    return refuse(`Slab ${elementId} is sloped; only a plain flat horizontal slab can be repaired.`);
  }
  const readable = readableSlab(el, "support");
  if (!readable) {
    return refuse(`Slab ${elementId}'s outline or openings could not be verified as a simple flat slab; slab-top repair is not offered.`);
  }
  const holes = p?.kind === "area" ? p.holes : undefined;
  if (holes && holes.length > 0) {
    return refuse(`Slab ${elementId} has ${holes.length} cut opening${holes.length === 1 ? "" : "s"}; restoring its top automatically is not offered.`);
  }
  if (el.edgeThickenings && el.edgeThickenings.length > 0) {
    return refuse(`Slab ${elementId} has ${el.edgeThickenings.length} edge thickening${el.edgeThickenings.length === 1 ? "" : "s"}; restoring its top automatically is not offered.`);
  }

  const dependents = hostedDependentsOf(model.elements, elementId);
  if (dependents.length > 0) {
    return refuse(`Slab ${elementId} hosts ${dependents.length} opening${dependents.length === 1 ? "" : "s"} or standing part${dependents.length === 1 ? "" : "s"}; restoring its top automatically is not offered.`);
  }
  const boundWalls = wallsBoundToSlab(model.elements, elementId);
  if (boundWalls.length > 0) {
    return refuse(`Slab ${elementId} is referenced by ${boundWalls.length} surface-bound wall${boundWalls.length === 1 ? "" : "s"}; restoring its top automatically is not offered.`);
  }

  if (!Number.isFinite(el.thickness) || el.thickness <= 0) {
    return refuse(`Slab ${elementId} does not have a valid positive thickness.`);
  }
  if (p?.kind === "area" && !Number.isFinite(p.offsetMm)) {
    return refuse(`Slab ${elementId} has a non-finite vertical offset.`);
  }

  const target = resolveRepairTarget(model, level.elevationMm, options);
  if (!target.ok) return refuse(target.reason);

  const currentOffsetMm = roundRepairMm(flatSlabTopOffsetMm(el));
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
    return refuse(`Slab ${elementId}'s top is already at the target elevation (${repairLength(currentElevationMm, model)}).`, metrics);
  }
  if (Math.abs(deltaMm) > target.maxDeltaMm) {
    return refuse(
      `Slab ${elementId}'s top is ${lengthText(Math.abs(deltaMm), units)} from the target elevation, which exceeds the ${lengthText(target.maxDeltaMm, units)} review cap.`,
      metrics,
    );
  }

  const elementFingerprint = placementRepairFingerprint(model, elementId);
  if (!elementFingerprint) {
    return refuse(`Could not fingerprint slab ${elementId} for review.`, metrics);
  }

  const outline = (p?.kind === "area" && p.outline.length >= 3 ? p.outline : readable.outline).map((q) => ({ x: q.x, y: q.y }));
  const command = {
    type: "set_element_placement" as const,
    elementId,
    placement: {
      kind: "area" as const,
      levelId: level.id,
      outline,
      offsetMm: target.targetOffsetMm,
      vertical: "top" as const,
      ...(p?.kind === "area" && p.spanDirectionDeg !== undefined ? { spanDirectionDeg: p.spanDirectionDeg } : {}),
    },
  };

  const direction = deltaMm > 0 ? "Raise" : "Lower";
  const summary = `${direction} slab ${elementId} top by ${lengthText(Math.abs(deltaMm), units)} (from ${repairLength(currentElevationMm, model)} to ${repairLength(target.targetElevationMm, model)} on ${level.name}).`;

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
