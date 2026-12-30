/** @jest-environment node */
import * as THREE from "three";
import { GameWalkController } from "../src/game-walk";
import { followWalkMap } from "../src/walk-map";
import { WalkTogether } from "../src/walk-together";

it("uses feet, plan north and heading, ignores heartbeats and forgets departed walkers", () => {
  const camera = new THREE.PerspectiveCamera();
  const walk = new GameWalkController();
  const pose = { x: 1, y: 4, z: -3, yaw: -Math.PI / 2, pitch: 0, eyeHeight: 1.65 };
  jest.spyOn(walk, "pose").mockReturnValue(pose);
  const report = jest.fn();
  const step = followWalkMap(report);
  const share = new WalkTogether(new THREE.Scene(), jest.fn(), jest.fn());
  const person = { id: "a", name: "Avery Lee (guest)", guest: true, pose: { ...pose, x: -5 } };
  share.receive("guest", person, 0);
  step(.1, undefined, walk, share);
  expect(report).toHaveBeenCalledWith({
    plan: null, heading: 90, at: { x: 1000, y: 3000, z: 4000 },
    others: [{ connection: "guest", name: person.name, guest: true, floor: null, at: { x: -5000, y: 3000, z: 4000 } }],
  });
  share.receive("guest", person, 1000);
  step(.1, undefined, walk, share);
  expect(report).toHaveBeenCalledTimes(1);
  share.receive("guest", { ...person, pose }, 1100);
  step(.1, undefined, walk, share);
  expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ others: [expect.objectContaining({ at: { x: 1000, y: 3000, z: 4000 } })] }));
  share.step(walk, camera, .1, 60000);
  step(.1, undefined, walk, share);
  expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ others: [] }));
  share.dispose();
});
