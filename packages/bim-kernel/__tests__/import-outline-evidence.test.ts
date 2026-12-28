/** @jest-environment node */
import { statedOutlineBlock } from "../src/import/footing-block";
import type { ImportProduct } from "../src/import/types";
import { signedPolygonArea } from "../src/placement/area-pieces";

const drawn = [[0, 0], [1000, 0], [1000, 1000], [500, 500], [0, 1000]] as const;
const points = (pts: readonly (readonly [number, number])[]) => pts.map(([x, y]) => ({ x, y, z: 0 }));
const base = points(drawn);
const product: ImportProduct = {
  sourceId: "1", entity: "IfcFooting", predefinedType: null, objectType: null, name: null, longName: null,
  tag: null, storeyId: null, typeId: null, typeName: null, hostId: null, groupIds: [],
  geometry: { extrusions: [{ base, along: { x: 0, y: 0, z: 500 } }], bounds: null, unread: null },
  placement: { origin: base[0]!, xAxis: { x: 1, y: 0, z: 0 }, zAxis: { x: 0, y: 0, z: 1 }, bounds: null },
  properties: {}, overall: { width: null, height: null }, material: null, ports: [],
};

it("keeps a differently placed notch linked even with the same corners and area", () => {
  const changed = [drawn[0], drawn[3], drawn[1], drawn[2], drawn[4]];
  expect(signedPolygonArea(points(changed))).toBe(signedPolygonArea(base));
  expect(statedOutlineBlock(product, changed, () => 0)).toMatchObject({ reason: expect.stringMatching(/order differ/) });
});

it("accepts the same boundary in either direction with a different first corner", () => {
  const cycle = [...drawn.slice(2), ...drawn.slice(0, 2)];
  for (const ring of [cycle, [...cycle].reverse()]) {
    expect(statedOutlineBlock(product, ring, () => 0)).toMatchObject({ block: { depthMm: 500 } });
  }
});

it("keeps missing corners linked and checks the vertex cap before reading an oversized ring", () => {
  const tooMany = new Array(201);
  Object.defineProperty(tooMany, 0, { get: () => { throw new Error("read past the vertex cap"); } });
  for (const ring of [new Array(3), tooMany]) {
    expect(statedOutlineBlock(product, ring, () => 0)).toMatchObject({ reason: expect.stringMatching(/3 to 200/) });
  }
});

it("measures stacked layers from the extrusions even without cached bounds", () => {
  const upper = { base, along: { x: 0, y: 0, z: 500 } };
  const lower = { base, along: { x: 0, y: 0, z: -250 } };
  for (const extrusions of [[lower, upper], [upper, lower]]) {
    const geometry = { ...product.geometry, extrusions };
    expect(statedOutlineBlock({ ...product, geometry }, drawn, () => 0))
      .toMatchObject({ block: { depthMm: 750, bottomZ: -250 } });
  }
});
