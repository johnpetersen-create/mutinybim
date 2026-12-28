import type { ImportPoint } from "@permitzip/bim-kernel";

/** IFC placement transforms shared by the geometry and curve readers. */
export interface Frame {
  readonly o: ImportPoint;
  readonly x: ImportPoint;
  readonly y: ImportPoint;
  readonly z: ImportPoint;
}

export const IDENTITY: Frame = { o: { x: 0, y: 0, z: 0 }, x: { x: 1, y: 0, z: 0 }, y: { x: 0, y: 1, z: 0 }, z: { x: 0, y: 0, z: 1 } };

export const add = (a: ImportPoint, b: ImportPoint): ImportPoint => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
export const mul = (a: ImportPoint, k: number): ImportPoint => ({ x: a.x * k, y: a.y * k, z: a.z * k });
export const dot = (a: ImportPoint, b: ImportPoint): number => a.x * b.x + a.y * b.y + a.z * b.z;
export const cross = (a: ImportPoint, b: ImportPoint): ImportPoint => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

/** Negative when the composed mapping reverses handedness. */
export const frameDeterminant = ({ x, y, z }: Frame): number => dot(cross(x, y), z);

/** A vector through a frame's axes (no translation). */
export function rotate(f: Frame, v: ImportPoint): ImportPoint {
  return add(add(mul(f.x, v.x), mul(f.y, v.y)), mul(f.z, v.z));
}

export function apply(f: Frame, p: ImportPoint): ImportPoint {
  return add(f.o, rotate(f, p));
}

/** `outer` then `inner`: a point in `inner`'s frame, placed by `outer`. */
export function compose(outer: Frame, inner: Frame): Frame {
  return { o: apply(outer, inner.o), x: rotate(outer, inner.x), y: rotate(outer, inner.y), z: rotate(outer, inner.z) };
}

/** The host's turn about z and offset, applied after units. */
export function hostFrame(placement: { readonly dx: number; readonly dy: number; readonly dz: number; readonly rotationDeg: number } | undefined): Frame {
  if (!placement) return IDENTITY;
  const a = (placement.rotationDeg * Math.PI) / 180;
  return { o: { x: placement.dx, y: placement.dy, z: placement.dz }, x: { x: Math.cos(a), y: Math.sin(a), z: 0 }, y: { x: -Math.sin(a), y: Math.cos(a), z: 0 }, z: { x: 0, y: 0, z: 1 } };
}
