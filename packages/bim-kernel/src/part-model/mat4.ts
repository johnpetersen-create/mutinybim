import type { Mat4Tuple, TriangleMesh, Vec3Tuple } from "@permitzip/bim-geometry";

// These helpers mirror bim-geometry/src/program.ts and keep the kernel free of its runtime imports.
export const IDENTITY_MAT4: Mat4Tuple = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** The product a · b of two column-major affine matrices (apply b, then a). */
export function mulMat4(a: Mat4Tuple, b: Mat4Tuple): Mat4Tuple {
  // Written out: a figure that moves multiplies one for every body it has, every frame.
  // From 0, so a product of nothing is never a negative 0.
  return [
    0 + a[0] * b[0] + a[4] * b[1] + a[8] * b[2] + a[12] * b[3], 0 + a[1] * b[0] + a[5] * b[1] + a[9] * b[2] + a[13] * b[3], 0 + a[2] * b[0] + a[6] * b[1] + a[10] * b[2] + a[14] * b[3], 0 + a[3] * b[0] + a[7] * b[1] + a[11] * b[2] + a[15] * b[3],
    0 + a[0] * b[4] + a[4] * b[5] + a[8] * b[6] + a[12] * b[7], 0 + a[1] * b[4] + a[5] * b[5] + a[9] * b[6] + a[13] * b[7], 0 + a[2] * b[4] + a[6] * b[5] + a[10] * b[6] + a[14] * b[7], 0 + a[3] * b[4] + a[7] * b[5] + a[11] * b[6] + a[15] * b[7],
    0 + a[0] * b[8] + a[4] * b[9] + a[8] * b[10] + a[12] * b[11], 0 + a[1] * b[8] + a[5] * b[9] + a[9] * b[10] + a[13] * b[11], 0 + a[2] * b[8] + a[6] * b[9] + a[10] * b[10] + a[14] * b[11], 0 + a[3] * b[8] + a[7] * b[9] + a[11] * b[10] + a[15] * b[11],
    0 + a[0] * b[12] + a[4] * b[13] + a[8] * b[14] + a[12] * b[15], 0 + a[1] * b[12] + a[5] * b[13] + a[9] * b[14] + a[13] * b[15], 0 + a[2] * b[12] + a[6] * b[13] + a[10] * b[14] + a[14] * b[15], 0 + a[3] * b[12] + a[7] * b[13] + a[11] * b[14] + a[15] * b[15],
  ];
}

/** A point moved by a column-major affine matrix. */
export function applyMat4(m: Mat4Tuple, p: Vec3Tuple): Vec3Tuple {
  return [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]];
}

const EMPTY_MESH: Pick<TriangleMesh, "bounds"> = {
  bounds: { min: [0, 0, 0], max: [0, 0, 0] },
};

/** Bounds of a position array. */
export function meshBounds(positions: Float32Array): TriangleMesh["bounds"] {
  if (positions.length === 0) return EMPTY_MESH.bounds;
  let x0 = Infinity;
  let y0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let z1 = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i] ?? 0;
    const y = positions[i + 1] ?? 0;
    const z = positions[i + 2] ?? 0;
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (z < z0) z0 = z;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
    if (z > z1) z1 = z;
  }
  return { min: [x0, y0, z0], max: [x1, y1, z1] };
}

/** Sixteen numbers in a list as a matrix. A missing one is 0. */
export function mat4Of(m: readonly number[]): Mat4Tuple {
  const n = (i: number) => m[i] ?? 0;
  return [n(0), n(1), n(2), n(3), n(4), n(5), n(6), n(7), n(8), n(9), n(10), n(11), n(12), n(13), n(14), n(15)];
}
