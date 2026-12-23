/** @jest-environment node */
import * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { doorLeafSweeps } from "@permitzip/bim-pack-architecture";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { elementSolids } from "../src/native-geometry";
import { WalkDoor } from "../src/walk-door";

installFirstPartyAddOns();

function fixture(operation: string, glazed = false, side: 1 | -1 = 1, sectional = false) {
  const m = twoLevels("walk-door");
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 },
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
  if (sectional) m.ok({ type: "create_element_type", typeId: "high-lift", name: "High lift", classId: "arch.sectional_door",
    forKinds: ["opening"], values: { "architecture.sectional_section_count": 6, "architecture.keep_out_headroom_mm": 900,
      "architecture.keep_out_backroom_mm": 2400 } });
  m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", mark: "101", hostId: "w", s: 3000, side,
    ...(sectional ? { typeId: "high-lift" } : {}), size: { widthMm: 1800, heightMm: 2100 }, values: { "architecture.door_operation": operation, "architecture.glazed_leaf": glazed } });
  if (sectional) m.ok({ type: "set_element_class", elementIds: ["d"], classId: "arch.sectional_door" });
  const door = m.head.elements.d!;
  const sweeps = doorLeafSweeps(door, m.head.elements)!;
  const solids = elementSolids(door, undefined, m.head);
  const scene = new THREE.Scene();
  const metal = new THREE.MeshBasicMaterial();
  const glass = new THREE.MeshBasicMaterial();
  const walk = new WalkDoor(scene, { operation, sectional, sweeps, along: { x: 1, y: 0 } }, solids, s => s.group === "glazing" ? glass : metal);
  const hit = (x: number, y = 1.4) => {
    scene.updateMatrixWorld(true);
    return new THREE.Raycaster(new THREE.Vector3(x, y, 1), new THREE.Vector3(0, 0, -1), 0, 1.2)
      .intersectObject(walk.group, true)[0]?.object;
  };
  return { scene, walk, metal, glass, hit };
}

it.each(["SINGLE_SWING_LEFT", "SINGLE_SWING_RIGHT"])("opens and closes %s on its own hinge, retaining both jambs and the head", operation => {
  const { scene, walk, metal, hit } = fixture(operation);
  const dispose = jest.spyOn(metal, "dispose");
  const p = new THREE.Vector3(3, 1, 1);
  const closed = walk.handle(p);
  expect(hit(3)).toBeDefined();
  walk.step(0.5);
  expect(walk.handle(p).z).toBeLessThan(-1);
  walk.step(1);
  expect(hit(3)).toBeUndefined();
  expect(hit(2.12)).toBeDefined();
  expect(hit(3.88)).toBeDefined();
  expect(hit(3, 2.07)).toBeDefined();
  expect(walk.handle(p).x).toBeCloseTo(operation.endsWith("LEFT") ? 2.26 : 3.74, 2);
  walk.step(0);
  expect(walk.handle(p)).toEqual(closed);
  expect(hit(3)).toBeDefined();
  walk.dispose();
  expect(scene.children).toHaveLength(0);
  expect(dispose).not.toHaveBeenCalled();
});

it("moves both glazed leaves, with their respective pulls, towards the configured side", () => {
  const { walk, hit, glass } = fixture("DOUBLE_DOOR_SINGLE_SWING", true, -1);
  for (const x of [2.5, 3.5]) expect(hit(x)).toMatchObject({ material: glass });
  walk.step(1);
  for (const x of [2.5, 3.5]) {
    expect(hit(x)).toBeUndefined();
    const handle = walk.handle(new THREE.Vector3(x, 1, 1));
    expect(handle.z).toBeGreaterThan(0.7);
    expect(Math.sign(handle.x - 3)).toEqual(Math.sign(x - 3));
  }
  walk.dispose();
});

it("lifts the sectional panels and glazing together under the head, then fully restores them", () => {
  const { walk, hit } = fixture("ROLLINGUP");
  const p = new THREE.Vector3(3, 1, 1);
  expect(hit(3, 0.4)).toBeDefined();
  walk.step(0.5);
  expect(hit(3, 0.4)).toBeUndefined();
  expect(hit(3, 1.4)).toBeDefined();
  walk.step(1);
  expect(walk.handle(p).y).toBeGreaterThan(1.9);
  expect(hit(3, 1.4)).toBeUndefined();
  expect(hit(3, 1.8)).toBeUndefined();
  expect(hit(3, 2.07)).toBeDefined();
  walk.step(0);
  expect(hit(3, 0.4)).toBeDefined();
  walk.dispose();
});

it.each([1, -1] as const)("keeps the high-lift tracks fixed while the sections fold to side %i", side => {
  const { walk, hit } = fixture("ROLLINGUP", false, side, true);
  const point = new THREE.Vector3(3, 1, 1);
  const tracks = walk.group.children.filter(child => child instanceof THREE.Mesh);
  expect(tracks).toHaveLength(4);
  const before = tracks.map(track => new THREE.Box3().setFromObject(track));
  expect(hit(3, 1.3)).toBeDefined();
  walk.step(1);
  expect(hit(3, 1.3)).toBeUndefined();
  expect(walk.handle(point).y).toBeGreaterThan(2.5);
  expect(walk.handle(point).z * side).toBeLessThan(-0.25);
  expect(tracks.map(track => new THREE.Box3().setFromObject(track))).toEqual(before);
  walk.step(0);
  expect(hit(3, 1.3)).toBeDefined();
  walk.dispose();
});
