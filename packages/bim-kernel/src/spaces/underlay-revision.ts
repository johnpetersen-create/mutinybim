import { levelOf } from "../fields/providers/spatial";
import { openingPosition } from "../model";
import type { RunPoint } from "../routing/types";
import type { ModelState } from "../types";
import { underlayHostLevelId } from "./space-geometry";
import { model3dToUnderlayPlane, underlayWorldGeometry, type ResolvedUnderlayFrame, type WorldUnderlaySegment } from "./underlay-plane";
import { resolveUnderlayVectors } from "./underlay-vectors";

interface LineworkRow {
  readonly layer: string;
  readonly startMm: RunPoint;
  readonly endMm: RunPoint;
  readonly count: number;
}

interface LineworkBasis {
  readonly underlayId: string;
  readonly version: number;
  readonly sourceName: string;
  readonly sourceFormat: "dwg" | "dxf" | "pdf";
  readonly page?: number;
}

export interface UnderlayLineworkComparison {
  readonly modelId: string;
  readonly modelRevision: number;
  readonly before: LineworkBasis;
  readonly after: LineworkBasis;
  readonly gridMm: number;
  readonly unchanged: number;
  readonly addedCount: number;
  readonly removedCount: number;
  readonly added: readonly LineworkRow[];
  readonly removed: readonly LineworkRow[];
  readonly truncated: boolean;
  /** Does not certify original bytes, annotations, entity identity or external files. */
  readonly scope: "stored_segments_only";
}

type PointKey = readonly [number, number, number];

function snap(p: RunPoint, gridMm: number): PointKey {
  const point: PointKey = [Math.round(p.x / gridMm), Math.round(p.y / gridMm), Math.round(p.z / gridMm)];
  if (!point.every(Number.isSafeInteger)) throw new Error("The comparison grid is too fine for this drawing's coordinates. Choose a larger grid.");
  return [point[0] || 0, point[1] || 0, point[2] || 0];
}

function pointOrder(a: PointKey, b: PointKey): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function toMm(p: PointKey, gridMm: number): RunPoint {
  return { x: p[0] * gridMm, y: p[1] * gridMm, z: p[2] * gridMm };
}

function readUnderlay(model: Pick<ModelState, "elements">, id: string) {
  const underlay = model.elements[id];
  if (!underlay || underlay.kind !== "drawing_underlay" || underlay.source.format === "image") {
    throw new Error(`Underlay "${id}" has no stored CAD or PDF vectors. Choose a linked vector drawing.`);
  }
  const resolved = resolveUnderlayVectors(model.elements, underlay);
  if (resolved.status === "missing") throw new Error(resolved.reason);
  if (resolved.status === "none") {
    throw new Error(`Underlay "${id}" has no stored CAD or PDF vectors. Choose a linked vector drawing.`);
  }
  const vectors = resolved.vectors;
  const levelId = underlayHostLevelId(underlay);
  if (levelId && model.elements[levelId]?.kind !== "level") throw new Error(`Underlay "${id}" needs its host level in the comparison. Read the levels or choose another drawing.`);
  // Compare saved linework, not presentation choices. Nothing here changes the underlay.
  const { vectorsDigest: _digest, ...baseUnderlay } = underlay;
  const geometry = underlayWorldGeometry(model.elements, {
    ...baseUnderlay,
    hidden: false,
    hiddenLayers: [],
    vectors: { ...vectors, layers: vectors.layers.map((layer) => ({ ...layer, visible: true })) },
  });
  if (!geometry) throw new Error(`Underlay "${id}" has no usable placement. Set and check its scale and host plane first.`);
  const basis: LineworkBasis = {
    underlayId: id,
    version: underlay.version,
    sourceName: underlay.source.name,
    sourceFormat: underlay.source.format,
    ...(underlay.source.page !== undefined ? { page: underlay.source.page } : {}),
  };
  return { geometry, basis, levelId };
}

function samePlane(a: ResolvedUnderlayFrame, b: ResolvedUnderlayFrame): boolean {
  const dot = a.normal.x * b.normal.x + a.normal.y * b.normal.y + a.normal.z * b.normal.z;
  // Negated normals describe the same plane. Test perpendicular separation
  // independently of the caller's coordinate grouping grid.
  return Math.abs(Math.abs(dot) - 1) < 1e-10 && Math.abs(model3dToUnderlayPlane(a, b.origin).d) < 1e-4;
}

/** Evidence-only segment comparison. Edges have no native source identity, so a move is a removal plus an addition. */
export function compareUnderlayLinework(
  model: Pick<ModelState, "modelId" | "revision" | "elements">,
  beforeId: string,
  afterId: string,
  gridMm: number,
  limit = 30,
): UnderlayLineworkComparison {
  if (beforeId === afterId) throw new Error("Choose two different drawings to compare.");
  return compareLinework(model, readUnderlay(model, beforeId), readUnderlay(model, afterId), gridMm, limit);
}

function compareLinework(
  model: Pick<ModelState, "modelId" | "revision" | "elements">,
  before: ReturnType<typeof readUnderlay>,
  after: ReturnType<typeof readUnderlay>,
  gridMm: number,
  limit: number,
  onChange?: (row: LineworkRow, direction: "added" | "removed") => void,
  include?: (segment: WorldUnderlaySegment) => boolean,
): UnderlayLineworkComparison {
  if (!Number.isFinite(gridMm) || gridMm <= 0) throw new Error("Choose a positive comparison grid.");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("Choose a result limit from 1 to 100.");
  if (!samePlane(before.geometry.frame, after.geometry.frame)) {
    throw new Error("The drawings sit on different planes. Place them in the same model plane and check alignment before comparing.");
  }
  function group(geometry: typeof before.geometry): Map<string, LineworkRow> {
    const groups = new Map<string, LineworkRow>();
    for (const segment of geometry.segments) {
      if (include && !include(segment)) continue;
      const a = snap(segment.a, gridMm);
      const b = snap(segment.b, gridMm);
      const [start, end] = pointOrder(a, b) <= 0 ? [a, b] : [b, a];
      const key = JSON.stringify([segment.layer, start, end]);
      const row = groups.get(key);
      groups.set(key, row
        ? { ...row, count: row.count + 1 }
        : { layer: segment.layer, startMm: toMm(start, gridMm), endMm: toMm(end, gridMm), count: 1 });
    }
    return groups;
  }
  const old = group(before.geometry);
  const next = group(after.geometry);
  const keys = [...new Set([...old.keys(), ...next.keys()])].sort();
  const added: LineworkRow[] = [];
  const removed: LineworkRow[] = [];
  let unchanged = 0, addedCount = 0, removedCount = 0, truncated = false;
  for (const key of keys) {
    const a = old.get(key), b = next.get(key);
    const prior = a?.count ?? 0, current = b?.count ?? 0;
    unchanged += Math.min(prior, current);
    if (b && current > prior) {
      addedCount += current - prior;
      const row = { ...b, count: current - prior };
      onChange?.(row, "added");
      if (added.length < limit) added.push(row);
      else truncated = true;
    }
    if (a && prior > current) {
      removedCount += prior - current;
      const row = { ...a, count: prior - current };
      onChange?.(row, "removed");
      if (removed.length < limit) removed.push(row);
      else truncated = true;
    }
  }
  return {
    modelId: model.modelId, modelRevision: model.revision,
    before: before.basis, after: after.basis, gridMm,
    unchanged, addedCount, removedCount, added, removed, truncated,
    scope: "stored_segments_only",
  };
}

export interface OpeningUnderlayImpact {
  readonly openingId: string;
  readonly openingVersion: number;
  readonly hostWallId: string;
  readonly hostWallVersion: number;
  readonly addedOccurrences: number;
  readonly removedOccurrences: number;
  readonly addedExample?: LineworkRow;
  readonly removedExample?: LineworkRow;
}

export interface UnderlayOpeningImpactReport {
  readonly modelId: string;
  readonly modelRevision: number;
  readonly before: LineworkBasis;
  readonly after: LineworkBasis;
  readonly levelId: string;
  readonly gridMm: number;
  readonly checkedOpeningIds: readonly string[];
  /** Footprint contact only. Does not prove source identity, dependency or a quantity change. */
  readonly scope: "plan_footprint_contact_only";
  readonly affected: readonly OpeningUnderlayImpact[];
}

/** Clip a segment to the wall's local rectangular opening footprint. */
function crossesOpening(
  row: LineworkRow, center: { readonly x: number; readonly y: number },
  ux: number, uy: number, halfWidth: number, halfDepth: number,
): boolean {
  const { startMm: a, endMm: b } = row;
  const x = a.x - center.x, y = a.y - center.y;
  const dx = b.x - a.x, dy = b.y - a.y;
  let low = 0, high = 1;
  for (const [at, step, extent] of [
    [x * ux + y * uy, dx * ux + dy * uy, halfWidth],
    [y * ux - x * uy, dy * ux - dx * uy, halfDepth],
  ] as const) {
    if (step === 0) {
      if (Math.abs(at) > extent) return false;
    } else {
      const lo = (-extent - at) / step, hi = (extent - at) / step;
      low = Math.max(low, Math.min(lo, hi));
      high = Math.min(high, Math.max(lo, hi));
      if (low > high) return false;
    }
  }
  return true;
}

/** Flag changed planar linework contacting caller-named native wall openings without applying any change. */
export function reviewUnderlayOpeningImpacts(
  model: Pick<ModelState, "modelId" | "revision" | "elements">,
  beforeId: string, afterId: string, openingIds: readonly string[], gridMm: number,
): UnderlayOpeningImpactReport {
  if (beforeId === afterId) throw new Error("Choose two different drawings to compare.");
  if (new Set(openingIds).size !== openingIds.length || openingIds.length < 1 || openingIds.length > 50) {
    throw new Error("Choose 1 to 50 distinct native opening ids.");
  }
  const before = readUnderlay(model, beforeId), after = readUnderlay(model, afterId);
  const levelId = before.levelId;
  const level = levelId ? model.elements[levelId] : undefined;
  if (!levelId || level?.kind !== "level" || after.levelId !== levelId
    || !samePlane(before.geometry.frame, after.geometry.frame)
    || Math.abs(before.geometry.frame.origin.z - level.elevationMm) > 1e-4) {
    throw new Error("Choose two drawings on the same saved level plan, without elevation offsets.");
  }
  const checkedOpeningIds = [...openingIds].sort();
  const openings = checkedOpeningIds.map((id) => {
    const opening = model.elements[id];
    if (opening?.kind !== "opening") throw new Error(`"${id}" is not a saved native opening.`);
    const host = model.elements[opening.hostId];
    if (host?.kind !== "wall" || levelOf(model.elements, host)?.id !== levelId) {
      throw new Error(`Opening "${id}" needs its host wall on the drawings' saved level.`);
    }
    const dx = host.end.x - host.start.x, dy = host.end.y - host.start.y, length = Math.hypot(dx, dy);
    if (!(length > 0) || !(opening.width > 0) || !(host.thickness > 0)) throw new Error(`Opening "${id}" has no usable footprint.`);
    const impact: OpeningUnderlayImpact = {
      openingId: id, openingVersion: opening.version, hostWallId: host.id, hostWallVersion: host.version,
      addedOccurrences: 0, removedOccurrences: 0,
    };
    return { center: openingPosition(host, opening.offset), ux: dx / length, uy: dy / length, halfWidth: opening.width / 2, halfDepth: host.thickness / 2, impact };
  });
  const comparison = compareLinework(model, before, after, gridMm, 1, (row, direction) => {
    for (const target of openings) {
      if (!crossesOpening(row, target.center, target.ux, target.uy, target.halfWidth, target.halfDepth)) continue;
      const { impact } = target;
      target.impact = direction === "added"
        ? { ...impact, addedOccurrences: impact.addedOccurrences + row.count, addedExample: impact.addedExample ?? row }
        : { ...impact, removedOccurrences: impact.removedOccurrences + row.count, removedExample: impact.removedExample ?? row };
    }
  }, (segment) => Math.abs(segment.a.z - level.elevationMm) <= 1e-4 && Math.abs(segment.b.z - level.elevationMm) <= 1e-4);
  return {
    modelId: comparison.modelId, modelRevision: comparison.modelRevision, before: comparison.before, after: comparison.after,
    levelId, gridMm, checkedOpeningIds, scope: "plan_footprint_contact_only",
    affected: openings.map(({ impact }) => impact).filter((row) => row.addedOccurrences + row.removedOccurrences > 0),
  };
}
