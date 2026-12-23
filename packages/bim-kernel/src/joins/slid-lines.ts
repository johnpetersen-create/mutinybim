import { cross, dot, length, sub, unit } from "../geometry";
import type { BimElement, ElementId, Vec2 } from "../types";
import { lineJoinRow } from "./contract";

type Elements = Readonly<Record<string, BimElement>>;

// The moved endpoint is stored on a 0.001 mm grid. Even an exact diagonal
// trim can acquire half a grid step of rounding in each coordinate.
const endpointRoundingMm = Math.SQRT2 * 0.0005 + 1e-9;

/** How a line changed when one of its ends slid along it. */
export interface LineSlide {
  /** How far its start moved along it; 0 when its end moved. */
  readonly shift: number;
  /** Its new length. */
  readonly span: number;
  /** Its old length. */
  readonly was: number;
  /** The end that moved passed the one that stayed. */
  readonly flipped: boolean;
}

/**
 * Which of `ids` had one end slide along their own line, dragged or carried by
 * a joined wall. What a line hosts (wall-face parts, doors, windows) then
 * keeps its place in plan. A line in `moved`, one whose two ends moved and one
 * that turned are left out: what they host keeps its distance from the start.
 */
export function slidLines(before: Elements, after: Elements, ids: readonly ElementId[], moved?: ReadonlyMap<string, unknown>): ReadonlyMap<ElementId, LineSlide> {
  const out = new Map<ElementId, LineSlide>();
  const lineIn = (elements: Elements, id: ElementId): { readonly start: Vec2; readonly end: Vec2 } | null => {
    const el = elements[id];
    return el ? (lineJoinRow(el.kind)?.line(el, elements) ?? null) : null;
  };
  for (const id of ids) {
    if (moved?.has(id)) continue;
    const from = lineIn(before, id);
    const to = lineIn(after, id);
    if (!from || !to) continue;
    const start = sub(to.start, from.start);
    const end = sub(to.end, from.end);
    // No change or both ends moved together. Turns follow the usual face hook.
    const startMoved = start.x !== 0 || start.y !== 0;
    const endMoved = end.x !== 0 || end.y !== 0;
    if (startMoved === endMoved) continue;
    const old = sub(from.end, from.start);
    const axis = unit(old);
    if (Math.abs(cross(sub(start, end), axis)) > endpointRoundingMm) continue;
    const line = sub(to.end, to.start);
    out.set(id, { shift: dot(start, axis), span: length(line), was: length(old), flipped: dot(line, axis) <= 0 });
  }
  return out;
}
