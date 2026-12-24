/** @jest-environment node */
import * as THREE from "three";
import { gripOnFace } from "@permitzip/bim-kernel";
import { leafBox, outerPart } from "../src/walk-door-grips";
import { handGrip, METRES } from "../src/walk-hold";

it("finds the lever in a body that is also its plate and the lever behind", () => {
  // The door's axes: X along the wall, Y up, Z off it, in metres.
  const door = new THREE.Matrix4().set(1000, 0, 0, 0, 0, 0, 1000, 0, 0, 1000, 0, 0, 0, 0, 0, 1);
  const leaf = leafBox(new THREE.Box3(new THREE.Vector3(-0.45, 0, -0.0225), new THREE.Vector3(0.45, 2.1, 0.0225)), door);
  const parts = [new THREE.BoxGeometry(0.06, 0.2, 0.06), ...[0.05, -0.05].map((z) => new THREE.BoxGeometry(0.12, 0.025, 0.04).translate(-0.01, -0.01, z))];
  const position = parts.flatMap((g) => [...g.toNonIndexed().getAttribute("position").array]);
  const body = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(position, 3)).translate(0.37, 1, 0);
  for (const side of [1, -1] as const) {
    const found = gripOnFace({ leaf, fixed: [outerPart(body, door, leaf, side)], axis: 1, side, free: { axis: 0, side: 1 }, away: true });
    expect(found?.grip).toMatchObject({ kind: "lever", at: [expect.closeTo(360, 0), expect.closeTo(side * 57.5, 0), expect.closeTo(990, 0)] });
  }
  expect(outerPart(new THREE.BoxGeometry(0.1, 0.1, 0.03), door, leaf, 1)).toBeNull();
});

it("reads a grip in its own frame, and levels a bar that doesn't say which way it runs", () => {
  const grip = handGrip({ kind: "acme.crank", at: [1000, 0, 500], out: [0, 0, 1], thicknessMm: 30 }, METRES);
  expect(grip).toMatchObject({ kind: "bar", radius: 0.015 });
  expect(grip.at.toArray()).toEqual([1, 0, 0.5]);
  expect(grip.along.toArray()).toEqual([1, 0, 0]);
});
