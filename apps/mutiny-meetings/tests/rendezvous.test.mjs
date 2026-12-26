import assert from "node:assert/strict";
import { test } from "node:test";
import { BoxGeometry, Mesh, PerspectiveCamera, PlaneGeometry, Vector3 } from "three";
import { DEFAULT_GAME_WALK_CONFIG, GameWalkController } from "@permitzip/bim-viewer-3d/game-runtime";
import { goToPeer } from "../src/rendezvous.js";

const { eyeHeightM, crouchEyeHeightM } = DEFAULT_GAME_WALK_CONFIG;
const peer = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, eyeHeight: eyeHeightM };
function box(x, y, z, w, h, d) {
  const mesh = new Mesh(new BoxGeometry(w, h, d));
  mesh.position.set(x, y, z);
  return mesh;
}
const floor = (y = 0) => box(0, y - 0.1, 0, 16, 0.2, 16);

function setup(...colliders) {
  const camera = new PerspectiveCamera();
  camera.position.set(6, eyeHeightM, 4);
  const walk = new GameWalkController({ cursorMode: "visible" });
  walk.start(camera, null, () => colliders);
  return { walk, camera };
}

test("the walker faces a crouching peer on the correct storey and keeps its own controls", () => {
  const { walk, camera } = setup(floor(), floor(4), box(4, 2, 0, 0.2, 7, 16));
  const pose = { ...peer, eyeHeight: crouchEyeHeightM, y: 4 };
  const builds = walk.colliderBuild();
  walk.setSpeedScale(1.5);
  assert.ok(goToPeer(walk, camera, pose));
  walk.step(1 / 60);
  assert.ok(Math.abs(walk.standingAt().y - 4) < 1e-5);
  assert.equal(walk.pose().eyeHeight, eyeHeightM);
  assert.equal(walk.getSpeedScale(), 1.5);
  assert.equal(walk.colliderBuild(), builds);
  const direction = new Vector3(0, 4 + crouchEyeHeightM, 0).sub(camera.position);
  assert.ok(direction.length() > 1);
  assert.ok(camera.getWorldDirection(new Vector3()).dot(direction.normalize()) > 0.999);
});

test("tries another side when a low obstruction overlaps the first landing", () => {
  const { walk, camera } = setup(floor(), box(0.21, 0.65, -1.6, 0.05, 0.1, 0.2));
  assert.ok(goToPeer(walk, camera, peer));
  assert.ok(Math.abs(camera.position.x) > 0.5);
});

test("refuses an obstructed view even from the back of a one-sided wall", () => {
  const wall = new Mesh(new PlaneGeometry(10, 3));
  wall.position.set(0, 1.5, -0.6);
  const { walk, camera } = setup(box(0, -0.1, -0.8, 0.9, 0.2, 2.8), wall);
  const original = walk.pose();
  assert.equal(goToPeer(walk, camera, peer), false);
  assert.deepEqual(walk.pose(), original);
  wall.visible = false;
  assert.ok(goToPeer(walk, camera, peer));
});

test("rejects low ceilings, narrow ledges and unsupported or invalid peers without moving", () => {
  for (const [pose, colliders] of [
    [peer, [floor(), box(0, 1.8, 0, 16, 0.08, 16)]],
    [peer, [box(0, -0.1, 0, 0.25, 0.2, 12)]],
    [peer, []],
    [{ ...peer, y: 3 }, [floor()]],
    [{ ...peer, eyeHeight: 0 }, [floor()]],
    [{ ...peer, yaw: NaN }, [floor()]],
    [null, [floor()]],
  ]) {
    const { walk, camera } = setup(...colliders);
    const original = walk.pose();
    assert.equal(goToPeer(walk, camera, pose), false);
    assert.deepEqual(walk.pose(), original);
  }
});

test("a paused walk cannot be resumed by a peer position", () => {
  const { walk, camera } = setup(floor());
  const before = camera.position.clone();
  walk.stop();
  assert.equal(goToPeer(walk, camera, peer), false);
  assert.equal(walk.isActive(), false);
  assert.deepEqual(camera.position, before);
});
