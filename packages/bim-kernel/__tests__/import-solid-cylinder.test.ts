/** @jest-environment node */
import { solidCylinder, type ImportGeometry } from "../src";

it("recognizes an inclined cylinder by its section plane and full axis", () => {
  const start = { x: 0, y: 0, z: 0 };
  const end = { x: 3000, y: 0, z: 4000 };
  const prism = {
    circle: { centre: start, radius: 100 },
    base: [{ x: 80, y: 0, z: -60 }, { x: 0, y: 100, z: 0 }, { x: -80, y: 0, z: 60 }, { x: 0, y: -100, z: 0 }],
    along: end,
  };
  const body: ImportGeometry = { extrusions: [prism], unread: null, bounds: null };
  const disk = { pointsMm: [start, end], radiusMm: 100 };
  expect(solidCylinder(body)).toEqual({ start, end, diameter: 200 });
  expect(solidCylinder({ ...body, extrusions: [{ ...prism, along: { ...end, x: 3001 } }] })).toBeNull();
  expect(solidCylinder({ ...body, sweptDisks: [disk] })).toBeNull();
  expect(solidCylinder({ ...body, extrusions: [], sweptDisks: [disk] })).toEqual({ start, end, diameter: 200 });
  expect(solidCylinder({ ...body, extrusions: [], sweptDisks: [{ ...disk, pointsMm: [start, start] }] })).toBeNull();
});
