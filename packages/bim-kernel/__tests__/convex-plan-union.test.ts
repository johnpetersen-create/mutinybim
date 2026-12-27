// SPDX-License-Identifier: Apache-2.0
import { convexPlanUnionRings, sweptPlanRings } from "../src/placement/convex-plan-union";
import { signedPolygonArea } from "../src/placement/area-pieces";

const box = (x: number, y: number, w: number, h: number) => [
  { x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h },
];
const areas = (shapes: ReturnType<typeof box>[]) => convexPlanUnionRings(shapes).map(signedPolygonArea);

it("keeps notches, eliminates shared and coincident sides, and preserves a closed opening", () => {
  const frame = [box(0, 0, 10, 1), box(9, 0, 1, 10), box(0, 9, 10, 1), box(0, 0, 1, 10)];
  expect(areas(frame.slice(0, 2))).toEqual([19]);
  expect(areas([...frame, ...frame.map(row => [...row].reverse())])).toEqual([100, -64]);
  expect(areas([box(0, 0, 10, 5), box(5, 5, 5, 5)])).toEqual([75]);
});

it("does not bridge disjoint or point-touching parts", () => {
  expect(areas([box(0, 0, 2, 2), box(2, 2, 3, 4), box(12, 6, 2, 3)])).toEqual([12, 6, 4]);
  expect(areas([])).toEqual([]);
  expect(() => areas([box(1, 1, 0, 3)])).toThrow(/area/);
  expect(() => areas([box(NaN, 1, 3, 3)])).toThrow(/finite/);
});

it("clips a rotated footprint at survey coordinates and preserves the same area", () => {
  const diamond = [{ x: 0, y: 5 }, { x: 5, y: 10 }, { x: 10, y: 5 }, { x: 5, y: 0 }];
  const shapes = [diamond, box(5, 0, 10, 10)];
  expect(areas(shapes)).toEqual([125]);
  const translated = shapes.map(points => points.map(p => ({ x: p.x + 1e9, y: p.y - 4e8 })));
  expect(areas(translated)).toEqual([125]);
});

it("combines a long sequence without a fixed vertex limit", () => {
  const row = Array.from({ length: 1200 }, (_, i) => box(i * 150, 0, 1500, 100));
  expect(areas(row)).toEqual([(1199 * 150 + 1500) * 100]);
});

it("bridges the same moving corner while preserving a separate part and the inside bend", () => {
  const diagonal = [box(0, 0, 10, 10), box(1, 1, 10, 10)];
  expect(sweptPlanRings([diagonal]).map(signedPolygonArea)).toEqual([120]);
  const around = [box(0, 0, 2, 2), box(0, 10, 2, 2), box(10, 10, 2, 2)];
  expect(sweptPlanRings([around, [box(6, 1, 1, 1)]]).map(signedPolygonArea)).toEqual([44, 1]);
});

it("unions a second track inside or crossing the bridge between two poses", () => {
  const diagonal = [box(0, 0, 10, 10), box(5, 5, 10, 10)];
  // Across the lower bridge y = x - 10, exactly half the 2 by 2 box lies outside.
  for (const [part, area] of [[box(11, 3, 1, 1), 200], [box(11, 1, 2, 2), 202]] as const) {
    for (const tracks of [[diagonal, [part]], [[part], diagonal]]) {
      expect(sweptPlanRings(tracks).map(signedPolygonArea)).toEqual([area]);
    }
  }
});
