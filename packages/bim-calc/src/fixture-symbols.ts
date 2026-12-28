// SPDX-License-Identifier: Apache-2.0
import { rectangleLinework, type FlatLineworkSegment as Seg, type LineworkRectangle as Outline } from "@permitzip/bim-kernel";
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
    const even = leaves.every((w) => Math.abs(w - o.long / leaves.length) <= Math.max(tol, 0.03 * (o.long / leaves.length)));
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
    const diagonals = lines.filter((l) => {
      const a = local(o, l.ax, l.ay);
      const b = local(o, l.bx, l.by);
      return Math.abs(a.u + b.u) <= tol && Math.abs(a.v + b.v) <= tol &&
        Math.abs(Math.abs(a.u) - o.long / 2) <= tol && Math.abs(Math.abs(a.v) - o.short / 2) <= tol;
    });
    const tank = cuts[0];
    if (diagonals.length === 2 && centred && !rings.length && !cuts.length && (o.long < 250 || o.short >= 748)) {
      symbols.push({ kind: o.long < 250 ? "floor_drain" : "shower", ...base, evidence: "Two corner diagonals and a central drain in a " + size + " outline" });
    } else if (concentric && centred && !cuts.length && !diagonals.length && o.long <= 800 && o.short >= 300) {
      symbols.push({ kind: "lavatory", ...base, evidence: "A circular basin and drain centred in a vanity outline" });
    } else if (concentric && ring && cuts.length === 1 && tank !== undefined && !diagonals.length && o.long >= 550 && o.long <= 900 &&
      o.short >= 300 && o.short <= 550 && Math.abs(tank) >= o.long / 6 && Math.abs(tank) <= o.long / 3 &&
      local(o, ring.cx, ring.cy).u * Math.sign(tank) < 0 && Math.abs(local(o, ring.cx, ring.cy).u - tank) > ring.r) {
      const back = ((Math.atan2(o.uy * Math.sign(tank), o.ux * Math.sign(tank)) * 180) / Math.PI + 360) % 360;
      symbols.push({ kind: "water_closet", ...base, backDeg: Math.round(back * 10) / 10 + 0, evidence: "A tank divider opposite a circular bowl and drain" });
    } else if (diagonals.length || rings.length || o.long < 250 || (held.length === 1 && o.short >= 748)) {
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
