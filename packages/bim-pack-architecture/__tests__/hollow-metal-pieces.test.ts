/** @jest-environment node */
// The steel of a pressed-metal frame laid flat. The sizes are the worked case, by hand, not read back from the detail.
import { MeshCache } from "@permitzip/bim-geometry";
import { partBodyMeshes, partSymbolLines, partTypeIssues, setPartMeshProvider } from "@permitzip/bim-kernel";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { HOLLOW_METAL_DEFAULT, hollowMetalDetail, type HollowMetalDetail, type HollowMetalOpening } from "../src/hollow-metal";
import { HOLLOW_METAL_CUT_LIST, HOLLOW_METAL_PIECE_GROUP, hollowMetalPieceTypes } from "../src/hollow-metal-pieces";

const detailOf = (change: Partial<HollowMetalOpening> = {}): HollowMetalDetail => {
  const result = hollowMetalDetail({ ...HOLLOW_METAL_DEFAULT, ...change });
  if (!result.ok) throw new Error(result.problems.join(" "));
  return result.detail;
};
const detail = detailOf(), pieces = hollowMetalPieceTypes(detail);
const byMark = (mark: string, from = pieces) => {
  const found = from.find((piece) => piece.mark === mark);
  if (!found) throw new Error(`no ${mark}`);
  return found.definition;
};
/** The symbol's lines, as plans draw it at fine detail. */
const lines = (mark: string, from = pieces) => partSymbolLines(byMark(mark, from), {}, "plan", "fine") ?? [];
type Drawn = ReturnType<typeof lines>[number];
const closedLines = (drawn: readonly Drawn[]) => drawn.flatMap((line) => (line.kind === "polyline" && line.closed ? [line.points as readonly (readonly [number, number])[]] : []));
const extent = (points: readonly (readonly [number, number])[]) => [0, 1].map((i) => [Math.min(...points.map((p) => p[i] ?? 0)), Math.max(...points.map((p) => p[i] ?? 0))]);

beforeAll(async () => setPartMeshProvider(new MeshCache(await nodeManifoldEngine())));
afterAll(() => setPartMeshProvider(null));

it("makes one sound part type for each row of the cut list, in its order", () => {
  expect(pieces.map(({ mark, qty }) => [mark, qty])).toEqual([["HM-1-HJ", 1], ["HM-1-SJ", 1], ["HM-1-HD", 1], ["HM-1-P1", 3], ["HM-1-P2", 1], ["HM-1-P3", 1], ["HM-1-S1", 6], ["HM-1-S2", 2], ["HM-1-A1", 8], ["HM-1-A2", 2]]);
  for (const { mark, definition } of pieces) {
    expect(definition).toMatchObject({ familyName: HOLLOW_METAL_PIECE_GROUP, typeMark: mark });
    expect(partTypeIssues(definition)).toEqual([]);
  }
});

it("prints the worked sizes", () => {
  expect(byMark("HM-1-HJ").typeValues).toEqual({ hm_piece: "Hinge jamb", hm_steel: 1.6, hm_width: 295.75, hm_length: 2197, hm_mass: 8.16 });
  expect(byMark("HM-1-HD").typeValues).toMatchObject({ hm_width: 295.75, hm_length: 1021, hm_mass: 3.79 });
  expect(byMark("HM-1-P1").typeValues).toMatchObject({ hm_steel: 4.8, hm_width: 38, hm_length: 230, hm_mass: 0.33 });
  expect(byMark("HM-1-A1").typeValues).toMatchObject({ hm_steel: 1.5, hm_width: 40, hm_length: 206.61 });
  // Where the clip folds: a leg's flat of 29.3 and half of a 3.5 bend in from each end.
  expect([...new Set(lines("HM-1-A1").flatMap((line) => (line.kind === "line" ? [line.from, line.to].map(([x]) => Math.round(Number(x) * 100) / 100) : [])))]).toEqual([31.05, 175.55]);
});

it("draws each jamb's preps where they fall on the flat, on opposite sides for the two jambs", () => {
  const seats = closedLines(lines("HM-1-HJ")).slice(1).map(extent);
  // Pull side on top: 295.75 less 99.34 and 56.97.
  expect(seats).toHaveLength(3);
  seats.forEach(([x, y], i) => {
    const center = [250, 1075, 1900][i] ?? 0;
    expect(x?.[0]).toBeCloseTo(center - 57, 2);
    expect(x?.[1]).toBeCloseTo(center + 57, 2);
    expect(y?.[0]).toBeCloseTo(196.41, 1);
    expect(y?.[1]).toBeCloseTo(238.78, 1);
  });
  const [strike] = closedLines(lines("HM-1-SJ")).slice(1).map(extent);
  expect(strike?.[0]).toEqual([945, 1160]);
  expect(strike?.[1]?.[0]).toBeCloseTo(56.97, 2);
  expect(strike?.[1]?.[1]).toBeCloseTo(99.34, 2);
  const silencers = lines("HM-1-SJ").flatMap((line) => (line.kind === "circle" ? [[Number(line.center[0]), Number(line.center[1]), Number(line.radius)]] : []));
  expect(silencers.map(([x]) => x)).toEqual([250, 1250, 1900]);
  for (const [, y, r] of silencers) { expect(y).toBeCloseTo(111.91, 2); expect(r).toBe(3); }
});

it("turns every blank over for the other hand", () => {
  const other = hollowMetalPieceTypes(detailOf({ hand: "RHR" }));
  for (const mark of ["HM-1-HJ", "HM-1-SJ", "HM-1-HD"]) {
    const [here, there] = [closedLines(lines(mark)), closedLines(lines(mark, other))];
    expect(there).toHaveLength(here.length);
    here.forEach((loop, i) => {
      const [x, y] = extent(loop), [otherX, otherY] = extent(there[i] ?? []);
      expect(otherX).toEqual(x);
      expect(otherY?.[0]).toBeCloseTo(295.746 - (y?.[1] ?? 0), 2);
      expect(otherY?.[1]).toBeCloseTo(295.746 - (y?.[0] ?? 0), 2);
    });
  }
});

it("numbers all eight bends and marks the two that fold up", () => {
  for (const mark of ["HM-1-HJ", "HM-1-SJ", "HM-1-HD"]) {
    const drawn = lines(mark);
    expect(drawn.filter(({ kind }) => kind === "line")).toHaveLength(8);
    expect(drawn.flatMap((line) => (line.kind === "text" ? [line.text] : [])).sort()).toEqual(["1", "2", "3 UP", "4", "5", "6 UP", "7", "8"]);
  }
});

it("takes the same steel out of the solid as out of the drawing", () => {
  const volume = (mark: string) => {
    const [body] = partBodyMeshes(byMark(mark), {});
    if (!body) throw new Error(`${mark} has no solid`);
    const { positions: p, indices } = body.mesh;
    let six = 0;
    for (let i = 0; i < indices.length; i += 3) {
      const [a = 0, b = 0, c = 0] = [indices[i], indices[i + 1], indices[i + 2]].map((n) => (n ?? 0) * 3);
      const at = (n: number, k: number) => p[n + k] ?? 0;
      six += at(a, 0) * (at(b, 1) * at(c, 2) - at(b, 2) * at(c, 1)) - at(a, 1) * (at(b, 0) * at(c, 2) - at(b, 2) * at(c, 0)) + at(a, 2) * (at(b, 0) * at(c, 1) - at(b, 1) * at(c, 0));
    }
    return Math.abs(six) / 6;
  };
  const area = (points: readonly (readonly [number, number])[]) => Math.abs(points.reduce((sum, [x, y], i) => { const [nx, ny] = points[(i + 1) % points.length] ?? [0, 0]; return sum + x * ny - nx * y; }, 0)) / 2;
  const [blank = [], ...seats] = closedLines(lines("HM-1-HJ"));
  expect(seats.reduce((sum, seat) => sum + area(seat), 0)).toBeCloseTo(3 * 114 * 42.37, -1);
  expect(volume("HM-1-HJ")).toBeCloseTo(1.6 * (area(blank) - seats.reduce((sum, seat) => sum + area(seat), 0)), -1);
  // A strike plate has the latch's hole and the bolt's: 18 x 26 and 18 x 30.
  expect(volume("HM-1-P2")).toBeCloseTo(2.7 * (38 * 285 - 18 * 26 - 18 * 30), 0);
});

it("lists only frame pieces, one row a mark, with millimeters in the headings", () => {
  expect(HOLLOW_METAL_CUT_LIST).toMatchObject({ itemize: false, filters: [{ path: "family", op: "equals", value: HOLLOW_METAL_PIECE_GROUP }] });
  expect(HOLLOW_METAL_CUT_LIST.columns.map(({ heading }) => heading)).toEqual(["MARK", "QTY", "PIECE", "STEEL (mm)", "WIDTH (mm)", "LENGTH (mm)", "KG EACH"]);
});
