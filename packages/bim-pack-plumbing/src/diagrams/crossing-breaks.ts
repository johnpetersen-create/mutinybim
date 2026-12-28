import { visitDiagramNodes, type DiagramNode, type OneLineItem, type Pen, type RiserLevel, type Vec2 } from "@permitzip/bim-kernel";

const round = (p: Vec2): Vec2 => ({ x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100 });

export interface RectBox {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

export function rectsOverlap(a: RectBox, b: RectBox, pad = 0.6): boolean {
  return a.minX < b.maxX + pad && a.maxX + pad > b.minX && a.minY < b.maxY + pad && a.maxY + pad > b.minY;
}

/**
 * Tight measured paper-mm width for a riser text label/callout so no tag ever
 * receives a runaway 100–250 mm bounding box from its parent pipe's span.
 */
export function tightTextWidth(lines: readonly string[], minW = 10, maxW = 46): number {
  let maxChars = 0;
  for (const l of lines) if (l.length > maxChars) maxChars = l.length;
  // bim-kernel wraps at CHAR_MM = ONE_LINE_TEXT_MM * 0.8 = 1.92 mm/char; use 2.05 so normal labels stay on 1 crisp line!
  return Math.round(Math.min(Math.max(maxChars * 2.05 + 2.0, minW), maxW) * 100) / 100;
}

/**
 * Snap near-horizontal pin offsets (`|dy| <= toleranceMm`) back to exact header
 * alignment so horizontal drags on header-mounted devices (`MTR-1`, `RPZ-1`,
 * `WH-1`, `RP-1`, `VTR-1`) never leave tiny 1–3 mm crooked jogs.
 */
export function snapHeaderPin(pin: Vec2, toleranceMm = 3.0): Vec2 {
  if (Math.abs(pin.y) <= toleranceMm && Math.abs(pin.x) > 0.05) {
    return { x: pin.x, y: 0 };
  }
  return pin;
}

/**
 * Auto-omit non-story ceiling/soffit/plenum datum levels (e.g. `L1 Ceiling`)
 * when no real fixture, equipment, or device on the riser is anchored to them.
 */
export function filterRiserLevels(
  levels: readonly RiserLevel[],
  roots: readonly DiagramNode[],
  nonStoryIds?: ReadonlySet<string>,
): RiserLevel[] {
  const anchoredLevelIds = new Set<string>();
  visitDiagramNodes({ roots }, (n) => {
    if (levels.length <= 1) return;
    const u = n.name.toUpperCase();
    const isRealNode = u !== "OPEN END" && u !== "CAP" && (n.role !== "device" || n.lines.length > 0) && n.role !== "branch";
    if (isRealNode && n.levelId) anchoredLevelIds.add(n.levelId);
  });
  if (levels.length <= 1) return [...levels];

  const isCeilingLike = (lvl: RiserLevel): boolean => {
    if (/\broof\b/i.test(lvl.name)) return false;
    if (nonStoryIds?.has(lvl.id)) return true;
    return /\b(ceiling|clg|soffit|plenum)\b/i.test(lvl.name);
  };

  const kept = levels.filter((lvl) => !isCeilingLike(lvl) || anchoredLevelIds.has(lvl.id));
  return kept.length > 0 ? kept : [...levels];
}

function segmentHitsRect(a: Vec2, b: Vec2, r: RectBox, pad = 0.5): boolean {
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y, b.y);
  if (maxX < r.minX - pad || minX > r.maxX + pad || maxY < r.minY - pad || minY > r.maxY + pad) return false;
  return true;
}

function polylineHitsObstacles(pts: readonly Vec2[], obstacles: readonly RectBox[]): number {
  let hits = 0;
  let a: Vec2 | undefined;
  for (const b of pts) {
    if (a && !(Math.hypot(b.x - a.x, b.y - a.y) < 0.05)) {
      for (const obs of obstacles) {
        if (segmentHitsRect(a, b, obs, 0.4)) hits++;
      }
    }
    a = b;
  }
  return hits;
}

function dedupeCollinear(pts: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of pts) {
    const rp = round(p);
    const prev = out[out.length - 1];
    if (prev && Math.abs(prev.x - rp.x) < 0.05 && Math.abs(prev.y - rp.y) < 0.05) continue;
    const beforePrev = out[out.length - 2];
    if (prev && beforePrev) {
      const sameX = Math.abs(beforePrev.x - prev.x) < 0.05 && Math.abs(prev.x - rp.x) < 0.05;
      const sameY = Math.abs(beforePrev.y - prev.y) < 0.05 && Math.abs(prev.y - rp.y) < 0.05;
      if (sameX || sameY) {
        out[out.length - 1] = rp;
        continue;
      }
    }
    out.push(rp);
  }
  return out;
}

/**
 * Standard MEP 90-degree orthogonal dogleg leader:
 * horizontal landing shoulder leaving the left or right edge of `textBox`,
 * followed by a crisp 90° orthogonal leg to `target`, selecting the route
 * with fewest obstacle collisions (avoiding nearby device labels like `RP-1`).
 */
export function orthogonalLeaderPoints(
  textBox: { readonly minX: number; readonly maxX: number; readonly midY: number },
  target: Vec2,
  obstacles: readonly RectBox[] = [],
  shoulderMm = 2.4,
): Vec2[] {
  const cx = (textBox.minX + textBox.maxX) / 2;
  const goRight = target.x >= cx;
  const exitX = goRight ? textBox.maxX + 0.3 : textBox.minX - 0.3;
  const dir = goRight ? 1 : -1;
  const y0 = textBox.midY;
  const pt = round(target);

  // Include the text box itself as an obstacle so no candidate ever routes back across its own words!
  const selfPadBox: RectBox = {
    minX: textBox.minX + 0.4,
    maxX: textBox.maxX - 0.4,
    minY: y0 - 1.5,
    maxY: y0 + 1.5,
  };
  const allObstacles = [...obstacles, selfPadBox];

  // Ensure the horizontal landing shoulder ALWAYS steps strictly outward from the text edge in `dir`
  const shoulderX = exitX + dir * shoulderMm;
  const p0 = round({ x: exitX, y: y0 });
  const p1 = round({ x: shoulderX, y: y0 });

  // Candidate 1: outward shoulder to max(shoulderX, target.x) when target is ahead in `dir`, then vertical to target
  const isAhead = (goRight && pt.x >= shoulderX - 0.1) || (!goRight && pt.x <= shoulderX + 0.1);
  const straightAhead = isAhead ? dedupeCollinear([p0, { x: pt.x, y: y0 }, pt]) : null;
  // Candidate 2: outward shoulder -> vertical to target.y -> horizontal to target
  const pastShoulder = dedupeCollinear([p0, p1, { x: p1.x, y: pt.y }, pt]);
  const candidates = straightAhead ? [straightAhead, pastShoulder] : [pastShoulder];
  // Candidate 3: outward shoulder -> vertical mid-step -> horizontal to target.x -> vertical to target
  const midY = (y0 + pt.y) / 2;
  candidates.push(dedupeCollinear([p0, p1, { x: p1.x, y: midY }, { x: pt.x, y: midY }, pt]));
  // Candidate 4: opposite edge exit if the near side is blocked by an obstacle
  const altExitX = goRight ? textBox.minX - 0.3 : textBox.maxX + 0.3;
  const altShoulderX = altExitX - dir * shoulderMm;
  candidates.push(dedupeCollinear([round({ x: altExitX, y: y0 }), round({ x: altShoulderX, y: y0 }), { x: altShoulderX, y: pt.y }, pt]));

  let best = straightAhead ?? pastShoulder;
  let bestScore = Infinity;
  for (const c of candidates) {
    if (c.length < 2) continue;
    const hits = polylineHitsObstacles(c, allObstacles);
    let len = 0;
    let from: Vec2 | undefined;
    for (const to of c) {
      if (from) len += Math.hypot(to.x - from.x, to.y - from.y);
      from = to;
    }
    const score = hits * 1000 + len;
    if (score < bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

function penRank(weight: Pen): number {
  switch (weight) {
    case "heavy":
      return 300;
    case "wide":
      return 250;
    case "medium":
      return 200;
    case "thin":
    default:
      return 100;
  }
}

function segmentPriority(a: Vec2, b: Vec2, weight: Pen, dashed: boolean): number {
  const horiz = Math.abs(a.y - b.y) < 0.05;
  const vert = Math.abs(a.x - b.x) < 0.05;
  return penRank(weight) + (dashed ? 0 : 50) + (horiz ? 10 : vert ? 0 : 5);
}

function interiorCross(
  p0: Vec2,
  p1: Vec2,
  lenP: number,
  q0: Vec2,
  q1: Vec2,
  lenQ: number,
  endClearMm = 0.8,
): { t: number; u: number; pt: Vec2 } | null {
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const ex = q1.x - q0.x;
  const ey = q1.y - q0.y;
  const den = dx * ey - dy * ex;
  if (Math.abs(den) < 1e-6) return null;
  const wx = q0.x - p0.x;
  const wy = q0.y - p0.y;
  const t = (wx * ey - wy * ex) / den;
  const u = (wx * dy - wy * dx) / den;
  if (t <= 0 || t >= 1 || u <= 0 || u >= 1) return null;
  const sP = t * lenP;
  const sQ = u * lenQ;
  if (sP < endClearMm || sP > lenP - endClearMm || sQ < endClearMm || sQ > lenQ - endClearMm) return null;
  return { t, u, pt: { x: p0.x + t * dx, y: p0.y + t * dy } };
}

function samePt(a: Vec2, b: Vec2, tol = 0.35): boolean {
  return Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol;
}

function splitByGaps(a: Vec2, b: Vec2, len: number, cuts: ReadonlyArray<readonly [number, number]>): Array<readonly [Vec2, Vec2]> {
  if (cuts.length === 0 || len < 1e-6) return [[a, b]];
  const sorted = [...cuts].sort((x, y) => x[0] - y[0]);
  const merged: Array<[number, number]> = [];
  for (const [lo, hi] of sorted) {
    const cLo = Math.max(0, lo);
    const cHi = Math.min(len, hi);
    if (cHi <= cLo) continue;
    const last = merged[merged.length - 1];
    if (last && cLo <= last[1] + 0.05) last[1] = Math.max(last[1], cHi);
    else merged.push([cLo, cHi]);
  }
  const out: Array<readonly [Vec2, Vec2]> = [];
  let cursor = 0;
  const lerp = (s: number): Vec2 => round({ x: a.x + ((b.x - a.x) * s) / len, y: a.y + ((b.y - a.y) * s) / len });
  for (const [lo, hi] of merged) {
    if (lo - cursor > 0.25) out.push([lerp(cursor), lerp(lo)]);
    cursor = hi;
  }
  if (len - cursor > 0.25) out.push([lerp(cursor), b]);
  return out;
}

/**
 * Automatic ASPE/NCS pipe crossing line breaks for riser diagrams:
 * detects non-connected interior crossings between pipe segments (`nodeId`
 * starting with `"pipe:"`) and opens a clear drafting break gap (`gapMm`
 * default 2.6 mm for solid lines, `dashedGapMm` default 3.2 mm for dashed
 * lines so HW/HWR/Vent breaks are unmistakable against dash spacing) in the
 * lower-priority/crossed segment while preserving every `nodeId` so interactive
 * click/selection lighting still highlights all split sub-segments together.
 */
export function applyRiserCrossingBreaks(
  items: readonly OneLineItem[],
  gapMm = 2.6,
  ranges?: Record<string, readonly [number, number]>,
  dashedGapMm = Math.max(gapMm + 1.6, 4.2),
): OneLineItem[] {
  // Collect tee junction dot centers (small heavy closed squares) so connected tees never get cut.
  const teeDots: Vec2[] = [];
  for (const it of items) {
    if (it.shape === "polyline" && it.closed && it.weight === "heavy" && it.points.length === 4) {
      const xs = it.points.map((p) => p.x);
      const ys = it.points.map((p) => p.y);
      const w = Math.max(...xs) - Math.min(...xs);
      const h = Math.max(...ys) - Math.min(...ys);
      if (w <= 2.4 && h <= 2.4) {
        teeDots.push({ x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 });
      }
    }
  }

  interface PipeLineEntry {
    readonly itemIndex: number;
    readonly item: Extract<OneLineItem, { shape: "line" }>;
    readonly a: Vec2;
    readonly b: Vec2;
    readonly len: number;
    readonly priority: number;
    readonly halfGap: number;
    /** Where this line breaks, in mm along it from `a`. */
    readonly cuts: Array<readonly [number, number]>;
  }

  const pipeLines: PipeLineEntry[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it || it.shape !== "line" || !it.nodeId.startsWith("pipe:")) continue;
    const [a, b] = it.points;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const segGap = it.dashed === true ? dashedGapMm : gapMm;
    if (len < segGap * 1.25) continue;
    pipeLines.push({
      itemIndex: i,
      item: it,
      a,
      b,
      len,
      priority: segmentPriority(a, b, it.weight, it.dashed === true),
      halfGap: segGap / 2,
      cuts: [],
    });
  }

  if (pipeLines.length < 2) return [...items];

  const nearTee = (pt: Vec2): boolean => teeDots.some((t) => Math.abs(t.x - pt.x) <= 1.2 && Math.abs(t.y - pt.y) <= 1.2);

  for (const [i, si] of pipeLines.entries()) {
    for (let j = i + 1; j < pipeLines.length; j++) {
      const sj = pipeLines[j];
      if (sj === undefined) break;
      if (si.item.nodeId === sj.item.nodeId) continue;
      if (samePt(si.a, sj.a) || samePt(si.a, sj.b) || samePt(si.b, sj.a) || samePt(si.b, sj.b)) continue;
      const hit = interiorCross(si.a, si.b, si.len, sj.a, sj.b, sj.len);
      if (!hit) continue;
      if (nearTee(hit.pt)) continue;
      // Lower-priority segment breaks cleanly; higher-priority stays continuous.
      if (si.priority < sj.priority) {
        const s = hit.t * si.len;
        si.cuts.push([s - si.halfGap, s + si.halfGap]);
      } else {
        const s = hit.u * sj.len;
        sj.cuts.push([s - sj.halfGap, s + sj.halfGap]);
      }
    }
  }

  const replacementByIndex = new Map<number, OneLineItem[]>();
  for (const entry of pipeLines) {
    if (entry.cuts.length === 0) continue;
    const pieces = splitByGaps(entry.a, entry.b, entry.len, entry.cuts);
    const [firstPiece] = pieces;
    if (firstPiece && pieces.length === 1 && samePt(firstPiece[0], entry.a, 0.01) && samePt(firstPiece[1], entry.b, 0.01)) {
      continue;
    }
    replacementByIndex.set(
      entry.itemIndex,
      pieces.map(([pa, pb]) => ({ ...entry.item, points: [pa, pb] })),
    );
  }

  if (replacementByIndex.size === 0) return [...items];

  const out: OneLineItem[] = [];
  const startOf = new Array<number>(items.length);
  const endOf = new Array<number>(items.length);
  for (const [i, item] of items.entries()) {
    startOf[i] = out.length;
    const rep = replacementByIndex.get(i);
    if (rep) out.push(...rep);
    else out.push(item);
    endOf[i] = out.length;
  }
  if (ranges) {
    for (const [k, [s, e]] of Object.entries(ranges)) {
      if (s < 0 || e <= s || s >= items.length) continue;
      const clampedEnd = Math.min(e, items.length) - 1;
      ranges[k] = [startOf[s] ?? s, endOf[clampedEnd] ?? e];
    }
  }
  return out;
}

/**
 * Clean 90° orthogonal segments connecting `a` to `b` when a dragged node has moved
 * off-axis from its adjacent port/header.
 */
export function orthogonalSegments(a: Vec2, b: Vec2, mode: "z_horiz" | "z_vert" | "l_hv" | "l_vh" = "z_horiz"): Array<readonly [Vec2, Vec2]> {
  const pa = round(a);
  const pb = round(b);
  if (Math.abs(pa.x - pb.x) < 0.05 && Math.abs(pa.y - pb.y) < 0.05) return [];
  if (Math.abs(pa.x - pb.x) < 0.05 || Math.abs(pa.y - pb.y) < 0.05) return [[pa, pb]];
  if (mode === "l_hv") {
    const corner = round({ x: pb.x, y: pa.y });
    return [
      [pa, corner],
      [corner, pb],
    ];
  }
  if (mode === "l_vh") {
    const corner = round({ x: pa.x, y: pb.y });
    return [
      [pa, corner],
      [corner, pb],
    ];
  }
  if (mode === "z_vert") {
    const midY = (pa.y + pb.y) / 2;
    const c1 = round({ x: pa.x, y: midY });
    const c2 = round({ x: pb.x, y: midY });
    return [
      [pa, c1],
      [c1, c2],
      [c2, pb],
    ];
  }
  const midX = (pa.x + pb.x) / 2;
  const c1 = round({ x: midX, y: pa.y });
  const c2 = round({ x: midX, y: pb.y });
  return [
    [pa, c1],
    [c1, c2],
    [c2, pb],
  ];
}
