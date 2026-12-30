import { z } from "zod";
import { ELEMENT_ID_MAX_LENGTH } from "./ids";
import { mountBox } from "./part-mount";
import { localBounds, partToWorld, resolveGeometry, type Vec3 } from "./parts";
import { partBaseMm } from "./spatial";
import type { ModelState, PartInstance, Vec2 } from "./types";

/**
 * Saved 3D straight-line motion sequences stored on a placed part.
 *
 * Domain-neutral kernel representation: what moves (payload dimensions or the
 * subject's own body), the ordered 3D straight-line displacements, what
 * referenced elements are temporarily cleared out of the way on each step, and
 * an optional target element or point where the payload ends up.
 */
export const PARTS_SAVED_OPERATIONS_FEATURE = "parts:saved_operations";

export const MAX_SAVED_OPERATIONS_PER_PART = 16;
export const MAX_SAVED_OPERATION_STEPS = 32;
export const MAX_STEP_REMOVED_ELEMENTS = 32;
export const MAX_OPERATION_STEP_MM = 100_000;
export const MAX_OPERATION_PAYLOAD_MM = 50_000;

const idSchema = z.string().min(1).max(ELEMENT_ID_MAX_LENGTH);
const operationIdSchema = z.string().min(1).max(80).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/);
const vec3OffsetSchema = z.tuple([
  z.number().finite().min(-MAX_OPERATION_STEP_MM).max(MAX_OPERATION_STEP_MM),
  z.number().finite().min(-MAX_OPERATION_STEP_MM).max(MAX_OPERATION_STEP_MM),
  z.number().finite().min(-MAX_OPERATION_STEP_MM).max(MAX_OPERATION_STEP_MM),
]);
const vec3WorldSchema = z.tuple([
  z.number().finite().min(-100_000_000).max(100_000_000),
  z.number().finite().min(-100_000_000).max(100_000_000),
  z.number().finite().min(-100_000_000).max(100_000_000),
]);

export const savedOperationPayloadSchema = z.object({
  /** Dimension along the subject's local X axis, mm. */
  lengthMm: z.number().finite().positive().max(MAX_OPERATION_PAYLOAD_MM),
  /** Dimension along the subject's local Y axis, mm. */
  widthMm: z.number().finite().positive().max(MAX_OPERATION_PAYLOAD_MM),
  /** Vertical dimension along world Z, mm. */
  heightMm: z.number().finite().positive().max(MAX_OPERATION_PAYLOAD_MM),
  /** Starting payload center offset in the subject's local frame (relative to insertion point and base elevation), mm. */
  startOffsetMm: vec3OffsetSchema.optional(),
}).strict();
export type SavedOperationPayload = z.infer<typeof savedOperationPayloadSchema>;

export const savedOperationStepSchema = z.object({
  /** Optional short label describing this step. */
  label: z.string().trim().min(1).max(120).optional(),
  /** Straight-line 3D translation vector [dx, dy, dz] in mm. */
  deltaMm: vec3OffsetSchema,
  /** Coordinate frame of `deltaMm`: `"local"` (subject rotated XY + world Z, default) or `"world"`. */
  frame: z.enum(["local", "world"]).optional(),
  /** Element IDs temporarily removed or opened out of the way during this step. */
  removedElementIds: z.array(idSchema).max(MAX_STEP_REMOVED_ELEMENTS).optional(),
}).strict().refine(
  (s) => Math.hypot(s.deltaMm[0], s.deltaMm[1], s.deltaMm[2]) > 1e-6,
  "Each step must move by a non-zero distance.",
).refine(
  (s) => !s.removedElementIds || new Set(s.removedElementIds).size === s.removedElementIds.length,
  "removedElementIds must not contain duplicates.",
);
export type SavedOperationStep = z.infer<typeof savedOperationStepSchema>;

export const savedOperationDestinationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("element"),
    elementId: idSchema,
  }).strict(),
  z.object({
    kind: z.literal("point"),
    pointMm: vec3WorldSchema,
    toleranceMm: z.number().finite().min(0).max(10_000).optional(),
  }).strict(),
]);
export type SavedOperationDestination = z.infer<typeof savedOperationDestinationSchema>;

export const savedOperationSchema = z.object({
  id: operationIdSchema,
  name: z.string().trim().min(1).max(160),
  payload: savedOperationPayloadSchema.optional(),
  steps: z.array(savedOperationStepSchema).min(1).max(MAX_SAVED_OPERATION_STEPS),
  destination: savedOperationDestinationSchema.optional(),
}).strict();
export type SavedOperation = z.infer<typeof savedOperationSchema>;

export const savedOperationsListSchema = z.array(savedOperationSchema).max(MAX_SAVED_OPERATIONS_PER_PART).refine(
  (ops) => new Set(ops.map((o) => o.id)).size === ops.length,
  "Saved operation ids on one part must be unique.",
);

export interface SavedOperationBox {
  readonly min: Vec3;
  readonly max: Vec3;
}

export interface ResolvedSavedOperationStep {
  readonly index: number;
  readonly stepNumber: number;
  readonly label: string;
  readonly startCenterMm: Vec3;
  readonly endCenterMm: Vec3;
  readonly worldDeltaMm: Vec3;
  readonly distanceMm: number;
  readonly removedElementIds: readonly string[];
  readonly startCorners: readonly [Vec2, Vec2, Vec2, Vec2];
  readonly startBottomMm: number;
  readonly startTopMm: number;
  readonly endCorners: readonly [Vec2, Vec2, Vec2, Vec2];
  readonly endBottomMm: number;
  readonly endTopMm: number;
  readonly sweptBounds: SavedOperationBox;
}

export type SavedOperationResolution =
  | {
      readonly ok: true;
      readonly payloadSizeMm: Vec3;
      readonly rotationDeg: number;
      readonly startCenterMm: Vec3;
      readonly endCenterMm: Vec3;
      readonly steps: readonly ResolvedSavedOperationStep[];
      readonly totalBounds: SavedOperationBox;
    }
  | {
      readonly ok: false;
      readonly reason: "invalid_operation" | "invalid_placement" | "missing_subject_geometry";
      readonly detail: string;
    };

/** Every element ID referenced by a saved operation's steps or destination (sorted, unique). */
export function savedOperationReferencedIds(operation: SavedOperation): readonly string[] {
  const ids = new Set<string>();
  for (const step of operation.steps) {
    for (const id of step.removedElementIds ?? []) ids.add(id);
  }
  if (operation.destination?.kind === "element") ids.add(operation.destination.elementId);
  return [...ids].sort();
}

/** Rotate a 2D vector by `deg` counter-clockwise in plan. */
function rotatePlan(dx: number, dy: number, deg: number): Vec2 {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return { x: dx * c - dy * s, y: dx * s + dy * c };
}

function orientedCorners(center: Vec3, lengthMm: number, widthMm: number, rotationDeg: number): readonly [Vec2, Vec2, Vec2, Vec2] {
  const hx = lengthMm / 2;
  const hy = widthMm / 2;
  const at = (ox: number, oy: number): Vec2 => {
    const r = rotatePlan(ox, oy, rotationDeg);
    return { x: center[0] + r.x, y: center[1] + r.y };
  };
  return [at(-hx, -hy), at(hx, -hy), at(hx, hy), at(-hx, hy)];
}

function unionBoxes(a: SavedOperationBox, b: SavedOperationBox): SavedOperationBox {
  return {
    min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])],
    max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])],
  };
}

function boxOfCorners(corners: readonly Vec2[], bottomMm: number, topMm: number): SavedOperationBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of corners) {
    if (c.x < minX) minX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.x > maxX) maxX = c.x;
    if (c.y > maxY) maxY = c.y;
  }
  return { min: [minX, minY, bottomMm], max: [maxX, maxY, topMm] };
}

function subjectLocalBox(model: Pick<ModelState, "elements">, part: PartInstance): { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number } | null {
  const type = model.elements[part.typeId];
  if (type?.kind !== "part_type") return null;
  try {
    const prims = resolveGeometry(type.definition, part.values);
    if (prims.length === 0) return null;
    const raw = localBounds(prims);
    const box = part.mount ? mountBox(part.mount, raw) : raw;
    const [minX, minY, minZ] = box.min;
    const [maxX, maxY, maxZ] = box.max;
    if (
      !Number.isFinite(minX) || !Number.isFinite(maxX) ||
      !Number.isFinite(minY) || !Number.isFinite(maxY) ||
      !Number.isFinite(minZ) || !Number.isFinite(maxZ) ||
      maxX <= minX || maxY <= minY || maxZ <= minZ
    ) {
      return null;
    }
    return { minX, minY, minZ, maxX, maxY, maxZ };
  } catch {
    return null;
  }
}

/**
 * Resolve a saved operation on a placed part into world-space 3D step segments,
 * oriented payload footprints, and exact swept bounding boxes.
 */
export function resolveSavedOperationSteps(
  model: Pick<ModelState, "elements">,
  part: PartInstance,
  operation: SavedOperation,
): SavedOperationResolution {
  const parsed = savedOperationSchema.safeParse(operation);
  if (!parsed.success) {
    return { ok: false, reason: "invalid_operation", detail: "The saved operation definition is invalid." };
  }
  const op = parsed.data;
  if (part.planned !== undefined) {
    return { ok: false, reason: "invalid_placement", detail: "The subject element is not placed in the model." };
  }
  const level = model.elements[part.levelId];
  if (level?.kind !== "level") {
    return { ok: false, reason: "invalid_placement", detail: "The subject element's level is missing." };
  }
  const baseMm = partBaseMm(model, part);
  if (!Number.isFinite(part.position?.x) || !Number.isFinite(part.position?.y) || !Number.isFinite(baseMm) || !Number.isFinite(part.rotationDeg)) {
    return { ok: false, reason: "invalid_placement", detail: "The subject element's placement is invalid." };
  }

  let lengthMm: number;
  let widthMm: number;
  let heightMm: number;
  let localStart: Vec3;

  if (op.payload) {
    lengthMm = op.payload.lengthMm;
    widthMm = op.payload.widthMm;
    heightMm = op.payload.heightMm;
    if (op.payload.startOffsetMm) {
      localStart = op.payload.startOffsetMm;
    } else {
      const lb = subjectLocalBox(model, part);
      if (!lb) {
        return { ok: false, reason: "missing_subject_geometry", detail: "The subject element's geometry is unavailable to locate the payload start." };
      }
      localStart = [(lb.minX + lb.maxX) / 2, (lb.minY + lb.maxY) / 2, (lb.minZ + lb.maxZ) / 2];
    }
  } else {
    const lb = subjectLocalBox(model, part);
    if (!lb) {
      return { ok: false, reason: "missing_subject_geometry", detail: "The subject element's geometry is unavailable." };
    }
    lengthMm = lb.maxX - lb.minX;
    widthMm = lb.maxY - lb.minY;
    heightMm = lb.maxZ - lb.minZ;
    localStart = [(lb.minX + lb.maxX) / 2, (lb.minY + lb.maxY) / 2, (lb.minZ + lb.maxZ) / 2];
  }

  const startWorldXY = partToWorld(part, { x: localStart[0], y: localStart[1] });
  const startCenterMm: Vec3 = [startWorldXY.x, startWorldXY.y, baseMm + localStart[2]];
  const hz = heightMm / 2;

  const resolvedSteps: ResolvedSavedOperationStep[] = [];
  let cursor: Vec3 = startCenterMm;
  let totalBounds: SavedOperationBox | null = null;

  for (let i = 0; i < op.steps.length; i++) {
    const step = op.steps[i];
    if (!step) continue;
    const frame = step.frame ?? "local";
    const worldXY = frame === "world"
      ? { x: step.deltaMm[0], y: step.deltaMm[1] }
      : rotatePlan(step.deltaMm[0], step.deltaMm[1], part.rotationDeg);
    const worldDeltaMm: Vec3 = [worldXY.x, worldXY.y, step.deltaMm[2]];
    const distanceMm = Math.hypot(worldDeltaMm[0], worldDeltaMm[1], worldDeltaMm[2]);
    const nextCenter: Vec3 = [cursor[0] + worldDeltaMm[0], cursor[1] + worldDeltaMm[1], cursor[2] + worldDeltaMm[2]];
    const startCorners = orientedCorners(cursor, lengthMm, widthMm, part.rotationDeg);
    const endCorners = orientedCorners(nextCenter, lengthMm, widthMm, part.rotationDeg);
    const startBottomMm = cursor[2] - hz;
    const startTopMm = cursor[2] + hz;
    const endBottomMm = nextCenter[2] - hz;
    const endTopMm = nextCenter[2] + hz;
    const sweptBounds = unionBoxes(
      boxOfCorners(startCorners, startBottomMm, startTopMm),
      boxOfCorners(endCorners, endBottomMm, endTopMm),
    );
    totalBounds = totalBounds ? unionBoxes(totalBounds, sweptBounds) : sweptBounds;
    resolvedSteps.push({
      index: i,
      stepNumber: i + 1,
      label: step.label ?? `Step ${i + 1}`,
      startCenterMm: cursor,
      endCenterMm: nextCenter,
      worldDeltaMm,
      distanceMm,
      removedElementIds: step.removedElementIds ?? [],
      startCorners,
      startBottomMm,
      startTopMm,
      endCorners,
      endBottomMm,
      endTopMm,
      sweptBounds,
    });
    cursor = nextCenter;
  }

  return {
    ok: true,
    payloadSizeMm: [lengthMm, widthMm, heightMm],
    rotationDeg: part.rotationDeg,
    startCenterMm,
    endCenterMm: cursor,
    steps: resolvedSteps,
    totalBounds: totalBounds ?? { min: startCenterMm, max: startCenterMm },
  };
}
