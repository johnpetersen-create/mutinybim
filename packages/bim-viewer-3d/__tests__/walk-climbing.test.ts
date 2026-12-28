/** @mutinybim-bare-kernel Local viewer input and collision geometry. */
import * as THREE from "three";
import { GameWalkController } from "../src/game-walk";
import { placeOf, type Climbable } from "../src/walk-climb";
import { graspFor, type Held } from "../src/walk-grip";
import { BONES, PALM } from "../src/walk-hand-shape";
import { WalkHands } from "../src/walk-hands";
import { handGrip } from "../src/walk-hold";
import { ClimbingHands } from "../src/walk-climbing";

const PITCH = 0.3;

function block(width: number, height: number, depth: number, x: number, base: number, z: number) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), new THREE.MeshBasicMaterial());
  mesh.position.set(x, base + height / 2, z);
  return mesh;
}

const ladder = () => Array.from({ length: 14 }, (_, i) => block(0.44, 0.025, 0.026, 0, PITCH * (i + 1) - 0.0125, -0.8));

/** Someone on a floor, walking into these. */
function climbing(things: readonly THREE.Mesh[] = ladder(), climbable?: Climbable) {
  const camera = new THREE.PerspectiveCamera(60);
  camera.position.set(0, 1.65, 0);
  const walk = new GameWalkController();
  if (climbable) walk.setClimbable(climbable);
  const floor = block(100, 0.2, 100, 0, -0.2, 0);
  walk.start(camera, null, () => [floor, ...things]);
  const hands = new ClimbingHands();
  const run = (seconds: number) => {
    const seen: Held[] = [];
    for (let i = 0; i < Math.round(seconds * 60); i++) {
      walk.step(1 / 60);
      const held = hands.holding(walk);
      if (held?.some(Boolean) && held !== seen.at(-1)) seen.push(held);
    }
    return seen;
  };
  return { walk, run, hands, camera };
}

const key = (type: "keydown" | "keyup", code: string) => window.dispatchEvent(new KeyboardEvent(type, { code }));
const heights = (held: Held | undefined) => (held ?? []).map((h) => h?.grip.at.y ?? NaN);

test("a climber's hands go up and down the rungs, one at a time", () => {
  const { walk, run } = climbing();
  try {
    expect(run(0.1)).toEqual([]);
    key("keydown", "KeyW");
    const up = run(2);
    key("keyup", "KeyW");
    expect(up.length).toBeGreaterThan(3);
    const foot = walk.pose()?.y ?? NaN;
    for (const [i, held] of up.entries()) {
      const [left, right] = heights(held);
      expect(held.map((h) => h?.hanging)).toEqual([true, true]);
      // Each on the middle of a rung, and never both on one.
      for (const y of [left, right]) expect(Math.abs((y ?? NaN) / PITCH - Math.round((y ?? NaN) / PITCH))).toBeLessThan(0.01);
      expect(left).not.toBeCloseTo(right ?? NaN, 2);
      expect(held[0]?.grip.at.x).toBeLessThan(-0.1);
      expect(held[1]?.grip.at.x).toBeGreaterThan(0.1);
      expect(held[0]?.grip.at.z).toBeCloseTo(-0.8, 2);
      if (i > 0) expect(held.filter((h, side) => h !== up[i - 1]?.[side])).toHaveLength(1);
    }
    for (const y of heights(up.at(-1))) expect(y).toBeGreaterThan(foot + 0.9);
    // Hanging on, nothing changes.
    expect(run(0.5)).toHaveLength(1);
    key("keydown", "KeyS");
    const down = run(0.8);
    key("keyup", "KeyS");
    expect(Math.min(...heights(down.at(-1)))).toBeLessThan(Math.min(...heights(up.at(-1))));
  } finally { walk.stop(); }
});

test("a hand takes a rung that is out of view when it sets out, and lies along it from the frame it holds", () => {
  const { walk, hands, camera } = climbing();
  const drawn = new WalkHands(new THREE.Scene(), undefined, () => false);
  const [mesh] = drawn.group.children;
  if (!(mesh instanceof THREE.SkinnedMesh)) throw new Error("both hands should be one skinned mesh");
  const palm = new THREE.Matrix4(), at = new THREE.Vector3(), rung = new THREE.Vector3(1, 0, 0);
  const above = new Set<unknown>(), taken = new Set<unknown>();
  let last: Held | null = null;
  try {
    key("keydown", "KeyW");
    for (let i = 0; i < 240; i++) {
      walk.step(1 / 120);
      camera.updateMatrixWorld();
      const held = hands.holding(walk);
      drawn.keep(held ?? [null, null], camera);
      drawn.step(camera, 1 / 120, true);
      for (const side of [0, 1] as const) {
        const hold = held?.[side];
        const bone = mesh.skeleton.bones[PALM + side * BONES];
        if (!hold || !bone) continue;
        if (hold !== last?.[side] && at.copy(placeOf(hold)).project(camera).y > 1) above.add(hold);
        palm.multiplyMatrices(camera.matrixWorld, bone.matrixWorld);
        at.copy(graspFor(hold.grip.kind, hold.grip.radius).centre);
        at.x *= side ? 1 : -1;
        const off = at.applyMatrix4(palm).distanceTo(placeOf(hold));
        if (off > 0.001) continue;
        taken.add(hold);
        expect(Math.abs(at.setFromMatrixColumn(palm, 0).normalize().dot(rung))).toBeGreaterThan(0.9999);
      }
      last = held;
    }
    expect(above.size).toBeGreaterThan(3);
    for (const hold of above) expect(taken).toContain(hold);
  } finally {
    key("keyup", "KeyW");
    walk.stop();
  }
});

test("off the ladder there is nothing to hold", () => {
  const { walk, run, hands } = climbing();
  try {
    key("keydown", "KeyW");
    run(1.5);
    key("keyup", "KeyW");
    expect(hands.holding(walk)).not.toBeNull();
    key("keydown", "KeyS");
    run(4);
    key("keyup", "KeyS");
    expect(walk.isClimbing()).toBe(false);
    expect(hands.holding(walk)).toBeNull();
  } finally { walk.stop(); }
});

/** Every grip in turn as a climber goes up for this long, each checked by `each`. */
function goingUp(things: readonly THREE.Mesh[], climbable: Climbable, seconds = 1.6) {
  const { walk, run } = climbing(things, climbable);
  try {
    key("keydown", "KeyW");
    const held = run(seconds);
    key("keyup", "KeyW");
    expect(walk.isClimbing()).toBe(true);
    return [0, 1].map((hand) => [...new Set(held.flatMap((h) => h[hand] ?? []))].map(({ grip }) => grip));
  } finally { walk.stop(); }
}

test("hands close on the strands of a net, and lie flat on a bare wall", () => {
  const strands = [...Array.from({ length: 24 }, (_, i) => block(2, 0.02, 0.02, 0, 0.25 * (i + 1), -0.8)), ...Array.from({ length: 9 }, (_, i) => block(0.02, 6, 0.02, 0.25 * (i - 4), 0, -0.8))];
  for (const grips of goingUp(strands, () => true)) {
    expect(grips.length).toBeGreaterThan(1);
    for (const { kind, at, radius } of grips) {
      expect(kind).toBe("bar");
      const nth = (at.y - 0.01) / 0.25;
      expect(nth).toBeCloseTo(Math.round(nth), 5);
      expect(radius).toBeCloseTo(0.01, 3);
    }
  }
  const wall = block(4, 6, 0.2, 0, 0, -0.9);
  for (const grips of goingUp([wall], () => true)) {
    expect(grips.length).toBeGreaterThan(1);
    for (const { kind, at, out } of grips) {
      expect([kind, out.z]).toEqual(["push", 1]);
      expect(at.z).toBeCloseTo(-0.8);
    }
  }
});

test("hands find the blocks that stand out from a wall", () => {
  const wall = block(4, 6, 0.2, 0, 0, -0.9);
  const blocks = Array.from({ length: 40 }, (_, i) => block(0.1, 0.05, 0.06, i % 2 ? 0.175 : -0.175, 0.15 * i, -0.77));
  const grips = goingUp([wall, ...blocks], () => true).flat();
  expect(new Set(grips.map(({ kind }) => kind))).toEqual(new Set(["hook"]));
  // The whole hand on each, though they don't line up with the shoulders.
  for (const { at } of grips) expect(Math.abs(at.x)).toBeCloseTo(0.17, 1);
});

test("a part that says how it is held is held that way, anywhere it reaches", () => {
  const pole = block(0.05, 6, 0.05, 0, 0, -0.8);
  const near: number[] = [];
  const hold = (at: THREE.Vector3) => {
    near.push(at.y);
    return { grip: handGrip({ kind: "bar", at: [0, 800, at.y * 1000], out: [0, -1, 0], along: [0, 0, 1], thicknessMm: 50 }, new THREE.Matrix4().makeBasis(new THREE.Vector3(0.001, 0, 0), new THREE.Vector3(0, 0, -0.001), new THREE.Vector3(0, 0.001, 0))), frame: new THREE.Object3D(), seconds: Infinity };
  };
  const [left = [], right = []] = goingUp([pole], () => ({ hold }));
  expect([left.length, right.length].every((n) => n > 1)).toBe(true);
  // Hand over hand, never at one height.
  for (const [i, { at }] of left.entries()) for (const { at: other } of right.slice(Math.max(0, i - 1), i + 1)) expect(Math.abs(at.y - other.y)).toBeGreaterThan(0.1);
});

test("hands feel for the shape of a part whose own grip comes to nothing", () => {
  const strands = Array.from({ length: 24 }, (_, i) => block(2, 0.02, 0.02, 0, 0.25 * (i + 1), -0.8));
  for (const grips of goingUp([block(2, 6, 0.01, 0, 0, -0.83), ...strands], () => ({ hold: () => null }))) {
    expect(grips.length).toBeGreaterThan(1);
    for (const { at } of grips) expect((at.y - 0.01) / 0.25).toBeCloseTo(Math.round((at.y - 0.01) / 0.25), 1);
  }
});

test.each([[0, 32], [0, 24], [0.06, 32], [-0.1, 32]])("a round pole %s m off to one side is climbed, with the body in front of it", (x, sides) => {
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 6, sides), new THREE.MeshBasicMaterial());
  pole.position.set(x, 3, -0.8);
  const { walk, run, camera } = climbing([pole], () => ({}));
  try {
    key("keydown", "KeyW");
    run(1.5);
    key("keyup", "KeyW");
    expect(walk.isClimbing()).toBe(true);
    expect(walk.pose()?.y).toBeGreaterThan(0.8);
    expect(Math.abs(camera.position.x - x)).toBeLessThan(0.023);
  } finally { walk.stop(); }
});

test.each([[0.34, false], [0.46, true]])("a wall %s m to the side of someone, and a pole off to that side", (wallX, climbs) => {
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 6, 24), new THREE.MeshBasicMaterial());
  pole.position.set(0.12, 3, -0.8);
  const wall = block(0.1, 3, 4, wallX + 0.05, 0, 0);
  const { walk, run, camera } = climbing([pole, wall], (hit) => (hit.object === pole ? {} : null));
  try {
    key("keydown", "KeyW");
    for (let i = 0; i < 60; i++) {
      run(1 / 60);
      // The body never goes nearer the wall than it is wide.
      expect(wallX - camera.position.x).toBeGreaterThan(0.319);
    }
    expect(walk.isClimbing()).toBe(climbs);
    if (climbs) expect(camera.position.x).toBeGreaterThan(0.09);
  } finally {
    key("keyup", "KeyW");
    walk.stop();
  }
});

/** Someone hanging still partway up, and the ladder as an edit leaves it. */
function edited(change: (rung: THREE.Mesh, i: number) => void) {
  const rungs = ladder();
  const things = [...rungs];
  const rig = climbing(things);
  const looks = jest.spyOn(rig.walk, "handhold");
  key("keydown", "KeyW");
  rig.run(1);
  key("keyup", "KeyW");
  rig.run(0.3);
  const before = rig.hands.holding(rig.walk);
  looks.mockClear();
  rig.walk.modelChanging();
  things.splice(0, things.length, ...ladder().map((rung, i) => (change(rung, i), rung)));
  rig.run(1);
  return { ...rig, things, before, after: rig.hands.holding(rig.walk), looks: looks.mock.calls.length };
}

test("a climber lets go when a second edit removes the ladder and pointing rebuilds the colliders first", () => {
  const { walk, things, hands } = edited(() => undefined);
  try {
    expect(walk.isClimbing()).toBe(true);
    walk.modelChanging();
    things.length = 0;
    expect(walk.firstHit(new THREE.Vector3(0, -1, 0), 10)).toBeDefined();
    walk.step(1 / 60);
    expect(walk.isClimbing()).toBe(false);
    expect(hands.holding(walk)).toBeNull();
  } finally { walk.stop(); }
});

test("after an edit, a hand looks once and stays on a rung that is still there", () => {
  const { walk, before, after, looks } = edited(() => undefined);
  try {
    expect(before?.every(Boolean)).toBe(true);
    expect(after).toBe(before);
    expect(looks).toBe(2);
  } finally { walk.stop(); }
});

test.each([["raised", 0, 0.12], ["moved aside", 0.15, 0]])("hands go to the rungs of a ladder %s while they hang on it", (_, dx, dy) => {
  const { walk, after } = edited((rung) => { rung.position.x += dx; rung.position.y += dy; });
  try {
    expect(walk.isClimbing()).toBe(true);
    for (const hold of after ?? []) {
      const { x, y } = hold?.grip.at ?? { x: NaN, y: NaN };
      const nth = (y - dy) / PITCH;
      expect(Math.abs(nth - Math.round(nth)) * PITCH).toBeLessThan(0.014);
      expect(Math.abs(x - dx)).toBeLessThan(0.22);
    }
    const [left = NaN, right = NaN] = heights(after ?? undefined);
    expect(Math.abs(left - right)).toBeGreaterThan(0.2);
  } finally { walk.stop(); }
});

test.each([-0.5, 0.4])("someone pulling up onto a deck that moves at %s m/s goes with it, hands and feet", (speed) => {
  const deck = block(1.4, 0.15, 1.4, 0, 2.45, -1.55);
  const { walk, hands } = climbing([...ladder().slice(0, 8), deck]);
  const top = () => deck.position.y + 0.075;
  const foot = () => walk.pose()?.y ?? NaN;
  try {
    key("keydown", "KeyW");
    let steps = 0, up = 0;
    for (let i = 0; i < 600 && !(up && !walk.isClimbing()); i++) {
      if (walk.pullingUp()) {
        deck.position.y += speed / 60;
        deck.updateMatrixWorld(true);
        walk.setMovers([deck]);
        up++;
      }
      walk.step(1 / 60);
      const held = hands.holding(walk);
      if (!walk.pullingUp()) continue;
      for (const hold of held ?? []) {
        if (!hold) continue;
        steps++;
        expect(Math.abs(placeOf(hold).y - top())).toBeLessThan(0.01);
      }
    }
    expect(steps).toBeGreaterThan(20);
    expect(walk.isClimbing()).toBe(false);
    expect(Math.abs(foot() - top())).toBeLessThan(0.02);
  } finally {
    key("keyup", "KeyW");
    walk.stop();
  }
});

test("both hands go on a ledge while the body comes up over it", () => {
  const { walk, run } = climbing([block(4, 1.2, 3, 0, 0, -2.6)]);
  try {
    key("keydown", "KeyW");
    run(0.6);
    key("keydown", "Space");
    key("keyup", "Space");
    const [held] = run(1.5).filter((h) => h[0] && h[1]);
    key("keyup", "KeyW");
    for (const hand of held ?? []) {
      expect(hand?.grip).toMatchObject({ kind: "push" });
      expect(hand?.grip.out.y).toBeCloseTo(1);
      // On it, just past its edge.
      const { y, z } = hand ? placeOf(hand) : { y: NaN, z: NaN };
      expect(y).toBeCloseTo(1.2);
      expect(z).toBeCloseTo(-1.165, 2);
    }
    expect(held).toHaveLength(2);
  } finally { walk.stop(); }
});

test("looks for a hold with few rays, only on the way to the next one", () => {
  const { walk, hands, run } = climbing();
  try {
    key("keydown", "KeyW");
    run(1);
    const cast = jest.spyOn(THREE.Raycaster.prototype, "intersectObjects");
    let most = 0, looks = 0;
    for (let i = 0; i < 60; i++) {
      walk.step(1 / 60);
      cast.mockClear();
      hands.holding(walk);
      most = Math.max(most, cast.mock.calls.length);
      if (cast.mock.calls.length > 0) looks++;
    }
    key("keyup", "KeyW");
    cast.mockRestore();
    expect(looks).toBeLessThan(12);
    expect(most).toBeLessThanOrEqual(8);
  } finally { walk.stop(); }
});
