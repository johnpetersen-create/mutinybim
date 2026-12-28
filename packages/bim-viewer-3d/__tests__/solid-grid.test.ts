/** @jest-environment node */
import * as THREE from "three";
import { asElementId } from "@permitzip/bim-kernel";
import type { Solid } from "../src/native-geometry";
import { SolidGrid } from "../src/solid-grid";

const solid = (id: string, x: number, z: number, long = 1, deep = 1) => ({ elementId: asElementId(id), center: [x, 1, z], size: [long, 2, deep], yaw: 0 }) as unknown as Solid;
const gridOf = (solids: readonly Solid[], object = new THREE.Object3D()) => { const grid = new SolidGrid(); grid.add({ object }, solids); return grid; };

it("names what a look at every solid would, on both sides of the origin", () => {
  // A small repeatable spread, with some long walls and a few slabs wider than the grid lists.
  let seed = 7;
  const next = (span: number) => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - 0.5) * span; };
  const solids = Array.from({ length: 3000 }, (_, i) => solid(`s${i}`, next(300), next(300), i % 50 === 0 ? 200 : i % 7 === 0 ? 30 : 1));
  const grid = gridOf(solids);
  for (let k = 0; k < 200; k++) {
    const [x, z, reach] = [next(320), next(320), Math.abs(next(12))];
    const all = solids.filter(({ center, size }) => { const far = reach + Math.hypot(size[0], size[2]) / 2; return Math.abs(center[0] - x) <= far && Math.abs(center[2] - z) <= far; });
    expect([...grid.near(x, z, reach)].sort()).toEqual(all.map((s) => String(s.elementId)).sort());
  }
});

it("reads only what stands nearby, however much is far away", () => {
  let read = 0;
  const far = new THREE.Object3D();
  Object.defineProperty(far, "visible", { get: () => { read++; return true; } });
  const grid = gridOf(Array.from({ length: 20_000 }, (_, i) => solid(`far${i}`, 1000 + (i % 200) * 5, Math.floor(i / 200) * 5)), far);
  grid.add({ object: new THREE.Object3D() }, [solid("near", 1, 1)]);
  expect([...grid.near(0, 0, 3)]).toEqual(["near"]);
  expect(read).toBe(0);
});

it("leaves out what is hidden, and names it again once it shows", () => {
  const object = new THREE.Object3D(), grid = gridOf([solid("wall", 0, 0)], object);
  object.visible = false;
  expect(grid.near(0, 0, 1).size).toBe(0);
  object.visible = true;
  expect(grid.near(0, 0, 1).size).toBe(1);
});
