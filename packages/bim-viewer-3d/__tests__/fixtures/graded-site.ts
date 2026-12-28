/** A slab built to finished grade, as the model draws it. `depth-ties.test.ts` and `depth-ties-webgl.test.ts` share it. Install the first-party add-ons first. */
import * as THREE from "three";
import { twoLevels } from "../../../bim-kernel/__tests__/a13a-fixtures";
import { elementSolids, type Solid } from "../../src/native-geometry";

export const FT = 304.8;
const rect = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

/** A 10 x 10 ft proposed surface rising `pitch` to the north, and a 4 x 4 ft slab on it with its top `aboveMm` over grade. */
export function gradedSite(pitch: number, aboveMm: number): { ground: Solid; slab: Solid; heights: number[] } {
  const m = twoLevels(`grade-${pitch}-${aboveMm}`);
  m.ok({
    type: "civil.build_grading_surface", id: "gs", name: "Finished grade", role: "proposed", levelId: "L1", featureLineIds: [],
    spotPoints: [[0, 0], [10, 0], [10, 10], [0, 10]].map(([x = 0, y = 0], i) => ({ id: `p${i}`, xMm: x * FT, yMm: y * FT, elevationMm: y * FT * pitch })),
  });
  m.ok({
    type: "create_element", elementId: "slab", kind: "slab", levelId: "L1", size: { thicknessMm: 100 }, baseOffsetMm: Math.round((3 * FT * pitch + aboveMm) * 10) / 10,
    placement: { kind: "area", outline: rect(3 * FT, 3 * FT, 7 * FT, 7 * FT), ...(pitch ? { slope: { directionDeg: 90, rise: pitch } } : {}) },
  });
  const solidOf = (id: string): Solid => {
    const [solid] = elementSolids(m.head.elements[id]!, undefined, m.head);
    if (!solid) throw new Error(`${id} drew nothing`);
    if (solid.mesh) return solid;
    // A flat rectangular slab is a plain box.
    const box = new THREE.BoxGeometry(...solid.size);
    return { ...solid, shape: "mesh", mesh: { positions: Float32Array.from(box.getAttribute("position").array), indices: Uint32Array.from(box.getIndex()?.array ?? []) } };
  };
  const ground = solidOf("gs");
  const heights = [...ground.mesh!.positions].filter((_, i) => i % 3 === 1).map((y) => Math.round((y + ground.center[1]) * 1e4) / 10);
  return { ground, slab: solidOf("slab"), heights };
}

/** The same ground 20 mm lower can't tie with the slab, and shows a sliver more of its sides. */
export const lowered = (ground: Solid): Solid => ({ ...ground, center: [ground.center[0], ground.center[1] - 0.02, ground.center[2]] });
