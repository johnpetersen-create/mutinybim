/** @jest-environment node */
import * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { elementSolids, type Solid } from "../src/native-geometry";
import { prismsSolid } from "../src/prism-mesh";

installFirstPartyAddOns();

/** Probe the triangles of the wall alone, never the door or window filling the void. */
function hasWallAt(solid: Solid, x: number, height: number): boolean {
  const { positions, indices } = solid.mesh!;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  mesh.position.set(...solid.center);
  mesh.updateMatrixWorld(true);
  return new THREE.Raycaster(new THREE.Vector3(x, height, 1), new THREE.Vector3(0, 0, -1)).intersectObject(mesh).length > 0;
}

it.each(["door", "window"])("keeps the sloped wall above a %s and leaves the opening clear", (openingType) => {
  const m = twoLevels();
  // The roof starts at 1 m and rises to 5 m. Across the opening it is 3–4 m above the floor.
  const outline = [{ x: 0, y: -500 }, { x: 4000, y: -500 }, { x: 4000, y: 500 }, { x: 0, y: 500 }];
  m.ok({ type: "create_element", kind: "architecture.roof", elementId: "roof", levelId: "L1", placement: { kind: "area", outline },
    values: { "architecture.base_offset_mm": 1000, "architecture.slope_direction_deg": 0, "architecture.slope_rise": 1 } });
  m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", topSurface: { to: "roof" },
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } } });
  m.ok({ type: "create_hosted", kind: "opening", elementId: "opening", hostId: "wall", s: 2500, side: 1, openingType,
    size: { widthMm: 1000, heightMm: openingType === "door" ? 2000 : 1100 } });
  const wall = elementSolids(m.head.elements.wall!, undefined, m.head)[0]!;
  expect(hasWallAt(wall, 2.5, 1.5)).toBe(false);
  expect(hasWallAt(wall, 2.5, 2.5)).toBe(true);
  expect(hasWallAt(wall, 2.5, 3.6)).toBe(false);
});

it("uses the actual separation of both planes, even when their reference heights coincide", () => {
  const id = asElementId("w");
  const outline = [{ x: 2000, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 100 }, { x: 2000, y: 100 }];
  const tilt = { at: { x: 0, y: 0 }, rise: { x: 1, y: 0 } };
  const block = { outline, z0: 0, z1: 0 };
  expect(prismsSolid(id, 1, "wall", [block])).toBeNull();
  expect(prismsSolid(id, 1, "wall", [{ ...block, tilt0: tilt, tilt1: tilt }])).toBeNull();
  expect(prismsSolid(id, 1, "wall", [{ ...block, tilt0: tilt, z1: 1000 }])).toBeNull();
  const wedge = prismsSolid(id, 1, "wall", [{ ...block, z0: 2500, tilt1: tilt }])!;
  expect(hasWallAt(wedge, 2.75, 2.6)).toBe(true);
  expect(hasWallAt(wedge, 2.25, 2.4)).toBe(false);
});
