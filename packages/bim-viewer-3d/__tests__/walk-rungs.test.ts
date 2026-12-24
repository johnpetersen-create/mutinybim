/** @mutinybim-bare-kernel Local viewer input and collision geometry. */
import * as THREE from "three";
import { GameWalkController } from "../src/game-walk";
import type { Held } from "../src/walk-grip";
import { RungHands } from "../src/walk-rungs";

const PITCH = 0.3;

function block(width: number, height: number, depth: number, x: number, base: number, z: number) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), new THREE.MeshBasicMaterial());
  mesh.position.set(x, base + height / 2, z);
  return mesh;
}

/** Someone who has walked into a ladder of square rungs with its middle 0.8 m ahead. */
function climbing() {
  const rungs = Array.from({ length: 14 }, (_, i) => block(0.44, 0.025, 0.026, 0, PITCH * (i + 1) - 0.0125, -0.8));
  const camera = new THREE.PerspectiveCamera(60);
  camera.position.set(0, 1.65, 0);
  const walk = new GameWalkController();
  const floor = block(100, 0.2, 100, 0, -0.2, 0);
  walk.start(camera, null, () => [floor, ...rungs]);
  const hands = new RungHands();
  const run = (seconds: number) => {
    const seen: Held[] = [];
    for (let i = 0; i < Math.round(seconds * 60); i++) {
      walk.step(1 / 60);
      const held = hands.holding(walk.onRungs());
      if (held && held !== seen.at(-1)) seen.push(held);
    }
    return seen;
  };
  return { walk, run, hands };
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
    expect(hands.holding(walk.onRungs())).not.toBeNull();
    key("keydown", "KeyS");
    run(4);
    key("keyup", "KeyS");
    expect(walk.isClimbing()).toBe(false);
    expect(hands.holding(walk.onRungs())).toBeNull();
  } finally { walk.stop(); }
});
