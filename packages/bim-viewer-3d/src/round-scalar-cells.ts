// SPDX-License-Identifier: Apache-2.0
import * as THREE from "three";
import { kernelToScene, MM, type Vec3Tuple } from "./coords";

/** A finite cylindrical sample in model coordinates. Axis is a direction,
 * independent of length. The scalar band is constant over this one cell. */
export interface RoundScalarCell {
  readonly centerMm: Vec3Tuple;
  readonly axis: Vec3Tuple;
  readonly diameterMm: number;
  readonly lengthMm: number;
  readonly band: number;
}

function valid(cell: RoundScalarCell) {
  return cell.centerMm.length === 3 && cell.centerMm.every(Number.isFinite) &&
    cell.axis.length === 3 && cell.axis.every(Number.isFinite) && cell.axis.some(n => n !== 0) &&
    Number.isFinite(cell.lengthMm) && cell.lengthMm > 0 &&
    Number.isFinite(cell.diameterMm) && cell.diameterMm > 0 &&
    Number.isInteger(cell.band) && cell.band >= 0 && cell.band <= 7;
}

// Draw after the regular grid, before its markers. Keep depth among the
// cylinders. The viewer has already cleared the building's depth buffer.
function batch(capacity: number) {
  const material = new THREE.ShaderMaterial({
    transparent: true, toneMapped: false, clipping: true, side: THREE.DoubleSide, forceSinglePass: true,
    vertexShader: /* glsl */ `
      #include <clipping_planes_pars_vertex>
      varying vec3 vColor, vNormal, vEye;
      void main() {
        vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.);
        gl_Position = projectionMatrix * mvPosition;
        // Cylinder sides scale equally in X and Z. Cap normals lie on Y.
        vNormal = normalize(normalMatrix * mat3(instanceMatrix) * normal);
        vEye = -mvPosition.xyz;
        vColor = instanceColor;
        #include <clipping_planes_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <clipping_planes_pars_fragment>
      varying vec3 vColor, vNormal, vEye;
      void main() {
        #include <clipping_planes_fragment>
        vec3 eye = isOrthographic ? vec3(0., 0., 1.) : normalize(vEye);
        float facing = abs(dot(normalize(vNormal), eye));
        gl_FragColor = vec4(vColor * (.32 + .68 * facing), 1.);
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(.5, .5, 1, 16), material, capacity);
  mesh.renderOrder = 1;
  mesh.frustumCulled = false;
  return mesh;
}

function extent(axis: number, halfLength: number, radius: number) {
  return halfLength * Math.abs(axis) + radius * Math.sqrt(Math.max(0, 1 - axis * axis));
}

/** One draw for all visible cells, no connections inferred between samples. */
export class RoundScalarCells {
  readonly bounds = new THREE.Box3();
  private mesh?: ReturnType<typeof batch>;

  constructor(private readonly scene: THREE.Scene) {}

  update(cells: readonly RoundScalarCell[], colors: readonly string[]) {
    if (cells.length > 4096 || !cells.every(valid)) throw Error("Invalid round scalar cells.");
    this.bounds.makeEmpty();
    if (!cells.length) return this.dispose();
    if (!this.mesh || cells.length > this.mesh.instanceMatrix.count) {
      this.dispose();
      this.mesh = batch(cells.length);
      this.scene.add(this.mesh);
    }
    const mesh = this.mesh;
    const center = new THREE.Vector3(), axis = new THREE.Vector3(), scale = new THREE.Vector3();
    const corner = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), rotation = new THREE.Quaternion(), matrix = new THREE.Matrix4();
    const palette = colors.map(color => new THREE.Color(color));
    mesh.count = 0;
    for (const cell of cells) {
      const { centerMm, diameterMm, lengthMm, band } = cell;
      const [x, y, z] = cell.axis;
      const peak = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
      axis.set(x / peak, z / peak, -y / peak).normalize();
      center.set(...kernelToScene(...centerMm));
      const length = lengthMm * MM, diameter = diameterMm * MM;
      // Frame all sampled locations even at a time when every band is zero.
      scale.set(extent(axis.x, length / 2, diameter / 2), extent(axis.y, length / 2, diameter / 2),
        extent(axis.z, length / 2, diameter / 2));
      this.bounds.min.min(corner.subVectors(center, scale));
      this.bounds.max.max(corner.addVectors(center, scale));
      const color = palette[band - 1];
      if (!color) continue;
      rotation.setFromUnitVectors(up, axis);
      mesh.setMatrixAt(mesh.count, matrix.compose(center, rotation, scale.set(diameter, length, diameter)));
      mesh.setColorAt(mesh.count++, color);
    }
    mesh.visible = mesh.count > 0;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  dispose() {
    if (!this.mesh) return;
    this.scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.dispose();
    this.mesh = undefined;
  }
}
