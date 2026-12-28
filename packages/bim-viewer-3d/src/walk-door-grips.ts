import * as THREE from "three";
import type { GripBox } from "@permitzip/bim-kernel";

const boxOf = ({ min, max }: THREE.Box3): GripBox => ({ min: [min.x, min.y, min.z], max: [max.x, max.y, max.z] });

/** A door's leaf in the axes its grips are given in, as `outerPart` is. */
export function leafBox(leaf: THREE.Box3, axes: THREE.Matrix4): GripBox {
  return boxOf(leaf.clone().applyMatrix4(axes));
}

/**
 * The outer half of a piece on one face of a leaf (Y is the axis off the face,
 * `side` the way the face looks along it). A lever is often drawn in one body
 * with its neck, its rose and the lever behind the door, and what stands out
 * furthest is what a hand takes. Null when it is not on this face.
 */
export function outerPart(piece: THREE.BufferGeometry, axes: THREE.Matrix4, leaf: GripBox, side: 1 | -1): GripBox | null {
  const surface = side > 0 ? leaf.max[1] : -leaf.min[1];
  const position = piece.getAttribute("position");
  const p = new THREE.Vector3();
  let outer = -Infinity;
  for (let i = 0; i < position.count; i++) outer = Math.max(outer, p.fromBufferAttribute(position, i).applyMatrix4(axes).y * side);
  if (outer - surface < 1) return null;
  const from = (outer + surface) / 2;
  const box = new THREE.Box3();
  for (let i = 0; i < position.count; i++) if (p.fromBufferAttribute(position, i).applyMatrix4(axes).y * side >= from) box.expandByPoint(p);
  // Only its front may have corners out here. It is taken to be as deep as it is thin.
  const deep = Math.min(outer - surface, Math.max(box.max.y - box.min.y, Math.min(box.max.x - box.min.x, box.max.z - box.min.z)));
  if (side > 0) box.min.y = outer - deep;
  else box.max.y = deep - outer;
  return boxOf(box);
}
