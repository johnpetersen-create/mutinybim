/** @jest-environment node */
import {
  asElementId, asRevision, bodyFootprintInBand, DEFAULT_SETTINGS, findPathsOfTravel, planObstaclesInBand, pointOutlineDistance, sweepSection,
  type FootprintPiece, type ModelState, type PartInstance, type PartTypeElement, type PlanObstacle, type Vec2,
} from "../src/index";

/**
 * What a body stands on between 50 mm and 2 m, for a route to go round: its own plan shape, inside corners
 * and holes included, and only what is in the band.
 */
interface Mesh { readonly positions: Float64Array; readonly indices: Uint32Array; readonly edges: readonly [] }
const meshOf = (body: { readonly positionsMm: readonly number[]; readonly indices: readonly number[] } | null): Mesh => {
  if (!body) throw new Error("The test body can't be swept.");
  return { positions: Float64Array.from(body.positionsMm), indices: Uint32Array.from(body.indices), edges: [] };
};
const at = (x: number, y: number, z = 0) => ({ x, y, z });
/** A `w` by `h` section to the left of travel. */
const box = (w: number, h: number) => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
const turned = (mesh: Mesh, deg: number, dx: number, dy: number): Mesh => {
  const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  const positions = mesh.positions.slice();
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!, y = positions[i + 1]!;
    positions[i] = x * c - y * s + dx;
    positions[i + 1] = x * s + y * c + dy;
  }
  return { ...mesh, positions };
};
const joined = (a: Mesh, b: Mesh): Mesh => ({
  positions: Float64Array.from([...a.positions, ...b.positions]),
  indices: Uint32Array.from([...a.indices, ...Array.from(b.indices, (i) => i + a.positions.length / 3)]),
  edges: [],
});

const BAND = [50, 2000] as const;
const read = (mesh: Mesh, [bottom, top]: readonly [number, number] = BAND) => bodyFootprintInBand({ pieces: [], mesh }, bottom, top);
const covers = (pieces: readonly FootprintPiece[], x: number, y: number) => pieces.some((p) => pointOutlineDistance({ x, y }, p.outline) === 0);
const areaOf = (outline: readonly Vec2[]) => outline.reduce((sum, p, i) => { const q = outline[(i + 1) % outline.length]!; return sum + (p.x * q.y - q.x * p.y) / 2; }, 0);
const area = (pieces: readonly FootprintPiece[]) => pieces.reduce((sum, p) => sum + areaOf(p.outline), 0);
const grades = (pieces: readonly FootprintPiece[]) => [...new Set(pieces.map((p) => p.grade))];

// Three legs, 20 mm wide, to the right of travel: 4 m up, 4 m across, 4 m down.
const U = [at(0, 0), at(0, 4000), at(4000, 4000), at(4000, 0)];
const trim = (path: readonly { x: number; y: number; z: number }[], base = 100, height = 100) => meshOf(sweepSection(box(-20, height), path.map((p) => ({ ...p, z: base }))));

describe("bodyFootprintInBand", () => {
  it("takes a U-shaped trim as the strip it stands on, and leaves the floor inside it open", () => {
    const { pieces, flat } = read(trim(U));
    expect(flat).toBe(false);
    expect(grades(pieces)).toEqual(["exact"]);
    expect(covers(pieces, 2000, 2000)).toBe(false);
    for (const [x, y] of [[10, 2000], [2000, 3990], [3990, 2000]] as const) expect(covers(pieces, x, y)).toBe(true);
    // Two legs of 4 m, and 4 m less the two corners, by 20 mm.
    expect(area(pieces)).toBeCloseTo(20 * (4000 + 4000 + 3960), 3);
  });

  it("leaves the middle of a ring open, whether its top is in the band or above it", () => {
    for (const height of [100, 2400]) {
      const { pieces } = read(trim([...U, at(0, 0)], 0, height));
      expect(grades(pieces)).toEqual(["exact"]);
      expect(covers(pieces, 2000, 2000)).toBe(false);
      expect(covers(pieces, 2000, 10)).toBe(true);
      expect(area(pieces)).toBeCloseTo(4000 ** 2 - 3960 ** 2, 2);
    }
  });

  it("leaves the inside corner of an L open, and of the same L turned", () => {
    const counter = meshOf(sweepSection(box(600, 900), [at(0, 0), at(3000, 0), at(3000, 3000)]));
    // Turned, its corners are rounded to the micrometre: a few mm² in 3.24 m².
    for (const mesh of [counter, turned(counter, 33, 12_345, -678)]) expect(area(read(mesh).pieces)).toBeCloseTo(600 * (3000 + 3000 - 600), -1);
    expect(covers(read(counter).pieces, 1000, 2000)).toBe(false);
    expect(covers(read(counter).pieces, 2900, 2000)).toBe(true);
    const c = Math.cos((33 * Math.PI) / 180), s = Math.sin((33 * Math.PI) / 180);
    const spot = (x: number, y: number) => [x * c - y * s + 12_345, x * s + y * c - 678] as const;
    const pieces = read(turned(counter, 33, 12_345, -678)).pieces;
    expect(grades(pieces)).toEqual(["exact"]);
    expect(covers(pieces, ...spot(1000, 2000))).toBe(false);
    expect(covers(pieces, ...spot(2900, 2000))).toBe(true);
  });

  it("counts only what is in the band", () => {
    expect(read(trim(U, 2100)).pieces).toEqual([]);
    expect(read(trim(U, 0, 40)).pieces).toEqual([]);
    // A frame 3 m wide: two 300 mm legs under a beam 2.1 m up. A 2 m person walks through, a 2.2 m load does not.
    const frame = meshOf(sweepSection([
      { x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 2100 }, { x: 2700, y: 2100 }, { x: 2700, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 2400 }, { x: 0, y: 2400 },
    ], [at(0, 0), at(200, 0)]));
    expect(covers(read(frame).pieces, 100, 1500)).toBe(false);
    expect(area(read(frame).pieces)).toBeCloseTo(2 * 300 * 200, 3);
    expect(area(read(frame, [50, 2200]).pieces)).toBeCloseTo(3000 * 200, 3);
    // A rail rising from the floor to 4 m over 8 m of run: only its first half is below 2 m.
    const rising = read(meshOf(sweepSection(box(50, 1), [at(0, 0, 0), at(8000, 0, 4000)]))).pieces;
    const xs = rising.flatMap((p) => p.outline.map((q) => q.x));
    expect(Math.min(...xs)).toBeCloseTo(98, 0);
    expect(Math.max(...xs)).toBeCloseTo(4000, 0);
  });

  it("clips a sloped convex piece to the band too", () => {
    const ring = (x: number, z: number) => [at(x, 0, z), at(x, 50, z), at(x, 50, z + 50), at(x, 0, z + 50)];
    const { pieces } = bodyFootprintInBand({ pieces: [{ r0: ring(0, 0), r1: ring(8000, 4000), smooth: false, edge0: true, edge1: true }] }, 50, 2000);
    expect(pieces).toHaveLength(1);
    expect(pieces[0]).toMatchObject({ grade: "outer" });
    expect(Math.max(...pieces[0]!.outline.map((p) => p.x))).toBeCloseTo(4000, 6);
  });

  it("still blocks on a solid body, as one outline", () => {
    for (const height of [900, 2400]) {
      const { pieces } = read(meshOf(sweepSection(box(800, height), [at(0, 0), at(1200, 0)])));
      expect(pieces).toHaveLength(1);
      expect(pieces[0]).toMatchObject({ grade: "exact" });
      expect(area(pieces)).toBeCloseTo(1200 * 800, 3);
      expect(covers(pieces, 600, 400)).toBe(true);
    }
  });

  it("leaves no hole where two closed bodies in one mesh overlap", () => {
    const a = meshOf(sweepSection(box(1000, 2400), [at(0, 0), at(1000, 0)])), b = meshOf(sweepSection(box(1000, 2400), [at(500, 500), at(1500, 500)]));
    const { pieces } = read(joined(a, b));
    expect(grades(pieces)).toEqual(["exact"]);
    expect(covers(pieces, 750, 750)).toBe(true);
    expect(area(pieces)).toBeCloseTo(1_750_000, 2);
  });

  it("calls a mesh with an open edge outer, and says when a sheet covers no floor", () => {
    const whole = trim(U), torn = { ...whole, indices: whole.indices.slice(3) };
    const { pieces } = read(torn);
    expect(grades(pieces)).toEqual(["outer"]);
    expect(covers(pieces, 2000, 2000)).toBe(true);
    // The closed body beside it is still read as it is.
    expect(grades(read(joined(turned(whole, 0, 9000, 0), torn)).pieces)).toEqual(["exact", "outer"]);
    const sheet: Mesh = { positions: Float64Array.from([0, 0, 0, 1000, 0, 0, 1000, 0, 2400]), indices: Uint32Array.from([0, 1, 2]), edges: [] };
    expect(read(sheet)).toEqual({ pieces: [], flat: true });
    const beside = turned(whole, 0, 9000, 0);
    for (const mixed of [joined(beside, sheet), joined(sheet, beside)]) {
      const result = read(mixed);
      expect(result.flat).toBe(true);
      expect(grades(result.pieces)).toEqual(["exact"]);
      expect(area(result.pieces)).toBeCloseTo(area(read(beside).pieces), 2);
    }
  });

  it("matches a plumb line dropped through random bodies", () => {
    let seed = 7;
    const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
    /** Whether the plumb line at a point is inside the mesh anywhere in the band, from where it crosses the faces. */
    const plumb = (mesh: Mesh, x: number, y: number): boolean => {
      const zs: number[] = [];
      for (let t = 0; t < mesh.indices.length; t += 3) {
        const [a, b, c] = [0, 1, 2].map((k) => { const i = mesh.indices[t + k]! * 3; return at(mesh.positions[i]!, mesh.positions[i + 1]!, mesh.positions[i + 2]!); }) as [Vec2 & { z: number }, Vec2 & { z: number }, Vec2 & { z: number }];
        const d = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
        if (Math.abs(d) < 1e-6) continue;
        const v = ((x - a.x) * (c.y - a.y) - (y - a.y) * (c.x - a.x)) / d, w = ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)) / d;
        if (v >= 0 && w >= 0 && v + w <= 1) zs.push(a.z + (b.z - a.z) * v + (c.z - a.z) * w);
      }
      zs.sort((p, q) => p - q);
      for (let i = 0; i + 1 < zs.length; i += 2) if (zs[i + 1]! > 50 && zs[i]! < 2000) return true;
      return false;
    };
    let inside = 0, outside = 0;
    for (let k = 0; k < 40; k++) {
      const n = 3 + Math.floor(random() * 4);
      const path = Array.from({ length: n }, (_, i) => at(i * 1500 + random() * 600, random() * 3000, random() * 2600));
      const body = sweepSection([{ x: 0, y: 0 }, { x: 300, y: -40 }, { x: 260, y: 150 }, { x: 120, y: 150 }, { x: 110, y: 700 }, { x: 0, y: 700 }], path);
      if (!body) continue;
      const mesh = turned(meshOf(body), random() * 360, 0, 0);
      const { pieces } = read(mesh);
      expect(pieces.filter((p) => p.grade !== "exact")).toEqual([]);
      const xs = Array.from(mesh.positions).filter((_, i) => i % 3 === 0), ys = Array.from(mesh.positions).filter((_, i) => i % 3 === 1);
      for (let j = 0; j < 200; j++) {
        const x = Math.min(...xs) + random() * (Math.max(...xs) - Math.min(...xs)), y = Math.min(...ys) + random() * (Math.max(...ys) - Math.min(...ys));
        const want = plumb(mesh, x, y);
        expect({ k, x, y, covered: covers(pieces, x, y) }).toEqual({ k, x, y, covered: want });
        if (want) inside++; else outside++;
      }
    }
    expect(Math.min(inside, outside)).toBeGreaterThan(500);
  });
});

describe("planObstaclesInBand", () => {
  it("reads every notched outline of a part as its own shape, not only the first", () => {
    const lShape = (x: number): [number, number][] => [[x, 0], [x + 1200, 0], [x + 1200, 400], [x + 400, 400], [x + 400, 1000], [x, 1000]];
    const type: PartTypeElement = {
      id: asElementId("t"), kind: "part_type", version: 0, authoredRev: {},
      definition: {
        familyName: "Bench", typeName: "Bench", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], symbol: [], tagFields: ["mark"],
        geometry: [{ kind: "extrusion", profile: lShape(0), z: 0, height: 450 }, { kind: "extrusion", profile: lShape(3000), z: 0, height: 450 }],
        source: { kind: "ifc", entity: "IfcFurniture", typeName: "Bench", boundingBoxGeometry: true },
      },
    };
    const part: PartInstance = {
      id: asElementId("p"), kind: "part", version: 0, authoredRev: {}, typeId: type.id, levelId: asElementId("L1"),
      position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "B-1", values: {},
    };
    const level = { id: asElementId("L1"), kind: "level" as const, version: 0, authoredRev: {}, name: "Level 1", elevationMm: 0 };
    const model: ModelState = { modelId: "m", revision: asRevision(1), elements: { L1: level, t: type, p: part }, connections: [], settings: DEFAULT_SETTINGS };
    const { obstacles, unread } = planObstaclesInBand(model, "L1", { bottomMm: 50, topMm: 2000 });
    expect(unread).toEqual([]);
    expect(grades(obstacles)).toEqual(["exact"]);
    expect(area(obstacles)).toBeCloseTo(2 * (1200 * 400 + 400 * 600), 3);
    for (const x of [0, 3000]) {
      expect(covers(obstacles, x + 900, 800)).toBe(false);
      expect(covers(obstacles, x + 200, 800)).toBe(true);
    }
  });
});

describe("a start inside an outline larger than its body", () => {
  const square: Vec2[] = [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }, { x: 0, y: 1000 }];
  const from = (obstacles: readonly PlanObstacle[]) => findPathsOfTravel({
    obstacles, origins: [{ id: "a", at: { x: 500, y: 500 } }], targets: [{ id: "b", at: { x: 3000, y: 500 } }], widthMm: 600,
  }).routes[0];

  it("is not checked, and is no route only when the outline is exact", () => {
    expect(from([{ id: "torn", outline: square, grade: "outer" }])).toMatchObject({ status: "not_checked", reason: "inside_larger_outline", inside: "torn" });
    expect(from([{ id: "torn", outline: square, grade: "outer" }, { id: "post", outline: square, grade: "exact" }])).toMatchObject({ status: "no_route", inside: "post" });
  });
});
