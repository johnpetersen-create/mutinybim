import assert from "node:assert/strict";
import { test } from "node:test";
import { BoxGeometry, Mesh, PerspectiveCamera, Scene } from "three";
import {
  DEFAULT_GAME_WALK_CONFIG,
  GameWalkController,
  WalkTogether,
} from "@permitzip/bim-viewer-3d/game-runtime";
import { MAX_PROJECT_DIAGONAL_M, readPose, stageReach } from "../pose.ts";
import { createRooms } from "../room.ts";
import { goToPeer } from "../src/rendezvous.js";

function warehouse() {
  const post = createRooms();
  const { room, host } = post("create", {});
  const slab = new Mesh(new BoxGeometry(16, 0.2, 250));
  slab.position.set(0, -0.1, -125);
  const reach = stageReach("project", Math.hypot(16, 0.2, 250));
  function join(name, key) {
    const { id, ticket } = post("join", { name, room, host: key });
    const walk = new GameWalkController();
    const camera = new PerspectiveCamera();
    walk.start(camera, null, () => [slab]);
    const roster = new WalkTogether(
      new Scene(),
      () => {},
      () => {},
    );
    return { id, ticket, room, walk, camera, roster };
  }
  const first = join("One", host);
  const { stage } = post("stage", {
    room,
    host,
    id: first.id,
    ticket: first.ticket,
    stage: "project",
  });
  const second = join("Two");
  function poll({ id, ticket }, pose, place = stage) {
    return post("sync", { room, id, ticket, pose, stage: place, signals: [], ack: 0, muted: true });
  }
  return { first, second, poll, reach };
}

test("two walkers cross the 200 m line in both directions on a 250 m warehouse floor", () => {
  const { first, second, poll, reach } = warehouse();
  for (const [sender, receiver, points] of [
    [first, second, [-199, -200, -201, -247]],
    [second, first, [-247, -201, -200, -199]],
  ]) {
    for (const z of points) {
      sender.camera.position.set(0, DEFAULT_GAME_WALK_CONFIG.eyeHeightM, z);
      sender.camera.rotation.y = 3 * Math.PI;
      sender.walk.resetFromCamera();
      const sent = sender.walk.pose();
      // The direct and relayed paths each hand the same validated pose to the avatar.
      const direct = readPose(sent, reach);
      assert.deepEqual(direct, sent);
      poll(sender, sent);
      const peer = poll(receiver, receiver.walk.pose()).peers[0];
      assert.deepEqual(peer.pose, sent);
      receiver.roster.receive(peer.id, { ...peer, pose: readPose(peer.pose, reach) });
      receiver.roster.step(receiver.walk, receiver.camera, 1);
      assert.ok(Math.abs(receiver.roster.group.children[0].position.z - z) < 1e-5);
      assert.ok(goToPeer(receiver.walk, receiver.camera, direct, reach));
      assert.ok(Math.abs(receiver.walk.standingAt().z - z) < 2);
    }
  }
});

test("stage bounds are separate from finite coordinate, angle and eye height checks", () => {
  const { first, second, poll, reach } = warehouse();
  const pose = { ...first.walk.pose(), yaw: -Math.PI };
  for (const value of [-201, -200, -199, 199, 200, 201]) {
    const valid = { ...pose, x: value, z: -value };
    assert.deepEqual(readPose(valid, reach), valid);
    poll(first, valid);
    assert.deepEqual(poll(second, null).peers[0].pose, valid);
    assert.equal(readPose(valid, stageReach("studio")), null);
    assert.equal(readPose(valid, stageReach("lobby")), null);
    assert.equal(readPose(valid, stageReach("project", 0)), null);
  }
  assert.equal(readPose({ ...pose, z: -400 }, reach), null);
  assert.equal(
    readPose({ ...pose, z: -MAX_PROJECT_DIAGONAL_M }, stageReach("project")).z,
    -MAX_PROJECT_DIAGONAL_M,
  );
  for (const fields of [
    { z: 1e10 },
    { y: Infinity },
    { x: NaN },
    { yaw: Math.PI + 0.01 },
    { pitch: -Math.PI },
    { eyeHeight: -1 },
    { eyeHeight: 200 },
  ]) {
    const invalid = { ...pose, ...fields };
    assert.equal(readPose(invalid, reach), null);
    poll(first, invalid);
    assert.equal(poll(second, null).peers[0].pose, null);
  }
  // During transfer the guest sends no pose. A late packet from the previous scene is ignored.
  poll(first, pose, "lobby");
  assert.equal(poll(second, null).peers[0].pose, null);
  assert.equal(poll(first, pose).peers[0].pose, null);
});
