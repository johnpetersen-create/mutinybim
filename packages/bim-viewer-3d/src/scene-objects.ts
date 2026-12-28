import * as THREE from "three";

// Three generic constructors narrow to untyped materials and buffers with a
// bare instanceof check. Keep the library's default types at traversal boundaries.
export function isMesh(object: THREE.Object3D): object is THREE.Mesh {
  return object instanceof THREE.Mesh;
}

export function isInstancedMesh(object: THREE.Object3D): object is THREE.InstancedMesh {
  return object instanceof THREE.InstancedMesh;
}

export function isLineSegments(object: THREE.Object3D): object is THREE.LineSegments {
  return object instanceof THREE.LineSegments;
}

export function isLine(object: THREE.Object3D): object is THREE.Line {
  return object instanceof THREE.Line;
}

export function isLineLoop(object: THREE.Object3D): object is THREE.LineLoop {
  return object instanceof THREE.LineLoop;
}

export function isPoints(object: THREE.Object3D): object is THREE.Points {
  return object instanceof THREE.Points;
}

export function isMaterial(object: unknown): object is THREE.Material {
  return object instanceof THREE.Material;
}

export function isTexture(object: unknown): object is THREE.Texture {
  return object instanceof THREE.Texture;
}

/** A drawing that stays where it is put: its place is worked out once here, not again in every frame. */
export function holdStill<T extends THREE.Object3D>(object: T): T {
  object.traverse((child) => {
    child.updateMatrix();
    child.matrixAutoUpdate = false;
  });
  return object;
}

/** The triangle data a mesh draws. Three permits replacing either buffer, or
 * editing it in place and setting needsUpdate. Cache hits read no vertices. */
export interface GeometryRevision {
  readonly position: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
  readonly positionVersion: number;
  readonly index: THREE.BufferAttribute | null;
  readonly indexVersion: number | undefined;
  readonly start: number;
  readonly count: number;
}
const revisions = new WeakMap<THREE.BufferGeometry, GeometryRevision>();
export function geometryRevision(geometry: THREE.BufferGeometry): GeometryRevision {
  const held = revisions.get(geometry);
  const position = geometry.getAttribute("position");
  const positionVersion = "data" in position ? position.data.version : position.version;
  const index = geometry.getIndex();
  const indexVersion = index?.version;
  const start = Math.max(0, geometry.drawRange.start);
  const count = Math.max(0, Math.min(geometry.drawRange.count, (index?.count ?? position.count) - start));
  if (held && held.start === start && held.count === count && held.position === position &&
      held.positionVersion === positionVersion && held.index === index && held.indexVersion === indexVersion) return held;
  const next = { position, positionVersion, index, indexVersion, start, count };
  revisions.set(geometry, next);
  return next;
}
