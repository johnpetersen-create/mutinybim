/** @jest-environment node */
import * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { doorLeafSweeps } from "@permitzip/bim-pack-architecture";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { elementSolids } from "../src/native-geometry";
import { WalkDoor } from "../src/walk-door";
import { walkMover } from "../src/walk-movers";
import { ColliderSpatialIndex, resolveHorizontalSlide } from "../src/game-walk";

installFirstPartyAddOns();

function fixture(operation: string, glazed = false, side: 1 | -1 = 1, sectional: boolean | "vertical" = false, fittings: readonly THREE.Mesh[] = [], putOn = false) {
  const m = twoLevels("walk-door");
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 },
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
  if (sectional) m.ok({ type: "create_element_type", typeId: "high-lift", name: "High lift", classId: "arch.sectional_door",
    forKinds: ["opening"], values: { "architecture.sectional_section_count": 6, "architecture.keep_out_headroom_mm": 900,
      "architecture.keep_out_backroom_mm": 2400, ...(sectional === "vertical" ? { "architecture.sectional_lift_type": "vertical_lift" } : {}) } });
  m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", mark: "101", hostId: "w", s: 3000, side,
    ...(sectional ? { typeId: "high-lift" } : {}), size: { widthMm: 1800, heightMm: 2100 }, values: { "architecture.door_operation": operation, "architecture.glazed_leaf": glazed } });
  if (sectional) m.ok({ type: "set_element_class", elementIds: ["d"], classId: "arch.sectional_door" });
  const door = m.head.elements.d!;
  const sweeps = doorLeafSweeps(door, m.head.elements)!;
  const solids = elementSolids(door, undefined, m.head);
  const scene = new THREE.Scene();
  const metal = new THREE.MeshBasicMaterial();
  const glass = new THREE.MeshBasicMaterial();
  const collisions = new THREE.Group();
  const walk = new WalkDoor(scene, { operation, sectional: !!sectional, ...(sectional === "vertical" ? { straightLiftMm: 2100 } : {}), sweeps, along: { x: 1, y: 0 } }, solids,
    s => s.group === "glazing" ? glass : metal, fittings.map((mesh) => ({ mesh, putOn, ride: null })), { root: collisions, id: "d" });
  const hit = (x: number, y = 1.4) => {
    scene.updateMatrixWorld(true);
    return new THREE.Raycaster(new THREE.Vector3(x, y, 1), new THREE.Vector3(0, 0, -1), 0, 1.2)
      .intersectObject(walk.group, true)[0]?.object;
  };
  return { scene, walk, metal, glass, hit, collisions, solids, sweeps };
}

it("turns its lever while the hand has it and before the leaf goes, and lets it come up as the leaf swings", () => {
  const { scene, solids, sweeps } = fixture("SINGLE_SWING_LEFT");
  const door = walkMover("door")?.start?.({
    elementId: "d", scene, colliders: new THREE.Group(), solids, material: () => new THREE.MeshBasicMaterial(), meshes: () => [], take: () => [],
    how: { operation: "SINGLE_SWING_LEFT", along: { x: 1, y: 0 }, foot: { x: 3000, y: 0 }, widthMm: 1800, heightMm: 2100, sweeps },
  });
  const eye = new THREE.Vector3(3, 1.65, 1);
  const height = () => {
    const hold = door?.hold?.(eye, 1);
    if (!hold) throw new Error("the door has a handle");
    return hold.grip.at.clone().applyMatrix4(hold.frame.matrixWorld).y;
  };
  door?.step(0, {}, 0);
  const rest = height();
  door?.step(0, {}, 0.5);
  expect(height()).toBeCloseTo(rest, 5);
  door?.step(0, {}, 0.99);
  expect(height()).toBeLessThan(rest - 0.02);
  door?.step(0.2, {}, 1);
  expect(height()).toBeLessThan(rest - 0.02);
  door?.step(1, {}, 1);
  expect(height()).toBeCloseTo(rest, 5);
  // Shutting it takes no turn of the lever.
  door?.step(1, {}, 0.99);
  door?.step(0.1, {}, 1);
  expect(height()).toBeCloseTo(rest, 5);
  door?.dispose();
});

it("blocks passage during the reach delay, then follows the leaf without reindexing the building", () => {
  const { walk, collisions } = fixture("SINGLE_SWING_LEFT");
  const index = new ColliderSpatialIndex();
  index.setMovers(collisions.children.filter((child): child is THREE.Mesh => child instanceof THREE.Mesh));
  const travel = () => resolveHorizontalSlide(
    new THREE.Vector3(3, 1.65, 1), new THREE.Vector3(0, 0, -2), [collisions], .32, index,
  ).z;
  const cross = () => new THREE.Raycaster(new THREE.Vector3(3, 1.4, -1), new THREE.Vector3(-1, 0, 0), 0, 1.2)
    .intersectObjects(index.query(3, -1, 1.2), false)[0];
  try {
    // The authored mesh is already hidden and the first animation step has yet to run.
    expect(travel()).toBeGreaterThan(-1);
    expect(cross()).toBeUndefined();
    walk.step(1);
    expect(travel()).toBeCloseTo(-2);
    expect(cross()?.object.userData.walkDoorId).toBe("d");
    walk.step(0);
    expect(travel()).toBeGreaterThan(-1);
    expect(cross()).toBeUndefined();
  } finally { walk.dispose(); }
  expect(collisions.children).toHaveLength(0);
});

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

it.each([
  [false, 2044], // 2100 less the 50 mm frame and 6 mm reveal.
  [true, 2688.5], // 2100 + (900 - 270) to the track top, less half the 75 mm track and a 4 mm gap.
] as const)("reports the actual bottom hinge rise in mm (high lift %s)", (sectional, rise) => {
  const { walk, solids } = fixture("ROLLINGUP", false, 1, sectional);
  try {
    const motion = new Set(solids.flatMap(s => s.mesh?.travel?.map(range => range.motion) ?? []));
    expect([...motion]).toEqual([{ shiftMm: { x: 0, y: 0, z: rise } }]);
    const hinges = walk.group.children.filter(child => child instanceof THREE.Group);
    const bottom = () => Math.min(...hinges.map(p => p.position.y));
    const start = bottom();
    walk.step(1);
    expect((bottom() - start) * 1000).toBeCloseTo(rise, 2);
    walk.step(0);
    expect(bottom()).toBeCloseTo(start, 5);
  } finally { walk.dispose(); }
});

it("slides every section straight up on the interior face and restores it", () => {
  const { walk, hit } = fixture("ROLLINGUP", false, -1, "vertical");
  try {
    const sections = walk.group.children.filter(child => child instanceof THREE.Group);
    expect(sections).toHaveLength(6);
    const closed = sections.map(p => p.position.clone());
    for (const fraction of [0.5, 1, 0]) {
      walk.step(fraction);
      for (const [i, p] of sections.entries()) {
        const start = closed[i]!;
        expect(p.position.y).toBeCloseTo(start.y + fraction * 2.1);
        expect(p.position.z).toBeCloseTo(start.z);
        expect(p.quaternion.angleTo(new THREE.Quaternion())).toBeCloseTo(0);
      }
    }
    expect(hit(3, 0.4)).toBeDefined();
  } finally { walk.dispose(); }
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

it("turns the lever down before the leaf moves, and holds it on the walker's side by its free edge", () => {
  const { scene, walk } = fixture("SINGLE_SWING_LEFT");
  const eye = new THREE.Vector3(3.2, 1.65, 0.8);
  const hold = walk.hold(eye, 1);
  if (!hold) throw new Error("the door has a lever");
  expect(hold?.grip.kind).toBe("lever");
  scene.updateMatrixWorld(true);
  const free = hold.grip.free?.clone().transformDirection(hold.frame.matrixWorld);
  // The free edge is the far side from the hinge the leaf later stands at.
  walk.step(1);
  const hinge = walk.handle(eye).x;
  walk.step(0);
  const closed = walk.handle(eye);
  expect(free?.x).toBeCloseTo(Math.sign(closed.x - hinge));
  expect(closed.z).toBeGreaterThan(0);
  walk.step(0, 1);
  const pressed = walk.handle(eye);
  expect(pressed.y).toBeLessThan(closed.y - 0.02);
  expect(pressed.z).toBeCloseTo(closed.z);
  // From the other side it is that side's lever.
  walk.step(0);
  expect(walk.handle(new THREE.Vector3(3.2, 1.65, -0.9)).z).toBeLessThan(0);
  walk.dispose();
});

it("lifts a door by its own low pull, or by a plain handle at a height a person can reach", () => {
  const eye = new THREE.Vector3(3, 1.65, 1);
  const plain = fixture("ROLLINGUP").walk;
  const at = plain.handle(eye);
  expect(at.y).toBeGreaterThan(0.75);
  expect(at.y).toBeLessThan(1.2);
  const pull = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.03, 0.04));
  pull.position.set(3, 0.3, at.z);
  const own = fixture("ROLLINGUP", false, 1, false, [pull]).walk;
  expect(own.handle(eye).y).toBeCloseTo(0.3, 1);
  expect(own.hold(eye, 1)?.grip.kind).toBe("bar");
  for (const walk of [plain, own]) {
    walk.step(0.2);
    expect(walk.handle(eye).y).toBeGreaterThan(walk === own ? 0.5 : at.y + 0.2);
    walk.dispose();
  }
});

it("keeps its plain levers when what sits in the opening is nothing a hand would take", () => {
  const sign = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.3, 0.05));
  sign.position.set(3, 0.4, 0);
  const { walk } = fixture("SINGLE_SWING_LEFT", false, 1, false, [sign]);
  for (const z of [1, -1]) {
    const hold = walk.hold(new THREE.Vector3(3, 1.65, z), 1);
    expect(hold?.grip.kind).toBe("lever");
  }
  walk.dispose();
});

it("pushes a bare face that goes away, takes one that comes by its free edge, and draws no handle on either", () => {
  const at = fixture("SINGLE_SWING_LEFT").walk.handle(new THREE.Vector3(3, 1.65, 1));
  for (const z of [1, -1]) {
    const pull = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.3, 0.03));
    pull.position.set(at.x, 1.05, z > 0 ? at.z : at.z - 0.175);
    const { walk } = fixture("SINGLE_SWING_LEFT", false, 1, false, [pull]);
    // This leaf swings toward -Z.
    expect(walk.hold(new THREE.Vector3(3, 1.65, z), 1)?.grip.kind).toBe("bar");
    expect(walk.hold(new THREE.Vector3(3, 1.65, -z), 1)?.grip.kind).toBe(z > 0 ? "hook" : "push");
    let drawn = 0;
    walk.group.traverse((o) => { if (o instanceof THREE.Mesh && o.geometry instanceof THREE.CylinderGeometry) drawn++; });
    expect(drawn).toBe(0);
    walk.dispose();
  }
});

it("leaves a box on the wall beside the leaf where it is, and swings a lever that stands off it", () => {
  const face = fixture("SINGLE_SWING_LEFT").walk.handle(new THREE.Vector3(3, 1.65, 1)).z - 0.065;
  const at = (gap: number, putOn = false) => {
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.34, 0.03));
    box.position.set(3, 1.05, face + gap + 0.015);
    const { walk } = fixture("SINGLE_SWING_LEFT", false, 1, false, [box], putOn);
    const middle = (): THREE.Vector3 => {
      const found = walk.group.getObjectsByProperty("isMesh", true).find((o) => o instanceof THREE.Mesh && o.material === box.material);
      if (!found) throw new Error("the box is drawn with the door");
      return new THREE.Box3().setFromObject(found).getCenter(new THREE.Vector3());
    };
    const before = middle();
    walk.step(1);
    walk.group.updateMatrixWorld(true);
    const moved = middle().distanceTo(before);
    walk.dispose();
    return moved;
  };
  expect(at(0.045)).toBeGreaterThan(0.3);
  expect(at(0.09)).toBe(0);
  // Drawn off the wall's face, and its type says it is the door's.
  expect(at(0.09, true)).toBeGreaterThan(0.3);
});

it.each([false, true])("keeps the door's laid finish while it swings (whole-face painting: %s)", whole => {
  const { scene, solids, sweeps, walk } = fixture("SINGLE_SWING_LEFT", true);
  walk.dispose();
  const finish = new THREE.MeshStandardMaterial();
  const disposed = jest.spyOn(finish, "dispose");
  const drawn = solids.map(s => {
    const body = s.mesh!;
    const indexed = new THREE.BufferGeometry()
      .setAttribute("position", new THREE.BufferAttribute(body.positions, 3))
      .setIndex(new THREE.BufferAttribute(body.indices, 1));
    const geometry = whole ? indexed.toNonIndexed() : indexed;
    const count = geometry.getAttribute("position").count;
    // A cut of wood or the corners of an image, as laid on the closed door.
    const uv = Float32Array.from({ length: count * 2 }, (_, i) => i / 512 + 0.25);
    geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    if (whole) geometry.setAttribute("uv1", new THREE.BufferAttribute(uv.map(n => 1 - n), 2));
    return new THREE.Mesh(geometry, finish);
  });
  const released = drawn.map(m => jest.spyOn(m.geometry, "dispose"));
  const channels = whole ? ["uv", "uv1"] : ["uv"];
  const corners = (meshes: THREE.Mesh[]) => meshes.flatMap(({ geometry: g }) =>
    Array.from({ length: g.index?.count ?? g.getAttribute("position").count }, (_, i) => {
      const v = g.index?.getX(i) ?? i;
      return ["position", ...channels].map(name => {
        const a = g.getAttribute(name);
        return a ? Array.from({ length: a.itemSize }, (_, k) => a.getComponent(v, k)).join(",") : "absent";
      }).join("|");
    })).sort();
  const expected = corners(drawn);
  const door = walkMover("door")!.start!({
    elementId: "d", scene, colliders: new THREE.Group(), solids, material: () => finish, meshes: () => drawn, take: () => [],
    how: { operation: "SINGLE_SWING_LEFT", along: { x: 1, y: 0 }, foot: { x: 3000, y: 0 }, widthMm: 1800, heightMm: 2100, sweeps },
  })!;
  door.step(0.65, {}, 1);
  const moving: THREE.Mesh[] = [];
  scene.traverse(o => { if (o instanceof THREE.Mesh && o.material === finish) moving.push(o); });
  expect(moving.length).toBeGreaterThan(1);
  expect(moving.every(m => channels.every(name => m.geometry.hasAttribute(name)))).toBe(true);
  expect(corners(moving)).toEqual(expected);
  door.dispose();
  for (const spy of released) expect(spy).toHaveBeenCalledTimes(1);
  expect(disposed).not.toHaveBeenCalled();
  finish.dispose();
});
