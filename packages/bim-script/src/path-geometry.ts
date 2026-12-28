/**
 * Path drafting geometry: pure functions from explicit inputs to lines and arcs (millimetres, y up): a polyline with
 * rounded bends, an end turn, a path drawn at a width, points along a path, a round dot. Trade-neutral: a bar, a
 * conduit, a duct centreline or a grade line are all paths.
 *
 * Nothing here knows a size, a standard bend radius, a turn length or a clearance. Every one is an argument the caller
 * states; a missing or impossible one is refused in words. These are drawing shapes, not design.
 */

export interface V2 {
  readonly x: number;
  readonly y: number;
}

export type Seg =
  | { readonly kind: "line"; readonly a: V2; readonly b: V2 }
  | { readonly kind: "arc"; readonly center: V2; readonly start: V2; readonly end: V2; readonly ccw: boolean; readonly radius: number };

export class PathGeometryError extends Error {}

const EPS = 1e-9;
const sub = (a: V2, b: V2): V2 => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: V2, b: V2): V2 => ({ x: a.x + b.x, y: a.y + b.y });
const scale = (a: V2, k: number): V2 => ({ x: a.x * k, y: a.y * k });
const len = (a: V2): number => Math.hypot(a.x, a.y);
const unit = (a: V2, what: string): V2 => {
  const l = len(a);
  if (l < EPS) throw new PathGeometryError(`${what}: two consecutive points are the same point.`);
  return { x: a.x / l, y: a.y / l };
};
const cross = (a: V2, b: V2): number => a.x * b.y - a.y * b.x;
const dot = (a: V2, b: V2): number => a.x * b.x + a.y * b.y;
const leftOf = (d: V2): V2 => ({ x: -d.y, y: d.x });
const rotate = (v: V2, deg: number): V2 => {
  const t = (deg * Math.PI) / 180;
  return { x: v.x * Math.cos(t) - v.y * Math.sin(t), y: v.x * Math.sin(t) + v.y * Math.cos(t) };
};

interface Fillet {
  readonly t1: V2;
  readonly t2: V2;
  readonly center: V2;
  readonly ccw: boolean;
  readonly radius: number;
  readonly tangent: number;
}

function filletAt(prev: V2, p: V2, next: V2, radius: number, what: string): Fillet | null {
  if (radius === 0) return null;
  const d1 = unit(sub(p, prev), what);
  const d2 = unit(sub(next, p), what);
  const turn = Math.atan2(Math.abs(cross(d1, d2)), dot(d1, d2));
  if (turn < 1e-7) return null;
  if (turn > Math.PI - 1e-7) throw new PathGeometryError(`${what}: the path doubles back on itself at this vertex; draw an end turn instead of a 180° vertex.`);
  const tangent = radius * Math.tan(turn / 2);
  const left = cross(d1, d2) > 0;
  const t1 = sub(p, scale(d1, tangent));
  const t2 = add(p, scale(d2, tangent));
  const center = add(t1, scale(left ? leftOf(d1) : scale(leftOf(d1), -1), radius));
  return { t1, t2, center, ccw: left, radius, tangent };
}

/**
 * The centreline of a path through `points`, with a rounded bend of centreline radius `radii[i]` at each interior vertex
 * (a closed path rounds every vertex). A radius of 0 is a sharp corner, and only when the caller says so.
 */
export function filletPath(points: readonly V2[], radii: readonly number[], closed = false, what = "path"): Seg[] {
  const n = points.length;
  if (n < 2) throw new PathGeometryError(`${what}: a path needs at least two points.`);
  if (closed && n < 3) throw new PathGeometryError(`${what}: a closed path needs at least three points.`);
  const vertexCount = closed ? n : n - 2;
  if (radii.length !== vertexCount) throw new PathGeometryError(`${what}: ${vertexCount} bend radi${vertexCount === 1 ? "us" : "i"} needed (one per bent vertex), got ${radii.length}.`);
  const fillets: Array<Fillet | null> = [];
  for (let k = 0; k < vertexCount; k++) {
    const r = radii[k] as number;
    if (!Number.isFinite(r) || r < 0) throw new PathGeometryError(`${what}: bend radius ${k + 1} must be zero or more.`);
    const i = closed ? k : k + 1;
    fillets.push(filletAt(points[(i - 1 + n) % n] as V2, points[i] as V2, points[(i + 1) % n] as V2, r, `${what} vertex ${i + 1}`));
  }
  const filletAtVertex = (i: number): Fillet | null => (closed ? (fillets[i] ?? null) : i >= 1 && i <= n - 2 ? (fillets[i - 1] ?? null) : null);
  const legCount = closed ? n : n - 1;
  for (let leg = 0; leg < legCount; leg++) {
    const a = points[leg] as V2;
    const b = points[(leg + 1) % n] as V2;
    const need = (filletAtVertex(leg)?.tangent ?? 0) + (filletAtVertex((leg + 1) % n)?.tangent ?? 0);
    if (need > len(sub(b, a)) + 1e-6) throw new PathGeometryError(`${what}: the bend radii are too large for the leg between points ${leg + 1} and ${((leg + 1) % n) + 1}; shorten the radii or lengthen the leg.`);
  }
  const segs: Seg[] = [];
  const push = (a: V2, b: V2): void => {
    if (len(sub(b, a)) > 1e-6) segs.push({ kind: "line", a, b });
  };
  const start = closed ? (filletAtVertex(0)?.t2 ?? (points[0] as V2)) : (points[0] as V2);
  let cursor = start;
  for (let leg = 0; leg < legCount; leg++) {
    const toIdx = (leg + 1) % n;
    const f = filletAtVertex(toIdx);
    if (closed && leg === legCount - 1) {
      // The last leg ends where the first fillet began.
      const f0 = filletAtVertex(0);
      push(cursor, f0 ? f0.t1 : (points[0] as V2));
      if (f0) segs.push({ kind: "arc", center: f0.center, start: f0.t1, end: f0.t2, ccw: f0.ccw, radius: f0.radius });
      break;
    }
    push(cursor, f ? f.t1 : (points[toIdx] as V2));
    if (f) {
      segs.push({ kind: "arc", center: f.center, start: f.t1, end: f.t2, ccw: f.ccw, radius: f.radius });
      cursor = f.t2;
    } else cursor = points[toIdx] as V2;
  }
  return segs;
}

export type HookSide = "left" | "right";

/**
 * An end turn at the end of a path: an arc of `angleDeg` and centreline radius `radius`, turning `side` of the path's direction
 * of travel `outward` at `end`, then a straight tail of `extension` along the new direction. All five are the caller's.
 */
export function endTurn(end: V2, outward: V2, side: HookSide, angleDeg: number, radius: number, extension: number, what = "end turn"): Seg[] {
  if (!(angleDeg > 0 && angleDeg <= 180)) throw new PathGeometryError(`${what}: the turn's angle must be more than 0° and at most 180°.`);
  if (!(radius > 0)) throw new PathGeometryError(`${what}: the turn's bend radius must be more than zero.`);
  if (!(extension >= 0)) throw new PathGeometryError(`${what}: the turn's tail length must be zero or more.`);
  const d = unit(outward, what);
  const sign = side === "left" ? 1 : -1;
  const center = add(end, scale(leftOf(d), sign * radius));
  const arcEnd = add(center, rotate(sub(end, center), sign * angleDeg));
  const segs: Seg[] = [{ kind: "arc", center, start: end, end: arcEnd, ccw: sign > 0, radius }];
  if (extension > 0) {
    const tail = rotate(d, sign * angleDeg);
    segs.push({ kind: "line", a: arcEnd, b: add(arcEnd, scale(tail, extension)) });
  }
  return segs;
}

const reverseSeg = (s: Seg): Seg => (s.kind === "line" ? { kind: "line", a: s.b, b: s.a } : { ...s, start: s.end, end: s.start, ccw: !s.ccw });

/** `segs` offset to the left of travel by `delta` (right if negative). An arc keeps its centre; its radius grows or shrinks. */
function offsetSegs(segs: readonly Seg[], delta: number, what: string): Seg[] {
  return segs.map((s): Seg => {
    if (s.kind === "line") {
      const n = leftOf(unit(sub(s.b, s.a), what));
      return { kind: "line", a: add(s.a, scale(n, delta)), b: add(s.b, scale(n, delta)) };
    }
    // Left of travel points at the centre of a counter-clockwise arc and away from a clockwise one.
    const r = s.ccw ? s.radius - delta : s.radius + delta;
    if (r <= 1e-6) throw new PathGeometryError(`${what}: a bend radius is no larger than half the width, so a path drawn at its width has no inside edge there. Use a larger bend radius or the centreline representation.`);
    const at = (p: V2): V2 => add(s.center, scale(unit(sub(p, s.center), what), r));
    return { kind: "arc", center: s.center, start: at(s.start), end: at(s.end), ccw: s.ccw, radius: r };
  });
}

const startOf = (s: Seg): V2 => (s.kind === "line" ? s.a : s.start);
const endOf = (s: Seg): V2 => (s.kind === "line" ? s.b : s.end);
/** A corner that turns more than this is cut square on its outside: a mitre there would run out past twice the width. */
const MITRE_MAX_TURN = (150 * Math.PI) / 180;

/**
 * One edge of a path at a width, its pieces joined at the sharp corners of the centreline `segs`. The inside of a corner
 * is trimmed back to where the two edges cross, and the outside carried on to it. A rounded bend already meets its legs.
 */
function joinCorners(edge: readonly Seg[], segs: readonly Seg[], delta: number, closed: boolean, what: string): Seg[] {
  const out = [...edge];
  const cuts = new Map<number, Seg>();
  for (let i = closed ? 0 : 1; i < segs.length; i++) {
    const j = (i - 1 + segs.length) % segs.length;
    const [before, after] = [out[j] as Seg, out[i] as Seg];
    if (len(sub(startOf(after), endOf(before))) < 1e-6) continue;
    if (before.kind !== "line" || after.kind !== "line") throw new PathGeometryError(`${what}: a sharp corner is right against a rounded bend, so a path drawn at its width can't be joined there. Lengthen the leg between them, or round the corner.`);
    const [c1, c2] = [segs[j] as Extract<Seg, { kind: "line" }>, segs[i] as Extract<Seg, { kind: "line" }>];
    const [d1, d2] = [unit(sub(c1.b, c1.a), what), unit(sub(c2.b, c2.a), what)];
    const turn = Math.atan2(cross(d1, d2), dot(d1, d2));
    if (Math.abs(turn) > Math.PI - 1e-7) throw new PathGeometryError(`${what}: the path doubles back on itself, so it has no corner to draw at its width; draw an end turn instead of a 180° vertex.`);
    // The left edge (delta over 0) is inside a left turn.
    if (delta * turn < 0 && Math.abs(turn) > MITRE_MAX_TURN) { cuts.set(i, { kind: "line", a: before.b, b: after.a }); continue; }
    const at = add(c2.a, add(scale(leftOf(d1), delta), scale(d1, -delta * Math.tan(turn / 2))));
    out[j] = { ...before, b: at };
    out[i] = { ...after, a: at };
  }
  out.forEach((s, i) => {
    const c = segs[i] as Seg;
    if (s.kind === "line" && c.kind === "line" && dot(sub(s.b, s.a), sub(c.b, c.a)) <= 0) throw new PathGeometryError(`${what}: a leg is too short for the width at its sharp corner, so its inside edge has no length. Lengthen the leg or draw a narrower path.`);
  });
  return out.flatMap((s, i) => { const cut = cuts.get(i); return cut ? [cut, s] : [s]; });
}

/** A path drawn at a width: both edges, met at each sharp corner, and for an open path a cap across each end. */
export function atWidth(segs: readonly Seg[], diameter: number, closed: boolean, what = "path"): Seg[] {
  if (!(diameter > 0)) throw new PathGeometryError(`${what}: drawing at a width needs the width.`);
  const [leftEdge, rightEdge] = [diameter / 2, -diameter / 2].map((d) => joinCorners(offsetSegs(segs, d, what), segs, d, closed, what)) as [Seg[], Seg[]];
  const out = [...leftEdge, ...rightEdge];
  if (!closed && segs.length > 0) {
    const firstL = leftEdge[0] as Seg;
    const firstR = rightEdge[0] as Seg;
    const lastL = leftEdge[leftEdge.length - 1] as Seg;
    const lastR = rightEdge[rightEdge.length - 1] as Seg;
    out.push({ kind: "line", a: startOf(firstL), b: startOf(firstR) }, { kind: "line", a: endOf(lastL), b: endOf(lastR) });
  }
  return out;
}

/** A path's total length. */
export function pathLength(points: readonly V2[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += len(sub(points[i] as V2, points[i - 1] as V2));
  return total;
}

export type Align = "start" | "center" | "end";

/**
 * Points along a polyline by arc length: `count` of them spread evenly from end to end, or one every `spacing` from the
 * `align` end (start, centred, or end). The caller gives one of count or spacing; the other is derived and returned.
 */
export function pointsAlong(path: readonly V2[], opts: { readonly count?: number; readonly spacing?: number; readonly align?: Align }, what = "array"): { readonly points: V2[]; readonly spacing: number; readonly leftover: number } {
  if (path.length < 2) throw new PathGeometryError(`${what}: a path needs at least two points.`);
  const total = pathLength(path);
  if (total < EPS) throw new PathGeometryError(`${what}: the path has no length.`);
  const { count, spacing } = opts;
  if ((count === undefined) === (spacing === undefined)) throw new PathGeometryError(`${what}: give either a count or a spacing, not both and not neither.`);
  const align = opts.align ?? "start";
  let n: number;
  let step: number;
  let first = 0;
  if (count !== undefined) {
    if (!Number.isInteger(count) || count < 1) throw new PathGeometryError(`${what}: the count must be a whole number of at least 1.`);
    n = count;
    step = n === 1 ? 0 : total / (n - 1);
    if (n === 1) first = align === "start" ? 0 : align === "end" ? total : total / 2;
  } else {
    if (!((spacing as number) > 0)) throw new PathGeometryError(`${what}: the spacing must be more than zero.`);
    step = spacing as number;
    n = Math.floor(total / step + 1e-9) + 1;
    const used = (n - 1) * step;
    first = align === "start" ? 0 : align === "end" ? total - used : (total - used) / 2;
  }
  const points: V2[] = [];
  for (let k = 0; k < n; k++) points.push(atLength(path, first + k * step));
  const leftover = count !== undefined ? 0 : total - (n - 1) * step;
  return { points, spacing: step, leftover };
}

function atLength(path: readonly V2[], s: number): V2 {
  let left = s;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1] as V2;
    const b = path[i] as V2;
    const l = len(sub(b, a));
    if (left <= l + 1e-9 || i === path.length - 1) {
      const t = l < EPS ? 0 : Math.min(1, Math.max(0, left / l));
      return add(a, scale(sub(b, a), t));
    }
    left -= l;
  }
  return path[path.length - 1] as V2;
}

/** The corners of a rectangle, counter-clockwise from its lower-left. */
export function rectCorners(at: V2, width: number, height: number): V2[] {
  return [at, { x: at.x + width, y: at.y }, { x: at.x + width, y: at.y + height }, { x: at.x, y: at.y + height }];
}

/** A closed polygon approximating a circle: `sides` corners on the circle of `radius` about `center`. */
export function circlePolygon(center: V2, radius: number, sides: number): V2[] {
  if (!(radius > 0)) throw new PathGeometryError("A dot needs a diameter more than zero.");
  if (!Number.isInteger(sides) || sides < 8) throw new PathGeometryError("A round dot needs at least 8 sides.");
  return Array.from({ length: sides }, (_, k) => ({ x: center.x + radius * Math.cos((2 * Math.PI * k) / sides), y: center.y + radius * Math.sin((2 * Math.PI * k) / sides) }));
}

/** Two tails at `corner` (index into a counter-clockwise rectangle): two straight lines into the core. */
export function cornerTails(corners: readonly V2[], corner: number, angleDeg: number, extension: number, separation: number, what = "corner tails"): Seg[] {
  if (!(angleDeg > 0 && angleDeg < 180)) throw new PathGeometryError(`${what}: the turn's angle must be more than 0° and less than 180°.`);
  if (!(extension > 0)) throw new PathGeometryError(`${what}: the tail length must be more than zero.`);
  const n = corners.length;
  const c = corners[corner % n] as V2;
  const prev = corners[(corner - 1 + n) % n] as V2;
  const next = corners[(corner + 1) % n] as V2;
  // The loop runs counter-clockwise: it arrives at the corner along (c - prev) and leaves along (next - c).
  const arriving = unit(sub(c, prev), what);
  const leaving = unit(sub(next, c), what);
  const tailA = rotate(arriving, angleDeg);
  const tailB = rotate(scale(leaving, -1), -angleDeg);
  const shift = scale(leftOf(tailA), separation);
  return [
    { kind: "line", a: c, b: add(c, scale(tailA, extension)) },
    { kind: "line", a: add(c, shift), b: add(add(c, shift), scale(tailB, extension)) },
  ];
}

export { reverseSeg };
