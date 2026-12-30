/**
 * @jest-environment node
 *
 * 3D mesh and clash geometry for a wall whose top slopes across its thickness (Issue #938).
 */
import { asElementId, asRevision, DEFAULT_SETTINGS, OPENING_SILL_KEY, type BimElement, type ModelState, type Opening, type Wall } from "@permitzip/bim-kernel";
import { profiledWallPieces } from "../../bim-lint/src/geometry/wall-pieces";
import { MM } from "../src/coords";
import { elementSolids, type Solid } from "../src/native-geometry";

function volumeMm3(s: Solid): number {
  const p = s.mesh?.positions;
  const idx = s.mesh?.indices;
  if (!p || !idx) return 0;
  const at = (i: number): [number, number, number] => [
    ((p[i * 3] ?? 0) + s.center[0]) / MM,
    ((p[i * 3 + 1] ?? 0) + s.center[1]) / MM,
    ((p[i * 3 + 2] ?? 0) + s.center[2]) / MM,
  ];
  let v = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = at(idx[t] ?? 0);
    const b = at(idx[t + 1] ?? 0);
    const c = at(idx[t + 2] ?? 0);
    v += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return Math.abs(v) / 6;
}

describe("3D mesh and clash convexes for cross-thickness sloped wall top (Issue #938)", () => {
  const levelId = asElementId("L1");
  const wallId = asElementId("w-eaves");
  const wall: Wall = {
    id: wallId,
    version: 0,
    authoredRev: {},
    partition: { discipline: "architecture", level: "Level 1", zone: "Z1" },
    kind: "wall",
    start: { x: 0, y: 0 },
    end: { x: 6000, y: 0 },
    thickness: 540,
    height: 2535,
    wallType: "Eaves wall",
    bodyProfile: [
      { atMm: 0, baseMm: 0, topMm: 2467.5, leftTopMm: 2400, rightTopMm: 2535 },
      { atMm: 6000, baseMm: 0, topMm: 2467.5, leftTopMm: 2400, rightTopMm: 2535 },
    ],
  };
  const win: Opening = {
    id: asElementId("win-1"),
    version: 0,
    authoredRev: {},
    partition: { discipline: "architecture", level: "Level 1", zone: "Z1" },
    kind: "opening",
    openingType: "window",
    mark: "W1",
    hostId: wallId,
    offset: 3000,
    width: 1200,
    height: 1200,
    position: { x: 3000, y: 0 },
    values: { [OPENING_SILL_KEY]: 900 },
  };
  const model: ModelState = {
    modelId: "viewer-938",
    revision: asRevision(1),
    elements: {
      [levelId]: { id: levelId, version: 0, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0, buildingStory: true } as BimElement,
      [wallId]: wall,
      [win.id]: win,
    },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };

  it("renders exact beveled 3D vertex heights and exact volume with zero phantom wedge", () => {
    const solids = elementSolids(wall, undefined, model);
    expect(solids).toHaveLength(1);
    const solid = solids[0] as Solid;
    expect(solid.shape).toBe("mesh");
    const pos = solid.mesh?.positions;
    expect(pos).toBeDefined();
    // In scene coords: x = kernel x, y = kernel z (height), z = -kernel y.
    // So kernel y = -270 (right face) is scene z = +0.27 m -> height 2.535 m;
    // kernel y = +270 (left face) is scene z = -0.27 m -> height 2.400 m.
    const leftTops: number[] = [];
    const rightTops: number[] = [];
    for (let i = 0; i < (pos?.length ?? 0); i += 3) {
      const yMm = (((pos?.[i + 1] ?? 0) + solid.center[1]) / MM);
      const kernelYMm = -(((pos?.[i + 2] ?? 0) + solid.center[2]) / MM);
      if (yMm > 2200) {
        if (Math.abs(kernelYMm - 270) < 0.5) leftTops.push(yMm);
        if (Math.abs(kernelYMm - -270) < 0.5) rightTops.push(yMm);
      }
    }
    expect(leftTops.length).toBeGreaterThan(0);
    expect(rightTops.length).toBeGreaterThan(0);
    for (const z of leftTops) expect(z).toBeCloseTo(2400, 1);
    for (const z of rightTops) expect(z).toBeCloseTo(2535, 1);

    // Exact volume: (6000 * 2467.5 - 1200 * 1200) * 540 mm³ = 7.2171 m³ (Float32 mesh vertices).
    expect(volumeMm3(solid) / 1e9).toBeCloseTo((6000 * 2467.5 - 1200 * 1200) * 540 / 1e9, 5);
  });

  it("builds exact beveled clash convexes with no phantom wedge above the lower face", () => {
    const pieces = profiledWallPieces(wall.bodyProfile ?? [], 6000, 0, (s, side) => ({ x: s, y: side * 270 }));
    expect(pieces).toHaveLength(1);
    const pts = pieces[0]?.points ?? [];
    const leftTops = pts.filter((p) => p.y > 0 && p.z > 1000).map((p) => p.z);
    const rightTops = pts.filter((p) => p.y < 0 && p.z > 1000).map((p) => p.z);
    expect(leftTops).toEqual([2400, 2400]);
    expect(rightTops).toEqual([2535, 2535]);
  });
});
