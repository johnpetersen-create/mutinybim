// SPDX-License-Identifier: Apache-2.0
import {
  findVectorMarks,
  rectangleLinework,
  reviewVectorMarks,
  type FlatLineworkSegment as Seg,
  type LineworkRectangle as Outline,
  type UnderlayVectorData,
  type UnderlayVectorSegment,
} from "@permitzip/bim-kernel";
import { measure, type Measure } from "@permitzip/bim-units";

export interface FixtureSymbol {
  /** A sink: an outline holding one to three drain circles. A locker bank: an outline split into three or more equal leaves, with no drain. */
  readonly kind: "sink" | "locker_bank" | "water_closet" | "lavatory" | "shower" | "floor_drain";
  /** The outline's centre in the model, on the drawing's level. */
  readonly at: { readonly x: Measure; readonly y: Measure };
  /**
   * The outline's long side, counter-clockwise from the model's x axis, 0 to 180 degrees. It says nothing of which
   * way the fixture faces, and a part type's long side may be its local y: see `backDeg` for a water closet.
   */
  readonly rotationDeg: number;
  /**
   * A water closet only: the way from its bowl to its tank (the fixture's back), counter-clockwise from the model's
   * x axis, 0 to 360 degrees. A starter part type keeps its back on local +y, so place it at `backDeg - 90`.
   */
  readonly backDeg?: number;
  /** Along the long side. */
  readonly width: Measure;
  /** Across it. */
  readonly depth: Measure;
  /** A sink's bowls: one per drain circle. */
  readonly bowls?: number;
  /** A locker bank's leaves. */
  readonly leaves?: number;
  /** What in the linework made it this kind, in plain words. */
  readonly evidence: string;
}

/** Outline sizes read as one symbol, in model mm. A room or a wall run is larger; a drain or a tap is smaller. */
const LONG_MM: readonly [number, number] = [300, 6000];
const SHORT_MM: readonly [number, number] = [250, 1200];
/** Drain circle radius, model mm. */
const DRAIN_MM: readonly [number, number] = [15, 75];

/** The item at `i`, which the caller has already bounded; a slip throws instead of reading undefined. */
function itemAt<T>(list: readonly T[], i: number): T {
  const item = list[i];
  if (item === undefined) throw new RangeError(`No item at ${i} of ${list.length}.`);
  return item;
}

const segLen = (s: Seg) => Math.hypot(s.bx - s.ax, s.by - s.ay);

/** A run of at least eight connected segments that closes on itself, every point on one circle. */
function circleOf(chain: readonly Seg[], tol: number): { cx: number; cy: number; r: number } | null {
  if (chain.length < 8) return null;
  const first = itemAt(chain, 0);
  const last = itemAt(chain, chain.length - 1);
  if (Math.hypot(last.bx - first.ax, last.by - first.ay) > tol) return null;
  let cx = 0;
  let cy = 0;
  for (const s of chain) {
    cx += s.ax;
    cy += s.ay;
  }
  cx /= chain.length;
  cy /= chain.length;
  const r = chain.reduce((sum, s) => sum + Math.hypot(s.ax - cx, s.ay - cy), 0) / chain.length;
  if (!(r > 0)) return null;
  for (const s of chain) {
    if (Math.abs(Math.hypot(s.ax - cx, s.ay - cy) - r) > Math.max(0.03 * r, tol)) return null;
    if (segLen(s) > 0.8 * r) return null;
  }
  return { cx, cy, r };
}

/** A point in an outline's own frame: along its long side and across it, from its centre. */
function local(o: Outline, x: number, y: number): { u: number; v: number } {
  const dx = x - o.cx;
  const dy = y - o.cy;
  return { u: dx * o.ux + dy * o.uy, v: -dx * o.uy + dy * o.ux };
}

const inside = (o: Outline, x: number, y: number, margin = 0) => {
  const p = local(o, x, y);
  return Math.abs(p.u) < o.long / 2 - margin && Math.abs(p.v) < o.short / 2 - margin;
};

/** Declarative polygonal conventions matched through the kernel's vector mark matcher (#2356). */
const MARK_HALF = 100;
const EXEMPLAR_OFFSET_X = 1000;
/** Full crossed-box convention: bottom edge, both corner diagonals and top edge as one closed 4-segment loop. */
const CROSSED_BOX_EXEMPLAR: readonly UnderlayVectorSegment[] = [
  [EXEMPLAR_OFFSET_X - MARK_HALF, -MARK_HALF, EXEMPLAR_OFFSET_X + MARK_HALF, -MARK_HALF, 0],
  [EXEMPLAR_OFFSET_X + MARK_HALF, -MARK_HALF, EXEMPLAR_OFFSET_X - MARK_HALF, MARK_HALF, 0],
  [EXEMPLAR_OFFSET_X - MARK_HALF, MARK_HALF, EXEMPLAR_OFFSET_X + MARK_HALF, MARK_HALF, 0],
  [EXEMPLAR_OFFSET_X + MARK_HALF, MARK_HALF, EXEMPLAR_OFFSET_X - MARK_HALF, -MARK_HALF, 0],
];
/** Single-diagonal triangle convention: bottom edge, right edge and one corner diagonal as a closed 3-segment loop. */
const SINGLE_DIAGONAL_EXEMPLAR: readonly UnderlayVectorSegment[] = [
  [EXEMPLAR_OFFSET_X - MARK_HALF, -MARK_HALF, EXEMPLAR_OFFSET_X + MARK_HALF, -MARK_HALF, 0],
  [EXEMPLAR_OFFSET_X + MARK_HALF, -MARK_HALF, EXEMPLAR_OFFSET_X + MARK_HALF, MARK_HALF, 0],
  [EXEMPLAR_OFFSET_X + MARK_HALF, MARK_HALF, EXEMPLAR_OFFSET_X - MARK_HALF, -MARK_HALF, 0],
];
/** Water-closet tank bay convention on the +u end of an outline (open 3-segment U facing -u). */
const TANK_BAY_EXEMPLAR: readonly UnderlayVectorSegment[] = [
  [EXEMPLAR_OFFSET_X + 50, -MARK_HALF, EXEMPLAR_OFFSET_X + MARK_HALF, -MARK_HALF, 0],
  [EXEMPLAR_OFFSET_X + MARK_HALF, -MARK_HALF, EXEMPLAR_OFFSET_X + MARK_HALF, MARK_HALF, 0],
  [EXEMPLAR_OFFSET_X + MARK_HALF, MARK_HALF, EXEMPLAR_OFFSET_X + 50, MARK_HALF, 0],
];

function syntheticVectors(segments: readonly UnderlayVectorSegment[]): UnderlayVectorData {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [ax, ay, bx, by] of segments) {
    minX = Math.min(minX, ax, bx); minY = Math.min(minY, ay, by);
    maxX = Math.max(maxX, ax, bx); maxY = Math.max(maxY, ay, by);
  }
  return { layers: [{ name: "CONVENTION" }], segments, bounds: { minX, minY, maxX, maxY } };
}

function snapOutlineCorner(o: Outline, x: number, y: number, tol: number): readonly [number, number] | null {
  const p = local(o, x, y);
  if (Math.abs(Math.abs(p.u) - o.long / 2) > tol || Math.abs(Math.abs(p.v) - o.short / 2) > tol) return null;
  return [p.u < 0 ? -MARK_HALF : MARK_HALF, p.v < 0 ? -MARK_HALF : MARK_HALF];
}

/**
 * Match the outline's corner-to-corner linework against the crossed-box and single-diagonal conventions
 * using the kernel's sub-chain vector mark search.
 */
function matchCrossedOutline(o: Outline, lines: readonly Seg[], tol: number): "both" | "one" | "none" {
  const candidate: UnderlayVectorSegment[] = [];
  const seen = new Set<string>();
  for (const l of lines) {
    const a = snapOutlineCorner(o, l.ax, l.ay, tol);
    const b = snapOutlineCorner(o, l.bx, l.by, tol);
    if (!a || !b || (a[0] === b[0] && a[1] === b[1])) continue;
    const k = a[0] < b[0] || (a[0] === b[0] && a[1] < b[1])
      ? `${a[0]},${a[1]}|${b[0]},${b[1]}`
      : `${b[0]},${b[1]}|${a[0]},${a[1]}`;
    if (seen.has(k)) continue;
    seen.add(k);
    candidate.push([a[0], a[1], b[0], b[1], 0]);
  }
  if (candidate.length <= 4) return "none";
  const crossed = findVectorMarks(
    syntheticVectors([...CROSSED_BOX_EXEMPLAR, ...candidate]),
    { exemplar: [0, 1, 2, 3], includeAttached: true },
  );
  if (crossed.status === "searched" && crossed.copies.length > 0) return "both";
  const partial = findVectorMarks(
    syntheticVectors([...SINGLE_DIAGONAL_EXEMPLAR, ...candidate]),
    { exemplar: [0, 1, 2], includeAttached: true, allow: ["quarter_turn", "mirror"] },
  );
  return partial.status === "searched" && partial.copies.length > 0 ? "one" : "none";
}

/**
 * Check whether every leaf bay between full-depth cuts is an exact moved copy of the first leaf bay
 * (no scaling, turning or mirroring allowed) through the kernel's vector mark search.
 */
function leavesMatchFirstBay(leaves: readonly number[], longMm: number, tol: number): boolean {
  if (leaves.length <= 1) return true;
  const mean = longMm / leaves.length;
  const wTol = Math.max(tol, 0.03 * mean);
  const widths = leaves.map((w) => {
    if (Math.abs(w - mean) <= wTol) return MARK_HALF;
    const scaled = Math.max(1, Math.round((w / mean) * MARK_HALF));
    return scaled === MARK_HALF ? (w > mean ? MARK_HALF + 1 : MARK_HALF - 1) : scaled;
  });
  const stride = Math.max(...widths) + MARK_HALF;
  const segments: UnderlayVectorSegment[] = [];
  widths.forEach((w, idx) => {
    const x0 = idx * stride;
    const x1 = x0 + w;
    segments.push([x0, 0, x1, 0, 0], [x1, 0, x1, MARK_HALF, 0], [x1, MARK_HALF, x0, MARK_HALF, 0], [x0, MARK_HALF, x0, 0, 0]);
  });
  const search = findVectorMarks(syntheticVectors(segments), { exemplar: [0, 1, 2, 3] });
  return search.status === "searched" && search.copies.length === leaves.length - 1;
}

/**
 * Resolve which end of an outline holds a water-closet tank bay (+1 for +u, -1 for -u) by comparing
 * the bay's open 3-segment U-frame against the canonical +u tank exemplar through `reviewVectorMarks`.
 */
function matchTankSide(tankU: number): 1 | -1 | null {
  const s = tankU >= 0 ? 1 : -1;
  const candidate: UnderlayVectorSegment[] = [
    [50 * s, -MARK_HALF, MARK_HALF * s, -MARK_HALF, 0],
    [MARK_HALF * s, -MARK_HALF, MARK_HALF * s, MARK_HALF, 0],
    [MARK_HALF * s, MARK_HALF, 50 * s, MARK_HALF, 0],
  ];
  const review = reviewVectorMarks(
    syntheticVectors([...TANK_BAY_EXEMPLAR, ...candidate]),
    { exemplar: [0, 1, 2], candidate: [3, 4, 5], allow: ["mirror"] },
  );
  if (review.status !== "match") return null;
  return review.transform === "exact" ? 1 : -1;
}

/** Interpret one fixture legend in calibrated model millimetres. The caller
 * selects the layers and supplies its display units for the findings. */
export function fixtureSymbolsFromLinework(raw: readonly Seg[], length: (mm: number) => string): {
  readonly symbols: readonly FixtureSymbol[];
  readonly notes: readonly string[];
} {
  const tol = 2;

  // 1. Drain circles: runs of connected short segments that close on one circle.
  const inCircle = new Array<boolean>(raw.length).fill(false);
  const bowls: { cx: number; cy: number; r: number }[] = [];
  const drains: { cx: number; cy: number; r: number }[] = [];
  let i = 0;
  while (i < raw.length) {
    let j = i + 1;
    while (j < raw.length && Math.hypot(itemAt(raw, i).ax - itemAt(raw, j - 1).bx, itemAt(raw, i).ay - itemAt(raw, j - 1).by) > 0.5 && Math.hypot(itemAt(raw, j).ax - itemAt(raw, j - 1).bx, itemAt(raw, j).ay - itemAt(raw, j - 1).by) <= 0.5) j++;
    const c = circleOf(raw.slice(i, j), tol);
    if (c && c.r >= DRAIN_MM[0] && c.r <= 250) {
      (c.r <= DRAIN_MM[1] ? drains : bowls).push(c);
      for (let k = i; k < j; k++) inCircle[k] = true;
    }
    i = j;
  }

  // 2. Outlines: rectangles of a fixture's size, outermost only (a bowl drawn inside a sink is part of the sink).
  const { lines, rectangles } = rectangleLinework(raw.filter((_, k) => !inCircle[k]), { toleranceMm: tol, minSideMm: 98, maxSideMm: LONG_MM[1] });
  const sized = rectangles.filter((o) => (o.long >= LONG_MM[0] && o.long <= LONG_MM[1] && o.short >= SHORT_MM[0] && o.short <= SHORT_MM[1]) || (o.short >= 98 && o.long <= 202 && Math.abs(o.long - o.short) <= tol));
  const outer = sized.filter((o) => !sized.some((p) => p !== o && p.long * p.short > o.long * o.short && inside(p, o.cx, o.cy)));

  const symbols: FixtureSymbol[] = [];
  const notes: string[] = [];
  const mmM = (v: number) => measure("length", Math.round(v * 10) / 10 + 0, "mm");
  for (const o of outer.sort((a, b) => a.cx - b.cx || a.cy - b.cy)) {
    const held = drains.filter((d) => inside(o, d.cx, d.cy, d.r));
    // Full-depth lines across the outline, inside it.
    const cuts = lines
      .filter((l, k) => !o.sides.includes(k) && Math.abs(segLen(l) - o.short) <= tol)
      .map((l) => ({ a: local(o, l.ax, l.ay), b: local(o, l.bx, l.by) }))
      .filter(({ a, b }) => Math.abs(a.u - b.u) <= tol && Math.abs(Math.abs(a.v - b.v) - o.short) <= tol && Math.abs(a.v + b.v) <= 2 * tol && Math.abs(a.u) < o.long / 2 - tol)
      .map(({ a, b }) => (a.u + b.u) / 2)
      .sort((x, y) => x - y);
    const edges = [-o.long / 2, ...cuts, o.long / 2];
    const leaves = edges.slice(1).map((e, k) => e - itemAt(edges, k));
    const even = leavesMatchFirstBay(leaves, o.long, tol);
    const deg = ((Math.atan2(o.uy, o.ux) * 180) / Math.PI + 360) % 180;
    const centre = { x: Math.round(o.cx * 10) / 10 + 0, y: Math.round(o.cy * 10) / 10 + 0 };
    const base = { at: { x: mmM(centre.x), y: mmM(centre.y) }, rotationDeg: Math.round(deg * 10) / 10 + 0, width: mmM(o.long), depth: mmM(o.short) };
    const size = `${length(o.long)} x ${length(o.short)}`;
    const where = `(${length(centre.x)}, ${length(centre.y)})`;
    // Distinct linework in the worked legend. A tray and a grate both
    // have a central drain and two full diagonals, at different scales.
    const rings = bowls.filter((b) => inside(o, b.cx, b.cy, b.r));
    const drain = held.length === 1 ? held[0] : undefined;
    const ring = rings.length === 1 ? rings[0] : undefined;
    const centred = drain && Math.hypot(drain.cx - o.cx, drain.cy - o.cy) <= tol;
    const concentric = ring && drain && Math.hypot(ring.cx - drain.cx, ring.cy - drain.cy) <= tol;
    const crossed = matchCrossedOutline(o, lines, tol);
    const tank = cuts[0];
    const tankSide = tank !== undefined ? matchTankSide(tank) : null;
    if (crossed === "both" && centred && !rings.length && !cuts.length && (o.long < 250 || o.short >= 748)) {
      symbols.push({ kind: o.long < 250 ? "floor_drain" : "shower", ...base, evidence: "Two corner diagonals and a central drain in a " + size + " outline" });
    } else if (concentric && centred && !cuts.length && crossed === "none" && o.long <= 800 && o.short >= 300) {
      symbols.push({ kind: "lavatory", ...base, evidence: "A circular basin and drain centred in a vanity outline" });
    } else if (concentric && ring && cuts.length === 1 && tank !== undefined && tankSide !== null && crossed === "none" && o.long >= 550 && o.long <= 900 &&
      o.short >= 300 && o.short <= 550 && Math.abs(tank) >= o.long / 6 && Math.abs(tank) <= o.long / 3 &&
      local(o, ring.cx, ring.cy).u * tankSide < 0 && Math.abs(local(o, ring.cx, ring.cy).u - tank) > ring.r) {
      const back = ((Math.atan2(o.uy * tankSide, o.ux * tankSide) * 180) / Math.PI + 360) % 360;
      symbols.push({ kind: "water_closet", ...base, backDeg: Math.round(back * 10) / 10 + 0, evidence: "A tank divider opposite a circular bowl and drain" });
    } else if (crossed !== "none" || rings.length || o.long < 250 || (held.length === 1 && o.short >= 748)) {
      notes.push("Unresolved fixture outline at " + where + ". Check the drawing legend.");
    } else if (held.length >= 1 && held.length <= 3) {
      const n = held.length;
      symbols.push({
        kind: "sink",
        ...base,
        bowls: n,
        evidence: `${n} drain circle${n === 1 ? "" : "s"} inside the outline${cuts.length > 0 ? `, so its ${cuts.length + 1} compartments are bowls, not leaves` : ""}`,
      });
    } else if (held.length === 0 && leaves.length >= 3 && even) {
      symbols.push({ kind: "locker_bank", ...base, leaves: leaves.length, evidence: `${leaves.length} equal leaves between ${cuts.length} full-depth lines, and no drain` });
    } else {
      notes.push(
        `A ${size} outline at ${where} was not read as a sink or a locker bank: it holds ${held.length} drain circle${held.length === 1 ? "" : "s"} and ${leaves.length} ${even ? "equal" : "unequal"} part${leaves.length === 1 ? "" : "s"}. Place it by hand if it is a fixture.`,
      );
    }
  }
  return { symbols, notes };
}
