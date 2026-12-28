// SPDX-License-Identifier: Apache-2.0
/** Where a part's 3D file stands. Every way of drawing one asks here, so they all put it in the same place. */
import * as THREE from "three";
import { mountPoint, type PartMount, type PartVisualAsset, type Vec3 } from "@permitzip/bim-kernel";
import { MM } from "./coords";

export interface VisualAssetPlacement {
  /** The part's own point, scene metres. */
  readonly position: readonly [number, number, number];
  /** Its turn in plan, radians. */
  readonly yawRad: number;
  /** How it sits, where that isn't the way its type is drawn. */
  readonly mount?: PartMount | undefined;
}

/** A part's own frame has Z up. The scene has Y up. */
const inScene = ([x, y, z]: Vec3) => new THREE.Vector3(x, z, -y);
const turns = new Map<PartMount, THREE.Quaternion>();

function turnOf(mount: PartMount): THREE.Quaternion {
  let turn = turns.get(mount);
  if (!turn) {
    const [x, y, z] = [mountPoint(mount, [1, 0, 0]), mountPoint(mount, [0, 0, 1]), mountPoint(mount, [0, -1, 0])];
    turns.set(mount, (turn = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(inScene(x), inScene(y), inScene(z)))));
  }
  return turn;
}

/** Stand `holder` where the part does. */
export function placeAsPart(holder: THREE.Object3D, { position, yawRad, mount }: VisualAssetPlacement): void {
  holder.position.set(...position);
  holder.rotation.set(0, yawRad, 0);
  if (mount) holder.quaternion.multiply(turnOf(mount));
}

/** Set `frame` in the part's own frame the way its type says. */
export function placeInPart(frame: THREE.Object3D, { offsetMm, rotationDeg, scale = 1 }: PartVisualAsset): void {
  if (offsetMm) frame.position.set(offsetMm[0] * MM, offsetMm[2] * MM, -offsetMm[1] * MM);
  if (rotationDeg) frame.rotation.set(...(rotationDeg.map(THREE.MathUtils.degToRad) as [number, number, number]));
  if (Number.isFinite(scale) && scale > 0) frame.scale.setScalar(scale);
}
