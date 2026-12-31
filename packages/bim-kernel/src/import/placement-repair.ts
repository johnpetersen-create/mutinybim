import { canonicalJson } from "../canonical";
import { asElementId, type ElementId, type ModelState } from "../types";
import {
  placementRepairFingerprint,
  type ImportPlacementRepairField,
  type ImportPlacementRepairOptions,
  type ImportPlacementRepairPreview,
  type ImportPlacementRepairProposed,
  type PlacementRepairVerification,
} from "./placement-repair-core";
import { previewSlabTopRepair } from "./slab-top-repair";
import { previewWallBaseRepair } from "./wall-base-repair";

export {
  IMPORT_PLACEMENT_REPAIR_MAX_DELTA_MM,
  IMPORT_PLACEMENT_REPAIR_MIN_DELTA_MM,
  hostedDependentsOf,
  hostedPartsForElement,
  placementRepairFingerprint,
  type ImportPlacementRepairBasis,
  type ImportPlacementRepairCommand,
  type ImportPlacementRepairField,
  type ImportPlacementRepairNotOffered,
  type ImportPlacementRepairOptions,
  type ImportPlacementRepairPreview,
  type ImportPlacementRepairProposed,
  type PlacementRepairVerification,
} from "./placement-repair-core";

/**
 * Preview restoring an imported wall base or slab top on `model` without
 * mutating state. Dispatches to `previewWallBaseRepair` or
 * `previewSlabTopRepair`.
 */
export function previewImportedPlacementRepair(
  model: ModelState,
  elementId: ElementId | string,
  field: ImportPlacementRepairField,
  options?: ImportPlacementRepairOptions,
): ImportPlacementRepairPreview {
  const id = asElementId(elementId);
  return field === "wall_base"
    ? previewWallBaseRepair(model, id, options)
    : previewSlabTopRepair(model, id, options);
}

/**
 * Verify that a previously reviewed placement repair preview still matches the
 * current model branch, revision, element state, and safety guards. Fails
 * closed with a plain-word reason whenever the branch moved or the element changed.
 */
export function verifyPlacementRepairPreview(
  model: ModelState,
  preview: ImportPlacementRepairProposed,
): PlacementRepairVerification {
  const { basis } = preview;
  if (model.modelId !== basis.modelId) {
    return {
      ok: false,
      reason: `The active model changed since this repair was previewed (${basis.modelId} -> ${model.modelId}). Preview the repair again.`,
    };
  }
  if (model.revision !== basis.baseRevision) {
    return {
      ok: false,
      reason: `The branch moved from revision ${basis.baseRevision} to ${model.revision} since this repair was previewed. Preview the repair again.`,
    };
  }
  const currentFingerprint = placementRepairFingerprint(model, basis.elementId);
  if (currentFingerprint === null) {
    return {
      ok: false,
      reason: `Element ${basis.elementId} is no longer present in this branch. Preview the repair again.`,
    };
  }
  if (currentFingerprint !== basis.elementFingerprint) {
    return {
      ok: false,
      reason: `Element ${basis.elementId} or its level changed since this repair was previewed. Preview the repair again.`,
    };
  }
  const rechecked = previewImportedPlacementRepair(model, basis.elementId, basis.field, {
    targetOffsetMm: preview.targetOffsetMm,
    maxDeltaMm: preview.maxDeltaMm,
  });
  if (rechecked.status !== "proposed") {
    return { ok: false, reason: `${rechecked.reason} Preview the repair again.` };
  }
  if (canonicalJson(rechecked.command) !== canonicalJson(preview.command)) {
    return {
      ok: false,
      reason: `The placement edit for ${basis.elementId} no longer matches the reviewed preview. Preview the repair again.`,
    };
  }
  return { ok: true };
}
