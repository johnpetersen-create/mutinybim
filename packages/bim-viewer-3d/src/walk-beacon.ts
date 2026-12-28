import * as THREE from "three";
import { MM } from "./coords";

/** Where to go next in a walk: a ring on the floor and a diamond turning above it. Nothing can be picked or bumped into. */
/** Nearer than this a walker stands at the place. */
const CLOSE_M = 1.6;

export class WalkBeacon {
  readonly group = new THREE.Group();
  private readonly glow = new THREE.MeshBasicMaterial({ color: 0xffce42, toneMapped: false, side: THREE.DoubleSide });
  private readonly ring = new THREE.Mesh(new THREE.RingGeometry(.93, 1, 64), this.glow);
  private readonly diamond = new THREE.Mesh(new THREE.OctahedronGeometry(.14), this.glow);

  constructor(radiusMm: number) {
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = .025;
    this.size(radiusMm);
    this.diamond.scale.y = 1.5;
    this.ring.raycast = this.diamond.raycast = () => {};
    this.group.add(this.ring, this.diamond);
  }

  size(radiusMm: number) {
    this.ring.scale.setScalar(radiusMm * MM);
  }

  /** Turn the diamond, this high above the floor. Up close the ring is enough, and the diamond would hide what it marks. */
  step(dt: number, heightM: number, awayM = Infinity) {
    this.diamond.visible = awayM > CLOSE_M;
    this.diamond.rotation.y += dt * 1.8;
    this.diamond.position.y = heightM + Math.sin(this.diamond.rotation.y) * .08;
  }

  dispose() {
    this.group.removeFromParent();
    this.ring.geometry.dispose();
    this.diamond.geometry.dispose();
    this.glow.dispose();
  }
}
