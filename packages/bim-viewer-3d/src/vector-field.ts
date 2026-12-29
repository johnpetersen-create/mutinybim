// SPDX-License-Identifier: Apache-2.0
import * as THREE from "three";
import { kernelToScene, MM, type Vec3Tuple } from "./coords";

/** A direction symbol at a fixed sample, in kernel axes. Zero has no direction. */
export interface VectorSymbol {
  readonly centerMm: Vec3Tuple;
  readonly direction: Vec3Tuple;
  readonly lengthMm: number;
  readonly color: string;
}

// The local Y axis is the shaft. The centre of a glyph is the measured point.
function arrow() {
  return new THREE.LatheGeometry([
    new THREE.Vector2(0, -0.5), new THREE.Vector2(0.045, -0.5),
    new THREE.Vector2(0.045, 0.08), new THREE.Vector2(0.16, 0.08), new THREE.Vector2(0, 0.5),
  ], 10);
}

/** One draw per shape, independent of the number of samples. No model meshes or picking. */
export class VectorField {
  readonly scene = new THREE.Scene();
  private readonly material = new THREE.MeshBasicMaterial({ toneMapped: false });
  private readonly arrows: THREE.InstancedMesh;
  private readonly dots: THREE.InstancedMesh;

  constructor(readonly capacity: number) {
    this.arrows = new THREE.InstancedMesh(arrow(), this.material, capacity);
    this.dots = new THREE.InstancedMesh(new THREE.SphereGeometry(0.08, 10, 8), this.material, capacity);
    this.scene.add(this.arrows, this.dots);
  }

  update(samples: readonly VectorSymbol[]) {
    const matrix = new THREE.Matrix4(), color = new THREE.Color();
    const up = new THREE.Vector3(0, 1, 0), direction = new THREE.Vector3();
    const rotation = new THREE.Quaternion(), scale = new THREE.Vector3(), position = new THREE.Vector3();
    this.arrows.count = this.dots.count = 0;
    for (const sample of samples) {
      position.set(...kernelToScene(...sample.centerMm));
      const [x, y, z] = sample.direction;
      // A dot means exactly zero. Scale before normalizing so tiny components survive squaring.
      const peak = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
      const mesh = peak === 0 ? this.dots : this.arrows;
      if (peak > 0) rotation.setFromUnitVectors(up, direction.set(x / peak, z / peak, -y / peak).normalize());
      else rotation.identity();
      matrix.compose(position, rotation, scale.setScalar(sample.lengthMm * MM));
      mesh.setColorAt(mesh.count, color.set(sample.color));
      mesh.setMatrixAt(mesh.count++, matrix);
    }
    for (const mesh of [this.arrows, this.dots]) {
      mesh.visible = mesh.count > 0;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.computeBoundingBox();
    }
  }

  bounds() {
    return new THREE.Box3().setFromObject(this.scene);
  }

  dispose() {
    for (const mesh of [this.arrows, this.dots]) {
      mesh.geometry.dispose();
      mesh.dispose();
    }
    this.material.dispose();
    this.scene.clear();
  }
}
