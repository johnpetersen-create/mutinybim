/** @jest-environment node */
import * as THREE from "three";
import { staticMeshes } from "../src/static-batch";

function rows() {
  return Array.from({ length: 64 }, (_, i) =>
    new THREE.BoxGeometry(.1, 1, .1, 2, 2, 2).translate(.1 + (i >> 1) * .15, 0, i % 2 ? -12 : 12));
}

it("culls the far row of the same finish without taking it out of the walk or the reverse view", () => {
  const material = new THREE.MeshStandardMaterial();
  const shapes = rows();
  const meshes = staticMeshes(shapes, material);
  const camera = new THREE.PerspectiveCamera(70, 1, .1, 50);
  const frustum = new THREE.Frustum();
  const visible = (z: number) => {
    camera.lookAt(0, 0, z);
    camera.updateMatrixWorld();
    frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    return meshes.filter((mesh) => frustum.intersectsObject(mesh));
  };
  expect(meshes).toHaveLength(2);
  expect(meshes.every((mesh) => mesh.material === material && !mesh.matrixAutoUpdate)).toBe(true);
  for (const z of [-12, 12]) {
    const seen = visible(z);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.geometry.index?.count).toBe(32 * shapes[0]!.index!.count);
    const ray = new THREE.Raycaster(new THREE.Vector3(.1, 2, -z), new THREE.Vector3(0, -1, 0));
    const hit = ray.intersectObjects(meshes)[0]!;
    expect(hit.point.y).toBeCloseTo(.5);
    expect(seen).not.toContain(hit.object);
  }
});

it("keeps transparent pieces in their original order and small finishes in one draw", () => {
  const shapes = rows();
  const glass = new THREE.MeshStandardMaterial({ transparent: true });
  const panes = staticMeshes(shapes, glass);
  expect(panes).toHaveLength(1);
  const merged = panes[0]!.geometry.getAttribute("position");
  const stride = shapes[0]!.getAttribute("position").count;
  expect(merged.count).toBe(stride * shapes.length);
  shapes.forEach((shape, i) => expect(merged.getZ(i * stride)).toBe(shape.getAttribute("position").getZ(0)));
  expect(staticMeshes(shapes.slice(0, 4), new THREE.MeshBasicMaterial())).toHaveLength(1);
  expect(staticMeshes(shapes.map(() => new THREE.BoxGeometry()), new THREE.MeshBasicMaterial())).toHaveLength(1);
});
