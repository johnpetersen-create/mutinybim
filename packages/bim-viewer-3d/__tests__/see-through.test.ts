/** @jest-environment node */
import * as THREE from "three";
import type { Solid } from "../src/native-geometry";
import { SeeThrough } from "../src/see-through";
import { solidRotation } from "../src/solid-pose";

const base = { version: 1, group: "wall", yaw: 0.4 } as const;
const wedge = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]), indices: new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]) };
const few = [
  { ...base, elementId: "a", shape: "box", center: [90_000, 1, 4], size: [4, 2.7, 0.2], pitch: 0.3 },
  { ...base, elementId: "b", shape: "cylinder", center: [90_003, 2, 5], size: [3, 0.5, 0.5] },
  { ...base, elementId: "c", shape: "cylinder", vertical: true, center: [90_005, 2, 5], size: [3, 0.5, 0.5] },
  { ...base, elementId: "d", shape: "mesh", center: [90_008, 0, 1], size: [1, 1, 1], mesh: wedge },
] as unknown as Solid[];

function drawing() {
  const root = new THREE.Group();
  const changed = jest.fn();
  const see = new SeeThrough(root, new THREE.LineDashedMaterial(), new THREE.MeshBasicMaterial(), 21, changed);
  const [body, lines] = [() => root.children[0] as THREE.Mesh, () => root.children[1] as THREE.LineSegments];
  return { root, see, changed, body, lines };
}

/** Each solid as an object of its own, to compare with. */
function alone(s: Solid): THREE.Mesh {
  let shape: THREE.BufferGeometry;
  if (s.mesh) {
    shape = new THREE.BufferGeometry();
    shape.setAttribute("position", new THREE.BufferAttribute(s.mesh.positions, 3));
    shape.setIndex(new THREE.BufferAttribute(s.mesh.indices, 1));
  } else shape = s.shape === "box" ? new THREE.BoxGeometry(...s.size) : new THREE.CylinderGeometry(s.size[1] / 2, s.size[1] / 2, s.size[0], 24);
  const mesh = new THREE.Mesh(shape);
  mesh.position.set(...s.center);
  mesh.rotation.set(...solidRotation(s), "YXZ");
  return mesh;
}

afterEach(() => { jest.restoreAllMocks(); });

it("draws every solid where it stands, in one body and one set of lines", async () => {
  const { root, see, body, lines } = drawing();
  see.draw(few);
  await see.ids();
  expect(root.children).toHaveLength(2);
  const boxes = few.map((s) => new THREE.Box3().setFromObject(alone(s), true));
  const whole = boxes.reduce((all, one) => all.union(one), new THREE.Box3());
  for (const object of [body(), lines()]) {
    const box = new THREE.Box3().setFromObject(object, true);
    expect(box.min.distanceTo(whole.min)).toBeLessThan(1e-3);
    expect(box.max.distanceTo(whole.max)).toBeLessThan(1e-3);
  }
  const triangles = few.reduce((n, s) => n + (alone(s).geometry.getIndex()?.count ?? 0), 0);
  expect(body().geometry.getIndex()?.count).toBe(triangles);
  const at = lines().geometry.getAttribute("position"), along = lines().geometry.getAttribute("lineDistance");
  expect(along.count).toBe(at.count);
  expect(along.getX(1)).toBeCloseTo(new THREE.Vector3().fromBufferAttribute(at, 0).distanceTo(new THREE.Vector3().fromBufferAttribute(at, 1)), 4);
});

it("takes two draws however many there are, and builds a long list a little at a time", async () => {
  const { root, see, changed } = drawing();
  see.draw(few);
  await see.ids();
  changed.mockClear();
  const before = [...root.children];
  let clock = 0;
  jest.spyOn(performance, "now").mockImplementation(() => (clock += 1));
  const goes = jest.spyOn(globalThis, "setTimeout");
  const many = Array.from({ length: 600 }, (_, i) => ({ ...few[i % 4], elementId: `m${i}` }) as Solid);
  see.draw(many);
  // Until it is ready, what was there stays, and nobody is told that the new is in view.
  expect(root.children).toEqual(before);
  const ids = await see.ids();
  expect(ids.size).toBe(600);
  expect(root.children).toHaveLength(2);
  expect(goes.mock.calls.length).toBeGreaterThan(50);
  expect(changed).toHaveBeenCalledTimes(1);
});

it("never draws an older list over a newer one, and nothing comes back after it is cleared", async () => {
  const { root, see, changed } = drawing();
  let clock = 0;
  jest.spyOn(performance, "now").mockImplementation(() => (clock += 3));
  see.draw(few);
  see.draw(few.slice(0, 1));
  expect([...await see.ids()]).toEqual(["a"]);
  see.draw(few);
  see.clear();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(root.children).toEqual([]);
  expect((await see.ids()).size).toBe(0);
  expect(changed).toHaveBeenCalledTimes(1);
});
