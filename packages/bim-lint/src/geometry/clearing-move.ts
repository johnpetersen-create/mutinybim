import type { Aabb, Convex, P3 } from "./convex";

/**
 * The shortest move that takes one body clear of all of another, where each
 * is a union of convex pieces: how deep two overlapping bodies are when one
 * was split into cells by its cuts. Measured cell by cell, a pipe that nicks
 * the edge of a round hole crosses a thin wedge from side to side, though
 * the wedge's sides are only where the split runs and more material follows.
 *
 * Two convex pieces stay in touch while the move is inside a convex region:
 * within a limit along every axis of their separating-axis test. So a move
 * clears a pair by passing at least one of its limits, and the shortest move
 * that passes a given set of limits is a small least-distance problem. The
 * search starts from no move. It takes the shortest move so far, finds a
 * pair it leaves in touch and tries each of that pair's limits. A longer
 * list of limits never makes the move shorter, so the first move that clears
 * every pair is the shortest there is.
 */

/** Passing this limit clears the pair: a move `t` with `n·t >= at`. */
export interface Limit {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly at: number;
}

interface Step {
  readonly move: P3;
  readonly length: number;
  /** The limits this move stands on: at most three. */
  readonly on: readonly Limit[];
}

/** A step to try, or one already tried and the next limit to add to it. */
interface Turn {
  /** No move that comes of this is shorter. */
  readonly least: number;
  readonly step: Step;
  readonly limits?: readonly Limit[];
  readonly next: number;
}

interface Boxed {
  readonly piece: Convex;
  readonly box: Aabb;
}

export interface ClearingMove {
  /** For the second body, mm. Null when the search stopped first: at MOST_STEPS, or past what the limits are good for. */
  readonly move: P3 | null;
  /** Of that move. When it isn't found, it is at least this long. */
  readonly length: number;
}

/** A pair this close to clear is clear (mm). */
const TOUCH_MM = 1e-6;
/** Most moves tried. An edge contact needs a few and a pipe buried in solid material about a hundred. */
const MOST_STEPS = 600;

const along = (l: Limit, t: P3): number => l.x * t.x + l.y * t.y + l.z * t.z;
const dot = (a: Limit, b: Limit): number => a.x * b.x + a.y * b.y + a.z * b.z;

/**
 * The limits of a pair, the easiest to pass first: the faces of the region
 * of moves that keep it in touch. A face lies along a face of either piece,
 * or along an edge of each. Most axes made from two edges have no edge of
 * both pieces at their limit, so they give no face and can be left out.
 */
function limitsOf(a: Convex, b: Convex, furthest: number): readonly Limit[] {
  const out: Limit[] = [];
  const keep = (x: number, y: number, z: number, at: number): void => {
    for (const l of out) if (Math.abs(l.at - at) < TOUCH_MM && l.x * x + l.y * y + l.z * z > 1 - 1e-12) return;
    out.push({ x, y, z, at });
  };
  const measure = (x: number, y: number, z: number, edges: boolean): void => {
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const p of a.points) {
      const d = p.x * x + p.y * y + p.z * z;
      if (d < a0) a0 = d;
      if (d > a1) a1 = d;
    }
    for (const p of b.points) {
      const d = p.x * x + p.y * y + p.z * z;
      if (d < b0) b0 = d;
      if (d > b1) b1 = d;
    }
    if (a1 - b0 <= furthest && (!edges || (edgeAt(a, x, y, z, a1) && edgeAt(b, x, y, z, b0)))) keep(x, y, z, a1 - b0);
    if (b1 - a0 <= furthest && (!edges || (edgeAt(a, x, y, z, a0) && edgeAt(b, x, y, z, b1)))) keep(-x, -y, -z, b1 - a0);
  };
  for (const n of a.normals) measure(n.x, n.y, n.z, false);
  for (const n of b.normals) measure(n.x, n.y, n.z, false);
  for (const p of a.edges) {
    for (const q of b.edges) {
      const x = p.y * q.z - p.z * q.y, y = p.z * q.x - p.x * q.z, z = p.x * q.y - p.y * q.x;
      const size = Math.sqrt(x * x + y * y + z * z);
      // Edges this close to parallel separate nothing that a face normal doesn't.
      if (size > 1e-6) measure(x / size, y / size, z / size, true);
    }
  }
  return out.sort((p, q) => p.at - q.at);
}

/** Whether at least two corners of a piece lie at `at` along this axis. Rounding may let one more through, which is only a wasted limit. */
function edgeAt(piece: Convex, x: number, y: number, z: number, at: number): boolean {
  let corners = 0;
  for (const p of piece.points) if (Math.abs(p.x * x + p.y * y + p.z * z - at) < 1e-4 && ++corners === 2) return true;
  return false;
}

/**
 * Each pair's limits, worked out once: they answer more than one question
 * about it. For moves up to `enoughMm`, limits twice as far are left out:
 * after any such move they are still further off than `enoughMm`.
 */
export class PairLimits {
  readonly #known = new Map<Convex, Map<Convex, readonly Limit[]>>();
  readonly furthest: number;

  constructor(readonly enoughMm: number) {
    this.furthest = 2 * enoughMm;
  }

  of(a: Convex, b: Convex): readonly Limit[] {
    let row = this.#known.get(a);
    if (!row) this.#known.set(a, row = new Map<Convex, readonly Limit[]>());
    let limits = row.get(b);
    if (!limits) row.set(b, limits = limitsOf(a, b, this.furthest));
    return limits;
  }
}

/** How far a pair still is from clear after a move: the least of its limits left to pass. Not above 0 when clear. */
export function depthAfter(limits: readonly Limit[], move: P3): number {
  let least = Infinity;
  for (const l of limits) least = Math.min(least, l.at - along(l, move));
  return least;
}

/** The shortest move that stands on these limits, or null when none does. */
function standingOn(limits: readonly Limit[]): P3 | null {
  const [p, q, r] = limits;
  if (!p) return { x: 0, y: 0, z: 0 };
  if (!q) return { x: p.x * p.at, y: p.y * p.at, z: p.z * p.at };
  if (!r) {
    const c = dot(p, q), det = 1 - c * c;
    if (det < 1e-12) return null;
    const i = (p.at - c * q.at) / det, j = (q.at - c * p.at) / det;
    return { x: i * p.x + j * q.x, y: i * p.y + j * q.y, z: i * p.z + j * q.z };
  }
  const qr = { x: q.y * r.z - q.z * r.y, y: q.z * r.x - q.x * r.z, z: q.x * r.y - q.y * r.x };
  const rp = { x: r.y * p.z - r.z * p.y, y: r.z * p.x - r.x * p.z, z: r.x * p.y - r.y * p.x };
  const pq = { x: p.y * q.z - p.z * q.y, y: p.z * q.x - p.x * q.z, z: p.x * q.y - p.y * q.x };
  const det = p.x * qr.x + p.y * qr.y + p.z * qr.z;
  if (Math.abs(det) < 1e-9) return null;
  const mix = (k: "x" | "y" | "z"): number => (p.at * qr[k] + q.at * rp[k] + r.at * pq[k]) / det;
  return { x: mix("x"), y: mix("y"), z: mix("z") };
}

/**
 * The shortest move past every limit of `step` and `next` too. `step` doesn't
 * pass `next`, so the new move stands on it, and on some of the others.
 */
function withLimit(passed: readonly Limit[], next: Limit): Step | null {
  let best: Step | null = null;
  const consider = (on: readonly Limit[]): boolean => {
    const move = standingOn(on);
    if (!move) return false;
    const length = Math.hypot(move.x, move.y, move.z);
    if ((best && length >= best.length) || !passed.every((l) => along(l, move) >= l.at - TOUCH_MM)) return false;
    best = { move, length, on };
    return true;
  };
  if (consider([next])) return best;
  for (const [i, p] of passed.entries()) {
    consider([next, p]);
    for (const q of passed.slice(i + 1)) consider([next, p, q]);
  }
  return best;
}

/** The shortest move along one of these axes that takes `b` past the whole of `a`. `limits` are sorted, and no move along an axis is shorter than its limit. */
function pastEverything(a: readonly Convex[], b: readonly Convex[], limits: readonly Limit[]): Step {
  // Cells lie inside the block they were cut from, which has far fewer corners.
  const wholeA = new Set(a.map((p) => p.uncut ?? p)), wholeB = new Set(b.map((p) => p.uncut ?? p));
  let best: Step = { move: { x: 0, y: 0, z: 0 }, length: Infinity, on: [] };
  for (const l of limits) {
    if (l.at >= best.length) break;
    let far = -Infinity, near = Infinity;
    for (const { points } of wholeA) for (const p of points) far = Math.max(far, along(l, p));
    for (const { points } of wholeB) for (const p of points) near = Math.min(near, along(l, p));
    const at = far - near;
    if (at < best.length) best = { move: { x: l.x * at, y: l.y * at, z: l.z * at }, length: at, on: [{ ...l, at }] };
  }
  return best;
}

/** Shortest first. */
class Queue {
  readonly #turns: Turn[] = [];

  push(turn: Turn): void {
    const s = this.#turns;
    let i = s.push(turn) - 1;
    while (i > 0) {
      const up = (i - 1) >> 1;
      const above = s[up];
      if (!above || above.least <= turn.least) break;
      s[i] = above;
      s[up] = turn;
      i = up;
    }
  }

  pop(): Turn | undefined {
    const s = this.#turns;
    const first = s[0];
    const last = s.pop();
    if (!last || last === first) return first;
    s[0] = last;
    for (let i = 0; ;) {
      let least = i;
      for (const k of [2 * i + 1, 2 * i + 2]) if ((s[k]?.least ?? Infinity) < (s[least]?.least ?? Infinity)) least = k;
      const other = s[least];
      if (least === i || !other) return first;
      s[least] = last;
      s[i] = other;
      i = least;
    }
  }
}

/**
 * The shortest move of `b` that clears all of `a`. `boxesA` and `boxesB` are
 * the pieces' boxes. Once it is sure to be longer than the limits are good
 * for, the search stops with the length it has proved.
 */
export function clearingMove(a: readonly Convex[], b: readonly Convex[], boxesA: readonly Aabb[], boxesB: readonly Aabb[], limitsFor: PairLimits): ClearingMove {
  const boxed = (pieces: readonly Convex[], boxes: readonly Aabb[]): Boxed[] => pieces.flatMap((piece, i) => {
    const box = boxes[i];
    return box ? [{ piece, box }] : [];
  });
  const near = boxed(a, boxesA), other = boxed(b, boxesB);
  /** The limits of the pair this move leaves deepest in touch, or null when it clears every pair. */
  const stillTouching = (t: P3): readonly Limit[] | null => {
    let deepest = TOUCH_MM;
    let found: readonly Limit[] | null = null;
    for (const { piece: pa, box: p } of near) {
      for (const { piece: pb, box: q } of other) {
        if (p.min.x >= q.max.x + t.x || q.min.x + t.x >= p.max.x || p.min.y >= q.max.y + t.y || q.min.y + t.y >= p.max.y || p.min.z >= q.max.z + t.z || q.min.z + t.z >= p.max.z) continue;
        const limits = limitsFor.of(pa, pb);
        let least = Infinity;
        for (const l of limits) {
          const left = l.at - (l.x * t.x + l.y * t.y + l.z * t.z);
          if (left < least) {
            least = left;
            if (least <= deepest) break;
          }
        }
        if (least > deepest) {
          deepest = least;
          found = limits;
        }
      }
    }
    return found;
  };
  const queue = new Queue();
  // Straight past everything along one axis always clears, so nothing longer is worth trying.
  let longest = Infinity;
  const tryStep = (step: Step): void => queue.push({ least: step.length, step, next: 0 });
  /** Wait to add limit `next` until moves as long as it needs are due: most never are. */
  const addLater = (step: Step, limits: readonly Limit[], next: number): void => {
    const limit = limits[next];
    if (limit && limit.at < longest) queue.push({ least: Math.max(step.length, limit.at), step, limits, next });
  };
  const seen = new Set<string>();
  const numbers = new Map<Limit, number>();
  const sameLimit = new Map<string, number>();
  /** Cells either side of a split give the same limit: one number for both. */
  const numberOf = (l: Limit): number => {
    let n = numbers.get(l);
    if (n === undefined) {
      const text = `${Math.round(l.x * 1e9)},${Math.round(l.y * 1e9)},${Math.round(l.z * 1e9)},${Math.round(l.at * 1e6)}`;
      n = sameLimit.get(text) ?? sameLimit.size;
      sameLimit.set(text, n);
      numbers.set(l, n);
    }
    return n;
  };
  let length = 0;
  tryStep({ move: { x: 0, y: 0, z: 0 }, length: 0, on: [] });
  for (let tried = 0; tried < MOST_STEPS;) {
    const turn = queue.pop();
    if (!turn) break;
    const { step } = turn;
    length = turn.least;
    if (length > limitsFor.enoughMm) break;
    if (!turn.limits) {
      tried++;
      const limits = stillTouching(step.move);
      if (!limits) return { move: step.move, length };
      if (longest === Infinity) {
        const past = pastEverything(a, b, limits);
        longest = past.length;
        tryStep(past);
      }
      addLater(step, limits, 0);
      continue;
    }
    addLater(step, turn.limits, turn.next + 1);
    const limit = turn.limits[turn.next];
    if (!limit || limit.at - along(limit, step.move) <= TOUCH_MM) continue;
    const next = withLimit(step.on, limit);
    if (!next || next.length >= longest) continue;
    const key = next.on.map(numberOf).sort((p, q) => p - q).join(" ");
    if (seen.has(key)) continue;
    seen.add(key);
    tryStep(next);
  }
  // The next queued move can exceed an omitted limit on a shorter axis.
  return { move: null, length: Math.min(length, limitsFor.furthest) };
}
