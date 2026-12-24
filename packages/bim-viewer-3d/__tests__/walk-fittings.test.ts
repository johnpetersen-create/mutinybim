/** @jest-environment node */
import * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId } from "@permitzip/bim-kernel";
import { doorLeafSweeps } from "@permitzip/bim-pack-architecture";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { WalkDoor } from "../src/walk-door";
import { fitsOpening, looseBodies, type DoorOpening } from "../src/walk-fittings";
import { elementSolids, type Solid } from "../src/native-geometry";

installFirstPartyAddOns();

const box = (center: Solid["center"], size: Solid["size"], yaw = 0): Solid =>
  ({ elementId: asElementId("x"), version: 1, group: "filler", shape: "box", center, size, yaw });

/** The same box as triangles, the way a door's own body is drawn. */
function solid(center: Solid["center"], size: Solid["size"]): Solid {
  const g = new THREE.BoxGeometry(...size);
  return { ...box(center, size), shape: "mesh", mesh: { positions: new Float32Array(g.getAttribute("position").array), indices: new Uint32Array(g.getIndex()?.array ?? []), prismEnds: [36] } };
}

/** A door 1 m wide and 2.1 m high, in a wall along +X. */
const opening: DoorOpening = { foot: new THREE.Vector3(3, 0, 0), along: new THREE.Vector3(1, 0, 0), width: 1, height: 2.1 };
const frame = box([3, 1.07, 0], [1.1, 2.14, 0.22]);
const lever = box([3.4, 1, 0.08], [0.12, 0.03, 0.06]);

it("takes a door's frame and hardware as its own, and leaves what stands beside or across it", () => {
  expect(fitsOpening(opening, [frame, lever])).toBe(true);
  expect(fitsOpening(opening, [])).toBe(false);
  // A wall panel, a shelf across the way in, a thing on the floor above, and a frame with one piece outside.
  for (const other of [box([3, 1.5, 0], [6, 3, 0.2]), box([3, 1, 0.9], [0.9, 1.8, 0.4]), box([3, 3.5, 0], [0.5, 0.5, 0.1])]) {
    expect(fitsOpening(opening, [other])).toBe(false);
    expect(fitsOpening(opening, [frame, other])).toBe(false);
  }
});

it("measures a mesh by its corners, since a part's sits about its insertion point and not its middle", () => {
  // Drawn from the floor up about the threshold, as a placed part is.
  const up = (z: number): Solid => {
    const g = new THREE.BoxGeometry(1.1, 2.14, 0.22).translate(0, 1.07, 0);
    return { ...box([3, 0, z], [1.1, 2.14, 0.22]), shape: "mesh", mesh: { positions: new Float32Array(g.getAttribute("position").array), indices: new Uint32Array(g.getIndex()?.array ?? []) } };
  };
  expect(fitsOpening(opening, [up(0)])).toBe(true);
  expect(fitsOpening(opening, [up(0.9)])).toBe(false);
});

it("measures along the wall whichever way it runs and whichever way the solid is turned", () => {
  const north: DoorOpening = { ...opening, foot: new THREE.Vector3(0, 0, -3), along: new THREE.Vector3(0, 0, -1) };
  expect(fitsOpening(north, [box([0, 1.07, -3], [1.1, 2.14, 0.22], Math.PI / 2)])).toBe(true);
  expect(fitsOpening(north, [box([0, 1.07, -3], [1.1, 2.14, 0.22])])).toBe(false);
});

/** A frame's two jambs and head, and a lever, drawn as one mesh the way a part is. */
function hardware(): THREE.Mesh {
  const pieces = [box([2.47, 1.05, 0], [0.05, 2.1, 0.2]), box([3.53, 1.05, 0], [0.05, 2.1, 0.2]), box([3, 2.13, 0], [1.1, 0.05, 0.2]), lever];
  const positions = pieces.flatMap(({ center, size }) => {
    const g = new THREE.BoxGeometry(...size).translate(...center).toNonIndexed();
    return [...g.getAttribute("position").array];
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
}

it("finds the separate bodies in one mesh, with every triangle kept", () => {
  const bodies = looseBodies(hardware());
  expect(bodies).toHaveLength(4);
  expect(bodies.map((b) => b.getAttribute("position").count)).toEqual([36, 36, 36, 36]);
});

it("swings the lever with the leaf, leaves the frame, and adds no handle over the door's own", () => {
  const scene = new THREE.Scene();
  const metal = new THREE.MeshBasicMaterial();
  const spec = { operation: "SINGLE_SWING_LEFT", along: { x: 1, y: 0 },
    sweeps: [{ hinge: { x: 2500, y: 0 }, r: 1000, toward: { x: 1, y: 0 }, out: { x: 0, y: 1 } }] };
  const body = [solid([3, 2.08, 0], [1, 0.04, 0.1]), solid([3, 1.02, 0], [0.98, 2.03, 0.045])];
  const plain = new WalkDoor(scene, spec, body, () => metal);
  const collisions = new THREE.Group();
  const fitted = new WalkDoor(scene, spec, body, () => metal, [{ mesh: hardware(), putOn: false, ride: null }], { root: collisions, id: "fitted-door" });
  // At the lever, the first contact is 110 mm from the wall axis, ahead of the 22.5 mm leaf face.
  const contact = (x: number) => new THREE.Raycaster(new THREE.Vector3(x, 1, 1), new THREE.Vector3(0, 0, -1), 0, 1.2)
    .intersectObjects(collisions.children, false)[0];
  expect(contact(3.4)?.distance).toBeCloseTo(.89, 5);
  expect(contact(3.4)?.object.userData.walkDoorId).toBe("fitted-door");
  const count = (door: WalkDoor) => { let n = 0; door.group.traverse((o) => { if (o instanceof THREE.Mesh) n++; }); return n; };
  // Two grips of a bar and one post each on the plain door; four drawn bodies instead on the other.
  expect(count(plain)).toBe(2 + 4);
  expect(count(fitted)).toBe(2 + 4);
  const hit = (x: number, y: number) => {
    scene.updateMatrixWorld(true);
    return new THREE.Raycaster(new THREE.Vector3(x, y, 1), new THREE.Vector3(0, 0, -1), 0, 1.2).intersectObject(fitted.group, true).length > 0;
  };
  expect(hit(3.4, 1)).toBe(true);
  fitted.step(1);
  expect(contact(3.4)).toBeUndefined();
  expect(contact(3.53)?.distance).toBeCloseTo(.9, 5);
  expect(contact(3.53)?.object.userData.walkDoorId).toBe("fitted-door");
  expect(hit(3.4, 1)).toBe(false);
  expect(hit(3.53, 1)).toBe(true);
  expect(hit(3, 2.13)).toBe(true);
  plain.dispose();
  fitted.dispose();
});

it("carries hardware set out for a full-width leaf, whose door is drawn with a frame of its own inside the opening", () => {
  const m = twoLevels("walk-fittings");
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 150, heightMm: 2700 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 0, y: 4000 } } });
  m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", mark: "1", hostId: "w", s: 2000, side: 1, size: { widthMm: 914, heightMm: 2134 } });
  const door = m.head.elements.d;
  const sweeps = door && doorLeafSweeps(door, m.head.elements);
  if (!door || !sweeps?.[0]) throw new Error("expected a door with a leaf");
  // The rose of a lever, 70 mm in from the latch edge of a 914 mm leaf, and the frame round the opening.
  const latch = -(2000 + sweeps[0].toward.y * (457 - 70)) / 1000;
  const parts = [box([0, 1, latch], [0.2, 0.08, 0.08]), box([0, 1.07, -2.485], [0.2, 2.14, 0.05]), box([0, 1.07, -1.515], [0.2, 2.14, 0.05])].map(({ center, size }) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshBasicMaterial());
    mesh.position.set(...center);
    return { mesh, putOn: false, ride: null };
  });
  const scene = new THREE.Scene();
  const walk = new WalkDoor(scene, { operation: "SINGLE_SWING_LEFT", along: { x: 0, y: 1 }, sweeps }, elementSolids(door, undefined, m.head), () => new THREE.MeshBasicMaterial(), parts);
  const across = (z: number) => {
    scene.updateMatrixWorld(true);
    return new THREE.Raycaster(new THREE.Vector3(1, 1, z), new THREE.Vector3(-1, 0, 0), 0, 1.2).intersectObject(walk.group, true).length > 0;
  };
  expect(across(latch)).toBe(true);
  walk.step(1);
  expect(across(latch)).toBe(false);
  expect(across(-2.485)).toBe(true);
  expect(across(-1.515)).toBe(true);
  walk.dispose();
});
