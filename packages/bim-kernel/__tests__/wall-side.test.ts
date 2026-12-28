// SPDX-License-Identifier: Apache-2.0
import { spatialOcclusionOf, spatialSurfaceIndexOf, wallExteriorSide } from "../src";
import { element, twoLevels } from "./a13a-fixtures";

const outline = [{ x: 0, y: -2000 }, { x: 4000, y: -2000 }, { x: 4000, y: 2000 }, { x: 0, y: 2000 }];
const court = [{ x: 500, y: 100 }, { x: 3500, y: 100 }, { x: 3500, y: 1500 }, { x: 500, y: 1500 }];

test("a courtyard marks the outside of a wall even with a legacy site slab in the court", () => {
  const m = twoLevels();
  m.ok({ type: "add_architecture", levelId: "L1", walls: [
    { wallId: "w", start: { x: 500, y: 0 }, end: { x: 3500, y: 0 }, thicknessMm: 150, heightMm: 3000 },
  ], rooms: [], openings: [], casework: [] });
  for (const [id, shape] of [["floor", outline], ["site-slab-court", court]] as const) {
    m.ok({ type: "create_element", kind: "slab", elementId: id, levelId: "L1", placement: { kind: "area", outline: shape }, size: { thicknessMm: 200 } });
  }
  const wall = element(m.head, "w");
  if (wall.kind !== "wall") throw new Error("expected wall");
  expect(wallExteriorSide(m.head, wall)).toBe("right");
  m.ok({ type: "set_element_placement", elementId: "floor", placement: { kind: "area", levelId: "L1", outline, offsetMm: 0, vertical: "top", holes: [court] } });
  expect(wallExteriorSide(m.head, wall)).toBe("left");
  expect(spatialOcclusionOf(m.head).slabs.map((s) => s.id)).toEqual(["floor"]);
  expect(spatialSurfaceIndexOf(m.head).slabs.map((s) => s.id)).toEqual(["floor"]);
});
