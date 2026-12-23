/** @jest-environment node */
import * as THREE from "three";
import { GameWalkController } from "../src/game-walk";
import { WalkTogether } from "../src/walk-together";

it("moves from the floor between updates, wraps turns, snaps teleports, and retires stale peers", () => {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const controller = new GameWalkController();
  const count = jest.fn();
  const share = new WalkTogether(scene, jest.fn(), count);
  const pose = { x: 1, y: 3, z: -8, yaw: 3.14, pitch: 0, eyeHeight: 1.65 };
  const person = { id: "a", name: "Avery", pose };
  share.receive("peer", person, 0);
  const body = share.group.children[0]!;
  expect(body.position.toArray()).toEqual([1, 3, -8]);
  share.receive("peer", { ...person, pose: { ...pose, x: 2, yaw: -3.14, eyeHeight: 1.15 } }, 100);
  share.step(controller, camera, .016, 116);
  expect(body.position.x).toBeGreaterThan(1);
  expect(body.position.x).toBeLessThan(2);
  expect(body.rotation.y).toBeGreaterThan(3.14);
  expect(body.scale.y).toBeLessThan(1);
  expect(count).toHaveBeenCalledTimes(1);
  share.receive("peer", { ...person, pose: { ...pose, x: 20 } }, 200);
  share.step(controller, camera, .016, 216);
  expect(body.position.x).toBe(20);
  share.step(controller, camera, .016, 4800);
  expect(share.group.children).toHaveLength(0);
  expect(count).toHaveBeenLastCalledWith(0);
  share.dispose();
  expect(scene.children).toHaveLength(0);
});

it("sends a bounded stream and a stationary heartbeat, then releases presence", () => {
  const controller = new GameWalkController();
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 1.65, 0);
  controller.start(camera, null, () => []);
  const send = jest.fn();
  const share = new WalkTogether(new THREE.Scene(), send, jest.fn());
  for (let t = 0; t <= 1000; t += 10) share.step(controller, camera, .01, t);
  expect(send.mock.calls[0]?.[0]).toMatchObject({ y: 0, eyeHeight: 1.65 });
  for (let t = 1010; t <= 1100; t += 10) share.step(controller, camera, .01, t);
  expect(send).toHaveBeenCalledTimes(2);
  for (let t = 1110; t <= 2110; t += 10) {
    camera.position.x += .03;
    share.step(controller, camera, .01, t);
  }
  expect(send.mock.calls.length).toBeLessThanOrEqual(14);
  expect(send.mock.calls.length).toBeGreaterThan(10);
  share.dispose();
  expect(send).toHaveBeenLastCalledWith(null);
  controller.stop();
});

it("publishes a stationary interaction once on the next sample, never again on a heartbeat", () => {
  const controller = new GameWalkController();
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 1.65, 0);
  controller.start(camera, null, () => []);
  const send = jest.fn();
  const open = { id: "entry", kind: "door" as const, value: 1, seq: 0 };
  let pending: typeof open | undefined;
  const share = new WalkTogether(new THREE.Scene(), send, jest.fn(), () => pending);
  share.step(controller, camera, .01, 0);
  pending = open;
  share.step(controller, camera, .01, 10);
  expect(send).toHaveBeenCalledTimes(1);
  share.step(controller, camera, .01, 100);
  expect(send).toHaveBeenLastCalledWith({ ...controller.pose(), action: open });
  share.step(controller, camera, .01, 200);
  expect(send).toHaveBeenCalledTimes(2);
  share.step(controller, camera, .01, 1100);
  expect(send).toHaveBeenCalledTimes(3);
  expect(send).toHaveBeenLastCalledWith(controller.pose());
  pending = { ...open, value: 0, seq: 1 };
  share.step(controller, camera, .01, 1200);
  expect(send).toHaveBeenLastCalledWith({ ...controller.pose(), action: pending });
  share.dispose();
  controller.stop();
});

it("applies the newest interaction per connection once without echoing it", () => {
  const send = jest.fn();
  const receive = jest.fn();
  const share = new WalkTogether(new THREE.Scene(), send, jest.fn(), undefined, receive);
  const pose = { x: 1, y: 3, z: -8, yaw: 1.4, pitch: 0, eyeHeight: 1.65 };
  const action = { id: "office", kind: "thermostat" as const, value: 71, seq: 9 };
  const peer = { id: "a", name: "Avery", pose: { ...pose, action } };
  share.receive("one", peer, 0);
  share.receive("one", peer, 1);
  share.receive("one", { ...peer, pose: { ...pose, action: { ...action, seq: 8 } } }, 2);
  expect(receive).toHaveBeenCalledTimes(1);
  expect(receive).toHaveBeenCalledWith(action, pose);
  share.receive("two", peer, 3);
  expect(receive).toHaveBeenCalledTimes(2);
  share.receive("one", null);
  share.receive("one", peer, 4);
  expect(receive).toHaveBeenCalledTimes(3);
  expect(send).not.toHaveBeenCalled();
  share.dispose();
});
