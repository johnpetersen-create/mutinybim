import { completeSolidSweeps } from "../src/import";
const triangle = { positionsMm: [0,0,0, 100,0,0, 0,100,0], indices: [0,1,2] };

it("a solid bar with a mesh sibling cannot support a complete schedule", () => {
  const sweptDisks = [{ pointsMm: [{ x: 0, y: 0, z: 0 }, { x: 1000, y: 0, z: 0 }], radiusMm: 8 }];
  expect(completeSolidSweeps({ geometry: { bounds: null, unread: null, extrusions: [], sweptDisks, meshes: [triangle] } })).toBeNull();
});
