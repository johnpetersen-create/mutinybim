/** @jest-environment jsdom */
import * as THREE from "three";
import { TALKING_RANGE } from "@permitzip/bim-kernel";
import { GameWalkController } from "../src/game-walk";
import { WalkCompany } from "../src/walk-company";
import { WalkTogether } from "../src/walk-together";

function box(w: number, h: number, d: number, x: number, y: number, z: number): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial());
  mesh.position.set(x, y, z);
  mesh.updateMatrixWorld(true);
  return mesh;
}
const floor = () => box(20, 0.2, 20, 0, -0.1, 0);
const there = { x: 3, y: 0, z: -4, yaw: 1, pitch: 0.2, eyeHeight: 1.65 };

function setup(colliders: THREE.Object3D[]) {
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 1.65, 0);
  const walk = new GameWalkController();
  walk.start(camera, null, () => colliders);
  const sent = jest.fn();
  const together = new WalkTogether(new THREE.Scene(), sent, jest.fn());
  const company = new WalkCompany();
  let now = 0;
  const run = (seconds: number, dt = 1 / 60) => {
    for (let t = 0; t < seconds; t += dt) {
      now += dt * 1000;
      company.step(walk, together, dt);
      walk.step(dt);
    }
  };
  const at = (pose: Partial<typeof there> = {}) => together.receive("blake", { id: "b", name: "Blake", pose: { ...there, ...pose } }, now);
  return { camera, walk, together, company, run, at, sent };
}

const open: GameWalkController[] = [];
afterEach(() => { for (const walk of open.splice(0)) walk.stop(); });

it("sees what the followed person sees, moves smoothly between their updates, and gives the view back on a movement key", () => {
  const { camera, walk, company, run, at } = setup([floor()]);
  open.push(walk);
  const ended = jest.fn();
  company.follow("blake", ended);
  run(0.1);
  expect(camera.position.x).toBeCloseTo(0);
  at();
  run(0.1);
  expect(walk.pose()).toMatchObject({ x: 3, z: -4 });
  expect(walk.pose()?.yaw).toBeCloseTo(1);
  at({ x: 4 });
  run(1 / 60);
  const part = camera.position.x;
  expect(part).toBeGreaterThan(3);
  expect(part).toBeLessThan(3.5);
  run(1);
  expect(camera.position.x).toBeCloseTo(4, 2);
  expect(ended).not.toHaveBeenCalled();
  // The key that takes the view back also walks: one press, not two.
  walk.holdDirection("forward", true);
  run(0.5);
  expect(ended).toHaveBeenCalledWith("moved");
  expect(Math.hypot(camera.position.x - 4, camera.position.z + 4)).toBeGreaterThan(0.2);
  at({ x: -8 });
  run(0.2);
  expect(camera.position.x).toBeGreaterThan(0);
});

it("ends following when that person stops walking, and when the walk itself ends", () => {
  const { walk, together, company, run, at } = setup([floor()]);
  open.push(walk);
  const lost = jest.fn();
  at();
  company.follow("blake", lost);
  run(0.2);
  together.receive("blake", null);
  run(4);
  expect(lost).not.toHaveBeenCalled();
  run(1.5);
  expect(lost).toHaveBeenCalledWith("lost");
  const over = jest.fn();
  company.follow("blake", over);
  company.end();
  expect(over).toHaveBeenCalledWith("over");
});

it("lands on the floor after following someone in the air", () => {
  const { walk, company, run, at } = setup([floor()]);
  open.push(walk);
  at({ y: 3 });
  const stop = company.follow("blake", jest.fn());
  run(0.3);
  expect(walk.pose()?.y).toBeCloseTo(3, 5);
  expect(walk.pose()?.yaw).toBeCloseTo(1);
  stop();
  run(2);
  expect(walk.pose()?.y).toBeCloseTo(0, 2);
});

it("brings people beside someone, facing them and apart from each other, without going through a wall or off an edge", () => {
  const spots = [1, 2, 3, 4].map((place) => {
    const { walk, company, run, at } = setup([floor()]);
    open.push(walk);
    company.come("blake", place);
    at();
    run(0.1);
    const pose = walk.pose();
    if (!pose) throw new Error("not walking");
    expect(Math.hypot(pose.x - there.x, pose.z - there.z)).toBeGreaterThan(1.4);
    expect(Math.hypot(pose.x - there.x, pose.z - there.z)).toBeLessThan(2.5);
    const toward = Math.atan2(pose.x - there.x, pose.z - there.z) - pose.yaw;
    expect(Math.cos(toward)).toBeCloseTo(1, 5);
    return pose;
  });
  for (const [i, a] of spots.entries()) for (const b of spots.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(0.85);

  for (const place of [1, 2, 3, 4, 5, 6, 7]) {
    // A thin wall half a metre past them.
    const walled = setup([floor(), box(0.1, 3, 20, 3.6, 1.5, 0)]);
    open.push(walled.walk);
    walled.at();
    walled.company.come("blake", place);
    walled.run(0.1);
    expect(walled.walk.pose()!.x).toBeLessThan(3.55);

    // The slab stops there instead.
    const edge = setup([box(3.6, 0.2, 20, 1.8, -0.1, 0)]);
    open.push(edge.walk);
    edge.at();
    edge.company.come("blake", place);
    edge.run(0.3);
    expect(edge.walk.pose()!.x).toBeLessThanOrEqual(3.6);
    expect(edge.walk.pose()!.y).toBeCloseTo(0, 2);
  }
});

it("forgets a call to come over once the person moves on, or when the other person isn't walking", () => {
  const { camera, walk, company, run, at } = setup([floor()]);
  open.push(walk);
  company.come("blake", 1);
  run(6);
  at();
  run(0.2);
  expect(camera.position.x).toBeCloseTo(0, 1);
  company.come("nobody", 1);
  walk.holdDirection("left", true);
  run(0.1);
  walk.holdDirection("left", false);
  run(0.1);
  expect(camera.position.x).toBeGreaterThan(-2);
});

it("still comes over after a page that froze while loading gets going", () => {
  const { walk, together, company, at } = setup([floor()]);
  open.push(walk);
  company.come("blake", 1);
  for (let i = 0; i < 4; i++) company.step(walk, together, 3);
  at();
  company.step(walk, together, 3);
  expect(Math.hypot((walk.pose()?.x ?? 0) - there.x, (walk.pose()?.z ?? 0) - there.z)).toBeLessThan(2);
});

it("hears another walker from where they stand, on any storey, and has no place for someone who isn't walking", () => {
  const { walk, together, run, at } = setup([floor()]);
  open.push(walk);
  run(0.1);
  expect(together.hear("blake", walk.pose(), TALKING_RANGE)).toBeNull();
  // Looking north, scene -z. East is to the right.
  at({ x: 10, z: 0 });
  const east = together.hear("blake", walk.pose(), TALKING_RANGE);
  expect(east?.balance).toBeGreaterThan(0.6);
  walk.face(0, 10);
  expect(together.hear("blake", walk.pose(), TALKING_RANGE)?.balance).toBeCloseTo(-(east?.balance ?? 0));
  walk.face(10, 0);
  expect(together.hear("blake", walk.pose(), TALKING_RANGE)?.balance).toBeCloseTo(0);
  at({ x: 0, z: 0, y: 10 });
  const above = together.hear("blake", walk.pose(), TALKING_RANGE);
  expect(above?.volume).toBeCloseTo(east?.volume ?? 0);
  expect(above?.balance).toBeCloseTo(0);
  // Somewhere sound carries less far.
  expect(together.hear("blake", walk.pose(), { ...TALKING_RANGE, faintFromMm: 5000 })?.volume).toBe(TALKING_RANGE.faintest);
  expect(together.hear("blake", null, TALKING_RANGE)).toBeNull();
});

it("shares a blocked arrival over frames and stops searching when the walker takes control", () => {
  const { walk, together, company, at } = setup([]);
  open.push(walk);
  const attempt = jest.spyOn(walk, "walkTo").mockReturnValue(false);
  at();
  company.come("blake", 1);
  company.step(walk, together, 1 / 60);
  expect(attempt.mock.calls.length).toBeGreaterThan(0);
  expect(attempt.mock.calls.length).toBeLessThanOrEqual(4);
  attempt.mockClear();
  walk.holdDirection("forward", true);
  company.step(walk, together, 1 / 60);
  walk.holdDirection("forward", false);
  company.step(walk, together, 1 / 60);
  expect(attempt).not.toHaveBeenCalled();
});

it("checks only nearby paths when there is no landing by the host", () => {
  const { walk, company, at, run } = setup([]);
  open.push(walk);
  const attempt = jest.spyOn(walk, "walkTo");
  at();
  company.come("blake", 1);
  run(0.6);
  expect(attempt.mock.calls.length).toBeGreaterThan(4);
  expect(attempt.mock.calls.length).toBeLessThanOrEqual(20);
  for (const [x, z] of attempt.mock.calls) expect(Math.hypot(x - there.x, z - there.z)).toBeLessThanOrEqual(4);
});
