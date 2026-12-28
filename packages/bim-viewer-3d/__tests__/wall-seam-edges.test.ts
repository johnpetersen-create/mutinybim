/**
 * @jest-environment node
 *
 * The live 3D view's edge lines leave a wall's face whole, as printed 3D views
 * do (`printed-wall-seams.test.ts` in the kernel): the blocks a wall is cut
 * into at an opening and at a gable's ridge draw no line where they meet.
 */
import * as THREE from "three";
import type { ModelState } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { elementSolids } from "../src/native-geometry";
import { cleanEdgesGeometry } from "../src/feature-edges";

const rect = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

/** A south wall with a window from 7 to 9 m along, and an east gable, both run up to a gable roof. */
function shed(): ModelState {
  const m = twoLevels("wall-seam-edges");
  m.ok({ type: "create_element", elementId: "roof", kind: "architecture.roof", levelId: "L2", placement: { kind: "area", outline: rect(-300, -300, 12_300, 8300) }, values: { "architecture.roof_form": "gable", "architecture.slope_rise": 0.25, "architecture.slope_direction_deg": 90 } });
  const wall = (elementId: string, start: { x: number; y: number }, end: { x: number; y: number }) =>
    m.ok({ type: "create_element", elementId, kind: "wall", levelId: "L1", placement: { kind: "line", start, end }, size: { thicknessMm: 200 }, topSurface: { to: "roof", elementId: "roof" } });
  wall("south", { x: 0, y: 0 }, { x: 12_000, y: 0 });
  wall("east", { x: 12_000, y: 0 }, { x: 12_000, y: 8000 });
  m.ok({ type: "create_hosted", elementId: "win", kind: "opening", openingType: "window", hostId: "south", s: 8000, side: 1, size: { widthMm: 2000, heightMm: 1200 }, values: { "opening.sill_mm": 900 } });
  return m.head;
}

/** The upright edge lines the live view draws on a wall, in model mm: where in plan, from and to height. */
function uprights(model: ModelState, id: string): Array<{ x: number; y: number; z0: number; z1: number }> {
  const el = model.elements[id];
  if (!el) throw new Error(`no ${id}`);
  return elementSolids(el, undefined, model).flatMap((s) => {
    if (!s.mesh) throw new Error(`${id} is not a mesh`);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(Float32Array.from(s.mesh.positions), 3));
    if (s.mesh.indices) g.setIndex([...s.mesh.indices]);
    const p = cleanEdgesGeometry(g, 30).getAttribute("position");
    const out: Array<{ x: number; y: number; z0: number; z1: number }> = [];
    for (let i = 0; i + 1 < p.count; i += 2) {
      if (Math.hypot(p.getX(i) - p.getX(i + 1), p.getZ(i) - p.getZ(i + 1)) > 1e-3) continue;
      const z = [p.getY(i), p.getY(i + 1)].map((v) => Math.round((v + s.center[1]) * 1000));
      out.push({ x: Math.round((p.getX(i) + s.center[0]) * 1000), y: Math.round(-(p.getZ(i) + s.center[2]) * 1000), z0: Math.min(...z), z1: Math.max(...z) });
    }
    return out;
  });
}

test("a window's jambs draw between its sill and head, and nowhere else on the wall", () => {
  const model = shed();
  const jambs = uprights(model, "south").filter((e) => e.x > 200 && e.x < 11_800);
  expect(jambs.map((e) => e.x).sort((a, b) => a - b)).toEqual([7000, 7000, 9000, 9000]);
  for (const e of jambs) expect([e.z0, e.z1]).toEqual([900, 2100]);
});

test("a gable end draws no line down from its ridge", () => {
  expect(uprights(shed(), "east").filter((e) => e.y > 200 && e.y < 7800)).toEqual([]);
});

test("a box shows its twelve edges, joined or split into triangles, and a round one only its rims", () => {
  const edgesOf = (g: THREE.BufferGeometry) => cleanEdgesGeometry(g, 30).getAttribute("position").count / 2;
  const box = new THREE.BoxGeometry(2, 1, 0.5);
  expect(edgesOf(box)).toBe(12);
  expect(edgesOf(box.toNonIndexed())).toBe(12);
  // 24 sides turn 15° each: two rims of 24, and no line up the side.
  expect(edgesOf(new THREE.CylinderGeometry(0.5, 0.5, 2, 24))).toBe(48);
  expect(edgesOf(new THREE.CylinderGeometry(0.5, 0.5, 2, 8))).toBe(24);
  expect(edgesOf(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute([], 3)))).toBe(0);
});
