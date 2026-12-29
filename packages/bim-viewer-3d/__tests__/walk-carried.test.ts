/**
 * @jest-environment jsdom
 *
 * What a walker carries is held: by its own shape, or as its type says.
 */
import * as THREE from "three";
import type { PartInteraction } from "@permitzip/bim-kernel";
import { CarriedPart } from "../src/walk-carried";
import type { WalkPlayHost } from "../src/walk-play";

/** A part drawn as these boxes (metres, middle and size), standing off somewhere in the scene. */
function carried(boxes: readonly (readonly [at: readonly [number, number, number], size: readonly [number, number, number]])[], interactions: readonly PartInteraction[] = [], file?: WalkPlayHost["file"]) {
  const host = {
    file,
    part: () => ({ part: { values: {} }, definition: { interactions, geometry: [], typeParams: [], instanceParams: [] } }),
    solids: () => boxes,
    mesh: ([at, size]: (typeof boxes)[number]) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size).translate(...at));
      mesh.position.set(12, 0.9, -7);
      return mesh;
    },
    hide: () => [() => {}], settled: () => {},
  } as unknown as WalkPlayHost;
  const thing = new CarriedPart(host, "thing");
  const root = new THREE.Group();
  const pose = { x: 3, y: 0, z: 2, yaw: 0, eyeHeight: 1.65 };
  /** Each hand's place and the way the palm looks out, to the walker's right, up from the floor and ahead. */
  const hands = (yaw = 0) => thing.carry({ ...pose, yaw }).map((hand) => {
    if (!hand) return null;
    hand.frame.updateWorldMatrix(true, false);
    const seen = (v: THREE.Vector3) => v.applyAxisAngle(new THREE.Vector3(0, 1, 0), -yaw).toArray().map((n, i) => Math.round((i === 2 ? -n : n) * 100) / 100 + 0);
    return { at: seen(hand.grip.at.clone().applyMatrix4(hand.frame.matrixWorld).sub(new THREE.Vector3(pose.x, 0, pose.z))), out: seen(hand.grip.out.clone().transformDirection(hand.frame.matrixWorld)) };
  });
  return { thing, root, hands, lift: (yaw = 0) => { thing.lift(root, yaw); } };
}

test("both hands hold a box by its sides, whichever way it was picked up", () => {
  const { lift, hands, thing } = carried([[[0, 0.15, 0], [0.5, 0.3, 0.3]]]);
  lift();
  expect(hands()).toEqual([{ at: [-0.25, 1.2, 0.49], out: [-1, 0, 0] }, { at: [0.25, 1.2, 0.49], out: [1, 0, 0] }]);
  // The same holds, frame after frame, so the hands stay closed; and round with the walker.
  const pose = { x: 0, y: 0, z: 0, yaw: 1, eyeHeight: 1.65 };
  expect(thing.carry(pose)).toBe(thing.carry({ ...pose, x: 1 }));
  expect(hands(2.1)).toEqual(hands());
  // From its end it is 0.3 m between the hands.
  const end = carried([[[0, 0.15, 0], [0.5, 0.3, 0.3]]]);
  end.lift(Math.PI / 2);
  expect(end.hands(0.4).map((hand) => hand?.at)).toEqual([[-0.15, 1.2, 0.59], [0.15, 1.2, 0.59]]);
});

test("hands go under a platter's rim and under what is too wide for them, and one hand takes a key", () => {
  const platter = carried([[[0, 0.01, 0], [0.42, 0.02, 0.42]], [[0, 0.1, 0], [0.2, 0.16, 0.2]]]);
  platter.lift();
  expect(platter.hands()).toEqual([{ at: [-0.17, 1.17, 0.55], out: [0, -1, 0] }, { at: [0.17, 1.17, 0.55], out: [0, -1, 0] }]);
  const board = carried([[[0, 0.3, 0], [2, 0.6, 0.1]]]);
  board.lift();
  expect(board.hands().map((hand) => hand?.at)).toEqual([[-0.3, 0.75, 0.39], [0.3, 0.75, 0.39]]);
  const key = carried([[[0, 0.006, 0], [0.12, 0.012, 0.04]]]);
  key.lift();
  expect(key.hands()).toEqual([null, { at: [0.2, 1.44, 0.36], out: [0, -1, 0] }]);
});

test("one hand closes round a handle over the middle, on the side of the arm that has it, and both when it takes two", () => {
  const bag: Parameters<typeof carried>[0] = [[[0, 0.12, 0], [0.44, 0.24, 0.23]], [[-0.13, 0.285, 0], [0.03, 0.09, 0.03]], [[0.13, 0.285, 0], [0.03, 0.09, 0.03]], [[0, 0.345, 0], [0.29, 0.03, 0.03]]];
  const { lift, hands, thing, root } = carried(bag);
  // Whichever way they came to it, it goes lengthwise beside them.
  for (const yaw of [0, 1.4, 3]) {
    lift(yaw);
    expect(hands(0.3)).toEqual([null, { at: [0.2, 1.33, 0.56], out: [0, 1, 0] }]);
  }
  const pose = { x: 0, y: 0, z: 0, yaw: 0, eyeHeight: 1.65 };
  const [left, right] = thing.carry(pose, -1);
  expect([left?.grip, right]).toMatchObject([{ kind: "bar", radius: expect.closeTo(0.015), depth: expect.closeTo(0.015) }, null]);
  thing.lift(root, 0, true);
  expect(thing.carry(pose).map((hand) => hand?.grip.kind)).toEqual(["carry", "carry"]);
});

test("a hand is on the handle of a part drawn in plain solids, each standing at its own middle, however the part is turned", () => {
  const boxes = [[[0, 0, 120], [440, 230, 240]], [[-130, 0, 285], [30, 30, 90]], [[130, 0, 285], [30, 30, 90]], [[0, 0, 345], [290, 30, 30]]] as const;
  const definition = { interactions: [], typeParams: [], instanceParams: [], geometry: boxes.map(([center, size]) => ({ kind: "box", center, size })) };
  const placed = new THREE.Matrix4().makeRotationY(0.7).setPosition(12, 0.9, -7);
  const meshes: THREE.Mesh[] = [];
  const host = {
    part: () => ({ part: { values: {} }, definition }), solids: () => boxes, placed: () => placed, hide: () => [() => {}], settled: () => {},
    mesh: ([[x, y, z], [w, d, h]]: (typeof boxes)[number]) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w / 1000, h / 1000, d / 1000));
      new THREE.Matrix4().multiplyMatrices(placed, new THREE.Matrix4().makeTranslation(x / 1000, z / 1000, -y / 1000)).decompose(mesh.position, mesh.quaternion, mesh.scale);
      meshes.push(mesh);
      return mesh;
    },
  } as unknown as WalkPlayHost;
  const thing = new CarriedPart(host, "bag");
  thing.lift(new THREE.Group(), 0.4);
  const [, right] = thing.carry({ x: 3, y: 0, z: 2, yaw: 1, eyeHeight: 1.65 });
  thing.group.updateMatrixWorld(true);
  const handle = meshes[3];
  if (!right || !handle) throw new Error("a hand should have the handle");
  expect(right.grip.at.clone().applyMatrix4(right.frame.matrixWorld).distanceTo(new THREE.Vector3().setFromMatrixPosition(handle.matrixWorld))).toBeLessThan(1e-6);
});

test("a part's own word on how it is carried comes first", () => {
  const handle = (id: string, x: number): PartInteraction => ({ id, name: id, trigger: "carry", grip: { kind: "bar", at: [x, 0, 80], out: [Math.sign(x), 0, 0], thicknessMm: 20 } });
  const pot: Parameters<typeof carried>[0] = [[[0, 0.1, 0], [0.4, 0.2, 0.4]]];
  const two = carried(pot, [handle("right", 230), handle("left", -230)]);
  two.lift();
  expect(two.hands().map((hand) => hand?.at)).toEqual([[-0.23, 1.23, 0.54], [0.23, 1.23, 0.54]]);
  expect(two.thing.carry({ x: 0, y: 0, z: 0, yaw: 0, eyeHeight: 1.65 })[0]?.grip.kind).toBe("bar");
  const mug = carried(pot, [handle("handle", 230)]);
  mug.lift();
  expect(mug.hands().map((hand) => hand?.at ?? null)).toEqual([null, [0.23, 1.23, 0.54]]);
});

test("a part is carried as its 3D file draws it, held by its plain body, and gives the file's shapes back unharmed", () => {
  const shape = new THREE.BoxGeometry(0.5, 0.3, 0.3).translate(0, 0.15, 0), gone = jest.fn();
  shape.addEventListener("dispose", gone);
  const file = new THREE.InstancedMesh(shape, new THREE.MeshBasicMaterial(), 1);
  file.matrixAutoUpdate = false;
  file.setMatrixAt(0, new THREE.Matrix4().makeTranslation(12, 0.9, -7));
  const { thing, lift, hands } = carried([[[0, 0.15, 0], [0.5, 0.3, 0.3]]], [], () => [file]);
  const plain = thing.group.children.filter((child) => child !== file);
  lift();
  expect(hands()).toEqual([{ at: [-0.25, 1.2, 0.49], out: [-1, 0, 0] }, { at: [0.25, 1.2, 0.49], out: [1, 0, 0] }]);
  expect(plain.map(({ visible }) => visible)).toEqual([false]);
  thing.group.updateMatrixWorld(true);
  const seen = new THREE.Box3().setFromObject(file), held = new THREE.Box3().setFromObject(plain[0] as THREE.Mesh);
  expect(seen.min.distanceTo(held.min)).toBeLessThan(1e-5);
  expect(seen.max.distanceTo(held.max)).toBeLessThan(1e-5);
  thing.dispose(false);
  expect(file.parent).toBeNull();
  expect(gone).not.toHaveBeenCalled();
});

test("spin is about the ball center and never tilts the next pickup", () => {
  const { thing, lift } = carried([[[0, 0.125, 0], [0.25, 0.25, 0.25]]]);
  lift();
  const s = Math.SQRT1_2;
  thing.put(7, 2, -8, undefined, [0, s, 0, s]);
  const frame = thing.group;
  const middle = frame.localToWorld(new THREE.Vector3(0, 0.125, 0));
  expect(middle.distanceTo(new THREE.Vector3(7, 2.125, -8))).toBeLessThan(1e-6);
  expect(thing.center.distanceTo(middle)).toBeLessThan(1e-6);
  expect(frame.localToWorld(new THREE.Vector3(0, 0.25, 0)).x).toBeCloseTo(7.125);
  lift();
  thing.put(3, 1, 2, 0);
  expect(frame.quaternion.angleTo(new THREE.Quaternion())).toBeCloseTo(0);
});
