/**
 * @jest-environment node
 *
 * Solids drawn many at a time: each shadow map gets the ones broad enough to
 * show in it, and the picture itself always gets them all.
 */
import * as THREE from "three";
import { broadFirst, shadeInstances } from "../src/instance-shadows";
import type { Vec3Tuple } from "../src/coords";

const box = (name: string, ...size: Vec3Tuple) => ({ name, shape: "box" as const, size });
const pipe = (name: string, length: number, diameter: number) => ({ name, shape: "cylinder" as const, size: [length, diameter, diameter] as Vec3Tuple });
const SOLIDS = [pipe("thin pipe", 6, 0.02), box("slab", 5, 0.2, 5), box("post", 0.1, 4, 0.1), box("shelf", 1, 0.02, 0.3), pipe("column", 3, 0.5), box("bolt", 0.01, 0.01, 0.03)];

it("puts broad solids first, by the widest shadow each can throw, and keeps the order among like ones", () => {
  const { solids, counts } = broadFirst(SOLIDS);
  expect(solids.map((s) => s.name)).toEqual(["slab", "column", "shelf", "post", "thin pipe", "bolt"]);
  expect(counts).toEqual([2, 3, 4, 6]);
});

/** How many are drawn into a square map `acrossM` wide, 1000 dots each way. */
function drawnInto(mesh: THREE.InstancedMesh, acrossM: number): number {
  const half = acrossM / 2;
  const args = [{ getRenderTarget: () => ({ width: 1000 }) }, mesh, new THREE.PerspectiveCamera(), new THREE.OrthographicCamera(-half, half, half, -half), mesh.geometry, mesh.material, null] as unknown as Parameters<THREE.Object3D["onBeforeShadow"]>;
  mesh.onBeforeShadow(...args);
  const { count } = mesh;
  mesh.onAfterShadow(...args);
  return count;
}

it("draws fewer the coarser the map, never one that would show left out, and the picture whole", () => {
  const { solids, counts } = broadFirst(SOLIDS);
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), solids.length);
  shadeInstances(mesh, counts, true, true);
  expect([mesh.castShadow, mesh.receiveShadow]).toEqual([true, true]);
  // A dot is 1 cm, 2.5 cm, 10 cm and 50 cm.
  expect([10, 25, 100, 500].map((across) => drawnInto(mesh, across))).toEqual([6, 4, 3, 2]);
  expect(mesh.count).toBe(6);
});
