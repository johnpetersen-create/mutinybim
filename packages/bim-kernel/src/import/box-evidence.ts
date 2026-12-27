import type { ImportGeometry, ImportPoint } from "./types";

// As in field-evidence, allow only the noise of transforming between frames (mm).
const EPS_MM = 1e-6;

// A corner is numbered x + 2y + 4z, each coordinate 0 at the near limit and 1 at the far limit.
// The six outward loops. A diagonal between two of these corners isn't an edge of the solid.
const SIDES = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [1, 3, 7, 5], [3, 2, 6, 7], [2, 0, 4, 6]];

/** The entry at an index already in range. Every triangle of a mesh reads several, so this checks only that it is there. */
function nth<T>(list: readonly T[], index: number): T {
  const value = list[index];
  if (value === undefined) throw new RangeError(`Missing box evidence at index ${index}.`);
  return value;
}

/** A cyclic rotation of one complete outward side. */
function wholeSide(loop: readonly number[]): boolean {
  const [first] = loop;
  if (first === undefined) return false;
  return SIDES.some((corners) => {
    const start = corners.indexOf(first);
    return start !== -1 && loop.every((v, j) => v === corners[(start + j) % 4]);
  });
}

/**
 * Compare all of one uncut solid with the upright box the part would actually store. A volume,
 * eight extrema, or an outer-bound outline alone cannot prove the faces between them.
 */
export function matchesPartBox(geometry: ImportGeometry, origin: ImportPoint, rotationDeg: number, size: ImportPoint): boolean {
  const evidence = geometry.boxEvidence;
  if (!evidence || evidence === "circle") return false;
  const angle = rotationDeg * Math.PI / 180;
  const c = Math.cos(angle), s = Math.sin(angle);
  function corner(p: ImportPoint): number {
    const x = p.x - origin.x, y = p.y - origin.y;
    const dx = c * x + s * y, dy = c * y - s * x, dz = p.z - origin.z;
    if (!(Math.abs(Math.abs(dx) - size.x / 2) <= EPS_MM && Math.abs(Math.abs(dy) - size.y / 2) <= EPS_MM
      && (Math.abs(dz) <= EPS_MM || Math.abs(dz - size.z) <= EPS_MM))) return -1;
    return (dx > 0 ? 1 : 0) + (dy > 0 ? 2 : 0) + (dz > size.z / 2 ? 4 : 0);
  }

  if (evidence === "extrusion") {
    const [solid] = geometry.extrusions;
    if (geometry.unread || geometry.extrusions.length !== 1 || !solid || solid.outerBound || solid.circle || solid.holes || solid.topCuts) return false;
    const { base, along } = solid;
    if (base.length !== 4 && base.length !== 5) return false;
    const near = base.map(corner);
    if (near.length === 5 && near.pop() !== near[0]) return false;
    if (!wholeSide(near) && !wholeSide([...near].reverse())) return false;
    // A translation of a whole face to the other four corners must be normal to it.
    const far = base.map((p) => corner({ x: p.x + along.x, y: p.y + along.y, z: p.z + along.z }));
    return !far.includes(-1) && new Set([...near, ...far]).size === 8;
  }

  // A side may have any number of triangles. Require outward faces on the
  // six boundary planes, paired half-edges and exactly one cover of each side.
  // A "closed" flag and a correct signed volume can both hide a missing face.
  if (geometry.extrusions.length || evidence.faces.length < 6) return false;
  const edges = new Map<string, Set<string>>();
  const area = [0, 0, 0, 0, 0, 0];
  const unit = (v: number, span: number) =>
    Math.abs(v) <= EPS_MM ? 0 : Math.abs(v - span) <= EPS_MM ? 1 : v / span;
  for (const face of evidence.faces) {
    if (face.length !== 3 && face.length !== 4) return false;
    const points = face.map((p) => {
      const x = p.x - origin.x, y = p.y - origin.y;
      return [unit(c * x + s * y + size.x / 2, size.x), unit(c * y - s * x + size.y / 2, size.y), unit(p.z - origin.z, size.z)];
    });
    if (points.some((p) => p.some((v) => !(v >= 0 && v <= 1)))) return false;
    const first = nth(points, 0);
    const axis = first.findIndex((v, i) => (v === 0 || v === 1) && points.every((p) => p[i] === v));
    if (axis < 0) return false;
    const side = nth(first, axis);
    const u = (axis + 1) % 3, v = (axis + 2) % 3;
    const ou = nth(first, u), ov = nth(first, v);
    const second = nth(points, 1);
    let au = nth(second, u) - ou, av = nth(second, v) - ov;
    for (let j = 2; j < points.length; j++) {
      const b = nth(points, j);
      const bu = nth(b, u) - ou, bv = nth(b, v) - ov;
      const twice = au * bv - av * bu;
      au = bu;
      av = bv;
      const outward = side ? twice : -twice;
      if (outward <= 0) return false;
      const index = axis * 2 + side;
      area[index] = nth(area, index) + outward / 2;
    }
    const keys = points.map((p) => p.join(","));
    for (const [i, from] of keys.entries()) {
      const to = nth(keys, (i + 1) % keys.length);
      const neighbours = edges.get(from) ?? new Set<string>();
      if (neighbours.has(to)) return false;
      neighbours.add(to);
      edges.set(from, neighbours);
    }
  }
  for (const [from, targets] of edges) for (const to of targets) if (!edges.get(to)?.has(from)) return false;
  return area.every((a) => Math.abs(a - 1) <= 1e-9);
}

/** A box a part can store: the middle of its bottom, its turn about the vertical and its size along that turn. */
export interface EvidenceBox {
  readonly origin: ImportPoint;
  readonly rotationDeg: number;
  readonly size: ImportPoint;
}

/**
 * The box to check the evidence against when the product's own placement can't seat it (tilted, upside down, or
 * with the box turned inside it): the turn read from a level edge of the evidence itself, the middle of the bottom and
 * the size from its corners along that turn. Of the four turns a box allows (its sides are a quarter turn apart),
 * the one nearest `hintDeg` (the file's own turn, where it has one), so copies placed alike come in alike.
 * "tilted": one extrusion whose three edges are square to each other, but not level and plumb. Null: no turn to read.
 * Nothing here proves the shape: the caller still checks every face with `matchesPartBox`.
 */
export function boxFromEvidence(geometry: ImportGeometry, hintDeg = 0): EvidenceBox | "tilted" | null {
  const evidence = geometry.boxEvidence;
  if (!evidence || evidence === "circle") return null;
  let corners: readonly ImportPoint[];
  let level: ImportPoint | undefined;
  const plan = (v: ImportPoint) => Math.hypot(v.x, v.y);
  const longest = (edges: readonly ImportPoint[]) => edges.reduce<ImportPoint | undefined>((best, e) => (!best || plan(e) > plan(best) ? e : best), undefined);
  if (evidence === "extrusion") {
    const [solid] = geometry.extrusions;
    if (geometry.unread || geometry.extrusions.length !== 1 || !solid || (solid.base.length !== 4 && solid.base.length !== 5)) return null;
    const a = nth(solid.base, 0), b = nth(solid.base, 1), c = nth(solid.base, 2);
    const edges = [sub(b, a), sub(c, b), solid.along];
    // Bound the shorter edge’s projection on the longer in the same millimetres as the final face check.
    const square = edges.every((e, i) => edges.every((f, j) => j <= i || Math.abs(dot(e, f)) <= EPS_MM * Math.max(len(e), len(f))));
    if (!square || edges.some((e) => len(e) <= EPS_MM)) return null;
    const flat = edges.filter((e) => Math.abs(e.z) <= EPS_MM);
    if (flat.length !== 2 || !edges.some((e) => plan(e) <= EPS_MM)) {
      // Unlike a proposed upright box, this diagnostic never reaches matchesPartBox. A single square corner
      // is also possible on a trapezoid, so prove the opposite edge and the closing point here.
      const d = nth(solid.base, 3), closing = solid.base[4];
      if (solid.outerBound || solid.circle || solid.holes || solid.topCuts || len(sub(sub(d, a), sub(c, b))) > EPS_MM
        || (closing && len(sub(closing, a)) > EPS_MM)) return null;
      return "tilted";
    }
    level = longest(flat);
    corners = solid.base.flatMap((p) => [p, { x: p.x + solid.along.x, y: p.y + solid.along.y, z: p.z + solid.along.z }]);
  } else {
    if (geometry.extrusions.length) return null;
    corners = evidence.faces.flat();
    // A level edge of a side (a face that isn't level): a top or bottom split into triangles has level diagonals too.
    const sides = evidence.faces.filter((face) => Math.max(...face.map((p) => p.z)) - Math.min(...face.map((p) => p.z)) > EPS_MM);
    level = longest(sides.flatMap((face) => face.map((p, i) => sub(nth(face, (i + 1) % face.length), p)).filter((e) => Math.abs(e.z) <= EPS_MM)));
  }
  if (!level || plan(level) <= EPS_MM) return null;
  // The level edge's turn within a quarter (so the edge's direction doesn't matter), moved by quarter turns to the one
  // nearest the hint. Rounded to a billionth of a quarter first, so float noise can't choose between two turns equally
  // near (an edge exactly 45 degrees off the hint): a tie always takes the turn after the hint, counter-clockwise.
  const edgeDeg = ((((Math.atan2(level.y, level.x) * 180) / Math.PI) % 90) + 90) % 90;
  const quarters = Math.floor(Math.round(((hintDeg - edgeDeg) / 90) * 1e9) / 1e9 + 0.5);
  const rotationDeg = (((edgeDeg + quarters * 90) % 360) + 360) % 360;
  const angle = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const min = { x: Infinity, y: Infinity, z: Infinity }, max = { x: -Infinity, y: -Infinity, z: -Infinity };
  // Rotate local offsets so survey coordinates do not swamp a thin section.
  const anchor = nth(corners, 0);
  for (const point of corners) {
    const p = sub(point, anchor);
    const u = cos * p.x + sin * p.y, v = cos * p.y - sin * p.x;
    min.x = Math.min(min.x, u); max.x = Math.max(max.x, u);
    min.y = Math.min(min.y, v); max.y = Math.max(max.y, v);
    min.z = Math.min(min.z, p.z); max.z = Math.max(max.z, p.z);
  }
  if (![min.x, min.y, min.z, max.x, max.y, max.z].every(Number.isFinite)) return null;
  const u = (min.x + max.x) / 2, v = (min.y + max.y) / 2;
  return { origin: { x: anchor.x + (cos * u - sin * v), y: anchor.y + (sin * u + cos * v), z: anchor.z + min.z }, rotationDeg, size: { x: max.x - min.x, y: max.y - min.y, z: max.z - min.z } };
}

const sub = (a: ImportPoint, b: ImportPoint): ImportPoint => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: ImportPoint, b: ImportPoint): number => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a: ImportPoint): number => Math.hypot(a.x, a.y, a.z);
