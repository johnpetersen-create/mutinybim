/** @jest-environment node */
import * as THREE from "three";
import { GameWalkController } from "../src/game-walk";
import { WalkTogether } from "../src/walk-together";
import { HAND_ZONES, handShape, type HandZone } from "../src/walk-hand-shape";
import { WalkHands } from "../src/walk-hands";

const headHeight = (body: THREE.Object3D) => new THREE.Box3().setFromObject(body).max.y;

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
  const standing = headHeight(body);
  share.step(controller, camera, .016, 116);
  expect(body.position.x).toBeGreaterThan(1);
  expect(body.position.x).toBeLessThan(2);
  expect(body.rotation.y).toBeGreaterThan(3.14);
  // Lower eyes bend the knees, so a peer that sends no stance still crouches.
  expect(headHeight(body)).toBeLessThan(standing);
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
  expect(receive).toHaveBeenLastCalledWith(action, pose, "one");
  share.receive("two", peer, 3);
  expect(receive).toHaveBeenCalledTimes(2);
  expect(receive).toHaveBeenLastCalledWith(action, pose, "two");
  share.receive("one", null);
  share.receive("one", peer, 4);
  expect(receive).toHaveBeenCalledTimes(3);
  expect(send).not.toHaveBeenCalled();
  share.dispose();
});

it.each(["door", "thermostat", "part"] as const)("shows one visible reach for a peer's %s action, then returns to rest", kind => {
  const share = new WalkTogether(new THREE.Scene(), jest.fn(), jest.fn());
  const camera = new THREE.PerspectiveCamera();
  const controller = new GameWalkController();
  const pose = { x: 1, y: 0, z: -3, yaw: 0, pitch: -.2, eyeHeight: 1.65 };
  const person = { id: "a", name: "Avery", pose };
  const action = { id: "panel", kind, use: "switch", value: kind === "thermostat" ? 71 : 1, seq: 7 };
  const press = { ...person, pose: { ...pose, action } };
  share.receive("one", press, 0);
  const body = share.group.children[0]!;
  const hand = body.getObjectByName("Right glove")!;
  const atRest = hand.getWorldPosition(new THREE.Vector3());
  // They breathe, so rest is where someone who used nothing holds their hand.
  share.receive("two", { ...person, id: "b", pose }, 0);
  const idle = share.group.children[1]!.getObjectByName("Right glove")!;
  share.receive("one", person, 100);
  share.step(controller, camera, .3, 300);
  const extended = hand.getWorldPosition(new THREE.Vector3());
  expect(extended.z).toBeLessThan(atRest.z - .4);
  expect(extended.y).toBeGreaterThan(atRest.y + .2);
  share.receive("one", press, 320);
  for (let i = 1; i <= 7; i++) share.step(controller, camera, .1, 300 + 100 * i);
  expect(hand.getWorldPosition(new THREE.Vector3()).distanceTo(idle.getWorldPosition(new THREE.Vector3()))).toBeLessThan(.001);
  share.dispose();
});

it("accents both first-person gloves in the colour other walkers see, over the same graphite for everyone", () => {
  const scene = new THREE.Scene();
  const share = new WalkTogether(scene, jest.fn(), jest.fn());
  const pose = { x: 1, y: 0, z: -3, yaw: 0, pitch: 0, eyeHeight: 1.65 };
  const palette = new Set<number>();
  const graphite = new Set<string>();
  for (const id of ["walker-1", "guest-57"]) {
    share.receive("one", { id, name: "Avery", pose }, 0);
    const body = share.group.children[0]!;
    const shell = body.getObjectByName("Vest");
    if (!(shell instanceof THREE.Mesh) || !(shell.material instanceof THREE.MeshStandardMaterial)) throw new Error("Missing avatar shell");
    const accent = shell.material.color.getHex();
    palette.add(accent);
    for (const name of ["Left glove", "Right glove"]) {
      const glove = body.getObjectByName(name);
      if (!(glove instanceof THREE.Mesh)) throw new Error("Missing avatar glove");
      expect(glove.material).toBe(shell.material);
    }
    const hands = new WalkHands(scene, id);
    const mesh = hands.group.children[0];
    if (!(mesh instanceof THREE.SkinnedMesh)) throw new Error("Missing hands");
    const tints = mesh.geometry.getAttribute("color");
    const { zone } = handShape();
    const want = shell.material.color;
    for (const first of [0, zone.length]) {
      const lightestOf = (on: HandZone) => Array.from(zone, (z, i) => (z === on ? new THREE.Color().fromBufferAttribute(tints, first + i) : null)).filter((c) => c !== null)
        .reduce((a, b) => (b.r + b.g + b.b > a.r + a.g + a.b ? b : a));
      for (const on of [HAND_ZONES.panel, HAND_ZONES.trim, HAND_ZONES.stripe]) {
        // Shaded a little by the folds and the seams, and nowhere another hue.
        const lightest = lightestOf(on);
        const scale = (lightest.r + lightest.g + lightest.b) / (want.r + want.g + want.b);
        expect(Math.abs(scale - 1)).toBeLessThan(.15);
        for (const channel of ["r", "g", "b"] as const) expect(lightest[channel]).toBeCloseTo(want[channel] * scale, 5);
      }
      // All the rest is dark, near grey, and tells no one apart.
      const rest = [HAND_ZONES.fabric, HAND_ZONES.ink, HAND_ZONES.silver, HAND_ZONES.sleeve].map(lightestOf);
      for (const c of rest) expect(Math.max(c.r, c.g, c.b)).toBeLessThan(.2);
      graphite.add(JSON.stringify(rest));
    }
    hands.dispose();
    share.receive("one", null);
  }
  expect(palette.size).toBe(2);
  expect(graphite.size).toBe(1);
  share.dispose();
});
