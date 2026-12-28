import * as THREE from "three";
import { forEachColliderRange } from "./collider-index";
import { isMesh } from "./scene-objects";

/** Directions looked in, evenly round. Each has its opposite in the list, half a turn on. */
const WAYS = 32;
const COS = Array.from({ length: WAYS }, (_, i) => Math.cos((i * 2 * Math.PI) / WAYS));
const SIN = Array.from({ length: WAYS }, (_, i) => Math.sin((i * 2 * Math.PI) / WAYS));

/** A mesh a downward ray would meet as it is drawn. Others know their own shape, and only a ray can ask them. */
function readable(target: THREE.Object3D): target is THREE.Mesh {
  return isMesh(target) && target.raycast === THREE.Mesh.prototype.raycast && !(target instanceof THREE.SkinnedMesh) && !target.geometry.morphAttributes.position?.length;
}

/**
 * Whether a foot over a gap still has something to stand on round it: bars,
 * springs, slats or the two edges of a seam, whichever way they run. The point
 * must lie between two of them, or among three, that are no more than `spanM`
 * apart. Only surfaces a walker could stand on count, between `minY` and `maxY`.
 *
 * It reads the triangles near the point once, about what one ray at the same
 * targets costs. Rays at a few points would miss a thin bar between them.
 */
export function standsAcross(targets: readonly THREE.Object3D[], x: number, z: number, spanM: number, minY: number, maxY: number): boolean {
  return supportAcross(targets, x, z, spanM, minY, maxY) !== null;
}

/** Height of the supporting edges within a downward sweep. Land on the higher edge of a seam. */
export function supportAcross(targets: readonly THREE.Object3D[], x: number, z: number, spanM: number, minY: number, maxY: number): number | null {
  const near = new Float64Array(WAYS).fill(Infinity);
  const heights = new Float64Array(WAYS);
  for (const target of targets) {
    if (!readable(target)) continue;
    const { geometry, matrixWorld } = target;
    const position = geometry.getAttribute("position");
    if (!position) continue;
    const index = geometry.getIndex();
    const [m0 = 1, m1 = 0, m2 = 0, , m4 = 0, m5 = 1, m6 = 0, , m8 = 0, m9 = 0, m10 = 1, , m12 = 0, m13 = 0, m14 = 0] = matrixWorld.elements;
    let sign: number | undefined;
    const px = [0, 0, 0], py = [0, 0, 0], pz = [0, 0, 0];
    forEachColliderRange(target, index?.count ?? position.count, (first, last, { side }) => {
      // The face a ray from above would meet, accounting for mirrored transforms.
      const up = side === THREE.DoubleSide ? 0 : (side === THREE.BackSide ? -1 : 1) * (sign ??= Math.sign(matrixWorld.determinant()));
      for (let i = first; i + 2 < last; i += 3) {
        for (let c = 0; c < 3; c++) {
          const at = index ? index.getX(i + c) : i + c;
          const vx = position.getX(at), vy = position.getY(at), vz = position.getZ(at);
          px[c] = m0 * vx + m4 * vy + m8 * vz + m12 - x;
          py[c] = m1 * vx + m5 * vy + m9 * vz + m13;
          pz[c] = m2 * vx + m6 * vy + m10 * vz + m14 - z;
        }
        const [ax = 0, bx = 0, cx = 0] = px, [ay = 0, by = 0, cy = 0] = py, [az = 0, bz = 0, cz = 0] = pz;
        if (Math.min(ax, bx, cx) > spanM || Math.max(ax, bx, cx) < -spanM || Math.min(az, bz, cz) > spanM || Math.max(az, bz, cz) < -spanM) continue;
        if (Math.min(ay, by, cy) > maxY || Math.max(ay, by, cy) < minY) continue;
        const facing = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
        if (Math.abs(facing) < 1e-12 || facing * up < 0) continue;
        for (let e = 0; e < 3; e++) {
          const n = (e + 1) % 3;
          const sx = px[e] ?? 0, sy = py[e] ?? 0, sz = pz[e] ?? 0;
          const ex = (px[n] ?? 0) - sx, ey = (py[n] ?? 0) - sy, ez = (pz[n] ?? 0) - sz;
          const across = sx * ez - sz * ex;
          for (let way = 0; way < WAYS; way++) {
            const dx = COS[way] ?? 0, dz = SIN[way] ?? 0;
            const slant = dx * ez - dz * ex;
            if (Math.abs(slant) < 1e-12) continue;
            const distance = across / slant;
            if (distance < 0 || distance >= (near[way] ?? 0)) continue;
            const along = (sx * dz - sz * dx) / slant;
            const height = sy + along * ey;
            if (along >= 0 && along <= 1 && height >= minY && height <= maxY) {
              near[way] = distance;
              heights[way] = height;
            }
          }
        }
      }
    });
  }
  return between(near, heights, spanM);
}

/** Two or three points must surround the middle, each no further than `spanM` from the others. */
function between(near: Float64Array, heights: Float64Array, spanM: number): number | null {
  const height = (way: number) => heights[way % WAYS] ?? -Infinity;
  const half = WAYS / 2;
  const far = (way: number) => near[way % WAYS] ?? Infinity;
  const close = (a: number, b: number) => {
    const [da, db] = [far(a), far(b)];
    return da * da + db * db - 2 * da * db * (COS[Math.abs(a - b) % WAYS] ?? 1) <= spanM * spanM;
  };
  for (let a = 0; a < half; a++) if (far(a) + far(a + half) <= spanM) return Math.max(height(a), height(a + half));
  for (let a = 0; a < WAYS; a++) {
    if (far(a) > spanM) continue;
    for (let b = a + 1; b < a + half; b++) {
      if (far(b) > spanM || !close(a, b)) continue;
      for (let c = a + half + 1; c < b + half; c++) if (far(c) <= spanM && close(a, c) && close(b, c)) return Math.max(height(a), height(b), height(c));
    }
  }
  return null;
}
