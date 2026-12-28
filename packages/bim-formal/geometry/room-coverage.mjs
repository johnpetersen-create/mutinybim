import { abs, add, compare, div, mul, parseRat, rat, sign, sub, text, zero } from "./rational.mjs";

const MAX_EDGES = 128;
const MAX_ROOMS = 16;
const MAX_CELLS = 8192;
const TWO = rat(2n);

const minus = (a, b) => ({ x: sub(a.x, b.x), y: sub(a.y, b.y) });
const plus = (a, b) => ({ x: add(a.x, b.x), y: add(a.y, b.y) });
const scale = (point, factor) => ({ x: mul(point.x, factor), y: mul(point.y, factor) });
const cross = (a, b) => sub(mul(a.x, b.y), mul(a.y, b.x));
const dot = (a, b) => add(mul(a.x, b.x), mul(a.y, b.y));
const orientation = (a, b, point) => cross(minus(b, a), minus(point, a));
const min = (a, b) => compare(a, b) <= 0 ? a : b;
const max = (a, b) => compare(a, b) >= 0 ? a : b;
const edges = (ring) => ring.map((point, index) => [point, ring[(index + 1) % ring.length]]);

class UnsupportedGeometry extends Error {}
const requireGeometry = (condition, message) => { if (!condition) throw new UnsupportedGeometry(message); };
const object = (input) => typeof input === "object" && input !== null && !Array.isArray(input);

export function point(values) {
  requireGeometry(Array.isArray(values) && values.length === 2, "Each vertex must have exactly two coordinates.");
  try {
    return { x: parseRat(values[0]), y: parseRat(values[1]) };
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) throw new UnsupportedGeometry(error.message);
    throw error;
  }
}

/** Matches the determinant edge sum in Polygon.lean. Closing edge is included exactly once. */
export function signedDoubleArea(ring) {
  return edges(ring).reduce((sum, [a, b]) => add(sum, cross(a, b)), zero);
}

const area = (ring) => div(abs(signedDoubleArea(ring)), TWO);
const inRange = (v, a, b) => compare(min(a, b), v) <= 0 && compare(v, max(a, b)) <= 0;

function onSegment(p, a, b) {
  return sign(orientation(a, b, p)) === 0 && inRange(p.x, a.x, b.x) && inRange(p.y, a.y, b.y);
}

function intersects([a, b], [c, d]) {
  const x = sign(orientation(a, b, c)), y = sign(orientation(a, b, d));
  const z = sign(orientation(c, d, a)), w = sign(orientation(c, d, b));
  return (x * y < 0 && z * w < 0) || (x === 0 && onSegment(c, a, b))
    || (y === 0 && onSegment(d, a, b)) || (z === 0 && onSegment(a, c, d))
    || (w === 0 && onSegment(b, c, d));
}

function position(p, ring) {
  let winding = 0;
  for (const [a, b] of edges(ring)) {
    if (onSegment(p, a, b)) return "boundary";
    const low = compare(a.y, p.y), high = compare(b.y, p.y);
    const side = sign(orientation(a, b, p));
    if (low <= 0 && high > 0 && side > 0) winding++;
    else if (high <= 0 && low > 0 && side < 0) winding--;
  }
  return winding ? "inside" : "outside";
}

function checkedRing(raw, label, budget) {
  requireGeometry(Array.isArray(raw) && raw.length >= 3, label + " needs at least three vertices.");
  budget.edges += raw.length;
  requireGeometry(budget.edges <= MAX_EDGES, "The reference accepts at most " + MAX_EDGES + " total edges.");
  const h = raw.map(point);
  requireGeometry(new Set(h.map(({ x, y }) => text(x) + "," + text(y))).size === h.length,
    label + " repeats a vertex. Do not copy the first vertex to the end.");
  for (let i = 0; i < h.length; i++) {
    const a = h[i], b = h[(i + 1) % h.length], c = h[(i + 2) % h.length];
    requireGeometry(sign(orientation(a, b, c)) !== 0 || sign(dot(minus(b, a), minus(c, b))) > 0,
      label + " doubles back on an edge.");
  }
  const segments = edges(h);
  for (let i = 0; i < segments.length; i++) {
    for (let j = i + 2; j < segments.length; j++) {
      if (i === 0 && j === segments.length - 1) continue;
      requireGeometry(!intersects(segments[i], segments[j]), label + " crosses or touches itself.");
    }
  }
  requireGeometry(sign(signedDoubleArea(h)) !== 0, label + " has zero area.");
  return h;
}

const ringsIntersect = (a, b) => edges(a).some((side) => edges(b).some((other) => intersects(side, other)));

function checkedShape(raw, label, budget, room = false) {
  requireGeometry(object(raw), label + " must give an outer ring.");
  const accepted = room ? ["id", "outer", "holes"] : ["outer", "holes"];
  requireGeometry(Object.keys(raw).every((key) => accepted.includes(key)), label + " must supply plan rings only.");
  const outer = checkedRing(raw.outer, label, budget);
  const rawHoles = raw.holes === undefined ? [] : raw.holes;
  requireGeometry(Array.isArray(rawHoles) && rawHoles.length <= MAX_EDGES / 3, label + " holes must be a list of rings within the edge limit.");
  const holes = rawHoles.map((ring, i) => checkedRing(ring, label + " hole " + (i + 1), budget));
  for (const [i, hole] of holes.entries()) {
    requireGeometry(position(hole[0], outer) === "inside" && !ringsIntersect(hole, outer),
      label + " has a hole outside or touching its boundary.");
    for (const other of holes.slice(0, i)) {
      requireGeometry(position(hole[0], other) === "outside" && position(other[0], hole) === "outside" && !ringsIntersect(hole, other),
        label + " has holes that overlap, touch, or nest.");
    }
  }
  return { outer, holes };
}

/** Split a positive convex cell on an infinite supporting line, retaining both halves. */
function split(cell, [a, b]) {
  const distances = cell.map((p) => orientation(a, b, p));
  if (!distances.some((d) => sign(d) > 0) || !distances.some((d) => sign(d) < 0)) return [cell];
  const positive = [], negative = [];
  for (const [index, p] of cell.entries()) {
    const next = (index + 1) % cell.length;
    const dp = distances[index], dq = distances[next];
    const side = sign(dp);
    if (side >= 0) positive.push(p);
    if (side <= 0) negative.push(p);
    if (side * sign(dq) < 0) {
      const t = div(dp, sub(dp, dq));
      const cut = plus(p, scale(minus(cell[next], p), t));
      positive.push(cut);
      negative.push(cut);
    }
  }
  return [positive, negative];
}

function inside(p, { outer, holes }) {
  const found = [outer, ...holes].map((r) => position(p, r));
  if (found.includes("boundary")) throw new Error("An arrangement sample lay on a supporting boundary.");
  return found[0] === "inside" && found.slice(1).every((state) => state === "outside");
}

function boundingCell(vertices) {
  const [first, ...rest] = vertices;
  const { left, right, bottom, top } = rest.reduce((current, p) => ({
    left: min(current.left, p.x), right: max(current.right, p.x),
    bottom: min(current.bottom, p.y), top: max(current.top, p.y),
  }), { left: first.x, right: first.x, bottom: first.y, top: first.y });
  return [{ x: left, y: bottom }, { x: right, y: bottom }, { x: right, y: top }, { x: left, y: top }];
}

const exposed = (amount) => ({ value: text(amount), unit: "mm2" });

/** A reference for explicit plan outlines only. There is no implicit model extent, level, or tolerance. */
export function roomCoverage(input) {
  try {
    requireGeometry(object(input) && input.unit === "mm", "Give plan coordinates with unit mm.");
    const budget = { edges: 0 };
    const slab = checkedShape(input.slab, "Slab", budget);
    requireGeometry(Array.isArray(input.rooms) && input.rooms.length <= MAX_ROOMS,
      "Give a list of up to " + MAX_ROOMS + " rooms.");
    const roomIds = new Set();
    const rooms = input.rooms.map((room, i) => {
      requireGeometry(object(room) && typeof room.id === "string" && room.id.length <= 100 && room.id.trim().length > 0,
        "Room " + (i + 1) + " needs a nonempty ID of at most 100 characters.");
      requireGeometry(!roomIds.has(room.id), "Room IDs must be unique.");
      roomIds.add(room.id);
      return checkedShape(room, "Room " + (i + 1), budget, true);
    });

    let cells = [boundingCell(slab.outer)];
    for (const shape of [slab, ...rooms]) {
      for (const ring of [shape.outer, ...shape.holes]) {
        for (const line of edges(ring)) {
          cells = cells.flatMap((cell) => split(cell, line));
          requireGeometry(cells.length <= MAX_CELLS, "The exact partition exceeded " + MAX_CELLS + " cells.");
        }
      }
    }

    let floor = zero, covered = zero, unclaimed = zero, overlap = zero;
    for (const cell of cells) {
      const centre = scale(cell.reduce(plus, { x: zero, y: zero }), rat(1n, BigInt(cell.length)));
      if (!inside(centre, slab)) continue;
      const weight = area(cell);
      if (sign(weight) <= 0) throw new Error("The arrangement produced a cell without positive area.");
      floor = add(floor, weight);
      const count = rooms.reduce((total, room) => total + Number(inside(centre, room)), 0);
      if (count === 0) unclaimed = add(unclaimed, weight);
      else {
        covered = add(covered, weight);
        if (count > 1) overlap = add(overlap, weight);
      }
    }
    const originalFloor = slab.holes.reduce((total, hole) => sub(total, area(hole)), area(slab.outer));
    if (compare(floor, originalFloor) !== 0 || compare(add(unclaimed, covered), floor) !== 0
      || compare(overlap, covered) > 0) throw new Error("The exact area totals do not reconcile.");
    return { status: "checked", scope: "supplied_rooms_only",
      floorArea: exposed(floor), coveredArea: exposed(covered), unclaimedArea: exposed(unclaimed),
      overlapArea: exposed(overlap), cells: cells.length, edges: budget.edges };
  } catch (error) {
    if (error instanceof UnsupportedGeometry) {
      return { status: "not_checked", reason: error.message };
    }
    throw error;
  }
}
