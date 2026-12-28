/**
 * @jest-environment jsdom
 *
 * A CAD drawing placed in the model is ink on a plane. A plan and a working
 * 3D view show it. A Realistic view shows only the building.
 */
import * as THREE from "three";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { ModelViewer3D } from "../src/viewer";

const m = twoLevels("cad-underlays");
m.ok({
  type: "place_underlay", underlayId: "cad-plan", levelId: "L1", source: { format: "dwg", provider: "local.cad", ref: "plan.dwg", name: "plan.dwg" },
  placement: { kind: "level", levelId: "L1" }, displayMode: "background", colorMode: "preserve", calibration: { method: "cad_units", unit: "ft" },
  vectors: { cadUnit: "ft", layers: [{ name: "WALL", color: "#0284c7", visible: true }], segments: [[0, 0, 10, 0, 0], [10, 0, 10, 10, 0]], texts: [], bounds: { minX: 0, minY: 0, maxX: 10, maxY: 10 } },
});

function lines(mode: string, visualStyle: string): number {
  const view = Object.create(ModelViewer3D.prototype) as ModelViewer3D;
  Object.assign(view, {
    mode, visualStyle, lastAuthored: { accepted: m.head, view: m.head }, cadUnderlayRoot: new THREE.Group(), hiddenElements: new Set(), categoryView: null, worn: null,
    palette: { edge: new THREE.LineBasicMaterial(), adaptInk: (material: THREE.Material) => material }, renderer: { domElement: document.createElement("canvas") },
  });
  (view as unknown as { drawCadUnderlays(): void }).drawCadUnderlays();
  return view.cadUnderlaySegmentCount();
}

it.each([["3d", "shaded", 2], ["3d", "shaded_edges", 2], ["3d", "hidden_line", 2], ["3d", "realistic", 0], ["plan", "realistic", 2]] as const)("in %s, %s: %i lines", (mode, style, count) => {
  expect(lines(mode, style)).toBe(count);
});
