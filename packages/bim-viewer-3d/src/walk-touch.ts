import * as THREE from "three";
import { isMesh } from "./scene-objects";

const TO_BOXES = new THREE.Matrix4();
const BOUNDS = new THREE.Box3();
const TRIANGLE = new THREE.Triangle();
const CORNERS = [TRIANGLE.a, TRIANGLE.b, TRIANGLE.c] as const;

/** The meshes a collider's own rays are cast at, when it is a stand-in for several (walk-door.ts). */
const piecesOf = (object: THREE.Object3D): readonly THREE.Object3D[] => (Array.isArray(object.userData.pieces) ? object.userData.pieces as THREE.Object3D[] : [object]);

/** Whether a mesh is just its triangles. One with rays of its own knows its shape, and only its rays can tell. */
export function hasTriangles(object: THREE.Object3D): boolean {
  return piecesOf(object).every((mesh) => isMesh(mesh) && mesh.raycast === THREE.Mesh.prototype.raycast && !mesh.geometry.morphAttributes.position?.length);
}

/** A mesh in more pieces than this is taken whole. */
const MAX_PIECES = 32;
interface Piece { readonly box: THREE.Box3; /** Its corners, each once: x, y, z and the next. */ readonly corners: readonly number[] }
const MEASURED = new WeakMap<THREE.BufferGeometry, readonly Piece[]>();

/** Each piece of a mesh that touches no other. Worked out once for each geometry. */
function piecesIn(geometry: THREE.BufferGeometry): readonly Piece[] {
  const known = MEASURED.get(geometry);
  if (known) return known;
  const position = geometry.getAttribute("position"), index = geometry.getIndex();
  const joined: number[] = [];
  const root = (i: number): number => { let at = i; while (joined[at] !== undefined && joined[at] !== at) at = joined[at] ?? at; return at; };
  // Corners drawn twice, once for each face, are one.
  const seen = new Map<string, number>();
  const point = new THREE.Vector3();
  const corners = Array.from({ length: position?.count ?? 0 }, (_, i) => {
    const key = point.fromBufferAttribute(position, i).toArray().map((n) => Math.round(n * 1e5)).join();
    const corner = seen.get(key) ?? seen.size;
    if (corner === seen.size) { seen.set(key, corner); joined.push(corner); }
    return corner;
  });
  const count = index?.count ?? corners.length;
  const cornerAt = (i: number) => corners[index ? index.getX(i) : i] ?? 0;
  for (let i = 0; i + 2 < count; i += 3) for (const k of [1, 2]) joined[root(cornerAt(i + k))] = root(cornerAt(i));
  const all = new Map<number, { readonly box: THREE.Box3; readonly corners: number[] }>();
  const taken = new Set<number>();
  for (let i = 0; i < count; i++) {
    const corner = cornerAt(i);
    if (taken.has(corner)) continue;
    taken.add(corner);
    const at = root(corner);
    let piece = all.get(at);
    if (!piece) all.set(at, piece = { box: new THREE.Box3(), corners: [] });
    piece.box.expandByPoint(point.fromBufferAttribute(position, index ? index.getX(i) : i));
    piece.corners.push(point.x, point.y, point.z);
  }
  const found = [...all.values()];
  const pieces = found.length <= MAX_PIECES ? found : [{ box: found.reduce((round, { box }) => round.union(box), new THREE.Box3()), corners: found.flatMap(({ corners }) => corners) }];
  MEASURED.set(geometry, pieces);
  return pieces;
}

/**
 * A box round each piece of a mesh that touches no other, in the frame that
 * `to` takes the mesh to, or its own. One round two forks would hold the gap
 * between them, and what stands in it. It is round the piece as it is turned
 * there: a box round a turned box would stand out past a drum that only spins.
 */
export function pieceBoxes(geometry: THREE.BufferGeometry, to?: THREE.Matrix4): THREE.Box3[] {
  if (!to) return piecesIn(geometry).map(({ box }) => box.clone());
  const m = to.elements;
  // With each axis along another, the turned box is no larger than what is in it.
  const square = [0, 4, 8].every((column) => [0, 1, 2].filter((row) => Math.abs(m[column + row] ?? 0) > 1e-9).length === 1);
  if (square) return piecesIn(geometry).map(({ box }) => box.clone().applyMatrix4(to));
  const point = new THREE.Vector3();
  return piecesIn(geometry).map(({ corners }) => {
    const box = new THREE.Box3();
    for (let i = 0; i < corners.length; i += 3) box.expandByPoint(point.fromArray(corners as number[], i).applyMatrix4(to));
    return box;
  });
}

/** One drawn triangle, with its corners in the scene. */
export interface DrawnTriangle {
  readonly mesh: THREE.Mesh;
  readonly faceIndex: number;
  readonly corners: readonly [THREE.Vector3, THREE.Vector3, THREE.Vector3];
  /** Which of the boxes it comes into, by place in the list. */
  readonly boxes: readonly number[];
}

/**
 * Every drawn triangle that comes into any of these boxes, however thin what
 * it belongs to is and wherever it lies in the box. `sceneToBoxes` takes the
 * scene to the frame the boxes are square in. Reads no triangle of a mesh whose
 * own bounds are clear of them all, and leaves out what only its own rays can
 * tell the shape of (`hasTriangles`).
 */
export function trianglesIn(boxes: readonly THREE.Box3[], sceneToBoxes: THREE.Matrix4, near: readonly THREE.Object3D[]): DrawnTriangle[] {
  const found: DrawnTriangle[] = [];
  if (boxes.length === 0) return found;
  const all = boxes.reduce((round, box) => round.union(box), new THREE.Box3());
  for (const object of near) for (const mesh of piecesOf(object)) {
    if (!isMesh(mesh)) continue;
    const { geometry, material } = mesh;
    const position = geometry.getAttribute("position");
    if (!position || !material) continue;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    if (!geometry.boundingBox) continue;
    const to = TO_BOXES.multiplyMatrices(sceneToBoxes, mesh.matrixWorld);
    if (!all.intersectsBox(BOUNDS.copy(geometry.boundingBox).applyMatrix4(to))) continue;
    const close = boxes.flatMap((box, i) => (box.intersectsBox(BOUNDS) ? [i] : []));
    if (close.length === 0 || !hasTriangles(object)) continue;
    const index = geometry.getIndex();
    const first = Math.max(0, geometry.drawRange.start);
    const last = Math.min(index?.count ?? position.count, first + geometry.drawRange.count);
    // As three draws it: with several materials, only the triangles in a group exist.
    const groups = Array.isArray(material) ? geometry.groups.filter(({ materialIndex }) => material[materialIndex ?? 0]) : [{ start: first, count: last - first }];
    for (const { start, count } of groups) {
      for (let i = Math.max(first, start); i + 2 < Math.min(last, start + count); i += 3) {
        for (const [k, corner] of CORNERS.entries()) corner.fromBufferAttribute(position, index ? index.getX(i + k) : i + k).applyMatrix4(to);
        const { a, b, c } = TRIANGLE;
        const into = close.filter((n) => {
          const box = boxes[n];
          // Most are nowhere near, and a corner that isn't a number is near nothing.
          return box && Math.min(a.x, b.x, c.x) <= box.max.x && Math.max(a.x, b.x, c.x) >= box.min.x && Math.min(a.y, b.y, c.y) <= box.max.y && Math.max(a.y, b.y, c.y) >= box.min.y
            && Math.min(a.z, b.z, c.z) <= box.max.z && Math.max(a.z, b.z, c.z) >= box.min.z && box.intersectsTriangle(TRIANGLE);
        });
        if (into.length === 0) continue;
        const [p, q, r] = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(i + k) : i + k).applyMatrix4(mesh.matrixWorld));
        if (p && q && r) found.push({ mesh, faceIndex: Math.floor(i / 3), corners: [p, q, r], boxes: into });
      }
    }
  }
  return found;
}

const SIDES = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const;
const AXES = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)] as const;
const AXIS = new THREE.Vector3();
const MIDDLE = new THREE.Vector3();
const HALF = new THREE.Vector3();

/**
 * How far a triangle is into a box: the least the box would have to move to be
 * clear of it. Zero when they are apart or only touch. The corners are in the
 * box's own frame.
 */
export function depthIn(box: THREE.Box3, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3): number {
  box.getCenter(MIDDLE);
  box.getSize(HALF).multiplyScalar(0.5);
  let least = Infinity;
  const apart = (axis: THREE.Vector3): boolean => {
    const long = axis.length();
    // Two sides that run the same way, or a triangle with no area, say nothing here.
    if (long < 1e-9) return false;
    const reach = HALF.x * Math.abs(axis.x) + HALF.y * Math.abs(axis.y) + HALF.z * Math.abs(axis.z);
    const [p, q, r, m] = [axis.dot(a), axis.dot(b), axis.dot(c), axis.dot(MIDDLE)];
    least = Math.min(least, Math.min(m + reach - Math.min(p, q, r), Math.max(p, q, r) - (m - reach)) / long);
    return least <= 0;
  };
  for (const axis of AXES) if (apart(axis)) return 0;
  SIDES[0].subVectors(b, a);
  SIDES[1].subVectors(c, b);
  SIDES[2].subVectors(a, c);
  if (apart(AXIS.crossVectors(SIDES[0], SIDES[1]))) return 0;
  for (const side of SIDES) for (const axis of AXES) if (apart(AXIS.crossVectors(side, axis))) return 0;
  return least;
}

/** Rounding, or a gap where two faces don't quite meet, takes this little of what is all round. */
const MOST_ROUND = 0.95;
const TO_WORLD = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const;

/**
 * Whether a place in the scene is within the solid a mesh is the outside of,
 * however far from its faces. The faces go all the way round it there, seen
 * from the back. In a hollow shell, or under an open sheet, they don't.
 */
export function solidRound(mesh: THREE.Mesh, at: THREE.Vector3): boolean {
  const { geometry, matrixWorld } = mesh;
  const position = geometry.getAttribute("position"), index = geometry.getIndex();
  if (!position) return false;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  if (!geometry.boundingBox || !BOUNDS.copy(geometry.boundingBox).applyMatrix4(matrixWorld).containsPoint(at)) return false;
  const [a, b, c] = TO_WORLD;
  let round = 0;
  for (let i = 0; i + 2 < (index?.count ?? position.count); i += 3) {
    for (const [k, corner] of TO_WORLD.entries()) corner.fromBufferAttribute(position, index ? index.getX(i + k) : i + k).applyMatrix4(matrixWorld).sub(at);
    const [la, lb, lc] = [a.length(), b.length(), c.length()];
    // How much of the view all round the triangle takes up, more than nothing from behind it.
    round += 2 * Math.atan2(a.dot(AXIS.crossVectors(b, c)), la * lb * lc + a.dot(b) * lc + b.dot(c) * la + c.dot(a) * lb);
  }
  return round * Math.sign(matrixWorld.determinant()) > 4 * Math.PI * MOST_ROUND;
}
