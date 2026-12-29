// SPDX-License-Identifier: Apache-2.0
import * as THREE from "three";
import { ScalarField, type ScalarFieldFrame } from "../src/scalar-field";

const grid: ScalarFieldFrame = {
  nx: 2, ny: 3, nz: 2, x0Mm: 1000, y0Mm: 2000, z0Mm: 3000,
  dxMm: 500, dyMm: 1000, dzMm: 250,
  bands: Uint8Array.of(0, 1, 0, 5, 6, 7, 3, 2, 7, 2, 4, 6),
  colors: ["blue", "cyan", "teal", "green", "yellow", "orange", "red"],
  markers: [{ cell: 0, color: "white", strength: 0, outer: true }, { cell: 9, color: "red", strength: 0.625 }],
};

it("places the cell boundaries and X-fastest marker centres in model space", () => {
  const field = new ScalarField(grid);
  const bounds = field.bounds();
  expect(bounds.min.distanceTo(new THREE.Vector3(0.75, 2.875, -4.5))).toBeLessThan(1e-6);
  expect(bounds.max.distanceTo(new THREE.Vector3(1.75, 3.375, -1.5))).toBeLessThan(1e-6);
  const points = field.scene.children[1] as THREE.Points;
  const positions = points.geometry.getAttribute("position");
  const paint = points.geometry.getAttribute("paint");
  expect(Array.from(positions.array.slice(0, 6))).toEqual([1, 3, -2, 1.5, 3.25, -3]);
  expect(points.geometry.getAttribute("outerRing").getX(0)).toBe(1);
  expect(points.geometry.getAttribute("outerRing").getX(1)).toBe(0);
  expect(paint.getW(0)).toBe(0);
  expect(paint.getW(1)).toBe(0.625);
  expect(points.geometry.drawRange.count).toBe(2);
  field.dispose();
});

it("keeps masked values distinct, reuses buffers and releases both batches", () => {
  const field = new ScalarField(grid);
  const box = field.scene.children[0] as THREE.Mesh<THREE.BoxGeometry, THREE.ShaderMaterial>;
  const points = field.scene.children[1] as THREE.Points;
  const texture = box.material.uniforms.voxels?.value as THREE.Data3DTexture;
  expect(texture.image).toMatchObject({ width: 2, height: 3, depth: 2, data: grid.bands });
  expect(texture.minFilter).toBe(THREE.NearestFilter);
  expect(texture.magFilter).toBe(THREE.NearestFilter);
  const version = texture.version;
  const blank = new Uint8Array(12);
  field.update({ ...grid, bands: blank, markers: [] });
  expect(texture.version).toBeGreaterThan(version);
  expect(texture.image.data).toBe(blank);
  expect(field.scene.children[0]).toBe(box);
  expect(points.visible).toBe(false);
  expect(points.geometry.drawRange.count).toBe(0);
  const disposals = [texture, box.geometry, box.material, points.geometry, points.material].flat()
    .map(resource => jest.spyOn(resource, "dispose"));
  field.dispose();
  for (const dispose of disposals) expect(dispose).toHaveBeenCalledTimes(1);
  expect(field.scene.children).toHaveLength(0);
});

it("refuses to reuse a texture across reshaped grids or show misplaced markers", () => {
  const field = new ScalarField(grid);
  const reshaped = { ...grid, nx: 3, ny: 2 };
  expect(field.fits(reshaped)).toBe(false);
  expect(() => field.update(reshaped)).toThrow("Invalid scalar field");
  expect(() => field.update({ ...grid, bands: new Uint8Array(11) })).toThrow("Invalid scalar field");
  expect(() => field.update({ ...grid, markers: [{ cell: 12, color: "blue", strength: 1 }] })).toThrow("Invalid scalar field");
  field.dispose();
});

it("frames a separately sampled world point outside the scalar grid", () => {
  const field = new ScalarField({ ...grid, markers: [{ pointMm: [4000, 5000, 2000], color: "green", strength: .4 }] });
  expect(field.bounds().containsPoint(new THREE.Vector3(4, 2, -5))).toBe(true);
  field.update({ ...grid, markers: [] });
  expect(field.bounds().containsPoint(new THREE.Vector3(4, 2, -5))).toBe(false);
  expect(() => field.update({ ...grid, markers: [{ pointMm: [0, NaN, 0], color: "blue", strength: 0 }] })).toThrow();
  field.dispose();
});
