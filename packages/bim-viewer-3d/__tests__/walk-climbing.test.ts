/** @mutinybim-bare-kernel Local viewer input and collision geometry. */
import * as THREE from "three";
import { GameWalkController } from "../src/game-walk";
import type { Climbable } from "../src/walk-climb";
import type { Held } from "../src/walk-grip";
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
      expect(hand?.grip.at.y).toBeCloseTo(1.2);
      expect(hand?.grip.out.y).toBeCloseTo(1);
      // On it, just past its edge.
      expect(hand?.grip.at.z).toBeCloseTo(-1.165, 2);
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
