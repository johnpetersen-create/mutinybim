/**
 * @jest-environment node
 *
 * A flat face with holes, filled with triangles. The mesh export, printed 3D
 * views, mesh files and the 3D view's cut walls all use the one helper, so one
 * fixture runs through each: a 10 x 8 m face with two 1 m square holes covers
 * 80 - 2 = 78 m2, and nothing covers a hole.
 *
 * Fails on the previous code: a corner where two holes were cut open is in the
 * ring twice, and the second cut could leave from the copy facing away from
 * its hole. Holes one above the other covered 145 m2, on a diagonal 139 m2.
 */
import { coverFace, DEFAULT_SETTINGS, faceTriangles, roundBore, type ModelState, type Vec2 } from "../src";
import { mergeHolesIntoRing, signedArea2, triangulatePolygon2 } from "../src/drawing/cap-triangles";
import { viewSolid3d } from "../src/drawing/solids";
import { extractExportScene } from "../src/export/mesh-scene";
import { Log } from "./a13a-fixtures";

type Triangle = readonly [Vec2, Vec2, Vec2];

const M2 = 1e6;
const rect = (x: number, y: number, w: number, h: number): Vec2[] => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const FACE = rect(0, 0, 10_000, 8000);
const LAYOUTS = [
  ["side by side", [rect(1000, 1000, 1000, 1000), rect(4000, 1000, 1000, 1000)]],
  ["one above the other", [rect(1000, 1000, 1000, 1000), rect(1000, 4000, 1000, 1000)]],
  ["on a diagonal", [rect(1000, 1000, 1000, 1000), rect(4000, 4000, 1000, 1000)]],
] as const;
const STACKED = LAYOUTS[1][1];

const trianglesOf = (points: readonly Vec2[], indices: ArrayLike<number>): Triangle[] =>
  Array.from({ length: indices.length / 3 }, (_, t) => [points[indices[3 * t]!]!, points[indices[3 * t + 1]!]!, points[indices[3 * t + 2]!]!] as const);
const areaOf = (triangles: readonly Triangle[]): number => triangles.reduce((sum, t) => sum + Math.abs(signedArea2(t)), 0);
const centreOf = (ring: readonly Vec2[]): Vec2 => ({ x: ring.reduce((s, p) => s + p.x, 0) / ring.length, y: ring.reduce((s, p) => s + p.y, 0) / ring.length });
function covers(t: Triangle, p: Vec2): boolean {
  const sides = [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]].map(([a, b]) => signedArea2([a!, b!, p]));
  return Math.abs(signedArea2(t)) > 0 && (sides.every((s) => s >= 0) || sides.every((s) => s <= 0));
}
/** The triangles fill the face once and leave its holes open. */
function expectFilled(triangles: readonly Triangle[], holes: readonly (readonly Vec2[])[], area: number): void {
  expect(areaOf(triangles) / M2).toBeCloseTo(area / M2, 6);
  for (const hole of holes) expect(triangles.filter((t) => covers(t, centreOf(hole)))).toEqual([]);
}

describe("a face with two or more holes", () => {
  describe.each(LAYOUTS)("holes %s", (_, holes) => {
    it.each([[false, false], [false, true], [true, false], [true, true]])("covers 78 m2 with the outline reversed %s and the holes reversed %s", (flipOutline, flipHoles) => {
      const turned = (ring: readonly Vec2[], flip: boolean) => (flip ? [...ring].reverse() : ring);
      const points = mergeHolesIntoRing(turned(FACE, flipOutline), holes.map((h) => turned(h, flipHoles)));
      expectFilled(trianglesOf(points, triangulatePolygon2(points)), holes, 78 * M2);
    });
  });

  it("fills round a grid of round holes, in an L-shaped outline", () => {
    const outline = [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 4000 }, { x: 5000, y: 4000 }, { x: 5000, y: 8000 }, { x: 0, y: 8000 }];
    const holes = [1000, 2500, 4000, 7000, 8500].flatMap((x) => [1000, 2500, ...(x < 5000 ? [5000, 7000] : [])].map((y) => roundBore({ x, y }, 400)));
    expect(holes).toHaveLength(16);
    const face = coverFace(outline, holes)!;
    // 10 x 4 m and 5 x 4 m, less sixteen 64-gons drawn round a 200.001 mm radius: 64 r2 tan(pi / 64) each.
    expectFilled(trianglesOf(face.points, face.triangles), holes, 60 * M2 - 16 * 64 * 200.001 ** 2 * Math.tan(Math.PI / 64));
  });

  it.each([45, 135, 225, 315])("fills round holes in line on a floor turned %s degrees, where rounding leaves their corners just out of line", (deg) => {
    const [cos, sin] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
    // Turned about its middle, 5.5 x 10 m, with 12-sided holes of 200 mm radius on 1.5 m centres.
    const turned = (x: number, y: number): Vec2 => ({ x: (x - 2750) * cos - (y - 5000) * sin, y: (x - 2750) * sin + (y - 5000) * cos });
    const outline = rect(0, 0, 5500, 10_000).map((p) => turned(p.x, p.y));
    const spots = [0, 1].flatMap((i) => [0, 1, 2, 3, 4].map((j) => ({ x: 2000 + 1500 * i, y: 2000 + 1500 * j })));
    const hole = ({ x, y }: Vec2) => Array.from({ length: 12 }, (_, k) => turned(x + 200 * Math.cos((k * Math.PI) / 6), y + 200 * Math.sin((k * Math.PI) / 6)));
    // Every choice of two of the ten places, and all ten.
    for (const at of [...spots.flatMap((a, i) => spots.slice(i + 1).map((b) => [a, b])), spots]) {
      const holes = at.map(hole);
      const face = coverFace(outline, holes)!;
      expect(face).not.toBeNull();
      // A regular 12-gon of radius r covers 3 r2.
      expectFilled(trianglesOf(face.points, face.triangles), holes, 55 * M2 - holes.length * 3 * 200 ** 2);
    }
  });

  it.each([
    ["square holes at 45 degrees", 4, 45, 6, 2, 750],
    ["8-sided holes at 120 degrees", 8, 120, 6, 5, 1000],
    ["a row of 6-sided holes at 90 degrees", 6, 90, 3, 1, 750],
  ])("fills a turned floor with a grid of %s", (_, sides, deg, across, up, marginMm) => {
    const pitch = up === 1 ? 1000 : 2000;
    const [cos, sin] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
    const turned = (x: number, y: number): Vec2 => ({ x: x * cos - y * sin, y: x * sin + y * cos });
    const [w, h] = [2 * marginMm + (across - 1) * pitch, 2 * marginMm + (up - 1) * pitch];
    const holes = Array.from({ length: across * up }, (_h, i) => {
      const [x, y] = [marginMm + pitch * Math.floor(i / up), marginMm + pitch * (i % up)];
      return Array.from({ length: sides }, (_c, k) => turned((x / 1000 + 0.25 * Math.cos((2 * Math.PI * k) / sides)) * 1000, (y / 1000 + 0.25 * Math.sin((2 * Math.PI * k) / sides)) * 1000));
    });
    const face = coverFace(rect(0, 0, w, h).map((p) => turned(p.x, p.y)), holes)!;
    expect(face).not.toBeNull();
    // A regular polygon of n sides and radius r covers n r2 sin(2 pi / n) / 2.
    expectFilled(trianglesOf(face.points, face.triangles), holes, w * h - (holes.length * sides * 250 ** 2 * Math.sin((2 * Math.PI) / sides)) / 2);
  });

  it("fills round a hole that touches the edge, as an older record can hold", () => {
    const holes = [rect(4000, 4000, 1000, 1000), rect(0, 7000, 500, 600)];
    const face = coverFace(FACE, holes)!;
    expectFilled(trianglesOf(face.points, face.triangles), holes, 78.7 * M2);
  });

  it("does not go through every corner again for every triangle", () => {
    // A 12 x 3 m wall face with 64 round sleeves, counting how often its corners are read.
    let reads = 0;
    const counted = (p: Vec2): Vec2 => ({ get x() { reads++; return p.x; }, get y() { return p.y; } });
    const holes = Array.from({ length: 64 }, (_, i) => roundBore({ x: 3000 + (i % 16) * 500, y: 400 + Math.floor(i / 16) * 700 }, 203));
    const ring = mergeHolesIntoRing(rect(0, 0, 12_000, 3000), holes);
    expect(triangulatePolygon2(ring.map(counted))).toHaveLength(3 * (ring.length - 2));
    // Going through them all reads each corner about seven times for every corner there is.
    expect(reads / ring.length).toBeLessThan(ring.length / 2);
  });

  it("says it can't when a hole lies outside the face", () => {
    expect(coverFace(FACE, [rect(12_000, 1000, 1000, 1000)])).toBeNull();
  });
});

describe("a 200 mm floor with one opening above the other", () => {
  const m = new Log({ modelId: "face-holes", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  m.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m.ok({ type: "create_element", elementId: "floor", kind: "slab", levelId: "L1", placement: { kind: "area", outline: FACE, holes: STACKED }, size: { thicknessMm: 200 } });

  /** Its level faces, top and underside, as plan triangles; and the volume its faces enclose, outward positive. */
  function facesOf(positions: ArrayLike<number>, indices: ArrayLike<number>): { readonly level: readonly (readonly Triangle[])[]; readonly volumeM3: number } {
    const byZ = new Map<number, Triangle[]>();
    let six = 0;
    for (let t = 0; t < indices.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => [0, 1, 2].map((axis) => positions[3 * indices[t + k]! + axis]!)) as [number[], number[], number[]];
      six += a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) + a[1]! * (b[2]! * c[0]! - b[0]! * c[2]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!);
      if (a[2] !== b[2] || b[2] !== c[2]) continue;
      byZ.set(a[2]!, [...(byZ.get(a[2]!) ?? []), [a, b, c].map((p) => ({ x: p[0]!, y: p[1]! })) as unknown as Triangle]);
    }
    return { level: [...byZ.values()], volumeM3: six / 6 / 1e9 };
  }

  it("exports with both openings open", () => {
    const node = extractExportScene(m.head, { kind: "model" }).nodes.find((n) => n.id === "floor")!;
    const { level, volumeM3 } = facesOf(node.positions, node.indices);
    expect(level).toHaveLength(2);
    for (const face of level) expectFilled(face, STACKED, 78 * M2);
    expect(volumeM3).toBeCloseTo(78 * 0.2, 5);
  });

  it("prints as one body, not as pieces with their seams drawn", () => {
    const solid = viewSolid3d(m.head, m.head.elements["floor"]!, 0)!;
    expect(solid.pieces).toHaveLength(0);
    const { level, volumeM3 } = facesOf(solid.mesh!.positions, solid.mesh!.indices);
    expect(level).toHaveLength(2);
    for (const face of level) expectFilled(face, STACKED, 78 * M2);
    expect(volumeM3).toBeCloseTo(78 * 0.2, 5);
  });

  it("fills the same face in a mesh file", () => {
    const flat = faceTriangles([FACE, ...STACKED].map((ring) => ring.map((p) => ({ ...p, z: 0 }))))!;
    const points = Array.from({ length: flat.length / 3 }, (_, i) => ({ x: flat[3 * i]!, y: flat[3 * i + 1]! }));
    expectFilled(trianglesOf(points, points.map((_, i) => i)), STACKED, 78 * M2);
  });
});
