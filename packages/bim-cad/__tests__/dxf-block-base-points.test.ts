/**
 * @jest-environment node
 *
 * Each block of a DXF is placed by its own base point (#4885). The library gives every block the same point object and
 * writes the file's values into it, so all of them took the last one in the file, and the next file started from it.
 */
import { ACadVersion, Block, BlockRecord, CadDocument, DxfWriter, Insert, Line, XYZ, XYZ_Zero } from "@node-projects/acad-ts";
import { parseCadFile } from "../src/index";

type Point = readonly [number, number];
type Placed = { readonly block: string; readonly at: Point; readonly turn?: number; readonly scale?: number; readonly yScale?: number; readonly columns?: number };
const pairs = (...groups: readonly (string | number)[]) => groups.map(String);
const line = ([x, y]: Point) => pairs(0, "LINE", 8, 0, 10, x, 20, y, 30, 0, 11, x + 5, 21, y, 31, 0);
const insert = ({ block, at, turn = 0, scale = 1, yScale = scale, columns = 1 }: Placed) => pairs(0, "INSERT", 8, 0, 2, block, 10, at[0], 20, at[1], 30, 0, 41, scale, 42, yScale, 43, scale, 50, turn, 70, columns, 44, 12);
/** `base` null: the block says nothing about its base point, which then is 0,0. */
const block = (name: string, base: Point | null, ...inside: readonly string[][]) =>
  [...pairs(0, "BLOCK", 8, 0, 2, name, 70, 0), ...(base ? pairs(10, base[0], 20, base[1], 30, 0) : []), ...inside.flat(), ...pairs(0, "ENDBLK", 8, 0)];
const dxf = (blocks: readonly string[][], placed: readonly Placed[]) =>
  new TextEncoder().encode([...pairs(0, "SECTION", 2, "HEADER", 9, "$ACADVER", 1, "AC1015", 0, "ENDSEC", 0, "SECTION", 2, "BLOCKS"), ...blocks.flat(), ...pairs(0, "ENDSEC", 0, "SECTION", 2, "ENTITIES"), ...placed.flatMap(insert), ...pairs(0, "ENDSEC", 0, "EOF")].join("\n") + "\n");
/** Where each line starts. */
const starts = (bytes: Uint8Array): Point[] => parseCadFile(bytes, { format: "dxf" }).vectors.segments.map(([x, y]) => [Math.round(x * 1e6) / 1e6 + 0, Math.round(y * 1e6) / 1e6 + 0]);

const A = block("A", [10, 0], line([10, 0]));
const B = block("B", [40, 7], line([40, 7]));
const PLAIN = block("PLAIN", null, line([0, 0]));

it("the library alone still gives every block one point; if this fails, a new release got it right: drop `keepBlockBasePointsApart`", () => {
  expect(new Block().basePoint).toBe(new Block().basePoint);
});

it("places each block by its own base point, in any order", () => {
  const placed = [{ block: "A", at: [100, 0] }, { block: "B", at: [200, 0] }, { block: "PLAIN", at: [300, 0] }] as const;
  const expected = [[100, 0], [200, 0], [300, 0]];
  expect(starts(dxf([A, B, PLAIN], placed))).toEqual(expected);
  expect(starts(dxf([PLAIN, B, A], placed))).toEqual(expected);
});

it("one read leaves nothing behind for the next", () => {
  const plain = dxf([PLAIN], [{ block: "PLAIN", at: [100, 0] }]);
  expect(starts(plain)).toEqual([[100, 0]]);
  starts(dxf([A, B], [{ block: "B", at: [0, 0] }]));
  expect(starts(plain)).toEqual([[100, 0]]);
  expect([XYZ_Zero.x, XYZ_Zero.y, XYZ_Zero.z]).toEqual([0, 0, 0]);
  // A new block, such as a symbol in an export, starts at zero too.
  expect(new Block().basePoint).toMatchObject({ x: 0, y: 0, z: 0 });
});

it("a block inside a block uses its own base point, then its parent's", () => {
  // A stands 25,0 from its parent's base point, so its line starts there.
  const outer = block("OUTER", [30, 3], insert({ block: "A", at: [55, 3] }), line([30, 3]));
  expect(starts(dxf([A, outer], [{ block: "OUTER", at: [100, 50] }]))).toEqual([[125, 50], [100, 50]]);
  expect(starts(dxf([outer, A], [{ block: "OUTER", at: [100, 50], scale: 2 }]))).toEqual([[150, 50], [100, 50]]);
});

it("a turned or scaled insert still stands on its base point", () => {
  expect(starts(dxf([B], [{ block: "B", at: [200, 100], turn: 90 }, { block: "B", at: [300, 100], turn: 30, scale: -2 }]))).toEqual([[200, 100], [300, 100]]);
});

it("reads the same from a file that lists its blocks in a table, as CAD programs write it", () => {
  const doc = new CadDocument(ACadVersion.AC1032);
  for (const [name, x] of [["A", 10], ["B", 40]] as const) {
    const record = new BlockRecord(name);
    record.blockEntity.basePoint = new XYZ(x, 0, 0);
    record.entities.add(new Line(new XYZ(x, 0, 0), new XYZ(x + 5, 0, 0)));
    doc.blockRecords!.add(record);
    const placed = new Insert(record);
    placed.insertPoint = new XYZ(x * 10, 0, 0);
    doc.entities!.add(placed);
  }
  const chunks: string[] = [];
  DxfWriter.writeToStream({ write: (chunk: string) => { chunks.push(chunk); } }, doc, false);
  expect(starts(new TextEncoder().encode(chunks.join("")))).toEqual([[100, 0], [400, 0]]);
});

it("keeps a rotated child's origin on its insertion under unequal parent scales", () => {
  const outer = block("OUTER", [30, 3], insert({ block: "B", at: [55, 3], turn: 90 }));
  const bytes = dxf([B, outer], [{ block: "OUTER", at: [100, 50], scale: 3, yScale: 2 }]);
  expect(starts(bytes)).toEqual([[175, 50]]);
  const segment = parseCadFile(bytes, { format: "dxf" }).vectors.segments[0];
  if (!segment) throw new Error("Expected a line from the nested block");
  const [x, y, endX, endY] = segment;
  expect(endX - x).toBeCloseTo(0);
  expect(endY - y).toBeCloseTo(10);
});

it("turns the array spacing with the insert without scaling the spacing", () => {
  expect(starts(dxf([B], [{ block: "B", at: [20, 10], turn: 90, scale: 2, columns: 2 }])))
    .toEqual([[20, 10], [20, 22]]);
});

it("measures a nested label perpendicular to its baseline after a mirrored, unequal scale", () => {
  const label = block("LABEL", [10, 0], pairs(0, "TEXT", 8, 0, 10, 10, 20, 0, 30, 0, 40, 2, 1, "BAY", 50, 0));
  const outer = block("OUTER", [30, 3],
    insert({ block: "LABEL", at: [55, 3], turn: 90 }),
    insert({ block: "LABEL", at: [60, 3], turn: 45 }));
  const bytes = dxf([label, outer], [{ block: "OUTER", at: [100, 50], scale: 2, yScale: -3 }]);
  // The vertical label's height doubles along X. At 45°, the transformed baseline runs (2, -3)
  // and the perpendicular separation of the cap line and baseline is 12 * sqrt(2 / 13).
  expect(parseCadFile(bytes, { format: "dxf" }).vectors.texts).toMatchObject([
    { x: 150, y: 50, height: 4, rotationDeg: -90, text: "BAY" },
    { x: 160, y: 50, height: 4.707, rotationDeg: -56.3, text: "BAY" },
  ]);
});
