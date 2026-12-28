import { lengthText, unitSystemOf } from "../display-units";
import { nominalSizeText, sizeLabel } from "../routing/rules";
import { systemLineCode } from "../routing/system-graphics";
import type { BimElement, ModelState, RunFitting, RunSegment, Vec2, Wall } from "../types";
import { fittingPlanStyle, isSingleLineRun } from "./runs";
import type { DetailLevel } from "../part-model/schema";

/** One single-line horizontal run segment participating in a vertically stacked plan group. */
export interface StackedRunMember {
  readonly el: RunSegment;
  /** World elevation of the segment midpoint, mm. */
  readonly z: number;
  /** Elevation relative to the view's associated level datum, mm. */
  readonly zRel: number;
  /** Final 2D plan-only display offset applied to this segment, model mm. */
  readonly offset: Vec2;
}

/** A group of 2+ horizontally coincident single-line runs separated vertically in Z. */
export interface StackedRunGroup {
  /** Members sorted highest elevation first, with deterministic system/id tie-break. */
  readonly members: readonly StackedRunMember[];
  /** Shared anchor point on the outermost displayed run line, model mm. */
  readonly calloutAnchor: Vec2;
  /** Unit normal pointing away from the stacked band (or enclosing wall) for callout placement. */
  readonly calloutNormal: Vec2;
  /** Canonical unit axis along the stacked runs. */
  readonly axis: Vec2;
  /** True when the group was fanned out clear of an enclosing parallel wall. */
  readonly wallCleared: boolean;
}

/** Optional per-endpoint display offset overrides so connected corners and branches stay joined. */
export interface RunEndpointOffsets {
  readonly start?: Vec2;
  readonly end?: Vec2;
}

/** Complete 2D plan-only schematic layout for vertically stacked single-line runs. */
export interface StackedRunLayout {
  /** Per-segment 2D display offset (model mm). */
  readonly offsets: ReadonlyMap<string, Vec2>;
  /** Per-fitting 2D display offset (model mm), combining orthogonal shifted legs cleanly. */
  readonly fittingOffsets: ReadonlyMap<string, Vec2>;
  /** Per-segment endpoint overrides where a linked fitting sits at a different offset than the segment itself. */
  readonly endpointOffsets: ReadonlyMap<string, RunEndpointOffsets>;
  /** Grouped stacked runs for optional combined multi-line callouts. */
  readonly groups: readonly StackedRunGroup[];
  /** Segment ids belonging to a stacked group (used to suppress redundant per-segment auto labels when callouts are active). */
  readonly groupedSegmentIds: ReadonlySet<string>;
}

/** Minimal view/display inputs required by `computePlanRunLayout` (keeps this module free of cyclic imports). */
export interface StackedRunLayoutInput {
  readonly model: ModelState;
  readonly scale: number;
  readonly detail: DetailLevel;
  readonly ceiling: boolean;
  readonly offsetStackedRuns?: boolean;
  readonly stackedRunSpacingMm?: number;
  readonly floor: number;
  readonly reached: ReadonlyMap<string, number>;
  /** Resolve an element's own partition level elevation (mm) when not in `reached`. */
  readonly ownFloorOf?: (el: BimElement) => number;
  readonly candidates: readonly BimElement[];
  readonly isIncluded: (el: BimElement) => boolean;
  readonly lookOf: (el: BimElement) => {
    readonly visible: boolean;
    readonly detailLevel?: DetailLevel | null;
    readonly singleLineBelowMm?: number | null;
  };
}

interface SingleRunInfo {
  readonly gridIndex: number;
  readonly el: RunSegment;
  /** Endpoint with smaller projection along canonical `u`. */
  readonly a: Vec2;
  /** Endpoint with larger projection along canonical `u`. */
  readonly b: Vec2;
  /** Canonical unit axis (`u.x > 0`, or `u.x === 0 && u.y >= 0`). */
  readonly u: Vec2;
  /** Unit normal `(-u.y, u.x)` matching canonical `u`. */
  readonly n: Vec2;
  readonly len: number;
  readonly z: number;
  readonly zRel: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

interface WallInfo {
  readonly el: Wall;
  readonly u: Vec2;
  readonly n: Vec2;
  readonly len: number;
  readonly halfThickness: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

const EMPTY_LAYOUT: StackedRunLayout = {
  offsets: new Map(),
  fittingOffsets: new Map(),
  endpointOffsets: new Map(),
  groups: [],
  groupedSegmentIds: new Set(),
};

const DEFAULT_SPACING_PAPER_MM = 1.6;
const MIN_SPACING_PAPER_MM = 0.6;
const MAX_SPACING_PAPER_MM = 6.0;
const SAME_SYSTEM_MIN_DZ_MM = 15;
const MIN_OVERLAP_MM = 120;
const PARALLEL_DOT_MIN = 0.985;

function canonicalUnit(dx: number, dy: number, len: number): Vec2 {
  const ux = dx / len;
  const uy = dy / len;
  if (ux < -1e-6 || (Math.abs(ux) <= 1e-6 && uy < 0)) {
    return { x: -ux, y: -uy };
  }
  return { x: ux, y: uy };
}

function addToGrid<T>(grid: Map<string, T[]>, minX: number, minY: number, maxX: number, maxY: number, cellSize: number, item: T): void {
  const gx0 = Math.floor(minX / cellSize);
  const gx1 = Math.floor(maxX / cellSize);
  const gy0 = Math.floor(minY / cellSize);
  const gy1 = Math.floor(maxY / cellSize);
  for (let gx = gx0; gx <= gx1; gx++) {
    for (let gy = gy0; gy <= gy1; gy++) {
      const key = `${gx},${gy}`;
      let bucket = grid.get(key);
      if (!bucket) {
        bucket = [];
        grid.set(key, bucket);
      }
      bucket.push(item);
    }
  }
}

function queryGrid<T>(grid: Map<string, T[]>, minX: number, minY: number, maxX: number, maxY: number, cellSize: number): T[] {
  const gx0 = Math.floor(minX / cellSize);
  const gx1 = Math.floor(maxX / cellSize);
  const gy0 = Math.floor(minY / cellSize);
  const gy1 = Math.floor(maxY / cellSize);
  const seen = new Set<T>();
  const out: T[] = [];
  for (let gx = gx0; gx <= gx1; gx++) {
    for (let gy = gy0; gy <= gy1; gy++) {
      const bucket = grid.get(`${gx},${gy}`);
      if (!bucket) continue;
      for (const item of bucket) {
        if (!seen.has(item)) {
          seen.add(item);
          out.push(item);
        }
      }
    }
  }
  return out;
}

function vecEq(a: Vec2 | undefined, b: Vec2 | undefined): boolean {
  const ax = a?.x ?? 0;
  const ay = a?.y ?? 0;
  const bx = b?.x ?? 0;
  const by = b?.y ?? 0;
  return Math.hypot(ax - bx, ay - by) <= 0.5;
}

type ClearanceAxis = Pick<SingleRunInfo, "a" | "u" | "n" | "len" | "minX" | "minY" | "maxX" | "maxY">;

/** Every member overlaps the seed, so their union along the axis is one interval.
 * Check the full fan even when the shortest run happened to start the group. */
function clearanceAxis(seed: SingleRunInfo, lo: number, hi: number): ClearanceAxis {
  if (lo === 0 && hi === seed.len) return seed;
  const { a, u, n } = seed;
  const start = { x: a.x + lo * u.x, y: a.y + lo * u.y };
  const end = { x: a.x + hi * u.x, y: a.y + hi * u.y };
  return {
    a: start, u, n, len: hi - lo,
    minX: Math.min(start.x, end.x), minY: Math.min(start.y, end.y),
    maxX: Math.max(start.x, end.x), maxY: Math.max(start.y, end.y),
  };
}

/** Signed lateral range of a near-parallel stroke, clipped to the shared span.
 * Earlier groups have already moved on paper, so compare their displayed positions. */
function parallelRange(axis: ClearanceAxis, origin: Vec2, run: SingleRunInfo, shift?: Vec2): { min: number; max: number } | undefined {
  if (Math.abs(axis.u.x * run.u.x + axis.u.y * run.u.y) < PARALLEL_DOT_MIN) return;
  const dx = (shift?.x ?? 0) - axis.a.x;
  const dy = (shift?.y ?? 0) - axis.a.y;
  const ta = (run.a.x + dx) * axis.u.x + (run.a.y + dy) * axis.u.y;
  const tb = (run.b.x + dx) * axis.u.x + (run.b.y + dy) * axis.u.y;
  const lo = Math.max(0, Math.min(ta, tb));
  const hi = Math.min(axis.len, Math.max(ta, tb));
  if (hi - lo < MIN_OVERLAP_MM) return;
  // The overlap guard also keeps the projected length tb - ta away from zero.
  const start = (run.a.x - origin.x + (shift?.x ?? 0)) * axis.n.x + (run.a.y - origin.y + (shift?.y ?? 0)) * axis.n.y;
  const slope = ((run.b.x - run.a.x) * axis.n.x + (run.b.y - run.a.y) * axis.n.y) / (tb - ta);
  const first = start + slope * (lo - ta);
  const last = start + slope * (hi - ta);
  return { min: Math.min(first, last), max: Math.max(first, last) };
}

/** Obstacles for choosing the clearer wall face, in the original candidate order. */
function wallAndPartGrids(input: StackedRunLayoutInput, stackTolMm: number, cellSize: number) {
  const wallGrid = new Map<string, WallInfo[]>();
  const partGrid = new Map<string, Vec2[]>();

  for (const el of input.candidates) {
    if (el.kind !== "wall" && el.kind !== "part") continue;
    if (!input.isIncluded(el) || !input.lookOf(el).visible) continue;

    if (el.kind === "wall") {
      const dx = el.end.x - el.start.x;
      const dy = el.end.y - el.start.y;
      const len = Math.hypot(dx, dy);
      if (len < 10) continue;
      const u = canonicalUnit(dx, dy, len);
      const n = { x: -u.y, y: u.x };
      const halfThickness = Math.max(0, el.thickness / 2);
      const pad = halfThickness + stackTolMm;
      const wInfo: WallInfo = {
        el,
        u,
        n,
        len,
        halfThickness,
        minX: Math.min(el.start.x, el.end.x) - pad,
        maxX: Math.max(el.start.x, el.end.x) + pad,
        minY: Math.min(el.start.y, el.end.y) - pad,
        maxY: Math.max(el.start.y, el.end.y) + pad,
      };
      addToGrid(wallGrid, wInfo.minX, wInfo.minY, wInfo.maxX, wInfo.maxY, cellSize, wInfo);
    } else {
      const pt: Vec2 = { x: el.position.x, y: el.position.y };
      addToGrid(partGrid, pt.x, pt.y, pt.x, pt.y, cellSize, pt);
    }
  }
  return { wallGrid, partGrid };
}

/**
 * Compute 2D plan-only schematic visual offsets for vertically stacked single-line runs,
 * keeping 3D model coordinates untouched while separating coincident runs on plans and sheets.
 *
 * - Floor plans: enabled unless `offsetStackedRuns === false`.
 * - Ceiling plans: enabled when `offsetStackedRuns === true`.
 * - Uses uniform 2D spatial grids for `O(N + G)` expected grouping, wall-cavity, and part-clearance lookup.
 * - Supports both cross-system and same-system runs stacked at distinct elevations (`|dz| >= 15 mm`).
 * - When a stacked group sits inside a parallel wall cavity, fans the runs out cleanly past the
 *   clearer wall face so wall cut lines never hide the primary run.
 * - Combines orthogonal offsets at shared corner fittings and records endpoint bridges so
 *   connected branches and continuing runs remain visually joined.
 */
export function computePlanRunLayout(input: StackedRunLayoutInput): StackedRunLayout {
  const { scale, detail, ceiling, offsetStackedRuns, stackedRunSpacingMm, floor, reached, ownFloorOf, candidates, isIncluded, lookOf } = input;
  const enabled = ceiling ? offsetStackedRuns === true : offsetStackedRuns !== false;
  if (!enabled) return EMPTY_LAYOUT;

  const spacingPaper = Math.min(MAX_SPACING_PAPER_MM, Math.max(MIN_SPACING_PAPER_MM, stackedRunSpacingMm ?? DEFAULT_SPACING_PAPER_MM));
  const offsetStepMm = spacingPaper * scale;
  const stackTolMm = Math.max(85, 1.5 * scale);
  const cellSize = Math.max(500, stackTolMm * 4);

  const singleRuns: SingleRunInfo[] = [];
  const runGrid = new Map<string, number[]>();

  for (const el of candidates) {
    if (el.kind !== "run_segment" || el.flex || !isIncluded(el)) continue;
    const look = lookOf(el);
    if (!look.visible) continue;
    const dx = el.end.x - el.start.x;
    const dy = el.end.y - el.start.y;
    const len = Math.hypot(dx, dy);
    if (len < 10) continue;
    const effDetail = look.detailLevel ?? detail;
    if (!isSingleLineRun(el.domain, el.size, effDetail, look.singleLineBelowMm)) continue;

    const u = canonicalUnit(dx, dy, len);
    const n = { x: -u.y, y: u.x };
    const dotDir = dx * u.x + dy * u.y;
    const a: Vec2 = dotDir >= 0 ? { x: el.start.x, y: el.start.y } : { x: el.end.x, y: el.end.y };
    const b: Vec2 = dotDir >= 0 ? { x: el.end.x, y: el.end.y } : { x: el.start.x, y: el.start.y };
    const levelFloor = reached.get(el.id) ?? (ownFloorOf ? ownFloorOf(el) : floor);
    const z = levelFloor + (el.start.z + el.end.z) / 2;
    const zRel = z - floor;
    const minX = Math.min(a.x, b.x) - stackTolMm;
    const maxX = Math.max(a.x, b.x) + stackTolMm;
    const minY = Math.min(a.y, b.y) - stackTolMm;
    const maxY = Math.max(a.y, b.y) + stackTolMm;
    const idx = singleRuns.length;
    singleRuns.push({ gridIndex: idx, el, a, b, u, n, len, z, zRel, minX, maxX, minY, maxY });
    addToGrid(runGrid, minX, minY, maxX, maxY, cellSize, idx);
  }

  if (singleRuns.length < 2) return EMPTY_LAYOUT;

  let obstacles: ReturnType<typeof wallAndPartGrids> | undefined;
  const offsets = new Map<string, Vec2>();
  const groups: StackedRunGroup[] = [];
  const groupedSegmentIds = new Set<string>();
  const assigned = new Set<string>();

  for (const [i, r0] of singleRuns.entries()) {
    if (assigned.has(r0.el.id)) continue;

    const neighborIndices = queryGrid(runGrid, r0.minX, r0.minY, r0.maxX, r0.maxY, cellSize);
    const group: SingleRunInfo[] = [r0];
    let sharedLo = 0;
    let sharedHi = r0.len;
    let fanLo = 0;
    let fanHi = r0.len;

    for (const j of neighborIndices) {
      if (j <= i) continue;
      const r1 = singleRuns[j];
      if (!r1 || assigned.has(r1.el.id)) continue;
      const sameSystem = r1.el.systemId === r0.el.systemId;
      if (sameSystem && Math.abs(r1.z - r0.z) < SAME_SYSTEM_MIN_DZ_MM) continue;
      const dot = r0.u.x * r1.u.x + r0.u.y * r1.u.y;
      if (Math.abs(dot) < PARALLEL_DOT_MIN) continue;
      const perpDist = Math.abs((r1.a.x - r0.a.x) * r0.n.x + (r1.a.y - r0.a.y) * r0.n.y);
      const effectiveTol = sameSystem ? Math.min(stackTolMm, 50) : stackTolMm;
      if (perpDist > effectiveTol) continue;
      const t1a = (r1.a.x - r0.a.x) * r0.u.x + (r1.a.y - r0.a.y) * r0.u.y;
      const t1b = (r1.b.x - r0.a.x) * r0.u.x + (r1.b.y - r0.a.y) * r0.u.y;
      const start = Math.min(t1a, t1b);
      const end = Math.max(t1a, t1b);
      const lo = Math.max(0, start);
      const hi = Math.min(r0.len, end);
      if (hi - lo < MIN_OVERLAP_MM) continue;
      group.push(r1);
      fanLo = Math.min(fanLo, start);
      fanHi = Math.max(fanHi, end);
      const nextLo = Math.max(sharedLo, lo);
      const nextHi = Math.min(sharedHi, hi);
      if (nextHi - nextLo >= MIN_OVERLAP_MM) {
        sharedLo = nextLo;
        sharedHi = nextHi;
      }
    }

    if (group.length < 2) continue;
    const fan = clearanceAxis(r0, fanLo, fanHi);

    // Guard against fanning a multi-column same-system array (e.g. a 3×2 parallel bank) onto its own adjacent columns.
    const allSameSystem = group.every((item) => item.el.systemId === r0.el.systemId);
    if (allSameSystem) {
      const bandExpand = offsetStepMm * Math.ceil(group.length / 2) + stackTolMm;
      const nearby = queryGrid(
        runGrid,
        fan.minX - bandExpand,
        fan.minY - bandExpand,
        fan.maxX + bandExpand,
        fan.maxY + bandExpand,
        cellSize,
      );
      const groupSet = new Set(group.map((g) => g.el.id));
      const hasAdjacentSiblingColumn = nearby.some((idx) => {
        const s = singleRuns[idx];
        if (!s || groupSet.has(s.el.id) || s.el.systemId !== r0.el.systemId) return false;
        const d = parallelRange(fan, r0.a, s);
        return d !== undefined && ((d.max > 50 && d.min <= bandExpand) || (d.min < -50 && d.max >= -bandExpand));
      });
      if (hasAdjacentSiblingColumn) continue;
    }

    group.sort((x, y) => y.z - x.z || x.el.systemId.localeCompare(y.el.systemId) || x.el.id.localeCompare(y.el.id));
    const [primary, second] = group;
    if (!primary || !second) continue;
    for (const item of group) {
      assigned.add(item.el.id);
      groupedSegmentIds.add(item.el.id);
    }

    const midT = (sharedLo + sharedHi) / 2;
    const midPt: Vec2 = { x: r0.a.x + r0.u.x * midT, y: r0.a.y + r0.u.y * midT };

    // Check whether an enclosing parallel wall houses this stacked group (detail/plan scales <= 1:96).
    // Index obstacles once, only if a group reaches this check at a scale that uses them.
    if (scale <= 96) obstacles ??= wallAndPartGrids(input, stackTolMm, cellSize);
    const nearWalls = obstacles ? queryGrid(obstacles.wallGrid, r0.minX, r0.minY, r0.maxX, r0.maxY, cellSize) : [];
    let hostWall: WallInfo | null = null;
    let bestWallDist = Infinity;
    for (const w of nearWalls) {
      const wDot = Math.abs(w.u.x * r0.u.x + w.u.y * r0.u.y);
      if (wDot < PARALLEL_DOT_MIN) continue;
      const wStartT = (w.el.start.x - r0.a.x) * r0.u.x + (w.el.start.y - r0.a.y) * r0.u.y;
      const wEndT = (w.el.end.x - r0.a.x) * r0.u.x + (w.el.end.y - r0.a.y) * r0.u.y;
      const wLo = Math.max(sharedLo, Math.min(wStartT, wEndT));
      const wHi = Math.min(sharedHi, Math.max(wStartT, wEndT));
      if (wHi - wLo < MIN_OVERLAP_MM) continue;
      let anyInside = false;
      let allNear = true;
      let sumPerp = 0;
      let minPerp = Infinity;
      for (const item of group) {
        const d = Math.abs((item.a.x - w.el.start.x) * r0.n.x + (item.a.y - w.el.start.y) * r0.n.y);
        if (d <= w.halfThickness + 25) anyInside = true;
        if (d > w.halfThickness + stackTolMm) allNear = false;
        sumPerp += d;
        if (d < minPerp) minPerp = d;
      }
      const meanPerp = sumPerp / group.length;
      if (anyInside && allNear && meanPerp <= w.halfThickness + 35 && minPerp < bestWallDist) {
        bestWallDist = minPerp;
        hostWall = w;
      }
    }

    const members: StackedRunMember[] = [];
    let calloutAnchor: Vec2;
    let calloutNormal: Vec2;

    if (hostWall && obstacles) {
      // Prefer the side with fewer nearby parts.
      const bandReach = hostWall.halfThickness + group.length * offsetStepMm + 400;
      const halfSpan = (sharedHi - sharedLo) / 2 + 300;
      const midWallPerp = (midPt.x - hostWall.el.start.x) * r0.n.x + (midPt.y - hostWall.el.start.y) * r0.n.y;
      const centerX = midPt.x - r0.n.x * midWallPerp;
      const centerY = midPt.y - r0.n.y * midWallPerp;
      const extX = halfSpan * Math.abs(r0.u.x) + bandReach * Math.abs(r0.n.x) + 1;
      const extY = halfSpan * Math.abs(r0.u.y) + bandReach * Math.abs(r0.n.y) + 1;
      const nearParts = queryGrid(obstacles.partGrid, centerX - extX, centerY - extY, centerX + extX, centerY + extY, cellSize);
      let plusScore = 0;
      let minusScore = 0;
      for (const pt of nearParts) {
        const along = (pt.x - midPt.x) * r0.u.x + (pt.y - midPt.y) * r0.u.y;
        if (Math.abs(along) > halfSpan) continue;
        const perpFromWall = (pt.x - hostWall.el.start.x) * r0.n.x + (pt.y - hostWall.el.start.y) * r0.n.y;
        if (perpFromWall > hostWall.halfThickness + 10 && perpFromWall < bandReach) plusScore++;
        else if (perpFromWall < -(hostWall.halfThickness + 10) && perpFromWall > -bandReach) minusScore++;
      }
      const baseClear = hostWall.halfThickness + Math.max(0.9 * scale, offsetStepMm * 0.65);
      const outerClear = baseClear + (group.length - 1) * offsetStepMm;
      if (plusScore === minusScore && singleRuns.length > group.length) {
        // Keep one step clear of either edge of the fan, measured from the wall axis.
        const reach = Math.abs(midWallPerp) + outerClear + offsetStepMm;
        const nearby = queryGrid(runGrid, fan.minX - reach, fan.minY - reach, fan.maxX + reach, fan.maxY + reach, cellSize);
        const membersHere = new Set(group);
        const inner = Math.max(0, baseClear - offsetStepMm + 0.5);
        const outer = outerClear + offsetStepMm - 0.5;
        for (const idx of nearby) {
          const run = singleRuns[idx];
          if (!run || membersHere.has(run)) continue;
          const d = parallelRange(fan, hostWall.el.start, run, offsets.get(run.el.id));
          if (!d) continue;
          if (d.max > inner && d.min < outer) plusScore++;
          if (d.min < -inner && d.max > -outer) minusScore++;
        }
      }
      let avgPerp = 0;
      for (const item of group) {
        avgPerp += (item.a.x - hostWall.el.start.x) * r0.n.x + (item.a.y - hostWall.el.start.y) * r0.n.y;
      }
      avgPerp /= group.length;
      const sideSign = plusScore !== minusScore ? (plusScore < minusScore ? 1 : -1) : avgPerp < -10 ? -1 : 1;

      for (const [idx, item] of group.entries()) {
        const itemPerp = (item.a.x - hostWall.el.start.x) * r0.n.x + (item.a.y - hostWall.el.start.y) * r0.n.y;
        const targetPerp = sideSign * (baseClear + idx * offsetStepMm);
        const delta = targetPerp - itemPerp;
        const off: Vec2 = { x: r0.n.x * delta, y: r0.n.y * delta };
        if (Math.hypot(off.x, off.y) > 0.5) offsets.set(item.el.id, off);
        members.push({ el: item.el, z: item.z, zRel: item.zRel, offset: off });
      }

      const midPerpFromWall = (midPt.x - hostWall.el.start.x) * r0.n.x + (midPt.y - hostWall.el.start.y) * r0.n.y;
      const outerPerp = sideSign * outerClear;
      const anchorDelta = outerPerp - midPerpFromWall;
      calloutAnchor = { x: midPt.x + r0.n.x * anchorDelta, y: midPt.y + r0.n.y * anchorDelta };
      calloutNormal = { x: r0.n.x * sideSign, y: r0.n.y * sideSign };
    } else {
      // The highest run stays put. Its axis can differ from the run that
      // started the group, so measure both slots and clearance from it.
      const fromPrimary = (run: SingleRunInfo) =>
        (run.a.x - primary.a.x) * r0.n.x + (run.a.y - primary.a.y) * r0.n.y;
      // Allow all other runs on one side, plus a step beyond the outermost slot.
      const bandExpand = offsetStepMm * group.length + stackTolMm;
      const nearby = queryGrid(
        runGrid,
        fan.minX - bandExpand,
        fan.minY - bandExpand,
        fan.maxX + bandExpand,
        fan.maxY + bandExpand,
        cellSize,
      );
      const groupSet = new Set(group.map((g) => g.el.id));
      let plusNeighbors = 0;
      let minusNeighbors = 0;
      let plusLimit = Infinity;
      let minusLimit = Infinity;
      for (const idx of nearby) {
        const s = singleRuns[idx];
        if (!s || groupSet.has(s.el.id)) continue;
        const pd = parallelRange(fan, primary.a, s, offsets.get(s.el.id));
        if (pd === undefined) continue;
        if (pd.max > 1 && pd.min <= bandExpand) {
          plusNeighbors++;
          plusLimit = Math.min(plusLimit, Math.max(0, pd.min));
        }
        if (pd.min < -1 && pd.max >= -bandExpand) {
          minusNeighbors++;
          minusLimit = Math.min(minusLimit, Math.max(0, -pd.max));
        }
      }
      const secondPerp = fromPrimary(second);
      const firstSign =
        plusNeighbors !== minusNeighbors
          ? plusNeighbors < minusNeighbors
            ? 1
            : -1
          : secondPerp < -1
            ? -1
            : 1;

      let outerSigned = 0;
      let plusSlots = 0;
      let minusSlots = 0;
      for (const [idx, item] of group.entries()) {
        let slot = 0;
        if (idx > 0) {
          // Alternate while both sides have room. Leave one paper step to the
          // nearest parallel stroke when only one side can take the next run.
          const fitsPlus = (plusSlots + 2) * offsetStepMm <= plusLimit + 0.5;
          const fitsMinus = (minusSlots + 2) * offsetStepMm <= minusLimit + 0.5;
          const preferPlus = plusSlots === minusSlots ? firstSign > 0 : plusSlots < minusSlots;
          if (fitsPlus === fitsMinus ? preferPlus : fitsPlus) {
            plusSlots++;
            slot = plusSlots;
          } else {
            minusSlots++;
            slot = -minusSlots;
          }
        }
        if (Math.abs(slot) > Math.abs(outerSigned)) outerSigned = slot;
        const delta = slot * offsetStepMm - fromPrimary(item);
        const off: Vec2 = { x: r0.n.x * delta, y: r0.n.y * delta };
        if (slot !== 0) offsets.set(item.el.id, off);
        members.push({ el: item.el, z: item.z, zRel: item.zRel, offset: off });
      }
      const anchorDelta = outerSigned * offsetStepMm - fromPrimary(r0);
      calloutAnchor = { x: midPt.x + r0.n.x * anchorDelta, y: midPt.y + r0.n.y * anchorDelta };
      calloutNormal = { x: r0.n.x * firstSign, y: r0.n.y * firstSign };
    }

    // A shifted line can enter a later group's search area from outside it.
    // Preserve authored locations for grouping. queryGrid returns each index once.
    for (const item of group) {
      const shift = offsets.get(item.el.id);
      if (shift) addToGrid(runGrid, item.minX + shift.x, item.minY + shift.y, item.maxX + shift.x, item.maxY + shift.y, cellSize, item.gridIndex);
    }

    groups.push({
      members,
      calloutAnchor,
      calloutNormal,
      axis: r0.u,
      wallCleared: hostWall !== null,
    });
  }

  if (offsets.size === 0) return EMPTY_LAYOUT;

  // Combine connected segment offsets at shared fittings (preserving orthogonal L-corner shifts).
  const fittingOffsets = new Map<string, Vec2>();
  const byId = new Map<string, BimElement>();
  for (const el of candidates) byId.set(el.id, el);

  const combineFittingOffset = (f: RunFitting): Vec2 | undefined => {
    const contributions: Vec2[] = [];
    const seenIds = new Set<string>();
    const consider = (segId: string | undefined) => {
      if (!segId || seenIds.has(segId)) return;
      seenIds.add(segId);
      const o = offsets.get(segId);
      if (o && Math.hypot(o.x, o.y) > 0.5) contributions.push(o);
    };
    consider(f.host?.segmentId);
    for (const pt of f.ports) consider(pt.link?.elementId);
    if (contributions.length === 0) return undefined;
    if (contributions.length === 1) return contributions[0];

    // Merge orthogonal offset axes; keep the first contribution along any shared parallel axis.
    const axes: Vec2[] = [];
    let sx = 0;
    let sy = 0;
    for (const c of contributions) {
      const mag = Math.hypot(c.x, c.y);
      const dir = { x: c.x / mag, y: c.y / mag };
      const dupAxis = axes.some((a) => Math.abs(a.x * dir.x + a.y * dir.y) > 0.85);
      if (!dupAxis) {
        axes.push(dir);
        sx += c.x;
        sy += c.y;
      }
    }
    return Math.hypot(sx, sy) > 0.5 ? { x: sx, y: sy } : undefined;
  };

  for (const el of candidates) {
    if (el.kind !== "run_fitting") continue;
    const o = combineFittingOffset(el);
    if (!o) continue;
    const look = lookOf(el);
    if (fittingPlanStyle(input.model, el, look.detailLevel ?? detail, look.singleLineBelowMm ?? null) === "single") {
      fittingOffsets.set(el.id, o);
    }
  }

  // Propagate display offsets onto vertical riser/drop segments connected to offset runs/fittings.
  for (const el of candidates) {
    if (el.kind !== "run_segment" || el.flex) continue;
    if (Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y) >= 10) continue;
    if (offsets.has(el.id)) continue;
    for (const link of [el.links.start, el.links.end]) {
      if (!link) continue;
      const o = fittingOffsets.get(link.elementId) ?? offsets.get(link.elementId);
      if (o) {
        offsets.set(el.id, o);
        break;
      }
    }
  }

  // Record per-endpoint overrides for horizontal single-line segments whose linked fitting shifted differently.
  const endpointOffsets = new Map<string, RunEndpointOffsets>();
  for (const info of singleRuns) {
    const seg = info.el;
    const segOff = offsets.get(seg.id);
    const linkOffset = (link: RunSegment["links"]["start"]): Vec2 | undefined => {
      if (!link) return undefined;
      const target = byId.get(link.elementId);
      if (target?.kind === "run_fitting") return fittingOffsets.get(target.id);
      if (target?.kind === "run_segment") return offsets.get(target.id);
      return undefined;
    };
    const startOff = linkOffset(seg.links.start);
    const endOff = linkOffset(seg.links.end);
    const startDiff = startOff && !vecEq(startOff, segOff) ? startOff : undefined;
    const endDiff = endOff && !vecEq(endOff, segOff) ? endOff : undefined;
    if (startDiff || endDiff) {
      endpointOffsets.set(seg.id, {
        ...(startDiff ? { start: startDiff } : {}),
        ...(endDiff ? { end: endDiff } : {}),
      });
    }
  }

  return { offsets, fittingOffsets, endpointOffsets, groups, groupedSegmentIds };
}

function compactCalloutSize(size: RunSegment["size"], units: ReturnType<typeof unitSystemOf>): string {
  if (units === "metric") {
    if ("nominalMm" in size) return nominalSizeText(size, "metric");
    if ("tradeSizeMm" in size) return lengthText(size.tradeSizeMm, "metric");
    if ("diameter" in size) return lengthText(size.diameter, "metric");
    return `${lengthText(size.width, "metric")}×${lengthText(size.height, "metric")}`;
  }
  const fullSize = sizeLabel(size);
  return fullSize.split(" ")[0] ?? fullSize;
}

/**
 * Format combined multi-line stacked-run callout lines ordered highest elevation first,
 * using the model's active display unit system (`lengthText`).
 */
export function buildStackedRunCalloutLines(model: ModelState, group: StackedRunGroup): readonly string[] {
  const units = unitSystemOf(model);
  const lines: string[] = [];
  for (const m of group.members) {
    const size = compactCalloutSize(m.el.size, units);
    const code = systemLineCode(model.elements, m.el.systemId);
    const elev = lengthText(m.zRel, units);
    const line = code ? `${size} ${code} @ ${elev}` : `${size} @ ${elev}`;
    if (lines[lines.length - 1] !== line) lines.push(line);
  }
  return lines;
}
