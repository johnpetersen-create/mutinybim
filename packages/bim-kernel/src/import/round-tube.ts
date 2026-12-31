import { add3, dist3, dot3, len3, scale3, sub3, unit3 } from "../routing/geometry";
import { MESH_GEOMETRY, type ImportGeometry, type ImportPoint, type ImportProduct } from "./types";

/**
 * The centre line and diameter of a bent round tube, proven from the one closed mesh a file draws it with.
 *
 * Many tools write a curved run as straight pieces of round tube with mitred joints between flat, square ends, and
 * give no centre line. Such a mesh is a chain of rings. The middle of each ring is a point of the centre line, and
 * that is checked rather than assumed: every point of the wall has to lie on the round tube around the straight line
 * between the middles of its two rings, and every edge between them has to run along that tube, not through it. A mesh that fails anywhere gives no centre line, only the reason.
 */

/** How far a point of the wall may be from the tube, mm: file coordinates rounded to a hundredth, a few times over. */
export const TUBE_WALL_MM = 0.05;
/** Two points of the mesh this near are one, mm. */
const WELD_MM = 0.01;
/** The fewest points round a ring that make it a circle: with fewer, the flats cut in more than a thirtieth of the radius. */
const MIN_ROUND = 12;
const MAX_RINGS = 64;

export interface RoundTube {
  /** From one end to the other: the middle of every ring. */
  readonly points: readonly ImportPoint[];
  readonly diameter: number;
}

const NOT_CLOSED = "its flexible shape is not one closed tube";
const NO_END = "its flexible shape has no flat round end";
const NOT_A_CHAIN = "its flexible shape is not one chain of even rings from end to end";
const OFF_TUBE = "its flexible shape is not a smooth round tube of one size";

const cross3 = (a: ImportPoint, b: ImportPoint): ImportPoint => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

/** Points that coincide counted once, and the faces between them. Null: a coordinate that isn't a number. */
function weld(positions: ArrayLike<number>, indices: ArrayLike<number>): { readonly points: ImportPoint[]; readonly faces: Array<readonly [number, number, number]> } | null {
  const ids = new Map<string, number>();
  const points: ImportPoint[] = [];
  const idOf: number[] = [];
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const p = { x: positions[i] ?? NaN, y: positions[i + 1] ?? NaN, z: positions[i + 2] ?? NaN };
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) return null;
    const key = [p.x, p.y, p.z].map((c) => Math.round(c / WELD_MM)).join();
    let id = ids.get(key);
    if (id === undefined) {
      id = points.push(p) - 1;
      ids.set(key, id);
    }
    idOf.push(id);
  }
  const faces: Array<readonly [number, number, number]> = [];
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const [a, b, c] = [idOf[indices[i] ?? -1], idOf[indices[i + 1] ?? -1], idOf[indices[i + 2] ?? -1]];
    if (a === undefined || b === undefined || c === undefined) return null;
    if (a !== b && b !== c && c !== a) faces.push([a, b, c]);
  }
  return { points, faces };
}

const middle = (points: readonly ImportPoint[]): ImportPoint => scale3(points.reduce((sum, p) => add3(sum, p)), 1 / points.length);

/** The largest and smallest of a long list: too many points can be in a ring to hand them to one call. */
const largest = (values: readonly number[]): number => values.reduce((a, b) => Math.max(a, b), -Infinity);
const smallest = (values: readonly number[]): number => values.reduce((a, b) => Math.min(a, b), Infinity);

/** The middle and radius of a ring seen along `axis`, when its points go evenly enough round one circle. */
function roundRing(ring: readonly ImportPoint[], axis: ImportPoint): { readonly centre: ImportPoint; readonly radius: number } | null {
  const first = ring[0];
  if (!first || ring.length < MIN_ROUND) return null;
  const centre = middle(ring);
  const across = (p: ImportPoint): ImportPoint => {
    const v = sub3(p, centre);
    return sub3(v, scale3(axis, dot3(v, axis)));
  };
  const x = unit3(across(first));
  const y = cross3(axis, x);
  const radius = ring.reduce((sum, p) => sum + len3(across(p)), 0) / ring.length;
  const turns: number[] = [];
  for (const p of ring) {
    const v = across(p);
    if (Math.abs(len3(v) - radius) > TUBE_WALL_MM) return null;
    turns.push(Math.atan2(dot3(v, y), dot3(v, x)));
  }
  turns.sort((a, b) => a - b);
  const widest = largest(turns.map((t, i) => (turns[i + 1] ?? (turns[0] ?? 0) + 2 * Math.PI) - t));
  return widest <= (2 * Math.PI) / MIN_ROUND + 1e-3 ? { centre, radius } : null;
}

/** The tube a shape is, or why it isn't one. O(points and faces of the mesh). */
export function roundTubeOf(geometry: ImportGeometry): RoundTube | string {
  const { meshes, extrusions, sweptDisks, unread } = geometry;
  const mesh = meshes?.[0];
  if (!mesh || meshes?.length !== 1 || extrusions.length > 0 || (sweptDisks?.length ?? 0) > 0) return "its flexible shape is not one mesh";
  if (unread && unread !== MESH_GEOMETRY) return `its shape is ${unread}`;
  const welded = weld(mesh.positionsMm, mesh.indices);
  if (!welded || welded.faces.length === 0) return NOT_CLOSED;
  const { points, faces } = welded;

  const facesOf = new Map<string, number[]>();
  const edgeKey = (a: number, b: number): string => (a < b ? `${a},${b}` : `${b},${a}`);
  const edgesOf = ([a, b, c]: readonly [number, number, number]) => [[a, b], [b, c], [c, a]] as const;
  const beside = points.map(() => new Set<number>());
  faces.forEach((face, i) => {
    for (const [a, b] of edgesOf(face)) {
      beside[a]?.add(b);
      beside[b]?.add(a);
      const key = edgeKey(a, b);
      const have = facesOf.get(key);
      if (have) have.push(i);
      else facesOf.set(key, [i]);
    }
  });
  if ([...facesOf.values()].some((f) => f.length !== 2)) return NOT_CLOSED;

  const at = (i: number): ImportPoint => points[i] ?? { x: NaN, y: NaN, z: NaN };
  // Twice each face's area, along its normal.
  const normals = faces.map(([a, b, c]) => cross3(sub3(at(b), at(a)), sub3(at(c), at(a))));

  // An end: faces in one plane whose rim is a circle. Points inside the rim are part of the flat end.
  // From the largest face on: a sliver's plane is too uncertain to hold a whole end to, once a file has rounded its points.
  const ends: Array<{ readonly rim: readonly number[]; readonly inside: readonly number[]; readonly radius: number }> = [];
  const visited = new Set<number>();
  const sizes = normals.map(len3);
  for (const seed of faces.map((_, i) => i).sort((i, j) => (sizes[j] ?? 0) - (sizes[i] ?? 0))) {
    const [face, area] = [faces[seed], normals[seed]];
    if (visited.has(seed) || !face || !area) continue;
    const normal = unit3(area);
    visited.add(seed);
    const origin = at(face[0]);
    const flat = new Set([seed]);
    const rim = new Set<number>();
    const all = new Set<number>();
    for (const i of flat) {
      for (const [a, b] of edgesOf(faces[i] ?? face)) {
        all.add(a).add(b);
        for (const next of facesOf.get(edgeKey(a, b)) ?? []) {
          if (flat.has(next)) continue;
          // Facing roughly the same way too: with many sides, a sliver at the rim is as near a wall face's plane as its own.
          const level = Math.abs(dot3(normals[next] ?? origin, normal)) > 0.7 * (sizes[next] ?? Infinity) && faces[next]?.every((p) => Math.abs(dot3(sub3(at(p), origin), normal)) <= TUBE_WALL_MM);
          if (level && !visited.has(next)) {
            visited.add(next);
            flat.add(next);
          } else rim.add(a).add(b);
        }
      }
    }
    const round = roundRing([...rim].map(at), normal);
    if (round) ends.push({ rim: [...rim], inside: [...all].filter((p) => !rim.has(p)), radius: round.radius });
  }
  // The end the file draws first is the start.
  const [first, last] = ends.sort((a, b) => smallest(a.rim) - smallest(b.rim));
  if (!first || !last) return NO_END;
  if (ends.length !== 2) return NOT_A_CHAIN;

  // From one end to the other, each ring is what the ring before it touches.
  const taken = new Set([...first.rim, ...first.inside, ...last.inside]);
  const rings: Array<readonly number[]> = [first.rim];
  for (let ring = first.rim; ; ) {
    const next = [...new Set(ring.flatMap((i) => [...(beside[i] ?? [])]))].filter((i) => !taken.has(i));
    if (next.length === 0) break;
    if (next.length !== first.rim.length || rings.length >= MAX_RINGS) return NOT_A_CHAIN;
    for (const i of next) taken.add(i);
    rings.push(next);
    ring = next;
  }
  const lastRing = new Set(rings.at(-1));
  if (taken.size !== points.length || rings.length < 2 || !last.rim.every((i) => lastRing.has(i))) return NOT_A_CHAIN;
  if (rings.length === 2) return "its flexible shape is one straight piece";

  const centres = rings.map((ring) => middle(ring.map(at)));
  const { radius } = first;
  // How near the line an edge between two points of the wall may pass: the flat of the coarsest ring that counts as round.
  const flat = radius * Math.cos(Math.PI / MIN_ROUND) - TUBE_WALL_MM;
  const ringOf = new Map(rings.flatMap((ring, i) => ring.map((p) => [p, i] as const)));
  for (let i = 1; i < rings.length; i++) {
    const [from, to] = [centres[i - 1], centres[i]];
    const [near, far] = [rings[i - 1]?.map(at) ?? [], rings[i]?.map(at) ?? []];
    if (!from || !to || dist3(from, to) <= TUBE_WALL_MM) return NOT_A_CHAIN;
    const along = unit3(sub3(to, from));
    const off = (p: ImportPoint): number => {
      const v = sub3(p, from);
      return len3(sub3(v, scale3(along, dot3(v, along))));
    };
    for (const p of [...near, ...far]) {
      if (!(Math.abs(off(p) - radius) <= TUBE_WALL_MM)) return OFF_TUBE;
    }
    if (!roundRing(near, along) || !roundRing(far, along)) return OFF_TUBE;
    // Every edge of the wall between these two rings, and those within a ring that is no end.
    for (const a of rings[i] ?? []) {
      for (const b of beside[a] ?? []) {
        const wall = ringOf.get(b) === i - 1 || (ringOf.get(b) === i && i < rings.length - 1);
        if (wall && !(off(scale3(add3(at(a), at(b)), 0.5)) >= flat)) return OFF_TUBE;
      }
    }
    // A joint that folds back over the one before it is no tube.
    const reach = (ring: readonly ImportPoint[]) => ring.map((p) => dot3(sub3(p, from), along));
    if (largest(reach(near)) >= smallest(reach(far))) return OFF_TUBE;
  }
  // Flat ends are square to the line, or its ends aren't where the tube's are.
  const square = (ring: readonly number[], end: ImportPoint | undefined, next: ImportPoint | undefined) => {
    if (!end || !next) return false;
    const along = unit3(sub3(next, end));
    return ring.every((p) => Math.abs(dot3(sub3(at(p), end), along)) <= TUBE_WALL_MM);
  };
  if (!square(first.rim, centres[0], centres[1]) || !square(rings.at(-1) ?? [], centres.at(-1), centres.at(-2))) return "the ends of its flexible shape are not square to it";
  return { points: centres, diameter: 2 * radius };
}

/** Whether a flexible run's line comes from its shape. One marked flexible by its type is read from its Axis when it has one. */
export function lineFromShape(p: ImportProduct): boolean {
  return p.predefinedType !== "FLEXIBLESEGMENT" || !p.geometry.axis;
}
