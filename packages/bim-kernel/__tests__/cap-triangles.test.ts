/**
 * @jest-environment node
 *
 * A face with several holes is covered once by its triangles: they add up to
 * the outline less the holes, and none lies over a hole.
 *
 * Fails on the previous code: the cut from one hole leaves its corner in the
 * ring twice, and the next hole's cut could start from the copy on the far
 * side of it. A 10 x 8 m floor with two 1 m openings, one above the other,
 * exported 145 m² of top face where 78 m² was right. A cut could also run
 * through a corner in line with it that rounding put a hair to one side.
 */
import { DEFAULT_SETTINGS, type ModelState, type Vec2 } from "../src";
import { mergeHolesIntoRing, signedArea2, triangulatePolygon2 } from "../src/drawing/cap-triangles";
import { viewSolid3d } from "../src/drawing/solids";
import { extractExportScene, type ExportMeshNode } from "../src/export/mesh-scene";
import { faceTriangles } from "../src/part-model";
import { Log } from "./a13a-fixtures";

type Ring = readonly Vec2[];

const M = 1000;
const rect = (x: number, y: number, w: number, h: number): Vec2[] => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const square = (x: number, y: number): Vec2[] => rect(x * M, y * M, M, M);
const round = (x: number, y: number, r: number, n = 24): Vec2[] => Array.from({ length: n }, (_, i) => ({ x: (x + r * Math.cos((2 * Math.PI * i) / n)) * M, y: (y + r * Math.sin((2 * Math.PI * i) / n)) * M }));
const turned = (ring: Ring, deg: number): Vec2[] => {
  const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  return ring.map((p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c }));
};

const FLOOR = rect(0, 0, 10 * M, 8 * M);
const ELL: Vec2[] = [{ x: 0, y: 0 }, { x: 10 * M, y: 0 }, { x: 10 * M, y: 4 * M }, { x: 5 * M, y: 4 * M }, { x: 5 * M, y: 8 * M }, { x: 0, y: 8 * M }];
const grid = (hole: (x: number, y: number) => Vec2[]): Vec2[][] => [1, 3, 5, 7, 9].flatMap((x) => [1, 3, 5, 7].map((y) => hole(x, y)));

const netArea = (outline: Ring, holes: readonly Ring[]): number => holes.reduce((sum, h) => sum - Math.abs(signedArea2(h)), Math.abs(signedArea2(outline)));

function triangles(outline: Ring, holes: readonly Ring[]): Vec2[][] {
  const ring = mergeHolesIntoRing(outline, holes);
  const index = triangulatePolygon2(ring);
  return Array.from({ length: index.length / 3 }, (_, t) => index.slice(t * 3, t * 3 + 3).map((i) => ring[i] as Vec2));
}

const LAYOUTS: ReadonlyArray<readonly [string, Ring, readonly Ring[]]> = [
  ["two square holes side by side", FLOOR, [square(1, 1), square(4, 1)]],
  ["two square holes stacked", FLOOR, [square(1, 1), square(1, 4)]],
  ["two square holes on a diagonal", FLOOR, [square(1, 1), square(4, 4)]],
  ["five round holes", FLOOR, [round(2, 2, 0.6), round(2, 6, 0.6), round(5, 4, 1), round(8, 2, 0.6), round(8, 6, 0.4)]],
  ["a grid of twenty square holes", FLOOR, grid((x, y) => rect((x - 0.4) * M, (y - 0.4) * M, 0.8 * M, 0.8 * M))],
  ["a grid of twenty round holes", FLOOR, grid((x, y) => round(x, y, 0.4, 12))],
  ["round holes in an L-shaped floor", ELL, [round(2, 2, 0.6), round(2, 6, 0.6), round(4, 5, 0.4), round(8, 2, 0.6)]],
  ["a hole in the bay of a C-shaped one", FLOOR, [
    [{ x: 2, y: 1 }, { x: 7, y: 1 }, { x: 7, y: 2 }, { x: 3, y: 2 }, { x: 3, y: 6 }, { x: 7, y: 6 }, { x: 7, y: 7 }, { x: 2, y: 7 }].map((p) => ({ x: p.x * M, y: p.y * M })),
    square(4, 3.5),
  ]],
];

describe("the triangles of a face with holes add up to the outline less the holes", () => {
  test.each(LAYOUTS)("%s", (_name, outline, holes) => {
    for (const deg of [0, 30, 45, 90, 180]) {
      const [o, hs] = [turned(outline, deg), holes.map((h) => turned(h, deg))];
      const tris = triangles(o, hs);
      const area = tris.reduce((sum, t) => sum + Math.abs(signedArea2(t)), 0);
      expect(area / M ** 2).toBeCloseTo(netArea(o, hs) / M ** 2, 6);
      expect(tris.filter((t) => signedArea2(t) < -1e-3)).toEqual([]);
    }
  });

  /** How many times over the triangles cover the face: 1 when it is right. */
  const cover = (o: Ring, hs: readonly Ring[]) => triangles(o, hs).reduce((sum, t) => sum + Math.abs(signedArea2(t)), 0) / netArea(o, hs);

  test("rows of holes on a turned floor, whose corners line up but for rounding", () => {
    const wrong: string[] = [];
    // Metres. A 12-sided hole of 0.5 m at 2 m centres is one that failed: a bridge ran through a corner 5e-13 mm off it.
    for (const [pitch, r] of [[1, 0.3], [1.5, 0.375], [2, 0.5]] as const) for (const deg of [45, 135, 225]) for (const sides of [4, 12, 24]) {
      for (let across = 2; across <= 6; across++) for (let up = 1; up <= 5; up++) {
        const o = turned(rect(0, 0, (across + 0.5) * pitch * M, (up + 0.5) * pitch * M), deg);
        const hs = Array.from({ length: across * up }, (_, i) => turned(round((Math.floor(i / up) + 0.75) * pitch, ((i % up) + 0.75) * pitch, r, sides), deg));
        if (Math.abs(cover(o, hs) - 1) > 1e-6) wrong.push(`${across} x ${up} holes of ${sides} sides at ${pitch} m, turned ${deg}: ${cover(o, hs)}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  test("an ear whose far side runs a hair past a corner in line with it", () => {
    // Three square holes in a row on a floor turned 26.565 degrees. The bridges are clear; the ears weren't.
    const outline = [{ x: 0, y: 0 }, { x: 10062.305898749053, y: 5031.152949374528 }, { x: 7043.614129124337, y: 11068.53648862396 }, { x: -3018.691769624717, y: 6037.383539249432 }];
    const holes = [
      [{ x: 6083.132182998313, y: 4832.988683996203 }, { x: 5229.317214752851, y: 4406.081199873472 }, { x: 5656.224698875581, y: 3552.2662316280093 }, { x: 6510.039667121045, y: 3979.1737157507405 }],
      [{ x: 4741.491396498439, y: 4162.1682907462655 }, { x: 3887.6764282529766, y: 3735.2608066235352 }, { x: 4314.583912375709, y: 2881.4458383780725 }, { x: 5168.398880621171, y: 3308.353322500803 }],
      [{ x: 716.5690369988182, y: 2149.707110996455 }, { x: -137.24593124664432, y: 1722.7996268737238 }, { x: 289.66155287608683, y: 868.9846586282613 }, { x: 1143.4765211215492, y: 1295.8921427509924 }],
    ];
    expect(cover(outline, holes)).toBeCloseTo(1, 6);
  });

  test("a layout that was right keeps its ring, corner for corner", () => {
    const [a, b] = [square(1, 1), square(4, 1)];
    // Each hole is cut from its first right-hand corner, clockwise and back: the right one from the floor's south-east corner, then the left one from the right one's.
    const at = (x: number, y: number) => ({ x: x * M, y: y * M });
    expect(mergeHolesIntoRing(FLOOR, [a, b])).toEqual([
      at(0, 0), at(10, 0), at(5, 2), at(5, 1), at(4, 1), at(4, 2),
      at(2, 2), at(2, 1), at(1, 1), at(1, 2), at(2, 2), at(4, 2),
      at(5, 2), at(10, 0), at(10, 8), at(0, 8),
    ]);
  });
});

/** A 10 x 8 m floor, 200 mm thick, its top on the level, with these openings. */
function floorModel(holes: readonly Ring[]): ModelState {
  const m = new Log({ modelId: "cap-triangles", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  m.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m.ok({ type: "create_element", elementId: "floor", kind: "slab", levelId: "L1", placement: { kind: "area", outline: FLOOR, holes }, size: { thicknessMm: 200 } });
  return m.head;
}

type P3 = readonly [number, number, number];

function solidTriangles({ positions, indices }: Pick<ExportMeshNode, "positions" | "indices">): P3[][] {
  const at = (i: number): P3 => [positions[i * 3] as number, positions[i * 3 + 1] as number, positions[i * 3 + 2] as number];
  return Array.from({ length: indices.length / 3 }, (_, t) => [0, 1, 2].map((k) => at(indices[t * 3 + k] as number)));
}

/** The volume the triangles close round, positive when they face out. */
const volume = (tris: readonly P3[][]): number => tris.reduce((sum, [a, b, c]) => sum + (a![0] * (b![1] * c![2] - b![2] * c![1]) - a![1] * (b![0] * c![2] - b![2] * c![0]) + a![2] * (b![0] * c![1] - b![1] * c![0])) / 6, 0);

/** Edges some triangle runs along with no other running back: none on a closed body. */
function openEdges(tris: readonly P3[][]): string[] {
  const runs = new Map<string, number>();
  for (const t of tris) {
    t.forEach((p, i) => {
      const [from, to] = [p.join(), t[(i + 1) % 3]!.join()];
      const [key, by] = from < to ? [`${from} ${to}`, 1] : [`${to} ${from}`, -1];
      runs.set(key, (runs.get(key) ?? 0) + by);
    });
  }
  return [...runs].filter(([, n]) => n !== 0).map(([key]) => key);
}

const covers = (t: readonly Vec2[], p: Vec2): boolean => {
  const sides = t.map((a, i) => signedArea2([a, t[(i + 1) % 3] as Vec2, p]));
  return sides.every((s) => s >= 0) || sides.every((s) => s <= 0);
};

describe("a floor with two openings, one above the other", () => {
  const holes = [square(1, 1), square(1, 4)];
  const model = floorModel(holes);

  test("exports with the right area and volume, closed, and its openings open", () => {
    const node = extractExportScene(model, { kind: "model" }).nodes.find((n) => n.id === "floor");
    if (!node) throw new Error("the floor didn't export");
    const tris = solidTriangles(node);
    for (const z of [0, -200]) {
      const cap = tris.filter((t) => t.every((p) => Math.abs(p[2] - z) < 1e-6)).map((t) => t.map(([x, y]) => ({ x, y })));
      expect(cap.reduce((sum, t) => sum + Math.abs(signedArea2(t)), 0) / M ** 2).toBeCloseTo(78, 6);
      // Middle and corners of each opening, 10 mm in; and the floor between the two is there.
      for (const hole of [1, 4]) for (const [dx, dy] of [[0.5, 0.5], [0.01, 0.01], [0.99, 0.01], [0.99, 0.99], [0.01, 0.99]] as const) {
        expect(cap.filter((t) => covers(t, { x: (1 + dx) * M, y: (hole + dy) * M }))).toEqual([]);
      }
      expect(cap.filter((t) => covers(t, { x: 1510, y: 3020 }))).not.toEqual([]);
    }
    expect(volume(tris) / M ** 3).toBeCloseTo(78 * 0.2, 6);
    expect(openEdges(tris)).toEqual([]);
  });

  test("prints in 3D as one closed body, with no seams between pieces", () => {
    const solid = viewSolid3d(model, model.elements.floor!, 0);
    expect(solid?.pieces).toHaveLength(0);
    // 12 corners: their top, bottom and upright edges are the creases.
    expect(solid?.mesh?.edges?.filter((e) => e.sharp)).toHaveLength(36);
  });

  test("is one face an import can split into triangles", () => {
    const tris = faceTriangles([FLOOR, ...holes].map((ring) => ring.map((p) => ({ ...p, z: 0 }))));
    expect(tris).not.toBeNull();
  });
});
