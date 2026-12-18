import { prismMesh } from "./drawing/prism-mesh";
import { areaConvexPieces, isConvexRing, signedPolygonArea } from "./placement/area-pieces";
import type { ResolvedPrimitive, Vec3 } from "./parts";
import type { Vec2 } from "./types";

/**
 * A part's extrusion stood on its side (`mountedGeometry`) is a prism lying along x: its outline is a cross-section in
 * the (y, z) plane, from `x` to `x + length`. These are the shapes every reader takes from it, in the part's own frame
 * (before its plan turn). Each falls back to the prism's box when the outline can't be meshed (crossing or touching
 * itself), so a part never loses its body and every reader agrees; the box is the most any of them covers. A prism
 * with no length (a type of zero or negative height) has no body at all, as an upright one has none.
 */
export type LyingExtrusion = Extract<ResolvedPrimitive, { kind: "lying_extrusion" }>;

/** Its cross-section as a plan-like ring (x ← y, y ← z), counter-clockwise, or null when it isn't a solid outline. */
function sectionRing(p: LyingExtrusion): Vec2[] | null {
  if (p.section.length < 3 || !(p.length > 0) || ![p.x, p.length].every(Number.isFinite)) return null;
  const ring = p.section.map((q) => ({ x: q.y, y: q.z }));
  if (ring.some((q) => !Number.isFinite(q.x) || !Number.isFinite(q.y))) return null;
  const area = signedPolygonArea(ring);
  if (!(Math.abs(area) > 0)) return null;
  return area < 0 ? ring.reverse() : ring;
}

/** Whether it has a body at all: a length above zero, and finite. */
function hasLength(p: LyingExtrusion): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.length) && p.length > 0;
}

/** Its cross-section when the readers can draw it exactly: a ring the mesher closes from its own corners. */
function exactRing(p: LyingExtrusion): Vec2[] | null {
  const ring = sectionRing(p);
  return ring && prismMesh(ring, 0, 1) ? ring : null;
}

/** From the ring's frame (a, b, t) back to the part's: x ← t, y ← a, z ← b. A cyclic swap of axes, so a turn: faces keep facing out. */
const back = (a: number, b: number, t: number): Vec3 => [t, a, b];

/** Its box: what readers drew before, and the fallback. */
export function lyingBox(p: LyingExtrusion): Extract<ResolvedPrimitive, { kind: "box" }> {
  const ys = p.section.map((q) => q.y), zs = p.section.map((q) => q.z);
  const min: Vec3 = [p.x, Math.min(...ys), Math.min(...zs)];
  const max: Vec3 = [p.x + p.length, Math.max(...ys), Math.max(...zs)];
  return {
    kind: "box",
    center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
    size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
    ...(p.material !== undefined ? { material: p.material } : {}),
  };
}

/** Its corners: the cross-section at each end. */
export function lyingCorners(p: LyingExtrusion): Vec3[] {
  return [p.x, p.x + p.length].flatMap((x) => p.section.map((q): Vec3 => [x, q.y, q.z]));
}

/** Whether its cross-section is convex (then it is one piece, and its hull is itself). */
export function lyingIsConvex(p: LyingExtrusion): boolean {
  const ring = sectionRing(p);
  return ring !== null && isConvexRing(ring);
}

/**
 * Its body as convex pieces, each given by its cross-section ring at both ends (`[start, end]`). A notched section (an
 * L, a Z) is cut into convex pieces, as a slab's outline is. Its box's two ends when the section can't be cut or
 * meshed; none when it has no length.
 */
export function lyingConvexPieces(p: LyingExtrusion): [Vec3[], Vec3[]][] {
  if (!hasLength(p)) return [];
  // The same outline the mesh reads, so clash and sections agree with the 3D view and exports.
  const ring = exactRing(p);
  let plan: Vec2[][] = [];
  if (ring) {
    try {
      plan = isConvexRing(ring) ? [ring] : areaConvexPieces(ring);
    } catch {
      plan = [];
    }
  }
  plan = plan.filter((piece) => piece.length >= 3 && Math.abs(signedPolygonArea(piece)) > 0);
  if (!plan.length) {
    const b = lyingBox(p);
    const [cy, cz] = [b.center[1], b.center[2]], [sy, sz] = [b.size[1] / 2, b.size[2] / 2];
    plan = [[{ x: cy - sy, y: cz - sz }, { x: cy + sy, y: cz - sz }, { x: cy + sy, y: cz + sz }, { x: cy - sy, y: cz + sz }]];
  }
  return plan.map((piece) => [piece.map((q) => back(q.x, q.y, p.x)), piece.map((q) => back(q.x, q.y, p.x + p.length))]);
}

/**
 * Its body as one closed mesh in the part's frame, faces turned out: the cross-section triangulated at each end, one
 * quad per side. Its box as a mesh when the section can't be triangulated from its own corners; empty when it has no
 * length.
 */
export function lyingMesh(p: LyingExtrusion): { positions: Float64Array; indices: Uint32Array; exact: boolean } {
  if (!hasLength(p)) return { positions: new Float64Array(), indices: new Uint32Array(), exact: false };
  const ring = sectionRing(p);
  const shape = ring ? prismMesh(ring, p.x, p.x + p.length) : null;
  if (shape) {
    const positions = new Float64Array(shape.positions.length);
    for (let i = 0; i + 2 < positions.length; i += 3) positions.set(back(shape.positions[i]!, shape.positions[i + 1]!, shape.positions[i + 2]!), i);
    return { positions, indices: shape.indices, exact: true };
  }
  const b = lyingBox(p);
  const box = prismMesh(
    [{ x: b.center[1] - b.size[1] / 2, y: b.center[2] - b.size[2] / 2 }, { x: b.center[1] + b.size[1] / 2, y: b.center[2] - b.size[2] / 2 },
      { x: b.center[1] + b.size[1] / 2, y: b.center[2] + b.size[2] / 2 }, { x: b.center[1] - b.size[1] / 2, y: b.center[2] + b.size[2] / 2 }],
    p.x, p.x + p.length,
  );
  const positions = new Float64Array(box?.positions.length ?? 0);
  for (let i = 0; box && i + 2 < positions.length; i += 3) positions.set(back(box.positions[i]!, box.positions[i + 1]!, box.positions[i + 2]!), i);
  return { positions, indices: box?.indices ?? new Uint32Array(), exact: false };
}
