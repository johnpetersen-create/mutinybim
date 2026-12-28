// SPDX-License-Identifier: Apache-2.0
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { holdStill } from "./scene-objects";
import { bySquare } from "./solid-batch";

// Leave small finishes in one draw. Dense scenery can afford a few more
// draws to keep distant pieces out of the camera and shadow passes.
const MIN_TRIANGLES = 1800;
const PIECES_PER_SQUARE = 40;

/** One finish, with each shape already in the same scene frame, in metres.
 * Split once at construction. Three culls each merged mesh by its actual
 * extent, so even a beam crossing several squares is drawn in full. */
export function staticMeshes(shapes: THREE.BufferGeometry[], material: THREE.Material): THREE.Mesh[] {
  const mesh = (parts: THREE.BufferGeometry[]) => holdStill(new THREE.Mesh(mergeGeometries(parts), material));
  if (!shapes.length) return [];
  // Transparent surfaces must keep their original draw and triangle order.
  if (material.transparent || shapes.length <= PIECES_PER_SQUARE) return [mesh(shapes)];
  const corners = shapes.reduce((sum, shape) => sum + (shape.index ?? shape.getAttribute("position")).count, 0);
  if (corners < MIN_TRIANGLES * 3) return [mesh(shapes)];

  const at = new THREE.Vector3();
  const pieces = shapes.map((shape) => {
    if (!shape.boundingBox) shape.computeBoundingBox();
    const center = shape.boundingBox?.getCenter(at);
    if (!center || !Number.isFinite(center.x) || !Number.isFinite(center.z)) throw new Error("Static geometry needs a finite position.");
    return { shape, solid: { center: center.toArray() } };
  });
  return bySquare(pieces, PIECES_PER_SQUARE).map((square) => mesh(square.map(({ shape }) => shape)));
}
