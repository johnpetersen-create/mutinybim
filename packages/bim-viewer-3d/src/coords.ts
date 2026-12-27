/**
 * Coordinate conventions.
 *
 * Kernel and IFC: millimetres / metres, X east, Y north, Z up.
 * Scene (three.js, as That Open Fragments renders IFC): metres, X east, Y up,
 * Z south (= -IFC Y). Everything authored in the kernel is mapped with the same
 * rule so it lands exactly on the linked IFC references.
 */

export type Vec3Tuple = readonly [number, number, number];
/** Row-major 4x4. */
export type Mat4Rows = readonly [
  readonly [number, number, number, number],
  readonly [number, number, number, number],
  readonly [number, number, number, number],
  readonly [number, number, number, number],
];

export const MM = 0.001;

/** Kernel plan point (mm) at an elevation (mm) to scene metres. */
export function kernelToScene(x: number, y: number, elevationMm: number): Vec3Tuple {
  return [x * MM, elevationMm * MM, -y * MM];
}

/** Scene metres back to a kernel point, millimetres. */
export function sceneToPoint(point: { readonly x: number; readonly y: number; readonly z: number }): { x: number; y: number; z: number } {
  return { ...sceneToKernel(point), z: point.y / MM };
}

/** Scene metres back to kernel plan millimetres (elevation dropped). */
export function sceneToKernel(point: { readonly x: number; readonly z: number }): { x: number; y: number } {
  return { x: point.x / MM, y: -point.z / MM };
}

/** Plan direction (kernel) to a rotation about the scene's up axis. */
export function planAngleToSceneYaw(dx: number, dy: number): number {
  return Math.atan2(dy, dx);
}

const IFC_TO_SCENE: Mat4Rows = [
  [1, 0, 0, 0],
  [0, 0, 1, 0],
  [0, -1, 0, 0],
  [0, 0, 0, 1],
];
const SCENE_TO_IFC: Mat4Rows = [
  [1, 0, 0, 0],
  [0, 0, -1, 0],
  [0, 1, 0, 0],
  [0, 0, 0, 1],
];

export function multiply(a: Mat4Rows, b: Mat4Rows): Mat4Rows {
  const [b0, b1, b2, b3] = b;
  // Starting each sum at 0 keeps an empty cell 0, never -0.
  const row = (r: Mat4Rows[number]): Mat4Rows[number] => [
    0 + r[0] * b0[0] + r[1] * b1[0] + r[2] * b2[0] + r[3] * b3[0],
    0 + r[0] * b0[1] + r[1] * b1[1] + r[2] * b2[1] + r[3] * b3[1],
    0 + r[0] * b0[2] + r[1] * b1[2] + r[2] * b2[2] + r[3] * b3[2],
    0 + r[0] * b0[3] + r[1] * b1[3] + r[2] * b2[3] + r[3] * b3[3],
  ];
  return [row(a[0]), row(a[1]), row(a[2]), row(a[3])];
}

/**
 * A link placement recorded by the exporter (IFC axes, metres, row-major,
 * link file -> host file) expressed in scene axes, so it can be applied to the
 * link's Fragments object directly.
 */
export function ifcPlacementToScene(ifcRows: Mat4Rows): Mat4Rows {
  return multiply(IFC_TO_SCENE, multiply(ifcRows, SCENE_TO_IFC));
}

/** Column-major flat array, the layout THREE.Matrix4.fromArray expects. */
export function toColumnMajor(rows: Mat4Rows): number[] {
  const [a, b, c, d] = rows;
  return [
    a[0], b[0], c[0], d[0],
    a[1], b[1], c[1], d[1],
    a[2], b[2], c[2], d[2],
    a[3], b[3], c[3], d[3],
  ];
}

export function transformPoint(rows: Mat4Rows, p: Vec3Tuple): Vec3Tuple {
  const at = (row: Mat4Rows[number]) => row[0] * p[0] + row[1] * p[1] + row[2] * p[2] + row[3];
  return [at(rows[0]), at(rows[1]), at(rows[2])];
}

/** A point in a reference file's own frame (IFC axes, metres) to scene metres, through that reference's placement. */
export function ifcFilePointToScene(placement: Mat4Rows | null, p: Vec3Tuple): Vec3Tuple {
  const [x, y, z] = placement ? transformPoint(placement, p) : p;
  return [x, z, -y];
}

export function isMat4Rows(value: unknown): value is Mat4Rows {
  return (
    Array.isArray(value) &&
    value.length === 4 &&
    value.every((row) => Array.isArray(row) && row.length === 4 && row.every((n) => typeof n === "number" && Number.isFinite(n)))
  );
}
