/** @jest-environment jsdom */
// @mutinybim-bare-kernel — exercise the controller on synthetic colliders only.
import * as THREE from "three";
import { ColliderSpatialIndex, GameWalkController } from "../src/game-walk";

function floor(start: number, end: number, height: number) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 0.1, end - start));
  mesh.position.set(0, height - 0.05, -(start + end) / 2);
  return mesh;
}

function walk(scene: THREE.Mesh[], height: number, frames: number, fps = 60, sprint = false) {
  const camera = new THREE.PerspectiveCamera();
  camera.position.y = height + 1.65;
  const controller = new GameWalkController();
  controller.start(camera, null, () => scene);
  try {
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
    if (sprint) window.dispatchEvent(new KeyboardEvent("keydown", { code: "ShiftLeft" }));
    const heights: number[] = [];
    for (let i = 0; i < frames; i++) {
      controller.step(1 / fps);
      heights.push(camera.position.y - 1.65);
    }
    return { heights, distance: -camera.position.z };
  } finally {
    controller.stop();
  }
}

const ground = floor(-2, 12, 0);
it.each([true, false])("crosses the 61 mm landing seam in either direction (uphill %s)", uphill => {
  const start = uphill ? 3.18 : 3.35;
  const end = uphill ? 3.35 : 3.18;
  const { heights, distance } = walk([ground, floor(-1, 1, start), floor(1.061, 4, end)], start, 50);
  expect(Math.min(...heights)).toBeGreaterThan(3.17);
  expect(distance).toBeGreaterThan(2);
  expect(heights.at(-1)).toBeCloseTo(end, 3);
});

it.each([true, false])("stops at an unbridged opening (lower floor present %s)", hasGround => {
  const scene = [floor(-1, 1, 3.35), floor(2, 4, 3.35)];
  if (hasGround) scene.push(ground);
  const { heights, distance } = walk(scene, 3.35, 50);
  expect(Math.min(...heights)).toBeCloseTo(3.35);
  expect(distance).toBeGreaterThan(0.9);
  expect(distance).toBeLessThanOrEqual(1);
});

it("follows the actual support even when sprinting up multiple treads per frame", () => {
  const stairs = Array.from({ length: 16 }, (_, i) => floor(i * 0.26, (i + 1) * 0.26, (i + 1) * 0.18));
  const { heights, distance } = walk([ground, ...stairs, floor(4.16, 12, 3.06)], 0, 12, 10, true);
  expect(distance).toBeGreaterThan(6);
  expect(heights.at(-1)).toBeCloseTo(3.06, 3);
});

describe.each([[10, false], [30, false], [60, false], [10, true], [60, true]])("at %i fps (sprint %s)", (fps, sprint) => {
  it.each([0.02, 0.06, 0.1])("crosses a %f m seam", (gap) => {
    const { heights, distance } = walk([ground, floor(-1, 1, 3.35), floor(1 + gap, 9, 3.35)], 3.35, fps, fps, sprint);
    expect(distance).toBeGreaterThan(2);
    expect(Math.min(...heights)).toBeCloseTo(3.35);
  });

  it.each([0.14, 0.17, 0.23])("stops at a %f m gap", (gap) => {
    const { heights, distance } = walk([ground, floor(-1, 1, 3.35), floor(1 + gap, 9, 3.35)], 3.35, fps, fps, sprint);
    expect(distance).toBeLessThanOrEqual(1);
    expect(Math.min(...heights)).toBeCloseTo(3.35);
  });
});

it("looks at no more of the model in a second at 10 fps than at 60", () => {
  const query = jest.spyOn(ColliderSpatialIndex.prototype, "query");
  const rays = jest.spyOn(ColliderSpatialIndex.prototype, "forRays");
  try {
    const looks = (frames: number, fps: number) => {
      query.mockClear();
      rays.mockClear();
      walk([ground], 0, frames, fps, true);
      expect(rays.mock.calls.length).toBeGreaterThan(0);
      return query.mock.calls.length + rays.mock.calls.length;
    };
    expect(looks(20, 10)).toBeLessThanOrEqual(looks(120, 60));
    // A stall of ten seconds costs no more than a quarter of one.
    expect(looks(5, 0.1)).toBe(looks(5, 4));
  } finally {
    rays.mockRestore();
    query.mockRestore();
  }
});
