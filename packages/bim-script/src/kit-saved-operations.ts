import {
  elementsOfKind,
  isReadonlyArray,
  savedOperationSchema,
  type SavedOperation,
  type SavedOperationDestination,
  type SavedOperationPayload,
  type SavedOperationStep,
} from "@permitzip/bim-kernel";
import {
  DEFAULT_SAVED_OPERATION_TOLERANCE_MM,
  evaluateModelSavedOperations,
  linkedIndexesFromSources,
  type SavedOperationEvaluation,
} from "@permitzip/bim-lint";
import { measureIn, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import { refuseExtraUnit } from "./length-option";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { sliceHoldsAll } from "./slice";
import { onWorking, ScriptBuildError, sliceOf } from "./working";

export interface SaveOperationPayloadSpec {
  readonly length: Measure;
  readonly width: Measure;
  readonly height: Measure;
  readonly startOffset?: readonly [Measure, Measure, Measure];
}

export interface SaveOperationStepSpec {
  readonly label?: string;
  readonly delta: readonly [Measure, Measure, Measure];
  readonly frame?: "local" | "world";
  readonly removedElementIds?: readonly string[];
}

export type SaveOperationDestinationSpec =
  | { readonly kind: "element"; readonly elementId: string }
  | { readonly kind: "point"; readonly point: readonly [Measure, Measure, Measure]; readonly tolerance?: Measure };

export interface SaveOperationSpec {
  readonly partId: string;
  readonly id?: string;
  readonly name: string;
  readonly payload?: SaveOperationPayloadSpec;
  readonly steps: readonly SaveOperationStepSpec[];
  readonly destination?: SaveOperationDestinationSpec;
}

export interface SavedOperationSummary {
  readonly partId: string;
  readonly operationId: string;
  readonly name: string;
  readonly stepCount: number;
  readonly removedElementIds: readonly string[];
  readonly destinationElementId: string | null;
}

export interface SavedOperationEntry {
  readonly partId: string;
  readonly partName: string;
  readonly operation: SavedOperation;
}

export interface CheckOperationsSpec {
  readonly partId?: string;
  readonly operationId?: string;
  readonly tolerance?: Measure;
  readonly includeLinked?: boolean;
}

export interface SavedOperationsReport {
  readonly revision: number;
  readonly summary: {
    readonly total: number;
    readonly clear: number;
    readonly blocked: number;
    readonly unchecked: number;
  };
  readonly operations: readonly SavedOperationEvaluation[];
}

const SAVE_OPTIONS = knownOptionKeys<SaveOperationSpec>({
  partId: true,
  id: true,
  name: true,
  payload: true,
  steps: true,
  destination: true,
});
const PAYLOAD_OPTIONS = knownOptionKeys<SaveOperationPayloadSpec>({
  length: true,
  width: true,
  height: true,
  startOffset: true,
});
const STEP_OPTIONS = knownOptionKeys<SaveOperationStepSpec>({
  label: true,
  delta: true,
  frame: true,
  removedElementIds: true,
});
const ELEMENT_DESTINATION_OPTIONS = knownOptionKeys<Extract<SaveOperationDestinationSpec, { kind: "element" }>>({ kind: true, elementId: true });
const POINT_DESTINATION_OPTIONS = knownOptionKeys<Extract<SaveOperationDestinationSpec, { kind: "point" }>>({ kind: true, point: true, tolerance: true });
const CHECK_OPTIONS = knownOptionKeys<CheckOperationsSpec>({
  partId: true,
  operationId: true,
  tolerance: true,
  includeLinked: true,
});

function toMm(value: Measure, label: string): number {
  refuseExtraUnit(value, label);
  if (!value || value.kind !== "length" || !Number.isFinite(value.value)) {
    throw new ScriptBuildError(`${label}: supply a finite length such as units.mm(600) or units.ft(2).`);
  }
  const mm = measureIn({ kind: "length", value: value.value }, "mm");
  if (!Number.isFinite(mm)) {
    throw new ScriptBuildError(`${label}: supply a finite length.`);
  }
  return Math.round(mm * 1000) / 1000;
}

function toVec3Mm(tuple: readonly [Measure, Measure, Measure], label: string): [number, number, number] {
  if (!Array.isArray(tuple) || tuple.length !== 3) {
    throw new ScriptBuildError(`${label}: supply a 3-element length tuple [dx, dy, dz].`);
  }
  return [toMm(tuple[0], `${label}[0]`), toMm(tuple[1], `${label}[1]`), toMm(tuple[2], `${label}[2]`)];
}

function slugifyOperationId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug ? `op-${slug}` : "op-1";
}

function buildPayload(spec: SaveOperationPayloadSpec): SavedOperationPayload {
  assertKnownOptions(spec, PAYLOAD_OPTIONS, "checks.saveOperation payload");
  return {
    lengthMm: toMm(spec.length, "checks.saveOperation payload.length"),
    widthMm: toMm(spec.width, "checks.saveOperation payload.width"),
    heightMm: toMm(spec.height, "checks.saveOperation payload.height"),
    ...(spec.startOffset ? { startOffsetMm: toVec3Mm(spec.startOffset, "checks.saveOperation payload.startOffset") } : {}),
  };
}

function buildDestination(spec: SaveOperationDestinationSpec): SavedOperationDestination {
  if (!spec || typeof spec !== "object") {
    throw new ScriptBuildError("checks.saveOperation: destination must be an object.");
  }
  if (spec.kind === "element") {
    assertKnownOptions(spec, ELEMENT_DESTINATION_OPTIONS, "checks.saveOperation destination");
    if (typeof spec.elementId !== "string" || !spec.elementId.trim()) {
      throw new ScriptBuildError("checks.saveOperation: destination.elementId must be a non-empty string.");
    }
    return { kind: "element", elementId: spec.elementId.trim() };
  }
  if (spec.kind === "point") {
    assertKnownOptions(spec, POINT_DESTINATION_OPTIONS, "checks.saveOperation destination");
    return {
      kind: "point",
      pointMm: toVec3Mm(spec.point, "checks.saveOperation destination.point"),
      ...(spec.tolerance !== undefined ? { toleranceMm: toMm(spec.tolerance, "checks.saveOperation destination.tolerance") } : {}),
    };
  }
  throw new ScriptBuildError('checks.saveOperation: destination.kind must be "element" or "point".');
}

export function saveOperation(ctx: ScriptContext, spec: SaveOperationSpec): SavedOperationSummary {
  assertKnownOptions(spec, SAVE_OPTIONS, "checks.saveOperation");
  if (typeof spec.partId !== "string" || !spec.partId.trim()) {
    throw new ScriptBuildError("checks.saveOperation: partId must be a non-empty string.");
  }
  if (typeof spec.name !== "string" || !spec.name.trim()) {
    throw new ScriptBuildError("checks.saveOperation: name must be a non-empty string.");
  }
  if (!isReadonlyArray(spec.steps) || spec.steps.length === 0) {
    throw new ScriptBuildError("checks.saveOperation: steps must contain at least one 3D move step.");
  }
  const rawSteps: readonly SaveOperationStepSpec[] = spec.steps;
  const steps: SavedOperationStep[] = rawSteps.map((step, i) => {
    assertKnownOptions(step, STEP_OPTIONS, `checks.saveOperation steps[${i}]`);
    return {
      ...(step.label !== undefined ? { label: step.label } : {}),
      deltaMm: toVec3Mm(step.delta, `checks.saveOperation steps[${i}].delta`),
      ...(step.frame !== undefined ? { frame: step.frame } : {}),
      ...(step.removedElementIds !== undefined ? { removedElementIds: [...step.removedElementIds] } : {}),
    };
  });
  const operationId = spec.id?.trim() || slugifyOperationId(spec.name);
  const rawOperation: SavedOperation = {
    id: operationId,
    name: spec.name.trim(),
    ...(spec.payload ? { payload: buildPayload(spec.payload) } : {}),
    steps,
    ...(spec.destination ? { destination: buildDestination(spec.destination) } : {}),
  };
  const parsed = savedOperationSchema.safeParse(rawOperation);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ScriptBuildError(`checks.saveOperation: ${issue ? `${issue.path.join(".") || "operation"}: ${issue.message}` : "invalid operation"}.`);
  }
  const partId = spec.partId.trim();
  ctx.edit({ type: "set_saved_operation", partId, operation: parsed.data });
  const removed = new Set(parsed.data.steps.flatMap((step) => step.removedElementIds ?? []));
  const destId = parsed.data.destination?.kind === "element" ? parsed.data.destination.elementId : null;
  return {
    partId,
    operationId: parsed.data.id,
    name: parsed.data.name,
    stepCount: parsed.data.steps.length,
    removedElementIds: [...removed].sort(),
    destinationElementId: destId,
  };
}

export function removeOperation(ctx: ScriptContext, partId: string, operationId: string): void {
  if (typeof partId !== "string" || !partId.trim()) {
    throw new ScriptBuildError("checks.removeOperation: partId must be a non-empty string.");
  }
  if (typeof operationId !== "string" || !operationId.trim()) {
    throw new ScriptBuildError("checks.removeOperation: operationId must be a non-empty string.");
  }
  ctx.edit({ type: "remove_saved_operation", partId: partId.trim(), operationId: operationId.trim() });
}

export function listOperations(ctx: ScriptContext, partId?: string): readonly SavedOperationEntry[] {
  return onWorking(ctx, "checks.listOperations", (model) => {
    const entries: SavedOperationEntry[] = [];
    for (const part of elementsOfKind(model.elements, "part")) {
      if (partId !== undefined && part.id !== partId) continue;
      if (!part.savedOperations?.length) continue;
      const partName = part.mark || part.id;
      for (const operation of part.savedOperations) {
        entries.push({ partId: part.id, partName, operation });
      }
    }
    return entries;
  });
}

export function checkOperations(ctx: ScriptContext, spec: CheckOperationsSpec = {}): SavedOperationsReport {
  assertKnownOptions(spec, CHECK_OPTIONS, "checks.checkOperations");
  const toleranceMm = spec.tolerance !== undefined
    ? toMm(spec.tolerance, "checks.checkOperations tolerance")
    : DEFAULT_SAVED_OPERATION_TOLERANCE_MM;
  const slice = sliceOf(ctx);
  const partial = slice !== undefined && !sliceHoldsAll(slice);
  const linked = slice?.linkedSources ? linkedIndexesFromSources(slice.linkedSources) : [];
  return onWorking(ctx, "checks.checkOperations", (model) => {
    const operations = evaluateModelSavedOperations(model, {
      ...(spec.partId !== undefined ? { partId: spec.partId } : {}),
      ...(spec.operationId !== undefined ? { operationId: spec.operationId } : {}),
      includeLinked: spec.includeLinked ?? true,
      linked,
      toleranceMm,
      partial,
    });
    let clear = 0;
    let blocked = 0;
    let unchecked = 0;
    for (const op of operations) {
      if (op.status === "clear") clear += 1;
      else if (op.status === "blocked") blocked += 1;
      else unchecked += 1;
    }
    return {
      revision: Number(model.revision),
      summary: { total: operations.length, clear, blocked, unchecked },
      operations,
    };
  });
}
