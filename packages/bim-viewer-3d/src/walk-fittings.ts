import * as THREE from "three";
import type { Solid } from "./native-geometry";
import { solidRotation } from "./solid-pose";

/** How far from the opening a door's own frame, trim and hardware can reach: along the wall, up, and off its middle (m). */
const ALONG_M = 0.2;
const UP_M = 0.25;
const OFF_M = 0.45;

/** A door's opening in the scene. */
export interface DoorOpening {
  /** The middle of its threshold. */
  readonly foot: THREE.Vector3;
  /** Along the wall, a unit vector. */
  readonly along: THREE.Vector3;
  readonly width: number;
  readonly height: number;
}

/** A solid's box in the opening's own axes: along the wall, up, and off it. A mesh sits about its insertion point, so only its corners say where it is. */
function boundsIn({ foot, along }: DoorOpening, solid: Solid): THREE.Box3 {
  const { center, size, shape, mesh } = solid;
  const bounds = new THREE.Box3();
  const point = new THREE.Vector3();
  const [rx, ry, rz] = solidRotation(solid);
  const turn = new THREE.Euler(rx, ry, rz, "YXZ");
  const add = (x: number, y: number, z: number) => {
    point.set(x, y, z).applyEuler(turn);
    const dx = point.x + center[0] - foot.x;
    const dz = point.z + center[2] - foot.z;
    bounds.expandByPoint(point.set(dx * along.x + dz * along.z, point.y + center[1] - foot.y, dx * along.z - dz * along.x));
  };
  if (mesh) {
    const { positions: p } = mesh;
    for (let i = 0; i + 2 < p.length; i += 3) add(p[i] ?? 0, p[i + 1] ?? 0, p[i + 2] ?? 0);
  } else {
    const [length, height, depth] = shape === "cylinder" ? [size[1], size[0], size[1]] : size;
    for (const x of [-0.5, 0.5]) for (const y of [-0.5, 0.5]) for (const z of [-0.5, 0.5]) add(x * length, y * height, z * depth);
  }
  return bounds;
}

/**
 * Whether something sits wholly in a door's opening: a frame, a lever, a
 * closer, a panic bar. Such a thing is part of the door to a walker, however
 * the model keeps it. A wall panel, a shelf or a wall beside the door is not.
 */
export function fitsOpening(opening: DoorOpening, solids: readonly Solid[]): boolean {
  const along = opening.width / 2 + ALONG_M;
  return solids.length > 0 && solids.every((solid) => {
    const { min, max } = boundsIn(opening, solid);
    return min.x >= -along && max.x <= along && min.z >= -OFF_M && max.z <= OFF_M && min.y >= -0.15 && max.y <= opening.height + UP_M;
  });
}

/**
 * The separate bodies in one drawn mesh, each in scene coordinates. A door's
 * frame and hardware are often one part, and only some of it swings.
 */
export function looseBodies(mesh: THREE.Mesh): THREE.BufferGeometry[] {
  mesh.updateMatrix();
  const source = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
  source.applyMatrix4(mesh.matrix);
  const position = source.getAttribute("position");
  // Corners at the same spot, to a tenth of a millimetre, join their triangles.
  const corners = new Map<string, number>();
  const parent: number[] = [];
  const root = (i: number): number => {
    let at = i;
    for (let up = parent[at] ?? at; up !== at; up = parent[at] ?? at) {
      parent[at] = parent[up] ?? up;
      at = up;
    }
    return at;
  };
  const cornerOf = (v: number): number => {
    const key = `${Math.round(position.getX(v) * 1e4)},${Math.round(position.getY(v) * 1e4)},${Math.round(position.getZ(v) * 1e4)}`;
    let corner = corners.get(key);
    if (corner === undefined) {
      corner = parent.length;
      parent.push(corner);
      corners.set(key, corner);
    }
    return corner;
  };
  const first = new Int32Array(position.count / 3);
  for (let t = 0; t < first.length; t++) {
    const a = cornerOf(t * 3);
    first[t] = a;
    parent[root(cornerOf(t * 3 + 1))] = root(a);
    parent[root(cornerOf(t * 3 + 2))] = root(a);
  }
  const bodies = new Map<number, number[]>();
  first.forEach((corner, t) => {
    const body = bodies.get(root(corner));
    if (body) body.push(t);
    else bodies.set(root(corner), [t]);
  });
  const names = Object.keys(source.attributes);
  const out = [...bodies.values()].map((triangles) => {
    const body = new THREE.BufferGeometry();
    for (const name of names) {
      const from = source.getAttribute(name);
      const n = from.itemSize;
      const values = new Float32Array(triangles.length * 3 * n);
      triangles.forEach((t, i) => {
        for (let k = 0; k < 3 * n; k++) values[i * 3 * n + k] = from.array[t * 3 * n + k] ?? 0;
      });
      body.setAttribute(name, new THREE.BufferAttribute(values, n));
    }
    return body;
  });
  source.dispose();
  return out;
}
