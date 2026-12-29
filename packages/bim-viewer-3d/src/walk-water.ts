// SPDX-License-Identifier: Apache-2.0
import * as THREE from "three";
import type { WalkWater } from "@permitzip/bim-kernel";

const LOCAL_UP = new THREE.Vector3(0, 0, 1);

/** Part-local mm. Solve launch velocity from the endpoints and elapsed time.
 * A short vertical stream falls. A longer flight can rise and fall at a bubbler. */
export function waterPoint(jet: WalkWater, fraction: number, out = new THREE.Vector3(), up = LOCAL_UP): THREE.Vector3 {
  const u = Math.min(1, Math.max(0, fraction));
  const [x, y, z] = jet.fromMm;
  const [a, b, c] = jet.toMm;
  return out.set(x + (a - x) * u, y + (b - y) * u, z + (c - z) * u)
    .addScaledVector(up, 4905 * jet.flightSeconds ** 2 * u * (1 - u));
}

/** One bounded draw call per open outlet. Never added to collision or picking. */
export class RunningWater {
  private readonly water: THREE.InstancedMesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  private readonly frame = new THREE.Matrix4();
  private readonly point = new THREE.Vector3();
  private readonly up: THREE.Vector3;
  private elapsed = 0;

  constructor(private readonly jet: WalkWater, mount: THREE.Matrix4, root: THREE.Object3D) {
    // Gravity stays vertical in the scene even when the part is mounted on its side.
    this.up = new THREE.Vector3(0, 1, 0).transformDirection(mount.clone().invert());
    const count = Math.min(192, Math.max(24, Math.ceil(
      (waterPoint(jet, 0).distanceTo(waterPoint(jet, 1)) + 2453 * jet.flightSeconds ** 2) / jet.diameterMm * 2)));
    this.water = new THREE.InstancedMesh(new THREE.SphereGeometry(0.5, 8, 6),
      new THREE.MeshBasicMaterial({ color: 0x90d9f7, transparent: true, opacity: 0.68, depthWrite: false }), count);
    this.water.name = "walk-running-water";
    this.water.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.water.matrixAutoUpdate = false;
    this.water.matrix.copy(mount);
    this.water.matrixWorldNeedsUpdate = true;
    this.water.raycast = () => {};
    this.water.frustumCulled = false;
    root.add(this.water);
    this.step(0);
  }

  step(seconds: number): void {
    this.elapsed = (this.elapsed + seconds) % this.jet.flightSeconds;
    const { count } = this.water;
    for (let i = 0; i < count; i++) {
      const t = (i / count + this.elapsed / this.jet.flightSeconds) % 1;
      waterPoint(this.jet, t, this.point, this.up);
      const d = this.jet.diameterMm * (0.93 + 0.09 * Math.sin(i * 2.4));
      this.water.setMatrixAt(i, this.frame.makeScale(d, d, d).setPosition(this.point));
    }
    this.water.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.water.removeFromParent();
    this.water.geometry.dispose();
    this.water.material.dispose();
    this.water.dispose();
  }
}
