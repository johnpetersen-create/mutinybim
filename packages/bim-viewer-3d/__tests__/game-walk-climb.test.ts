/** @mutinybim-bare-kernel Local viewer input and collision geometry. */
import * as THREE from "three";
import { DEFAULT_WALKER_BODY } from "@permitzip/bim-kernel";
import { GameWalkController } from "../src/game-walk";

function block(width: number, height: number, depth: number, x: number, base: number, z: number) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), new THREE.MeshBasicMaterial());
  mesh.position.set(x, base + height / 2, z);
  return mesh;
}

/** Two rails and round rungs up to `top`, with its rungs at z. */
function ladder(top: number, z: number, pitch = 0.3) {
  const parts: THREE.Mesh[] = [-0.22, 0.22].map((x) => block(0.02, top + 1, 0.06, x, 0, z));
  for (let y = pitch; y <= top + 1e-6; y += pitch) {
    const rung = new THREE.Mesh(new THREE.CylinderGeometry(0.0125, 0.0125, 0.42, 12), new THREE.MeshBasicMaterial());
    rung.rotation.z = Math.PI / 2;
    rung.position.set(0, y, z);
    parts.push(rung);
  }
  return parts;
}

function rig(extra: THREE.Mesh[], y = 0, z = 0, lookBack = false) {
  const camera = new THREE.PerspectiveCamera(60);
  camera.position.set(0, y + 1.65, z);
  if (lookBack) camera.rotation.y = Math.PI;
  const walk = new GameWalkController();
  const floor = block(100, 0.2, 100, 0, -0.2, 0);
  walk.start(camera, null, () => [floor, ...extra]);
  let at = 1000;
  const run = (seconds: number, fps = 60) => { for (let i = 0; i < Math.round(seconds * fps); i++) walk.step(1 / fps); };
  const jump = () => {
    const event = new KeyboardEvent("keydown", { code: "Space", cancelable: true });
    Object.defineProperty(event, "timeStamp", { value: (at += 1000) });
    window.dispatchEvent(event);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "Space" }));
  };
  const foot = () => walk.pose()?.y ?? NaN;
  return { camera, walk, run, jump, foot };
}

const press = (code: string) => window.dispatchEvent(new KeyboardEvent("keydown", { code }));
const release = (code: string) => window.dispatchEvent(new KeyboardEvent("keyup", { code }));

describe("pulling up onto a ledge", () => {
  it.each([[0.55, 60], [1.1, 60], [2.1, 60], [2.1, 15]])("climbs %s m at %i fps", (height, fps) => {
    const { camera, walk, run, jump, foot } = rig([block(4, height, 3, 0, 0, -2.6)]);
    try {
      press("KeyW");
      run(0.6, fps);
      expect(foot()).toBeCloseTo(0);
      jump();
      run(0.1, fps);
      release("KeyW");
      run(1.6, fps);
      expect(foot()).toBeCloseTo(height, 3);
      expect(walk.standingAt()?.y).toBeCloseTo(height, 3);
      expect(camera.position.z).toBeLessThan(-1.1 - 0.12);
      expect(camera.position.y).toBeCloseTo(height + 1.65, 3);
    } finally { walk.stop(); }
  });

  it.each([
    ["it is too high", [block(4, 2.4, 3, 0, 0, -2.6)]],
    ["there is no room to stand on top", [block(4, 1.2, 3, 0, 0, -2.6), block(4, 0.3, 3, 0, 2.6, -2.6)]],
    ["it is only a thin fence", [block(4, 1.2, 0.05, 0, 0, -1.1)]],
    ["a guard rail stands on the edge", [block(4, 1.2, 3, 0, 0, -2.6), block(4, 0.05, 0.05, 0, 1.2 + 1.04, -1.15)]],
    ["something is overhead on the way up", [block(4, 1.6, 3, 0, 0, -2.6), block(4, 0.1, 1.2, 0, 2.5, -0.4)]],
  ])("stays down when %s", (_why, scene) => {
    const { walk, run, jump, foot } = rig(scene);
    try {
      press("KeyW");
      run(0.6);
      jump();
      run(1.5);
      expect(foot()).toBeCloseTo(0, 2);
    } finally { walk.stop(); }
  });

  it("only jumps when nobody pushes forward, or when the body doesn't climb", () => {
    const wall = () => [block(4, 1.1, 3, 0, 0, -2.6)];
    const still = rig(wall(), 0, -0.6);
    try {
      still.jump();
      still.run(1.5);
      expect(still.foot()).toBeCloseTo(0, 3);
    } finally { still.walk.stop(); }
  });
});

describe("ladders", () => {
  /** A landing 3.6 m up, with the ladder standing 180 mm off its edge. */
  const tower = () => [block(4, 0.3, 4, 0, 3.3, -4), ...ladder(3.6, -1.8)];

  it("walks into one, climbs it hand over hand and steps off onto the landing", () => {
    const { camera, walk, run, foot } = rig(tower());
    try {
      press("KeyW");
      run(1);
      expect(walk.isClimbing()).toBe(true);
      run(0.6);
      const partway = foot();
      expect(partway).toBeGreaterThan(0.5);
      expect(partway).toBeLessThan(2);
      release("KeyW");
      run(1);
      // Letting go of the key hangs on.
      expect(foot()).toBeCloseTo(partway, 6);
      press("KeyW");
      run(3);
      expect(walk.isClimbing()).toBe(false);
      expect(foot()).toBeCloseTo(3.6, 3);
      expect(camera.position.z).toBeLessThan(-2.1);
    } finally { walk.stop(); }
  });

  it("climbs down to the floor, and lets go when asked", () => {
    const { walk, run, jump, foot } = rig(tower());
    try {
      press("KeyW");
      run(1.6);
      release("KeyW");
      const partway = foot();
      press("KeyS");
      run(0.2);
      expect(foot()).toBeLessThan(partway - 0.2);
      run(2);
      release("KeyS");
      expect(walk.isClimbing()).toBe(false);
      expect(foot()).toBeCloseTo(0, 3);
      run(0.6);
      press("KeyW");
      run(2.2);
      release("KeyW");
      expect(foot()).toBeGreaterThan(0.5);
      jump();
      run(1);
      expect(walk.isClimbing()).toBe(false);
      expect(foot()).toBeCloseTo(0, 3);
    } finally { walk.stop(); }
  });

  it("goes up and down one the same way at any frame rate", () => {
    const trip = (fps: number) => {
      const { camera, walk, run, foot } = rig([...tower()]);
      const at = () => [camera.position.x, foot(), camera.position.z];
      try {
        press("KeyW");
        run(6, fps);
        const up = at();
        walk.stop();
        release("KeyW");
        const down = rig(tower(), 3.6, -3, true);
        press("KeyW");
        down.run(6, fps);
        const end = [down.camera.position.x, down.foot(), down.camera.position.z];
        down.walk.stop();
        return [...up, ...end];
      } finally { walk.stop(); release("KeyW"); }
    };
    const [at10, at30, at60] = [10, 30, 60].map(trip);
    at60?.forEach((n, i) => {
      expect(at30?.[i]).toBeCloseTo(n, 6);
      expect(at10?.[i]).toBeCloseTo(n, 6);
    });
    expect(at60?.[1]).toBeCloseTo(3.6, 3);
    expect(at60?.[4]).toBeCloseTo(0, 3);
  });

  it("finds the gap before one at a fast sprint too", () => {
    const { walk, run, foot } = rig(tower(), 3.6, -4.5, true);
    try {
      walk.setSpeedScale(10);
      press("ShiftLeft");
      press("KeyW");
      run(4, 10);
      expect(foot()).toBeCloseTo(0, 3);
    } finally { walk.stop(); release("KeyW"); release("ShiftLeft"); }
  });

  it.each([[60, -3], [10, -3], [10, -3.03], [10, -3.06], [10, -3.09]])("goes over the edge above one and down it, holding one key, at %i fps from %f m", (fps, z) => {
    const { walk, run: runAt, foot } = rig(tower(), 3.6, z, true);
    const run = (seconds: number) => runAt(seconds, fps);
    try {
      expect(foot()).toBeCloseTo(3.6);
      press("KeyW");
      run(1.6);
      expect(walk.isClimbing()).toBe(true);
      expect(foot()).toBeLessThan(3);
      run(3);
      expect(foot()).toBeCloseTo(0, 3);
    } finally { walk.stop(); }
  });

  it.each([
    ["a bookcase", [0, 1, 2, 3, 4, 5, 6].map((n) => block(1.2, 0.03, 0.35, 0, 0.3 * n, -1.2))],
    ["a flight of stairs", Array.from({ length: 12 }, (_, n) => block(1.2, 0.04, 0.28, 0, 0.18 * (n + 1), -1 - 0.28 * n))],
    ["a plain wall", [block(4, 3, 0.2, 0, 0, -1.2)]],
    ["close cable rails", Array.from({ length: 11 }, (_, n) => block(2, 0.01, 0.01, 0, 0.1 * (n + 1), -1.2))],
  ])("doesn't take %s for one", (_what, scene) => {
    const { walk, run } = rig(scene);
    try {
      press("KeyW");
      for (let i = 0; i < 90; i++) {
        run(1 / 60);
        expect(walk.isClimbing()).toBe(false);
      }
    } finally { walk.stop(); }
  });

  it("climbs a part made for it, whatever its shape", () => {
    const wall = block(4, 3, 0.2, 0, 0, -1.2);
    const { walk, run, foot } = rig([wall]);
    walk.setClimbable((hit) => hit.object === wall);
    try {
      press("KeyW");
      run(1.5);
      expect(walk.isClimbing()).toBe(true);
      expect(foot()).toBeGreaterThan(0.8);
    } finally { walk.stop(); }
  });
});

it("looks for something to climb with few rays, and none while nobody pushes forward", () => {
  const cast = jest.spyOn(THREE.Raycaster.prototype, "intersectObjects");
  const { walk, run } = rig([block(20, 3, 0.2, 0, 0, -1.2)]);
  try {
    run(1);
    cast.mockClear();
    run(1);
    expect(cast).not.toHaveBeenCalled();
    press("KeyW");
    run(1);
    cast.mockClear();
    run(1);
    const climbing = cast.mock.calls.length;
    walk.stop();
    const without = rig([block(20, 3, 0.2, 0, 0, -1.2)]);
    Object.assign(without.walk, { config: { ...without.walk["config"], abilities: { ...DEFAULT_WALKER_BODY.abilities, climb: false } } });
    press("KeyW");
    without.run(1);
    cast.mockClear();
    without.run(1);
    without.walk.stop();
    // Ten looks a second, 21 rays at most in each.
    expect(climbing - cast.mock.calls.length).toBeLessThanOrEqual(11 * 21);
  } finally { cast.mockRestore(); }
});
