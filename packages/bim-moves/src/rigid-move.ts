import { p3, type P3 } from "@permitzip/bim-lint";

type Rows = readonly [P3, P3, P3];
/** Where a part has got to, as a rigid move from where the model has it. Each move is added in the part's own frame, so
 * one that is undone cancels out, and rounding adds up from move to move but is never multiplied by the next. */
export interface RigidMove {
  readonly point: (p: P3) => P3;
  /** Directions turn and don't shift. */
  readonly vector: (v: P3) => P3;
  /** How far every point rose. Null once the part has tilted, when no one height describes it. */
  readonly riseMm: number | null;
  /** How far rounding alone can have put this point from its true place, during the last move and after it. */
  readonly offMm: (p: P3) => number;
  /** The same for this point's height alone. Upright turns and level slides change no height, so they add nothing here. */
  readonly heightOffMm: (p: P3) => number;
  /** How far rounding can have tilted the part, in radians. Zero until it first turns about an axis that isn't upright. */
  readonly tiltOff: number;
  /** A turn other than an axis-aligned quarter turn can leave drift even after its inverse. */
  readonly inexactTurn: boolean;
  readonly slid: (along: P3, mm: number) => RigidMove;
  /** Counterclockwise when the axis, one unit long, points at the viewer. Like `along`, the pivot and the axis are where
   * the model has them, not where the part was left. */
  readonly turned: (pivot: P3, axis: P3, deg: number) => RigidMove;
}

const { EPSILON } = Number;
/** Rounding in one turn, in radians: the angle, its sine and cosine, the axis, and one matrix product. Added up by hand it is under half this. */
const TURN_ROUNDING = 256 * EPSILON;
const size = (v: P3) => Math.hypot(v.x, v.y, v.z);
const minus = (a: P3, b: P3) => p3(a.x - b.x, a.y - b.y, a.z - b.z);
const dot = (a: P3, b: P3) => a.x*b.x + a.y*b.y + a.z*b.z;
const times = (m: Rows, v: P3) => p3(dot(m[0], v), dot(m[1], v), dot(m[2], v));

/** Quarter turns are exact, so squarely placed parts stay square. */
const QUARTERS = new Map([[0, [1, 0]], [90, [0, 1]], [180, [-1, 0]], [270, [0, -1]]] as const);
function cosSin(deg: number): readonly [cos: number, sin: number] {
  const within = ((deg % 360) + 360) % 360;
  const angle = within * Math.PI / 180;
  return (QUARTERS as ReadonlyMap<number, readonly [number, number]>).get(within) ?? [Math.cos(angle), Math.sin(angle)];
}
function turnRows({ x, y, z }: P3, deg: number): Rows {
  const [c, s] = cosSin(deg), k = 1 - c;
  // An upright turn changes no height, not even by rounding.
  if (x === 0 && y === 0) return [p3(c, -z*s, 0), p3(z*s, c, 0), p3(0, 0, 1)];
  return [p3(c + x*x*k, x*y*k - z*s, x*z*k + y*s), p3(y*x*k + z*s, c + y*y*k, y*z*k - x*s), p3(z*x*k - y*s, z*y*k + x*s, c + z*z*k)];
}

/** `about` is any point near the part. Everything is kept relative to it, so a part far from the origin loses no more than a near one.
 * A point p goes to p + shift + (rows − 1)(p − about). `skew` bounds the error in `rows`, `strayMm` the error in `shift` and, until the part
 * tilts, `strayUpMm` the error in its height. */
function pose(about: P3, rows: Rows, shift: P3, skew: number, strayMm: number, strayUpMm: number, tiltOff: number, inexactTurn = false): RigidMove {
  const [rx, ry, rz] = rows, change: Rows = [p3(rx.x - 1, rx.y, rx.z), p3(ry.x, ry.y - 1, ry.z), p3(rz.x, rz.y, rz.z - 1)];
  const upright = rz.x === 0 && rz.y === 0 && rz.z === 1;
  const vector = (v: P3) => times(rows, v);
  // What one more move of this size can lose to rounding, wherever in it the part is.
  const loses = (mm: number, extraMm: number) => strayMm + skew*mm + 16*EPSILON*(size(about) + size(shift) + mm + extraMm);
  const offMm = (p: P3) => strayMm + skew*size(minus(p, about)) + 16*EPSILON*(size(p) + size(about) + size(shift));
  return {
    vector, riseMm: upright ? shift.z : null, offMm, tiltOff, inexactTurn,
    heightOffMm: p => tiltOff ? offMm(p) : shift.z === 0 ? strayUpMm : strayUpMm + 2*EPSILON*(Math.abs(p.z) + Math.abs(shift.z)),
    point: p => { const by = times(change, minus(p, about)); return p3(p.x + (shift.x + by.x), p.y + (shift.y + by.y), p.z + (shift.z + by.z)); },
    slid: (along, mm) => {
      const way = vector(along), up = way.z*mm, z = shift.z + up;
      return pose(about, rows, p3(shift.x + way.x*mm, shift.y + way.y*mm, z), skew, loses(Math.abs(mm), 0),
        up === 0 ? strayUpMm : strayUpMm + EPSILON*(Math.abs(up) + Math.abs(z)), tiltOff, inexactTurn);
    },
    turned: (pivot, axis, deg) => {
      const quarter = deg % 90 === 0 && [axis.x, axis.y, axis.z].filter(v => v !== 0).length === 1;
      const by = turnRows(axis, deg), arm = minus(pivot, about), moved = vector(minus(arm, times(by, arm)));
      const [a, b, c] = by, columns: Rows = [p3(a.x, b.x, c.x), p3(a.y, b.y, c.y), p3(a.z, b.z, c.z)];
      return pose(about, [times(columns, rx), times(columns, ry), times(columns, rz)],
        p3(shift.x + moved.x, shift.y + moved.y, shift.z + moved.z),
        skew + TURN_ROUNDING, loses(2*size(arm), size(pivot)) + TURN_ROUNDING*size(arm),
        strayUpMm, tiltOff || axis.x !== 0 || axis.y !== 0 ? skew + TURN_ROUNDING : 0, inexactTurn || !quarter);
    },
  };
}
export const unmoved = (about: P3): RigidMove => pose(about, [p3(1, 0, 0), p3(0, 1, 0), p3(0, 0, 1)], p3(0, 0, 0), 0, 0, 0, 0);
