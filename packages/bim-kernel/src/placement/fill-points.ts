// SPDX-License-Identifier: Apache-2.0
import { distance, distanceToOutline, pointInOutline } from "../geometry";
import { OutlineGrid } from "../outline-grid";
import type { Vec2 } from "../types";
import { areaRingsProblem } from "./area-holes";

/**
 * Evenly spaced points that fill an area: a square or triangular grid, kept a set distance inside the outline and
 * clear of the areas left out. The same input always gives the same points with the same row and column.
 */

export interface FillPointsSpec {
  /** Corners of the area, mm. It may be concave. */
  readonly outline: readonly Vec2[];
  /** Areas inside it to keep out of, each a ring of corners, mm. */
  readonly exclusions?: readonly (readonly Vec2[])[];
  /** Distance between neighbouring points, mm. */
  readonly spacingMm: number;
  /** Least distance from a point to the outline and to each exclusion, mm. */
  readonly setbackMm: number;
  /** `square`: rows and columns. `triangular`: alternate rows shift half a spacing, so all six neighbours are one spacing away. */
  readonly pattern: "square" | "triangular";
  /** Things already standing there. A point closer than one spacing to one is still returned, naming it in `takenBy`. */
  readonly standing?: readonly { readonly id: string; readonly at: Vec2 }[];
  /**
   * Moves each point off the grid by up to `distanceMm`, in a direction and by an amount fixed by `seed`, the row and
   * the column. The places are the same as without it. A move that would break the setback is mirrored, or left on the
   * grid. Neighbours are then at least the spacing less twice the distance apart, and a point is taken by a thing
   * standing closer than that. At most a quarter of the spacing.
   */
  readonly scatter?: { readonly distanceMm: number; readonly seed: number };
  /** Direction of the rows, degrees counter-clockwise from east. Default 0. */
  readonly angleDeg?: number;
  /** The most points allowed. More refuses the whole fill: it is never cut short. */
  readonly maxPoints: number;
}

export interface FillPoint {
  readonly row: number;
  readonly column: number;
  readonly at: Vec2;
  /** The nearest thing standing closer than one spacing, or than the least distance a scatter leaves. Absent: the point is free. */
  readonly takenBy?: string;
}

export type FillPointsResult =
  | { readonly ok: true; readonly points: readonly FillPoint[] }
  /** `too_many` tells a fill over its limit from one whose input is wrong. */
  | { readonly ok: false; readonly reason: "bad_input" | "too_many"; readonly problem: string };

/** Grid places looked at before the fill is refused as too fine for its area. */
const MAX_CANDIDATES = 200_000;
/** Rounding slack, mm. */
const SLACK_MM = 1e-3;
/** The model keeps positions to the whole millimetre, so two things one spacing apart may read this much closer, mm. */
const TAKEN_SLACK_MM = 1.5;

/** A number from 0 up to 1 fixed by its inputs: the same on every run and machine. */
function unit(seed: number, row: number, column: number, draw: number): number {
  let h = 0x811c9dc5;
  for (const part of [seed >>> 0, Math.floor(seed / 2 ** 32), row, column, draw]) {
    h = Math.imul(h ^ part, 0x01000193);
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    h ^= h >>> 16;
  }
  return (h >>> 0) / 2 ** 32;
}

const toMicron = (v: number): number => Math.round(v * 1000) / 1000;

/**
 * The points, row by row from the south-west corner of the area as the rows see it. The first row and column sit one
 * setback in from the edge, so a rectangle square to the rows starts exactly on its setback line.
 */
export function fillPoints(spec: FillPointsSpec): FillPointsResult {
  const { outline, exclusions = [], spacingMm, setbackMm, pattern, angleDeg = 0, maxPoints, standing = [], scatter } = spec;
  const bad = (problem: string): FillPointsResult => ({ ok: false, reason: "bad_input", problem });
  const tooMany: FillPointsResult = { ok: false, reason: "too_many", problem: `more than ${maxPoints} points fit` };
  const outlineProblem = areaRingsProblem(outline);
  if (outlineProblem) return bad(outlineProblem);
  // Each on its own: an area left out may reach past the outline or overlap another, which a hole may not.
  for (const [i, ring] of exclusions.entries()) {
    const problem = areaRingsProblem(ring);
    if (problem) return bad(`exclusion ${i + 1}: ${problem}`);
  }
  if (!Number.isFinite(spacingMm) || spacingMm <= 0) return bad("the spacing must be more than zero");
  if (!Number.isFinite(setbackMm) || setbackMm < 0) return bad("the setback can't be negative");
  if (!Number.isFinite(angleDeg)) return bad("the row angle must be a number");
  if (!Number.isInteger(maxPoints) || maxPoints < 1) return bad("the limit must be a whole number of at least 1");
  if (scatter !== undefined) {
    if (!scatter || typeof scatter !== "object") return bad("scatter requires a distance and seed");
    if (!Number.isFinite(scatter.distanceMm) || scatter.distanceMm <= 0) return bad("the scatter distance must be more than zero");
    if (scatter.distanceMm > spacingMm / 4) return bad("the scatter distance can be at most a quarter of the spacing");
    if (!Number.isSafeInteger(scatter.seed) || scatter.seed < 0) return bad("the seed must be a whole number, zero or more");
  }
  const reach = scatter?.distanceMm ?? 0;
  const apartMm = spacingMm - 2 * reach;
  const a = (angleDeg * Math.PI) / 180;
  const [cos, sin] = [Math.cos(a), Math.sin(a)];
  const along = outline.map((p) => p.x * cos + p.y * sin);
  const across = outline.map((p) => p.y * cos - p.x * sin);
  const [s0, s1, t0, t1] = [Math.min(...along) + setbackMm, Math.max(...along) - setbackMm, Math.min(...across) + setbackMm, Math.max(...across) - setbackMm];
  const rowStep = pattern === "square" ? spacingMm : (spacingMm * Math.sqrt(3)) / 2;
  const rows = Math.floor((t1 - t0 + SLACK_MM) / rowStep) + 1;
  const columns = Math.floor((s1 - s0 + SLACK_MM) / spacingMm) + 1;
  if (rows <= 0 || columns <= 0) return { ok: true, points: [] };
  if (rows * columns > MAX_CANDIDATES) return tooMany;
  const within = (p: Vec2, ring: readonly Vec2[], edge: number, edgeCounts: boolean): boolean => (edge <= SLACK_MM ? edgeCounts : pointInOutline(p, ring));
  const clear = (p: Vec2): boolean => {
    const edge = distanceToOutline(p, outline);
    if (edge < setbackMm - SLACK_MM || !within(p, outline, edge, true)) return false;
    return exclusions.every((ring) => {
      const away = distanceToOutline(p, ring);
      return away >= setbackMm - SLACK_MM && !within(p, ring, away, false);
    });
  };
  // Index existing points once for large fills. Candidates stay in input order for equal-distance ties.
  const occupied = standing.length > 64 && rows * columns > 16
    ? new OutlineGrid(apartMm, () => false, standing.map(({ id, at }) => ({ id, at, outline: [at] })))
    : undefined;
  const nearest = (p: Vec2): string | undefined => {
    let best: { readonly id: string; readonly d: number } | undefined;
    for (const q of occupied?.candidates([p], apartMm) ?? standing) {
      const d = distance(p, q.at);
      if (d < apartMm - TAKEN_SLACK_MM && d < (best?.d ?? Infinity)) best = { id: q.id, d };
    }
    return best?.id;
  };
  /** The grid place moved as the seed says, mirrored if that breaks the setback. Left where it is if every way does. */
  const moved = (grid: Vec2, seed: number, row: number, column: number): Vec2 => {
    const radius = reach * Math.sqrt(unit(seed, row, column, 0));
    const turn = 2 * Math.PI * unit(seed, row, column, 1);
    const [dx, dy] = [radius * Math.cos(turn), radius * Math.sin(turn)];
    for (const [x, y] of [[dx, dy], [-dx, dy], [dx, -dy], [-dx, -dy]] as const) {
      const p = { x: toMicron(grid.x + x), y: toMicron(grid.y + y) };
      if (clear(p)) return p;
    }
    return grid;
  };
  const points: FillPoint[] = [];
  for (let row = 0; row < rows; row++) {
    const shift = pattern === "triangular" && row % 2 === 1 ? spacingMm / 2 : 0;
    for (let column = 0; column < columns; column++) {
      const [s, t] = [s0 + shift + column * spacingMm, t0 + row * rowStep];
      const grid = { x: toMicron(s * cos - t * sin), y: toMicron(s * sin + t * cos) };
      if (!clear(grid)) continue;
      const at = scatter ? moved(grid, scatter.seed, row, column) : grid;
      if (points.length === maxPoints) return tooMany;
      const takenBy = nearest(at);
      points.push({ row, column, at, ...(takenBy === undefined ? {} : { takenBy }) });
    }
  }
  return { ok: true, points };
}
