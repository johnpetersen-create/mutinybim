/**
 * @jest-environment node
 *
 * Sections, elevations and clash read a part's solid from `elementSolid`. A part type's extrusion with a notch (an L)
 * is a closed mesh of its own outline there, faces turned out; a convex one stays a piece, as before. Fails on the old
 * code, which drew every extrusion as its convex hull, filling the notch.
 */
import { asElementId, DEFAULT_SETTINGS, asRevision, type ModelState, type PartInstance, type PartTypeElement } from "../src";
import { elementSolid } from "../src/drawing/solids";

type Q = [number, number];
const L: Q[] = [[-600, -500], [600, -500], [600, -100], [-200, -100], [-200, 500], [-600, 500]];
const TRIANGLE: Q[] = [[-600, -450], [600, -450], [-300, 450]];

function model(profile: Q[]): { model: ModelState; part: PartInstance } {
  const type: PartTypeElement = {
    id: asElementId("t"), kind: "part_type", version: 0, authoredRev: {},
    definition: {
      familyName: "Bracket", typeName: "Bracket", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
      geometry: [{ kind: "extrusion", profile, z: 0, height: 900 }],
      symbol: [{ kind: "polyline", points: profile, closed: true }],
      tagFields: ["mark"],
      source: { kind: "ifc", entity: "IfcBuildingElementProxy", typeName: "Bracket", boundingBoxGeometry: true },
    },
  };
  const part: PartInstance = {
    id: asElementId("p"), kind: "part", version: 0, authoredRev: {}, typeId: type.id, levelId: asElementId("L1"),
    position: { x: 10000, y: 20000 }, offsetMm: 300, rotationDeg: 0, mark: "B-1", values: {},
  };
  const level = { id: asElementId("L1"), kind: "level" as const, version: 0, authoredRev: {}, name: "Level 1", elevationMm: 1000 };
  return { model: { modelId: "m", revision: asRevision(1), elements: { L1: level, t: type, p: part }, connections: [], settings: DEFAULT_SETTINGS }, part };
}

describe("elementSolid: a part's extrusion", () => {
  it("is a closed mesh of its own L, its notch left open", () => {
    const { model: m, part } = model(L);
    const solid = elementSolid(m, part, 0);
    const mesh = solid?.mesh;
    if (!mesh) throw new Error("expected a mesh");
    const corners = new Set<string>();
    for (let i = 0; i < mesh.positions.length; i += 3) corners.add(`${mesh.positions[i]},${mesh.positions[i + 1]},${mesh.positions[i + 2]}`);
    const want = L.flatMap(([x, y]) => [1300, 2200].map((z) => `${x + 10000},${y + 20000},${z}`));
    expect([...corners].sort()).toEqual(want.sort());
    // Closed and turned out: every edge met once each way, and the enclosed volume the L's area times its height.
    const edges = new Set<string>();
    let volume = 0;
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const ids = [mesh.indices[t]!, mesh.indices[t + 1]!, mesh.indices[t + 2]!];
      ids.forEach((a, k) => edges.add(`${a}>${ids[(k + 1) % 3]}`));
      const [a, b, c] = ids.map((i) => [mesh.positions[3 * i]!, mesh.positions[3 * i + 1]!, mesh.positions[3 * i + 2]!]) as [number[], number[], number[]];
      volume += (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) / 6;
    }
    for (const e of edges) expect(edges.has(e.split(">").reverse().join(">"))).toBe(true);
    expect(volume).toBeCloseTo((1200 * 400 + 400 * 600) * 900, 0);
  });

  it("keeps a narrow return and its full notch even at survey coordinates", () => {
    const profile: Q[] = [[0, 0], [600, 0], [600, 0.2], [200, 0.2], [200, 500], [0, 500]];
    const { model: m, part } = model(profile);
    const moved = { ...part, position: { x: 500000000, y: 4000000000 }, rotationDeg: 31 };
    const mesh = elementSolid(m, moved, 0)?.mesh;
    expect(mesh?.positions).toHaveLength(2 * profile.length * 3);
    expect(mesh?.indices).toHaveLength((2 * (profile.length - 2) + 2 * profile.length) * 3);
  });

  it("stays a piece when its outline is convex", () => {
    const { model: m, part } = model(TRIANGLE);
    const solid = elementSolid(m, part, 0);
    expect(solid?.mesh).toBeUndefined();
    expect(solid?.pieces).toHaveLength(1);
  });
});
