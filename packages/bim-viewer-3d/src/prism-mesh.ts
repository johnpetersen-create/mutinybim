/**
 * Upright prisms (a plan outline from one height to another) as one mesh
 * solid: a wall left in blocks round its doors and windows, a floor of any
 * outline, a ceiling, a stair's steps, an add-on's body. Outlines may be
 * concave (an L-shaped floor); caps are ear-clipped. Pure, no three.js.
 */
import { areaConvexPieces, signedPolygonArea, tiltedZ, type ElementId, type OpenMotion, type Tilt, type Vec2 } from "@permitzip/bim-kernel";
import { MM, type Vec3Tuple } from "./coords";
import type { RenderGroup, Solid } from "./native-geometry";

/** Half-open vertex range of one movable prism within the merged mesh. */
export interface TravelRange {
  readonly from: number;
  readonly to: number;
  readonly motion: OpenMotion;
}

export interface PrismBlock {
  readonly motion?: OpenMotion;
  readonly outline: readonly Vec2[];
  readonly holes?: readonly (readonly Vec2[])[];
  /** World millimetres above project zero. */
  readonly z0: number;
  readonly z1: number;
  /** A sloped bottom or top through `z0` / `z1` (a wall's top under a pitched roof, a pitched roof). Absent: level. */
  readonly tilt0?: Tilt;
  readonly tilt1?: Tilt;
}

const cross = (o: Vec2, a: Vec2, b: Vec2): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

function inTriangle(p: Vec2, a: Vec2, b: Vec2, c: Vec2): boolean {
  return cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0;
}

/** Drop repeated points and a closing point equal to the first. */
function cleanRing(points: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 1e-6) out.push(p);
  }
  const first = out[0];
  const last = out[out.length - 1];
  if (out.length > 1 && first && last && Math.hypot(first.x - last.x, first.y - last.y) <= 1e-6) out.pop();
  return out;
}

/**
 * Triangles of a simple polygon, as index triples into `points` taken
 * counter-clockwise. Ear clipping: fine for the tens of corners a floor or
 * roof has. A polygon it cannot clip (self-crossing) falls back to a fan.
 */
export function triangulatePolygon(points: readonly Vec2[]): number[] {
  const n = points.length;
  if (n < 3) return [];
  const ccw = signedPolygonArea(points) >= 0;
  const ring = Array.from({ length: n }, (_, i) => (ccw ? i : n - 1 - i));
  const at = (i: number) => points[ring[i] as number] as Vec2;
  const out: number[] = [];
  let guard = n * n;
  while (ring.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < ring.length; i++) {
      const ia = (i + ring.length - 1) % ring.length;
      const ic = (i + 1) % ring.length;
      const a = at(ia);
      const b = at(i);
      const c = at(ic);
      if (cross(a, b, c) <= 0) continue;
      let blocked = false;
      for (let j = 0; j < ring.length && !blocked; j++) {
        if (j === ia || j === i || j === ic) continue;
        blocked = inTriangle(at(j), a, b, c);
      }
      if (blocked) continue;
      out.push(ring[ia] as number, ring[i] as number, ring[ic] as number);
      ring.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (ring.length === 3) {
    out.push(ring[0] as number, ring[1] as number, ring[2] as number);
    return out;
  }
  for (let i = 1; i + 1 < ring.length; i++) out.push(ring[0] as number, ring[i] as number, ring[i + 1] as number);
  return out;
}

/** Clip a 2D polygon to the half-plane `distance(p) >= 0` (Sutherland-Hodgman). */
export function clipHalfPlane2d(poly: readonly Vec2[], distance: (p: Vec2) => number): Vec2[] {
  const out: Vec2[] = [];
  const n = poly.length;
  const first = poly[0];
  if (first === undefined) return out;
  let a = first;
  let da = distance(first);
  for (let i = 1; i <= n; i++) {
    const b = i < n ? poly[i] : first;
    if (b === undefined) throw new Error("A plan outline has a missing corner.");
    const db = distance(b);
    if (da >= -1e-6) out.push(a);
    if ((da >= 0) !== (db >= 0) && Math.abs(da - db) > 1e-9) {
      const t = da / (da - db);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
    a = b;
    da = db;
  }
  return out;
}

/** Tilt references can lie well outside the block, for example at the low end
 * of a roof. Only the part where the top is above the bottom has material. */
function materialRing(points: readonly Vec2[], block: PrismBlock): Vec2[] {
  const ring = cleanRing(points);
  if (!block.tilt0 && !block.tilt1) return block.z1 > block.z0 ? ring : [];
  const height = (p: Vec2) => tiltedZ(block.z1, block.tilt1, p) - tiltedZ(block.z0, block.tilt0, p);
  // Height is affine, so the extrema are at vertices. Keep a taper to zero.
  if (!ring.some((p) => height(p) > 0)) return [];
  return ring.some((p) => height(p) < 0) ? cleanRing(clipHalfPlane2d(ring, height)) : ring;
}

/** Blocks as one mesh solid in scene metres around the blocks' centre; null when no block has a face. */
export function prismsSolid(elementId: ElementId, version: number, group: RenderGroup, blocks: readonly PrismBlock[]): Solid | null {
  // Hot path (every wall with openings, every door and window body): size the buffers once, no per-vertex tuples.
  const faced: { readonly motion?: OpenMotion; readonly ring: Vec2[]; readonly caps: number[]; readonly sides: Vec2[][] | undefined; readonly z0: number; readonly z1: number; readonly tilt0: Tilt | undefined; readonly tilt1: Tilt | undefined }[] = [];
  let vertexCount = 0;
  let indexCount = 0;
  let loX = Infinity;
  let loY = Infinity;
  let loZ = Infinity;
  let hiX = -Infinity;
  let hiY = -Infinity;
  let hiZ = -Infinity;
  for (const block of blocks) {
    let ring = materialRing(block.outline, block);
    if (ring.length < 3) continue;
    // Use the same material region as clash detection. Extrude only the true
    // boundaries so the decomposition never leaves fins across the slab.
    let sides: Vec2[][] | undefined;
    let caps: number[];
    if (block.holes?.length) {
      const holes = block.holes.map((h) => materialRing(h, block)).filter((h) => h.length >= 3);
      sides = [ring, ...holes];
      const points: Vec2[] = [];
      caps = [];
      for (const piece of areaConvexPieces(ring, holes)) {
        const face = cleanRing(piece);
        for (const index of triangulatePolygon(face)) caps.push(points.length + index);
        points.push(...face);
      }
      ring = points;
    } else caps = triangulatePolygon(ring);
    if (caps.length === 0) continue;
    faced.push({ ring, caps, sides, motion: block.motion, z0: block.z0, z1: block.z1, tilt0: block.tilt0, tilt1: block.tilt1 });
    const edges = sides ? sides.reduce((count, boundary) => count + boundary.length, 0) : ring.length;
    vertexCount += 2 * ring.length + 4 * edges;
    indexCount += 2 * caps.length + 6 * edges;
    // Every corner of the block is a ring point at its bottom or top, so the ring and the two faces give its bounds.
    for (const p of ring) {
      loY = Math.min(loY, tiltedZ(block.z0, block.tilt0, p) * MM);
      hiY = Math.max(hiY, tiltedZ(block.z1, block.tilt1, p) * MM);
      const sx = p.x * MM;
      const sz = -p.y * MM;
      loX = Math.min(loX, sx);
      hiX = Math.max(hiX, sx);
      loZ = Math.min(loZ, sz);
      hiZ = Math.max(hiZ, sz);
    }
  }
  if (indexCount === 0) return null;
  const center: Vec3Tuple = [(loX + hiX) / 2, (loY + hiY) / 2, (loZ + hiZ) / 2];
  const [cx, cy, cz] = center;
  const positions = new Float32Array(vertexCount * 3);
  const indices = new Uint32Array(indexCount);
  const prismEnds = new Array<number>(faced.length);
  let prism = 0;
  let v = 0;
  let w = 0;
  // Every face has its own corners, so the viewer's normals stay flat (a wall reads as a box, not a pillow).
  // Scene axes as `kernelToScene`: x east, y up, z south.
  const vertex = (p: Vec2, z: number): number => {
    positions[v * 3] = p.x * MM - cx;
    positions[v * 3 + 1] = z * MM - cy;
    positions[v * 3 + 2] = -p.y * MM - cz;
    return v++;
  };
  let travel: TravelRange[] | undefined;
  for (const { ring, caps, sides, z0, z1, tilt0, tilt1, motion } of faced) {
    const lo = (p: Vec2) => tiltedZ(z0, tilt0, p);
    const hi = (p: Vec2) => tiltedZ(z1, tilt1, p);
    const bottom = v;
    for (const p of ring) vertex(p, lo(p));
    const top = v;
    for (const p of ring) vertex(p, hi(p));
    // Caps are counter-clockwise in plan; the bottom one faces down.
    for (let t = 0; t < caps.length; t += 3) {
      const a = caps[t] as number;
      const b = caps[t + 1] as number;
      const c = caps[t + 2] as number;
      indices[w++] = bottom + a;
      indices[w++] = bottom + c;
      indices[w++] = bottom + b;
      indices[w++] = top + a;
      indices[w++] = top + b;
      indices[w++] = top + c;
    }
    for (let k = 0; k < (sides?.length ?? 1); k++) {
      const boundary = sides?.[k] ?? ring;
      const n = boundary.length;
      const ccw = (signedPolygonArea(boundary) >= 0) === (k === 0);
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const p = (ccw ? boundary[i] : boundary[j]) as Vec2;
        const q = (ccw ? boundary[j] : boundary[i]) as Vec2;
        const p0 = vertex(p, lo(p));
        const q0 = vertex(q, lo(q));
        const q1 = vertex(q, hi(q));
        const p1 = vertex(p, hi(p));
        indices[w++] = p0;
        indices[w++] = q0;
        indices[w++] = q1;
        indices[w++] = p0;
        indices[w++] = q1;
        indices[w++] = p1;
      }
    }
    if (motion) (travel ??= []).push({ from: bottom, to: v, motion });
    prismEnds[prism++] = w;
  }
  const size: Vec3Tuple = [hiX - loX, hiY - loY, hiZ - loZ];
  return { elementId, version, group, shape: "mesh", center, size, yaw: 0, mesh: { positions, indices, prismEnds, ...(travel ? { travel } : {}) } };
}
