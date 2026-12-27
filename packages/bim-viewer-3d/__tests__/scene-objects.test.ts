/** @jest-environment node */
import * as THREE from "three";
import { holdStill, isInstancedMesh, isMesh } from "../src/scene-objects";
import { clearEmitterGroup } from "../src/scene-lighting";

test("traversal keeps the geometry and material types on ordinary and instanced meshes", () => {
  const root = new THREE.Group();
  root.add(new THREE.Mesh(), new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 2), new THREE.Line());
  const counts: number[] = [];
  root.traverse(object => {
    if (!isMesh(object)) return;
    // @ts-expect-error A misspelled geometry property must not compile.
    expect(object.geometry.boundingBx).toBeUndefined();
    if (isInstancedMesh(object)) {
      // @ts-expect-error A misspelled material method must not compile.
      expect(object.material.dispos).toBeUndefined();
      counts.push(object.count);
    } else counts.push(1);
  });
  expect(counts).toEqual([1, 2]);
});

test("clearing emitters disposes shared geometry and each material once", () => {
  const root = new THREE.Group();
  const geometry = new THREE.BoxGeometry();
  const first = new THREE.MeshBasicMaterial();
  const second = new THREE.MeshBasicMaterial();
  const disposals = [geometry, first, second].map(resource => jest.spyOn(resource, "dispose"));
  root.add(new THREE.Mesh(geometry, first), new THREE.InstancedMesh(geometry, [first, second], 2));
  clearEmitterGroup(root);
  expect(root.children).toHaveLength(0);
  for (const dispose of disposals) expect(dispose).toHaveBeenCalledTimes(1);
});

test("a still drawing lands where it was put, and later frames don't work its place out again", () => {
  const scene = new THREE.Scene(), root = new THREE.Group(), moving = new THREE.Group();
  scene.matrixAutoUpdate = root.matrixAutoUpdate = false;
  scene.add(root, moving);
  const drawn = [false, true].map(still => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    mesh.position.set(3, 1, -2);
    mesh.rotation.y = 0.7;
    const outline = new THREE.LineSegments();
    outline.position.x = 0.5;
    mesh.add(outline);
    (still ? root : moving).add(still ? holdStill(mesh) : mesh);
    return outline;
  });
  scene.updateMatrixWorld();
  expect(drawn[1]?.matrixWorld.elements).toEqual(drawn[0]?.matrixWorld.elements);
  const worked = drawn.map(outline => jest.spyOn(outline.matrixWorld, "multiplyMatrices"));
  scene.updateMatrixWorld();
  expect(worked.map(spy => spy.mock.calls.length)).toEqual([1, 0]);
  // Drawn after the first frame, it is still placed by the next.
  const late = new THREE.Mesh();
  late.position.y = 4;
  root.add(holdStill(late));
  scene.updateMatrixWorld();
  expect(late.matrixWorld.elements[13]).toBe(4);
});
