import type { ExtrudeOp, LoftOp, Mat4Tuple, RevolveOp, SolidProgram, SolidStep, Vec3Tuple } from "@permitzip/bim-geometry";
import { areaRingsProblem } from "../placement/area-holes";
import { areaConvexPieces, isConvexRing, type PlanPoint } from "../placement/area-pieces";
import { inFrame } from "./resolve-common";
import { apply, rotation } from "./resolve-2";

/**
 * A part's solid as convex cells that cover its material and nothing else,
 * worked out without the solid engine: what clash reads for a part with a
 * hole, a notch, a bend or a turned shape. The script sandbox, the server and
 * the browser then measure one shape, whether or not the engine is loaded.
 *
 * Each feature that adds material gives convex blocks: an extrusion one per
 * convex piece of its outline, a loft one per piece and span, a revolve one wedge per
 * segment the engine draws. A convex tool is taken out of a convex block
 * exactly: for each face of the tool in turn, what lies outside that face is
 * one convex cell, and the rest goes on to the next face.
 *
 * Null when a feature can't be split exactly (an imported body, a loft with
 * twisted sides, an intersection) or the part needs more than MAX_CELLS.
 * Never a partial answer: leaving out a feature would hide a clash.
 */

/** A convex solid: its corners and flat faces (corner indices in order round each face), mm. */
export interface ConvexCell {
  readonly points: readonly Vec3Tuple[];
  readonly faces: readonly (readonly number[])[];
}

/** One convex block of added material and what the cuts leave of it. */
export interface CutBlock {
  /** Before any cut. */
  readonly whole: ConvexCell;
  /** `[whole]` when no cut reaches it, none when the cuts take all of it. */
  readonly cells: readonly ConvexCell[];
}

const add = (a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3Tuple, k: number): Vec3Tuple => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec3Tuple, b: Vec3Tuple): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3Tuple): number => Math.hypot(a[0], a[1], a[2]);

/** Every pair a clash measures pays for each cell. A part past this is left to the solid engine. */
export const MAX_CELLS = 1024;
/** Corners this close to a cutting plane are on it (mm). */
const ON_PLANE_MM = 1e-6;
/** A loft's side is flat when its corners are within this of one plane: sketch coordinates are kept to 0.001 mm. */
const FLAT_MM = 0.002;

/** The item at an index this file worked out: a miss is a mistake here, not in the part. */
function nth<T>(items: { readonly [index: number]: T }, i: number): T {
  const item = items[i];
  if (item === undefined) throw new Error(`convex cells: nothing at ${i}`);
  return item;
}

/** The corners of a face, in order. */
const cornersOf = (points: readonly Vec3Tuple[], face: readonly number[]): readonly Vec3Tuple[] => face.map((i) => nth(points, i));

interface Plane {
  readonly normal: Vec3Tuple;
  readonly at: number;
}

/** The outward plane of a face, or null for one with no area. */
function facePlane(cell: ConvexCell, face: readonly number[], middle: Vec3Tuple): Plane | null {
  let n: Vec3Tuple = [0, 0, 0];
  const corners = cornersOf(cell.points, face);
  const first = nth(corners, 0);
  // Newell's sum about one corner: no single sliver triangle sets the direction.
  for (let i = 1; i + 1 < corners.length; i++) n = add(n, cross(sub(nth(corners, i), first), sub(nth(corners, i + 1), first)));
  const size = len(n);
  if (!(size > 1e-9)) return null;
  const normal = scale(n, 1 / size);
  const at = dot(normal, first);
  return dot(normal, middle) > at ? { normal: scale(normal, -1), at: -at } : { normal, at };
}

function middleOf(points: readonly Vec3Tuple[]): Vec3Tuple {
  let sum: Vec3Tuple = [0, 0, 0];
  for (const p of points) sum = add(sum, p);
  return scale(sum, 1 / Math.max(points.length, 1));
}

/** The faces of a convex cell as outward planes, those of one flat side once. */
function planesOf(cell: ConvexCell): Plane[] {
  const middle = middleOf(cell.points);
  const out: Plane[] = [];
  for (const face of cell.faces) {
    const plane = facePlane(cell, face, middle);
    if (plane && !out.some((p) => Math.abs(p.at - plane.at) < ON_PLANE_MM && dot(p.normal, plane.normal) > 1 - 1e-12)) out.push(plane);
  }
  return out;
}

/** Faces far apart round the tool first: the first cells are then broad, not slivers fanned from one edge. */
function spread<T>(items: readonly T[]): T[] {
  const out: T[] = [];
  const taken = new Set<number>();
  for (let step = items.length; step >= 1; step = step === 1 ? 0 : Math.ceil(step / 2)) {
    for (let i = 0; i < items.length; i += step) {
      if (taken.has(i)) continue;
      taken.add(i);
      out.push(nth(items, i));
    }
  }
  return out;
}

/** The two parts of a convex cell either side of a plane; null for a side with none of it. */
function split(cell: ConvexCell, plane: Plane): { readonly outside: ConvexCell | null; readonly inside: ConvexCell | null } {
  const depth = cell.points.map((p) => dot(plane.normal, p) - plane.at);
  const beyond = depth.some((d) => d > ON_PLANE_MM);
  const within = depth.some((d) => d < -ON_PLANE_MM);
  if (!beyond) return { outside: null, inside: cell };
  if (!within) return { outside: cell, inside: null };
  // Edges two faces share are cut once, so both sides and both faces keep the same corner.
  const cuts = new Map<string, Vec3Tuple>();
  const cutAt = (i: number, j: number): Vec3Tuple => {
    const [a, b] = i < j ? [i, j] : [j, i];
    const key = `${a},${b}`;
    let p = cuts.get(key);
    if (!p) {
      const t = nth(depth, a) / (nth(depth, a) - nth(depth, b));
      const from = nth(cell.points, a);
      p = add(from, scale(sub(nth(cell.points, b), from), t));
      cuts.set(key, p);
    }
    return p;
  };
  const side = (sign: 1 | -1): ConvexCell | null => {
    const points: Vec3Tuple[] = [];
    const index = new Map<Vec3Tuple, number>();
    const put = (p: Vec3Tuple): number => {
      let i = index.get(p);
      if (i === undefined) {
        i = points.length;
        points.push(p);
        index.set(p, i);
      }
      return i;
    };
    const faces: number[][] = [];
    const rim = new Set<number>();
    for (const face of cell.faces) {
      const kept: number[] = [];
      for (let k = 0; k < face.length; k++) {
        const i = nth(face, k), j = nth(face, (k + 1) % face.length);
        const a = nth(depth, i) * sign, b = nth(depth, j) * sign;
        if (a >= -ON_PLANE_MM) {
          const at = put(nth(cell.points, i));
          kept.push(at);
          if (a <= ON_PLANE_MM) rim.add(at);
        }
        if ((a > ON_PLANE_MM && b < -ON_PLANE_MM) || (a < -ON_PLANE_MM && b > ON_PLANE_MM)) {
          const at = put(cutAt(i, j));
          kept.push(at);
          rim.add(at);
        }
      }
      // A face lying in the plane comes back as the cap.
      if (kept.length >= 3 && kept.some((i) => !rim.has(i))) faces.push(kept);
    }
    if (rim.size < 3 || faces.length < 3) return null;
    faces.push(ringOrder([...rim], points, plane.normal));
    return { points, faces };
  };
  return { outside: side(1), inside: side(-1) };
}

/** Corners of a flat convex face in order round it. */
function ringOrder(ids: readonly number[], points: readonly Vec3Tuple[], normal: Vec3Tuple): number[] {
  const middle = middleOf(cornersOf(points, ids));
  const u = cross(normal, Math.abs(normal[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]);
  const v = cross(normal, u);
  return ids.map((i) => {
    const d = sub(nth(points, i), middle);
    return { i, turn: Math.atan2(dot(d, v), dot(d, u)) };
  }).sort((a, b) => a.turn - b.turn).map(({ i }) => i);
}

interface Box {
  readonly min: Vec3Tuple;
  readonly max: Vec3Tuple;
}

function boxOf(cell: ConvexCell): Box {
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const p of cell.points) {
    for (const k of [0, 1, 2] as const) {
      min[k] = Math.min(min[k], p[k]);
      max[k] = Math.max(max[k], p[k]);
    }
  }
  return { min, max };
}

const boxesOverlap = (a: Box, b: Box): boolean => ([0, 1, 2] as const).every((k) => a.min[k] < b.max[k] && b.min[k] < a.max[k]);

interface Tool {
  readonly planes: readonly Plane[];
  readonly box: Box;
}

const toolOf = (cell: ConvexCell): Tool => ({ planes: spread(planesOf(cell)), box: boxOf(cell) });

/** What a convex tool leaves of a convex cell. */
function subtract(cell: ConvexCell, tool: Tool): readonly ConvexCell[] {
  if (!boxesOverlap(boxOf(cell), tool.box)) return [cell];
  const out: ConvexCell[] = [];
  let rest: ConvexCell = cell;
  for (const plane of tool.planes) {
    const { outside, inside } = split(rest, plane);
    // Clear of this face entirely: the tool never reached the cell, so leave it in one piece.
    if (!inside) return [cell];
    if (outside) out.push(outside);
    rest = inside;
  }
  return out;
}

/** The solid between two rings of matched corners, or null when it isn't convex with flat sides. */
function spanCell(r0: readonly Vec3Tuple[], r1: readonly Vec3Tuple[]): ConvexCell | null {
  const points: Vec3Tuple[] = [];
  // A turned profile that touches its axis has corners the two rings share.
  const put = (p: Vec3Tuple): number => {
    const known = points.findIndex((q) => len(sub(p, q)) < ON_PLANE_MM);
    return known >= 0 ? known : points.push(p) - 1;
  };
  const a = r0.map(put), b = r1.map(put);
  const faces: number[][] = [];
  const face = (ids: readonly number[]) => {
    const once = ids.filter((id, i) => id !== ids[(i + 1) % ids.length]);
    if (new Set(once).size >= 3) faces.push(once);
  };
  face(a);
  face(b);
  for (let i = 0; i < a.length; i++) {
    const j = (i + 1) % a.length;
    face([nth(a, i), nth(a, j), nth(b, j), nth(b, i)]);
  }
  const cell = { points, faces };
  const middle = middleOf(points);
  let thick = false;
  for (const f of faces) {
    const plane = facePlane(cell, f, middle);
    if (!plane) continue;
    // Flat: the face's own corners are on its plane. Convex: nothing is beyond it.
    if (cornersOf(points, f).some((p) => Math.abs(dot(plane.normal, p) - plane.at) > FLAT_MM)) return null;
    for (const p of points) {
      const d = dot(plane.normal, p) - plane.at;
      if (d > FLAT_MM) return null;
      if (d < -ON_PLANE_MM) thick = true;
    }
  }
  return thick && faces.length >= 4 ? cell : null;
}

/** The outer ring of a profile and its holes. Sketch order doesn't say which is which: the leftmost corner is on the outer one. */
function profileRings(loops: readonly (readonly (readonly [number, number])[])[]): { readonly outline: PlanPoint[]; readonly holes: PlanPoint[][] } | null {
  const rings = loops.map((loop) => loop.map(([x, y]) => ({ x, y })));
  let outer = 0, left = Infinity;
  rings.forEach((ring, i) => {
    for (const p of ring) if (p.x < left) { left = p.x; outer = i; }
  });
  const outline = rings[outer];
  if (!outline) return null;
  const holes = rings.filter((_, i) => i !== outer);
  return areaRingsProblem(outline, holes) ? null : { outline, holes };
}

const convexRings = (outline: readonly PlanPoint[], holes: readonly PlanPoint[][] = []): readonly (readonly PlanPoint[])[] =>
  !holes.length && isConvexRing(outline) ? [outline] : areaConvexPieces(outline, holes);

type Station = (p: PlanPoint) => Vec3Tuple;

/** Where an extrusion's or a revolve's profile stands along its travel: the solid is one span between each two. */
function stationsOf(op: ExtrudeOp | RevolveOp, circularSegments: number, outline: readonly PlanPoint[]): Station[] | null {
  if (op.kind === "extrude") return op.end > op.start ? [op.start, op.end].map((h): Station => (p) => inFrame(op.frame, p.x, p.y, h)) : null;
  const sweep = op.endDeg - op.startDeg;
  const [au, av] = op.axisPoint, [du, dv] = op.axisDirection;
  const size = Math.hypot(du, dv);
  if (!(sweep > 0) || sweep > 360 + 1e-6 || !(size > 1e-6)) return null;
  // The engine refuses a profile on both sides of its axis.
  const off = outline.map((p) => ((p.y - av) * du - (p.x - au) * dv) / size);
  if (Math.min(...off) < -1e-6 && Math.max(...off) > 1e-6) return null;
  const center = inFrame(op.frame, au, av, 0);
  const axis = scale(sub(inFrame(op.frame, au + du, av + dv, 0), center), 1 / size);
  // The same divisions the engine draws this arc with (`revolve` in bim-geometry's manifold-engine.ts).
  const n = Math.max(3, Math.round((circularSegments * sweep) / 360));
  return Array.from({ length: n + 1 }, (_, i): Station => {
    const turn = rotation(axis, op.startDeg + (sweep * i) / n, center);
    return (p) => apply(turn, inFrame(op.frame, p.x, p.y, 0));
  });
}

/** Whether the engine joins these two rings corner to corner in the order given (`nearestTurn` there): its solid is then the one between them. */
function cornersMatch(a: readonly Vec3Tuple[], b: readonly Vec3Tuple[]): boolean {
  const cost = (turn: number) => a.reduce((sum, p, i) => {
    const d = sub(p, nth(b, (i + turn) % b.length));
    return sum + dot(d, d);
  }, 0);
  const asGiven = cost(0);
  return a.every((_, turn) => turn === 0 || cost(turn) > asGiven);
}

function loftBlocks(op: LoftOp, pose: (p: Vec3Tuple) => Vec3Tuple): ConvexCell[] | null {
  const outlines = op.sections.map(({ loop }) => loop.map(([x, y]) => ({ x, y })));
  if (outlines.some((ring) => areaRingsProblem(ring))) return null;
  const at = (ring: readonly PlanPoint[], i: number) => ring.map((p) => pose(inFrame(nth(op.sections, i).frame, p.x, p.y, 0)));
  const rings = outlines.map(at);
  for (let i = 0; i + 1 < rings.length; i++) {
    const a = nth(rings, i), b = nth(rings, i + 1);
    if (a.length !== b.length || !cornersMatch(a, b)) return null;
  }
  const pieces = outlines.every((ring) => isConvexRing(ring)) ? outlines.map((ring) => [ring]) : carriedPieces(outlines);
  if (!pieces) return null;
  const out: ConvexCell[] = [];
  for (let i = 0; i + 1 < pieces.length; i++) {
    const from = nth(pieces, i), to = nth(pieces, i + 1);
    for (const [k, piece] of from.entries()) {
      const cell = spanCell(at(piece, i), at(nth(to, k), i + 1));
      if (!cell || out.push(cell) > MAX_CELLS) return null;
    }
  }
  return out.length ? out : null;
}

/**
 * The first outline's convex pieces, carried to every section of a loft: for
 * a folded sheet or any other outline with a hollow side. Exact only when
 * each outline is the first one moved, scaled or sheared, because then the
 * pieces fill every cross-section between them too. Null for any other.
 */
function carriedPieces(outlines: readonly (readonly PlanPoint[])[]): PlanPoint[][][] | null {
  const first = nth(outlines, 0);
  const furthest = (reach: (p: PlanPoint) => number): number => first.reduce((best, p, i) => (reach(p) > reach(nth(first, best)) ? i : best), 0);
  const o = nth(first, 0);
  const i = furthest((p) => Math.hypot(p.x - o.x, p.y - o.y));
  const u = nth(first, i);
  const across = (p: PlanPoint): number => (u.x - o.x) * (p.y - o.y) - (u.y - o.y) * (p.x - o.x);
  const j = furthest((p) => Math.abs(across(p)));
  const v = nth(first, j), area = across(v);
  if (Math.abs(area) < 1e-6) return null;
  const pieces = areaConvexPieces(first);
  const out: PlanPoint[][][] = [];
  for (const ring of outlines) {
    if (ring.length !== first.length) return null;
    const o2 = nth(ring, 0), u2 = nth(ring, i), v2 = nth(ring, j);
    // Where a point of the first outline comes to, from three corners the two have in common.
    const carry = (p: PlanPoint): PlanPoint => {
      const a = ((p.x - o.x) * (v.y - o.y) - (p.y - o.y) * (v.x - o.x)) / area, b = across(p) / area;
      return { x: o2.x + a * (u2.x - o2.x) + b * (v2.x - o2.x), y: o2.y + a * (u2.y - o2.y) + b * (v2.y - o2.y) };
    };
    if (first.some((p, k) => { const q = carry(p), r = nth(ring, k); return Math.hypot(q.x - r.x, q.y - r.y) > FLAT_MM; })) return null;
    out.push(pieces.map((piece) => piece.map(carry)));
  }
  return out;
}

interface StepCells {
  readonly blocks: readonly ConvexCell[];
  /** Holes in the feature's own profile, still to be taken out of its blocks. */
  readonly holes: readonly ConvexCell[];
}

/** One feature's solid as convex blocks. A cutting feature's blocks already leave out its profile's holes: a tool is only ever taken away. */
function stepCells(step: SolidStep, circularSegments: number, pose: (p: Vec3Tuple) => Vec3Tuple): StepCells | null {
  const { op } = step;
  if (op.kind === "loft") {
    const blocks = loftBlocks(op, pose);
    return blocks && { blocks, holes: [] };
  }
  if (op.kind === "mesh") return null;
  const profile = profileRings(op.loops);
  const stations = profile && stationsOf(op, circularSegments, profile.outline);
  if (!stations) return null;
  const swept = (rings: readonly (readonly PlanPoint[])[]): ConvexCell[] | null => {
    const out: ConvexCell[] = [];
    for (const ring of rings) {
      for (let i = 0; i + 1 < stations.length; i++) {
        const from = nth(stations, i), to = nth(stations, i + 1);
        const cell = spanCell(ring.map((p) => pose(from(p))), ring.map((p) => pose(to(p))));
        if (!cell || out.push(cell) > MAX_CELLS) return null;
      }
    }
    return out;
  };
  const tool = step.operation === "cut";
  const blocks = swept(convexRings(profile.outline, tool ? profile.holes : []));
  const holes = tool ? [] : swept(profile.holes.flatMap((hole) => convexRings(hole)));
  return blocks?.length && holes ? { blocks, holes } : null;
}

/** The part's bodies as convex blocks with their cuts taken out, in the part's local frame, or null (see above). */
export function convexCells(bodies: readonly { readonly program: SolidProgram; readonly transform?: Mat4Tuple }[]): readonly CutBlock[] | null {
  const out: CutBlock[] = [];
  let count = 0;
  for (const { program, transform } of bodies) {
    const material: { whole: ConvexCell; cells: readonly ConvexCell[] }[] = [];
    const cut = (blocks: typeof material, tools: readonly ConvexCell[]): boolean => {
      for (const tool of tools.map(toolOf)) {
        for (const block of blocks) {
          const cells = block.cells.flatMap((cell) => subtract(cell, tool));
          count += cells.length - block.cells.length;
          block.cells = cells;
          if (count > MAX_CELLS) return false;
        }
      }
      return true;
    };
    for (const step of program.steps) {
      if (step.operation === "intersect") return null;
      const pose = (p: Vec3Tuple): Vec3Tuple => {
        const placed = step.transform ? apply(step.transform, p) : p;
        return transform ? apply(transform, placed) : placed;
      };
      const made = stepCells(step, program.circularSegments, pose);
      if (!made) return null;
      if (step.operation === "cut") {
        if (!cut(material, made.blocks)) return null;
        continue;
      }
      const added = made.blocks.map((whole) => ({ whole, cells: [whole] as readonly ConvexCell[] }));
      count += added.length;
      if (count > MAX_CELLS || !cut(added, made.holes)) return null;
      material.push(...added);
    }
    out.push(...material);
  }
  return count > 0 ? out : null;
}
