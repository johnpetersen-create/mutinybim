import * as THREE from "three";
import { ifcPlacementToScene, toColumnMajor, type Mat4Rows } from "./coords";

/**
 * Put a linked model where its link placement says: first back into the
 * file's own coordinates (`toIfc` undoes the importer's recentring), then the
 * placement (none means the file's origin). It sets the whole transform, so
 * placing it again (after a move) never adds to the old placement.
 */
export function placeReference(object: THREE.Object3D, ifcPlacement: Mat4Rows | undefined, toIfc: THREE.Matrix4): void {
  const placement = ifcPlacement ? new THREE.Matrix4().fromArray(toColumnMajor(ifcPlacementToScene(ifcPlacement))) : new THREE.Matrix4();
  object.matrix.copy(placement.multiply(toIfc));
  object.matrix.decompose(object.position, object.quaternion, object.scale);
  object.updateMatrixWorld(true);
}
