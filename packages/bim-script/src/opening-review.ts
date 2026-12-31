// SPDX-License-Identifier: Apache-2.0
import {
  openingReviewSchedule,
  planOpeningReview as planKernelOpeningReview,
  type Command,
  type ModelState,
  type OpeningInterfaceCenterMm,
  type OpeningInterfaceRequestMm,
  type OpeningReviewPlanSpec,
  type OpeningReviewSchedule,
  type ReviewedOpeningInterfaceRequest,
  type ReviewedOpeningRow,
} from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError } from "./context";
import { refuseExtraUnit } from "./length-option";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

export {
  openingReviewSchedule,
  type OpeningInterfaceCenterMm,
  type OpeningReviewSchedule,
  type ReviewedOpeningInterfaceRequest,
  type ReviewedOpeningRow,
};

export interface OpeningInterfaceCenterSpec {
  readonly x: Measure;
  readonly y: Measure;
  /** Optional centre elevation (when specified explicitly). */
  readonly z?: Measure;
}

export interface OpeningInterfaceRequestSpec {
  /** Optional equipment element served by or passing through this opening (pinned for staleness). */
  readonly equipmentId?: string;
  /** Optional run element passing through this opening (pinned for staleness). */
  readonly runId?: string;
  /** Optional additional passing element ids (pinned for staleness). */
  readonly passingElementIds?: readonly string[];
  /** Optional requested centre of the interface opening. */
  readonly center?: OpeningInterfaceCenterSpec;
  /** Requested rectangular opening width (pair with `height`, mutually exclusive with `diameter`). */
  readonly width?: Measure;
  /** Requested rectangular opening height (pair with `width`, mutually exclusive with `diameter`). */
  readonly height?: Measure;
  /** Requested round opening diameter (mutually exclusive with `width` and `height`). */
  readonly diameter?: Measure;
  /** Explicit requested placement/size tolerance (never guessed). */
  readonly tolerance: Measure;
}

export interface OpeningReviewSpec {
  readonly id?: string;
  readonly openingId: string;
  readonly owner: string;
  readonly decidedBy: string;
  readonly reason: string;
  readonly disposition: "proposed" | "accepted";
  readonly drawingId?: string;
  readonly relatedElementIds?: readonly string[];
  /** Optional opening interface request: passing equipment/run, requested centre, size and explicit tolerance. */
  readonly interfaceRequest?: OpeningInterfaceRequestSpec;
  /** Optional named party responsible for furnishing/installing the sleeve (trimmed non-empty string). */
  readonly sleeveOwner?: string;
  /** Optional named party responsible for furnishing/installing the firestop (trimmed non-empty string). */
  readonly firestopOwner?: string;
  /** Records a new decision in place of this exact earlier review, without discarding history. */
  readonly replaces?: string;
}

const OPENING_REVIEW_OPTIONS = knownOptionKeys<OpeningReviewSpec>({
  id: true,
  openingId: true,
  owner: true,
  decidedBy: true,
  reason: true,
  disposition: true,
  drawingId: true,
  relatedElementIds: true,
  interfaceRequest: true,
  sleeveOwner: true,
  firestopOwner: true,
  replaces: true,
});

const INTERFACE_REQUEST_OPTIONS = knownOptionKeys<OpeningInterfaceRequestSpec>({
  equipmentId: true,
  runId: true,
  passingElementIds: true,
  center: true,
  width: true,
  height: true,
  diameter: true,
  tolerance: true,
});

const INTERFACE_CENTER_OPTIONS = knownOptionKeys<OpeningInterfaceCenterSpec>({
  x: true,
  y: true,
  z: true,
});

const MEASURE_OPTIONS = knownOptionKeys<Measure>({ kind: true, value: true });

function lengthMm(value: unknown, what: string): number {
  if (!value || typeof value !== "object") throw new ScriptRunError(`${what} must be a length measure (e.g. units.mm(25)).`);
  refuseExtraUnit(value as { readonly kind?: unknown }, what);
  assertKnownOptions(value as Measure, MEASURE_OPTIONS, what);
  const m = value as Measure;
  if (m.kind !== "length") throw new ScriptRunError(`${what} must be a length measure, got ${String(m.kind)}.`);
  const amount = m.value;
  if (typeof amount !== "number" || !Number.isFinite(amount)) throw new ScriptRunError(`${what} must be a finite length.`);
  return measureIn({ kind: "length", value: amount }, "mm");
}

function toKernelInterfaceRequest(raw: OpeningInterfaceRequestSpec): OpeningInterfaceRequestMm {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ScriptRunError("documents.recordOpeningReview.interfaceRequest must be an object.");
  }
  assertKnownOptions(raw, INTERFACE_REQUEST_OPTIONS, "documents.recordOpeningReview.interfaceRequest");
  const { equipmentId, runId, passingElementIds, center, width, height, diameter, tolerance } = raw;
  const label = "documents.recordOpeningReview.interfaceRequest";
  let centerMm: OpeningInterfaceCenterMm | undefined;
  if (center !== undefined) {
    if (!center || typeof center !== "object" || Array.isArray(center)) {
      throw new ScriptRunError(`${label}.center must be an object with x and y length measures.`);
    }
    assertKnownOptions(center, INTERFACE_CENTER_OPTIONS, `${label}.center`);
    const { x, y, z } = center;
    centerMm = {
      x: lengthMm(x, `${label}.center.x`),
      y: lengthMm(y, `${label}.center.y`),
      ...(z !== undefined ? { z: lengthMm(z, `${label}.center.z`) } : {}),
    };
  }
  if (tolerance === undefined) {
    throw new ScriptRunError(`Specify an explicit tolerance in ${label}.tolerance (e.g. units.mm(25)).`);
  }
  const rawPassing: unknown = passingElementIds;
  if (rawPassing !== undefined && !Array.isArray(rawPassing)) {
    throw new ScriptRunError(`${label}.passingElementIds must be a list of element ids.`);
  }
  return {
    ...(equipmentId !== undefined ? { equipmentId } : {}),
    ...(runId !== undefined ? { runId } : {}),
    ...(passingElementIds !== undefined ? { passingElementIds: [...passingElementIds] } : {}),
    ...(centerMm !== undefined ? { centerMm } : {}),
    ...(width !== undefined ? { widthMm: lengthMm(width, `${label}.width`) } : {}),
    ...(height !== undefined ? { heightMm: lengthMm(height, `${label}.height`) } : {}),
    ...(diameter !== undefined ? { diameterMm: lengthMm(diameter, `${label}.diameter`) } : {}),
    toleranceMm: lengthMm(tolerance, `${label}.tolerance`),
  };
}

/** Validate top-level and nested option keys before reading the model. */
export function prepareOpeningReviewPlan(spec: OpeningReviewSpec): { readonly id?: string; readonly kernelSpec: OpeningReviewPlanSpec } {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError("documents.recordOpeningReview requires an options object.");
  }
  assertKnownOptions(spec, OPENING_REVIEW_OPTIONS, "documents.recordOpeningReview");
  const {
    id, openingId, owner, decidedBy, reason, disposition, drawingId, relatedElementIds,
    interfaceRequest, sleeveOwner, firestopOwner, replaces,
  } = spec;
  const kernelSpec: OpeningReviewPlanSpec = {
    openingId,
    owner,
    decidedBy,
    reason,
    disposition,
    ...(drawingId !== undefined ? { drawingId } : {}),
    ...(relatedElementIds !== undefined ? { relatedElementIds: [...relatedElementIds] } : {}),
    ...(interfaceRequest !== undefined ? { interfaceRequest: toKernelInterfaceRequest(interfaceRequest) } : {}),
    ...(sleeveOwner !== undefined ? { sleeveOwner } : {}),
    ...(firestopOwner !== undefined ? { firestopOwner } : {}),
    ...(replaces !== undefined ? { replaces } : {}),
  };
  return { ...(id !== undefined ? { id } : {}), kernelSpec };
}

/** Reuse the normal Storybook decision and supersession commands. No opening or permission changes. */
export function planOpeningReview(model: ModelState, id: string, spec: OpeningReviewSpec): Command {
  const { kernelSpec } = prepareOpeningReviewPlan(spec);
  return planKernelOpeningReview(model, id, kernelSpec);
}

/** Plan from an already-validated kernel spec (reads every spec property only once). */
export function planPreparedOpeningReview(model: ModelState, id: string, kernelSpec: OpeningReviewPlanSpec): Command {
  return planKernelOpeningReview(model, id, kernelSpec);
}
