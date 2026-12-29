// SPDX-License-Identifier: Apache-2.0
import * as THREE from "three";
import { VectorField, type VectorSymbol } from "../src/vector-field";

it("centres arrows in the shared camera axes and reuses the frame buffers", () => {
  const field = new VectorField(3);
  const symbol: VectorSymbol = { centerMm: [1000, 2000, 3200], direction: [0, 0, 2], lengthMm: 600, color: "blue" };
  field.update([symbol, { ...symbol, direction: [0, 0, 0] }, { ...symbol, direction: [0, 1, 0] }]);
  const [arrows, dots] = field.scene.children as THREE.InstancedMesh[];
  expect(arrows?.count).toBe(2);
  expect(dots?.count).toBe(1);
  const matrix = new THREE.Matrix4();
  arrows?.getMatrixAt(0, matrix);
  const centre = new THREE.Vector3().setFromMatrixPosition(matrix);
  expect(centre.x).toBe(1);
  expect(centre.y).toBeCloseTo(3.2);
  expect(centre.z).toBe(-2);
  expect(new THREE.Vector3(0, 0.5, 0).applyMatrix4(matrix).y).toBeCloseTo(3.5);
  arrows?.getMatrixAt(1, matrix);
  expect(new THREE.Vector3(0, 0.5, 0).applyMatrix4(matrix).z).toBeCloseTo(-2.3);
  field.update([{ ...symbol, direction: [0, 0, -3] }]);
  expect(field.scene.children[0]).toBe(arrows);
  expect(arrows?.count).toBe(1);
  expect(dots?.visible).toBe(false);
  arrows?.getMatrixAt(0, matrix);
  expect(new THREE.Vector3(0, 0.5, 0).applyMatrix4(matrix).y).toBeCloseTo(2.9);
  expect(field.bounds().isEmpty()).toBe(false);
  field.update([]);
  expect(field.bounds().isEmpty()).toBe(true);
  field.dispose();
  expect(field.scene.children).toHaveLength(0);
});

it("keeps nonzero directions when squaring their components would round to zero", () => {
  const field = new VectorField(3);
  const sample: VectorSymbol = { centerMm: [0, 0, 0], direction: [3e-200, -4e-200, 0], lengthMm: 1000, color: "blue" };
  field.update([sample, { ...sample, direction: [0, 0, -Number.MIN_VALUE] }, { ...sample, direction: [0, 0, 0] }]);
  const [arrows, dots] = field.scene.children as THREE.InstancedMesh[];
  expect(arrows?.count).toBe(2);
  expect(dots?.count).toBe(1);
  const matrix = new THREE.Matrix4();
  arrows?.getMatrixAt(0, matrix);
  const tip = new THREE.Vector3(0, 0.5, 0).applyMatrix4(matrix);
  expect(tip.x).toBeCloseTo(0.3);
  expect(tip.z).toBeCloseTo(0.4);
  arrows?.getMatrixAt(1, matrix);
  expect(new THREE.Vector3(0, 0.5, 0).applyMatrix4(matrix).y).toBeCloseTo(-0.5);
  field.dispose();
});
