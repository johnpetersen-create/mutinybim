/**
 * @jest-environment node
 * @mutinybim-bare-kernel A temporary panel has no model or add-on state.
 */
import * as THREE from "three";
import { WalkThermostat } from "../src/walk-thermostat";

it("faces the camera in front of the targeted device and aims at the closest visible button", () => {
  const scene = new THREE.Scene();
  const display = new WalkThermostat(scene);
  const camera = new THREE.PerspectiveCamera(60, 1.6, .01, 100);
  camera.position.set(4, 2, 5);
  camera.rotation.set(-.35, .8, .12, "YXZ");
  camera.updateMatrixWorld();
  expect(display.group.visible).toBe(false);
  for (const side of [-1, 1]) {
    const target = camera.localToWorld(new THREE.Vector3(.1 * side, 0, -1.5));
    display.show(camera, target, "Gym", 72);
    expect(display.group.visible).toBe(true);
    expect(display.group.position.distanceTo(camera.position)).toBeLessThan(target.distanceTo(camera.position));
    display.group.updateMatrixWorld(true);
    const key = (delta: number) => {
      const { grip, frame } = display.press(delta, 0.4);
      // The finger comes at it from the walker's side.
      expect(grip.out.clone().transformDirection(frame.matrixWorld).dot(camera.getWorldDirection(new THREE.Vector3()))).toBeLessThan(-0.9);
      return grip.at.clone().applyMatrix4(frame.matrixWorld).project(camera);
    };
    const minus = key(-1);
    const plus = key(1);
    expect(minus.x).toBeLessThan(plus.x);
    expect(minus.y).toBeCloseTo(plus.y);
    expect(display.aim(camera)).toBe(-side);
    expect(display.aim(camera)).toBe(Math.abs(minus.x) < Math.abs(plus.x) ? -1 : 1);
  }
  display.hide();
  expect(display.group.visible).toBe(false);
  display.dispose();
  expect(scene.children).toHaveLength(0);
});

it("keeps the panel out of picks, the collision index and the view behind the eye", () => {
  const scene = new THREE.Scene();
  const display = new WalkThermostat(scene);
  const camera = new THREE.PerspectiveCamera();
  display.show(camera, new THREE.Vector3(0, 0, -1), "East", 74);
  scene.updateMatrixWorld();
  expect(display.group.userData.nonPickable).toBe(true);
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(), camera);
  expect(ray.intersectObject(display.group, true)).toHaveLength(0);
  display.show(camera, new THREE.Vector3(0, 0, 1), "West", 70);
  expect(display.group.visible).toBe(false);
  display.dispose();
});
