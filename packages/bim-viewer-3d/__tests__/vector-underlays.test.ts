/** @jest-environment node */
import { asElementId, GLOBAL_PARTITION, type BimElement, type DrawingUnderlay } from "@permitzip/bim-kernel";
import { buildVectorUnderlayBatches } from "../src/vector-underlays";

const level = asElementId("L1");
const drawing = asElementId("cad");
const base = { version: 1, partition: GLOBAL_PARTITION, authoredRev: {} };

function elements(own: Partial<DrawingUnderlay>): Record<string, BimElement> {
  const underlay: DrawingUnderlay = {
    ...base, id: drawing, kind: "drawing_underlay", levelId: level,
    source: { format: "dxf", provider: "local.cad", ref: "roof.dxf", name: "Roof.dxf" },
    calibration: { method: "cad_units", mmPerUnit: 1, rotationDeg: 0, sourceOrigin: { x: 0, y: 0 }, modelOrigin: { x: 0, y: 0 } },
    ...own,
  };
  return { [level]: { ...base, id: level, kind: "level", name: "Level 1", elevationMm: 0 }, [drawing]: underlay };
}
const layers = [{ name: "0" }];
const bounds = { minX: 0, minY: 0, maxX: 1000, maxY: 1000 };

it("draws a CAD file whose lines are all above the drawing plane", () => {
  const raised = elements({ vectors: { layers, bounds, segments: [], segments3d: [[0, 0, 0, 1000, 1000, 500, 0]] } });
  const batches = buildVectorUnderlayBatches(raised, { mode: "3d" });
  expect(batches).toHaveLength(1);
  expect(batches[0]?.segmentCount).toBe(1);
  // The far end is 500 mm up, and every line is lifted 2 mm off the floor.
  expect(batches[0]?.positions[4]).toBeCloseTo(0.502);
});

it("shows a drawing kept to one view in that view alone, and not when no view is open", () => {
  const view = asElementId("plan-a");
  const kept = elements({ viewOnlyId: view, vectors: { layers, bounds, segments: [[0, 0, 1000, 0, 0]] } });
  const shown = (opts: Parameters<typeof buildVectorUnderlayBatches>[1]) => buildVectorUnderlayBatches(kept, opts).length;
  expect(shown({ mode: "plan", activeViewId: view })).toBe(1);
  expect(shown({ mode: "plan", activeViewId: "plan-b" })).toBe(0);
  expect(shown({ mode: "plan", activeViewId: null })).toBe(0);
  expect(shown({ mode: "3d" })).toBe(0);
});
