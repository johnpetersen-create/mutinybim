/**
 * @jest-environment node
 * @mutinybim-bare-kernel
 *
 * A walker and what guards an edge.
 */
import * as THREE from "three";
import { GameWalkController } from "../src/game-walk";

const steel = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
function box(size: readonly [number, number, number], at: readonly [number, number, number]): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), steel);
  mesh.position.set(...at);
  mesh.updateMatrixWorld(true);
  return mesh;
}
const deck = box([10, 0.1, 6], [0, 2.95, 0]);
/** A rail across the deck's edge at z = -2, its top this high above it. */
const rail = (topM: number, thickM = 0.04) => box([10, thickM, thickM], [0, 3 + topM - thickM / 2, -2]);

/** Where a person who starts on the deck and walks this way for some seconds ends up. */
function walk(scene: readonly THREE.Object3D[], over: { seconds?: number; yaw?: number; fps?: number; z?: number } = {}) {
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 4.65, over.z ?? 0);
  camera.rotation.set(0, over.yaw ?? 0, 0, "YXZ");
  const walker = new GameWalkController();
  walker.start(camera, null, () => [...scene]);
  walker.holdDirection("forward", true);
  const fps = over.fps ?? 60;
  for (let i = 0; i < (over.seconds ?? 3) * fps; i++) walker.step(1 / fps);
  const at = camera.position.clone();
  walker.stop();
  return at;
}

it.each([0.914, 0.99, 1.067, 1.07, 1.1, 1.14])("stops at a 40 mm rail %f m up, at any frame rate", (top) => {
  for (const fps of [60, 13]) {
    const { y, z } = walk([deck, rail(top)], { fps });
    expect(z).toBeGreaterThan(-1.75);
    expect(z).toBeLessThan(-1.5);
    expect(y).toBeCloseTo(4.65);
  }
  expect(walk([deck]).z).toBeLessThan(-2.5);
});

it("slides along a rail met at an angle, and out through the gap at its end", () => {
  const { x, z } = walk([deck, rail(1.07)], { yaw: -Math.PI / 4, seconds: 1.5 });
  expect(x).toBeGreaterThan(1);
  expect(z).toBeGreaterThan(-1.8);
  const short = box([4, 0.04, 0.04], [-2.5, 4.05, -2]);
  expect(walk([deck, short]).z).toBeLessThan(-2.5);
});

it("still walks up a steep stair, over a threshold and under a high rail", () => {
  const steps = Array.from({ length: 8 }, (_, i) => box([2, 0.2, 0.22], [0, 3.1 + i * 0.2, -1 - i * 0.22]));
  expect(walk([deck, ...steps], { seconds: 1.2 }).y).toBeGreaterThan(5);
  expect(walk([deck, box([10, 0.02, 0.2], [0, 3.01, -1])]).z).toBeLessThan(-2.5);
  expect(walk([deck, rail(2.2)]).z).toBeLessThan(-2.5);
});
