// SPDX-License-Identifier: Apache-2.0
import * as THREE from "three";
import { walkWaterSchema } from "@permitzip/bim-kernel";
import { RunningWater, waterPoint } from "../src/walk-water";

const jet = walkWaterSchema.parse({
  param: "valve", fromMm: [10, 120, 260], toMm: [10, 120, 10],
  diameterMm: 8, flightSeconds: 0.15,
});

test("water leaves the outlet and falls into the basin in part-local mm", () => {
  expect(waterPoint(jet, 0).toArray()).toEqual(jet.fromMm);
  expect(waterPoint(jet, 1).toArray()).toEqual(jet.toMm);
  expect(waterPoint(jet, 0.5).z).toBeCloseTo(135 + 4905 * 0.15 ** 2 / 4);
  const bubbler = walkWaterSchema.parse({ ...jet, toMm: [10, 230, 230], flightSeconds: 0.35 });
  expect(waterPoint(bubbler, 0.5).z).toBeGreaterThan(260);
});

test("walk-only water moves with time, keeps its mount and removes its resources", () => {
  const scene = new THREE.Group();
  const mount = new THREE.Matrix4().makeTranslation(6, 7, 8);
  const water = new RunningWater(jet, mount, scene);
  const mesh = scene.children[0] as THREE.Mesh;
  expect(mesh.matrix.equals(mount)).toBe(true);
  const position = mesh.geometry.getAttribute("position");
  const before = position.array.slice();
  water.step(0.05);
  expect(position.array).not.toEqual(before);
  const dispose = jest.spyOn(mesh.geometry, "dispose");
  const material = jest.spyOn(mesh.material as THREE.Material, "dispose");
  water.dispose();
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(material).toHaveBeenCalledTimes(1);
  expect(scene.children).toHaveLength(0);
});

// The connected part of the index buffer is the jet. Its first two faces
// share the next rim. The separate spray uses only local triangles.
function layout(mesh: THREE.Mesh) {
  const indices = mesh.geometry.index!.array;
  const sides = indices[2]!;
  let end = 0;
  while (end < indices.length && indices[end + 2]! - indices[end]! === sides) end += 6;
  return { sides, steps: end / (6 * sides), firstDrop: end / 6 + sides };
}

function ringCentre(mesh: THREE.Mesh, t: number) {
  const { sides, steps } = layout(mesh);
  const position = mesh.geometry.getAttribute("position");
  const point = new THREE.Vector3();
  for (let j = 0; j < sides; j++) point.add(new THREE.Vector3().fromBufferAttribute(position, Math.round(t * steps) * sides + j));
  return point.divideScalar(sides);
}

test("a sideways mount keeps gravity vertical in the viewer", () => {
  const scene = new THREE.Group();
  const water = new RunningWater(jet, new THREE.Matrix4().makeScale(0.001, 0.001, 0.001), scene);
  const mesh = scene.children[0] as THREE.Mesh;
  water.step(jet.flightSeconds / 2);
  const middle = ringCentre(mesh, 0.5).applyMatrix4(mesh.matrix);
  expect(middle.y).toBeCloseTo(0.120 + 4.905 * jet.flightSeconds ** 2 / 4);
  expect(middle.z).toBeCloseTo(0.135);
  water.dispose();
});

test("reject invalid or unbounded water effects", () => {
  for (const bad of [{ toMm: jet.fromMm }, { diameterMm: -1 }, { flightSeconds: 0 }, { fromMm: [0, 1, Infinity] }]) {
    expect(walkWaterSchema.safeParse({ ...jet, ...bad }).success).toBe(false);
  }
});

test("the tap draws a continuous lit surface, with water travelling inside one bounded mesh", () => {
  const scene = new THREE.Group();
  const water = new RunningWater(jet, new THREE.Matrix4().makeRotationX(-Math.PI / 2), scene);
  const mesh = scene.children[0] as THREE.Mesh;
  expect(mesh).toBeInstanceOf(THREE.Mesh);
  expect(mesh).not.toBeInstanceOf(THREE.InstancedMesh);
  expect(mesh.material).toBeInstanceOf(THREE.MeshStandardMaterial);
  const positions = mesh.geometry.getAttribute("position");
  const colors = mesh.geometry.getAttribute("color");
  const original = positions.array.slice();
  const highlights = colors.array.slice();
  water.step(0.04);
  expect(positions.array).not.toEqual(original);
  expect(colors.array).not.toEqual(highlights);
  expect(mesh.geometry.getAttribute("position")).toBe(positions);
  expect(mesh.geometry.index!.count / 3).toBeLessThanOrEqual(3300);
  expect(scene.children).toHaveLength(1);
  water.dispose();
});

test.each([
  { ...jet, fromMm: [0, 0, 199], toMm: [0, 0, 0] },
  { ...jet, fromMm: [0, 0, 0], toMm: [219, 44, -67], diameterMm: 7, flightSeconds: 0.36 },
  { ...jet, diameterMm: 0.1, flightSeconds: 2 },
])("the connected jet follows the authored arc, bounded spray moves at contact ($flightSeconds s)", spec => {
  const fixture = walkWaterSchema.parse(spec);
  const scene = new THREE.Group();
  const water = new RunningWater(fixture, new THREE.Matrix4().makeRotationX(-Math.PI / 2), scene);
  const mesh = scene.children[0] as THREE.Mesh;
  const { steps, firstDrop } = layout(mesh);
  const positions = mesh.geometry.getAttribute("position");
  const before = positions.array.slice(firstDrop * 3);
  expect(before.length).toBeGreaterThan(0);
  water.step(0.073);
  expect(before).not.toEqual(positions.array.slice(firstDrop * 3));
  expect(steps).toBeGreaterThanOrEqual(24);
  expect(steps).toBeLessThanOrEqual(128);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    expect(ringCentre(mesh, t).distanceTo(waterPoint(fixture, t))).toBeLessThan(0.001);
  }
  const impact = new THREE.Vector3(...fixture.toMm);
  for (let i = firstDrop; i < positions.count; i++) {
    const drop = new THREE.Vector3().fromBufferAttribute(positions, i);
    expect(drop.distanceTo(impact)).toBeLessThan(32);
    expect(drop.z).toBeGreaterThanOrEqual(impact.z - 0.001);
  }
  expect(mesh.geometry.getAttribute("normal").array.every(Number.isFinite)).toBe(true);
  water.dispose();
});

test("a rising jet has no splash or fixed end cap", () => {
  const fixture = walkWaterSchema.parse({ ...jet, toMm: [80, 120, 560] });
  const scene = new THREE.Group();
  const water = new RunningWater(fixture, new THREE.Matrix4().makeRotationX(-Math.PI / 2), scene);
  const mesh = scene.children[0] as THREE.Mesh;
  expect(layout(mesh).firstDrop).toBe(mesh.geometry.getAttribute("position").count);
  water.dispose();
});

test("a low splash stays above the contact plane even when the drop is wider than its rise", () => {
  const fixture = walkWaterSchema.parse({ ...jet, fromMm: [0, 0, 0], toMm: [80, 0, 0], flightSeconds: 0.04 });
  const scene = new THREE.Group();
  const water = new RunningWater(fixture, new THREE.Matrix4().makeRotationX(-Math.PI / 2), scene);
  try {
    // 196.2 mm/s downward at arrival. At 28% rebound, the first drop peaks after 5.6 ms.
    water.step(0.0056);
    const mesh = scene.children[0] as THREE.Mesh;
    const { firstDrop } = layout(mesh);
    const positions = mesh.geometry.getAttribute("position");
    const heights = Array.from({ length: positions.count - firstDrop }, (_, i) => positions.getZ(firstDrop + i));
    expect(Math.max(...heights)).toBeGreaterThan(0.1);
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(-0.000001);
  } finally {
    water.dispose();
  }
});
