import {
  elementsOfKind,
  hostVoidsOf,
  wallBodyProfile,
  wallSpan,
  wallBaseAtMm,
  isAnalyticalStandIn,
  partBaseMm,
  resolveSavedOperationSteps,
  savedOperationReferencedIds,
  spaceOutlines,
  type BimElement,
  type ModelState,
  type PartInstance,
  type SavedOperation,
} from "@permitzip/bim-kernel";
import { withDefaultModelStatePacks } from "@permitzip/bim-kernel/packs";
import { coexist } from "./body-pairs";
import { aabbOverlap, boxConvex, p3, prismConvex, type Aabb, type Convex, type P3 } from "./geometry/convex";
import { IndexState, type BodyRecord } from "./index-state";
import { elementName, elementShape, openingVoidBox } from "./shapes";
import { finish } from "./turns";
import type { LinkedKind, LinkedModelIndex, LinkedRef } from "./types";

export const SAVED_OPERATION_RULE = "saved-operation-blocked";
/** Default intrusion threshold (mm) so merely grazing an adjacent face by 0 mm does not report a clash. */
export const DEFAULT_SAVED_OPERATION_TOLERANCE_MM = 1;

const NOT_SOLID_LINKED: ReadonlySet<LinkedKind> = new Set(["space", "opening", "covering"]);

export type SavedOperationStatus = "clear" | "blocked" | "unchecked";

export interface SavedOperationBlocker {
  readonly elementId: string | null;
  readonly linked: LinkedRef | null;
  readonly name: string;
  readonly missedDestination?: true;
  readonly enterMm: number;
  readonly exitMm: number;
  readonly contactPointMm: P3;
}

export interface SavedOperationStepResult {
  readonly stepIndex: number;
  readonly stepNumber: number;
  readonly label: string;
  readonly status: SavedOperationStatus;
  readonly distanceMm: number;
  readonly startCenterMm: P3;
  readonly endCenterMm: P3;
  readonly sweptBounds: Aabb;
  readonly removedElementIds: readonly string[];
  readonly blockers: readonly SavedOperationBlocker[];
  readonly uncheckedReasons: readonly string[];
}

export interface SavedOperationEvaluation {
  readonly partId: string;
  readonly partName: string;
  readonly operationId: string;
  readonly operationName: string;
  readonly status: SavedOperationStatus;
  readonly blockedStepNumber: number | null;
  readonly blockedStepIndex: number | null;
  readonly blockers: readonly SavedOperationBlocker[];
  readonly uncheckedReasons: readonly string[];
  readonly missingElementIds: readonly string[];
  readonly steps: readonly SavedOperationStepResult[];
  readonly totalBounds: Aabb | null;
  readonly obstructionCenterMm: P3 | null;
}

export interface SavedOperationQueryContext {
  readonly model: ModelState;
  readonly bodiesNear: (box: Aabb) => readonly BodyRecord[];
  readonly body: (id: string) => BodyRecord | undefined;
  readonly coexists: (a: string, b: string) => boolean;
  readonly elevationOfLevel: (name: string) => number | null;
  readonly name: (id: string) => string;
  readonly includeLinked: boolean;
  readonly toleranceMm: number;
  readonly unreadBodies?: ReadonlyMap<string, unknown>;
  readonly partial?: boolean;
  readonly mayBeUnread?: (id: string) => boolean;
}

/**
 * Exact continuous 3D swept-volume Separating Axis Theorem (SAT) test.
 *
 * Translates convex polyhedron `moving` along unit vector `dir` by distance
 * `t in [0, distanceMm]` against static convex polyhedron `obstacle`.
 * Returns the bounds of the travel interval `[enterMm, exitMm]` where the two solids
 * overlap by strictly more than `insetMm`, or `null` if separated along the
 * entire continuous segment (including intermediate positions between endpoints).
 */
export function sweptConvexContact(
  moving: Convex,
  obstacle: Convex,
  dir: P3,
  distanceMm: number,
  insetMm = 0,
): readonly [number, number] | null {
  const ap = moving.points;
  const bp = obstacle.points;
  const origin = ap[0];
  if (!origin || bp.length === 0) return null;
  const ox = origin.x;
  const oy = origin.y;
  const oz = origin.z;
  const dx = dir.x;
  const dy = dir.y;
  const dz = dir.z;
  const inset = Math.max(0, insetMm);

  let lo = 0;
  let hi = distanceMm;

  const testAxis = (nx: number, ny: number, nz: number): boolean => {
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-12) return true;
    const ax = nx / l;
    const ay = ny / l;
    const az = nz / l;
    let aMin = Infinity;
    let aMax = -Infinity;
    for (const p of ap) {
      const v = (p.x - ox) * ax + (p.y - oy) * ay + (p.z - oz) * az;
      if (v < aMin) aMin = v;
      if (v > aMax) aMax = v;
    }
    let bMin = Infinity;
    let bMax = -Infinity;
    for (const p of bp) {
      const v = (p.x - ox) * ax + (p.y - oy) * ay + (p.z - oz) * az;
      if (v < bMin) bMin = v;
      if (v > bMax) bMax = v;
    }
    const speed = dx * ax + dy * ay + dz * az;
    if (Math.abs(speed) < 1e-12) {
      // Static along this axis: must overlap by more than `inset`.
      return aMax - bMin > inset && bMax - aMin > inset;
    }
    let enter: number;
    let exit: number;
    if (speed > 0) {
      enter = (bMin - aMax + inset) / speed;
      exit = (bMax - aMin - inset) / speed;
    } else {
      enter = (bMax - aMin - inset) / speed;
      exit = (bMin - aMax + inset) / speed;
    }
    if (enter > lo) lo = enter;
    if (exit < hi) hi = exit;
    // One instant at the threshold alone is not an intrusion.
    return lo < hi;
  };

  for (const n of moving.normals) if (!testAxis(n.x, n.y, n.z)) return null;
  for (const n of obstacle.normals) if (!testAxis(n.x, n.y, n.z)) return null;
  for (const u of moving.edges) {
    for (const v of obstacle.edges) {
      if (!testAxis(u.y * v.z - u.z * v.y, u.z * v.x - u.x * v.z, u.x * v.y - u.y * v.x)) return null;
    }
  }
  if (lo > hi || hi < 0 || lo > distanceMm) return null;
  return [Math.max(0, lo), Math.min(distanceMm, hi)];
}

function toAabb(box: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] }): Aabb {
  return {
    min: p3(box.min[0], box.min[1], box.min[2]),
    max: p3(box.max[0], box.max[1], box.max[2]),
  };
}

function toP3(v: readonly [number, number, number]): P3 {
  return p3(v[0], v[1], v[2]);
}

function bodyLabel(ctx: SavedOperationQueryContext, body: BodyRecord): string {
  if (body.linked) return `${body.linked.name} (linked)`;
  return body.elementId === null ? "Unidentified obstacle" : ctx.name(body.elementId);
}

function destinationBox(ctx: SavedOperationQueryContext, el: BimElement): Aabb | null {
  if (ctx.unreadBodies?.has(el.id)) return null;
  const opening = openingVoidBox(ctx.model.elements, el, ctx.elevationOfLevel);
  if (opening) return opening;
  const indexed = ctx.body(el.id);
  if (indexed) return indexed.box;
  const shape = elementShape(ctx.model.elements, el, ctx.elevationOfLevel);
  if (shape) return shape.box;
  if (el.kind === "space") {
    const outlines = spaceOutlines(ctx.model.elements, el);
    const pts = outlines.flat();
    if (pts.length < 3) return null;
    const level = el.levelId ? ctx.model.elements[el.levelId] : undefined;
    const z0 = level?.kind === "level" ? level.elevationMm : 0;
    const h = el.ceilingHeightMm ?? el.slabToSlabMm ?? 3000;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const pt of pts) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
    return { min: p3(minX, minY, z0), max: p3(maxX, maxY, z0 + h) };
  }
  return null;
}

function passesThroughWallOpening(
  ctx: SavedOperationQueryContext,
  wall: Extract<BimElement, { kind: "wall" }>,
  wallBox: Aabb,
  removedSet: ReadonlySet<string>,
  movingPrism: Convex,
  dir: P3,
  enterMm: number,
  exitMm: number,
): boolean {
  if (removedSet.size === 0) return false;
  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return false;
  const ux = dx / len;
  const uy = dy / len;

  // Payload extent along wall axis and Z across the crossing interval [enterMm, exitMm].
  let payAlongMin = Infinity;
  let payAlongMax = -Infinity;
  let payZMin = Infinity;
  let payZMax = -Infinity;
  for (const t of [enterMm, exitMm]) {
    for (const p of movingPrism.points) {
      const px = p.x + dir.x * t;
      const py = p.y + dir.y * t;
      const pz = p.z + dir.z * t;
      const along = (px - wall.start.x) * ux + (py - wall.start.y) * uy;
      if (along < payAlongMin) payAlongMin = along;
      if (along > payAlongMax) payAlongMax = along;
      if (pz < payZMin) payZMin = pz;
      if (pz > payZMax) payZMax = pz;
    }
  }

  // Work directly in wall stations. A world-aligned box also spans some wall thickness
  // along an oblique wall, and it includes the solid corners around a round cut.
  const floor = wallBox.min.z - wallSpan(wall).base;
  const bases = [wallBaseAtMm(wall, payAlongMin), wallBaseAtMm(wall, payAlongMax)];
  for (const point of wallBodyProfile(wall) ?? []) {
    if (point.atMm >= payAlongMin && point.atMm <= payAlongMax) bases.push(point.baseMm);
  }
  const bottom = payZMin - floor - Math.max(...bases);
  const top = payZMax - floor - Math.min(...bases);
  for (const cut of hostVoidsOf(ctx.model.elements, wall.id)) {
    if (!removedSet.has(cut.elementId) || ctx.model.elements[cut.elementId]?.kind !== "opening") continue;
    if (cut.depthMm !== undefined && cut.depthMm < wall.thickness) continue;
    const points = cut.profile;
    if (points.length < 3) continue;
    // Native opening profiles are convex. Check the worst corner against each outward normal.
    const turn = Math.sign(points.reduce((sum, a, i) => {
      const b = points[(i + 1) % points.length] ?? a;
      return sum + a.x * b.y - b.x * a.y;
    }, 0));
    if (turn !== 0 && points.every((a, i) => {
      const b = points[(i + 1) % points.length] ?? a;
      const nx = turn * (b.y - a.y), ny = turn * (a.x - b.x);
      const along = nx > 0 ? payAlongMax : payAlongMin;
      const up = ny > 0 ? top : bottom;
      return (along - a.x) * nx + (up - a.y) * ny <= ctx.toleranceMm * Math.hypot(nx, ny);
    })) return true;
  }
  return false;
}

function isNonObstacleElement(el: BimElement | undefined): boolean {
  if (!el) return true;
  // The index includes only material protruding from the host wall for an opening.
  if (el.kind === "room" || el.kind === "space") return true;
  return isAnalyticalStandIn(el);
}

/**
 * Evaluate one saved operation on a placed part against the current model.
 *
 * Guarantees:
 * - Continuous swept-volume SAT check along each 3D straight move segment.
 * - Missing or deleted subject, removed element, destination, or unreadable
 *   geometry ALWAYS produces `"unchecked"` (never `"clear"`).
 * - Partial model slices never produce a false `"clear"`.
 */
export function evaluateSavedOperation(
  ctx: SavedOperationQueryContext,
  part: PartInstance,
  operation: SavedOperation,
): SavedOperationEvaluation {
  const partName = ctx.name(part.id);
  const uncheckedReasons: string[] = [];
  const missingElementIds: string[] = [];
  const addUnchecked = (reason: string) => {
    if (!uncheckedReasons.includes(reason)) uncheckedReasons.push(reason);
  };
  const addMissing = (id: string) => {
    if (!missingElementIds.includes(id)) missingElementIds.push(id);
  };

  if (ctx.partial) {
    addUnchecked("Model read is partial; obstacles outside the loaded slice could not be checked.");
  }

  // If the subject's own geometry failed to load and payload is derived from it (or start offset relies on it), never assume clear.
  const needsSubjectGeometry = !operation.payload || !operation.payload.startOffsetMm;
  if (needsSubjectGeometry && ctx.unreadBodies?.has(part.id)) {
    addUnchecked(`Geometry for subject ${partName} is unavailable.`);
  }

  const resolved = resolveSavedOperationSteps(ctx.model, part, operation);
  if (!resolved.ok) {
    addUnchecked(resolved.detail);
    // Still report any deleted referenced elements so the caller sees every gap at once.
    for (const refId of savedOperationReferencedIds(operation)) {
      if (!ctx.model.elements[refId]) {
        addMissing(refId);
        addUnchecked(`Referenced element "${refId}" is missing or deleted.`);
      }
    }
    return {
      partId: part.id,
      partName,
      operationId: operation.id,
      operationName: operation.name,
      status: "unchecked",
      blockedStepNumber: null,
      blockedStepIndex: null,
      blockers: [],
      uncheckedReasons,
      missingElementIds,
      steps: [],
      totalBounds: null,
      obstructionCenterMm: null,
    };
  }

  const totalBounds = toAabb(resolved.totalBounds);
  const stepResults: SavedOperationStepResult[] = [];
  let firstBlockedIndex: number | null = null;
  let firstBlockedStepNumber: number | null = null;
  let firstObstructionPoint: P3 | null = null;
  const allBlockers: SavedOperationBlocker[] = [];

  for (const step of resolved.steps) {
    const sweptBounds = toAabb(step.sweptBounds);
    const stepUnchecked: string[] = [];
    const stepBlockers: SavedOperationBlocker[] = [];
    const removedSet = new Set<string>(step.removedElementIds);

    // Every referenced removed element must still exist and have available geometry.
    for (const remId of step.removedElementIds) {
      const remEl = ctx.model.elements[remId];
      if (!remEl) {
        addMissing(remId);
        const msg = ctx.mayBeUnread?.(remId)
          ? `Referenced element "${remId}" was not loaded in this partial model read.`
          : `Referenced removable element "${remId}" was deleted or is missing.`;
        stepUnchecked.push(msg);
        addUnchecked(msg);
      } else if (ctx.unreadBodies?.has(remId)) {
        const msg = `Geometry for referenced removable element "${ctx.name(remId)}" is unavailable.`;
        stepUnchecked.push(msg);
        addUnchecked(msg);
      } else if (remEl.kind === "opening" && !openingVoidBox(ctx.model.elements, remEl, ctx.elevationOfLevel)) {
        const msg = `Geometry for referenced opening "${ctx.name(remId)}" is unavailable.`;
        stepUnchecked.push(msg);
        addUnchecked(msg);
      }
    }

    const movingPrism = prismConvex(step.startCorners, step.startBottomMm, step.startTopMm);
    const dir = p3(
      step.worldDeltaMm[0] / step.distanceMm,
      step.worldDeltaMm[1] / step.distanceMm,
      step.worldDeltaMm[2] / step.distanceMm,
    );

    const candidates = ctx.bodiesNear(sweptBounds);
    for (const body of candidates) {
      if (body.elementId === part.id) continue;
      if (body.elementId && removedSet.has(body.elementId)) continue;
      if (body.linked) {
        if (!ctx.includeLinked || (body.linkedKind && NOT_SOLID_LINKED.has(body.linkedKind))) continue;
      } else {
        if (body.elementId === null || !ctx.coexists(part.id, body.elementId)) continue;
        const el = ctx.model.elements[body.elementId];
        if (isNonObstacleElement(el)) continue;
      }
      if (!aabbOverlap(sweptBounds, body.box)) continue;

      let pieces: readonly Convex[];
      try {
        pieces = body.pieces();
      } catch {
        // not skipped: recorded as an explicit unchecked reason on both the step and operation report
        const msg = `Geometry for nearby element "${bodyLabel(ctx, body)}" is unavailable.`;
        stepUnchecked.push(msg);
        addUnchecked(msg);
        continue;
      }

      let bestEnter = Infinity;
      let bestExit = -Infinity;
      for (const piece of pieces) {
        const hit = sweptConvexContact(movingPrism, piece.outer ?? piece, dir, step.distanceMm, ctx.toleranceMm);
        if (!hit) continue;
        if (hit[0] < bestEnter) bestEnter = hit[0];
        if (hit[1] > bestExit) bestExit = hit[1];
      }
      if (bestEnter <= bestExit) {
        const obsEl = body.elementId ? ctx.model.elements[body.elementId] : undefined;
        if (obsEl?.kind === "wall" && passesThroughWallOpening(ctx, obsEl, body.box, removedSet, movingPrism, dir, bestEnter, bestExit)) {
          continue;
        }
        const midT = (bestEnter + bestExit) / 2;
        const contactPointMm = p3(
          step.startCenterMm[0] + dir.x * midT,
          step.startCenterMm[1] + dir.y * midT,
          step.startCenterMm[2] + dir.z * midT,
        );
        stepBlockers.push({
          elementId: body.elementId,
          linked: body.linked,
          name: bodyLabel(ctx, body),
          enterMm: Math.round(bestEnter * 100) / 100,
          exitMm: Math.round(bestExit * 100) / 100,
          contactPointMm,
        });
      }
    }

    stepBlockers.sort((a, b) => a.enterMm - b.enterMm || a.name.localeCompare(b.name));
    const stepStatus: SavedOperationStatus =
      stepBlockers.length > 0 ? "blocked" : stepUnchecked.length > 0 ? "unchecked" : "clear";

    if (stepStatus === "blocked" && firstBlockedIndex === null) {
      firstBlockedIndex = step.index;
      firstBlockedStepNumber = step.stepNumber;
      firstObstructionPoint = stepBlockers[0]?.contactPointMm ?? toP3(step.startCenterMm);
    }
    for (const blocker of stepBlockers) allBlockers.push(blocker);

    stepResults.push({
      stepIndex: step.index,
      stepNumber: step.stepNumber,
      label: step.label,
      status: stepStatus,
      distanceMm: Math.round(step.distanceMm * 100) / 100,
      startCenterMm: toP3(step.startCenterMm),
      endCenterMm: toP3(step.endCenterMm),
      sweptBounds,
      removedElementIds: step.removedElementIds,
      blockers: stepBlockers,
      uncheckedReasons: stepUnchecked,
    });
  }

  // Verify destination element or point (if declared).
  let destinationBlocked = false;
  if (operation.destination?.kind === "element") {
    const destId = operation.destination.elementId;
    const destEl = ctx.model.elements[destId];
    if (!destEl) {
      addMissing(destId);
      addUnchecked(
        ctx.mayBeUnread?.(destId)
          ? `Referenced destination "${destId}" was not loaded in this partial model read.`
          : `Referenced destination "${destId}" was deleted or is missing.`,
      );
    } else {
      const box = destinationBox(ctx, destEl);
      if (!box) {
        addUnchecked(`Geometry for referenced destination "${ctx.name(destId)}" is unavailable.`);
      } else {
        const lastStep = stepResults[stepResults.length - 1];
        // A hatch can be crossed during the last step. Its box must actually be reached at
        // some instant, not just overlap the overall bounds of a diagonal path.
        const last = resolved.steps[resolved.steps.length - 1];
        if (lastStep && last && !sweptConvexContact(
          prismConvex(last.startCorners, last.startBottomMm, last.startTopMm), boxConvex(box),
          p3(last.worldDeltaMm[0] / last.distanceMm, last.worldDeltaMm[1] / last.distanceMm, last.worldDeltaMm[2] / last.distanceMm),
          last.distanceMm,
        )) {
          destinationBlocked = true;
          const destBlocker: SavedOperationBlocker = {
            missedDestination: true,
            elementId: destEl.id,
            linked: null,
            name: ctx.name(destEl.id),
            enterMm: lastStep.distanceMm,
            exitMm: lastStep.distanceMm,
            contactPointMm: lastStep.endCenterMm,
          };
          allBlockers.push(destBlocker);
          stepResults[lastStep.stepIndex] = { ...lastStep, status: "blocked", blockers: [...lastStep.blockers, destBlocker] };
          if (firstBlockedIndex === null) {
            firstBlockedIndex = lastStep.stepIndex;
            firstBlockedStepNumber = lastStep.stepNumber;
            firstObstructionPoint = lastStep.endCenterMm;
          }
        }
      }
    }
  } else if (operation.destination?.kind === "point") {
    const target = operation.destination.pointMm;
    const tol = operation.destination.toleranceMm ?? 50;
    const dist = Math.hypot(
      resolved.endCenterMm[0] - target[0],
      resolved.endCenterMm[1] - target[1],
      resolved.endCenterMm[2] - target[2],
    );
    if (dist > tol) {
      destinationBlocked = true;
      const lastStep = stepResults[stepResults.length - 1];
      if (lastStep) stepResults[lastStep.stepIndex] = { ...lastStep, status: "blocked" };
      if (lastStep && firstBlockedIndex === null) {
        firstBlockedIndex = lastStep.stepIndex;
        firstBlockedStepNumber = lastStep.stepNumber;
        firstObstructionPoint = lastStep.endCenterMm;
      }
    }
  }

  // Also check if any unread element in the model could not be placed in the spatial grid at all.
  if (ctx.unreadBodies && ctx.unreadBodies.size > 0) {
    for (const unreadId of ctx.unreadBodies.keys()) {
      if (unreadId === part.id) continue;
      addUnchecked(`Geometry for model element "${ctx.name(unreadId)}" is unavailable; clearance cannot be confirmed.`);
      break;
    }
  }

  const hasBlocked = firstBlockedIndex !== null || destinationBlocked;
  const status: SavedOperationStatus = hasBlocked ? "blocked" : uncheckedReasons.length > 0 ? "unchecked" : "clear";

  return {
    partId: part.id,
    partName,
    operationId: operation.id,
    operationName: operation.name,
    status,
    blockedStepNumber: firstBlockedStepNumber,
    blockedStepIndex: firstBlockedIndex,
    blockers: allBlockers,
    uncheckedReasons,
    missingElementIds,
    steps: stepResults,
    totalBounds,
    obstructionCenterMm: firstObstructionPoint,
  };
}

export interface EvaluateModelSavedOperationsOptions {
  readonly partId?: string;
  readonly operationId?: string;
  readonly linked?: readonly LinkedModelIndex[];
  readonly includeLinked?: boolean;
  readonly toleranceMm?: number;
  readonly partial?: boolean;
}

/** True when any placed part in the model stores at least one saved operation. O(parts) fast check. */
export function modelHasSavedOperations(model: Pick<ModelState, "elements">): boolean {
  for (const part of elementsOfKind(model.elements, "part")) {
    if (part.savedOperations && part.savedOperations.length > 0) return true;
  }
  return false;
}

/**
 * Evaluate all (or filtered) saved operations in a model using a fresh spatial
 * index built on the model snapshot. Shared by `bim-script`, `bim-mcp`, and
 * `bim-editor` inspector cards so every caller gets identical results.
 */
export function evaluateModelSavedOperations(
  model: ModelState,
  options: EvaluateModelSavedOperationsOptions = {},
): readonly SavedOperationEvaluation[] {
  const parts: PartInstance[] = [];
  if (options.partId !== undefined) {
    const el = model.elements[options.partId];
    if (el?.kind === "part" && el.savedOperations?.length) parts.push(el);
  } else {
    for (const part of elementsOfKind(model.elements, "part")) {
      if (part.savedOperations && part.savedOperations.length > 0) parts.push(part);
    }
  }
  if (parts.length === 0) return [];

  return withDefaultModelStatePacks(model, () => {
    const linked = options.includeLinked === false ? [] : (options.linked ?? []);
    const index = new IndexState(model.elements);
    finish(index.buildSteps(linked));
    const includeLinked = options.includeLinked ?? true;
    const toleranceMm = options.toleranceMm ?? DEFAULT_SAVED_OPERATION_TOLERANCE_MM;
    const ctx: SavedOperationQueryContext = {
      model,
      bodiesNear: (box) => {
        const out: BodyRecord[] = [];
        for (const slot of index.grid.query(box)) {
          const b = index.bodyAt(slot, includeLinked);
          if (b) out.push(b);
        }
        return out;
      },
      body: (id) => index.body(id),
      coexists: (a, b) => coexist(model, a, b),
      elevationOfLevel: (name) => index.elevationOfLevel(name),
      name: (id) => {
        const el = model.elements[id];
        return el ? elementName(model.elements, el) : id;
      },
      includeLinked,
      toleranceMm,
      unreadBodies: index.unread,
      partial: options.partial,
    };

    const out: SavedOperationEvaluation[] = [];
    for (const part of parts) {
      for (const op of part.savedOperations ?? []) {
        if (options.operationId !== undefined && op.id !== options.operationId) continue;
        out.push(evaluateSavedOperation(ctx, part, op));
      }
    }
    return out;
  });
}

/** Format a concise, human-readable message for a blocked or unchecked saved operation finding. */
export function savedOperationMessage(result: SavedOperationEvaluation): string {
  const prefix = result.operationName.includes(result.partName)
    ? result.operationName
    : `${result.operationName} (${result.partName})`;
  if (result.status === "blocked") {
    const step = result.blockedStepIndex !== null ? result.steps[result.blockedStepIndex] : undefined;
    const blocker = step?.blockers[0] ?? result.blockers[0];
    const stepNum = result.blockedStepNumber ?? 1;
    if (blocker?.missedDestination) {
      return prefix + " is blocked at step " + stepNum + ": final move does not reach " + blocker.name + ".";
    }
    if (blocker) {
      return `${prefix} is blocked at step ${stepNum}: ${blocker.name} crosses the swept path.`;
    }
    return `${prefix} is blocked at step ${stepNum}: final position does not reach the declared destination.`;
  }
  if (result.status === "unchecked") {
    const reason = result.uncheckedReasons[0] ?? "Required geometry or referenced element is unavailable.";
    return `${prefix} could not be checked: ${reason}`;
  }
  return `${prefix} is clear (${result.steps.length} step${result.steps.length === 1 ? "" : "s"}).`;
}

/** Anchor coordinates for a finding about a saved operation. */
export function savedOperationFindingPoint(model: ModelState, part: PartInstance, result: SavedOperationEvaluation): P3 {
  if (result.obstructionCenterMm) return result.obstructionCenterMm;
  return p3(part.position.x, part.position.y, partBaseMm(model, part));
}
