/**
 * @jest-environment node
 *
 * A part type's extrusion is drawn as its outline pushed up, notches and all: an L-shaped part is an L in 3D, not
 * the box around it. Fails on the old code, which drew every part extrusion as its bounding box.
 */
import { asElementId, type PartInstance, type PartTypeElement } from "@permitzip/bim-kernel";
import { partSolids } from "../src/native-geometry";

const L: [number, number][] = [[-600, -500], [600, -500], [600, -100], [-200, -100], [-200, 500], [-600, 500]];

const type: PartTypeElement = {
  id: asElementId("t"), kind: "part_type", version: 0, authoredRev: {},
  definition: {
    familyName: "Bracket", typeName: "Bracket", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
    geometry: [{ kind: "extrusion", profile: L, z: 0, height: 900 }],
    symbol: [{ kind: "polyline", points: L, closed: true }],
    tagFields: ["mark"],
    source: { kind: "ifc", entity: "IfcBuildingElementProxy", typeName: "Bracket", boundingBoxGeometry: true },
  },
};

const part = (rotationDeg: number): PartInstance => ({
  id: asElementId("p"), kind: "part", version: 0, authoredRev: {}, typeId: type.id, levelId: asElementId("L1"),
  position: { x: 10000, y: 20000 }, offsetMm: 300, rotationDeg, mark: "B-1", values: {},
});

/** The solid's corners in plan millimetres (kernel x, y) and its heights. */
function corners(rotationDeg: number): { plan: string[]; z: number[] } {
  const solids = partSolids(part(rotationDeg), type, 1000);
  expect(solids).toHaveLength(1);
  const [s] = solids;
  if (s?.shape !== "mesh" || !s.mesh) throw new Error(`expected a mesh, got ${s?.shape}`);
  const plan = new Set<string>(), z = new Set<number>();
  for (let i = 0; i < s.mesh.positions.length; i += 3) {
    const x = (s.center[0] + s.mesh.positions[i]!) * 1000, up = (s.center[1] + s.mesh.positions[i + 1]!) * 1000, y = -(s.center[2] + s.mesh.positions[i + 2]!) * 1000;
    plan.add(`${Math.round(x)},${Math.round(y)}`);
    z.add(Math.round(up));
  }
  return { plan: [...plan].sort(), z: [...z].sort((a, b) => a - b) };
}

describe("partSolids: a part's extrusion", () => {
  it("is drawn as its own L, inner corner included, at its level and offset", () => {
    const got = corners(0);
    expect(got.plan).toEqual(L.map(([x, y]) => `${x + 10000},${y + 20000}`).sort());
    expect(got.z).toEqual([1300, 2200]);
  });

  it("turns with the part", () => {
    const a = Math.PI / 2;
    const turned = L.map(([x, y]) => `${Math.round(10000 + x * Math.cos(a) - y * Math.sin(a))},${Math.round(20000 + x * Math.sin(a) + y * Math.cos(a))}`);
    expect(corners(90).plan).toEqual(turned.sort());
  });
});
