import type { Vec2 } from "../types";

interface Box {
  readonly min: Vec2;
  readonly max: Vec2;
}

/**
 * Axes square to the page, in model mm: x to the right and y up the sheet,
 * whichever way the plan is turned. Words print upright on paper, so what a
 * label takes up, and where it goes beside what it names, is worked out here
 * and turned back only to print it. On a plan that isn't turned these are the
 * model's own axes.
 */
export interface PageAxes {
  /** Degrees counter-clockwise the plan is turned on paper. */
  readonly turnDeg: number;
  /** A model point or direction on the page. */
  readonly to: (p: Vec2) => Vec2;
  /** A page point or direction in the model. */
  readonly from: (p: Vec2) => Vec2;
}

const same = (p: Vec2): Vec2 => p;
/** The page of a drawing that isn't turned. */
export const UNTURNED: PageAxes = { turnDeg: 0, to: same, from: same };

export function pageAxes(turnDeg = 0): PageAxes {
  if (!turnDeg) return UNTURNED;
  const a = (turnDeg * Math.PI) / 180;
  // A quarter turn is exact, so a box square to the model stays square to the page.
  const exact = (v: number) => (Math.abs(v - Math.round(v)) < 1e-12 ? Math.round(v) : v);
  const c = exact(Math.cos(a));
  const s = exact(Math.sin(a));
  return {
    turnDeg,
    to: (p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c }),
    from: (p) => ({ x: p.x * c + p.y * s, y: p.y * c - p.x * s }),
  };
}

export const boxCorners = (b: Box): readonly Vec2[] => [b.min, { x: b.max.x, y: b.min.y }, b.max, { x: b.min.x, y: b.max.y }];

/** The box on the page around a box square to the model. */
export const boxOnPage = (axes: PageAxes, box: Box): Box => (axes.turnDeg ? boxAround(boxCorners(box).map(axes.to)) : box);
/** All four corners in paint order. A diagonal alone misses extrema after rotation. */
export const pageCornersInModel = (axes: PageAxes, box: Box): readonly Vec2[] => boxCorners(box).map(axes.from);
/** The box in the model around a box on the page. */
export const boxInModel = (axes: PageAxes, box: Box): Box => (axes.turnDeg ? boxAround(pageCornersInModel(axes, box)) : box);
/** Whether a box square to the model stays square to the page. */
export const pageIsSquare = (axes: PageAxes): boolean => axes.turnDeg % 90 === 0;

/** The box around some points. */
export function boxAround(at: readonly Vec2[]): Box {
  const xs = at.map((q) => q.x);
  const ys = at.map((q) => q.y);
  return { min: { x: Math.min(...xs), y: Math.min(...ys) }, max: { x: Math.max(...xs), y: Math.max(...ys) } };
}

/** Half the size, along the model's axes, of what is `hx` by `hy` (half sizes) on the page. */
export function halfInModel(axes: PageAxes, hx: number, hy: number): Vec2 {
  if (!axes.turnDeg) return { x: hx, y: hy };
  const { x: c, y: s } = axes.to({ x: 1, y: 0 });
  return { x: Math.abs(c) * hx + Math.abs(s) * hy, y: Math.abs(s) * hx + Math.abs(c) * hy };
}

/** Whether a box on the page lies wholly in a window of the model. */
export function pageBoxInWindow(axes: PageAxes, box: Box, min: Vec2, max: Vec2): boolean {
  const within = (q: Vec2) => q.x >= min.x && q.x <= max.x && q.y >= min.y && q.y <= max.y;
  return axes.turnDeg ? boxCorners(box).every((q) => within(axes.from(q))) : within(box.min) && within(box.max);
}
