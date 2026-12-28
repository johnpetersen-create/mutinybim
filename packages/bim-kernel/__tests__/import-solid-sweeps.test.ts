/** @jest-environment node */
import { completeSolidSweeps, type ImportGeometry } from "../src";

it("returns the existing paths only when every item is represented by a solid sweep", () => {
  const path = { pointsMm: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 500 }], radiusMm: 6 };
  const paths = [path, { ...path, radiusMm: 8 }];
  const geometry: ImportGeometry = { sweptDisks: paths, bounds: null, unread: null, extrusions: [] };
  expect(completeSolidSweeps({ geometry })).toBe(paths);
  expect(completeSolidSweeps({ geometry, openings: 1 })).toBeNull();
  expect(completeSolidSweeps({ geometry: { ...geometry, unread: "unknown item" } })).toBeNull();
  for (const sweptDisks of [[], [path, { ...path, innerRadiusMm: 2 }], [{ ...path, radiusMm: 0 }, path]]) {
    expect(completeSolidSweeps({ geometry: { ...geometry, sweptDisks } })).toBeNull();
  }
});
