import type { RunPoint } from "../routing/types";
import { DEFAULT_WALK_RADIUS_MM, walkCheckpointReached } from "./place";

/** A place a game names, found in the model: a circle, or a rectangle turned with what it is measured from. */
export interface WalkArea {
  /** On the walking surface, world millimetres. */
  readonly at: RunPoint;
  readonly radiusMm?: number;
  /** Side to side, along its own x and y. In place of a radius. */
  readonly sizeMm?: { readonly x: number; readonly y: number };
  /** Counterclockwise from east. */
  readonly turnDeg?: number;
  /** `turnDeg` also says which way a person put here faces. */
  readonly faces?: boolean;
}

/** How far above or below a rectangle still counts as on it, so another storey never does. */
const LEVEL_MM = 500;

/** Whether someone who walked straight from `from` to `to` was ever in the area. */
export function crossedArea(area: WalkArea, from: RunPoint, to: RunPoint): boolean {
  const { at, sizeMm, turnDeg = 0 } = area;
  if (!sizeMm) return walkCheckpointReached(at, to, area.radiusMm ?? DEFAULT_WALK_RADIUS_MM, from);
  const turn = (turnDeg * Math.PI) / 180;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const own = (p: RunPoint) => {
    const [x, y] = [p.x - at.x, p.y - at.y];
    return [x * cos + y * sin, y * cos - x * sin, p.z - at.z] as const;
  };
  const [a, b] = [own(from), own(to)];
  const half = [sizeMm.x / 2, sizeMm.y / 2, LEVEL_MM] as const;
  // Keep the share of the step that is between each pair of sides.
  let [start, end] = [0, 1];
  for (const axis of [0, 1, 2] as const) {
    const step = b[axis] - a[axis];
    if (step === 0) {
      if (Math.abs(a[axis]) > half[axis]) return false;
      continue;
    }
    const [s, t] = [(-half[axis] - a[axis]) / step, (half[axis] - a[axis]) / step];
    start = Math.max(start, Math.min(s, t));
    end = Math.min(end, Math.max(s, t));
  }
  return start <= end;
}

export function inArea(area: WalkArea, p: RunPoint): boolean {
  return crossedArea(area, p, p);
}

const CELL_MM = 5000;
const cell = (mm: number) => Math.floor(mm / CELL_MM);
/** World coordinates reach 2 km, so a cell number is well inside 16 bits. */
const key = (x: number, y: number) => (x + 0x8000) * 0x10000 + (y + 0x8000);

/**
 * The areas a game watches, by where they are. A step looks only at those
 * around it, however many the game has.
 */
export class WalkAreaIndex {
  private readonly cells = new Map<number, string[]>();

  constructor(areas: Iterable<readonly [name: string, area: WalkArea]>) {
    for (const [name, area] of areas) {
      const reach = area.sizeMm ? Math.hypot(area.sizeMm.x, area.sizeMm.y) / 2 : (area.radiusMm ?? DEFAULT_WALK_RADIUS_MM);
      this.visit(area.at.x - reach, area.at.y - reach, area.at.x + reach, area.at.y + reach, (k) => {
        const there = this.cells.get(k);
        if (there) there.push(name);
        else this.cells.set(k, [name]);
      });
    }
  }

  /** Every area a step from `from` to `to` could touch, once each. */
  near(from: RunPoint, to: RunPoint): ReadonlySet<string> {
    const out = new Set<string>();
    if (this.cells.size === 0) return out;
    this.visit(Math.min(from.x, to.x), Math.min(from.y, to.y), Math.max(from.x, to.x), Math.max(from.y, to.y), (k) => {
      for (const name of this.cells.get(k) ?? []) out.add(name);
    });
    return out;
  }

  private visit(x0: number, y0: number, x1: number, y1: number, each: (key: number) => void): void {
    for (let x = cell(x0); x <= cell(x1); x++) for (let y = cell(y0); y <= cell(y1); y++) each(key(x, y));
  }
}
