/** @jest-environment node */
import { spiralSeamValues } from "../src";
import { viewSolid3d } from "../src/drawing/solids";
import { element, twoLevels } from "./a13a-fixtures";

test("printed 3D views retain the spiral when a straight run has no register", () => {
  const log = twoLevels();
  const id = "supply-s1";
  log.ok({ type: "route_run", idPrefix: "supply", levelId: "L2", domain: "duct", elevationMm: 3000,
    size: { shape: "oval", width: 500, height: 300 }, points: [{ x: 0, y: 0 }, { x: 0, y: 2000 }], system: { id: "sa", kind: "supply_air" } });
  log.ok({ type: "set_element_values", elementIds: [id],
    values: spiralSeamValues({ pitch: 120, rise: 2, width: 8, phase: 0, seat: 50 }) });
  const mesh = viewSolid3d(log.head, element(log.head, id), 4000)?.mesh;
  if (!mesh) throw new Error("Printed solid lost the lock");
  const heights = mesh.positions.filter((_, i) => i % 3 === 2);
  expect(Math.max(...heights)).toBeCloseTo(7152, 2);
  expect(Math.min(...heights)).toBeCloseTo(6848, 2);
});
