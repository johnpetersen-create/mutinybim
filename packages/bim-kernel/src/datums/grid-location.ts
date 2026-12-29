// SPDX-License-Identifier: Apache-2.0
import { readingKinds } from "../elements/reads";
import { planAnchorOf } from "../fields/providers/level-room";
import { loadAnchorOf } from "../requirements/anchor";
import { elementsOfKind, isLiveElement } from "../store";
import type { BimElement, Vec2 } from "../types";
import { gridArcFractionAt, gridArcMeetings, gridCurveLength, gridCurveOf, type GridCurve } from "./grid-curve";

/**
 * Where an element is on the grid (#2286): the grid crossing nearest its
 * plan point, named by the two grid lines, "1/A". A crossing is where two
 * grid lines meet as drawn, so two separate grids on one site never make a
 * crossing far from both. An element counts only crossings of lines it
 * stands alongside: square off from each line and it lands on the line as
 * drawn. Past the ends of the grid (a site light out by the road) it has no
 * grid location; nothing is guessed. Grid lines show on every plan, so every
 * level reads the same crossings.
 */

type Elements = Readonly<Record<string, BimElement>>;

export interface GridCrossingPoint {
  /** The two labels in reading order ("1/A"): numbers before letters, then as the collator sorts them. */
  readonly name: string;
  readonly labels: readonly [string, string];
  readonly point: Vec2;
}

const COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
/** A crossing this close past a straight line's drawn end is on it. */
const ON_LINE_MM = 0.5;
const PARALLEL_SIN = 1e-6;

/** Two grid labels in reading order. */
function inOrder(a: string, b: string): readonly [string, string] {
  return COLLATOR.compare(a.trim(), b.trim()) <= 0 ? [a.trim(), b.trim()] : [b.trim(), a.trim()];
}

/** The name of the crossing of two grid lines: their labels in reading order, joined by a slash. */
export function gridCrossingName(a: string, b: string): string {
  return inOrder(a, b).join("/");
}

function straightCrossing(a: GridCurve & { kind: "line" }, b: GridCurve & { kind: "line" }): Vec2 | null {
  const da = { x: a.end.x - a.start.x, y: a.end.y - a.start.y };
  const db = { x: b.end.x - b.start.x, y: b.end.y - b.start.y };
  const la = Math.hypot(da.x, da.y);
  const lb = Math.hypot(db.x, db.y);
  const cross = da.x * db.y - da.y * db.x;
  if (Math.abs(cross) / (la * lb) < PARALLEL_SIN) return null;
  const s = ((b.start.x - a.start.x) * db.y - (b.start.y - a.start.y) * db.x) / cross;
  const t = ((b.start.x - a.start.x) * da.y - (b.start.y - a.start.y) * da.x) / cross;
  const onA = ON_LINE_MM / la;
  const onB = ON_LINE_MM / lb;
  if (s < -onA || s > 1 + onA || t < -onB || t > 1 + onB) return null;
  return { x: a.start.x + da.x * s, y: a.start.y + da.y * s };
}

/** Whether a point stands alongside a grid line as drawn: squared off from it, it lands on the line, not past an end. */
function alongside(c: GridCurve, q: Vec2): boolean {
  if (c.kind === "line") {
    const dx = c.end.x - c.start.x;
    const dy = c.end.y - c.start.y;
    const len = Math.hypot(dx, dy);
    const s = ((q.x - c.start.x) * dx + (q.y - c.start.y) * dy) / (len * len);
    return s >= -ON_LINE_MM / len && s <= 1 + ON_LINE_MM / len;
  }
  if (c.full) return true;
  // On the sweep, its drawn ends included; past them, not.
  return gridArcFractionAt(c, q) !== null;
}

interface Crossing extends GridCrossingPoint {
  readonly curves: readonly [GridCurve, GridCurve];
}

const crossingsCache = new WeakMap<Elements, readonly Crossing[]>();

/** Every crossing of two grid lines as drawn, in name order. Two lines with the same label never cross themselves. */
export function gridCrossings(model: Elements): readonly GridCrossingPoint[] {
  return crossingsOf(model).map(({ name, labels, point }) => ({ name, labels, point }));
}

function crossingsOf(model: Elements): readonly Crossing[] {
  const elements = readingKinds(model, ["grid"]);
  const hit = crossingsCache.get(elements);
  if (hit) return hit;
  const lines = elementsOfKind(elements, "grid")
    .filter((g) => isLiveElement(g) && g.label.trim() !== "")
    .map((g) => ({ label: g.label.trim(), curve: gridCurveOf(g) }))
    .filter((g) => gridCurveLength(g.curve) > 1e-6);
  const out: Crossing[] = [];
  for (const [i, a] of lines.entries()) {
    for (const b of lines.slice(i + 1)) {
      if (a.label.toLowerCase() === b.label.toLowerCase()) continue;
      const points = a.curve.kind === "line" && b.curve.kind === "line"
        ? [straightCrossing(a.curve, b.curve)].filter((p): p is Vec2 => p !== null)
        : gridArcMeetings(a.curve, b.curve);
      const labels = inOrder(a.label, b.label);
      for (const point of points) out.push({ name: labels.join("/"), labels, point, curves: [a.curve, b.curve] });
    }
  }
  out.sort((p, q) => COLLATOR.compare(p.name, q.name) || p.point.x - q.point.x || p.point.y - q.point.y);
  crossingsCache.set(elements, out);
  return out;
}

/**
 * The crossing nearest a plan point, of two lines it stands alongside (the
 * first by name when two are as near), or null when there is none.
 */
export function nearestGridCrossing(model: Elements, at: Vec2): GridCrossingPoint | null {
  let best: GridCrossingPoint | null = null;
  let bestD = Infinity;
  for (const c of crossingsOf(model)) {
    if (!c.curves.every((curve) => alongside(curve, at))) continue;
    const d = Math.hypot(c.point.x - at.x, c.point.y - at.y);
    // Within a micron is a tie: the name order already puts the first one first.
    if (d < bestD - 1e-3) {
      best = c;
      bestD = d;
    }
  }
  return best && { name: best.name, labels: best.labels, point: best.point };
}

/**
 * The plan point an element's grid location is read from. A load stands where
 * its anchor says: its stored point, the device it serves, or its run end.
 * `trackRead` hears the other record it read (the run or the device), so an
 * open schedule rereads the load when only that record moves.
 */
export function gridAnchorOf(model: Elements, el: BimElement, trackRead?: (id: string) => void): Vec2 | null {
  if (el.kind !== "load_point") return planAnchorOf(model, el);
  const anchor = loadAnchorOf(el);
  switch (anchor.kind) {
    case "point":
      return { x: anchor.position.x, y: anchor.position.y };
    case "part": {
      trackRead?.(anchor.partId);
      const device = model[anchor.partId];
      return device?.kind === "part" && isLiveElement(device) ? planAnchorOf(model, device) : null;
    }
    case "run_end":
      trackRead?.(anchor.hostId);
      return planAnchorOf(model, el);
    default:
      return null;
  }
}

/** An element's grid location: the crossing nearest the plan point it stands at, or null (no plan point, or no crossing grid lines). */
export function gridLocationOf(model: Elements, el: BimElement, trackRead?: (id: string) => void): GridCrossingPoint | null {
  if (el.kind === "grid") return null;
  const at = gridAnchorOf(model, el, trackRead);
  return at ? nearestGridCrossing(model, at) : null;
}
