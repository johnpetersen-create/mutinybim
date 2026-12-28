import * as THREE from "three";

/**
 * An arm or a leg of two bones, bent so its end lands on a point. Both bones
 * hang along -Y in their own frame, and the lower one turns about X at the
 * upper one's end.
 */
export interface Limb {
  readonly upper: THREE.Object3D;
  readonly lower: THREE.Object3D;
  readonly upperM: number;
  readonly lowerM: number;
  /** 1 bends the way an elbow does (the end comes forward, -Z), -1 the way a knee does. */
  readonly bends: 1 | -1;
}

const TOWARD = new THREE.Vector3();
const HINGE = new THREE.Vector3();
const THIRD = new THREE.Vector3();
const GOAL = new THREE.Matrix4();
const OWN = new THREE.Matrix4();
const TURN = new THREE.Quaternion();
const X = new THREE.Vector3(1, 0, 0);

/**
 * Bend a limb toward `at` (in the frame its upper bone hangs in), with its
 * joint out toward `pole`, as far as `weight` says from where it is now. A
 * point out of reach is pointed at with the limb straight.
 */
export function reachWith({ upper, lower, upperM, lowerM, bends }: Limb, at: THREE.Vector3, pole: THREE.Vector3, weight: number): void {
  TOWARD.subVectors(at, upper.position);
  const far = THREE.MathUtils.clamp(TOWARD.length(), Math.abs(upperM - lowerM) + 0.02, (upperM + lowerM) * 0.998);
  TOWARD.normalize();
  const bend = bends * (Math.PI - Math.acos(THREE.MathUtils.clamp((upperM * upperM + lowerM * lowerM - far * far) / (2 * upperM * lowerM), -1, 1)));
  // The frame of the way to the point, the hinge and what is left, first as the limb has it and then as it should be.
  THIRD.set(0, -upperM - lowerM * Math.cos(bend), -lowerM * Math.sin(bend)).normalize();
  OWN.makeBasis(THIRD, X, HINGE.crossVectors(THIRD, X));
  HINGE.crossVectors(pole, TOWARD).multiplyScalar(bends);
  if (HINGE.lengthSq() < 1e-8) HINGE.copy(X);
  HINGE.addScaledVector(TOWARD, -HINGE.dot(TOWARD)).normalize();
  GOAL.makeBasis(TOWARD, HINGE, THIRD.crossVectors(TOWARD, HINGE)).multiply(OWN.transpose());
  upper.quaternion.slerp(TURN.setFromRotationMatrix(GOAL), weight);
  lower.quaternion.slerp(TURN.setFromAxisAngle(X, bend), weight);
}
