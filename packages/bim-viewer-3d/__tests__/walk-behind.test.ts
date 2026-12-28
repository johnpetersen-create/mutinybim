/** @mutinybim-bare-kernel Local viewer input and collision geometry. */
import * as THREE from "three";
import type { WalkInteraction } from "@permitzip/bim-sync";
import { GameWalkController } from "../src/game-walk";
import { WalkAvatars } from "../src/walk-avatars";
import { WalkBehind, type WalkAim } from "../src/walk-behind";

const DT = 1 / 60;

function rig(walls: readonly THREE.Mesh[] = []) {
  const floor = new THREE.Mesh(new THREE.BoxGeometry(200, 0.2, 200), new THREE.MeshBasicMaterial());
  floor.position.y = -0.1;
  const camera = new THREE.PerspectiveCamera(60, 1.6);
  camera.position.y = 1.65;
  const walk = new GameWalkController();
  walk.start(camera, null, () => [floor, ...walls]);
  const avatars = new WalkAvatars({ definition: () => null, types: () => [], meshes: () => [], skins: () => [], material: () => new THREE.MeshBasicMaterial() });
  const behind = new WalkBehind(avatars);
  behind.name({ id: "ana", name: "Ana" });
  behind.start();
  const body = () => avatars.group.getObjectByName("Yourself") ?? new THREE.Object3D();
  /** What the frame is drawn from. */
  const drawn = { at: new THREE.Vector3(), looks: new THREE.Vector3() };
  /** Frames it asked for since `changes.count` was last cleared. */
  const changes = { count: 0 };
  /** The last thing they used. A walk keeps it long after. */
  const hands: { used?: WalkInteraction } = {};
  const run = (seconds: number, see?: () => void) => {
    for (let i = 0; i < Math.round(seconds / DT); i++) {
      const walked = walk.step(DT);
      const asked = behind.step(DT, walk, camera, null, hands.used);
      if (asked) changes.count++;
      const eye = camera.position.clone();
      behind.place(camera, walked || asked ? walk : undefined, []);
      drawn.at.copy(camera.position);
      camera.getWorldDirection(drawn.looks);
      behind.restore(camera);
      expect(camera.position.equals(eye)).toBe(true);
      see?.();
    }
  };
  return { camera, walk, behind, body, drawn, changes, hands, run };
}

let last: ReturnType<typeof rig> | null = null;
const start = (walls?: readonly THREE.Mesh[]) => (last = rig(walls));
const press = (code: string, init: KeyboardEventInit = {}) => window.dispatchEvent(new KeyboardEvent("keydown", { code, cancelable: true, ...init }));
const release = (code: string) => window.dispatchEvent(new KeyboardEvent("keyup", { code }));
const wall = (z: number, y = 1.5) => { const mesh = new THREE.Mesh(new THREE.BoxGeometry(8, 3, 0.1), new THREE.MeshBasicMaterial()); mesh.position.set(0, y, z); return mesh; };
afterEach(() => { for (const code of ["KeyW", "KeyS", "KeyD", "Space"]) release(code); last?.behind.dispose(); last?.walk.stop(); last = null; });

it("sees from the walker's eyes until they press 2, and again after", () => {
  const { camera, behind, drawn, run } = start();
  const told = jest.fn();
  behind.onChange(told);
  run(0.2);
  expect(drawn.at.equals(camera.position)).toBe(true);
  expect(press("Digit2", { ctrlKey: true })).toBe(true);
  expect(behind.isOn()).toBe(false);
  expect(press("Digit2")).toBe(false);
  run(2);
  expect(drawn.at.z).toBeCloseTo(3.9, 1);
  expect(drawn.at.y).toBeGreaterThan(1.9);
  press("Digit2");
  run(0.1);
  expect(drawn.at.equals(camera.position)).toBe(true);
  expect(told.mock.calls).toEqual([[true], [false]]);
});

it("applies a saved entry camera without locking the key or moving the walker", () => {
  const { camera, behind, drawn, run, walk } = start();
  behind.stop();
  const posed = walk.pose();
  behind.start(true);
  expect(behind.isOn()).toBe(true);
  expect(walk.pose()).toEqual(posed);
  run(0.2);
  expect(drawn.at.equals(camera.position)).toBe(false);
  press("Digit2");
  expect(behind.isOn()).toBe(false);
  behind.stop();
  behind.start(true);
  expect(behind.isOn()).toBe(true);
  behind.stop();
  behind.start(false);
  expect(behind.isOn()).toBe(false);
  press("Digit2");
  behind.stop();
  behind.start();
  expect(behind.isOn()).toBe(true);
});

it("lets a view decide its own walk without changing what the person chose", () => {
  const { behind } = start();
  const told = jest.fn();
  behind.stop();
  behind.onChange(told);
  behind.start(true);
  expect(behind.isOn()).toBe(true);
  behind.stop();
  behind.start();
  expect(behind.isOn()).toBe(false);
  press("Digit2");
  behind.stop();
  behind.start(false);
  expect(behind.isOn()).toBe(false);
  behind.stop();
  behind.start();
  expect(behind.isOn()).toBe(true);
  expect(told.mock.calls.map(([on]) => on)).toEqual([true, false, true, false, true]);
});

it("keeps what they aim at in the middle of the picture", () => {
  const target = wall(-4);
  const { behind, camera, drawn, run } = start([target]);
  behind.set(true);
  run(2);
  const ahead = new THREE.Raycaster(drawn.at, drawn.looks).intersectObject(target)[0]?.point;
  const aimed = new THREE.Raycaster(camera.position, camera.getWorldDirection(new THREE.Vector3())).intersectObject(target)[0]?.point;
  expect(ahead && aimed && ahead.distanceTo(aimed)).toBeLessThan(0.02);
});

describe("the dot", () => {
  const box = (w: number, h: number, d: number, y: number, z: number) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial());
    mesh.position.set(0, y, z);
    return mesh;
  };
  const dotted = (walls: readonly THREE.Mesh[]) => {
    const { camera, behind, drawn, run, walk } = start(walls);
    const aim: { now?: WalkAim } = {};
    behind.onAim((next) => { aim.now = next; });
    expect(aim.now).toEqual({ x: 0, y: 0, seen: true });
    behind.set(true);
    run(3);
    /** Where the picture shows what is pointed at. */
    const shown = () => {
      const lens = camera.clone();
      lens.position.copy(drawn.at);
      lens.lookAt(drawn.at.clone().add(drawn.looks));
      lens.updateMatrixWorld();
      return walk.aimedAt([])?.project(lens);
    };
    return { aim, behind, run, shown };
  };

  it("sits on a far spot, which is not in the middle", () => {
    const { aim, behind, run, shown } = dotted([box(8, 3, 0.1, 1.5, -40)]);
    expect(aim.now?.y).toBeLessThan(-0.01);
    expect(aim.now?.y).toBeCloseTo(-(shown()?.y ?? NaN), 2);
    expect(aim.now?.seen).toBe(true);
    behind.set(false);
    run(0.1);
    expect(aim.now).toEqual({ x: 0, y: 0, seen: true });
  });

  it("returns exactly to the middle even when the last offset was below the movement threshold", () => {
    const { aim, behind } = dotted([box(8, 3, 0.1, 1.5, -40)]);
    const { camera, walk } = last!;
    behind.place(camera, undefined, []);
    const spot = new THREE.Vector3(0, 0.0005, 0.5).unproject(camera);
    behind.restore(camera);
    jest.spyOn(walk, "aimedAt").mockReturnValueOnce(spot);
    behind.place(camera, walk, []);
    behind.restore(camera);
    expect(aim.now?.y).toBeCloseTo(-0.0005, 6);
    behind.set(false);
    expect(aim.now).toEqual({ x: 0, y: 0, seen: true });
  });

  it("says so when something hides the spot from behind that their own eyes see past", () => {
    const beam = box(2, 0.12, 0.12, 1.84, -1);
    const far = box(8, 3, 0.1, 1.5, -4);
    expect(dotted([far, beam]).aim.now?.seen).toBe(false);
    last?.behind.dispose();
    last?.walk.stop();
    expect(dotted([far]).aim.now?.seen).toBe(true);
  });

  it("looks for its spot only while something moves", () => {
    const { run } = dotted([box(8, 3, 0.1, 1.5, -40)]);
    run(3);
    const looks = jest.spyOn(last!.walk, "aimedAt");
    run(1);
    expect(looks).not.toHaveBeenCalled();
    press("KeyW");
    run(0.5);
    expect(looks.mock.calls.length).toBeGreaterThan(20);
  });

  it("stays in the picture when the spot is above it", () => {
    const { aim } = dotted([wall(0.45)]);
    expect(aim.now?.seen).toBe(false);
    expect(Math.abs(aim.now?.y ?? 9)).toBeLessThanOrEqual(0.94);
  });
});

it("never looks through a wall behind them, and is their own eyes where there is no room", () => {
  const back = wall(1.1);
  const near = start([back]);
  near.behind.set(true);
  near.run(2, () => {
    const eye = near.camera.position;
    const way = near.drawn.at.clone().sub(eye);
    expect(new THREE.Raycaster(eye, way.clone().normalize(), 0, way.length()).intersectObject(back)).toHaveLength(0);
  });
  // Too close behind to stand back, so it looks over them from higher up.
  expect(near.body().visible).toBe(true);
  expect(near.drawn.at.y).toBeGreaterThan(2.4);
  near.behind.dispose();
  near.walk.stop();
  const lid = new THREE.Mesh(new THREE.BoxGeometry(8, 0.1, 8), new THREE.MeshBasicMaterial());
  lid.position.y = 2.1;
  const tight = start([wall(0.6), lid]);
  tight.behind.set(true);
  tight.run(1);
  expect(tight.body().visible).toBe(false);
  expect(tight.drawn.at.equals(tight.camera.position)).toBe(true);
});

it.each([0.45, 0.7, 1.1, 1.6, 2.4])("keeps the walker in the picture with a wall %s m behind them", (behindM) => {
  const { camera, behind, body, drawn, run } = start([wall(behindM)]);
  behind.set(true);
  run(2, () => {
    if (!body().visible) return;
    const head = camera.position.clone().sub(drawn.at);
    expect(THREE.MathUtils.radToDeg(drawn.looks.angleTo(head))).toBeLessThan(18.1);
  });
  expect(body().visible).toBe(true);
});

it("shows a short walker in free space and still respects a low ceiling and wall", () => {
  const open = start();
  open.walk.setEyeHeight(0.3, 0.2);
  open.run(1);
  open.behind.set(true);
  open.run(2);
  expect(open.camera.position.y).toBeCloseTo(0.3);
  expect(open.body().visible).toBe(true);
  expect(open.drawn.at.z).toBeGreaterThan(0.8);
  open.behind.dispose();
  open.walk.stop();

  const lid = new THREE.Mesh(new THREE.BoxGeometry(8, 0.1, 8), new THREE.MeshBasicMaterial());
  lid.position.y = 0.75;
  const tight = start([wall(0.6), lid]);
  tight.walk.setEyeHeight(0.3, 0.2);
  tight.run(1);
  tight.behind.set(true);
  tight.run(2);
  expect(tight.body().visible).toBe(false);
  expect(tight.drawn.at.equals(tight.camera.position)).toBe(true);
});

it("limits the distance checked behind a large vehicle", () => {
  const { camera, walk, behind } = start();
  const hit = jest.spyOn(walk, "firstHit");
  behind.set(true);
  behind.step(DT, walk, camera, { sizeM: 100, standing: false });
  expect(hit.mock.calls.length).toBeGreaterThan(0);
  for (const [, distance] of hit.mock.calls) expect(distance).toBeLessThan(33);
});

it("turns the body the way it walks, and leaves it be when they only look round", () => {
  const { walk, behind, body, run } = start();
  behind.set(true);
  press("KeyS");
  run(1);
  // Walking back toward the view, they face it.
  expect(Math.abs(body().rotation.y)).toBeCloseTo(Math.PI, 1);
  release("KeyS");
  run(0.5);
  press("KeyD");
  run(1);
  expect(body().rotation.y).toBeCloseTo(-Math.PI / 2, 1);
  release("KeyD");
  run(0.6);
  const stood = body().rotation.y;
  const pose = walk.pose();
  if (!pose) throw new Error("walking");
  walk.adopt({ ...pose, yaw: 2 });
  run(1);
  expect(body().rotation.y).toBeCloseTo(stood, 2);
});

it("stands the body on the walker's feet through a jump, with the shadow left on the floor", () => {
  const { walk, behind, body, run } = start();
  behind.set(true);
  run(0.5);
  press("Space");
  run(0.35);
  const feet = walk.pose()?.y ?? 0;
  expect(feet).toBeGreaterThan(0.5);
  expect(body().position.y).toBeCloseTo(feet);
  const floor = body().parent?.children.find((o) => o instanceof THREE.Mesh);
  expect(floor?.visible).toBe(true);
  expect(floor?.position.y).toBeLessThan(0.05);
});

it("lets the frame rest once they stand still, and draws it again the moment they do anything", () => {
  const { behind, changes, run } = start();
  run(0.5);
  expect(changes.count).toBe(0);
  behind.set(true);
  press("KeyW");
  run(1);
  release("KeyW");
  run(5);
  changes.count = 0;
  run(5);
  expect(changes.count).toBe(0);
  press("KeyW");
  run(2 * DT);
  expect(changes.count).toBeGreaterThan(0);
  release("KeyW");
  run(5);
  changes.count = 0;
  // Back to their own eyes is one more picture to draw.
  press("Digit2");
  run(1);
  expect(changes.count).toBe(1);
});

it("draws them reaching for what they use, then rests, though the walk still holds what they used", () => {
  const { behind, changes, hands, run } = start();
  hands.used = { seq: 1, id: "door-1", use: "leaf", value: 1, kind: "door" };
  behind.set(true);
  run(3);
  changes.count = 0;
  run(1);
  expect(changes.count).toBe(0);
  hands.used = { ...hands.used, seq: 2 };
  run(1);
  expect(changes.count).toBe(60);
  run(3);
  changes.count = 0;
  run(5);
  expect(changes.count).toBe(0);
});

it("forgets a reach when leaving the view and accepts the same action number on a new walk", () => {
  const { behind, body, hands, run } = start();
  const glove = () => {
    const hand = body().getObjectByName("Right glove");
    if (!hand) throw new Error("Missing right glove");
    return hand.getWorldPosition(new THREE.Vector3()).z;
  };
  const use = { seq: 1, id: "door-1", use: "leaf", value: 1, kind: "door" } as const;
  behind.set(true);
  run(1);
  const rest = glove();
  hands.used = use;
  run(0.3);
  expect(glove()).toBeLessThan(rest - 0.4);
  behind.set(false);
  run(2);
  behind.set(true);
  run(0.2);
  expect(glove()).toBeCloseTo(rest, 1);
  behind.stop();
  delete hands.used;
  behind.start();
  run(2);
  hands.used = { ...use, id: "door-2" };
  run(0.3);
  expect(glove()).toBeLessThan(rest - 0.4);
});

it("lets everything go when the walk ends", () => {
  const { behind, body, run } = start();
  behind.set(true);
  run(0.2);
  expect(body().children).toHaveLength(1);
  behind.stop();
  expect(body().children).toHaveLength(0);
  expect(press("Digit2")).toBe(true);
});
