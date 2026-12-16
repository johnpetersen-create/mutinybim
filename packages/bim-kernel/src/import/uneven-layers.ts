import type { Vec2 } from "../types";
import { type LayerStack, verticalPrism, withoutPointsOnEdges } from "./shape";
import type { ImportGeometry } from "./types";

/**
 * A wall written as one solid per material layer whose layers don't all start or end at the same place: a board
 * running past the frame at a corner, a finish stopping short of the floor. The layers are upright rectangles laid
 * side by side, each one's side on the next one's; where they disagree (an end, the bottom, the top), the wall takes
 * the place that layers making up more than half its thickness share (the core, as a rule), which drops or adds the
 * least material. When no place has that majority (two layers of one thickness ending apart), it isn't read: which
 * one the wall should follow would be a guess. It is read only when what the wall drops and adds together is at most
 * `UNEVEN_SHARE` of it.
 *
 * `layerStack` (shape.ts) reads the even case, where every layer ends in the same place; this is tried after it.
 */

/** Layers count as side by side to this, mm (as `layerStack`). */
const LAYER_MM = 0.5;
/**
 * The most a wall read from uneven layers may differ from them: the material dropped and added together, as a share
 * of the wall's own volume. Schependomlaan's stepped knee walls and timber-frame walls differ by 0.1–1.5 %.
 */
export const UNEVEN_SHARE = 0.05;

interface Layer {
  /** Across the layers: its two faces. */
  readonly lo: number;
  readonly hi: number;
  /** Along the layers: its two ends. */
  readonly from: number;
  readonly to: number;
  readonly bottom: number;
  readonly top: number;
}

/** The place among `values` that layers making up more than half the thickness share (within `LAYER_MM`), or null. */
function majority(values: readonly number[], weights: readonly number[]): number | null {
  const total = weights.reduce((sum, w) => sum + w, 0);
  for (const v of values) {
    const share = values.reduce((sum, w, i) => sum + (Math.abs(w - v) <= LAYER_MM ? (weights[i] as number) : 0), 0);
    if (share > total / 2) return v;
  }
  return null;
}

/** The overlap of two stretches, mm (0 when apart). */
const overlap = (a0: number, a1: number, b0: number, b1: number): number => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/** Upright rectangles as strips running along `u`, or null when one isn't. */
function stripsAlong(pieces: readonly { corners: readonly Vec2[]; bottom: number; top: number }[], u: Vec2): Layer[] | null {
  const across = (p: Vec2): number => -p.x * u.y + p.y * u.x;
  const along = (p: Vec2): number => p.x * u.x + p.y * u.y;
  const out: Layer[] = [];
  for (const { corners, bottom, top } of pieces) {
    const sides = corners.map(across);
    const ends = corners.map(along);
    const lo = Math.min(...sides);
    const hi = Math.max(...sides);
    const from = Math.min(...ends);
    const to = Math.max(...ends);
    // A rectangle along `u`: each corner on one of its two faces and at one of its two ends.
    const square = corners.every((_, k) => Math.min(Math.abs((sides[k] as number) - lo), Math.abs((sides[k] as number) - hi)) <= LAYER_MM && Math.min(Math.abs((ends[k] as number) - from), Math.abs((ends[k] as number) - to)) <= LAYER_MM);
    if (!square || hi - lo < LAYER_MM || to - from < LAYER_MM) return null;
    out.push({ lo, hi, from, to, bottom, top });
  }
  return out.sort((p, q) => p.lo - q.lo);
}

/**
 * The solid as two or more upright rectangular layers side by side, each one's side on the next one's along part of
 * its length at least, that don't all end, start or stop at the same place, read as one wall: or null. Its ends,
 * bottom and top are where more than half its thickness has them, so long as the layers differ from that wall by at
 * most `UNEVEN_SHARE` of its volume.
 */
export function unevenLayers(geometry: ImportGeometry): LayerStack | null {
  if (geometry.unread || geometry.extrusions.length < 2) return null;
  const pieces: { corners: Vec2[]; bottom: number; top: number }[] = [];
  for (const e of geometry.extrusions) {
    const prism = verticalPrism({ ...geometry, extrusions: [e] });
    const corners = prism ? withoutPointsOnEdges(prism.outline) : null;
    if (!prism || !corners || corners.length !== 4) return null;
    pieces.push({ corners, bottom: prism.bottom, top: prism.top });
  }
  const first = (pieces[0] as (typeof pieces)[number]).corners;
  for (const i of [0, 1]) {
    const a = first[i] as Vec2;
    const b = first[i + 1] as Vec2;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l < 1) continue;
    const u = { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
    const layers = stripsAlong(pieces, u);
    const read = layers ? asWall(layers, u) : null;
    if (read) return read;
  }
  return null;
}

/** Strips sorted across, as one wall: or null when they aren't side by side, or differ from it by too much. */
function asWall(layers: readonly Layer[], u: Vec2): LayerStack | null {
  // Side by side: each one's side on the next one's, along part of their length and height at least.
  let gapWidth = 0;
  for (let k = 1; k < layers.length; k++) {
    const below = layers[k - 1] as Layer;
    const above = layers[k] as Layer;
    const gap = above.lo - below.hi;
    if (Math.abs(gap) > LAYER_MM) return null;
    gapWidth += Math.max(0, gap);
    if (overlap(below.from, below.to, above.from, above.to) <= LAYER_MM || overlap(below.bottom, below.top, above.bottom, above.top) <= LAYER_MM) return null;
  }
  const weights = layers.map((l) => l.hi - l.lo);
  const from = majority(layers.map((l) => l.from), weights);
  const to = majority(layers.map((l) => l.to), weights);
  const bottom = majority(layers.map((l) => l.bottom), weights);
  const top = majority(layers.map((l) => l.top), weights);
  if (from === null || to === null || bottom === null || top === null || to - from < LAYER_MM || top - bottom < LAYER_MM) return null;
  // What the wall drops and adds: per layer, its side (along by up) outside the wall's and the wall's outside its.
  const side = (to - from) * (top - bottom);
  // The new wall also fills the narrow spaces between layers over its entire side.
  // An overlap must never offset material missing elsewhere.
  let differ = gapWidth * side;
  for (const [i, l] of layers.entries()) {
    const own = (l.to - l.from) * (l.top - l.bottom);
    const shared = overlap(l.from, l.to, from, to) * overlap(l.bottom, l.top, bottom, top);
    differ += (own + side - 2 * shared) * (weights[i] as number);
  }
  const lo = (layers[0] as Layer).lo;
  const hi = (layers[layers.length - 1] as Layer).hi;
  if (differ > UNEVEN_SHARE * side * (hi - lo)) return null;
  const at = (t: number, s: number): Vec2 => ({ x: t * u.x - s * u.y, y: t * u.y + s * u.x });
  return { outline: [at(from, lo), at(to, lo), at(to, hi), at(from, hi)], bottom, top, layers: weights, along: u };
}
