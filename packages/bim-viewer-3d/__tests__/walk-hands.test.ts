/** @mutinybim-bare-kernel Local first-person overlay geometry. */
import * as THREE from "three";
import { WalkHands } from "../src/walk-hands";

function rig() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 1.6, 0.05, 100);
  camera.position.set(12, 3, 5);
  camera.lookAt(0, 1, 0);
  const hands = new WalkHands(scene);
  const mesh = hands.group.children[0];
  if (!(mesh instanceof THREE.InstancedMesh)) throw new Error("Expected one instanced overlay");
  const pose = (dt = 0, moving = false) => {
    hands.step(camera, dt, moving);
    scene.updateMatrixWorld();
    const matrix = new THREE.Matrix4();
    return Array.from({ length: mesh.count }, (_, i) => {
      mesh.getMatrixAt(i, matrix);
      return new THREE.Vector3(0, 0.5, 0).applyMatrix4(matrix).applyMatrix4(mesh.matrixWorld).project(camera);
    });
  };
  return { hands, scene, camera, mesh, pose };
}

test("gloves stay on screen at the same size as the camera moves and zooms", () => {
  const { camera, pose } = rig();
  const rest = pose();
  camera.position.set(0, 8, -10);
  camera.lookAt(1, 2, 3);
  camera.fov = 90;
  camera.near = 0.2;
  camera.updateProjectionMatrix();
  pose().forEach((point, i) => {
    expect(point.x).toBeCloseTo(rest[i]!.x);
    expect(point.y).toBeCloseTo(rest[i]!.y);
    expect(point.z).toBeGreaterThan(-1);
  });
  expect(rest.some(point => point.x > 0.5 && point.y > -1)).toBe(true);
  expect(rest.some(point => point.x < -0.5 && point.y > -1)).toBe(true);
});

test.each([-0.35, 0.35])("an index fingertip presses the control at projected x = %s and retracts", x => {
  const { hands, camera, pose } = rig();
  const rest = pose();
  const aim = new THREE.Vector3(x, 0.24, 0.9);
  hands.reach("press", aim.clone().unproject(camera));
  const contact = pose(0.26);
  expect(contact.some(p => Math.hypot(p.x - aim.x, p.y - aim.y) < 1e-5)).toBe(true);
  contact.forEach((p, i) => {
    if (rest[i]!.x * x < 0) expect(p).toEqual(rest[i]);
  });
  expect(pose(0.41)).toEqual(rest);
});

test("the hand grasps, turns and pushes, then returns to rest", () => {
  const { hands, camera, pose } = rig();
  const rest = pose();
  hands.reach("door", new THREE.Vector3(-0.25, 0.15, 0.9).unproject(camera));
  const contact = pose(0.26);
  expect(contact.some(p => p.y > 0)).toBe(true);
  const turn = pose(0.16);
  expect(turn).not.toEqual(contact);
  expect(pose(0.23)).not.toEqual(turn);
  expect(pose(0.31)).toEqual(rest);
});

test("walking bobs the hands and turning away cancels an unreachable target", () => {
  const { hands, camera, pose } = rig();
  const rest = pose();
  expect(pose(0.1, true)).not.toEqual(rest);
  hands.reach("door", new THREE.Vector3(0, 0, 0.9).unproject(camera));
  camera.rotateY(Math.PI);
  pose(0.12);
  camera.rotateY(-Math.PI);
  pose(0.2).forEach((p, i) => expect(p.distanceTo(rest[i]!)).toBeLessThan(0.002));
});

test("gloves cannot receive model picks and dispose releases the overlay", () => {
  const { scene, camera, pose, hands, mesh } = rig();
  const point = pose().find(p => p.y > -1)!;
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(point.x, point.y), camera);
  expect(ray.intersectObjects(scene.children)).toHaveLength(0);
  const release = jest.spyOn(mesh.geometry, "dispose");
  hands.dispose();
  expect(scene.children).toHaveLength(0);
  expect(release).toHaveBeenCalled();
});

test("a hand looks smaller the farther it reaches, and is full size again at rest", () => {
  const { hands, camera, pose, mesh } = rig();
  const rest = pose();
  const size = (metres: number) => {
    hands.reach("door", new THREE.Vector3(-0.1, 0, -metres).applyMatrix4(camera.matrixWorld));
    pose(0.3);
    const matrix = new THREE.Matrix4();
    // Any one pad of the reaching hand's palm.
    mesh.getMatrixAt(8, matrix);
    const scale = matrix.getMaxScaleOnAxis();
    pose(1);
    return scale;
  };
  expect(size(2)).toBeLessThan(size(1));
  expect(size(1)).toBeLessThan(size(0.5));
  expect(pose()).toEqual(rest);
});
