// SPDX-License-Identifier: Apache-2.0
/** Box projection in the model's Z-up millimetres. Shared by the 3D viewer
 * and presentation renderer. Face order is top, bottom, front, back, left, right. */
export const FINISH_UV_MM = 1500;

/** Sides meeting at 45 degrees go to the first of these, whatever the last digit of their normals says. */
const TIE = 1e-3;

/** The side a triangle faces, as an index into `FACES`. */
export function finishFace(nx: number, ny: number, nz: number): number {
  const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
  const tie = TIE * (ax + ay + az);
  if (az >= ax - tie && az >= ay - tie) return nz >= 0 ? 0 : 1;
  if (ax >= ay - tie) return nx >= 0 ? 2 : 3;
  return ny >= 0 ? 4 : 5;
}

/** u to the right and v up, as someone looking at that side sees them. */
export function finishU(face: number, x: number, y: number): number {
  if (face === 3) return -y;
  if (face === 4) return -x;
  return face === 5 ? x : y;
}
export function finishV(face: number, x: number, z: number): number {
  if (face === 0) return -x;
  return face === 1 ? x : z;
}

/** One sRGB channel in [0, 1] to the linear value used for lighting. */
export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
