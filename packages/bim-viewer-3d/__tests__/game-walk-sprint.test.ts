/** @mutinybim-bare-kernel Local viewer input and collision geometry. */
import * as THREE from "three";
import { DEFAULT_GAME_WALK_CONFIG, GameWalkController } from "../src/game-walk";

const { walkSpeedMps, sprintSpeedMps, crouchSpeedMps, eyeHeightM, crouchEyeHeightM } = DEFAULT_GAME_WALK_CONFIG;

function block(width: number, height: number, depth: number, x: number, y: number, z: number) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), new THREE.MeshBasicMaterial());
  mesh.position.set(x, y, z);
  return mesh;
}

function rig(extra: THREE.Mesh[] = []) {
  const camera = new THREE.PerspectiveCamera(60);
  camera.position.y = eyeHeightM;
  const walk = new GameWalkController();
  const floor = block(200, 0.2, 200, 0, -0.1, 0);
  walk.start(camera, null, () => [floor, ...extra]);
  const run = (seconds: number, fps = 60) => {
    const from = camera.position.clone();
    for (let i = 0; i < Math.round(seconds * fps); i++) walk.step(1 / fps);
    return Math.hypot(camera.position.x - from.x, camera.position.z - from.z) / seconds;
  };
  return { camera, walk, run };
}

const press = (code: string) => window.dispatchEvent(new KeyboardEvent("keydown", { code }));
const release = (code: string) => window.dispatchEvent(new KeyboardEvent("keyup", { code }));

afterEach(() => { jest.restoreAllMocks(); });

it("sprints about three times as fast as a walk, and gets there quickly without a jolt", () => {
  const { walk, run } = rig();
  try {
    press("KeyW");
    run(0.5);
    expect(run(0.5)).toBeCloseTo(walkSpeedMps, 1);
    press("ShiftLeft");
    expect(run(1 / 60)).toBeLessThan(walkSpeedMps * 1.5);
    run(0.4);
    expect(run(0.1)).toBeGreaterThan(sprintSpeedMps * 0.95);
    expect(sprintSpeedMps / walkSpeedMps).toBeCloseTo(3);
    release("ShiftLeft");
    run(0.4);
    expect(run(0.1)).toBeCloseTo(walkSpeedMps, 1);
  } finally { walk.stop(); }
});

it("keeps sprinting until both Shift keys are up, and forgets both on blur", () => {
  const { walk, run } = rig();
  try {
    press("KeyW");
    press("ShiftLeft");
    press("ShiftRight");
    release("ShiftLeft");
    run(1);
    expect(run(0.2)).toBeCloseTo(sprintSpeedMps, 1);
    release("ShiftRight");
    run(0.5);
    expect(run(0.2)).toBeCloseTo(walkSpeedMps, 1);
    press("ShiftRight");
    window.dispatchEvent(new Event("blur"));
    press("KeyW");
    run(0.5);
    expect(run(0.2)).toBeCloseTo(walkSpeedMps, 1);
  } finally { walk.stop(); }
});

it("opens the view for a sprint without touching the chosen field of view, and puts it back exactly", () => {
  const { camera, walk, run } = rig();
  camera.fov = 47;
  camera.updateProjectionMatrix();
  const chosen = camera.projectionMatrix.clone();
  try {
    press("ShiftLeft");
    run(0.5);
    // Shift alone moves nobody.
    expect(camera.projectionMatrix.equals(chosen)).toBe(true);
    press("KeyW");
    run(1);
    expect(camera.fov).toBe(47);
    expect(camera.getEffectiveFOV()).toBeGreaterThan(50);
    expect(camera.getEffectiveFOV()).toBeLessThan(53);
    release("ShiftLeft");
    run(1.5);
    expect(camera.projectionMatrix.equals(chosen)).toBe(true);
    press("ShiftLeft");
    run(0.5);
    expect(camera.projectionMatrix.equals(chosen)).toBe(false);
  } finally { walk.stop(); }
  expect(camera.projectionMatrix.equals(chosen)).toBe(true);
});

it("restores the original projection at the instant a sprinting walker teleports", () => {
  const { camera, walk, run } = rig();
  try {
    const original = camera.projectionMatrix.clone();
    press("KeyW");
    press("ShiftLeft");
    run(1);
    expect(camera.zoom).toBeLessThan(1);
    walk.standAt({ x: 4, y: 0, z: 3 }, null);
    expect(camera.projectionMatrix.equals(original)).toBe(true);
    expect(walk.isSteering()).toBe(false);
  } finally { walk.stop(); }
});

it("keeps the view as it is when running into a wall, or when the person asked for less motion", () => {
  const blocked = rig([block(20, 3, 0.2, 0, 1.5, -1)]);
  try {
    press("KeyW");
    press("ShiftLeft");
    blocked.run(1.5);
    expect(blocked.camera.zoom).toBe(1);
  } finally { blocked.walk.stop(); }
  const query = window.matchMedia("print");
  jest.spyOn(window, "matchMedia").mockReturnValue(Object.assign(Object.create(query) as MediaQueryList, { matches: true }));
  const calm = rig();
  try {
    press("KeyW");
    press("ShiftLeft");
    calm.run(1);
    expect(calm.run(0.2)).toBeGreaterThan(sprintSpeedMps * 0.95);
    expect(calm.camera.zoom).toBe(1);
  } finally { calm.walk.stop(); }
});

it("doesn't sprint while crouched, and crouching ends a sprint", () => {
  const { camera, walk, run } = rig();
  try {
    press("KeyW");
    press("ShiftLeft");
    run(1);
    walk.setCrouch(true);
    run(1.5);
    expect(run(0.5)).toBeCloseTo(crouchSpeedMps, 1);
    expect(camera.zoom).toBe(1);
  } finally { walk.stop(); }
});

it("lowers the eye smoothly, the same at any frame rate, and never past where it is going", () => {
  const heights = [30, 144].map((fps) => {
    const { camera, walk, run } = rig();
    try {
      walk.setCrouch(true);
      const drops: number[] = [];
      for (let i = 0; i < fps / 5; i++) {
        const before = camera.position.y;
        run(1 / fps, fps);
        drops.push(before - camera.position.y);
      }
      if (fps === 144) expect(drops[0]).toBeLessThan(Math.max(...drops) / 3);
      expect(Math.min(...drops)).toBeGreaterThanOrEqual(0);
      const partway = camera.position.y;
      run(0.6, fps);
      expect(camera.position.y).toBeCloseTo(crouchEyeHeightM, 6);
      return partway;
    } finally { walk.stop(); }
  });
  expect(heights[0]).toBeCloseTo(heights[1] ?? NaN, 1);
});

it("doesn't sprint while something low holds the head down", () => {
  // A duct 1.35 m off the floor over the whole way.
  const { camera, walk, run } = rig([block(4, 0.4, 20, 0, 1.55, -11)]);
  try {
    walk.setCrouch(true);
    run(0.5);
    press("KeyW");
    run(2);
    walk.setCrouch(false);
    press("ShiftLeft");
    run(0.5);
    expect(camera.position.y).toBeLessThan(1.3);
    expect(run(0.5)).toBeLessThan(walkSpeedMps * 0.8);
    expect(camera.zoom).toBe(1);
  } finally { walk.stop(); }
});
