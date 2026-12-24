/** @jest-environment node */
import * as THREE from "three";
import { WALK_MARK_SECONDS } from "@permitzip/bim-kernel";
import type { WalkPoint } from "@permitzip/bim-sync";
import { GameWalkController } from "../src/game-walk";
import { MAX_WALK_MARKS, WalkMarks } from "../src/walk-marks";
import { WalkTogether, type Walker, type WalkPose } from "../src/walk-together";

const red = new THREE.Color("red");
/** Looking north from the origin, eyes at 1.65 m. */
function eye() {
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 500);
  camera.position.set(0, 1.65, 0);
  camera.updateMatrixWorld();
  return camera;
}
const parts = (marks: WalkMarks, i = 0) => {
  const [spot, arrow] = marks.group.children[i]!.children as THREE.Sprite[];
  return { spot: spot!, arrow: arrow! };
};

it("sits at its spot in model millimetres while in view, the same size however far", () => {
  const marks = new WalkMarks(), camera = eye();
  marks.place("near", { at: { x: 0, y: 4000, z: 1650 }, label: "Avery" }, red);
  marks.place("far", { at: { x: 1000, y: 40_000, z: 1650 }, label: "Blake" }, red);
  expect(marks.step(camera)).toBe(true);
  const near = parts(marks), far = parts(marks, 1);
  expect(near.spot.position.distanceTo(new THREE.Vector3(0, 1.65, -4))).toBeCloseTo(0);
  expect([near.spot.visible, near.arrow.visible, far.spot.visible]).toEqual([true, false, true]);
  expect(near.spot.scale.y / 4).toBeCloseTo(far.spot.scale.y / 40);
});

it.each([
  ["to the right", { x: 9000, y: 1000, z: 1650 }, "right"],
  ["to the left and behind", { x: -9000, y: -4000, z: 1650 }, "left"],
  ["overhead", { x: 0, y: 100, z: 9000 }, "up"],
  ["straight behind", { x: 0, y: -9000, z: 1650 }, "down"],
])("points at a spot %s from a ring around the middle", (_, at, way) => {
  const marks = new WalkMarks(), camera = eye();
  marks.place("a", { at, label: "Avery" }, red);
  marks.step(camera);
  const { spot, arrow } = parts(marks);
  expect([spot.visible, arrow.visible]).toEqual([false, true]);
  const { x, y } = arrow.position.clone().project(camera);
  const wide = x * camera.aspect;
  expect(Math.hypot(wide, y)).toBeCloseTo(0.44);
  expect(Math.abs(wide) > Math.abs(y) ? (wide > 0 ? "right" : "left") : y > 0 ? "up" : "down").toBe(way);
  // The picture points up before it is turned.
  expect(arrow.material.rotation + Math.PI / 2).toBeCloseTo(Math.atan2(y, wide));
});

it("is gone after its seconds, keeps one per person, can be taken down, and never fills the scene", () => {
  let now = 0;
  const marks = new WalkMarks(() => now), camera = eye();
  const at = { x: 0, y: 4000, z: 0 };
  const first = marks.place("a", { at, label: "Avery" }, red);
  marks.place("a", { at, label: "Avery", seconds: 1 }, red);
  first();
  expect(marks.group.children).toHaveLength(1);
  now += 1100;
  marks.step(camera);
  expect(marks.group.children).toHaveLength(0);
  expect(marks.step(camera)).toBe(false);
  marks.place("b", { at, label: "Blake" }, red);
  now += WALK_MARK_SECONDS * 1000 - 100;
  marks.step(camera);
  expect(marks.group.children).toHaveLength(1);
  now += 200;
  marks.step(camera);
  expect(marks.group.children).toHaveLength(0);
  for (let i = 0; i < MAX_WALK_MARKS + 5; i++) marks.place(`rule-${i}`, { at, label: "" }, red);
  expect(marks.group.children).toHaveLength(MAX_WALK_MARKS);
  marks.clear();
  expect(marks.group.children).toHaveLength(0);
});

it("drops a stale point on the first frame back but keeps one just received", () => {
  let now = 0;
  const marks = new WalkMarks(() => now), camera = eye();
  const mark = { at: { x: 0, y: 4000, z: 1650 }, label: "Avery" };
  marks.place("first", mark, red);
  marks.step(camera);
  // No draw while the tab is hidden. A new point arrives just before the first frame back.
  now = 7000;
  marks.place("second", { ...mark, label: "Blake" }, red);
  const fresh = marks.group.children[1];
  now += 16;
  expect(marks.step(camera)).toBe(true);
  expect(marks.group.children).toHaveLength(1);
  expect(marks.group.children[0]).toBe(fresh);
  // A slow frame lands in the final half-second of the new mark.
  now = 7000 + WALK_MARK_SECONDS * 1000 - 250;
  marks.step(camera);
  expect(parts(marks).spot.material.opacity).toBeCloseTo(0.5);
  now += 250;
  expect(marks.step(camera)).toBe(true);
  expect(marks.group.children).toHaveLength(0);
});

it("can't be clicked", () => {
  const marks = new WalkMarks(), camera = eye();
  marks.place("a", { at: { x: 0, y: 4000, z: 1650 }, label: "Avery" }, red);
  marks.step(camera);
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(), camera);
  expect(ray.intersectObject(marks.group, true)).toHaveLength(0);
});

it("sends a pointed spot once, with the next pose, and shows a received one once", () => {
  const controller = new GameWalkController(), camera = eye(), scene = new THREE.Scene();
  const pose = { x: 1, y: 0, z: 2, yaw: 0, pitch: 0, eyeHeight: 1.65 };
  jest.spyOn(controller, "pose").mockReturnValue(pose);
  const sent: (WalkPose | null)[] = [], shown: [string, string, WalkPoint][] = [];
  const share = new WalkTogether(scene, (p) => sent.push(p), jest.fn(), undefined, undefined, undefined, undefined, undefined, undefined, undefined, (id, who, at) => shown.push([id, who.name, at]));
  share.step(controller, camera, 0.016, 0);
  const point = { x: 5, y: 1, z: -3, seq: 0 };
  share.pointAt(point);
  // Standing still, so only the spot wakes the stream.
  share.step(controller, camera, 0.016, 100);
  share.step(controller, camera, 0.016, 200);
  expect(sent).toEqual([pose, { ...pose, point }]);

  const other: Walker = { id: "b", name: "Blake", pose: { ...pose, point } };
  share.receive("peer", other, 0);
  share.receive("peer", other, 100);
  share.receive("peer", { ...other, pose: { ...pose, point: { ...point, seq: 1 } } }, 200);
  expect(shown.map(([id, name, at]) => [id, name, at.seq])).toEqual([["peer", "Blake", 0], ["peer", "Blake", 1]]);
  expect(share.poseOf("peer")).toEqual(pose);
  // A new walk on the same line starts counting again.
  share.receive("peer", null);
  share.receive("peer", other, 300);
  expect(shown).toHaveLength(3);
});
