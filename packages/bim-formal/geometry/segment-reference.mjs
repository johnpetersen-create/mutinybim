import { add, compare, div, mul, parseRat, rat, sign, sub, text, zero } from "./rational.mjs";

const one = rat(1n);

function point(coordinates) {
  if (!Array.isArray(coordinates) || coordinates.length !== 2) {
    throw new TypeError("Use two coordinates for each point.");
  }
  return coordinates.map(parseRat);
}

function vector(a, b) {
  return [sub(b[0], a[0]), sub(b[1], a[1])];
}

function cross(a, b) {
  return sub(mul(a[0], b[1]), mul(a[1], b[0]));
}

/** Negative means right, positive means left of a→b, zero means collinear or a=b. */
export function orientation(a, b, c) {
  const origin = point(a);
  return sign(cross(vector(origin, point(b)), vector(origin, point(c))));
}

const order = (a, b) => compare(a[0], b[0]) || compare(a[1], b[1]);
const sorted = (a, b) => order(a, b) <= 0 ? [a, b] : [b, a];
const unitInterval = (q) => compare(zero, q) <= 0 && compare(q, one) <= 0;

function onSegment(p, a, b) {
  if (sign(cross(vector(a, b), vector(a, p))) !== 0) return false;
  const [lo, hi] = sorted(a, b);
  return order(lo, p) <= 0 && order(p, hi) <= 0;
}

/**
 * Intersection of two closed 2D segments in a common coordinate system.
 * A zero-length segment denotes a point. Contact at an endpoint is a touch.
 * Positions are canonical reduced rational strings, with overlaps in lexicographic order.
 */
export function segmentIntersection(a0, a1, b0, b1) {
  const [a, b, c, d] = [a0, a1, b0, b1].map(point);
  if (order(a, b) === 0) return onSegment(a, c, d) ? { kind: "touch", at: a.map(text) } : { kind: "disjoint" };
  if (order(c, d) === 0) return onSegment(c, a, b) ? { kind: "touch", at: c.map(text) } : { kind: "disjoint" };

  const r = vector(a, b), s = vector(c, d), w = vector(a, c);
  const det = cross(r, s);
  if (sign(det) === 0) {
    if (sign(cross(r, w)) !== 0) return { kind: "disjoint" };
    const [aLo, aHi] = sorted(a, b);
    const [cLo, cHi] = sorted(c, d);
    const lo = order(aLo, cLo) >= 0 ? aLo : cLo;
    const hi = order(aHi, cHi) <= 0 ? aHi : cHi;
    const relative = order(lo, hi);
    if (relative > 0) return { kind: "disjoint" };
    if (relative === 0) return { kind: "touch", at: lo.map(text) };
    return { kind: "overlap", from: lo.map(text), to: hi.map(text) };
  }

  const t = div(cross(w, s), det);
  const u = div(cross(w, r), det);
  if (!unitInterval(t) || !unitInterval(u)) return { kind: "disjoint" };
  const at = a.map((coord, axis) => text(add(coord, mul(t, r[axis]))));
  const endpoint = sign(t) === 0 || compare(t, one) === 0 || sign(u) === 0 || compare(u, one) === 0;
  return { kind: endpoint ? "touch" : "cross", at };
}