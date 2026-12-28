/**
 * @jest-environment node
 *
 * What the drawing loops do at their edges: rings that close back to their first corner, table rows longer than
 * the table, clearances that merge into an L, and meshes or prisms with a corner missing.
 */
import { drawPartClearancesBatch, renderStructuredTablePrimitives, type Vec2 } from "../src";
import { meshCutLoops } from "../src/drawing/mesh-projection";
import { cleanPolygon, clipPolygonToConvex, clipSegmentToPolygon, pointInPolygon, polygonBounds, triangulateSimplePolygon, uncoveredPolygonPieces } from "../src/drawing/polygon-clip";
import { convexPrismMesh } from "../src/drawing/prism-mesh";
import { meshAabbCorners } from "../src/drawing/solids";

const rect = (x0: number, y0: number, x1: number, y1: number): [Vec2, Vec2, Vec2, Vec2] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

describe("drawing loops at their edges", () => {
  test("two clearances that meet in an L draw its six sides once, in order", () => {
    const sides: string[] = [];
    const line = (a: Vec2, b: Vec2) => sides.push(`${a.x},${a.y} ${b.x},${b.y}`);
    const zone = (corners: [Vec2, Vec2, Vec2, Vec2]) => ({ name: "Working space", corners, line, text: () => undefined });
    drawPartClearancesBatch([zone(rect(0, 0, 2000, 1000)), zone(rect(0, 1000, 1000, 3000))]);
    expect(sides).toEqual([
      "0,0 2000,0",
      "1000,1000 2000,1000",
      "0,3000 1000,3000",
      "0,0 0,3000",
      "1000,1000 1000,3000",
      "2000,0 2000,1000",
    ]);
  });

  test("cells past a table's last column aren't printed, and still count toward the row's height", () => {
    const render = (row: string[]) =>
      renderStructuredTablePrimitives(
        { title: null, headers: ["Item", "Load"], rows: [row, ["last", "1"]], summaryLines: [], statusLines: [], footnotes: [] },
        { x: 0, y: 0 },
        { widthMm: 100 },
      ).primitives.flatMap((p) => (p.kind === "text" ? [p] : []));
    const plain = render(["pump", "2"]);
    const long = render(["pump", "2", "four words not printed"]);
    expect(long.map((t) => t.text)).toEqual(plain.map((t) => t.text));
    const lastRowY = (texts: typeof plain) => texts.find((t) => t.text === "last")?.at.y ?? NaN;
    // One extra cell of four words wraps to four lines, so its row is three lines taller.
    expect(lastRowY(long) - lastRowY(plain)).toBeCloseTo(3 * 1.9 * 1.48, 6);
  });

  test("a clipped ring keeps its corner order across the edge that closes it", () => {
    // Only the closing side, from the last corner back to the first, crosses into the clip.
    expect(clipPolygonToConvex([{ x: 5, y: 2 }, { x: 5, y: 8 }, { x: -5, y: 8 }, { x: -5, y: 2 }], rect(0, 0, 10, 10))).toEqual([
      { x: 5, y: 2 },
      { x: 5, y: 8 },
      { x: 0, y: 8 },
      { x: 0, y: 2 },
    ]);
  });

  test("an L is cut into ears by position, even where two corners share a point", () => {
    const area = (tris: ReturnType<typeof triangulateSimplePolygon>) =>
      tris.reduce((sum, [a, b, c]) => sum + ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2, 0);
    const corner = { x: 0, y: 0 };
    const ell = [corner, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 20 }, { x: 0, y: 20 }];
    expect(triangulateSimplePolygon(ell, true)).toHaveLength(4);
    expect(area(triangulateSimplePolygon(ell, true))).toBeCloseTo(300, 9);
    // Kept corners include the repeated one. Only its position tells the two apart, so this is the exact result to hold.
    const repeated = [...ell, corner];
    expect(triangulateSimplePolygon(repeated, true).map((tri) => tri.map((p) => repeated.indexOf(p)))).toEqual([
      [1, 2, 3],
      [3, 4, 5],
    ]);
  });

  test("an outline missing a corner stops the clip instead of leaving that side open", () => {
    // Stored data can hold a null the type doesn't allow. Skipping it would keep the part that should be cut away.
    const damaged: Vec2[] = JSON.parse('[{"x":0,"y":0},{"x":10,"y":0},{"x":10,"y":10},null]');
    const outside = rect(-5, 12, -3, 14);
    const message = "An outline is missing one of its corners.";
    expect(() => clipPolygonToConvex(outside, damaged)).toThrow(message);
    expect(() => clipPolygonToConvex(damaged, rect(-20, -20, 20, 20))).toThrow(message);
    expect(() => pointInPolygon({ x: 2, y: 1 }, damaged)).toThrow(message);
  });

  test.each([0, 1, 2, 3])("reports missing corner %i wherever it falls in a closed outline", (i) => {
    const damaged = rect(0, 0, 10, 10);
    Reflect.deleteProperty(damaged, i); // a sparse ring has length four but just three points
    const message = "An outline is missing one of its corners.";
    expect(() => polygonBounds(damaged)).toThrow(message);
    expect(() => cleanPolygon(damaged)).toThrow(message);
    expect(() => pointInPolygon({ x: 2, y: 1 }, damaged)).toThrow(message);
    expect(() => pointInPolygon({ x: 0, y: 5 }, damaged)).toThrow(message);
    expect(() => clipSegmentToPolygon({ x: -1, y: 2 }, { x: 11, y: 2 }, damaged)).toThrow(message);
    expect(uncoveredPolygonPieces(damaged, [])).toBeNull();
  });

  test("a mesh's box still counts the coordinates it has when one is absent", () => {
    const positions = [0, 0, 0, 5, 10, 20];
    delete positions[3];
    const box = meshAabbCorners(positions);
    expect(box).toHaveLength(8);
    expect(box[7]).toEqual({ x: 0, y: 10, z: 20 });
  });

  test("a mesh triangle without its corner says so instead of failing on a property of undefined", () => {
    const corners = [{ u: 0, v: 0, near: -1 }, { u: 10, v: 0, near: 1 }, { u: 0, v: 10, near: 1 }];
    const cut = (indices: number[]) =>
      meshCutLoops(Uint32Array.from(indices), corners, (p) => p.near, (a, b, t) => ({ u: a.u + (b.u - a.u) * t, v: a.v + (b.v - a.v) * t }));
    expect(cut([0, 1, 2])).toEqual([]);
    expect(() => cut([0, 1, 7])).toThrow("A mesh triangle is missing one of its corners.");
    expect(() => cut([0, 1])).toThrow("A mesh triangle is missing one of its corners.");
  });

  test("a prism missing a corner at one end says so instead of failing on undefined", () => {
    const end = (z: number): Array<[number, number, number]> => [[0, 0, z], [10, 0, z], [0, 10, z]];
    expect(convexPrismMesh([end(0), end(5)]).indices).toHaveLength(24);
    expect(() => convexPrismMesh([end(0), end(5).slice(0, 2)])).toThrow("A prism's two end rings don't match corner for corner.");
    expect(() => convexPrismMesh([end(0).slice(0, 2), end(5)])).toThrow("A prism needs an end ring of at least three corners.");
  });
});
