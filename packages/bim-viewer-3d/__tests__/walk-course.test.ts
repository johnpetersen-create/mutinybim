/**
 * @jest-environment node
 * @mutinybim-bare-kernel Checkpoints only need the core world coordinates.
 */
import * as THREE from "three";
import type { WalkCourse } from "@permitzip/bim-kernel";
import { WalkCourseRun } from "../src/walk-course";

const route: WalkCourse = {
  version: 1,
  radiusMm: 800,
  checkpoints: [
    { label: "Lobby", x: 1200, y: 4000, z: 3000 },
    { label: "Landing", x: 5200, y: 4000, z: 3000 },
  ],
};
const lobby = { x: 1.2, y: 3, z: -4, yaw: 0, pitch: 0, eyeHeight: 1.65 };
const landing = { ...lobby, x: 5.2 };

it("uses the player's feet on the right storey and advances only the current checkpoint", () => {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const progress = jest.fn();
  const run = new WalkCourseRun(scene, route, progress);
  expect(run.group.visible).toBe(false);
  expect(run.group.children).toHaveLength(1);
  const marker = run.group.children[0]!;
  expect(marker.position.toArray()).toEqual([1.2, 3, -4]);
  run.step(landing, camera, .1);
  run.step({ ...lobby, y: 0 }, camera, .1);
  run.step({ ...lobby, z: 4 }, camera, .1);
  expect(progress.mock.calls).toEqual([[0]]);
  run.step({ ...lobby, x: 1.9, eyeHeight: 1.1 }, camera, .1);
  expect(marker.position.toArray()).toEqual([5.2, 3, -4]);
  run.step(lobby, camera, .1);
  run.step(landing, camera, .1);
  expect(marker.visible).toBe(false);
  expect(run.step(landing, camera, .1)).toBe(false);
  expect(progress.mock.calls).toEqual([[0], [1], [2]]);
  run.reset();
  expect(marker.visible).toBe(true);
  expect(marker.position.toArray()).toEqual([1.2, 3, -4]);
  expect(progress).toHaveBeenLastCalledWith(0);
  run.dispose();
  expect(scene.children).toHaveLength(0);
});

it("moves the local NPC to the next stop only after its own player reaches the first", () => {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const course = { ...route, guide: { name: "Scout", speedMmPerSec: 1000 } };
  const progress = jest.fn();
  const first = new WalkCourseRun(scene, course, progress);
  const second = new WalkCourseRun(scene, course, jest.fn());
  const guide = first.group.getObjectByName("Course guide (NPC)")!;
  const other = second.group.getObjectByName("Course guide (NPC)")!;
  const outside = { ...lobby, z: 0 };
  first.step(outside, camera, .1);
  expect(guide.position.x).toBeCloseTo(1.2);
  for (let i = 0; i < 10; i++) {
    first.step(lobby, camera, .1);
    second.step(outside, camera, .1);
  }
  expect(guide.position.x).toBeCloseTo(2.2, 1);
  expect(other.position.x).toBeCloseTo(1.2);
  for (let i = 0; i < 60; i++) first.step(lobby, camera, .1);
  expect(guide.position.x).toBeCloseTo(5.2);
  expect(progress.mock.calls).toEqual([[0], [1]]);
  first.step(landing, camera, .1);
  expect(guide.visible).toBe(false);
  first.dispose();
  second.dispose();
  expect(scene.children).toHaveLength(0);
});

it("counts a narrow checkpoint crossed between frames on the right storey only", () => {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const progress = jest.fn();
  const run = new WalkCourseRun(scene, { ...route, radiusMm: 200 }, progress);
  try {
    // 6 m/s for a 100 ms frame. Both samples lie 300 mm from the centre.
    run.step({ ...lobby, x: 0.9, y: 0 }, camera, .1);
    run.step({ ...lobby, x: 1.5, y: 0 }, camera, .1);
    expect(progress.mock.calls).toEqual([[0]]);
    run.reset();
    run.step({ ...lobby, x: 0.9 }, camera, .1);
    expect(progress).toHaveBeenLastCalledWith(0);
    run.step({ ...lobby, x: 1.5 }, camera, .1);
    expect(progress).toHaveBeenLastCalledWith(1);
    // A teleport starts a new run without connecting the two positions.
    run.reset();
    run.step({ ...lobby, x: 0.9 }, camera, .1);
    expect(progress).toHaveBeenLastCalledWith(0);
  } finally { run.dispose(); }
});

it("keeps the ring but clears the view of a nearby destination on this floor", () => {
  const camera = new THREE.PerspectiveCamera();
  const progress = jest.fn();
  const run = new WalkCourseRun(new THREE.Scene(), route, progress);
  const marker = run.group.children[0]!;
  const [ring, diamond] = marker.children;
  // Same plan position one storey down is still far away.
  run.step({ ...lobby, y: 0 }, camera, .05);
  expect(diamond!.visible).toBe(true);
  // Outside the 800 mm scoring radius, close enough to read a door sign.
  run.step({ ...lobby, x: 2.4 }, camera, .05);
  expect(marker.visible && ring!.visible).toBe(true);
  expect(diamond!.visible).toBe(false);
  expect(progress.mock.calls).toEqual([[0]]);
  // Advancing moves the marker before measuring the distance.
  run.step(lobby, camera, .05);
  expect(diamond!.visible).toBe(true);
  expect(progress).toHaveBeenLastCalledWith(1);
  run.dispose();
});
