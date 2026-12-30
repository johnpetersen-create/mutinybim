/** @mutinybim-bare-kernel Local viewer input and collision geometry. */
import * as THREE from "three";
import { DEFAULT_GAME_WALK_CONFIG, GameWalkController } from "../src/game-walk";

const { eyeHeightM } = DEFAULT_GAME_WALK_CONFIG;
const RATES = [60, 10, 4] as const;

function block(width: number, height: number, depth: number, x: number, y: number, z: number) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), new THREE.MeshBasicMaterial());
  mesh.position.set(x, y, z);
  return mesh;
}

/** Hold these keys for so long, on a computer this fast. Where the feet end up, how high they got, and how often the building was asked for. */
function hold(keys: readonly string[], seconds: number, fps: number, extra: readonly THREE.Mesh[] = [], floor = block(200, 0.2, 200, 0, -0.1, 0)) {
  const camera = new THREE.PerspectiveCamera(60);
  camera.position.y = eyeHeightM;
  const walk = new GameWalkController();
  let asked = 0;
  walk.start(camera, null, () => { asked++; return [floor, ...extra]; });
  let top = 0;
  try {
    for (const code of keys) window.dispatchEvent(new KeyboardEvent("keydown", { code }));
    asked = 0;
    const frames = Math.round(seconds * fps);
    for (let i = 0; i < frames; i++) {
      walk.step(1 / fps);
      top = Math.max(top, walk.pose()?.y ?? 0);
    }
    return { x: camera.position.x, z: camera.position.z, feet: walk.pose()?.y ?? NaN, top, asked: asked / frames };
  } finally {
    for (const code of keys) window.dispatchEvent(new KeyboardEvent("keyup", { code }));
    walk.stop();
  }
}

/** Ten risers of 175 mm going away, then a landing. */
const stairs = Array.from({ length: 10 }, (_, i) => block(2, 0.175 * (i + 1), i === 9 ? 6 : 0.28, 0, (0.175 * (i + 1)) / 2, -1 - 0.28 * i - (i === 9 ? 2.86 : 0)));

it.each([["walking", ["KeyW"]], ["sprinting", ["KeyW", "ShiftLeft"]]] as const)("goes as far %s at 60, 10 and 4 frames a second", (_, keys) => {
  const [whole, ...rest] = RATES.map((fps) => -hold(keys, 2, fps).z);
  expect(whole).toBeGreaterThan(5);
  for (const far of rest) expect(Math.abs(far - (whole ?? NaN)) / (whole ?? NaN)).toBeLessThan(0.03);
});

it.each(RATES)("doesn't sprint through a 100 mm wall at %i frames a second", (fps) => {
  for (const away of [2, 3.3, 4.7, 6]) {
    const { z } = hold(["KeyW", "ShiftLeft"], 3, fps, [block(20, 3, 0.1, 0, 1.5, -away)]);
    expect(z).toBeGreaterThan(-away);
    expect(z).toBeLessThan(-away + 0.6);
  }
});

it.each(RATES)("climbs a flight of stairs and stands on the landing at %i frames a second", (fps) => {
  expect(hold(["KeyW"], 2, fps, stairs).feet).toBeCloseTo(1.75, 1);
});

it.each(RATES)("jumps no higher and lands on the floor at %i frames a second", (fps) => {
  const whole = hold(["Space"], 2, 60);
  const { feet, top } = hold(["Space"], 2, fps);
  expect(feet).toBeCloseTo(0, 2);
  // A slow computer sees fewer moments of a jump, never a higher one.
  expect(top).toBeLessThanOrEqual(whole.top + 0.01);
});

it.each(RATES)("goes as high off a trampoline and comes down in the same place at %i frames a second", (fps) => {
  const camera = new THREE.PerspectiveCamera(60);
  camera.position.y = eyeHeightM;
  const walk = new GameWalkController();
  walk.start(camera, null, () => [block(20, 0.2, 20, 0, -0.1, 0)]);
  try {
    walk.step(1 / fps);
    expect(walk.launch(5.4)).toBe(true);
    let top = 0;
    for (let i = 0; i < 2 * fps; i++) {
      walk.step(1 / fps);
      top = Math.max(top, walk.pose()?.y ?? 0);
    }
    // 5.4 m/s goes up 1.5 m. A slow frame can miss the very top.
    expect(top).toBeGreaterThan(1.3);
    expect(top).toBeLessThan(1.6);
    expect(walk.standingAt()).toMatchObject({ x: 0, z: 0 });
    expect(walk.pose()?.y).toBeCloseTo(0, 2);
  } finally {
    walk.stop();
  }
});

it("stops at the end of a deck instead of running off it, however slow the frame", () => {
  for (const fps of RATES) expect(hold(["KeyW", "ShiftLeft"], 3, fps, [], block(6, 0.2, 14, 0, -0.1, -5)).z).toBeCloseTo(hold(["KeyW", "ShiftLeft"], 3, 60, [], block(6, 0.2, 14, 0, -0.1, -5)).z, 0);
});

it("doesn't leap when a tab comes back after a minute", () => {
  expect(-hold(["KeyW", "ShiftLeft"], 60, 1 / 60).z).toBeLessThan(3);
});

it("asks for the building once a frame, not once a slice", () => {
  expect(hold(["KeyW"], 2, 4).asked).toBe(1);
});

describe("movement pressed and released between frames", () => {
  const walk = new GameWalkController();
  const camera = new THREE.PerspectiveCamera(60);
  const floor = block(20, 0.2, 20, 0, -0.1, 0);
  const start = () => walk.start(camera, null, () => [floor]);
  const tap = (code: string) => {
    window.dispatchEvent(new KeyboardEvent("keydown", { code }));
    window.dispatchEvent(new KeyboardEvent("keyup", { code }));
  };

  beforeEach(() => {
    camera.position.set(0, eyeHeightM, 0);
    start();
  });
  afterEach(() => walk.stop());

  it.each([1, 20])("takes one small step for %i W tap(s) between frames, then stops", count => {
    for (let i = 0; i < count; i++) tap("KeyW");
    expect(walk.isSteering()).toBe(true);
    walk.step(0.25);
    expect(camera.position.z).toBeLessThan(-0.01);
    expect(walk.isSteering()).toBe(false);
    walk.step(0.25);
    expect(camera.position.z).toBeGreaterThan(-0.06);
  });

  it("takes a short sideways step even with forward held across frames", () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
    walk.step(0.25);
    tap("KeyD");
    walk.step(0.25);
    expect(camera.position.x).toBeGreaterThan(0);
    expect(camera.position.z).toBeLessThan(-1);
    walk.step(0.25);
    expect(camera.position.x).toBeLessThan(0.06);
    expect(walk.steering()).toMatchObject({ throttle: 1, steer: 0 });
  });

  it("checks a tap against the wall beside the walker", () => {
    const wall = block(0.1, 3, 5, 0.39, 1.5, 0);
    walk.start(camera, null, () => [floor, wall]);
    tap("KeyD");
    walk.step(0.25);
    expect(camera.position.x).toBeGreaterThan(0);
    expect(camera.position.x).toBeLessThanOrEqual(0.021);
  });

  it("cancels unobserved input on blur and exit", () => {
    tap("KeyA");
    window.dispatchEvent(new Event("blur"));
    walk.step(0.25);
    tap("KeyS");
    walk.stop();
    start();
    walk.step(0.25);
    expect([camera.position.x, camera.position.z]).toEqual([0, 0]);
  });
});
