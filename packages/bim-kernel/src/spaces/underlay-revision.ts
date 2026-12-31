import { levelOf } from "../fields/providers/spatial";
import { openingPosition } from "../model";
import { OutlineGrid } from "../outline-grid";
import { isLiveElement } from "../store";
import type { RunPoint } from "../routing/types";
import type { ModelState } from "../types";
import { underlayHostLevelId } from "./space-geometry";
import { model3dToUnderlayPlane, underlayWorldGeometry, type ResolvedUnderlayFrame, type WorldUnderlaySegment, type WorldUnderlayText } from "./underlay-plane";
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

/** Deterministic syntax-based classification of a stored drawing text annotation. */
export type UnderlayTextKind = "dimension" | "revision_tag" | "callout" | "note";

export interface UnderlayTextItem {
  readonly layer: string;
  readonly text: string;
  readonly kind: UnderlayTextKind;
  readonly atMm: RunPoint;
}

export interface UnderlayTextModified {
  readonly layer: string;
  readonly beforeLayer: string;
  readonly beforeText: string;
  readonly afterText: string;
  readonly kind: UnderlayTextKind;
  readonly atMm: RunPoint;
}

export type UnderlayTextChanges =
  | {
      readonly status: "compared";
      readonly toleranceMm: number;
      readonly unchangedCount: number;
      readonly addedCount: number;
      readonly removedCount: number;
      readonly changedCount: number;
      readonly added: readonly UnderlayTextItem[];
      readonly removed: readonly UnderlayTextItem[];
      readonly changed: readonly UnderlayTextModified[];
      readonly truncated: boolean;
    }
  | {
      /** Either underlay has no stored vector text layer. Never read as zero text changes. */
      readonly status: "unavailable";
      readonly reason: string;
    };

export interface UnderlayCompareOptions {
  /** Compare stored vector text annotations as well as linework (default true). */
  readonly includeText?: boolean;
  /** Maximum distance (mm) between text anchors treated as the same location. Default: `gridMm`. */
  readonly textToleranceMm?: number;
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
  /** Stored vector text diff between `before` and `after`, omitted only when `includeText` is false. */
  readonly textChanges?: UnderlayTextChanges;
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
  if (!isLiveElement(underlay) || underlay.kind !== "drawing_underlay" || underlay.source.format === "image") {
    throw new Error(`Underlay "${id}" has no stored CAD or PDF vectors. Choose a linked vector drawing.`);
  }
  const resolved = resolveUnderlayVectors(model.elements, underlay);
  if (resolved.status === "missing") throw new Error(resolved.reason);
  if (resolved.status === "none") {
    throw new Error(`Underlay "${id}" has no stored CAD or PDF vectors. Choose a linked vector drawing.`);
  }
  const vectors = resolved.vectors;
  const levelId = underlayHostLevelId(underlay);
  const level = levelId ? model.elements[levelId] : undefined;
  if (levelId && (!isLiveElement(level) || level.kind !== "level")) throw new Error(`Underlay "${id}" needs its host level in the comparison. Read the levels or choose another drawing.`);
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
  return { geometry, basis, levelId, droppedTexts: vectors.droppedTexts ?? 0 };
}

function roundTenth(n: number): number {
  return Math.round(n * 10) / 10 + 0;
}

function roundPoint(p: RunPoint): RunPoint {
  return { x: roundTenth(p.x), y: roundTenth(p.y), z: roundTenth(p.z) };
}

function dist3(a: RunPoint, b: RunPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** Normalize whitespace, primes/quotes and dashes for comparison while keeping letter case. */
function normalizeText(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[\u2032\u2019]/g, "'")
    .replace(/[\u2033\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-");
}

function crossTextKey(raw: string): string {
  return normalizeText(raw).toLowerCase();
}

const REVISION_TAG_RE = /^(?:[\u0394\u25B3]\s*[A-Z0-9]{1,6}|REV(?:ISION)?\.?\s*[-#:]?\s*[A-Z0-9]{1,6})(?:\b|$)/i;
const FEET_INCHES_DIM_RE = /^[+-]?\d+(?:\.\d+)?\s*'(?:\s*-?\s*\d+(?:\s+\d+\/\d+|\.\d+)?\s*"?)?(?:\s*(?:TYP\.?|CLR\.?|MAX\.?|MIN\.?))?$/i;
const INCHES_DIM_RE = /^[+-]?\d+(?:\s+\d+\/\d+|\.\d+)?\s*"(?:\s*(?:TYP\.?|CLR\.?|MAX\.?|MIN\.?))?$/i;
const UNIT_DIM_RE = /^(?:[\u00B1+-]|\u00D8|DIA\.?\s*|R\s*)?\d+(?:\.\d+)?\s*(?:mm|cm|m|in|ft|deg|\u00B0)(?:\s*(?:TYP\.?|CLR\.?|MAX\.?|MIN\.?))?$/i;
const SYMBOL_DIM_RE = /^(?:\u00D8|R)\s*\d+(?:\.\d+)?(?:\s*(?:mm|cm|m|in|ft))?$/i;
const DETAIL_SHEET_REF_RE = /^(?:(?:SEE|REF\.?|DETAIL|DET\.?|SECTION|SEC\.?|ELEV\.?)\s+)?\d+[A-Z]?\s*\/\s*[A-Z]{1,3}[-]?\d{2,4}[A-Z]?$/i;
const SHEET_REF_RE = /^(?:(?:SEE|REF\.?|SHEET|DWG\.?)\s+)?[A-Z]{1,3}-\d{2,4}[A-Z]?$/i;
const CALLOUT_LABEL_RE = /^(?:DETAIL|DET\.?|SECTION|SEC\.?|CALLOUT)\s+[A-Z0-9]+(?:-[A-Z0-9]+)?$/i;

/** Deterministic syntax classification for stored drawing text annotations. */
export function classifyUnderlayText(raw: string): UnderlayTextKind {
  const text = normalizeText(raw);
  if (REVISION_TAG_RE.test(text)) return "revision_tag";
  if (FEET_INCHES_DIM_RE.test(text) || INCHES_DIM_RE.test(text) || UNIT_DIM_RE.test(text) || SYMBOL_DIM_RE.test(text)) {
    return "dimension";
  }
  if (DETAIL_SHEET_REF_RE.test(text) || SHEET_REF_RE.test(text) || CALLOUT_LABEL_RE.test(text)) {
    return "callout";
  }
  return "note";
}

interface NormalizedWorldText {
  readonly layer: string;
  readonly text: string;
  readonly normalized: string;
  readonly at: RunPoint;
  readonly atMm: RunPoint;
  readonly u: number;
  readonly v: number;
}

function pointCmp(a: RunPoint, b: RunPoint): number {
  return a.x - b.x || a.y - b.y || a.z - b.z;
}

function stringCmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function prepareTexts(texts: readonly WorldUnderlayText[], frame: ResolvedUnderlayFrame): NormalizedWorldText[] {
  const out: NormalizedWorldText[] = [];
  for (const item of texts) {
    const trimmed = item.text.trim();
    if (!trimmed) continue;
    const { u, v } = model3dToUnderlayPlane(frame, item.at);
    out.push({
      layer: item.layer,
      text: trimmed,
      normalized: normalizeText(trimmed),
      at: item.at,
      atMm: roundPoint(item.at),
      u,
      v,
    });
  }
  out.sort((a, b) => pointCmp(a.atMm, b.atMm) || stringCmp(a.layer, b.layer) || stringCmp(a.normalized, b.normalized) || stringCmp(a.text, b.text));
  return out;
}

function buildPlaneGrid<T extends { readonly u: number; readonly v: number }>(items: readonly T[], cellSize: number): Map<string, number[]> {
  const grid = new Map<string, number[]>();
  for (const [i, item] of items.entries()) {
    const key = `${Math.floor(item.u / cellSize)},${Math.floor(item.v / cellSize)}`;
    const bucket = grid.get(key);
    if (bucket) bucket.push(i);
    else grid.set(key, [i]);
  }
  return grid;
}

function gridCandidates(grid: ReadonlyMap<string, readonly number[]>, u: number, v: number, cellSize: number): number[] {
  const cu = Math.floor(u / cellSize);
  const cv = Math.floor(v / cellSize);
  const indices: number[] = [];
  for (let du = -1; du <= 1; du++) {
    for (let dv = -1; dv <= 1; dv++) {
      const bucket = grid.get(`${cu + du},${cv + dv}`);
      if (bucket) for (const idx of bucket) indices.push(idx);
    }
  }
  return indices;
}

interface TextComparisonFull {
  readonly report: UnderlayTextChanges;
  readonly allChanges: readonly UnderlayTextChangeEntry[];
  readonly sourceTruncated: boolean;
}

function compareTextsFull(
  before: ReturnType<typeof readUnderlay>,
  after: ReturnType<typeof readUnderlay>,
  toleranceMm: number,
  limit: number,
): TextComparisonFull {
  if (!Number.isFinite(toleranceMm) || toleranceMm <= 0) {
    throw new Error("Choose a positive text comparison distance.");
  }
  const frame = before.geometry.frame;
  const beforeTexts = prepareTexts(before.geometry.texts, frame);
  const afterTexts = prepareTexts(after.geometry.texts, frame);
  if (beforeTexts.length === 0 || afterTexts.length === 0) {
    const reason = beforeTexts.length === 0 && afterTexts.length === 0
      ? `Neither "${before.basis.sourceName}" nor "${after.basis.sourceName}" has a stored vector text layer (raster or text-free vectors).`
      : beforeTexts.length === 0
        ? `"${before.basis.sourceName}" has no stored vector text layer (raster or text-free vectors).`
        : `"${after.basis.sourceName}" has no stored vector text layer (raster or text-free vectors).`;
    return { report: { status: "unavailable", reason }, allChanges: [], sourceTruncated: false };
  }

  const cell = Math.max(toleranceMm, 1);
  const afterGrid = buildPlaneGrid(afterTexts, cell);
  const usedBefore = new Uint8Array(beforeTexts.length);
  const usedAfter = new Uint8Array(afterTexts.length);

  type PairCandidate = { readonly bi: number; readonly ai: number; readonly dist: number; readonly layerPenalty: number };
  const exactPairs: PairCandidate[] = [];
  for (const [bi, b] of beforeTexts.entries()) {
    for (const ai of gridCandidates(afterGrid, b.u, b.v, cell)) {
      const a = afterTexts[ai];
      if (!a || b.normalized !== a.normalized) continue;
      const dist = dist3(b.at, a.at);
      if (dist <= toleranceMm + 1e-6) {
        exactPairs.push({ bi, ai, dist, layerPenalty: b.layer === a.layer ? 0 : 1 });
      }
    }
  }
  exactPairs.sort((x, y) => x.dist - y.dist || x.layerPenalty - y.layerPenalty || x.bi - y.bi || x.ai - y.ai);
  let unchangedCount = 0;
  for (const p of exactPairs) {
    if (usedBefore[p.bi] || usedAfter[p.ai]) continue;
    usedBefore[p.bi] = 1;
    usedAfter[p.ai] = 1;
    unchangedCount++;
  }

  const changedPairs: PairCandidate[] = [];
  for (const [bi, b] of beforeTexts.entries()) {
    if (usedBefore[bi]) continue;
    for (const ai of gridCandidates(afterGrid, b.u, b.v, cell)) {
      if (usedAfter[ai]) continue;
      const a = afterTexts[ai];
      if (!a) continue;
      const dist = dist3(b.at, a.at);
      if (dist <= toleranceMm + 1e-6) {
        changedPairs.push({ bi, ai, dist, layerPenalty: b.layer === a.layer ? 0 : 1 });
      }
    }
  }
  changedPairs.sort((x, y) => x.dist - y.dist || x.layerPenalty - y.layerPenalty || x.bi - y.bi || x.ai - y.ai);

  const changed: UnderlayTextModified[] = [];
  for (const p of changedPairs) {
    if (usedBefore[p.bi] || usedAfter[p.ai]) continue;
    const b = beforeTexts[p.bi];
    const a = afterTexts[p.ai];
    if (!b || !a) continue;
    usedBefore[p.bi] = 1;
    usedAfter[p.ai] = 1;
    const afterKind = classifyUnderlayText(a.text);
    const kind = afterKind !== "note" ? afterKind : classifyUnderlayText(b.text);
    changed.push({
      layer: a.layer,
      beforeLayer: b.layer,
      beforeText: b.text,
      afterText: a.text,
      kind,
      atMm: a.atMm,
    });
  }
  changed.sort((x, y) => pointCmp(x.atMm, y.atMm) || stringCmp(x.layer, y.layer) || stringCmp(x.beforeText, y.beforeText) || stringCmp(x.afterText, y.afterText));

  const added: UnderlayTextItem[] = [];
  for (const [ai, a] of afterTexts.entries()) {
    if (usedAfter[ai]) continue;
    added.push({ layer: a.layer, text: a.text, kind: classifyUnderlayText(a.text), atMm: a.atMm });
  }
  const removed: UnderlayTextItem[] = [];
  for (const [bi, b] of beforeTexts.entries()) {
    if (usedBefore[bi]) continue;
    removed.push({ layer: b.layer, text: b.text, kind: classifyUnderlayText(b.text), atMm: b.atMm });
  }

  const sourceTruncated = before.droppedTexts > 0 || after.droppedTexts > 0;
  const truncated = sourceTruncated || added.length > limit || removed.length > limit || changed.length > limit;
  const allChanges: UnderlayTextChangeEntry[] = [
    ...changed.map((c): UnderlayTextChangeEntry => ({ change: "changed", ...c })),
    ...added.map((a): UnderlayTextChangeEntry => ({ change: "added", ...a })),
    ...removed.map((r): UnderlayTextChangeEntry => ({ change: "removed", ...r })),
  ];
  return {
    report: {
      status: "compared",
      toleranceMm,
      unchangedCount,
      addedCount: added.length,
      removedCount: removed.length,
      changedCount: changed.length,
      added: added.slice(0, limit),
      removed: removed.slice(0, limit),
      changed: changed.slice(0, limit),
      truncated,
    },
    allChanges,
    sourceTruncated,
  };
}

function samePlane(a: ResolvedUnderlayFrame, b: ResolvedUnderlayFrame): boolean {
  const dot = a.normal.x * b.normal.x + a.normal.y * b.normal.y + a.normal.z * b.normal.z;
  // Negated normals describe the same plane. Test perpendicular separation
  // independently of the caller's coordinate grouping grid.
  return Math.abs(Math.abs(dot) - 1) < 1e-10 && Math.abs(model3dToUnderlayPlane(a, b.origin).d) < 1e-4;
}

/** Evidence-only segment and stored vector text comparison. Edges have no native source identity, so a move is a removal plus an addition. */
export function compareUnderlayLinework(
  model: Pick<ModelState, "modelId" | "revision" | "elements">,
  beforeId: string,
  afterId: string,
  gridMm: number,
  limit = 30,
  options?: UnderlayCompareOptions,
): UnderlayLineworkComparison {
  if (beforeId === afterId) throw new Error("Choose two different drawings to compare.");
  const before = readUnderlay(model, beforeId);
  const after = readUnderlay(model, afterId);
  const includeText = options?.includeText !== false;
  const textToleranceMm = options?.textToleranceMm ?? gridMm;
  const linework = compareLinework(model, before, after, gridMm, limit);
  if (!includeText) return linework;
  const textDiff = compareTextsFull(before, after, textToleranceMm, limit);
  return { ...linework, textChanges: textDiff.report };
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

/** One added or removed line of a revision pair cross-check, in model millimetres. */
export interface UnderlayPairChange extends LineworkRow {
  readonly change: "added" | "removed";
}

/** One added, removed or modified stored vector text entry in a revision diff or pair cross-check. */
export type UnderlayTextChangeEntry =
  | ({ readonly change: "added" | "removed" } & UnderlayTextItem)
  | ({ readonly change: "changed" } & UnderlayTextModified);

export interface UnderlayTextCrossCheckMatch {
  readonly cad: UnderlayTextChangeEntry;
  readonly pdf: UnderlayTextChangeEntry;
  readonly distanceMm: number;
}

export type UnderlayTextCrossCheck =
  | {
      readonly status: "compared";
      readonly pairToleranceMm: number;
      readonly inBothCount: number;
      readonly onlyInPdfCount: number;
      readonly onlyInCadCount: number;
      readonly inBoth: readonly UnderlayTextCrossCheckMatch[];
      readonly onlyInPdf: readonly UnderlayTextChangeEntry[];
      readonly onlyInCad: readonly UnderlayTextChangeEntry[];
      readonly truncated: boolean;
      readonly summary: string;
    }
  | {
      /** One or more drawings in the pair lack a stored vector text layer. Never read as agreement. */
      readonly status: "unavailable";
      readonly reason: string;
    };

export interface UnderlayPairCrossCheck {
  readonly modelId: string;
  readonly modelRevision: number;
  /** The CAD file's own revision comparison (`compareUnderlayLinework`, capped lists). */
  readonly cad: UnderlayLineworkComparison;
  /** The PDF sheet's own revision comparison. */
  readonly sheet: UnderlayLineworkComparison;
  readonly pairToleranceMm: number;
  /** Lines that only changed layer (same place in both revisions). A layer rarely shows on paper, so they are not cross-checked. */
  readonly cadLayerOnly: number;
  readonly sheetLayerOnly: number;
  /** Added or removed CAD lines the sheet also shows as added or removed nearby. */
  readonly agreedCount: number;
  /** Added or removed CAD lines not fully shown by the sheet. */
  readonly cadOnlyCount: number;
  readonly cadOnly: readonly UnderlayPairChange[];
  /** Added or removed sheet lines not fully shown by the CAD file. */
  readonly sheetOnlyCount: number;
  readonly sheetOnly: readonly UnderlayPairChange[];
  readonly truncated: boolean;
  readonly summary: string;
  /** Saved linework only: it cannot say which file of the pair is right. */
  readonly scope: "stored_segments_only";
  /** Cross-check of CAD vs PDF vector text changes, omitted only when `includeText` is false. */
  readonly textCrossCheck?: UnderlayTextCrossCheck;
}

export interface UnderlayPairIds {
  readonly before: { readonly cad: string; readonly sheet: string };
  readonly after: { readonly cad: string; readonly sheet: string };
}

/** Every added and removed line of one revision comparison, with layer-only changes taken out. */
function changesOf(
  model: Pick<ModelState, "modelId" | "revision" | "elements">,
  beforeId: string, afterId: string, gridMm: number, limit: number,
  includeText: boolean, textToleranceMm: number,
) {
  if (beforeId === afterId) throw new Error("Choose two different drawings to compare.");
  const before = readUnderlay(model, beforeId), after = readUnderlay(model, afterId);
  const all: UnderlayPairChange[] = [];
  const linework = compareLinework(model, before, after, gridMm, limit, (row, change) => { all.push({ ...row, change }); });
  const textDiff = includeText ? compareTextsFull(before, after, textToleranceMm, limit) : null;
  const comparison: UnderlayLineworkComparison = textDiff ? { ...linework, textChanges: textDiff.report } : linework;
  // The same line on another layer is a removal plus an addition: count it once, as a layer change.
  const place = (row: LineworkRow) => JSON.stringify([row.startMm, row.endMm]);
  const tally = (change: UnderlayPairChange["change"]) => {
    const at = new Map<string, number>();
    for (const row of all) if (row.change === change) at.set(place(row), (at.get(place(row)) ?? 0) + row.count);
    return at;
  };
  const addedAt = tally("added"), removedAt = tally("removed");
  const budget = { added: new Map<string, number>(), removed: new Map<string, number>() };
  let layerOnly = 0;
  for (const [key, n] of addedAt) {
    const both = Math.min(n, removedAt.get(key) ?? 0);
    if (both === 0) continue;
    budget.added.set(key, both);
    budget.removed.set(key, both);
    layerOnly += both;
  }
  const moves: UnderlayPairChange[] = [];
  for (const row of all) {
    const left = budget[row.change], key = place(row);
    const drop = Math.min(row.count, left.get(key) ?? 0);
    left.set(key, (left.get(key) ?? 0) - drop);
    if (row.count > drop) moves.push({ ...row, count: row.count - drop });
  }
  return { comparison, frame: after.geometry.frame, format: after.basis.sourceFormat, name: after.basis.sourceName, moves, layerOnly, textDiff };
}

const SIN_PARALLEL = Math.sin((5 * Math.PI) / 180);

type Interval = readonly [from: number, to: number];

function axisOf(r: UnderlayPairChange) {
  const x = r.endMm.x - r.startMm.x, y = r.endMm.y - r.startMm.y, z = r.endMm.z - r.startMm.z;
  const length = Math.hypot(x, y, z);
  return length > 0 && Number.isFinite(length) ? { x: x / length, y: y / length, z: z / length, length } : null;
}

/** The part of one change covered by a nearby, similarly directed change in the other drawing. */
function coveredBy(p: UnderlayPairChange, u: NonNullable<ReturnType<typeof axisOf>>, q: UnderlayPairChange, tol: number): Interval | null {
  if (p.change !== q.change) return null;
  const v = axisOf(q);
  if (!v || Math.hypot(u.y * v.z - u.z * v.y, u.z * v.x - u.x * v.z, u.x * v.y - u.y * v.x) > SIN_PARALLEL) return null;
  const project = (point: RunPoint) => {
    const x = point.x - p.startMm.x, y = point.y - p.startMm.y, z = point.z - p.startMm.z;
    const at = x * u.x + y * u.y + z * u.z;
    return { at, distance: Math.hypot(x - u.x * at, y - u.y * at, z - u.z * at) };
  };
  const a = project(q.startMm), b = project(q.endMm);
  if (a.distance > tol || b.distance > tol) return null;
  const from = Math.max(0, Math.min(a.at, b.at)), to = Math.min(u.length, Math.max(a.at, b.at));
  return to > from ? [from, to] : null;
}

/** Check coverage of each changed line in the other drawing. PDF can split a line into several pieces. */
function seenIn(from: readonly UnderlayPairChange[], to: readonly UnderlayPairChange[], tol: number, frame: ResolvedUnderlayFrame): boolean[] {
  if (from.length === 0 || to.length === 0) return from.map(() => false);
  // Index the changes in the common drawing plane, including vertical sections.
  // Only the exact 3D check below can decide whether their lengths overlap.
  const onPlane = (p: RunPoint) => {
    const { u, v } = model3dToUnderlayPlane(frame, p);
    return { x: u, y: v };
  };
  const outline = (r: UnderlayPairChange) => [onPlane(r.startMm), onPlane(r.endMm)];
  const grid = new OutlineGrid(Math.max(tol, 2000), () => false, to.map((row) => ({ row, outline: outline(row) })));
  return from.map((r) => {
    const axis = axisOf(r);
    if (!axis) return false;
    const intervals: Interval[] = [];
    for (const { row } of grid.candidates(outline(r), tol)) {
      const covered = coveredBy(r, axis, row, tol);
      if (!covered) continue;
      if (covered[0] <= tol && covered[1] >= axis.length - tol) return true;
      intervals.push(covered);
    }
    // A continuous chain of adjacent pieces may cover the line. A short
    // mid-line stub or a long gap cannot stand in for the missing part.
    let upTo = 0;
    for (const [start, end] of intervals.sort((a, b) => a[0] - b[0])) {
      if (start > upTo + tol) return false;
      upTo = Math.max(upTo, end);
      if (upTo >= axis.length - tol) return true;
    }
    return false;
  });
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function textChangeMatches(a: UnderlayTextChangeEntry, b: UnderlayTextChangeEntry): boolean {
  if (a.change !== b.change) return false;
  if (a.change === "changed" && b.change === "changed") {
    return crossTextKey(a.beforeText) === crossTextKey(b.beforeText) && crossTextKey(a.afterText) === crossTextKey(b.afterText);
  }
  if (a.change !== "changed" && b.change !== "changed") {
    return crossTextKey(a.text) === crossTextKey(b.text);
  }
  return false;
}

function crossCheckTexts(
  cadName: string,
  sheetName: string,
  cadText: TextComparisonFull,
  sheetText: TextComparisonFull,
  pairToleranceMm: number,
  frame: ResolvedUnderlayFrame,
  limit: number,
): UnderlayTextCrossCheck {
  if (cadText.report.status === "unavailable" || sheetText.report.status === "unavailable") {
    const reasons = [
      cadText.report.status === "unavailable" ? cadText.report.reason : "",
      sheetText.report.status === "unavailable" ? sheetText.report.reason : "",
    ].filter(Boolean);
    return { status: "unavailable", reason: reasons.join(" ") };
  }

  const project = (items: readonly UnderlayTextChangeEntry[]) =>
    items.map((entry) => {
      const { u, v } = model3dToUnderlayPlane(frame, entry.atMm);
      return { entry, u, v };
    });
  const cadItems = project(cadText.allChanges);
  const pdfItems = project(sheetText.allChanges);
  const cell = Math.max(pairToleranceMm, 1);
  const pdfGrid = buildPlaneGrid(pdfItems, cell);

  const usedCad = new Uint8Array(cadItems.length);
  const usedPdf = new Uint8Array(pdfItems.length);
  const candidates: { readonly ci: number; readonly pi: number; readonly dist: number }[] = [];

  for (const [ci, c] of cadItems.entries()) {
    for (const pi of gridCandidates(pdfGrid, c.u, c.v, cell)) {
      const p = pdfItems[pi];
      if (!p || !textChangeMatches(c.entry, p.entry)) continue;
      const dist = dist3(c.entry.atMm, p.entry.atMm);
      if (dist <= pairToleranceMm + 1e-6) candidates.push({ ci, pi, dist });
    }
  }
  candidates.sort((x, y) => x.dist - y.dist || x.ci - y.ci || x.pi - y.pi);

  const inBoth: UnderlayTextCrossCheckMatch[] = [];
  for (const cand of candidates) {
    if (usedCad[cand.ci] || usedPdf[cand.pi]) continue;
    const c = cadItems[cand.ci];
    const p = pdfItems[cand.pi];
    if (!c || !p) continue;
    usedCad[cand.ci] = 1;
    usedPdf[cand.pi] = 1;
    inBoth.push({
      cad: c.entry,
      pdf: p.entry,
      distanceMm: roundTenth(cand.dist),
    });
  }

  // Secondary pass: when one drawing saw an in-place edit ("changed") and the other shifted the
  // anchor slightly beyond the single-file grid so it saw a "removed" + "added" pair within pairToleranceMm.
  const matchChangedToSplit = (
    primary: readonly { readonly entry: UnderlayTextChangeEntry; readonly u: number; readonly v: number }[],
    usedPrimary: Uint8Array,
    other: readonly { readonly entry: UnderlayTextChangeEntry; readonly u: number; readonly v: number }[],
    usedOther: Uint8Array,
    otherGrid: ReadonlyMap<string, readonly number[]>,
    primaryIsCad: boolean,
  ) => {
    for (const [i, item] of primary.entries()) {
      if (usedPrimary[i] || item.entry.change !== "changed") continue;
      const beforeKey = crossTextKey(item.entry.beforeText);
      const afterKey = crossTextKey(item.entry.afterText);
      let bestRem: { readonly idx: number; readonly dist: number } | null = null;
      let bestAdd: { readonly idx: number; readonly dist: number } | null = null;
      for (const oi of gridCandidates(otherGrid, item.u, item.v, cell)) {
        if (usedOther[oi]) continue;
        const otherItem = other[oi];
        if (!otherItem) continue;
        const o = otherItem.entry;
        const dist = dist3(item.entry.atMm, o.atMm);
        if (dist > pairToleranceMm + 1e-6) continue;
        if (o.change === "removed" && crossTextKey(o.text) === beforeKey && (!bestRem || dist < bestRem.dist)) {
          bestRem = { idx: oi, dist };
        } else if (o.change === "added" && crossTextKey(o.text) === afterKey && (!bestAdd || dist < bestAdd.dist)) {
          bestAdd = { idx: oi, dist };
        }
      }
      if (!bestRem || !bestAdd) continue;
      const remItem = other[bestRem.idx];
      const addItem = other[bestAdd.idx];
      if (!remItem || !addItem) continue;
      const rem = remItem.entry;
      const add = addItem.entry;
      if (rem.change !== "removed" || add.change !== "added") continue;
      usedPrimary[i] = 1;
      usedOther[bestRem.idx] = 1;
      usedOther[bestAdd.idx] = 1;
      const synthetic: UnderlayTextChangeEntry = {
        change: "changed",
        layer: add.layer,
        beforeLayer: rem.layer,
        beforeText: rem.text,
        afterText: add.text,
        kind: add.kind !== "note" ? add.kind : rem.kind,
        atMm: add.atMm,
      };
      const dist = roundTenth(Math.max(bestRem.dist, bestAdd.dist));
      inBoth.push(primaryIsCad ? { cad: item.entry, pdf: synthetic, distanceMm: dist } : { cad: synthetic, pdf: item.entry, distanceMm: dist });
    }
  };

  const cadGrid = buildPlaneGrid(cadItems, cell);
  matchChangedToSplit(cadItems, usedCad, pdfItems, usedPdf, pdfGrid, true);
  matchChangedToSplit(pdfItems, usedPdf, cadItems, usedCad, cadGrid, false);

  const onlyInCad: UnderlayTextChangeEntry[] = [];
  for (const [ci, c] of cadItems.entries()) if (!usedCad[ci]) onlyInCad.push(c.entry);
  const onlyInPdf: UnderlayTextChangeEntry[] = [];
  for (const [pi, p] of pdfItems.entries()) if (!usedPdf[pi]) onlyInPdf.push(p.entry);

  const inBothCount = inBoth.length;
  const onlyInCadCount = onlyInCad.length;
  const onlyInPdfCount = onlyInPdf.length;
  const summary = onlyInCadCount === 0 && onlyInPdfCount === 0
    ? inBothCount === 0
      ? `Neither ${cadName} nor ${sheetName} changes any stored vector text.`
      : `${cadName} and ${sheetName} agree on stored vector text: ${plural(inBothCount, "text change")} match.`
    : [
        onlyInCadCount ? `${plural(onlyInCadCount, "CAD text change")} in ${cadName} ${onlyInCadCount === 1 ? "is" : "are"} not shown on the sheet ${sheetName}.` : "",
        onlyInPdfCount ? `${plural(onlyInPdfCount, "sheet text change")} in ${sheetName} ${onlyInPdfCount === 1 ? "is" : "are"} not shown in the CAD file ${cadName}.` : "",
        "Ask the author which file is current and for a matching reissue before replacing the earlier pair.",
      ].filter(Boolean).join(" ");

  return {
    status: "compared",
    pairToleranceMm,
    inBothCount,
    onlyInPdfCount,
    onlyInCadCount,
    inBoth: inBoth.slice(0, limit),
    onlyInPdf: onlyInPdf.slice(0, limit),
    onlyInCad: onlyInCad.slice(0, limit),
    truncated: inBothCount > limit || onlyInCadCount > limit || onlyInPdfCount > limit || cadText.sourceTruncated || sheetText.sourceTruncated,
    summary,
  };
}

/**
 * Cross-check two revisions of a drawing issued as a CAD file and its PDF
 * sheet. Each file is compared with its own earlier revision
 * (`compareUnderlayLinework`), then the two sets of changes are checked
 * against each other: a CAD change missing from the sheet, or a sheet change
 * missing from the CAD file, usually means one file of the pair was not
 * reissued. Read-only.
 */
export function crossCheckUnderlayPair(
  model: Pick<ModelState, "modelId" | "revision" | "elements">,
  pair: UnderlayPairIds,
  gridMm: number,
  pairToleranceMm: number,
  limit = 30,
  options?: UnderlayCompareOptions,
): UnderlayPairCrossCheck {
  if (!Number.isFinite(pairToleranceMm) || pairToleranceMm <= 0) throw new Error("Choose a positive distance for matching CAD and sheet changes.");
  const ids = [pair.before.cad, pair.before.sheet, pair.after.cad, pair.after.sheet];
  if (new Set(ids).size !== ids.length) throw new Error("Choose four different drawings: the earlier CAD file and sheet, then the later CAD file and sheet.");
  for (const [id, side] of [[pair.before.cad, "cad"], [pair.after.cad, "cad"], [pair.before.sheet, "sheet"], [pair.after.sheet, "sheet"]] as const) {
    const u = model.elements[id];
    if (!isLiveElement(u) || u.kind !== "drawing_underlay") continue;
    const isCad = u.source.format === "dwg" || u.source.format === "dxf";
    if (side === "cad" ? !isCad : u.source.format !== "pdf") {
      throw new Error(`${u.source.name} is a ${u.source.format.toUpperCase()} file. Put each DWG or DXF file on the CAD side and its PDF on the sheet side.`);
    }
  }
  const includeText = options?.includeText !== false;
  const textToleranceMm = options?.textToleranceMm ?? gridMm;
  const cad = changesOf(model, pair.before.cad, pair.after.cad, gridMm, limit, includeText, textToleranceMm);
  const sheet = changesOf(model, pair.before.sheet, pair.after.sheet, gridMm, limit, includeText, textToleranceMm);
  if (!samePlane(cad.frame, sheet.frame)) {
    throw new Error(`${cad.name} and ${sheet.name} sit on different planes. Place the CAD file and its sheet on the same level or plane before cross-checking them.`);
  }
  const cadSeen = seenIn(cad.moves, sheet.moves, pairToleranceMm, cad.frame);
  const sheetSeen = seenIn(sheet.moves, cad.moves, pairToleranceMm, cad.frame);
  const occurrences = (rows: readonly UnderlayPairChange[]) => rows.reduce((n, r) => n + r.count, 0);
  const cadOnly = cad.moves.filter((_, i) => !cadSeen[i]);
  const sheetOnly = sheet.moves.filter((_, i) => !sheetSeen[i]);
  const cadOnlyCount = occurrences(cadOnly), sheetOnlyCount = occurrences(sheetOnly);
  const agreedCount = occurrences(cad.moves) - cadOnlyCount;
  const textCrossCheck = includeText && cad.textDiff && sheet.textDiff
    ? crossCheckTexts(cad.name, sheet.name, cad.textDiff, sheet.textDiff, pairToleranceMm, cad.frame, limit)
    : undefined;
  const reissueAdvice = "Ask the author which file is current and for a matching reissue before replacing the earlier pair.";
  const lineworkMismatch = cadOnlyCount > 0 || sheetOnlyCount > 0;
  const lineworkParts = lineworkMismatch
    ? [
        cadOnlyCount ? `${plural(cadOnlyCount, "CAD change")} in ${cad.name} ${cadOnlyCount === 1 ? "is" : "are"} not fully shown on the sheet ${sheet.name}.` : "",
        sheetOnlyCount ? `${plural(sheetOnlyCount, "sheet change")} in ${sheet.name} ${sheetOnlyCount === 1 ? "is" : "are"} not fully shown in the CAD file ${cad.name}.` : "",
      ].filter(Boolean)
    : [];
  const textMismatch = textCrossCheck?.status === "compared" && (textCrossCheck.onlyInCadCount > 0 || textCrossCheck.onlyInPdfCount > 0);
  const textParts = textMismatch && textCrossCheck.status === "compared"
    ? [
        textCrossCheck.onlyInCadCount ? `${plural(textCrossCheck.onlyInCadCount, "CAD text change")} in ${cad.name} ${textCrossCheck.onlyInCadCount === 1 ? "is" : "are"} not shown on the sheet ${sheet.name}.` : "",
        textCrossCheck.onlyInPdfCount ? `${plural(textCrossCheck.onlyInPdfCount, "sheet text change")} in ${sheet.name} ${textCrossCheck.onlyInPdfCount === 1 ? "is" : "are"} not shown in the CAD file ${cad.name}.` : "",
      ].filter(Boolean)
    : [];
  const summary = !lineworkMismatch && !textMismatch
    ? cad.moves.length === 0 && sheet.moves.length === 0
      ? `Neither ${cad.name} nor ${sheet.name} adds or removes a line.`
      : `${cad.name} and ${sheet.name} agree: every added or removed line in one shows in the other.`
    : [
        ...(lineworkMismatch
          ? lineworkParts
          : [cad.moves.length === 0 && sheet.moves.length === 0
              ? `Neither ${cad.name} nor ${sheet.name} adds or removes a line.`
              : `${cad.name} and ${sheet.name} agree on linework.`]),
        ...textParts,
        reissueAdvice,
      ].join(" ");
  return {
    modelId: model.modelId, modelRevision: model.revision,
    cad: cad.comparison, sheet: sheet.comparison, pairToleranceMm,
    cadLayerOnly: cad.layerOnly, sheetLayerOnly: sheet.layerOnly,
    agreedCount, cadOnlyCount, cadOnly: cadOnly.slice(0, limit), sheetOnlyCount, sheetOnly: sheetOnly.slice(0, limit),
    truncated: cadOnly.length > limit || sheetOnly.length > limit,
    summary, scope: "stored_segments_only",
    ...(textCrossCheck ? { textCrossCheck } : {}),
  };
}
