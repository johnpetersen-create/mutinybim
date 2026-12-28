/**
 * Automatic 2D drafting crossing line breaks (discipline-neutral).
 *
 * Detects non-connected interior crossings between single-line segments in 2D
 * plans and opens a centered gap in the lower-priority (crossed) segment while
 * leaving the higher-priority segment continuous and keeping shared endpoints,
 * tees, and fittings intact.
 */

/** Default visual gap opened across a crossed single-line segment on sheet paper (mm). */
export const DEFAULT_PLAN_CROSSING_GAP_MM = 2.6;

/** Input segment for 2D single-line crossing break detection (discipline-neutral). */
export interface CrossingSegment {
  readonly a: readonly [number, number];
  readonly b: readonly [number, number];
  /** Higher priority (e.g. heavier stroke or solid over dashed) stays continuous; lower priority breaks. */
  readonly priority?: number;
  /** Optional model elevation (mm); when two crossing lines differ noticeably in elevation, the higher line stays continuous. */
  readonly elevationMm?: number;
  /** Optional connectivity group id; when two segments share a group and `breakSameGroup` is false, same-elevation crossings stay joined. */
  readonly groupId?: string;
}

/** One output piece produced by `breakCrossingSegments`, referencing its input segment index. */
export interface BrokenSegment {
  readonly sourceIndex: number;
  readonly a: readonly [number, number];
  readonly b: readonly [number, number];
}

export interface CrossingBreakOptions {
  /** Shared-endpoint tolerance in input units (default 0.35). */
  readonly endpointTolerance?: number;
  /** Minimum output sub-segment length kept after splitting (default 0.25). */
  readonly minPieceLength?: number;
  /** Whether two non-connected crossing segments with the same `groupId` still break at equal elevation (default false). */
  readonly breakSameGroup?: boolean;
  /** Minimum elevation separation (mm) that allows two non-junction crossing segments in the same group to break (default 25). */
  readonly sameGroupElevationDelta?: number;
  /** Optional junction points (tees/fittings/nodes) where crossings should never be cut. */
  readonly junctions?: ReadonlyArray<readonly [number, number]>;
  /** Junction exclusion radius in input units (default 1.2). */
  readonly junctionTolerance?: number;
}

function samePoint2(p: readonly [number, number], q: readonly [number, number], tol: number): boolean {
  return Math.abs(p[0] - q[0]) <= tol && Math.abs(p[1] - q[1]) <= tol;
}

function segmentOrientationBias(a: readonly [number, number], b: readonly [number, number]): number {
  const horiz = Math.abs(a[1] - b[1]) <= 0.05;
  const vert = Math.abs(a[0] - b[0]) <= 0.05;
  return horiz ? 2 : vert ? 0 : 1;
}

/**
 * Automatic 2D drafting crossing line breaks: detects non-connected interior crossings
 * between single-line segments and opens a centered `gap` break in the lower-priority
 * (crossed) segment while leaving the higher-priority segment continuous.
 */
export function breakCrossingSegments(
  segments: readonly CrossingSegment[],
  gap: number,
  options: CrossingBreakOptions = {},
): BrokenSegment[] {
  if (segments.length === 0) return [];
  if (gap <= 0 || segments.length === 1) {
    return segments.map((s, sourceIndex) => ({ sourceIndex, a: s.a, b: s.b }));
  }

  const endTol = options.endpointTolerance ?? 0.35;
  const minPiece = options.minPieceLength ?? 0.25;
  const breakSameGroup = options.breakSameGroup ?? false;
  const sameGroupElevDelta = options.sameGroupElevationDelta ?? 25;
  const junctions = options.junctions ?? [];
  const juncTol = options.junctionTolerance ?? 1.2;
  const halfGap = gap / 2;
  const endKeepClear = Math.max(endTol, halfGap * 0.75);

  const lengths = segments.map((s) => Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]));
  const cuts: Array<Array<readonly [number, number]>> = segments.map(() => []);

  const nearJunction = (x: number, y: number): boolean =>
    junctions.some((j) => Math.abs(j[0] - x) <= juncTol && Math.abs(j[1] - y) <= juncTol);

  for (let i = 0; i < segments.length; i++) {
    const si = segments[i];
    const li = lengths[i];
    if (!si || li === undefined || li < minPiece) continue;
    const zi = si.elevationMm;
    for (let j = i + 1; j < segments.length; j++) {
      const sj = segments[j];
      const lj = lengths[j];
      if (!sj || lj === undefined || lj < minPiece) continue;
      const zj = sj.elevationMm;

      const sameGroup = si.groupId !== undefined && si.groupId === sj.groupId;
      const hasBothElev = zi !== undefined && zj !== undefined;
      const elevDelta = hasBothElev ? Math.abs(zi - zj) : 0;

      if (sameGroup && !breakSameGroup && !(hasBothElev && elevDelta >= sameGroupElevDelta)) {
        continue;
      }
      if (
        samePoint2(si.a, sj.a, endTol) ||
        samePoint2(si.a, sj.b, endTol) ||
        samePoint2(si.b, sj.a, endTol) ||
        samePoint2(si.b, sj.b, endTol)
      ) {
        continue;
      }

      const dx = si.b[0] - si.a[0];
      const dy = si.b[1] - si.a[1];
      const ex = sj.b[0] - sj.a[0];
      const ey = sj.b[1] - sj.a[1];
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-6) continue;

      const wx = sj.a[0] - si.a[0];
      const wy = sj.a[1] - si.a[1];
      const t = (wx * ey - wy * ex) / den;
      const u = (wx * dy - wy * dx) / den;

      const ix = si.a[0] + t * dx;
      const iy = si.a[1] + t * dy;

      let breakI: boolean;
      if (hasBothElev && elevDelta >= 10) {
        breakI = zi < zj;
      } else {
        const pi = si.priority ?? 0;
        const pj = sj.priority ?? 0;
        if (pi !== pj) {
          breakI = pi < pj;
        } else {
          const bi = segmentOrientationBias(si.a, si.b);
          const bj = segmentOrientationBias(sj.a, sj.b);
          if (bi !== bj) {
            breakI = bi < bj;
          } else {
            // Stable ordering when two equal-priority angled segments cross.
            breakI = li < lj;
          }
        }
      }

      const sI = t * li;
      const sJ = u * lj;
      const lowIdx = breakI ? i : j;
      const sLow = breakI ? sI : sJ;
      const lLow = breakI ? li : lj;
      const sHigh = breakI ? sJ : sI;
      const lHigh = breakI ? lj : li;

      // The crossing must lie strictly on the interior of the higher segment.
      const highMargin = hasBothElev && elevDelta >= sameGroupElevDelta ? endTol * 0.5 : endKeepClear;
      if (sHigh <= highMargin || sHigh >= lHigh - highMargin) continue;

      const isInteriorLow = sLow >= endKeepClear && sLow <= lLow - endKeepClear;
      // When a lower segment at a strictly different elevation starts or ends right next to a higher crossing
      // (for example after an inline code break), trim it back by halfGap so it never visually collides like a tee.
      const isElevSeparatedNearEnd =
        hasBothElev &&
        elevDelta >= 10 &&
        ((sLow >= -halfGap + 0.05 && sLow < endKeepClear) || (sLow > lLow - endKeepClear && sLow <= lLow + halfGap - 0.05));

      if (!isInteriorLow && !isElevSeparatedNearEnd) continue;
      if (nearJunction(ix, iy)) continue;

      // Keep the break only if at least one visible sub-piece survives on the lower segment.
      if (sLow - halfGap <= minPiece && lLow - (sLow + halfGap) <= minPiece) continue;
      cuts[lowIdx]?.push([sLow - halfGap, sLow + halfGap]);
    }
  }

  const out: BrokenSegment[] = [];
  for (const [i, seg] of segments.entries()) {
    const len = lengths[i];
    const raw = cuts[i];
    if (!raw || raw.length === 0 || len === undefined || len < 1e-6) {
      out.push({ sourceIndex: i, a: seg.a, b: seg.b });
      continue;
    }

    const sorted = [...raw].sort((x, y) => x[0] - y[0]);
    const merged: Array<[number, number]> = [];
    for (const [lo, hi] of sorted) {
      const cLo = Math.max(0, lo);
      const cHi = Math.min(len, hi);
      if (cHi <= cLo) continue;
      const last = merged[merged.length - 1];
      if (last && cLo <= last[1] + 0.05) last[1] = Math.max(last[1], cHi);
      else merged.push([cLo, cHi]);
    }

    const dx = seg.b[0] - seg.a[0];
    const dy = seg.b[1] - seg.a[1];
    const ptAt = (s: number): readonly [number, number] => [seg.a[0] + (dx * s) / len, seg.a[1] + (dy * s) / len];
    let cursor = 0;
    for (const [lo, hi] of merged) {
      if (lo - cursor > minPiece) out.push({ sourceIndex: i, a: ptAt(cursor), b: ptAt(lo) });
      cursor = hi;
    }
    if (len - cursor > minPiece) out.push({ sourceIndex: i, a: ptAt(cursor), b: seg.b });
  }

  return out;
}

/** Minimal structural shape of a 2D sheet/plan line primitive for discipline-neutral crossing breaks. */
export interface PlanLinePrimitiveLike {
  readonly kind: string;
  readonly a?: { readonly x: number; readonly y: number };
  readonly b?: { readonly x: number; readonly y: number };
  readonly pen?: string;
  readonly dash?: readonly number[];
  readonly color?: string;
  readonly authoredInk?: boolean;
  readonly tone?: string;
  /** Optional routed-run connectivity group id (e.g. system id) so solid or dashed single-line runs break cleanly even in monochrome ink. */
  readonly runGroup?: string;
  /** Optional model elevation (mm) of the routed run so higher runs stay continuous over lower runs. */
  readonly runElevationMm?: number;
}

export interface PlanLineCrossingOptions {
  /** Optional junction points (fittings/tees/nodes) in paper mm where lines must stay joined. */
  readonly junctions?: ReadonlyArray<{ readonly x: number; readonly y: number }>;
  /** Junction exclusion radius in paper mm (default 1.2). */
  readonly junctionToleranceMm?: number;
}

function linePenPriority(pen: string | undefined, dashed: boolean): number {
  const base = pen === "heavy" ? 300 : pen === "wide" ? 250 : pen === "medium" ? 200 : 100;
  return base + (dashed ? 0 : 40);
}

/** Detect interior T-junctions where a same-group segment endpoint lands on another segment so tees never split. */
function collectImplicitTeeJunctions(candidates: ReadonlyArray<{ readonly seg: CrossingSegment }>, tol: number): Array<readonly [number, number]> {
  const out: Array<readonly [number, number]> = [];
  for (const candidate of candidates) {
    const si = candidate.seg;
    if (si.groupId === undefined) continue;
    const dx = si.b[0] - si.a[0];
    const dy = si.b[1] - si.a[1];
    const len2 = dx * dx + dy * dy;
    if (len2 < 1e-6) continue;
    for (const other of candidates) {
      if (other === candidate) continue;
      const sj = other.seg;
      if (sj.groupId !== si.groupId) continue;
      if (si.elevationMm !== undefined && sj.elevationMm !== undefined && Math.abs(si.elevationMm - sj.elevationMm) >= 25) continue;
      for (const ep of [sj.a, sj.b] as const) {
        const t = ((ep[0] - si.a[0]) * dx + (ep[1] - si.a[1]) * dy) / len2;
        if (t <= 0.02 || t >= 0.98) continue;
        const px = si.a[0] + t * dx;
        const py = si.a[1] + t * dy;
        if (Math.hypot(ep[0] - px, ep[1] - py) <= tol) {
          out.push([px, py]);
        }
      }
    }
  }
  return out;
}

/**
 * Applies automatic drafting crossing breaks to single-line run primitives
 * (both solid/dashed monochrome routed runs tagged with `runGroup` and colored
 * single-line strokes) in a 2D view or sheet scene (paper mm), splitting
 * lower-priority crossed strokes with a crisp `gapMm` break (default 2.2 mm)
 * while leaving walls, borders, gridlines, halftone backgrounds, and real
 * tees/junctions untouched.
 */
export function breakPlanLineCrossings<T extends PlanLinePrimitiveLike>(
  primitives: readonly T[],
  gapMm = DEFAULT_PLAN_CROSSING_GAP_MM,
  options: PlanLineCrossingOptions = {},
): T[] {
  const candidates: Array<{ readonly index: number; readonly prim: T; readonly seg: CrossingSegment }> = [];
  for (let i = 0; i < primitives.length; i++) {
    const p = primitives[i];
    if (!p || p.kind !== "line" || !p.a || !p.b) continue;
    // Never break halftone/screened backgrounds, black background outlines, borders, or gridlines.
    if (p.tone === "halftone" || p.tone === "screened") continue;
    // Choosing a colour for a drafting line must never cut a gap in it or in a crossing run.
    if (p.runGroup === undefined && (!p.color || p.authoredInk)) continue;
    const len = Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y);
    if (len < 0.4) continue;
    candidates.push({
      index: i,
      prim: p,
      seg: {
        a: [p.a.x, p.a.y],
        b: [p.b.x, p.b.y],
        priority: linePenPriority(p.pen, Boolean(p.dash && p.dash.length > 0)),
        ...(p.runElevationMm !== undefined ? { elevationMm: p.runElevationMm } : {}),
        groupId: p.runGroup ?? `${p.color}|${p.dash ? p.dash.join(",") : "solid"}`,
      },
    });
  }
  if (candidates.length < 2) return [...primitives];

  const juncTol = options.junctionToleranceMm ?? 1.2;
  const junctions: Array<readonly [number, number]> = [
    ...(options.junctions ?? []).map((j) => [j.x, j.y] as const),
    ...collectImplicitTeeJunctions(candidates, 0.75),
  ];

  const broken = breakCrossingSegments(
    candidates.map((c) => c.seg),
    gapMm,
    {
      endpointTolerance: 0.45,
      minPieceLength: 0.25,
      breakSameGroup: false,
      sameGroupElevationDelta: 25,
      ...(junctions.length > 0 ? { junctions, junctionTolerance: juncTol } : {}),
    },
  );

  const bySource = new Map<number, BrokenSegment[]>();
  for (const piece of broken) {
    const arr = bySource.get(piece.sourceIndex) ?? [];
    arr.push(piece);
    bySource.set(piece.sourceIndex, arr);
  }

  const replacements = new Map<number, T[]>();
  for (const [ci, cand] of candidates.entries()) {
    const pieces = bySource.get(ci) ?? [];
    const [only] = pieces;
    const unchanged =
      pieces.length === 1 &&
      only !== undefined &&
      Math.abs(only.a[0] - cand.seg.a[0]) < 1e-4 &&
      Math.abs(only.a[1] - cand.seg.a[1]) < 1e-4 &&
      Math.abs(only.b[0] - cand.seg.b[0]) < 1e-4 &&
      Math.abs(only.b[1] - cand.seg.b[1]) < 1e-4;
    if (unchanged) continue;
    replacements.set(
      cand.index,
      pieces.map((pc) => ({
        ...cand.prim,
        a: { x: Math.round(pc.a[0] * 100) / 100, y: Math.round(pc.a[1] * 100) / 100 },
        b: { x: Math.round(pc.b[0] * 100) / 100, y: Math.round(pc.b[1] * 100) / 100 },
      })),
    );
  }
  if (replacements.size === 0) return [...primitives];

  const out: T[] = [];
  let index = 0;
  for (const p of primitives) {
    const rep = replacements.get(index++);
    if (rep) out.push(...rep);
    else out.push(p);
  }
  return out;
}
