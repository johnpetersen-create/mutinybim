/** @jest-environment node */
import { DEFAULT_SETTINGS, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { boxConvex, loftConvex } from "@permitzip/bim-lint";
import { checkStraightMove, linkedMoveBounds, slideContactInterval, type StraightMove } from "@permitzip/bim-moves";

test.each([0, 10_000_000])("G-440 crosses a post between clear endpoints at offset %i", (offset) => {
  const box = (lo: number, hi: number) => boxConvex({
    min: { x: offset + lo, y: 0, z: 0 }, max: { x: offset + hi, y: 10, z: 10 },
  });
  const post = box(1640, 1760);
  const axis = { x: 1, y: 0, z: 0 };
  expect(slideContactInterval(box(100, 500), post, axis, 2000)).toEqual([1140, 1660]);
  expect(slideContactInterval(box(100, 500), post, axis, 1140)).toEqual([1140, 1140]);
  expect(slideContactInterval(box(100, 500), post, axis, 1139)).toBeNull();
  expect(slideContactInterval(box(2100, 2500), post, { ...axis, x: -1 }, 2000)).toEqual([340, 860]);
});

test("a near-parallel slide needs overlap on all axes at the same time", () => {
  const box = (x: number, y: number) => boxConvex({
    min: { x: 10_000_000 + x, y, z: 0 }, max: { x: 10_000_100 + x, y: y + 100, z: 100 },
  });
  const axis = { x: 1, y: 3e-11, z: 0 };
  // At 10 km the allowance is about 3.55e-8 mm. The Y gap only comes
  // within that after 480 mm, long after the first obstacle ends at 100 mm.
  const moving = box(0, 0);
  expect(slideContactInterval(moving, box(0, 100 + 5e-8), axis, 1000)).toBeNull();
  expect(slideContactInterval(moving, box(900, 100 + 5e-8), axis, 1000)).toEqual([800, 1000]);
});

test("a block resting on a sloping plate keeps its contact along the whole slide", () => {
  const wrong: number[] = [];
  for (let deg = 0; deg <= 45; deg += 0.25) {
    const c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180);
    const tilted = (x: readonly [number, number], z: readonly [number, number]) => {
      const ring = (h: number) => ([[0, 0], [1, 0], [1, 1], [0, 1]] as const).map(([i, j]) => ({ x: c * x[i] - s * h, y: j * 300, z: s * x[i] + c * h }));
      return loftConvex(ring(z[0]), ring(z[1]));
    };
    const span = slideContactInterval(tilted([500, 900], [0, 400]), tilted([0, 6000], [-380, 0]), { x: c, y: 0, z: s }, 3000);
    if (span?.[0] !== 0 || span[1] !== 3000) wrong.push(deg);
  }
  expect(wrong).toEqual([]);
});

test("a cabinet that brushes a thin stop part way along its slide reports where the contact starts and ends", () => {
  const wrong: number[] = [];
  for (let deg = 0; deg < 360; deg += 1) {
    const c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180);
    const turned = (x: readonly [number, number], y: readonly [number, number]) => {
      const ring = (z: number) => ([[0, 0], [1, 0], [1, 1], [0, 1]] as const).map(([i, j]) => ({ x: 12_000 + x[i] * c - y[j] * s, y: 34_000 + x[i] * s + y[j] * c, z }));
      return loftConvex(ring(0), ring(300));
    };
    const span = slideContactInterval(turned([0, 400], [0, 200]), turned([1900, 1920], [-60, 0]), { x: c, y: s, z: 0 }, 5000);
    if (!span || Math.abs(span[0] - 1500) > 0.001 || Math.abs(span[1] - 1920) > 0.001) wrong.push(deg);
  }
  expect(wrong).toEqual([]);
});

/** A cabinet beside a 150 mm wall, `gapMm` away from it. The whole plan is turned by `deg` about a site origin. */
function besideWall(deg: number, gapMm: number, ox: number, oy: number): ModelState {
  const c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180);
  const at = (x: number, y: number) => ({ x: ox + x * c - y * s, y: oy + y * c + x * s });
  const record = (id: string, kind: string, data: Record<string, unknown>) =>
    ({ id, kind, version: 1, authoredRev: {}, ...data }) as unknown as BimElement;
  const elements = [
    record("floor", "level", { name: "floor", elevationMm: 0 }),
    record("box", "part_type", { definition: {
      familyName: "Cabinet", typeName: "box", category: "generic", typeParams: [], typeValues: {}, instanceParams: [],
      geometry: [{ kind: "box", center: [200, 0, 0], size: [400, 100, 100] }],
      symbol: [], connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" },
    } }),
    record("cabinet", "part", { typeId: "box", position: at(0, -gapMm), offsetMm: 150, levelId: "floor", rotationDeg: deg, values: {}, mark: "C1" }),
    record("side", "wall", { partition: { level: "floor" }, start: at(-650, 125), end: at(3000, 125), height: 2500, thickness: 150, wallType: "simple" }),
  ];
  return { modelId: "store", revision: 1 as ModelState["revision"], elements: Object.fromEntries(elements.map((e) => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS };
}

test.each([[500, 300], [12_000, 34_000], [10_000_000, -4_000_000]])("a cabinet slid along the wall it touches is blocked at every plan angle, site origin %i, %i", (ox, oy) => {
  const slide: StraightMove = { partId: "cabinet", kind: "slide", localAxis: [1, 0, 0], fromMm: 0, toMm: 2000 };
  const check = (deg: number, gapMm: number) => checkStraightMove(besideWall(deg, gapMm, ox, oy), slide, []);
  const angles = Array.from({ length: 72 }, (_, i) => i * 5 + 2);
  expect(check(0, 0).contacts).toEqual([{ obstacleId: "side", enterMm: 0, exitMm: 2000 }]);
  // Controls: a thousandth of a millimetre of daylight is clear and the same overlap is blocked.
  expect(angles.filter((deg) => check(deg, 0.001).state !== "clear")).toEqual([]);
  expect(angles.filter((deg) => check(deg, -0.001).state !== "blocked")).toEqual([]);
  expect(angles.filter((deg) => check(deg, 0).firstContactMm !== 0)).toEqual([]);
});

test("only a complete inventory can attest that a link is empty", () => {
  const link = { modelId: "arch", version: "v7", elements: [] };
  expect(linkedMoveBounds([])).toMatchObject([{ id: "$linked-inventory" }]);
  expect(linkedMoveBounds([link], true)).toEqual([{ id: "arch/$unloaded", revision: "v7" }]);
  expect(linkedMoveBounds([{ ...link, verifiedEmpty: true }], true)).toEqual([{ id: "arch", revision: "v7", emptySource: true }]);
});

test("a missing convex point set cannot be read as a clear slide", () => {
  const block = boxConvex({ min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } });
  const empty = { ...block, points: [] };
  const axis = { x: 1, y: 0, z: 0 };
  expect(() => slideContactInterval(empty, block, axis, 100)).toThrow(RangeError);
  expect(() => slideContactInterval(block, empty, axis, 100)).toThrow(RangeError);
});
