// SPDX-License-Identifier: Apache-2.0
import { OutlineGrid } from "../outline-grid";
import type { ModelState, Vec2 } from "../types";
import { segmentsProperlyCross } from "./space-geometry";
import type { UnderlayVectorData } from "./types";
import { resolveUnderlayFrame, underlayPointToModel3d } from "./underlay-plane";
import { resolveUnderlayVectors } from "./underlay-vectors";
import {
  orientVectorMarkPoint,
  readVectorMarkChain,
  reviewVectorMarks,
  toVectorMarkPoint,
  type VectorMarkChain,
  type VectorMarkFit,
  type VectorMarkPoint,
  type VectorMarkReview,
  type VectorMarkTransform,
} from "./underlay-vector-marks";

/**
 * Find every copy of a chosen mark on a linked vector PDF page, or in a region of it (#2356, after the single
 * mark review). Read only: it counts and places nothing, it says where the copies are so a script can.
 *
 * By default, a candidate is a run of segments on the exemplar's layer that join end to end with nothing else
 * touching them, and with as many segments as the exemplar. When `includeAttached` is true, the search also
 * extracts exact non-overlapping sub-chains from larger or branching components (for example, a mark attached
 * to a boundary line or a leader) and allows marks touched partway along an edge. Every candidate goes through
 * `reviewVectorMarks`, so the search is always exact: stored coordinates, no snapping, and a turned, scaled or
 * mirrored copy counts only when the script allows that transform.
 */

export interface VectorMarkRegion {
  /** Page points, PDF y up, as stored on the underlay. */
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface VectorMarkSearchSpec {
  readonly underlayId: string;
  /** Indexes into the underlay's `vectors.segments`, 2 to 16, joined end to end on one layer. */
  readonly exemplar: readonly number[];
  /** Transforms that still count as a match. Moving the mark always does. Default none. */
  readonly allow?: readonly VectorMarkTransform[];
  /** Search only marks lying wholly inside this box. Default the whole page. */
  readonly region?: VectorMarkRegion;
  /** Also match copies attached to or touched by other linework on the same layer. Default false. */
  readonly includeAttached?: boolean;
}

export interface VectorMarkCopy extends VectorMarkFit {
  /** The copy's segment indexes, ascending. */
  readonly segments: readonly number[];
  /** Centre of the copy's bounding box, in page points. */
  readonly at: { readonly x: number; readonly y: number };
  readonly bounds: VectorMarkRegion;
  /** The same centre in model millimetres, when the drawing is calibrated and its host can be read. */
  readonly modelAt?: { readonly x: number; readonly y: number; readonly z: number };
  /** True when the copy came from a larger or branching component, or was touched by other linework. */
  readonly attached?: boolean;
  readonly reason: string;
}

export type VectorMarkSearch =
  | {
    readonly status: "searched";
    readonly reason: string;
    /** The exemplar's layer name; only that layer is searched. */
    readonly layer: string;
    readonly corners: number;
    readonly closed: boolean;
    /** Copies that count, in reading order: top of the page first, then left to right. */
    readonly copies: readonly VectorMarkCopy[];
    /** Copies through a transform the script did not allow. They do not count. */
    readonly needsOptIn: readonly VectorMarkCopy[];
    /** Runs with the exemplar's segment count that were compared. */
    readonly checked: number;
    /** Compared runs that are not copies. */
    readonly notCopies: number;
    /** Runs with a different segment count, including marks joined to other linework when includeAttached is false. */
    readonly otherShapes: number;
    /** Runs left out because they cross the region's edge. */
    readonly crossingRegion: number;
    /** True when more than MAX_VECTOR_MARK_COPIES were found and the lists stop there. */
    readonly truncated: boolean;
    /** Connected components skipped because they exceed MAX_ATTACHED_COMPONENT_SEGMENTS when includeAttached is true. */
    readonly denseSkipped?: number;
    /** Why `modelAt` is missing, when it is. */
    readonly modelNote?: string;
  }
  | { readonly status: "unavailable"; readonly reason: string };

export const MAX_VECTOR_MARK_COPIES = 1000;
/** Cap on connected component size for sub-chain search so dense meshes are skipped cleanly instead of stalling. */
export const MAX_ATTACHED_COMPONENT_SEGMENTS = 2000;

const unavailable = (reason: string): VectorMarkSearch => ({ status: "unavailable", reason });

function regionProblem(r: VectorMarkRegion | undefined): string | null {
  if (!r) return null;
  const v = [r.minX, r.minY, r.maxX, r.maxY];
  if (!v.every((n) => typeof n === "number" && Number.isFinite(n))) return "The region needs finite minX, minY, maxX and maxY in page points.";
  if (!(r.maxX > r.minX && r.maxY > r.minY)) return "The region is empty: maxX and maxY must be larger than minX and minY.";
  return null;
}

interface PageLine {
  readonly index: number;
  readonly outline: readonly [Vec2, Vec2];
}

/** Runs of segments on one layer that share endpoints, by exact stored coordinates. */
function runsOnLayer(vectors: UnderlayVectorData, layer: number) {
  // Index the entire layer, including linework that extends beyond the requested region.
  const grid = new OutlineGrid<PageLine>(32, () => false);
  const parent = new Map<number, number>();
  const find = (i: number): number => {
    let r = i;
    while (parent.get(r) !== r) r = parent.get(r) ?? r;
    let c = i;
    while (c !== r) { const n = parent.get(c) ?? r; parent.set(c, r); c = n; }
    return r;
  };
  const firstAt = new Map<string, number>();
  vectors.segments.forEach((seg, i) => {
    if (seg[4] !== layer) return;
    parent.set(i, i);
    for (const k of [`${seg[0]},${seg[1]}`, `${seg[2]},${seg[3]}`]) {
      const other = firstAt.get(k);
      if (other === undefined) firstAt.set(k, i);
      else parent.set(find(i), find(other));
    }
  });
  const groups = new Map<number, PageLine[]>();
  // Parent keys retain page order, so each run's segment indices are already ascending.
  for (const i of parent.keys()) {
    const seg = vectors.segments[i];
    if (!seg) continue;
    const line: PageLine = { index: i, outline: [{ x: seg[0], y: seg[1] }, { x: seg[2], y: seg[3] }] };
    grid.add(line);
    const r = find(i);
    const g = groups.get(r);
    if (g) g.push(line); else groups.set(r, [line]);
  }
  return { runs: groups.values(), grid };
}

/** How close, in page points, an endpoint must sit to a segment to touch it part way along. */
const TOUCH_PT = 1e-3;

function onInterior(p: Vec2, a: Vec2, b: Vec2): boolean {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (!(len2 > 0)) return false;
  const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  const len = Math.sqrt(len2);
  if (t * len <= TOUCH_PT || (1 - t) * len <= TOUCH_PT) return false;
  return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / len <= TOUCH_PT;
}

/** Shared endpoints already join runs. Also reject mid-edge contacts and lines crossing between endpoints. */
function touchedMidway(grid: OutlineGrid<PageLine>, run: readonly PageLine[]): boolean {
  for (const line of run) {
    const [a, b] = line.outline;
    for (const other of grid.candidates(line.outline, TOUCH_PT)) {
      if (run.includes(other)) continue;
      const [c, d] = other.outline;
      if (Math.max(c.x, d.x) < Math.min(a.x, b.x) - TOUCH_PT || Math.min(c.x, d.x) > Math.max(a.x, b.x) + TOUCH_PT
        || Math.max(c.y, d.y) < Math.min(a.y, b.y) - TOUCH_PT || Math.min(c.y, d.y) > Math.max(a.y, b.y) + TOUCH_PT) continue;
      if (segmentsProperlyCross(a, b, c, d) || onInterior(c, a, b) || onInterior(d, a, b)
        || onInterior(a, c, d) || onInterior(b, c, d)) return true;
    }
  }
  return false;
}

function boundsOf(run: readonly PageLine[]): VectorMarkRegion {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const { outline: [a, b] } of run) {
    minX = Math.min(minX, a.x, b.x); maxX = Math.max(maxX, a.x, b.x);
    minY = Math.min(minY, a.y, b.y); maxY = Math.max(maxY, a.y, b.y);
  }
  return { minX, minY, maxX, maxY };
}

const inside = (b: VectorMarkRegion, r: VectorMarkRegion) => b.minX >= r.minX && b.maxX <= r.maxX && b.minY >= r.minY && b.maxY <= r.maxY;
const overlaps = (b: VectorMarkRegion, r: VectorMarkRegion) => b.minX <= r.maxX && b.maxX >= r.minX && b.minY <= r.maxY && b.maxY >= r.minY;
/** Page centre to the nearest ten-thousandth of a point, so a centre reads back the way it was drawn. */
const centre = (a: number, b: number) => Math.round(((a + b) / 2) * 10000) / 10000;

type Position = (p: { readonly x: number; readonly y: number }) => { readonly x: number; readonly y: number; readonly z: number } | undefined;
type MatchedReview = Extract<VectorMarkReview, { status: "match" | "needs_opt_in" }>;

const absBigInt = (v: bigint) => (v < 0n ? -v : v);
const comparePoints = (a: VectorMarkPoint, b: VectorMarkPoint) => (a[0] !== b[0] ? (a[0] < b[0] ? -1 : 1) : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
const undirectedEdgeKey = (a: VectorMarkPoint, b: VectorMarkPoint) =>
  comparePoints(a, b) <= 0 ? `${a[0]},${a[1]}|${b[0]},${b[1]}` : `${b[0]},${b[1]}|${a[0]},${a[1]}`;

function compareRuns(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

/** Precompute the exemplar's edge vectors in all 8 axis-aligned orientations (4 turns × optional mirror). */
function orientedStepSets(chain: VectorMarkChain): readonly (readonly VectorMarkPoint[])[] {
  const pts = chain.points;
  const n = chain.closed ? pts.length : pts.length - 1;
  const base: VectorMarkPoint[] = [];
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (!a || !b) continue;
    base.push([b[0] - a[0], b[1] - a[1]]);
  }
  const sets: VectorMarkPoint[][] = [];
  for (const mirror of [false, true]) {
    for (let turns = 0; turns < 4; turns++) {
      sets.push(base.map((v) => orientVectorMarkPoint(v, turns, mirror)));
    }
  }
  return sets;
}

interface SubChainCandidate {
  readonly geomKey: string;
  readonly edgeKeys: readonly string[];
  readonly bounds: VectorMarkRegion;
  readonly at: { readonly x: number; readonly y: number };
  readonly review: MatchedReview;
}

interface ClaimedSubChain {
  readonly run: readonly number[];
  readonly bounds: VectorMarkRegion;
  readonly at: { readonly x: number; readonly y: number };
  readonly review: MatchedReview;
}

/**
 * Extract exact, deterministic, non-overlapping sub-chains matching the exemplar inside one connected component.
 * Because the first matched edge fixes translation, orientation and exact rational scale, every subsequent vertex
 * is uniquely determined in O(1) via exact integer arithmetic — no backtracking or exponential search.
 */
function findAttachedSubChains(
  vectors: UnderlayVectorData,
  lines: readonly PageLine[],
  exemplar: readonly number[],
  exemplarSet: ReadonlySet<number>,
  allow: readonly VectorMarkTransform[] | undefined,
  stepSets: readonly (readonly VectorMarkPoint[])[],
  closed: boolean,
  region: VectorMarkRegion | undefined,
): { readonly matches: readonly ClaimedSubChain[]; readonly crossing: number } {
  const n = exemplar.length;
  const lineByIndex = new Map<number, PageLine>();
  const edgeMap = new Map<string, number[]>();
  const edges: { readonly index: number; readonly key: string; readonly a: VectorMarkPoint; readonly b: VectorMarkPoint }[] = [];
  for (const line of lines) {
    if (exemplarSet.has(line.index)) continue;
    const a = toVectorMarkPoint(line.outline[0].x, line.outline[0].y);
    const b = toVectorMarkPoint(line.outline[1].x, line.outline[1].y);
    if (!a || !b || (a[0] === b[0] && a[1] === b[1])) continue;
    lineByIndex.set(line.index, line);
    const k = undirectedEdgeKey(a, b);
    const bucket = edgeMap.get(k);
    if (bucket) bucket.push(line.index); else edgeMap.set(k, [line.index]);
    edges.push({ index: line.index, key: k, a, b });
  }
  if (edges.length < n) return { matches: [], crossing: 0 };

  const seen = new Set<string>();
  const crossingSeen = new Set<string>();
  const candidates: SubChainCandidate[] = [];

  for (const edge of edges) {
    for (const [u, v] of [[edge.a, edge.b], [edge.b, edge.a]] as const) {
      const vx = v[0] - u[0], vy = v[1] - u[1];
      for (const steps of stepSets) {
        const s0 = steps[0];
        if (!s0) continue;
        if (s0[0] * vy !== s0[1] * vx) continue;
        if (s0[0] * vx + s0[1] * vy <= 0n) continue;
        const num = s0[0] !== 0n ? absBigInt(vx) : absBigInt(vy);
        const den = s0[0] !== 0n ? absBigInt(s0[0]) : absBigInt(s0[1]);
        if (num * 2n < den || num > den * 2n) continue;

        const picked: number[] = [edge.index];
        const pickedSet = new Set<number>([edge.index]);
        const edgeKeys: string[] = [edge.key];
        let curr = v;
        let ok = true;
        for (let k = 1; k < n; k++) {
          const sk = steps[k];
          if (!sk) { ok = false; break; }
          const dxNum = sk[0] * num, dyNum = sk[1] * num;
          if (dxNum % den !== 0n || dyNum % den !== 0n) { ok = false; break; }
          const next: VectorMarkPoint = [curr[0] + dxNum / den, curr[1] + dyNum / den];
          const ek = undirectedEdgeKey(curr, next);
          const bucket = edgeMap.get(ek);
          if (!bucket) { ok = false; break; }
          const idx = bucket.find((id) => !pickedSet.has(id));
          if (idx === undefined) { ok = false; break; }
          picked.push(idx);
          pickedSet.add(idx);
          edgeKeys.push(ek);
          curr = next;
        }
        if (!ok) continue;
        if (closed && (curr[0] !== u[0] || curr[1] !== u[1])) continue;

        const geomKey = [...edgeKeys].sort().join(";");
        if (seen.has(geomKey) || crossingSeen.has(geomKey)) continue;
        const sampleRun = picked.sort((a, b) => a - b);
        const subLines = sampleRun.flatMap((idx) => {
          const found = lineByIndex.get(idx);
          return found ? [found] : [];
        });
        if (subLines.length !== n) continue;
        const subBounds = boundsOf(subLines);
        if (region && !inside(subBounds, region)) {
          if (overlaps(subBounds, region)) crossingSeen.add(geomKey);
          continue;
        }
        seen.add(geomKey);
        const review = reviewVectorMarks(vectors, { exemplar, candidate: sampleRun, ...(allow ? { allow } : {}) });
        if (review.status !== "match" && review.status !== "needs_opt_in") continue;
        candidates.push({
          geomKey,
          edgeKeys,
          bounds: subBounds,
          at: { x: centre(subBounds.minX, subBounds.maxX), y: centre(subBounds.minY, subBounds.maxY) },
          review,
        });
      }
    }
  }

  // Deterministic non-overlapping selection: prefer allowed copies, then reading order, then geometry key.
  candidates.sort((a, b) =>
    (a.review.status === "match" ? 0 : 1) - (b.review.status === "match" ? 0 : 1)
    || b.at.y - a.at.y
    || a.at.x - b.at.x
    || (a.geomKey < b.geomKey ? -1 : a.geomKey > b.geomKey ? 1 : 0));

  const claimed = new Set<number>();
  const matches: ClaimedSubChain[] = [];
  for (const cand of candidates) {
    const run: number[] = [];
    const localClaim = new Set<number>();
    let available = true;
    for (const ek of cand.edgeKeys) {
      const bucket = edgeMap.get(ek);
      const idx = bucket?.find((id) => !claimed.has(id) && !localClaim.has(id));
      if (idx === undefined) { available = false; break; }
      run.push(idx);
      localClaim.add(idx);
    }
    if (!available) continue;
    run.sort((a, b) => a - b);
    for (const idx of run) claimed.add(idx);
    matches.push({ run, bounds: cand.bounds, at: cand.at, review: cand.review });
  }
  return { matches, crossing: crossingSeen.size };
}

/** Search a PDF page's stored vectors for copies of the exemplar. `toModel` adds model positions when given. */
export function findVectorMarks(
  vectors: UnderlayVectorData,
  spec: Omit<VectorMarkSearchSpec, "underlayId">,
  toModel?: Position,
): VectorMarkSearch {
  const bad = regionProblem(spec.region);
  if (bad) return unavailable(bad);
  if (spec.includeAttached !== undefined && typeof spec.includeAttached !== "boolean") {
    return unavailable("includeAttached must be true or false.");
  }
  const exemplarSet = new Set(spec.exemplar);
  const exemplar = readVectorMarkChain(vectors, spec.exemplar, "exemplar");
  if (!exemplar.ok) return unavailable(exemplar.reason);
  const layer = exemplar.layer;
  const n = spec.exemplar.length;
  const region = spec.region;
  const includeAttached = spec.includeAttached === true;
  const stepSets = includeAttached ? orientedStepSets(exemplar.chain) : undefined;
  const copies: VectorMarkCopy[] = [];
  const needsOptIn: VectorMarkCopy[] = [];
  let checked = 0, notCopies = 0, otherShapes = 0, crossingRegion = 0, denseSkipped = 0, truncated = false;
  const recordCopy = (r: MatchedReview, run: readonly number[], bounds: VectorMarkRegion, at: { readonly x: number; readonly y: number }, attached: boolean) => {
    const list = r.status === "match" ? copies : needsOptIn;
    if (copies.length + needsOptIn.length >= MAX_VECTOR_MARK_COPIES) { truncated = true; return; }
    const { status: _s, ...fit } = r;
    const modelAt = toModel?.(at);
    list.push({ ...fit, segments: run, at, bounds, ...(modelAt ? { modelAt } : {}), ...(attached ? { attached: true } : {}) });
  };
  const { runs, grid } = runsOnLayer(vectors, layer);
  for (const lines of runs) {
    const hasExemplar = lines.some(({ index }) => exemplarSet.has(index));
    if (!includeAttached) {
      if (hasExemplar) continue;
      const bounds = boundsOf(lines);
      if (region && !inside(bounds, region)) {
        if (overlaps(bounds, region)) crossingRegion++;
        continue;
      }
      if (lines.length !== n || touchedMidway(grid, lines)) { otherShapes++; continue; }
      const run = lines.map(({ index }) => index);
      checked++;
      const r = reviewVectorMarks(vectors, { exemplar: spec.exemplar, candidate: run, ...(spec.allow ? { allow: spec.allow } : {}) });
      if (r.status !== "match" && r.status !== "needs_opt_in") { notCopies++; continue; }
      const at = { x: centre(bounds.minX, bounds.maxX), y: centre(bounds.minY, bounds.maxY) };
      recordCopy(r, run, bounds, at, false);
      continue;
    }

    if (hasExemplar && lines.length === n) continue;
    const bounds = boundsOf(lines);
    if (lines.length === n && !hasExemplar) {
      if (region && !inside(bounds, region)) {
        if (overlaps(bounds, region)) crossingRegion++;
        continue;
      }
      const run = lines.map(({ index }) => index);
      checked++;
      const r = reviewVectorMarks(vectors, { exemplar: spec.exemplar, candidate: run, ...(spec.allow ? { allow: spec.allow } : {}) });
      if (r.status !== "match" && r.status !== "needs_opt_in") { notCopies++; continue; }
      const at = { x: centre(bounds.minX, bounds.maxX), y: centre(bounds.minY, bounds.maxY) };
      recordCopy(r, run, bounds, at, touchedMidway(grid, lines));
      continue;
    }
    if (lines.length < n) {
      if (region && !inside(bounds, region)) {
        if (overlaps(bounds, region)) crossingRegion++;
        continue;
      }
      otherShapes++;
      continue;
    }
    if (region && !overlaps(bounds, region)) continue;
    if (lines.length > MAX_ATTACHED_COMPONENT_SEGMENTS) {
      denseSkipped++;
      otherShapes++;
      continue;
    }
    const { matches, crossing } = findAttachedSubChains(
      vectors, lines, spec.exemplar, exemplarSet, spec.allow, stepSets ?? [], exemplar.chain.closed, region,
    );
    crossingRegion += crossing;
    for (const m of matches) {
      checked++;
      recordCopy(m.review, m.run, m.bounds, m.at, true);
    }
    if (matches.length === 0 && !hasExemplar) {
      if (region && !inside(bounds, region)) {
        if (crossing === 0) crossingRegion++;
      } else {
        otherShapes++;
      }
    }
  }
  const order = (a: VectorMarkCopy, b: VectorMarkCopy) => b.at.y - a.at.y || a.at.x - b.at.x || compareRuns(a.segments, b.segments);
  copies.sort(order); needsOptIn.sort(order);
  const where = region ? "in the region" : "on the page";
  const optIn = needsOptIn.length ? `; ${needsOptIn.length} more count only with an opt-in` : "";
  const dense = denseSkipped ? `; ${denseSkipped} dense ${denseSkipped === 1 ? "component was" : "components were"} skipped` : "";
  return {
    status: "searched",
    reason: `${copies.length} ${copies.length === 1 ? "copy" : "copies"} of the exemplar ${where}${optIn}${dense}.`,
    layer: vectors.layers[layer]?.name ?? String(layer),
    corners: exemplar.chain.points.length, closed: exemplar.chain.closed,
    copies, needsOptIn, checked, notCopies, otherShapes, crossingRegion, truncated,
    ...(denseSkipped ? { denseSkipped } : {}),
  };
}

/** Search a linked PDF page for every copy of the exemplar. Model positions come with a calibrated, hosted drawing. */
export function findUnderlayVectorMarks(model: Pick<ModelState, "elements">, spec: VectorMarkSearchSpec): VectorMarkSearch {
  const el = model.elements[spec.underlayId];
  if (!el || el.kind !== "drawing_underlay") return unavailable(`"${spec.underlayId}" is not a linked drawing.`);
  if (el.source.format === "image") return unavailable("The linked drawing is an image. Raster content is not read.");
  if (el.source.format !== "pdf") return unavailable("Only linked PDF pages are searched. This drawing is " + el.source.format.toUpperCase() + ".");
  const resolved = resolveUnderlayVectors(model.elements, el);
  if (resolved.status === "missing") return unavailable(resolved.reason);
  if (resolved.status === "none" || !resolved.vectors.segments.length) return unavailable("This PDF page has no stored vector segments. It may be a scan.");
  const cal = el.calibration;
  // resolveUnderlayFrame falls back to elevation 0 for a level it can't see; a position must fail closed instead.
  const placement = el.placement ?? { kind: "level" as const, levelId: el.levelId };
  const levelSeen = (id: string | undefined) => !id || model.elements[id]?.kind === "level";
  const plane = placement.kind === "reference_plane" ? model.elements[placement.referencePlaneId] : undefined;
  // A plane without its own base elevation takes its level's, so that level must be read too.
  const hostSeen = placement.kind === "level" ? model.elements[placement.levelId]?.kind === "level"
    : placement.kind === "reference_plane"
      ? plane?.kind === "reference_plane" && (placement.baseElevationMm !== undefined || levelSeen(plane.levelId))
      : true;
  const frame = cal && hostSeen ? resolveUnderlayFrame(model.elements, el) : null;
  const toModel: Position | undefined = cal && frame ? (p) => underlayPointToModel3d(frame, cal, p) : undefined;
  const found = findVectorMarks(resolved.vectors, spec, toModel);
  if (found.status !== "searched" || toModel) return found;
  return { ...found, modelNote: cal ? "The drawing's host level, plane or view wasn't read, so only page positions are given. Read the levels (reads.levels) for model positions." : "The drawing isn't calibrated, so only page positions are given." };
}
