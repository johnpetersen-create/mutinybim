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
  const mesh = scene.children[0] as THREE.InstancedMesh;
  expect(mesh.matrix.equals(mount)).toBe(true);
  const before = new THREE.Matrix4(), after = new THREE.Matrix4();
  mesh.getMatrixAt(0, before);
  water.step(0.05);
  mesh.getMatrixAt(0, after);
  expect(before.equals(after)).toBe(false);
  const dispose = jest.spyOn(mesh.geometry, "dispose");
  water.dispose();
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(scene.children).toHaveLength(0);
});

test("a sideways mount keeps gravity vertical in the viewer", () => {
  const scene = new THREE.Group();
  const water = new RunningWater(jet, new THREE.Matrix4().makeScale(0.001, 0.001, 0.001), scene);
  const mesh = scene.children[0] as THREE.InstancedMesh;
  water.step(jet.flightSeconds / 2);
  const drop = new THREE.Matrix4();
  mesh.getMatrixAt(0, drop);
  const middle = new THREE.Vector3().setFromMatrixPosition(drop).applyMatrix4(mesh.matrix);
  expect(middle.y).toBeCloseTo(0.120 + 4.905 * jet.flightSeconds ** 2 / 4);
  expect(middle.z).toBeCloseTo(0.135);
  water.dispose();
});

test("reject invalid or unbounded water effects", () => {
  for (const bad of [{ toMm: jet.fromMm }, { diameterMm: -1 }, { flightSeconds: 0 }, { fromMm: [0, 1, Infinity] }]) {
    expect(walkWaterSchema.safeParse({ ...jet, ...bad }).success).toBe(false);
  }
});
